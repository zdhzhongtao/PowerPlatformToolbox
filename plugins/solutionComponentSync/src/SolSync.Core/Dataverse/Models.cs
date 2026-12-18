namespace SolSync.Core.Dataverse;

/// <summary>
/// 连接验证结果（WhoAmI + 探测到的 API 版本与组织信息）。
/// </summary>
public sealed record ConnectionInfo(
    string OrgUrl,
    string ApiVersion,
    string EnvironmentType, // "Online" | "OnPremises"
    string AuthModeLabel,
    string? CloudName,
    Guid UserId,
    Guid OrganizationId,
    string? OrganizationName,
    string? UserFullName,
    string? UserDomainName,
    bool SupportsComponentDefinitions,
    bool SupportsRootComponentBehavior,
    bool SupportsDoNotIncludeSubcomponents);

/// <summary>
/// Dataverse Solution 摘要信息。
/// </summary>
public sealed record SolutionInfo(
    Guid SolutionId,
    string UniqueName,
    string FriendlyName,
    string? Version,
    bool IsManaged,
    bool IsVisible,
    DateTimeOffset? ModifiedOn,
    string? PublisherName = null);

/// <summary>
/// solutioncomponents 表中的一行记录。
/// </summary>
public sealed record SolutionComponentRow(
    Guid SolutionComponentId,
    Guid ObjectId,
    int ComponentType,
    int? RootComponentBehavior,
    bool? IsMetadata,
    Guid? RootSolutionComponentId = null);

/// <summary>
/// solutioncomponentdefinitions 动态组件定义（Online 存在，OP 可能 404）。
/// </summary>
public sealed record ComponentDefinitionInfo(
    int ObjectTypeCode,
    string Name,
    string PrimaryEntityName,
    string? LogicalName = null);

/// <summary>
/// 实体元数据摘要（来自 EntityDefinitions）。
/// </summary>
public sealed record EntityMetadataInfo(
    Guid MetadataId,
    string LogicalName,
    string? SchemaName,
    string? DisplayName,
    int? ObjectTypeCode,
    string? EntitySetName = null,
    string? PrimaryNameAttribute = null);

/// <summary>
/// 组件名称解析结果。
/// </summary>
public sealed record ResolvedComponentInfo(
    Guid ObjectId,
    int ComponentType,
    string DisplayName,
    string? SchemaName,
    Guid? ParentEntityMetadataId = null,
    string? ParentEntityLogicalName = null,
    string? ParentEntityDisplayName = null,
    string? ExtraDetail = null,
    bool Resolved = true);

/// <summary>
/// 差异项分类。
/// </summary>
public enum DiffCategory
{
    /// <summary>缺失待添加（默认勾选）</summary>
    Missing,
    /// <summary>实体包含范围不足：主包为 1/2，来源包为 0（默认勾选并高亮）</summary>
    BehaviorUpgrade,
    /// <summary>已被全量实体包含的 8 类传统子组件（默认折叠且不勾选）</summary>
    CoveredByRoot
}

/// <summary>
/// 单个组件差异记录。
/// </summary>
public sealed record DiffItem(
    string Key,
    Guid ObjectId,
    int ComponentType,
    string ComponentTypeName,
    string? ComponentLogicalName,
    string DisplayName,
    string? SchemaName,
    DiffCategory Category,
    bool DefaultSelected,
    bool IsCommandOrRibbon,
    string? SpecialBadge,
    string? ParentEntityLogicalName,
    string? ParentEntityDisplayName,
    Guid? ParentEntityMetadataId,
    string? ExtraDetail,
    int? TargetRootBehavior,
    int? SourceRootBehavior,
    int RecommendedBehavior,
    IReadOnlyList<string> SourceSolutions,
    string? Reason);

/// <summary>
/// Solution 差集比对完整结果。
/// </summary>
public sealed record DiffResult(
    DateTimeOffset ComputedAt,
    string OrgUrl,
    string ApiVersion,
    SolutionInfo TargetSolution,
    IReadOnlyList<SolutionInfo> SourceSolutions,
    int TargetComponentCount,
    int SourceUnionComponentCount,
    IReadOnlyList<DiffItem> MissingItems,
    IReadOnlyList<DiffItem> BehaviorUpgradeItems,
    IReadOnlyList<DiffItem> CoveredByRootItems,
    int CommandOrRibbonCount,
    IReadOnlyList<string> Warnings,
    bool IsDemo = false);

/// <summary>
/// 单个待添加到全量包的同步项。
/// </summary>
public sealed record SyncItemRequest(
    Guid ObjectId,
    int ComponentType,
    string? ComponentTypeName,
    string? DisplayName,
    string? ComponentLogicalName,
    bool IsCommandOrRibbon,
    int? RecommendedBehavior = null);

/// <summary>
/// 单条组件添加执行结果。
/// </summary>
public sealed record SyncItemResult(
    string Key,
    Guid ObjectId,
    int ComponentType,
    string ComponentTypeName,
    string DisplayName,
    int Phase,
    string PhaseName,
    string Status, // "PENDING" | "RUNNING" | "ADDED" | "FAILED"
    string? Error,
    string? DiagnosticHint,
    DateTimeOffset? CompletedAt,
    int Attempts = 0);

/// <summary>
/// AddSolutionComponent 调用参数。
/// </summary>
public sealed record AddSolutionComponentRequest(
    Guid ComponentId,
    int ComponentType,
    string SolutionUniqueName,
    bool AddRequiredComponents,
    bool DoNotIncludeSubcomponents);

/// <summary>
/// Solution 标识解析（纯解析输出）。
/// </summary>
public enum SolutionIdentifierKind
{
    Guid,
    UniqueName
}

public sealed record ParsedSolutionIdentifier(
    string RawInput,
    SolutionIdentifierKind Kind,
    Guid? SolutionId,
    string? Name,
    string SourcePattern);

/// <summary>
/// Solution 批量解析结果项（查库后）。
/// </summary>
public sealed record ResolvedSolutionItem(
    string RawInput,
    bool Found,
    SolutionInfo? Solution,
    string? SourcePattern,
    string? Error);
