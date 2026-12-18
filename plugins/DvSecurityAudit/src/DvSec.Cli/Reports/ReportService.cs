using System.Data;
using Microsoft.Data.Sqlite;
using DvSec.Cli.Store;

namespace DvSec.Cli.Reports;

/// <summary>在快照库上跑报表 SQL，返回带中文列名的 DataTable（导出层和终端层共用）。</summary>
public static class ReportService
{
    public static DataTable Run(string snapshotPath, ReportSpec spec, ReportFilter filter)
    {
        var query = spec.Build(filter);

        using var connection = SnapshotWriter.OpenReadOnly(snapshotPath);
        using var command = connection.CreateCommand();
        command.CommandText = query.Sql;

        // 只绑定 SQL 里真正出现的参数：各报表用到的筛选列不一样，多余参数不绑
        foreach (var (name, value) in query.Args)
        {
            if (query.Sql.Contains(name, StringComparison.Ordinal))
                command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        }

        using var reader = command.ExecuteReader();
        var table = ReadAll(reader, spec.Sheet);

        ApplyHeaders(table, spec.Headers);
        return table;
    }

    /// <summary>ad-hoc SQL（dvsec sql）。返回原始列名。</summary>
    public static DataTable RunRaw(string snapshotPath, string sql)
    {
        using var connection = SnapshotWriter.OpenReadOnly(snapshotPath);
        using var command = connection.CreateCommand();
        command.CommandText = sql;

        using var reader = command.ExecuteReader();
        return ReadAll(reader, "query");
    }

    /// <summary>
    /// 手工构建 DataTable，**不用 DataTable.Load**。两个坑都在 provider 的 schema 推断上：
    /// 1) SQLite 把 systemuserid 之类的主键列报成 IsKey，重复值被静默合并（20 行变 5 行）；
    /// 2) 某列首行是 NULL 时 GetFieldType 返回 byte[]，后面的整数值被转成 8 字节二进制。
    /// 权限报表里同一用户/角色本来就会重复很多行，且大量列天然为 NULL，所以统一用 object 列原样存放。
    /// </summary>
    private static DataTable ReadAll(Microsoft.Data.Sqlite.SqliteDataReader reader, string tableName)
    {
        var table = new DataTable(tableName) { Locale = System.Globalization.CultureInfo.CurrentCulture };

        for (var i = 0; i < reader.FieldCount; i++)
        {
            var columnName = reader.GetName(i);
            var unique = columnName;
            var suffix = 2;
            while (table.Columns.Contains(unique))
                unique = $"{columnName}_{suffix++}";

            table.Columns.Add(unique, typeof(object));
        }

        var values = new object[reader.FieldCount];
        while (reader.Read())
        {
            reader.GetValues(values);
            table.Rows.Add(values);
        }

        return table;
    }

    public static Dictionary<string, string> ReadInfo(string snapshotPath)
    {
        // pooling:false —— 读完立刻真正关闭，否则连接池会一直占着 .db 句柄，删快照会失败
        using var connection = SnapshotWriter.OpenReadOnly(snapshotPath, pooling: false);
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT key, value FROM snap_info";

        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        using var reader = command.ExecuteReader();
        while (reader.Read())
            result[reader.GetString(0)] = reader.IsDBNull(1) ? string.Empty : reader.GetString(1);
        return result;
    }

    private static void ApplyHeaders(DataTable table, string[] headers)
    {
        if (table.Columns.Count != headers.Length)
            return;

        for (var i = 0; i < headers.Length; i++)
        {
            var name = headers[i];
            var suffix = 2;
            while (table.Columns.Contains(name))
                name = $"{headers[i]}_{suffix++}";
            table.Columns[i].ColumnName = name;
        }
    }
}
