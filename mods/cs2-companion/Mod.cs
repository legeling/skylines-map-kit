using System.Collections.Generic;
using Colossal.IO.AssetDatabase;
using SkylinesMapPlanner.Core;
using Game;
using Game.Input;
using Game.Modding;
using Game.SceneFlow;
using UnityEngine;

namespace SkylinesMapPlanner.CS2
{
    /// <summary>设置与本地化属于 Mod 生命周期，图纸和原生缓冲区属于当前关卡。</summary>
    public sealed class Mod : IMod
    {
        internal const string Name = "SkylinesMapPlanner";
        private const string ActiveGuardName = "SkylinesMapPlanner.CS2.ActiveGuard";
        internal const string ToggleOverlayAction = "TogglePlannerOverlay";
        internal const string ToggleZonesAction = "TogglePlannerZones";
        internal const string ToggleArterialsAction = "TogglePlannerArterials";
        internal const string ToggleHighwaysAction = "TogglePlannerHighways";
        internal const string ToggleTransitAction = "TogglePlannerTransit";
        internal const string ToggleNotesAction = "TogglePlannerNotes";
        internal const string ToggleGridAction = "TogglePlannerGrid";
        internal const string CycleElevationAction = "CyclePlannerElevation";


        internal static CompanionSettings Settings { get; private set; }
        internal static ProxyAction ToggleOverlayShortcut { get; private set; }
        internal static ProxyAction ToggleZonesShortcut { get; private set; }
        internal static ProxyAction ToggleArterialsShortcut { get; private set; }
        internal static ProxyAction ToggleHighwaysShortcut { get; private set; }
        internal static ProxyAction ToggleTransitShortcut { get; private set; }
        internal static ProxyAction ToggleNotesShortcut { get; private set; }
        internal static ProxyAction ToggleGridShortcut { get; private set; }
        internal static ProxyAction CycleElevationShortcut { get; private set; }

        private readonly Dictionary<string, PlannerLocale> sources = new Dictionary<string, PlannerLocale>();
        private GameObject activeGuard;

        /// <summary>注册原生快捷键与选项；主循环处理输入，渲染阶段只提交一遍图元。</summary>
        /// <exception cref="System.InvalidOperationException">游戏尚未初始化设置或输入系统。</exception>
        public void OnLoad(UpdateSystem updateSystem)
        {
            // 跨程序集防双开：同时装有 Paradox Mods 订阅版与本地目录副本时，仅允许首份实例注册系统与渲染。
            if (GameObject.Find(ActiveGuardName) != null)
            {
                int loadedCopies = PlannerText.CountLoadedModAssemblies();
                if (loadedCopies < 2)
                {
                    loadedCopies = 2;
                }
                Debug.LogWarning("[SkylinesMapPlanner] " + PlannerText.DuplicateInstallWarning(loadedCopies).Get(CompanionSettings.IsChineseLocale()));
                return;
            }
            activeGuard = new GameObject(ActiveGuardName);
            Object.DontDestroyOnLoad(activeGuard);

            Settings = new CompanionSettings(this);
            var chinese = new PlannerLocale(Settings, true);
            var english = new PlannerLocale(Settings, false);
            var locales = GameManager.instance.localizationManager;
            // 本地化系统按完整区域标识查找，不会为日语、德语等自动复用 en-US。
            foreach (string id in locales.GetSupportedLocales())
            {
                var source = english;
                if (PlannerText.IsChinese(id))
                {
                    source = chinese;
                }
                locales.AddSource(id, source);
                sources.Add(id, source);
            }
            Settings.RegisterInOptionsUI();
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
                // 按实际注册记录注销，避免玩家切换语言后留下旧字典。
                foreach (var source in sources)
                {
                    locales.RemoveSource(source.Key, source.Value);
                }
                sources.Clear();
                Settings = null;
            }

            if (activeGuard != null)
            {
                Object.Destroy(activeGuard);
                activeGuard = null;
            }
        }
    }
}
