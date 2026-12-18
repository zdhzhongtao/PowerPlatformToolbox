using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using Microsoft.Identity.Client;
using Microsoft.Identity.Client.Extensions.Msal;
using Toolbox.Core.Common;
using Toolbox.Core.Connection;

namespace Toolbox.Core.Auth;

public sealed record DeviceCodePrompt(string UserCode, string VerificationUri, string Message, DateTimeOffset ExpiresOn);

public sealed record TokenAcquisitionResult(string AccessToken, DateTimeOffset ExpiresOn, string? HomeAccountId, string? Username);

/// <summary>
/// 统一 MSAL.NET Token 中心：
/// - 使用 Windows DPAPI 加密持久化 TokenCache（支持关闭持久化时仅内存缓存）
/// - 同账号在同云同租户下，支持 Dataverse / MCP / Power Automate 多资源无感静默换 Token（AcquireTokenSilent）
/// - 支持 Interactive / DeviceCode / ClientSecret / Certificate 四种 Entra ID 认证方式
/// </summary>
public sealed class MsalTokenBroker : IDisposable
{
    /// <summary>微软官方文档公开的 Dataverse / Power Platform 公共客户端 ID（非密钥）。</summary>
    public const string KnownPublicClientId = "51f81489-12ee-4a9e-aaae-a2591f45987d";

    private readonly string _cacheDirectory;
    private readonly SemaphoreSlim _cacheInitLock = new(1, 1);
    private MsalCacheHelper? _cacheHelper;
    private readonly ConcurrentDictionary<string, IPublicClientApplication> _publicApps = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, IConfidentialClientApplication> _confidentialApps = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, X509Certificate2> _certificateCache = new(StringComparer.OrdinalIgnoreCase);

    internal int CachedConfidentialAppCount => _confidentialApps.Count;
    internal int CachedCertificateCount => _certificateCache.Count;

    public MsalTokenBroker(string dataDirectory)
    {
        _cacheDirectory = Path.Combine(dataDirectory, "token-cache");
        Directory.CreateDirectory(_cacheDirectory);
    }

    public static string[] ResolveScopes(ConnectionSpec spec, string audience, bool isAppOnly)
    {
        var aud = (audience ?? "dataverse").Trim();
        var orgAuthority = new Uri(spec.OrgUrl).GetLeftPart(UriPartial.Authority).TrimEnd('/');

        if (aud.Equals("dataverse", StringComparison.OrdinalIgnoreCase))
        {
            return isAppOnly
                ? [$"{orgAuthority}/.default"]
                : [$"{orgAuthority}/user_impersonation"];
        }

        if (aud.Equals("mcp", StringComparison.OrdinalIgnoreCase))
        {
            return [$"{orgAuthority}/api/mcp/mcp.tools"];
        }

        if (aud.Equals("powerautomate", StringComparison.OrdinalIgnoreCase)
            || aud.Equals("flow", StringComparison.OrdinalIgnoreCase))
        {
            return [$"{spec.Cloud.PowerAutomateResource.TrimEnd('/')}/.default"];
        }

        // 自定义 scope / URL
        if (aud.Contains("://", StringComparison.Ordinal))
        {
            if (aud.EndsWith("/.default", StringComparison.OrdinalIgnoreCase)
                || aud.EndsWith("/user_impersonation", StringComparison.OrdinalIgnoreCase)
                || aud.Contains("/api/mcp/", StringComparison.OrdinalIgnoreCase))
            {
                return [aud];
            }
            return [$"{aud.TrimEnd('/')}/.default"];
        }

        return [aud];
    }

    public static string ResolveClientId(ConnectionSpec spec, string audience)
    {
        if (spec.AppOverrides is not null && spec.AppOverrides.TryGetValue(audience, out var overrideId) && !string.IsNullOrWhiteSpace(overrideId))
            return overrideId.Trim();

        if (!string.IsNullOrWhiteSpace(spec.ClientId))
            return spec.ClientId.Trim();

        return KnownPublicClientId;
    }

    public async Task<TokenAcquisitionResult> AcquireTokenAsync(
        ConnectionSpec spec,
        string audience = "dataverse",
        bool allowInteractive = false,
        bool persistCache = true,
        Action<DeviceCodePrompt>? onDeviceCode = null,
        CancellationToken ct = default)
    {
        try
        {
            return spec.AuthMode switch
            {
                AuthMode.ClientSecret => await AcquireClientSecretAsync(spec, audience, ct),
                AuthMode.Certificate => await AcquireCertificateAsync(spec, audience, ct),
                AuthMode.Interactive => await AcquirePublicClientAsync(spec, audience, allowInteractive, useDeviceCode: false, persistCache, onDeviceCode, ct),
                AuthMode.DeviceCode => await AcquirePublicClientAsync(spec, audience, allowInteractive, useDeviceCode: true, persistCache, onDeviceCode, ct),
                _ => throw new UsageException($"AuthMode {spec.AuthMode} 不通过 MSAL TokenBroker 获取令牌。")
            };
        }
        catch (ConnectionFailedException)
        {
            throw;
        }
        catch (UsageException)
        {
            throw;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            var hint = ErrorDiagnostics.BuildHint(ex, null, null, isOnPremises: false, spec.OrgUrl, spec.Cloud.Name);
            throw new ConnectionFailedException(
                $"获取 Microsoft Entra ID 令牌失败（{AuthModeText.Describe(spec.AuthMode)}，audience={audience}）：{ErrorDiagnostics.DescribeExceptionChain(ex)}",
                hint,
                ex);
        }
    }

    private async Task<TokenAcquisitionResult> AcquireClientSecretAsync(ConnectionSpec spec, string audience, CancellationToken ct)
    {
        var tenant = spec.TenantId!;
        var clientId = ResolveClientId(spec, audience);
        var authority = BuildAuthority(spec.Cloud.AuthorityHost, tenant);
        var scopes = ResolveScopes(spec, audience, isAppOnly: true);

        var app = GetOrCreateClientSecretApp(clientId, authority, spec.ClientSecret!);

        var result = await app.AcquireTokenForClient(scopes).ExecuteAsync(ct);
        return new TokenAcquisitionResult(result.AccessToken, result.ExpiresOn, null, $"App:{clientId}");
    }

    private async Task<TokenAcquisitionResult> AcquireCertificateAsync(ConnectionSpec spec, string audience, CancellationToken ct)
    {
        var tenant = spec.TenantId!;
        var clientId = ResolveClientId(spec, audience);
        var authority = BuildAuthority(spec.Cloud.AuthorityHost, tenant);
        var scopes = ResolveScopes(spec, audience, isAppOnly: true);

        var app = GetOrCreateCertificateApp(clientId, authority, spec);

        var result = await app.AcquireTokenForClient(scopes).ExecuteAsync(ct);
        return new TokenAcquisitionResult(result.AccessToken, result.ExpiresOn, null, $"Cert:{clientId}");
    }

    internal IConfidentialClientApplication GetOrCreateClientSecretApp(string clientId, string authority, string clientSecret)
    {
        var secretHash = ComputeFingerprint(clientSecret);
        var key = $"secret|{clientId}|{authority}|{secretHash}";
        return _confidentialApps.GetOrAdd(key, _ =>
            ConfidentialClientApplicationBuilder
                .Create(clientId)
                .WithClientSecret(clientSecret)
                .WithAuthority(authority)
                .Build());
    }

    internal IConfidentialClientApplication GetOrCreateCertificateApp(string clientId, string authority, ConnectionSpec spec)
    {
        var certKey = BuildCertificateCacheKey(spec);
        var appKey = $"cert|{clientId}|{authority}|{certKey}";
        return _confidentialApps.GetOrAdd(appKey, _ =>
        {
            var cert = GetOrLoadCertificate(certKey, spec);
            return ConfidentialClientApplicationBuilder
                .Create(clientId)
                .WithCertificate(cert)
                .WithAuthority(authority)
                .Build();
        });
    }

    private X509Certificate2 GetOrLoadCertificate(string certKey, ConnectionSpec spec)
    {
        if (_certificateCache.TryGetValue(certKey, out var cached))
            return cached;

        var loaded = LoadCertificate(spec);
        if (_certificateCache.TryAdd(certKey, loaded))
            return loaded;

        loaded.Dispose();
        return _certificateCache[certKey];
    }

    private static string BuildCertificateCacheKey(ConnectionSpec spec)
    {
        if (!string.IsNullOrWhiteSpace(spec.CertificatePath))
        {
            var fullPath = Path.GetFullPath(spec.CertificatePath);
            var mtimeTicks = File.Exists(fullPath) ? File.GetLastWriteTimeUtc(fullPath).Ticks : 0L;
            var pwdHash = ComputeFingerprint(spec.CertificatePassword ?? string.Empty);
            return $"pfx|{fullPath}|{mtimeTicks}|{pwdHash}";
        }

        var thumb = (spec.CertificateThumbprint ?? string.Empty).Replace(" ", string.Empty).Trim().ToUpperInvariant();
        return $"thumb|{thumb}";
    }

    private static string ComputeFingerprint(string value)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(value));
        return Convert.ToHexString(bytes);
    }

    private async Task<TokenAcquisitionResult> AcquirePublicClientAsync(
        ConnectionSpec spec,
        string audience,
        bool allowInteractive,
        bool useDeviceCode,
        bool persistCache,
        Action<DeviceCodePrompt>? onDeviceCode,
        CancellationToken ct)
    {
        var tenant = string.IsNullOrWhiteSpace(spec.TenantId) ? "organizations" : spec.TenantId.Trim();
        var clientId = ResolveClientId(spec, audience);
        var authority = BuildAuthority(spec.Cloud.AuthorityHost, tenant);
        var scopes = ResolveScopes(spec, audience, isAppOnly: false);

        var app = await GetOrCreatePublicClientAsync(clientId, authority, persistCache, ct);
        var accounts = (await app.GetAccountsAsync()).ToList();
        var targetAccount = PickAccount(accounts, spec.HomeAccountId, spec.Username);

        if (targetAccount is not null)
        {
            try
            {
                var silent = await app.AcquireTokenSilent(scopes, targetAccount).ExecuteAsync(ct);
                return new TokenAcquisitionResult(
                    silent.AccessToken,
                    silent.ExpiresOn,
                    silent.Account?.HomeAccountId?.Identifier,
                    silent.Account?.Username);
            }
            catch (MsalUiRequiredException)
            {
                if (!allowInteractive)
                {
                    throw new ConnectionFailedException(
                        $"当前会话需要重新授权（audience={audience}）。",
                        "请在顶部连接栏重新连接该环境，或在连接设置中确认该应用已授予所需资源权限。");
                }
            }
        }
        else if (!allowInteractive)
        {
            throw new ConnectionFailedException(
                $"尚未登录缓存账号（audience={audience}）。",
                "请先在顶部连接栏点击「连接」完成一次微软登录。");
        }

        AuthenticationResult interactiveResult;
        if (useDeviceCode)
        {
            interactiveResult = await app.AcquireTokenWithDeviceCode(scopes, dc =>
            {
                onDeviceCode?.Invoke(new DeviceCodePrompt(
                    dc.UserCode,
                    dc.VerificationUrl,
                    dc.Message,
                    dc.ExpiresOn));
                return Task.CompletedTask;
            }).ExecuteAsync(ct);
        }
        else
        {
            var builder = app.AcquireTokenInteractive(scopes)
                .WithUseEmbeddedWebView(false);

            if (!string.IsNullOrWhiteSpace(spec.Username))
                builder = builder.WithLoginHint(spec.Username);

            interactiveResult = await builder.ExecuteAsync(ct);
        }

        return new TokenAcquisitionResult(
            interactiveResult.AccessToken,
            interactiveResult.ExpiresOn,
            interactiveResult.Account?.HomeAccountId?.Identifier,
            interactiveResult.Account?.Username);
    }

    public async Task ClearAccountCacheAsync(string? homeAccountId = null)
    {
        foreach (var app in _publicApps.Values)
        {
            var accounts = await app.GetAccountsAsync();
            foreach (var acc in accounts)
            {
                if (string.IsNullOrWhiteSpace(homeAccountId)
                    || string.Equals(acc.HomeAccountId?.Identifier, homeAccountId, StringComparison.OrdinalIgnoreCase))
                {
                    await app.RemoveAsync(acc);
                }
            }
        }
    }

    private async Task<IPublicClientApplication> GetOrCreatePublicClientAsync(
        string clientId,
        string authority,
        bool persistCache,
        CancellationToken ct)
    {
        var key = $"{clientId}|{authority}|{(persistCache ? "disk" : "mem")}";
        if (_publicApps.TryGetValue(key, out var existing))
            return existing;

        var app = PublicClientApplicationBuilder
            .Create(clientId)
            .WithAuthority(authority)
            .WithRedirectUri("http://localhost")
            .Build();

        if (persistCache)
        {
            var helper = await EnsureCacheHelperAsync(ct);
            helper?.RegisterCache(app.UserTokenCache);
        }

        return _publicApps.GetOrAdd(key, app);
    }

    private async Task<MsalCacheHelper?> EnsureCacheHelperAsync(CancellationToken ct)
    {
        if (_cacheHelper is not null)
            return _cacheHelper;

        await _cacheInitLock.WaitAsync(ct);
        try
        {
            if (_cacheHelper is not null)
                return _cacheHelper;

            var props = new StorageCreationPropertiesBuilder("msal_token_cache.bin", _cacheDirectory)
                .Build();
            _cacheHelper = await MsalCacheHelper.CreateAsync(props);
            return _cacheHelper;
        }
        catch
        {
            // 若某些受限沙盒环境无法初始化磁盘加密缓存，自动降级为内存缓存，不阻塞登录
            return null;
        }
        finally
        {
            _cacheInitLock.Release();
        }
    }

    private static IAccount? PickAccount(IReadOnlyList<IAccount> accounts, string? homeAccountId, string? username)
    {
        if (accounts.Count == 0) return null;
        if (!string.IsNullOrWhiteSpace(homeAccountId))
        {
            var byId = accounts.FirstOrDefault(a => string.Equals(a.HomeAccountId?.Identifier, homeAccountId, StringComparison.OrdinalIgnoreCase));
            if (byId is not null) return byId;
        }
        if (!string.IsNullOrWhiteSpace(username))
        {
            var byUser = accounts.FirstOrDefault(a => string.Equals(a.Username, username, StringComparison.OrdinalIgnoreCase));
            if (byUser is not null) return byUser;
        }
        return accounts[0];
    }

    private static string BuildAuthority(Uri authorityHost, string tenant)
        => $"{authorityHost.GetLeftPart(UriPartial.Authority).TrimEnd('/')}/{tenant.Trim('/')}";

    private static X509Certificate2 LoadCertificate(ConnectionSpec spec)
    {
        if (!string.IsNullOrWhiteSpace(spec.CertificatePath))
        {
            if (!File.Exists(spec.CertificatePath))
                throw new UsageException($"找不到证书文件：{spec.CertificatePath}");

            return new X509Certificate2(
                spec.CertificatePath,
                spec.CertificatePassword,
                X509KeyStorageFlags.EphemeralKeySet | X509KeyStorageFlags.Exportable);
        }

        var thumb = (spec.CertificateThumbprint ?? string.Empty).Replace(" ", string.Empty).Trim();
        foreach (var loc in new[] { StoreLocation.CurrentUser, StoreLocation.LocalMachine })
        {
            using var store = new X509Store(StoreName.My, loc);
            store.Open(OpenFlags.ReadOnly);
            var matches = store.Certificates.Find(X509FindType.FindByThumbprint, thumb, validOnly: false);
            if (matches.Count > 0)
                return matches[0];
        }

        throw new UsageException($"在 Windows 证书存储（CurrentUser/LocalMachine）中找不到指纹为 '{thumb}' 的证书。");
    }

    public void Dispose()
    {
        foreach (var cert in _certificateCache.Values)
        {
            try { cert.Dispose(); } catch { }
        }
        _certificateCache.Clear();
        _confidentialApps.Clear();
        _cacheInitLock.Dispose();
    }
}
