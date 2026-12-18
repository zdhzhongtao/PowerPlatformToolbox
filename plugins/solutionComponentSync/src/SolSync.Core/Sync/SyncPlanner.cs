using SolSync.Core.Dataverse;
using SolSync.Core.Diff;

namespace SolSync.Core.Sync;

public sealed record PlannedSyncItem(
    SyncItemRequest Item,
    int Phase,
    string PhaseName,
    string Key);

/// <summary>
/// 组件添加顺序编排器：
/// Phase 1: Entity (1)
/// Phase 2: 实体子组件 / 关系 / 选项集 (2, 9, 10, 14, 24, 26, 59, 60, 64)
/// Phase 3: AppModule (80), WebResource (61), CanvasApp/ComponentLibrary (300), Connector (371/372), ConnectionReference, SiteMap (62), EnvVar (380/381), CustomControl (66)
/// Phase 4: Command 按钮 (appaction*), Ribbon (50/52/53/55), Workflow/Flow (29), Plugin (90/91/92/93) 及其他
/// </summary>
public static class SyncPlanner
{
    private static readonly HashSet<int> Phase2Types =
    [
        ComponentTypes.Attribute,
        ComponentTypes.OptionSet,
        ComponentTypes.EntityRelationship,
        ComponentTypes.EntityKey,
        ComponentTypes.Form,
        ComponentTypes.SavedQuery,
        ComponentTypes.SavedQueryVisualization,
        ComponentTypes.SystemForm,
        ComponentTypes.HierarchyRule
    ];

    private static readonly HashSet<int> Phase3Types =
    [
        ComponentTypes.AppModule,
        ComponentTypes.WebResource,
        ComponentTypes.CanvasApp,
        ComponentTypes.Connector,
        ComponentTypes.ConnectorAlt,
        ComponentTypes.SiteMap,
        ComponentTypes.CustomControl,
        ComponentTypes.EnvironmentVariableDefinition,
        ComponentTypes.EnvironmentVariableValue,
        ComponentTypes.Role,
        ComponentTypes.FieldSecurityProfile
    ];

    public static IReadOnlyList<PlannedSyncItem> Plan(IEnumerable<SyncItemRequest> items)
    {
        var dedup = new Dictionary<string, PlannedSyncItem>(StringComparer.OrdinalIgnoreCase);

        foreach (var item in items)
        {
            var key = SolutionDiffEngine.FormatKey(item.ComponentType, item.ObjectId);
            if (dedup.ContainsKey(key))
                continue;

            var (phase, phaseName) = ClassifyPhase(item);
            dedup[key] = new PlannedSyncItem(item, phase, phaseName, key);
        }

        return dedup.Values
            .OrderBy(x => x.Phase)
            .ThenBy(x => x.Item.ComponentType)
            .ThenBy(x => x.Item.DisplayName ?? string.Empty, StringComparer.OrdinalIgnoreCase)
            .ThenBy(x => x.Item.ObjectId)
            .ToList();
    }

    public static (int Phase, string PhaseName) ClassifyPhase(SyncItemRequest item)
    {
        // Command / Ribbon 明确放入阶段 4，保证其依赖的实体、WebResource、ComponentLibrary 已先入包
        if (item.IsCommandOrRibbon
            || ComponentTypes.IsCommandOrRibbon(item.ComponentType, item.ComponentLogicalName))
        {
            return (4, "阶段 4 · Command / Ribbon / 流程 / 插件");
        }

        if (item.ComponentType == ComponentTypes.Entity)
            return (1, "阶段 1 · 实体 / 表");

        if (Phase2Types.Contains(item.ComponentType))
            return (2, "阶段 2 · 子组件 / 关系 / 选项集");

        if (Phase3Types.Contains(item.ComponentType)
            || string.Equals(item.ComponentLogicalName, "connectionreference", StringComparison.OrdinalIgnoreCase))
        {
            return (3, "阶段 3 · 应用 / WebResource / 组件库 / 连接引用");
        }

        return (4, "阶段 4 · Command / Ribbon / 流程 / 插件");
    }
}
