using System.Net;
using System.Text.Json;
using Azure.Core;
using Azure.Identity;
using Microsoft.PowerPlatform.Dataverse.Client;
using SolSync.Core.Common;
using SolSync.Core.Dataverse;

namespace SolSync.Core.Connection;

public sealed record DeviceCodePrompt(string UserCode, string VerificationUri, string Message, DateTimeOffset ExpiresOn);

/// <summary>
/// 统一客户端工厂：
/// - Online ConnString → ServiceClient 认证并提取 Token 访问 Web API
/// - Online Interactive / ClientSecret / DeviceCode → Azure.Identity TokenCredential + HttpClient
/// - OP AD (含 ConnString AuthType=AD) → .NET 原生 HttpClientHandler NTLM / Kerberos
/// - OP IFD (含 ConnString AuthType=IFD) → ADFS OAuth Token 交换（或直接 AccessToken）
/// - AccessToken → 直接 Bearer 访问
/// </summary>
public static class DataverseClientFactory
{
    /// <summary>微软官方文档提供的 Dataverse 公开客户端 App ID（仅用于 Interactive/DeviceCode 公共客户端）。</summary>
    public const string KnownPublicClientId = "51f81489-12ee-4a9e-aaae-a2591f45987d";

    public static async Task<IDataverseApi> CreateAndConnectAsync(
        ConnectionSpec spec,
        Action<DeviceCodePrompt>? onDeviceCode = null,
        CancellationToken ct = default)
    {
        var api = await CreateClientAsync(spec, onDeviceCode, ct);
        try
        {
            await api.ConnectAndProbeAsync(ct);
            return api;
        }
        catch
        {
            api.Dispose();
            throw;
        }
    }

    public static async Task<IDataverseApi> CreateClientAsync(
        ConnectionSpec spec,
        Action<DeviceCodePrompt>? onDeviceCode = null,
        CancellationToken ct = default)
    {
        return spec.AuthMode switch
        {
            AuthMode.ConnString => await CreateFromConnStringAsync(spec, ct),
            AuthMode.Interactive => CreateFromAzureCredential(spec, onDeviceCode),
            AuthMode.ClientSecret => CreateFromAzureCredential(spec, onDeviceCode),
            AuthMode.DeviceCode => CreateFromAzureCredential(spec, onDeviceCode),
            AuthMode.Ad => CreateOnPremisesAdClient(spec),
            AuthMode.Ifd => await CreateOnPremisesIfdClientAsync(spec, ct),
            AuthMode.AccessToken => CreateAccessTokenClient(spec),
            _ => throw new UsageException($"未实现的认证模式：{spec.AuthMode}")
        };
    }

    private static async Task<IDataverseApi> CreateFromConnStringAsync(ConnectionSpec spec, CancellationToken ct)
    {
        return spec.ConnStringRoute switch
        {
            ConnStringRoute.OnPremisesAd => CreateOnPremisesAdClient(spec),
            ConnStringRoute.OnPremisesIfd => await CreateOnPremisesIfdClientAsync(spec, ct),
            _ => await CreateFromOnlineServiceClientAsync(spec, ct)
        };
    }

    private static Task<IDataverseApi> CreateFromOnlineServiceClientAsync(ConnectionSpec spec, CancellationToken ct)
    {
        return Task.Run<IDataverseApi>(() =>
        {
            ServiceClient? serviceClient = null;
            try
            {
                serviceClient = new ServiceClient(spec.RawConnectionString!);
                if (!serviceClient.IsReady)
                {
                    var detail = serviceClient.LastError;
                    var ex = serviceClient.LastException;
                    var hint = ErrorDiagnostics.BuildHint(ex, null, detail, isOnPremises: false, spec.OrgUrl, spec.Cloud.Name);
                    throw new ConnectionFailedException(
                        $"ServiceClient 连接失败：{detail ?? ErrorDiagnostics.DescribeExceptionChain(ex)}",
                        hint,
                        ex);
                }

                var token = serviceClient.CurrentAccessToken;
                if (string.IsNullOrWhiteSpace(token))
                {
                    throw new ConnectionFailedException(
                        "ServiceClient 已连接，但未能获取到 Bearer AccessToken。",
                        "请检查连接字符串是否使用了 OAuth / ClientSecret / Certificate 认证方式。");
                }

                var handler = CreateBaseHandler(spec.TrustSelfSignedCert);
                var http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(90) };
                var scRef = serviceClient;

                return new WebApiDataverseClient(
                    spec,
                    http,
                    tokenProvider: _ => Task.FromResult(scRef.CurrentAccessToken),
                    ownsHttpClient: true,
                    extraDisposable: scRef);
            }
            catch (ConnectionFailedException)
            {
                serviceClient?.Dispose();
                throw;
            }
            catch (Exception ex)
            {
                serviceClient?.Dispose();
                var hint = ErrorDiagnostics.BuildHint(ex, null, null, isOnPremises: false, spec.OrgUrl, spec.Cloud.Name);
                throw new ConnectionFailedException(
                    $"ServiceClient 初始化失败：{ErrorDiagnostics.DescribeExceptionChain(ex)}",
                    hint,
                    ex);
            }
        }, ct);
    }

    private static IDataverseApi CreateFromAzureCredential(ConnectionSpec spec, Action<DeviceCodePrompt>? onDeviceCode)
    {
        var tenant = string.IsNullOrWhiteSpace(spec.TenantId) ? null : spec.TenantId;
        TokenCredential credential = spec.AuthMode switch
        {
            AuthMode.ClientSecret => new ClientSecretCredential(
                tenant!,
                spec.ClientId!,
                spec.ClientSecret!,
                new ClientSecretCredentialOptions { AuthorityHost = spec.Cloud.AuthorityHost }),

            AuthMode.Interactive => new InteractiveBrowserCredential(new InteractiveBrowserCredentialOptions
            {
                AuthorityHost = spec.Cloud.AuthorityHost,
                TenantId = tenant ?? "organizations",
                ClientId = spec.ClientId ?? KnownPublicClientId,
                LoginHint = spec.Username
            }),

            AuthMode.DeviceCode => new DeviceCodeCredential(new DeviceCodeCredentialOptions
            {
                AuthorityHost = spec.Cloud.AuthorityHost,
                TenantId = tenant ?? "organizations",
                ClientId = spec.ClientId ?? KnownPublicClientId,
                DeviceCodeCallback = (info, _) =>
                {
                    onDeviceCode?.Invoke(new DeviceCodePrompt(
                        info.UserCode,
                        info.VerificationUri.ToString(),
                        info.Message,
                        info.ExpiresOn));
                    return Task.CompletedTask;
                }
            }),

            _ => throw new InvalidOperationException($"不支持的 TokenCredential 模式：{spec.AuthMode}")
        };

        var scopeRoot = new Uri(spec.OrgUrl).GetLeftPart(UriPartial.Authority).TrimEnd('/');
        var scope = spec.AuthMode == AuthMode.ClientSecret
            ? $"{scopeRoot}/.default"
            : $"{scopeRoot}/user_impersonation";

        var handler = CreateBaseHandler(spec.TrustSelfSignedCert);
        var http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(90) };

        return new WebApiDataverseClient(
            spec,
            http,
            tokenProvider: async ct =>
            {
                try
                {
                    var access = await credential.GetTokenAsync(new TokenRequestContext([scope]), ct);
                    return access.Token;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    var hint = ErrorDiagnostics.BuildHint(ex, null, null, isOnPremises: false, spec.OrgUrl, spec.Cloud.Name);
                    throw new ConnectionFailedException(
                        $"获取 Entra ID Token 失败（{AuthModeText.Describe(spec.AuthMode)}，Authority={spec.Cloud.AuthorityHost}）：{ErrorDiagnostics.DescribeExceptionChain(ex)}",
                        hint,
                        ex);
                }
            },
            ownsHttpClient: true);
    }

    /// <summary>
    /// OP 本地版 AD / Windows 集成认证（NTLM / Kerberos），严格保留 OrgUrl 路径。
    /// </summary>
    private static IDataverseApi CreateOnPremisesAdClient(ConnectionSpec spec)
    {
        var handler = CreateBaseHandler(spec.TrustSelfSignedCert);
        handler.PreAuthenticate = true;

        if (spec.UseDefaultCredentials)
        {
            handler.UseDefaultCredentials = true;
            handler.Credentials = CredentialCache.DefaultNetworkCredentials;
        }
        else
        {
            handler.UseDefaultCredentials = false;
            var cred = string.IsNullOrWhiteSpace(spec.Domain)
                ? new NetworkCredential(spec.Username, spec.Password)
                : new NetworkCredential(spec.Username, spec.Password, spec.Domain);
            handler.Credentials = cred;
        }

        var http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(90) };
        return new WebApiDataverseClient(spec, http, tokenProvider: null, ownsHttpClient: true);
    }

    /// <summary>
    /// OP 本地版 IFD / ADFS OAuth：支持 AccessToken 直连或向 ADFS /oauth2/token 换取 Token。
    /// </summary>
    private static async Task<IDataverseApi> CreateOnPremisesIfdClientAsync(ConnectionSpec spec, CancellationToken ct)
    {
        if (!string.IsNullOrWhiteSpace(spec.AccessToken))
            return CreateAccessTokenClient(spec);

        var authority = spec.AdfsAuthority!.TrimEnd('/');
        var tokenEndpoint = authority.EndsWith("/oauth2/token", StringComparison.OrdinalIgnoreCase)
            ? authority
            : $"{authority}/oauth2/token";

        var handler = CreateBaseHandler(spec.TrustSelfSignedCert);
        var http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(90) };

        var tokenCache = new AdfsTokenCache(http, tokenEndpoint, spec);
        try
        {
            // 先换一次 Token 验证 ADFS 参数是否有效
            await tokenCache.GetTokenAsync(ct);
        }
        catch
        {
            http.Dispose();
            throw;
        }

        return new WebApiDataverseClient(
            spec,
            http,
            tokenProvider: tokenCache.GetTokenAsync,
            ownsHttpClient: true);
    }

    private static IDataverseApi CreateAccessTokenClient(ConnectionSpec spec)
    {
        var handler = CreateBaseHandler(spec.TrustSelfSignedCert);
        var http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(90) };
        var rawToken = spec.AccessToken!.Trim();
        if (rawToken.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            rawToken = rawToken["Bearer ".Length..].Trim();

        return new WebApiDataverseClient(
            spec,
            http,
            tokenProvider: _ => Task.FromResult(rawToken),
            ownsHttpClient: true);
    }

    private static HttpClientHandler CreateBaseHandler(bool trustSelfSignedCert)
    {
        var handler = new HttpClientHandler
        {
            AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate
        };

        if (trustSelfSignedCert)
        {
            handler.ServerCertificateCustomValidationCallback =
                HttpClientHandler.DangerousAcceptAnyServerCertificateValidator;
        }

        return handler;
    }

    private sealed class AdfsTokenCache
    {
        private readonly HttpClient _http;
        private readonly string _tokenEndpoint;
        private readonly ConnectionSpec _spec;
        private readonly SemaphoreSlim _lock = new(1, 1);
        private string? _token;
        private DateTimeOffset _expiresAt;

        public AdfsTokenCache(HttpClient http, string tokenEndpoint, ConnectionSpec spec)
        {
            _http = http;
            _tokenEndpoint = tokenEndpoint;
            _spec = spec;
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
                    throw new UsageException("OP IFD 模式需要填写 ClientSecret 或 Username + Password，或者直接粘贴 AccessToken。");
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
                        $"ADFS OAuth 获取 Token 失败（HTTP {(int)resp.StatusCode}）：{WebApiDataverseClient.ExtractODataError(body)}",
                        hint ?? "请核对 ADFS Authority、ClientId、凭据及 Relying Party 配置，或使用 AccessToken 应急模式。");
                }

                using var doc = JsonDocument.Parse(body);
                var accessToken = doc.RootElement.TryGetProperty("access_token", out var t) ? t.GetString() : null;
                if (string.IsNullOrWhiteSpace(accessToken))
                    throw new ConnectionFailedException("ADFS 响应中未包含 access_token。");

                var expiresIn = doc.RootElement.TryGetProperty("expires_in", out var exp) && exp.TryGetInt32(out var secs)
                    ? secs
                    : 3600;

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
