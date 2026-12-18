using Azure.Core;
using Azure.Identity;
using DvSec.Cli.Common;
using Microsoft.PowerPlatform.Dataverse.Client;
using Serilog;

namespace DvSec.Cli.Connection;

/// <summary>
/// 认证入口。两条路线：
///   1) ConnString  —— 原样使用调用方给的 connection string，交给 ServiceClient 自己解析（最省事的"我给一个 conn string 就能跑"）。
///   2) 受控认证    —— ClientSecret / Interactive / DeviceCode 一律用 Azure.Identity 取 token，
///                     再 ServiceClient(Uri, tokenProvider) 构造。好处是 authority 可以显式指定，
///                     21Vianet 中国版（login.chinacloudapi.cn）不会被 SDK 的域名推断带偏。
/// 失败一律抛 ConnectionFailedException，内含完整底层异常链。
/// </summary>
public static class DataverseConnector
{
    public static ReadOnlyService Connect(ConnectionSpec spec, Action<DeviceCodeInfo>? onDeviceCode = null)
    {
        Log.Information("连接目标 url={Url} auth={Auth} cloud={Cloud} authority={Authority}",
            spec.OrgUrl, spec.AuthMode, spec.Cloud.Name, spec.Cloud.AuthorityHost);

        return spec.AuthMode == AuthMode.ConnString
            ? ConnectWithConnectionString(spec)
            : ConnectWithTokenProvider(spec, onDeviceCode);
    }

    private static ReadOnlyService ConnectWithConnectionString(ConnectionSpec spec)
    {
        var connectionString = spec.RawConnectionString!;
        Log.Debug("connection string (masked): {Conn}", RedactConnectionString(connectionString));

        ServiceClient client;
        try
        {
            client = new ServiceClient(connectionString);
        }
        catch (Exception ex)
        {
            throw new ConnectionFailedException(
                $"ServiceClient 初始化失败（connection string 模式）。\n{ErrorFormatter.Describe(ex)}" +
                AuthorityHint(ex, spec), ex);
        }

        return EnsureReady(client, spec);
    }

    private static ReadOnlyService ConnectWithTokenProvider(ConnectionSpec spec, Action<DeviceCodeInfo>? onDeviceCode)
    {
        var credential = CreateCredential(spec, onDeviceCode);

        // app-only（ClientSecret）必须用 /.default；delegated（交互 / 设备码）用 /user_impersonation。
        // 写错会拿到 AADSTS1002012 invalid_scope。
        var scope = spec.AuthMode == AuthMode.ClientSecret
            ? spec.OrgUrl.TrimEnd('/') + "/.default"
            : spec.OrgUrl.TrimEnd('/') + "/user_impersonation";
        Log.Debug("token scope={Scope}", scope);

        ServiceClient client;
        try
        {
            client = new ServiceClient(
                new Uri(spec.OrgUrl),
                async _ =>
                {
                    var token = await credential.GetTokenAsync(new TokenRequestContext([scope]), CancellationToken.None);
                    return token.Token;
                },
                useUniqueInstance: true);
        }
        catch (Exception ex)
        {
            throw new ConnectionFailedException(
                $"ServiceClient 初始化失败（{AuthModeText.Describe(spec.AuthMode)}，authority={spec.Cloud.AuthorityHost}，scope={scope}）。\n" +
                ErrorFormatter.Describe(ex) + AuthorityHint(ex, spec) + PermissionHint(ex, spec), ex);
        }

        return EnsureReady(client, spec);
    }

    private static ReadOnlyService EnsureReady(ServiceClient client, ConnectionSpec spec)
    {
        try
        {
            if (!client.IsReady)
                throw new ConnectionFailedException(
                    ErrorFormatter.DescribeClientFailure(client) + AuthorityHint(client.LastException, spec)
                    + PermissionHint(client.LastException, spec));

            return new ReadOnlyService(client);
        }
        catch
        {
            client.Dispose();
            throw;
        }
    }

    private static TokenCredential CreateCredential(ConnectionSpec spec, Action<DeviceCodeInfo>? onDeviceCode)
    {
        var tenant = string.IsNullOrWhiteSpace(spec.TenantId) ? null : spec.TenantId;

        switch (spec.AuthMode)
        {
            case AuthMode.ClientSecret:
                if (string.IsNullOrWhiteSpace(spec.ClientId) || string.IsNullOrWhiteSpace(spec.ClientSecret))
                    throw new UsageException(
                        "ClientSecret 模式需要 --client-id 与 --client-secret（或环境变量 DVSEC_CLIENT_ID / DVSEC_CLIENT_SECRET）。");
                if (tenant is null)
                    throw new UsageException(
                        "ClientSecret 模式需要 --tenant（Tenant ID 或 xxx.onmicrosoft.com）。\n" +
                        "应用密钥换 token 必须知道租户；不知道租户可以用 --auth devicecode 或 --auth interactive。");

                return new ClientSecretCredential(tenant, spec.ClientId!, spec.ClientSecret!,
                    new ClientSecretCredentialOptions { AuthorityHost = spec.Cloud.AuthorityHost });

            case AuthMode.Interactive:
                return new InteractiveBrowserCredential(new InteractiveBrowserCredentialOptions
                {
                    AuthorityHost = spec.Cloud.AuthorityHost,
                    TenantId = tenant ?? "organizations",
                    ClientId = spec.ClientId ?? KnownPublicClientId,
                    LoginHint = spec.Username
                });

            case AuthMode.DeviceCode:
                var clientId = spec.ClientId;
                if (string.IsNullOrWhiteSpace(clientId))
                {
                    clientId = KnownPublicClientId;
                    Log.Information("未提供 --client-id，使用微软 Dataverse 示例公开客户端 {ClientId}", clientId);
                }

                return new DeviceCodeCredential(new DeviceCodeCredentialOptions
                {
                    AuthorityHost = spec.Cloud.AuthorityHost,
                    TenantId = tenant ?? "organizations",
                    ClientId = clientId,
                    DeviceCodeCallback = (info, _) =>
                    {
                        onDeviceCode?.Invoke(info);
                        return Task.CompletedTask;
                    }
                });

            default:
                throw new InvalidOperationException($"{spec.AuthMode} 不走 token provider 路线。");
        }
    }

    /// <summary>微软官方文档里给 Dataverse 样例用的公开客户端 app id（不是密钥，可公开）。</summary>
    private const string KnownPublicClientId = "51f81489-12ee-4a9e-aaae-a2591f45987d";

    private static string AuthorityHint(Exception? ex, ConnectionSpec spec)
    {
        var text = ex?.ToString() ?? string.Empty;
        var aboutAuthority = text.Contains("authority", StringComparison.OrdinalIgnoreCase)
                             || text.Contains("AADSTS", StringComparison.OrdinalIgnoreCase)
                             || text.Contains("realm", StringComparison.OrdinalIgnoreCase);

        if (!aboutAuthority)
            return string.Empty;

        return "\n提示：这类错误通常是 cloud / authority / tenant 不匹配。\n" +
               $"  当前 cloud={spec.Cloud.Name}，authority={spec.Cloud.AuthorityHost}\n" +
               "  21Vianet 中国版请加 --cloud china（或 --authority https://login.chinacloudapi.cn），并补 --tenant。\n" +
               "  也可以先用 --auth devicecode 验证账号到底在哪个云。";
    }

    /// <summary>token 拿到了但 Dataverse 拒绝（403 / 缺权限）时的针对性提示。</summary>
    private static string PermissionHint(Exception? ex, ConnectionSpec spec)
    {
        var text = ex?.ToString() ?? string.Empty;
        var denied = text.Contains("403", StringComparison.Ordinal)
                     || text.Contains("Forbidden", StringComparison.OrdinalIgnoreCase)
                     || text.Contains("0x80040220", StringComparison.OrdinalIgnoreCase)
                     || text.Contains("prvRead", StringComparison.OrdinalIgnoreCase);

        if (!denied)
            return string.Empty;

        return spec.AuthMode == AuthMode.ClientSecret
            ? "\n提示：token 已取到，但被 Dataverse 拒绝。ClientSecret 是 app-only 身份，\n" +
              "  需要在目标环境把该 Application ID 创建为 Application User 并分配安全角色。"
            : "\n提示：token 已取到，但被 Dataverse 拒绝。检查该账号是否有 Dataverse 许可、是否被禁用。";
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
        "AccessToken"
    };

    /// <summary>日志/终端展示用：把 ClientSecret / Password / AccessToken 等敏感值替换掉（支持引号内分号）。</summary>
    public static string RedactConnectionString(string connectionString)
    {
        if (string.IsNullOrEmpty(connectionString))
            return string.Empty;

        var segments = SplitConnectionStringSegments(connectionString);
        for (var i = 0; i < segments.Count; i++)
        {
            var seg = segments[i];
            var eq = seg.IndexOf('=');
            if (eq <= 0)
                continue;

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
}
