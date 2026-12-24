using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using SkylinesMapPlanner.Core;

namespace SkylinesMapPlanner.Installer
{
    /// <summary>表示从 GitHub Releases 解析出的最新正式版元数据与各组件下载地址。</summary>
    internal sealed class ReleaseInfo
    {
        public string TagName;
        public string VersionText;
        public Version ParsedVersion;
        public string HtmlUrl;
        public string Cs1ZipUrl;
        public string Cs2ZipUrl;
        public string InstallerExeUrl;
    }

    /// <summary>表示一次线上检查更新的结果（成功时携带 ReleaseInfo，失败时携带友好错误说明）。</summary>
    internal sealed class UpdateCheckResult
    {
        public bool Success;
        public ReleaseInfo Release;
        public string ErrorMessage;
    }

    /// <summary>
    /// GitHub Releases 在线检查更新与安装包拉取模块。
    /// 显式开启 TLS 1.2 并复用 MiniJson，零第三方依赖兼容所有 Windows 10/11。
    /// </summary>
    internal static class ReleaseUpdater
    {
        internal const string LatestReleaseApiUrl = "https://api.github.com/repos/legeling/skylines-map-kit/releases/latest";
        internal const string ReleasesPageUrl = "https://github.com/legeling/skylines-map-kit/releases";

        private const string PackagePrefix = ModInstallerCore.ModFolderName + "/";
        private const string DotPrefix = "./";
        private static readonly char[] InvalidNameChars = Path.GetInvalidFileNameChars();
        private const string Cs1AssetName = "SkylinesMapPlanner-CS1-Mod.zip";
        private const string Cs2AssetName = "SkylinesMapPlanner-CS2-Mod.zip";
        private const string InstallerAssetName = "SkylinesMapPlanner-Mod-Installer.exe";
        private const string UserAgentProduct = "SkylinesMapPlanner-Mod-Manager";
        private const int CheckTimeoutSeconds = 12;
        private const int DownloadTimeoutSeconds = 45;
        private const int MaxAssetBytes = 20 * 1024 * 1024;

        /// <summary>查询 GitHub 最新 Release 版本及 CS1/CS2 Mod 压缩包下载地址。</summary>
        internal static UpdateCheckResult CheckLatestRelease()
        {
            var result = new UpdateCheckResult();
            try
            {
                EnsureTls12();
                using (HttpClient client = CreateClient(CheckTimeoutSeconds))
                {
                    using (HttpResponseMessage response = client.GetAsync(LatestReleaseApiUrl).GetAwaiter().GetResult())
                    {
                        if (!response.IsSuccessStatusCode)
                        {
                            result.Success = false;
                            result.ErrorMessage = "无法连接更新服务（HTTP " + (int)response.StatusCode + "），仍可直接安装离线内置版。";
                            return result;
                        }

                        string json = response.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                        ReleaseInfo info = ParseReleaseJson(json);
                        if (info == null)
                        {
                            result.Success = false;
                            result.ErrorMessage = "更新响应格式异常，仍可直接安装离线内置版。";
                            return result;
                        }

                        result.Success = true;
                        result.Release = info;
                        return result;
                    }
                }
            }
            catch (Exception ex)
            {
                result.Success = false;
                result.ErrorMessage = "检查更新超时或网络不可用（" + ex.Message + "），仍可直接安装离线内置版。";
                return result;
            }
        }

        /// <summary>下载 Mod 包后先完整校验文件集，避免只更新 DLL 而留下旧的界面。</summary>
        /// <exception cref="InvalidDataException">下载包超限、缺少必需文件或包含非法路径。</exception>
        internal static Dictionary<string, byte[]> DownloadModFiles(string zipUrl, GameTarget target)
        {
            if (string.IsNullOrEmpty(zipUrl))
            {
                throw new InvalidOperationException("线上版本未包含对应的 Mod 下载地址。");
            }

            EnsureTls12();
            using (HttpClient client = CreateClient(DownloadTimeoutSeconds))
            {
                using (HttpResponseMessage response = client.GetAsync(zipUrl).GetAwaiter().GetResult())
                {
                    if (!response.IsSuccessStatusCode)
                    {
                        throw new IOException("下载最新 Mod 失败（HTTP " + (int)response.StatusCode + "）。");
                    }

                    byte[] zipBytes = response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult();
                    if (zipBytes.Length == 0 || zipBytes.Length > MaxAssetBytes)
                    {
                        throw new InvalidDataException("下载的 Mod 压缩包大小异常。");
                    }

                    return ExtractModFiles(zipBytes, target);
                }
            }
        }

        /// <summary>解析 GitHub Releases API 返回的 JSON，提取版本号和各平台资产下载直链。</summary>
        internal static ReleaseInfo ParseReleaseJson(string json)
        {
            object parsed = MiniJson.Parse(json);
            var root = parsed as Dictionary<string, object>;
            if (root == null)
            {
                return null;
            }

            string tag = ReadString(root, "tag_name");
            if (string.IsNullOrEmpty(tag))
            {
                return null;
            }

            var info = new ReleaseInfo();
            info.TagName = tag;
            info.VersionText = NormalizeVersionText(tag);
            info.ParsedVersion = TryParseVersion(tag);
            info.HtmlUrl = ReadString(root, "html_url");
            if (string.IsNullOrEmpty(info.HtmlUrl))
            {
                info.HtmlUrl = ReleasesPageUrl;
            }

            object rawAssets;
            if (root.TryGetValue("assets", out rawAssets))
            {
                var assets = rawAssets as List<object>;
                if (assets != null)
                {
                    for (int i = 0; i < assets.Count; i++)
                    {
                        var item = assets[i] as Dictionary<string, object>;
                        if (item == null)
                        {
                            continue;
                        }

                        string name = ReadString(item, "name");
                        string url = ReadString(item, "browser_download_url");
                        if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(url))
                        {
                            continue;
                        }

                        if (string.Equals(name, Cs1AssetName, StringComparison.OrdinalIgnoreCase))
                        {
                            info.Cs1ZipUrl = url;
                        }
                        else if (string.Equals(name, Cs2AssetName, StringComparison.OrdinalIgnoreCase))
                        {
                            info.Cs2ZipUrl = url;
                        }
                        else if (string.Equals(name, InstallerAssetName, StringComparison.OrdinalIgnoreCase))
                        {
                            info.InstallerExeUrl = url;
                        }
                    }
                }
            }

            return info;
        }

        /// <summary>比较两个版本号，返回正数表示 candidate 更新，0 表示相同，负数表示更旧。</summary>
        internal static int CompareVersions(string candidateText, string currentText)
        {
            Version candidate = TryParseVersion(candidateText);
            Version current = TryParseVersion(currentText);
            if (candidate == null && current == null)
            {
                return 0;
            }
            if (candidate == null)
            {
                return -1;
            }
            if (current == null)
            {
                return 1;
            }

            int major = candidate.Major.CompareTo(current.Major);
            if (major != 0)
            {
                return major;
            }

            int minor = candidate.Minor.CompareTo(current.Minor);
            if (minor != 0)
            {
                return minor;
            }

            int candBuild = candidate.Build;
            if (candBuild < 0)
            {
                candBuild = 0;
            }
            int currBuild = current.Build;
            if (currBuild < 0)
            {
                currBuild = 0;
            }

            return candBuild.CompareTo(currBuild);
        }

        /// <summary>将带 v 前缀或四段文件版本号整理为三段展示文本（如 1.0.0.0 -> 1.0.0）。</summary>
        internal static string NormalizeVersionText(string raw)
        {
            if (string.IsNullOrEmpty(raw))
            {
                return "";
            }

            Version parsed = TryParseVersion(raw);
            if (parsed == null)
            {
                return raw.Trim();
            }

            int build = parsed.Build;
            if (build < 0)
            {
                build = 0;
            }
            return parsed.Major + "." + parsed.Minor + "." + build;
        }

        /// <summary>宽容解析常见语义版本号（如 v1.0.0、1.0.0.0、1.2.3-beta）。</summary>
        internal static Version TryParseVersion(string raw)
        {
            if (string.IsNullOrEmpty(raw))
            {
                return null;
            }

            string cleaned = raw.Trim();
            if (cleaned.StartsWith("v", StringComparison.OrdinalIgnoreCase))
            {
                cleaned = cleaned.Substring(1);
            }

            int dash = cleaned.IndexOf('-');
            if (dash > 0)
            {
                cleaned = cleaned.Substring(0, dash);
            }

            int plus = cleaned.IndexOf('+');
            if (plus > 0)
            {
                cleaned = cleaned.Substring(0, plus);
            }

            Version result;
            if (Version.TryParse(cleaned, out result))
            {
                return result;
            }

            return null;
        }

        /// <summary>只接收发布目录内的文件，也支持三件文件直接位于压缩包根目录的版本。</summary>
        /// <exception cref="InvalidDataException">文件名越界、条目重复、大小异常或 UI 不完整。</exception>
        internal static Dictionary<string, byte[]> ExtractModFiles(byte[] zipBytes, GameTarget target)
        {
            var files = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
            long remaining = MaxAssetBytes;
            using (var input = new MemoryStream(zipBytes))
            using (var archive = new ZipArchive(input, ZipArchiveMode.Read))
            {
                string prefix = PackagePrefix;
                if (archive.GetEntry(ModInstallerCore.ModDllName) != null)
                {
                    prefix = "";
                }

                foreach (var entry in archive.Entries)
                {
                    string name = PackagePath(entry.FullName, prefix);
                    if (name.Length == 0 || (target == GameTarget.Cs1 && name != ModInstallerCore.ModDllName))
                    {
                        continue;
                    }
                    if (files.ContainsKey(name) || entry.Length > remaining)
                    {
                        throw new InvalidDataException("压缩包条目重复或解压后超限：" + name);
                    }
                    remaining -= entry.Length;
                    files.Add(name, ReadEntry(entry));
                }
            }

            ModInstallerCore.CheckPackage(target, files);
            return files;
        }

        /// <summary>在内存中按路径段验证，禁止相对跳转、盘符、NTFS 数据流及尾部别名。</summary>
        /// <exception cref="InvalidDataException">条目不是发布目录下的安全相对路径。</exception>
        private static string PackagePath(string path, string prefix)
        {
            string name = path.Replace('\\', '/');
            if (name.StartsWith(DotPrefix, StringComparison.Ordinal))
            {
                name = name.Substring(DotPrefix.Length);
            }
            if (name.EndsWith("/", StringComparison.Ordinal) || !name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                return "";
            }

            string relative = name.Substring(prefix.Length);
            foreach (string part in relative.Split('/'))
            {
                if (part.Length == 0 || part.TrimEnd(' ', '.') != part || part.IndexOfAny(InvalidNameChars) >= 0)
                {
                    throw new InvalidDataException("无效的 Mod 包路径：" + name);
                }
            }
            return relative.Replace('/', Path.DirectorySeparatorChar);
        }

        /// <summary>只读取已核算的长度，防止压缩目录中伪造的条目长度绕过解压上限。</summary>
        /// <exception cref="InvalidDataException">实际解压长度和目录记录不符。</exception>
        private static byte[] ReadEntry(ZipArchiveEntry entry)
        {
            using (var input = entry.Open())
            using (var reader = new BinaryReader(input))
            {
                byte[] bytes = reader.ReadBytes((int)entry.Length);
                if (bytes.Length != entry.Length || input.ReadByte() >= 0)
                {
                    throw new InvalidDataException("压缩包长度不符：" + entry.FullName);
                }
                return bytes;
            }
        }

        private static HttpClient CreateClient(int timeoutSeconds)
        {
            var client = new HttpClient();
            client.Timeout = TimeSpan.FromSeconds(timeoutSeconds);
            client.DefaultRequestHeaders.UserAgent.Add(
                new ProductInfoHeaderValue(UserAgentProduct, ModInstallerCore.Version)
            );
            client.DefaultRequestHeaders.Accept.Add(
                new MediaTypeWithQualityHeaderValue("application/vnd.github+json")
            );
            return client;
        }

        /// <summary>.NET Framework 4.7.2 在部分老系统配置下默认未启用 TLS 1.2，请求 GitHub 前显式补齐。</summary>
        private static void EnsureTls12()
        {
            ServicePointManager.SecurityProtocol = ServicePointManager.SecurityProtocol | SecurityProtocolType.Tls12;
        }

        private static string ReadString(Dictionary<string, object> dict, string key)
        {
            object val;
            if (dict.TryGetValue(key, out val))
            {
                var text = val as string;
                if (text != null)
                {
                    return text.Trim();
                }
            }
            return "";
        }
    }
}
