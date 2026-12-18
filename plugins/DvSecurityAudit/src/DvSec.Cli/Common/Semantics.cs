namespace DvSec.Cli.Common;

/// <summary>
/// 权限深度（PrivilegeDepthMask）。数值就是 bit，不是 1/2/3/4，纯数值比较取 max 即可。
/// </summary>
public enum PrivilegeDepth
{
    None = 0,
    User = 1,          // Basic：只有本人拥有的记录
    BusinessUnit = 2,  // Local：本 BU（不含子 BU）
    Parental = 4,      // Deep：本 BU + 下级 BU
    Organization = 8   // Global：全组织
}

/// <summary>
/// 访问权限位（AccessRights）。位标志，不是序号。
/// 注意：不存在 256 这个值，plan 文档里那一行是历史误记。
/// </summary>
[Flags]
public enum AccessRight
{
    None = 0,
    Read = 1,
    Write = 2,
    Append = 4,
    AppendTo = 16,
    Create = 32,
    Delete = 65536,
    Share = 262144,
    Assign = 524288
}

/// <summary>团队类型。Access Team 不能挂安全角色。</summary>
public static class TeamType
{
    public const int Owner = 0;
    public const int Access = 1;
    public const int AzureAdSecurityGroup = 2;
    public const int AzureAdOfficeGroup = 3;
    public const int SelfService = 4;

    public static string Describe(int teamType) => teamType switch
    {
        Owner => "Owner",
        Access => "Access（记录级共享，不挂角色）",
        AzureAdSecurityGroup => "AAD 安全组",
        AzureAdOfficeGroup => "AAD Office 组",
        SelfService => "自助服务",
        _ => $"未知({teamType})"
    };
}

public static class DepthText
{
    /// <summary>depth 数值转可读文本；报表和终端统一走这里，避免各处自行解释 1/2/4/8。</summary>
    public static string ToText(int depthMask) => depthMask switch
    {
        (int)PrivilegeDepth.User => "User",
        (int)PrivilegeDepth.BusinessUnit => "BU",
        (int)PrivilegeDepth.Parental => "Parental",
        (int)PrivilegeDepth.Organization => "Org",
        _ => depthMask == 0 ? "-" : $"未知({depthMask})"
    };

    /// <summary>合并规则：同一 (entity, right) 取 max。1 &lt; 2 &lt; 4 &lt; 8。</summary>
    public static int Max(int a, int b) => a >= b ? a : b;
}

public static class RightText
{
    public static string ToText(int accessRight) => accessRight switch
    {
        (int)AccessRight.Read => "Read",
        (int)AccessRight.Write => "Write",
        (int)AccessRight.Append => "Append",
        (int)AccessRight.AppendTo => "AppendTo",
        (int)AccessRight.Create => "Create",
        (int)AccessRight.Delete => "Delete",
        (int)AccessRight.Share => "Share",
        (int)AccessRight.Assign => "Assign",
        _ => $"Other({accessRight})"
    };

    /// <summary>报表默认八项：实体权限就这么多种，默认全查，避免导出漏权限。</summary>
    public static readonly int[] DefaultRights =
    [
        (int)AccessRight.Read,
        (int)AccessRight.Write,
        (int)AccessRight.Create,
        (int)AccessRight.Delete,
        (int)AccessRight.Append,
        (int)AccessRight.AppendTo,
        (int)AccessRight.Assign,
        (int)AccessRight.Share
    ];
}
