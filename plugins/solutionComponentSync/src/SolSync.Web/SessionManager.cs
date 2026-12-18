using SolSync.Core.Common;
using SolSync.Core.Connection;
using SolSync.Core.Dataverse;
using ConnectionInfo = SolSync.Core.Dataverse.ConnectionInfo;

namespace SolSync.Web;

public sealed record SessionStatusSnapshot(
    bool Connected,
    bool Connecting,
    bool DemoMode,
    ConnectionInfo? ConnectionInfo,
    DeviceCodePrompt? DeviceCode,
    string? ConnectError,
    string? DiagnosticHint);

/// <summary>
/// 进程内存会话管理器：
/// - 保存当前活跃的 IDataverseApi 连接实例（密码与密钥绝不落盘）
/// - 支持设备码登录异步状态查询
/// - 支持断开连接清理与刷新会话级元数据缓存
/// </summary>
public sealed class SessionManager : IDisposable
{
    private readonly object _lock = new();
    private IDataverseApi? _client;
    private ConnectionInfo? _connectionInfo;
    private bool _demoMode;
    private bool _connecting;
    private DeviceCodePrompt? _deviceCode;
    private string? _connectError;
    private string? _diagnosticHint;
    private CancellationTokenSource? _connectCts;
    private Func<IDataverseApi?>? _externalClientResolver;
    private Func<ConnectionInfo?>? _externalInfoResolver;

    public bool HasExternalProvider => _externalClientResolver is not null;

    public void SetExternalSessionProvider(
        Func<IDataverseApi?> clientResolver,
        Func<ConnectionInfo?> infoResolver)
    {
        lock (_lock)
        {
            _externalClientResolver = clientResolver;
            _externalInfoResolver = infoResolver;
        }
    }

    public IDataverseApi? CurrentClient
    {
        get
        {
            lock (_lock)
            {
                if (_demoMode) return null;
                return _client ?? _externalClientResolver?.Invoke();
            }
        }
    }

    public ConnectionInfo? CurrentConnectionInfo
    {
        get
        {
            lock (_lock)
            {
                if (_demoMode) return _connectionInfo;
                return _connectionInfo ?? _externalInfoResolver?.Invoke();
            }
        }
    }

    public bool IsDemoMode
    {
        get { lock (_lock) return _demoMode; }
    }

    public SessionStatusSnapshot GetStatus()
    {
        lock (_lock)
        {
            var extClient = _demoMode ? null : _externalClientResolver?.Invoke();
            var extInfo = _demoMode ? null : _externalInfoResolver?.Invoke();
            var effClient = _client ?? extClient;
            var effInfo = _connectionInfo ?? extInfo;
            return new SessionStatusSnapshot(
                Connected: effClient is not null && effInfo is not null,
                Connecting: _connecting,
                DemoMode: _demoMode,
                ConnectionInfo: effInfo,
                DeviceCode: _deviceCode,
                ConnectError: _connectError,
                DiagnosticHint: _diagnosticHint);
        }
    }

    public void EnableDemoMode(ConnectionInfo demoInfo)
    {
        Disconnect();
        lock (_lock)
        {
            _demoMode = true;
            _connectionInfo = demoInfo;
        }
    }

    public async Task<ConnectionInfo> ConnectAsync(ConnectionSpec spec, CancellationToken ct = default)
    {
        CancelPendingConnect();
        IDataverseApi? newClient = null;
        try
        {
            lock (_lock)
            {
                _connecting = true;
                _deviceCode = null;
                _connectError = null;
                _diagnosticHint = null;
                _demoMode = false;
            }

            newClient = await DataverseClientFactory.CreateAndConnectAsync(spec, null, ct);
            var info = newClient.ConnectionInfo!;

            IDataverseApi? oldClient;
            lock (_lock)
            {
                oldClient = _client;
                _client = newClient;
                _connectionInfo = info;
                _connecting = false;
                _deviceCode = null;
                _connectError = null;
                _diagnosticHint = null;
                _demoMode = false;
            }

            oldClient?.Dispose();
            return info;
        }
        catch (Exception ex)
        {
            newClient?.Dispose();
            lock (_lock)
            {
                _connecting = false;
                _connectError = ex.Message;
                _diagnosticHint = ex is ConnectionFailedException cfe ? cfe.DiagnosticHint : null;
            }
            throw;
        }
    }

    /// <summary>
    /// 启动设备码登录：等待拿到设备码提示后立即返回给前端展示，后台继续等待用户在浏览器完成授权。
    /// </summary>
    public async Task<(bool Connected, ConnectionInfo? Info, DeviceCodePrompt? DeviceCode)> StartDeviceCodeConnectAsync(
        ConnectionSpec spec,
        CancellationToken requestCt = default)
    {
        CancelPendingConnect();

        var cts = new CancellationTokenSource(TimeSpan.FromMinutes(10));
        var codeTcs = new TaskCompletionSource<DeviceCodePrompt>(TaskCreationOptions.RunContinuationsAsynchronously);
        var doneTcs = new TaskCompletionSource<ConnectionInfo>(TaskCreationOptions.RunContinuationsAsynchronously);

        lock (_lock)
        {
            _connectCts = cts;
            _connecting = true;
            _deviceCode = null;
            _connectError = null;
            _diagnosticHint = null;
            _demoMode = false;
        }

        _ = Task.Run(async () =>
        {
            IDataverseApi? newClient = null;
            try
            {
                newClient = await DataverseClientFactory.CreateAndConnectAsync(
                    spec,
                    prompt =>
                    {
                        lock (_lock) _deviceCode = prompt;
                        codeTcs.TrySetResult(prompt);
                    },
                    cts.Token);

                var info = newClient.ConnectionInfo!;
                IDataverseApi? oldClient;
                lock (_lock)
                {
                    oldClient = _client;
                    _client = newClient;
                    _connectionInfo = info;
                    _connecting = false;
                    _deviceCode = null;
                    _connectError = null;
                    _diagnosticHint = null;
                }
                oldClient?.Dispose();
                doneTcs.TrySetResult(info);
            }
            catch (Exception ex)
            {
                newClient?.Dispose();
                lock (_lock)
                {
                    _connecting = false;
                    _deviceCode = null;
                    _connectError = ex is OperationCanceledException ? "设备码登录已取消或超时。" : ex.Message;
                    _diagnosticHint = ex is ConnectionFailedException cfe ? cfe.DiagnosticHint : null;
                }
                codeTcs.TrySetException(ex);
                doneTcs.TrySetException(ex);
            }
        });

        // 等待先拿到设备码或直接完成（例如已有缓存），最多等 15 秒
        var completed = await Task.WhenAny(codeTcs.Task, doneTcs.Task, Task.Delay(TimeSpan.FromSeconds(15), requestCt));
        if (completed == doneTcs.Task)
        {
            var info = await doneTcs.Task;
            return (true, info, null);
        }

        if (completed == codeTcs.Task)
        {
            var code = await codeTcs.Task;
            return (false, null, code);
        }

        throw new ConnectionFailedException(
            "等待获取设备码超时，请检查网络连接或云 Authority 配置。",
            "中国区 21Vianet 环境请选择「中国区 21Vianet」。");
    }

    public void RefreshMetadataCache()
    {
        lock (_lock)
        {
            (_client ?? _externalClientResolver?.Invoke())?.ClearMetadataCache();
        }
    }

    public void Disconnect()
    {
        CancelPendingConnect();
        IDataverseApi? oldClient;
        lock (_lock)
        {
            oldClient = _client;
            _client = null;
            _connectionInfo = null;
            _demoMode = false;
            _connecting = false;
            _deviceCode = null;
            _connectError = null;
            _diagnosticHint = null;
        }
        oldClient?.Dispose();
    }

    private void CancelPendingConnect()
    {
        CancellationTokenSource? oldCts;
        lock (_lock)
        {
            oldCts = _connectCts;
            _connectCts = null;
        }
        if (oldCts is not null)
        {
            try { oldCts.Cancel(); } catch { }
            oldCts.Dispose();
        }
    }

    public void Dispose() => Disconnect();
}
