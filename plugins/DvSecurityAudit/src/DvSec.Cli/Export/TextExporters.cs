using System.Data;
using System.Globalization;
using System.Text;
using CsvHelper;
using Spectre.Console;
using Rule = Spectre.Console.Rule;

namespace DvSec.Cli.Export;

/// <summary>
/// CSV 导出。UTF-8 **带 BOM** —— 不带的话中文 Excel 双击打开是乱码（plan §7 特意强调过）。
/// </summary>
public static class CsvExporter
{
    public static void Write(string path, DataTable table)
    {
        var dir = Path.GetDirectoryName(Path.GetFullPath(path));
        if (!string.IsNullOrEmpty(dir))
            Directory.CreateDirectory(dir);

        using var stream = new FileStream(path, FileMode.Create, FileAccess.Write);
        using var writer = new StreamWriter(stream, new UTF8Encoding(encoderShouldEmitUTF8Identifier: true));
        using var csv = new CsvWriter(writer, CultureInfo.InvariantCulture);

        foreach (DataColumn column in table.Columns)
            WriteSafeField(csv, column.ColumnName);
        csv.NextRecord();

        foreach (DataRow row in table.Rows)
        {
            foreach (var value in row.ItemArray)
                WriteSafeField(csv, value is null or DBNull ? string.Empty : value.ToString());
            csv.NextRecord();
        }
    }

    /// <summary>中和 CSV 公式注入：以 = + - @（或制表符/回车）开头的单元格加前导单引号并强制加引号。</summary>
    private static void WriteSafeField(CsvWriter csv, string? text)
    {
        if (string.IsNullOrEmpty(text))
        {
            csv.WriteField(string.Empty);
            return;
        }

        var first = text[0];
        if (first is '=' or '+' or '-' or '@' or '\t' or '\r')
        {
            csv.WriteField("'" + text, shouldQuote: true);
            return;
        }

        csv.WriteField(text);
    }
}

/// <summary>终端预览：超过 50 行截断并提示改用 --out 导出（plan §7）。</summary>
public static class ConsoleTableRenderer
{
    private const int MaxRows = 50;

    public static void Render(string title, DataTable table, int? limit = null)
    {
        var max = limit ?? MaxRows;

        AnsiConsole.WriteLine();
        AnsiConsole.Write(new Rule($"[bold]{Markup.Escape(title)}[/]").LeftJustified());

        if (table.Rows.Count == 0)
        {
            AnsiConsole.MarkupLine("[grey]（没有匹配的数据）[/]");
            return;
        }

        // 终端宽度有限：列多的时候只预览前 6 列，全量数据走 --format csv|xlsx
        const int previewColumns = 6;
        var columnCount = Math.Min(table.Columns.Count, previewColumns);

        var spectreTable = new Table()
            .Border(TableBorder.Square)
            .BorderColor(Color.Grey)
            .Expand();

        for (var c = 0; c < columnCount; c++)
            spectreTable.AddColumn(new TableColumn(Markup.Escape(table.Columns[c].ColumnName)));

        foreach (var row in table.Rows.Cast<DataRow>().Take(max))
        {
            var cells = new string[columnCount];
            for (var c = 0; c < columnCount; c++)
            {
                var value = row[c];
                cells[c] = Markup.Escape(value is null or DBNull ? string.Empty : value.ToString() ?? string.Empty);
            }
            spectreTable.AddRow(cells);
        }

        AnsiConsole.Write(spectreTable);

        var notes = new List<string> { $"共 {table.Rows.Count} 行" };
        if (table.Rows.Count > max)
            notes.Add($"只显示前 {max} 行");
        if (table.Columns.Count > columnCount)
            notes.Add($"{table.Columns.Count} 列里只显示前 {columnCount} 列");

        AnsiConsole.MarkupLine($"[grey]{string.Join(" · ", notes)}。全量用 --format xlsx|csv 导出。[/]");
    }
}
