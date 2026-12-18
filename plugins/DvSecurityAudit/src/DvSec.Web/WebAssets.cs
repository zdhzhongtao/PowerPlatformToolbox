using System.Reflection;

namespace DvSec.Web;

/// <summary>
/// 静态页解析：先找 exe 同级的 public/ 目录（改样式不用重编译），找不到再回退到嵌入资源
/// （单文件发布时页面不会丢）。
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
        [".ico"] = "image/x-icon",
        [".woff2"] = "font/woff2"
    };

    public static string ContentType(string path)
        => ContentTypes.TryGetValue(Path.GetExtension(path), out var type)
            ? type
            : "application/octet-stream";

    public static string? DiskPublicRootOverride { get; set; }

    /// <summary>读取文件内容；不存在或越界返回 null。</summary>
    public static byte[]? Read(string relativePath)
    {
        if (string.IsNullOrEmpty(relativePath))
            relativePath = "index.html";

        // 拒绝反斜杠、盘符/ADS 冒号、空字符，杜绝 Windows 下的本地任意文件读取
        if (relativePath.Contains('\\') || relativePath.Contains(':') || relativePath.Contains('\0'))
            return null;

        var normalized = relativePath.TrimStart('/');
        if (normalized.Length == 0)
            normalized = "index.html";

        if (Path.IsPathRooted(normalized))
            return null;

        // 阻断 ../ 与空路径段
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

        var resourceName = "DvSec.Web.public." + normalized.Replace('/', '.');
        using var stream = Self.GetManifestResourceStream(resourceName);
        if (stream is null)
            return null;

        using var buffer = new MemoryStream();
        stream.CopyTo(buffer);
        return buffer.ToArray();
    }
}
