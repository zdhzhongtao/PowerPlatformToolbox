using DvSec.Cli.Common;
using DvSec.Cli.Connection;
using DvSec.Cli.Store;
using Microsoft.Crm.Sdk.Messages;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Messages;
using Microsoft.Xrm.Sdk.Metadata;
using Microsoft.Xrm.Sdk.Query;
using Serilog;
using Serilog.Events;

namespace DvSec.Cli.Extract;

/// <summary>
/// 全量抽取 → 本地快照。顺序：元数据 → 权限定义 → BU → 角色 → 角色权限 → 用户 → 团队 → 三张关系表。
/// 只读闸门保证这里不会出现任何写 Dataverse 的调用。
/// </summary>
public sealed class SnapshotBuilder(
    ReadOnlyService service,
    SnapshotWriter writer,
    Action<string>? onStep = null,
    Action<string>? onProgress = null,
    Action<SnapshotBuilder.StepResult>? onStepCompleted = null)
{
    public sealed record StepResult(string Step, long Rows, TimeSpan Elapsed);

    /// <summary>一次 roleprivileges 查询里塞多少角色。太小则请求多，太大则单页返回慢。</summary>
    private const int RoleChunkSize = 120;

    public IReadOnlyList<StepResult> Build(ConnectionSpec spec, ExtractOptions? options = null)
    {
        options ??= new ExtractOptions();
        var results = new List<StepResult>();
        var entityByOtc = new Dictionary<int, string>();
        var otcByLogicalName = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var otcBySchemaName = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);

        results.Add(Run("meta_entity", () =>
        {
            var response = service.Execute<RetrieveAllEntitiesResponse>(new RetrieveAllEntitiesRequest
            {
                EntityFilters = EntityFilters.Entity,
                RetrieveAsIfPublished = true
            });

            var rows = new List<object?[]>(response.EntityMetadata.Count());
            foreach (var em in response.EntityMetadata)
            {
                rows.Add([
                    em.ObjectTypeCode,
                    em.LogicalName,
                    em.SchemaName,
                    XrmValues.Label(em.DisplayName),
                    em.IsCustomEntity == true ? 1 : 0,
                    em.IsActivity == true ? 1 : 0
                ]);

                if (em.ObjectTypeCode is int otc)
                {
                    entityByOtc[otc] = em.LogicalName;
                    if (!string.IsNullOrWhiteSpace(em.LogicalName))
                        otcByLogicalName[em.LogicalName] = otc;
                }

                if (!string.IsNullOrWhiteSpace(em.SchemaName))
                    otcBySchemaName[em.SchemaName!] = em.ObjectTypeCode ?? 0;
            }

            writer.InsertMany("meta_entity", ["objecttypecode", "logicalname", "schemaname", "displayname", "iscustom", "isactivity"], rows);
            return rows.Count;
        }));

        results.Add(Run("cfg_businessunit", () =>
        {
            var rows = new List<object?[]>();
            foreach (var bu in FetchPager.Page(service, "businessunit",
                         ["businessunitid", "name", "parentbusinessunitid"],
                         orderBy: ["businessunitid"]))
            {
                rows.Add([
                    XrmValues.Id(bu, "businessunitid"),
                    bu.GetAttributeValue<string>("name"),
                    XrmValues.RefId(bu, "parentbusinessunitid"),
                    null
                ]);
            }

            PopulateBusinessUnitPaths(rows);
            writer.InsertMany("cfg_businessunit", ["businessunitid", "name", "parentid", "path"], rows);
            return rows.Count;
        }));

        results.Add(Run("privilege", () =>
        {
            var rows = new List<object?[]>();
            foreach (var p in FetchPager.Page(service, "privilege", ["privilegeid", "name", "accessright"],
                         orderBy: ["privilegeid"]))
            {
                var right = XrmValues.OptionSet(p, "accessright");
                rows.Add([
                    XrmValues.Id(p, "privilegeid"),
                    p.GetAttributeValue<string>("name"),
                    right,
                    RightText.ToText(right),
                    0
                ]);
            }

            writer.InsertMany("meta_privilege", ["privilegeid", "name", "accessright", "accessright_name", "isentity"], rows);
            return rows.Count;
        }));

        results.Add(Run("meta_privilege_otc", () => ExtractPrivilegeToEntity(entityByOtc, otcByLogicalName, otcBySchemaName)));

        results.Add(Run("sec_role", () =>
        {
            var rows = new List<object?[]>();
            foreach (var r in FetchPager.Page(service, "role",
                         ["roleid", "name", "businessunitid", "parentrootroleid", "ismanaged", "iscustomizable"],
                         orderBy: ["roleid"]))
            {
                rows.Add([
                    XrmValues.Id(r, "roleid"),
                    r.GetAttributeValue<string>("name"),
                    XrmValues.RefId(r, "businessunitid"),
                    XrmValues.RefId(r, "parentrootroleid"),
                    XrmValues.Bool01(r, "ismanaged"),
                    XrmValues.Bool01(r, "iscustomizable")
                ]);
            }

            writer.InsertMany("sec_role", ["roleid", "name", "businessunitid", "rootroleid", "ismanaged", "iscustomizable"], rows);
            return rows.Count;
        }));

        // 关系表必须早于 roleprivileges：后者要按"谁真正持有角色"来收范围
        results.Add(Run("map_user_role", () => ExtractLink("systemuserroles", "systemuserid", "roleid",
            "map_user_role", "systemuserid", "roleid")));

        results.Add(Run("map_team_role", () => ExtractLink("teamroles", "teamid", "roleid",
            "map_team_role", "teamid", "roleid")));

        results.Add(Run("sec_roleprivilege", () => ExtractRolePrivileges(options.Scope)));

        results.Add(Run("sec_systemuser", () =>
        {
            var rows = new List<object?[]>();
            foreach (var u in FetchPager.Page(service, "systemuser",
                         ["systemuserid", "fullname", "domainname", "businessunitid", "isdisabled", "isintegrationuser"],
                         orderBy: ["systemuserid"]))
            {
                rows.Add([
                    XrmValues.Id(u, "systemuserid"),
                    u.GetAttributeValue<string>("fullname"),
                    u.GetAttributeValue<string>("domainname"),
                    XrmValues.RefId(u, "businessunitid"),
                    XrmValues.Bool01(u, "isdisabled"),
                    XrmValues.Bool01(u, "isintegrationuser")
                ]);
            }

            writer.InsertMany("sec_systemuser",
                ["systemuserid", "fullname", "domainname", "businessunitid", "isdisabled", "isintegrationuser"], rows);
            return rows.Count;
        }));

        results.Add(Run("sec_team", () =>
        {
            var rows = new List<object?[]>();
            foreach (var t in FetchPager.Page(service, "team",
                         ["teamid", "name", "businessunitid", "teamtype", "isdefault", "administratorid"],
                         orderBy: ["teamid"]))
            {
                rows.Add([
                    XrmValues.Id(t, "teamid"),
                    t.GetAttributeValue<string>("name"),
                    XrmValues.RefId(t, "businessunitid"),
                    XrmValues.OptionSet(t, "teamtype"),
                    XrmValues.Bool01(t, "isdefault"),
                    XrmValues.RefId(t, "administratorid")
                ]);
            }

            writer.InsertMany("sec_team",
                ["teamid", "name", "businessunitid", "teamtype", "isdefault", "administratorid"], rows);
            return rows.Count;
        }));

        // N:N 关系表统一用 FetchXML 直读交集实体，不用 $expand 循环（plan §6.8）
        results.Add(Run("map_team_member", () => ExtractLink("teammembership", "teamid", "systemuserid",
            "map_team_member", "teamid", "systemuserid")));

        writer.SetInfo("org_url", spec.OrgUrl);
        writer.SetInfo("cloud", spec.Cloud.Name);
        writer.SetInfo("auth_mode", AuthModeText.Describe(spec.AuthMode));
        writer.SetInfo("whoami", ResolveWhoAmI(service));
        writer.SetInfo("roleprivilege_scope_text", options.Description);

        foreach (var step in results)
            writer.SetInfo($"count:{step.Step}", step.Rows.ToString());

        writer.Execute("ANALYZE;");
        return results;
    }

    /// <summary>
    /// privilege → 实体 的映射。优先读 privilegeobjecttypecodes（服务端权威映射）；
    /// 若该实体在当前版本不可读，退回按权限名（prv{Right}{SchemaName}）解析——两条路都不会静默吞错，
    /// 走退回路径会在日志里留 WARN。
    /// </summary>
    private long ExtractPrivilegeToEntity(
        Dictionary<int, string> entityByOtc,
        Dictionary<string, int> otcByLogicalName,
        Dictionary<string, int> otcBySchemaName)
    {
        var rows = new List<object?[]>();
        int? ResolveOtc(string logicalName) => otcByLogicalName.TryGetValue(logicalName, out var code) ? code : null;

        try
        {
            IEnumerable<Entity> ReadPoc(IReadOnlyList<string>? orderBy)
                => FetchPager.Page(service, "privilegeobjecttypecodes", ["privilegeid", "objecttypecode"], orderBy: orderBy);

            void Collect(IReadOnlyList<string>? orderBy)
            {
                rows.Clear();
                foreach (var poc in ReadPoc(orderBy))
                {
                    var privilegeId = XrmValues.RefId(poc, "privilegeid");
                    var otc = XrmValues.IntOrNull(poc, "objecttypecode", ResolveOtc);
                    if (privilegeId is null || otc is null)
                        continue;

                    entityByOtc.TryGetValue(otc.Value, out var logicalName);
                    rows.Add([privilegeId, otc.Value, logicalName]);
                }
            }

            try
            {
                Collect(["privilegeid", "objecttypecode"]);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                Log.Debug(ex, "privilegeobjecttypecodes 带排序分页失败，去掉 order 重试");
                Collect(null);
            }
        }
        catch (Exception ex)
        {
            Log.Warning(ex, "privilegeobjecttypecodes 不可读，退回按权限名解析实体");
            rows.Clear();
        }

        if (rows.Count == 0)
            rows = BuildPrivilegeMappingFromNames(entityByOtc, otcBySchemaName);

        writer.InsertMany("meta_privilege_otc", ["privilegeid", "objecttypecode", "logicalname"], rows);

        // 标记哪些权限是实体级
        writer.Execute("""
            UPDATE meta_privilege
            SET isentity = CASE WHEN EXISTS (SELECT 1 FROM meta_privilege_otc o WHERE o.privilegeid = meta_privilege.privilegeid)
                                THEN 1 ELSE 0 END;
            """);

        return rows.Count;
    }

    private List<object?[]> BuildPrivilegeMappingFromNames(
        Dictionary<int, string> entityByOtc,
        Dictionary<string, int> otcBySchemaName)
    {
        // 长词在前：AppendTo 必须在 Append 之前匹配
        var rightWords = new[] { "AppendTo", "Append", "Assign", "Create", "Delete", "Share", "Write", "Read" };
        var rows = new List<object?[]>();

        var privileges = writer.Query("SELECT privilegeid, name FROM meta_privilege",
            r => (Id: r.GetString(0), Name: r.GetString(1)));

        foreach (var (privilegeId, name) in privileges)
        {
            if (!name.StartsWith("prv", StringComparison.OrdinalIgnoreCase))
                continue;

            var body = name[3..];
            var matched = rightWords.FirstOrDefault(w => body.StartsWith(w, StringComparison.OrdinalIgnoreCase));
            if (matched is null)
                continue;

            var schemaName = body[matched.Length..];
            if (string.IsNullOrWhiteSpace(schemaName))
                continue;

            if (otcBySchemaName.TryGetValue(schemaName, out var otc) && otc > 0)
            {
                entityByOtc.TryGetValue(otc, out var logicalName);
                rows.Add([privilegeId, otc, logicalName]);
            }
        }

        return rows;
    }

    /// <summary>
    /// roleprivileges 按角色分批抽。
    /// 角色是每个 Business Unit 一份副本，大环境这条表是千万级（实测一个 63 BU 的测试环境有 14,616 个角色），
    /// 一次性全量既落不了内存也跑不完。这里默认只抽"已分配给用户或团队"的角色，
    /// 并且每批抽完立刻落库，内存占用恒定。
    /// </summary>
    private long ExtractRolePrivileges(RolePrivilegeScope scope)
    {
        var targets = LoadTargetRoleIds(scope);
        var allRoles = writer.Count("sec_role");

        writer.SetInfo("roleprivilege_scope", scope == RolePrivilegeScope.All ? "all" : "assigned");
        writer.SetInfo("roleprivilege_roles_total", allRoles.ToString());
        writer.SetInfo("roleprivilege_roles_covered", targets.Count.ToString());

        if (targets.Count == 0)
        {
            Log.Warning("roleprivileges: 范围内没有角色（scope={Scope}）", scope);
            onProgress?.Invoke("角色权限：范围内没有角色，跳过");
            return 0;
        }

        var batches = (int)Math.Ceiling(targets.Count / (double)RoleChunkSize);
        long inserted = 0;

        for (var index = 0; index < batches; index++)
        {
            var chunk = targets.Skip(index * RoleChunkSize).Take(RoleChunkSize).ToArray();
            if (index == 0)
            {
                Log.Information("roleprivileges 共 {Total} 个角色，分 {Batches} 批抽取（首批 {Count} 个角色）",
                    targets.Count, batches, chunk.Length);
                if (Log.IsEnabled(LogEventLevel.Debug))
                    Log.Debug("roleprivileges 首批 filter 长度={Len} 字符", FetchXml.AnyOf("roleid", chunk).Length);
            }

            var rows = ReadRolePrivilegeChunk(chunk);

            if (rows.Count > 0)
            {
                writer.InsertMany("sec_roleprivilege", ["roleid", "privilegeid", "depthmask"], rows);
                inserted += rows.Count;
            }

            onProgress?.Invoke($"角色权限 {index + 1}/{batches} 批 · 已写入 {inserted:N0} 行");
            Log.Debug("roleprivilege batch {Index}/{Batches}: {Rows} rows",
                index + 1, batches, rows.Count);
        }

        return inserted;
    }

    private List<object?[]> ReadRolePrivilegeChunk(string[] chunk)
    {
        var filter = FetchXml.AnyOf("roleid", chunk);

        try
        {
            return ReadRolePrivilegePage(filter, ["roleid", "privilegeid"]);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // 个别版本对 lookup 列上的 order 有限制；去掉排序重试本批。
            // 主键是 (roleid, privilegeid) 且用 INSERT OR REPLACE，重复写入不会产生脏数据。
            Log.Warning(ex, "roleprivileges 带排序分页失败，去掉 order 重试本批");
            return ReadRolePrivilegePage(filter, null);
        }
    }

    private List<object?[]> ReadRolePrivilegePage(string filter, IReadOnlyList<string>? orderBy)
    {
        var rows = new List<object?[]>();
        foreach (var rp in FetchPager.Page(service, "roleprivileges",
                     ["roleid", "privilegeid", "privilegedepthmask"], filter, orderBy: orderBy))
        {
            var roleId = XrmValues.RefId(rp, "roleid");
            var privilegeId = XrmValues.RefId(rp, "privilegeid");
            if (roleId is null || privilegeId is null)
                continue;

            rows.Add([roleId, privilegeId, rp.GetAttributeValue<int?>("privilegedepthmask") ?? 0]);
        }

        return rows;
    }

    private List<string> LoadTargetRoleIds(RolePrivilegeScope scope)
    {
        if (scope == RolePrivilegeScope.All)
            return writer.Query("SELECT roleid FROM sec_role ORDER BY roleid", r => r.GetString(0));

        // 只取真正被授予出去的角色：用户直挂 ∪ 团队挂的
        return writer.Query("""
            SELECT DISTINCT roleid FROM (
                SELECT roleid FROM map_user_role
                UNION
                SELECT roleid FROM map_team_role
            )
            WHERE roleid IS NOT NULL
            ORDER BY roleid
            """, r => r.GetString(0));
    }

    private long ExtractLink(string intersectEntity, string fromAttribute, string toAttribute,
        string targetTable, string targetColumn1, string targetColumn2)
    {
        List<object?[]> ReadPage(IReadOnlyList<string>? orderBy)
        {
            var list = new List<object?[]>();
            foreach (var row in FetchPager.Page(service, intersectEntity, [fromAttribute, toAttribute], orderBy: orderBy))
            {
                var first = XrmValues.RefId(row, fromAttribute);
                var second = XrmValues.RefId(row, toAttribute);
                if (first is null || second is null)
                    continue;

                list.Add([first, second]);
            }
            return list;
        }

        List<object?[]> rows;
        try
        {
            rows = ReadPage([fromAttribute, toAttribute]);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            Log.Debug(ex, "{Entity} 带排序分页失败，去掉 order 重试", intersectEntity);
            rows = ReadPage(null);
        }

        writer.InsertMany(targetTable, [targetColumn1, targetColumn2], rows);
        return rows.Count;
    }

    /// <summary>BU 层级路径：在内存中一次算完再批量写库，避免 N 次单独 UPDATE（plan §6.5）。</summary>
    private static void PopulateBusinessUnitPaths(List<object?[]> rows)
    {
        var byId = new Dictionary<string, BuNode>(rows.Count, StringComparer.OrdinalIgnoreCase);
        foreach (var row in rows)
        {
            if (row[0] is string id)
                byId[id] = new BuNode(id, (string?)row[1], (string?)row[2]);
        }

        foreach (var row in rows)
        {
            if (row[0] is not string id || !byId.TryGetValue(id, out var node))
                continue;

            var segments = new List<string>();
            BuNode? cursor = node;
            var guard = 0;
            while (cursor is not null && guard++ < 64)
            {
                segments.Add(cursor.Name ?? cursor.Id);
                cursor = cursor.ParentId is not null && byId.TryGetValue(cursor.ParentId, out var parent) ? parent : null;
            }

            segments.Reverse();
            row[3] = "/" + string.Join('/', segments);
        }
    }

    /// <summary>查询实际 WhoAmI 用户信息用于写入 snap_info.whoami。</summary>
    public static string ResolveWhoAmI(ReadOnlyService service)
    {
        try
        {
            var who = service.Execute<WhoAmIResponse>(new WhoAmIRequest());
            try
            {
                var user = service.Retrieve("systemuser", who.UserId, new ColumnSet("fullname", "domainname"));
                var fullName = user.GetAttributeValue<string>("fullname");
                var domainName = user.GetAttributeValue<string>("domainname");
                if (!string.IsNullOrWhiteSpace(fullName) && !string.IsNullOrWhiteSpace(domainName))
                    return $"{fullName} <{domainName}>";
                if (!string.IsNullOrWhiteSpace(domainName))
                    return domainName;
                if (!string.IsNullOrWhiteSpace(fullName))
                    return fullName;
            }
            catch (Exception ex)
            {
                Log.Debug(ex, "读取 WhoAmI 用户详情失败，回退为 UserId");
            }
            return who.UserId.ToString("D");
        }
        catch (Exception ex)
        {
            Log.Debug(ex, "执行 WhoAmI 失败，whoami 置空");
            return string.Empty;
        }
    }

    private sealed record BuNode(string Id, string? Name, string? ParentId);

    private StepResult Run(string step, Func<long> action)
    {
        onStep?.Invoke(step);
        var sw = System.Diagnostics.Stopwatch.StartNew();
        var rows = action();
        sw.Stop();
        Log.Information("extract {Step}: {Rows} rows in {Elapsed} ms", step, rows, sw.ElapsedMilliseconds);
        var result = new StepResult(step, rows, sw.Elapsed);
        onStepCompleted?.Invoke(result);
        return result;
    }
}
