using System;
using System.Collections.Generic;
using ColossalFramework.Globalization;
using ColossalFramework.UI;
using SkylinesMapPlanner.Core;
using UnityEngine;

namespace SkylinesMapPlanner.CS1
{
    /// <summary>为初代原生控件绑定双语标题，跟随游戏语言而非操作系统区域设置。</summary>
    internal sealed class Cs1Locale : MonoBehaviour
    {
        internal const string Guide =
            "1. 进地图后点右下角“规划图”，再点“导出地图并复制 AI 提示词”。\n"
            + "2. 把提示词粘贴给本地 AI 助手，或在面板搜索当前地图的在线规划。\n"
            + "3. 点本机或在线规划即可贴地显示，也可从下载文件夹导入 .smp.json。";
        private const string EnglishGuide =
            "1. Open Planner at the bottom right and click Export map & copy AI prompt.\n"
            + "2. Paste the prompt into your local AI assistant or search online for this map.\n"
            + "3. Select a local or online plan to display it, or import .smp.json files from Downloads.";

        private static readonly Dictionary<string, string> English = new Dictionary<string, string>
        {
            { PlannerText.ChineseName, PlannerText.EnglishName },
            { Guide, EnglishGuide },
            { "三步使用指南", "Getting started" },
            { "本机目录与快捷操作", "Workspace and shortcuts" },
            { "手动搜索会向官网发送地图名和游戏版本。导出文件保留在本机。", "Online searches send the map name and game version to the gallery. Exports stay on this computer." },
            { "工作目录（留空则用“文档\\SkylinesMapPlanner”）", "Workspace (blank uses Documents\\SkylinesMapPlanner)" },
            { "恢复默认目录", "Reset workspace" },
            { "打开工作目录", "Open workspace" },
            { "立即扫描“下载”文件夹导入", "Import plans from Downloads" },
            { "打开规划官网（skylines.lingxiaotian.com）", "Open planner website (skylines.lingxiaotian.com)" },
            { "默认显示设置", "Display defaults" },
            { "进地图显示右下角“规划图”入口按钮", "Show the Planner button in the bottom right when a map loads" },
            { "重置右下角按钮位置", "Reset Planner button position" },
            { "默认显示对齐参考格", "Show the reference grid by default" },
            { "默认线条透明度", "Default line opacity" },
            { "一期起步", "P1 Start" },
            { "至二期", "P1–2" },
            { "至三期", "P1–3" },
            { "全部", "All" },
            { "全层", "All levels" },
            { "地下", "Underground" },
            { "地面", "Ground" },
            { "高架", "Elevated" },
            { "分区与设施", "Zones & facilities" },
            { "市内道路", "City streets" },
            { "高速与立交", "Highways & junctions" },
            { "公交与轨交", "Public transit" },
            { "地标与提示", "Landmarks & notes" },
            { "对齐参考格", "Reference grid" },
            { "Ctrl+Shift 配合 M 面板 · H 显隐 · 0 全层 · 1–5 / G 图层", "Ctrl+Shift + M panel · H overlay · 0 all levels · 1–5 / G layers" },
            { "打开官网", "Website" },
            { "1   导出当前地图", "1   Export current map" },
            { "导出地图并复制 AI 提示词", "Export map & copy AI prompt" },
            { "2   选择规划直接显示", "2   Select a plan to display" },
            { "本机规划", "Local" },
            { "搜当前地图在线规划", "Search this map online" },
            { "导入下载", "Import" },
            { "打开目录", "Folder" },
            { "3   快速开关图层", "3   Presets and layers" },
            { "全部显示", "Show all" },
            { "只看高速", "Highways" },
            { "道路+分区", "Roads + zones" },
            { "只看公交", "Transit" },
            { "透明度", "Opacity" }
        };

        private readonly Dictionary<UITextComponent, string> captions = new Dictionary<UITextComponent, string>();
        private Action refresh;

        /// <summary>创意工坊可能在游戏初始化前查询名称。管理器尚未就绪时先用英文。</summary>
        internal static bool Chinese
        {
            get
            {
                try
                {
                    LocaleManager manager = LocaleManager.instance;
                    if (manager == null)
                    {
                        return false;
                    }
                    string language = manager.language;
                    return PlannerText.IsChinese(language) || (!string.IsNullOrEmpty(language)
                        && language.IndexOf("chinese", StringComparison.OrdinalIgnoreCase) >= 0);
                }
                catch (Exception)
                {
                    return false;
                }
            }
        }

        internal static string Text(string zh, string en)
        {
            if (Chinese)
            {
                return zh;
            }
            return en;
        }

        internal static string Caption(string key)
        {
            if (!Chinese && English.TryGetValue(key, out string translated))
            {
                return translated;
            }
            return key;
        }

        /// <summary>只在模板创建后、填入用户规划前收集一次固定标题，避免误翻译输入框和用户内容。</summary>
        internal static void Bind(UIComponent root, Action refresh = null)
        {
            var binding = root.gameObject.AddComponent<Cs1Locale>();
            binding.refresh = refresh;
            binding.Collect(root);
            binding.Apply();
            LocaleManager.eventLocaleChanged += binding.Apply;
        }

        private void Collect(UIComponent root)
        {
            if (root is UITextField)
            {
                return;
            }
            if (root is UITextComponent label && !string.IsNullOrEmpty(label.text) && English.ContainsKey(label.text))
            {
                captions[label] = label.text;
            }
            foreach (UIComponent child in root.components)
            {
                Collect(child);
            }
        }

        private void Apply()
        {
            foreach (var item in captions)
            {
                if (item.Key != null)
                {
                    item.Key.text = Caption(item.Value);
                }
            }
            if (refresh != null)
            {
                refresh();
            }
        }

        // 选项页和存档面板寿命不同，分别解除静态事件，避免退出关卡后仍访问旧控件。
        private void OnDestroy()
        {
            LocaleManager.eventLocaleChanged -= Apply;
        }
    }
}
