using System;
using ColossalFramework.IO;
using ColossalFramework.UI;
using ICities;
using SkylinesMapPlanner.Core;
using UnityEngine;
using Object = UnityEngine.Object;

namespace SkylinesMapPlanner.CS1
{
    /// <summary>关卡独占 UI 和渲染器，主菜单只保留用户偏好。</summary>
    public sealed class CompanionLoading : LoadingExtensionBase
    {
        internal const string Prefix = "[SkylinesMapPlanner] ";
        private const string HostObjectName = "SkylinesMapPlanner";
        internal static PlannerLauncherButton Launcher { get; private set; }
        internal static PlanManagerPanel Panel { get; private set; }
        private OverlayRenderManager renderer;
        private PlanSession session;
        private GameObject host;

        /// <summary>游戏数据目录只用于兼容读取旧方案，新工程与规划均放在用户指定的工作目录。</summary>
        /// <exception cref="System.IO.DirectoryNotFoundException">无法定位下载目录。</exception>
        internal static PlanStorage Storage(string workspace)
        {
            return new PlanStorage(
                workspace,
                "cs1",
                PlanStorage.DownloadsDirectory(),
                DataLocation.localApplicationData);
        }

        /// <summary>先挂面板与常驻入口再注册绘制。初始化故障记录完整堆栈，不中断游戏关卡加载。</summary>
        public override void OnLevelLoaded(LoadMode mode)
        {
            OnLevelUnloading();
            // 跨程序集检测：若同时启用了创意工坊版与本地目录版，只允许先挂载的一份接管 UI 与渲染。
            if (GameObject.Find(HostObjectName) != null)
            {
                int loadedCopies = PlannerText.CountLoadedModAssemblies();
                if (loadedCopies < 2)
                {
                    loadedCopies = 2;
                }
                Debug.LogWarning(Prefix + PlannerText.DuplicateInstallWarning(loadedCopies).Get(Cs1Locale.Chinese));
                return;
            }
            Debug.Log(Prefix + "v" + PlannerText.ModVersion() + " 关卡加载 " + mode);
            try
            {
                string city = Cs1MapExporter.CurrentName();
                string mapId = MapSurveyExport.MapId("cs1", city);
                session = new PlanSession(Storage(SkylinesMapPlannerMod.Workspace), mapId, mapName: city);
                session.Layers.ShowCalibration = SkylinesMapPlannerMod.ShowGrid;
                session.Layers.Opacity = SkylinesMapPlannerMod.Opacity;
                session.Rebuild();
                Debug.Log(Prefix + "工作目录就绪 " + mapId + "，本图 " + session.VisibleEntries.Length + " 份规划");

                UIView view = UIView.GetAView();
                Panel = (PlanManagerPanel)view.AddUIComponent(typeof(PlanManagerPanel));
                Launcher = (PlannerLauncherButton)view.AddUIComponent(typeof(PlannerLauncherButton));
                Launcher.Initialize(Panel);
                Debug.Log(Prefix + "入口已挂载，显示 " + Launcher.isVisible + "，位置 " + Launcher.relativePosition);
                Panel.Initialize(session, Launcher);
                Debug.Log(Prefix + "原生面板初始化完成");

                host = new GameObject(HostObjectName);
                renderer = host.AddComponent<OverlayRenderManager>();
                renderer.Attach(session, Panel);
            }
            catch (Exception ex)
            {
                Debug.LogError(Prefix + "初始化失败");
                Debug.LogException(ex);
                OnLevelUnloading();
            }
        }

        /// <summary>先关闭渲染门控并取消待处理的导出，再销毁独立挂载的各 UI 根节点。</summary>
        public override void OnLevelUnloading()
        {
            if (renderer != null)
            {
                renderer.Detach();
                renderer = null;
            }
            if (Launcher != null)
            {
                Launcher.Hide();
                Object.Destroy(Launcher.gameObject);
                Launcher = null;
            }
            if (Panel != null)
            {
                Panel.ReleaseBanner();
                Panel.Shutdown();
                Panel.Hide();
                Object.Destroy(Panel.gameObject);
                Panel = null;
            }
            if (host != null)
            {
                Object.Destroy(host);
                host = null;
            }
            if (session != null)
            {
                session.Dispose();
                session = null;
                Debug.Log(Prefix + "关卡资源已释放");
            }
        }

        /// <summary>禁用 Mod 和退出存档共用幂等清理。</summary>
        public override void OnReleased()
        {
            OnLevelUnloading();
            base.OnReleased();
        }
    }
}
