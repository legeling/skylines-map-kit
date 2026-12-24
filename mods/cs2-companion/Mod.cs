using System;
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
        private const string OwnerKey = "SkylinesMapPlanner.CS2.Owner";
        private const int MultipleCopies = 2;
        private const string LogTag = "[SkylinesMapPlanner] ";
        internal const string ToggleOverlayAction = "TogglePlannerOverlay";
        internal const string ToggleZonesAction = "TogglePlannerZones";
        internal const string ToggleArterialsAction = "TogglePlannerArterials";
        internal const string ToggleHighwaysAction = "TogglePlannerHighways";
        internal const string ToggleTransitAction = "TogglePlannerTransit";
        internal const string ToggleNotesAction = "TogglePlannerNotes";
        internal const string ToggleGridAction = "TogglePlannerGrid";
        internal const string CycleElevationAction = "CyclePlannerElevation";

        internal static bool DuplicateDetected { get; private set; }
        internal static CompanionSettings Settings { get; private set; }
        internal static ProxyAction ToggleOverlayShortcut { get; private set; }
        internal static ProxyAction ToggleZonesShortcut { get; private set; }
        internal static ProxyAction ToggleArterialsShortcut { get; private set; }
        internal static ProxyAction ToggleHighwaysShortcut { get; private set; }
        internal static ProxyAction ToggleTransitShortcut { get; private set; }
        internal static ProxyAction ToggleNotesShortcut { get; private set; }
        internal static ProxyAction ToggleGridShortcut { get; private set; }
        internal static ProxyAction CycleElevationShortcut { get; private set; }

        private Dictionary<string, PlannerLocale> sources;
        private bool optionsRegistered;

        /// <summary>游戏跳过 IMod 构造函数。所有实例资源必须从 OnLoad 开始创建。</summary>
        /// <exception cref="Exception">必需的游戏系统注册失败时先回收本次注册，再交由游戏记录失败。</exception>
        public void OnLoad(UpdateSystem updateSystem)
        {
            if (!ClaimOwnership())
            {
                return;
            }

            string phase = "settings";
            try
            {
                // ModSetting 构造时按 id 登记自身，最后构造的必须是游戏实际使用的设置。
                var defaults = new CompanionSettings(this);
                Settings = new CompanionSettings(this);
                AssetDatabase.global.LoadSettings(Name, Settings, defaults);

                phase = "localization";
                RegisterLocales();
                phase = "options";
                Settings.RegisterInOptionsUI();
                optionsRegistered = true;
                phase = "bindings";
                RegisterActions();

                phase = "systems";
                updateSystem.UpdateAt<CompanionMainLoop>(SystemUpdatePhase.MainLoop);
                updateSystem.UpdateAt<OverlayRenderJobSystem>(SystemUpdatePhase.Rendering);
                updateSystem.UpdateAt<PlannerUISystem>(SystemUpdatePhase.UIUpdate);
                Debug.Log(LogTag + "v" + PlannerText.ModVersion() + " loaded, locales=" + sources.Count);
            }
            catch (Exception error)
            {
                Debug.LogError(LogTag + "OnLoad failed at " + phase + ": " + error);
                OnDispose();
                throw;
            }
        }

        /// <summary>同进程内只有首个实例可以登记系统。托管所有权在卸载时同步撤销，不依赖场景对象销毁帧。</summary>
        private bool ClaimOwnership()
        {
            var domain = AppDomain.CurrentDomain;
            var owner = domain.GetData(OwnerKey) as Action;
            if (owner != null)
            {
                if (!ReferenceEquals(owner.Target, this))
                {
                    // 两个不同程序集各自有静态字段，必须通知真正绘制浮窗的那个实例。
                    owner();
                }
                return false;
            }

            sources = new Dictionary<string, PlannerLocale>(StringComparer.OrdinalIgnoreCase);
            DuplicateDetected = PlannerText.CountLoadedModAssemblies() >= MultipleCopies;
            domain.SetData(OwnerKey, new Action(ReportDuplicate));
            return true;
        }

        /// <summary>用实例方法标识当前持有者，重复加载不改变已有设置。</summary>
        private void ReportDuplicate()
        {
            DuplicateDetected = true;
            Debug.LogWarning(LogTag + "Duplicate installation skipped.");
        }

        /// <summary>按完整区域标识配对注册和注销。跳过重复区域，避免重复订阅同一字典。</summary>
        private void RegisterLocales()
        {
            var chinese = new PlannerLocale(Settings, true);
            var english = new PlannerLocale(Settings, false);
            var locales = GameManager.instance.localizationManager;
            foreach (string id in locales.GetSupportedLocales())
            {
                if (string.IsNullOrEmpty(id) || sources.ContainsKey(id))
                {
                    continue;
                }
                var source = english;
                if (PlannerText.IsChinese(id))
                {
                    source = chinese;
                }
                locales.AddSource(id, source);
                sources.Add(id, source);
            }
        }

        /// <summary>设置加载后启用游戏创建的动作，避免使用默认对象覆盖玩家改键。</summary>
        private static void RegisterActions()
        {
            Settings.RegisterKeyBindings();
            ToggleOverlayShortcut = EnableAction(ToggleOverlayAction);
            ToggleZonesShortcut = EnableAction(ToggleZonesAction);
            ToggleArterialsShortcut = EnableAction(ToggleArterialsAction);
            ToggleHighwaysShortcut = EnableAction(ToggleHighwaysAction);
            ToggleTransitShortcut = EnableAction(ToggleTransitAction);
            ToggleNotesShortcut = EnableAction(ToggleNotesAction);
            ToggleGridShortcut = EnableAction(ToggleGridAction);
            CycleElevationShortcut = EnableAction(CycleElevationAction);
        }

        /// <summary>只启用实际存在的快捷键动作。</summary>
        private static ProxyAction EnableAction(string actionName)
        {
            ProxyAction action = Settings.GetAction(actionName);
            if (action != null)
            {
                action.shouldBeEnabled = true;
            }
            return action;
        }

        /// <summary>禁用并丢弃旧动作引用，避免换世界后继续响应。</summary>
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
            var domain = AppDomain.CurrentDomain;
            var owner = domain.GetData(OwnerKey) as Action;
            if (owner == null || !ReferenceEquals(owner.Target, this))
            {
                return;
            }

            try
            {
                DisableActions();
                Settings?.CloseSession();
                if (optionsRegistered)
                {
                    Settings.UnregisterInOptionsUI();
                }
            }
            finally
            {
                optionsRegistered = false;
                Settings = null;
                domain.SetData(OwnerKey, null);
                RemoveLocales();
            }
        }

        /// <summary>失败回滚和正常卸载共用同一条注销路径，未进入注册阶段时无需访问游戏单例。</summary>
        private void RemoveLocales()
        {
            foreach (var source in sources)
            {
                try
                {
                    GameManager.instance?.localizationManager?.RemoveSource(source.Key, source.Value);
                }
                catch (Exception error)
                {
                    Debug.LogException(error);
                }
            }
            sources.Clear();
        }

        /// <summary>对称停用已注册的按键。</summary>
        private static void DisableActions()
        {
            ToggleOverlayShortcut = DisableAction(ToggleOverlayShortcut);
            ToggleZonesShortcut = DisableAction(ToggleZonesShortcut);
            ToggleArterialsShortcut = DisableAction(ToggleArterialsShortcut);
            ToggleHighwaysShortcut = DisableAction(ToggleHighwaysShortcut);
            ToggleTransitShortcut = DisableAction(ToggleTransitShortcut);
            ToggleNotesShortcut = DisableAction(ToggleNotesShortcut);
            ToggleGridShortcut = DisableAction(ToggleGridShortcut);
            CycleElevationShortcut = DisableAction(CycleElevationShortcut);
        }
    }
}
