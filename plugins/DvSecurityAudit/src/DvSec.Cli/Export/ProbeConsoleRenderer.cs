using DvSec.Cli.Common;
using DvSec.Cli.Connection;
using Spectre.Console;
using Spectre.Console.Rendering;

namespace DvSec.Cli.Export;

/// <summary>终端展示（plan §7 输出形态：终端表格）。M0 只做自检报告。</summary>
public static class ProbeConsoleRenderer
{
    public static void Render(ConnectivityReport report, bool verbose)
    {
        AnsiConsole.Write(BuildHeader(report));
        AnsiConsole.WriteLine();

        AnsiConsole.Write(Section("身份 WhoAmI", BuildIdentityTable(report)));
        AnsiConsole.WriteLine();

        AnsiConsole.Write(Section("组织", BuildOrgTable(report)));
        AnsiConsole.WriteLine();

        AnsiConsole.Write(Section($"该账号的角色（直接 ∪ 团队）· 去重后 {report.DistinctRoleCount} 个", BuildRolesTable(report, verbose)));
        AnsiConsole.WriteLine();

        AnsiConsole.Write(Section("关键表行数抽查", BuildCountsTable(report)));

        if (report.Issues.Count > 0)
        {
            AnsiConsole.WriteLine();
            var title = report.HasIssues ? "[yellow]警告 / 失败项[/]" : "[cyan]提示[/]";
            AnsiConsole.Write(Section(title, BuildIssuesTable(report)));
        }
    }

    private static IRenderable BuildHeader(ConnectivityReport report)
    {
        var spec = report.Spec;
        var grid = new Grid()
            .AddColumn(new GridColumn().NoWrap().PadRight(2))
            .AddColumn();

        grid.AddRow("[grey]组织地址[/]", Markup.Escape(spec.OrgUrl));
        grid.AddRow("[grey]云[/]", Markup.Escape(spec.Cloud.Name));
        grid.AddRow("[grey]Authority[/]", Markup.Escape(spec.Cloud.AuthorityHost.ToString()));
        grid.AddRow("[grey]认证[/]", Markup.Escape(report.Spec.DescribeAuth()));
        grid.AddRow("[grey]耗时[/]", $"{report.Elapsed.TotalSeconds:F1}s");

        return new Panel(grid)
            .Header("[bold]DvSec · Dataverse 权限审计 · 连通性自检（只读）[/]")
            .Border(BoxBorder.Square)
            .BorderColor(Color.Green);
    }

    private static IRenderable BuildIdentityTable(ConnectivityReport report)
    {
        var table = new Table().Border(TableBorder.Square).HideHeaders()
            .AddColumn(new TableColumn("项").NoWrap())
            .AddColumn("值");

        AddRow(table, "用户 (fullname)", report.UserFullName);
        AddRow(table, "登录名 (domainname)", report.DomainName);
        AddRow(table, "systemuserid", report.UserId.ToString());
        AddRow(table, "已禁用", report.UserDisabled switch
        {
            true => "[red]Yes[/]",
            false => "No",
            null => "[grey]?[/]"
        });
        AddRow(table, "Business Unit", report.BusinessUnitName);
        AddRow(table, "BU 上级", report.ParentBusinessUnitName ?? "[grey]<root>[/]");
        AddRow(table, "businessunitid", report.BusinessUnitId.ToString());

        return table;
    }

    private static IRenderable BuildOrgTable(ConnectivityReport report)
    {
        var table = new Table().Border(TableBorder.Square).HideHeaders()
            .AddColumn(new TableColumn("项").NoWrap())
            .AddColumn("值");

        AddRow(table, "组织名 (friendly)", report.OrgFriendlyName);
        AddRow(table, "唯一名 (unique)", report.OrgUniqueName);
        AddRow(table, "版本", report.OrgVersion);
        AddRow(table, "organizationid", report.OrganizationId.ToString());
        AddRow(table, "实际连接地址", report.ActualOrgUri?.ToString());

        return table;
    }

    private static IRenderable BuildRolesTable(ConnectivityReport report, bool verbose)
    {
        var table = new Table().Border(TableBorder.Square)
            .AddColumn("来源")
            .AddColumn("角色")
            .AddColumn("Business Unit / Team")
            .AddColumn("备注");

        var limit = verbose ? int.MaxValue : 40;

        foreach (var role in report.DirectRoles.Take(limit))
            table.AddRow("[blue]Direct[/]", Markup.Escape(role.Name), "[grey]—[/]", "");

        foreach (var tr in report.TeamRoles.Take(limit))
        {
            var note = tr.TeamType == 1 ? "[yellow]Access Team 只出现在这里说明是记录共享，不在角色链路上[/]" : "";
            table.AddRow("[green]Team[/]",
                Markup.Escape(tr.RoleName),
                Markup.Escape(tr.TeamName),
                note);
        }

        if (report.DirectRoles.Count + report.TeamRoles.Count == 0)
            table.AddRow("[grey]—[/]", "[grey]（没有任何直接或团队角色）[/]", "", "");

        table.Caption($"[grey]直接 {report.DirectRoles.Count} 行 · 团队 {report.TeamRoles.Count} 行 · 去重角色 {report.DistinctRoleCount} 个" +
                       (report.DirectRoles.Count + report.TeamRoles.Count > limit ? " · 已截断，加 --verbose 看全部" : "") + "[/]");

        return table;
    }

    private static IRenderable BuildCountsTable(ConnectivityReport report)
    {
        var table = new Table().Border(TableBorder.Square)
            .AddColumn("实体")
            .AddColumn("含义")
            .AddColumn(new TableColumn("行数").RightAligned())
            .AddColumn(new TableColumn("耗时").RightAligned())
            .AddColumn("状态");

        foreach (var count in report.Counts)
        {
            var value = count.Count.HasValue
                ? count.Count.Value.ToString("N0")
                : count.Error is null
                    ? "[yellow]> 50,000[/]"
                    : "[red]失败[/]";
            var status = count.Error is not null
                ? "[red]" + Markup.Escape(FirstLine(count.Error)) + "[/]"
                : string.IsNullOrWhiteSpace(count.Note)
                    ? "[green]ok[/]"
                    : "[yellow]" + Markup.Escape(count.Note) + "[/]";

            table.AddRow(
                Markup.Escape(count.Entity),
                Markup.Escape(count.LogicalGroup),
                value,
                $"{count.Elapsed.TotalMilliseconds:F0} ms",
                status);
        }

        return table;
    }

    private static IRenderable BuildIssuesTable(ConnectivityReport report)
    {
        var table = new Table().Border(TableBorder.Square)
            .AddColumn("步骤")
            .AddColumn("说明");

        foreach (var issue in report.Issues)
            table.AddRow(Markup.Escape(issue.Step), Markup.Escape(issue.Message));

        return table;
    }

    private static IRenderable Section(string title, IRenderable content)
    {
        var rows = new Rows(
            new Markup($"[bold underline]{title}[/]"),
            content);
        return rows;
    }

    private static void AddRow(Table table, string label, string? value)
        => table.AddRow(Markup.Escape(label), string.IsNullOrWhiteSpace(value) ? "[grey]—[/]" : Markup.Escape(value));

    private static string FirstLine(string text) => text.Split('\n')[0].Trim();
}
