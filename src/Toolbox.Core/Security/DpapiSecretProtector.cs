using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;

namespace Toolbox.Core.Security;

public interface ISecretProtector
{
    string Protect(string plaintext);
    string Unprotect(string protectedText);
}

/// <summary>
/// 基于 Windows DPAPI (CurrentUser) 的本机凭据加密器。
/// 加密后的密文仅当前 Windows 登录用户在同一台机器上可解密。
/// </summary>
public sealed class DpapiSecretProtector : ISecretProtector
{
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("PowerPlatformToolbox.DPAPI.v1");

    public string Protect(string plaintext)
    {
        if (string.IsNullOrEmpty(plaintext))
            return string.Empty;

        var bytes = Encoding.UTF8.GetBytes(plaintext);
        if (OperatingSystem.IsWindows())
        {
            var protectedBytes = ProtectWindows(bytes);
            return "dpapi:" + Convert.ToBase64String(protectedBytes);
        }

        throw new PlatformNotSupportedException("当前仅支持在 Windows 平台使用 DPAPI 持久化加密凭据。");
    }

    public string Unprotect(string protectedText)
    {
        if (string.IsNullOrEmpty(protectedText))
            return string.Empty;

        if (!protectedText.StartsWith("dpapi:", StringComparison.Ordinal))
            throw new CryptographicException("无效的加密凭据格式。");

        var raw = Convert.FromBase64String(protectedText["dpapi:".Length..]);
        if (OperatingSystem.IsWindows())
        {
            var plainBytes = UnprotectWindows(raw);
            return Encoding.UTF8.GetString(plainBytes);
        }

        throw new PlatformNotSupportedException("当前仅支持在 Windows 平台使用 DPAPI 解密凭据。");
    }

    [SupportedOSPlatform("windows")]
    private static byte[] ProtectWindows(byte[] bytes)
        => ProtectedData.Protect(bytes, Entropy, DataProtectionScope.CurrentUser);

    [SupportedOSPlatform("windows")]
    private static byte[] UnprotectWindows(byte[] bytes)
        => ProtectedData.Unprotect(bytes, Entropy, DataProtectionScope.CurrentUser);
}
