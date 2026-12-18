using DvSec.Cli.Reports;

namespace DvSec.Web;

/// <summary>某张报表前端可以填哪些筛选框。与报表 SQL 里真正用到的参数一一对应。</summary>
public sealed record ReportUiRule(
    bool User,
    bool Role,
    bool Team,
    bool Entity,
    bool BusinessUnit,
    bool Rights,
    bool Depth,
    bool ExcludeDefaultTeam,
    string Hint);

public static class ReportRules
{
    private static readonly Dictionary<string, ReportUiRule> Rules = new(StringComparer.OrdinalIgnoreCase)
    {
        ["team-entities"] = new(false, false, true, true, true, false, true, true,
            "按团队 / 实体 / 业务部门过滤。Access Team 显示「(无角色)」是正常的：它的权限来自记录级共享，不挂角色。"),
        ["user-roles"] = new(true, true, false, false, false, false, false, false,
            "看某个人的角色：用户框填姓名或邮箱；角色框可再收窄。来源列区分「直接分配」和「经团队」。"),
        ["user-entities"] = new(true, false, false, true, false, false, true, false,
            "这个人对每张表的有效权限（直接角色 ∪ 团队角色，取最大深度）。深度选「组织」可快速找高危授权。"),
        ["role-entities"] = new(false, true, false, true, true, false, false, false,
            "角色是每个业务部门一份副本，所以同名角色会出现多行 —— 看「角色所属BU」区分。"),
        ["role-users"] = new(false, true, false, false, false, false, false, false,
            "角色框留空 = 所有角色。直接分配和经团队分配分别成行。"),
        ["role-teams"] = new(false, true, true, false, false, false, false, true,
            "角色挂在哪些团队上；成员数一列可看出影响面。"),
        ["entity-principals"] = new(true, false, false, true, false, true, true, false,
            "最常用：实体框填 account 或 客户。权限默认八项全查（读/写/创建/删除/追加/追加到/分派/共享），要看全量权限就别取消勾选。"),
        ["entity-roles"] = new(false, true, false, true, false, false, false, false,
            "这张表被哪些角色挂上，以及每个角色的用户数/团队数。")
    };

    public static ReportUiRule For(string reportName)
        => Rules.TryGetValue(reportName, out var rule)
            ? rule
            : new ReportUiRule(true, true, true, true, true, true, true, true, string.Empty);

    /// <summary>给前端用的报表清单（含筛选项与列名），前端据此动态生成筛选区。</summary>
    public static object Describe(ReportSpec spec)
    {
        var rule = For(spec.Name);
        return new
        {
            name = spec.Name,
            sheet = spec.Sheet,
            title = spec.Title,
            headers = spec.Headers,
            hint = rule.Hint,
            filters = new
            {
                user = rule.User,
                role = rule.Role,
                team = rule.Team,
                entity = rule.Entity,
                businessUnit = rule.BusinessUnit,
                rights = rule.Rights,
                depth = rule.Depth,
                excludeDefaultTeam = rule.ExcludeDefaultTeam
            }
        };
    }
}
