using System.Net;
using System.Text.Encodings.Web;
using System.Text.Json;
using SolSync.Core.Common;
using SolSync.Core.Dataverse;
using SolSync.Core.Diff;

namespace SolSync.Core.Sync;

public sealed record SyncExecutionReport(
    string JobId,
    DateTimeOffset StartedAt,
    DateTimeOffset CompletedAt,
    string OrgUrl,
    string ApiVersion,
    string TargetSolutionUniqueName,
    bool AddRequiredComponents,
    int TotalCount,
    int AddedCount,
    int FailedCount,
    IReadOnlyList<SyncItemResult> Results);

/// <summary>
/// 受控批量同步执行器（只增不删，严格调用 AddSolutionComponent）：
/// - 执行前校验目标包为非托管且非系统保留包
/// - 按 SyncPlanner 分阶段执行，阶段内低并发限流（默认并发 2）
/// - 遇 429 / 503 自动退避重试
/// - 写入本地 JSONL 审计日志（不含任何凭据）
/// </summary>
public sealed class SyncExecutor
{
    private static readonly HashSet<string> ReservedSolutions = new(StringComparer.OrdinalIgnoreCase)
    {
        "Default", "Active", "Basic"
    };

    private static readonly JsonSerializerOptions AuditJsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    };

    private readonly IDataverseApi _api;
    private readonly string? _auditLogPath;
    private readonly int _maxConcurrency;
    private readonly int _maxRetries;
    private readonly Func<TimeSpan, CancellationToken, Task> _delayAsync;

    public SyncExecutor(
        IDataverseApi api,
        string? auditLogPath = null,
        int maxConcurrency = 2,
        int maxRetries = 3,
        Func<TimeSpan, CancellationToken, Task>? delayAsync = null)
    {
        _api = api;
        _auditLogPath = auditLogPath;
        _maxConcurrency = Math.Clamp(maxConcurrency, 1, 4);
        _maxRetries = Math.Max(0, maxRetries);
        _delayAsync = delayAsync ?? ((d, ct) => Task.Delay(d, ct));
    }

    public static void ValidateTargetSolution(SolutionInfo target)
    {
        if (target.IsManaged)
            throw new UsageException($"目标全量包「{target.UniqueName}」是托管解决方案（Managed），Dataverse 禁止向托管包添加组件。");

        if (ReservedSolutions.Contains(target.UniqueName))
            throw new UsageException($"目标全量包不能是系统保留解决方案（{target.UniqueName}）。");
    }

    public async Task<SyncExecutionReport> ExecuteAsync(
        string jobId,
        SolutionInfo targetSolution,
        IReadOnlyList<SyncItemRequest> items,
        bool addRequiredComponents = false,
        Action<SyncItemResult>? onItemUpdated = null,
        CancellationToken ct = default)
    {
        ValidateTargetSolution(targetSolution);

        var conn = _api.ConnectionInfo ?? throw new InvalidOperationException("尚未建立 Dataverse 连接。");
        var startedAt = DateTimeOffset.Now;
        var planned = SyncPlanner.Plan(items);
        var results = new SyncItemResult[planned.Count];

        // 初始化全部条目为 PENDING
        for (var i = 0; i < planned.Count; i++)
        {
            var p = planned[i];
            results[i] = new SyncItemResult(
                Key: p.Key,
                ObjectId: p.Item.ObjectId,
                ComponentType: p.Item.ComponentType,
                ComponentTypeName: p.Item.ComponentTypeName ?? ComponentTypes.GetTypeName(p.Item.ComponentType),
                DisplayName: p.Item.DisplayName ?? p.Item.ObjectId.ToString("D"),
                Phase: p.Phase,
                PhaseName: p.PhaseName,
                Status: "PENDING",
                Error: null,
                DiagnosticHint: null,
                CompletedAt: null,
                Attempts: 0);
            onItemUpdated?.Invoke(results[i]);
        }

        // 按阶段串行（确保实体与基础资产先入包），阶段内低并发（并发 2）
        var indexed = planned.Select((p, idx) => (Plan: p, Index: idx)).GroupBy(x => x.Plan.Phase).OrderBy(g => g.Key);

        foreach (var phaseGroup in indexed)
        {
            ct.ThrowIfCancellationRequested();
            using var gate = new SemaphoreSlim(_maxConcurrency, _maxConcurrency);

            var tasks = phaseGroup.Select(async entry =>
            {
                await gate.WaitAsync(ct);
                try
                {
                    var p = entry.Plan;
                    var idx = entry.Index;

                    results[idx] = results[idx] with { Status = "RUNNING" };
                    onItemUpdated?.Invoke(results[idx]);

                    var doNotIncludeSub = p.Item.ComponentType == ComponentTypes.Entity
                                          && p.Item.RecommendedBehavior is 1 or 2;

                    var req = new AddSolutionComponentRequest(
                        ComponentId: p.Item.ObjectId,
                        ComponentType: p.Item.ComponentType,
                        SolutionUniqueName: targetSolution.UniqueName,
                        AddRequiredComponents: addRequiredComponents,
                        DoNotIncludeSubcomponents: doNotIncludeSub);

                    var outcome = await ExecuteSingleWithRetryAsync(req, ct);

                    results[idx] = results[idx] with
                    {
                        Status = outcome.Success ? "ADDED" : "FAILED",
                        Error = outcome.Error,
                        DiagnosticHint = outcome.Hint,
                        CompletedAt = DateTimeOffset.Now,
                        Attempts = outcome.Attempts
                    };
                    onItemUpdated?.Invoke(results[idx]);
                }
                finally
                {
                    gate.Release();
                }
            }).ToArray();

            await Task.WhenAll(tasks);
        }

        var completedAt = DateTimeOffset.Now;
        var report = new SyncExecutionReport(
            JobId: jobId,
            StartedAt: startedAt,
            CompletedAt: completedAt,
            OrgUrl: conn.OrgUrl,
            ApiVersion: conn.ApiVersion,
            TargetSolutionUniqueName: targetSolution.UniqueName,
            AddRequiredComponents: addRequiredComponents,
            TotalCount: results.Length,
            AddedCount: results.Count(r => r.Status == "ADDED"),
            FailedCount: results.Count(r => r.Status == "FAILED"),
            Results: results);

        await TryWriteAuditLogAsync(report);
        return report;
    }

    private async Task<(bool Success, string? Error, string? Hint, int Attempts)> ExecuteSingleWithRetryAsync(
        AddSolutionComponentRequest req,
        CancellationToken ct)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                await _api.AddSolutionComponentAsync(req, ct);
                return (true, null, null, attempt);
            }
            catch (DataverseApiException ex) when (IsTransient(ex.StatusCode) && attempt <= _maxRetries)
            {
                var delay = TimeSpan.FromSeconds(Math.Min(20, Math.Pow(2, attempt - 1)));
                await _delayAsync(delay, ct);
            }
            catch (DataverseApiException ex)
            {
                return (false, ex.Message, ex.DiagnosticHint, attempt);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                var hint = ErrorDiagnostics.BuildHint(ex, null, null);
                return (false, ex.Message, hint, attempt);
            }
        }
    }

    private static bool IsTransient(HttpStatusCode? code)
        => code == (HttpStatusCode)429
           || code == HttpStatusCode.ServiceUnavailable
           || code == HttpStatusCode.GatewayTimeout;

    private async Task TryWriteAuditLogAsync(SyncExecutionReport report)
    {
        if (string.IsNullOrWhiteSpace(_auditLogPath))
            return;

        try
        {
            var dir = Path.GetDirectoryName(_auditLogPath);
            if (!string.IsNullOrWhiteSpace(dir))
                Directory.CreateDirectory(dir);

            var entry = new
            {
                report.JobId,
                report.StartedAt,
                report.CompletedAt,
                report.OrgUrl,
                report.ApiVersion,
                report.TargetSolutionUniqueName,
                report.AddRequiredComponents,
                report.TotalCount,
                report.AddedCount,
                report.FailedCount,
                items = report.Results.Select(r => new
                {
                    r.ComponentType,
                    r.ObjectId,
                    r.DisplayName,
                    r.Phase,
                    r.Status,
                    r.Error,
                    r.Attempts
                })
            };

            var line = JsonSerializer.Serialize(entry, AuditJsonOptions) + Environment.NewLine;
            await File.AppendAllTextAsync(_auditLogPath, line);
        }
        catch
        {
            // 审计日志写入失败不影响同步结果返回
        }
    }
}
