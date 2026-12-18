using DvSec.Cli.Common;

namespace DvSec.Cli.Connection;

/// <summary>
/// 认证方式。M0 要求三套兜底可切换，因此这里不是"二选一"，而是四选一 + auto。
/// </summary>
public enum AuthMode
{
    /// <summary>原样使用调用方给的 connection string（AuthType 由 conn string 自己决定）。</summary>
    ConnString,

    /// <summary>AuthType=OAuth + LoginPrompt=Auto，弹交互式登录窗口。</summary>
    Interactive,

    /// <summary>AuthType=ClientSecret，应用注册 + 客户端密钥。</summary>
    ClientSecret,

    /// <summary>Azure.Identity DeviceCodeCredential，浏览器不可用/交互被拦时的兜底。</summary>
    DeviceCode
}

public static class AuthModeText
{
    public static AuthMode Parse(string? value) => value?.Trim().ToLowerInvariant() switch
    {
        null or "" or "auto" => AuthMode.ConnString, // 由 ConnectionSpec 决定，这里只做占位
        "conn" or "connstring" or "connectionstring" => AuthMode.ConnString,
        "interactive" or "oauth" or "loginprompt" => AuthMode.Interactive,
        "clientsecret" or "secret" or "app" => AuthMode.ClientSecret,
        "devicecode" or "device" or "device-code" => AuthMode.DeviceCode,
        _ => throw new UsageException($"--auth 只接受 auto|connstring|interactive|clientsecret|devicecode，收到 '{value}'")
    };

    public static string Describe(AuthMode mode) => mode switch
    {
        AuthMode.ConnString => "ConnectionString（原样使用 --conn）",
        AuthMode.Interactive => "OAuth + LoginPrompt=Auto（交互式）",
        AuthMode.ClientSecret => "OAuth + ClientSecret（应用密钥）",
        AuthMode.DeviceCode => "Azure.Identity DeviceCode（设备码）",
        _ => mode.ToString()
    };
}
