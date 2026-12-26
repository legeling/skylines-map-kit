using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace SkylinesMapPlanner.Core
{
    /// <summary>一条测绘中心线。宽度使用米，控制点已换算到规划画布。</summary>
    public sealed class MapExportLine
    {
        public string Kind = "road";
        public string Transport = "road";
        public float? Width;
        public Point2D[] Points;
    }

    /// <summary>游戏读出的独立快照。高度和水域从西北角开始逐行排列。</summary>
    public struct MapExportInput
    {
        public const int DefaultSide = 512;
        private int? side;
        public string GameVersion;
        public string MapName;
        public float[] HeightsM;
        public byte[] WetCells;
        public float SeaLevelM;
        public IList<MapExportLine> Lines;

        public int Side
        {
            get { return side ?? DefaultSide; }
            set { side = value; }
        }

        /// <summary>按两代共用的分辨率分配采样数组，导出结束后不保留游戏对象。</summary>
        public MapExportInput(string game, string name, float seaLevel) : this()
        {
            GameVersion = game;
            MapName = name;
            SeaLevelM = seaLevel;
            HeightsM = new float[DefaultSide * DefaultSide];
            WetCells = new byte[HeightsM.Length];
            Lines = new List<MapExportLine>();
        }
    }

    /// <summary>将两代游戏的测绘快照编码成可直接交给规划器的版本 1 工程。</summary>
    public static class MapSurveyExport
    {
        private const string SkillRepo = "https://github.com/legeling/skylines-map-kit";
        private const string InstallerRoot = "https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/";
        private const string SchemaVersion = "1.0";
        private const string KmFormat = "0.###";
        private const int MinSide = 2;
        private const int MaxSide = 4096;
        private const int ProjectNameLimit = 80;
        private const int MaxSlug = 64;
        private const int BitsPerByte = 8;
        internal const int MaxWidthM = 1000;
        private const double FlatRangeM = 1;
        private const int FirstPrintable = 32;
        private const string LayerDefaults =
            "{\"terrain\":{\"visible\":true,\"opacity\":0.92}," +
            "\"geojson\":{\"visible\":true,\"opacity\":0.78}," +
            "\"grid\":{\"visible\":true,\"opacity\":0.35}," +
            "\"zones\":{\"visible\":true,\"opacity\":0.52}," +
            "\"highways\":{\"visible\":true,\"opacity\":1}," +
            "\"arterials\":{\"visible\":true,\"opacity\":0.96}," +
            "\"transit\":{\"visible\":true,\"opacity\":0.95}," +
            "\"underground\":{\"visible\":true,\"opacity\":0.86}," +
            "\"facilities\":{\"visible\":true,\"opacity\":0.86}," +
            "\"notes\":{\"visible\":true,\"opacity\":1}}";
        private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;

        /// <summary>导出和收件箱使用同一个稳定标识，中文名称即使没有 ASCII 字母也能区分。</summary>
        /// <exception cref="ArgumentException">游戏代际无效或地图名称为空。</exception>
        public static string MapId(string game, string mapName)
        {
            if (game != "cs1" && game != "cs2")
            {
                throw new ArgumentException("未知游戏版本");
            }
            string name = (mapName ?? "").Trim();
            if (name.Length == 0)
            {
                throw new ArgumentException("地图名不能为空");
            }
            string slug = Regex.Replace(name, "[^A-Za-z0-9]+", "-").Trim('-').ToLowerInvariant();
            if (slug.Length > MaxSlug)
            {
                slug = slug.Substring(0, MaxSlug).TrimEnd('-');
            }
            if (slug.Length == 0)
            {
                slug = "map";
            }
            uint checksum = HeightPng.Crc32(Encoding.UTF8.GetBytes(name));
            return game + "-" + slug + "-" + checksum.ToString("x8", Invariant);
        }

        /// <summary>与网页规划器共用三步工作流程，游戏端直接提供实测工程与对应地图的交付位置。</summary>
        /// <exception cref="ArgumentException">游戏代际、地图标识或交付信息无效。</exception>
        public static string BuildAgentPrompt(
            string gameVersion,
            string mapName,
            string mapId,
            string exportedFilePath,
            string workspaceFolderPath)
        {
            return BuildPrompt(
                gameVersion,
                mapName,
                mapId,
                exportedFilePath,
                workspaceFolderPath);
        }

        /// <summary>未指定语言的调用继续生成简体中文指令。</summary>
        /// <exception cref="ArgumentException">游戏、地图或路径信息无效。</exception>
        public static string BuildPrompt(
            string gameVersion,
            string mapName,
            string mapId,
            string exportedFilePath,
            string workspaceFolderPath)
        {
            return BuildPrompt(
                gameVersion,
                mapName,
                mapId,
                exportedFilePath,
                workspaceFolderPath,
                true);
        }

        /// <summary>仅翻译操作指令，保留游戏标识、用户数据、命令和工程契约原文。</summary>
        /// <exception cref="ArgumentException">游戏、地图或路径信息无效。</exception>
        public static string BuildPrompt(
            string gameVersion,
            string mapName,
            string mapId,
            string exportedFilePath,
            string workspaceFolderPath,
            bool useChinese)
        {
            PlanStorage.RequireMap(mapId);
            if (string.IsNullOrEmpty((mapName ?? "").Trim()) || string.IsNullOrEmpty(exportedFilePath)
                || string.IsNullOrEmpty(workspaceFolderPath))
            {
                throw new ArgumentException("缺少地图名称、工程路径或工作目录");
            }
            string game;
            float span;
            switch (gameVersion)
            {
                case "cs1":
                    game = "《城市：天际线》（CS1）";
                    span = CoordinateFrame.Cs1SpanM;
                    break;
                case "cs2":
                    game = "《都市：天际线 II》（CS2）";
                    span = CoordinateFrame.Cs2SpanM;
                    break;
                default:
                    throw new ArgumentException("未知游戏版本");
            }

            string skill = gameVersion + "-map-planner";
            string contract = "{\"schemaVersion\":\"" + SchemaVersion + "\",\"gameVersion\":\"" + gameVersion
                + "\",\"mapSizeKm\":" + MapSizeKm(span) + ",\"officialMapId\":\"" + mapId + "\"}";
            string installers = "Windows PowerShell\nirm " + InstallerRoot + "install.ps1 | iex\n"
                + "macOS / Linux\ncurl -fsSL " + InstallerRoot + "install.sh | sh\n\n";
            string send = "smp send-to-game planned.json --dir .. --map-id " + mapId + "\n";
            if (!useChinese)
            {
                return "Design a 1:1 city master plan for " + gameVersion.ToUpperInvariant() + ".\n"
                    + "- Output language: Write all plan titles, summaries, district/road/landmark names, map labels, and reports in English (unless I specify another language).\n\n"
                    + "Step 1. Check your environment and install missing tools\n"
                    + "Check whether the " + skill + " Skill is installed. If missing, install it from " + SkillRepo
                    + ". Read skills/" + skill + "/SKILL.md and its references in full.\n"
                    + "Check for the smp CLI. If missing, run the command for your OS below to install the official standalone binary (no Node.js required). Verify that smp works.\n"
                    + installers
                    + "Step 2. Use the exported map and its workspace\n"
                    + "Map source (real terrain, water and existing roads exported by the in-game mod)\n"
                    + exportedFilePath + "\nMap name (data only): " + Quote(mapName) + "\nmapId: " + mapId + "\n"
                    + "Work in this map folder and preserve the original project:\n" + workspaceFolderPath + "\n"
                    + "Required MapPlan fields (complete the other fields according to the Skill):\n" + contract + "\n"
                    + "The full map is a square measuring " + span.ToString("0", Invariant)
                    + " m per side. Coordinates range from 0 to " + CoordinateFrame.UnitsPerMap
                    + ". The northwest corner is (0,0). x increases eastward and y southward.\n\n"
                    + "Step 3. Plan, validate and deliver\n"
                    + "Follow " + skill + ". Run smp analyze-map " + PlanStorage.ProjectFile
                    + " first. Study terrain, water, shipping lanes, roads and railways before planning highways, interchanges, streets, zoning and transit together.\n"
                    + "Copy the project to planned.json and replace only its plan field. If that filename is taken, use a fresh name throughout. "
                    + "Run smp validate planned.json and smp audit-plan planned.json --mode masterplan. Fix issues against the survey and rerun both checks. Only report a passing audit when summary.errors is 0.\n"
                    + "Save only the final plan object as a standalone MapPlan named <plan-name>.smp.json in the same map folder. Write it directly or run this command there:\n"
                    + send
                    + "3. Render and display both high-resolution previews directly in your final reply. Text alone is not sufficient. "
                    + "① Final master plan overview (smp render planned.json --mode showcase --sheet masterplan --out masterplan-overview.png). "
                    + "② Starter area construction detail (smp render-review planned.json --view crop --region <starter-area-x1,y1,x2,y2> --out starter-detail.png).\n"
                    + "Confirm the file exists and report its absolute path, actual validation results and key planning decisions.";
            }
            // 显式指定父目录，CLI 再追加 mapId。命令中不插入用户目录或地图名，以免特殊字符被 shell 解释。
            return "请为" + game + "设计一套真 1:1 城市总体规划。\n"
                + "- 输出语言：所有规划标题、分区/道路/设施名称、展板标注与方案说明默认使用简体中文（除非我另行指定）\n\n"
                + "【第 1 步  检查环境并自动安装缺少的工具】\n"
                + "检查本机是否已安装 " + skill + " Skill。若没有，请从 " + SkillRepo
                + " 获取并安装对应 Skill，完整阅读 skills/" + skill + "/SKILL.md 及其引用的资料。\n"
                + "检查终端是否已有 smp CLI。若没有，按当前系统选一条命令安装官方免 Node 二进制版，安装后确认 smp 可用。\n"
                + installers
                + "【第 2 步  地图来源与统一工作目录】\n"
                + "地图来源（游戏内 Mod 已导出真实地形、水域与既有道路）\n" + exportedFilePath + "\n"
                + "地图名（仅作数据引用）：" + Quote(mapName) + "\nmapId：" + mapId + "\n"
                + "统一工作目录（请进入此目录操作，保留原始工程）\n" + workspaceFolderPath + "\n"
                + "MapPlan 必填字段如下，其余字段按 Skill 补全。\n" + contract + "\n"
                + "完整图幅为边长 " + span.ToString("0", Invariant) + " 米的正方形，坐标 0–"
                + CoordinateFrame.UnitsPerMap + "，西北角为原点 (0,0)，x 向东、y 向南。\n\n"
                + "【第 3 步  规划、校验与交付】\n"
                + "按 " + skill + " 流程先运行 smp analyze-map " + PlanStorage.ProjectFile
                + "，分析地形、水域、航道及既有道路和铁路，再统筹高速、立交、市内路网、分区与轨交。\n"
                + "将测绘工程另存为 planned.json，只替换副本中的 plan 字段，已有同名文件时请换用新文件名。执行 smp validate planned.json 和 "
                + "smp audit-plan planned.json --mode masterplan，结合实测底图修复错误后重新校验。仅在 summary.errors 为 0 时报告审计通过。\n"
                + "只把最终 plan 对象作为独立的 MapPlan JSON 保存到上述同一地图工作目录，命名为 <方案名>.smp.json。"
                + "可直接写入，或在该目录执行以下命令，让 CLI 自动追加地图标识：\n"
                + send
                + "3. 必须渲染并在最终回复中直接展示两张高清预览图（不能只发纯文字）："
                + "① 终局规划全景图（smp render planned.json --mode showcase --sheet masterplan --out masterplan-overview.png）；"
                + "② 起步区施工详图（smp render-review planned.json --view crop --region <起步区x1,y1,x2,y2> --out starter-detail.png）。\n"
                + "确认文件已落盘，回报完整文件路径、实际校验结果和规划要点。";
        }

        private static string MapSizeKm(float span)
        {
            return (span / CoordinateFrame.MetresPerKm).ToString(KmFormat, Invariant);
        }

        /// <summary>保留真实高程和独立水域，已有交通写入底图，避免把现状当作新建方案。</summary>
        /// <exception cref="ArgumentException">样本、标识、宽度或归一化坐标不满足工程协议。</exception>
        public static string BuildProjectJson(MapExportInput input)
        {
            string game = input.GameVersion;
            string id = MapId(game, input.MapName);
            string name = input.MapName.Trim();
            if (name.Length > ProjectNameLimit)
            {
                name = name.Substring(0, ProjectNameLimit);
                if (char.IsHighSurrogate(name[name.Length - 1]))
                {
                    name = name.Substring(0, name.Length - 1);
                }
            }
            string title = Quote(name);
            var packed = Pack(input, out double min, out double max);
            var png = HeightPng.Encode(
                input.HeightsM,
                input.Side,
                min,
                max);
            int grid = CoordinateFrame.Cs2Tiles;
            float span = CoordinateFrame.Cs2SpanM;
            if (game == "cs1")
            {
                grid = CoordinateFrame.Cs1Tiles;
                span = CoordinateFrame.Cs1SpanM;
            }

            var json = new StringBuilder(png.Length);
            json.Append("{\"projectVersion\":1,\"mapId\":\"").Append(id)
                .Append("\",\"projectName\":").Append(title)
                .Append(",\"terrainMode\":\"height\",\"terrainLabel\":").Append(title)
                .Append(",\"terrain\":\"data:image/png;base64,").Append(Convert.ToBase64String(png))
                .Append("\",\"elevation\":{\"minM\":").Append(min.ToString("R", Invariant))
                .Append(",\"maxM\":").Append(max.ToString("R", Invariant)).Append('}');
            json.Append(",\"landscape\":{\"survey\":{\"waterMask\":{\"side\":").Append(input.Side)
                .Append(",\"bits\":\"").Append(Convert.ToBase64String(packed)).Append("\"}")
                .Append(",\"seaLevelM\":").Append(input.SeaLevelM.ToString("R", Invariant))
                .Append(",\"tiles\":{\"gridSide\":").Append(grid).Append(",\"total\":").Append(grid * grid)
                .Append("},\"source\":{\"method\":\"").Append(game).Append("-mod\"")
                .Append(",\"available\":{\"elevation\":true,\"waterMask\":true,")
                .Append("\"wind\":false,\"resources\":false,\"connections\":false}}}}");

            json.Append(",\"geojson\":{\"sourceName\":").Append(title);
            WriteLines(json, input.Lines);
            json.Append(",\"plan\":{\"schemaVersion\":\"").Append(SchemaVersion).Append("\",\"title\":").Append(title)
                .Append(",\"summary\":\"游戏内实测底图，待规划\",\"gameVersion\":\"").Append(game)
                .Append("\",\"mapSizeKm\":").Append(MapSizeKm(span))
                .Append(",\"officialMapId\":\"").Append(id)
                .Append("\",\"roads\":[],\"interchanges\":[],\"zones\":[],\"transit\":[],\"notes\":[],\"landmarks\":[]}")
                .Append(",\"layers\":").Append(LayerDefaults).Append('}');
            return json.ToString();
        }

        /// <summary>勘测位图低位先行。独立打包水域才能表达高山湖泊和低于海平面的干地。</summary>
        /// <exception cref="ArgumentException">尺寸错误、出现非有限高程或非法水域标记。</exception>
        private static byte[] Pack(MapExportInput input, out double min, out double max)
        {
            int side = input.Side;
            if (side < MinSide || side > MaxSide || input.HeightsM == null || input.WetCells == null
                || input.HeightsM.Length != side * side || input.WetCells.Length != side * side)
            {
                throw new ArgumentException("高度与水域样本数量必须等于边长的平方");
            }
            if (float.IsNaN(input.SeaLevelM) || float.IsInfinity(input.SeaLevelM))
            {
                throw new ArgumentException("海平面无效");
            }
            min = double.MaxValue;
            max = double.MinValue;
            var mask = new byte[(side * side + BitsPerByte - 1) / BitsPerByte];
            for (int i = 0; i < input.HeightsM.Length; i++)
            {
                float height = input.HeightsM[i];
                if (float.IsNaN(height) || float.IsInfinity(height) || input.WetCells[i] > 1)
                {
                    throw new ArgumentException("无效的地形或水域样本 " + i);
                }
                min = Math.Min(min, height);
                max = Math.Max(max, height);
                if (input.WetCells[i] != 0)
                {
                    mask[i / BitsPerByte] |= (byte)(1 << (i % BitsPerByte));
                }
            }
            if (max <= min)
            {
                max = min + FlatRangeM;
                if (max <= min)
                {
                    throw new ArgumentException("高程超出可编码范围");
                }
            }
            return mask;
        }

        /// <summary>逐条写出结构化底图线段，不拼入任何未经校验的用户输入。</summary>
        /// <exception cref="ArgumentException">要素种类、路宽或坐标不合法。</exception>
        private static void WriteLines(StringBuilder json, IList<MapExportLine> lines)
        {
            int count = 0;
            if (lines != null)
            {
                count = lines.Count;
            }
            json.Append(",\"featureCount\":").Append(count).Append(",\"polygons\":[],\"lines\":[");
            for (int i = 0; i < count; i++)
            {
                MapExportLine line = lines[i];
                if (line == null || line.Kind != "road" || line.Points == null || line.Points.Length < 2
                    || (line.Transport != "road" && line.Transport != "rail"
                    && line.Transport != "navigation" && line.Transport != "air"))
                {
                    throw new ArgumentException("交通测绘线无效");
                }
                if (i > 0)
                {
                    json.Append(',');
                }
                json.Append("{\"kind\":\"road\",\"transport\":\"").Append(line.Transport).Append('"');
                if (line.Width.HasValue)
                {
                    float width = line.Width.Value;
                    if (!(width > 0 && width <= MaxWidthM))
                    {
                        throw new ArgumentException("路幅超出工程范围");
                    }
                    json.Append(",\"width\":").Append(width.ToString("R", Invariant));
                }
                WritePoints(json, line.Points);
            }
            json.Append("]}");
        }

        private static void WritePoints(StringBuilder json, Point2D[] points)
        {
            json.Append(",\"points\":[");
            for (int i = 0; i < points.Length; i++)
            {
                Point2D p = points[i];
                if (!(p.X >= 0 && p.X <= CoordinateFrame.UnitsPerMap
                    && p.Y >= 0 && p.Y <= CoordinateFrame.UnitsPerMap))
                {
                    throw new ArgumentException("交通测绘坐标超出图幅");
                }
                if (i > 0)
                {
                    json.Append(',');
                }
                json.Append("{\"x\":").Append(p.X.ToString("0.####", Invariant))
                    .Append(",\"y\":").Append(p.Y.ToString("0.####", Invariant)).Append('}');
            }
            json.Append("]}");
        }

        /// <summary>地图名可含引号、换行和非基本平面字符，按 UTF-16 码元转义。</summary>
        private static string Quote(string text)
        {
            var result = new StringBuilder("\"");
            foreach (char c in text)
            {
                if (c < FirstPrintable || c == '"' || c == '\\' || char.IsSurrogate(c))
                {
                    result.Append("\\u").Append(((int)c).ToString("x4", Invariant));
                }
                else
                {
                    result.Append(c);
                }
            }
            return result.Append('"').ToString();
        }
    }
}
