using System.Text.Json.Serialization;

namespace Toolbox.Core.Connection;

/// <summary>
/// 持久化在连接管理器中的环境档案（不含明文敏感凭据）。
/// </summary>
public sealed record ConnectionProfile
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    /// <summary>DEV | UAT | PRD | OP | CUSTOM</summary>
    public string EnvironmentTag { get; init; } = "DEV";
    public string AccentColor { get; init; } = "#2563eb";
    public required string OrgUrl { get; init; }
    public string AuthMode { get; init; } = "interactive";
    public string Cloud { get; init; } = "auto";
    public string? Authority { get; init; }
    public string? TenantId { get; init; }
    public string? ClientId { get; init; }
    public string? Username { get; init; }
    public string? Domain { get; init; }
    public bool UseDefaultCredentials { get; init; }
    public bool TrustSelfSignedCert { get; init; }
    public string? AdfsAuthority { get; init; }
    public string? CertificatePath { get; init; }
    public string? CertificateThumbprint { get; init; }
    public string? PowerAutomateEnvId { get; init; }
    public Dictionary<string, string>? AppOverrides { get; init; }

    /// <summary>MSAL 上次登录成功绑定的账号标识，用于同账号静默复换多资源 Token。</summary>
    public string? HomeAccountId { get; init; }

    /// <summary>是否使用 Windows DPAPI 持久化保存密码/密钥/连接串；false 时仅驻留内存。</summary>
    public bool PersistSecrets { get; init; } = true;

    /// <summary>DPAPI 加密后的 JSON 载荷（ConnectionSecrets）。对外 API 始终隐藏。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? EncryptedSecrets { get; init; }

    public DateTimeOffset CreatedAt { get; init; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? LastConnectedAt { get; init; }
    public string? LastOrgFriendlyName { get; init; }
    public string? LastApiVersion { get; init; }
    public string? LastUserDisplayName { get; init; }

    /// <summary>返回面向 UI / 插件的安全视图，绝不包含密文或密钥。</summary>
    public ConnectionProfileView ToSafeView(bool isConnected, bool isActive, bool hasSavedSecrets, ConnectionInfo? liveInfo = null)
    {
        var isOnPrem = AuthModeText.Parse(AuthMode) is Connection.AuthMode.Ad or Connection.AuthMode.Ifd
                       || (!CloudProfile.IsLikelyOnlineUrl(OrgUrl) && AuthModeText.Parse(AuthMode) != Connection.AuthMode.Interactive);
        return new ConnectionProfileView(
            Id: Id,
            Name: Name,
            EnvironmentTag: EnvironmentTag,
            AccentColor: AccentColor,
            OrgUrl: OrgUrl,
            AuthMode: AuthMode,
            AuthModeLabel: AuthModeText.Describe(AuthModeText.Parse(AuthMode)),
            Cloud: Cloud,
            EnvironmentType: liveInfo?.EnvironmentType ?? (isOnPrem ? "OnPremises" : "Online"),
            Authority: Authority,
            TenantId: TenantId,
            ClientId: ClientId,
            Username: Username,
            Domain: Domain,
            UseDefaultCredentials: UseDefaultCredentials,
            TrustSelfSignedCert: TrustSelfSignedCert,
            AdfsAuthority: AdfsAuthority,
            CertificatePath: CertificatePath,
            CertificateThumbprint: CertificateThumbprint,
            PowerAutomateEnvId: PowerAutomateEnvId,
            AppOverrides: AppOverrides,
            PersistSecrets: PersistSecrets,
            HasSavedSecrets: hasSavedSecrets,
            IsConnected: isConnected,
            IsActive: isActive,
            LastConnectedAt: LastConnectedAt,
            LastOrgFriendlyName: liveInfo?.OrganizationName ?? LastOrgFriendlyName,
            LastApiVersion: liveInfo?.DetectedApiVersion ?? LastApiVersion,
            LastUserDisplayName: liveInfo?.UserDisplayName ?? LastUserDisplayName,
            LiveInfo: liveInfo);
    }
}

/// <summary>仅在内存或 DPAPI 加密块中存在的敏感凭据。</summary>
public sealed record ConnectionSecrets(
    string? ClientSecret = null,
    string? Password = null,
    string? RawConnectionString = null,
    string? CertificatePassword = null,
    string? AccessToken = null)
{
    public bool HasAny =>
        !string.IsNullOrWhiteSpace(ClientSecret)
        || !string.IsNullOrWhiteSpace(Password)
        || !string.IsNullOrWhiteSpace(RawConnectionString)
        || !string.IsNullOrWhiteSpace(CertificatePassword)
        || !string.IsNullOrWhiteSpace(AccessToken);
}

public sealed record ConnectionInfo(
    string ProfileId,
    string ProfileName,
    string OrgUrl,
    string EnvironmentType,
    string CloudKey,
    string CloudName,
    string AuthMode,
    string AuthModeLabel,
    string DetectedApiVersion,
    Guid OrganizationId,
    string OrganizationName,
    Guid UserId,
    Guid BusinessUnitId,
    string UserDisplayName,
    string? PowerAutomateEnvId,
    DateTimeOffset ConnectedAt);

public sealed record ConnectionProfileView(
    string Id,
    string Name,
    string EnvironmentTag,
    string AccentColor,
    string OrgUrl,
    string AuthMode,
    string AuthModeLabel,
    string Cloud,
    string EnvironmentType,
    string? Authority,
    string? TenantId,
    string? ClientId,
    string? Username,
    string? Domain,
    bool UseDefaultCredentials,
    bool TrustSelfSignedCert,
    string? AdfsAuthority,
    string? CertificatePath,
    string? CertificateThumbprint,
    string? PowerAutomateEnvId,
    Dictionary<string, string>? AppOverrides,
    bool PersistSecrets,
    bool HasSavedSecrets,
    bool IsConnected,
    bool IsActive,
    DateTimeOffset? LastConnectedAt,
    string? LastOrgFriendlyName,
    string? LastApiVersion,
    string? LastUserDisplayName,
    ConnectionInfo? LiveInfo);
