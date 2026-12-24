using System;
using System.Collections.Generic;
using System.IO;
using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;

namespace SkylinesMapPlanner.Core
{
    /// <summary>区分首次导出、覆盖更新和直接复用，供两代游戏提示玩家。</summary>
    public enum MapExportOutcome
    {
        Created,
        Updated,
        Unchanged
    }

    /// <summary>保存结果始终指向磁盘上完整的工程，包括未改动的已有文件。</summary>
    public struct MapExportSaveResult
    {
        public string Path;
        public MapExportOutcome Outcome;

        /// <summary>导出和剪贴板是两个独立操作，复制失败时仍应告知已保存的路径。</summary>
        public string Message
        {
            get { return Summary.Get(true); }
        }

        /// <summary>导出结果与界面语言分离，切换语言不重复测绘或写文件。</summary>
        public PlannerText Summary
        {
            get
            {
                switch (Outcome)
                {
                    case MapExportOutcome.Unchanged:
                        return new PlannerText("当前地图未变化，已直接复用已有导出文件", "Map unchanged. Reused the existing export.");
                    case MapExportOutcome.Updated:
                        return new PlannerText("检测到地形或路网变化，已更新导出文件", "Map changes detected. Updated the export.");
                    default:
                        return new PlannerText("已导出当前地图", "Map exported.");
                }
            }
        }

        /// <summary>两代共用复制结果，剪贴板失败时仍显示已保存的路径。</summary>
        public PlannerText ClipboardResult(bool copied)
        {
            var result = new PlannerText("，未能复制提示词，请打开工作目录。", " Copy failed. Open the workspace.");
            if (copied)
            {
                result = new PlannerText("，已复制 AI 提示词！请粘贴给本地 AI 助手。", " Prompt copied. Paste it into your AI assistant.");
            }
            return new PlannerText(
                Summary.Get(true) + result.Get(true) + "\n" + Path,
                Summary.Get(false) + result.Get(false) + "\n" + Path);
        }
    }

    /// <summary>只暴露扫描得到的相对名称，避免将设置文件中的字符串直接用作读取路径。</summary>
    public sealed class PlanStorage
    {
        public const string Shared = "shared";
        public const string Extension = ".smp.json";
        private const string Pattern = "*" + Extension;
        private const string MapPattern = @"\A[A-Za-z0-9][A-Za-z0-9._-]{0,95}\z";
        private const string DevicePattern = @"\A(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)";
        private const string WindowsRootPattern = @"\A(?:[a-zA-Z]:\\|\\\\(?![.?]\\)[^\\?:]+\\[^\\:]+(?:\\|$))";
        public const string ProjectFile = "map.project.json";
        private const string WorkspaceName = "SkylinesMapPlanner";
        private const string DocumentsName = "Documents";
        private const string DownloadsName = "Downloads";
        private const string LegacyData = "ModsData";
        private const string LegacyInbox = "inbox";
        private const int CompareBufferSize = 8192;
        private const int SlugLength = 64;
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
        private readonly string downloads;
        private readonly string legacyInbox;

        /// <summary>两个游戏共用的绝对根目录，设置中留空时解析到用户文档。</summary>
        public string WorkspaceRoot { get; private set; }

        /// <summary>当前游戏的独立子目录，所有写入均限定在这一层之下。</summary>
        public string GameRoot { get; private set; }

        /// <summary>用同一代际决定读写目录和下载文件过滤规则。</summary>
        public string Game { get; private set; }

        /// <summary>收拢导出与导入。旧版游戏数据路径仅用于查找已有方案，不再写入。</summary>
        /// <exception cref="ArgumentException">游戏代际无效，或路径不是绝对路径。</exception>
        public PlanStorage(
            string workspaceRoot,
            string game,
            string downloadsDirectory,
            string legacyGameData = null)
        {
            if (game != "cs1" && game != "cs2")
            {
                throw new ArgumentException("未知游戏版本");
            }
            Game = game;
            string root = (workspaceRoot ?? "").Trim();
            if (root.Length == 0)
            {
                root = DefaultWorkspaceRoot();
            }
            WorkspaceRoot = Absolute(root);
            GameRoot = Path.Combine(WorkspaceRoot, game);
            // 启动时不访问上次保存的目录。即使磁盘离线或路径被替换，玩家仍能进设置修复。
            downloads = Absolute(downloadsDirectory);
            if (!string.IsNullOrEmpty(legacyGameData))
            {
                string data = Path.Combine(Absolute(legacyGameData), LegacyData);
                legacyInbox = Path.Combine(Path.Combine(data, WorkspaceName), LegacyInbox);
            }
        }

        /// <summary>尊重系统重定向的文档目录。部分 Unix Mono 会把主目录本身作为 MyDocuments 返回。</summary>
        /// <exception cref="DirectoryNotFoundException">系统没有文档目录且无法定位用户主目录。</exception>
        public static string DefaultWorkspaceRoot()
        {
            string documents = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
            if (string.IsNullOrEmpty(documents) || (Path.DirectorySeparatorChar == '/'
                && documents == Environment.GetEnvironmentVariable("HOME")))
            {
                documents = Path.Combine(HomeDirectory(), DocumentsName);
            }
            return Path.Combine(documents, WorkspaceName);
        }

        /// <summary>下载目录只作输入源，修改工作目录不改变下载扫描的范围。</summary>
        /// <exception cref="DirectoryNotFoundException">无法确定用户主目录。</exception>
        public static string DownloadsDirectory()
        {
            return Path.Combine(HomeDirectory(), DownloadsName);
        }

        private static string HomeDirectory()
        {
            string home = Environment.GetEnvironmentVariable("USERPROFILE");
            if (string.IsNullOrEmpty(home))
            {
                home = Environment.GetEnvironmentVariable("HOME");
            }
            if (string.IsNullOrEmpty(home))
            {
                throw new DirectoryNotFoundException("无法定位用户主目录");
            }
            return home;
        }

        /// <summary>旧框架的 IsPathRooted 也接受盘符相对路径，必须排除依赖进程当前盘符的位置。</summary>
        /// <exception cref="ArgumentException">目录不完整，或包含 Windows 设备路径。</exception>
        private static string Absolute(string value)
        {
            if (string.IsNullOrEmpty(value) || !Path.IsPathRooted(value))
            {
                throw new ArgumentException("请填写工作目录的完整绝对路径");
            }
            if (Path.DirectorySeparatorChar == '\\')
            {
                string windows = value.Replace('/', '\\');
                if (!Regex.IsMatch(windows, WindowsRootPattern)
                    || windows.Substring(Path.GetPathRoot(windows).Length).IndexOf(':') >= 0)
                {
                    throw new ArgumentException("请填写完整盘符路径或共享目录路径");
                }
            }
            return new DirectoryInfo(value).FullName;
        }

        /// <summary>单层枚举当前游戏与旧版只读目录。相同相对路径只显示一次，优先新工作目录。</summary>
        /// <exception cref="IOException">工作目录不可读或出现目录链接。</exception>
        public string[] ScanInbox(string mapId)
        {
            var files = new List<string>(CollectNames());
            files.Sort(delegate(string a, string b)
            {
                int rank = Priority(a, mapId).CompareTo(Priority(b, mapId));
                if (rank != 0)
                {
                    return rank;
                }
                return string.CompareOrdinal(a, b);
            });
            return files.ToArray();
        }

        /// <summary>原始路径列表和带归属的列表只各自排序一次，避免先按目录再按元数据重复排序。</summary>
        private HashSet<string> CollectNames()
        {
            var comparer = StringComparer.Ordinal;
            if (Path.DirectorySeparatorChar == '\\')
            {
                comparer = StringComparer.OrdinalIgnoreCase;
            }
            var names = new HashSet<string>(comparer);
            Collect(GameRoot, names);
            if (legacyInbox != null)
            {
                // 旧文件夹被移动或重定向不能影响新工作目录中的图纸。
                try
                {
                    Collect(legacyInbox, names);
                }
                catch (IOException)
                {
                    // 仅跳过不可安全枚举的历史目录。
                }
                catch (UnauthorizedAccessException)
                {
                    // 升级后旧用户数据可能已无法访问。
                }
            }
            return names;
        }

        /// <summary>在新旧目录去重后读取归属，一次扫描同时生成本图筛选和全部地图列表。</summary>
        /// <exception cref="IOException">用户工作目录不安全或不可访问。</exception>
        public PlanEntry[] ScanEntries(
            string currentMapId,
            string currentMapName = null,
            OnlineDownloadResult imported = null)
        {
            var entries = new List<PlanEntry>();
            string slug = MapSlug(currentMapName ?? currentMapId);
            if (Same(currentMapName, currentMapId) || currentMapName == null)
            {
                // 仅有导出标识时也识别旧版短目录。纯中文地图的占位词 map 不具辨识性。
                Match exported = Regex.Match(slug, @"^cs[12]-(.+)-[0-9a-fA-F]{8}$", RegexOptions.IgnoreCase);
                if (exported.Success)
                {
                    slug = exported.Groups[1].Value;
                    if (Same(slug, "map"))
                    {
                        slug = "";
                    }
                }
            }
            foreach (string path in CollectNames())
            {
                var entry = new PlanEntry { RelativePath = path };
                PlanEnvelope doc = ReadEntry(entry, imported);
                string folder = Path.GetDirectoryName(path);
                string stem = Path.GetFileName(path);
                stem = stem.Substring(0, stem.Length - Extension.Length);
                entry.MapId = folder;
                if (doc != null)
                {
                    entry.Caption = new PlannerText(doc.Title, doc.Title);
                    if (Same(folder, Shared))
                    {
                        entry.MapId = doc.MapId ?? folder;
                    }
                }
                bool current = !string.IsNullOrEmpty(currentMapId) && !Same(currentMapId, Shared)
                    && (Same(folder, currentMapId) || (doc != null && Same(doc.MapId, currentMapId))
                        || (doc != null && Same(doc.Plan.OfficialMapId, currentMapId))
                        || MatchesSlug(folder, slug) || MatchesSlug(stem, slug)
                        || (doc != null && MatchesSlug(doc.Title, slug))
                        || (doc != null && MatchesSlug(doc.Plan.Title, slug)));
                if (current)
                {
                    entry.MapId = currentMapId;
                    entry.MatchKind = MatchKind.CurrentMap;
                }
                else if (Same(folder, Shared))
                {
                    entry.MatchKind = MatchKind.Shared;
                }
                else
                {
                    entry.MatchKind = MatchKind.OtherMap;
                }
                entry.Localize(true);
                entries.Add(entry);
            }
            entries.Sort(delegate(PlanEntry a, PlanEntry b)
            {
                int rank = a.MatchKind.CompareTo(b.MatchKind);
                if (rank != 0)
                {
                    return rank;
                }
                return string.CompareOrdinal(a.RelativePath, b.RelativePath);
            });
            return entries.ToArray();
        }

        /// <summary>复用刚下载的已校验文档。单份损坏文件保留诊断行，不影响其余规划。</summary>
        private PlanEnvelope ReadEntry(PlanEntry entry, OnlineDownloadResult imported)
        {
            string path = entry.RelativePath;
            if (imported != null && imported.RelativePath == path)
            {
                return imported.Document;
            }
            try
            {
                return Load(path);
            }
            catch (FormatException)
            {
                entry.Caption = new PlannerText(
                    "无效规划 · " + Path.GetFileName(path),
                    "Invalid plan · " + Path.GetFileName(path));
            }
            catch (UnauthorizedAccessException)
            {
                entry.Caption = new PlannerText(
                    "无权读取 · " + Path.GetFileName(path),
                    "Access denied · " + Path.GetFileName(path));
            }
            catch (IOException)
            {
                entry.Caption = new PlannerText(
                    "无法读取 · " + Path.GetFileName(path),
                    "Unreadable plan · " + Path.GetFileName(path));
            }
            return null;
        }

        private static bool Same(string a, string b)
        {
            return string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>保留中文等非拉丁文字，避免不同地图因 ASCII 名都退化为 map 而误匹配。</summary>
        private static string MapSlug(string name)
        {
            return Regex.Replace(name ?? "", @"[^\p{L}\p{Nd}]+", "-").Trim('-');
        }

        private bool MatchesSlug(string value, string slug)
        {
            if (slug.Length == 0)
            {
                return false;
            }
            string key = MapSlug(value);
            if (Same(key, slug))
            {
                return true;
            }
            string prefix = Game + "-" + slug + "-";
            if (!key.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            // 仅允许单段哈希或旧版短后缀，防止 cs2-new-city-harbor-xxxxxxxx 误归入 New City。
            string suffix = key.Substring(prefix.Length);
            return suffix.Length > 0 && suffix.IndexOf('-') < 0;
        }

        private static void Collect(string root, HashSet<string> names)
        {
            CheckDirectory(root);
            if (!Directory.Exists(root))
            {
                return;
            }
            foreach (string dir in Directory.GetDirectories(root))
            {
                string map = Path.GetFileName(dir);
                if (!ValidMap(map) || IsLink(dir))
                {
                    continue;
                }
                foreach (string file in Plans(dir))
                {
                    names.Add(Path.Combine(map, Path.GetFileName(file)));
                }
            }
        }

        private static int Priority(string name, string mapId)
        {
            string map = Path.GetDirectoryName(name);
            if (string.Equals(map, mapId, StringComparison.OrdinalIgnoreCase))
            {
                return 0;
            }
            if (Same(map, Shared))
            {
                return 1;
            }
            return 2;
        }

        /// <summary>重新检查两级相对路径，防止刷新后目录被替换成链接。</summary>
        /// <exception cref="IOException">名称越界、文件不存在或无法读取。</exception>
        /// <exception cref="FormatException">文件内容无效。</exception>
        public PlanEnvelope Load(string name)
        {
            string map = Path.GetDirectoryName(name);
            string file = Path.GetFileName(name);
            if (!ValidMap(map) || !IsPlan(file) || name != Path.Combine(map, file))
            {
                throw new IOException("收件箱路径无效");
            }
            string path = Checked(Path.Combine(MapFolder(map), file));
            if (File.Exists(path) || legacyInbox == null)
            {
                return Read(path);
            }
            string old = Path.Combine(legacyInbox, map);
            CheckDirectory(old);
            return Read(Checked(Path.Combine(old, file)));
        }

        /// <summary>只读取下载目录顶层的规划文件，复制通过校验的原始字节，其他游戏和坏文件跳过。</summary>
        /// <exception cref="IOException">目录或目标文件不可访问。</exception>
        public string[] ImportDownloads(string currentMap)
        {
            var imported = new List<string>();
            if (!Directory.Exists(downloads))
            {
                return imported.ToArray();
            }
            CheckDirectory(downloads);
            foreach (string path in Plans(downloads))
            {
                byte[] bytes = File.ReadAllBytes(path);
                PlanEnvelope doc;
                try
                {
                    doc = PlanParser.Parse(Decode(bytes));
                }
                catch (FormatException)
                {
                    continue;
                }
                if (doc.Plan.GameVersion != Game)
                {
                    continue;
                }
                // 有地图标识的文件可以来自多张地图，缺少标识的图纸才归入当前地图。
                string map = doc.MapId ?? currentMap;
                if (!ValidMap(map))
                {
                    map = Shared;
                }
                string stem = Path.GetFileName(path);
                stem = Slug(stem.Substring(0, stem.Length - Extension.Length));
                string dir = MapFolder(map);
                string file = CopyNew(dir, stem, bytes);
                imported.Add(Path.Combine(map, file));
            }
            imported.Sort(StringComparer.Ordinal);
            return imported.ToArray();
        }

        /// <summary>同内容重复导入复用原件，不同内容另存，绝不覆盖 Agent 已推送的图纸。</summary>
        /// <exception cref="IOException">目标路径不安全或写入失败。</exception>
        private static string CopyNew(string dir, string stem, byte[] bytes)
        {
            string name = stem + Extension;
            int suffix = 1;
            while (File.Exists(Checked(Path.Combine(dir, name))))
            {
                if (SameBytes(Path.Combine(dir, name), bytes))
                {
                    return name;
                }
                name = stem + "-" + (++suffix) + Extension;
            }
            Write(Path.Combine(dir, name), bytes);
            return name;
        }

        /// <summary>按地图标识固定文件名。逐字节相同则不写盘，保留修改时间及旧版历史导出。</summary>
        /// <exception cref="ArgumentException">地图标识不安全或工程为空。</exception>
        /// <exception cref="IOException">导出目录或文件不可写，或路径中有链接。</exception>
        public MapExportSaveResult SaveExportedMap(string mapId, string projectJson)
        {
            if (string.IsNullOrEmpty(projectJson))
            {
                throw new ArgumentException("无法保存空工程");
            }
            string path = Checked(Path.Combine(MapFolder(mapId), ProjectFile));
            byte[] bytes = Utf8.GetBytes(projectJson);
            var result = new MapExportSaveResult { Path = path, Outcome = MapExportOutcome.Created };
            bool exists = File.Exists(path);
            if (exists)
            {
                if (SameBytes(path, bytes))
                {
                    result.Outcome = MapExportOutcome.Unchanged;
                    return result;
                }
                result.Outcome = MapExportOutcome.Updated;
            }
            Write(path, bytes, exists);
            return result;
        }

        /// <summary>分块比对，避免为一个大城市的既有工程再分配整份字节数组。</summary>
        /// <exception cref="IOException">旧文件无法读取。</exception>
        private static bool SameBytes(string path, byte[] bytes)
        {
            using (FileStream stream = File.OpenRead(path))
            {
                if (stream.Length != bytes.Length)
                {
                    return false;
                }
                var buffer = new byte[CompareBufferSize];
                int offset = 0;
                int read;
                while ((read = stream.Read(buffer, 0, buffer.Length)) > 0)
                {
                    if (!EqualBlock(
                        bytes,
                        offset,
                        buffer,
                        read))
                    {
                        return false;
                    }
                    offset += read;
                }
                return offset == bytes.Length;
            }
        }

        private static bool EqualBlock(
            byte[] bytes,
            int offset,
            byte[] block,
            int length)
        {
            if (length > bytes.Length - offset)
            {
                return false;
            }
            for (int i = 0; i < length; i++)
            {
                if (bytes[offset + i] != block[i])
                {
                    return false;
                }
            }
            return true;
        }

        /// <summary>在设置提交或实际读写时校验目录，未推送前目录可以不存在。</summary>
        /// <exception cref="ArgumentException">地图标识不是合法的单级名称。</exception>
        /// <exception cref="IOException">路径中存在目录链接。</exception>
        public string MapFolder(string mapId)
        {
            RequireMap(mapId);
            string folder = Path.Combine(GameRoot, mapId);
            CheckDirectory(folder);
            return folder;
        }

        /// <summary>在线作品按标题与公开标识保存，重复下载同一作品不会产生编号副本。</summary>
        /// <exception cref="ArgumentException">标识或正文无效。</exception>
        /// <exception cref="IOException">无法安全写入收件箱。</exception>
        public string SaveOnlinePlan(
            string targetMapId,
            string id,
            string title,
            string rawJson)
        {
            OnlineGalleryClient.RequireId(id);
            if (string.IsNullOrEmpty(rawJson))
            {
                throw new ArgumentException("在线规划为空");
            }
            string name = Slug(title ?? "") + "-" + id + Extension;
            string path = Checked(Path.Combine(MapFolder(targetMapId), name));
            byte[] bytes = Utf8.GetBytes(rawJson);
            bool exists = File.Exists(path);
            if (!exists || !SameBytes(path, bytes))
            {
                Write(path, bytes, exists);
            }
            return Path.Combine(targetMapId, name);
        }

        internal static void RequireMap(string mapId)
        {
            if (!ValidMap(mapId))
            {
                throw new ArgumentException("地图标识无效");
            }
        }

        /// <summary>打开当前地图工作目录，未进关卡时由会话传入共享目录标识。</summary>
        /// <exception cref="IOException">无法创建目录或遇到链接。</exception>
        /// <exception cref="System.ComponentModel.Win32Exception">系统文件管理器启动失败。</exception>
        public void OpenFolder(string mapId)
        {
            string directory = MapFolder(mapId);
            Directory.CreateDirectory(directory);
            using (Process.Start(new ProcessStartInfo(directory) { UseShellExecute = true }))
            {
                // 只释放本进程持有的句柄，文件管理器仍由用户控制。
            }
        }

        private static PlanEnvelope Read(string path)
        {
            return PlanParser.Parse(Decode(File.ReadAllBytes(path)));
        }

        internal static string Decode(byte[] bytes)
        {
            try
            {
                return Utf8.GetString(bytes).TrimStart('\uFEFF');
            }
            catch (DecoderFallbackException ex)
            {
                throw new FormatException("规划文件不是 UTF-8", ex);
            }
        }

        private static IEnumerable<string> Plans(string directory)
        {
            foreach (string path in Directory.GetFiles(directory, Pattern, SearchOption.TopDirectoryOnly))
            {
                if (IsPlan(Path.GetFileName(path)) && !IsLink(path))
                {
                    yield return path;
                }
            }
        }

        private static bool IsPlan(string name)
        {
            return name.EndsWith(Extension, StringComparison.OrdinalIgnoreCase)
                && name.IndexOfAny(new[] { '/', '\\', ':', '\0' }) < 0;
        }

        private static bool ValidMap(string map)
        {
            return !string.IsNullOrEmpty(map) && Regex.IsMatch(map, MapPattern)
                && !map.EndsWith(".", StringComparison.Ordinal) && !Reserved(map);
        }

        private static bool Reserved(string name)
        {
            return Regex.IsMatch(name, DevicePattern, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        }

        private static string Slug(string name)
        {
            string stem = Regex.Replace(name, @"[/\\:*?""<>|\s\p{Cc}]+", "-").Trim('.', '-');
            if (stem.Length > SlugLength)
            {
                stem = stem.Substring(0, SlugLength).TrimEnd('.', '-');
                if (stem.Length > 0 && char.IsHighSurrogate(stem[stem.Length - 1]))
                {
                    stem = stem.Substring(0, stem.Length - 1);
                }
            }
            if (stem.Length == 0 || Reserved(stem))
            {
                return "city-plan";
            }
            return stem;
        }

        /// <summary>写入前逐级复核自定义路径，避免中间目录被符号链接或 Windows 联接点替换。</summary>
        /// <exception cref="IOException">目录链中包含链接或普通文件。</exception>
        private static void CheckDirectory(string path)
        {
            for (var dir = new DirectoryInfo(path); dir != null; dir = dir.Parent)
            {
                Checked(dir.FullName);
                if (File.Exists(dir.FullName))
                {
                    throw new IOException("工作目录路径指向已有文件：" + dir.FullName);
                }
            }
        }

        private static bool IsLink(string path)
        {
            return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;
        }

        private static string Checked(string path)
        {
            if ((File.Exists(path) || Directory.Exists(path)) && IsLink(path))
            {
                throw new IOException("拒绝使用链接路径");
            }
            return path;
        }

        /// <summary>在同目录写完临时文件再改名，扫描线程只能观察到完整方案。</summary>
        /// <exception cref="IOException">无法创建目录或原子移动失败。</exception>
        private static void Write(string path, byte[] bytes, bool replace = false)
        {
            string dir = Path.GetDirectoryName(path);
            Directory.CreateDirectory(dir);
            string temp = Path.Combine(dir, Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write))
                {
                    stream.Write(bytes, 0, bytes.Length);
                }
                // 禁止先删除再移动，写入失败时保留旧工程，读者始终能看到完整版本。
                if (replace)
                {
                    File.Replace(temp, path, null);
                }
                else
                {
                    File.Move(temp, path);
                }
            }
            finally
            {
                File.Delete(temp);
            }
        }
    }
}
