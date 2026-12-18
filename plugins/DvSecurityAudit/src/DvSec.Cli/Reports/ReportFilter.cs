using DvSec.Cli.Common;

namespace DvSec.Cli.Reports;

/// <summary>报表筛选条件。全部可选，为空表示不过滤。</summary>
public sealed record ReportFilter(
    string? User = null,
    string? Role = null,
    string? Team = null,
    string? Entity = null,
    string? BusinessUnit = null,
    int[]? Rights = null,
    int DepthMin = 0,
    bool ExcludeDefaultTeam = false)
{
    public int[] EffectiveRights => Rights is { Length: > 0 } ? Rights : RightText.DefaultRights;
}

public sealed record ReportQuery(string Sql, (string Name, object? Value)[] Args);

public sealed record ReportSpec(
    string Name,
    string Sheet,
    string Title,
    string[] Headers,
    Func<ReportFilter, ReportQuery> Build);

public static class Sql
{
    /// <summary>depth mask → 中文文本。1=个人 2=部门 4=上下级 8=组织（不是 1/2/3/4）。</summary>
    public static string Depth(string column) =>
        $"CASE {column} WHEN 8 THEN '组织' WHEN 4 THEN '上下级' WHEN 2 THEN '部门' WHEN 1 THEN '个人' ELSE '' END";

    public const string TeamTypeCase =
        "CASE t.teamtype WHEN 0 THEN 'Owner' WHEN 1 THEN 'Access（记录共享，不挂角色）' WHEN 2 THEN 'AAD安全组' " +
        "WHEN 3 THEN 'AAD Office组' WHEN 4 THEN '自助' ELSE '未知(' || t.teamtype || ')' END";

}
