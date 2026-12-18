using System.Reflection;

namespace SolSync.Web;

/// <summary>
/// 静态资源加载器：磁盘 public/ 优先（方便开发调试），嵌入资源兜底（单文件 exe 分发不丢页面）。
/// </summary>
public static class WebAssets
{
    private static readonly Assembly Self = typeof(WebAssets).Assembly;

    private static readonly Dictionary<string, string> ContentTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".html"] = "text/html; charset=utf-8",
        [".css"] = "text/css; charset=utf-8",
        [".js"] = "text/javascript; charset=utf-8",
        [".json"] = "application/json; charset=utf-8",
        [".svg"] = "image/svg+xml",
        [".png"] = "image/png",
        [".ico"] = "image/x-icon"
    };

    public static string ContentType(string path)
        => ContentTypes.TryGetValue(Path.GetExtension(path), out var type)
            ? type
            : "application/octet-stream";

    public static string? DiskPublicRootOverride { get; set; }

    public static byte[]? Read(string relativePath)
    {
        if (string.IsNullOrEmpty(relativePath))
            relativePath = "index.html";

        if (relativePath.Contains('\\') || relativePath.Contains(':') || relativePath.Contains('\0'))
            return null;

        var normalized = relativePath.TrimStart('/');
        if (normalized.Length == 0)
            normalized = "index.html";

        if (Path.IsPathRooted(normalized))
            return null;

        if (normalized.Split('/').Any(seg => seg is ".." or "." or ""))
            return null;

        var publicRoot = Path.GetFullPath(DiskPublicRootOverride ?? Path.Combine(AppContext.BaseDirectory, "public"));
        var publicRootWithSep = publicRoot.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                                + Path.DirectorySeparatorChar;
        var diskPath = Path.GetFullPath(Path.Combine(publicRoot, normalized.Replace('/', Path.DirectorySeparatorChar)));

        if (!diskPath.StartsWith(publicRootWithSep, StringComparison.OrdinalIgnoreCase))
            return null;

        if (File.Exists(diskPath))
            return File.ReadAllBytes(diskPath);

        var resourceName = "SolSync.Web.public." + normalized.Replace('/', '.');
        using var stream = Self.GetManifestResourceStream(resourceName);
        if (stream is null)
            return null;

        using var buffer = new MemoryStream();
        stream.CopyTo(buffer);
        return buffer.ToArray();
    }
}
