using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Toolbox.Core.Connection;
using Toolbox.PluginAbstractions;
using ConnectionInfo = Toolbox.Core.Connection.ConnectionInfo;

namespace Toolbox.Host;

public sealed record PluginStatusView(
    string Id,
    string Name,
    string Category,
    string Version,
    string Runtime,
    int Order,
    string MountPath,
    PluginConnectionRequirement Connection,
    PluginUiSpec Ui,
    string Status,
    int? WorkerPort,
    int? WorkerPid,
    string Compatibility,
    string? CompatibilityNote,
    string? LastError);

/// <summary>
/// 统一插件管理器：
/// - 扫描仓库所有 plugin.json 清单 + 合并进程内 .NET 插件
/// - 按需懒启动 Node/外部托管插件子进程，自动分配回环端口并注入统一认证网关环境变量
/// - 将 /plugins/{id}/{*path} 反向代理到对应插件子进程
/// - 宿主退出时自动清理全部插件子进程树（杜绝孤儿进程）
/// </summary>
public sealed class PluginManager : IDisposable
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true
    };
    private static readonly int[] StartupProbeDelaysMs = [50, 50, 100, 100, 150, 200];

    public static readonly TimeSpan DefaultIdleRecycleTimeout = TimeSpan.FromMinutes(5);
    public static readonly TimeSpan DefaultIdleSweepInterval = TimeSpan.FromSeconds(30);

    private readonly string _repoRoot;
    private readonly string _logsDir;
    private readonly HostSecurityContext _security;
    private readonly List<PluginManifest> _manifests = [];
    private readonly Dictionary<string, PluginManifest> _byId = new(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> _inProcIds = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, WorkerInstance> _workers = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _startLocks = new(StringComparer.OrdinalIgnoreCase);
    private readonly HttpClient _proxyHttp;
    private readonly TimeSpan _idleRecycleTimeout;
    private readonly Action<string>? _onWorkerRecycled;
    private readonly Timer? _idleSweepTimer;
    private int _disposed;

    public PluginManager(
        string repoRoot,
        string logsDir,
        HostSecurityContext security,
        IEnumerable<IToolboxPlugin> inProcPlugins,
        TimeSpan? idleRecycleTimeout = null,
        TimeSpan? idleSweepInterval = null,
        Action<string>? onWorkerRecycled = null)
    {
        _repoRoot = repoRoot;
        _logsDir = logsDir;
        _security = security;
        _idleRecycleTimeout = idleRecycleTimeout ?? ResolveIdleTimeoutFromEnv();
        _onWorkerRecycled = onWorkerRecycled;
        _proxyHttp = new HttpClient(new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            AutomaticDecompression = DecompressionMethods.None,
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            PooledConnectionIdleTimeout = TimeSpan.FromMinutes(2),
            ConnectTimeout = TimeSpan.FromSeconds(5)
        })
        {
            Timeout = TimeSpan.FromMinutes(5)
        };

        LoadPlugins(inProcPlugins);

        if (_idleRecycleTimeout > TimeSpan.Zero)
        {
            var interval = idleSweepInterval ?? DefaultIdleSweepInterval;
            if (interval > TimeSpan.Zero)
            {
                _idleSweepTimer = new Timer(_ =>
                {
                    try { RecycleIdleWorkers(); } catch { }
                }, null, interval, interval);
            }
        }
    }

    private static TimeSpan ResolveIdleTimeoutFromEnv()
    {
        var raw = Environment.GetEnvironmentVariable("TOOLBOX_WORKER_IDLE_SECONDS");
        if (int.TryParse(raw, out var seconds))
            return seconds <= 0 ? TimeSpan.Zero : TimeSpan.FromSeconds(seconds);
        return DefaultIdleRecycleTimeout;
    }

    private void LoadPlugins(IEnumerable<IToolboxPlugin> inProcPlugins)
    {
        foreach (var p in inProcPlugins)
        {
            var m = p.Manifest;
            _byId[m.Id] = m;
            _inProcIds.Add(m.Id);
        }

        var pluginsDir = HostPaths.ResolvePluginsDir(_repoRoot);
        if (Directory.Exists(pluginsDir))
        {
            foreach (var dir in Directory.GetDirectories(pluginsDir))
            {
                var manifestFile = Path.Combine(dir, "plugin.json");
                if (!File.Exists(manifestFile)) continue;
                try
                {
                    var json = File.ReadAllText(manifestFile);
                    var manifest = JsonSerializer.Deserialize<PluginManifest>(json, JsonOpts);
                    if (manifest is null || string.IsNullOrWhiteSpace(manifest.Id)) continue;
                    // 若已有同 ID 的进程内 .NET 插件注册，保留进程内实现，仅补全目录信息
                    if (_inProcIds.Contains(manifest.Id)) continue;

                    var hydrated = manifest with { PluginDirectory = dir };
                    _byId[hydrated.Id] = hydrated;
                }
                catch
                {
                    // 单个损坏的 plugin.json 不阻断整个宿主
                }
            }
        }

        _manifests.Clear();
        _manifests.AddRange(_byId.Values.OrderBy(m => m.Order).ThenBy(m => m.Name, StringComparer.OrdinalIgnoreCase));
    }

    public PluginManifest? GetManifest(string id)
        => _byId.TryGetValue(id, out var m) ? m : null;

    public IReadOnlyList<PluginManifest> GetAllManifests() => _manifests;

    public IReadOnlyList<PluginStatusView> GetStatuses(ConnectionInfo? activeConn)
    {
        return _manifests.Select(m =>
        {
            var mount = m.Entry?.MountPath ?? $"/plugins/{m.Id}";
            string status;
            int? workerPort = null;
            int? workerPid = null;
            string? lastError = null;

            if (_inProcIds.Contains(m.Id))
            {
                status = "inproc";
            }
            else if (m.Runtime.Equals("external-extension", StringComparison.OrdinalIgnoreCase))
            {
                status = "extension";
            }
            else if (_workers.TryGetValue(m.Id, out var w))
            {
                if (w.IsRunning)
                {
                    status = "running";
                    workerPort = w.Port;
                    workerPid = w.Pid;
                }
                else
                {
                    status = "stopped";
                    lastError = w.LastError;
                }
            }
            else
            {
                status = "stopped";
            }

            var (compat, note) = EvaluateCompatibility(m, activeConn);
            return new PluginStatusView(
                Id: m.Id,
                Name: m.Name,
                Category: m.Category,
                Version: m.Version,
                Runtime: m.Runtime,
                Order: m.Order,
                MountPath: mount,
                Connection: m.Connection,
                Ui: m.Ui,
                Status: status,
                WorkerPort: workerPort,
                WorkerPid: workerPid,
                Compatibility: compat,
                CompatibilityNote: note,
                LastError: lastError);
        }).ToList();
    }

    public static (string Compatibility, string? Note) EvaluateCompatibility(PluginManifest manifest, ConnectionInfo? activeConn)
    {
        var req = manifest.Connection;
        if (req.Mode.Equals("none", StringComparison.OrdinalIgnoreCase) || req.Targets.Length == 0)
            return ("offline-ready", null);

        if (req.Mode.Equals("dual", StringComparison.OrdinalIgnoreCase))
            return ("compatible", "可在插件内从连接池分别选择源/目标环境");

        if (activeConn is null)
            return ("needs-connection", "请先在顶部连接一个环境");

        var isOp = activeConn.EnvironmentType.Equals("OnPremises", StringComparison.OrdinalIgnoreCase);
        var hasOp = req.Targets.Any(t => t.Equals("dataverse-op", StringComparison.OrdinalIgnoreCase));
        var hasOnline = req.Targets.Any(t => t.Equals("dataverse-online", StringComparison.OrdinalIgnoreCase)
                                             || t.Equals("power-automate-online", StringComparison.OrdinalIgnoreCase));

        if (isOp && !hasOp)
            return ("incompatible", "该插件仅支持 Online 云端环境（当前连接为 OP 本地版）");
        if (!isOp && !hasOnline)
            return ("incompatible", "该插件仅支持 OP 本地版环境");

        return ("compatible", null);
    }

    public async Task<WorkerInstance> EnsureWorkerStartedAsync(string pluginId, CancellationToken ct = default)
    {
        if (!_byId.TryGetValue(pluginId, out var manifest))
            throw new KeyNotFoundException($"未知插件：{pluginId}");

        if (_inProcIds.Contains(pluginId))
            throw new InvalidOperationException($"插件 {pluginId} 为进程内 .NET 插件，无需子进程启动。");

        if (_workers.TryGetValue(pluginId, out var existing) && existing.IsRunning)
        {
            existing.TouchActivity(markTabOpen: true);
            return existing;
        }

        var gate = _startLocks.GetOrAdd(pluginId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(ct);
        try
        {
            if (_workers.TryGetValue(pluginId, out existing) && existing.IsRunning)
            {
                existing.TouchActivity(markTabOpen: true);
                return existing;
            }

            var entry = manifest.Entry ?? throw new InvalidOperationException($"插件 {pluginId} 缺少 entry 启动配置。");
            var workDir = !string.IsNullOrWhiteSpace(entry.WorkingDirectory)
                ? Path.GetFullPath(Path.Combine(manifest.PluginDirectory ?? _repoRoot, entry.WorkingDirectory))
                : (manifest.PluginDirectory ?? _repoRoot);

            var command = ResolveCommand(entry.Command ?? "node");
            var port = AllocateFreeLoopbackPort();
            var logFile = Path.Combine(_logsDir, $"{pluginId}.log");

            var psi = new ProcessStartInfo
            {
                FileName = command,
                WorkingDirectory = workDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };

            foreach (var arg in entry.Args)
            {
                psi.ArgumentList.Add(arg.Replace("{port}", port.ToString(), StringComparison.OrdinalIgnoreCase));
            }

            psi.Environment["PORT"] = port.ToString();
            psi.Environment["HOST"] = "127.0.0.1";
            psi.Environment["NO_OPEN"] = "1";
            psi.Environment["TOOLBOX_PLUGIN_MODE"] = "1";
            psi.Environment["TOOLBOX_HOST_URL"] = $"http://127.0.0.1:{_security.HostPort}";
            psi.Environment["TOOLBOX_PLUGIN_ID"] = pluginId;
            psi.Environment["TOOLBOX_PLUGIN_SECRET"] = _security.PluginSecret;
            psi.Environment["TOOLBOX_MOUNT_PATH"] = entry.MountPath ?? $"/plugins/{pluginId}";

            var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            var logWriter = new StreamWriter(new FileStream(logFile, FileMode.Append, FileAccess.Write, FileShare.ReadWrite), Encoding.UTF8)
            {
                AutoFlush = true
            };
            logWriter.WriteLine($"\n===== {DateTimeOffset.Now:yyyy-MM-dd HH:mm:ss} 启动插件 {pluginId} (port={port}) =====");

            var logLock = new object();
            void WriteLine(string? line)
            {
                if (line is null) return;
                lock (logLock)
                {
                    try { logWriter.WriteLine(line); } catch { }
                }
            }

            proc.OutputDataReceived += (_, e) => WriteLine(e.Data);
            proc.ErrorDataReceived += (_, e) => WriteLine(e.Data);

            if (!proc.Start())
                throw new InvalidOperationException($"无法启动插件进程：{command}");

            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();

            var worker = new WorkerInstance(pluginId, port, proc, logFile, logWriter);
            _workers[pluginId] = worker;

            // 等待健康探测通过：退避轮询（50ms → 50ms → 100ms → 100ms → 150ms → 200ms）降低冷启动等待
            var healthPath = string.IsNullOrWhiteSpace(entry.HealthPath) ? "/" : entry.HealthPath;
            var healthUrl = $"http://127.0.0.1:{port}{(healthPath.StartsWith('/') ? healthPath : "/" + healthPath)}";
            var deadline = DateTimeOffset.UtcNow.AddSeconds(25);
            var probeAttempt = 0;

            while (DateTimeOffset.UtcNow < deadline)
            {
                ct.ThrowIfCancellationRequested();
                if (proc.HasExited)
                {
                    worker.LastError = $"插件进程意外退出（exitCode={proc.ExitCode}）";
                    throw new InvalidOperationException(worker.LastError);
                }

                try
                {
                    using var probeReq = new HttpRequestMessage(HttpMethod.Get, healthUrl);
                    using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    probeCts.CancelAfter(TimeSpan.FromMilliseconds(1200));
                    using var resp = await _proxyHttp.SendAsync(probeReq, probeCts.Token);
                    if ((int)resp.StatusCode >= 200 && (int)resp.StatusCode < 500)
                    {
                        worker.TouchActivity(markTabOpen: true);
                        return worker;
                    }
                }
                catch
                {
                    // 尚未就绪
                }

                var delayMs = StartupProbeDelaysMs[Math.Min(probeAttempt, StartupProbeDelaysMs.Length - 1)];
                probeAttempt++;
                await Task.Delay(delayMs, ct);
            }

            worker.LastError = $"等待插件 {pluginId} 在端口 {port} 就绪超时（25s）";
            StopWorker(pluginId);
            throw new TimeoutException(worker.LastError);
        }
        finally
        {
            gate.Release();
        }
    }

    public bool NotifyTabClosed(string pluginId, DateTimeOffset? closedAtUtc = null)
    {
        if (!_workers.TryGetValue(pluginId, out var worker) || !worker.IsRunning)
            return false;
        worker.MarkTabClosed(closedAtUtc ?? DateTimeOffset.UtcNow);
        return true;
    }

    /// <summary>
    /// 扫描并回收已关闭标签且空闲超过阈值的托管插件 Worker，降低多 Node 进程常驻内存。
    /// 再次打开该插件标签时由 EnsureWorkerStartedAsync 自动按需秒起。
    /// </summary>
    public int RecycleIdleWorkers(DateTimeOffset? nowUtc = null)
    {
        if (Volatile.Read(ref _disposed) != 0 || _idleRecycleTimeout <= TimeSpan.Zero)
            return 0;

        var now = nowUtc ?? DateTimeOffset.UtcNow;
        var recycled = 0;

        foreach (var kv in _workers.ToArray())
        {
            var pluginId = kv.Key;
            var worker = kv.Value;
            if (!worker.IsIdleEligibleForRecycle(now, _idleRecycleTimeout))
                continue;

            var gate = _startLocks.GetOrAdd(pluginId, _ => new SemaphoreSlim(1, 1));
            if (!gate.Wait(0))
                continue; // 正在启动或回收，跳过避免竞态

            var didStop = false;
            try
            {
                if (_workers.TryGetValue(pluginId, out var current)
                    && ReferenceEquals(current, worker)
                    && current.IsIdleEligibleForRecycle(now, _idleRecycleTimeout))
                {
                    didStop = StopWorker(pluginId);
                }
            }
            finally
            {
                gate.Release();
            }

            if (didStop)
            {
                recycled++;
                try { _onWorkerRecycled?.Invoke(pluginId); } catch { }
            }
        }

        return recycled;
    }

    public bool StopWorker(string pluginId)
    {
        if (!_workers.TryRemove(pluginId, out var worker))
            return false;
        worker.StopAndDispose();
        return true;
    }

    public string TailLog(string pluginId, int maxChars = 4000)
    {
        var logFile = Path.Combine(_logsDir, $"{pluginId}.log");
        if (!File.Exists(logFile)) return string.Empty;
        try
        {
            using var fs = new FileStream(logFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            var len = (int)Math.Min(fs.Length, 32 * 1024);
            fs.Seek(-len, SeekOrigin.End);
            var buf = new byte[len];
            var read = fs.Read(buf, 0, len);
            var text = Encoding.UTF8.GetString(buf, 0, read);
            return text.Length > maxChars ? "…" + text[^maxChars..] : text;
        }
        catch
        {
            return string.Empty;
        }
    }

    public async Task ProxyToWorkerAsync(string pluginId, string remainderPath, HttpContext ctx)
    {
        WorkerInstance worker;
        try
        {
            worker = await EnsureWorkerStartedAsync(pluginId, ctx.RequestAborted);
        }
        catch (Exception ex)
        {
            ctx.Response.StatusCode = StatusCodes.Status502BadGateway;
            await ctx.Response.WriteAsJsonAsync(new { ok = false, error = ex.Message, log = TailLog(pluginId, 1500) });
            return;
        }

        var pathPart = string.IsNullOrEmpty(remainderPath) ? "/" : "/" + remainderPath.TrimStart('/');
        var targetUri = $"http://127.0.0.1:{worker.Port}{pathPart}{ctx.Request.QueryString}";

        worker.BeginRequest();
        try
        {
            using var forwardReq = new HttpRequestMessage(new HttpMethod(ctx.Request.Method), targetUri);

            if (!HttpMethods.IsGet(ctx.Request.Method) && !HttpMethods.IsHead(ctx.Request.Method) && !HttpMethods.IsDelete(ctx.Request.Method))
            {
                forwardReq.Content = new StreamContent(ctx.Request.Body);
                if (!string.IsNullOrWhiteSpace(ctx.Request.ContentType))
                    forwardReq.Content.Headers.TryAddWithoutValidation("Content-Type", ctx.Request.ContentType);
            }

            foreach (var header in ctx.Request.Headers)
            {
                if (header.Key.Equals("Host", StringComparison.OrdinalIgnoreCase)
                    || header.Key.Equals("Content-Length", StringComparison.OrdinalIgnoreCase)
                    || header.Key.Equals("Content-Type", StringComparison.OrdinalIgnoreCase))
                    continue;
                forwardReq.Headers.TryAddWithoutValidation(header.Key, header.Value.ToArray());
            }

            // 重写 Origin 为本地 worker 回环地址，避免插件自身同源校验误杀（外部 CSRF 已由宿主中间件拦截）
            forwardReq.Headers.Remove("Origin");
            forwardReq.Headers.TryAddWithoutValidation("Origin", $"http://127.0.0.1:{worker.Port}");
            forwardReq.Headers.Remove("Sec-Fetch-Site");
            forwardReq.Headers.TryAddWithoutValidation("Sec-Fetch-Site", "same-origin");

            using var resp = await _proxyHttp.SendAsync(forwardReq, HttpCompletionOption.ResponseHeadersRead, ctx.RequestAborted);
            ctx.Response.StatusCode = (int)resp.StatusCode;

            foreach (var h in resp.Headers)
            {
                if (h.Key.Equals("Transfer-Encoding", StringComparison.OrdinalIgnoreCase)) continue;
                ctx.Response.Headers[h.Key] = h.Value.ToArray();
            }
            foreach (var h in resp.Content.Headers)
            {
                if (h.Key.Equals("Transfer-Encoding", StringComparison.OrdinalIgnoreCase)) continue;
                ctx.Response.Headers[h.Key] = h.Value.ToArray();
            }

            await resp.Content.CopyToAsync(ctx.Response.Body, ctx.RequestAborted);
        }
        finally
        {
            worker.EndRequest();
        }
    }

    private static string ResolveCommand(string cmd)
    {
        if (cmd.Equals("node", StringComparison.OrdinalIgnoreCase))
            return OperatingSystem.IsWindows() ? "node.exe" : "node";
        return cmd;
    }

    private static int AllocateFreeLoopbackPort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
            return;
        _idleSweepTimer?.Dispose();
        foreach (var id in _workers.Keys.ToList())
            StopWorker(id);
        _proxyHttp.Dispose();
    }

    public sealed class WorkerInstance
    {
        public string PluginId { get; }
        public int Port { get; }
        public int? Pid { get; }
        public string LogFile { get; }
        public string? LastError { get; set; }

        private readonly Process _process;
        private readonly StreamWriter _logWriter;
        private long _lastActivityUtcTicks;
        private long _tabClosedUtcTicks; // 0 表示标签仍打开或刚激活
        private int _activeRequests;

        public DateTimeOffset LastActivityUtc => new(Interlocked.Read(ref _lastActivityUtcTicks), TimeSpan.Zero);
        public DateTimeOffset? TabClosedAtUtc
        {
            get
            {
                var ticks = Interlocked.Read(ref _tabClosedUtcTicks);
                return ticks > 0 ? new DateTimeOffset(ticks, TimeSpan.Zero) : null;
            }
        }
        public int ActiveRequests => Volatile.Read(ref _activeRequests);

        public bool IsRunning
        {
            get
            {
                try { return !_process.HasExited; }
                catch { return false; }
            }
        }

        public WorkerInstance(string pluginId, int port, Process process, string logFile, StreamWriter logWriter)
        {
            PluginId = pluginId;
            Port = port;
            _process = process;
            Pid = process.Id;
            LogFile = logFile;
            _logWriter = logWriter;
            _lastActivityUtcTicks = DateTimeOffset.UtcNow.UtcTicks;
        }

        public void TouchActivity(bool markTabOpen = false)
        {
            Interlocked.Exchange(ref _lastActivityUtcTicks, DateTimeOffset.UtcNow.UtcTicks);
            if (markTabOpen)
                Interlocked.Exchange(ref _tabClosedUtcTicks, 0);
        }

        public void BeginRequest()
        {
            Interlocked.Increment(ref _activeRequests);
            TouchActivity(markTabOpen: true);
        }

        public void EndRequest()
        {
            Interlocked.Exchange(ref _lastActivityUtcTicks, DateTimeOffset.UtcNow.UtcTicks);
            Interlocked.Decrement(ref _activeRequests);
        }

        public void MarkTabClosed(DateTimeOffset closedAtUtc)
        {
            Interlocked.Exchange(ref _tabClosedUtcTicks, closedAtUtc.UtcTicks);
        }

        public bool IsIdleEligibleForRecycle(DateTimeOffset nowUtc, TimeSpan idleTimeout)
        {
            if (!IsRunning || Volatile.Read(ref _activeRequests) > 0)
                return false;

            var closedTicks = Interlocked.Read(ref _tabClosedUtcTicks);
            if (closedTicks <= 0)
                return false;

            var lastTicks = Math.Max(Interlocked.Read(ref _lastActivityUtcTicks), closedTicks);
            return (nowUtc.UtcTicks - lastTicks) >= idleTimeout.Ticks;
        }

        public void StopAndDispose()
        {
            try
            {
                if (!_process.HasExited)
                {
                    _process.Kill(entireProcessTree: true);
                    _process.WaitForExit(3000);
                }
            }
            catch { }
            finally
            {
                try { _process.Dispose(); } catch { }
                try { _logWriter.Dispose(); } catch { }
            }
        }
    }
}
