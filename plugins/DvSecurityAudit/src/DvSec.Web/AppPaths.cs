namespace DvSec.Web;

/// <summary>路径一律以 exe 所在目录为根：双击 / 命令行启动都不受当前工作目录影响。</summary>
public static class AppPaths
{
    private static string _baseDir = AppContext.BaseDirectory;

    public static string BaseDir => _baseDir;

    public static string SnapDir => Ensure(Path.Combine(_baseDir, "snap"));
    public static string OutDir => Ensure(Path.Combine(_baseDir, "out"));
    public static string LogDir => Ensure(Path.Combine(_baseDir, "logs"));

    /// <summary>--data-dir 可以让 snap/out/logs 落到别处（比如放到网盘或临时盘）。</summary>
    public static void UseDataDir(string? dir)
    {
        if (string.IsNullOrWhiteSpace(dir))
            return;

        _baseDir = Path.GetFullPath(dir);
        Ensure(_baseDir);
        Ensure(SnapDir);
        Ensure(OutDir);
        Ensure(LogDir);
    }

    public static string Ensure(string dir)
    {
        Directory.CreateDirectory(dir);
        return dir;
    }

    public static string NewOutFile(string prefix, string extension)
        => Path.Combine(OutDir, $"{prefix}_{DateTime.Now:yyyyMMdd_HHmmss}.{extension.TrimStart('.')}");

    /// <summary>只允许下载 out 目录内的文件，阻断 ../ 穿越。</summary>
    public static bool IsInsideOutDir(string fullPath)
    {
        var root = Path.GetFullPath(OutDir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var target = Path.GetFullPath(fullPath);
        return target.StartsWith(root, StringComparison.OrdinalIgnoreCase) && File.Exists(target);
    }
}
