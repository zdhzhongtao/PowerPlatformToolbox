using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Metadata;

namespace DvSec.Cli.Extract;

/// <summary>Dataverse 实体取值 → 快照库原始类型。所有转换集中在这里，避免各处各写一套。</summary>
/// <remarks>
/// 这里一律先拿 Attributes 里的原始 object 再按类型判断，**不直接 GetAttributeValue&lt;T&gt;**。
/// 原因：SDK 的 GetAttributeValue&lt;T&gt; 是硬转型，实际类型和 T 不一致时抛 InvalidCastException。
/// 真实环境里同一个逻辑字段可能返回 EntityReference，换个实体/换个查询又可能返回 Guid
/// （实测 systemuserroles.roleid 就出现过），硬转型会让整次抽取在某个环节整段失败。
/// </remarks>
public static class XrmValues
{
    public static string? Id(Entity entity, string attribute)
    {
        var fromAttribute = Raw(entity, attribute) switch
        {
            Guid g => Normalize(g),
            EntityReference er => Normalize(er.Id),
            string s when Guid.TryParse(s, out var parsed) => Normalize(parsed),
            _ => null
        };

        return fromAttribute ?? (entity.Id == Guid.Empty ? null : entity.Id.ToString("D"));
    }

    /// <summary>统一小写 GUID 字符串（D365 界面里也是这个形态）。</summary>
    public static string? Normalize(Guid? value)
        => value is null || value == Guid.Empty ? null : value.Value.ToString("D");

    public static string? RefId(Entity entity, string attribute)
        => Raw(entity, attribute) switch
        {
            EntityReference er => Normalize(er.Id),
            Guid g => Normalize(g),
            string s when Guid.TryParse(s, out var parsed) => Normalize(parsed),
            _ => null
        };

    public static int OptionSet(Entity entity, string attribute)
        => Raw(entity, attribute) switch
        {
            OptionSetValue osv => osv.Value,
            int i => i,
            bool b => b ? 1 : 0,
            string s when int.TryParse(s, out var parsed) => parsed,
            _ => 0
        };

    public static int Bool01(Entity entity, string attribute)
        => Raw(entity, attribute) switch
        {
            bool b => b ? 1 : 0,
            int i => i != 0 ? 1 : 0,
            string s when int.TryParse(s, out var parsed) => parsed != 0 ? 1 : 0,
            _ => 0
        };

    /// <summary>取原始值，不存在或为 null 时返回 null（不抛异常）。</summary>
    private static object? Raw(Entity entity, string attribute)
        => entity.Attributes.TryGetValue(attribute, out var value) ? value : null;

    /// <summary>objecttypecode 可能是 int / OptionSetValue / 字符串 / EntityName，逐个兜。</summary>
    public static int? IntOrNull(Entity entity, string attribute, Func<string, int?>? resolveLogicalName = null)
    {
        if (!entity.Attributes.TryGetValue(attribute, out var raw) || raw is null)
            return null;

        switch (raw)
        {
            case int i:
                return i;
            case OptionSetValue osv:
                return osv.Value;
            case EntityReference er:
                return null;
            default:
                var text = raw.ToString();
                if (string.IsNullOrWhiteSpace(text))
                    return null;
                if (int.TryParse(text, out var parsed))
                    return parsed;
                return resolveLogicalName?.Invoke(text);
        }
    }

    public static string? Label(Label? label)
        => label?.UserLocalizedLabel?.Label ?? label?.LocalizedLabels?.FirstOrDefault()?.Label;

    public static string? Trim(string? value)
        => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
