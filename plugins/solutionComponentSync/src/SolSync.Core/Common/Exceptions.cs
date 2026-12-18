using System.Net;
using System.Net.Http;
using System.Security.Authentication;

namespace SolSync.Core.Common;

public sealed class UsageException : Exception
{
    public UsageException(string message) : base(message) { }
    public UsageException(string message, Exception inner) : base(message, inner) { }
}

public sealed class ConnectionFailedException : Exception
{
    public string? DiagnosticHint { get; }

    public ConnectionFailedException(string message, string? diagnosticHint = null, Exception? inner = null)
        : base(message, inner)
    {
        DiagnosticHint = diagnosticHint;
    }
}

public sealed class DataverseApiException : Exception
{
    public HttpStatusCode? StatusCode { get; }
    public string? DiagnosticHint { get; }
    public string? RawResponse { get; }
    public string? RequestUrl { get; }

    public DataverseApiException(
        string message,
        HttpStatusCode? statusCode = null,
        string? diagnosticHint = null,
        string? rawResponse = null,
        Exception? inner = null,
        string? requestUrl = null)
        : base(message, inner)
    {
        StatusCode = statusCode;
        DiagnosticHint = diagnosticHint;
        RawResponse = rawResponse;
        RequestUrl = requestUrl;
    }
}

/// <summary>
/// 针对 Online / OP 本地版常见故障生成可操作的中文排查建议。
/// </summary>
public static class ErrorDiagnostics
{
    public static string DescribeExceptionChain(Exception? ex)
    {
        if (ex is null) return string.Empty;
        var parts = new List<string>();
        var cur = ex;
        var depth = 0;
        while (cur is not null && depth < 6)
        {
            if (!string.IsNullOrWhiteSpace(cur.Message) && !parts.Contains(cur.Message))
                parts.Add(cur.Message);
            cur = cur.InnerException;
            depth++;
        }
        return string.Join(" → ", parts);
    }

    public static string? BuildHint(
        Exception? ex,
        HttpStatusCode? statusCode = null,
        string? rawBody = null,
        bool isOnPremises = false,
        string? orgUrl = null,
        string? cloudName = null)
    {
        var combined = $"{ex?.ToString()} {rawBody}";

        // 1. 自签名 / SSL 证书错误
        if (ex is AuthenticationException
            || combined.Contains("RemoteCertificate", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("SSL connection could not be established", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("certificate", StringComparison.OrdinalIgnoreCase) && combined.Contains("trust", StringComparison.OrdinalIgnoreCase))
        {
            return "检测到 HTTPS 证书校验失败。若连接的是内网 OP 本地版或测试环境（自签名证书），请勾选「信任内网自签名 HTTPS 证书」后重试，或将企业根证书导入本机受信任根证书颁发机构。";
        }

        // 2. OP NTLM / Kerberos 401
        if (statusCode == HttpStatusCode.Unauthorized || combined.Contains("401", StringComparison.Ordinal))
        {
            if (isOnPremises)
            {
                return "OP 本地版返回 401 Unauthorized。排查建议：\n"
                     + "1) 确认组织地址保留了完整的组织路径（例如 https://crm.corp.local/Contoso，不要漏掉 /OrgName）；\n"
                     + "2) 若使用手动凭据，请核对 Domain（NetBIOS 域名）、Username 与 Password；\n"
                     + "3) 若当前 Windows 账号不在该域或未在 CRM 中启用，请取消「使用当前 Windows 登录凭据」并改填域账号密码。";
            }

            return "认证失败（401 Unauthorized）。排查建议：\n"
                 + "1) 若使用 AccessToken 应急模式，请确认 Token 未过期且 Audience 与当前环境 URL 一致；\n"
                 + "2) 若连接中国区 21Vianet（.dynamics.cn），请确认云选择为「中国区 21Vianet」或「自动」。";
        }

        // 3. 21Vianet / Authority / Tenant 不匹配
        if (combined.Contains("AADSTS", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("authority", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("realm", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("invalid_scope", StringComparison.OrdinalIgnoreCase))
        {
            var isCn = orgUrl?.Contains(".dynamics.cn", StringComparison.OrdinalIgnoreCase) == true;
            return "Azure AD / Entra ID 身份认证异常（Authority 或 Tenant 不匹配）。排查建议：\n"
                 + $"1) 当前云配置：{cloudName ?? "自动"}；"
                 + (isCn
                     ? "检测到 .dynamics.cn 域名，请确保使用中国区 21Vianet（https://login.chinacloudapi.cn）并填写正确的 Tenant ID；\n"
                     : "中国区环境请切换「中国区 21Vianet」，国际版请选「国际版」；\n")
                 + "2) ClientSecret 模式必须填写该应用注册对应的 Tenant ID；\n"
                 + "3) 若浏览器交互被拦截，可切换到「设备码 DeviceCode」模式验证账号归属。";
        }

        // 4. 403 权限不足
        if (statusCode == HttpStatusCode.Forbidden
            || combined.Contains("0x80040220", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("prvRead", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("prvWrite", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("Principal user", StringComparison.OrdinalIgnoreCase))
        {
            return "权限不足（403 Forbidden / 缺少 Dataverse 权限）。排查建议：\n"
                 + "1) 查看和向 Solution 添加组件通常需要 System Customizer 或 System Administrator 安全角色；\n"
                 + "2) 若使用 ClientSecret（Application User），请确认已在 Power Platform 管理中心为该 App ID 创建 Application User 并分配对应角色。";
        }

        // 5. Managed Solution 禁止修改
        if (combined.Contains("0x8004F017", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("managed solution", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("Cannot add component to a managed", StringComparison.OrdinalIgnoreCase))
        {
            return "目标全量包是托管解决方案（Managed Solution），Dataverse 禁止向托管包中添加组件。请在左侧重新选择一个非托管（Unmanaged）解决方案作为目标全量包。";
        }

        // 6. 404 路径错误（常见于 OP 漏写组织名或 URL 拼错）
        if (statusCode == HttpStatusCode.NotFound)
        {
            if (isOnPremises)
            {
                return "未找到 Web API 端点（404）。OP 本地版请确认组织地址包含组织名称路径（如 https://crm.corp.local/Contoso），且 CRM 版本为 8.2 及以上（支持 /api/data/v8.2+）。";
            }
            return "目标资源或 Web API 端点不存在（404）。请核对组织地址拼写或所连环境是否正确。";
        }

        // 7. 429 限流
        if (statusCode == (HttpStatusCode)429)
        {
            return "触发 Dataverse API 保护限流（429 Too Many Requests）。系统已自动退避重试；如持续出现，请稍后使用「仅重试失败项」。";
        }

        return null;
    }
}
