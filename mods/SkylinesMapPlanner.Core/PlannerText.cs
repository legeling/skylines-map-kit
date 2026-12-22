using System;
using System.IO;
using System.Net;

namespace SkylinesMapPlanner.Core
{
    /// <summary>保留两种语言的短文案。切换语言时只选择现成文本，不重复执行导出或联网操作。</summary>
    public struct PlannerText
    {
        public const string ChineseName = "天际线规划器";
        public const string EnglishName = "Skylines Map Planner";
        private readonly string chinese;
        private readonly string english;

        /// <summary>保存同一条消息的两个版本，用户的文件名和作品名保持原样。</summary>
        public PlannerText(string chinese, string english)
        {
            this.chinese = chinese;
            this.english = english;
        }

        /// <summary>按游戏语言选择文案，不依赖系统区域格式。</summary>
        public string Get(bool useChinese)
        {
            if (useChinese)
            {
                return chinese;
            }
            return english;
        }

        /// <summary>中文游戏语言含简繁体区域变体，其余语言统一回退英文。</summary>
        public static bool IsChinese(string locale)
        {
            return !string.IsNullOrEmpty(locale) && locale.StartsWith("zh", StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>不向英文界面透传中文解析器消息，也不向中文界面透传其他语言的系统错误。</summary>
        public static PlannerText Error(Exception error, bool online = false)
        {
            if (error is FileNotFoundException || error is DirectoryNotFoundException)
            {
                return new PlannerText("找不到文件或目录，请检查路径并刷新。", "File or folder not found. Check the path and refresh.");
            }
            if (error is UnauthorizedAccessException)
            {
                return new PlannerText("无权访问，请检查工作目录权限。", "Access denied. Check workspace permissions.");
            }
            if (error is WebException)
            {
                return new PlannerText("网络请求失败，请检查网络连接。", "Request failed. Check your connection.");
            }
            if (error is FormatException)
            {
                return new PlannerText("规划或响应无效，请检查文件格式和游戏版本。", "Invalid plan or response. Check the format and game version.");
            }
            if (error is ArgumentException)
            {
                return new PlannerText("输入无效，请检查工作目录绝对路径和地图标识。", "Invalid input. Check the absolute workspace path and map ID.");
            }
            if (error is IOException)
            {
                // Core 的路径与响应检查会提供具体中文原因，保留它，避免把超限和连接失败混为一谈。
                const char FirstIdeograph = '\u4e00';
                const char LastIdeograph = '\u9fff';
                string message = error.Message;
                string zh = "无法读写文件，请检查路径和权限。";
                string en = "Cannot read or save the file. Check the path and permissions.";
                if (online)
                {
                    zh = "无法下载或保存规划，请检查网络和工作目录。";
                    en = "Cannot download or save the plan. Check your connection and workspace.";
                }
                if (!string.IsNullOrEmpty(message) && message[0] >= FirstIdeograph && message[0] <= LastIdeograph)
                {
                    zh = message;
                }
                return new PlannerText(zh, en);
            }
            return new PlannerText("操作失败，请稍后重试。", "Operation failed. Please try again.");
        }
    }
}
