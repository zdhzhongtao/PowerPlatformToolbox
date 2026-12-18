using System.Security;
using System.Text;
using DvSec.Cli.Connection;
using Microsoft.Xrm.Sdk;

namespace DvSec.Cli.Extract;

/// <summary>
/// FetchXML 分页器（plan 风险 #3：#3 几十万行的 roleprivileges 不能一次落内存）。
/// 用 paging-cookie 翻页，每页 5000，逐行 yield，调用方直接写库。
/// </summary>
public static class FetchPager
{
    public const int DefaultPageSize = 5000;

    public static IEnumerable<Entity> Page(
        ReadOnlyService service,
        string entityName,
        IReadOnlyList<string> attributes,
        string? filterXml = null,
        int pageSize = DefaultPageSize,
        Action<string, int>? onPage = null,
        IReadOnlyList<string>? orderBy = null)
    {
        var page = 1;
        string? cookie = null;

        while (true)
        {
            var fetch = BuildFetch(entityName, attributes, filterXml, page, cookie, pageSize, orderBy);
            var result = service.RetrieveMultiple(fetch);

            foreach (var entity in result.Entities)
                yield return entity;

            onPage?.Invoke(entityName, page);

            if (!result.MoreRecords || string.IsNullOrEmpty(result.PagingCookie))
                yield break;

            cookie = result.PagingCookie;
            page++;

            // 防御：避免服务端异常行为导致死循环
            if (page > 100_000)
                throw new InvalidOperationException($"{entityName} 分页超过 100000 页，疑似服务端 paging 异常。");
        }
    }

    private static string BuildFetch(
        string entityName,
        IReadOnlyList<string> attributes,
        string? filterXml,
        int page,
        string? cookie,
        int pageSize,
        IReadOnlyList<string>? orderBy)
    {
        var sb = new StringBuilder();
        sb.Append("<fetch no-lock='true'");
        sb.Append($" count='{pageSize}' page='{page}'");
        if (!string.IsNullOrEmpty(cookie))
            sb.Append($" paging-cookie='{SecurityElement.Escape(cookie)}'");
        sb.Append('>');

        sb.Append($"<entity name='{entityName}'>");
        foreach (var attribute in attributes)
            sb.Append($"<attribute name='{attribute}' />");

        // 分页要稳定就必须有确定顺序（唯一键优先），否则翻页可能重复或漏行
        if (orderBy is not null)
        {
            foreach (var attribute in orderBy)
                sb.Append($"<order attribute='{attribute}' />");
        }

        if (!string.IsNullOrWhiteSpace(filterXml))
            sb.Append(filterXml);
        sb.Append("</entity></fetch>");

        return sb.ToString();
    }
}
