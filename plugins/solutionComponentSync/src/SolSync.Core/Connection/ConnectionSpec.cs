using System.Data.Common;
using SolSync.Core.Common;

namespace SolSync.Core.Connection;

public enum ConnStringRoute
{
    None,
    OnlineServiceClient,
    OnPremisesAd,
    OnPremisesIfd
}

/// <summary>
/// 连接参数归一化与安全脱敏。
/// 关键约束：
/// 1) 严格保留 OP 本地版的组织路径（如 https://crm.corp.local/Contoso），绝不截断 URL path；
/// 2) 自动识别 ConnString 的 Online / OP AD / OP IFD 路由；
/// 3) 所有密码、ClientSecret、AccessToken 仅驻留内存，日志与界面展示统一脱敏。
/// </summary>
public sealed record ConnectionSpec
{
    public required string OrgUrl { get; init; }
    public required AuthMode AuthMode { get; init; }
    public required CloudProfile Cloud { get; init; }
    public ConnStringRoute ConnStringRoute { get; init; } = ConnStringRoute.None;

    public bool IsOnPremises =>
        AuthMode == AuthMode.Ad
        || AuthMode == AuthMode.Ifd
        || ConnStringRoute is ConnStringRoute.OnPremisesAd or ConnStringRoute.OnPremisesIfd
        || (!CloudProfile.IsLikelyOnlineUrl(OrgUrl) && AuthMode == AuthMode.AccessToken);

    public string EnvironmentType => IsOnPremises ? "OnPremises" : "Online";

    public string? RawConnectionString { get; init; }
    public string? ClientId { get; init; }
    public string? ClientSecret { get; init; }
    public string? TenantId { get; init; }
    public string? Username { get; init; }
    public string? Password { get; init; }
    public string? Domain { get; init; }
    public bool UseDefaultCredentials { get; init; }
    public bool TrustSelfSignedCert { get; init; }
    public string? AdfsAuthority { get; init; }
    public string? AccessToken { get; init; }

    public string DescribeSafe()
    {
        return AuthMode switch
        {
            AuthMode.ConnString => $"{AuthModeText.Describe(AuthMode)} ({ConnStringRoute}) [{RedactConnectionString(RawConnectionString ?? "")}]",
            AuthMode.ClientSecret => $"{AuthModeText.Describe(AuthMode)} [AppId={ClientId ?? "<missing>"}, Tenant={TenantId ?? "<missing>"}, Secret={SecretMask.Mask(ClientSecret)}]",
            AuthMode.Interactive => $"{AuthModeText.Describe(AuthMode)} [Cloud={Cloud.Name}, User={Username ?? "<prompt>"}]",
            AuthMode.DeviceCode => $"{AuthModeText.Describe(AuthMode)} [Cloud={Cloud.Name}, Tenant={TenantId ?? "organizations"}]",
            AuthMode.Ad => UseDefaultCredentials
                ? $"{AuthModeText.Describe(AuthMode)} [当前 Windows 登录凭据, SelfSigned={TrustSelfSignedCert}]"
                : $"{AuthModeText.Describe(AuthMode)} [Domain={Domain ?? "<none>"}, User={Username ?? "<missing>"}, Password={SecretMask.Mask(Password)}, SelfSigned={TrustSelfSignedCert}]",
            AuthMode.Ifd => !string.IsNullOrWhiteSpace(AccessToken)
                ? $"{AuthModeText.Describe(AuthMode)} [Token={SecretMask.Mask(AccessToken)}, SelfSigned={TrustSelfSignedCert}]"
                : $"{AuthModeText.Describe(AuthMode)} [Authority={AdfsAuthority ?? "<missing>"}, ClientId={ClientId ?? "<missing>"}, User={Username ?? "<none>"}, SelfSigned={TrustSelfSignedCert}]",
            AuthMode.AccessToken => $"{AuthModeText.Describe(AuthMode)} [Token={SecretMask.Mask(AccessToken)}]",
            _ => AuthMode.ToString()
        };
    }

    public static ConnectionSpec Create(
        string? auth,
        string? url = null,
        string? connString = null,
        string? clientId = null,
        string? clientSecret = null,
        string? tenantId = null,
        string? username = null,
        string? password = null,
        string? domain = null,
        bool useDefaultCredentials = false,
        bool trustSelfSignedCert = false,
        string? cloud = null,
        string? authority = null,
        string? accessToken = null)
    {
        var mode = AuthModeText.Parse(auth);
        var keys = ParseConnectionString(connString);

        var rawUrl = FirstNonEmpty(
            url,
            Get(keys, "Url"),
            Get(keys, "ServiceUri"),
            Get(keys, "Server"));

        if (string.IsNullOrWhiteSpace(rawUrl))
        {
            throw new UsageException(mode == AuthMode.ConnString
                ? "连接字符串中缺少 Url / ServiceUri / Server 参数。"
                : "缺少组织地址（Org URL），例如 https://yourorg.crm.dynamics.com 或 https://crm.corp.local/Contoso。");
        }

        if (mode == AuthMode.ConnString && string.IsNullOrWhiteSpace(connString))
            throw new UsageException("连接字符串模式需要填写 Connection String。");

        var route = mode == AuthMode.ConnString
            ? DetectConnStringRoute(keys)
            : ConnStringRoute.None;

        var isOnPrem = mode is AuthMode.Ad or AuthMode.Ifd
                       || route is ConnStringRoute.OnPremisesAd or ConnStringRoute.OnPremisesIfd;

        var normalizedUrl = NormalizeOrgUrl(rawUrl, preservePath: isOnPrem || !CloudProfile.IsLikelyOnlineUrl(rawUrl));

        var effClientId = FirstNonEmpty(clientId, Get(keys, "ClientId"), Get(keys, "AppId"));
        var effSecret = FirstNonEmpty(clientSecret, Get(keys, "ClientSecret"), Get(keys, "Secret"));
        var effTenant = FirstNonEmpty(tenantId, Get(keys, "TenantId"));
        var effUser = FirstNonEmpty(username, Get(keys, "Username"), Get(keys, "UserId"), Get(keys, "User"));
        var effPassword = FirstNonEmpty(password, Get(keys, "Password"), Get(keys, "Pwd"));
        var effDomain = FirstNonEmpty(domain, Get(keys, "Domain"));
        var effAuthority = FirstNonEmpty(authority, Get(keys, "Authority"), Get(keys, "AdfsAuthority"));
        var effToken = FirstNonEmpty(accessToken, Get(keys, "AccessToken"));

        var integratedFromConn = ParseBool(Get(keys, "IntegratedSecurity"))
                                 || string.Equals(Get(keys, "IntegratedSecurity"), "sspi", StringComparison.OrdinalIgnoreCase);

        // OP AD 连接串若未给用户名密码，默认走当前 Windows 凭据
        var effUseDefaultCreds = useDefaultCredentials
                                 || integratedFromConn
                                 || (route == ConnStringRoute.OnPremisesAd && string.IsNullOrWhiteSpace(effUser) && string.IsNullOrWhiteSpace(effPassword));

        var effTrustSelfSigned = trustSelfSignedCert
                                 || ParseBool(Get(keys, "TrustSelfSignedCert"))
                                 || ParseBool(Get(keys, "TrustServerCertificate"));

        var resolvedCloud = CloudProfile.Resolve(cloud, normalizedUrl, mode is AuthMode.Ifd ? null : effAuthority);

        // 参数基本校验
        ValidateMode(mode, route, effClientId, effSecret, effTenant, effUser, effPassword, effUseDefaultCreds, effAuthority, effToken);

        return new ConnectionSpec
        {
            OrgUrl = normalizedUrl,
            AuthMode = mode,
            Cloud = resolvedCloud,
            ConnStringRoute = route,
            RawConnectionString = mode == AuthMode.ConnString ? connString!.Trim() : null,
            ClientId = effClientId,
            ClientSecret = effSecret,
            TenantId = effTenant,
            Username = effUser,
            Password = effPassword,
            Domain = effDomain,
            UseDefaultCredentials = effUseDefaultCreds,
            TrustSelfSignedCert = effTrustSelfSigned,
            AdfsAuthority = effAuthority,
            AccessToken = effToken
        };
    }

    private static void ValidateMode(
        AuthMode mode,
        ConnStringRoute route,
        string? clientId,
        string? clientSecret,
        string? tenantId,
        string? username,
        string? password,
        bool useDefaultCreds,
        string? adfsAuthority,
        string? accessToken)
    {
        switch (mode)
        {
            case AuthMode.ClientSecret:
                if (string.IsNullOrWhiteSpace(clientId) || string.IsNullOrWhiteSpace(clientSecret))
                    throw new UsageException("ClientSecret 模式需要填写 Application ID 与 Client Secret。");
                if (string.IsNullOrWhiteSpace(tenantId))
                    throw new UsageException("ClientSecret 模式需要填写 Tenant ID（或 xxx.onmicrosoft.com）。");
                break;

            case AuthMode.Ad:
                if (!useDefaultCreds && (string.IsNullOrWhiteSpace(username) || string.IsNullOrWhiteSpace(password)))
                    throw new UsageException("OP AD 模式请勾选「使用当前 Windows 登录凭据（免密）」，或填写 Username 与 Password。");
                break;

            case AuthMode.Ifd:
                if (string.IsNullOrWhiteSpace(accessToken))
                {
                    if (string.IsNullOrWhiteSpace(adfsAuthority))
                        throw new UsageException("OP IFD 模式需要填写 ADFS Authority 地址（例如 https://adfs.corp.com/adfs），或直接提供 AccessToken 应急兜底。");
                    if (string.IsNullOrWhiteSpace(clientId))
                        throw new UsageException("OP IFD 模式需要填写 ADFS ClientId，或直接提供 AccessToken。");
                }
                break;

            case AuthMode.AccessToken:
                if (string.IsNullOrWhiteSpace(accessToken))
                    throw new UsageException("AccessToken 应急模式需要填写 Bearer AccessToken。");
                break;

            case AuthMode.ConnString:
                if (route == ConnStringRoute.OnPremisesIfd && string.IsNullOrWhiteSpace(accessToken) && string.IsNullOrWhiteSpace(adfsAuthority))
                    throw new UsageException("AuthType=IFD 连接字符串需要包含 Authority（ADFS 地址）或 AccessToken。");
                break;
        }
    }

    /// <summary>
    /// 探测连接字符串的路由：
    /// - AuthType=AD，或含 Domain / IntegratedSecurity 且非 Online 认证类型 → OnPremisesAd
    /// - AuthType=IFD → OnPremisesIfd
    /// - 其他（ClientSecret / OAuth / Certificate 等） → OnlineServiceClient
    /// </summary>
    public static ConnStringRoute DetectConnStringRoute(Dictionary<string, string?> keys)
    {
        var authType = Get(keys, "AuthType")?.Trim();

        if (!string.IsNullOrWhiteSpace(authType))
        {
            if (authType.Equals("AD", StringComparison.OrdinalIgnoreCase)
                || authType.Equals("ActiveDirectory", StringComparison.OrdinalIgnoreCase)
                || authType.Equals("NTLM", StringComparison.OrdinalIgnoreCase)
                || authType.Equals("Kerberos", StringComparison.OrdinalIgnoreCase))
            {
                return ConnStringRoute.OnPremisesAd;
            }

            if (authType.Equals("IFD", StringComparison.OrdinalIgnoreCase))
            {
                return ConnStringRoute.OnPremisesIfd;
            }

            // ClientSecret / OAuth / Certificate / Office365 等一律走 Online ServiceClient
            return ConnStringRoute.OnlineServiceClient;
        }

        // 未显式指定 AuthType 时，如果出现 Domain 或 IntegratedSecurity，按 OP AD 路由
        if (!string.IsNullOrWhiteSpace(Get(keys, "Domain"))
            || !string.IsNullOrWhiteSpace(Get(keys, "IntegratedSecurity")))
        {
            return ConnStringRoute.OnPremisesAd;
        }

        return ConnStringRoute.OnlineServiceClient;
    }

    /// <summary>
    /// 规范化组织地址：
    /// - Online：归一化到根域名（如 https://org.crm.dynamics.com）；
    /// - OP 本地版：严格保留组织路径（如 https://crm.corp.local/Contoso、http://10.0.0.10:5555/Contoso），
    ///   仅清理末尾斜杠、query/fragment 以及误贴的 /api/data/vX.X 或 /main.aspx 尾巴。
    /// </summary>
    public static string NormalizeOrgUrl(string rawUrl, bool preservePath = true)
    {
        var trimmed = rawUrl.Trim();
        if (string.IsNullOrWhiteSpace(trimmed))
            throw new UsageException("组织地址不能为空。");

        if (!trimmed.Contains("://", StringComparison.Ordinal))
            trimmed = "https://" + trimmed;

        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri)
            || (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp)
            || string.IsNullOrWhiteSpace(uri.Host))
        {
            throw new UsageException($"组织地址不合法：'{rawUrl}'（例如 https://yourorg.crm.dynamics.com 或 https://crm.corp.local/Contoso）");
        }

        var authority = uri.GetLeftPart(UriPartial.Authority);
        if (!preservePath)
            return authority;

        var path = uri.AbsolutePath;
        if (string.IsNullOrEmpty(path) || path == "/")
            return authority;

        // 清理误贴的 Web API 尾巴或页面路径，保留前面的组织路径（如 /Contoso）
        var cutMarkers = new[]
        {
            "/api/data/",
            "/XRMServices/",
            "/main.aspx",
            "/tools/",
            "/default.aspx"
        };

        foreach (var marker in cutMarkers)
        {
            var idx = path.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
            if (idx >= 0)
            {
                path = path[..idx];
                break;
            }
        }

        path = path.TrimEnd('/');
        return string.IsNullOrEmpty(path) ? authority : authority + path;
    }

    public static Dictionary<string, string?> ParseConnectionString(string? conn)
    {
        var dict = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(conn))
            return dict;

        try
        {
            var builder = new DbConnectionStringBuilder { ConnectionString = conn };
            foreach (string key in builder.Keys)
                dict[key] = builder[key]?.ToString();
        }
        catch (ArgumentException ex)
        {
            throw new UsageException($"连接字符串语法解析失败：{ex.Message}", ex);
        }

        return dict;
    }

    private static readonly HashSet<string> SensitiveConnectionKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        "ClientSecret",
        "Secret",
        "AppSecret",
        "Password",
        "Pwd",
        "Pass",
        "CertificatePassword",
        "AccessToken",
        "Token"
    };

    /// <summary>对连接字符串中的敏感字段脱敏（支持引号内分号）。</summary>
    public static string RedactConnectionString(string connectionString)
    {
        if (string.IsNullOrEmpty(connectionString))
            return string.Empty;

        var segments = SplitConnectionStringSegments(connectionString);
        for (var i = 0; i < segments.Count; i++)
        {
            var seg = segments[i];
            var eq = seg.IndexOf('=');
            if (eq <= 0) continue;

            var key = seg[..eq];
            if (!SensitiveConnectionKeys.Contains(key.Trim()))
                continue;

            var rawValue = seg[(eq + 1)..].Trim();
            if (rawValue.Length >= 2 &&
                ((rawValue[0] == '"' && rawValue[^1] == '"') || (rawValue[0] == '\'' && rawValue[^1] == '\'')))
            {
                rawValue = rawValue[1..^1];
            }

            segments[i] = $"{key}={SecretMask.Mask(rawValue)}";
        }

        return string.Join(';', segments);
    }

    private static List<string> SplitConnectionStringSegments(string input)
    {
        var result = new List<string>();
        var start = 0;
        char quote = '\0';

        for (var i = 0; i < input.Length; i++)
        {
            var ch = input[i];
            if (quote != '\0')
            {
                if (ch == quote)
                {
                    if (i + 1 < input.Length && input[i + 1] == quote)
                    {
                        i++;
                        continue;
                    }
                    quote = '\0';
                }
            }
            else if (ch is '"' or '\'')
            {
                quote = ch;
            }
            else if (ch == ';')
            {
                if (i > start)
                    result.Add(input[start..i]);
                start = i + 1;
            }
        }

        if (start < input.Length)
            result.Add(input[start..]);

        return result;
    }

    private static string? Get(Dictionary<string, string?> dict, string key)
        => dict.TryGetValue(key, out var value) && !string.IsNullOrWhiteSpace(value) ? value.Trim() : null;

    private static string? FirstNonEmpty(params string?[] values)
    {
        foreach (var v in values)
        {
            if (!string.IsNullOrWhiteSpace(v))
                return v.Trim();
        }
        return null;
    }

    private static bool ParseBool(string? value)
        => value is not null && (value.Equals("true", StringComparison.OrdinalIgnoreCase)
                                 || value.Equals("1", StringComparison.Ordinal)
                                 || value.Equals("yes", StringComparison.OrdinalIgnoreCase));
}

public static class SecretMask
{
    public static string Mask(string? secret)
    {
        if (string.IsNullOrEmpty(secret))
            return "<none>";
        if (secret.Length <= 4)
            return new string('*', secret.Length);
        return $"***{secret[^2..]} (len={secret.Length})";
    }
}
