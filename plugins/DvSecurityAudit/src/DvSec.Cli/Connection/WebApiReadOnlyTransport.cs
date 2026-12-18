using System.Net;
using System.Text.Json;
using System.Xml.Linq;
using Microsoft.Crm.Sdk.Messages;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Messages;
using Microsoft.Xrm.Sdk.Metadata;
using Microsoft.Xrm.Sdk.Query;

namespace DvSec.Cli.Connection;

/// <summary>
/// 抽象只读传输层：允许 ReadOnlyService 透明运行在 ServiceClient (Online) 或统一 Web API (Online + OP AD/IFD) 之上。
/// </summary>
public interface IReadOnlyDataverseTransport : IDisposable
{
    bool IsReady { get; }
    string? ConnectedOrgFriendlyName { get; }
    string? ConnectedOrgUniqueName { get; }
    string? ConnectedOrgVersion { get; }
    Uri? ConnectedOrgUriActual { get; }
    Guid? ConnectedOrganizationId { get; }

    Entity Retrieve(string entityName, Guid id, ColumnSet columns);
    EntityCollection RetrieveMultiple(QueryBase query);
    OrganizationResponse Execute(OrganizationRequest request);
}

/// <summary>
/// 基于 Dataverse Web API (v8.2~v9.2) 的只读传输实现，使 DvSecurityAudit 能够同时支持 Online 与 On-Premises (AD/IFD)。
/// </summary>
public sealed class WebApiReadOnlyTransport : IReadOnlyDataverseTransport
{
    private static readonly Dictionary<string, string> KnownEntitySets = new(StringComparer.OrdinalIgnoreCase)
    {
        ["systemuser"] = "systemusers",
        ["businessunit"] = "businessunits",
        ["team"] = "teams",
        ["role"] = "roles",
        ["privilege"] = "privileges",
        ["roleprivileges"] = "roleprivilegescollection",
        ["systemuserroles"] = "systemuserrolescollection",
        ["teamroles"] = "teamrolescollection",
        ["teammembership"] = "teammembershipscollection",
        ["privilegeobjecttypecodes"] = "privilegeobjecttypecodes"
    };

    private static readonly IReadOnlyDictionary<string, string> AnnotationsHeader =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["Prefer"] = "odata.include-annotations=\"*\""
        };

    private readonly Func<HttpMethod, string, IReadOnlyDictionary<string, string>?, CancellationToken, Task<HttpResponseMessage>> _sendAsync;

    public bool IsReady => true;
    public string? ConnectedOrgFriendlyName { get; }
    public string? ConnectedOrgUniqueName { get; }
    public string? ConnectedOrgVersion { get; private set; }
    public Uri? ConnectedOrgUriActual { get; }
    public Guid? ConnectedOrganizationId { get; }

    public WebApiReadOnlyTransport(
        string orgUrl,
        string? orgName,
        Guid organizationId,
        string? apiVersion,
        Func<HttpMethod, string, IReadOnlyDictionary<string, string>?, CancellationToken, Task<HttpResponseMessage>> sendAsync)
    {
        ConnectedOrgUriActual = new Uri(orgUrl);
        ConnectedOrgFriendlyName = orgName;
        ConnectedOrgUniqueName = orgName;
        ConnectedOrganizationId = organizationId;
        ConnectedOrgVersion = apiVersion;
        _sendAsync = sendAsync;
    }

    public Entity Retrieve(string entityName, Guid id, ColumnSet columns)
    {
        var setName = ResolveEntitySet(entityName);
        var select = columns.AllColumns || columns.Columns.Count == 0
            ? string.Empty
            : "?$select=" + string.Join(',', columns.Columns.Select(c => ToODataSelectColumn(entityName, c)));

        var path = $"{setName}({id:D}){select}";
        using var doc = SendJson(path, includeAnnotations: true);
        return ParseEntity(entityName, doc.RootElement);
    }

    public EntityCollection RetrieveMultiple(QueryBase query)
    {
        if (query is not FetchExpression fe)
            throw new NotSupportedException($"WebApiReadOnlyTransport 仅支持 FetchExpression，收到 {query.GetType().Name}。");

        var entityName = ExtractFetchEntityName(fe.Query);
        var setName = ResolveEntitySet(entityName);
        var path = $"{setName}?fetchXml={Uri.EscapeDataString(fe.Query)}";

        using var doc = SendJson(path, includeAnnotations: true);
        var root = doc.RootElement;
        var ec = new EntityCollection { EntityName = entityName };

        if (root.TryGetProperty("value", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in arr.EnumerateArray())
            {
                ec.Entities.Add(ParseEntity(entityName, item));
            }
        }

        if (root.TryGetProperty("@Microsoft.Dynamics.CRM.morerecords", out var more) && more.ValueKind == JsonValueKind.True)
            ec.MoreRecords = true;

        if (root.TryGetProperty("@Microsoft.Dynamics.CRM.fetchxmlpagingcookie", out var cookieProp))
        {
            var rawCookie = cookieProp.GetString();
            if (!string.IsNullOrEmpty(rawCookie))
            {
                ec.PagingCookie = ExtractInnerPagingCookie(rawCookie);
                ec.MoreRecords = true;
            }
        }

        return ec;
    }

    public OrganizationResponse Execute(OrganizationRequest request)
    {
        if (request is WhoAmIRequest)
        {
            using var doc = SendJson("WhoAmI");
            var r = new WhoAmIResponse();
            r.Results["UserId"] = GetGuid(doc.RootElement, "UserId");
            r.Results["BusinessUnitId"] = GetGuid(doc.RootElement, "BusinessUnitId");
            r.Results["OrganizationId"] = GetGuid(doc.RootElement, "OrganizationId");
            return r;
        }

        if (request is RetrieveVersionRequest)
        {
            using var doc = SendJson("RetrieveVersion");
            var ver = doc.RootElement.TryGetProperty("Version", out var v) ? v.GetString() ?? "" : "";
            ConnectedOrgVersion = ver;
            var r = new RetrieveVersionResponse();
            r.Results["Version"] = ver;
            return r;
        }

        if (request is RetrieveAllEntitiesRequest)
        {
            using var doc = SendJson("EntityDefinitions?$select=ObjectTypeCode,LogicalName,SchemaName,DisplayName,IsCustomEntity,IsActivity");
            var list = new List<EntityMetadata>();
            if (doc.RootElement.TryGetProperty("value", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in arr.EnumerateArray())
                {
                    var em = new EntityMetadata();
                    SetPrivateProp(em, "ObjectTypeCode", item.TryGetProperty("ObjectTypeCode", out var otc) && otc.TryGetInt32(out var otcInt) ? otcInt : (int?)null);
                    em.LogicalName = item.TryGetProperty("LogicalName", out var ln) ? ln.GetString() : null;
                    em.SchemaName = item.TryGetProperty("SchemaName", out var sn) ? sn.GetString() : null;
                    if (item.TryGetProperty("IsCustomEntity", out var ic) && ic.ValueKind is JsonValueKind.True or JsonValueKind.False)
                        SetPrivateProp(em, "IsCustomEntity", ic.GetBoolean());
                    if (item.TryGetProperty("IsActivity", out var ia) && ia.ValueKind is JsonValueKind.True or JsonValueKind.False)
                        SetPrivateProp(em, "IsActivity", ia.GetBoolean());
                    if (item.TryGetProperty("DisplayName", out var dn) && dn.ValueKind == JsonValueKind.Object)
                    {
                        var labelText = TryReadUserLocalizedLabel(dn);
                        if (!string.IsNullOrWhiteSpace(labelText))
                            em.DisplayName = new Label(new LocalizedLabel(labelText, 1033), new[] { new LocalizedLabel(labelText, 1033) });
                    }
                    list.Add(em);
                }
            }
            var r = new RetrieveAllEntitiesResponse();
            r.Results["EntityMetadata"] = list.ToArray();
            return r;
        }

        throw new NotSupportedException($"WebApiReadOnlyTransport 暂不支持请求：{request.RequestName}");
    }

    private JsonDocument SendJson(string relativePath, bool includeAnnotations = false)
    {
        var headers = includeAnnotations ? AnnotationsHeader : null;

        using var resp = _sendAsync(HttpMethod.Get, relativePath, headers, CancellationToken.None).GetAwaiter().GetResult();
        if (!resp.IsSuccessStatusCode)
        {
            var body = resp.Content.ReadAsStringAsync().GetAwaiter().GetResult();
            throw new InvalidOperationException($"Dataverse Web API 返回 HTTP {(int)resp.StatusCode} {resp.StatusCode} ({relativePath}): {(body.Length > 400 ? body[..400] : body)}");
        }

        using var stream = resp.Content.ReadAsStreamAsync(CancellationToken.None).GetAwaiter().GetResult();
        return JsonDocument.Parse(stream);
    }

    private static Entity ParseEntity(string entityName, JsonElement obj)
    {
        var entity = new Entity(entityName);
        var formatted = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var lookupTypes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        foreach (var prop in obj.EnumerateObject())
        {
            if (prop.Name.EndsWith("@OData.Community.Display.V1.FormattedValue", StringComparison.OrdinalIgnoreCase))
            {
                var baseKey = prop.Name[..prop.Name.IndexOf('@')];
                formatted[NormalizeLookupName(baseKey)] = prop.Value.GetString() ?? "";
            }
            else if (prop.Name.EndsWith("@Microsoft.Dynamics.CRM.lookuplogicalname", StringComparison.OrdinalIgnoreCase))
            {
                var baseKey = prop.Name[..prop.Name.IndexOf('@')];
                lookupTypes[NormalizeLookupName(baseKey)] = prop.Value.GetString() ?? "";
            }
        }

        foreach (var prop in obj.EnumerateObject())
        {
            if (prop.Name.StartsWith('@') || prop.Name.Contains('@'))
                continue;

            var name = prop.Name;
            var val = prop.Value;
            if (val.ValueKind == JsonValueKind.Null) continue;

            // 别名列（如 FetchXML link-entity 别名 "r.name" -> "r_x002e_name"）
            if (name.Contains("_x002e_", StringComparison.OrdinalIgnoreCase))
            {
                var unescaped = name.Replace("_x002e_", ".", StringComparison.OrdinalIgnoreCase);
                var dot = unescaped.IndexOf('.');
                var alias = unescaped[..dot];
                var attr = unescaped[(dot + 1)..];
                var rawVal = ConvertScalar(val, attr, lookupTypes, formatted);
                entity[unescaped] = new AliasedValue(alias, attr, rawVal);
                if (formatted.TryGetValue(name, out var fv)) entity.FormattedValues[unescaped] = fv;
                continue;
            }

            // Lookup 列：_xxx_value -> EntityReference("...", guid)
            if (name.StartsWith('_') && name.EndsWith("_value", StringComparison.OrdinalIgnoreCase) && name.Length > 7)
            {
                var logical = name[1..^6];
                if (val.ValueKind == JsonValueKind.String && Guid.TryParse(val.GetString(), out var g))
                {
                    var targetLogical = lookupTypes.GetValueOrDefault(logical) ?? "";
                    var er = new EntityReference(targetLogical, g);
                    if (formatted.TryGetValue(logical, out var fv)) er.Name = fv;
                    entity[logical] = er;
                }
                continue;
            }

            // 主键
            if (name.Equals(entityName + "id", StringComparison.OrdinalIgnoreCase)
                && val.ValueKind == JsonValueKind.String && Guid.TryParse(val.GetString(), out var pk))
            {
                entity.Id = pk;
                entity[name] = pk;
                continue;
            }

            var converted = ConvertScalar(val, name, lookupTypes, formatted);
            if (converted is not null)
            {
                entity[name] = converted;
                if (formatted.TryGetValue(name, out var fv)) entity.FormattedValues[name] = fv;
            }
        }

        return entity;
    }

    private static object? ConvertScalar(
        JsonElement val,
        string attrName,
        Dictionary<string, string> lookupTypes,
        Dictionary<string, string> formatted)
    {
        switch (val.ValueKind)
        {
            case JsonValueKind.String:
                var s = val.GetString()!;
                if (Guid.TryParse(s, out var g)) return g;
                return s;
            case JsonValueKind.True: return true;
            case JsonValueKind.False: return false;
            case JsonValueKind.Number:
                if (val.TryGetInt32(out var i32))
                {
                    // FetchXML 聚合计数（alias="cnt"）保留为 int，其他带 FormattedValue 或枚举类字段转 OptionSetValue
                    if (attrName.Equals("cnt", StringComparison.OrdinalIgnoreCase)
                        || attrName.Equals("privilegedepthmask", StringComparison.OrdinalIgnoreCase)
                        || attrName.Equals("objecttypecode", StringComparison.OrdinalIgnoreCase))
                        return i32;

                    if (attrName.Equals("accessright", StringComparison.OrdinalIgnoreCase)
                        || attrName.Equals("teamtype", StringComparison.OrdinalIgnoreCase)
                        || attrName.Equals("accessmode", StringComparison.OrdinalIgnoreCase)
                        || formatted.ContainsKey(attrName))
                        return new OptionSetValue(i32);

                    return i32;
                }
                if (val.TryGetInt64(out var i64)) return i64;
                if (val.TryGetDecimal(out var dec)) return dec;
                return val.GetDouble();
            default:
                return val.GetRawText();
        }
    }

    private static string NormalizeLookupName(string key)
        => key.StartsWith('_') && key.EndsWith("_value", StringComparison.OrdinalIgnoreCase) && key.Length > 7
            ? key[1..^6]
            : key;

    private static string ResolveEntitySet(string entityName)
        => KnownEntitySets.TryGetValue(entityName, out var set) ? set : entityName.ToLowerInvariant() + "s";

    private static string ToODataSelectColumn(string entityName, string column)
    {
        if (column.Equals("businessunitid", StringComparison.OrdinalIgnoreCase) && !entityName.Equals("businessunit", StringComparison.OrdinalIgnoreCase))
            return "_businessunitid_value";
        if (column.Equals("parentbusinessunitid", StringComparison.OrdinalIgnoreCase))
            return "_parentbusinessunitid_value";
        if (column.Equals("parentrootroleid", StringComparison.OrdinalIgnoreCase))
            return "_parentrootroleid_value";
        return column;
    }

    private static string ExtractFetchEntityName(string fetchXml)
    {
        var doc = XDocument.Parse(fetchXml);
        var entityEl = doc.Root?.Element("entity");
        var name = entityEl?.Attribute("name")?.Value;
        if (string.IsNullOrWhiteSpace(name))
            throw new InvalidOperationException("无法从 FetchXML 解析实体名。");
        return name;
    }

    private static string ExtractInnerPagingCookie(string rawCookie)
    {
        try
        {
            // Web API 返回格式类似: <cookie page="1"><roleid .../></cookie> 或带 pagingcookie="..." 的外层 XML
            var outer = XDocument.Parse(rawCookie);
            var attr = outer.Root?.Attribute("pagingcookie")?.Value;
            if (!string.IsNullOrEmpty(attr))
            {
                return WebUtility.UrlDecode(WebUtility.UrlDecode(attr));
            }
        }
        catch { }
        return rawCookie;
    }

    private static Guid GetGuid(JsonElement root, string prop)
        => root.TryGetProperty(prop, out var p) && Guid.TryParse(p.GetString(), out var g) ? g : Guid.Empty;

    private static string? TryReadUserLocalizedLabel(JsonElement labelObj)
    {
        if (labelObj.TryGetProperty("UserLocalizedLabel", out var ull) && ull.ValueKind == JsonValueKind.Object
            && ull.TryGetProperty("Label", out var lbl) && lbl.ValueKind == JsonValueKind.String)
            return lbl.GetString();

        if (labelObj.TryGetProperty("LocalizedLabels", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in arr.EnumerateArray())
            {
                if (item.TryGetProperty("Label", out var l) && l.ValueKind == JsonValueKind.String)
                    return l.GetString();
            }
        }
        return null;
    }

    private static void SetPrivateProp(object target, string propName, object? value)
    {
        var prop = target.GetType().GetProperty(propName);
        if (prop is not null && prop.CanWrite)
            prop.SetValue(target, value);
    }

    public void Dispose() { }
}
