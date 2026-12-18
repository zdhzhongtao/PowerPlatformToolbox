using System.Data.Common;
using DvSec.Cli.Common;

namespace DvSec.Cli.Connection;

/// <summary>
/// 连接参数归一化：--conn（原样 conn string）/ --url + 各部分（自组 conn string）/ device code。
/// 原则：不保存、不打印任何密钥明文；密钥来源优先级 = 命令行 &gt; 环境变量 &gt; conn string 内联。
/// </summary>
public sealed record ConnectionSpec
{
    public required string OrgUrl { get; init; }
    public required AuthMode AuthMode { get; init; }
    public required CloudProfile Cloud { get; init; }

    public string? RawConnectionString { get; init; }
    public string? ClientId { get; init; }
    public string? ClientSecret { get; init; }
    public string? TenantId { get; init; }
    public string? Username { get; init; }
    public bool RequireNewInstance { get; init; } = true;

    public const string EnvClientId = "DVSEC_CLIENT_ID";
    public const string EnvClientSecret = "DVSEC_CLIENT_SECRET";
    public const string EnvTenantId = "DVSEC_TENANT_ID";

    public string DescribeAuth()
    {
        var detail = AuthMode switch
        {
            AuthMode.ClientSecret => $"AppId={ClientId ?? "<missing>"}, Secret={SecretMask.Mask(ClientSecret)}",
            AuthMode.Interactive => $"User={Username ?? "<prompt>"}, LoginPrompt=Auto",
            AuthMode.DeviceCode => $"ClientId={ClientId ?? "<missing>"}, Tenant={TenantId ?? "organizations"}",
            _ => "as-provided"
        };
        return $"{AuthModeText.Describe(AuthMode)} [{detail}]";
    }

    public static ConnectionSpec Create(
        string? conn,
        string? url,
        string? auth,
        string? clientId,
        string? clientSecret,
        string? tenantId,
        string? username,
        string? cloud,
        string? authority,
        bool requireNewInstance)
    {
        var keys = ParseConnectionString(conn);

        var effectiveUrl = FirstNonEmpty(
            url,
            Get(keys, "Url"),
            Get(keys, "ServiceUri"),
            Get(keys, "Server"));

        if (string.IsNullOrWhiteSpace(effectiveUrl))
            throw new UsageException("缺少组织地址。请传 --conn \"<connection string>\"，或 --url https://<org>.crm.dynamics.com");

        effectiveUrl = NormalizeUrl(effectiveUrl!);

        var explicitAuth = string.IsNullOrWhiteSpace(auth) || auth.Trim().Equals("auto", StringComparison.OrdinalIgnoreCase)
            ? (AuthMode?)null
            : AuthModeText.Parse(auth);

        var effectiveClientId = FirstNonEmpty(clientId, Environment.GetEnvironmentVariable(EnvClientId), Get(keys, "ClientId"));
        var effectiveSecret = FirstNonEmpty(clientSecret, Environment.GetEnvironmentVariable(EnvClientSecret), Get(keys, "ClientSecret"));
        var effectiveTenant = FirstNonEmpty(tenantId, Environment.GetEnvironmentVariable(EnvTenantId), Get(keys, "TenantId"));
        var effectiveUser = FirstNonEmpty(username, Get(keys, "Username"), Get(keys, "UserId"));

        var effectiveAuth = explicitAuth ?? ResolveDefaultAuth(conn, keys, effectiveClientId, effectiveSecret);

        if (effectiveAuth == AuthMode.ConnString && string.IsNullOrWhiteSpace(conn))
            throw new UsageException("AuthType=connstring 需要 --conn。若想用 URL + 参数构造连接，请指定 --auth interactive 或 --auth clientsecret。");

        CloudProfile resolvedCloud;
        try
        {
            resolvedCloud = CloudProfile.Resolve(cloud, effectiveUrl, authority);
        }
        catch (UriFormatException ex)
        {
            throw new UsageException($"URL 格式不合法：{ex.Message}");
        }

        return new ConnectionSpec
        {
            OrgUrl = effectiveUrl,
            AuthMode = effectiveAuth,
            Cloud = resolvedCloud,
            RawConnectionString = effectiveAuth == AuthMode.ConnString ? conn : null,
            ClientId = effectiveClientId,
            ClientSecret = effectiveSecret,
            TenantId = effectiveTenant,
            Username = effectiveUser,
            RequireNewInstance = requireNewInstance
        };
    }

    private static AuthMode ResolveDefaultAuth(string? conn, Dictionary<string, string?> keys, string? clientId, string? secret)
    {
        // 给了 conn string 就原样交给 ServiceClient（AuthType 由它自己解析），
        // 这样调用方粘一段现成的连接串就能跑，也避免我们二次解释 auth 语义。
        if (!string.IsNullOrWhiteSpace(conn))
            return AuthMode.ConnString;

        if (!string.IsNullOrWhiteSpace(clientId) && !string.IsNullOrWhiteSpace(secret))
            return AuthMode.ClientSecret;

        return AuthMode.Interactive;
    }

    public static string NormalizeUrl(string url)
    {
        var trimmed = url.Trim().TrimEnd('/');
        if (!trimmed.Contains("://", StringComparison.Ordinal))
            trimmed = "https://" + trimmed;
        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri)
            || (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp)
            || string.IsNullOrWhiteSpace(uri.Host))
        {
            throw new UsageException($"组织地址不合法：'{url}'（请使用 https://<org>.crm.dynamics.com）");
        }
        return uri.GetLeftPart(UriPartial.Authority);
    }

    private static Dictionary<string, string?> ParseConnectionString(string? conn)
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
            throw new UsageException($"connection string 解析失败：{ex.Message}");
        }

        return dict;
    }

    private static string? Get(Dictionary<string, string?> dict, string key)
        => dict.TryGetValue(key, out var value) && !string.IsNullOrWhiteSpace(value) ? value : null;

    private static string? FirstNonEmpty(params string?[] values)
    {
        foreach (var value in values)
        {
            if (!string.IsNullOrWhiteSpace(value))
                return value.Trim();
        }
        return null;
    }
}

public static class SecretMask
{
    /// <summary>日志/终端里只露出长度与末 2 位，避免密钥泄漏到截图和日志文件。</summary>
    public static string Mask(string? secret)
    {
        if (string.IsNullOrEmpty(secret))
            return "<none>";
        if (secret.Length <= 4)
            return new string('*', secret.Length);
        return $"***{secret[^2..]} (len={secret.Length})";
    }
}
