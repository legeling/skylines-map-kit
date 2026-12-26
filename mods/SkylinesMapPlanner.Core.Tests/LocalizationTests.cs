using System;
using System.IO;
using Xunit;

namespace SkylinesMapPlanner.Core.Tests
{
    /// <summary>确保语言选择只改变玩家可见文案，不改变地图、路径、规划身份和测绘数据。</summary>
    public sealed class LocalizationTests
    {
        private const string Map = "Two Rivers";
        private const string Folder = @"D:\Maps and Plans";
        private const string LanguageRule =
            "- Output language: Write all plan titles, summaries, district/road/landmark names, map labels, and reports in English (unless I specify another language).";
        private const float Center = CoordinateFrame.UnitsPerMap / 2f;
        private const float Offset = 100f;
        private static readonly WorldXZ Cursor = new WorldXZ(0, 0);

        /// <summary>简体和繁体区域共用中文，其余区域及未初始化语言使用英文。</summary>
        [Theory]
        [InlineData("zh-HANS", true)]
        [InlineData("ZH-hant", true)]
        [InlineData("zh", true)]
        [InlineData("ja-JP", false)]
        [InlineData("en-US", false)]
        [InlineData("de-DE", false)]
        [InlineData(null, false)]
        public void LocaleFallback(string locale, bool expected)
        {
            Assert.Equal(expected, PlannerText.IsChinese(locale));
        }

        /// <summary>两个旧入口保持中文，英文包含相同的自检、测绘契约和交付命令。</summary>
        [Theory]
        [InlineData("cs1", "17.28", "17280")]
        [InlineData("cs2", "14.336", "14336")]
        public void ThreeStepPrompt(string game, string km, string metres)
        {
            string id = MapSurveyExport.MapId(game, Map);
            string folder = Folder + "\\" + game + "\\" + id;
            string path = folder + "\\" + PlanStorage.ProjectFile;
            string zh = MapSurveyExport.BuildPrompt(
                game,
                Map,
                id,
                path,
                folder,
                true);
            Assert.Equal(zh, MapSurveyExport.BuildAgentPrompt(
                game,
                Map,
                id,
                path,
                folder));
            Assert.Equal(zh, MapSurveyExport.BuildPrompt(
                game,
                Map,
                id,
                path,
                folder));
            Assert.Contains("第 1 步", zh);
            Assert.Contains("第 2 步", zh);
            Assert.Contains("第 3 步", zh);
            Assert.Contains("输出语言：所有规划标题、分区/道路/设施名称、展板标注与方案说明默认使用简体中文（除非我另行指定）", zh);
            string en = MapSurveyExport.BuildPrompt(
                game,
                Map,
                id,
                path,
                folder,
                false);
            Assert.Contains(LanguageRule, en);
            Assert.Contains("Step 1", en);
            Assert.Contains("Step 2", en);
            Assert.Contains("Step 3", en);
            Assert.Contains("必须渲染并在最终回复中直接展示两张高清预览图", zh);
            Assert.Contains("display both high-resolution previews directly in your final reply", en);
            foreach (string prompt in new[] { zh, en })
            {
                Assert.Contains("smp render planned.json --mode showcase --sheet masterplan --out masterplan-overview.png", prompt);
                Assert.Contains("smp render-review planned.json --view crop --region", prompt);
                Assert.Contains("--out starter-detail.png", prompt);
            }
            Assert.Contains("skills/" + game + "-map-planner/SKILL.md", en);
            Assert.Contains("install.ps1 | iex", en);
            Assert.Contains("install.sh | sh", en);
            Assert.Contains(Map, en);
            Assert.Contains("\n" + path + "\n", en);
            Assert.Contains("\n" + folder + "\n", en);
            Assert.Contains(metres + " m", en);
            Assert.Contains("\"mapSizeKm\":" + km, en);
            Assert.Contains("\"officialMapId\":\"" + id + "\"", en);
            Assert.Contains("smp analyze-map map.project.json", en);
            Assert.Contains("smp validate planned.json", en);
            Assert.Contains("smp audit-plan planned.json --mode masterplan", en);
            Assert.Contains("smp send-to-game planned.json --dir .. --map-id " + id, en);
            Assert.DoesNotMatch(@"[\u4e00-\u9fff]", en);
        }

        /// <summary>三种高程使用同一路径命中，反复切换语言不重新构造提示。</summary>
        [Theory]
        [InlineData("elevated", "高架（上层）", "Elevated")]
        [InlineData("ground", "地面", "Ground")]
        [InlineData("tunnel", "地下（下层）", "Tunnel")]
        public void RoadInBothLanguages(string grade, string chinese, string english)
        {
            var plan = PlanParser.Parse(PlanTests.Raw).Plan;
            var road = new RoadFeature
            {
                Tier = "highway",
                Grade = grade,
                Name = "North Ring",
                Points = new[]
                {
                    new Point2D(Center - Offset, Center),
                    new Point2D(Center + Offset, Center)
                }
            };
            plan.Roads = new[] { road };
            var layers = new LayerVisibility();
            layers.ApplyPreset(LayerPreset.HighwaysOnly);
            var inspector = OverlayGeometry.Build(plan, layers).Inspector;
            string zh = "高速 · " + chinese + " · 双向 6 车道 36m：North Ring";
            string en = "Highway (" + english + ") · two-way, 6 lanes, 36 m: North Ring";
            Assert.Equal(zh, inspector.DescribeAt(Cursor));
            Assert.Equal(en, inspector.DescribeAt(Cursor, false));
            Assert.Equal(zh, inspector.DescribeAt(Cursor, true));
            Assert.Same(inspector.DescribeAt(Cursor, false), inspector.DescribeAt(Cursor, false));
            Assert.Equal(en, PlanInspector.DescribeAt(
                plan,
                layers,
                Cursor,
                false));
        }

        /// <summary>保留用户专名，翻译立交、设施、批注、地铁站和分区类型。</summary>
        [Fact]
        public void FeatureNamesAndFiltering()
        {
            var plan = PlanParser.Parse(PlanTests.Raw).Plan;
            var layers = new LayerVisibility();
            var point = new Point2D(Center, Center);
            plan.Interchanges[0].Position = point;
            plan.Landmarks[0].Position = point;
            plan.Landmarks[0].Kind = "hospital";
            plan.Notes[0].Position = point;
            plan.Transit[0].Stops[0] = point;
            plan.Zones[0].Category = "residential_low";
            plan.Zones[0].Polygon = new[]
            {
                new Point2D(Center - Offset, Center - Offset),
                new Point2D(Center + Offset, Center - Offset),
                new Point2D(Center + Offset, Center + Offset),
                new Point2D(Center - Offset, Center + Offset)
            };
            string Hit() => PlanInspector.DescribeAt(
                plan,
                layers,
                Cursor,
                false);
            Assert.Equal("Four-Level Stack Interchange: 立交", Hit());
            layers.Highways = false;
            plan.Notes = new NotePin[0];
            Assert.Equal("Hospital: 桥", Hit());
            plan.Landmarks = new LandmarkFeature[0];
            plan.Notes = new[] { new NotePin { Title = "开工", Position = point } };
            Assert.Equal("Note: 开工", Hit());
            layers.Notes = false;
            Assert.Equal("Metro (Tunnel): 地铁 (stop)", Hit());
            layers.Transit = false;
            layers.Arterials = false;
            Assert.Equal("Low-Density Residential Zone: 学校", Hit());
            layers.Visible = false;
            Assert.Empty(Hit());
        }

        /// <summary>剪贴板失败不影响导出结果，两个语言版本都要保留路径。</summary>
        [Theory]
        [InlineData(MapExportOutcome.Created, "Map exported")]
        [InlineData(MapExportOutcome.Updated, "Updated the export")]
        [InlineData(MapExportOutcome.Unchanged, "Map unchanged")]
        public void ExportFeedback(MapExportOutcome outcome, string expected)
        {
            var saved = new MapExportSaveResult { Outcome = outcome, Path = Folder };
            Assert.Contains(saved.Message, saved.ClipboardResult(true).Get(true));
            Assert.Contains(expected, saved.ClipboardResult(true).Get(false));
            Assert.Contains("Prompt copied", saved.ClipboardResult(true).Get(false));
            Assert.Contains("Copy failed", saved.ClipboardResult(false).Get(false));
            Assert.EndsWith(Folder, saved.ClipboardResult(false).Get(false));
            Assert.DoesNotMatch(@"[\u4e00-\u9fff]", PlannerText.Error(new IOException("网络暂不可用")).Get(false));
        }

        /// <summary>版本号来自单一真源且重复安装警告同时提供中英文。</summary>
        [Fact]
        public void VersionAndDuplicateInstallWarning()
        {
            Assert.Matches(@"^\d+\.\d+\.\d+$", PlannerText.ModVersion());
            Assert.Equal("1.0.6", PlannerText.ModVersion());
            PlannerText warning = PlannerText.DuplicateInstallWarning(2);
            Assert.Contains("2", warning.Get(true));
            Assert.Contains("重复", warning.Get(true));
            Assert.Contains("2 copies", warning.Get(false));
            Assert.DoesNotMatch(@"[\u4e00-\u9fff]", warning.Get(false));
        }
    }
}
