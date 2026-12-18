using System.Collections.Concurrent;
using Toolbox.Core.Auth;
using Toolbox.Core.Common;

namespace Toolbox.Core.Connection;

public sealed record ActiveConnectionChangedEventArgs(string? ActiveConnectionId, ConnectionInfo? ActiveInfo);

public sealed record PendingDeviceCodeState(
    string ProfileId,
    bool Connecting,
    DeviceCodePrompt? Prompt,
    string? Error,
    string? Hint,
    ConnectionInfo? ConnectedInfo);

/// <summary>
/// 统一连接池与登录态管理器（仿 XrmToolBox Connection Manager）：
/// - 支持同时维护多个活跃连接（供环境对比等双连接工具直接选取）
/// - 维护全局 ActiveConnectionId，切换时广播通知全部插件
/// - 同时支持 DPAPI 持久化保存连接与“仅本次会话”内存态凭据
/// </summary>
public sealed class ConnectionManager : IDisposable
{
    private readonly ConnectionProfileStore _store;
    private readonly MsalTokenBroker _msal;
    private readonly ConcurrentDictionary<string, UnifiedDataverseSession> _sessions = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, ConnectionSecrets> _memorySecrets = new(StringComparer.OrdinalIgnoreCase);
    private readonly object _stateLock = new();

    private string? _activeConnectionId;
    private PendingDeviceCodeState? _deviceCodeState;
    private CancellationTokenSource? _deviceCodeCts;

    public event Action<ActiveConnectionChangedEventArgs>? ActiveConnectionChanged;

    public ConnectionManager(ConnectionProfileStore store, MsalTokenBroker msal)
    {
        _store = store;
        _msal = msal;
        _activeConnectionId = store.GetLastActiveConnectionId();
    }

    public string? ActiveConnectionId
    {
        get { lock (_stateLock) return _activeConnectionId; }
    }

    public UnifiedDataverseSession? ActiveSession
    {
        get
        {
            var id = ActiveConnectionId;
            return !string.IsNullOrWhiteSpace(id) && _sessions.TryGetValue(id, out var s) ? s : null;
        }
    }

    public UnifiedDataverseSession? GetSession(string connectionId)
        => _sessions.TryGetValue(connectionId, out var s) ? s : null;

    public PendingDeviceCodeState? GetPendingDeviceCode()
    {
        lock (_stateLock) return _deviceCodeState;
    }

    public IReadOnlyList<ConnectionProfileView> ListProfiles()
    {
        var activeId = ActiveConnectionId;
        return _store.List().Select(p =>
        {
            var connected = _sessions.TryGetValue(p.Id, out var session);
            var hasSecrets = !string.IsNullOrWhiteSpace(p.EncryptedSecrets)
                             || (_memorySecrets.TryGetValue(p.Id, out var mem) && mem.HasAny);
            return p.ToSafeView(
                isConnected: connected,
                isActive: string.Equals(p.Id, activeId, StringComparison.OrdinalIgnoreCase),
                hasSavedSecrets: hasSecrets,
                liveInfo: session?.Info);
        }).ToList();
    }

    public ConnectionProfileView SaveProfile(
        ConnectionProfile profile,
        ConnectionSecrets? secrets = null,
        bool clearSavedSecrets = false)
    {
        // 先校验非敏感配置格式合法（若缺少凭据且尚未连接，允许先保存档案草稿，仅校验 URL 与模式）
        var mode = AuthModeText.Parse(profile.AuthMode);
        var isOnPrem = mode is AuthMode.Ad or AuthMode.Ifd || !CloudProfile.IsLikelyOnlineUrl(profile.OrgUrl);
        var normalizedUrl = ConnectionSpec.NormalizeOrgUrl(profile.OrgUrl, preservePath: isOnPrem);

        var cleaned = profile with
        {
            Id = string.IsNullOrWhiteSpace(profile.Id) ? Guid.NewGuid().ToString("N")[..12] : profile.Id.Trim(),
            Name = string.IsNullOrWhiteSpace(profile.Name) ? new Uri(normalizedUrl).Host : profile.Name.Trim(),
            OrgUrl = normalizedUrl,
            AuthMode = mode.ToString().ToLowerInvariant()
        };

        var saved = _store.Upsert(cleaned, secrets, clearSavedSecrets);

        if (!saved.PersistSecrets)
        {
            if (clearSavedSecrets)
                _memorySecrets.TryRemove(saved.Id, out _);
            else if (secrets is { HasAny: true })
                _memorySecrets[saved.Id] = secrets;
        }
        else if (clearSavedSecrets)
        {
            _memorySecrets.TryRemove(saved.Id, out _);
        }

        var connected = _sessions.TryGetValue(saved.Id, out var session);
        var hasSecrets = !string.IsNullOrWhiteSpace(saved.EncryptedSecrets)
                         || (_memorySecrets.TryGetValue(saved.Id, out var mem) && mem.HasAny);

        return saved.ToSafeView(
            connected,
            string.Equals(saved.Id, ActiveConnectionId, StringComparison.OrdinalIgnoreCase),
            hasSecrets,
            session?.Info);
    }

    public bool DeleteProfile(string id)
    {
        Disconnect(id);
        _memorySecrets.TryRemove(id, out _);
        var ok = _store.Delete(id);
        if (ok && string.Equals(ActiveConnectionId, id, StringComparison.OrdinalIgnoreCase))
        {
            SetActiveConnection(null);
        }
        return ok;
    }

    public ConnectionSecrets? ResolveSavedSecrets(string? profileId)
    {
        if (string.IsNullOrWhiteSpace(profileId))
            return null;

        var profile = _store.Get(profileId);
        var savedSecrets = profile is not null ? _store.UnprotectSecrets(profile) : null;
        _memorySecrets.TryGetValue(profileId, out var memSecrets);

        var merged = new ConnectionSecrets(
            ClientSecret: FirstNonEmpty(memSecrets?.ClientSecret, savedSecrets?.ClientSecret),
            Password: FirstNonEmpty(memSecrets?.Password, savedSecrets?.Password),
            RawConnectionString: FirstNonEmpty(memSecrets?.RawConnectionString, savedSecrets?.RawConnectionString),
            CertificatePassword: FirstNonEmpty(memSecrets?.CertificatePassword, savedSecrets?.CertificatePassword),
            AccessToken: FirstNonEmpty(memSecrets?.AccessToken, savedSecrets?.AccessToken));

        return merged.HasAny ? merged : null;
    }

    public ConnectionSpec BuildSpec(ConnectionProfile profile, ConnectionSecrets? overrideSecrets = null)
    {
        var savedSecrets = _store.UnprotectSecrets(profile);
        _memorySecrets.TryGetValue(profile.Id, out var memSecrets);

        string? Pick(Func<ConnectionSecrets?, string?> f)
            => FirstNonEmpty(f(overrideSecrets), f(memSecrets), f(savedSecrets));

        return ConnectionSpec.Create(
            auth: profile.AuthMode,
            url: profile.OrgUrl,
            connString: Pick(s => s?.RawConnectionString),
            clientId: profile.ClientId,
            clientSecret: Pick(s => s?.ClientSecret),
            tenantId: profile.TenantId,
            username: profile.Username,
            password: Pick(s => s?.Password),
            domain: profile.Domain,
            useDefaultCredentials: profile.UseDefaultCredentials,
            trustSelfSignedCert: profile.TrustSelfSignedCert,
            cloud: profile.Cloud,
            authority: profile.AuthMode.Equals("ifd", StringComparison.OrdinalIgnoreCase) ? profile.AdfsAuthority : profile.Authority,
            accessToken: Pick(s => s?.AccessToken),
            certificatePath: profile.CertificatePath,
            certificatePassword: Pick(s => s?.CertificatePassword),
            certificateThumbprint: profile.CertificateThumbprint,
            powerAutomateEnvId: profile.PowerAutomateEnvId,
            appOverrides: profile.AppOverrides,
            homeAccountId: profile.HomeAccountId);
    }

    public async Task<ConnectionInfo> ConnectAsync(
        string profileId,
        ConnectionSecrets? runtimeSecrets = null,
        bool makeActive = true,
        CancellationToken ct = default)
    {
        var profile = _store.Get(profileId) ?? throw new UsageException($"找不到连接档案：{profileId}");
        if (runtimeSecrets is { HasAny: true } && !profile.PersistSecrets)
        {
            _memorySecrets[profile.Id] = runtimeSecrets;
        }

        var spec = BuildSpec(profile, runtimeSecrets);
        var session = await UnifiedDataverseSession.ConnectAsync(
            profile.Id,
            profile.Name,
            spec,
            _msal,
            persistCache: profile.PersistSecrets,
            onDeviceCode: null,
            preferredApiVersion: profile.LastApiVersion,
            ct: ct);

        if (_sessions.TryGetValue(profile.Id, out var old))
        {
            _sessions[profile.Id] = session;
            old.Dispose();
        }
        else
        {
            _sessions[profile.Id] = session;
        }

        _store.UpdateConnectionMetadata(profile.Id, session.Info, session.HomeAccountId);

        if (makeActive)
            SetActiveConnection(profile.Id);

        return session.Info;
    }

    /// <summary>
    /// 异步启动设备码登录：拿到设备码后立即返回前端展示，后台继续等待授权完成。
    /// </summary>
    public async Task<PendingDeviceCodeState> StartDeviceCodeConnectAsync(
        string profileId,
        bool makeActive = true,
        CancellationToken requestCt = default)
    {
        var profile = _store.Get(profileId) ?? throw new UsageException($"找不到连接档案：{profileId}");
        var spec = BuildSpec(profile);
        if (spec.AuthMode != AuthMode.DeviceCode)
            throw new UsageException("仅 DeviceCode 认证模式支持设备码登录接口。");

        CancelPendingDeviceCode();

        var cts = new CancellationTokenSource(TimeSpan.FromMinutes(10));
        var promptTcs = new TaskCompletionSource<DeviceCodePrompt>(TaskCreationOptions.RunContinuationsAsynchronously);
        var doneTcs = new TaskCompletionSource<ConnectionInfo>(TaskCreationOptions.RunContinuationsAsynchronously);

        lock (_stateLock)
        {
            _deviceCodeCts = cts;
            _deviceCodeState = new PendingDeviceCodeState(profileId, true, null, null, null, null);
        }

        _ = Task.Run(async () =>
        {
            try
            {
                var session = await UnifiedDataverseSession.ConnectAsync(
                    profile.Id,
                    profile.Name,
                    spec,
                    _msal,
                    persistCache: profile.PersistSecrets,
                    onDeviceCode: prompt =>
                    {
                        lock (_stateLock)
                            _deviceCodeState = new PendingDeviceCodeState(profileId, true, prompt, null, null, null);
                        promptTcs.TrySetResult(prompt);
                    },
                    preferredApiVersion: profile.LastApiVersion,
                    ct: cts.Token);

                if (_sessions.TryGetValue(profile.Id, out var old))
                {
                    _sessions[profile.Id] = session;
                    old.Dispose();
                }
                else
                {
                    _sessions[profile.Id] = session;
                }

                _store.UpdateConnectionMetadata(profile.Id, session.Info, session.HomeAccountId);
                if (makeActive) SetActiveConnection(profile.Id);

                lock (_stateLock)
                    _deviceCodeState = new PendingDeviceCodeState(profileId, false, null, null, null, session.Info);
                doneTcs.TrySetResult(session.Info);
            }
            catch (Exception ex)
            {
                var msg = ex is OperationCanceledException ? "设备码登录已取消或超时。" : ex.Message;
                var hint = ex is ConnectionFailedException cfe ? cfe.DiagnosticHint : null;
                lock (_stateLock)
                    _deviceCodeState = new PendingDeviceCodeState(profileId, false, null, msg, hint, null);
                promptTcs.TrySetException(ex);
                doneTcs.TrySetException(ex);
            }
        });

        var finished = await Task.WhenAny(promptTcs.Task, doneTcs.Task, Task.Delay(TimeSpan.FromSeconds(15), requestCt));
        if (finished == doneTcs.Task)
        {
            var info = await doneTcs.Task;
            return new PendingDeviceCodeState(profileId, false, null, null, null, info);
        }
        if (finished == promptTcs.Task)
        {
            var prompt = await promptTcs.Task;
            return new PendingDeviceCodeState(profileId, true, prompt, null, null, null);
        }

        throw new ConnectionFailedException(
            "等待获取设备码超时，请检查网络连接或云 Authority 配置。",
            "中国区 21Vianet 环境请选择 China (21Vianet 中国区)。");
    }

    public async Task<ConnectionInfo> TestSpecAsync(ConnectionSpec spec, CancellationToken ct = default)
    {
        using var session = await UnifiedDataverseSession.ConnectAsync(
            profileId: "test",
            profileName: "Test",
            spec: spec,
            msalBroker: _msal,
            persistCache: false,
            onDeviceCode: null,
            ct: ct);
        return session.Info;
    }

    public void SetActiveConnection(string? profileId)
    {
        ConnectionInfo? activeInfo = null;
        lock (_stateLock)
        {
            _activeConnectionId = profileId;
            if (!string.IsNullOrWhiteSpace(profileId) && _sessions.TryGetValue(profileId, out var session))
                activeInfo = session.Info;
        }
        _store.SetLastActiveConnectionId(profileId);
        ActiveConnectionChanged?.Invoke(new ActiveConnectionChangedEventArgs(profileId, activeInfo));
    }

    public void Disconnect(string profileId)
    {
        if (_sessions.TryRemove(profileId, out var session))
            session.Dispose();

        if (string.Equals(ActiveConnectionId, profileId, StringComparison.OrdinalIgnoreCase))
        {
            ActiveConnectionChanged?.Invoke(new ActiveConnectionChangedEventArgs(profileId, null));
        }
    }

    public async Task DisconnectAndClearTokenCacheAsync(string profileId)
    {
        var profile = _store.Get(profileId);
        Disconnect(profileId);
        if (profile is not null && !string.IsNullOrWhiteSpace(profile.HomeAccountId))
        {
            await _msal.ClearAccountCacheAsync(profile.HomeAccountId);
        }
    }

    private void CancelPendingDeviceCode()
    {
        CancellationTokenSource? old;
        lock (_stateLock)
        {
            old = _deviceCodeCts;
            _deviceCodeCts = null;
            _deviceCodeState = null;
        }
        if (old is not null)
        {
            try { old.Cancel(); } catch { }
            old.Dispose();
        }
    }

    private static string? FirstNonEmpty(params string?[] vals)
    {
        foreach (var v in vals)
            if (!string.IsNullOrWhiteSpace(v)) return v;
        return null;
    }

    public void Dispose()
    {
        CancelPendingDeviceCode();
        foreach (var s in _sessions.Values) s.Dispose();
        _sessions.Clear();
    }
}
