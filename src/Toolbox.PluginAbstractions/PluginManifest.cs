using System.Text.Json.Serialization;

namespace Toolbox.PluginAbstractions;

/// <summary>
/// 插件标准清单（对应每个工具根目录的 plugin.json）。
/// </summary>
public sealed record PluginManifest
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public string Category { get; init; } = "general";
    public string Version { get; init; } = "1.0.0";
    /// <summary>dotnet-inproc | node-worker | external-extension</summary>
    public string Runtime { get; init; } = "node-worker";
    public int Order { get; init; } = 100;
    public PluginConnectionRequirement Connection { get; init; } = new();
    public PluginEntrySpec? Entry { get; init; }
    public PluginUiSpec Ui { get; init; } = new();

    /// <summary>运行时解析出的插件物理根目录（不从 JSON 反序列化）。</summary>
    [JsonIgnore]
    public string? PluginDirectory { get; init; }
}

public sealed record PluginConnectionRequirement
{
    /// <summary>single | dual | none</summary>
    public string Mode { get; init; } = "single";

    /// <summary>支持的连接目标：dataverse-online / dataverse-op / power-automate-online</summary>
    public string[] Targets { get; init; } = [];

    /// <summary>是否允许向目标环境发起写操作；false 时宿主网关硬性拦截变更请求。</summary>
    public bool WriteAccess { get; init; }
}

public sealed record PluginEntrySpec
{
    public string? Command { get; init; }
    public string[] Args { get; init; } = [];
    public string HealthPath { get; init; } = "/";
    public string? MountPath { get; init; }
    public int? LegacyPort { get; init; }
    public string? WorkingDirectory { get; init; }
}

public sealed record PluginUiSpec
{
    public string Accent { get; init; } = "#2563eb";
    public string Icon { get; init; } = "tool";
    public string Tagline { get; init; } = string.Empty;
    public string Detail { get; init; } = string.Empty;
    public string[] Steps { get; init; } = [];
}
