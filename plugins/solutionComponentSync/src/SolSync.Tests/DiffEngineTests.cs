using System.Text.Json;
using SolSync.Core.Dataverse;
using SolSync.Core.Diff;
using Xunit;

namespace SolSync.Tests;

public sealed class DiffEngineTests
{
    private static readonly Guid AccountEntityId = Guid.Parse("70816501-edb9-4740-a16c-6a5bcbc05d84");
    private static readonly Guid OpportunityEntityId = Guid.Parse("30b0cd7e-0081-42e1-9a48-688442277fae");

    [Fact]
    public async Task DiffEngine_NeverFoldsAppActionOrRibbonEvenWhenEntityHasRootBehaviorZero()
    {
        var attrId = Guid.Parse("10000000-0000-4000-8000-000000000002");
        var viewId = Guid.Parse("10000000-0000-4000-8000-000000000026");
        var appActionId = Guid.Parse("20000000-0000-4000-8000-000000000042");
        var appActionRuleId = Guid.Parse("20000000-0000-4000-8000-000000000043");
        var ribbonId = Guid.Parse("20000000-0000-4000-8000-000000000050");
        var canvasLibId = Guid.Parse("20000000-0000-4000-8000-000000000300");
        var webResId = Guid.Parse("20000000-0000-4000-8000-000000000061");

        var api = new FakeDataverseApi();
        api.RegisterCollection("attributes", JsonArray(new { attributeid = attrId, logicalname = "new_creditlimit", entitylogicalname = "account" }));
        api.RegisterCollection("savedqueries", JsonArray(new { savedqueryid = viewId, name = "VIP Accounts", returnedtypecode = "account" }));
        api.RegisterCollection("appactions", JsonArray(new
        {
            appactionid = appActionId,
            name = "contoso_ApproveAccount",
            label = "审批客户",
            contextentity = "account",
            appmoduleuniqueid = "contoso_SalesHub",
            location = 0
        }));
        api.RegisterCollection("appactionrules", JsonArray(new { appactionruleid = appActionRuleId, name = "contoso_Rule1", uniquename = "contoso_Rule1" }));
        api.RegisterCollection("ribboncustomizations", JsonArray(new { ribboncustomizationid = ribbonId, entity = "account" }));
        api.RegisterCollection("canvasapps", JsonArray(new { canvasappid = canvasLibId, displayname = "CommandLib", name = "contoso_cmdlib", canvasapptype = 1 }));
        api.RegisterCollection("webresourceset", JsonArray(new { webresourceid = webResId, name = "contoso_/btn.js", displayname = "btn.js", webresourcetype = 3 }));

        var targetSol = new SolutionInfo(Guid.NewGuid(), "Full_Main", "Full Main", "1.0.0.0", false, true, DateTimeOffset.Now);
        var src1 = new SolutionInfo(Guid.NewGuid(), "Sub_Buttons", "Sub Buttons", "1.0.0.1", false, true, DateTimeOffset.Now);
        var src2 = new SolutionInfo(Guid.NewGuid(), "Sub_UI", "Sub UI", "1.0.0.2", false, true, DateTimeOffset.Now);

        // 目标全量包已包含 account 实体，且 rootcomponentbehavior = 0（包含全部子组件）
        // 同时包含 opportunity 实体，但 rootcomponentbehavior = 1（不含子组件）
        var targetComponents = new List<SolutionComponentRow>
        {
            new(Guid.NewGuid(), AccountEntityId, ComponentTypes.Entity, RootComponentBehavior: 0, IsMetadata: true),
            new(Guid.NewGuid(), OpportunityEntityId, ComponentTypes.Entity, RootComponentBehavior: 1, IsMetadata: true)
        };

        // 来源子包 1：含 account 的 appaction、appactionrule、CanvasApp 组件库、WebResource，以及 opportunity (behavior = 0)
        var src1Components = new List<SolutionComponentRow>
        {
            new(Guid.NewGuid(), appActionId, 10042, null, false),
            new(Guid.NewGuid(), appActionRuleId, 10043, null, false),
            new(Guid.NewGuid(), canvasLibId, ComponentTypes.CanvasApp, null, false),
            new(Guid.NewGuid(), webResId, ComponentTypes.WebResource, null, false),
            new(Guid.NewGuid(), OpportunityEntityId, ComponentTypes.Entity, RootComponentBehavior: 0, IsMetadata: true)
        };

        // 来源子包 2：含 account 的传统字段 (2)、视图 (26)、经典 RibbonCustomization (50)，且重复包含同一个 appaction
        var src2Components = new List<SolutionComponentRow>
        {
            new(Guid.NewGuid(), attrId, ComponentTypes.Attribute, null, true),
            new(Guid.NewGuid(), viewId, ComponentTypes.SavedQuery, null, false),
            new(Guid.NewGuid(), ribbonId, ComponentTypes.RibbonCustomization, null, false),
            new(Guid.NewGuid(), appActionId, 10042, null, false)
        };

        var dynamicDefs = new List<ComponentDefinitionInfo>
        {
            new(10042, "App Action", "appaction"),
            new(10043, "App Action Rule", "appactionrule")
        };

        var entityDefs = new List<EntityMetadataInfo>
        {
            new(AccountEntityId, "account", "Account", "客户", 1, "accounts"),
            new(OpportunityEntityId, "opportunity", "Opportunity", "商机", 3, "opportunities")
        };

        var engine = new SolutionDiffEngine();
        var diff = await engine.ComputeFromDataAsync(
            api,
            "https://org.crm.dynamics.com",
            "v9.2",
            targetSol,
            [src1, src2],
            targetComponents,
            [(src1.UniqueName, src1Components), (src2.UniqueName, src2Components)],
            dynamicDefs,
            entityDefs);

        // 1. 核心硬规则：appaction、appactionrule、RibbonCustomization(50)、CanvasApp(300)、WebResource(61) 绝不折叠，全部在 MissingItems 且默认勾选！
        var appActionDiff = Assert.Single(diff.MissingItems, x => x.ObjectId == appActionId);
        Assert.Equal(DiffCategory.Missing, appActionDiff.Category);
        Assert.True(appActionDiff.DefaultSelected);
        Assert.True(appActionDiff.IsCommandOrRibbon);
        Assert.Contains("Command 按钮", appActionDiff.SpecialBadge);
        Assert.Equal(2, appActionDiff.SourceSolutions.Count); // 多来源聚合
        Assert.Contains("Sub_Buttons", appActionDiff.SourceSolutions);
        Assert.Contains("Sub_UI", appActionDiff.SourceSolutions);

        var ribbonDiff = Assert.Single(diff.MissingItems, x => x.ObjectId == ribbonId);
        Assert.Equal(DiffCategory.Missing, ribbonDiff.Category);
        Assert.True(ribbonDiff.DefaultSelected);
        Assert.True(ribbonDiff.IsCommandOrRibbon);
        Assert.Contains("Ribbon", ribbonDiff.SpecialBadge);

        Assert.Contains(diff.MissingItems, x => x.ObjectId == appActionRuleId && x.DefaultSelected && x.IsCommandOrRibbon);
        Assert.Contains(diff.MissingItems, x => x.ObjectId == canvasLibId && x.DefaultSelected);
        Assert.Contains(diff.MissingItems, x => x.ObjectId == webResId && x.DefaultSelected);
        Assert.Equal(3, diff.CommandOrRibbonCount);

        // 2. 8 类白名单传统子组件（Attribute 2、SavedQuery 26）因主包 account behavior=0 而折叠到 CoveredByRoot 且默认不勾选
        Assert.Equal(2, diff.CoveredByRootItems.Count);
        Assert.Contains(diff.CoveredByRootItems, x => x.ObjectId == attrId && !x.DefaultSelected);
        Assert.Contains(diff.CoveredByRootItems, x => x.ObjectId == viewId && !x.DefaultSelected);
        Assert.DoesNotContain(diff.CoveredByRootItems, x => x.ObjectId == appActionId || x.ObjectId == ribbonId);

        // 3. 实体范围升级检测：opportunity 主包=1、来源=0 → BEHAVIOR_UPGRADE 默认勾选
        var upgrade = Assert.Single(diff.BehaviorUpgradeItems);
        Assert.Equal(OpportunityEntityId, upgrade.ObjectId);
        Assert.Equal(DiffCategory.BehaviorUpgrade, upgrade.Category);
        Assert.True(upgrade.DefaultSelected);
        Assert.Equal(1, upgrade.TargetRootBehavior);
        Assert.Equal(0, upgrade.SourceRootBehavior);
        Assert.Equal(0, upgrade.RecommendedBehavior);
    }

    private static List<JsonElement> JsonArray(params object[] items)
    {
        var json = JsonSerializer.Serialize(items);
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.EnumerateArray().Select(e => e.Clone()).ToList();
    }
}

internal sealed class FakeDataverseApi : IDataverseApi
{
    private readonly Dictionary<string, List<JsonElement>> _collections = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, JsonElement> _singles = new(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> _throwingSets = new(StringComparer.OrdinalIgnoreCase);
    public List<string> RequestedUrls { get; } = [];
    public List<AddSolutionComponentRequest> AddedComponents { get; } = [];
    public Func<AddSolutionComponentRequest, Task>? OnAddComponent { get; set; }

    public ConnectionInfo? ConnectionInfo { get; set; } = new(
        "https://org.crm.dynamics.com", "v9.2", "Online", "Test", "Global",
        Guid.NewGuid(), Guid.NewGuid(), "Test Org", "Tester", "tester@org.com",
        true, true, true);

    public void RegisterCollection(string entitySetPrefix, List<JsonElement> rows)
        => _collections[entitySetPrefix] = rows;

    public void RegisterSingle(string relativePathPrefix, JsonElement item)
        => _singles[relativePathPrefix] = item;

    public void FailEntitySet(string entitySetPrefix)
        => _throwingSets.Add(entitySetPrefix);

    public Task<ConnectionInfo> ConnectAndProbeAsync(CancellationToken ct = default)
        => Task.FromResult(ConnectionInfo!);

    public Task<IReadOnlyList<SolutionInfo>> SearchSolutionsAsync(string? query, bool unmanagedOnly, int top = 30, CancellationToken ct = default)
        => Task.FromResult<IReadOnlyList<SolutionInfo>>([]);

    public Task<SolutionInfo?> GetSolutionByIdAsync(Guid solutionId, CancellationToken ct = default)
        => Task.FromResult<SolutionInfo?>(null);

    public Task<SolutionInfo?> GetSolutionByUniqueNameAsync(string uniqueName, CancellationToken ct = default)
        => Task.FromResult<SolutionInfo?>(null);

    public Task<SolutionInfo?> GetSolutionByFriendlyNameAsync(string friendlyName, CancellationToken ct = default)
        => Task.FromResult<SolutionInfo?>(null);

    public Task<IReadOnlyList<SolutionComponentRow>> GetSolutionComponentsAsync(Guid solutionId, CancellationToken ct = default)
        => Task.FromResult<IReadOnlyList<SolutionComponentRow>>([]);

    public Task<IReadOnlyList<ComponentDefinitionInfo>> GetComponentDefinitionsAsync(CancellationToken ct = default)
        => Task.FromResult<IReadOnlyList<ComponentDefinitionInfo>>([]);

    public Task<IReadOnlyList<EntityMetadataInfo>> GetEntityDefinitionsAsync(CancellationToken ct = default)
        => Task.FromResult<IReadOnlyList<EntityMetadataInfo>>([]);

    public Task<IReadOnlyList<JsonElement>> GetPagedCollectionAsync(string relativeUrl, CancellationToken ct = default)
    {
        RequestedUrls.Add(relativeUrl);
        var prefix = relativeUrl.Split('?')[0];
        if (_throwingSets.Contains(prefix))
            throw new SolSync.Core.Common.DataverseApiException("404 Not Found", System.Net.HttpStatusCode.NotFound);

        return Task.FromResult<IReadOnlyList<JsonElement>>(
            _collections.TryGetValue(prefix, out var rows) ? rows : []);
    }

    public Task<JsonElement?> GetSingleAsync(string relativeUrl, CancellationToken ct = default)
    {
        RequestedUrls.Add(relativeUrl);
        var prefix = relativeUrl.Split('?')[0];
        if (_singles.TryGetValue(prefix, out var item))
            return Task.FromResult<JsonElement?>(item);
        return Task.FromResult<JsonElement?>(null);
    }

    public async Task AddSolutionComponentAsync(AddSolutionComponentRequest request, CancellationToken ct = default)
    {
        AddedComponents.Add(request);
        if (OnAddComponent is not null)
            await OnAddComponent(request);
    }

    public void ClearMetadataCache() { }
    public void Dispose() { }
}
