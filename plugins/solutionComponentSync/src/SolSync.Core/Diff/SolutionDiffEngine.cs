using SolSync.Core.Dataverse;

namespace SolSync.Core.Diff;

/// <summary>
/// Solution 组件差集比对引擎：
/// 1) 合并多个来源子包的组件，按 (ComponentType, ObjectId) 聚合来源列表；
/// 2) 识别缺失组件 (MISSING)、实体范围升级 (BEHAVIOR_UPGRADE)、被全量实体覆盖的传统子组件 (COVERED_BY_ROOT)；
/// 3) 【硬规则】Online Command 按钮（appaction / appactionrule / appactionset）与经典 RibbonCustomization(50)
///    无论目标全量包是否对所属实体勾选了「包含全部子组件 (rootcomponentbehavior = 0)」，
///    一律归为 MISSING 且默认勾选，绝不折叠！
/// </summary>
public sealed class SolutionDiffEngine
{
    public async Task<DiffResult> ComputeAsync(
        IDataverseApi api,
        SolutionInfo targetSolution,
        IReadOnlyList<SolutionInfo> sourceSolutions,
        CancellationToken ct = default)
    {
        var warnings = new List<string>();
        var conn = api.ConnectionInfo ?? throw new InvalidOperationException("尚未连接 Dataverse 环境。");

        // 并行拉取目标包与全部来源子包的组件，以及会话级缓存的元数据
        var targetCompTask = api.GetSolutionComponentsAsync(targetSolution.SolutionId, ct);
        var compDefsTask = api.GetComponentDefinitionsAsync(ct);
        var entityDefsTask = api.GetEntityDefinitionsAsync(ct);

        var sourceTasks = sourceSolutions.Select(async s =>
            (Solution: s, Components: await api.GetSolutionComponentsAsync(s.SolutionId, ct))).ToList();

        await Task.WhenAll(targetCompTask, compDefsTask, entityDefsTask);
        var sourceData = await Task.WhenAll(sourceTasks);

        var targetComponents = targetCompTask.Result;
        var compDefs = compDefsTask.Result;
        var entityDefs = entityDefsTask.Result;

        if (!conn.SupportsComponentDefinitions)
        {
            warnings.Add("当前环境未暴露 solutioncomponentdefinitions（OP 本地版常见情况），已自动使用内置静态组件类型字典。");
        }
        if (!conn.SupportsRootComponentBehavior)
        {
            warnings.Add("当前 Web API 为 v8.2，不返回 rootcomponentbehavior 字段，已跳过实体范围升级与全量覆盖折叠判断（所有缺失项均完整列出）。");
        }

        return await ComputeFromDataAsync(
            api,
            conn.OrgUrl,
            conn.ApiVersion,
            targetSolution,
            sourceSolutions,
            targetComponents,
            sourceData.Select(x => (x.Solution.UniqueName, x.Components)).ToList(),
            compDefs,
            entityDefs,
            warnings,
            ct);
    }

    public async Task<DiffResult> ComputeFromDataAsync(
        IDataverseApi api,
        string orgUrl,
        string apiVersion,
        SolutionInfo targetSolution,
        IReadOnlyList<SolutionInfo> sourceSolutions,
        IReadOnlyList<SolutionComponentRow> targetComponents,
        IReadOnlyList<(string SolutionUniqueName, IReadOnlyList<SolutionComponentRow> Components)> sourceComponentSets,
        IReadOnlyList<ComponentDefinitionInfo> componentDefs,
        IReadOnlyList<EntityMetadataInfo> entityDefs,
        List<string>? initialWarnings = null,
        CancellationToken ct = default)
    {
        var warnings = initialWarnings ?? [];
        var dynamicDefMap = componentDefs
            .GroupBy(d => d.ObjectTypeCode)
            .ToDictionary(g => g.Key, g => g.First());

        // 1. 索引目标全量包组件
        var targetMap = new Dictionary<(int ComponentType, Guid ObjectId), SolutionComponentRow>();
        foreach (var row in targetComponents)
        {
            var key = (row.ComponentType, row.ObjectId);
            // 重复记录时保留更完整的 rootcomponentbehavior（0 最全）
            if (!targetMap.TryGetValue(key, out var existing)
                || (row.RootComponentBehavior == 0 && existing.RootComponentBehavior != 0))
            {
                targetMap[key] = row;
            }
        }

        // 2. 目标全量包中已「包含全部子组件 (rootcomponentbehavior == 0)」的实体 MetadataId 集合
        var targetFullEntities = targetMap.Values
            .Where(c => c.ComponentType == ComponentTypes.Entity && c.RootComponentBehavior == 0)
            .Select(c => c.ObjectId)
            .ToHashSet();

        // 3. 聚合所有来源子包组件（去重并记录来源包清单）
        var sourceUnion = new Dictionary<(int ComponentType, Guid ObjectId), SourceAggregate>();
        foreach (var (solName, components) in sourceComponentSets)
        {
            foreach (var row in components)
            {
                var key = (row.ComponentType, row.ObjectId);
                if (!sourceUnion.TryGetValue(key, out var agg))
                {
                    agg = new SourceAggregate(row.ComponentType, row.ObjectId);
                    sourceUnion[key] = agg;
                }
                agg.AddSource(solName, row.RootComponentBehavior);
            }
        }

        // 4. 筛选需要解析名称的候选组件（缺失项 + 实体行为升级项）
        var candidatesToResolve = new List<(int ComponentType, Guid ObjectId)>();
        var upgradeKeys = new HashSet<(int, Guid)>();
        var missingKeys = new List<(int, Guid)>();

        foreach (var (key, agg) in sourceUnion)
        {
            if (targetMap.TryGetValue(key, out var targetRow))
            {
                // 检测 BEHAVIOR_UPGRADE：同一实体（1），主包是 1 或 2（不含全部子组件），来源子包是 0（含全部子组件）
                if (key.ComponentType == ComponentTypes.Entity
                    && targetRow.RootComponentBehavior is 1 or 2
                    && agg.BestRootBehavior == 0)
                {
                    upgradeKeys.Add(key);
                    candidatesToResolve.Add(key);
                }
                continue;
            }

            missingKeys.Add(key);
            candidatesToResolve.Add(key);
        }

        // 4.5 利用各 Solution 的 RootSolutionComponentId 预提取子组件 → 所属实体 MetadataId 映射
        // （用于 Attribute / EntityKey / Relationship 等元数据子组件精确定位所属表并拉取 DisplayName Label）
        var parentEntityHints = ExtractParentEntityHints(targetComponents, sourceComponentSets);

        // 5. 批量解析组件可读名称与所属实体
        var resolver = new ComponentResolver(api);
        var (resolvedMap, resolveWarnings) = await resolver.ResolveBatchAsync(
            candidatesToResolve,
            dynamicDefMap,
            entityDefs,
            ct,
            parentEntityHints);
        warnings.AddRange(resolveWarnings);

        var missingItems = new List<DiffItem>();
        var upgradeItems = new List<DiffItem>();
        var coveredItems = new List<DiffItem>();

        // 6. 构建 BEHAVIOR_UPGRADE 列表
        foreach (var key in upgradeKeys)
        {
            var agg = sourceUnion[key];
            var targetRow = targetMap[key];
            resolvedMap.TryGetValue(key, out var resolved);

            var logicalName = ComponentTypes.GetLogicalName(key.Item1, dynamicDefMap);
            var typeName = ComponentTypes.GetTypeName(key.Item1, dynamicDefMap);
            var targetBehaviorLabel = DescribeRootBehavior(targetRow.RootComponentBehavior);

            upgradeItems.Add(new DiffItem(
                Key: FormatKey(key.Item1, key.Item2),
                ObjectId: key.Item2,
                ComponentType: key.Item1,
                ComponentTypeName: typeName,
                ComponentLogicalName: logicalName,
                DisplayName: resolved?.DisplayName ?? $"{typeName} ({key.Item2:D})",
                SchemaName: resolved?.SchemaName,
                Category: DiffCategory.BehaviorUpgrade,
                DefaultSelected: true,
                IsCommandOrRibbon: false,
                SpecialBadge: "实体范围升级 · 建议升级为全量包含",
                ParentEntityLogicalName: resolved?.ParentEntityLogicalName,
                ParentEntityDisplayName: resolved?.ParentEntityDisplayName,
                ParentEntityMetadataId: resolved?.ParentEntityMetadataId,
                ExtraDetail: $"全量包当前: {targetBehaviorLabel} → 来源子包: 包含全部子组件 (0)",
                TargetRootBehavior: targetRow.RootComponentBehavior,
                SourceRootBehavior: agg.BestRootBehavior,
                RecommendedBehavior: 0,
                SourceSolutions: agg.Solutions.OrderBy(x => x, StringComparer.OrdinalIgnoreCase).ToList(),
                Reason: $"目标全量包中该实体设置为「{targetBehaviorLabel}」，而来源子包包含全部子组件，建议重新添加以升级范围。"));
        }

        // 7. 构建 MISSING 与 COVERED_BY_ROOT 列表（严格执行 Command/Ribbon 防漏硬规则）
        foreach (var key in missingKeys)
        {
            var agg = sourceUnion[key];
            resolvedMap.TryGetValue(key, out var resolved);

            var logicalName = ComponentTypes.GetLogicalName(key.Item1, dynamicDefMap);
            var typeName = ComponentTypes.GetTypeName(key.Item1, dynamicDefMap);
            var isCommandOrRibbon = ComponentTypes.IsCommandOrRibbon(key.Item1, logicalName);
            var badge = ComponentTypes.GetSpecialBadge(key.Item1, logicalName);

            // 严格白名单 + 非 Command/Ribbon + 明确解析出所属实体 + 目标全量包已全量包含该实体
            var isCoveredByRoot = !isCommandOrRibbon
                                  && ComponentTypes.IsEligibleForRootEntityCoverage(key.Item1, logicalName)
                                  && resolved?.ParentEntityMetadataId is Guid parentEntityId
                                  && targetFullEntities.Contains(parentEntityId);

            if (isCoveredByRoot)
            {
                var parentDesc = string.IsNullOrWhiteSpace(resolved!.ParentEntityDisplayName)
                    ? resolved.ParentEntityLogicalName
                    : $"{resolved.ParentEntityDisplayName} ({resolved.ParentEntityLogicalName})";

                coveredItems.Add(new DiffItem(
                    Key: FormatKey(key.Item1, key.Item2),
                    ObjectId: key.Item2,
                    ComponentType: key.Item1,
                    ComponentTypeName: typeName,
                    ComponentLogicalName: logicalName,
                    DisplayName: resolved.DisplayName,
                    SchemaName: resolved.SchemaName,
                    Category: DiffCategory.CoveredByRoot,
                    DefaultSelected: false,
                    IsCommandOrRibbon: false,
                    SpecialBadge: null,
                    ParentEntityLogicalName: resolved.ParentEntityLogicalName,
                    ParentEntityDisplayName: resolved.ParentEntityDisplayName,
                    ParentEntityMetadataId: resolved.ParentEntityMetadataId,
                    ExtraDetail: resolved.ExtraDetail,
                    TargetRootBehavior: 0,
                    SourceRootBehavior: agg.BestRootBehavior,
                    RecommendedBehavior: 0,
                    SourceSolutions: agg.Solutions.OrderBy(x => x, StringComparer.OrdinalIgnoreCase).ToList(),
                    Reason: $"所属实体 {parentDesc} 在目标全量包中已包含全部子组件 (rootcomponentbehavior = 0)"));
            }
            else
            {
                var recommendedBehavior = key.Item1 == ComponentTypes.Entity
                    ? (agg.BestRootBehavior ?? 0)
                    : 0;

                var reason = isCommandOrRibbon
                    ? (ComponentTypes.IsModernCommand(logicalName)
                        ? "Online Command 按钮是独立 Solution 组件，即使实体已勾选包含全部子组件也必须显式加入全量包。"
                        : "经典 RibbonCustomization 是独立组件，必须显式加入全量包以防按钮丢失。")
                    : null;

                missingItems.Add(new DiffItem(
                    Key: FormatKey(key.Item1, key.Item2),
                    ObjectId: key.Item2,
                    ComponentType: key.Item1,
                    ComponentTypeName: typeName,
                    ComponentLogicalName: logicalName,
                    DisplayName: resolved?.DisplayName ?? $"{typeName} ({key.Item2:D})",
                    SchemaName: resolved?.SchemaName,
                    Category: DiffCategory.Missing,
                    DefaultSelected: true,
                    IsCommandOrRibbon: isCommandOrRibbon,
                    SpecialBadge: badge,
                    ParentEntityLogicalName: resolved?.ParentEntityLogicalName,
                    ParentEntityDisplayName: resolved?.ParentEntityDisplayName,
                    ParentEntityMetadataId: resolved?.ParentEntityMetadataId,
                    ExtraDetail: resolved?.ExtraDetail,
                    TargetRootBehavior: null,
                    SourceRootBehavior: agg.BestRootBehavior,
                    RecommendedBehavior: recommendedBehavior,
                    SourceSolutions: agg.Solutions.OrderBy(x => x, StringComparer.OrdinalIgnoreCase).ToList(),
                    Reason: reason));
            }
        }

        // 排序：Command/Ribbon 靠前方便重点核对，再按类型与名称排序
        missingItems = missingItems
            .OrderByDescending(i => i.IsCommandOrRibbon)
            .ThenBy(i => i.ComponentType)
            .ThenBy(i => i.DisplayName, StringComparer.OrdinalIgnoreCase)
            .ToList();

        upgradeItems = upgradeItems
            .OrderBy(i => i.DisplayName, StringComparer.OrdinalIgnoreCase)
            .ToList();

        coveredItems = coveredItems
            .OrderBy(i => i.ParentEntityLogicalName, StringComparer.OrdinalIgnoreCase)
            .ThenBy(i => i.ComponentType)
            .ThenBy(i => i.DisplayName, StringComparer.OrdinalIgnoreCase)
            .ToList();

        var cmdCount = missingItems.Count(i => i.IsCommandOrRibbon);

        return new DiffResult(
            ComputedAt: DateTimeOffset.Now,
            OrgUrl: orgUrl,
            ApiVersion: apiVersion,
            TargetSolution: targetSolution,
            SourceSolutions: sourceSolutions,
            TargetComponentCount: targetMap.Count,
            SourceUnionComponentCount: sourceUnion.Count,
            MissingItems: missingItems,
            BehaviorUpgradeItems: upgradeItems,
            CoveredByRootItems: coveredItems,
            CommandOrRibbonCount: cmdCount,
            Warnings: warnings,
            IsDemo: false);
    }

    public static string FormatKey(int componentType, Guid objectId)
        => $"{componentType}:{objectId.ToString("D").ToLowerInvariant()}";

    public static Dictionary<(int ComponentType, Guid ObjectId), Guid> ExtractParentEntityHints(
        IReadOnlyList<SolutionComponentRow> targetComponents,
        IReadOnlyList<(string SolutionUniqueName, IReadOnlyList<SolutionComponentRow> Components)> sourceComponentSets)
    {
        var hints = new Dictionary<(int ComponentType, Guid ObjectId), Guid>();

        static void Collect(IReadOnlyList<SolutionComponentRow> rows, Dictionary<(int, Guid), Guid> map)
        {
            if (rows.Count == 0) return;

            var entityBySolCompId = new Dictionary<Guid, Guid>();
            foreach (var r in rows)
            {
                if (r.ComponentType == ComponentTypes.Entity
                    && r.SolutionComponentId != Guid.Empty
                    && r.ObjectId != Guid.Empty)
                {
                    entityBySolCompId[r.SolutionComponentId] = r.ObjectId;
                }
            }

            if (entityBySolCompId.Count == 0) return;

            foreach (var r in rows)
            {
                if (r.ComponentType == ComponentTypes.Entity) continue;
                if (r.RootSolutionComponentId is { } rootId
                    && rootId != Guid.Empty
                    && entityBySolCompId.TryGetValue(rootId, out var entityMetaId))
                {
                    map.TryAdd((r.ComponentType, r.ObjectId), entityMetaId);
                }
            }
        }

        foreach (var (_, components) in sourceComponentSets)
            Collect(components, hints);
        Collect(targetComponents, hints);

        return hints;
    }

    public static string DescribeRootBehavior(int? behavior) => behavior switch
    {
        0 => "包含全部子组件 (0)",
        1 => "不含子组件 (1)",
        2 => "仅外壳元数据 (2)",
        null => "未知",
        _ => $"自定义 ({behavior})"
    };

    private sealed class SourceAggregate(int componentType, Guid objectId)
    {
        public int ComponentType { get; } = componentType;
        public Guid ObjectId { get; } = objectId;
        public HashSet<string> Solutions { get; } = new(StringComparer.OrdinalIgnoreCase);
        public int? BestRootBehavior { get; private set; }

        public void AddSource(string solutionUniqueName, int? rootBehavior)
        {
            Solutions.Add(solutionUniqueName);
            if (rootBehavior is not null)
            {
                if (BestRootBehavior is null || rootBehavior.Value < BestRootBehavior.Value)
                    BestRootBehavior = rootBehavior.Value;
            }
        }
    }
}
