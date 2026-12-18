using DvSec.Cli.Common;

namespace DvSec.Cli.Reports;

/// <summary>
/// 八张固定报表的 SQL（plan §7）。列顺序与 Headers 一一对应。
/// 所有“角色”维度的报表都带 BusinessUnit 列 —— 角色是每个 BU 一份副本（plan §6.3）。
/// </summary>
public static class ReportCatalog
{
    public static readonly IReadOnlyList<ReportSpec> All =
    [
        TeamEntityPrivileges,
        UserRoles,
        UserEntityPrivileges,
        RoleEntityPrivileges,
        RoleUsers,
        RoleTeams,
        EntityPrincipals,
        EntityRoles
    ];

    public static ReportSpec? Find(string name) => All.FirstOrDefault(r =>
        string.Equals(r.Name, name, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(r.Sheet, name, StringComparison.OrdinalIgnoreCase));

    // language=sql
    private static ReportSpec TeamEntityPrivileges => new(
        "team-entities", "R1_团队表权限",
        "R1 团队有哪些表权限",
        ["团队", "团队类型", "业务部门", "实体逻辑名", "实体显示名", "读", "写", "创建", "删除", "追加", "追加到", "分派", "共享", "来源角色数"],
        filter => new ReportQuery($"""
            SELECT t.name,
                   {Sql.TeamTypeCase},
                   COALESCE(bu.name, ''),
                   p.logicalname,
                   COALESCE(p.displayname, p.logicalname),
                   {Sql.Depth("p.read_depth")},
                   {Sql.Depth("p.write_depth")},
                   {Sql.Depth("p.create_depth")},
                   {Sql.Depth("p.delete_depth")},
                   {Sql.Depth("p.append_depth")},
                   {Sql.Depth("p.appendto_depth")},
                   {Sql.Depth("p.assign_depth")},
                   {Sql.Depth("p.share_depth")},
                   (SELECT COUNT(*) FROM map_team_role x WHERE x.teamid = t.teamid)
            FROM v_team_entity_priv p
            JOIN sec_team t ON t.teamid = p.teamid
            LEFT JOIN cfg_businessunit bu ON bu.businessunitid = t.businessunitid
            WHERE ($team IS NULL OR t.name LIKE $team)
              AND ($bu IS NULL OR bu.name LIKE $bu)
              AND ($entity IS NULL OR p.logicalname LIKE $entity OR p.displayname LIKE $entity)
              AND ($minDepth = 0 OR {DepthMinFilter("p")})
              AND ($excludeDefaultTeam = 0 OR COALESCE(t.isdefault, 0) = 0)

            UNION ALL

            SELECT t.name,
                   {Sql.TeamTypeCase},
                   COALESCE(bu.name, ''),
                   '(无角色)',
                   'Access Team 的权限来自记录级共享（POA），本工具 v1 不覆盖',
                   '', '', '', '', '', '', '', '', 0
            FROM sec_team t
            LEFT JOIN cfg_businessunit bu ON bu.businessunitid = t.businessunitid
            WHERE t.teamtype = 1
              AND ($team IS NULL OR t.name LIKE $team)
              AND ($bu IS NULL OR bu.name LIKE $bu)
              AND ($excludeDefaultTeam = 0 OR COALESCE(t.isdefault, 0) = 0)
              AND $entity IS NULL
              AND $minDepth = 0

            ORDER BY 1, 4
            """, Args(filter)));

    private static ReportSpec UserRoles => new(
        "user-roles", "R2_用户角色",
        "R2 这个人有哪些角色（直接 + 经团队）",
        ["用户", "登录名", "已禁用", "业务部门", "角色", "角色所属BU", "来源", "团队", "托管角色", "RootRole"],
        filter => new ReportQuery($"""
            SELECT u.fullname,
                   COALESCE(u.domainname, ''),
                   CASE WHEN u.isdisabled = 1 THEN '是' ELSE '否' END,
                   COALESCE(bu.name, ''),
                   COALESCE(vr.rolename, ''),
                   COALESCE(rbu.name, ''),
                   CASE vr.source WHEN 'Team' THEN '经团队' ELSE '直接分配' END,
                   COALESCE(vr.teamname, ''),
                   CASE WHEN vr.ismanaged = 1 THEN '是' ELSE '否' END,
                   COALESCE(vr.rootroleid, '')
            FROM sec_systemuser u
            JOIN v_user_role_all vr ON vr.systemuserid = u.systemuserid
            LEFT JOIN cfg_businessunit bu  ON bu.businessunitid = u.businessunitid
            LEFT JOIN cfg_businessunit rbu ON rbu.businessunitid = vr.rolebusinessunitid
            WHERE ($user IS NULL OR u.fullname LIKE $user OR u.domainname LIKE $user)
              AND ($role IS NULL OR vr.rolename LIKE $role)
            ORDER BY u.fullname, vr.source, vr.rolename
            """, Args(filter)));

    private static ReportSpec UserEntityPrivileges => new(
        "user-entities", "R3_用户表权限",
        "R3 这个人有哪些表权限（有效权限 = 直接 ∪ 团队，取 max depth）",
        ["用户", "登录名", "实体逻辑名", "实体显示名", "读", "写", "创建", "删除", "追加", "追加到", "分派", "共享", "读权限来源"],
        filter => new ReportQuery($"""
            WITH target_users AS (
                SELECT systemuserid, fullname, COALESCE(domainname, '') AS domainname
                  FROM sec_systemuser
                 WHERE $user IS NULL OR fullname LIKE $user OR domainname LIKE $user
            ),
            target_entities AS (
                SELECT objecttypecode, logicalname, displayname
                  FROM meta_entity
                 WHERE $entity IS NULL OR logicalname LIKE $entity OR displayname LIKE $entity
            ),
            read_src AS (
                SELECT vr.systemuserid,
                       m.logicalname,
                       rp.depthmask,
                       group_concat(DISTINCT vr.rolename) AS roles
                  FROM target_users tu
                  JOIN v_user_role_all vr    ON vr.systemuserid = tu.systemuserid
                  JOIN sec_roleprivilege rp  ON rp.roleid = vr.roleid
                  JOIN meta_privilege p      ON p.privilegeid = rp.privilegeid
                  JOIN meta_privilege_otc po ON po.privilegeid = rp.privilegeid
                  JOIN target_entities m     ON m.objecttypecode = po.objecttypecode
                 WHERE p.accessright = 1
                 GROUP BY vr.systemuserid, m.logicalname, rp.depthmask
            ),
            agg AS (
                SELECT vr.systemuserid,
                       m.logicalname,
                       m.displayname,
                       MAX(CASE WHEN p.accessright = 1      THEN rp.depthmask END) AS read_depth,
                       MAX(CASE WHEN p.accessright = 2      THEN rp.depthmask END) AS write_depth,
                       MAX(CASE WHEN p.accessright = 32     THEN rp.depthmask END) AS create_depth,
                       MAX(CASE WHEN p.accessright = 65536  THEN rp.depthmask END) AS delete_depth,
                       MAX(CASE WHEN p.accessright = 4      THEN rp.depthmask END) AS append_depth,
                       MAX(CASE WHEN p.accessright = 16     THEN rp.depthmask END) AS appendto_depth,
                       MAX(CASE WHEN p.accessright = 524288 THEN rp.depthmask END) AS assign_depth,
                       MAX(CASE WHEN p.accessright = 262144 THEN rp.depthmask END) AS share_depth
                  FROM target_users tu
                  JOIN v_user_role_all vr    ON vr.systemuserid = tu.systemuserid
                  JOIN sec_roleprivilege rp  ON rp.roleid = vr.roleid
                  JOIN meta_privilege p      ON p.privilegeid = rp.privilegeid
                  JOIN meta_privilege_otc po ON po.privilegeid = rp.privilegeid
                  JOIN target_entities m     ON m.objecttypecode = po.objecttypecode
                 GROUP BY vr.systemuserid, m.logicalname
            )
            SELECT u.fullname,
                   u.domainname,
                   p.logicalname,
                   COALESCE(p.displayname, p.logicalname),
                   {DepthColumns("p")},
                   rs.roles AS read_from
            FROM agg p
            JOIN target_users u ON u.systemuserid = p.systemuserid
            LEFT JOIN read_src rs
                   ON rs.systemuserid = p.systemuserid
                  AND rs.logicalname  = p.logicalname
                  AND rs.depthmask    = p.read_depth
            WHERE ($minDepth = 0 OR {DepthMinFilter("p")})
            ORDER BY (COALESCE(p.read_depth,0) + COALESCE(p.write_depth,0) + COALESCE(p.create_depth,0) + COALESCE(p.delete_depth,0)) DESC,
                     u.fullname, p.logicalname
            """, Args(filter)));

    private static ReportSpec RoleEntityPrivileges => new(
        "role-entities", "R4_角色表权限",
        "R4 这个角色有哪些表权限",
        ["角色", "角色所属BU", "实体逻辑名", "实体显示名", "读", "写", "创建", "删除", "追加", "追加到", "分派", "共享"],
        filter => new ReportQuery($"""
            SELECT p.rolename,
                   COALESCE(bu.name, ''),
                   p.logicalname,
                   COALESCE(p.displayname, p.logicalname),
                   {Sql.Depth("p.read_depth")},
                   {Sql.Depth("p.write_depth")},
                   {Sql.Depth("p.create_depth")},
                   {Sql.Depth("p.delete_depth")},
                   {Sql.Depth("p.append_depth")},
                   {Sql.Depth("p.appendto_depth")},
                   {Sql.Depth("p.assign_depth")},
                   {Sql.Depth("p.share_depth")}
            FROM v_role_entity_priv p
            LEFT JOIN cfg_businessunit bu ON bu.businessunitid = p.businessunitid
            WHERE ($role IS NULL OR p.rolename LIKE $role)
              AND ($bu   IS NULL OR bu.name LIKE $bu)
              AND ($entity IS NULL OR p.logicalname LIKE $entity OR p.displayname LIKE $entity)
            ORDER BY p.rolename, p.logicalname
            """, Args(filter)));

    private static ReportSpec RoleUsers => new(
        "role-users", "R5_角色用户",
        "R5 这个角色有哪些人（直接分配 + 经团队间接）",
        ["角色", "用户", "登录名", "已禁用", "业务部门", "分配方式", "团队"],
        filter => new ReportQuery("""
            SELECT r.name, u.fullname, COALESCE(u.domainname, ''),
                   CASE WHEN u.isdisabled = 1 THEN '是' ELSE '否' END,
                   COALESCE(bu.name, ''), '直接分配', ''
            FROM map_user_role m
            JOIN sec_role r        ON r.roleid = m.roleid
            JOIN sec_systemuser u  ON u.systemuserid = m.systemuserid
            LEFT JOIN cfg_businessunit bu ON bu.businessunitid = u.businessunitid
            WHERE ($role IS NULL OR r.name LIKE $role)
              AND ($user IS NULL OR u.fullname LIKE $user OR u.domainname LIKE $user)

            UNION ALL

            SELECT r.name, u.fullname, COALESCE(u.domainname, ''),
                   CASE WHEN u.isdisabled = 1 THEN '是' ELSE '否' END,
                   COALESCE(bu.name, ''), '经团队', t.name
            FROM map_team_member tm
            JOIN sec_team t        ON t.teamid = tm.teamid
            JOIN map_team_role tr  ON tr.teamid = t.teamid
            JOIN sec_role r        ON r.roleid = tr.roleid
            JOIN sec_systemuser u  ON u.systemuserid = tm.systemuserid
            LEFT JOIN cfg_businessunit bu ON bu.businessunitid = u.businessunitid
            WHERE ($role IS NULL OR r.name LIKE $role)
              AND ($user IS NULL OR u.fullname LIKE $user OR u.domainname LIKE $user)

            ORDER BY 1, 6, 2
            """, Args(filter)));

    private static ReportSpec RoleTeams => new(
        "role-teams", "R6_角色团队",
        "R6 这个角色有哪些 team",
        ["角色", "团队", "团队类型", "业务部门", "默认团队", "成员数"],
        filter => new ReportQuery($"""
            SELECT r.name,
                   t.name,
                   {Sql.TeamTypeCase},
                   COALESCE(bu.name, ''),
                   CASE WHEN COALESCE(t.isdefault, 0) = 1 THEN '是' ELSE '否' END,
                   (SELECT COUNT(*) FROM map_team_member x WHERE x.teamid = t.teamid)
            FROM map_team_role tr
            JOIN sec_role r ON r.roleid = tr.roleid
            JOIN sec_team t ON t.teamid = tr.teamid
            LEFT JOIN cfg_businessunit bu ON bu.businessunitid = t.businessunitid
            WHERE ($role IS NULL OR r.name LIKE $role)
              AND ($team IS NULL OR t.name LIKE $team)
              AND ($excludeDefaultTeam = 0 OR COALESCE(t.isdefault, 0) = 0)
            ORDER BY r.name, t.name
            """, Args(filter)));

    /// <summary>8 项实体权限 → 视图里的深度列。顺序即报表里的口径顺序。</summary>
    private static readonly (int Code, string Name, string Column)[] RightColumns =
    [
        ((int)AccessRight.Read, "Read", "read_depth"),
        ((int)AccessRight.Write, "Write", "write_depth"),
        ((int)AccessRight.Create, "Create", "create_depth"),
        ((int)AccessRight.Delete, "Delete", "delete_depth"),
        ((int)AccessRight.Append, "Append", "append_depth"),
        ((int)AccessRight.AppendTo, "AppendTo", "appendto_depth"),
        ((int)AccessRight.Assign, "Assign", "assign_depth"),
        ((int)AccessRight.Share, "Share", "share_depth")
    ];

    /// <summary>
    /// R7 是唯一按 --rights 动态拼的报表：每个权限一条 UNION 分支，
    /// 分别查「用户有效权限」和「团队权限」，两路都出、用主体类型区分（plan §7 R7 备注）。
    ///
    /// 关键性能点：v_user_entity_priv 是从 530 万行 v_user_entity_priv_src 聚合出来的，
    /// 如果每个权限分支各自 FROM 一次，勾 8 项就要把这套聚合重算 8 遍（实测 165 秒）。
    /// 所以这里先用 base_u / base_t 把「主体 × 实体 × 8 个深度」物化一次，
    /// 权限分支只从物化结果里挑列 —— 行数完全一样，但视图只算一遍。
    /// </summary>
    private static ReportSpec EntityPrincipals => new(
        "entity-principals", "R7_表的主体",
        "R7 这个表有哪些人/团队有读/建等权限",
        ["实体", "权限", "主体类型", "主体", "业务部门", "深度", "来源角色"],
        filter =>
        {
            var rights = filter.EffectiveRights;
            var args = new List<(string, object?)>
            {
                ("$entity", filter.Entity),
                ("$entityLike", LikePrefix(filter.Entity)),
                ("$minDepth", filter.DepthMin),
                ("$user", Like(filter.User))
            };

            var selected = RightColumns.Where(r => rights.Contains(r.Code)).ToArray();
            if (selected.Length == 0)
                return new ReportQuery("SELECT '' , '', '', '', '', '', '' WHERE 0", args.ToArray());

            var branches = new List<string>(selected.Length * 2);
            foreach (var (code, name, column) in selected)
            {
                // 「来源角色」随权限列取：vias_src 已经按 (人, 实体, 权限, 深度) 聚合过
                branches.Add($"""
                    SELECT b.logicalname, '{name}', '用户', b.pname, b.buname,
                           {Sql.Depth($"b.{column}")},
                           vs.roles
                      FROM base_u b
                      LEFT JOIN vias_src vs
                             ON vs.systemuserid = b.systemuserid
                            AND vs.logicalname  = b.logicalname
                            AND vs.accessright  = {code}
                            AND vs.depthmask    = b.{column}
                     WHERE COALESCE(b.{column}, 0) > 0 AND COALESCE(b.{column}, 0) >= $minDepth
                    """);

                branches.Add($"""
                    SELECT b.logicalname, '{name}', '团队', b.pname, b.buname,
                           {Sql.Depth($"b.{column}")},
                           (SELECT group_concat(DISTINCT r.name)
                              FROM map_team_role x JOIN sec_role r ON r.roleid = x.roleid
                             WHERE x.teamid = b.teamid)
                      FROM base_t b
                     WHERE COALESCE(b.{column}, 0) > 0 AND COALESCE(b.{column}, 0) >= $minDepth
                    """);
            }

            // 权限清单必须跟着 filter.EffectiveRights 走；同时把 $user / $entity 推进 CTE 提早剪枝，
            // 并且按用户筛选时，团队分支只保留该用户所属的团队。
            var rightsIn = string.Join(", ", selected.Select(r => r.Code));
            var cte = $"""
                WITH target_users AS (
                    SELECT systemuserid, fullname, businessunitid
                      FROM sec_systemuser
                     WHERE $user IS NULL OR fullname LIKE $user OR domainname LIKE $user
                ),
                target_entities AS (
                    SELECT objecttypecode, logicalname, displayname
                      FROM meta_entity
                     WHERE $entity IS NULL OR logicalname = $entity OR displayname = $entity
                        OR logicalname LIKE $entityLike OR displayname LIKE $entityLike
                ),
                vias_src AS (
                    SELECT vr.systemuserid,
                           m.logicalname,
                           p.accessright,
                           rp.depthmask,
                           group_concat(DISTINCT vr.rolename) AS roles
                      FROM target_users tu
                      JOIN v_user_role_all vr    ON vr.systemuserid = tu.systemuserid
                      JOIN sec_roleprivilege rp  ON rp.roleid = vr.roleid
                      JOIN meta_privilege p      ON p.privilegeid = rp.privilegeid
                      JOIN meta_privilege_otc po ON po.privilegeid = rp.privilegeid
                      JOIN target_entities m     ON m.objecttypecode = po.objecttypecode
                     WHERE p.accessright IN ({rightsIn})
                     GROUP BY vr.systemuserid, m.logicalname, p.accessright, rp.depthmask
                ),
                base_u AS MATERIALIZED (
                    SELECT vr.systemuserid,
                           m.logicalname,
                           MAX(CASE WHEN p.accessright = 1      THEN rp.depthmask END) AS read_depth,
                           MAX(CASE WHEN p.accessright = 2      THEN rp.depthmask END) AS write_depth,
                           MAX(CASE WHEN p.accessright = 32     THEN rp.depthmask END) AS create_depth,
                           MAX(CASE WHEN p.accessright = 65536  THEN rp.depthmask END) AS delete_depth,
                           MAX(CASE WHEN p.accessright = 4      THEN rp.depthmask END) AS append_depth,
                           MAX(CASE WHEN p.accessright = 16     THEN rp.depthmask END) AS appendto_depth,
                           MAX(CASE WHEN p.accessright = 524288 THEN rp.depthmask END) AS assign_depth,
                           MAX(CASE WHEN p.accessright = 262144 THEN rp.depthmask END) AS share_depth,
                           u.fullname AS pname,
                           COALESCE(bu.name, '') AS buname
                      FROM target_users u
                      JOIN v_user_role_all vr    ON vr.systemuserid = u.systemuserid
                      JOIN sec_roleprivilege rp  ON rp.roleid = vr.roleid
                      JOIN meta_privilege p      ON p.privilegeid = rp.privilegeid
                      JOIN meta_privilege_otc po ON po.privilegeid = rp.privilegeid
                      JOIN target_entities m     ON m.objecttypecode = po.objecttypecode
                      LEFT JOIN cfg_businessunit bu ON bu.businessunitid = u.businessunitid
                     WHERE p.accessright IN ({rightsIn})
                     GROUP BY vr.systemuserid, m.logicalname
                ),
                base_t AS MATERIALIZED (
                    SELECT tr.teamid,
                           m.logicalname,
                           MAX(CASE WHEN p.accessright = 1      THEN rp.depthmask END) AS read_depth,
                           MAX(CASE WHEN p.accessright = 2      THEN rp.depthmask END) AS write_depth,
                           MAX(CASE WHEN p.accessright = 32     THEN rp.depthmask END) AS create_depth,
                           MAX(CASE WHEN p.accessright = 65536  THEN rp.depthmask END) AS delete_depth,
                           MAX(CASE WHEN p.accessright = 4      THEN rp.depthmask END) AS append_depth,
                           MAX(CASE WHEN p.accessright = 16     THEN rp.depthmask END) AS appendto_depth,
                           MAX(CASE WHEN p.accessright = 524288 THEN rp.depthmask END) AS assign_depth,
                           MAX(CASE WHEN p.accessright = 262144 THEN rp.depthmask END) AS share_depth,
                           t.name AS pname,
                           COALESCE(bu.name, '') AS buname
                      FROM map_team_role tr
                      JOIN sec_team t            ON t.teamid = tr.teamid
                      JOIN sec_roleprivilege rp  ON rp.roleid = tr.roleid
                      JOIN meta_privilege p      ON p.privilegeid = rp.privilegeid
                      JOIN meta_privilege_otc po ON po.privilegeid = rp.privilegeid
                      JOIN target_entities m     ON m.objecttypecode = po.objecttypecode
                      LEFT JOIN cfg_businessunit bu ON bu.businessunitid = t.businessunitid
                     WHERE p.accessright IN ({rightsIn})
                       AND ($user IS NULL OR EXISTS (
                           SELECT 1
                             FROM map_team_member tm
                             JOIN target_users tu ON tu.systemuserid = tm.systemuserid
                            WHERE tm.teamid = t.teamid
                       ))
                     GROUP BY tr.teamid, m.logicalname
                )
                """;

            var sql = cte + "\n" + string.Join("\nUNION ALL\n", branches) + "\nORDER BY 2, 3, 4";
            return new ReportQuery(sql, args.ToArray());
        });

    /// <summary>8 个权限列（R3/R8 用）。顺序与 RightColumns 一致。</summary>
    private static string DepthColumns(string alias) =>
        string.Join(",\n                   ", RightColumns.Select(r => Sql.Depth($"{alias}.{r.Column}")));

    private static string DepthMinFilter(string alias) =>
        string.Join("\n                   OR ", RightColumns.Select(r => $"COALESCE({alias}.{r.Column},0) >= $minDepth"));

    private static ReportSpec EntityRoles => new(
        "entity-roles", "R8_表的角色",
        "R8 这个表有哪些角色挂上了",
        ["实体", "实体显示名", "角色", "角色所属BU", "托管角色", "读", "写", "创建", "删除", "追加", "追加到", "分派", "共享", "用户数", "团队数"],
        filter => new ReportQuery($"""
            SELECT p.logicalname,
                   COALESCE(p.displayname, p.logicalname),
                   p.rolename,
                   COALESCE(bu.name, ''),
                   CASE WHEN r.ismanaged = 1 THEN '是' ELSE '否' END,
                   {DepthColumns("p")},
                   (SELECT COUNT(*) FROM map_user_role m WHERE m.roleid = p.roleid),
                   (SELECT COUNT(*) FROM map_team_role x WHERE x.roleid = p.roleid)
            FROM v_role_entity_priv p
            JOIN sec_role r ON r.roleid = p.roleid
            LEFT JOIN cfg_businessunit bu ON bu.businessunitid = p.businessunitid
            WHERE ($entity IS NULL OR p.logicalname = $entity OR p.displayname = $entity
                   OR p.logicalname LIKE $entityLike OR p.displayname LIKE $entityLike)
              AND ($role IS NULL OR p.rolename LIKE $role)
            ORDER BY p.logicalname, p.rolename
            """, [("$entity", filter.Entity), ("$entityLike", LikePrefix(filter.Entity)), ("$role", Like(filter.Role))]));

    private static (string, object?)[] Args(ReportFilter filter) =>
    [
        ("$user", Like(filter.User)),
        ("$role", Like(filter.Role)),
        ("$team", Like(filter.Team)),
        ("$bu", Like(filter.BusinessUnit)),
        ("$entity", LikePrefix(filter.Entity)),
        ("$minDepth", filter.DepthMin),
        ("$excludeDefaultTeam", filter.ExcludeDefaultTeam ? 1 : 0)
    ];

    private static object? Like(string? value) => string.IsNullOrWhiteSpace(value) ? null : $"%{value.Trim()}%";

    /// <summary>实体用前缀匹配：输入 account / 客户 能命中，但「客户」不会误伤「潜在客户」。</summary>
    private static object? LikePrefix(string? value) => string.IsNullOrWhiteSpace(value) ? null : $"{value.Trim()}%";
}
