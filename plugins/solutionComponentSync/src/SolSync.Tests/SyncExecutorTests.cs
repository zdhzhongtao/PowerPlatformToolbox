using System.Net;
using System.Text;
using System.Text.Json;
using SolSync.Core.Common;
using SolSync.Core.Connection;
using SolSync.Core.Dataverse;
using SolSync.Core.Diff;
using SolSync.Core.Sync;
using Xunit;

namespace SolSync.Tests;

public sealed class SyncExecutorTests
{
    [Fact]
    public void SyncPlanner_OrdersPhasesCorrectly_EntityBeforeSubcomponentsBeforeAssetsBeforeCommands()
    {
        var items = new List<SyncItemRequest>
        {
            new(Guid.NewGuid(), 10042, "Command", "ApproveBtn", "appaction", true),
            new(Guid.NewGuid(), ComponentTypes.Workflow, "Workflow", "MyFlow", "workflow", false),
            new(Guid.NewGuid(), ComponentTypes.RibbonCustomization, "Ribbon", "Ribbon: account", "ribboncustomization", true),
            new(Guid.NewGuid(), ComponentTypes.WebResource, "WebResource", "btn.js", "webresource", false),
            new(Guid.NewGuid(), ComponentTypes.CanvasApp, "CanvasApp", "CmdLib", "canvasapp", false),
            new(Guid.NewGuid(), ComponentTypes.SavedQuery, "SavedQuery", "VIP View", "savedquery", false),
            new(Guid.NewGuid(), ComponentTypes.Entity, "Entity", "account", "entity", false),
            new(Guid.NewGuid(), ComponentTypes.AppModule, "AppModule", "SalesHub", "appmodule", false)
        };

        var planned = SyncPlanner.Plan(items);

        Assert.Equal(8, planned.Count);
        Assert.Equal(1, planned[0].Phase);
        Assert.Equal(ComponentTypes.Entity, planned[0].Item.ComponentType);

        Assert.Equal(2, planned[1].Phase);
        Assert.Equal(ComponentTypes.SavedQuery, planned[1].Item.ComponentType);

        Assert.All(planned.Skip(2).Take(3), p => Assert.Equal(3, p.Phase));
        Assert.All(planned.Skip(5).Take(3), p => Assert.Equal(4, p.Phase));
    }

    [Fact]
    public async Task SyncExecutor_Retries429_HandlesPartialFailures_AndWritesAuditLog()
    {
        var okId = Guid.NewGuid();
        var retryId = Guid.NewGuid();
        var failId = Guid.NewGuid();
        var retryAttempts = 0;

        var api = new FakeDataverseApi();
        api.OnAddComponent = req =>
        {
            if (req.ComponentId == retryId)
            {
                retryAttempts++;
                if (retryAttempts < 2)
                    throw new DataverseApiException("429 Throttled", (HttpStatusCode)429);
            }
            else if (req.ComponentId == failId)
            {
                throw new DataverseApiException("403 Forbidden", HttpStatusCode.Forbidden, "权限不足");
            }
            return Task.CompletedTask;
        };

        var tempAudit = Path.Combine(Path.GetTempPath(), $"solsync-audit-{Guid.NewGuid():N}.jsonl");
        try
        {
            var executor = new SyncExecutor(
                api,
                auditLogPath: tempAudit,
                maxConcurrency: 2,
                maxRetries: 3,
                delayAsync: (_, _) => Task.CompletedTask);

            var target = new SolutionInfo(Guid.NewGuid(), "Full_Main", "Full Main", "1.0", false, true, DateTimeOffset.Now);
            var report = await executor.ExecuteAsync("job-1", target,
            [
                new SyncItemRequest(okId, ComponentTypes.Entity, "Entity", "account", "entity", false, 0),
                new SyncItemRequest(retryId, 10042, "Command", "Btn1", "appaction", true, 0),
                new SyncItemRequest(failId, ComponentTypes.Workflow, "Workflow", "Flow1", "workflow", false, 0)
            ], addRequiredComponents: false);

            Assert.Equal(3, report.TotalCount);
            Assert.Equal(2, report.AddedCount);
            Assert.Equal(1, report.FailedCount);
            Assert.Equal(2, retryAttempts);

            var retryResult = Assert.Single(report.Results, r => r.ObjectId == retryId);
            Assert.Equal("ADDED", retryResult.Status);
            Assert.Equal(2, retryResult.Attempts);

            var failResult = Assert.Single(report.Results, r => r.ObjectId == failId);
            Assert.Equal("FAILED", failResult.Status);
            Assert.Contains("403", failResult.Error);

            Assert.True(File.Exists(tempAudit));
            var logContent = await File.ReadAllTextAsync(tempAudit);
            Assert.Contains("Full_Main", logContent);
            Assert.Contains("job-1", logContent);
        }
        finally
        {
            if (File.Exists(tempAudit)) File.Delete(tempAudit);
        }
    }

    [Fact]
    public async Task WebApiClient_AddSolutionComponent_RespectsV82VsV92Parameters()
    {
        // 1. v9.2 应包含 DoNotIncludeSubcomponents
        var handler92 = new StubHttpHandler(req =>
        {
            if (req.RequestUri!.AbsolutePath.EndsWith("/api/data/v9.2/WhoAmI", StringComparison.OrdinalIgnoreCase))
            {
                var body = JsonSerializer.Serialize(new { UserId = Guid.NewGuid(), OrganizationId = Guid.NewGuid() });
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
            }
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}", Encoding.UTF8, "application/json") };
        });

        var specOnline = ConnectionSpec.Create(auth: "accesstoken", url: "https://org.crm.dynamics.com", accessToken: "fake-token");
        using (var http = new HttpClient(handler92))
        using (var client = new WebApiDataverseClient(specOnline, http, _ => Task.FromResult("fake-token"), ownsHttpClient: false))
        {
            await client.ConnectAndProbeAsync();
            await client.AddSolutionComponentAsync(new AddSolutionComponentRequest(Guid.NewGuid(), 1, "Full_Main", false, false));
        }
        var addBody92 = handler92.Requests.Last(r => r.Url.Contains("AddSolutionComponent")).Body!;
        Assert.Contains("DoNotIncludeSubcomponents", addBody92);

        // 2. v8.2 应自动省略 DoNotIncludeSubcomponents
        var handler82 = new StubHttpHandler(req =>
        {
            var path = req.RequestUri!.AbsolutePath;
            if (path.Contains("/v9.")) return new HttpResponseMessage(HttpStatusCode.NotFound);
            if (path.EndsWith("/api/data/v8.2/WhoAmI", StringComparison.OrdinalIgnoreCase))
            {
                var body = JsonSerializer.Serialize(new { UserId = Guid.NewGuid(), OrganizationId = Guid.NewGuid() });
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
            }
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}", Encoding.UTF8, "application/json") };
        });

        var specOp = ConnectionSpec.Create(auth: "ad", url: "https://crm.corp.local/Contoso", useDefaultCredentials: true);
        using (var http = new HttpClient(handler82))
        using (var client = new WebApiDataverseClient(specOp, http, ownsHttpClient: false))
        {
            await client.ConnectAndProbeAsync();
            await client.AddSolutionComponentAsync(new AddSolutionComponentRequest(Guid.NewGuid(), 1, "Full_Main", false, true));
        }
        var addBody82 = handler82.Requests.Last(r => r.Url.Contains("AddSolutionComponent")).Body!;
        Assert.DoesNotContain("DoNotIncludeSubcomponents", addBody82);
        Assert.Contains("AddRequiredComponents", addBody82);
    }

    [Fact]
    public void ValidateTargetSolution_RejectsManagedAndReservedSolutions()
    {
        var managed = new SolutionInfo(Guid.NewGuid(), "Contoso_Managed", "Managed", "1.0", IsManaged: true, true, null);
        Assert.Throws<UsageException>(() => SyncExecutor.ValidateTargetSolution(managed));

        var defSol = new SolutionInfo(Guid.NewGuid(), "Default", "Default", "1.0", IsManaged: false, true, null);
        Assert.Throws<UsageException>(() => SyncExecutor.ValidateTargetSolution(defSol));
    }

    [Fact]
    public async Task WebApiClient_WithPreloadedConnectionInfo_SkipsWhoAmIProbe()
    {
        var handler = new StubHttpHandler(req =>
        {
            var path = req.RequestUri!.AbsolutePath;
            if (path.Contains("WhoAmI", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("预置 ConnectionInfo 时不应再次触发 WhoAmI 探测");

            if (path.Contains("/api/data/v9.2/solutions", StringComparison.OrdinalIgnoreCase))
            {
                var body = JsonSerializer.Serialize(new
                {
                    value = new[]
                    {
                        new
                        {
                            solutionid = Guid.NewGuid(),
                            uniquename = "Contoso_Full",
                            friendlyname = "Contoso Full",
                            version = "1.0.0.0",
                            ismanaged = false,
                            isvisible = true
                        }
                    }
                });
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(body, Encoding.UTF8, "application/json")
                };
            }

            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{}", Encoding.UTF8, "application/json")
            };
        });

        var preloaded = new ConnectionInfo(
            OrgUrl: "https://org.crm.dynamics.cn",
            ApiVersion: "v9.2",
            EnvironmentType: "Online",
            AuthModeLabel: "交互式登录",
            CloudName: "中国区 (21Vianet)",
            UserId: Guid.NewGuid(),
            OrganizationId: Guid.NewGuid(),
            OrganizationName: "Contoso",
            UserFullName: "Alice",
            UserDomainName: "alice@contoso.partner.onmschina.cn",
            SupportsComponentDefinitions: true,
            SupportsRootComponentBehavior: true,
            SupportsDoNotIncludeSubcomponents: true);

        var spec = ConnectionSpec.Create(auth: "accesstoken", url: "https://org.crm.dynamics.cn", accessToken: "fake-token");
        using var http = new HttpClient(handler);
        using var client = new WebApiDataverseClient(
            spec,
            http,
            tokenProvider: null,
            ownsHttpClient: false,
            preloadedConnectionInfo: preloaded);

        // 1. 直接复用预置 ConnectionInfo，0 次 HTTP 探测
        var probed = await client.ConnectAndProbeAsync();
        Assert.Equal(preloaded, probed);
        Assert.Empty(handler.Requests);

        // 2. 业务查询直接按预置 ApiVersion 发出，不发多余 WhoAmI
        var sols = await client.SearchSolutionsAsync("Contoso", unmanagedOnly: true);
        Assert.Single(sols);
        Assert.Single(handler.Requests);
        Assert.Contains("/api/data/v9.2/solutions", handler.Requests[0].Url);
        Assert.DoesNotContain(handler.Requests, r => r.Url.Contains("WhoAmI", StringComparison.OrdinalIgnoreCase));
    }
}
