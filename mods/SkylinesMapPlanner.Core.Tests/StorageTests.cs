using System;
using System.IO;
using Xunit;

namespace SkylinesMapPlanner.Core.Tests
{
    /// <summary>每例独占临时目录，不访问真实游戏或用户下载文件。</summary>
    public sealed class StorageTests : IDisposable
    {
        private readonly string root = Directory.CreateTempSubdirectory("smp-").FullName;
        private readonly string downloads;
        private readonly string inbox;
        private readonly PlanStorage storage;

        /// <summary>构造与 game-io.ts 相同的目录布局。</summary>
        /// <exception cref="IOException">临时目录不可写。</exception>
        public StorageTests()
        {
            downloads = Directory.CreateDirectory(Path.Combine(root, "Downloads")).FullName;
            inbox = Path.Combine(root, "cs2");
            storage = new PlanStorage(root, "cs2", downloads);
        }

        /// <summary>测试结束时仅移除本例创建的文件。</summary>
        /// <exception cref="IOException">测试仍有打开的文件句柄。</exception>
        public void Dispose()
        {
            Directory.Delete(root, true);
        }

        /// <summary>重复选择同一期复用场景，换图时回到全部阶段。</summary>
        /// <exception cref="IOException">临时目录不可写。</exception>
        [Fact]
        public void PhaseStateFollowsSelection()
        {
            const string id = "harbor";
            SavePlan(id, "early", PlanTests.Raw.Replace("\"tier\":", "\"phase\":4,\"tier\":"));
            SavePlan(id, "legacy", PlanTests.Raw);
            using var session = new PlanSession(storage, id);
            session.Select(session.Files[0]);
            Assert.True(session.HasPhasing);
            var all = session.Scene;
            session.SetVisiblePhase(MapPlan.FirstPhase);
            var early = session.Scene;
            Assert.NotSame(all, early);
            session.SetVisiblePhase(MapPlan.FirstPhase);
            Assert.Same(early, session.Scene);
            session.Select(session.Files[1]);
            Assert.False(session.HasPhasing);
            Assert.Equal(MapPlan.AllPhases, session.VisiblePhase);
        }

        private const string Rivers = "Two Rivers";

        private void SavePlan(string folder, string name, string content)
        {
            string directory = Directory.CreateDirectory(storage.MapFolder(folder)).FullName;
            File.WriteAllText(Path.Combine(directory, name + PlanStorage.Extension), content);
        }

        /// <summary>目录、外壳标识、嵌套标识、标题和文件名都可以独立绑定本图。</summary>
        [Fact]
        public void MatchCurrentMapBeforeSharedAndOther()
        {
            string id = MapSurveyExport.MapId("cs2", Rivers);
            SavePlan(id.ToUpperInvariant(), "folder", PlanTests.Raw);
            SavePlan("two-rivers", "slug", PlanTests.Raw);
            SavePlan("cs2-two-rivers-older", "old", PlanTests.Raw);
            SavePlan("legacy", "wrapper", PlanTests.Project.Replace("delta", id));
            SavePlan("legacy", "nested", PlanTests.Project.Replace("harbor", id.ToUpperInvariant()));
            SavePlan(PlanStorage.Shared, "example", PlanTests.Raw.Replace("港湾", Rivers));
            SavePlan("legacy", "Two-Rivers", PlanTests.Raw);
            SavePlan(PlanStorage.Shared, "demo", PlanTests.Raw);
            SavePlan("lakeside", "other", PlanTests.Raw);
            SavePlan("two-riverside", "similar", PlanTests.Raw);
            SavePlan("cs2-two-rivers-harbor-12345678", "submap", PlanTests.Raw);
            using var session = new PlanSession(storage, id, mapName: Rivers);
            Assert.False(session.ShowAllMaps);
            Assert.Equal(7, session.VisibleEntries.Length);
            Assert.All(session.VisibleEntries, entry =>
            {
                Assert.Equal(MatchKind.CurrentMap, entry.MatchKind);
                Assert.Equal(id, entry.MapId);
                Assert.EndsWith("[本图]", entry.DisplayLabel);
            });
            session.ShowAllMaps = true;
            Assert.Equal(11, session.VisibleEntries.Length);
            var demo = session.VisibleEntries[7];
            Assert.Equal(MatchKind.Shared, demo.MatchKind);
            Assert.EndsWith("[通用示范]", demo.DisplayLabel);
            var other = session.VisibleEntries[9];
            Assert.Equal(MatchKind.OtherMap, other.MatchKind);
            Assert.EndsWith("[其他地图: lakeside]", other.DisplayLabel);
            session.Select(other.RelativePath);
            var previous = session.Scene;
            Assert.NotNull(previous);
            session.ShowAllMaps = false;
            Assert.Same(previous, session.Scene);
            Assert.DoesNotContain(other, session.VisibleEntries);
        }

        /// <summary>只有导出标识时仍识别旧短目录和裸规划的根标识，不以相近前缀替代完整地图名。</summary>
        [Fact]
        public void MatchBareIdAndOldFolder()
        {
            string id = MapSurveyExport.MapId("cs2", Rivers);
            SavePlan("two-rivers", "old", PlanTests.Raw);
            SavePlan("different", "raw", PlanTests.Raw.Insert(1, "\"mapId\":\"" + id + "\","));
            SavePlan("two-riverside", "unrelated", PlanTests.Raw);
            using var session = new PlanSession(storage, id);
            Assert.Equal(2, session.VisibleEntries.Length);
            Assert.All(session.VisibleEntries, entry => Assert.Equal(MatchKind.CurrentMap, entry.MatchKind));
        }

        /// <summary>中文地图不能因为导出标识都带 map 而串图，提示应明确说明隐藏数量。</summary>
        [Fact]
        public void NoCurrentPlansUsesMapNameAndHiddenCount()
        {
            const string city = "锦江";
            string id = MapSurveyExport.MapId("cs2", city);
            SavePlan(MapSurveyExport.MapId("cs2", "锦城"), "other", PlanTests.Raw);
            SavePlan(PlanStorage.Shared, "general", PlanTests.Raw);
            using var session = new PlanSession(storage, id, mapName: city);
            Assert.Empty(session.VisibleEntries);
            Assert.Contains("当前地图“锦江”暂无专属规划", session.Status);
            Assert.Contains("共隐藏 2 份", session.EmptyMessage);
            Assert.Contains("显示全部地图", session.EmptyMessage);
            File.WriteAllText(Path.Combine(downloads, "outside.smp.json"), PlanTests.Raw);
            session.Import();
            Assert.Null(session.Scene);
            Assert.Empty(session.VisibleEntries);
            session.ShowAllMaps = true;
            Assert.Equal(3, session.VisibleEntries.Length);
            SavePlan(PlanStorage.Shared, "named", PlanTests.Raw.Replace("港湾", city));
            session.Refresh();
            session.ShowAllMaps = false;
            Assert.Equal(city, Assert.Single(session.VisibleEntries).Title);
        }

        /// <summary>高程循环与用途预设独立，跨越最后一档后回到全层。</summary>
        [Fact]
        public void CycleLevelsPreservesPreset()
        {
            using var session = new PlanSession(storage, "harbor");
            Assert.Equal(ElevationFilter.All, session.Layers.Elevation);
            session.CycleElevation();
            session.ApplyPreset(LayerPreset.HighwaysOnly);
            Assert.Equal(ElevationFilter.Ground, session.Layers.Elevation);
            session.CycleElevation();
            Assert.Equal(ElevationFilter.Elevated, session.Layers.Elevation);
            session.CycleElevation();
            Assert.Equal(ElevationFilter.Underground, session.Layers.Elevation);
            session.CycleElevation();
            Assert.Equal(ElevationFilter.All, session.Layers.Elevation);
            Assert.False(session.Layers.Zones);
        }

        /// <summary>默认根目录遵循系统文档重定向，留空、未设置和空白字符串行为相同。</summary>
        [Theory]
        [InlineData(null)]
        [InlineData("")]
        [InlineData("   ")]
        public void DefaultWorkspace(string setting)
        {
            string documents = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
            string home = Environment.GetEnvironmentVariable("USERPROFILE") ?? Environment.GetEnvironmentVariable("HOME");
            if (string.IsNullOrEmpty(documents) || (!OperatingSystem.IsWindows() && documents == home))
            {
                documents = Path.Combine(home, "Documents");
            }
            var current = new PlanStorage(setting, "cs1", downloads);
            string expected = Path.Combine(documents, "SkylinesMapPlanner");
            Assert.Equal(expected, current.WorkspaceRoot);
            Assert.Equal(Path.Combine(expected, "cs1", "shared"), current.MapFolder(PlanStorage.Shared));
        }

        /// <summary>拒绝相对路径、未知代际与普通文件，避免把数据写进游戏安装目录。</summary>
        [Fact]
        public void InvalidWorkspace()
        {
            Assert.Throws<ArgumentException>(() => new PlanStorage("../plans", "cs1", downloads));
            Assert.Throws<ArgumentException>(() => new PlanStorage(root, "../cs1", downloads));
            string path = Path.Combine(root, "file");
            File.WriteAllText(path, "keep");
            var unavailable = new PlanStorage(path, "cs2", downloads);
            Assert.Throws<IOException>(() => unavailable.MapFolder(PlanStorage.Shared));
            using var session = new PlanSession(unavailable, "harbor");
            Assert.Empty(session.Files);
            session.ChangeWorkspace(storage);
            Assert.Same(storage, session.Storage);
            Assert.Throws<IOException>(() => session.ChangeWorkspace(unavailable));
            Assert.Same(storage, session.Storage);
            Assert.Equal("keep", File.ReadAllText(path));
            if (OperatingSystem.IsWindows())
            {
                Assert.Throws<ArgumentException>(() => new PlanStorage(@"D:relative", "cs1", downloads));
                Assert.Throws<ArgumentException>(() => new PlanStorage(@"\relative", "cs1", downloads));
            }
        }

        /// <summary>同名地图在一二代相互隔离，下载导入与已导出的工程在同一目录，切换位置不移动原文件。</summary>
        [Fact]
        public void SwitchWorkspace()
        {
            const string id = "harbor";
            var first = storage.SaveExportedMap(id, "{}");
            File.WriteAllText(Path.Combine(downloads, "draft.smp.json"), PlanTests.Raw);
            using var session = new PlanSession(storage, id);
            session.Import();
            Assert.NotNull(session.Scene);
            Assert.Equal(Path.GetDirectoryName(first.Path),
                Path.GetDirectoryName(Path.Combine(inbox, session.Selected)));
            var alternate = new PlanStorage(root, "cs1", downloads);
            Assert.Empty(alternate.ScanInbox(id));
            Assert.Empty(alternate.ImportDownloads(id));
            Assert.Throws<ArgumentException>(() => session.ChangeWorkspace(alternate));
            Assert.NotNull(session.Scene);
            string custom = Path.Combine(root, "自定义 工作目录");
            var next = new PlanStorage(custom, "cs2", downloads);
            session.ChangeWorkspace(next);
            Assert.Empty(session.Selected);
            Assert.Empty(session.Files);
            Assert.Null(session.Scene);
            Assert.True(File.Exists(first.Path));
            session.Import();
            string file = Path.Combine(
                custom,
                "cs2",
                id,
                "draft.smp.json");
            Assert.Equal(PlanTests.Raw, File.ReadAllText(file));
            Assert.Equal(Path.Combine(id, "draft.smp.json"), Assert.Single(session.Files));
        }

        /// <summary>只读发现旧版规划。新目录出现同路径规划后优先新文件，旧文件不移动、不覆盖。</summary>
        [Fact]
        public void LegacyInbox()
        {
            string legacy = Path.Combine(root, "game");
            string old = Path.Combine(
                legacy,
                "ModsData",
                "SkylinesMapPlanner",
                "inbox",
                "harbor");
            Directory.CreateDirectory(old);
            string path = Path.Combine(old, "draft.smp.json");
            File.WriteAllText(path, PlanTests.Raw);
            var current = new PlanStorage(
                root,
                "cs2",
                downloads,
                legacy);
            string name = Assert.Single(current.ScanInbox("harbor"));
            Assert.Equal("港湾", current.Load(name).Title);
            string json = PlanTests.Raw.Replace("港湾", "新港");
            File.WriteAllText(Path.Combine(downloads, "draft.smp.json"), json);
            Assert.Equal(name, Assert.Single(current.ImportDownloads("harbor")));
            Assert.Equal("新港", current.Load(Assert.Single(current.ScanInbox("harbor"))).Title);
            current.SaveExportedMap("harbor", "{}");
            Assert.Equal(PlanTests.Raw, File.ReadAllText(path));
            Assert.Single(Directory.GetFiles(old));
        }

        /// <summary>已有目录被中间链接替换后再次检查，不能通过旧收件箱读取链接目标。</summary>
        [Fact]
        public void WorkspaceLinks()
        {
            if (OperatingSystem.IsWindows())
            {
                return;
            }
            string folder = Path.Combine(root, "workspace");
            string custom = Path.Combine(folder, "sub");
            var next = new PlanStorage(custom, "cs2", downloads);
            string outside = Directory.CreateDirectory(Path.Combine(root, "outside")).FullName;
            Directory.CreateSymbolicLink(folder, outside);
            Assert.Throws<IOException>(() => next.SaveExportedMap("harbor", "{}"));
            Assert.Throws<IOException>(() => next.ScanInbox("harbor"));
            Assert.Empty(Directory.GetFileSystemEntries(outside));

            string legacy = Path.Combine(root, "old");
            Directory.CreateDirectory(legacy);
            Directory.CreateSymbolicLink(Path.Combine(legacy, "ModsData"), outside);
            var current = new PlanStorage(
                root,
                "cs2",
                downloads,
                legacy);
            Assert.Empty(current.ScanInbox("harbor"));
            Assert.Throws<IOException>(() => current.Load(Path.Combine("harbor", "draft.smp.json")));
        }

        /// <summary>当前地图优先，共享其次，忽略顶层及深层文件。</summary>
        [Fact]
        public void Inbox()
        {
            foreach (string folder in new[] { "a", "shared", "delta", Path.Combine("a", "deep") })
            {
                string dir = Directory.CreateDirectory(Path.Combine(inbox, folder)).FullName;
                File.WriteAllText(Path.Combine(dir, "map.smp.json"), PlanTests.Raw);
                File.WriteAllText(Path.Combine(dir, "map.json"), PlanTests.Raw);
            }
            File.WriteAllText(Path.Combine(inbox, "top.smp.json"), PlanTests.Raw);
            var files = storage.ScanInbox("delta");
            Assert.Equal(3, files.Length);
            Assert.Equal(Path.Combine("delta", "map.smp.json"), files[0]);
            Assert.Equal(Path.Combine("shared", "map.smp.json"), files[1]);
            Assert.Equal("港湾", storage.Load(files[0]).Plan.Title);
            Assert.Throws<IOException>(() => storage.Load(Path.Combine("..", "other.smp.json")));
            Assert.Throws<IOException>(() => storage.Load(Path.Combine("a", "deep", "map.smp.json")));
        }

        /// <summary>仅导入有效同代方案，重复导入幂等，名称冲突保留已有文件。</summary>
        [Fact]
        public void Downloads()
        {
            string nested = Directory.CreateDirectory(Path.Combine(downloads, "nested")).FullName;
            File.WriteAllText(Path.Combine(nested, "deep.smp.json"), PlanTests.Raw);
            File.WriteAllText(Path.Combine(downloads, "plan.json"), PlanTests.Raw);
            File.WriteAllText(Path.Combine(downloads, "fake.smp.json.bak"), PlanTests.Raw);
            File.WriteAllText(Path.Combine(downloads, "bad.smp.json"), "{");
            File.WriteAllText(Path.Combine(downloads, "cs1.smp.json"), PlanTests.Raw.Replace("cs2", "cs1"));
            string file = Path.Combine(downloads, "my map.smp.json");
            File.WriteAllText(file, PlanTests.Project);
            string name = Assert.Single(storage.ImportDownloads("other"));
            Assert.Equal(Path.Combine("delta", "my-map.smp.json"), name);
            Assert.Equal(name, Assert.Single(storage.ImportDownloads("other")));
            Assert.Single(storage.ScanInbox(null));
            File.WriteAllText(file, PlanTests.Project.Replace("港湾", "新城"));
            string second = Assert.Single(storage.ImportDownloads("other"));
            Assert.NotEqual(name, second);
            Assert.Equal("新城", storage.Load(second).Title);
            Assert.Equal("港湾", storage.Load(name).Title);
        }

        /// <summary>外壳中的路径不可用来跳出收件箱。</summary>
        [Fact]
        public void UnsafeMap()
        {
            File.WriteAllText(Path.Combine(downloads, "x.smp.json"), PlanTests.Project.Replace("delta", "../outside"));
            string file = Assert.Single(storage.ImportDownloads(null));
            Assert.Equal(Path.Combine("shared", "x.smp.json"), file);
            Assert.False(Directory.Exists(Path.Combine(root, "outside")));
        }

        /// <summary>同地图保留固定路径。内容一致时连修改时间也不能刷新，修改水域后原位更新。</summary>
        [Fact]
        public void AtomicExport()
        {
            var input = new MapExportInput("cs2", "湖畔", 0);
            string id = MapSurveyExport.MapId(input.GameVersion, input.MapName);
            string json = MapSurveyExport.BuildProjectJson(input);
            var first = storage.SaveExportedMap(id, json);
            Assert.Equal(MapExportOutcome.Created, first.Outcome);
            Assert.Equal(inbox, storage.GameRoot);
            Assert.Equal(Path.Combine(inbox, id, "map.project.json"), first.Path);
            Assert.True(Path.IsPathFullyQualified(first.Path));
            Assert.Equal(System.Text.Encoding.UTF8.GetBytes(json), File.ReadAllBytes(first.Path));

            File.SetLastWriteTimeUtc(first.Path, DateTime.UnixEpoch);
            var originalStamp = File.GetLastWriteTimeUtc(first.Path);
            var second = storage.SaveExportedMap(id, MapSurveyExport.BuildProjectJson(input));
            Assert.Equal(MapExportOutcome.Unchanged, second.Outcome);
            Assert.Equal(first.Path, second.Path);
            Assert.Equal(originalStamp, File.GetLastWriteTimeUtc(first.Path));

            input.WetCells[input.WetCells.Length - 1] = 1;
            string modified = MapSurveyExport.BuildProjectJson(input);
            Assert.Equal(json.Length, modified.Length);
            var updated = storage.SaveExportedMap(id, modified);
            Assert.Equal(MapExportOutcome.Updated, updated.Outcome);
            Assert.Equal(first.Path, updated.Path);
            Assert.Equal(modified, File.ReadAllText(first.Path));
            Assert.Single(Directory.GetFiles(storage.MapFolder(id)));
            Assert.Empty(storage.ScanInbox(null));
            Assert.Throws<ArgumentException>(() => storage.SaveExportedMap(id, ""));
            Assert.Equal(modified, File.ReadAllText(first.Path));
        }

        /// <summary>目标被目录占用时移动会失败，不能留下临时文件或删除旧版历史工程。</summary>
        [Fact]
        public void ExportConflict()
        {
            const string id = "cs2-river";
            string folder = storage.MapFolder(id);
            Directory.CreateDirectory(Path.Combine(folder, "map.project.json"));
            string old = Path.Combine(folder, "river-20260101-010203.project.json");
            File.WriteAllText(old, "history");
            Assert.Throws<IOException>(() => storage.SaveExportedMap(id, "{}"));
            Assert.Equal("history", File.ReadAllText(old));
            Assert.Empty(Directory.GetFiles(folder, "*.tmp"));
        }

        /// <summary>地图标识用于稳定文件名和目录名，必须拒绝多级路径和设备名。</summary>
        [Theory]
        [InlineData("../outside")]
        [InlineData("a/b")]
        [InlineData(@"a\b")]
        [InlineData("CON")]
        [InlineData("map.")]
        [InlineData("")]
        public void InvalidDestination(string id)
        {
            Assert.Throws<ArgumentException>(() => storage.SaveExportedMap(id, "{}"));
            Assert.Throws<ArgumentException>(() => storage.SaveOnlinePlan(
                id,
                "safe",
                "规划",
                PlanTests.Share));
            Assert.False(Directory.Exists(inbox));
        }

        /// <summary>两代都必须包含可供首次安装的完整指令和与该工程完全一致的坐标契约。</summary>
        [Theory]
        [InlineData("cs1", "17.28", "17280")]
        [InlineData("cs2", "14.336", "14336")]
        public void AgentPrompt(string game, string km, string metres)
        {
            const string name = "Two Rivers 双河";
            const string repo = "https://github.com/legeling/skylines-map-kit";
            const string scripts = "https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/";
            string id = MapSurveyExport.MapId(game, name);
            string custom = Path.Combine(root, "地图 工作区");
            var store = new PlanStorage(custom, game, downloads);
            var input = new MapExportInput(game, name, 0);
            string exported = store.SaveExportedMap(id, MapSurveyExport.BuildProjectJson(input)).Path;
            string target = store.MapFolder(id);
            string prompt = MapSurveyExport.BuildAgentPrompt(
                game,
                name,
                id,
                exported,
                target);
            Assert.Contains("第 1 步", prompt);
            Assert.Contains("检查本机是否已安装", prompt);
            Assert.Contains(repo, prompt);
            Assert.Contains("skills/" + game + "-map-planner/SKILL.md", prompt);
            Assert.Contains("检查终端是否已有 smp", prompt);
            Assert.Contains("irm " + scripts + "install.ps1 | iex", prompt);
            Assert.Contains("curl -fsSL " + scripts + "install.sh | sh", prompt);
            Assert.Contains("第 2 步", prompt);
            Assert.Contains("游戏内 Mod 已导出真实地形、水域与既有道路", prompt);
            Assert.Contains(name, prompt);
            Assert.Contains("mapId：" + id, prompt);
            Assert.Equal(Path.Combine(custom, game, id), target);
            Assert.Equal(Path.Combine(target, "map.project.json"), exported);
            Assert.Contains("\n" + exported + "\n", prompt);
            Assert.Contains("\n" + target + "\n", prompt);
            Assert.Contains("{\"schemaVersion\":\"1.0\",\"gameVersion\":\"" + game
                + "\",\"mapSizeKm\":" + km + ",\"officialMapId\":\"" + id + "\"}", prompt);
            Assert.Contains(metres + " 米", prompt);
            Assert.Contains("0–1000，西北角为原点", prompt);
            Assert.Contains("x 向东、y 向南", prompt);
            Assert.Contains("第 3 步", prompt);
            Assert.Contains("smp analyze-map map.project.json", prompt);
            Assert.Contains("smp validate planned.json", prompt);
            Assert.Contains("smp send-to-game planned.json --dir .. --map-id " + id, prompt);
            Assert.Contains("<方案名>.smp.json", prompt);
            Assert.Contains("实际校验结果", prompt);
            Assert.DoesNotContain("ModsData", prompt);
        }

        /// <summary>验证收件箱地图目录与下载文件链接均不能绕过路径边界。</summary>
        /// <exception cref="IOException">临时目录不可用。</exception>
        [Fact]
        public void LinkedPaths()
        {
            if (OperatingSystem.IsWindows())
            {
                // Windows 普通用户未必有创建符号链接的权限，越界字符串用例仍在两端执行。
                return;
            }
            string outside = Directory.CreateDirectory(Path.Combine(root, "outside")).FullName;
            string file = Path.Combine(outside, "linked.smp.json");
            File.WriteAllText(file, PlanTests.Raw);
            Directory.CreateDirectory(inbox);
            Directory.CreateSymbolicLink(Path.Combine(inbox, "harbor"), outside);
            File.CreateSymbolicLink(Path.Combine(downloads, "linked.smp.json"), file);
            Assert.Throws<IOException>(() => storage.SaveExportedMap("harbor", "{}"));
            Assert.Throws<IOException>(() => storage.SaveOnlinePlan(
                "harbor",
                "safe",
                "规划",
                PlanTests.Share));
            Assert.Single(Directory.GetFiles(outside));
            Assert.Empty(storage.ScanInbox("harbor"));
            Assert.Empty(storage.ImportDownloads(null));
            Assert.Throws<IOException>(() => storage.Load(Path.Combine("harbor", "linked.smp.json")));
        }

        /// <summary>文件名与工程标题分离，选择成功自动恢复显示，坏文件不会替换已有场景。</summary>
        [Fact]
        public void SelectAfterHiding()
        {
            string dir = Directory.CreateDirectory(Path.Combine(inbox, "delta")).FullName;
            File.WriteAllText(Path.Combine(dir, "a.smp.json"), PlanTests.Project);
            File.WriteAllText(Path.Combine(dir, "b.smp.json"), "broken");
            using var session = new PlanSession(storage, "delta");
            Assert.Equal("港湾", session.Titles[0]);
            Assert.False(session.ToggleVisible());
            session.Select(session.Files[0]);
            Assert.True(session.Layers.Visible);
            var active = session.Scene;
            Assert.NotNull(active);
            session.Select(session.Files[1]);
            Assert.Equal(session.Files[0], session.Selected);
            Assert.Same(active, session.Scene);
            session.Report("已导出地图");
            session.Refresh(updateStatus: false);
            Assert.Equal("已导出地图", session.Status);
        }

        /// <summary>空闲帧复用场景实例，销毁后释放所有图元。</summary>
        [Fact]
        public void MainThreadCache()
        {
            File.WriteAllText(Path.Combine(downloads, "map.smp.json"), PlanTests.Raw);
            using var session = new PlanSession(storage, "harbor");
            session.Import();
            var scene = session.Scene;
            Assert.NotNull(scene);
            Assert.Equal("港湾", Assert.Single(session.Titles));
            Assert.Same(scene, session.Scene);
            session.Layers.Transit = false;
            session.Rebuild();
            Assert.NotSame(scene, session.Scene);
            Assert.False(session.ToggleVisible());
            Assert.Null(session.Scene);
            Assert.True(session.ToggleVisible());
            Assert.NotNull(session.Scene);
            session.ApplyPreset(LayerPreset.HighwaysOnly);
            Assert.True(session.Layers.Visible);
            Assert.True(session.Layers.Highways);
            Assert.False(session.Layers.Zones);
            Assert.False(session.Layers.Arterials);
            Assert.False(session.Layers.Transit);
            session.ApplyPreset(LayerPreset.RoadsAndZones);
            Assert.True(session.Layers.Zones);
            Assert.True(session.Layers.Arterials);
            Assert.False(session.Layers.Highways);
            session.ApplyPreset(LayerPreset.TransitOnly);
            Assert.True(session.Layers.Transit);
            Assert.True(session.Layers.Notes);
            Assert.False(session.Layers.Zones);
            session.ApplyPreset(LayerPreset.All);
            Assert.True(session.Layers.Zones && session.Layers.Arterials && session.Layers.Highways && session.Layers.Transit && session.Layers.Notes);
            session.Dispose();
            Assert.Null(session.Scene);
        }
    }
}
