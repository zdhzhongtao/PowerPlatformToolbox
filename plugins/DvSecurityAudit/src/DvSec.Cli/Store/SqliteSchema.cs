namespace DvSec.Cli.Store;

/// <summary>
/// 快照库 DDL。表结构对应 plan §5.1，视图对应 §5.4。
/// 约定：所有 id 一律存 D365 的小写 GUID 字符串；depth 存原始 mask（1/2/4/8），不做语义转换，
/// 语义只在报表 SQL 的 CASE 里出现一次。
/// </summary>
public static class SqliteSchema
{
    public const string SchemaVersion = "1";

    public static readonly string[] Statements =
    [
        // ---------- 原始层 ----------
        """
        CREATE TABLE IF NOT EXISTS meta_entity(
          objecttypecode  INTEGER PRIMARY KEY,
          logicalname     TEXT NOT NULL,
          schemaname      TEXT,
          displayname     TEXT,
          iscustom        INTEGER,
          isactivity      INTEGER
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS meta_privilege(
          privilegeid      TEXT PRIMARY KEY,
          name             TEXT NOT NULL,
          accessright      INTEGER NOT NULL,
          accessright_name TEXT,
          isentity         INTEGER
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS meta_privilege_otc(
          privilegeid     TEXT NOT NULL,
          objecttypecode  INTEGER NOT NULL,
          logicalname     TEXT,
          PRIMARY KEY(privilegeid, objecttypecode)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS cfg_businessunit(
          businessunitid TEXT PRIMARY KEY,
          name           TEXT,
          parentid       TEXT,
          path           TEXT
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS sec_role(
          roleid         TEXT PRIMARY KEY,
          name           TEXT,
          businessunitid TEXT,
          rootroleid     TEXT,
          ismanaged      INTEGER,
          iscustomizable INTEGER
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS sec_roleprivilege(
          roleid      TEXT NOT NULL,
          privilegeid TEXT NOT NULL,
          depthmask   INTEGER NOT NULL,
          PRIMARY KEY(roleid, privilegeid)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS sec_systemuser(
          systemuserid       TEXT PRIMARY KEY,
          fullname           TEXT,
          domainname         TEXT,
          businessunitid     TEXT,
          isdisabled         INTEGER,
          isintegrationuser  INTEGER
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS sec_team(
          teamid          TEXT PRIMARY KEY,
          name            TEXT,
          businessunitid  TEXT,
          teamtype        INTEGER,
          isdefault       INTEGER,
          administratorid TEXT
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS map_user_role(
          systemuserid TEXT NOT NULL,
          roleid       TEXT NOT NULL,
          PRIMARY KEY(systemuserid, roleid)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS map_team_role(
          teamid TEXT NOT NULL,
          roleid TEXT NOT NULL,
          PRIMARY KEY(teamid, roleid)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS map_team_member(
          teamid       TEXT NOT NULL,
          systemuserid TEXT NOT NULL,
          PRIMARY KEY(teamid, systemuserid)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS snap_info(
          key   TEXT PRIMARY KEY,
          value TEXT
        );
        """,

        "CREATE INDEX IF NOT EXISTS ix_rp_priv ON sec_roleprivilege(privilegeid);",
        "CREATE INDEX IF NOT EXISTS ix_role_bu ON sec_role(businessunitid);",
        "CREATE INDEX IF NOT EXISTS ix_user_bu ON sec_systemuser(businessunitid);",
        "CREATE INDEX IF NOT EXISTS ix_user_role_role ON map_user_role(roleid);",
        "CREATE INDEX IF NOT EXISTS ix_team_role ON map_team_role(roleid);",
        "CREATE INDEX IF NOT EXISTS ix_team_member_user ON map_team_member(systemuserid);",

        // ---------- 派生视图（plan §5.4）----------
        """
        CREATE VIEW IF NOT EXISTS v_user_role_direct AS
        SELECT m.systemuserid,
               m.roleid,
               r.name           AS rolename,
               r.businessunitid AS rolebusinessunitid,
               r.ismanaged      AS ismanaged,
               r.rootroleid     AS rootroleid
        FROM map_user_role m
        JOIN sec_role r ON r.roleid = m.roleid;
        """,
        """
        CREATE VIEW IF NOT EXISTS v_user_role_via_team AS
        SELECT tm.systemuserid,
               tr.roleid,
               r.name           AS rolename,
               r.businessunitid AS rolebusinessunitid,
               r.ismanaged      AS ismanaged,
               r.rootroleid     AS rootroleid,
               t.teamid,
               t.name           AS teamname,
               t.teamtype
        FROM map_team_member tm
        JOIN sec_team t   ON t.teamid = tm.teamid
        JOIN map_team_role tr ON tr.teamid = t.teamid
        JOIN sec_role r   ON r.roleid = tr.roleid;
        """,
        """
        CREATE VIEW IF NOT EXISTS v_user_role_all AS
        SELECT systemuserid, roleid, rolename, rolebusinessunitid, ismanaged, rootroleid,
               'Direct' AS source, NULL AS teamid, NULL AS teamname, NULL AS teamtype
        FROM v_user_role_direct
        UNION ALL
        SELECT systemuserid, roleid, rolename, rolebusinessunitid, ismanaged, rootroleid,
               'Team' AS source, teamid, teamname, teamtype
        FROM v_user_role_via_team;
        """,
        """
        CREATE VIEW IF NOT EXISTS v_role_entity_priv AS
        SELECT rp.roleid,
               r.name           AS rolename,
               r.businessunitid AS businessunitid,
               m.logicalname    AS logicalname,
               m.displayname    AS displayname,
               MAX(CASE WHEN p.accessright = 1      THEN rp.depthmask END) AS read_depth,
               MAX(CASE WHEN p.accessright = 2      THEN rp.depthmask END) AS write_depth,
               MAX(CASE WHEN p.accessright = 32     THEN rp.depthmask END) AS create_depth,
               MAX(CASE WHEN p.accessright = 65536  THEN rp.depthmask END) AS delete_depth,
               MAX(CASE WHEN p.accessright = 4      THEN rp.depthmask END) AS append_depth,
               MAX(CASE WHEN p.accessright = 16     THEN rp.depthmask END) AS appendto_depth,
               MAX(CASE WHEN p.accessright = 524288 THEN rp.depthmask END) AS assign_depth,
               MAX(CASE WHEN p.accessright = 262144 THEN rp.depthmask END) AS share_depth
        FROM sec_roleprivilege rp
        JOIN meta_privilege p     ON p.privilegeid = rp.privilegeid
        JOIN meta_privilege_otc po ON po.privilegeid = rp.privilegeid
        JOIN meta_entity m        ON m.objecttypecode = po.objecttypecode
        JOIN sec_role r           ON r.roleid = rp.roleid
        GROUP BY rp.roleid, m.logicalname;
        """,
        """
        CREATE VIEW IF NOT EXISTS v_team_entity_priv AS
        SELECT tr.teamid,
               t.name           AS teamname,
               t.teamtype       AS teamtype,
               t.businessunitid AS businessunitid,
               m.logicalname    AS logicalname,
               m.displayname    AS displayname,
               MAX(CASE WHEN p.accessright = 1      THEN rp.depthmask END) AS read_depth,
               MAX(CASE WHEN p.accessright = 2      THEN rp.depthmask END) AS write_depth,
               MAX(CASE WHEN p.accessright = 32     THEN rp.depthmask END) AS create_depth,
               MAX(CASE WHEN p.accessright = 65536  THEN rp.depthmask END) AS delete_depth,
               MAX(CASE WHEN p.accessright = 4      THEN rp.depthmask END) AS append_depth,
               MAX(CASE WHEN p.accessright = 16     THEN rp.depthmask END) AS appendto_depth,
               MAX(CASE WHEN p.accessright = 524288 THEN rp.depthmask END) AS assign_depth,
               MAX(CASE WHEN p.accessright = 262144 THEN rp.depthmask END) AS share_depth
        FROM map_team_role tr
        JOIN sec_team t            ON t.teamid = tr.teamid
        JOIN sec_roleprivilege rp  ON rp.roleid = tr.roleid
        JOIN meta_privilege p      ON p.privilegeid = rp.privilegeid
        JOIN meta_privilege_otc po ON po.privilegeid = rp.privilegeid
        JOIN meta_entity m         ON m.objecttypecode = po.objecttypecode
        GROUP BY tr.teamid, m.logicalname;
        """,
        """
        CREATE VIEW IF NOT EXISTS v_user_entity_priv_src AS
        SELECT vr.systemuserid,
               vr.roleid,
               vr.rolename,
               vr.source,
               vr.teamname,
               m.logicalname    AS logicalname,
               m.displayname    AS displayname,
               p.accessright    AS accessright,
               rp.depthmask     AS depthmask
        FROM v_user_role_all vr
        JOIN sec_roleprivilege rp  ON rp.roleid = vr.roleid
        JOIN meta_privilege p      ON p.privilegeid = rp.privilegeid
        JOIN meta_privilege_otc po ON po.privilegeid = rp.privilegeid
        JOIN meta_entity m         ON m.objecttypecode = po.objecttypecode;
        """,
        """
        CREATE VIEW IF NOT EXISTS v_user_entity_priv AS
        SELECT systemuserid,
               logicalname,
               displayname,
               MAX(CASE WHEN accessright = 1      THEN depthmask END) AS read_depth,
               MAX(CASE WHEN accessright = 2      THEN depthmask END) AS write_depth,
               MAX(CASE WHEN accessright = 32     THEN depthmask END) AS create_depth,
               MAX(CASE WHEN accessright = 65536  THEN depthmask END) AS delete_depth,
               MAX(CASE WHEN accessright = 4      THEN depthmask END) AS append_depth,
               MAX(CASE WHEN accessright = 16     THEN depthmask END) AS appendto_depth,
               MAX(CASE WHEN accessright = 524288 THEN depthmask END) AS assign_depth,
               MAX(CASE WHEN accessright = 262144 THEN depthmask END) AS share_depth
        FROM v_user_entity_priv_src
        GROUP BY systemuserid, logicalname;
        """,
        """
        CREATE VIEW IF NOT EXISTS v_entity_role AS
        SELECT logicalname,
               displayname,
               roleid,
               rolename,
               businessunitid,
               read_depth, write_depth, create_depth, delete_depth,
               append_depth, appendto_depth, assign_depth, share_depth
        FROM v_role_entity_priv;
        """
    ];
}
