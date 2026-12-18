using System.Text.Json;

namespace SolSync.Core.Dataverse;

/// <summary>
/// Dataverse Web API 统一抽象接口（便于 Mock 单元测试与 Online / OP 透明切换）。
/// </summary>
public interface IDataverseApi : IDisposable
{
    ConnectionInfo? ConnectionInfo { get; }

    Task<ConnectionInfo> ConnectAndProbeAsync(CancellationToken ct = default);

    Task<IReadOnlyList<SolutionInfo>> SearchSolutionsAsync(
        string? query,
        bool unmanagedOnly,
        int top = 30,
        CancellationToken ct = default);

    Task<SolutionInfo?> GetSolutionByIdAsync(Guid solutionId, CancellationToken ct = default);

    Task<SolutionInfo?> GetSolutionByUniqueNameAsync(string uniqueName, CancellationToken ct = default);

    Task<SolutionInfo?> GetSolutionByFriendlyNameAsync(string friendlyName, CancellationToken ct = default);

    Task<IReadOnlyList<SolutionComponentRow>> GetSolutionComponentsAsync(Guid solutionId, CancellationToken ct = default);

    /// <summary>
    /// 查询 solutioncomponentdefinitions（Online 动态类型定义，如 appaction）。
    /// OP 本地版返回 404 时静默返回空列表，不抛异常。
    /// </summary>
    Task<IReadOnlyList<ComponentDefinitionInfo>> GetComponentDefinitionsAsync(CancellationToken ct = default);

    /// <summary>
    /// 查询 EntityDefinitions 元数据（会话内缓存）。
    /// </summary>
    Task<IReadOnlyList<EntityMetadataInfo>> GetEntityDefinitionsAsync(CancellationToken ct = default);

    /// <summary>
    /// 通用 OData GET 查询，完整跟随 @odata.nextLink 分页。
    /// </summary>
    Task<IReadOnlyList<JsonElement>> GetPagedCollectionAsync(string relativeUrl, CancellationToken ct = default);

    /// <summary>
    /// 通用 OData 单对象 GET 查询（404 返回 null）。
    /// </summary>
    Task<JsonElement?> GetSingleAsync(string relativeUrl, CancellationToken ct = default);

    /// <summary>
    /// 调用 AddSolutionComponent Action（只增不删）。
    /// </summary>
    Task AddSolutionComponentAsync(AddSolutionComponentRequest request, CancellationToken ct = default);

    /// <summary>清除会话内元数据缓存（EntityDefinitions / ComponentDefinitions）。</summary>
    void ClearMetadataCache();
}
