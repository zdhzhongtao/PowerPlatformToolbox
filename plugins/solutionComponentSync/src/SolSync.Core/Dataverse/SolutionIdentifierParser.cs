using System.Text.RegularExpressions;
using SolSync.Core.Dataverse;

namespace SolSync.Core.Dataverse;

/// <summary>
/// 统一解析 Solution 标识输入，支持：
/// 1) Power Apps / Power Automate Maker Portal（国际版、中国区 .cn、preview）
/// 2) Classic / OP 本地版 tools/solution/edit.aspx?id={guid}（含 %7b...%7d）
/// 3) Classic main.aspx 嵌套一次或多次 URL 编码的 extraqs
/// 4) Web API .../api/data/vX.X/solutions(guid)
/// 5) 裸 GUID（带或不带花括号）
/// 6) 普通 Solution UniqueName / FriendlyName
/// </summary>
public static partial class SolutionIdentifierParser
{
    private const string GuidPattern = @"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";

    // 1. Maker Portal: /environments/<envId>/solutions/<guid> (国际版 / 中国区 / preview / powerapps / powerautomate)
    [GeneratedRegex(@"/solutions/(?<id>[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:[/?#]|$)", RegexOptions.IgnoreCase)]
    private static partial Regex MakerPortalSolutionsRegex();

    // 2. Web API: /solutions(<guid>) 或 /solutions({<guid>})
    [GeneratedRegex(@"/solutions\(\s*\{?(?<id>[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\}?\s*\)", RegexOptions.IgnoreCase)]
    private static partial Regex WebApiSolutionsRegex();

    // 3. Classic / OP edit.aspx?id={guid} 或 query param id={guid}
    [GeneratedRegex(@"(?:^|[?&])id=\{?(?<id>[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\}?(?:[&#]|$)", RegexOptions.IgnoreCase)]
    private static partial Regex QueryIdParamRegex();

    // 4. 裸 GUID（可选花括号）
    [GeneratedRegex(@"^\{?(?<id>[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\}?$", RegexOptions.IgnoreCase)]
    private static partial Regex BareGuidRegex();

    // 5. 提取 extraqs 参数值
    [GeneratedRegex(@"(?:^|[?&])extraqs=(?<val>[^&#]+)", RegexOptions.IgnoreCase)]
    private static partial Regex ExtraQsRegex();

    /// <summary>
    /// 解析单个用户输入（URL / 裸 GUID / 名称）。
    /// 若输入是 HTTP(S) URL 但无法提取出 Solution GUID，返回 null 并在 error 中给出说明。
    /// </summary>
    public static bool TryParse(string? rawInput, out ParsedSolutionIdentifier? parsed, out string? error)
    {
        parsed = null;
        error = null;

        if (string.IsNullOrWhiteSpace(rawInput))
        {
            error = "输入为空。";
            return false;
        }

        var trimmed = rawInput.Trim();

        // 1) 裸 GUID
        var bareMatch = BareGuidRegex().Match(trimmed);
        if (bareMatch.Success && Guid.TryParse(bareMatch.Groups["id"].Value, out var bareGuid))
        {
            parsed = new ParsedSolutionIdentifier(trimmed, SolutionIdentifierKind.Guid, bareGuid, null, "BareGuid");
            return true;
        }

        // 2) URL 形态
        var looksLikeUrl = trimmed.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                           || trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
                           || trimmed.Contains("/solutions/", StringComparison.OrdinalIgnoreCase)
                           || trimmed.Contains("edit.aspx", StringComparison.OrdinalIgnoreCase)
                           || trimmed.Contains("main.aspx", StringComparison.OrdinalIgnoreCase)
                           || trimmed.Contains("/solutions(", StringComparison.OrdinalIgnoreCase);

        if (looksLikeUrl)
        {
            var urlResult = TryExtractFromUrl(trimmed);
            if (urlResult is not null)
            {
                parsed = urlResult;
                return true;
            }

            error = "已识别为 URL，但未能从中提取有效的 Solution GUID。请确认粘贴的是 Maker Portal、Classic/OP 解决方案页面或 Web API 解决方案地址。";
            return false;
        }

        // 3) 普通名称（UniqueName / FriendlyName）
        parsed = new ParsedSolutionIdentifier(trimmed, SolutionIdentifierKind.UniqueName, null, trimmed, "Name");
        return true;
    }

    public static ParsedSolutionIdentifier Parse(string rawInput)
    {
        if (TryParse(rawInput, out var parsed, out var error) && parsed is not null)
            return parsed;

        throw new ArgumentException(error ?? "无法解析 Solution 标识。", nameof(rawInput));
    }

    /// <summary>
    /// 拆分批量粘贴文本（支持换行、中文/英文逗号、分号混排，且不破坏 URL 内部查询串）。
    /// </summary>
    public static IReadOnlyList<string> SplitBatchInput(string? rawText)
    {
        if (string.IsNullOrWhiteSpace(rawText))
            return [];

        var results = new List<string>();
        var lines = rawText.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries);
        foreach (var rawLine in lines)
        {
            var line = rawLine.Trim();
            if (string.IsNullOrEmpty(line))
                continue;

            // 如果整行是一个 URL，不要按逗号/分号拆断 URL（部分 URL query 可能含分号或逗号）
            if (line.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                || line.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                // 若同一行粘了多个以空白分隔的 URL，按空白拆分
                var urlTokens = line.Split([' ', '\t'], StringSplitOptions.RemoveEmptyEntries);
                foreach (var t in urlTokens)
                {
                    var cleaned = t.Trim().Trim(',', ';', '，', '；');
                    if (!string.IsNullOrEmpty(cleaned))
                        results.Add(cleaned);
                }
                continue;
            }

            var tokens = line.Split([',', ';', '，', '；'], StringSplitOptions.RemoveEmptyEntries);
            foreach (var token in tokens)
            {
                var cleaned = token.Trim();
                if (!string.IsNullOrEmpty(cleaned))
                    results.Add(cleaned);
            }
        }

        return results;
    }

    private static ParsedSolutionIdentifier? TryExtractFromUrl(string rawUrl)
    {
        // 准备多层解码版本（应对 %7b...%7d 以及 main.aspx 嵌套编码的 extraqs）
        var decoded1 = SafeUnescape(rawUrl);
        var decoded2 = SafeUnescape(decoded1);
        var decoded3 = SafeUnescape(decoded2);

        // 优先匹配 Web API: /solutions(<guid>)
        foreach (var candidate in new[] { rawUrl, decoded1, decoded2 })
        {
            var apiMatch = WebApiSolutionsRegex().Match(candidate);
            if (apiMatch.Success && Guid.TryParse(apiMatch.Groups["id"].Value, out var apiGuid))
                return new ParsedSolutionIdentifier(rawUrl, SolutionIdentifierKind.Guid, apiGuid, null, "WebApiUrl");
        }

        // 匹配 Maker Portal: /environments/.../solutions/<guid> 或 /solutions/<guid>
        foreach (var candidate in new[] { rawUrl, decoded1 })
        {
            var makerMatch = MakerPortalSolutionsRegex().Match(candidate);
            if (makerMatch.Success && Guid.TryParse(makerMatch.Groups["id"].Value, out var makerGuid))
            {
                var pattern = rawUrl.Contains(".cn/", StringComparison.OrdinalIgnoreCase)
                    ? "MakerPortalChina"
                    : "MakerPortal";
                return new ParsedSolutionIdentifier(rawUrl, SolutionIdentifierKind.Guid, makerGuid, null, pattern);
            }
        }

        // 匹配 Classic main.aspx 中的 extraqs（逐层解码提取 id）
        var extraQsMatch = ExtraQsRegex().Match(rawUrl);
        if (extraQsMatch.Success)
        {
            var extraVal = extraQsMatch.Groups["val"].Value;
            var current = extraVal;
            for (var depth = 0; depth < 4; depth++)
            {
                current = SafeUnescape(current);
                var innerIdMatch = QueryIdParamRegex().Match(current);
                if (innerIdMatch.Success && Guid.TryParse(innerIdMatch.Groups["id"].Value, out var extraGuid))
                    return new ParsedSolutionIdentifier(rawUrl, SolutionIdentifierKind.Guid, extraGuid, null, "ClassicMainExtraQs");
            }
        }

        // 匹配 Classic / OP edit.aspx?id={guid} 或 query 中直接带 id=
        foreach (var candidate in new[] { decoded1, decoded2, decoded3 })
        {
            var queryIdMatch = QueryIdParamRegex().Match(candidate);
            if (queryIdMatch.Success && Guid.TryParse(queryIdMatch.Groups["id"].Value, out var queryGuid))
            {
                var pattern = rawUrl.Contains("edit.aspx", StringComparison.OrdinalIgnoreCase)
                    ? "ClassicEditAspx"
                    : rawUrl.Contains("main.aspx", StringComparison.OrdinalIgnoreCase)
                        ? "ClassicMainExtraQs"
                        : "UrlQueryId";
                return new ParsedSolutionIdentifier(rawUrl, SolutionIdentifierKind.Guid, queryGuid, null, pattern);
            }
        }

        return null;
    }

    private static string SafeUnescape(string value)
    {
        try
        {
            return Uri.UnescapeDataString(value);
        }
        catch
        {
            return value;
        }
    }
}
