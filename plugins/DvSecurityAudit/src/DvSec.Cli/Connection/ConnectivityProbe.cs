using System.Diagnostics;
using DvSec.Cli.Common;
using DvSec.Cli.Extract;
using Microsoft.Crm.Sdk.Messages;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;
using Serilog;

namespace DvSec.Cli.Connection;

public sealed record TableCount(
    string Entity, string LogicalGroup, int? Count, string? Error, string? Note, TimeSpan Elapsed);

public sealed record RoleRef(Guid RoleId, string Name);

public sealed record TeamRoleRef(Guid RoleId, string RoleName, Guid TeamId, string TeamName, int TeamType);

/// <summary>Fatal=false 表示"提示"，不是故障（如超大表超过聚合上限）。</summary>
public sealed record ProbeIssue(string Step, string Message, bool Fatal = true);

/// <summary>
/// roleprivileges 规模预估。角色是每个 BU 一份副本，63 个 BU 就有上万条角色，
/// 全量拉 roleprivileges 可能是千万级行数——必须先让用户看到这个数，再决定抽多少。
/// </summary>
public sealed record ScaleEstimate(
    int AssignedRoles,
    int AllRoles,
    int? PerRolePrivileges,
    string? SampleRoleName,
    long? AssignedRows,
    long? AllRows)
{
    /// <summary>超过这个量级，全量抽取不现实（网络 + 时间都撑不住）。</summary>
    public const long HugeThreshold = 2_000_000;

    public bool AssignedIsHeavy => AssignedRows is > HugeThreshold / 2;
    public bool AllIsHuge => AllRows is > HugeThreshold;
}

public sealed class ConnectivityReport
{
    public required ConnectionSpec Spec { get; init; }
    public TimeSpan Elapsed { get; set; }

    public Guid UserId { get; set; }
    public string? UserFullName { get; set; }
    public string? DomainName { get; set; }
    public bool? UserDisabled { get; set; }

    public Guid BusinessUnitId { get; set; }
    public string? BusinessUnitName { get; set; }
    public string? ParentBusinessUnitName { get; set; }

    public Guid OrganizationId { get; set; }
    public string? OrgFriendlyName { get; set; }
    public string? OrgUniqueName { get; set; }
    public string? OrgVersion { get; set; }
    public Uri? ActualOrgUri { get; set; }

    public List<RoleRef> DirectRoles { get; } = [];
    public List<TeamRoleRef> TeamRoles { get; } = [];
    public List<TableCount> Counts { get; } = [];
    public List<ProbeIssue> Issues { get; } = [];
    public ScaleEstimate? Scale { get; set; }

    public int DistinctRoleCount => DirectRoles
        .Select(r => r.RoleId)
        .Concat(TeamRoles.Select(r => r.RoleId))
        .Distinct()
        .Count();

    public bool HasIssues => Issues.Any(i => i.Fatal);
    public bool HasAdvisories => Issues.Any(i => !i.Fatal);
}

/// <summary>
/// M0 自检：WhoAmI → 当前用户 + BU → 组织信息 → 该账号有效角色（直接 ∪ 团队）→ 关键表行数抽查。
/// 每一步单独 try/catch，某一步失败不影响其余步骤（缺权限时仍能给出部分结论）。
/// </summary>
public sealed class ConnectivityProbe(ReadOnlyService service)
{
    public ConnectivityReport Run(ConnectionSpec spec)
    {
        var total = Stopwatch.StartNew();
        var report = new ConnectivityReport { Spec = spec };

        var whoAmI = Step(report, "WhoAmI", () => service.Execute<WhoAmIResponse>(new WhoAmIRequest()));
        if (whoAmI is null)
        {
            report.Elapsed = total.Elapsed;
            return report;
        }

        report.UserId = whoAmI.UserId;
        report.BusinessUnitId = whoAmI.BusinessUnitId;
        report.OrganizationId = whoAmI.OrganizationId;

        Step(report, "systemuser", () =>
        {
            var user = service.Retrieve("systemuser", whoAmI.UserId,
                new ColumnSet("fullname", "domainname", "isdisabled", "isintegrationuser"));
            report.UserFullName = user.GetAttributeValue<string>("fullname");
            report.DomainName = user.GetAttributeValue<string>("domainname");
            report.UserDisabled = user.GetAttributeValue<bool?>("isdisabled");
            return true;
        });

        Step(report, "businessunit", () =>
        {
            var bu = service.Retrieve("businessunit", whoAmI.BusinessUnitId,
                new ColumnSet("name", "parentbusinessunitid"));
            report.BusinessUnitName = bu.GetAttributeValue<string>("name");
            var parent = bu.GetAttributeValue<EntityReference>("parentbusinessunitid");
            report.ParentBusinessUnitName = parent?.Name;
            return true;
        });

        Step(report, "organization", () =>
        {
            report.OrgFriendlyName = service.ConnectedOrgFriendlyName;
            report.OrgUniqueName = service.ConnectedOrgUniqueName;
            report.OrgVersion = service.ConnectedOrgVersion;
            report.ActualOrgUri = service.ConnectedOrgUriActual;

            if (string.IsNullOrWhiteSpace(report.OrgVersion))
            {
                var version = service.Execute<RetrieveVersionResponse>(new RetrieveVersionRequest());
                report.OrgVersion = version.Version;
            }
            return true;
        });

        Step(report, "roles.direct", () =>
        {
            var result = service.RetrieveMultiple(FetchXml.DirectRolesOf(whoAmI.UserId));
            foreach (var row in result.Entities)
            {
                var role = row.GetAttributeValue<AliasedValue>("r.roleid");
                var name = row.GetAttributeValue<AliasedValue>("r.name");
                if (role?.Value is Guid roleId)
                    report.DirectRoles.Add(new RoleRef(roleId, name?.Value as string ?? "(no name)"));
            }
            return true;
        });

        Step(report, "roles.viaTeam", () =>
        {
            var result = service.RetrieveMultiple(FetchXml.TeamRolesOf(whoAmI.UserId));
            foreach (var row in result.Entities)
            {
                var role = row.GetAttributeValue<AliasedValue>("r.roleid");
                if (role?.Value is not Guid roleId)
                    continue; // Access Team 没有角色，正常

                var roleName = row.GetAttributeValue<AliasedValue>("r.name")?.Value as string ?? "(no name)";
                var teamId = row.GetAttributeValue<AliasedValue>("t.teamid")?.Value;
                var teamName = row.GetAttributeValue<AliasedValue>("t.name")?.Value as string ?? "(no name)";
                var teamTypeRaw = row.GetAttributeValue<AliasedValue>("t.teamtype")?.Value;
                var teamType = teamTypeRaw switch
                {
                    OptionSetValue osv => osv.Value,
                    int i => i,
                    string s when int.TryParse(s, out var parsed) => parsed,
                    _ => -1
                };

                // t.teamid 没显式取，用 RowId 兜底（teammembership 的 id 不是 teamid，故仅在缺失时置空）
                var teamGuid = teamId is Guid g ? g : Guid.Empty;
                report.TeamRoles.Add(new TeamRoleRef(roleId, roleName, teamGuid, teamName, teamType));
            }
            return true;
        });

        ProbeCounts(report);
        EstimateScale(report);

        report.Elapsed = total.Elapsed;
        Validate(report);
        return report;
    }

    private void ProbeCounts(ConnectivityReport report)
    {
        var targets = new (string Entity, string IdAttribute, string Group)[]
        {
            ("role", "roleid", "角色（每 BU 一份副本）"),
            ("systemuser", "systemuserid", "用户"),
            ("team", "teamid", "团队"),
            ("privilege", "privilegeid", "权限定义"),
            ("roleprivileges", "roleid", "角色×权限（已展开）"),
            ("businessunit", "businessunitid", "业务部门"),
            ("systemuserroles", "systemuserid", "用户→角色 分配"),
            ("teamroles", "teamid", "团队→角色 分配")
        };

        foreach (var (entity, idAttribute, group) in targets)
        {
            var sw = Stopwatch.StartNew();
            string? note = null;

            try
            {
                int? count;
                try
                {
                    count = AggregateCount(entity, idAttribute);
                }
                catch (Exception ex) when (ErrorFormatter.IsRecordLimit(ex))
                {
                    // 这不是权限问题：FetchXML 聚合最多算 5 万条，大表必然超限。
                    count = null;
                    note = "超过 50000 行，聚合查询无法给出精确数（精确值在抽取时统计）";
                }

                report.Counts.Add(new TableCount(entity, group, count, null, note, sw.Elapsed));
            }
            catch (Exception ex)
            {
                Log.Warning(ex, "count 失败：{Entity}", entity);
                report.Counts.Add(new TableCount(entity, group, null, ErrorFormatter.Describe(ex), null, sw.Elapsed));
                report.Issues.Add(new ProbeIssue($"count:{entity}", ex.Message));
            }
        }
    }

    private int AggregateCount(string entity, string idAttribute, string? filterXml = null)
    {
        var result = service.RetrieveMultiple(FetchXml.Count(entity, idAttribute, filterXml));
        if (result.Entities.Count == 0)
            return 0;

        var row = result.Entities[0];
        return row.GetAttributeValue<AliasedValue>("cnt")?.Value is int aliased
            ? aliased
            : row.GetAttributeValue<int?>("cnt") ?? 0;
    }

    /// <summary>
    /// 估算 roleprivileges 的实际体量：
    /// 已分配角色（人 ∪ 团队）× 单个角色的权限行数。
    /// 用户看这个数就知道该点「按已分配角色抽取」还是「全量」。
    /// </summary>
    private void EstimateScale(ConnectivityReport report)
    {
        var roleCount = report.Counts.FirstOrDefault(c => c.Entity == "role")?.Count ?? 0;

        var sw = Stopwatch.StartNew();
        try
        {
            var assigned = new HashSet<Guid>();

            foreach (var row in FetchPager.Page(service, "systemuserroles", ["roleid"],
                         orderBy: ["systemuserid", "roleid"]))
            {
                if (XrmValues.RefId(row, "roleid") is { } role && Guid.TryParse(role, out var roleId))
                    assigned.Add(roleId);
            }

            foreach (var row in FetchPager.Page(service, "teamroles", ["roleid"],
                         orderBy: ["teamid", "roleid"]))
            {
                if (XrmValues.RefId(row, "roleid") is { } role && Guid.TryParse(role, out var roleId))
                    assigned.Add(roleId);
            }

            if (assigned.Count == 0)
                return;

            // 抽 3 个角色做样本取平均：单抽一个可能正好撞上系统管理员（权限全开），严重高估
            var ordered = assigned.OrderBy(id => id).ToArray();
            var samples = new[] { ordered.First(), ordered[ordered.Length / 2], ordered.Last() }
                .Distinct()
                .ToArray();

            string? sampleName = null;
            try
            {
                sampleName = service.Retrieve("role", samples[0], new ColumnSet("name"))
                    .GetAttributeValue<string>("name");
            }
            catch (Exception ex)
            {
                Log.Debug(ex, "读样本角色名失败，忽略");
            }

            var perRoleSamples = new List<int>();
            foreach (var roleId in samples)
            {
                try
                {
                    perRoleSamples.Add(AggregateCount("roleprivileges", "roleid", FetchXml.Eq("roleid", roleId.ToString())));
                }
                catch (Exception ex) when (ErrorFormatter.IsRecordLimit(ex))
                {
                    Log.Debug("单角色权限行数也超聚合上限，跳过该样本");
                }
            }

            int? perRole = perRoleSamples.Count > 0
                ? (int)Math.Round(perRoleSamples.Average())
                : null;

            report.Scale = new ScaleEstimate(
                AssignedRoles: assigned.Count,
                AllRoles: roleCount,
                PerRolePrivileges: perRole,
                SampleRoleName: sampleName,
                AssignedRows: perRole is null ? null : (long)assigned.Count * perRole.Value,
                AllRows: perRole is null || roleCount == 0 ? null : (long)roleCount * perRole.Value);
        }
        catch (Exception ex)
        {
            Log.Warning(ex, "规模预估失败（不影响抽取，只是少了参考数字）");
        }
        finally
        {
            Log.Debug("scale estimate in {Elapsed} ms", sw.ElapsedMilliseconds);
        }
    }

    /// <summary>
    /// 权限不足时数会"看起来正常但偏小"（只能看到本 BU），这是 plan 风险 #2。
    /// 这里只给提示，不阻断。
    /// </summary>
    private static void Validate(ConnectivityReport report)
    {
        var roleCount = report.Counts.FirstOrDefault(c => c.Entity == "role")?.Count;
        var privilegeCount = report.Counts.FirstOrDefault(c => c.Entity == "privilege")?.Count;

        if (roleCount is > 0 and < 5)
            report.Issues.Add(new ProbeIssue("sanity",
                $"role 只有 {roleCount} 条，通常意味着当前账号没有 Organization 级 Read，只能看到本 BU 的角色。"));

        if (privilegeCount is > 0 and < 100)
            report.Issues.Add(new ProbeIssue("sanity",
                $"privilege 只有 {privilegeCount} 条，正常环境应有数百条；抽取结果会残缺。"));

        if (report.DistinctRoleCount == 0)
            report.Issues.Add(new ProbeIssue("sanity",
                "当前账号没有任何（直接/团队）角色，无法据此判断环境数据是否完整。"));

        if (report.Scale is { AllIsHuge: true } scale)
        {
            report.Issues.Add(new ProbeIssue("scale",
                $"roleprivileges 全量约 {scale.AllRows:N0} 行（{scale.AllRoles:N0} 个角色 × 每角色约 {scale.PerRolePrivileges:N0} 条）。" +
                $"实际只用得到已分配角色：{scale.AssignedRoles:N0} 个，约 {scale.AssignedRows:N0} 行。默认按已分配角色抽取。",
                Fatal: false));
        }
    }

    private static T? Step<T>(ConnectivityReport report, string step, Func<T> action)
    {
        try
        {
            var sw = Stopwatch.StartNew();
            var result = action();
            Log.Debug("{Step} ok in {Elapsed} ms", step, sw.ElapsedMilliseconds);
            return result;
        }
        catch (Exception ex)
        {
            Log.Warning(ex, "{Step} 失败", step);
            report.Issues.Add(new ProbeIssue(step, ErrorFormatter.Describe(ex)));
            return default;
        }
    }
}
