using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using SolSync.Core.Common;
using SolSync.Core.Connection;

namespace SolSync.Core.Dataverse;

/// <summary>
/// 统一 Dataverse Web API 客户端：
/// - 支持 Online (Bearer Token / ServiceClient) 与 OP 本地版 (NTLM / Kerberos / ADFS)
/// - 自动探测 Web API 版本：v9.2 → v9.1 → v9.0 → v8.2
/// - 自动兼容 v8.2 与 OP 差异（solutioncomponents 字段、solutioncomponentdefinitions 404 降级、AddSolutionComponent 参数）
/// - 自动跟随 @odata.nextLink 分页
/// - 遇 429 / 503 自动退避重试（尊重 Retry-After）
/// - 会话级缓存 EntityDefinitions 与 ComponentDefinitions
/// </summary>
public sealed class WebApiDataverseClient : IDataverseApi
{
    public static readonly string[] ProbeVersions = ["v9.2", "v9.1", "v9.0", "v8.2"];

    private readonly ConnectionSpec _spec;
    private readonly HttpClient _http;
    private readonly bool _ownsHttpClient;
    private readonly Func<CancellationToken, Task<string>>? _tokenProvider;
    private readonly IDisposable? _extraDisposable;
    private readonly int _maxRetries;
    private readonly Func<TimeSpan, CancellationToken, Task> _delayAsync;

    private readonly SemaphoreSlim _cacheLock = new(1, 1);
    private IReadOnlyList<ComponentDefinitionInfo>? _componentDefsCache;
    private IReadOnlyList<EntityMetadataInfo>? _entityDefsCache;
    private volatile string? _solutionComponentsSelectCache;

    public ConnectionInfo? ConnectionInfo { get; private set; }

    public WebApiDataverseClient(
        ConnectionSpec spec,
        HttpClient httpClient,
        Func<CancellationToken, Task<string>>? tokenProvider = null,
        bool ownsHttpClient = true,
        IDisposable? extraDisposable = null,
        int maxRetries = 4,
        Func<TimeSpan, CancellationToken, Task>? delayAsync = null,
        ConnectionInfo? preloadedConnectionInfo = null)
    {
        _spec = spec;
        _http = httpClient;
        _tokenProvider = tokenProvider;
        _ownsHttpClient = ownsHttpClient;
        _extraDisposable = extraDisposable;
        _maxRetries = Math.Max(0, maxRetries);
        _delayAsync = delayAsync ?? ((d, ct) => Task.Delay(d, ct));
        ConnectionInfo = preloadedConnectionInfo;
    }

    public async Task<ConnectionInfo> ConnectAndProbeAsync(CancellationToken ct = default)
    {
        if (ConnectionInfo is not null)
            return ConnectionInfo;

        string? detectedVersion = null;
        JsonElement? whoAmI = null;
        Exception? lastError = null;
        HttpStatusCode? lastStatus = null;
        string? lastBody = null;

        foreach (var ver in ProbeVersions)
        {
            var url = BuildApiUrl(ver, "WhoAmI");
            try
            {
                using var resp = await SendWithRetryAsync(HttpMethod.Get, url, null, null, ct);
                var body = await resp.Content.ReadAsStringAsync(ct);

                if (resp.IsSuccessStatusCode)
                {
                    using var doc = JsonDocument.Parse(body);
                    whoAmI = doc.RootElement.Clone();
                    detectedVersion = ver;
                    break;
                }

                lastStatus = resp.StatusCode;
                lastBody = body;

                // 404 表示该版本路径不存在，继续向下探测低版本；其他如 401/403 直接终止并给出精准诊断
                if (resp.StatusCode != HttpStatusCode.NotFound)
                {
                    var hint = ErrorDiagnostics.BuildHint(null, resp.StatusCode, body, _spec.IsOnPremises, _spec.OrgUrl, _spec.Cloud.Name);
                    throw new ConnectionFailedException(
                        $"连接测试失败（HTTP {(int)resp.StatusCode} {resp.StatusCode}）：{ExtractODataError(body)}",
                        hint);
                }
            }
            catch (ConnectionFailedException)
            {
                throw;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                lastError = ex;
                // 网络/证书/认证异常无需尝试更低版本
                var hint = ErrorDiagnostics.BuildHint(ex, lastStatus, lastBody, _spec.IsOnPremises, _spec.OrgUrl, _spec.Cloud.Name);
                throw new ConnectionFailedException(
                    $"连接测试失败：{ErrorDiagnostics.DescribeExceptionChain(ex)}",
                    hint,
                    ex);
            }
        }

        if (detectedVersion is null || whoAmI is null)
        {
            var hint = ErrorDiagnostics.BuildHint(lastError, lastStatus ?? HttpStatusCode.NotFound, lastBody, _spec.IsOnPremises, _spec.OrgUrl, _spec.Cloud.Name);
            throw new ConnectionFailedException(
                $"无法在 {_spec.OrgUrl} 探测到支持的 Dataverse Web API 版本（已尝试 {string.Join(", ", ProbeVersions)}）。",
                hint,
                lastError);
        }

        var userId = GetGuid(whoAmI.Value, "UserId");
        var orgId = GetGuid(whoAmI.Value, "OrganizationId");
        var isV82 = detectedVersion.Equals("v8.2", StringComparison.OrdinalIgnoreCase);

        // 先写入基础 ConnectionInfo，方便后续元数据探测复用 ApiVersion
        ConnectionInfo = new ConnectionInfo(
            OrgUrl: _spec.OrgUrl,
            ApiVersion: detectedVersion,
            EnvironmentType: _spec.EnvironmentType,
            AuthModeLabel: AuthModeText.Describe(_spec.AuthMode),
            CloudName: _spec.IsOnPremises ? "On-Premises" : _spec.Cloud.Name,
            UserId: userId,
            OrganizationId: orgId,
            OrganizationName: null,
            UserFullName: null,
            UserDomainName: null,
            SupportsComponentDefinitions: false,
            SupportsRootComponentBehavior: !isV82,
            SupportsDoNotIncludeSubcomponents: !isV82);

        // 并行尽力获取用户名、组织名与 solutioncomponentdefinitions 探测（均非致命）
        async Task<(string? FullName, string? DomainName)> FetchUserAsync()
        {
            if (userId == Guid.Empty) return (null, null);
            try
            {
                var u = await GetSingleAsync($"systemusers({userId:D})?$select=fullname,domainname", ct);
                if (u is not null)
                    return (GetString(u.Value, "fullname"), GetString(u.Value, "domainname"));
            }
            catch { /* 非致命，部分权限受限账号可能无法读 systemuser */ }
            return (null, null);
        }

        async Task<string?> FetchOrgAsync()
        {
            if (orgId == Guid.Empty) return null;
            try
            {
                var o = await GetSingleAsync($"organizations({orgId:D})?$select=name", ct);
                if (o is not null)
                    return GetString(o.Value, "name");
            }
            catch { /* 非致命 */ }
            return null;
        }

        async Task<bool> ProbeCompDefsAsync()
        {
            try
            {
                using var defResp = await SendWithRetryAsync(HttpMethod.Get, BuildApiUrl(detectedVersion, "solutioncomponentdefinitions?$top=1&$select=objecttypecode"), null, null, ct);
                return defResp.IsSuccessStatusCode;
            }
            catch
            {
                return false;
            }
        }

        var userTask = FetchUserAsync();
        var orgTask = FetchOrgAsync();
        var compDefsTask = ProbeCompDefsAsync();
        await Task.WhenAll(userTask, orgTask, compDefsTask);

        var (userFullName, userDomainName) = await userTask;
        var orgName = await orgTask;
        var supportsCompDefs = await compDefsTask;

        ConnectionInfo = ConnectionInfo with
        {
            OrganizationName = orgName,
            UserFullName = userFullName,
            UserDomainName = userDomainName,
            SupportsComponentDefinitions = supportsCompDefs
        };

        return ConnectionInfo;
    }

    public async Task<IReadOnlyList<SolutionInfo>> SearchSolutionsAsync(
        string? query,
        bool unmanagedOnly,
        int top = 30,
        CancellationToken ct = default)
    {
        EnsureConnected();
        var filters = new List<string> { "isvisible eq true" };
        if (unmanagedOnly)
        {
            filters.Add("ismanaged eq false");
            filters.Add("uniquename ne 'Default'");
            filters.Add("uniquename ne 'Active'");
            filters.Add("uniquename ne 'Basic'");
        }

        if (!string.IsNullOrWhiteSpace(query))
        {
            var escaped = EscapeODataString(query.Trim());
            filters.Add($"(contains(uniquename,'{escaped}') or contains(friendlyname,'{escaped}'))");
        }

        var clampedTop = Math.Clamp(top, 1, 100);
        var rel = $"solutions?$select=solutionid,uniquename,friendlyname,version,ismanaged,isvisible,modifiedon"
                  + $"&$filter={Uri.EscapeDataString(string.Join(" and ", filters))}"
                  + $"&$orderby=modifiedon%20desc&$top={clampedTop}";

        // 单页即可（$top 限制），直接读一次避免拉满全部
        var items = await GetSinglePageCollectionAsync(rel, ct);
        return items.Select(ParseSolution).Where(s => s.SolutionId != Guid.Empty).ToList();
    }

    public async Task<SolutionInfo?> GetSolutionByIdAsync(Guid solutionId, CancellationToken ct = default)
    {
        EnsureConnected();
        var el = await GetSingleAsync($"solutions({solutionId:D})?$select=solutionid,uniquename,friendlyname,version,ismanaged,isvisible,modifiedon", ct);
        return el is null ? null : ParseSolution(el.Value);
    }

    public async Task<SolutionInfo?> GetSolutionByUniqueNameAsync(string uniqueName, CancellationToken ct = default)
    {
        EnsureConnected();
        var escaped = EscapeODataString(uniqueName.Trim());
        var rel = $"solutions?$select=solutionid,uniquename,friendlyname,version,ismanaged,isvisible,modifiedon"
                  + $"&$filter={Uri.EscapeDataString($"uniquename eq '{escaped}'")}&$top=1";
        var items = await GetSinglePageCollectionAsync(rel, ct);
        return items.Count > 0 ? ParseSolution(items[0]) : null;
    }

    public async Task<SolutionInfo?> GetSolutionByFriendlyNameAsync(string friendlyName, CancellationToken ct = default)
    {
        EnsureConnected();
        var escaped = EscapeODataString(friendlyName.Trim());
        var rel = $"solutions?$select=solutionid,uniquename,friendlyname,version,ismanaged,isvisible,modifiedon"
                  + $"&$filter={Uri.EscapeDataString($"friendlyname eq '{escaped}' and isvisible eq true")}&$top=1";
        var items = await GetSinglePageCollectionAsync(rel, ct);
        return items.Count > 0 ? ParseSolution(items[0]) : null;
    }

    public async Task<IReadOnlyList<SolutionComponentRow>> GetSolutionComponentsAsync(Guid solutionId, CancellationToken ct = default)
    {
        EnsureConnected();
        var info = ConnectionInfo!;

        // 渐进式字段集：
        // - rootsolutioncomponentid 在 Microsoft.Dynamics.CRM.solutioncomponent 上是 Edm.Guid（非 Lookup，不是 _rootsolutioncomponentid_value）
        // - v8.2 不包含 rootcomponentbehavior / ismetadata；部分 OP 环境可能缺 ismetadata 或 rootsolutioncomponentid
        // - 遇 HTTP 400 自动逐级降级，并在客户端会话内缓存已验证可用的字段集，避免每个 Solution 重复试探
        string[] defaultCandidates = info.SupportsRootComponentBehavior
            ?
            [
                "solutioncomponentid,objectid,componenttype,rootcomponentbehavior,ismetadata,rootsolutioncomponentid",
                "solutioncomponentid,objectid,componenttype,rootcomponentbehavior,rootsolutioncomponentid",
                "solutioncomponentid,objectid,componenttype,rootcomponentbehavior",
                "solutioncomponentid,objectid,componenttype"
            ]
            :
            [
                "solutioncomponentid,objectid,componenttype,rootsolutioncomponentid",
                "solutioncomponentid,objectid,componenttype"
            ];

        var cached = _solutionComponentsSelectCache;
        var candidates = cached is not null
            ? new[] { cached }.Concat(defaultCandidates.Where(c => !string.Equals(c, cached, StringComparison.Ordinal))).ToArray()
            : defaultCandidates;

        IReadOnlyList<JsonElement>? rows = null;
        for (var i = 0; i < candidates.Length; i++)
        {
            var selectFields = candidates[i];
            var rel = $"solutioncomponents?$select={selectFields}&$filter=_solutionid_value%20eq%20{solutionId:D}";
            try
            {
                rows = await GetPagedCollectionAsync(rel, ct);
                _solutionComponentsSelectCache = selectFields;
                break;
            }
            catch (DataverseApiException ex) when (ex.StatusCode == HttpStatusCode.BadRequest && i < candidates.Length - 1)
            {
                // 当前环境不支持该字段组合，继续尝试更精简的字段集
            }
        }

        rows ??= [];

        var result = new List<SolutionComponentRow>(rows.Count);
        foreach (var row in rows)
        {
            var objectId = GetGuid(row, "objectid");
            var compType = GetInt(row, "componenttype");
            if (objectId == Guid.Empty || compType is null)
                continue;

            result.Add(new SolutionComponentRow(
                SolutionComponentId: GetGuid(row, "solutioncomponentid"),
                ObjectId: objectId,
                ComponentType: compType.Value,
                RootComponentBehavior: GetInt(row, "rootcomponentbehavior"),
                IsMetadata: GetBool(row, "ismetadata"),
                RootSolutionComponentId: GetNullableGuid(row, "rootsolutioncomponentid")));
        }

        return result;
    }

    public async Task<IReadOnlyList<ComponentDefinitionInfo>> GetComponentDefinitionsAsync(CancellationToken ct = default)
    {
        EnsureConnected();
        if (_componentDefsCache is not null)
            return _componentDefsCache;

        await _cacheLock.WaitAsync(ct);
        try
        {
            if (_componentDefsCache is not null)
                return _componentDefsCache;

            if (!ConnectionInfo!.SupportsComponentDefinitions)
            {
                _componentDefsCache = [];
                return _componentDefsCache;
            }

            try
            {
                var rel = "solutioncomponentdefinitions?$select=objecttypecode,name,primaryentityname";
                var rows = await GetPagedCollectionAsync(rel, ct);
                var list = new List<ComponentDefinitionInfo>(rows.Count);
                foreach (var row in rows)
                {
                    var otc = GetInt(row, "objecttypecode");
                    var primaryEntity = GetString(row, "primaryentityname");
                    var name = GetString(row, "name") ?? primaryEntity;
                    if (otc is null || string.IsNullOrWhiteSpace(primaryEntity))
                        continue;

                    list.Add(new ComponentDefinitionInfo(otc.Value, name ?? primaryEntity, primaryEntity, primaryEntity));
                }

                _componentDefsCache = list;
                return _componentDefsCache;
            }
            catch (DataverseApiException ex) when (ex.StatusCode is HttpStatusCode.NotFound
                                                       or HttpStatusCode.BadRequest
                                                       or HttpStatusCode.Forbidden
                                                       or HttpStatusCode.InternalServerError)
            {
                // OP 环境无此表或权限/版本不支持时静默降级为内置静态组件类型字典
                _componentDefsCache = [];
                return _componentDefsCache;
            }
        }
        finally
        {
            _cacheLock.Release();
        }
    }

    public async Task<IReadOnlyList<EntityMetadataInfo>> GetEntityDefinitionsAsync(CancellationToken ct = default)
    {
        EnsureConnected();
        if (_entityDefsCache is not null)
            return _entityDefsCache;

        await _cacheLock.WaitAsync(ct);
        try
        {
            if (_entityDefsCache is not null)
                return _entityDefsCache;

            var rel = "EntityDefinitions?$select=MetadataId,LogicalName,SchemaName,DisplayName,ObjectTypeCode,EntitySetName,PrimaryNameAttribute";
            var rows = await GetPagedCollectionAsync(rel, ct);
            var list = new List<EntityMetadataInfo>(rows.Count);
            foreach (var row in rows)
            {
                var metaId = GetGuid(row, "MetadataId");
                var logicalName = GetString(row, "LogicalName");
                if (metaId == Guid.Empty || string.IsNullOrWhiteSpace(logicalName))
                    continue;

                list.Add(new EntityMetadataInfo(
                    MetadataId: metaId,
                    LogicalName: logicalName,
                    SchemaName: GetString(row, "SchemaName"),
                    DisplayName: ExtractLocalizedLabel(row, "DisplayName"),
                    ObjectTypeCode: GetInt(row, "ObjectTypeCode"),
                    EntitySetName: GetString(row, "EntitySetName"),
                    PrimaryNameAttribute: GetString(row, "PrimaryNameAttribute")));
            }

            _entityDefsCache = list;
            return _entityDefsCache;
        }
        finally
        {
            _cacheLock.Release();
        }
    }

    public async Task<IReadOnlyList<JsonElement>> GetPagedCollectionAsync(string relativeUrl, CancellationToken ct = default)
    {
        EnsureConnected();
        var all = new List<JsonElement>();
        string? nextUrl = BuildApiUrl(ConnectionInfo!.ApiVersion, relativeUrl);
        var pageGuard = 0;

        while (!string.IsNullOrWhiteSpace(nextUrl) && pageGuard < 500)
        {
            pageGuard++;
            var headers = new Dictionary<string, string>
            {
                ["Prefer"] = "odata.maxpagesize=5000, odata.include-annotations=\"OData.Community.Display.V1.FormattedValue\""
            };
            using var resp = await SendWithRetryAsync(HttpMethod.Get, nextUrl, null, headers, ct);
            var body = await resp.Content.ReadAsStringAsync(ct);
            EnsureSuccess(resp, body, nextUrl);

            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("value", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in arr.EnumerateArray())
                    all.Add(item.Clone());
            }

            nextUrl = doc.RootElement.TryGetProperty("@odata.nextLink", out var link) && link.ValueKind == JsonValueKind.String
                ? link.GetString()
                : null;
        }

        return all;
    }

    public async Task<JsonElement?> GetSingleAsync(string relativeUrl, CancellationToken ct = default)
    {
        EnsureConnected();
        var url = BuildApiUrl(ConnectionInfo!.ApiVersion, relativeUrl);
        var headers = new Dictionary<string, string>
        {
            ["Prefer"] = "odata.include-annotations=\"OData.Community.Display.V1.FormattedValue\""
        };
        using var resp = await SendWithRetryAsync(HttpMethod.Get, url, null, headers, ct);
        if (resp.StatusCode == HttpStatusCode.NotFound)
            return null;

        var body = await resp.Content.ReadAsStringAsync(ct);
        EnsureSuccess(resp, body, url);
        if (string.IsNullOrWhiteSpace(body))
            return null;

        using var doc = JsonDocument.Parse(body);
        return doc.RootElement.Clone();
    }

    public async Task AddSolutionComponentAsync(AddSolutionComponentRequest request, CancellationToken ct = default)
    {
        EnsureConnected();
        var info = ConnectionInfo!;

        // 构造请求体：v8.2 自动省略 DoNotIncludeSubcomponents
        var payload = new Dictionary<string, object?>
        {
            ["ComponentId"] = request.ComponentId.ToString("D"),
            ["ComponentType"] = request.ComponentType,
            ["SolutionUniqueName"] = request.SolutionUniqueName,
            ["AddRequiredComponents"] = request.AddRequiredComponents
        };

        if (info.SupportsDoNotIncludeSubcomponents)
        {
            payload["DoNotIncludeSubcomponents"] = request.DoNotIncludeSubcomponents;
        }

        var json = JsonSerializer.Serialize(payload);
        var url = BuildApiUrl(info.ApiVersion, "AddSolutionComponent");
        using var resp = await SendWithRetryAsync(HttpMethod.Post, url, json, null, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);
        EnsureSuccess(resp, body, url);
    }

    public void ClearMetadataCache()
    {
        _componentDefsCache = null;
        _entityDefsCache = null;
        _solutionComponentsSelectCache = null;
    }

    private async Task<IReadOnlyList<JsonElement>> GetSinglePageCollectionAsync(string relativeUrl, CancellationToken ct)
    {
        var url = BuildApiUrl(ConnectionInfo!.ApiVersion, relativeUrl);
        using var resp = await SendWithRetryAsync(HttpMethod.Get, url, null, null, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);
        EnsureSuccess(resp, body, url);

        var list = new List<JsonElement>();
        using var doc = JsonDocument.Parse(body);
        if (doc.RootElement.TryGetProperty("value", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in arr.EnumerateArray())
                list.Add(item.Clone());
        }
        return list;
    }

    private async Task<HttpResponseMessage> SendWithRetryAsync(
        HttpMethod method,
        string url,
        string? jsonBody,
        Dictionary<string, string>? extraHeaders,
        CancellationToken ct)
    {
        for (var attempt = 0; ; attempt++)
        {
            using var req = new HttpRequestMessage(method, url);
            req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            req.Headers.TryAddWithoutValidation("OData-MaxVersion", "4.0");
            req.Headers.TryAddWithoutValidation("OData-Version", "4.0");

            if (extraHeaders is not null)
            {
                foreach (var kv in extraHeaders)
                    req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
            }

            if (_tokenProvider is not null)
            {
                var token = await _tokenProvider(ct);
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            }

            if (jsonBody is not null)
                req.Content = new StringContent(jsonBody, Encoding.UTF8, "application/json");

            var resp = await _http.SendAsync(req, ct);

            var isRetryable = resp.StatusCode == (HttpStatusCode)429
                              || resp.StatusCode == HttpStatusCode.ServiceUnavailable
                              || resp.StatusCode == HttpStatusCode.GatewayTimeout;

            if (!isRetryable || attempt >= _maxRetries)
                return resp;

            var delay = ComputeRetryDelay(resp, attempt);
            resp.Dispose();
            await _delayAsync(delay, ct);
        }
    }

    private static TimeSpan ComputeRetryDelay(HttpResponseMessage resp, int attempt)
    {
        if (resp.Headers.RetryAfter is { } ra)
        {
            if (ra.Delta is { } delta && delta > TimeSpan.Zero)
                return delta > TimeSpan.FromSeconds(60) ? TimeSpan.FromSeconds(60) : delta;
            if (ra.Date is { } date)
            {
                var diff = date - DateTimeOffset.UtcNow;
                if (diff > TimeSpan.Zero)
                    return diff > TimeSpan.FromSeconds(60) ? TimeSpan.FromSeconds(60) : diff;
            }
        }

        // 指数退避：1s, 2s, 4s, 8s
        var seconds = Math.Min(30, Math.Pow(2, attempt));
        return TimeSpan.FromSeconds(seconds);
    }

    private string BuildApiUrl(string apiVersion, string relativeOrAbsolute)
    {
        if (relativeOrAbsolute.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
            || relativeOrAbsolute.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            return relativeOrAbsolute;
        }

        var baseOrg = _spec.OrgUrl.TrimEnd('/');
        var rel = relativeOrAbsolute.TrimStart('/');
        return $"{baseOrg}/api/data/{apiVersion}/{rel}";
    }

    private void EnsureConnected()
    {
        if (ConnectionInfo is null)
            throw new InvalidOperationException("尚未建立 Dataverse 连接，请先测试连接。");
    }

    private void EnsureSuccess(HttpResponseMessage resp, string body, string? requestUrl = null)
    {
        if (resp.IsSuccessStatusCode)
            return;

        var msg = ExtractODataError(body);
        var hint = ErrorDiagnostics.BuildHint(null, resp.StatusCode, body, _spec.IsOnPremises, _spec.OrgUrl, _spec.Cloud.Name);
        throw new DataverseApiException(
            $"Dataverse Web API 返回 HTTP {(int)resp.StatusCode} ({resp.StatusCode})：{msg}",
            resp.StatusCode,
            hint,
            body,
            requestUrl: requestUrl ?? resp.RequestMessage?.RequestUri?.AbsoluteUri);
    }

    public static string ExtractODataError(string? body)
    {
        if (string.IsNullOrWhiteSpace(body))
            return "无详细响应体";
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("error", out var err)
                && err.TryGetProperty("message", out var msg)
                && msg.ValueKind == JsonValueKind.String)
            {
                return msg.GetString() ?? body;
            }
            if (doc.RootElement.TryGetProperty("Message", out var capMsg) && capMsg.ValueKind == JsonValueKind.String)
                return capMsg.GetString() ?? body;
        }
        catch { }

        return body.Length > 300 ? body[..300] + "…" : body;
    }

    private static SolutionInfo ParseSolution(JsonElement el) => new(
        SolutionId: GetGuid(el, "solutionid"),
        UniqueName: GetString(el, "uniquename") ?? string.Empty,
        FriendlyName: GetString(el, "friendlyname") ?? GetString(el, "uniquename") ?? string.Empty,
        Version: GetString(el, "version"),
        IsManaged: GetBool(el, "ismanaged") ?? false,
        IsVisible: GetBool(el, "isvisible") ?? true,
        ModifiedOn: GetDateTimeOffset(el, "modifiedon"));

    public static string EscapeODataString(string value) => value.Replace("'", "''");

    public static Guid GetGuid(JsonElement el, string prop)
        => el.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.String && Guid.TryParse(v.GetString(), out var g)
            ? g
            : Guid.Empty;

    public static Guid? GetNullableGuid(JsonElement el, string prop)
    {
        var g = GetGuid(el, prop);
        return g == Guid.Empty ? null : g;
    }

    public static string? GetString(JsonElement el, string prop)
        => el.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    public static string? GetFormattedValue(JsonElement el, string prop)
        => GetString(el, $"{prop}@OData.Community.Display.V1.FormattedValue");

    public static int? GetInt(JsonElement el, string prop)
    {
        if (!el.TryGetProperty(prop, out var v)) return null;
        if (v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var i)) return i;
        if (v.ValueKind == JsonValueKind.String && int.TryParse(v.GetString(), out var s)) return s;
        return null;
    }

    public static bool? GetBool(JsonElement el, string prop)
    {
        if (!el.TryGetProperty(prop, out var v)) return null;
        return v.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => null
        };
    }

    public static DateTimeOffset? GetDateTimeOffset(JsonElement el, string prop)
        => el.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.String && DateTimeOffset.TryParse(v.GetString(), out var d)
            ? d
            : null;

    public static string? ExtractLocalizedLabel(JsonElement el, string prop)
    {
        if (!el.TryGetProperty(prop, out var labelObj) || labelObj.ValueKind != JsonValueKind.Object)
            return null;

        if (labelObj.TryGetProperty("UserLocalizedLabel", out var ull)
            && ull.ValueKind == JsonValueKind.Object
            && ull.TryGetProperty("Label", out var lbl)
            && lbl.ValueKind == JsonValueKind.String
            && !string.IsNullOrWhiteSpace(lbl.GetString()))
        {
            return lbl.GetString();
        }

        if (labelObj.TryGetProperty("LocalizedLabels", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in arr.EnumerateArray())
            {
                if (item.TryGetProperty("Label", out var l) && l.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(l.GetString()))
                    return l.GetString();
            }
        }

        return null;
    }

    public void Dispose()
    {
        if (_ownsHttpClient)
            _http.Dispose();
        _extraDisposable?.Dispose();
        _cacheLock.Dispose();
    }
}
