using System.Text;

namespace DvSec.Cli.Common;

/// <summary>
/// FetchXML 拼装。N:N 关系（systemuserroles / teamroles / teammembership）统一用 link-entity，
/// 不用 $expand 循环，避免 N+1。
/// </summary>
public static class FetchXml
{
    public static string Escape(string value) => value
        .Replace("&", "&amp;")
        .Replace("<", "&lt;")
        .Replace(">", "&gt;")
        .Replace("\"", "&quot;")
        .Replace("'", "&apos;");

    /// <summary>
    /// 单表 count。用于关键表行数抽查（不拉实体数据，只要一个数）。
    /// 注意：FetchXML 聚合查询有 50000 条记录的硬上限（错误码 0x8004E023），
    /// 超大表（如 roleprivileges）必然失败，调用方需按 <see cref="ErrorFormatter.IsRecordLimit"/> 降级处理。
    /// </summary>
    public static string Count(string entityName, string idAttribute, string? filterXml = null)
    {
        var sb = new StringBuilder();
        sb.Append("<fetch aggregate='true' no-lock='true'>");
        sb.Append($"<entity name='{entityName}'>");
        sb.Append($"<attribute name='{idAttribute}' aggregate='countcolumn' alias='cnt' />");
        if (!string.IsNullOrWhiteSpace(filterXml))
            sb.Append(filterXml);
        sb.Append("</entity></fetch>");
        return sb.ToString();
    }

    /// <summary>
    /// `<c>attribute in (v1, v2, ...)</c>`。用 or + eq 拼而不是 in 操作符：
    /// lookup 列上的 in 在不同版本行为不一致，or/eq 是稳的。
    /// </summary>
    public static string AnyOf(string attribute, IEnumerable<string> values)
    {
        var sb = new StringBuilder("<filter type='or'>");
        foreach (var value in values)
            sb.Append($"<condition attribute='{attribute}' operator='eq' value='{Escape(value)}' />");
        sb.Append("</filter>");
        return sb.ToString();
    }

    public static string Eq(string attribute, string value)
        => $"<filter><condition attribute='{attribute}' operator='eq' value='{Escape(value)}' /></filter>";

    /// <summary>
    /// 当前用户的直接角色：systemuserroles → role。
    /// </summary>
    public static string DirectRolesOf(Guid systemUserId)
    {
        var sb = new StringBuilder();
        sb.Append("<fetch distinct='true' no-lock='true'>");
        sb.Append("<entity name='systemuserroles'>");
        sb.Append($"<filter><condition attribute='systemuserid' operator='eq' value='{systemUserId}' /></filter>");
        sb.Append("<link-entity name='role' from='roleid' to='roleid' alias='r'>");
        sb.Append("<attribute name='roleid' /><attribute name='name' />");
        sb.Append("<order attribute='name' />");
        sb.Append("</link-entity>");
        sb.Append("</entity></fetch>");
        return sb.ToString();
    }

    /// <summary>
    /// 当前用户通过团队成员身份拿到的角色：teammembership → team → teamroles → role。
    /// Access Team 在这条链上没有 role，返回空是正常的（不是 bug）。
    /// </summary>
    public static string TeamRolesOf(Guid systemUserId)
    {
        var sb = new StringBuilder();
        sb.Append("<fetch distinct='true' no-lock='true'>");
        sb.Append("<entity name='teammembership'>");
        sb.Append($"<filter><condition attribute='systemuserid' operator='eq' value='{systemUserId}' /></filter>");
        sb.Append("<link-entity name='team' from='teamid' to='teamid' alias='t'>");
        sb.Append("<attribute name='teamid' /><attribute name='name' /><attribute name='teamtype' />");
        sb.Append("<link-entity name='teamroles' from='teamid' to='teamid' alias='tr'>");
        sb.Append("<link-entity name='role' from='roleid' to='roleid' alias='r'>");
        sb.Append("<attribute name='roleid' /><attribute name='name' />");
        sb.Append("</link-entity>");
        sb.Append("</link-entity>");
        sb.Append("</link-entity>");
        sb.Append("</entity></fetch>");
        return sb.ToString();
    }
}
