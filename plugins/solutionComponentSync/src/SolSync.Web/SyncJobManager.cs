using System.Collections.Concurrent;
using SolSync.Core.Dataverse;
using SolSync.Core.Diff;
using SolSync.Core.Sync;

namespace SolSync.Web;

public sealed class SyncJobState
{
    private readonly object _lock = new();
    private readonly Dictionary<string, SyncItemResult> _items = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<string> _order = [];

    public required string Id { get; init; }
    public required string TargetSolutionUniqueName { get; init; }
    public required string OrgUrl { get; init; }
    public required bool AddRequiredComponents { get; init; }
    public required bool IsDemo { get; init; }
    public required DateTimeOffset StartedAt { get; init; }

    public volatile string State = "running"; // running | done | failed
    public volatile string? Error;
    public volatile string? CurrentPhaseName;

    private DateTimeOffset? _finishedAt;
    public DateTimeOffset? FinishedAt
    {
        get { lock (_lock) return _finishedAt; }
        set { lock (_lock) _finishedAt = value; }
    }

    public void UpsertItem(SyncItemResult item)
    {
        lock (_lock)
        {
            if (!_items.ContainsKey(item.Key))
                _order.Add(item.Key);
            _items[item.Key] = item;
            if (item.Status == "RUNNING")
                CurrentPhaseName = item.PhaseName;
        }
    }

    public object ToSnapshot()
    {
        lock (_lock)
        {
            var ordered = _order.Select(k => _items[k]).ToArray();
            var total = ordered.Length;
            var added = ordered.Count(x => x.Status == "ADDED");
            var failed = ordered.Count(x => x.Status == "FAILED");
            var running = ordered.Count(x => x.Status == "RUNNING");
            var completed = added + failed;

            return new
            {
                id = Id,
                targetSolutionUniqueName = TargetSolutionUniqueName,
                orgUrl = OrgUrl,
                addRequiredComponents = AddRequiredComponents,
                isDemo = IsDemo,
                state = State,
                error = Error,
                currentPhaseName = CurrentPhaseName,
                startedAt = StartedAt,
                finishedAt = _finishedAt,
                elapsedSeconds = Math.Round(((_finishedAt ?? DateTimeOffset.Now) - StartedAt).TotalSeconds, 2),
                totalCount = total,
                completedCount = completed,
                addedCount = added,
                failedCount = failed,
                runningCount = running,
                items = ordered
            };
        }
    }
}

/// <summary>
/// 异步批量添加任务管理器：同一时刻只允许运行一个写任务，支持实时行级进度查询与演示模式模拟执行。
/// </summary>
public sealed class SyncJobManager
{
    private const int MaxRetainedJobs = 30;
    private readonly ConcurrentDictionary<string, SyncJobState> _jobs = new();
    private readonly ConcurrentDictionary<string, byte> _runningLock = new();

    public bool IsBusy => _runningLock.ContainsKey("sync");

    public SyncJobState? Get(string id) => _jobs.TryGetValue(id, out var job) ? job : null;

    public SyncJobState? StartRealSync(
        IDataverseApi api,
        SolutionInfo targetSolution,
        IReadOnlyList<SyncItemRequest> items,
        bool addRequiredComponents,
        string auditLogPath)
    {
        if (!_runningLock.TryAdd("sync", 0))
            return null;

        var jobId = $"sync-{DateTimeOffset.Now:yyyyMMddHHmmss}-{Guid.NewGuid().ToString("N")[..6]}";
        var conn = api.ConnectionInfo!;
        var job = new SyncJobState
        {
            Id = jobId,
            TargetSolutionUniqueName = targetSolution.UniqueName,
            OrgUrl = conn.OrgUrl,
            AddRequiredComponents = addRequiredComponents,
            IsDemo = false,
            StartedAt = DateTimeOffset.Now
        };

        _jobs[jobId] = job;
        EvictOld();

        _ = Task.Run(async () =>
        {
            try
            {
                var executor = new SyncExecutor(api, auditLogPath, maxConcurrency: 2);
                var report = await executor.ExecuteAsync(
                    jobId,
                    targetSolution,
                    items,
                    addRequiredComponents,
                    item => job.UpsertItem(item));

                job.State = report.FailedCount > 0 && report.AddedCount == 0 ? "failed" : "done";
                job.FinishedAt = DateTimeOffset.Now;
            }
            catch (Exception ex)
            {
                job.State = "failed";
                job.Error = ex.Message;
                job.FinishedAt = DateTimeOffset.Now;
            }
            finally
            {
                _runningLock.TryRemove("sync", out _);
                EvictOld();
            }
        });

        return job;
    }

    public SyncJobState? StartDemoSync(
        string targetSolutionUniqueName,
        IReadOnlyList<SyncItemRequest> items,
        bool addRequiredComponents)
    {
        if (!_runningLock.TryAdd("sync", 0))
            return null;

        var jobId = $"demo-{DateTimeOffset.Now:yyyyMMddHHmmss}-{Guid.NewGuid().ToString("N")[..6]}";
        var job = new SyncJobState
        {
            Id = jobId,
            TargetSolutionUniqueName = targetSolutionUniqueName,
            OrgUrl = DemoDataProvider.DemoOrgUrl,
            AddRequiredComponents = addRequiredComponents,
            IsDemo = true,
            StartedAt = DateTimeOffset.Now
        };

        _jobs[jobId] = job;
        EvictOld();

        _ = Task.Run(async () =>
        {
            try
            {
                var planned = SyncPlanner.Plan(items);
                foreach (var p in planned)
                {
                    job.UpsertItem(new SyncItemResult(
                        p.Key, p.Item.ObjectId, p.Item.ComponentType,
                        p.Item.ComponentTypeName ?? ComponentTypes.GetTypeName(p.Item.ComponentType),
                        p.Item.DisplayName ?? p.Item.ObjectId.ToString("D"),
                        p.Phase, p.PhaseName, "PENDING", null, null, null, 0));
                }

                foreach (var p in planned)
                {
                    job.UpsertItem(new SyncItemResult(
                        p.Key, p.Item.ObjectId, p.Item.ComponentType,
                        p.Item.ComponentTypeName ?? ComponentTypes.GetTypeName(p.Item.ComponentType),
                        p.Item.DisplayName ?? p.Item.ObjectId.ToString("D"),
                        p.Phase, p.PhaseName, "RUNNING", null, null, null, 1));

                    await Task.Delay(180);

                    job.UpsertItem(new SyncItemResult(
                        p.Key, p.Item.ObjectId, p.Item.ComponentType,
                        p.Item.ComponentTypeName ?? ComponentTypes.GetTypeName(p.Item.ComponentType),
                        p.Item.DisplayName ?? p.Item.ObjectId.ToString("D"),
                        p.Phase, p.PhaseName, "ADDED", null, null, DateTimeOffset.Now, 1));
                }

                job.State = "done";
                job.FinishedAt = DateTimeOffset.Now;
            }
            catch (Exception ex)
            {
                job.State = "failed";
                job.Error = ex.Message;
                job.FinishedAt = DateTimeOffset.Now;
            }
            finally
            {
                _runningLock.TryRemove("sync", out _);
                EvictOld();
            }
        });

        return job;
    }

    private void EvictOld()
    {
        if (_jobs.Count <= MaxRetainedJobs)
            return;

        var victims = _jobs.Values
            .Where(j => j.State != "running")
            .OrderBy(j => j.FinishedAt ?? j.StartedAt)
            .Take(_jobs.Count - MaxRetainedJobs)
            .Select(j => j.Id)
            .ToArray();

        foreach (var id in victims)
            _jobs.TryRemove(id, out _);
    }
}
