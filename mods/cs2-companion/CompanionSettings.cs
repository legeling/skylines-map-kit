using System;
using System.Collections.Generic;
using Unity.Entities;
using Colossal;
using Colossal.IO.AssetDatabase;
using Colossal.PSI.Environment;
using Game.Input;
using Game.Modding;
using Game.Settings;
using Game.SceneFlow;
using Game.UI;
using Game.UI.Localization;
using Game.UI.Widgets;
using SkylinesMapPlanner.Core;

namespace SkylinesMapPlanner.CS2
{
    /// <summary>选项、浮窗和快捷键共用本实例，主循环统一消费导出请求和后台结果。</summary>
    [FileLocation(Mod.Name)]
    [SettingsUIGroupOrder(
        Sources,
        Plans,
        Display,
        Shortcuts)]
    [SettingsUIShowGroupName(
        Sources,
        Plans,
        Display,
        Shortcuts)]
    [SettingsUIKeyboardAction(
        Mod.ToggleOverlayAction,
        ActionType.Button,
        usages: new[] { Usages.kDefaultUsage },
        interactions: new[] { "Press" })]
    [SettingsUIKeyboardAction(
        Mod.ToggleZonesAction,
        ActionType.Button,
        usages: new[] { Usages.kDefaultUsage },
        interactions: new[] { "Press" })]
    [SettingsUIKeyboardAction(
        Mod.ToggleArterialsAction,
        ActionType.Button,
        usages: new[] { Usages.kDefaultUsage },
        interactions: new[] { "Press" })]
    [SettingsUIKeyboardAction(
        Mod.ToggleHighwaysAction,
        ActionType.Button,
        usages: new[] { Usages.kDefaultUsage },
        interactions: new[] { "Press" })]
    [SettingsUIKeyboardAction(
        Mod.ToggleTransitAction,
        ActionType.Button,
        usages: new[] { Usages.kDefaultUsage },
        interactions: new[] { "Press" })]
    [SettingsUIKeyboardAction(
        Mod.ToggleNotesAction,
        ActionType.Button,
        usages: new[] { Usages.kDefaultUsage },
        interactions: new[] { "Press" })]
    [SettingsUIKeyboardAction(
        Mod.ToggleGridAction,
        ActionType.Button,
        usages: new[] { Usages.kDefaultUsage },
        interactions: new[] { "Press" })]
    [SettingsUIKeyboardAction(
        Mod.CycleElevationAction,
        ActionType.Button,
        usages: new[] { Usages.kDefaultUsage },
        interactions: new[] { "Press" })]
    public sealed class CompanionSettings : ModSetting
    {
        internal const string Tab = "Planner";
        internal const string Sources = "Sources";
        internal const string Plans = "Plans";
        internal const string Display = "Display";
        internal const string Shortcuts = "Shortcuts";
        private const string ElevationButtonGroup = "ElevationFilter";
        private const string PresetButtonGroup = "LayerPresets";
        internal const float Percent = 100f;
        private const float Step = 1f;

        private int version;
        private string city;
        private string workspace = "";
        private Exception workspaceError;

        /// <summary>菜单、剪贴板和动态状态共用游戏当前语言，未选择区域时与英文兜底一致。</summary>
        internal static bool IsChineseLocale()
        {
            var manager = GameManager.instance?.localizationManager;
            return manager != null && PlannerText.IsChinese(manager.activeLocaleId);
        }

        /// <summary>只在语言实际变化时重建列表文字。主菜单没有渲染系统，也可通过设置版本触发。</summary>
        private void SyncLanguage()
        {
            if (Session == null)
            {
                return;
            }
            bool chinese = IsChineseLocale();
            if (Session.UseChinese != chinese)
            {
                Session.UseChinese = chinese;
                version++;
            }
        }

        private static PlannerText WorkspaceFailure(Exception error)
        {
            var reason = PlannerText.Error(error);
            return new PlannerText("工作目录未更改：" + reason.Get(true), "Workspace unchanged. " + reason.Get(false));
        }
        private bool exportPending;
        internal bool InCity { get { return city != null; } }
        internal bool ExportPending { get { return exportPending; } }
        internal PlanSession Session { get; private set; }

        /// <summary>默认设置对象也由资产数据库构造，因此构造期间不启动游戏会话。</summary>
        public CompanionSettings(IMod mod) : base(mod)
        {
            SetDefaults();
        }

        [SettingsUIButton]
        [SettingsUISection(Tab, Sources)]
        public bool Export
        {
            set
            {
                EnsureSession();
                if (city == null)
                {
                    Session.Report("请先载入城市再导出地图", "Load a city before exporting a map.");
                }
                else
                {
                    exportPending = true;
                    Session.Report("正在导出当前地图…", "Exporting the current map…");
                }
                version++;
            }
        }

        /// <summary>由游戏保存玩家输入的根路径。保留空字符串，文档目录重定向后仍能跟随系统。</summary>
        [SettingsUITextInput]
        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Sources)]
        public string WorkspaceRoot
        {
            get { return workspace; }
            set
            {
                string setting = (value ?? "").Trim();
                if (setting == workspace && workspaceError == null)
                {
                    return;
                }
                workspaceError = null;
                try
                {
                    PlanStorage next = CreateStorage(setting);
                    if (Session == null)
                    {
                        next.MapFolder(PlanStorage.Shared);
                    }
                    else
                    {
                        Session.ChangeWorkspace(next);
                    }
                    workspace = setting;
                }
                catch (Exception ex)
                {
                    UnityEngine.Debug.LogException(ex);
                    if (Session == null)
                    {
                        workspaceError = ex;
                    }
                    else
                    {
                        Session.Report(WorkspaceFailure(ex));
                    }
                }
                version++;
            }
        }

        [SettingsUIButton]
        [SettingsUISection(Tab, Sources)]
        public bool OpenWorkspace
        {
            set
            {
                EnsureSession();
                Session.OpenFolder();
                version++;
            }
        }

        [SettingsUIButton]
        [SettingsUISection(Tab, Sources)]
        public bool ResetWorkspace
        {
            set
            {
                WorkspaceRoot = "";
                EnsureSession();
                if (workspace.Length == 0 && workspaceError == null)
                {
                    Session.Report(
                        "已恢复默认工作目录：" + Session.Storage.WorkspaceRoot,
                        "Default workspace restored: " + Session.Storage.WorkspaceRoot);
                }
                version++;
            }
        }

        /// <summary>直接拉起系统默认浏览器访问规划官网和在线图展广场。</summary>
        [SettingsUIButton]
        [SettingsUISection(Tab, Sources)]
        public bool OpenWebsite
        {
            set
            {
                UnityEngine.Application.OpenURL(OnlineGalleryClient.SiteOrigin);
                EnsureSession();
                Session.Report(
                    "已在浏览器打开官网：" + OnlineGalleryClient.SiteOrigin,
                    "Opened website: " + OnlineGalleryClient.SiteOrigin);
                version++;
            }
        }

        /// <summary>只在玩家点击后查询官网，空地图名时展示同代际最新公开作品。</summary>
        [SettingsUIButton]
        [SettingsUISection(Tab, Plans)]
        public bool SearchOnline
        {
            set
            {
                EnsureSession();
                Session.StartOnlineSearch(city);
                version++;
            }
        }

        /// <summary>下拉框只发起下载，不保存触发值，防止重新加载设置时意外联网。</summary>
        [SettingsUIDropdown(typeof(CompanionSettings), nameof(GetOnlinePlans))]
        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Plans)]
        public string OnlinePlan
        {
            get { return ""; }
            set
            {
                if (Session == null || string.IsNullOrEmpty(value))
                {
                    return;
                }
                foreach (var item in Session.OnlinePlans)
                {
                    if (item.Id == value)
                    {
                        Session.StartOnlineImport(value);
                        version++;
                        return;
                    }
                }
            }
        }

        // 用操作按钮而非持久化偏好，进入下一座城市时始终从只看本图开始。
        [SettingsUIButton]
        [SettingsUISection(Tab, Plans)]
        public bool ToggleMaps
        {
            set
            {
                EnsureSession();
                Session.ShowAllMaps = !Session.ShowAllMaps;
                version++;
            }
        }

        [SettingsUIDropdown(typeof(CompanionSettings), nameof(GetPlans))]
        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Plans)]
        public string Inbox
        {
            get
            {
                if (Session == null)
                {
                    return "";
                }
                if (Array.IndexOf(Session.Files, Session.Selected) < 0)
                {
                    return "";
                }
                return Session.Selected;
            }
            set
            {
                if (Session != null && !string.IsNullOrEmpty(value) && value != Session.Selected)
                {
                    Session.Select(value);
                    ShowOverlay = Session.Layers.Visible;
                    version++;
                }
            }
        }

        [SettingsUIButton]
        [SettingsUISection(Tab, Plans)]
        public bool Refresh
        {
            set
            {
                EnsureSession();
                Session.Refresh();
                // Agent 可能按同一文件名更新图纸，原生下拉框重选同项不会触发变更。
                if (!string.IsNullOrEmpty(Session.Selected))
                {
                    Session.Select(Session.Selected);
                    SyncLayers();
                }
                version++;
            }
        }

        [SettingsUIButton]
        [SettingsUISection(Tab, Plans)]
        public bool Import
        {
            set
            {
                EnsureSession();
                Session.Import();
                ShowOverlay = Session.Layers.Visible;
                version++;
            }
        }

        [SettingsUITextInput]
        [SettingsUIDisableByCondition(typeof(CompanionSettings), nameof(IsReadOnly))]
        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Plans)]
        public string Status
        {
            get
            {
                if (workspaceError != null)
                {
                    return WorkspaceFailure(workspaceError).Get(IsChineseLocale());
                }
                if (Session == null)
                {
                    return "—";
                }
                SyncLanguage();
                return Session.Status;
            }
            set { }
        }

        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Display)]
        public bool ShowOverlay { get; set; }

        [SettingsUIButton]
        [SettingsUIButtonGroup(ElevationButtonGroup)]
        [SettingsUISection(Tab, Display)]
        public bool LevelAll
        {
            set { SetElevation(ElevationFilter.All); }
        }

        [SettingsUIButton]
        [SettingsUIButtonGroup(ElevationButtonGroup)]
        [SettingsUISection(Tab, Display)]
        public bool LevelUnderground
        {
            set { SetElevation(ElevationFilter.Underground); }
        }

        [SettingsUIButton]
        [SettingsUIButtonGroup(ElevationButtonGroup)]
        [SettingsUISection(Tab, Display)]
        public bool LevelGround
        {
            set { SetElevation(ElevationFilter.Ground); }
        }

        [SettingsUIButton]
        [SettingsUIButtonGroup(ElevationButtonGroup)]
        [SettingsUISection(Tab, Display)]
        public bool LevelElevated
        {
            set { SetElevation(ElevationFilter.Elevated); }
        }

        [SettingsUIButton]
        [SettingsUIButtonGroup(PresetButtonGroup)]
        [SettingsUISection(Tab, Display)]
        public bool PresetAll
        {
            set { ApplyPreset(LayerPreset.All); }
        }

        [SettingsUIButton]
        [SettingsUIButtonGroup(PresetButtonGroup)]
        [SettingsUISection(Tab, Display)]
        public bool PresetHighways
        {
            set { ApplyPreset(LayerPreset.HighwaysOnly); }
        }

        [SettingsUIButton]
        [SettingsUIButtonGroup(PresetButtonGroup)]
        [SettingsUISection(Tab, Display)]
        public bool PresetRoadsAndZones
        {
            set { ApplyPreset(LayerPreset.RoadsAndZones); }
        }

        [SettingsUIButton]
        [SettingsUIButtonGroup(PresetButtonGroup)]
        [SettingsUISection(Tab, Display)]
        public bool PresetTransit
        {
            set { ApplyPreset(LayerPreset.TransitOnly); }
        }

        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Display)]
        public bool Zones { get; set; }

        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Display)]
        public bool Arterials { get; set; }

        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Display)]
        public bool Highways { get; set; }

        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Display)]
        public bool Transit { get; set; }

        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Display)]
        public bool Notes { get; set; }

        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Display)]
        public bool ShowCalibration { get; set; }

        [SettingsUISlider(
            min = LayerVisibility.MinOpacity * Percent,
            max = LayerVisibility.MaxOpacity * Percent,
            step = Step,
            scalarMultiplier = Percent,
            unit = Unit.kPercentage)]
        [SettingsUIValueVersion(typeof(CompanionSettings), nameof(GetVersion))]
        [SettingsUISection(Tab, Display)]
        public float Opacity { get; set; }

        [SettingsUIKeyboardBinding(
            BindingKeyboard.M,
            Mod.ToggleOverlayAction,
            ctrl: true,
            shift: true)]
        [SettingsUISection(Tab, Shortcuts)]
        public ProxyBinding ShortcutOverlay { get; set; }

        [SettingsUIKeyboardBinding(
            BindingKeyboard.Digit1,
            Mod.ToggleZonesAction,
            ctrl: true,
            shift: true)]
        [SettingsUISection(Tab, Shortcuts)]
        public ProxyBinding ShortcutZones { get; set; }

        [SettingsUIKeyboardBinding(
            BindingKeyboard.Digit2,
            Mod.ToggleArterialsAction,
            ctrl: true,
            shift: true)]
        [SettingsUISection(Tab, Shortcuts)]
        public ProxyBinding ShortcutArterials { get; set; }

        [SettingsUIKeyboardBinding(
            BindingKeyboard.Digit3,
            Mod.ToggleHighwaysAction,
            ctrl: true,
            shift: true)]
        [SettingsUISection(Tab, Shortcuts)]
        public ProxyBinding ShortcutHighways { get; set; }

        [SettingsUIKeyboardBinding(
            BindingKeyboard.Digit4,
            Mod.ToggleTransitAction,
            ctrl: true,
            shift: true)]
        [SettingsUISection(Tab, Shortcuts)]
        public ProxyBinding ShortcutTransit { get; set; }

        [SettingsUIKeyboardBinding(
            BindingKeyboard.Digit5,
            Mod.ToggleNotesAction,
            ctrl: true,
            shift: true)]
        [SettingsUISection(Tab, Shortcuts)]
        public ProxyBinding ShortcutNotes { get; set; }

        [SettingsUIKeyboardBinding(
            BindingKeyboard.G,
            Mod.ToggleGridAction,
            ctrl: true,
            shift: true)]
        [SettingsUISection(Tab, Shortcuts)]
        public ProxyBinding ShortcutGrid { get; set; }

        [SettingsUIKeyboardBinding(
            BindingKeyboard.L,
            Mod.CycleElevationAction,
            ctrl: true,
            shift: true)]
        [SettingsUISection(Tab, Shortcuts)]
        public ProxyBinding ShortcutElevation { get; set; }

        /// <summary>禁用状态输入，防止原生设置页将提示当作可编辑选项。</summary>
        public bool IsReadOnly() => true;

        /// <summary>列表或状态发生变化才要求游戏重新查询值。</summary>
        public int GetVersion()
        {
            SyncLanguage();
            return version;
        }

        /// <summary>只读取主线程已接收的摘要，原生菜单重绘和切换图层均不会发起请求。</summary>
        public DropdownItem<string>[] GetOnlinePlans()
        {
            EnsureSession();
            OnlinePlanSummary[] plans = Session.OnlinePlans;
            var items = new DropdownItem<string>[plans.Length + 1];
            string hint = new PlannerText("请先搜索当前地图", "Search for this map first").Get(Session.UseChinese);
            if (Session.OnlineBusy)
            {
                hint = Session.Status;
            }
            else if (plans.Length != 0)
            {
                hint = new PlannerText("选择一份在线规划", "Choose an online plan").Get(Session.UseChinese);
            }
            items[0] = new DropdownItem<string> { value = "", displayName = LocalizedString.Value(hint) };
            for (int i = 0; i < plans.Length; i++)
            {
                OnlinePlanSummary plan = plans[i];
                items[i + 1] = new DropdownItem<string>
                {
                    value = plan.Id,
                    displayName = LocalizedString.Value(plan.Title + " · " + plan.AuthorLabel(Session.UseChinese) + " · " + plan.MapName)
                };
            }
            return items;
        }

        /// <summary>下拉项只携带经过扫描的相对路径，列表为空时仍有占位项。</summary>
        /// <exception cref="System.IO.IOException">游戏用户目录不可用。</exception>
        public DropdownItem<string>[] GetPlans()
        {
            EnsureSession();
            // 状态和预设变化也会让游戏重取选项，此处只读标题快照，不重复解析整批文件。
            var files = Session.VisibleEntries;
            string hint = new PlannerText("请选择一份规划", "Choose a plan").Get(Session.UseChinese);
            if (files.Length == 0)
            {
                hint = Session.EmptyMessage;
            }
            var items = new DropdownItem<string>[files.Length + 1];
            items[0] = new DropdownItem<string> { value = "", displayName = LocalizedString.Value(hint) };
            for (int i = 0; i < files.Length; i++)
            {
                items[i + 1] = new DropdownItem<string>
                {
                    value = files[i].RelativePath,
                    displayName = LocalizedString.Value(files[i].DisplayLabel)
                };
            }
            return items;
        }

        /// <summary>恢复共享核心的图层与透明度默认值。</summary>
        public override void SetDefaults()
        {
            WorkspaceRoot = "";
            var layers = new LayerVisibility();
            ShowOverlay = layers.Visible;
            Zones = layers.Zones;
            Arterials = layers.Arterials;
            Highways = layers.Highways;
            Transit = layers.Transit;
            Notes = layers.Notes;
            ShowCalibration = layers.ShowCalibration;
            Opacity = layers.Opacity;
        }

        /// <summary>菜单与快捷键共同修改会话层次，不写入跨城市持久化偏好。</summary>
        private void SetElevation(ElevationFilter level)
        {
            EnsureSession();
            Session.SetElevation(level);
            ReportElevation();
        }

        private void ReportElevation()
        {
            var label = new PlannerText("全层", "All levels");
            switch (Session.Layers.Elevation)
            {
                case ElevationFilter.Ground: label = new PlannerText("地面", "Ground"); break;
                case ElevationFilter.Elevated: label = new PlannerText("高架", "Elevated"); break;
                case ElevationFilter.Underground: label = new PlannerText("地下", "Underground"); break;
            }
            Session.Report("当前高程层次：" + label.Get(true), "Elevation: " + label.Get(false));
            version++;
        }

        private void ApplyPreset(LayerPreset preset)
        {
            EnsureSession();
            Session.ApplyPreset(preset);
            PullLayersFromSession();
            version++;
        }

        private void PullLayersFromSession()
        {
            LayerVisibility layers = Session.Layers;
            ShowOverlay = layers.Visible;
            Zones = layers.Zones;
            Arterials = layers.Arterials;
            Highways = layers.Highways;
            Transit = layers.Transit;
            Notes = layers.Notes;
            ShowCalibration = layers.ShowCalibration;
        }

        /// <summary>用导出时的同一标识定位城市，切换存档后不继承旧图纸。</summary>
        internal void OpenSession(string name)
        {
            CloseSession();
            city = name;
            ShowOverlay = true;
            EnsureSession();
        }

        /// <summary>游戏数据位置只参与兼容读取。导出、在线下载与打开目录共用一份工作区配置。</summary>
        /// <exception cref="ArgumentException">自定义目录必须是绝对路径。</exception>
        /// <exception cref="System.IO.IOException">路径含有链接或不能用作目录。</exception>
        private static PlanStorage CreateStorage(string value)
        {
            return new PlanStorage(
                value,
                "cs2",
                PlanStorage.DownloadsDirectory(),
                EnvPath.kUserDataPath);
        }

        private void EnsureSession()
        {
            if (Session != null)
            {
                SyncLanguage();
                return;
            }
            var storage = CreateStorage(workspace);
            string folder = PlanStorage.Shared;
            if (city != null)
            {
                folder = MapSurveyExport.MapId("cs2", city);
            }
            Session = new PlanSession(storage, folder, mapName: city);
            SyncLanguage();
            if (workspaceError != null)
            {
                Session.Report(WorkspaceFailure(workspaceError));
                workspaceError = null;
            }
            SyncLayers();
            version++;
        }

        /// <summary>原生设置允许批量写入选项，每帧比较值，只在变更时重建一次。</summary>
        private void SyncLayers()
        {
            LayerVisibility layers = Session.Layers;
            float opacity = Math.Max(LayerVisibility.MinOpacity, Math.Min(LayerVisibility.MaxOpacity, Opacity));
            if (layers.Visible == ShowOverlay && layers.Zones == Zones && layers.Arterials == Arterials
                && layers.Highways == Highways && layers.Transit == Transit && layers.Notes == Notes
                && layers.ShowCalibration == ShowCalibration && layers.Opacity == opacity)
            {
                return;
            }
            layers.Visible = ShowOverlay;
            layers.Zones = Zones;
            layers.Arterials = Arterials;
            layers.Highways = Highways;
            layers.Transit = Transit;
            layers.Notes = Notes;
            layers.ShowCalibration = ShowCalibration;
            layers.Opacity = opacity;
            Session.Rebuild();
            // 选项页和热键改动也通知浮窗，空闲帧无需重发规划列表。
            version++;
        }

        /// <summary>由主循环处理本地导出和快捷键，玩家在画面里无需打开菜单即可秒切图层。</summary>
        internal void Tick(World world)
        {
            if (Session == null)
            {
                return;
            }
            SyncLanguage();
            if (Session.Update())
            {
                if (Session.OnlineImported)
                {
                    ShowOverlay = true;
                }
                version++;
            }
            if (Triggered(Mod.ToggleOverlayShortcut))
            {
                ShowOverlay = !ShowOverlay;
            }
            if (Triggered(Mod.ToggleZonesShortcut))
            {
                Zones = !Zones;
            }
            if (Triggered(Mod.ToggleArterialsShortcut))
            {
                Arterials = !Arterials;
            }
            if (Triggered(Mod.ToggleHighwaysShortcut))
            {
                Highways = !Highways;
            }
            if (Triggered(Mod.ToggleTransitShortcut))
            {
                Transit = !Transit;
            }
            if (Triggered(Mod.ToggleNotesShortcut))
            {
                Notes = !Notes;
            }
            if (Triggered(Mod.ToggleGridShortcut))
            {
                ShowCalibration = !ShowCalibration;
            }
            if (Triggered(Mod.CycleElevationShortcut))
            {
                Session.CycleElevation();
                ReportElevation();
            }
            if (exportPending)
            {
                exportPending = false;
                try
                {
                    // 玩家可在关卡内重命名城市，导出后打开的目录必须与新工程位置一致。
                    string current = Cs2MapExporter.CurrentName(world);
                    if (current != city)
                    {
                        OpenSession(current);
                    }
                    Session.Report(Cs2MapExporter.Export(world, Session.Storage, current));
                }
                catch (Exception ex)
                {
                    UnityEngine.Debug.LogException(ex);
                    var error = PlannerText.Error(ex);
                    Session.Report("导出失败：" + error.Get(true), "Export failed. " + error.Get(false));
                }
                version++;
            }
            SyncLayers();
        }

        private static bool Triggered(ProxyAction action)
        {
            return action != null && action.WasPerformedThisFrame();
        }

        /// <summary>将界面命令限制为已知选项；文件名和在线 ID 仍由会话或已扫描列表核对。</summary>
        /// <exception cref="ArgumentException">重建图元时规划的地图版本或图幅无效。</exception>
        internal void PanelCommand(string action, string value)
        {
            if (Session == null || !InCity)
            {
                return;
            }

            switch (action)
            {
                case nameof(Export): Export = true; return;
                case nameof(OpenWorkspace): OpenWorkspace = true; return;
                case nameof(OpenWebsite): OpenWebsite = true; return;
                case nameof(SearchOnline): SearchOnline = true; return;
                case nameof(OnlinePlan): OnlinePlan = value; return;
                case nameof(ToggleMaps): ToggleMaps = true; return;
                case nameof(Refresh): Refresh = true; return;
                case nameof(Import): Import = true; return;
                case nameof(Inbox):
                    // 同名文件可能刚被 AI 覆盖，重选当前行也要重新加载并打开叠图。
                    Session.Select(value);
                    ShowOverlay = Session.Layers.Visible;
                    version++;
                    return;
                case PlannerUISystem.PhaseKey:
                    if (int.TryParse(value, out int phase) && phase >= MapPlan.AllPhases && phase <= MapPlan.LastPhase)
                    {
                        Session.SetVisiblePhase(phase);
                        version++;
                    }
                    return;
                case nameof(LevelAll): LevelAll = true; return;
                case nameof(LevelGround): LevelGround = true; return;
                case nameof(LevelUnderground): LevelUnderground = true; return;
                case nameof(LevelElevated): LevelElevated = true; return;
                case nameof(PresetAll): PresetAll = true; break;
                case nameof(PresetHighways): PresetHighways = true; break;
                case nameof(PresetRoadsAndZones): PresetRoadsAndZones = true; break;
                case nameof(PresetTransit): PresetTransit = true; break;
                case nameof(ShowOverlay): ShowOverlay = !ShowOverlay; break;
                case nameof(Zones): Zones = !Zones; break;
                case nameof(Arterials): Arterials = !Arterials; break;
                case nameof(Highways): Highways = !Highways; break;
                case nameof(Transit): Transit = !Transit; break;
                case nameof(Notes): Notes = !Notes; break;
                case nameof(ShowCalibration): ShowCalibration = !ShowCalibration; break;
                case nameof(Opacity):
                    if (!int.TryParse(value, out int percent))
                    {
                        return;
                    }
                    Opacity = Math.Max(LayerVisibility.MinOpacity, Math.Min(LayerVisibility.MaxOpacity, percent / Percent));
                    break;
                default: return;
            }

            SyncLayers();
            ApplyAndSave();
        }

        /// <summary>退出城市时取消未开始的导出并释放图元数组。</summary>
        internal void CloseSession()
        {
            exportPending = false;
            if (Session != null)
            {
                Session.Dispose();
                Session = null;
                city = null;
                version++;
            }
        }
    }

    /// <summary>按游戏语言注册通俗易懂的原生选项标签、说明和快捷键名称。</summary>
    internal sealed class PlannerLocale : IDictionarySource
    {
        private readonly Dictionary<string, string> entries = new Dictionary<string, string>();

        internal PlannerLocale(CompanionSettings settings, bool chinese)
        {
            string brand = new PlannerText(PlannerText.ChineseName, PlannerText.EnglishName).Get(chinese);
            entries[settings.GetSettingsLocaleID()] = brand + " v" + PlannerText.ModVersion();
            entries[settings.GetBindingMapLocaleID()] = brand;
            if (chinese)
            {
                entries[settings.GetOptionTabLocaleID(CompanionSettings.Tab)] = brand;
                entries[settings.GetOptionGroupLocaleID(CompanionSettings.Sources)] = "1   导出当前地图去规划";
                entries[settings.GetOptionGroupLocaleID(CompanionSettings.Plans)] = "2   选择或搜索规划";
                entries[settings.GetOptionGroupLocaleID(CompanionSettings.Display)] = "快速开关与图层";
                entries[settings.GetOptionGroupLocaleID(CompanionSettings.Shortcuts)] = "游戏内快捷键（免进菜单秒切）";

                entries[settings.GetBindingKeyLocaleID(Mod.ToggleOverlayAction)] = "隐藏 / 显示规划图";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleZonesAction)] = "切换分区与设施";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleArterialsAction)] = "切换市内道路";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleHighwaysAction)] = "切换高速与立交";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleTransitAction)] = "切换公交与轨交";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleNotesAction)] = "切换地标与提示";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleGridAction)] = "切换对齐参考格";
                entries[settings.GetBindingKeyLocaleID(Mod.CycleElevationAction)] = "循环切换高程层次";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutElevation))] = "循环切换高程层次";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutElevation))] = "Ctrl+Shift+L 按全层、地面、高架、地下的顺序切换。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ToggleMaps))] = "只看当前地图 / 显示全部地图";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ToggleMaps))] = "默认只列出本图规划。点击可查看其他地图和通用示范，再点切回本图。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.LevelAll))] = "全层";
                entries[settings.GetOptionDescLocaleID(nameof(settings.LevelAll))] = "Ctrl+Shift+L 按全层、地面、高架、地下的顺序切换。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.LevelUnderground))] = "地下";
                entries[settings.GetOptionDescLocaleID(nameof(settings.LevelUnderground))] = "Ctrl+Shift+L 按全层、地面、高架、地下的顺序切换。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.LevelGround))] = "地面";
                entries[settings.GetOptionDescLocaleID(nameof(settings.LevelGround))] = "Ctrl+Shift+L 按全层、地面、高架、地下的顺序切换。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.LevelElevated))] = "高架";
                entries[settings.GetOptionDescLocaleID(nameof(settings.LevelElevated))] = "Ctrl+Shift+L 按全层、地面、高架、地下的顺序切换。";

                entries[settings.GetOptionLabelLocaleID(nameof(settings.Export))] = "导出地图并复制 AI 提示词";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Export))] = "保存地图工程并复制给本地 AI 助手的提示词。同一张地图只保留一个当前版本。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.SearchOnline))] = "搜索当前地图在线规划";
                entries[settings.GetOptionDescLocaleID(nameof(settings.SearchOnline))] = "将当前城市名和游戏版本发送给官网。没有相关作品时显示同代最新公开规划。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.OnlinePlan))] = "在线规划（选好自动下载显示）";
                entries[settings.GetOptionDescLocaleID(nameof(settings.OnlinePlan))] = "选择后自动校验、保存到当前地图的工作目录并贴地显示。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.WorkspaceRoot))] = @"统一工作目录（留空用默认“文档\SkylinesMapPlanner”）";
                entries[settings.GetOptionDescLocaleID(nameof(settings.WorkspaceRoot))] = @"填写绝对路径，如 D:\SkylinesPlans。系统会自动按游戏和地图分目录。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.OpenWorkspace))] = "打开工作目录";
                entries[settings.GetOptionDescLocaleID(nameof(settings.OpenWorkspace))] = "查看当前地图的 map.project.json 和所有 .smp.json 规划。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ResetWorkspace))] = "恢复默认目录";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ResetWorkspace))] = "重新使用系统文档目录，原位置的文件会保留。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.OpenWebsite))] = "打开规划官网（skylines.lingxiaotian.com）";
                entries[settings.GetOptionDescLocaleID(nameof(settings.OpenWebsite))] = "在浏览器打开官网进行在线规划、浏览图展广场或获取 AI 规划 Skill。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Inbox))] = "已保存的规划";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Inbox))] = "AI 规划助手传来的，或导入进来的规划都会列在这里，选好即显示。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Refresh))] = "刷新规划列表";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Refresh))] = "刚导出或发送了新规划后，点这里重新读取。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Import))] = "扫描“下载”文件夹导入";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Import))] = "自动去电脑“下载”文件夹读取刚下载的规划文件，不用手动找目录。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Status))] = "当前状态";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Status))] = "显示当前加载的规划名称和尺寸。";

                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShowOverlay))] = "显示规划图（总开关）";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShowOverlay))] = "不想看时一键隐藏全部线条，当前规划不会丢失。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.PresetAll))] = "全部显示";
                entries[settings.GetOptionDescLocaleID(nameof(settings.PresetAll))] = "一键打开所有规划图层。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.PresetHighways))] = "只看高速";
                entries[settings.GetOptionDescLocaleID(nameof(settings.PresetHighways))] = "只留高速公路和立交桥，开局拉大骨架最清爽。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.PresetRoadsAndZones))] = "道路+分区";
                entries[settings.GetOptionDescLocaleID(nameof(settings.PresetRoadsAndZones))] = "只留市内道路与分区范围，方便铺街坊和划区。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.PresetTransit))] = "只看公交";
                entries[settings.GetOptionDescLocaleID(nameof(settings.PresetTransit))] = "只留地铁、火车、公交线路和重要站点。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Zones))] = "分区与设施";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Zones))] = "住宅、商业、工业范围，以及学校医院等大建筑占位框。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Arterials))] = "市内道路";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Arterials))] = "主干道、次干道和街区小路。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Highways))] = "高速与立交";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Highways))] = "高速公路路幅和立交桥节点。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Transit))] = "公交与轨交";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Transit))] = "地铁、火车、有轨电车和公交路线。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Notes))] = "地标与提示";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Notes))] = "医院、机场等设施位置与施工提醒点。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShowCalibration))] = "对齐参考格";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShowCalibration))] = "显示 23×23 购地格、地图外框和正北方向。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Opacity))] = "线条透明度";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Opacity))] = "觉得线条太亮或挡视野时，可以往左调淡。";

                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutOverlay))] = "一键隐藏 / 显示规划图";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutOverlay))] = "默认 Ctrl+Shift+M，在游戏里随时开关。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutZones))] = "快速切换：分区与设施";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutZones))] = "默认 Ctrl+Shift+1，不用进菜单直接开关。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutArterials))] = "快速切换：市内道路";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutArterials))] = "默认 Ctrl+Shift+2。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutHighways))] = "快速切换：高速与立交";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutHighways))] = "默认 Ctrl+Shift+3。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutTransit))] = "快速切换：公交与轨交";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutTransit))] = "默认 Ctrl+Shift+4。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutNotes))] = "快速切换：地标与提示";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutNotes))] = "默认 Ctrl+Shift+5。";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutGrid))] = "快速切换：对齐参考格";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutGrid))] = "默认 Ctrl+Shift+G。";
            }
            else
            {
                entries[settings.GetOptionTabLocaleID(CompanionSettings.Tab)] = brand;
                entries[settings.GetOptionGroupLocaleID(CompanionSettings.Sources)] = "1   Export current map";
                entries[settings.GetOptionGroupLocaleID(CompanionSettings.Plans)] = "2   Choose or search for plans";
                entries[settings.GetOptionGroupLocaleID(CompanionSettings.Display)] = "Quick toggles & layers";
                entries[settings.GetOptionGroupLocaleID(CompanionSettings.Shortcuts)] = "In-game shortcuts";

                entries[settings.GetBindingKeyLocaleID(Mod.ToggleOverlayAction)] = "Show / hide overlay";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleZonesAction)] = "Toggle zones & facilities";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleArterialsAction)] = "Toggle city streets";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleHighwaysAction)] = "Toggle highways";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleTransitAction)] = "Toggle transit";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleNotesAction)] = "Toggle landmarks & notes";
                entries[settings.GetBindingKeyLocaleID(Mod.ToggleGridAction)] = "Toggle reference grid";
                entries[settings.GetBindingKeyLocaleID(Mod.CycleElevationAction)] = "Cycle elevation";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutElevation))] = "Cycle elevation";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutElevation))] = "Ctrl+Shift+L cycles through all levels, ground, elevated and underground.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ToggleMaps))] = "This map only / Show all maps";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ToggleMaps))] = "Show shared plans and other maps, or return to this map only.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.LevelAll))] = "All levels";
                entries[settings.GetOptionDescLocaleID(nameof(settings.LevelAll))] = "Ctrl+Shift+L cycles through all levels, ground, elevated and underground.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.LevelUnderground))] = "Underground";
                entries[settings.GetOptionDescLocaleID(nameof(settings.LevelUnderground))] = "Ctrl+Shift+L cycles through all levels, ground, elevated and underground.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.LevelGround))] = "Ground";
                entries[settings.GetOptionDescLocaleID(nameof(settings.LevelGround))] = "Ctrl+Shift+L cycles through all levels, ground, elevated and underground.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.LevelElevated))] = "Elevated";
                entries[settings.GetOptionDescLocaleID(nameof(settings.LevelElevated))] = "Ctrl+Shift+L cycles through all levels, ground, elevated and underground.";

                entries[settings.GetOptionLabelLocaleID(nameof(settings.Export))] = "Export map and copy AI prompt";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Export))] = "Save the map and copy a prompt for your local AI assistant.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.SearchOnline))] = "Search online for this map";
                entries[settings.GetOptionDescLocaleID(nameof(settings.SearchOnline))] = "Send the city name and game version to the gallery. If empty, show recent plans for this game.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.OnlinePlan))] = "Online plans (download and display)";
                entries[settings.GetOptionDescLocaleID(nameof(settings.OnlinePlan))] = "Select a plan to save it to the current map folder and display it.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.WorkspaceRoot))] = "Workspace (leave blank for Documents/SkylinesMapPlanner)";
                entries[settings.GetOptionDescLocaleID(nameof(settings.WorkspaceRoot))] = "Enter an absolute path. Game and map folders are added automatically.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.OpenWorkspace))] = "Open workspace";
                entries[settings.GetOptionDescLocaleID(nameof(settings.OpenWorkspace))] = "View map.project.json and local plans for this map.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ResetWorkspace))] = "Restore default workspace";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ResetWorkspace))] = "Use Documents again. Existing files stay in their original locations.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.OpenWebsite))] = "Open Planner Website (skylines.lingxiaotian.com)";
                entries[settings.GetOptionDescLocaleID(nameof(settings.OpenWebsite))] = "Open the official planner website and showcase gallery in your browser.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Inbox))] = "Saved plans";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Inbox))] = "Select any imported plan to display on the ground.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Refresh))] = "Refresh list";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Refresh))] = "Check for newly added plans.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Import))] = "Import from Downloads";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Import))] = "Automatically scan your Downloads folder for *.smp.json plan files.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Status))] = "Status";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Status))] = "Shows the active plan name and map size.";

                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShowOverlay))] = "Show overlay";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShowOverlay))] = "Turn all guide lines on or off without losing your loaded plan.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.PresetAll))] = "Show all";
                entries[settings.GetOptionDescLocaleID(nameof(settings.PresetAll))] = "Turn on every construction layer.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.PresetHighways))] = "Highways only";
                entries[settings.GetOptionDescLocaleID(nameof(settings.PresetHighways))] = "Focus on highways and interchanges.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.PresetRoadsAndZones))] = "Roads + Zones";
                entries[settings.GetOptionDescLocaleID(nameof(settings.PresetRoadsAndZones))] = "Focus on local streets and zoning.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.PresetTransit))] = "Transit only";
                entries[settings.GetOptionDescLocaleID(nameof(settings.PresetTransit))] = "Focus on metro, rail, bus routes and landmarks.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Zones))] = "Zones & facilities";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Zones))] = "Show zoning borders and building footprints.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Arterials))] = "City streets";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Arterials))] = "Show arterial, collector and local roads.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Highways))] = "Highways & interchanges";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Highways))] = "Show highway widths and interchange markers.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Transit))] = "Public transit";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Transit))] = "Show metro, rail, tram and bus lines.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Notes))] = "Landmarks & tips";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Notes))] = "Show hospitals, schools, airports and notes.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShowCalibration))] = "Reference grid";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShowCalibration))] = "Show 23×23 tiles, map border and true north.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.Opacity))] = "Line opacity";
                entries[settings.GetOptionDescLocaleID(nameof(settings.Opacity))] = "Fade guide lines when you want a clearer terrain view.";

                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutOverlay))] = "Show / hide overlay";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutOverlay))] = "Default: Ctrl+Shift+M.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutZones))] = "Quick toggle: Zones";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutZones))] = "Default: Ctrl+Shift+1.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutArterials))] = "Quick toggle: Streets";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutArterials))] = "Default: Ctrl+Shift+2.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutHighways))] = "Quick toggle: Highways";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutHighways))] = "Default: Ctrl+Shift+3.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutTransit))] = "Quick toggle: Transit";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutTransit))] = "Default: Ctrl+Shift+4.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutNotes))] = "Quick toggle: Landmarks";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutNotes))] = "Default: Ctrl+Shift+5.";
                entries[settings.GetOptionLabelLocaleID(nameof(settings.ShortcutGrid))] = "Quick toggle: Grid";
                entries[settings.GetOptionDescLocaleID(nameof(settings.ShortcutGrid))] = "Default: Ctrl+Shift+G.";
            }
        }

        /// <summary>由原生本地化系统读取字典。</summary>
        public IEnumerable<KeyValuePair<string, string>> ReadEntries(
            IList<IDictionaryEntryError> errors,
            Dictionary<string, int> indexCounts)
        {
            return entries;
        }

        /// <summary>字典无原生资源，生命周期由本地化管理器负责。</summary>
        public void Unload()
        {
        }
    }
}
