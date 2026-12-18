using System.CommandLine;
using System.Security.Cryptography;
using System.Text;
using DvSec.Cli.Common;
using DvSec.Cli.Extract;
using DvSec.Cli.Store;
using Microsoft.Data.Sqlite;
using Spectre.Console;

namespace DvSec.Cli.Cli;

/// <summary>
/// 生成一份**合成**快照（不连 Dataverse），用于先看报表长什么样、验证导出链路。
/// 所有行都带 demo 标记，报表页眉会显示"演示数据"。
/// </summary>
public static class DemoCommand
{
    private static readonly Option<string> OutOption = new("--out", "-o")
    {
        Description = "演示快照输出路径",
        DefaultValueFactory = _ => Path.Combine("snap", "demo.db")
    };

    public static Command Build()
    {
        var command = new Command("demo", "生成合成快照（不连环境），用来看报表格式 / 验证导出");
        command.Add(OutOption);
        command.SetAction(parseResult =>
        {
            var path = parseResult.GetValue(OutOption) ?? Path.Combine("snap", "demo.db");
            CreateDemoSnapshot(path);

            AnsiConsole.MarkupLine($"[green]演示快照已生成[/] {Markup.Escape(Path.GetFullPath(path))}");
            AnsiConsole.MarkupLine("[grey]试试：[/]dvsec report all --snapshot " + Markup.Escape(path) + " --format xlsx --out ./out/demo.xlsx");
            return 0;
        });
        return command;
    }

    /// <summary>供 GUI / CLI 共用：生成一份合成快照，返回绝对路径。</summary>
    public static string CreateDemoSnapshot(string path)
    {
        if (File.Exists(path))
        {
            // 同一个库刚被报表查询打开过时，句柄可能还在池里。先清池，
            // 再删主库和 -shm/-wal，否则要么删不掉，要么留下上一个库的 WAL。
            SqliteConnection.ClearAllPools();

            foreach (var target in new[] { path, path + "-shm", path + "-wal" })
            {
                if (!File.Exists(target))
                    continue;

                try
                {
                    File.SetAttributes(target, FileAttributes.Normal);
                    File.Delete(target);
                }
                catch (IOException ex)
                {
                    throw new UsageException(
                        $"演示库被占用，重建失败：{Path.GetFileName(target)}\n{ex.Message}\n" +
                        "通常是另一个窗口还有查询正在读它。关掉多余的服务窗口，或等当前查询结束后再试一次。");
                }
            }
        }

        using var writer = SnapshotWriter.Create(path);
        Seed(writer);
        return Path.GetFullPath(path);
    }

    private static Guid G(string seed)
    {
        var hash = MD5.HashData(Encoding.UTF8.GetBytes(seed));
        return new Guid(hash);
    }

    private static void Seed(SnapshotWriter writer)
    {
        // ---------- 业务部门 ----------
        var corp = G("bu:corp");
        var east = G("bu:east");
        var south = G("bu:south");

        writer.InsertMany("cfg_businessunit", ["businessunitid", "name", "parentid", "path"],
        [
            [Id(corp), "Contoso 中国", null, "/Contoso 中国"],
            [Id(east), "华东大区", Id(corp), "/Contoso 中国/华东大区"],
            [Id(south), "华南大区", Id(corp), "/Contoso 中国/华南大区"]
        ]);

        // ---------- 实体元数据 ----------
        var entities = new (string Logical, string Display, int Otc)[]
        {
            ("account", "客户", 1),
            ("contact", "联系人", 2),
            ("opportunity", "商机", 3),
            ("lead", "潜在客户", 4),
            ("incident", "服务案例", 112),
            ("systemuser", "用户", 8),
            ("role", "角色", 1036),
            ("team", "团队", 9)
        };

        writer.InsertMany("meta_entity", ["objecttypecode", "logicalname", "schemaname", "displayname", "iscustom", "isactivity"],
            entities.Select(e => new object?[] { e.Otc, e.Logical, char.ToUpperInvariant(e.Logical[0]) + e.Logical[1..], e.Display, 0, 0 }));

        // ---------- 权限定义 ----------
        var rights = new (string Name, int Value)[]
        {
            ("Read", 1), ("Write", 2), ("Append", 4), ("AppendTo", 16),
            ("Create", 32), ("Delete", 65536), ("Assign", 524288), ("Share", 262144)
        };

        var businessEntities = new[] { "account", "contact", "opportunity", "lead", "incident" };
        var privileges = new List<object?[]>();
        var otcMap = entities.ToDictionary(e => e.Logical, e => e.Otc);

        foreach (var entity in businessEntities)
        {
            foreach (var (rightName, rightValue) in rights)
            {
                var privilegeId = G($"prv:{rightName}:{entity}");
                privileges.Add([Id(privilegeId), $"prv{rightName}{char.ToUpperInvariant(entity[0])}{entity[1..]}", rightValue, rightName, 1]);
                writer.InsertMany("meta_privilege_otc", ["privilegeid", "objecttypecode", "logicalname"],
                    [[Id(privilegeId), otcMap[entity], entity]]);
            }
        }

        writer.InsertMany("meta_privilege", ["privilegeid", "name", "accessright", "accessright_name", "isentity"], privileges);

        // ---------- 角色（注意：同名角色在不同 BU 各有一份副本）----------
        var sysAdmin = G("role:sysadmin");
        var salesMgrEast = G("role:salesmgr:east");
        var salesMgrSouth = G("role:salesmgr:south");
        var salesRep = G("role:salesrep:east");
        var serviceAgent = G("role:service:south");
        var auditor = G("role:auditor");
        var emptyRole = G("role:empty");

        var rootSalesMgr = G("rootrole:salesmgr");

        writer.InsertMany("sec_role", ["roleid", "name", "businessunitid", "rootroleid", "ismanaged", "iscustomizable"],
        [
            [Id(sysAdmin), "系统管理员", Id(corp), null, 1, 0],
            [Id(salesMgrEast), "销售经理", Id(east), Id(rootSalesMgr), 0, 1],
            [Id(salesMgrSouth), "销售经理", Id(south), Id(rootSalesMgr), 0, 1],
            [Id(salesRep), "销售员", Id(east), null, 0, 1],
            [Id(serviceAgent), "客服专员", Id(south), null, 0, 1],
            [Id(auditor), "只读审计", Id(corp), null, 0, 1],
            [Id(emptyRole), "空角色（无任何权限）", Id(corp), null, 0, 1]
        ]);

        // ---------- 角色权限 ----------
        var rolePrivileges = new List<object?[]>();

        void Grant(Guid roleId, string entity, string rightName, int depth)
        {
            var privilegeId = G($"prv:{rightName}:{entity}");
            rolePrivileges.Add([Id(roleId), Id(privilegeId), depth]);
        }

        foreach (var entity in businessEntities)
        {
            foreach (var (rightName, _) in rights)
                Grant(sysAdmin, entity, rightName, 8);          // 系统管理员：全组织

            Grant(auditor, entity, "Read", 8);                  // 只读审计：全组织读

            Grant(salesMgrEast, entity, "Read", 8);
            Grant(salesMgrEast, entity, "Write", 4);
            Grant(salesMgrEast, entity, "Create", 4);
            Grant(salesMgrEast, entity, "Delete", 2);
            Grant(salesMgrEast, entity, "Append", 4);
            Grant(salesMgrEast, entity, "AppendTo", 4);

            Grant(salesMgrSouth, entity, "Read", 4);
            Grant(salesMgrSouth, entity, "Write", 2);
            Grant(salesMgrSouth, entity, "Create", 2);
        }

        Grant(salesRep, "account", "Read", 1);
        Grant(salesRep, "account", "Write", 1);
        Grant(salesRep, "account", "Create", 1);
        Grant(salesRep, "contact", "Read", 1);
        Grant(salesRep, "opportunity", "Read", 1);
        Grant(salesRep, "opportunity", "Write", 1);

        Grant(serviceAgent, "incident", "Read", 2);
        Grant(serviceAgent, "incident", "Write", 2);
        Grant(serviceAgent, "incident", "Create", 2);
        Grant(serviceAgent, "contact", "Read", 2);

        writer.InsertMany("sec_roleprivilege", ["roleid", "privilegeid", "depthmask"], rolePrivileges);

        // ---------- 用户 ----------
        var zhang = G("user:zhangwei");
        var li = G("user:lina");
        var wang = G("user:wangqiang");
        var zhao = G("user:zhaomin");
        var integration = G("user:integration");
        var disabled = G("user:left");

        writer.InsertMany("sec_systemuser",
            ["systemuserid", "fullname", "domainname", "businessunitid", "isdisabled", "isintegrationuser"],
        [
            [Id(zhang), "张伟", "zhangwei@contoso.com", Id(east), 0, 0],
            [Id(li), "李娜", "lina@contoso.com", Id(east), 0, 0],
            [Id(wang), "王强", "wangqiang@contoso.com", Id(south), 0, 0],
            [Id(zhao), "赵敏", "zhaomin@contoso.com", Id(corp), 0, 0],
            [Id(integration), "集成用户（Power Automate）", "svc-flow@contoso.com", Id(corp), 0, 1],
            [Id(disabled), "前员工（已禁用）", "left@contoso.com", Id(east), 1, 0]
        ]);

        // ---------- 团队 ----------
        var salesTeam = G("team:sales1");
        var defaultEast = G("team:default:east");
        var accessTeam = G("team:access:service");

        writer.InsertMany("sec_team", ["teamid", "name", "businessunitid", "teamtype", "isdefault", "administratorid"],
        [
            [Id(salesTeam), "销售一部", Id(east), 0, 0, Id(zhang)],
            [Id(defaultEast), "华东大区默认团队", Id(east), 0, 1, Id(zhang)],
            [Id(accessTeam), "客服 Access Team", Id(south), 1, 0, Id(wang)]
        ]);

        // ---------- 关系表 ----------
        writer.InsertMany("map_user_role", ["systemuserid", "roleid"],
        [
            [Id(zhang), Id(salesMgrEast)],
            [Id(li), Id(salesRep)],
            [Id(wang), Id(serviceAgent)],
            [Id(zhao), Id(sysAdmin)],
            [Id(zhao), Id(auditor)],
            [Id(disabled), Id(salesRep)]
        ]);

        writer.InsertMany("map_team_role", ["teamid", "roleid"],
        [
            [Id(salesTeam), Id(salesMgrEast)],
            [Id(defaultEast), Id(salesRep)],
            [Id(salesTeam), Id(salesMgrSouth)]
        ]);

        writer.InsertMany("map_team_member", ["teamid", "systemuserid"],
        [
            [Id(salesTeam), Id(zhang)],
            [Id(salesTeam), Id(li)],
            [Id(defaultEast), Id(li)],
            [Id(accessTeam), Id(wang)]
        ]);

        writer.SetInfo("demo", "1");
        writer.SetInfo("org_url", "(demo) 本地合成数据，非真实环境");
        writer.SetInfo("org_name", "DvSec Demo Org");
        writer.SetInfo("org_version", "9.2.0.0 (demo)");
        writer.SetInfo("whoami", "demo");
        writer.SetInfo("cloud", "demo");
        writer.SetInfo("auth_mode", "demo");
    }

    private static string Id(Guid value) => value.ToString("D");
}
