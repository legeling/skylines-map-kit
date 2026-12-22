using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;

namespace SkylinesMapPlanner.Core.Tests
{
    /// <summary>以同一幅完整规划对照工程、分享和裸 JSON 三种来源。</summary>
    public sealed class PlanTests
    {
        internal const string Raw = """
            {
              "schemaVersion":"1.0","gameVersion":"cs2","title":"港湾","summary":"试验段",
              "mapSizeKm":14.336,"officialMapId":"harbor",
              "roads":[
                {"id":"r","name":"弯道","tier":"arterial","curve":"fillet",
                 "points":[{"x":0,"y":0},{"x":300,"y":0},{"x":300,"y":400}]},
                {"id":"h","name":"高速","tier":"highway","grade":"tunnel","curve":"spline",
                 "points":[{"x":50,"y":100},{"x":600,"y":500},{"x":800,"y":300}]}
              ],
              "interchanges":[{"id":"i","name":"立交","kind":"stack","position":{"x":600,"y":500}}],
              "zones":[{"id":"z","name":"学校","category":"university",
                "polygon":[{"x":0,"y":0},{"x":100,"y":0},{"x":100,"y":100},{"x":0,"y":100}]}],
              "transit":[{"id":"t","name":"地铁","mode":"metro","stops":[{"x":10,"y":20},{"x":300,"y":700}]}],
              "notes":[{"id":"n","title":"对位","detail":"在此施工","severity":"tip","position":{"x":4,"y":5}}],
              "landmarks":[{"id":"l","name":"桥","kind":"civic","position":{"x":10,"y":25}}]
            }
            """;
        internal const string Project = "{\"projectVersion\":1,\"mapId\":\"delta\",\"plan\":" + Raw + "}";
        internal const string Share = """
            {"id":"abcdef1234","title":"分享标题","author":"甲","game":"cs2","mapName":"港湾","plan":
            """ + Raw + "}";
        private const float Tolerance = 0.001f;

        /// <summary>验证转义、代理对、布尔值和科学计数法不依赖系统语言。</summary>
        [Fact]
        public void StrictJson()
        {
            var items = Assert.IsType<List<object>>(MiniJson.Parse(
                """["\u5317\uD83D\uDE80\n\t\"\\\/",false,true,null,-1.25e+2]"""));
            Assert.Equal("北🚀\n\t\"\\/", items[0]);
            Assert.Equal(false, items[1]);
            Assert.Equal(true, items[2]);
            Assert.Null(items[3]);
            Assert.Equal(-125d, items[4]);
        }

        /// <summary>不能把截断、拼接、错误转义或宽松数字当作合法 JSON。</summary>
        [Theory]
        [InlineData("")]
        [InlineData("[1,]")]
        [InlineData("{\"a\":1,\"a\":2}")]
        [InlineData("{\"a\":1,}")]
        [InlineData("true false")]
        [InlineData("\"\\uD800\"")]
        [InlineData("\"\\uDE01\"")]
        [InlineData("\"\\ux\"")]
        [InlineData("\"\\y\"")]
        [InlineData("\"a\nb\"")]
        [InlineData("01")]
        [InlineData("-.1")]
        [InlineData("1.")]
        [InlineData("2e-")]
        [InlineData("1e999")]
        public void InvalidJson(string json)
        {
            Assert.Throws<FormatException>(() => MiniJson.Parse(json));
        }

        /// <summary>校验外壳元数据和各类要素实际进入渲染模型。</summary>
        [Fact]
        public void ThreeInputs()
        {
            Assert.Equal("harbor", PlanParser.Parse(Raw).MapId);
            Assert.Equal("delta", PlanParser.Parse(Project).MapId);
            var doc = PlanParser.Parse(Share);
            Assert.Equal("abcdef1234", doc.Id);
            Assert.Equal("甲", doc.Author);
            Assert.Equal("分享标题", doc.Title);
            Assert.Equal("港湾", doc.Plan.Title);
            Assert.Equal("stack", Assert.Single(doc.Plan.Interchanges).Kind);
            Assert.Equal("在此施工", Assert.Single(doc.Plan.Notes).Detail);
            Assert.Equal("civic", Assert.Single(doc.Plan.Landmarks).Kind);
            Assert.Equal("metro", Assert.Single(doc.Plan.Transit).Mode);
            Assert.Equal("university", Assert.Single(doc.Plan.Zones).Category);
            Assert.Equal("spline", doc.Plan.Roads[1].Curve);
        }

        /// <summary>边界先以双精度比较，禁止隐式转换字符串及退化图形。</summary>
        [Theory]
        [InlineData("cs2", "cs3")]
        [InlineData("14.336", "0.099")]
        [InlineData("14.336", "1001")]
        [InlineData("14.336", "\"14\"")]
        [InlineData("\"x\":600", "\"x\":1000.00001")]
        [InlineData("\"y\":25", "\"y\":-1")]
        [InlineData("\"y\":400", "\"y\":null")]
        [InlineData("\"id\":\"h\"", "\"id\":\"r\"")]
        [InlineData("\"x\":100", "\"x\":0")]
        [InlineData("{\"x\":300,\"y\":700}", "{\"x\":10,\"y\":20}")]
        [InlineData("\"tier\":\"arterial\"", "\"tier\":\"arterial\",\"lanes\":0")]
        [InlineData("fillet", "broken")]
        public void InvalidPlan(string oldText, string newText)
        {
            Assert.Throws<FormatException>(() => PlanParser.Parse(Raw.Replace(oldText, newText)));
        }

        /// <summary>只有定位点没有施工层的规划无法作为描红方案。</summary>
        [Fact]
        public void EmptyPlan()
        {
            const string empty = """
                {"schemaVersion":"1.0","title":"空","summary":"无","gameVersion":"cs1","mapSizeKm":17.28,
                 "roads":[],"zones":[],"transit":[],"notes":[],"interchanges":[]}
                """;
            Assert.Throws<FormatException>(() => PlanParser.Parse(empty));
        }

        /// <summary>检查四角、正北、正东和中心，防止纵轴镜像。</summary>
        [Theory]
        [InlineData("cs1", 17.28f, 17280f, 9)]
        [InlineData("cs2", 14.336f, 14336f, 23)]
        public void Coordinates(
            string game,
            float km,
            float span,
            int tiles)
        {
            var frame = new CoordinateFrame(new MapPlan { GameVersion = game, MapSizeKm = km });
            Assert.Equal(tiles, frame.Tiles);
            Assert.Equal(span, frame.SpanM, Tolerance);
            foreach (float x in new[] { 0f, 500f, 1000f })
            {
                foreach (float y in new[] { 0f, 500f, 1000f })
                {
                    WorldXZ world = frame.ToWorldXZ(new Point2D(x, y));
                    Assert.Equal((x - 500) * span / 1000, world.X, Tolerance);
                    Assert.Equal((500 - y) * span / 1000, world.Z, Tolerance);
                    Point2D back = frame.FromWorldXZ(world);
                    Assert.Equal(x, back.X, Tolerance);
                    Assert.Equal(y, back.Y, Tolerance);
                }
            }
        }

        /// <summary>含缺省车道数及双向奇数进位，与 scale.ts 真路幅一致。</summary>
        [Theory]
        [InlineData("local", 2, false, 16)]
        [InlineData("collector", 0, false, 16)]
        [InlineData("arterial", 0, false, 24)]
        [InlineData("arterial", 6, false, 32)]
        [InlineData("arterial", 8, false, 40)]
        [InlineData("highway", 1, true, 8)]
        [InlineData("highway", 2, true, 12)]
        [InlineData("highway", 3, true, 16)]
        [InlineData("highway", 4, true, 20)]
        [InlineData("highway", 5, false, 36)]
        [InlineData("highway", 6, false, 36)]
        [InlineData("highway", 0, false, 36)]
        public void RoadWidths(
            string tier,
            int lanes,
            bool oneway,
            float width)
        {
            var road = new RoadFeature { Tier = tier, Lanes = lanes, Oneway = oneway };
            Assert.Equal(width, CoordinateFrame.PhysicalRoadWidthM(road));
        }

        /// <summary>圆角避开拐点，样条经过锚点，隧道中心线沿用原始样条。</summary>
        [Fact]
        public void CurvesAndAssets()
        {
            var plan = PlanParser.Parse(Raw).Plan;
            var scene = OverlayGeometry.Build(plan, new LayerVisibility());
            var frame = new CoordinateFrame(plan);
            var arc = scene.Segments.Where(s => s.WidthM == 24).ToArray();
            Assert.True(arc.Length > 3);
            Assert.Equal(frame.ToWorldXZ(plan.Roads[0].Points[0]), arc[0].Start);
            Assert.Equal(frame.ToWorldXZ(plan.Roads[0].Points[2]), arc.Last().End);
            Assert.DoesNotContain(arc, s => s.End.Equals(frame.ToWorldXZ(plan.Roads[0].Points[1])));
            var spline = scene.Segments.Where(s => s.Layer == "highways" && s.WidthM == 2.4f).ToArray();
            Assert.True(spline.Length > 3);
            Assert.Contains(spline, s => s.Start.Equals(frame.ToWorldXZ(plan.Roads[1].Points[1])));
            Assert.Contains(scene.Segments, s => s.Layer == "highways" && s.Dashed);
            Assert.Contains(scene.Segments, s => s.Layer == "transit" && s.Dashed);
            Assert.Equal(2, scene.Circles.Count(c => c.Layer == "transit"));
            var zone = scene.Segments.Where(s => s.Layer == "zones" && s.WidthM >= 2f).ToArray();
            Assert.Equal(8, zone.Length);
            Assert.Equal(zone[0].Start, zone[3].End);
            Assert.Equal(zone[4].Start, zone[7].End);
            Assert.Equal(320f, Math.Abs(zone[4].End.X - zone[4].Start.X), Tolerance);
            Assert.Equal(224f, Math.Abs(zone[5].End.Z - zone[5].Start.Z), Tolerance);
            Assert.False(zone[4].Dashed);
        }

        /// <summary>放不下的固定设施用虚线示警，不按狭小分区缩放。</summary>
        [Fact]
        public void AssetDoesNotShrink()
        {
            var plan = PlanParser.Parse(Raw).Plan;
            plan.MapSizeKm = 1;
            var segments = OverlayGeometry.Build(plan, new LayerVisibility()).Segments;
            var outline = segments.Where(s => s.Layer == "zones" && s.Dashed).ToArray();
            Assert.Equal(4, outline.Length);
            Assert.Equal(320f, Math.Abs(outline[0].End.X - outline[0].Start.X), Tolerance);
        }

        /// <summary>封闭环路和重复站点不应生成零长度或非有限线段。</summary>
        [Theory]
        [InlineData("fillet")]
        [InlineData("spline")]
        public void ClosedLoop(string curve)
        {
            var plan = PlanParser.Parse(Raw).Plan;
            var road = plan.Roads[0];
            road.Curve = curve;
            road.Points = road.Points.Append(road.Points.Last()).Append(road.Points.First()).ToArray();
            var segments = OverlayGeometry.Build(plan, new LayerVisibility()).Segments;
            var loop = segments.Where(s => s.WidthM == 24).ToArray();
            Assert.Equal(loop.First().Start, loop.Last().End);
            foreach (var line in loop)
            {
                Assert.True(float.IsFinite(line.Start.X + line.Start.Z));
                Assert.NotEqual(line.Start, line.End);
            }
        }

        /// <summary>关闭单个图层时连同圆圈一起移除，其他图元保持可见。</summary>
        [Theory]
        [InlineData("zones")]
        [InlineData("highways")]
        [InlineData("arterials")]
        [InlineData("notes")]
        [InlineData("transit")]
        public void EachLayer(string layer)
        {
            var visibility = new LayerVisibility
            {
                Zones = layer != "zones",
                Arterials = layer != "arterials",
                Highways = layer != "highways",
                Transit = layer != "transit",
                Notes = layer != "notes"
            };
            var scene = OverlayGeometry.Build(PlanParser.Parse(Raw).Plan, visibility);
            Assert.DoesNotContain(scene.Segments, s => s.Layer == layer);
            Assert.DoesNotContain(scene.Circles, c => c.Layer == layer);
            Assert.Equal(4, scene.Segments.Select(s => s.Layer).Distinct().Count());
        }

        /// <summary>每轴内线加外框四边、八条角标、两条中心线及三条北箭头边。</summary>
        [Theory]
        [InlineData("cs1", 17.28f, 33)]
        [InlineData("cs2", 14.336f, 61)]
        public void Calibration(string game, float km, int expected)
        {
            var plan = new MapPlan { GameVersion = game, MapSizeKm = km };
            var scene = OverlayGeometry.BuildCalibration(plan);
            Assert.Equal(expected, scene.Segments.Length);
            Assert.Single(scene.Circles);
            var north = scene.Segments[expected - 3];
            Assert.True(north.Start.Z > north.End.Z);
            Assert.Equal(0f, north.Start.X);
            var layers = new LayerVisibility();
            Assert.Empty(OverlayGeometry.Build(plan, layers).Segments);
            layers.ShowCalibration = true;
            Assert.Equal(expected, OverlayGeometry.Build(plan, layers).Segments.Length);
        }

        /// <summary>各图层透明度按比例缩放，重建时不重复乘上次结果。</summary>
        [Fact]
        public void Alpha()
        {
            var plan = PlanParser.Parse(Raw).Plan;
            var layers = new LayerVisibility { ShowCalibration = true };
            Assert.Equal(0.85f, layers.Opacity);
            layers.Opacity = 2f;
            Assert.Equal(1f, layers.Opacity);
            var full = OverlayGeometry.Build(plan, layers);
            layers.Opacity = -1f;
            Assert.Equal(0.1f, layers.Opacity);
            var dim = OverlayGeometry.Build(plan, layers);
            for (int i = 0; i < full.Segments.Length; i++)
            {
                Assert.Equal(full.Segments[i].Color.A * layers.Opacity, dim.Segments[i].Color.A, Tolerance);
            }
            for (int i = 0; i < full.Circles.Length; i++)
            {
                Assert.Equal(full.Circles[i].Color.A * layers.Opacity, dim.Circles[i].Color.A, Tolerance);
            }
        }
    }
}
