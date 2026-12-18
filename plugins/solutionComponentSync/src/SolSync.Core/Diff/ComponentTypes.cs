using SolSync.Core.Dataverse;

namespace SolSync.Core.Diff;

/// <summary>
/// Dataverse Solution 组件类型静态字典、纯实体子组件严格白名单及 Command / Ribbon 防漏规则。
/// </summary>
public static class ComponentTypes
{
    public const int Entity = 1;
    public const int Attribute = 2;
    public const int OptionSet = 9;
    public const int EntityRelationship = 10;
    public const int EntityKey = 14;
    public const int Role = 20;
    public const int Form = 24;
    public const int SavedQuery = 26;
    public const int Workflow = 29;
    public const int Report = 31;
    public const int EmailTemplate = 36;
    public const int DuplicateRule = 44;
    public const int RibbonCustomization = 50;
    public const int RibbonRule = 52;
    public const int RibbonTabToCommandMap = 53;
    public const int RibbonDiff = 55;
    public const int SavedQueryVisualization = 59;
    public const int SystemForm = 60;
    public const int WebResource = 61;
    public const int SiteMap = 62;
    public const int HierarchyRule = 64;
    public const int CustomControl = 66;
    public const int FieldSecurityProfile = 70;
    public const int AppModule = 80;
    public const int PluginType = 90;
    public const int PluginAssembly = 91;
    public const int SdkMessageProcessingStep = 92;
    public const int SdkMessageProcessingStepImage = 93;
    public const int ServiceEndpoint = 95;
    public const int CanvasApp = 300;
    public const int Connector = 371;
    public const int ConnectorAlt = 372;
    public const int EnvironmentVariableDefinition = 380;
    public const int EnvironmentVariableValue = 381;

    /// <summary>
    /// 【严格白名单】只有这 8 类纯实体元数据子组件，在明确解析出所属实体且主包该实体 rootcomponentbehavior == 0 时，
    /// 才允许归入 COVERED_BY_ROOT 折叠区。
    /// Command 按钮（appaction*）与 RibbonCustomization(50) 绝对不在此列！
    /// </summary>
    public static readonly IReadOnlySet<int> PureEntitySubcomponentTypes = new HashSet<int>
    {
        Attribute,               // 2  字段/列
        EntityRelationship,      // 10 实体关系
        EntityKey,               // 14 备用键
        Form,                    // 24 旧表单
        SavedQuery,              // 26 系统视图
        SavedQueryVisualization, // 59 图表
        SystemForm,              // 60 系统表单
        HierarchyRule            // 64 层级规则
    };

    /// <summary>经典 Ribbon 相关组件类型（永不折叠）。</summary>
    public static readonly IReadOnlySet<int> ClassicRibbonTypes = new HashSet<int>
    {
        RibbonCustomization,   // 50
        RibbonRule,            // 52
        RibbonTabToCommandMap, // 53
        RibbonDiff             // 55
    };

    /// <summary>Online 新版命令栏按钮动态实体名（通过 solutioncomponentdefinitions 识别，永不折叠）。</summary>
    public static readonly IReadOnlySet<string> ModernCommandLogicalNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "appaction",
        "appactionrule",
        "appactionset"
    };

    private static readonly IReadOnlyDictionary<int, (string Name, string LogicalName)> StaticCatalog =
        new Dictionary<int, (string, string)>
        {
            [1] = ("实体 / 表 (Entity)", "entity"),
            [2] = ("字段 / 列 (Attribute)", "attribute"),
            [3] = ("关系 (Relationship)", "relationship"),
            [9] = ("全局选项集 (OptionSet)", "optionset"),
            [10] = ("实体关系 (EntityRelationship)", "entityrelationship"),
            [14] = ("备用键 (EntityKey)", "entitykey"),
            [20] = ("安全角色 (Role)", "role"),
            [24] = ("传统表单 (Form)", "form"),
            [26] = ("系统视图 (SavedQuery)", "savedquery"),
            [29] = ("流程 / Cloud Flow (Workflow)", "workflow"),
            [31] = ("报表 (Report)", "report"),
            [36] = ("邮件模板 (EmailTemplate)", "template"),
            [44] = ("重复检测规则 (DuplicateRule)", "duplicaterule"),
            [48] = ("实体映射 (EntityMap)", "entitymap"),
            [49] = ("字段映射 (AttributeMap)", "attributemap"),
            [50] = ("Ribbon 按钮自定义 (RibbonCustomization)", "ribboncustomization"),
            [52] = ("Ribbon 规则 (RibbonRule)", "ribbonrule"),
            [53] = ("Ribbon 映射 (RibbonTabToCommandMap)", "ribbontabtocommandmap"),
            [55] = ("Ribbon 差异 (RibbonDiff)", "ribbondiff"),
            [59] = ("图表 (Chart)", "savedqueryvisualization"),
            [60] = ("系统表单 (SystemForm)", "systemform"),
            [61] = ("Web 资源 (WebResource)", "webresource"),
            [62] = ("站点地图 (SiteMap)", "sitemap"),
            [63] = ("连接角色 (ConnectionRole)", "connectionrole"),
            [64] = ("层级规则 (HierarchyRule)", "hierarchyrule"),
            [65] = ("层级规则 (HierarchyRule)", "hierarchyrule"),
            [66] = ("自定义控件 (CustomControl)", "customcontrol"),
            [68] = ("控件默认配置 (CustomControlDefaultConfig)", "customcontroldefaultconfig"),
            [70] = ("字段安全配置文件 (FieldSecurityProfile)", "fieldsecurityprofile"),
            [71] = ("字段权限 (FieldPermission)", "fieldpermission"),
            [80] = ("模型驱动应用 (AppModule)", "appmodule"),
            [90] = ("插件类型 (PluginType)", "plugintype"),
            [91] = ("插件程序集 (PluginAssembly)", "pluginassembly"),
            [92] = ("插件步骤 (SdkMessageProcessingStep)", "sdkmessageprocessingstep"),
            [93] = ("插件步骤映像 (SdkMessageProcessingStepImage)", "sdkmessageprocessingstepimage"),
            [95] = ("服务端点 (ServiceEndpoint)", "serviceendpoint"),
            [150] = ("路由规则 (RoutingRule)", "routingrule"),
            [152] = ("SLA", "sla"),
            [154] = ("转换规则 (ConvertRule)", "convertrule"),
            [161] = ("移动脱机配置文件 (MobileOfflineProfile)", "mobileofflineprofile"),
            [300] = ("画布应用 / 组件库 (CanvasApp)", "canvasapp"),
            [371] = ("自定义连接器 (Connector)", "connector"),
            [372] = ("自定义连接器 (Connector)", "connector"),
            [380] = ("环境变量定义 (EnvironmentVariableDefinition)", "environmentvariabledefinition"),
            [381] = ("环境变量值 (EnvironmentVariableValue)", "environmentvariablevalue"),
            [401] = ("AI 模型 (AIProject)", "msdyn_aimodel"),
            [402] = ("AI 配置 (AIConfiguration)", "msdyn_aiconfiguration"),
            [430] = ("实体分析配置 (EntityAnalyticsConfig)", "entityanalyticsconfig"),
            [431] = ("字段图像配置 (AttributeImageConfig)", "attributeimageconfig"),
            [432] = ("实体图像配置 (EntityImageConfig)", "entityimageconfig")
        };

    private static readonly IReadOnlyDictionary<string, string> DynamicFriendlyTypeNames =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["appaction"] = "Command 按钮 (App Action)",
            ["appactionrule"] = "Command 按钮规则 (App Action Rule)",
            ["appactionset"] = "Command 按钮集 (App Action Set)",
            ["connectionreference"] = "连接引用 (Connection Reference)",
            ["customapi"] = "自定义 API (Custom API)",
            ["customapirequestparameter"] = "自定义 API 请求参数 (Custom API Request Parameter)",
            ["customapiresponseproperty"] = "自定义 API 响应属性 (Custom API Response Property)",
            ["settingdefinition"] = "设置定义 (Setting Definition)",
            ["organizationsetting"] = "组织设置 (Organization Setting)",
            ["appsetting"] = "应用设置 (App Setting)",
            ["pluginpackage"] = "插件包 (Plugin Package)",
            ["bot"] = "Copilot / 机器人 (Bot)",
            ["botcomponent"] = "Copilot 组件 (Bot Component)"
        };

    public static string GetTypeName(int componentType, IReadOnlyDictionary<int, ComponentDefinitionInfo>? dynamicDefs = null)
    {
        if (dynamicDefs is not null && dynamicDefs.TryGetValue(componentType, out var def))
        {
            if (DynamicFriendlyTypeNames.TryGetValue(def.PrimaryEntityName, out var friendly))
                return friendly;
            if (IsModernCommand(def.PrimaryEntityName))
                return $"Command 按钮 ({def.PrimaryEntityName})";
            return string.IsNullOrWhiteSpace(def.Name) || def.Name.Equals(def.PrimaryEntityName, StringComparison.OrdinalIgnoreCase)
                ? $"{def.PrimaryEntityName} ({componentType})"
                : $"{def.Name} ({def.PrimaryEntityName})";
        }

        if (StaticCatalog.TryGetValue(componentType, out var entry))
            return entry.Name;

        return $"组件类型 #{componentType}";
    }

    public static string? GetLogicalName(int componentType, IReadOnlyDictionary<int, ComponentDefinitionInfo>? dynamicDefs = null)
    {
        if (dynamicDefs is not null && dynamicDefs.TryGetValue(componentType, out var def))
            return def.PrimaryEntityName;

        return StaticCatalog.TryGetValue(componentType, out var entry) ? entry.LogicalName : null;
    }

    public static bool IsModernCommand(string? logicalName)
        => !string.IsNullOrWhiteSpace(logicalName) && ModernCommandLogicalNames.Contains(logicalName);

    public static bool IsClassicRibbon(int componentType)
        => ClassicRibbonTypes.Contains(componentType);

    public static bool IsCommandOrRibbon(int componentType, string? logicalName)
        => IsClassicRibbon(componentType) || IsModernCommand(logicalName);

    public static string? GetSpecialBadge(int componentType, string? logicalName)
    {
        if (IsModernCommand(logicalName))
            return "Command 按钮 · 不受全量实体包含覆盖";
        if (IsClassicRibbon(componentType))
            return "Ribbon 按钮自定义";
        if (componentType == CanvasApp)
            return "画布应用 / Command 组件库";
        return null;
    }

    /// <summary>
    /// 判断该组件类型是否有资格进入「已被全量实体包含 (COVERED_BY_ROOT)」折叠区。
    /// Command 按钮与 Ribbon 自定义在任何情况下都返回 false！
    /// </summary>
    public static bool IsEligibleForRootEntityCoverage(int componentType, string? logicalName)
    {
        if (IsCommandOrRibbon(componentType, logicalName))
            return false;

        return PureEntitySubcomponentTypes.Contains(componentType);
    }
}
