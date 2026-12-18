using Toolbox.Core.Common;

namespace Toolbox.Core.Connection;

/// <summary>
/// 统一认证框架支持的 8 种微软认证模式，覆盖 Dataverse Online（国际版/中国区/美国政府云）与 OP 本地版（AD/IFD）。
/// </summary>
public enum AuthMode
{
    /// <summary>Online 浏览器交互式登录（MSAL Authorization Code + PKCE，支持同租户多资源无感复换 Token）。</summary>
    Interactive,

    /// <summary>Online 设备码登录（MSAL DeviceCode，适用于受限终端或指定浏览器 Profile）。</summary>
    DeviceCode,

    /// <summary>Online 应用密钥（ClientId + TenantId + ClientSecret）。</summary>
    ClientSecret,

    /// <summary>Online 客户端证书（PFX 文件路径或 Windows 证书存储 Thumbprint）。</summary>
    Certificate,

    /// <summary>连接字符串直连（自动区分 Online ServiceClient / OP AD / OP IFD）。</summary>
    ConnString,

    /// <summary>OP 本地版 AD / Windows 集成认证（SSPI NTLM / Kerberos，支持免密或 Domain\User）。</summary>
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
        null or "" or "auto" or "interactive" or "oauth" or "browser" => AuthMode.Interactive,
        "devicecode" or "device" or "device-code" => AuthMode.DeviceCode,
        "clientsecret" or "secret" or "app" => AuthMode.ClientSecret,
        "certificate" or "cert" => AuthMode.Certificate,
        "conn" or "connstring" or "connectionstring" => AuthMode.ConnString,
        "ad" or "ntlm" or "kerberos" or "windows" or "onprem" or "op" => AuthMode.Ad,
        "ifd" or "adfs" => AuthMode.Ifd,
        "token" or "accesstoken" or "bearer" => AuthMode.AccessToken,
        _ => throw new UsageException($"不支持的认证方式：'{value}'。支持 interactive / devicecode / clientsecret / certificate / connstring / ad / ifd / accesstoken。")
    };

    public static string Describe(AuthMode mode) => mode switch
    {
        AuthMode.Interactive => "Online 交互登录 (MSAL)",
        AuthMode.DeviceCode => "Online 设备码 (DeviceCode)",
        AuthMode.ClientSecret => "Online 应用密钥 (ClientSecret)",
        AuthMode.Certificate => "Online 客户端证书 (Certificate)",
        AuthMode.ConnString => "连接字符串直连",
        AuthMode.Ad => "OP 本地版 AD / Windows 认证",
        AuthMode.Ifd => "OP 本地版 IFD / ADFS OAuth",
        AuthMode.AccessToken => "AccessToken 应急模式",
        _ => mode.ToString()
    };
}
