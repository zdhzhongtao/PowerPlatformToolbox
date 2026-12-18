using System.CommandLine;
using DvSec.Cli.Common;
using DvSec.Cli.Export;
using DvSec.Cli.Reports;
using Spectre.Console;

namespace DvSec.Cli.Cli;

public static class SqlCommand
{
    private static readonly Argument<string> QueryArgument = new("query") { Description = "SQL（SELECT / WITH 开头）" };
    private static readonly Option<string?> SnapshotOption = new("--snapshot", "-s") { Description = "快照库路径" };
    private static readonly Option<string> FormatOption = new("--format", "-f") { Description = "table | csv | xlsx", DefaultValueFactory = _ => "table" };
    private static readonly Option<string?> OutOption = new("--out", "-o") { Description = "导出路径" };

    public static Command Build()
    {
        var command = new Command("sql", "在快照库上跑任意 SQL（只允许读）");
        command.Add(QueryArgument);
        command.Add(SnapshotOption);
        command.Add(FormatOption);
        command.Add(OutOption);
        command.SetAction((parseResult, _) => Task.FromResult(Run(parseResult)));

        int Run(ParseResult parseResult)
        {
            try
            {
                var sql = parseResult.GetValue(QueryArgument)!;
                ReadOnlySqlGuard.Validate(sql);

                var format = (parseResult.GetValue(FormatOption) ?? "table").Trim().ToLowerInvariant();
                if (format is not ("table" or "csv" or "xlsx"))
                    throw new UsageException($"不支持的输出格式 '{format}'。可选：table | csv | xlsx");

                var snapshot = SnapshotResolver.Resolve(parseResult.GetValue(SnapshotOption));
                var table = ReportService.RunRaw(snapshot, sql);

                switch (format)
                {
                    case "csv":
                        var csvPath = parseResult.GetValue(OutOption) ?? Path.Combine("out", $"query_{DateTime.Now:yyyyMMdd_HHmmss}.csv");
                        CsvExporter.Write(csvPath, table);
                        AnsiConsole.MarkupLine($"[green]已导出[/] {Markup.Escape(Path.GetFullPath(csvPath))} [grey]({table.Rows.Count} 行)[/]");
                        break;
                    case "xlsx":
                        var xlsxPath = parseResult.GetValue(OutOption) ?? Path.Combine("out", $"query_{DateTime.Now:yyyyMMdd_HHmmss}.xlsx");
                        XlsxExporter.Write(xlsxPath, [new XlsxExporter.SheetContent("query", "query", table)], $"快照 {Path.GetFileName(snapshot)}");
                        AnsiConsole.MarkupLine($"[green]已导出[/] {Markup.Escape(Path.GetFullPath(xlsxPath))} [grey]({table.Rows.Count} 行)[/]");
                        break;
                    default:
                        ConsoleTableRenderer.Render("SQL 结果", table);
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
                AnsiConsole.WriteLine(ErrorFormatter.Describe(ex));
                return 4;
            }
        }

        return command;
    }

    private static bool LooksReadOnly(string sql) => ReadOnlySqlGuard.IsReadOnly(sql);
}

public static class SnapshotResolver
{
    public static string Resolve(string? explicitPath)
    {
        if (!string.IsNullOrWhiteSpace(explicitPath))
        {
            if (!File.Exists(explicitPath))
                throw new UsageException($"快照文件不存在：{explicitPath}");
            return explicitPath;
        }

        var latest = new DirectoryInfo("snap").Exists
            ? new DirectoryInfo("snap").GetFiles("*.db").OrderByDescending(f => f.LastWriteTimeUtc).FirstOrDefault()
            : null;

        return latest?.FullName
               ?? throw new UsageException("没有找到快照。先跑 dvsec snapshot，或用 --snapshot 指定。");
    }
}
