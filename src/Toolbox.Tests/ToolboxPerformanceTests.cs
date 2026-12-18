using System.Collections.Concurrent;
using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;
using Toolbox.Core.Auth;
using Toolbox.Core.Connection;
using Toolbox.Host;
using Toolbox.PluginAbstractions;
using Xunit;
using HostConnectionInfo = Toolbox.Core.Connection.ConnectionInfo;

namespace Toolbox.Tests;

public sealed class ToolboxPerformanceTests
{
    [Fact]
    public async Task UnifiedDataverseSession_CachesTokenInMemory_AndCoalescesConcurrentRequests()
    {
        var now = new DateTimeOffset(2026, 12, 16, 8, 0, 0, TimeSpan.Zero);
        var providerCalls = 0;
        var paProviderCalls = 0;

        var spec = ConnectionSpec.Create(
            auth: "clientsecret",
            url: "https://org.crm.dynamics.cn",
            clientId: "app-1",
            clientSecret: "sec-1",
            tenantId: "tenant-1");

        var info = CreateDummyConnectionInfo(spec, "v9.2");
        using var handler = new StubHttpHandler(_ => new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent("{\"value\":[]}", Encoding.UTF8, "application/json")
        });
        using var http = new HttpClient(handler);

        using var session = UnifiedDataverseSession.CreateForTesting(
            spec,
            http,
            info,
            tokenProvider: async (audience, _, ct) =>
            {
                await Task.Delay(30, ct);
                if (audience.Equals("powerautomate", StringComparison.OrdinalIgnoreCase))
                {
                    var n = Interlocked.Increment(ref paProviderCalls);
                    return new TokenAcquisitionResult($"pa-tok-{n}", now.AddMinutes(30), null, "App:app-1");
                }
                var c = Interlocked.Increment(ref providerCalls);
                return new TokenAcquisitionResult($"dv-tok-{c}", now.AddMinutes(30), null, "App:app-1");
            },
            utcNow: () => now);

        // 1. 10 个并发请求应单飞合并，只触发 1 次 Token 获取
        var concurrentTasks = Enumerable.Range(0, 10)
            .Select(_ => session.SendDataverseAsync(HttpMethod.Get, "accounts?$top=1"))
            .ToArray();
        var responses = await Task.WhenAll(concurrentTasks);
        foreach (var r in responses) r.Dispose();

        Assert.Equal(1, providerCalls);
        Assert.Equal(10, handler.Requests.Count);
        Assert.All(handler.Requests, r => Assert.Equal("Bearer dv-tok-1", r.Authorization));

        // 2. 连续顺序请求应直接命中内存缓存（不重复触发 Token 获取）
        for (var i = 0; i < 5; i++)
        {
            using var r = await session.SendDataverseAsync(HttpMethod.Get, "WhoAmI");
            Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        }
        Assert.Equal(1, providerCalls);

        // 3. 不同 audience 独立分组缓存
        var pa1 = await session.GetTokenAsync("powerautomate");
        var pa2 = await session.GetTokenAsync("powerautomate");
        Assert.Equal("pa-tok-1", pa1);
        Assert.Equal("pa-tok-1", pa2);
        Assert.Equal(1, paProviderCalls);
        Assert.Equal(1, providerCalls);

        // 4. 时间推进至 ExpiresOn - 2min 内（第 28 分钟），应自动刷新且并发仍单飞
        now = now.AddMinutes(28);
        var refreshTasks = Enumerable.Range(0, 6)
            .Select(_ => session.GetTokenAsync("dataverse"))
            .ToArray();
        var refreshed = await Task.WhenAll(refreshTasks);
        Assert.All(refreshed, t => Assert.Equal("dv-tok-2", t));
        Assert.Equal(2, providerCalls);
    }

    [Fact]
    public async Task UnifiedDataverseSession_InvalidatesCachedToken_AndRetriesOnceOn401()
    {
        var now = new DateTimeOffset(2026, 12, 16, 8, 0, 0, TimeSpan.Zero);
        var refreshCount = 0;

        var spec = ConnectionSpec.Create(
            auth: "clientsecret",
            url: "https://org.crm.dynamics.com",
            clientId: "app-1",
            clientSecret: "sec-1",
            tenantId: "tenant-1");

        var info = CreateDummyConnectionInfo(spec, "v9.2");
        using var handler = new StubHttpHandler(req =>
        {
            var auth = req.Headers.Authorization?.ToString();
            if (auth == "Bearer stale-token")
                return new HttpResponseMessage(HttpStatusCode.Unauthorized);
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"ok\":true}", Encoding.UTF8, "application/json")
            };
        });
        using var http = new HttpClient(handler);

        using var session = UnifiedDataverseSession.CreateForTesting(
            spec,
            http,
            info,
            tokenProvider: (_, _, _) =>
            {
                Interlocked.Increment(ref refreshCount);
                return Task.FromResult(new TokenAcquisitionResult("fresh-token", now.AddHours(1), null, "App:app-1"));
            },
            initialDataverseToken: new TokenAcquisitionResult("stale-token", now.AddHours(1), null, "App:app-1"),
            utcNow: () => now);

        using var resp = await session.SendDataverseAsync(HttpMethod.Get, "WhoAmI");
        Assert.Equal(HttpStatusCode.OK, resp.StatusCode);
        Assert.Equal(1, refreshCount);
        Assert.Equal(2, handler.Requests.Count);
        Assert.Equal("Bearer stale-token", handler.Requests[0].Authorization);
        Assert.Equal("Bearer fresh-token", handler.Requests[1].Authorization);
    }

    [Fact]
    public void MsalTokenBroker_ReusesConfidentialClientApplication_AndInvalidatesOnSecretChange()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "pptb-msal-" + Guid.NewGuid().ToString("N"));
        try
        {
            using var broker = new MsalTokenBroker(tempDir);
            var authority = "https://login.partner.microsoftonline.cn/tenant-1";

            var app1 = broker.GetOrCreateClientSecretApp("app-1", authority, "secret-v1");
            var app2 = broker.GetOrCreateClientSecretApp("app-1", authority, "secret-v1");
            var appRotated = broker.GetOrCreateClientSecretApp("app-1", authority, "secret-v2");

            Assert.Same(app1, app2);
            Assert.NotSame(app1, appRotated);
            Assert.Equal(2, broker.CachedConfidentialAppCount);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public async Task UnifiedDataverseSession_ProbeWhoAmI_UsesPreferredApiVersionFirst_AndFetchesFriendlyNamesInParallel()
    {
        Assert.Equal(["v8.2", "v9.2", "v9.1", "v9.0", "v8.1", "v8.0"], UnifiedDataverseSession.BuildProbeVersionOrder("v8.2"));
        Assert.Equal(["v9.2", "v9.1", "v9.0", "v8.2", "v8.1", "v8.0"], UnifiedDataverseSession.BuildProbeVersionOrder(null));

        var orgId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        var buId = Guid.NewGuid();
        var inFlightFriendly = 0;
        var maxConcurrentFriendly = 0;

        using var handler = new AsyncStubHttpHandler(async (req, ct) =>
        {
            var path = req.RequestUri!.AbsolutePath;
            if (path.EndsWith("/api/data/v8.2/WhoAmI", StringComparison.OrdinalIgnoreCase))
            {
                var body = JsonSerializer.Serialize(new { OrganizationId = orgId, UserId = userId, BusinessUnitId = buId });
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(body, Encoding.UTF8, "application/json")
                };
            }
            if (path.Contains("/organizations(", StringComparison.OrdinalIgnoreCase)
                || path.Contains("/systemusers(", StringComparison.OrdinalIgnoreCase))
            {
                var cur = Interlocked.Increment(ref inFlightFriendly);
                UpdateMax(ref maxConcurrentFriendly, cur);
                await Task.Delay(50, ct);
                Interlocked.Decrement(ref inFlightFriendly);

                var json = path.Contains("/organizations(", StringComparison.OrdinalIgnoreCase)
                    ? "{\"name\":\"Contoso OP\"}"
                    : "{\"fullname\":\"Alice Zhang\",\"domainname\":\"CORP\\\\alice\"}";
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(json, Encoding.UTF8, "application/json")
                };
            }
            return new HttpResponseMessage(HttpStatusCode.NotFound);
        });
        using var http = new HttpClient(handler);
        var spec = ConnectionSpec.Create(auth: "ad", url: "https://crm.corp.local/Contoso", useDefaultCredentials: true);

        var info = await UnifiedDataverseSession.ProbeWhoAmIAsync(
            profileId: "op1",
            profileName: "OP 8.2",
            spec: spec,
            http: http,
            tokenProvider: null,
            initialBearerToken: null,
            fallbackUserName: "fallback",
            preferredApiVersion: "v8.2",
            ct: CancellationToken.None);

        Assert.Equal("v8.2", info.DetectedApiVersion);
        Assert.Equal("Contoso OP", info.OrganizationName);
        Assert.Equal("Alice Zhang (CORP\\alice)", info.UserDisplayName);
        Assert.DoesNotContain(handler.Urls, u => u.Contains("/v9.", StringComparison.OrdinalIgnoreCase));
        Assert.Equal(2, maxConcurrentFriendly);
    }

    [Fact]
    public async Task UnifiedDataverseSession_ProbeWhoAmI_FallsBackOnHttp501NotImplemented()
    {
        var orgId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        var buId = Guid.NewGuid();

        using var handler = new AsyncStubHttpHandler((req, _) =>
        {
            var path = req.RequestUri!.AbsolutePath;
            if (path.EndsWith("/api/data/v9.2/WhoAmI", StringComparison.OrdinalIgnoreCase)
                || path.EndsWith("/api/data/v9.1/WhoAmI", StringComparison.OrdinalIgnoreCase))
            {
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NotImplemented)
                {
                    Content = new StringContent(
                        "{\"error\":{\"code\":\"0x80040216\",\"message\":\"Requested API Version 'v9.2' is not available\"}}",
                        Encoding.UTF8,
                        "application/json")
                });
            }
            if (path.EndsWith("/api/data/v9.0/WhoAmI", StringComparison.OrdinalIgnoreCase))
            {
                var body = JsonSerializer.Serialize(new { OrganizationId = orgId, UserId = userId, BusinessUnitId = buId });
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(body, Encoding.UTF8, "application/json")
                });
            }
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NotFound));
        });
        using var http = new HttpClient(handler);
        var spec = ConnectionSpec.Create(
            auth: "ad",
            url: "http://crm.corp.local:5555/Contoso/XRMServices/2011/Organization.svc",
            domain: "CORP",
            username: "crmadmin",
            password: "secret",
            useDefaultCredentials: false);

        var info = await UnifiedDataverseSession.ProbeWhoAmIAsync(
            profileId: "op-contoso",
            profileName: "Contoso OP",
            spec: spec,
            http: http,
            tokenProvider: null,
            initialBearerToken: null,
            fallbackUserName: "CORP\\crmadmin",
            preferredApiVersion: null,
            ct: CancellationToken.None);

        Assert.Equal("http://crm.corp.local:5555/Contoso", info.OrgUrl);
        Assert.Equal("v9.0", info.DetectedApiVersion);
        Assert.Equal(orgId, info.OrganizationId);
        Assert.Contains(handler.Urls, u => u.EndsWith("/api/data/v9.2/WhoAmI", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(handler.Urls, u => u.EndsWith("/api/data/v9.1/WhoAmI", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(handler.Urls, u => u.EndsWith("/api/data/v9.0/WhoAmI", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void UnifiedDataverseSession_CreateBaseHandler_ConfiguresSocketsHttpHandlerPool()
    {
        using var handler = UnifiedDataverseSession.CreateBaseHandler(trustSelfSignedCert: false);
        Assert.True(handler.PooledConnectionLifetime > TimeSpan.Zero);
        Assert.True(handler.PooledConnectionIdleTimeout > TimeSpan.Zero);
        Assert.True(handler.AutomaticDecompression.HasFlag(DecompressionMethods.Brotli));
    }

    [Fact]
    public async Task PluginManager_RecyclesIdleWorkerAfterTabClosed_AndRestartsOnDemand()
    {
        var tempRoot = Path.Combine(Path.GetTempPath(), "pptb-worker-test-" + Guid.NewGuid().ToString("N"));
        var pluginDir = Path.Combine(tempRoot, "plugins", "echo-worker");
        var logsDir = Path.Combine(tempRoot, "logs");
        Directory.CreateDirectory(pluginDir);
        Directory.CreateDirectory(logsDir);

        try
        {
            var serverJs = """
                const http = require('http');
                const port = Number(process.env.PORT);
                const server = http.createServer((req, res) => {
                  res.writeHead(200, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({ ok: true, pid: process.pid }));
                });
                server.listen(port, '127.0.0.1', () => console.log('ready on ' + port));
                """;
            File.WriteAllText(Path.Combine(pluginDir, "server.js"), serverJs);

            var manifestJson = """
                {
                  "id": "echo-worker",
                  "name": "Echo Worker",
                  "category": "test",
                  "version": "1.0.0",
                  "runtime": "node-web",
                  "order": 99,
                  "connection": { "mode": "none", "targets": [], "writeAccess": false },
                  "entry": {
                    "command": "node",
                    "args": ["server.js"],
                    "healthPath": "/health",
                    "mountPath": "/plugins/echo-worker"
                  },
                  "ui": { "accent": "#2563eb", "tagline": "test" }
                }
                """;
            File.WriteAllText(Path.Combine(pluginDir, "plugin.json"), manifestJson);

            var recycledIds = new ConcurrentBag<string>();
            var security = new HostSecurityContext(3499);
            using var mgr = new PluginManager(
                repoRoot: tempRoot,
                logsDir: logsDir,
                security: security,
                inProcPlugins: Array.Empty<IToolboxPlugin>(),
                idleRecycleTimeout: TimeSpan.FromMilliseconds(200),
                idleSweepInterval: TimeSpan.Zero,
                onWorkerRecycled: id => recycledIds.Add(id));

            // 1. 启动 Worker
            var first = await mgr.EnsureWorkerStartedAsync("echo-worker");
            Assert.True(first.IsRunning);
            var firstPid = first.Pid;
            Assert.NotNull(firstPid);

            // 2. 标签未关闭时，即使推进很久也不会回收
            Assert.Equal(0, mgr.RecycleIdleWorkers(DateTimeOffset.UtcNow.AddHours(1)));
            Assert.True(first.IsRunning);

            // 3. 标记标签关闭，但存在进行中请求时也不回收
            var closeTime = DateTimeOffset.UtcNow;
            first.BeginRequest();
            Assert.True(mgr.NotifyTabClosed("echo-worker", closeTime));
            Assert.Equal(0, mgr.RecycleIdleWorkers(closeTime.AddMinutes(10)));
            Assert.True(first.IsRunning);
            first.EndRequest();

            // 4. 请求结束但尚未超过空闲阈值 -> 不回收
            var afterReq = DateTimeOffset.UtcNow;
            Assert.True(mgr.NotifyTabClosed("echo-worker", afterReq));
            Assert.Equal(0, mgr.RecycleIdleWorkers(afterReq.AddMilliseconds(50)));
            Assert.True(first.IsRunning);

            // 5. 超过空闲阈值 -> 自动回收并触发回调
            Assert.Equal(1, mgr.RecycleIdleWorkers(afterReq.AddMilliseconds(500)));
            Assert.False(first.IsRunning);
            Assert.Contains("echo-worker", recycledIds);
            var stoppedStatus = Assert.Single(mgr.GetStatuses(null), s => s.Id == "echo-worker");
            Assert.Equal("stopped", stoppedStatus.Status);

            // 6. 再次按需启动 -> 自动拉起全新进程
            var restarted = await mgr.EnsureWorkerStartedAsync("echo-worker");
            Assert.True(restarted.IsRunning);
            Assert.NotEqual(firstPid, restarted.Pid);
            var runningStatus = Assert.Single(mgr.GetStatuses(null), s => s.Id == "echo-worker");
            Assert.Equal("running", runningStatus.Status);
        }
        finally
        {
            if (Directory.Exists(tempRoot))
            {
                try { Directory.Delete(tempRoot, true); } catch { }
            }
        }
    }

    [Fact]
    public void WebApiReadOnlyTransport_StreamsJsonResponse_AndParsesEntitiesAndPagingCookie()
    {
        var userId = Guid.NewGuid();
        var buId = Guid.NewGuid();
        var jsonPayload = JsonSerializer.Serialize(new Dictionary<string, object?>
        {
            ["value"] = new[]
            {
                new Dictionary<string, object?>
                {
                    ["systemuserid"] = userId.ToString("D"),
                    ["fullname"] = "Bob Li",
                    ["accessmode"] = 0,
                    ["accessmode@OData.Community.Display.V1.FormattedValue"] = "Read-Write",
                    ["_businessunitid_value"] = buId.ToString("D"),
                    ["_businessunitid_value@Microsoft.Dynamics.CRM.lookuplogicalname"] = "businessunit",
                    ["_businessunitid_value@OData.Community.Display.V1.FormattedValue"] = "Root BU"
                }
            },
            ["@Microsoft.Dynamics.CRM.morerecords"] = true,
            ["@Microsoft.Dynamics.CRM.fetchxmlpagingcookie"] = "<cookie page=\"1\"><systemuserid last=\"{1}\"/></cookie>"
        });

        using var transport = new DvSec.Cli.Connection.WebApiReadOnlyTransport(
            orgUrl: "https://org.crm.dynamics.cn",
            orgName: "CN Org",
            organizationId: Guid.NewGuid(),
            apiVersion: "v9.2",
            sendAsync: (_, _, _, _) =>
            {
                var ms = new MemoryStream(Encoding.UTF8.GetBytes(jsonPayload));
                var resp = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StreamContent(ms) };
                return Task.FromResult(resp);
            });

        var ec = transport.RetrieveMultiple(new FetchExpression("<fetch><entity name='systemuser'><attribute name='fullname'/></entity></fetch>"));
        Assert.Single(ec.Entities);
        Assert.True(ec.MoreRecords);
        Assert.False(string.IsNullOrEmpty(ec.PagingCookie));

        var e = ec.Entities[0];
        Assert.Equal(userId, e.Id);
        Assert.Equal("Bob Li", e.GetAttributeValue<string>("fullname"));
        Assert.Equal(0, e.GetAttributeValue<OptionSetValue>("accessmode").Value);
        var buRef = e.GetAttributeValue<EntityReference>("businessunitid");
        Assert.Equal(buId, buRef.Id);
        Assert.Equal("businessunit", buRef.LogicalName);
        Assert.Equal("Root BU", buRef.Name);
    }

    [Fact]
    public async Task UnifiedDataverseSession_DoesNotDuplicateODataOrAcceptHeaders_WhenCallerForwardsThem()
    {
        var spec = ConnectionSpec.Create(
            auth: "ad",
            url: "https://dynamics2.qa.xgimi.com/QFGNUAT",
            useDefaultCredentials: true);
        var info = CreateDummyConnectionInfo(spec, "v8.2");

        HttpRequestMessage? captured = null;
        using var handler = new AsyncStubHttpHandler((req, _) =>
        {
            captured = req;
            var odataMax = req.Headers.GetValues("OData-MaxVersion").ToArray();
            var odataVer = req.Headers.GetValues("OData-Version").ToArray();
            if (odataMax.Length != 1 || odataVer.Length != 1 || odataMax[0] != "4.0" || odataVer[0] != "4.0")
            {
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.InternalServerError)
                {
                    Content = new StringContent("<html><title>500 - Internal Server Error</title></html>", Encoding.UTF8, "text/html")
                });
            }

            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"solutionid\":\"0593afa0-3286-40b7-aec9-bc2f060a9ca2\",\"uniquename\":\"FullSol\"}", Encoding.UTF8, "application/json")
            });
        });
        using var http = new HttpClient(handler);
        using var session = UnifiedDataverseSession.CreateForTesting(spec, http, info);

        var callerHeaders = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["Accept"] = "application/json",
            ["OData-MaxVersion"] = "4.0",
            ["OData-Version"] = "4.0",
            ["Prefer"] = "odata.maxpagesize=5000",
            ["Connection"] = "keep-alive",
            ["Accept-Encoding"] = "gzip"
        };

        using var resp = await session.SendDataverseAsync(
            HttpMethod.Get,
            "api/data/v8.2/solutions(0593afa0-3286-40b7-aec9-bc2f060a9ca2)?$select=solutionid,uniquename",
            content: null,
            headers: callerHeaders);

        Assert.Equal(HttpStatusCode.OK, resp.StatusCode);
        Assert.NotNull(captured);
        Assert.Equal(["4.0"], captured!.Headers.GetValues("OData-MaxVersion").ToArray());
        Assert.Equal(["4.0"], captured.Headers.GetValues("OData-Version").ToArray());
        Assert.Equal(["application/json"], captured.Headers.Accept.Select(a => a.MediaType ?? string.Empty).ToArray());
        Assert.Equal(["odata.maxpagesize=5000"], captured.Headers.GetValues("Prefer").ToArray());
        Assert.False(captured.Headers.Contains("Connection"));
        Assert.False(captured.Headers.Contains("Accept-Encoding"));
        Assert.Equal(
            "https://dynamics2.qa.xgimi.com/QFGNUAT/api/data/v8.2/solutions(0593afa0-3286-40b7-aec9-bc2f060a9ca2)?$select=solutionid,uniquename",
            captured.RequestUri!.AbsoluteUri);
    }

    [Fact]
    public void SolSyncToolboxPlugin_ExtractRelativeDataversePath_HandlesOnPremOrgPathAndProxyNextLink()
    {
        var orgUrl = "https://dynamics2.qa.xgimi.com/QFGNUAT";

        var direct = new Uri("https://dynamics2.qa.xgimi.com/QFGNUAT/api/data/v8.2/solutions(0593afa0-3286-40b7-aec9-bc2f060a9ca2)?$select=solutionid");
        Assert.Equal(
            "api/data/v8.2/solutions(0593afa0-3286-40b7-aec9-bc2f060a9ca2)?$select=solutionid",
            Toolbox.Host.Plugins.SolSyncToolboxPlugin.ExtractRelativeDataversePath(direct, orgUrl));

        // 反向代理/SSL卸载下 @odata.nextLink 可能变成 http:// 或内网主机名
        var proxyNextLink = new Uri("http://crm-internal.local:5555/QFGNUAT/api/data/v8.2/solutioncomponents?$skiptoken=abc");
        Assert.Equal(
            "api/data/v8.2/solutioncomponents?$skiptoken=abc",
            Toolbox.Host.Plugins.SolSyncToolboxPlugin.ExtractRelativeDataversePath(proxyNextLink, orgUrl));
    }

    private static HostConnectionInfo CreateDummyConnectionInfo(ConnectionSpec spec, string apiVersion) => new(
        ProfileId: "p-test",
        ProfileName: "Test Env",
        OrgUrl: spec.OrgUrl,
        EnvironmentType: spec.EnvironmentType,
        CloudKey: spec.Cloud.Key,
        CloudName: spec.Cloud.Name,
        AuthMode: spec.AuthMode.ToString().ToLowerInvariant(),
        AuthModeLabel: AuthModeText.Describe(spec.AuthMode),
        DetectedApiVersion: apiVersion,
        OrganizationId: Guid.NewGuid(),
        OrganizationName: "Test Org",
        UserId: Guid.NewGuid(),
        BusinessUnitId: Guid.NewGuid(),
        UserDisplayName: "Tester",
        PowerAutomateEnvId: null,
        ConnectedAt: DateTimeOffset.UtcNow);

    private static void UpdateMax(ref int target, int value)
    {
        int initial, computed;
        do
        {
            initial = Volatile.Read(ref target);
            computed = Math.Max(initial, value);
        } while (Interlocked.CompareExchange(ref target, computed, initial) != initial);
    }

    private sealed class StubHttpHandler(Func<HttpRequestMessage, HttpResponseMessage> responder) : HttpMessageHandler
    {
        public List<(string Url, string? Authorization)> Requests { get; } = [];

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            lock (Requests)
                Requests.Add((request.RequestUri?.AbsoluteUri ?? "", request.Headers.Authorization?.ToString()));
            return Task.FromResult(responder(request));
        }
    }

    private sealed class AsyncStubHttpHandler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> responder) : HttpMessageHandler
    {
        public ConcurrentBag<string> Urls { get; } = [];

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Urls.Add(request.RequestUri?.AbsoluteUri ?? "");
            return responder(request, cancellationToken);
        }
    }
}
