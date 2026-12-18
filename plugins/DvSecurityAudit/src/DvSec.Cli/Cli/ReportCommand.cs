using System.CommandLine;
using System.Data;
using System.Globalization;
using DvSec.Cli.Common;
using DvSec.Cli.Export;
using DvSec.Cli.Reports;
using Spectre.Console;
using Rule = Spectre.Console.Rule;

namespace DvSec.Cli.Cli;

public static class ReportCommand
{
    private static readonly Argument<string> NameArgument = new("name")
    {
        Description = "报表名：team-entities | user-roles | user-entities | role-entities | role-users | role-teams | entity-principals | entity-roles | all"
    };

    private static readonly Option<string?> SnapshotOption = new("--snapshot", "-s") { Description = "快照库路径（默认取 ./snap 下最新的 .db）" };
    private static readonly Option<string?> UserOption = new("--user", "-u") { Description = "用户：fullname 或 domainname 模糊匹配" };
    private static readonly Option<string?> RoleOption = new("--role", "-r") { Description = "角色名模糊匹配" };
    private static readonly Option<string?> TeamOption = new("--team", "-t") { Description = "团队名模糊匹配" };
    private static readonly Option<string?> EntityOption = new("--entity", "-e") { Description = "实体逻辑名或显示名" };
    private static readonly Option<string?> BuOption = new("--bu") { Description = "业务部门名模糊匹配" };
    private static readonly Option<string?> RightsOption = new("--rights") { Description = "R7 用：Read,Write,Create,Delete,Append,AppendTo,Assign,Share（默认全部八项）", DefaultValueFactory = _ => "Read,Write,Create,Delete,Append,AppendTo,Assign,Share" };
    private static readonly Option<int> DepthMinOption = new("--depth-min") { Description = "只看 depth ≥ 该值（1个人 2部门 4上下级 8组织）", DefaultValueFactory = _ => 0 };
    private static readonly Option<bool> ExcludeDefaultTeamOption = new("--exclude-default-team") { Description = "过滤 BU 默认团队" };
    private static readonly Option<string> FormatOption = new("--format", "-f") { Description = "table | csv | xlsx", DefaultValueFactory = _ => "table" };
    private static readonly Option<string?> OutOption = new("--out", "-o") { Description = "导出路径（xlsx 为文件，csv 为目录）" };

    public static Command Build()
    {
        var command = new Command("report", "跑报表：终端预览 / CSV / XLSX 多 Sheet");
        command.Add(NameArgument);
        foreach (var option in new Option[]
                 {
                     SnapshotOption, UserOption, RoleOption, TeamOption, EntityOption, BuOption,
                     RightsOption, DepthMinOption, ExcludeDefaultTeamOption, FormatOption, OutOption
                 })
        {
            command.Add(option);
        }

        command.SetAction(HandleAsync);
        return command;
    }

    private static async Task<int> HandleAsync(ParseResult parseResult, CancellationToken ct)
    {
        try
        {
            var name = parseResult.GetValue(NameArgument)!;
            var snapshot = SnapshotResolver.Resolve(parseResult.GetValue(SnapshotOption));
            var format = (parseResult.GetValue(FormatOption) ?? "table").Trim().ToLowerInvariant();
            if (format is not ("table" or "csv" or "xlsx"))
                throw new UsageException($"不支持的输出格式 '{format}'。可选：table | csv | xlsx");

            var filter = new ReportFilter(
                User: parseResult.GetValue(UserOption),
                Role: parseResult.GetValue(RoleOption),
                Team: parseResult.GetValue(TeamOption),
                Entity: parseResult.GetValue(EntityOption),
                BusinessUnit: parseResult.GetValue(BuOption),
                Rights: ParseRights(parseResult.GetValue(RightsOption)),
                DepthMin: parseResult.GetValue(DepthMinOption),
                ExcludeDefaultTeam: parseResult.GetValue(ExcludeDefaultTeamOption));

            var info = ReportService.ReadInfo(snapshot);
            var snapshotLabel = BuildSnapshotLabel(snapshot, info);

            AnsiConsole.MarkupLine("[grey]" + Markup.Escape(snapshotLabel) + "[/]");

            if (string.Equals(name, "all", StringComparison.OrdinalIgnoreCase))
                return await Task.FromResult(RunAll(snapshot, filter, format, parseResult.GetValue(OutOption), snapshotLabel));

            var spec = ReportCatalog.Find(name)
                       ?? throw new UsageException($"没有名为 '{name}' 的报表。可选：{string.Join(" | ", ReportCatalog.All.Select(r => r.Name))} | all");

            var table = ReportService.Run(snapshot, spec, filter);

            switch (format)
            {
                case "xlsx":
                {
                    var path = ResolveOutFile(parseResult.GetValue(OutOption), DefaultXlsxName(spec.Name));
                    XlsxExporter.Write(path, [new XlsxExporter.SheetContent(spec.Title, spec.Sheet, table)], snapshotLabel);
                    AnsiConsole.MarkupLine($"[green]已导出[/] {Markup.Escape(Path.GetFullPath(path))} [grey]({table.Rows.Count} 行)[/]");
                    break;
                }
                case "csv":
                {
                    var path = ResolveOutFile(parseResult.GetValue(OutOption), DefaultCsvName(spec.Name));
                    CsvExporter.Write(path, table);
                    AnsiConsole.MarkupLine($"[green]已导出[/] {Markup.Escape(Path.GetFullPath(path))} [grey]({table.Rows.Count} 行)[/]");
                    break;
                }
                default:
                    ConsoleTableRenderer.Render(spec.Title, table);
                    break;
            }

            return 0;
        }
        catch (UsageException ex)
        {
            AnsiConsole.MarkupLine("[red]参数错误：[/]" + Markup.Escape(ex.Message));
            return 2;
        }
        catch (Exception ex)
        {
            AnsiConsole.Write(new Rule("[bold red]报表失败[/]").LeftJustified().RuleStyle("red"));
            AnsiConsole.WriteLine(ErrorFormatter.Describe(ex));
            return 4;
        }
    }

    private static int RunAll(string snapshot, ReportFilter filter, string format, string? outPath, string snapshotLabel)
    {
        var results = new List<XlsxExporter.SheetContent>();
        foreach (var spec in ReportCatalog.All)
        {
            var table = ReportService.Run(snapshot, spec, filter);
            results.Add(new XlsxExporter.SheetContent(spec.Title, spec.Sheet, table));
            AnsiConsole.MarkupLine($"[grey]{spec.Title} — {table.Rows.Count} 行[/]");
        }

        if (format == "xlsx")
        {
            var path = ResolveOutFile(outPath, DefaultXlsxName("all"));
            var written = XlsxExporter.Write(path, results, snapshotLabel);
            AnsiConsole.MarkupLine(
                $"[green]已导出[/] {Markup.Escape(Path.GetFullPath(path))} " +
                $"[grey]({written.Worksheets} 个 Sheet / {written.Rows:N0} 行，每张已开筛选)[/]");
            return 0;
        }

        if (format == "table")
        {
            for (var i = 0; i < results.Count; i++)
                ConsoleTableRenderer.Render(results[i].Title, results[i].Table, limit: 10);

            AnsiConsole.MarkupLine("[grey]想拿全量数据：[/]" + Markup.Escape("dvsec report all --format xlsx --out ./out/dvsec.xlsx"));
            return 0;
        }

        var dir = outPath ?? Path.Combine("out", $"dvsec_{DateTime.Now:yyyyMMdd_HHmm}");
        Directory.CreateDirectory(dir);
        foreach (var (spec, content) in ReportCatalog.All.Zip(results))
            CsvExporter.Write(Path.Combine(dir, $"{spec.Name}.csv"), content.Table);

        AnsiConsole.MarkupLine($"[green]已导出[/] {Markup.Escape(Path.GetFullPath(dir))} [grey]({results.Count} 个 CSV)[/]");
        return 0;
    }

    private static int[]? ParseRights(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;

        var result = new List<int>();
        foreach (var token in value.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (int.TryParse(token, out var number))
            {
                result.Add(number);
                continue;
            }

            var matched = Enum.GetValues<AccessRight>()
                .Where(r => r != AccessRight.None)
                .FirstOrDefault(r => string.Equals(r.ToString(), token, StringComparison.OrdinalIgnoreCase));

            if (matched == AccessRight.None)
                throw new UsageException($"不认识的权限 '{token}'。可用：Read,Write,Create,Delete,Append,AppendTo,Assign,Share");

            result.Add((int)matched);
        }

        return result.ToArray();
    }

    private static string DefaultXlsxName(string name)
        => $"dvsec_{name}_{DateTime.Now:yyyyMMdd_HHmmss}.xlsx";

    private static string DefaultCsvName(string name)
        => $"dvsec_{name}_{DateTime.Now:yyyyMMdd_HHmmss}.csv";

    /// <summary>如果 --out 传入的是目录（或以路径分隔符结尾/无扩展名），自动在目录下生成文件名。</summary>
    private static string ResolveOutFile(string? outPath, string defaultFileName)
    {
        if (string.IsNullOrWhiteSpace(outPath))
            return Path.Combine("out", defaultFileName);

        var trimmed = outPath.Trim();
        var endsWithSep = trimmed.EndsWith(Path.DirectorySeparatorChar)
                          || trimmed.EndsWith(Path.AltDirectorySeparatorChar);
        if (endsWithSep || Directory.Exists(trimmed) || string.IsNullOrEmpty(Path.GetExtension(trimmed)))
            return Path.Combine(trimmed, defaultFileName);

        return trimmed;
    }

    private static string BuildSnapshotLabel(string snapshot, Dictionary<string, string> info)
    {
        var created = info.GetValueOrDefault("createdon", "?");
        var org = info.GetValueOrDefault("org_url", "?");
        var demo = info.ContainsKey("demo") ? "（演示数据，非真实环境）" : string.Empty;
        var scope = DescribeRoleScope(info);
        return $"快照 {Path.GetFileName(snapshot)} · 抽取于 {created} · {org}{demo}{scope} · 导出 {DateTime.Now.ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture)}";
    }

    /// <summary>
    /// 快照可能只抽了"已分配角色"的权限明细（默认），导出物里必须写清楚，
    /// 否则看报表的人会把"未分配角色没有权限"当成结论。
    /// </summary>
    public static string DescribeRoleScope(Dictionary<string, string> info)
    {
        if (info.GetValueOrDefault("roleprivilege_scope") != "assigned")
            return string.Empty;

        var covered = info.GetValueOrDefault("roleprivilege_roles_covered") ?? "?";
        var total = info.GetValueOrDefault("roleprivilege_roles_total") ?? "?";
        return $" · 角色权限只含已分配角色 {covered}/{total}";
    }
}
