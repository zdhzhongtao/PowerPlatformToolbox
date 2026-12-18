using System.Data;
using ClosedXML.Excel;

namespace DvSec.Cli.Export;

/// <summary>
/// XLSX 导出：一册多 Sheet（plan §7 输出形态）。
/// 每个 Sheet 顶部写死快照时间与筛选条件 —— 报表离库之后必须自带"这是哪天的数据"（plan 风险 #7）。
/// </summary>
public static class XlsxExporter
{
    public sealed record SheetContent(string Title, string SheetName, DataTable Table);

    /// <summary>表头固定在第 5 行；第 1–4 行是标题、快照信息和行数说明。</summary>
    private const int HeaderRow = 5;

    /// <summary>Excel 单 Sheet 上限 1,048,576 行，扣掉前 5 行说明+表头后能放的数据行。</summary>
    private const int MaxDataRowsPerSheet = 1_048_576 - HeaderRow;

    /// <summary>自动列宽只扫前这么多行：全列扫描在几十万行的表上纯属浪费。</summary>
    private const int WidthScanRows = 1000;

    /// <summary>这些列头承载权限深度，只有它们需要按值着色。</summary>
    private static readonly HashSet<string> DepthHeaders = new(StringComparer.Ordinal)
    {
        "读", "写", "创建", "删除", "追加", "追加到", "分派", "共享",
        "深度", "读权限", "创建权限"
    };

    /// <summary>depth 用色阶：组织红 / 上下级橙 / 部门黄 / 个人灰（plan §7）。</summary>
    private static readonly Dictionary<string, XLColor> DepthColors = new(StringComparer.Ordinal)
    {
        ["组织"] = XLColor.FromHtml("#C00000"),
        ["上下级"] = XLColor.FromHtml("#ED7D31"),
        ["部门"] = XLColor.FromHtml("#BF8F00"),
        ["个人"] = XLColor.Gray
    };

    /// <summary>一张报表在文件里的实际落点。超出行上限的报表会被切成多份，每份一个 Sheet。</summary>
    private sealed record SheetPart(
        string SheetName, string Title, DataTable Table,
        int RowOffset, int RowCount, int PartNo, int PartCount)
    {
        public int TotalRows => Table.Rows.Count;
    }

    /// <summary>导出结果：Worksheets 含「00_说明」页，DataSheets 是数据页数（超限报表会拆成多页）。</summary>
    public sealed record WriteResult(int Worksheets, int DataSheets, int Rows);

    public static WriteResult Write(string path, IReadOnlyList<SheetContent> sheets, string snapshotInfo)
    {
        var dir = Path.GetDirectoryName(Path.GetFullPath(path));
        if (!string.IsNullOrEmpty(dir))
            Directory.CreateDirectory(dir);

        var parts = Plan(sheets);

        using var workbook = new XLWorkbook();

        WriteIndexSheet(workbook, parts, snapshotInfo);

        foreach (var part in parts)
            WriteDataSheet(workbook, part, snapshotInfo);

        workbook.SaveAs(path);

        return new WriteResult(parts.Count + 1, parts.Count, parts.Sum(p => p.RowCount));
    }

    /// <summary>按 Excel 行上限把每张报表切成若干份；没超限的就是原样一份。</summary>
    private static List<SheetPart> Plan(IReadOnlyList<SheetContent> sheets)
    {
        var parts = new List<SheetPart>();
        foreach (var sheet in sheets)
        {
            var total = sheet.Table.Rows.Count;
            var partCount = Math.Max(1, (total + MaxDataRowsPerSheet - 1) / MaxDataRowsPerSheet);
            for (var p = 0; p < partCount; p++)
            {
                var offset = p * MaxDataRowsPerSheet;
                var count = Math.Min(MaxDataRowsPerSheet, total - offset);
                parts.Add(new SheetPart(sheet.SheetName, sheet.Title, sheet.Table, offset, count, p + 1, partCount));
            }
        }

        return parts;
    }

    // 第一页：目录 + 快照信息
    private static void WriteIndexSheet(XLWorkbook workbook, IReadOnlyList<SheetPart> parts, string snapshotInfo)
    {
        var index = workbook.Worksheets.Add("00_说明");
        index.Cell(1, 1).Value = "Dataverse 权限审计报表";
        index.Cell(1, 1).Style.Font.Bold = true;
        index.Cell(1, 1).Style.Font.FontSize = 16;
        index.Cell(3, 1).Value = "快照信息";
        index.Cell(3, 1).Style.Font.Bold = true;
        index.Cell(4, 1).Value = snapshotInfo;
        index.Cell(4, 1).Style.Alignment.WrapText = true;
        index.Range(4, 1, 4, 8).Merge();

        // 报表离库后最容易被追问的是「权限查全了吗」，所以把口径写死在首页
        index.Cell(5, 1).Value =
            "权限口径：实体权限共八项（读/写/创建/删除/追加/追加到/分派/共享）。R7 默认八项全量导出；" +
            "R3/R8 固定列出全部八列。若 R7 只勾选了部分权限，以「权限」列的实际取值为准。";
        index.Cell(5, 1).Style.Font.FontColor = XLColor.FromHtml("#595959");

        index.Cell(6, 1).Value = "权限深度含义";
        index.Cell(6, 1).Style.Font.Bold = true;
        var depthLegend = new (string Term, string Meaning)[]
        {
            ("个人", "只能访问自己拥有（own）的记录"),
            ("部门", "本业务部门内，不含下级部门"),
            ("上下级", "本业务部门 + 所有下级部门"),
            ("组织", "全组织，最高风险")
        };
        var row = 7;
        foreach (var (term, meaning) in depthLegend)
        {
            index.Cell(row, 1).Value = term;
            index.Cell(row, 2).Value = meaning;
            row++;
        }

        index.Cell(row + 1, 1).Value = "表清单";
        index.Cell(row + 1, 1).Style.Font.Bold = true;
        row += 2;

        // 目录按实际 Sheet 列：超限的报表会占多行，标注"第几份"，读者才知道数据没漏
        var line = 0;
        foreach (var part in parts)
        {
            var label = part.PartCount > 1
                ? $"{part.Title}（第 {part.PartNo}/{part.PartCount} 份）"
                : part.Title;
            index.Cell(row + line, 1).Value = label;
            index.Cell(row + line, 2).Value = part.RowCount;
            line++;
        }

        var split = parts.Where(p => p.PartCount > 1).Select(p => p.Title).Distinct().ToList();
        if (split.Count > 0)
        {
            index.Cell(row + line + 1, 1).Value =
                $"Excel 单表最多 {MaxDataRowsPerSheet} 行数据（前 5 行被标题与表头占用），" +
                $"{string.Join("、", split)} 超限，已拆成多份，数据完整未截断。";
        }

        index.Columns().AdjustToContents(1, row + line + 2, 10, 60);
    }

    private static void WriteDataSheet(XLWorkbook workbook, SheetPart part, string snapshotInfo)
    {
        var worksheet = workbook.Worksheets.Add(SafeSheetName(part.SheetName, part.PartNo));

        worksheet.Cell(1, 1).Value = part.Title;
        worksheet.Cell(1, 1).Style.Font.Bold = true;
        worksheet.Cell(1, 1).Style.Font.FontSize = 13;
        worksheet.Cell(2, 1).Value = snapshotInfo;
        worksheet.Cell(2, 1).Style.Font.FontColor = XLColor.Gray;
        worksheet.Cell(3, 1).Value = part.PartCount > 1
            ? $"共 {part.RowCount} 行（全表 {part.TotalRows} 行，第 {part.RowOffset + 1}–{part.RowOffset + part.RowCount} 行）· 本页表头已开启筛选"
            : $"共 {part.RowCount} 行 · 表头已开启筛选，可直接透视";

        var columnCount = Math.Max(part.Table.Columns.Count, 1);

        for (var c = 0; c < part.Table.Columns.Count; c++)
        {
            var cell = worksheet.Cell(HeaderRow, c + 1);
            cell.Value = part.Table.Columns[c].ColumnName;
            cell.Style.Font.Bold = true;
            cell.Style.Fill.BackgroundColor = XLColor.FromHtml("#1F3864");
            cell.Style.Font.FontColor = XLColor.White;
            cell.Style.Alignment.Horizontal = XLAlignmentHorizontalValues.Center;
        }

        if (part.RowCount > 0)
        {
            // 一次性批量写入：逐格赋值在几十万行上是主要开销，InsertData 走的是内部快速路径
            worksheet.Cell(HeaderRow + 1, 1).InsertData(Slice(part.Table, part.RowOffset, part.RowCount));

            ColorDepthColumns(worksheet, part);

            var header = worksheet.Range(HeaderRow, 1, HeaderRow, columnCount);
            header.SetAutoFilter();
            worksheet.SheetView.FreezeRows(HeaderRow);
        }

        // 只扫前 1000 行算宽度：数据有几万行时全列扫描没有意义，还会拖慢导出
        worksheet.Columns().AdjustToContents(1, Math.Min(HeaderRow + part.RowCount, WidthScanRows), 8, 55);
    }

    /// <summary>惰性切片：不复制数据块，避免把百万行再复制一遍占掉一倍内存。</summary>
    private static IEnumerable<object?[]> Slice(DataTable table, int offset, int count)
    {
        for (var i = 0; i < count; i++)
            yield return table.Rows[offset + i].ItemArray;
    }

    /// <summary>
    /// 只遍历深度列着色。原来对每个单元格都做一次 ToString + switch，
    /// 而 9 列里只有 4 列是深度列 —— 剩下 5 列的白跑占了着色的大部分开销。
    /// 样式走「首次就地设色、之后整style 复用」：逐格改 Font.FontColor 每次都要重算样式键，
    /// 实测比整体赋样式慢一个数量级（60 万格 3.1s vs 0.1s）。
    /// </summary>
    private static void ColorDepthColumns(IXLWorksheet worksheet, SheetPart part)
    {
        var depthColumns = new List<int>();
        for (var c = 0; c < part.Table.Columns.Count; c++)
        {
            if (DepthHeaders.Contains(part.Table.Columns[c].ColumnName))
                depthColumns.Add(c);
        }

        if (depthColumns.Count == 0)
            return;

        var templates = new Dictionary<string, IXLStyle>(StringComparer.Ordinal);
        for (var i = 0; i < part.RowCount; i++)
        {
            var dataRow = part.Table.Rows[part.RowOffset + i];
            var sheetRow = HeaderRow + 1 + i;
            foreach (var c in depthColumns)
            {
                if (dataRow[c] is not string text)
                    continue;
                if (!DepthColors.TryGetValue(text, out var color))
                    continue;

                var cell = worksheet.Cell(sheetRow, c + 1);
                if (templates.TryGetValue(text, out var template))
                {
                    cell.Style = template;
                }
                else
                {
                    cell.Style.Font.FontColor = color;
                    templates[text] = cell.Style;
                }
            }
        }
    }

    private static string SafeSheetName(string name, int partNo)
    {
        var invalid = new[] { '[', ']', ':', '*', '?', '/', '\\' };
        var safe = new string(name.Where(ch => !invalid.Contains(ch)).ToArray());
        if (safe.Length == 0)
            safe = "Sheet";

        // 后缀要在截断之前留位置，否则 "_2" 会被 31 字符上限吃掉，多份重名会冲突
        var suffix = partNo > 1 ? $"_{partNo}" : string.Empty;
        var max = 31 - suffix.Length;
        if (safe.Length > max)
            safe = safe[..max];

        return safe + suffix;
    }
}
