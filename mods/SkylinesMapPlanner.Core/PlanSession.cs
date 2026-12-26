using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;

namespace SkylinesMapPlanner.Core
{
    /// <summary>当前关卡独占的本机图纸与场景，隐藏时仍保留选中的规划。</summary>
    public sealed class PlanSession : IDisposable
    {
        private volatile PlanStorage storage;
        private readonly string mapId;
        private readonly string mapName;
        private bool showAllMaps;
        private PlanEntry[] entries = new PlanEntry[0];
        private readonly OnlineGalleryClient gallery;
        private readonly object gate = new object();
        private volatile bool disposed;
        private volatile OnlineCompletion pending;
        private MapPlan plan;

        /// <summary>后台准备完整快照再一次交给主线程，避免在绘制帧重读整批规划。</summary>
        private sealed class OnlineCompletion
        {
            internal OnlineSearchResult Search;
            internal OnlineDownloadResult Download;
            internal PlanEntry[] Entries;
            internal Exception Error;
        }

        public const string NoMatch = "在线广场暂无当前地图的公开规划，可点上方一键导出并复制 AI 提示词自己规划";
        public OnlinePlanSummary[] OnlinePlans { get; private set; }
        public bool OnlineBusy { get; private set; }
        public bool OnlineImported { get; private set; }
        public PlanStorage Storage { get { return storage; } }
        public PlanEntry[] VisibleEntries { get; private set; }
        private PlannerText empty;
        private PlannerText status;
        private bool chinese = true;

        public string EmptyMessage { get { return empty.Get(chinese); } }

        /// <summary>后台结果可能在换语言后到达。只在主线程选取显示文案，不重新扫描或请求。</summary>
        public bool UseChinese
        {
            get { return chinese; }
            set
            {
                if (chinese == value)
                {
                    return;
                }
                chinese = value;
                FilterEntries();
            }
        }

        /// <summary>仅切换列表范围，不重新读取磁盘，也不清除已选中的施工图。</summary>
        public bool ShowAllMaps
        {
            get { return showAllMaps; }
            set
            {
                if (value == showAllMaps)
                {
                    return;
                }
                showAllMaps = value;
                FilterEntries();
                ReportList();
            }
        }

        public string[] Titles { get; private set; }

        public readonly LayerVisibility Layers = new LayerVisibility();
        public int VisiblePhase { get; private set; }
        public bool HasPhasing { get; private set; }

        /// <summary>阶段仅影响场景缓存。终局与全部等价，不触发重复重建。</summary>
        /// <exception cref="ArgumentOutOfRangeException">阶段不在零至四之间。</exception>
        public void SetVisiblePhase(int phase)
        {
            if (phase < MapPlan.AllPhases || phase > MapPlan.LastPhase)
            {
                throw new ArgumentOutOfRangeException("phase");
            }
            if (!HasPhasing || phase == MapPlan.LastPhase)
            {
                phase = MapPlan.AllPhases;
            }
            if (VisiblePhase == phase)
            {
                return;
            }
            VisiblePhase = phase;
            Rebuild();
        }

        public OverlayScene Scene { get; private set; }
        public string[] Files { get; private set; }
        public string Selected { get; private set; }
        public string Status { get { return status.Get(chinese); } }

        /// <summary>扫描当前游戏的用户目录，无图纸时仍允许打开默认尺度校准网格。</summary>
        public PlanSession(
            PlanStorage storage,
            string mapId,
            OnlineGalleryClient gallery = null,
            string mapName = null)
        {
            this.gallery = gallery ?? new OnlineGalleryClient();
            OnlinePlans = new OnlinePlanSummary[0];
            this.storage = storage;
            this.mapId = mapId;
            this.mapName = mapName ?? mapId;
            VisibleEntries = entries;
            Files = new string[0];
            Titles = new string[0];
            Selected = "";
            Refresh();
        }

        /// <summary>先验证新目录并读取列表，再切换。旧目录同名文件和未完成的网络请求不应影响新会话。</summary>
        /// <exception cref="ArgumentException">不能切换到另一代游戏的目录。</exception>
        /// <exception cref="IOException">目标目录不可读或存在链接，原工作目录保持不变。</exception>
        public void ChangeWorkspace(PlanStorage next)
        {
            if (next.Game != storage.Game)
            {
                throw new ArgumentException("工作目录的游戏版本不符");
            }
            string directory = next.MapFolder(mapId);
            PlanEntry[] nextEntries = next.ScanEntries(mapId, mapName);
            lock (gate)
            {
                storage = next;
                pending = null;
                OnlineBusy = false;
                OnlineImported = false;
            }
            entries = nextEntries;
            FilterEntries();
            Selected = "";
            plan = null;
            HasPhasing = false;
            VisiblePhase = MapPlan.AllPhases;
            Rebuild();
            Report("当前工作目录：" + directory, "Workspace: " + directory);
        }

        /// <summary>仅在玩家主动搜索时向官网发送游戏代际和当前地图名。</summary>
        public void StartOnlineSearch(string mapName)
        {
            if (disposed || OnlineBusy)
            {
                return;
            }
            OnlinePlans = new OnlinePlanSummary[0];
            Report("正在搜索在线广场…", "Searching the online gallery…");
            QueueOnline(mapName, null);
        }

        /// <summary>只提交公开标识，防止将菜单输入当作任意请求地址。</summary>
        public void StartOnlineImport(string shareId)
        {
            if (disposed || OnlineBusy)
            {
                return;
            }
            if (string.IsNullOrEmpty(shareId))
            {
                Report("请选择一份在线规划", "Choose an online plan.");
                return;
            }
            Report("正在下载并校验在线规划…", "Downloading and checking the plan…");
            QueueOnline(null, shareId);
        }

        /// <summary>一次只排一个请求。工作线程只生成结果，绝不操作 Unity、图元或菜单状态。</summary>
        private void QueueOnline(string mapName, string shareId)
        {
            OnlineBusy = true;
            OnlineImported = false;
            try
            {
                PlanStorage target = storage;
                if (ThreadPool.QueueUserWorkItem(_ => RunOnline(target, mapName, shareId)))
                {
                    return;
                }
                Report("无法启动在线请求，请稍后重试", "Could not start the request. Try again later.");
            }
            catch (Exception ex)
            {
                status = PlannerText.Error(ex);
            }
            OnlineBusy = false;
        }

        /// <summary>网络等待和收件箱扫描在锁外执行，退出存档无需等待请求结束。</summary>
        private void RunOnline(PlanStorage target, string mapName, string shareId)
        {
            var result = new OnlineCompletion();
            if (disposed || storage != target)
            {
                return;
            }
            try
            {
                if (shareId == null)
                {
                    result.Search = gallery.SearchForMap(target.Game, mapName);
                }
                else
                {
                    result.Download = gallery.DownloadToInbox(
                        shareId,
                        target,
                        mapId,
                        () => disposed || storage != target);
                    if (result.Download != null && !disposed && storage == target)
                    {
                        result.Entries = target.ScanEntries(mapId, this.mapName, result.Download);
                    }
                }
            }
            catch (Exception ex)
            {
                result.Error = ex;
            }
            lock (gate)
            {
                if (disposed || storage != target)
                {
                    return;
                }
                pending = result;
            }
        }

        /// <summary>由游戏主线程每帧轮询。空闲帧不加锁、不分配；仅在有完成消息时要求界面刷新。</summary>
        public bool Update()
        {
            if (pending == null || disposed)
            {
                return false;
            }
            OnlineCompletion result;
            lock (gate)
            {
                result = pending;
                if (disposed || result == null)
                {
                    return false;
                }
                pending = null;
                OnlineBusy = false;
            }
            if (result.Error != null)
            {
                var error = PlannerText.Error(result.Error, online: true);
                Report("在线操作失败：" + error.Get(true), "Gallery request failed. " + error.Get(false));
            }
            else if (result.Search != null)
            {
                ApplySearch(result.Search);
            }
            else if (result.Download != null)
            {
                entries = result.Entries;
                FilterEntries();
                Apply(result.Download.Document, result.Download.RelativePath);
                Report("下载完成。" + status.Get(true), "Download complete. " + status.Get(false));
                OnlineImported = true;
            }
            return true;
        }

        private void ApplySearch(OnlineSearchResult found)
        {
            OnlinePlans = found.Items;
            if (found.MatchedCurrentMap)
            {
                Report(
                    "找到 " + OnlinePlans.Length + " 份与「" + found.QueryMap + "」相关的规划，选择即可下载显示",
                    "Results for " + found.QueryMap + ": " + OnlinePlans.Length + ". Select a plan to download and display it.");
                return;
            }
            string zh = NoMatch;
            string en = "No public plans for this map. Export it and copy the AI prompt to create one.";
            if (OnlinePlans.Length != 0)
            {
                zh += "。列表为同代最新作品，地图可能不同。";
                en += " Showing recent plans for other maps in this game.";
            }
            Report(zh, en);
        }

        /// <summary>只在输入变化时构造新数组，关闭总开关时直接暂停绘制但保留当前规划。</summary>
        /// <exception cref="ArgumentException">方案图幅或游戏版本无效。</exception>
        public void Rebuild()
        {
            if (!Layers.Visible)
            {
                Scene = null;
                return;
            }
            if (plan != null)
            {
                Scene = OverlayGeometry.Build(plan, Layers, VisiblePhase);
                return;
            }
            Scene = null;
            if (Layers.ShowCalibration)
            {
                float span = CoordinateFrame.Cs2SpanM;
                if (storage.Game == "cs1")
                {
                    span = CoordinateFrame.Cs1SpanM;
                }
                Scene = OverlayGeometry.BuildCalibration(new MapPlan
                {
                    GameVersion = storage.Game,
                    MapSizeKm = span / CoordinateFrame.MetresPerKm
                }, Layers.Opacity);
            }
        }

        /// <summary>一键隐藏或恢复地面规划图，无需逐个取消图层勾选。</summary>
        public bool ToggleVisible()
        {
            Layers.Visible = !Layers.Visible;
            Rebuild();
            return Layers.Visible;
        }

        /// <summary>按施工阶段套用常用图层组合并立即刷新画面。</summary>
        public void ApplyPreset(LayerPreset preset)
        {
            Layers.ApplyPreset(preset);
            Rebuild();
        }

        /// <summary>在刷新时保存标题快照，坏文件不影响其他条目的显示和选择。</summary>
        public void Refresh(bool updateStatus = true)
        {
            try
            {
                bool previousEmpty = Status == EmptyMessage;
                entries = storage.ScanEntries(mapId, mapName);
                FilterEntries();
                if ((updateStatus || previousEmpty) && plan == null)
                {
                    ReportList();
                }
            }
            catch (Exception ex)
            {
                status = PlannerText.Error(ex);
            }
        }

        /// <summary>原列表按归属排序，只需截取本图前缀。旧接口与两代菜单共享同一筛选结果。</summary>
        private void FilterEntries()
        {
            VisibleEntries = entries;
            foreach (PlanEntry entry in entries)
            {
                entry.Localize(chinese);
            }
            empty = new PlannerText(
                "暂无规划，请先导出地图给 AI 规划，或把 .smp.json 放入工作目录。",
                "No plans yet. Export the map for AI planning or add a .smp.json file to the workspace.");
            if (!showAllMaps)
            {
                int count = 0;
                while (count < entries.Length && entries[count].MatchKind == MatchKind.CurrentMap)
                {
                    count++;
                }
                VisibleEntries = new PlanEntry[count];
                Array.Copy(entries, VisibleEntries, count);
                if (count == 0)
                {
                    empty = NoLocalPlans();
                }
            }
            Files = Array.ConvertAll(VisibleEntries, entry => entry.RelativePath);
            Titles = Array.ConvertAll(VisibleEntries, entry => entry.Title);
        }

        /// <summary>主菜单尚无城市，不把内部共享目录名误报为当前地图。</summary>
        private PlannerText NoLocalPlans()
        {
            if (mapId == PlanStorage.Shared)
            {
                return new PlannerText(
                    "载入城市后可查看本图规划，或点“显示全部地图”。",
                    "Load a city to view plans for it, or select Show all maps.");
            }
            return new PlannerText(
                "当前地图“" + mapName + "”暂无专属规划（共隐藏 " + entries.Length
                    + " 份其他地图/示范规划），可点上方导出让 AI 规划，或点“显示全部地图”查看",
                "No plans for “" + mapName + "”. Hidden shared or other plans: " + entries.Length
                    + ". Export for AI planning or select Show all maps.");
        }

        private void ReportList()
        {
            Report(
                "当前列表有 " + VisibleEntries.Length + " 份规划，点击名称即可显示",
                "Available plans: " + VisibleEntries.Length + ". Select one to display it.");
            if (VisibleEntries.Length == 0)
            {
                status = empty;
            }
        }

        /// <summary>切换高程保留其他图层与总开关，避免重新打开已隐藏的要素。</summary>
        /// <exception cref="ArgumentException">当前规划图幅或版本无效。</exception>
        public void SetElevation(ElevationFilter level)
        {
            if (Layers.Elevation != level)
            {
                Layers.Elevation = level;
                Rebuild();
            }
        }

        /// <summary>按施工常用顺序从全层切到地面、高架和地下。</summary>
        /// <exception cref="ArgumentException">当前规划图幅或版本无效。</exception>
        public void CycleElevation()
        {
            switch (Layers.Elevation)
            {
                case ElevationFilter.All: SetElevation(ElevationFilter.Ground); break;
                case ElevationFilter.Ground: SetElevation(ElevationFilter.Elevated); break;
                case ElevationFilter.Elevated: SetElevation(ElevationFilter.Underground); break;
                default: SetElevation(ElevationFilter.All); break;
            }
        }

        /// <summary>打开当前地图工作目录，失败时把原因留给面板显示。</summary>
        public void OpenFolder()
        {
            try
            {
                Storage.OpenFolder(mapId);
                string folder = Storage.MapFolder(mapId);
                Report("已打开工作目录：" + folder, "Opened workspace: " + folder);
            }
            catch (Exception ex)
            {
                status = PlannerText.Error(ex);
            }
        }

        /// <summary>让游戏端将导出结果或异常传给同一个状态栏。</summary>
        public void Report(string message)
        {
            Report(message, message);
        }

        /// <summary>保留上一次操作结果，语言变化时同一条状态无需重算。</summary>
        public void Report(PlannerText message)
        {
            status = message;
        }

        /// <summary>记录两代设置页的双语反馈。</summary>
        public void Report(string zh, string en)
        {
            status = new PlannerText(zh, en);
        }

        /// <summary>只加载本次枚举得到的条目，拒绝设置文件注入任意路径。</summary>
        public void Select(string name)
        {
            if (Array.IndexOf(Files, name) < 0)
            {
                return;
            }
            try
            {
                Apply(Storage.Load(name), name);
            }
            catch (Exception ex)
            {
                status = PlannerText.Error(ex);
            }
        }

        /// <summary>导入本游戏的全部有效文件，并按当前地图优先顺序加载一份。</summary>
        public void Import()
        {
            try
            {
                var names = new HashSet<string>(Storage.ImportDownloads(mapId));
                Refresh();
                foreach (string file in Files)
                {
                    if (names.Contains(file))
                    {
                        Select(file);
                        return;
                    }
                }
                if (names.Count > 0)
                {
                    Report(
                        "已导入 " + names.Count + " 份其他地图规划，点“显示全部地图”查看",
                        "Imported plans for other maps: " + names.Count + ". Select Show all maps to view them.");
                    return;
                }
                Report("下载文件夹里没有找到可用的规划文件", "No valid plans found in Downloads.");
            }
            catch (Exception ex)
            {
                status = PlannerText.Error(ex);
            }
        }

        /// <summary>先比较游戏代际，拒绝新方案时保留上次已加载的图元。</summary>
        private void Apply(PlanEnvelope doc, string name)
        {
            if (doc.Plan.GameVersion != storage.Game)
            {
                string expected = "天际线 2";
                if (storage.Game == "cs1")
                {
                    expected = "天际线 1";
                }
                Report("这份规划不适用于当前游戏（需要" + expected + "规划）",
                    "This plan requires a different game. Choose a " + storage.Game.ToUpperInvariant() + " plan.");
                return;
            }
            Layers.Visible = true;
            if (Selected != name)
            {
                VisiblePhase = MapPlan.AllPhases;
            }
            plan = doc.Plan;
            HasPhasing = plan.HasPhasing;
            if (!HasPhasing)
            {
                VisiblePhase = MapPlan.AllPhases;
            }
            Selected = name;
            Rebuild();
            float km = new CoordinateFrame(plan).SpanM / CoordinateFrame.MetresPerKm;
            string size = km.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture) + " km";
            Report("当前规划：" + doc.Title + "（" + size + "）", "Current plan: " + doc.Title + " (" + size + ")");
        }

        /// <summary>退出关卡时释放图元及规划引用。</summary>
        public void Dispose()
        {
            lock (gate)
            {
                disposed = true;
                pending = null;
                OnlineBusy = false;
                OnlineImported = false;
            }
            OnlinePlans = new OnlinePlanSummary[0];
            plan = null;
            HasPhasing = false;
            VisiblePhase = MapPlan.AllPhases;
            Scene = null;
            entries = VisibleEntries = new PlanEntry[0];
            Files = new string[0];
            Titles = new string[0];
        }
    }
}
