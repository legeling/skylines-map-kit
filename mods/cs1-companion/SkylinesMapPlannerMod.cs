using System;
using ColossalFramework.UI;
using ICities;
using SkylinesMapPlanner.Core;
using UnityEngine;

namespace SkylinesMapPlanner.CS1
{
    /// <summary>游戏选项提供三步指南、文件夹操作和跨存档生效的本机偏好。</summary>
    public sealed class SkylinesMapPlannerMod : IUserMod
    {
        private const string WorkspaceKey = "SkylinesMapPlanner.WorkspaceRoot";
        private const string LauncherKey = "SkylinesMapPlanner.ShowLauncher";
        private const string GridKey = "SkylinesMapPlanner.ShowGrid";
        private const string OpacityKey = "SkylinesMapPlanner.Opacity";
        private const int Enabled = 1;
        private const int Disabled = 0;
        private const float GuideWidth = 680f;
        private const float GuideScale = 0.95f;

        internal static string Workspace { get { return PlayerPrefs.GetString(WorkspaceKey, ""); } }
        internal static bool ShowLauncher { get { return PlayerPrefs.GetInt(LauncherKey, Enabled) != 0; } }
        internal static bool ShowGrid { get { return PlayerPrefs.GetInt(GridKey, Disabled) != 0; } }
        internal static float Opacity { get { return PlayerPrefs.GetFloat(OpacityKey, LayerVisibility.DefaultOpacity); } }

        public string Name
        {
            get
            {
                return Cs1Locale.Caption(PlannerText.ChineseName) + " v" + PlannerText.ModVersion();
            }
        }
        public string Description
        {
            get
            {
                return Cs1Locale.Text(
                    "点击右下角“规划图”导出地图并复制 AI 提示词，选择本机或在线规划。Ctrl+Shift+M 开关面板，Ctrl+Shift+H 显隐线条。",
                    "Open Planner at the bottom right to export a map, copy an AI prompt or choose a plan. Ctrl+Shift+M toggles the panel. Ctrl+Shift+H toggles the overlay.");
            }
        }

        /// <summary>仅在游戏选项页使用游戏提供的分组与控件模板，主菜单也能打开文件夹和导入。</summary>
        public void OnSettingsUI(UIHelperBase helper)
        {
            var guide = helper.AddGroup("三步使用指南");
            var content = (UIComponent)((UIHelper)guide).self;
            var label = content.AddUIComponent<UILabel>();
            label.font = UIView.GetAView().defaultFont;
            label.autoSize = false;
            label.width = GuideWidth;
            label.wordWrap = true;
            label.autoHeight = true;
            label.textScale = GuideScale;
            label.text = Cs1Locale.Guide;

            var files = helper.AddGroup("本机目录与快捷操作");
            var status = ((UIComponent)((UIHelper)files).self).AddUIComponent<UILabel>();
            status.font = UIView.GetAView().defaultFont;
            status.textScale = GuideScale;
            status.autoSize = false;
            status.width = GuideWidth;
            status.wordWrap = true;
            status.autoHeight = true;
            status.text = "手动搜索会向官网发送地图名和游戏版本。导出文件保留在本机。";
            int loadedCopies = PlannerText.CountLoadedModAssemblies();
            if (loadedCopies > 1)
            {
                status.text = PlannerText.DuplicateInstallWarning(loadedCopies).Get(Cs1Locale.Chinese);
            }
            Action<string> feedback = message =>
            {
                status.text = message;
                Debug.Log(CompanionLoading.Prefix + message);
            };
            // 初代模板要求非空的编辑回调。等玩家回车或移开焦点再校验，避免逐字扫描磁盘。
            UITextField field = null;
            field = (UITextField)files.AddTextfield(
                @"工作目录（留空则用“文档\SkylinesMapPlanner”）",
                Workspace,
                _ => { },
                value => SaveWorkspace(field, value, feedback));
            field.submitOnFocusLost = true;
            files.AddButton("恢复默认目录", () => SaveWorkspace(field, "", feedback));
            files.AddButton("打开工作目录", () => RunLocal(false, feedback));
            files.AddButton("立即扫描“下载”文件夹导入", () => RunLocal(true, feedback));
            files.AddButton("打开规划官网（skylines.lingxiaotian.com）", () => OpenWebsite(feedback));

            var defaults = helper.AddGroup("默认显示设置");
            defaults.AddCheckbox(
                "进地图显示右下角“规划图”入口按钮",
                ShowLauncher,
                value =>
                {
                    SaveFlag(LauncherKey, value);
                    if (CompanionLoading.Launcher != null)
                    {
                        CompanionLoading.Launcher.SetShown(value);
                    }
                });
            defaults.AddButton("重置右下角按钮位置", PlannerLauncherButton.ResetPosition);
            defaults.AddCheckbox("默认显示对齐参考格", ShowGrid, value => SaveFlag(GridKey, value));
            defaults.AddSlider(
                "默认线条透明度",
                LayerVisibility.MinOpacity,
                LayerVisibility.MaxOpacity,
                PlanManagerPanel.SliderStep,
                Opacity,
                value =>
                {
                    PlayerPrefs.SetFloat(OpacityKey, value);
                    PlayerPrefs.Save();
                });
            Cs1Locale.Bind((UIComponent)((UIHelper)helper).self);
        }

        private static void SaveFlag(string key, bool value)
        {
            int flag = Disabled;
            if (value)
            {
                flag = Enabled;
            }
            PlayerPrefs.SetInt(key, flag);
            PlayerPrefs.Save();
        }

        /// <summary>主菜单也能直接打开规划官网与图展广场。</summary>
        private static void OpenWebsite(Action<string> feedback)
        {
            Application.OpenURL(OnlineGalleryClient.SiteOrigin);
            feedback(Cs1Locale.Text("已在浏览器打开官网：", "Opened website: ") + OnlineGalleryClient.SiteOrigin);
        }

        /// <summary>新路径通过校验后才持久化，输入错误时让玩家看到实际生效的位置。</summary>
        private static void SaveWorkspace(UITextField field, string value, Action<string> feedback)
        {
            try
            {
                string setting = (value ?? "").Trim();
                PlanStorage next = CompanionLoading.Storage(setting);
                next.MapFolder(PlanStorage.Shared);
                if (setting != Workspace && CompanionLoading.Panel != null)
                {
                    CompanionLoading.Panel.ChangeWorkspace(next);
                }
                PlayerPrefs.SetString(WorkspaceKey, setting);
                PlayerPrefs.Save();
                feedback(Cs1Locale.Text("工作目录：", "Workspace: ") + next.WorkspaceRoot);
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                feedback(Cs1Locale.Text("无法切换工作目录：", "Workspace unchanged. ") + PlannerText.Error(ex).Get(Cs1Locale.Chinese));
            }
            field.text = Workspace;
        }

        /// <summary>主菜单没有关卡上下文时使用共享文件夹，关卡内始终定位到当前地图。</summary>
        private static void RunLocal(bool import, Action<string> feedback)
        {
            try
            {
                var panel = CompanionLoading.Panel;
                if (panel != null)
                {
                    if (import)
                    {
                        panel.Import();
                    }
                    else
                    {
                        panel.OpenFolder();
                    }
                    feedback(panel.CurrentStatus);
                    return;
                }
                PlanStorage storage = CompanionLoading.Storage(Workspace);
                if (import)
                {
                    int count = storage.ImportDownloads(PlanStorage.Shared).Length;
                    feedback(Cs1Locale.Text("已导入 " + count + " 份规划", "Plans imported: " + count));
                    return;
                }
                storage.OpenFolder(PlanStorage.Shared);
                feedback(Cs1Locale.Text("已打开工作目录：", "Opened workspace: ") + storage.MapFolder(PlanStorage.Shared));
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                feedback(PlannerText.Error(ex).Get(Cs1Locale.Chinese));
            }
        }
    }
}
