namespace DvSec.Gui;

/// <summary>
/// 所有路径都以 exe 所在目录为根 —— 双击运行时用户不需要关心"当前工作目录"。
/// </summary>
public static class AppPaths
{
    public static string BaseDir { get; } = AppContext.BaseDirectory;

    public static string SnapDir => Ensure(Path.Combine(BaseDir, "snap"));
    public static string OutDir => Ensure(Path.Combine(BaseDir, "out"));
    public static string LogDir => Ensure(Path.Combine(BaseDir, "logs"));

    public static string Ensure(string dir)
    {
        Directory.CreateDirectory(dir);
        return dir;
    }

    public static string DefaultXlsxName(string label)
        => Path.Combine(OutDir, $"dvsec_{label}_{DateTime.Now:yyyyMMdd_HHmm}.xlsx");
}
