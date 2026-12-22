using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;

namespace SkylinesMapPlanner.Installer
{
    /// <summary>表示一款支持自动管理天际线规划器 Mod 的游戏代际。</summary>
    internal enum GameTarget
    {
        Cs1,
        Cs2
    }

    /// <summary>描述单款游戏的本地目录检测结果、当前已装版本与路径。</summary>
    internal sealed class GameInstallStatus
    {
        public GameTarget Target;
        public string DisplayName;
        public string UserDataDir;
        public string ModDir;
        public string DllPath;
        public bool GameDataDetected;
        public bool ModInstalled;
        public string InstalledVersion;
    }

    /// <summary>描述一次安装、在线更新或卸载操作的执行结果。</summary>
    internal sealed class InstallActionResult
    {
        public GameTarget Target;
        public string DisplayName;
        public bool Success;
        public string TargetPath;
        public string InstalledVersion;
        public string SourceLabel;
        public string Message;
    }

    /// <summary>
    /// 天际线规划器 Mod 管理核心：检测游戏与已装版本、支持离线内置安装与线上最新包更新、安全卸载。
    /// </summary>
    internal static class ModInstallerCore
    {
        internal const string Version = "1.0.0";
        internal const string ModFolderName = "SkylinesMapPlanner";
        internal const string ModDllName = "SkylinesMapPlanner.dll";
        internal const string ModReadmeName = "README.txt";
        internal const string WebsiteUrl = "https://skylines.lingxiaotian.com";
        internal const string RepoUrl = "https://github.com/legeling/skylines-map-kit";

        private const string Cs1ResourceName = "SkylinesMapPlanner.Installer.Payloads.cs1.SkylinesMapPlanner.dll";
        private const string Cs2ResourceName = "SkylinesMapPlanner.Installer.Payloads.cs2.SkylinesMapPlanner.dll";
        private const string TempSuffix = ".tmp";
        private const string BackupSuffix = ".bak";

        /// <summary>检测指定游戏的本地用户目录、Mod 安装状态以及已安装 DLL 的真实版本号。</summary>
        internal static GameInstallStatus Inspect(GameTarget target, string customUserDataDir)
        {
            string userDataDir = ResolveUserDataDir(target, customUserDataDir);
            string modDir = ResolveModDir(target, userDataDir);
            string dllPath = Path.Combine(modDir, ModDllName);

            var status = new GameInstallStatus();
            status.Target = target;
            status.DisplayName = GetDisplayName(target);
            status.UserDataDir = userDataDir;
            status.ModDir = modDir;
            status.DllPath = dllPath;
            status.GameDataDetected = Directory.Exists(userDataDir);
            status.ModInstalled = File.Exists(dllPath);
            status.InstalledVersion = ReadInstalledVersion(dllPath);
            return status;
        }

        /// <summary>返回指定游戏代际的中文显示名称。</summary>
        internal static string GetDisplayName(GameTarget target)
        {
            if (target == GameTarget.Cs1)
            {
                return "《城市：天际线》（CS1）";
            }

            return "《都市：天际线 II》（CS2）";
        }

        /// <summary>返回统一的玩家地图与规划工作目录（文档\SkylinesMapPlanner）。</summary>
        internal static string ResolveWorkspaceRoot()
        {
            string docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
            return Path.Combine(docs, ModFolderName);
        }

        /// <summary>返回指定游戏代际的默认用户数据目录（支持测试时通过参数覆盖）。</summary>
        internal static string ResolveUserDataDir(GameTarget target, string customUserDataDir)
        {
            if (!string.IsNullOrEmpty(customUserDataDir))
            {
                return Path.GetFullPath(customUserDataDir);
            }

            if (target == GameTarget.Cs1)
            {
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                return Path.Combine(Path.Combine(localAppData, "Colossal Order"), "Cities_Skylines");
            }

            string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string localLow = Path.Combine(Path.Combine(userProfile, "AppData"), "LocalLow");
            return Path.Combine(Path.Combine(localLow, "Colossal Order"), "Cities Skylines II");
        }

        /// <summary>返回对应游戏下的天际线规划器 Mod 独立安装目录，只操作本插件子目录。</summary>
        internal static string ResolveModDir(GameTarget target, string userDataDir)
        {
            if (target == GameTarget.Cs1)
            {
                string addons = Path.Combine(userDataDir, "Addons");
                string mods = Path.Combine(addons, "Mods");
                return Path.Combine(mods, ModFolderName);
            }

            string cs2Mods = Path.Combine(userDataDir, "Mods");
            return Path.Combine(cs2Mods, ModFolderName);
        }

        /// <summary>
        /// 安装或更新指定游戏的 Mod。
        /// 当线上检测到比内置版更新的 Release 且提供有效下载地址时优先拉取线上最新版；否则使用离线内置版。
        /// </summary>
        internal static InstallActionResult InstallOrUpdate(
            GameTarget target,
            string customUserDataDir,
            ReleaseInfo latestRelease,
            bool preferOnline)
        {
            GameInstallStatus status = Inspect(target, customUserDataDir);
            var result = new InstallActionResult();
            result.Target = target;
            result.DisplayName = status.DisplayName;
            result.TargetPath = status.ModDir;

            try
            {
                byte[] payload = null;
                string versionText = Version;
                string sourceLabel = "离线内置版";

                string onlineZipUrl = ResolveOnlineZipUrl(target, latestRelease);
                bool shouldDownloadOnline = false;
                if (!string.IsNullOrEmpty(onlineZipUrl) && latestRelease != null)
                {
                    if (preferOnline || ReleaseUpdater.CompareVersions(latestRelease.VersionText, Version) > 0)
                    {
                        shouldDownloadOnline = true;
                    }
                }

                if (shouldDownloadOnline)
                {
                    payload = ReleaseUpdater.DownloadModDllFromZip(onlineZipUrl);
                    versionText = latestRelease.VersionText;
                    sourceLabel = "线上最新版";
                }
                else
                {
                    payload = ReadEmbeddedPayload(target);
                }

                Directory.CreateDirectory(status.ModDir);
                WriteFileAtomically(status.DllPath, payload);

                string readmePath = Path.Combine(status.ModDir, ModReadmeName);
                byte[] readmeBytes = Encoding.UTF8.GetBytes(BuildReadme(target, versionText));
                WriteFileAtomically(readmePath, readmeBytes);

                string verifiedVersion = ReadInstalledVersion(status.DllPath);
                if (string.IsNullOrEmpty(verifiedVersion))
                {
                    verifiedVersion = versionText;
                }

                result.Success = true;
                result.InstalledVersion = verifiedVersion;
                result.SourceLabel = sourceLabel;
                result.Message = "已通过" + sourceLabel + "安装 v" + verifiedVersion + "：" + status.DllPath;
                return result;
            }
            catch (IOException ex)
            {
                result.Success = false;
                result.Message = "写入失败（请先关闭正在运行的游戏再重试）：" + ex.Message;
                return result;
            }
            catch (UnauthorizedAccessException ex)
            {
                result.Success = false;
                result.Message = "目录权限不足，请检查杀毒软件拦截或尝试管理员运行：" + ex.Message;
                return result;
            }
            catch (Exception ex)
            {
                result.Success = false;
                result.Message = "安装失败：" + ex.Message;
                return result;
            }
        }

        /// <summary>卸载指定游戏下的天际线规划器 Mod（仅删除 SkylinesMapPlanner 子目录，不碰玩家规划文件）。</summary>
        internal static InstallActionResult Uninstall(GameTarget target, string customUserDataDir)
        {
            GameInstallStatus status = Inspect(target, customUserDataDir);
            var result = new InstallActionResult();
            result.Target = target;
            result.DisplayName = status.DisplayName;
            result.TargetPath = status.ModDir;

            try
            {
                if (!Directory.Exists(status.ModDir))
                {
                    result.Success = true;
                    result.Message = "未检测到已安装的天际线规划器 Mod，无需卸载。";
                    return result;
                }

                Directory.Delete(status.ModDir, true);
                result.Success = true;
                result.Message = "已卸载天际线规划器 Mod（你在「文档\\SkylinesMapPlanner」里的规划方案已完整保留）。";
                return result;
            }
            catch (IOException ex)
            {
                result.Success = false;
                result.Message = "卸载失败（请先关闭正在运行的游戏再重试）：" + ex.Message;
                return result;
            }
            catch (Exception ex)
            {
                result.Success = false;
                result.Message = "卸载失败：" + ex.Message;
                return result;
            }
        }

        /// <summary>从磁盘上的 SkylinesMapPlanner.dll 读取真实文件版本号，未安装或无法读取时返回空串。</summary>
        internal static string ReadInstalledVersion(string dllPath)
        {
            if (string.IsNullOrEmpty(dllPath) || !File.Exists(dllPath))
            {
                return "";
            }

            try
            {
                FileVersionInfo info = FileVersionInfo.GetVersionInfo(dllPath);
                string raw = info.ProductVersion;
                if (string.IsNullOrEmpty(raw))
                {
                    raw = info.FileVersion;
                }
                return ReleaseUpdater.NormalizeVersionText(raw);
            }
            catch
            {
                return "";
            }
        }

        private static string ResolveOnlineZipUrl(GameTarget target, ReleaseInfo release)
        {
            if (release == null)
            {
                return "";
            }

            if (target == GameTarget.Cs1)
            {
                return release.Cs1ZipUrl;
            }
            return release.Cs2ZipUrl;
        }

        /// <summary>从当前可执行文件内嵌资源读取对应代际的已编译 Mod DLL。</summary>
        private static byte[] ReadEmbeddedPayload(GameTarget target)
        {
            string resourceName = Cs2ResourceName;
            if (target == GameTarget.Cs1)
            {
                resourceName = Cs1ResourceName;
            }

            Assembly assembly = Assembly.GetExecutingAssembly();
            using (Stream stream = assembly.GetManifestResourceStream(resourceName))
            {
                if (stream == null)
                {
                    throw new InvalidOperationException("安装包内缺少内嵌组件：" + resourceName);
                }

                using (var buffer = new MemoryStream())
                {
                    stream.CopyTo(buffer);
                    return buffer.ToArray();
                }
            }
        }

        /// <summary>先写临时文件再替换目标文件，避免中途中断导致损坏的半截 DLL 留在游戏目录。</summary>
        private static void WriteFileAtomically(string destinationPath, byte[] bytes)
        {
            string tempPath = destinationPath + TempSuffix;
            string backupPath = destinationPath + BackupSuffix;

            File.WriteAllBytes(tempPath, bytes);
            if (File.Exists(destinationPath))
            {
                File.Replace(tempPath, destinationPath, backupPath, true);
                if (File.Exists(backupPath))
                {
                    File.Delete(backupPath);
                }
                return;
            }

            File.Move(tempPath, destinationPath);
        }

        /// <summary>生成随 Mod 一同释放的中文使用提示文本。</summary>
        private static string BuildReadme(GameTarget target, string versionText)
        {
            var sb = new StringBuilder();
            sb.AppendLine("天际线规划器 (Skylines Map Planner) — 游戏内 Mod v" + versionText);
            sb.AppendLine("官网与图展广场：" + WebsiteUrl);
            sb.AppendLine("开源仓库：" + RepoUrl);
            sb.AppendLine();

            if (target == GameTarget.Cs1)
            {
                sb.AppendLine("【CS1 启用方式】");
                sb.AppendLine("1. 启动《城市：天际线》，打开「内容管理器 -> 模组」，勾选启用「天际线规划器 (Skylines Map Planner)」。");
                sb.AppendLine("2. 进入存档后点击右下角「规划图」按钮即可导出地图、复制 AI 提示词或搜索在线规划。");
                sb.AppendLine("3. 常用快捷键：Ctrl+Shift+M 开关面板，Ctrl+Shift+H 显隐叠图，Ctrl+Shift+0 切换全层/地下/地面/高架。");
                return sb.ToString();
            }

            sb.AppendLine("【CS2 启用方式】");
            sb.AppendLine("1. 启动《都市：天际线 II》，进入游戏后按 Esc 打开「选项 -> 天际线规划器」。");
            sb.AppendLine("2. 点击「导出地图并复制 AI 提示词」或直接按当前地图搜索官网公开规划。");
            sb.AppendLine("3. 常用快捷键：Ctrl+Shift+M 显隐叠图，Ctrl+Shift+L 切换全层/地下/地面/高架，Ctrl+Shift+1~5 切换图层。");
            return sb.ToString();
        }
    }
}
