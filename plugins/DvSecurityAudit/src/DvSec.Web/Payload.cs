using System.Data;
using System.Globalization;

namespace DvSec.Web;

/// <summary>DataTable → JSON 行列。所有日期按本地时间字符串给，避免前端时区解释差异。</summary>
public static class Payload
{
    /// <summary>一次响应最多回多少行；超过只回前面这些，导出仍然是全量。</summary>
    public const int MaxRows = 20000;

    public static object FromTable(DataTable table, long elapsedMs, int maxRows = MaxRows)
    {
        var columns = table.Columns.Cast<DataColumn>().Select(c => c.ColumnName).ToArray();
        var total = table.Rows.Count;
        var count = Math.Min(total, maxRows);

        var rows = new List<object?[]>(count);
        for (var i = 0; i < count; i++)
        {
            var source = table.Rows[i];
            var row = new object?[columns.Length];
            for (var c = 0; c < columns.Length; c++)
                row[c] = Value(source[c]);
            rows.Add(row);
        }

        return new
        {
            columns,
            rows,
            total,
            returned = count,
            truncated = total > count,
            elapsedMs
        };
    }

    public static object? Value(object? value) => value switch
    {
        null or DBNull => null,
        DateTime dt => dt.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture),
        DateTimeOffset dto => dto.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture),
        bool b => b,
        byte[] bytes => $"(binary {bytes.Length} bytes)",
        IFormattable f => f.ToString(null, CultureInfo.InvariantCulture),
        _ => value.ToString()
    };
}
