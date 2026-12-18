using System.Reflection;
using System.ServiceModel;
using System.Text;
using System.Text.RegularExpressions;
using DvSec.Cli.Connection;
using Microsoft.Crm.Sdk.Messages;
using Microsoft.PowerPlatform.Dataverse.Client;
using Microsoft.Xrm.Sdk;

namespace DvSec.Cli.Common;

/// <summary>
/// 异常展开。连接失败时必须把底层原因完整打出来（error code / trace / inner chain），
/// 不允许只留一句 "连接失败"。
/// </summary>
public static class ErrorFormatter
{
    public static string Describe(Exception ex)
    {
        var sb = new StringBuilder();
        var depth = 0;
        Exception? current = ex;

        while (current is not null && depth < 10)
        {
            var indent = depth == 0 ? "" : new string(' ', depth * 2) + "└─ ";
            sb.AppendLine($"{indent}{current.GetType().FullName}: {current.Message}");

            DetailLines(current).ForEach(line => sb.AppendLine($"{new string(' ', depth * 2 + 3)}{line}"));

            current = current.InnerException;
            depth++;
        }

        return sb.ToString().TrimEnd();
    }

    private static List<string> DetailLines(Exception ex)
    {
        var lines = new List<string>();

        if (ex.HResult != 0)
            lines.Add($"HResult: 0x{ex.HResult:X8} ({ex.HResult})");

        switch (ex)
        {
            case FaultException<OrganizationServiceFault> faultException:
                var fault = faultException.Detail;
                if (fault is not null)
                {
                    lines.Add($"ErrorCode: 0x{fault.ErrorCode:X8} ({(int)fault.ErrorCode})");
                    lines.Add($"ErrorDetails: {fault.ErrorDetails}");
                    if (!string.IsNullOrWhiteSpace(fault.TraceText))
                        lines.Add("TraceText: " + fault.TraceText.Trim());
                    if (fault.InnerFault is not null)
                        lines.Add($"InnerFault: {fault.InnerFault.ErrorCode} / {fault.InnerFault.Message}");
                }
                break;

            case AggregateException aggregate:
                lines.Add("InnerExceptions: " + string.Join(" | ", aggregate.InnerExceptions.Select(e => e.Message)));
                break;
        }

        // MSAL / Azure.Identity 把关键信息放在 Data 或 AdditionalProperties 里；敏感字段必须脱敏
        if (ex.Data is { Count: > 0 })
        {
            foreach (System.Collections.DictionaryEntry entry in ex.Data)
            {
                if (entry.Value is null)
                    continue;
                var key = entry.Key?.ToString() ?? string.Empty;
                var raw = entry.Value.ToString() ?? string.Empty;
                var safeValue = SanitizeDataValue(key, raw);
                lines.Add($"Data[{key}]: {safeValue}");
            }
        }

        foreach (var property in InterestingProperties(ex))
            lines.Add($"{property.Key}: {property.Value}");

        return lines;
    }

    /// <summary>Azure.Identity 的 AuthenticationFailedException 把错误码放在属性上，不在 Message 里。</summary>
    private static IEnumerable<KeyValuePair<string, object?>> InterestingProperties(Exception ex)
    {
        var wanted = new[] { "ErrorCode", "StatusCode", "Authority", "TenantId", "ClientId", "Scopes" };
        foreach (var name in wanted)
        {
            var property = ex.GetType().GetProperty(name, BindingFlags.Public | BindingFlags.Instance);
            var value = property?.GetValue(ex);
            if (value is not null)
                yield return new KeyValuePair<string, object?>(name, value);
        }
    }

    /// <summary>
    /// FetchXML 聚合查询的 50000 条上限（错误码 0x8004E023）。
    /// 这是"查询方式不适合大表"，不是权限问题，不能当成连接或权限故障处理。
    /// </summary>
    public static bool IsRecordLimit(Exception ex)
    {
        Exception? current = ex;
        for (var depth = 0; current is not null && depth < 10; depth++, current = current.InnerException)
        {
            if (current is FaultException<OrganizationServiceFault> { Detail: { } fault })
            {
                if ((int)fault.ErrorCode == AggregatedRecordLimitErrorCode)
                    return true;
                if (fault.InnerFault is not null && (int)fault.InnerFault.ErrorCode == AggregatedRecordLimitErrorCode)
                    return true;
            }

            if (current.Message.Contains("maximum record limit", StringComparison.OrdinalIgnoreCase))
                return true;
        }

        return false;
    }

    private static readonly string[] SensitiveKeyMarkers =
    [
        "secret", "password", "pwd", "pass", "accesstoken", "refreshtoken", "idtoken",
        "token", "authorization", "bearer", "credential", "apikey", "api_key", "privatekey", "assertion"
    ];

    private static string SanitizeDataValue(string key, string value)
    {
        if (key.Contains("connectionstring", StringComparison.OrdinalIgnoreCase)
            || key.Contains("connstr", StringComparison.OrdinalIgnoreCase))
        {
            return DataverseConnector.RedactConnectionString(value);
        }

        if (!key.EndsWith("Path", StringComparison.OrdinalIgnoreCase)
            && SensitiveKeyMarkers.Any(marker => key.Contains(marker, StringComparison.OrdinalIgnoreCase)))
        {
            return SecretMask.Mask(value);
        }

        // 若值里内联了连接串密钥或 Bearer token，做二次脱敏
        var redacted = Regex.Replace(
            value,
            @"(?i)\b(ClientSecret|AppSecret|Secret|CertificatePassword|Password|Pwd|Pass|AccessToken)\s*=\s*(?:""[^""]*""|'[^']*'|[^;\s]+)",
            m => $"{m.Groups[1].Value}=***");
        redacted = Regex.Replace(redacted, @"(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*", "Bearer ***");
        return redacted;
    }

    private const int AggregatedRecordLimitErrorCode = -2147164125; // 0x8004E023

    /// <summary>ServiceClient 在构造函数不抛异常但 IsReady=false 时用这个拼原因。</summary>
    public static string DescribeClientFailure(ServiceClient client)
    {
        var sb = new StringBuilder();
        sb.AppendLine("ServiceClient 已创建但未就绪（IsReady = false）。");
        if (!string.IsNullOrWhiteSpace(client.LastError))
            sb.AppendLine($"LastError: {client.LastError}");
        if (client.LastException is not null)
            sb.AppendLine("LastException:");
        return client.LastException is null
            ? sb.ToString().TrimEnd()
            : sb + "  " + Describe(client.LastException).Replace("\n", "\n  ");
    }
}
