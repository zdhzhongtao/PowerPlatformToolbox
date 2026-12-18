using System.Collections.Concurrent;

namespace DvSec.Web;

public sealed record JobStep(string Step, long Rows, double ElapsedMs, bool Done);

/// <summary>
/// 抽取任务：一次快照是一个后台 job，前端轮询 GET /api/snapshot/{id} 拿进度。
/// 只读业务不变——这里只负责"进度条"，不做任何 Dataverse 写操作。
/// </summary>
public sealed class SnapshotJob
{
    private readonly object _stepsLock = new();
    private readonly List<JobStep> _steps = [];

    public required string Id { get; init; }
    public required DateTimeOffset StartedAt { get; init; }
    public volatile string State = "running";   // running | done | failed
    public volatile string? CurrentStep;
    public volatile string? Message;
    public volatile string? Error;
    public volatile string? Path;

    private DateTimeOffset? _finishedAt;
    public DateTimeOffset? FinishedAt
    {
        get { lock (_stepsLock) return _finishedAt; }
        set { lock (_stepsLock) _finishedAt = value; }
    }

    public double ElapsedSeconds => ((FinishedAt ?? DateTimeOffset.Now) - StartedAt).TotalSeconds;

    public void AddStep(JobStep step)
    {
        lock (_stepsLock)
            _steps.Add(step);
    }

    public void ReplaceSteps(IEnumerable<JobStep> steps)
    {
        lock (_stepsLock)
        {
            _steps.Clear();
            _steps.AddRange(steps);
        }
    }

    public JobStep[] GetStepsSnapshot()
    {
        lock (_stepsLock)
            return _steps.ToArray();
    }
}

public sealed class JobStore
{
    private const int MaxRetainedJobs = 50;

    private readonly ConcurrentDictionary<string, SnapshotJob> _jobs = new();
    private readonly ConcurrentDictionary<string, byte> _running = new();

    /// <summary>同一时间只允许一个抽取任务，避免两个进程抢同一个快照文件。</summary>
    public bool TryStart(SnapshotJob job)
    {
        if (!_running.TryAdd("snapshot", 0))
            return false;

        _jobs[job.Id] = job;
        EvictOldJobs();
        return true;
    }

    public void Finish(SnapshotJob job)
    {
        _running.TryRemove("snapshot", out _);
        EvictOldJobs();
    }

    public SnapshotJob? Get(string id) => _jobs.TryGetValue(id, out var job) ? job : null;

    public bool IsBusy => _running.ContainsKey("snapshot");

    private void EvictOldJobs()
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
