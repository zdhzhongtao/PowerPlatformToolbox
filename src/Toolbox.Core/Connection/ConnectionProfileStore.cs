using System.Text.Json;
using Toolbox.Core.Security;

namespace Toolbox.Core.Connection;

/// <summary>
/// 本地连接池持久化仓库（元数据明文 JSON，敏感凭据通过 Windows DPAPI 加密）。
/// </summary>
public sealed class ConnectionProfileStore
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly string _filePath;
    private readonly ISecretProtector _protector;
    private readonly object _lock = new();
    private StoreDocument _doc;

    public string DataDirectory { get; }

    public ConnectionProfileStore(string? dataDirectory = null, ISecretProtector? protector = null)
    {
        DataDirectory = ResolveDataDirectory(dataDirectory);
        Directory.CreateDirectory(DataDirectory);
        _filePath = Path.Combine(DataDirectory, "connections.json");
        _protector = protector ?? new DpapiSecretProtector();
        _doc = LoadInternal();
    }

    public static string ResolveDataDirectory(string? explicitDir = null)
    {
        if (!string.IsNullOrWhiteSpace(explicitDir))
            return Path.GetFullPath(explicitDir);

        var envDir = Environment.GetEnvironmentVariable("TOOLBOX_DATA_DIR");
        if (!string.IsNullOrWhiteSpace(envDir))
            return Path.GetFullPath(envDir);

        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (!string.IsNullOrWhiteSpace(localAppData))
            return Path.Combine(localAppData, "PowerPlatformToolbox");

        return Path.Combine(AppContext.BaseDirectory, ".toolbox-data");
    }

    public IReadOnlyList<ConnectionProfile> List()
    {
        lock (_lock)
        {
            return _doc.Profiles.ToList();
        }
    }

    public string? GetLastActiveConnectionId()
    {
        lock (_lock) return _doc.LastActiveConnectionId;
    }

    public void SetLastActiveConnectionId(string? id)
    {
        lock (_lock)
        {
            _doc = _doc with { LastActiveConnectionId = id };
            SaveInternal();
        }
    }

    public ConnectionProfile? Get(string id)
    {
        lock (_lock)
        {
            return _doc.Profiles.FirstOrDefault(p => string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase));
        }
    }

    public ConnectionProfile Upsert(ConnectionProfile profile, ConnectionSecrets? newSecrets = null, bool clearSavedSecrets = false)
    {
        lock (_lock)
        {
            var existingIdx = _doc.Profiles.FindIndex(p => string.Equals(p.Id, profile.Id, StringComparison.OrdinalIgnoreCase));
            var existing = existingIdx >= 0 ? _doc.Profiles[existingIdx] : null;

            string? encrypted = existing?.EncryptedSecrets;
            if (!profile.PersistSecrets || clearSavedSecrets)
            {
                encrypted = null;
            }
            else if (newSecrets is { HasAny: true })
            {
                var existingSecrets = existing is not null ? UnprotectSecrets(existing) : null;
                var merged = new ConnectionSecrets(
                    ClientSecret: FirstNonEmpty(newSecrets.ClientSecret, existingSecrets?.ClientSecret),
                    Password: FirstNonEmpty(newSecrets.Password, existingSecrets?.Password),
                    RawConnectionString: FirstNonEmpty(newSecrets.RawConnectionString, existingSecrets?.RawConnectionString),
                    CertificatePassword: FirstNonEmpty(newSecrets.CertificatePassword, existingSecrets?.CertificatePassword),
                    AccessToken: FirstNonEmpty(newSecrets.AccessToken, existingSecrets?.AccessToken));
                encrypted = ProtectSecrets(merged);
            }

            var stored = profile with
            {
                EncryptedSecrets = encrypted,
                CreatedAt = existing?.CreatedAt ?? profile.CreatedAt
            };

            var list = _doc.Profiles.ToList();
            if (existingIdx >= 0) list[existingIdx] = stored;
            else list.Add(stored);

            _doc = _doc with { Profiles = list };
            SaveInternal();
            return stored;
        }
    }

    public void UpdateConnectionMetadata(string id, ConnectionInfo info, string? homeAccountId = null)
    {
        lock (_lock)
        {
            var idx = _doc.Profiles.FindIndex(p => string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase));
            if (idx < 0) return;
            var cur = _doc.Profiles[idx];
            var updated = cur with
            {
                LastConnectedAt = info.ConnectedAt,
                LastOrgFriendlyName = info.OrganizationName,
                LastApiVersion = info.DetectedApiVersion,
                LastUserDisplayName = info.UserDisplayName,
                HomeAccountId = !string.IsNullOrWhiteSpace(homeAccountId) ? homeAccountId : cur.HomeAccountId
            };
            var list = _doc.Profiles.ToList();
            list[idx] = updated;
            _doc = _doc with { Profiles = list };
            SaveInternal();
        }
    }

    public bool Delete(string id)
    {
        lock (_lock)
        {
            var list = _doc.Profiles.Where(p => !string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase)).ToList();
            if (list.Count == _doc.Profiles.Count) return false;
            var lastActive = string.Equals(_doc.LastActiveConnectionId, id, StringComparison.OrdinalIgnoreCase)
                ? null
                : _doc.LastActiveConnectionId;
            _doc = _doc with { Profiles = list, LastActiveConnectionId = lastActive };
            SaveInternal();
            return true;
        }
    }

    public ConnectionSecrets? UnprotectSecrets(ConnectionProfile profile)
    {
        if (string.IsNullOrWhiteSpace(profile.EncryptedSecrets))
            return null;
        try
        {
            var json = _protector.Unprotect(profile.EncryptedSecrets);
            return JsonSerializer.Deserialize<ConnectionSecrets>(json, JsonOpts);
        }
        catch
        {
            return null;
        }
    }

    private string? ProtectSecrets(ConnectionSecrets secrets)
    {
        if (!secrets.HasAny) return null;
        var json = JsonSerializer.Serialize(secrets, JsonOpts);
        return _protector.Protect(json);
    }

    private StoreDocument LoadInternal()
    {
        try
        {
            if (!File.Exists(_filePath))
                return new StoreDocument();
            var json = File.ReadAllText(_filePath);
            return JsonSerializer.Deserialize<StoreDocument>(json, JsonOpts) ?? new StoreDocument();
        }
        catch
        {
            return new StoreDocument();
        }
    }

    private void SaveInternal()
    {
        var tmp = _filePath + ".tmp";
        var json = JsonSerializer.Serialize(_doc, JsonOpts);
        File.WriteAllText(tmp, json);
        File.Move(tmp, _filePath, overwrite: true);
    }

    private static string? FirstNonEmpty(string? a, string? b)
        => !string.IsNullOrWhiteSpace(a) ? a : (!string.IsNullOrWhiteSpace(b) ? b : null);

    private sealed record StoreDocument
    {
        public int Version { get; init; } = 1;
        public string? LastActiveConnectionId { get; init; }
        public List<ConnectionProfile> Profiles { get; init; } = [];
    }
}
