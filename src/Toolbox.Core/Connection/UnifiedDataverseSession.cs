using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.PowerPlatform.Dataverse.Client;
using Toolbox.Core.Auth;
using Toolbox.Core.Common;

namespace Toolbox.Core.Connection;

/// <summary>
/// 一个已建立认证的活跃环境会话：
/// - 统一封装 Online（MSAL / ServiceClient / AccessToken）与 OP（NTLM/Kerberos SSPI / ADFS IFD）
/// - 自动探测 Dataverse Web API 版本（v9.2 → v9.1 → v9.0 → v8.2）
/// - 统一提供 Dataverse Web API 请求、Power Automate API 请求、按需 Token 签发、429/503 自动退避重试
/// </summary>
public sealed class UnifiedDataverseSession : IDisposable
{
    public static readonly string[] ProbeVersions = ["v9.2", "v9.1", "v9.0", "v8.2", "v8.1", "v8.0"];
    internal static readonly TimeSpan TokenRefreshBuffer = TimeSpan.FromMinutes(2);

    private readonly HttpClient _http;
    private readonly Func<string, bool, CancellationToken, Task<TokenAcquisitionResult>>? _tokenProvider;
    private readonly IDisposable? _extraDisposable;
    private readonly int _maxRetries;
    private readonly Func<DateTimeOffset> _utcNow;
    private readonly ConcurrentDictionary<string, CachedTokenEntry> _tokenCache = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _tokenLocks = new(StringComparer.OrdinalIgnoreCase);

    private sealed record CachedTokenEntry(string AccessToken, DateTimeOffset ExpiresOn, string? HomeAccountId, string? Username);

    public string ProfileId { get; }
    public string ProfileName { get; }
    public ConnectionSpec Spec { get; }
    public ConnectionInfo Info { get; private set; }
    public string? HomeAccountId { get; private set; }

    private UnifiedDataverseSession(
        string profileId,
        string profileName,
        ConnectionSpec spec,
        HttpClient http,
        Func<string, bool, CancellationToken, Task<TokenAcquisitionResult>>? tokenProvider,
        IDisposable? extraDisposable,
        ConnectionInfo info,
        string? homeAccountId,
        TokenAcquisitionResult? initialDataverseToken = null,
        int maxRetries = 4,
        Func<DateTimeOffset>? utcNow = null)
    {
        ProfileId = profileId;
        ProfileName = profileName;
        Spec = spec;
        _http = http;
        _tokenProvider = tokenProvider;
        _extraDisposable = extraDisposable;
        Info = info;
        HomeAccountId = homeAccountId;
        _maxRetries = maxRetries;
        _utcNow = utcNow ?? (static () => DateTimeOffset.UtcNow);

        if (initialDataverseToken is not null && !string.IsNullOrWhiteSpace(initialDataverseToken.AccessToken))
        {
            _tokenCache["dataverse"] = new CachedTokenEntry(
                initialDataverseToken.AccessToken,
                initialDataverseToken.ExpiresOn,
                initialDataverseToken.HomeAccountId,
                initialDataverseToken.Username);
        }
    }

    internal static UnifiedDataverseSession CreateForTesting(
        ConnectionSpec spec,
        HttpClient http,
        ConnectionInfo info,
        Func<string, bool, CancellationToken, Task<TokenAcquisitionResult>>? tokenProvider = null,
        TokenAcquisitionResult? initialDataverseToken = null,
        Func<DateTimeOffset>? utcNow = null,
        int maxRetries = 1)
    {
        return new UnifiedDataverseSession(
            profileId: info.ProfileId,
            profileName: info.ProfileName,
            spec: spec,
            http: http,
            tokenProvider: tokenProvider,
            extraDisposable: null,
            info: info,
            homeAccountId: spec.HomeAccountId,
            initialDataverseToken: initialDataverseToken,
            maxRetries: maxRetries,
            utcNow: utcNow);
    }

    public static IReadOnlyList<string> BuildProbeVersionOrder(string? preferredApiVersion)
    {
        if (string.IsNullOrWhiteSpace(preferredApiVersion))
            return ProbeVersions;

        var preferred = preferredApiVersion.Trim();
        var list = new List<string>(ProbeVersions.Length + 1);
        if (preferred.StartsWith('v') || preferred.StartsWith('V'))
            list.Add(preferred.ToLowerInvariant());

        foreach (var v in ProbeVersions)
        {
            if (!list.Contains(v, StringComparer.OrdinalIgnoreCase))
                list.Add(v);
        }

        return list;
    }

    public static async Task<UnifiedDataverseSession> ConnectAsync(
        string profileId,
        string profileName,
        ConnectionSpec spec,
        MsalTokenBroker msalBroker,
        bool persistCache = true,
        Action<DeviceCodePrompt>? onDeviceCode = null,
        string? preferredApiVersion = null,
        CancellationToken ct = default)
    {
        HttpClient? http = null;
        IDisposable? extraDisposable = null;
        Func<string, bool, CancellationToken, Task<TokenAcquisitionResult>>? tokenProvider = null;
        TokenAcquisitionResult? initialDataverseToken = null;
        string? capturedHomeAccountId = spec.HomeAccountId;
        string? capturedUserName = spec.Username;

        try
        {
            var route = spec.AuthMode == AuthMode.ConnString ? spec.ConnStringRoute : ConnStringRoute.None;

            if (spec.AuthMode == AuthMode.Ad || route == ConnStringRoute.OnPremisesAd)
            {
                var handler = CreateBaseHandler(spec.TrustSelfSignedCert);
                handler.PreAuthenticate = true;
                if (spec.UseDefaultCredentials)
                {
                    handler.Credentials = CredentialCache.DefaultNetworkCredentials;
                    capturedUserName = $"{Environment.UserDomainName}\\{Environment.UserName}";
                }
                else
                {
                    handler.Credentials = string.IsNullOrWhiteSpace(spec.Domain)
                        ? new NetworkCredential(spec.Username, spec.Password)
                        : new NetworkCredential(spec.Username, spec.Password, spec.Domain);
                    capturedUserName = string.IsNullOrWhiteSpace(spec.Domain) ? spec.Username : $"{spec.Domain}\\{spec.Username}";
                }
                http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(90) };
            }
            else if (spec.AuthMode == AuthMode.Ifd || route == ConnStringRoute.OnPremisesIfd)
            {
                http = new HttpClient(CreateBaseHandler(spec.TrustSelfSignedCert)) { Timeout = TimeSpan.FromSeconds(90) };
                if (!string.IsNullOrWhiteSpace(spec.AccessToken))
                {
                    var raw = StripBearer(spec.AccessToken);
                    initialDataverseToken = new TokenAcquisitionResult(raw, DateTimeOffset.UtcNow.AddHours(1), null, spec.Username);
                    tokenProvider = (_, _, _) => Task.FromResult(new TokenAcquisitionResult(raw, DateTimeOffset.UtcNow.AddHours(1), null, spec.Username));
                }
                else
                {
                    var adfsCache = new AdfsTokenCache(http, spec);
                    var firstToken = await adfsCache.GetTokenAsync(ct);
                    initialDataverseToken = new TokenAcquisitionResult(firstToken, adfsCache.ExpiresAt, null, spec.Username);
                    tokenProvider = async (_, _, tokenCt) =>
                    {
                        var tok = await adfsCache.GetTokenAsync(tokenCt);
                        return new TokenAcquisitionResult(tok, adfsCache.ExpiresAt, null, spec.Username);
                    };
                }
            }
            else if (spec.AuthMode == AuthMode.AccessToken)
            {
                http = new HttpClient(CreateBaseHandler(spec.TrustSelfSignedCert)) { Timeout = TimeSpan.FromSeconds(90) };
                var raw = StripBearer(spec.AccessToken!);
                initialDataverseToken = new TokenAcquisitionResult(raw, DateTimeOffset.UtcNow.AddHours(1), null, spec.Username);
                tokenProvider = (_, _, _) => Task.FromResult(new TokenAcquisitionResult(raw, DateTimeOffset.UtcNow.AddHours(1), null, spec.Username));
            }
            else if (spec.AuthMode == AuthMode.ConnString)
            {
                var sc = await Task.Run(() =>
                {
                    var client = new ServiceClient(spec.RawConnectionString!);
                    if (!client.IsReady)
                    {
                        var detail = client.LastError;
                        var ex = client.LastException;
                        client.Dispose();
                        throw new ConnectionFailedException(
                            $"ServiceClient 连接失败：{detail ?? ErrorDiagnostics.DescribeExceptionChain(ex)}",
                            ErrorDiagnostics.BuildHint(ex, null, detail, isOnPremises: false, spec.OrgUrl, spec.Cloud.Name),
                            ex);
                    }
                    return client;
                }, ct);

                extraDisposable = sc;
                http = new HttpClient(CreateBaseHandler(spec.TrustSelfSignedCert)) { Timeout = TimeSpan.FromSeconds(90) };
                initialDataverseToken = new TokenAcquisitionResult(sc.CurrentAccessToken, DateTimeOffset.UtcNow.AddMinutes(30), null, sc.OAuthUserId);
                tokenProvider = (_, _, _) => Task.FromResult(new TokenAcquisitionResult(sc.CurrentAccessToken, DateTimeOffset.UtcNow.AddMinutes(30), null, sc.OAuthUserId));
                capturedUserName = sc.OAuthUserId ?? capturedUserName;
            }
            else
            {
                // Online MSAL: Interactive / DeviceCode / ClientSecret / Certificate
                http = new HttpClient(CreateBaseHandler(spec.TrustSelfSignedCert)) { Timeout = TimeSpan.FromSeconds(90) };
                var initial = await msalBroker.AcquireTokenAsync(
                    spec,
                    audience: "dataverse",
                    allowInteractive: true,
                    persistCache: persistCache,
                    onDeviceCode: onDeviceCode,
                    ct: ct);

                initialDataverseToken = initial;
                capturedHomeAccountId = initial.HomeAccountId ?? capturedHomeAccountId;
                capturedUserName = initial.Username ?? capturedUserName;
                var boundSpec = spec with { HomeAccountId = capturedHomeAccountId };

                tokenProvider = (audience, allowInteractive, tokenCt) =>
                    msalBroker.AcquireTokenAsync(boundSpec, audience, allowInteractive, persistCache, onDeviceCode, tokenCt);
            }

            // 探测 Web API 版本 + WhoAmI（复用初始 Token，优先探测上次成功的 API 版本）
            var probeInfo = await ProbeWhoAmIAsync(
                profileId,
                profileName,
                spec,
                http,
                tokenProvider,
                initialDataverseToken?.AccessToken,
                capturedUserName,
                preferredApiVersion,
                ct);
            var effectiveSpec = spec with { HomeAccountId = capturedHomeAccountId };
            return new UnifiedDataverseSession(
                profileId,
                profileName,
                effectiveSpec,
                http,
                tokenProvider,
                extraDisposable,
                probeInfo,
                capturedHomeAccountId,
                initialDataverseToken);
        }
        catch
        {
            http?.Dispose();
            extraDisposable?.Dispose();
            throw;
        }
    }

    public async Task<string?> GetTokenAsync(string audience = "dataverse", bool allowInteractive = false, CancellationToken ct = default)
    {
        var (token, _) = await GetTokenInternalAsync(audience, allowInteractive, ct);
        return token;
    }

    private async Task<(string? AccessToken, bool FromCache)> GetTokenInternalAsync(
        string audience,
        bool allowInteractive,
        CancellationToken ct)
    {
        if (_tokenProvider is null)
            return (null, false);

        var audKey = NormalizeAudience(audience);
        if (_tokenCache.TryGetValue(audKey, out var cached) && IsTokenFresh(cached))
            return (cached.AccessToken, true);

        var gate = _tokenLocks.GetOrAdd(audKey, static _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(ct);
        try
        {
            if (_tokenCache.TryGetValue(audKey, out cached) && IsTokenFresh(cached))
                return (cached.AccessToken, true);

            var res = await _tokenProvider(audKey, allowInteractive, ct);
            if (!string.IsNullOrWhiteSpace(res.HomeAccountId))
                HomeAccountId = res.HomeAccountId;

            if (!string.IsNullOrWhiteSpace(res.AccessToken))
            {
                _tokenCache[audKey] = new CachedTokenEntry(
                    res.AccessToken,
                    res.ExpiresOn,
                    res.HomeAccountId,
                    res.Username);
            }

            return (res.AccessToken, false);
        }
        finally
        {
            gate.Release();
        }
    }

    private bool IsTokenFresh(CachedTokenEntry entry)
        => !string.IsNullOrWhiteSpace(entry.AccessToken)
           && _utcNow() < entry.ExpiresOn - TokenRefreshBuffer;

    private static string NormalizeAudience(string? audience)
        => string.IsNullOrWhiteSpace(audience) ? "dataverse" : audience.Trim();

    private static bool IsIgnoredForwardHeader(string headerName)
        => headerName.Equals("Authorization", StringComparison.OrdinalIgnoreCase)
           || headerName.Equals("Host", StringComparison.OrdinalIgnoreCase)
           || headerName.Equals("Content-Length", StringComparison.OrdinalIgnoreCase)
           || headerName.Equals("Content-Type", StringComparison.OrdinalIgnoreCase)
           || headerName.Equals("Connection", StringComparison.OrdinalIgnoreCase)
           || headerName.Equals("Keep-Alive", StringComparison.OrdinalIgnoreCase)
           || headerName.Equals("Transfer-Encoding", StringComparison.OrdinalIgnoreCase)
           || headerName.Equals("Upgrade", StringComparison.OrdinalIgnoreCase)
           || headerName.Equals("Proxy-Connection", StringComparison.OrdinalIgnoreCase)
           || headerName.Equals("TE", StringComparison.OrdinalIgnoreCase)
           || headerName.Equals("Trailer", StringComparison.OrdinalIgnoreCase)
           || headerName.Equals("Accept-Encoding", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// 转发 Dataverse Web API 请求。relativePath 示例：
    /// - "WhoAmI"（自动拼接 /api/data/{DetectedApiVersion}/WhoAmI）
    /// - "api/data/auto/EntityDefinitions?..."（自动替换 auto 为探测版本）
    /// - "api/data/v9.2/accounts?$top=5"
    /// </summary>
    public async Task<HttpResponseMessage> SendDataverseAsync(
        HttpMethod method,
        string relativePath,
        HttpContent? content = null,
        IReadOnlyDictionary<string, string>? headers = null,
        CancellationToken ct = default)
    {
        var fullUrl = BuildDataverseUrl(relativePath);
        return await SendWithRetryAsync(method, fullUrl, "dataverse", content, headers, ct);
    }

    /// <summary>
    /// 转发 Power Automate Management API 请求（同租户 Online 自动用 MSAL 静默换取 PA Token）。
    /// </summary>
    public async Task<HttpResponseMessage> SendPowerAutomateAsync(
        HttpMethod method,
        string relativePath,
        HttpContent? content = null,
        IReadOnlyDictionary<string, string>? headers = null,
        CancellationToken ct = default)
    {
        if (Spec.IsOnPremises)
            throw new UsageException("当前连接为 On-Premises 本地版，不支持 Power Automate 云端流 API。请切换到 Online 连接。");

        var trimmed = relativePath.TrimStart('/');
        var fullUrl = trimmed.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                      || trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
            ? trimmed
            : $"{Spec.Cloud.PowerAutomateApiBase.TrimEnd('/')}/{trimmed}";

        return await SendWithRetryAsync(method, fullUrl, "powerautomate", content, headers, ct);
    }

    public string BuildDataverseUrl(string relativePath)
    {
        var baseUrl = Spec.OrgUrl.TrimEnd('/');
        var rel = (relativePath ?? string.Empty).TrimStart('/');
        if (rel.StartsWith("api/data/auto/", StringComparison.OrdinalIgnoreCase))
        {
            rel = $"api/data/{Info.DetectedApiVersion}/" + rel["api/data/auto/".Length..];
        }
        else if (!rel.StartsWith("api/", StringComparison.OrdinalIgnoreCase))
        {
            rel = $"api/data/{Info.DetectedApiVersion}/{rel}";
        }
        return $"{baseUrl}/{rel}";
    }

    private async Task<HttpResponseMessage> SendWithRetryAsync(
        HttpMethod method,
        string fullUrl,
        string audience,
        HttpContent? content,
        IReadOnlyDictionary<string, string>? headers,
        CancellationToken ct)
    {
        byte[]? bufferedBody = null;
        string? contentType = null;
        if (content is not null)
        {
            bufferedBody = await content.ReadAsByteArrayAsync(ct);
            contentType = content.Headers.ContentType?.ToString();
        }

        var refreshedAfter401 = false;
        for (var attempt = 0; ; attempt++)
        {
            using var req = new HttpRequestMessage(method, fullUrl);

            if (headers is not null)
            {
                foreach (var kv in headers)
                {
                    if (IsIgnoredForwardHeader(kv.Key))
                        continue;
                    req.Headers.Remove(kv.Key);
                    req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
                }
            }

            if (req.Headers.Accept.Count == 0)
            {
                req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            }

            if (audience == "dataverse")
            {
                if (!req.Headers.Contains("OData-MaxVersion"))
                    req.Headers.TryAddWithoutValidation("OData-MaxVersion", "4.0");
                if (!req.Headers.Contains("OData-Version"))
                    req.Headers.TryAddWithoutValidation("OData-Version", "4.0");
            }

            var (token, fromCache) = await GetTokenInternalAsync(audience, allowInteractive: false, ct);
            if (!string.IsNullOrWhiteSpace(token))
            {
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            }

            if (bufferedBody is not null)
            {
                var bodyContent = new ByteArrayContent(bufferedBody);
                if (!string.IsNullOrWhiteSpace(contentType))
                    bodyContent.Headers.TryAddWithoutValidation("Content-Type", contentType);
                req.Content = bodyContent;
            }

            var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            if (resp.StatusCode == HttpStatusCode.Unauthorized && fromCache && !refreshedAfter401)
            {
                _tokenCache.TryRemove(NormalizeAudience(audience), out _);
                refreshedAfter401 = true;
                resp.Dispose();
                attempt--;
                continue;
            }

            if ((resp.StatusCode == HttpStatusCode.TooManyRequests || resp.StatusCode == HttpStatusCode.ServiceUnavailable)
                && attempt < _maxRetries)
            {
                var delay = resp.Headers.RetryAfter?.Delta ?? TimeSpan.FromSeconds(Math.Pow(2, attempt + 1));
                if (delay > TimeSpan.FromSeconds(30)) delay = TimeSpan.FromSeconds(30);
                resp.Dispose();
                await Task.Delay(delay, ct);
                continue;
            }

            return resp;
        }
    }

    internal static async Task<ConnectionInfo> ProbeWhoAmIAsync(
        string profileId,
        string profileName,
        ConnectionSpec spec,
        HttpClient http,
        Func<string, bool, CancellationToken, Task<TokenAcquisitionResult>>? tokenProvider,
        string? initialBearerToken,
        string? fallbackUserName,
        string? preferredApiVersion,
        CancellationToken ct)
    {
        HttpStatusCode? lastStatus = null;
        string? lastBody = null;
        var versionsToTry = BuildProbeVersionOrder(preferredApiVersion);

        string? bearerToken = initialBearerToken;
        if (string.IsNullOrWhiteSpace(bearerToken) && tokenProvider is not null)
        {
            bearerToken = (await tokenProvider("dataverse", false, ct)).AccessToken;
        }

        foreach (var ver in versionsToTry)
        {
            var url = $"{spec.OrgUrl.TrimEnd('/')}/api/data/{ver}/WhoAmI";
            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            req.Headers.TryAddWithoutValidation("OData-MaxVersion", "4.0");
            req.Headers.TryAddWithoutValidation("OData-Version", "4.0");

            if (!string.IsNullOrWhiteSpace(bearerToken))
            {
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearerToken);
            }

            using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            probeCts.CancelAfter(TimeSpan.FromSeconds(20));

            try
            {
                using var resp = await http.SendAsync(req, probeCts.Token);
                var body = await resp.Content.ReadAsStringAsync(probeCts.Token);

                if (resp.IsSuccessStatusCode)
                {
                    using var doc = JsonDocument.Parse(body);
                    var root = doc.RootElement;
                    var orgId = TryGetGuid(root, "OrganizationId");
                    var userId = TryGetGuid(root, "UserId");
                    var buId = TryGetGuid(root, "BusinessUnitId");

                    var (orgName, userDisplay) = await TryFetchFriendlyNamesAsync(spec, ver, orgId, userId, http, bearerToken, ct);

                    return new ConnectionInfo(
                        ProfileId: profileId,
                        ProfileName: profileName,
                        OrgUrl: spec.OrgUrl,
                        EnvironmentType: spec.EnvironmentType,
                        CloudKey: spec.IsOnPremises ? "onprem" : spec.Cloud.Key,
                        CloudName: spec.IsOnPremises ? "On-Premises 本地版" : spec.Cloud.Name,
                        AuthMode: spec.AuthMode.ToString().ToLowerInvariant(),
                        AuthModeLabel: AuthModeText.Describe(spec.AuthMode),
                        DetectedApiVersion: ver,
                        OrganizationId: orgId,
                        OrganizationName: orgName ?? new Uri(spec.OrgUrl).Host,
                        UserId: userId,
                        BusinessUnitId: buId,
                        UserDisplayName: userDisplay ?? fallbackUserName ?? userId.ToString("D"),
                        PowerAutomateEnvId: spec.PowerAutomateEnvId,
                        ConnectedAt: DateTimeOffset.UtcNow);
                }

                lastStatus = resp.StatusCode;
                lastBody = body;

                if (!IsUnsupportedApiVersionResponse(resp.StatusCode, body))
                {
                    var hint = ErrorDiagnostics.BuildHint(null, resp.StatusCode, body, spec.IsOnPremises, spec.OrgUrl, spec.Cloud.Name);
                    throw new ConnectionFailedException(
                        $"连接测试失败（HTTP {(int)resp.StatusCode} {resp.StatusCode}）：{ExtractODataError(body)}",
                        hint);
                }
            }
            catch (ConnectionFailedException)
            {
                throw;
            }
            catch (OperationCanceledException ex) when (!ct.IsCancellationRequested)
            {
                throw new ConnectionFailedException(
                    $"连接目标组织超时（20秒无响应：{url}）。",
                    spec.IsOnPremises
                        ? "请确认内网/VPN 可达目标地址，且系统代理未拦截内网域名。"
                        : "请检查网络连接、企业代理或防火墙配置。",
                    ex);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                var hint = ErrorDiagnostics.BuildHint(ex, lastStatus, lastBody, spec.IsOnPremises, spec.OrgUrl, spec.Cloud.Name);
                throw new ConnectionFailedException(
                    $"连接目标组织失败（{url}）：{ErrorDiagnostics.DescribeExceptionChain(ex)}",
                    hint,
                    ex);
            }
        }

        throw new ConnectionFailedException(
            $"未在 {spec.OrgUrl} 探测到可用的 Dataverse Web API 端点（尝试了 {string.Join(", ", versionsToTry)}）。",
            ErrorDiagnostics.BuildHint(null, lastStatus, lastBody, spec.IsOnPremises, spec.OrgUrl, spec.Cloud.Name));
    }

    private static bool IsUnsupportedApiVersionResponse(HttpStatusCode statusCode, string? body)
    {
        if (statusCode == HttpStatusCode.NotFound || statusCode == HttpStatusCode.NotImplemented)
            return true;

        if (statusCode == HttpStatusCode.BadRequest && !string.IsNullOrWhiteSpace(body))
        {
            return body.Contains("API Version", StringComparison.OrdinalIgnoreCase)
                   || body.Contains("version is not", StringComparison.OrdinalIgnoreCase)
                   || body.Contains("unsupported version", StringComparison.OrdinalIgnoreCase);
        }

        return false;
    }

    private static async Task<(string? OrgName, string? UserDisplay)> TryFetchFriendlyNamesAsync(
        ConnectionSpec spec,
        string ver,
        Guid orgId,
        Guid userId,
        HttpClient http,
        string? bearer,
        CancellationToken ct)
    {
        var baseUrl = spec.OrgUrl.TrimEnd('/');
        var orgTask = FetchOrgNameAsync(baseUrl, ver, orgId, http, bearer, ct);
        var userTask = FetchUserDisplayAsync(baseUrl, ver, userId, http, bearer, ct);
        await Task.WhenAll(orgTask, userTask);
        return (await orgTask, await userTask);
    }

    private static async Task<string?> FetchOrgNameAsync(
        string baseUrl,
        string ver,
        Guid orgId,
        HttpClient http,
        string? bearer,
        CancellationToken ct)
    {
        if (orgId == Guid.Empty) return null;
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/api/data/{ver}/organizations({orgId:D})?$select=name");
            req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            if (!string.IsNullOrWhiteSpace(bearer)) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
            using var resp = await http.SendAsync(req, ct);
            if (resp.IsSuccessStatusCode)
            {
                using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
                if (doc.RootElement.TryGetProperty("name", out var n)) return n.GetString();
            }
        }
        catch
        {
            // 非致命，回退默认展示名
        }
        return null;
    }

    private static async Task<string?> FetchUserDisplayAsync(
        string baseUrl,
        string ver,
        Guid userId,
        HttpClient http,
        string? bearer,
        CancellationToken ct)
    {
        if (userId == Guid.Empty) return null;
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/api/data/{ver}/systemusers({userId:D})?$select=fullname,domainname");
            req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            if (!string.IsNullOrWhiteSpace(bearer)) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
            using var resp = await http.SendAsync(req, ct);
            if (resp.IsSuccessStatusCode)
            {
                using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
                var fn = doc.RootElement.TryGetProperty("fullname", out var f) ? f.GetString() : null;
                var dn = doc.RootElement.TryGetProperty("domainname", out var d) ? d.GetString() : null;
                return !string.IsNullOrWhiteSpace(fn) && !string.IsNullOrWhiteSpace(dn)
                    ? $"{fn} ({dn})"
                    : (dn ?? fn);
            }
        }
        catch
        {
            // 非致命，回退默认展示名
        }
        return null;
    }

    public static string ExtractODataError(string? body)
    {
        if (string.IsNullOrWhiteSpace(body)) return "无详细响应";
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("error", out var err))
            {
                if (err.ValueKind == JsonValueKind.Object && err.TryGetProperty("message", out var msg))
                    return msg.GetString() ?? body[..Math.Min(body.Length, 300)];
                if (err.ValueKind == JsonValueKind.String)
                {
                    var desc = doc.RootElement.TryGetProperty("error_description", out var ed) ? ed.GetString() : null;
                    return string.IsNullOrWhiteSpace(desc) ? err.GetString()! : $"{err.GetString()}: {desc}";
                }
            }
        }
        catch { }
        var trimmed = body.Trim();
        return trimmed.Length > 300 ? trimmed[..300] + "..." : trimmed;
    }

    private static Guid TryGetGuid(JsonElement root, string prop)
        => root.TryGetProperty(prop, out var p) && Guid.TryParse(p.GetString(), out var g) ? g : Guid.Empty;

    private static string StripBearer(string token)
    {
        var raw = token.Trim();
        return raw.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? raw["Bearer ".Length..].Trim() : raw;
    }

    internal static SocketsHttpHandler CreateBaseHandler(bool trustSelfSignedCert)
    {
        var handler = new SocketsHttpHandler
        {
            AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate | DecompressionMethods.Brotli,
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            PooledConnectionIdleTimeout = TimeSpan.FromMinutes(2),
            ConnectTimeout = TimeSpan.FromSeconds(15),
            MaxConnectionsPerServer = 16
        };
        if (trustSelfSignedCert)
        {
            handler.SslOptions.RemoteCertificateValidationCallback = static (_, _, _, _) => true;
        }
        return handler;
    }

    public void Dispose()
    {
        _tokenCache.Clear();
        _http.Dispose();
        _extraDisposable?.Dispose();
    }

    private sealed class AdfsTokenCache
    {
        private readonly HttpClient _http;
        private readonly string _tokenEndpoint;
        private readonly ConnectionSpec _spec;
        private readonly SemaphoreSlim _lock = new(1, 1);
        private string? _token;
        private DateTimeOffset _expiresAt;

        public DateTimeOffset ExpiresAt => _expiresAt;

        public AdfsTokenCache(HttpClient http, ConnectionSpec spec)
        {
            _http = http;
            _spec = spec;
            var authority = spec.AdfsAuthority!.TrimEnd('/');
            _tokenEndpoint = authority.EndsWith("/oauth2/token", StringComparison.OrdinalIgnoreCase)
                ? authority
                : $"{authority}/oauth2/token";
        }

        public async Task<string> GetTokenAsync(CancellationToken ct)
        {
            if (!string.IsNullOrEmpty(_token) && DateTimeOffset.UtcNow < _expiresAt.AddMinutes(-2))
                return _token;

            await _lock.WaitAsync(ct);
            try
            {
                if (!string.IsNullOrEmpty(_token) && DateTimeOffset.UtcNow < _expiresAt.AddMinutes(-2))
                    return _token;

                var form = new Dictionary<string, string>
                {
                    ["client_id"] = _spec.ClientId!,
                    ["resource"] = _spec.OrgUrl
                };

                if (!string.IsNullOrWhiteSpace(_spec.ClientSecret))
                {
                    form["grant_type"] = "client_credentials";
                    form["client_secret"] = _spec.ClientSecret!;
                }
                else if (!string.IsNullOrWhiteSpace(_spec.Username) && !string.IsNullOrWhiteSpace(_spec.Password))
                {
                    form["grant_type"] = "password";
                    form["username"] = string.IsNullOrWhiteSpace(_spec.Domain)
                        ? _spec.Username!
                        : $"{_spec.Domain}\\{_spec.Username}";
                    form["password"] = _spec.Password!;
                }
                else
                {
                    throw new UsageException("OP IFD 模式需要填写 ClientSecret 或 Username + Password，或提供 AccessToken。");
                }

                using var req = new HttpRequestMessage(HttpMethod.Post, _tokenEndpoint)
                {
                    Content = new FormUrlEncodedContent(form)
                };
                using var resp = await _http.SendAsync(req, ct);
                var body = await resp.Content.ReadAsStringAsync(ct);
                if (!resp.IsSuccessStatusCode)
                {
                    var hint = ErrorDiagnostics.BuildHint(null, resp.StatusCode, body, isOnPremises: true, _spec.OrgUrl, "On-Premises IFD");
                    throw new ConnectionFailedException(
                        $"ADFS OAuth 获取 Token 失败（HTTP {(int)resp.StatusCode}）：{ExtractODataError(body)}",
                        hint ?? "请核对 ADFS Authority、ClientId 与凭据，或改用 AccessToken。");
                }

                using var doc = JsonDocument.Parse(body);
                var accessToken = doc.RootElement.TryGetProperty("access_token", out var t) ? t.GetString() : null;
                if (string.IsNullOrWhiteSpace(accessToken))
                    throw new ConnectionFailedException("ADFS 响应中未包含 access_token。");

                var expiresIn = doc.RootElement.TryGetProperty("expires_in", out var exp) && exp.TryGetInt32(out var secs)
                    ? secs : 3600;
                _token = accessToken;
                _expiresAt = DateTimeOffset.UtcNow.AddSeconds(expiresIn);
                return _token;
            }
            finally
            {
                _lock.Release();
            }
        }
    }
}
