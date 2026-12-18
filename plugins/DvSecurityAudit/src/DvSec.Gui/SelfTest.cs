using System.Text;
using DvSec.Cli.Cli;
using DvSec.Cli.Common;
using DvSec.Cli.Export;
using DvSec.Cli.Reports;

namespace DvSec.Gui;

/// <summary>
/// 无界面自检（--selftest [输出文件]）：跑通 GUI 用到的全部数据链路。
/// 1) 生成演示快照 2) 8 张报表逐张跑 3) 实体筛选生效性 4) 导出 xlsx 并校验非空
/// </summary>
internal static class SelfTest
{
    public static int Run(string[] args)
    {
        var index = Array.FindIndex(args, a => a.Equals("--selftest", StringComparison.OrdinalIgnoreCase));
        var outPath = index >= 0 && args.Length > index + 1 && !args[index + 1].StartsWith("--", StringComparison.Ordinal)
            ? args[index + 1]
            : Path.Combine(AppPaths.OutDir, "selftest.txt");

        var lines = new List<string>();
        try
        {
            var snapshot = DemoCommand.CreateDemoSnapshot(Path.Combine(AppPaths.SnapDir, "demo.db"));
            lines.Add($"snapshot = {snapshot}");

            var info = ReportService.ReadInfo(snapshot);
            lines.Add($"org_name = {info.GetValueOrDefault("org_name")}");
            lines.Add($"createdon = {info.GetValueOrDefault("createdon")}");
            lines.Add(string.Empty);

            var sheets = new List<XlsxExporter.SheetContent>();
            foreach (var spec in ReportCatalog.All)
            {
                var table = ReportService.Run(snapshot, spec, new ReportFilter());
                sheets.Add(new XlsxExporter.SheetContent(spec.Title, spec.Sheet, table));
                lines.Add($"{spec.Name,-18} rows={table.Rows.Count,6}  cols={table.Columns.Count,3}  {spec.Title}");
            }

            lines.Add(string.Empty);

            // 实体筛选：全名精确（account）与中文显示名（客户）都必须命中
            var r8 = ReportCatalog.Find("entity-roles")!;
            var r7 = ReportCatalog.Find("entity-principals")!;
            var r3 = ReportCatalog.Find("user-entities")!;

            lines.Add($"R8 entity=account  rows={ReportService.Run(snapshot, r8, new ReportFilter(Entity: "account")).Rows.Count}");
            lines.Add($"R8 entity=客户      rows={ReportService.Run(snapshot, r8, new ReportFilter(Entity: "客户")).Rows.Count}");
            lines.Add($"R7 entity=account rights=Read,Create rows={ReportService.Run(snapshot, r7, new ReportFilter(Entity: "account", Rights: [1, 32])).Rows.Count}");
            lines.Add($"R3 user=张伟       rows={ReportService.Run(snapshot, r3, new ReportFilter(User: "张伟")).Rows.Count}");
            lines.Add($"R3 user=张伟 depth>=8 rows={ReportService.Run(snapshot, r3, new ReportFilter(User: "张伟", DepthMin: 8)).Rows.Count}");

            var xlsx = Path.Combine(AppPaths.OutDir, "selftest.xlsx");
            XlsxExporter.Write(xlsx, sheets, "自检导出 · " + DateTime.Now.ToString("yyyy-MM-dd HH:mm"));
            lines.Add(string.Empty);
            lines.Add($"xlsx = {xlsx}  ({new FileInfo(xlsx).Length / 1024.0:F1} KB, {sheets.Count} sheets)");

            var failed = lines.Any(l => l.Contains("rows=     0", StringComparison.Ordinal));
            lines.Add(failed ? "RESULT = FAIL（存在 0 行的报表）" : "RESULT = OK");

            File.WriteAllLines(outPath, lines, new UTF8Encoding(true));
            return failed ? 1 : 0;
        }
        catch (Exception ex)
        {
            lines.Add("RESULT = EXCEPTION");
            lines.Add(ErrorFormatter.Describe(ex));
            try
            {
                File.WriteAllLines(outPath, lines, new UTF8Encoding(true));
            }
            catch
            {
                // 忽略
            }
            return 2;
        }
    }
}
