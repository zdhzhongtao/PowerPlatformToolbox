using System.Net;
using System.Text;

namespace Toolbox.Core.Common;

public sealed class UsageException : Exception
{
    public UsageException(string message, Exception? inner = null) : base(message, inner) { }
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

public static class ErrorDiagnostics
{
    public static string DescribeExceptionChain(Exception? ex)
    {
        if (ex is null) return "未知错误";
        var sb = new StringBuilder();
        var cur = ex;
        var depth = 0;
        while (cur is not null && depth < 6)
        {
            if (depth > 0) sb.Append(" -> ");
            sb.Append(cur.Message);
            cur = cur.InnerException;
            depth++;
        }
        return sb.ToString();
    }

    public static string? BuildHint(
        Exception? ex,
        HttpStatusCode? statusCode,
        string? body,
        bool isOnPremises,
        string? orgUrl,
        string? cloudName)
    {
        var text = $"{ex} {body}";

        if (statusCode == HttpStatusCode.Unauthorized || text.Contains("401", StringComparison.Ordinal))
        {
            return isOnPremises
                ? "HTTP 401 未授权：请检查 OP AD 域/用户名/密码（或是否启用 Windows 集成认证），以及 IFD/ADFS Token 是否过期。"
                : $"HTTP 401 未授权：Token 可能已过期或云/租户不匹配（当前云：{cloudName}）。请重新连接或核对 TenantId。";
        }

        if (statusCode == HttpStatusCode.Forbidden || text.Contains("0x80040220", StringComparison.OrdinalIgnoreCase))
        {
            return "HTTP 403 无权限：认证已通过，但当前账号或 Application User 在目标环境缺少安全角色权限。";
        }

        if (text.Contains("AADSTS", StringComparison.OrdinalIgnoreCase) || text.Contains("authority", StringComparison.OrdinalIgnoreCase))
        {
            return $"Entra ID 认证异常（当前云：{cloudName}）：21Vianet 中国区请选择 China 云（login.chinacloudapi.cn），国际版请选择 Global（login.microsoftonline.com），并核对 TenantId 与 ClientId。";
        }

        if (text.Contains("SSL", StringComparison.OrdinalIgnoreCase)
            || text.Contains("certificate", StringComparison.OrdinalIgnoreCase)
            || text.Contains("AuthenticationException", StringComparison.OrdinalIgnoreCase))
        {
            return isOnPremises
                ? "TLS/证书校验失败：若 OP 本地版使用自签名或内网 CA 证书，请勾选「信任自签名证书」。"
                : "TLS/证书校验失败：请检查企业代理或根证书配置。";
        }

        if (statusCode == HttpStatusCode.NotFound)
        {
            return isOnPremises
                ? $"HTTP 404：请核对 OP 组织地址是否保留完整组织路径（当前：{orgUrl}，例如 http://crm.corp.local:5555/Contoso）。"
                : $"HTTP 404：请核对组织 URL 是否正确（当前：{orgUrl}）。";
        }

        return null;
    }
}
