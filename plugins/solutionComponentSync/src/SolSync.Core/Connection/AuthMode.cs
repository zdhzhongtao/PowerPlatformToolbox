using SolSync.Core.Common;

namespace SolSync.Core.Connection;

/// <summary>
/// 支持的 6 种核心认证方式 + AccessToken 应急模式，覆盖 Dataverse Online 与 OP 本地版。
/// </summary>
public enum AuthMode
{
    /// <summary>连接字符串直连（自动区分 Online ServiceClient / OP AD / OP IFD）。</summary>
    ConnString,

    /// <summary>Online 交互登录（Azure.Identity InteractiveBrowserCredential）。</summary>
    Interactive,

    /// <summary>Online 应用密钥（ClientId + TenantId + ClientSecret）。</summary>
    ClientSecret,

    /// <summary>Online 设备码（DeviceCodeCredential，在页面展示设备码和登录链接）。</summary>
    DeviceCode,

    /// <summary>OP 本地版 AD / Windows 集成认证（NTLM / Kerberos）。</summary>
    Ad,

    /// <summary>OP 本地版 IFD / ADFS OAuth。</summary>
    Ifd,

    /// <summary>应急 Bearer AccessToken 直连（Online / IFD 通用）。</summary>
    AccessToken
}

public static class AuthModeText
{
    public static AuthMode Parse(string? value) => value?.Trim().ToLowerInvariant() switch
    {
        null or "" or "auto" => AuthMode.Interactive,
        "conn" or "connstring" or "connectionstring" => AuthMode.ConnString,
        "interactive" or "oauth" or "browser" => AuthMode.Interactive,
        "clientsecret" or "secret" or "app" => AuthMode.ClientSecret,
        "devicecode" or "device" or "device-code" => AuthMode.DeviceCode,
        "ad" or "ntlm" or "kerberos" or "windows" or "onprem" or "op" => AuthMode.Ad,
        "ifd" or "adfs" => AuthMode.Ifd,
        "token" or "accesstoken" or "bearer" => AuthMode.AccessToken,
        _ => throw new UsageException($"不支持的认证方式：'{value}'。支持 connstring / interactive / clientsecret / devicecode / ad / ifd / accesstoken。")
    };

    public static string Describe(AuthMode mode) => mode switch
    {
        AuthMode.ConnString => "连接字符串直连",
        AuthMode.Interactive => "Online 交互登录",
        AuthMode.ClientSecret => "Online 应用密钥 (ClientSecret)",
        AuthMode.DeviceCode => "Online 设备码 (DeviceCode)",
        AuthMode.Ad => "OP 本地版 AD / Windows 认证",
        AuthMode.Ifd => "OP 本地版 IFD / ADFS OAuth",
        AuthMode.AccessToken => "AccessToken 应急模式",
        _ => mode.ToString()
    };
}
