using System.Text.Encodings.Web;
using System.Text.Json;
using SolSync.Core.Dataverse;

namespace SolSync.Core.Store;

public sealed class HistoryEntry
{
    public required string UniqueName { get; set; }
    public required string FriendlyName { get; set; }
    public Guid? SolutionId { get; set; }
    public string? Version { get; set; }
    public bool Pinned { get; set; }
    public int UseCount { get; set; }
    public DateTimeOffset LastUsedAt { get; set; }
    public List<string> LastSourceSolutions { get; set; } = [];
}

/// <summary>
/// 常用全量包历史记录存储（本地 .cache/history.json，按环境 OrgUrl 分组，每环境 Top 5，支持置顶、去重、删除与来源子包记忆）。
/// </summary>
public sealed class HistoryStore
{
    public const int MaxEntriesPerOrg = 5;

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    };

    private readonly string _filePath;
    private readonly object _lock = new();

    public HistoryStore(string filePath)
    {
        _filePath = filePath;
    }

    public IReadOnlyList<HistoryEntry> GetTop(string orgUrl)
    {
        var key = NormalizeOrgKey(orgUrl);
        lock (_lock)
        {
            var data = LoadUnsafe();
            if (!data.TryGetValue(key, out var list))
                return [];

            return SortAndCap(list).Select(Clone).ToList();
        }
    }

    public IReadOnlyList<HistoryEntry> RecordUsage(
        string orgUrl,
        SolutionInfo targetSolution,
        IEnumerable<string>? sourceSolutionUniqueNames = null,
        DateTimeOffset? now = null)
    {
        var key = NormalizeOrgKey(orgUrl);
        var ts = now ?? DateTimeOffset.Now;
        var sources = sourceSolutionUniqueNames?
            .Where(s => !string.IsNullOrWhiteSpace(s))
            .Select(s => s.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        lock (_lock)
        {
            var data = LoadUnsafe();
            if (!data.TryGetValue(key, out var list))
            {
                list = [];
                data[key] = list;
            }

            var existing = list.FirstOrDefault(e =>
                e.UniqueName.Equals(targetSolution.UniqueName, StringComparison.OrdinalIgnoreCase));

            if (existing is not null)
            {
                existing.FriendlyName = string.IsNullOrWhiteSpace(targetSolution.FriendlyName)
                    ? existing.FriendlyName
                    : targetSolution.FriendlyName;
                existing.SolutionId = targetSolution.SolutionId != Guid.Empty ? targetSolution.SolutionId : existing.SolutionId;
                existing.Version = targetSolution.Version ?? existing.Version;
                existing.UseCount += 1;
                existing.LastUsedAt = ts;
                if (sources is { Count: > 0 })
                    existing.LastSourceSolutions = sources;
            }
            else
            {
                list.Add(new HistoryEntry
                {
                    UniqueName = targetSolution.UniqueName,
                    FriendlyName = string.IsNullOrWhiteSpace(targetSolution.FriendlyName)
                        ? targetSolution.UniqueName
                        : targetSolution.FriendlyName,
                    SolutionId = targetSolution.SolutionId != Guid.Empty ? targetSolution.SolutionId : null,
                    Version = targetSolution.Version,
                    Pinned = false,
                    UseCount = 1,
                    LastUsedAt = ts,
                    LastSourceSolutions = sources ?? []
                });
            }

            data[key] = SortAndCap(list);
            SaveUnsafe(data);
            return data[key].Select(Clone).ToList();
        }
    }

    public IReadOnlyList<HistoryEntry> SetPinned(string orgUrl, string uniqueName, bool? pinned = null)
    {
        var key = NormalizeOrgKey(orgUrl);
        lock (_lock)
        {
            var data = LoadUnsafe();
            if (!data.TryGetValue(key, out var list))
                return [];

            var item = list.FirstOrDefault(e => e.UniqueName.Equals(uniqueName.Trim(), StringComparison.OrdinalIgnoreCase));
            if (item is not null)
            {
                item.Pinned = pinned ?? !item.Pinned;
                data[key] = SortAndCap(list);
                SaveUnsafe(data);
            }

            return data[key].Select(Clone).ToList();
        }
    }

    public IReadOnlyList<HistoryEntry> Remove(string orgUrl, string uniqueName)
    {
        var key = NormalizeOrgKey(orgUrl);
        lock (_lock)
        {
            var data = LoadUnsafe();
            if (!data.TryGetValue(key, out var list))
                return [];

            list.RemoveAll(e => e.UniqueName.Equals(uniqueName.Trim(), StringComparison.OrdinalIgnoreCase));
            data[key] = SortAndCap(list);
            SaveUnsafe(data);
            return data[key].Select(Clone).ToList();
        }
    }

    private static List<HistoryEntry> SortAndCap(List<HistoryEntry> list)
    {
        // 去重（按 UniqueName 忽略大小写）
        var dedup = new Dictionary<string, HistoryEntry>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in list)
        {
            if (string.IsNullOrWhiteSpace(item.UniqueName))
                continue;
            if (!dedup.TryGetValue(item.UniqueName, out var prev) || item.LastUsedAt > prev.LastUsedAt)
                dedup[item.UniqueName] = item;
        }

        // 排序：置顶优先 → 最近使用时间倒序 → 使用次数倒序
        var ordered = dedup.Values
            .OrderByDescending(e => e.Pinned)
            .ThenByDescending(e => e.LastUsedAt)
            .ThenByDescending(e => e.UseCount)
            .ToList();

        // 保留所有置顶项 + 补齐至最多 5 条
        var pinned = ordered.Where(e => e.Pinned).Take(MaxEntriesPerOrg).ToList();
        var remainingSlots = Math.Max(0, MaxEntriesPerOrg - pinned.Count);
        var unpinned = ordered.Where(e => !e.Pinned).Take(remainingSlots);

        return [.. pinned, .. unpinned];
    }

    private Dictionary<string, List<HistoryEntry>> LoadUnsafe()
    {
        if (!File.Exists(_filePath))
            return new Dictionary<string, List<HistoryEntry>>(StringComparer.OrdinalIgnoreCase);

        try
        {
            var json = File.ReadAllText(_filePath);
            var raw = JsonSerializer.Deserialize<Dictionary<string, List<HistoryEntry>>>(json, JsonOptions);
            var dict = new Dictionary<string, List<HistoryEntry>>(StringComparer.OrdinalIgnoreCase);
            if (raw is not null)
            {
                foreach (var kv in raw)
                    dict[NormalizeOrgKey(kv.Key)] = kv.Value ?? [];
            }
            return dict;
        }
        catch
        {
            return new Dictionary<string, List<HistoryEntry>>(StringComparer.OrdinalIgnoreCase);
        }
    }

    private void SaveUnsafe(Dictionary<string, List<HistoryEntry>> data)
    {
        var dir = Path.GetDirectoryName(_filePath);
        if (!string.IsNullOrWhiteSpace(dir))
            Directory.CreateDirectory(dir);

        var json = JsonSerializer.Serialize(data, JsonOptions);
        var tempPath = _filePath + ".tmp";
        File.WriteAllText(tempPath, json);
        File.Move(tempPath, _filePath, overwrite: true);
    }

    public static string NormalizeOrgKey(string? orgUrl)
        => string.IsNullOrWhiteSpace(orgUrl) ? "_default" : orgUrl.Trim().TrimEnd('/').ToLowerInvariant();

    private static HistoryEntry Clone(HistoryEntry e) => new()
    {
        UniqueName = e.UniqueName,
        FriendlyName = e.FriendlyName,
        SolutionId = e.SolutionId,
        Version = e.Version,
        Pinned = e.Pinned,
        UseCount = e.UseCount,
        LastUsedAt = e.LastUsedAt,
        LastSourceSolutions = [.. e.LastSourceSolutions]
    };
}
