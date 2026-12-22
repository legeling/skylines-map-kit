using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using Xunit;

namespace SkylinesMapPlanner.Core.Tests
{
    /// <summary>使用真实 Worker 字段及可控的字节传输，避免依赖官网当前恰好有公开作品。</summary>
    public sealed class OnlineGalleryTests : IDisposable
    {
        private const string Game = "cs2";
        private const string Id = "abcdef1234";
        private const string Target = "cs2-river-01234567";
        private const string Endpoint = "https://skylines.lingxiaotian.com/api/shares";
        private const string ListUrl = Endpoint + "?game=" + Game;
        private const string Empty = """{"items":[]}""";
        private const string Results = """
            {"items":[{"id":"abcdef1234","title":"分享标题","author":"甲","game":"cs2",
            "mapName":"双河 A&B","officialMapId":"rivers","presetId":"dual","summary":"沿河",
            "roads":2,"zones":1,"transit":1,"views":100,"ownedByMe":false}]}
            """;
        private const int WaitMs = 5000;
        private readonly string root = Directory.CreateTempSubdirectory("gallery-").FullName;
        private readonly PlanStorage storage;

        /// <summary>每个测试独立创建目录，不接触玩家的下载目录或存档。</summary>
        public OnlineGalleryTests()
        {
            storage = new PlanStorage(root, Game, root);
        }

        /// <summary>清理本例写出的规划。</summary>
        public void Dispose()
        {
            Directory.Delete(root, true);
        }

        private static byte[] Bytes(string json)
        {
            return Encoding.UTF8.GetBytes(json);
        }

        /// <summary>验证中文、空格和保留字符只编码一次，命中后不得再次拉取最新列表。</summary>
        [Fact]
        public void MapSearch()
        {
            var requests = new List<string>();
            var client = new OnlineGalleryClient(url =>
            {
                requests.Add(url);
                return Bytes(Results);
            });
            var result = client.SearchForMap(Game, " 双河 A&B ");
            Assert.Equal(ListUrl + "&q=%E5%8F%8C%E6%B2%B3%20A%26B", Assert.Single(requests));
            Assert.True(result.MatchedCurrentMap);
            Assert.Equal("双河 A&B", result.QueryMap);
            var plan = Assert.Single(result.Items);
            Assert.Equal(Id, plan.Id);
            Assert.Equal("分享标题", plan.Title);
            Assert.Equal("甲", plan.Author);
            Assert.Equal(Game, plan.Game);
            Assert.Equal(result.QueryMap, plan.MapName);
            Assert.Equal("rivers", plan.OfficialMapId);
            Assert.Equal("dual", plan.PresetId);
            Assert.Equal("沿河", plan.Summary);
            Assert.Equal(2, plan.Roads);
            Assert.Equal(1, plan.Zones);
            Assert.Equal(1, plan.Transit);
        }

        /// <summary>空结果才回退，不能在网络或协议失败时伪装没有匹配。</summary>
        [Fact]
        public void Fallback()
        {
            var requests = new List<string>();
            var client = new OnlineGalleryClient(url =>
            {
                requests.Add(url);
                if (url == ListUrl)
                {
                    return Bytes(Results);
                }
                return Bytes(Empty);
            });
            var result = client.SearchForMap(Game, "Two Rivers");
            Assert.Equal(new[] { ListUrl + "&q=Two%20Rivers", ListUrl }, requests);
            Assert.False(result.MatchedCurrentMap);
            Assert.Equal("Two Rivers", result.QueryMap);
            Assert.Single(result.Items);
            requests.Clear();
            Assert.False(client.SearchForMap(Game, null).MatchedCurrentMap);
            Assert.Equal(ListUrl, Assert.Single(requests));
        }

        /// <summary>初代只检索初代作品；无任何公开作品也要正常结束并提示用户。</summary>
        [Fact]
        public void EmptyGallery()
        {
            var client = new OnlineGalleryClient(url =>
            {
                Assert.StartsWith(Endpoint + "?game=cs1", url);
                return Bytes(Empty);
            });
            using var session = new PlanSession(new PlanStorage(root, "cs1", root), Target, client);
            session.StartOnlineSearch("Two Rivers");
            Consume(session);
            Assert.Empty(session.OnlinePlans);
            Assert.Contains(PlanSession.NoMatch, session.Status);
        }

        /// <summary>磁盘保留完整详情，使用当前地图而不是远端作品自带的地图标识。</summary>
        [Fact]
        public void DownloadAndUpdate()
        {
            string json = PlanTests.Share;
            var client = new OnlineGalleryClient(url =>
            {
                Assert.Equal(Endpoint + "/" + Id, url);
                return Bytes(json);
            });
            var result = client.DownloadToInbox(Id, storage, Target);
            string name = Path.Combine(Target, "分享标题-" + Id + ".smp.json");
            Assert.Equal(name, result.RelativePath);
            Assert.Equal(Id, result.Document.Id);
            Assert.Equal(Game, result.Document.Plan.GameVersion);
            Assert.Equal(json, File.ReadAllText(Path.Combine(storage.GameRoot, name)));
            json = json.Replace("试验段", "新方案");
            Assert.Equal(name, client.DownloadToInbox(Id, storage, Target).RelativePath);
            Assert.Equal(name, Assert.Single(storage.ScanInbox(Target)));
            Assert.Equal("新方案", storage.Load(name).Plan.Summary);
            Assert.Single(Directory.GetFiles(storage.MapFolder(Target)));
        }

        /// <summary>不可信标题不得产生额外目录或设备路径。</summary>
        [Fact]
        public void CleanTitle()
        {
            string json = PlanTests.Share.Replace("分享标题", "../outside/A:B");
            var client = new OnlineGalleryClient(_ => Bytes(json));
            string path = client.DownloadToInbox(Id, storage, Target).RelativePath;
            Assert.Equal(Target, Path.GetDirectoryName(path));
            Assert.DoesNotContain(":", path);
            Assert.Equal(path, Assert.Single(storage.ScanInbox(Target)));
        }

        /// <summary>在传输前拒绝路径、空白、大小写和长度非法的标识。</summary>
        [Theory]
        [InlineData("abc")]
        [InlineData("bad\n")]
        [InlineData("abcd\n")]
        [InlineData("ABCD")]
        [InlineData("a/../b")]
        [InlineData("012345678901234567890123456789012")]
        [InlineData("abcd\" --help")]
        public void RejectId(string id)
        {
            var client = new OnlineGalleryClient(_ => throw new InvalidOperationException());
            Assert.Throws<ArgumentException>(() => client.DownloadToInbox(id, storage, Target));
            Assert.Throws<ArgumentException>(() => storage.SaveOnlinePlan(
                Target,
                id,
                "标题",
                PlanTests.Share));
            Assert.False(Directory.Exists(storage.GameRoot));
        }

        /// <summary>模拟无长度头的超大响应，列表和详情均应在解码前拒绝。</summary>
        [Fact]
        public void SizeLimit()
        {
            var client = new OnlineGalleryClient(_ => new byte[OnlineGalleryClient.MaxResponseBytes + 1]);
            Assert.Throws<IOException>(() => client.DownloadToInbox(Id, storage, Target));
            Assert.Throws<IOException>(() => client.SearchForMap(Game, null));
            Assert.False(Directory.Exists(storage.GameRoot));
        }

        /// <summary>上限按 UTF-8 字节计算，恰好等于上限的合法响应仍可下载。</summary>
        [Fact]
        public void ExactSizeLimit()
        {
            int padding = OnlineGalleryClient.MaxResponseBytes - Bytes(PlanTests.Share).Length;
            var client = new OnlineGalleryClient(_ => Bytes(PlanTests.Share + new string(' ', padding)));
            var saved = client.DownloadToInbox(Id, storage, Target);
            string file = Path.Combine(storage.GameRoot, saved.RelativePath);
            Assert.Equal(OnlineGalleryClient.MaxResponseBytes, new FileInfo(file).Length);
        }

        /// <summary>请求异常不能触发空结果回退。错误由主线程显示，随后可再次发起请求。</summary>
        [Fact]
        public void FailureAndRetry()
        {
            int requests = 0;
            var client = new OnlineGalleryClient(_ =>
            {
                if (Interlocked.Increment(ref requests) == 1)
                {
                    throw new IOException("网络暂不可用");
                }
                return Bytes(Results);
            });
            using var session = CreateSession(client);
            session.StartOnlineSearch("双河");
            Consume(session);
            Assert.Equal(1, requests);
            Assert.Contains("网络暂不可用", session.Status);
            Assert.Empty(session.OnlinePlans);
            session.StartOnlineSearch("双河");
            Consume(session);
            Assert.Equal(Id, Assert.Single(session.OnlinePlans).Id);
        }

        /// <summary>错配详情、坏 JSON 和跨代际摘要均不能写入或假装搜索成功。</summary>
        [Fact]
        public void RejectWrongResponse()
        {
            var client = new OnlineGalleryClient(_ => Bytes(PlanTests.Share));
            Assert.Throws<FormatException>(() => client.DownloadToInbox("another", storage, Target));
            var invalid = new OnlineGalleryClient(_ => Bytes("{}"));
            Assert.Throws<FormatException>(() => invalid.DownloadToInbox(Id, storage, Target));
            Assert.Throws<FormatException>(() => invalid.SearchForMap(Game, "abc"));
            var other = new OnlineGalleryClient(_ => Bytes(Results));
            Assert.Throws<FormatException>(() => other.SearchForMap("cs1", null));
            Assert.False(Directory.Exists(storage.GameRoot));
        }

        /// <summary>传输停在后台时主线程仍能轮询。只有消费结果时才更新列表和贴地图元。</summary>
        [Fact]
        public void ThreadHandoff()
        {
            int caller = Environment.CurrentManagedThreadId;
            int worker = caller;
            using var started = new ManualResetEventSlim();
            using var release = new ManualResetEventSlim();
            var client = new OnlineGalleryClient(url =>
            {
                worker = Environment.CurrentManagedThreadId;
                if (url.EndsWith("/" + Id, StringComparison.Ordinal))
                {
                    return Bytes(PlanTests.Share);
                }
                started.Set();
                Assert.True(release.Wait(WaitMs));
                return Bytes(Results);
            });
            using var session = CreateSession(client);
            session.StartOnlineSearch("双河");
            Assert.True(started.Wait(WaitMs));
            Assert.NotEqual(caller, worker);
            Assert.True(session.OnlineBusy);
            Assert.Empty(session.OnlinePlans);
            Assert.False(session.Update());
            session.StartOnlineImport(Id);
            release.Set();
            Consume(session);
            Assert.Equal(Id, Assert.Single(session.OnlinePlans).Id);
            Assert.Empty(session.Files);
            session.ToggleVisible();
            session.StartOnlineImport(Id);
            Assert.Null(session.Scene);
            Consume(session);
            Assert.NotEqual(caller, worker);
            Assert.True(session.OnlineImported);
            Assert.Equal(Assert.Single(session.Files), session.Selected);
            Assert.Equal("分享标题", Assert.Single(session.Titles));
            Assert.True(session.Layers.Visible);
            Assert.NotEmpty(session.Scene.Segments);
        }

        /// <summary>关闭存档时丢弃迟到结果，不给新存档写入图元。</summary>
        [Fact]
        public void DisposeWhileDownloading()
        {
            using var started = new ManualResetEventSlim();
            using var release = new ManualResetEventSlim();
            using var finished = new ManualResetEventSlim();
            var client = new OnlineGalleryClient(_ =>
            {
                started.Set();
                Assert.True(release.Wait(WaitMs));
                finished.Set();
                return Bytes(PlanTests.Share);
            });
            var session = CreateSession(client);
            session.StartOnlineImport(Id);
            Assert.True(started.Wait(WaitMs));
            session.Dispose();
            release.Set();
            Assert.True(finished.Wait(WaitMs));
            Assert.False(session.Update());
            Assert.False(session.OnlineBusy);
            Assert.Null(session.Scene);
            Assert.Empty(session.Files);
        }

        /// <summary>切换目录后忽略旧会话的结果，下一次下载必须与测绘工程位于同一文件夹。</summary>
        [Fact]
        public void SwitchWorkspaceDuringDownload()
        {
            using var started = new ManualResetEventSlim();
            using var release = new ManualResetEventSlim();
            using var finished = new ManualResetEventSlim();
            int requests = 0;
            var client = new OnlineGalleryClient(_ =>
            {
                if (Interlocked.Increment(ref requests) == 1)
                {
                    started.Set();
                    Assert.True(release.Wait(WaitMs));
                    finished.Set();
                }
                return Bytes(PlanTests.Share);
            });
            using var session = CreateSession(client);
            session.StartOnlineImport(Id);
            Assert.True(started.Wait(WaitMs));
            var next = new PlanStorage(Path.Combine(root, "新 工作区"), Game, root);
            session.ChangeWorkspace(next);
            release.Set();
            Assert.True(finished.Wait(WaitMs));
            Assert.False(session.Update());
            Assert.False(session.OnlineBusy);
            var export = next.SaveExportedMap(Target, "{}");
            session.StartOnlineImport(Id);
            Consume(session);
            Assert.True(session.OnlineImported);
            string name = Assert.Single(session.Files);
            string file = Path.Combine(next.GameRoot, name);
            Assert.Equal(Path.GetDirectoryName(export.Path), Path.GetDirectoryName(file));
            Assert.Equal(PlanTests.Share, File.ReadAllText(file));
            Assert.Empty(storage.ScanInbox(Target));
        }

        /// <summary>网络或代际错误不能替换本地已选规划，也不能把其他代际的方案保存到本地。</summary>
        [Fact]
        public void FailedImportKeepsScene()
        {
            var client = new OnlineGalleryClient(_ => Bytes(PlanTests.Share.Replace(Game, "cs1")));
            string folder = Directory.CreateDirectory(storage.MapFolder(Target)).FullName;
            File.WriteAllText(Path.Combine(folder, "old.smp.json"), PlanTests.Raw);
            using var session = CreateSession(client);
            session.Select(Assert.Single(session.Files));
            var scene = session.Scene;
            session.StartOnlineImport(Id);
            Consume(session);
            Assert.Contains("失败", session.Status);
            Assert.Same(scene, session.Scene);
            Assert.Single(storage.ScanInbox(Target));
        }

        /// <summary>网络等待期间切换语言，返回结果和已下载的本图标签均使用最新语言。</summary>
        [Fact]
        public void LocaleFollowsSessionAcrossDownload()
        {
            var client = new OnlineGalleryClient(_ => Bytes(PlanTests.Share));
            using var session = CreateSession(client);
            session.UseChinese = false;
            Assert.Contains("No plans for", session.EmptyMessage);
            session.StartOnlineImport(Id);
            Assert.Contains("Downloading", session.Status);
            session.UseChinese = true;
            Assert.Contains("正在下载", session.Status);
            Consume(session);
            Assert.Contains("当前规划", session.Status);
            var scene = session.Scene;
            string selected = session.Selected;
            session.UseChinese = false;
            Assert.Contains("Current plan", session.Status);
            Assert.Equal("分享标题 [This map]", Assert.Single(session.VisibleEntries).DisplayLabel);
            session.UseChinese = true;
            Assert.Equal("分享标题 [本图]", Assert.Single(session.VisibleEntries).DisplayLabel);
            Assert.Same(scene, session.Scene);
            Assert.Equal(selected, session.Selected);
        }

        private PlanSession CreateSession(OnlineGalleryClient client)
        {
            return new PlanSession(storage, Target, client);
        }

        private static void Consume(PlanSession session)
        {
            Assert.True(SpinWait.SpinUntil(session.Update, WaitMs), session.Status);
            Assert.False(session.OnlineBusy);
            Assert.False(session.Update());
        }
    }
}
