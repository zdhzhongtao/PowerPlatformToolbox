namespace SolSync.Web;

/// <summary>
/// 本地目录统一以 exe 所在目录（或 --data-dir 指定目录）为根，不受当前工作目录影响。
/// </summary>
public static class AppPaths
{
    private static string _baseDir = AppContext.BaseDirectory;

    public static string BaseDir => _baseDir;

    public static string CacheDir => Ensure(Path.Combine(_baseDir, ".cache"));
    public static string LogDir => Ensure(Path.Combine(_baseDir, "logs"));

    public static string HistoryFilePath => Path.Combine(CacheDir, "history.json");
    public static string SyncAuditLogPath => Path.Combine(LogDir, "sync-audit.jsonl");

    public static void UseDataDir(string? dir)
    {
        if (string.IsNullOrWhiteSpace(dir))
            return;

        _baseDir = Path.GetFullPath(dir);
        Ensure(_baseDir);
        Ensure(CacheDir);
        Ensure(LogDir);
    }

    public static string Ensure(string dir)
    {
        Directory.CreateDirectory(dir);
        return dir;
    }
}
