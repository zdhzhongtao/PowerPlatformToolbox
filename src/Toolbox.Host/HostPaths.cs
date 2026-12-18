using System.Reflection;

namespace Toolbox.Host;

public static class HostPaths
{
    /// <summary>
    /// 定位外层工作台仓库根目录（包含 src/Toolbox.Host 与 plugins/）。
    /// </summary>
    public static string ResolveRepoRoot(string? explicitRoot = null)
    {
        if (!string.IsNullOrWhiteSpace(explicitRoot) && Directory.Exists(explicitRoot))
            return Path.GetFullPath(explicitRoot);

        var envRoot = Environment.GetEnvironmentVariable("TOOLBOX_REPO_ROOT");
        if (!string.IsNullOrWhiteSpace(envRoot) && Directory.Exists(envRoot))
            return Path.GetFullPath(envRoot);

        var candidates = new[]
        {
            Directory.GetCurrentDirectory(),
            AppContext.BaseDirectory,
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..")),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..")),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..")),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..")),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", ".."))
        };

        foreach (var dir in candidates.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            if (Directory.Exists(Path.Combine(dir, "plugins")) && Directory.Exists(Path.Combine(dir, "src", "Toolbox.Host")))
                return dir;
        }

        return Directory.GetCurrentDirectory();
    }

    public static string ResolvePluginsDir(string repoRoot)
    {
        var dir = Path.Combine(repoRoot, "plugins");
        Directory.CreateDirectory(dir);
        return dir;
    }

    public static string ResolveLogsDir(string repoRoot)
    {
        var dir = Path.Combine(repoRoot, "runtime", "logs");
        Directory.CreateDirectory(dir);
        return dir;
    }

    public static string ResolveAuthCacheDir(string repoRoot, bool portable)
    {
        var envDir = Environment.GetEnvironmentVariable("TOOLBOX_DATA_DIR");
        if (!string.IsNullOrWhiteSpace(envDir))
            return Path.GetFullPath(envDir);

        if (portable || Environment.GetEnvironmentVariable("TOOLBOX_PORTABLE") == "1")
        {
            var dir = Path.Combine(repoRoot, "runtime", "auth");
            Directory.CreateDirectory(dir);
            return dir;
        }

        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (!string.IsNullOrWhiteSpace(localAppData))
        {
            var dir = Path.Combine(localAppData, "PowerPlatformToolbox", "auth");
            Directory.CreateDirectory(dir);
            return dir;
        }

        var fallback = Path.Combine(repoRoot, "runtime", "auth");
        Directory.CreateDirectory(fallback);
        return fallback;
    }

    public static string? ResolveDiskPublicDir(string repoRoot)
    {
        var candidates = new[]
        {
            Path.Combine(repoRoot, "src", "Toolbox.Host", "public"),
            Path.Combine(AppContext.BaseDirectory, "public")
        };
        return candidates.FirstOrDefault(Directory.Exists);
    }

    public static (byte[] Content, string ContentType)? TryReadStaticAsset(string relativePath, string? diskPublicDir)
    {
        var normalized = relativePath.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
        if (string.IsNullOrWhiteSpace(normalized)) normalized = "index.html";
        if (normalized.Contains("..", StringComparison.Ordinal)) return null;

        var contentType = Path.GetExtension(normalized).ToLowerInvariant() switch
        {
            ".html" => "text/html; charset=utf-8",
            ".css" => "text/css; charset=utf-8",
            ".js" => "text/javascript; charset=utf-8",
            ".json" => "application/json; charset=utf-8",
            ".svg" => "image/svg+xml",
            ".png" => "image/png",
            ".ico" => "image/x-icon",
            _ => "application/octet-stream"
        };

        if (!string.IsNullOrWhiteSpace(diskPublicDir))
        {
            var full = Path.GetFullPath(Path.Combine(diskPublicDir, normalized));
            var baseFull = Path.GetFullPath(diskPublicDir);
            if (full.StartsWith(baseFull, StringComparison.OrdinalIgnoreCase) && File.Exists(full))
                return (File.ReadAllBytes(full), contentType);
        }

        var asm = Assembly.GetExecutingAssembly();
        var suffix = ".public." + relativePath.TrimStart('/').Replace('/', '.').Replace('\\', '.');
        var resName = asm.GetManifestResourceNames()
            .FirstOrDefault(n => n.EndsWith(suffix, StringComparison.OrdinalIgnoreCase));
        if (resName is not null)
        {
            using var stream = asm.GetManifestResourceStream(resName);
            if (stream is not null)
            {
                using var ms = new MemoryStream();
                stream.CopyTo(ms);
                return (ms.ToArray(), contentType);
            }
        }

        return null;
    }
}
