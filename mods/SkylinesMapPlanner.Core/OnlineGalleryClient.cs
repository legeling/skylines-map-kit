using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text.RegularExpressions;
using Obj = System.Collections.Generic.Dictionary<string, object>;

namespace SkylinesMapPlanner.Core
{
    /// <summary>官网列表只含作品摘要，玩家点选后才下载完整规划。</summary>
    public sealed class OnlinePlanSummary
    {
        public string Id;
        public string Title;
        public string Author;

        /// <summary>只翻译缺失作者的占位文案，保留作者本人填写的名字。</summary>
        public string AuthorLabel(bool useChinese)
        {
            if (string.IsNullOrEmpty(Author))
            {
                return new PlannerText("匿名", "Anonymous").Get(useChinese);
            }
            return Author;
        }
        public string Game;
        public string MapName;
        public string OfficialMapId;
        public string PresetId;
        public string Summary;
        public int Roads;
        public int Zones;
        public int Transit;
    }

    /// <summary>保留原始地图查询，避免将回退列表误认为适配当前地图的作品。</summary>
    public sealed class OnlineSearchResult
    {
        public OnlinePlanSummary[] Items;
        public bool MatchedCurrentMap;
        public string QueryMap;
    }

    /// <summary>携带已验证的方案，主线程可以直接应用而不必重新读取文件。</summary>
    public sealed class OnlineDownloadResult
    {
        public string RelativePath;
        public PlanEnvelope Document;
    }

    /// <summary>只访问内置官网，所有网络和 JSON 处理均由会话的工作线程调用。</summary>
    public sealed class OnlineGalleryClient
    {
        public const string SiteOrigin = "https://skylines.lingxiaotian.com";
        public const int MaxResponseBytes = 4 * 1024 * 1024;
        private const string Shares = SiteOrigin + "/api/shares";
        private const string IdPattern = @"\A[a-z0-9-]{4,32}\z";
        private const string CurlName = "curl.exe";
        private const int TimeoutSeconds = 15;
        private const int TimeoutMs = TimeoutSeconds * 1000;
        private const int BufferBytes = 8192;
        private const int Success = 0;
        private const SecurityProtocolType Tls12 = (SecurityProtocolType)3072;
        private readonly Func<string, byte[]> transport;

        /// <summary>允许测试注入响应字节，保留正式请求的地址构造、大小限制与协议校验。</summary>
        public OnlineGalleryClient(Func<string, byte[]> transport = null)
        {
            this.transport = transport ?? Request;
        }

        /// <summary>有地图名时先按关键词搜索，仅在结果为空时获取同代际的最新公开作品。</summary>
        /// <exception cref="ArgumentException">游戏代际无效。</exception>
        /// <exception cref="FormatException">摘要不符合官网协议。</exception>
        /// <exception cref="IOException">传输失败或响应超限。</exception>
        /// <exception cref="WebException">系统网络请求失败。</exception>
        public OnlineSearchResult SearchForMap(string game, string mapName)
        {
            if (game != "cs1" && game != "cs2")
            {
                throw new ArgumentException("未知游戏版本");
            }
            string url = Shares + "?game=" + game;
            var result = new OnlineSearchResult { QueryMap = (mapName ?? "").Trim() };
            if (result.QueryMap.Length != 0)
            {
                result.Items = List(url + "&q=" + Uri.EscapeDataString(result.QueryMap), game);
                if (result.Items.Length != 0)
                {
                    result.MatchedCurrentMap = true;
                    return result;
                }
            }
            result.Items = List(url, game);
            return result;
        }

        /// <summary>完整验证详情和作品标识后才写入当前地图目录，忽略网络正文指定的目录。</summary>
        /// <exception cref="ArgumentException">作品或目标地图标识不合法。</exception>
        /// <exception cref="FormatException">详情格式或标识不匹配。</exception>
        /// <exception cref="IOException">下载超限或收件箱不可写。</exception>
        /// <exception cref="WebException">系统网络请求失败。</exception>
        public OnlineDownloadResult DownloadToInbox(string id, PlanStorage storage, string targetMapId)
        {
            return DownloadToInbox(
                id,
                storage,
                targetMapId,
                null);
        }

        /// <summary>切档时允许正在运行的请求结束，但不让过期响应继续进入旧存档收件箱。</summary>
        /// <exception cref="FormatException">详情与请求的作品或游戏代际不符。</exception>
        internal OnlineDownloadResult DownloadToInbox(
            string id,
            PlanStorage storage,
            string targetMapId,
            Func<bool> disposed)
        {
            RequireId(id);
            PlanStorage.RequireMap(targetMapId);
            string json = Get(Shares + "/" + id);
            PlanEnvelope doc = PlanParser.Parse(json);
            if (doc.Id != id || storage.Game != doc.Plan.GameVersion)
            {
                throw new FormatException("在线规划标识或游戏版本不符");
            }
            if (disposed != null && disposed())
            {
                return null;
            }
            return new OnlineDownloadResult
            {
                Document = doc,
                RelativePath = storage.SaveOnlinePlan(
                    targetMapId,
                    id,
                    doc.Title,
                    json)
            };
        }

        internal static void RequireId(string id)
        {
            if (id == null || !Regex.IsMatch(id, IdPattern))
            {
                throw new ArgumentException("无效的在线规划标识");
            }
        }

        /// <summary>只信任官网协议中的摘要字段，不把其他代际的结果放入选择器。</summary>
        /// <exception cref="FormatException">缺少列表、必要字段或计数非法。</exception>
        private OnlinePlanSummary[] List(string url, string game)
        {
            var root = MiniJson.Parse(Get(url)) as Obj;
            if (root == null || !root.TryGetValue("items", out object value) || !(value is List<object> items))
            {
                throw new FormatException("官网未返回规划列表");
            }
            var plans = new List<OnlinePlanSummary>();
            foreach (object item in items)
            {
                var data = item as Obj;
                if (data == null || Text(data, "game") != game)
                {
                    throw new FormatException("在线列表游戏版本不符");
                }
                string id = Text(data, "id");
                RequireId(id);
                string title = Text(data, "title");
                if (string.IsNullOrEmpty(title))
                {
                    throw new FormatException("在线规划缺少标题");
                }
                plans.Add(new OnlinePlanSummary
                {
                    Id = id,
                    Game = game,
                    Title = title,
                    Author = Text(data, "author"),
                    MapName = Text(data, "mapName"),
                    OfficialMapId = Text(data, "officialMapId"),
                    PresetId = Text(data, "presetId"),
                    Summary = Text(data, "summary"),
                    Roads = Count(data, "roads"),
                    Zones = Count(data, "zones"),
                    Transit = Count(data, "transit")
                });
            }
            return plans.ToArray();
        }

        private static string Text(Obj data, string key)
        {
            data.TryGetValue(key, out object value);
            return value as string;
        }

        private static int Count(Obj data, string key)
        {
            if (!data.TryGetValue(key, out object value))
            {
                return 0;
            }
            if (!(value is double n) || n < 0 || n > int.MaxValue || n != Math.Truncate(n))
            {
                throw new FormatException("在线规划计数无效");
            }
            return (int)n;
        }

        private string Get(string url)
        {
            byte[] bytes = transport(url);
            if (bytes == null || bytes.Length > MaxResponseBytes)
            {
                throw new IOException("官网响应为空或超过 4 MiB");
            }
            return PlanStorage.Decode(bytes);
        }

        /// <summary>优先使用 Windows 系统目录中的 curl，避开初代 Mono 的旧证书和 TLS 实现。</summary>
        /// <exception cref="WebException">请求超时或服务器拒绝访问。</exception>
        /// <exception cref="IOException">响应超限或系统传输失败。</exception>
        private static byte[] Request(string url)
        {
            if (Environment.OSVersion.Platform == PlatformID.Win32NT)
            {
                string system = Environment.SystemDirectory;
                if (!string.IsNullOrEmpty(system) && Path.IsPathRooted(system) && File.Exists(Path.Combine(system, CurlName)))
                {
                    return RunCurl(Path.Combine(system, CurlName), url);
                }
            }

            // 老框架只能全局启用 TLS。保留已有协议，不修改任何证书校验回调。
            ServicePointManager.SecurityProtocol |= Tls12;
            var request = (HttpWebRequest)WebRequest.Create(url);
            request.Timeout = TimeoutMs;
            request.ReadWriteTimeout = TimeoutMs;
            using (var response = request.GetResponse())
            using (Stream stream = response.GetResponseStream())
            {
                return ReadLimited(stream);
            }
        }

        /// <summary>不经 shell、不读取用户 curl 配置。地址仅含内置域名和转义后的查询或受限标识。</summary>
        /// <exception cref="IOException">进程失败或标准输出超过上限。</exception>
        private static byte[] RunCurl(string executable, string url)
        {
            var start = new ProcessStartInfo
            {
                FileName = executable,
                Arguments = "-q -sSL --fail --proto =https --max-time " + TimeoutSeconds.ToString(CultureInfo.InvariantCulture)
                    + " --max-filesize " + MaxResponseBytes.ToString(CultureInfo.InvariantCulture) + " -- \"" + url + "\"",
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true
            };
            using (var process = Process.Start(start))
            {
                try
                {
                    byte[] bytes = ReadLimited(process.StandardOutput.BaseStream);
                    if (!process.WaitForExit(TimeoutMs) || process.ExitCode != Success)
                    {
                        throw new IOException("无法从在线广场下载，请检查网络后重试");
                    }
                    return bytes;
                }
                finally
                {
                    if (!process.HasExited)
                    {
                        process.Kill();
                    }
                }
            }
        }

        /// <summary>即使没有 Content-Length 或旧版 curl 不检查分块响应，也在缓冲前检查实际字节数。</summary>
        /// <exception cref="IOException">网络异常或响应超出上限。</exception>
        private static byte[] ReadLimited(Stream stream)
        {
            using (var data = new MemoryStream())
            {
                byte[] buffer = new byte[BufferBytes];
                int read;
                while ((read = stream.Read(buffer, 0, buffer.Length)) != 0)
                {
                    if (data.Length + read > MaxResponseBytes)
                    {
                        throw new IOException("官网响应超过 4 MiB");
                    }
                    data.Write(buffer, 0, read);
                }
                return data.ToArray();
            }
        }
    }
}
