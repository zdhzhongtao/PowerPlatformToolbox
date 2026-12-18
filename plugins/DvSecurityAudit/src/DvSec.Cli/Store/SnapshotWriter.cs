using Microsoft.Data.Sqlite;

namespace DvSec.Cli.Store;

/// <summary>
/// 快照库写入器。只用 Microsoft.Data.Sqlite + 手写 SQL（plan §4：不上 EF）。
/// 写入一律走事务 + 复用参数命令，避免几十万行 roleprivileges 时每条一次 prepare。
/// </summary>
public sealed class SnapshotWriter : IDisposable
{
    private readonly SqliteConnection _connection;

    private SnapshotWriter(SqliteConnection connection) => _connection = connection;

    public string Path { get; private init; } = string.Empty;

    public static SnapshotWriter Create(string path)
    {
        var dir = System.IO.Path.GetDirectoryName(System.IO.Path.GetFullPath(path));
        if (!string.IsNullOrEmpty(dir))
            Directory.CreateDirectory(dir);

        var connectionString = new SqliteConnectionStringBuilder
        {
            DataSource = path,
            Mode = SqliteOpenMode.ReadWriteCreate,
            Cache = SqliteCacheMode.Private
        }.ToString();

        var connection = new SqliteConnection(connectionString);
        try
        {
            connection.Open();

            // 快照是一次性写入，性能优先
            Execute(connection, "PRAGMA journal_mode=WAL;");
            Execute(connection, "PRAGMA synchronous=OFF;");
            Execute(connection, "PRAGMA temp_store=MEMORY;");

            foreach (var ddl in SqliteSchema.Statements)
                Execute(connection, ddl);

            SetInfo(connection, "schema_version", SqliteSchema.SchemaVersion);
            SetInfo(connection, "createdon", DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"));

            return new SnapshotWriter(connection) { Path = System.IO.Path.GetFullPath(path) };
        }
        catch
        {
            connection.Dispose();
            SqliteConnection.ClearAllPools();
            throw;
        }
    }

    /// <summary>
    /// 只读打开快照。默认不进连接池：池化会让连接 Dispose 后仍占着 .db 句柄，
    /// 导致"生成演示数据 / 删除快照"报 being used by another process。
    /// 快照查询是短操作，省下的那点打开开销远不值这个代价。
    /// </summary>
    public static SqliteConnection OpenReadOnly(string path, bool pooling = false)
    {
        if (!File.Exists(path))
            throw new FileNotFoundException($"快照文件不存在：{path}", path);

        var connection = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = path,
            Mode = SqliteOpenMode.ReadOnly,
            Cache = SqliteCacheMode.Shared,
            // 池化会让连接 Dispose 后仍占着文件句柄，导致文件删不掉；
            // 只读元信息这类短操作要显式关池化。
            Pooling = pooling
        }.ToString());
        connection.Open();
        try
        {
            // 强制连接级只读，即使有潜在 ATTACH 或多语句也无法写入
            Execute(connection, "PRAGMA query_only = ON;");
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    public void SetInfo(string key, string value) => SetInfo(_connection, key, value);

    public void InsertMany(string table, IReadOnlyList<string> columns, IEnumerable<object?[]> rows)
    {
        var sql = $"INSERT OR REPLACE INTO {table} ({string.Join(", ", columns)}) VALUES ({string.Join(", ", columns.Select((_, i) => "$p" + i))})";

        using var transaction = _connection.BeginTransaction();
        using var command = _connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = sql;

        var parameters = new SqliteParameter[columns.Count];
        for (var i = 0; i < columns.Count; i++)
            parameters[i] = command.Parameters.AddWithValue("$p" + i, DBNull.Value);

        foreach (var row in rows)
        {
            for (var i = 0; i < columns.Count; i++)
                parameters[i].Value = row[i] ?? DBNull.Value;
            command.ExecuteNonQuery();
        }

        transaction.Commit();
    }

    public long Count(string table)
    {
        using var command = _connection.CreateCommand();
        command.CommandText = $"SELECT COUNT(*) FROM {table}";
        return Convert.ToInt64(command.ExecuteScalar());
    }

    public void Execute(string sql) => Execute(_connection, sql);

    public void Execute(string sql, params (string Name, object? Value)[] args)
    {
        using var command = _connection.CreateCommand();
        command.CommandText = sql;
        foreach (var (name, value) in args)
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        command.ExecuteNonQuery();
    }

    public List<T> Query<T>(string sql, Func<SqliteDataReader, T> map, params (string Name, object? Value)[] args)
    {
        using var command = _connection.CreateCommand();
        command.CommandText = sql;
        foreach (var (name, value) in args)
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);

        var rows = new List<T>();
        using var reader = command.ExecuteReader();
        while (reader.Read())
            rows.Add(map(reader));
        return rows;
    }

    public void Dispose()
    {
        // 快照写完后必须把 WAL 刷回主库并切回 DELETE 日志模式，
        // 否则 snap 目录每份快照都会留一对 -shm/-wal 伴生文件。
        try
        {
            Execute(_connection, "PRAGMA wal_checkpoint(TRUNCATE);");
            Execute(_connection, "PRAGMA journal_mode=DELETE;");
        }
        catch (SqliteException)
        {
            // 关闭阶段失败不影响已写入的数据，交给清理入口兜底
        }

        _connection.Dispose();
        SqliteConnection.ClearAllPools();
    }

    private static void Execute(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        command.ExecuteNonQuery();
    }

    private static void SetInfo(SqliteConnection connection, string key, string value)
    {
        using var command = connection.CreateCommand();
        command.CommandText = "INSERT OR REPLACE INTO snap_info(key, value) VALUES($k, $v)";
        command.Parameters.AddWithValue("$k", key);
        command.Parameters.AddWithValue("$v", value);
        command.ExecuteNonQuery();
    }
}
