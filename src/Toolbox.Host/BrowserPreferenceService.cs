using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace Toolbox.Host;

public sealed record BrowserProfileItem(
    string Browser,
    string BrowserLabel,
    string ProfileDir,
    string Name,
    string? Email,
    long? LastActiveAt,
    bool IsLastUsed);

public sealed record RememberedBrowserPreference(
    string Browser,
    string? ProfileDir,
    string? Name,
    string? Email,
    bool AppMode,
    string SavedAt);

public sealed record BrowserOpenResult(
    bool Ok,
    string Opened,
    string? Browser = null,
    string? ProfileDir = null,
    string? Name = null,
    string? Source = null,
    string? Error = null);

public sealed record BrowserStateSnapshot(
    bool Ok,
    string? EdgeExe,
    string? ChromeExe,
    IReadOnlyList<BrowserProfileItem> Profiles,
    RememberedBrowserPreference? Remembered,
    RememberedBrowserPreference? Resolved);

/// <summary>
/// 「用哪个浏览器 / Profile 打开工作台」的探测、记忆与启动服务。
/// 支持 Microsoft Edge 多 Profile、Google Chrome 多 Profile 与系统默认浏览器，
/// 记忆结果保存在 runtime/.browser-profile.json（并兼容读取旧版 launcher/.browser-profile.json）。
/// </summary>
public sealed class BrowserPreferenceService
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private readonly string _stateFilePath;
    private readonly string _legacyLauncherStatePath;

    public BrowserPreferenceService(string repoRoot)
    {
        var runtimeDir = Path.Combine(repoRoot, "runtime");
        Directory.CreateDirectory(runtimeDir);
        _stateFilePath = Path.Combine(runtimeDir, ".browser-profile.json");
        _legacyLauncherStatePath = Path.Combine(repoRoot, "launcher", ".browser-profile.json");
    }

    public string? FindEdgeExe()
    {
        var env = Environment.GetEnvironmentVariable("EDGE_EXE");
        if (!string.IsNullOrWhiteSpace(env) && File.Exists(env)) return env;
        return FindChromiumExe(
            Path.Combine("Microsoft", "Edge", "Application", "msedge.exe"));
    }

    public string? FindChromeExe()
    {
        var env = Environment.GetEnvironmentVariable("CHROME_EXE");
        if (!string.IsNullOrWhiteSpace(env) && File.Exists(env)) return env;
        return FindChromiumExe(
            Path.Combine("Google", "Chrome", "Application", "chrome.exe"));
    }

    private static string? FindChromiumExe(string relativeExePath)
    {
        var bases = new[]
        {
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
        }.Where(b => !string.IsNullOrWhiteSpace(b)).Distinct(StringComparer.OrdinalIgnoreCase);

        foreach (var b in bases)
        {
            var candidate = Path.Combine(b, relativeExePath);
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    private static string GetEdgeUserDataDir()
    {
        var env = Environment.GetEnvironmentVariable("EDGE_USER_DATA");
        if (!string.IsNullOrWhiteSpace(env)) return env;
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(localAppData, "Microsoft", "Edge", "User Data");
    }

    private static string GetChromeUserDataDir()
    {
        var env = Environment.GetEnvironmentVariable("CHROME_USER_DATA");
        if (!string.IsNullOrWhiteSpace(env)) return env;
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(localAppData, "Google", "Chrome", "User Data");
    }

    public IReadOnlyList<BrowserProfileItem> ListProfiles()
    {
        var list = new List<BrowserProfileItem>();
        if (FindEdgeExe() is not null)
        {
            list.AddRange(ReadChromiumProfiles("edge", "Edge", GetEdgeUserDataDir()));
        }
        if (FindChromeExe() is not null)
        {
            list.AddRange(ReadChromiumProfiles("chrome", "Chrome", GetChromeUserDataDir()));
        }
        return list
            .OrderBy(p => p.Browser == "edge" ? 0 : 1)
            .ThenByDescending(p => p.LastActiveAt ?? 0)
            .ToList();
    }

    private static IEnumerable<BrowserProfileItem> ReadChromiumProfiles(string browserKey, string browserLabel, string userDataDir)
    {
        var localStatePath = Path.Combine(userDataDir, "Local State");
        if (!File.Exists(localStatePath)) yield break;

        JsonNode? root;
        try
        {
            root = JsonNode.Parse(File.ReadAllText(localStatePath));
        }
        catch
        {
            yield break;
        }

        var profileNode = root?["profile"] as JsonObject;
        var infoCache = profileNode?["info_cache"] as JsonObject;
        var lastUsed = profileNode?["last_used"]?.GetValue<string>();
        if (infoCache is null) yield break;

        foreach (var kvp in infoCache)
        {
            var dir = kvp.Key;
            if (kvp.Value is not JsonObject item) continue;

            var name = item["name"]?.GetValue<string>()
                       ?? item["gaia_name"]?.GetValue<string>()
                       ?? dir;
            var email = item["user_name"]?.GetValue<string>();
            if (string.IsNullOrWhiteSpace(email)) email = null;

            long? lastActiveAt = null;
            if (item["active_time"] is JsonValue av && av.TryGetValue<double>(out var activeMicros) && activeMicros > 0)
            {
                // Chromium active_time 为自 1601-01-01 起的微秒数，转 Unix ms
                lastActiveAt = (long)Math.Round(activeMicros / 1000.0 - 11644473600000.0);
            }

            yield return new BrowserProfileItem(
                Browser: browserKey,
                BrowserLabel: browserLabel,
                ProfileDir: dir,
                Name: name,
                Email: email,
                LastActiveAt: lastActiveAt,
                IsLastUsed: string.Equals(dir, lastUsed, StringComparison.OrdinalIgnoreCase));
        }
    }

    public RememberedBrowserPreference? ReadRemembered()
    {
        var path = File.Exists(_stateFilePath) ? _stateFilePath
            : (File.Exists(_legacyLauncherStatePath) ? _legacyLauncherStatePath : null);
        if (path is null) return null;

        try
        {
            var node = JsonNode.Parse(File.ReadAllText(path)) as JsonObject;
            if (node is null) return null;
            var profileDir = node["profileDir"]?.GetValue<string>();
            var browser = node["browser"]?.GetValue<string>();
            // 兼容旧版 launcher/.browser-profile.json（仅保存 profileDir，默认视为 edge）
            if (string.IsNullOrWhiteSpace(browser))
                browser = string.IsNullOrWhiteSpace(profileDir) ? "default" : "edge";

            if (browser.Equals("default", StringComparison.OrdinalIgnoreCase))
                return null;
            if (string.IsNullOrWhiteSpace(profileDir))
                return null;

            return new RememberedBrowserPreference(
                Browser: browser.ToLowerInvariant(),
                ProfileDir: profileDir,
                Name: node["name"]?.GetValue<string>() ?? profileDir,
                Email: node["email"]?.GetValue<string>(),
                AppMode: false,
                SavedAt: node["savedAt"]?.GetValue<string>() ?? string.Empty);
        }
        catch
        {
            return null;
        }
    }

    public RememberedBrowserPreference? ResolveEffective()
    {
        var remembered = ReadRemembered();
        if (remembered is null) return null;

        var profiles = ListProfiles();
        var hit = profiles.FirstOrDefault(p =>
            p.Browser.Equals(remembered.Browser, StringComparison.OrdinalIgnoreCase)
            && p.ProfileDir.Equals(remembered.ProfileDir, StringComparison.OrdinalIgnoreCase));

        if (hit is null) return null;

        return remembered with
        {
            Name = hit.Name,
            Email = hit.Email
        };
    }

    public BrowserStateSnapshot GetState()
    {
        return new BrowserStateSnapshot(
            Ok: true,
            EdgeExe: FindEdgeExe(),
            ChromeExe: FindChromeExe(),
            Profiles: ListProfiles(),
            Remembered: ReadRemembered(),
            Resolved: ResolveEffective());
    }

    public (bool Ok, RememberedBrowserPreference? Saved, string? Error) Remember(string browser, string profileDir, bool appMode = false)
    {
        var normalizedBrowser = string.IsNullOrWhiteSpace(browser) ? "edge" : browser.Trim().ToLowerInvariant();
        var hit = ListProfiles().FirstOrDefault(p =>
            p.Browser.Equals(normalizedBrowser, StringComparison.OrdinalIgnoreCase)
            && p.ProfileDir.Equals(profileDir, StringComparison.OrdinalIgnoreCase));

        if (hit is null)
            return (false, null, $"未找到指定的浏览器配置文件：{normalizedBrowser} / {profileDir}");

        var rec = new RememberedBrowserPreference(
            Browser: hit.Browser,
            ProfileDir: hit.ProfileDir,
            Name: hit.Name,
            Email: hit.Email,
            AppMode: false,
            SavedAt: DateTime.UtcNow.ToString("O"));

        try
        {
            var dir = Path.GetDirectoryName(_stateFilePath);
            if (!string.IsNullOrWhiteSpace(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(_stateFilePath, JsonSerializer.Serialize(rec, JsonOpts) + Environment.NewLine);
            return (true, rec, null);
        }
        catch (Exception ex)
        {
            return (false, null, ex.Message);
        }
    }

    public bool Forget()
    {
        try
        {
            if (File.Exists(_stateFilePath)) File.Delete(_stateFilePath);
            if (File.Exists(_legacyLauncherStatePath)) File.Delete(_legacyLauncherStatePath);
            return true;
        }
        catch
        {
            return false;
        }
    }

    public static bool IsLocalHttpUrl(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return false;
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) return false;
        if (!uri.Scheme.Equals("http", StringComparison.OrdinalIgnoreCase)
            && !uri.Scheme.Equals("https", StringComparison.OrdinalIgnoreCase))
            return false;
        return uri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
               || uri.Host.Equals("127.0.0.1", StringComparison.OrdinalIgnoreCase);
    }

    public BrowserOpenResult OpenUrl(string url, string? explicitBrowser = null, string? explicitProfileDir = null, bool forceAppMode = false)
    {
        if (!IsLocalHttpUrl(url))
            return new BrowserOpenResult(false, "none", Error: "仅允许打开本机 http://localhost 或 http://127.0.0.1 地址。");

        string? browserKey = null;
        string? profileDir = null;
        string? displayName = null;
        string source = "default";
        var useAppMode = forceAppMode;

        if (!string.IsNullOrWhiteSpace(explicitProfileDir))
        {
            browserKey = string.IsNullOrWhiteSpace(explicitBrowser) ? "edge" : explicitBrowser.Trim().ToLowerInvariant();
            profileDir = explicitProfileDir.Trim();
            source = "explicit";
        }
        else if (string.IsNullOrWhiteSpace(explicitBrowser) || !explicitBrowser.Equals("default", StringComparison.OrdinalIgnoreCase))
        {
            var resolved = ResolveEffective();
            if (resolved is not null && !string.IsNullOrWhiteSpace(resolved.ProfileDir))
            {
                browserKey = resolved.Browser;
                profileDir = resolved.ProfileDir;
                displayName = resolved.Name;
                source = "remembered";
            }
        }

        if (!string.IsNullOrWhiteSpace(browserKey) && !string.IsNullOrWhiteSpace(profileDir))
        {
            var exe = browserKey == "chrome" ? FindChromeExe() : FindEdgeExe();
            if (!string.IsNullOrWhiteSpace(exe) && File.Exists(exe))
            {
                try
                {
                    // 常规浏览器窗口方式打开（带完整地址栏与标签栏，即使该 Profile 尚未打开也会启动正常 Edge/Chrome 窗口）
                    var psi = new ProcessStartInfo(exe) { UseShellExecute = false };
                    psi.ArgumentList.Add($"--profile-directory={profileDir}");
                    psi.ArgumentList.Add(useAppMode ? $"--app={url}" : url);
                    Process.Start(psi);
                    return new BrowserOpenResult(true, browserKey, browserKey, profileDir, displayName ?? profileDir, source);
                }
                catch
                {
                    // 降级到系统默认浏览器
                }
            }
        }

        if (forceAppMode && OperatingSystem.IsWindows())
        {
            var edge = FindEdgeExe();
            if (!string.IsNullOrWhiteSpace(edge))
            {
                try
                {
                    var psi = new ProcessStartInfo(edge) { UseShellExecute = false };
                    psi.ArgumentList.Add($"--app={url}");
                    Process.Start(psi);
                    return new BrowserOpenResult(true, "edge-app", "edge", null, "Edge App", "app-flag");
                }
                catch { }
            }
        }

        try
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            return new BrowserOpenResult(true, "default", "default", null, "系统默认浏览器", "default");
        }
        catch (Exception ex)
        {
            return new BrowserOpenResult(false, "none", Error: ex.Message);
        }
    }
}
