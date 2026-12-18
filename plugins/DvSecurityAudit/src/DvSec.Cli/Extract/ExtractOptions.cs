namespace DvSec.Cli.Extract;

public enum RolePrivilegeScope
{
    /// <summary>
    /// 只抽实际分配给用户或团队的角色（默认）。
    /// 权限报表问的都是"谁能干什么"，没人持有的角色不产生任何实际访问，
    /// 而角色是每个 Business Unit 一份副本，大环境全量动辄千万行。
    /// </summary>
    Assigned = 0,

    /// <summary>全部角色，含没人使用的 BU 副本。必要时才用（--role-scope all）。</summary>
    All = 1
}

public sealed record ExtractOptions
{
    public RolePrivilegeScope Scope { get; init; } = RolePrivilegeScope.Assigned;

    public static ExtractOptions Parse(string? value) => value?.Trim().ToLowerInvariant() switch
    {
        null or "" or "assigned" or "used" => new ExtractOptions(),
        "all" or "full" => new ExtractOptions { Scope = RolePrivilegeScope.All },
        _ => throw new Common.UsageException($"未知的 role 范围：{value}（可选 assigned / all）")
    };

    public string Text => Scope == RolePrivilegeScope.All ? "all" : "assigned";

    public string Description => Scope == RolePrivilegeScope.All
        ? "全部角色（含未分配给任何人的 BU 副本）"
        : "已分配角色（用户 ∪ 团队实际持有的角色）";
}
