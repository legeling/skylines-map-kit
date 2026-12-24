using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace SkylinesMapPlanner.Installer
{
    /// <summary>表示一款支持自动管理天际线规划器 Mod 的游戏代际。</summary>
    internal enum GameTarget
    {
        Cs1,
        Cs2
    }

    /// <summary>描述单款游戏的本地目录检测结果、创意工坊订阅状态与当前已装版本。</summary>
    internal sealed class GameInstallStatus
    {
        public GameTarget Target;
        public string DisplayName;
        public string UserDataDir;
        public string ModDir;
        public string DllPath;
        public bool GameDataDetected;
        public bool ModInstalled;
        public bool MissingInterface;
        public string InstalledVersion;
        public bool WorkshopInstalled;
        public string WorkshopDllPath;
        public string WorkshopVersion;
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
        internal const string ModFolderName = "SkylinesMapPlanner";
        internal const string ModDllName = "SkylinesMapPlanner.dll";
        internal const string ModuleName = ModFolderName + ".mjs";
        internal const string StylesName = ModFolderName + ".css";
        internal const string ModReadmeName = "README.txt";
        internal const string WebsiteUrl = "https://skylines.lingxiaotian.com";
        internal const string RepoUrl = "https://github.com/legeling/skylines-map-kit";
        internal const string Cs1WorkshopAppId = "255710";
        internal const string Cs1WorkshopItemId = "3861079348";
        internal const string Cs1WorkshopUrl = "https://steamcommunity.com/sharedfiles/filedetails/?id=3861079348";
        internal const string Cs2ParadoxModId = "173664";
        internal const string Cs2ParadoxModUrl = "https://mods.paradoxplaza.com/mods/173664/Windows";

        private const string FallbackVersion = "1.0.4";
        private const string SteamRegistrySubKey = @"Software\Valve\Steam";
        private const string SteamPathValueName = "SteamPath";
        private const string Cs2CacheFolderName = ".cache";
        private const string Cs2ModsFolderName = "Mods";
        private static readonly string[] Cs2SubscribedRoots =
        {
            "pdx_mods",
            "mods_subscribed"
        };
        private const string Cs1ResourcePrefix = "SkylinesMapPlanner.Installer.Payloads.cs1.";
        private const string Cs2ResourcePrefix = "SkylinesMapPlanner.Installer.Payloads.cs2.";
        private static readonly string[] Cs1Files =
        {
            ModDllName
        };
        private static readonly string[] Cs2Files =
        {
            ModuleName,
            StylesName,
            ModDllName
        };
        private const string TempSuffix = ".tmp";
        private const string BackupSuffix = ".bak";
        private static readonly Regex LibraryPathRegex = new Regex("\"path\"\\s+\"([^\"]+)\"", RegexOptions.Compiled);

        /// <summary>与 Directory.Build.props 保持一致的当前安装器内置版本号。</summary>
        internal static readonly string Version = ReadSelfVersion();

        /// <summary>检测指定游戏的本地用户目录、创意工坊订阅状态与已安装 DLL 的真实版本号。</summary>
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
            if (status.ModInstalled && target == GameTarget.Cs2)
            {
                status.MissingInterface = !File.Exists(Path.Combine(modDir, ModuleName))
                    || !File.Exists(Path.Combine(modDir, StylesName));
            }
            status.InstalledVersion = ReadInstalledVersion(dllPath);

            // 检查官方订阅渠道：CS1 仅在真实本机目录扫描 Steam 创意工坊，CS2 检查当前用户数据目录下的 Paradox Mods 缓存。
            if (target == GameTarget.Cs1 && string.IsNullOrEmpty(customUserDataDir))
            {
                string workshopDll = FindCs1WorkshopDll();
                if (!string.IsNullOrEmpty(workshopDll))
                {
                    status.WorkshopInstalled = true;
                    status.WorkshopDllPath = workshopDll;
                    status.WorkshopVersion = ReadInstalledVersion(workshopDll);
                }
            }
            else if (target == GameTarget.Cs2)
            {
                string paradoxDll = FindCs2ParadoxModDll(userDataDir);
                if (!string.IsNullOrEmpty(paradoxDll))
                {
                    status.WorkshopInstalled = true;
                    status.WorkshopDllPath = paradoxDll;
                    status.WorkshopVersion = ReadInstalledVersion(paradoxDll);
                }
            }
            return status;
        }

        /// <summary>在 CS2 用户数据缓存目录中查找已订阅的 Paradox Mods 天际线规划器 DLL。</summary>
        internal static string FindCs2ParadoxModDll(string userDataDir)
        {
            if (string.IsNullOrEmpty(userDataDir))
            {
                return "";
            }
            string cacheModsRoot = Path.Combine(Path.Combine(userDataDir, Cs2CacheFolderName), Cs2ModsFolderName);
            if (!Directory.Exists(cacheModsRoot))
            {
                return "";
            }

            string bestDll = "";
            string bestVersion = "";
            string prefix = Cs2ParadoxModId + "_";
            for (int r = 0; r < Cs2SubscribedRoots.Length; r++)
            {
                string subRoot = Path.Combine(cacheModsRoot, Cs2SubscribedRoots[r]);
                if (!Directory.Exists(subRoot))
                {
                    continue;
                }

                string[] dirs;
                try
                {
                    dirs = Directory.GetDirectories(subRoot);
                }
                catch
                {
                    continue;
                }

                for (int i = 0; i < dirs.Length; i++)
                {
                    string folderName = Path.GetFileName(dirs[i]);
                    bool matched = string.Equals(folderName, Cs2ParadoxModId, StringComparison.OrdinalIgnoreCase)
                        || folderName.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
                    if (!matched)
                    {
                        continue;
                    }

                    string dllPath = Path.Combine(dirs[i], ModDllName);
                    if (!File.Exists(dllPath))
                    {
                        continue;
                    }

                    string foundVersion = ReadInstalledVersion(dllPath);
                    if (string.IsNullOrEmpty(bestDll) || ReleaseUpdater.CompareVersions(foundVersion, bestVersion) > 0)
                    {
                        bestDll = dllPath;
                        bestVersion = foundVersion;
                    }
                }
            }

            return bestDll;
        }

        /// <summary>返回指定游戏代际对应的官方订阅平台名称。</summary>
        internal static string GetStoreName(GameTarget target)
        {
            if (target == GameTarget.Cs1)
            {
                return "Steam 创意工坊";
            }

            return "Paradox Mods";
        }

        /// <summary>返回指定游戏代际对应的官方订阅模组 ID。</summary>
        internal static string GetStoreItemId(GameTarget target)
        {
            if (target == GameTarget.Cs1)
            {
                return Cs1WorkshopItemId;
            }

            return Cs2ParadoxModId;
        }

        /// <summary>在所有已配置的 Steam 游戏库中查找是否已订阅 CS1 创意工坊版天际线规划器。</summary>
        internal static string FindCs1WorkshopDll()
        {
            List<string> libraries = CollectSteamLibraryRoots();
            for (int i = 0; i < libraries.Count; i++)
            {
                string candidate = Path.Combine(
                    Path.Combine(
                        Path.Combine(
                            Path.Combine(
                                Path.Combine(libraries[i], "steamapps"),
                                "workshop"),
                            "content"),
                        Cs1WorkshopAppId),
                    Cs1WorkshopItemId);
                string dllPath = Path.Combine(candidate, ModDllName);
                if (File.Exists(dllPath))
                {
                    return dllPath;
                }
            }
            return "";
        }

        private static List<string> CollectSteamLibraryRoots()
        {
            var roots = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            string regSteam = ReadSteamPathFromRegistry();
            AddUniqueDirectory(roots, seen, regSteam);

            string programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            if (!string.IsNullOrEmpty(programFilesX86))
            {
                AddUniqueDirectory(roots, seen, Path.Combine(programFilesX86, "Steam"));
            }

            // 读取 libraryfolders.vdf 识别安装在 D:/E:/F: 等其他盘符的 Steam 创意工坊库。
            int baseCount = roots.Count;
            for (int i = 0; i < baseCount; i++)
            {
                string vdfPath = Path.Combine(Path.Combine(roots[i], "steamapps"), "libraryfolders.vdf");
                if (!File.Exists(vdfPath))
                {
                    continue;
                }

                try
                {
                    string content = File.ReadAllText(vdfPath, Encoding.UTF8);
                    MatchCollection matches = LibraryPathRegex.Matches(content);
                    for (int m = 0; m < matches.Count; m++)
                    {
                        string raw = matches[m].Groups[1].Value.Replace("\\\\", "\\");
                        AddUniqueDirectory(roots, seen, raw);
                    }
                }
                catch
                {
                    // 读取单个 Steam 库清单失败时忽略，继续检查其余目录。
                }
            }

            return roots;
        }

        private static string ReadSteamPathFromRegistry()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(SteamRegistrySubKey))
                {
                    if (key == null)
                    {
                        return "";
                    }
                    object value = key.GetValue(SteamPathValueName);
                    if (value == null)
                    {
                        return "";
                    }
                    return value.ToString().Replace('/', '\\');
                }
            }
            catch
            {
                return "";
            }
        }

        private static void AddUniqueDirectory(List<string> list, HashSet<string> seen, string path)
        {
            if (string.IsNullOrEmpty(path))
            {
                return;
            }
            string trimmed = path.Trim();
            if (trimmed.Length == 0 || !Directory.Exists(trimmed))
            {
                return;
            }
            if (seen.Add(trimmed))
            {
                list.Add(trimmed);
            }
        }

        private static string ReadSelfVersion()
        {
            try
            {
                Version version = Assembly.GetExecutingAssembly().GetName().Version;
                if (version != null)
                {
                    int build = version.Build;
                    if (build < 0)
                    {
                        build = 0;
                    }
                    return version.Major + "." + version.Minor + "." + build;
                }
            }
            catch
            {
                // 回退到默认版本号。
            }
            return FallbackVersion;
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
                Dictionary<string, byte[]> payload;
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
                    payload = ReleaseUpdater.DownloadModFiles(onlineZipUrl, target);
                    versionText = latestRelease.VersionText;
                    sourceLabel = "线上最新版";
                }
                else
                {
                    payload = ReadEmbeddedPayload(target);
                    CheckPackage(target, payload);
                }

                if (!payload.ContainsKey(ModReadmeName))
                {
                    payload.Add(ModReadmeName, Encoding.UTF8.GetBytes(BuildReadme(target, versionText)));
                }
                InstallPackage(status.ModDir, payload);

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

        /// <summary>内置和在线安装共用完整性检查。缺少 UI 的 CS2 包不能覆盖正在使用的版本。</summary>
        /// <exception cref="InvalidDataException">缺少必须文件或其内容为空。</exception>
        internal static void CheckPackage(GameTarget target, Dictionary<string, byte[]> files)
        {
            foreach (string name in RequiredFiles(target))
            {
                if (!files.TryGetValue(name, out byte[] data) || data.Length == 0)
                {
                    throw new InvalidDataException("安装包缺少完整组件：" + name);
                }
            }
        }

        /// <summary>CS1 沿用单 DLL，CS2 还需同名模块和样式。</summary>
        private static string[] RequiredFiles(GameTarget target)
        {
            if (target == GameTarget.Cs1)
            {
                return Cs1Files;
            }
            return Cs2Files;
        }

        /// <summary>只读取目标代际的内置文件，不要求用户额外安装前置模块。</summary>
        /// <exception cref="InvalidDataException">构建产物缺少内嵌资源。</exception>
        private static Dictionary<string, byte[]> ReadEmbeddedPayload(GameTarget target)
        {
            string prefix = Cs2ResourcePrefix;
            if (target == GameTarget.Cs1)
            {
                prefix = Cs1ResourcePrefix;
            }
            var payload = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
            Assembly assembly = Assembly.GetExecutingAssembly();
            foreach (string file in RequiredFiles(target))
            {
                using (var stream = assembly.GetManifestResourceStream(prefix + file))
                using (var buffer = new MemoryStream())
                {
                    if (stream == null)
                    {
                        throw new InvalidDataException("缺少内置组件：" + file);
                    }
                    stream.CopyTo(buffer);
                    payload.Add(file, buffer.ToArray());
                }
            }
            return payload;
        }

        /// <summary>先写界面，最后提交 DLL。任一替换失败时逆序恢复旧文件，不删除用户自放的其他内容。</summary>
        /// <exception cref="IOException">目标被锁定、包含目录链接或写入失败。</exception>
        internal static void InstallPackage(string directory, Dictionary<string, byte[]> payload)
        {
            string suffix = "." + Guid.NewGuid().ToString("N");
            var written = new List<string>();
            EnsureDirectory(directory);
            try
            {
                foreach (var file in payload)
                {
                    if (string.Equals(file.Key, ModDllName, StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }
                    WriteComponent(directory, file, suffix, written);
                }
                var dll = new KeyValuePair<string, byte[]>(ModDllName, payload[ModDllName]);
                WriteComponent(directory, dll, suffix, written);
            }
            catch
            {
                written.Reverse();
                foreach (string path in written)
                {
                    string backup = path + suffix + BackupSuffix;
                    if (File.Exists(backup))
                    {
                        File.Replace(backup, path, null, true);
                    }
                    else
                    {
                        File.Delete(path);
                    }
                }
                throw;
            }

            foreach (string path in written)
            {
                File.Delete(path + suffix + BackupSuffix);
            }
        }

        /// <summary>所有临时文件都在目标文件同卷。更新中断时游戏不会识别半截 DLL 或模块。</summary>
        /// <exception cref="IOException">文件不可替换或目标目录存在重解析点。</exception>
        private static void WriteComponent(
            string directory,
            KeyValuePair<string, byte[]> file,
            string suffix,
            List<string> written)
        {
            string parent = directory;
            string folder = Path.GetDirectoryName(file.Key);
            if (!string.IsNullOrEmpty(folder))
            {
                foreach (string part in folder.Split(Path.DirectorySeparatorChar))
                {
                    parent = Path.Combine(parent, part);
                    EnsureDirectory(parent);
                }
            }
            string path = Path.Combine(directory, file.Key);
            string temp = path + suffix + TempSuffix;
            try
            {
                File.WriteAllBytes(temp, file.Value);
                if (File.Exists(path))
                {
                    File.Replace(temp, path, path + suffix + BackupSuffix, true);
                }
                else
                {
                    File.Move(temp, path);
                }
                written.Add(path);
            }
            finally
            {
                File.Delete(temp);
            }
        }

        /// <summary>逐层检查目录，防止已有链接将文件释放到 Mod 目录以外。</summary>
        /// <exception cref="IOException">目标目录是链接或创建失败。</exception>
        private static void EnsureDirectory(string path)
        {
            var info = Directory.CreateDirectory(path);
            if ((info.Attributes & FileAttributes.ReparsePoint) != 0)
            {
                throw new IOException("不能向链接目录安装：" + path);
            }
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
            sb.AppendLine("1. 启动《都市：天际线 II》，进城点击左上角罗盘打开浮窗。按 Esc 在「选项 -> 天际线规划器」配置工作目录和快捷键。");
            sb.AppendLine("2. 点击「导出地图并复制 AI 提示词」或直接按当前地图搜索官网公开规划。");
            sb.AppendLine("3. 常用快捷键：Ctrl+Shift+M 显隐叠图，Ctrl+Shift+L 切换全层/地下/地面/高架，Ctrl+Shift+1~5 切换图层。");
            return sb.ToString();
        }
    }
}
