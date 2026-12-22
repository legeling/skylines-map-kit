using Colossal.IO.AssetDatabase;
using Game;
using Game.Input;
using Game.Modding;
using Game.SceneFlow;

namespace SkylinesMapPlanner.CS2
{
    /// <summary>设置与本地化属于 Mod 生命周期，图纸和原生缓冲区属于当前关卡。</summary>
    public sealed class Mod : IMod
    {
        internal const string Name = "SkylinesMapPlanner";
        internal const string ToggleOverlayAction = "TogglePlannerOverlay";
        internal const string ToggleZonesAction = "TogglePlannerZones";
        internal const string ToggleArterialsAction = "TogglePlannerArterials";
        internal const string ToggleHighwaysAction = "TogglePlannerHighways";
        internal const string ToggleTransitAction = "TogglePlannerTransit";
        internal const string ToggleNotesAction = "TogglePlannerNotes";
        internal const string ToggleGridAction = "TogglePlannerGrid";
        internal const string CycleElevationAction = "CyclePlannerElevation";

        private const string Chinese = "zh-HANS";
        private const string English = "en-US";

        internal static CompanionSettings Settings { get; private set; }
        internal static ProxyAction ToggleOverlayShortcut { get; private set; }
        internal static ProxyAction ToggleZonesShortcut { get; private set; }
        internal static ProxyAction ToggleArterialsShortcut { get; private set; }
        internal static ProxyAction ToggleHighwaysShortcut { get; private set; }
        internal static ProxyAction ToggleTransitShortcut { get; private set; }
        internal static ProxyAction ToggleNotesShortcut { get; private set; }
        internal static ProxyAction ToggleGridShortcut { get; private set; }
        internal static ProxyAction CycleElevationShortcut { get; private set; }

        private PlannerLocale chinese;
        private PlannerLocale english;

        /// <summary>注册原生快捷键与选项；主循环处理输入，渲染阶段只提交一遍图元。</summary>
        /// <exception cref="System.InvalidOperationException">游戏尚未初始化设置或输入系统。</exception>
        public void OnLoad(UpdateSystem updateSystem)
        {
            Settings = new CompanionSettings(this);
            Settings.RegisterInOptionsUI();
            chinese = new PlannerLocale(Settings, true);
            english = new PlannerLocale(Settings, false);
            var locales = GameManager.instance.localizationManager;
            locales.AddSource(Chinese, chinese);
            locales.AddSource(English, english);
            Settings.RegisterKeyBindings();
            AssetDatabase.global.LoadSettings(Name, Settings, new CompanionSettings(this));

            ToggleOverlayShortcut = EnableAction(ToggleOverlayAction);
            ToggleZonesShortcut = EnableAction(ToggleZonesAction);
            ToggleArterialsShortcut = EnableAction(ToggleArterialsAction);
            ToggleHighwaysShortcut = EnableAction(ToggleHighwaysAction);
            ToggleTransitShortcut = EnableAction(ToggleTransitAction);
            ToggleNotesShortcut = EnableAction(ToggleNotesAction);
            ToggleGridShortcut = EnableAction(ToggleGridAction);
            CycleElevationShortcut = EnableAction(CycleElevationAction);

            updateSystem.UpdateAt<CompanionMainLoop>(SystemUpdatePhase.MainLoop);
            updateSystem.UpdateAt<OverlayRenderJobSystem>(SystemUpdatePhase.Rendering);
        }

        private static ProxyAction EnableAction(string actionName)
        {
            ProxyAction action = Settings.GetAction(actionName);
            if (action != null)
            {
                action.shouldBeEnabled = true;
            }
            return action;
        }

        private static ProxyAction DisableAction(ProxyAction action)
        {
            if (action != null)
            {
                action.shouldBeEnabled = false;
            }
            return null;
        }

        /// <summary>禁用动作、释放测绘会话并撤销选项和字典，允许同进程重新启用。</summary>
        public void OnDispose()
        {
            ToggleOverlayShortcut = DisableAction(ToggleOverlayShortcut);
            ToggleZonesShortcut = DisableAction(ToggleZonesShortcut);
            ToggleArterialsShortcut = DisableAction(ToggleArterialsShortcut);
            ToggleHighwaysShortcut = DisableAction(ToggleHighwaysShortcut);
            ToggleTransitShortcut = DisableAction(ToggleTransitShortcut);
            ToggleNotesShortcut = DisableAction(ToggleNotesShortcut);
            ToggleGridShortcut = DisableAction(ToggleGridShortcut);
            CycleElevationShortcut = DisableAction(CycleElevationShortcut);

            if (Settings != null)
            {
                Settings.CloseSession();
                Settings.UnregisterInOptionsUI();
                var locales = GameManager.instance.localizationManager;
                locales.RemoveSource(Chinese, chinese);
                locales.RemoveSource(English, english);
                Settings = null;
            }
        }
    }
}
