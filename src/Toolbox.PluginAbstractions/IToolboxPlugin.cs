using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;

namespace Toolbox.PluginAbstractions;

/// <summary>
/// .NET 进程内原生插件契约（仿 XrmToolBox 插件模型）。
/// 插件通过挂载到 /plugins/{manifest.Id} 路由组，并直接注入宿主提供的统一连接管理器。
/// </summary>
public interface IToolboxPlugin
{
    PluginManifest Manifest { get; }

    void ConfigureServices(IServiceCollection services);

    void MapEndpoints(RouteGroupBuilder group, IServiceProvider services);
}
