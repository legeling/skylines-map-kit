using System;
using System.Linq;
using Xunit;

namespace SkylinesMapPlanner.Core.Tests
{
    /// <summary>使用一公里图幅，让一个画布单位正好对应一米，方便直接核对偏移和命中距离。</summary>
    public sealed class ElevationTests
    {
        private const float Tolerance = 0.001f;
        private const float Origin = 500f;
        private const float StreetWidth = 24f;
        private const float Guard = 1.5f;
        private const float Hatch = 1.4f;
        private const float Tunnel = 2.4f;
        private const float Edge = 1.2f;
        private const float Portal = 2.5f;
        private const int MaxHatches = 64;
        private const float Opacity = 0.5f;
        private static readonly Point2D Center = new Point2D(Origin, Origin);
        private static readonly WorldXZ Cursor = new WorldXZ(0, 0);

        private static RoadFeature Street(string grade)
        {
            return new RoadFeature
            {
                Tier = "arterial",
                Grade = grade,
                Name = "中央大道",
                Points = new[]
                {
                    new Point2D(400, Origin),
                    new Point2D(600, Origin)
                }
            };
        }

        private static MapPlan Map(params RoadFeature[] roads)
        {
            return new MapPlan
            {
                GameVersion = "cs1",
                MapSizeKm = 1,
                Roads = roads
            };
        }

        private static TransitFeature Metro(string grade = null)
        {
            return new TransitFeature
            {
                Name = "一号线",
                Mode = "metro",
                Grade = grade,
                Stops = Street(grade).Points
            };
        }

        private static ZoneFeature Zone()
        {
            return new ZoneFeature
            {
                Category = "commercial",
                Name = "锦江商圈",
                Polygon = new[]
                {
                    new Point2D(300, 300),
                    new Point2D(700, 300),
                    new Point2D(700, 700),
                    new Point2D(300, 700)
                }
            };
        }

        /// <summary>桥墩间距沿整条路径累计，跨过非整倍数的控制点也不会重置。</summary>
        [Fact]
        public void RailsAndPiersFollowMileage()
        {
            const float pitch = 48f;
            const int white = 0xf8fafc;
            var road = Street("elevated");
            road.Points = new[] { road.Points[0], Center, road.Points[1] };
            var scene = OverlayGeometry.Build(Map(road), new LayerVisibility());
            var rails = scene.Segments.Where(s => s.WidthM == Guard && s.Start.X != s.End.X).ToArray();
            Assert.Contains(rails, s => s.Start.Z == StreetWidth / 2);
            Assert.Contains(rails, s => s.Start.Z == -StreetWidth / 2);
            var bars = scene.Segments.Where(s => s.WidthM == Guard && s.Start.X == s.End.X).ToArray();
            Assert.Equal(4, bars.Length);
            for (int i = 0; i < bars.Length; i++)
            {
                Assert.Equal(-100 + pitch * (i + 1), bars[i].Start.X, Tolerance);
                Assert.Equal(StreetWidth, Math.Abs(bars[i].Start.Z - bars[i].End.Z), Tolerance);
            }
            Assert.All(rails.Concat(bars), s =>
            {
                Assert.False(s.Dashed);
                Assert.Equal(new OverlayColor(white, LayerVisibility.DefaultOpacity), s.Color);
            });
            Assert.Contains(scene.Segments, s => s.WidthM == StreetWidth && !s.Dashed);
        }

        /// <summary>隧道不生成宽带，两个洞口各比路幅多四米，轨交同样遵守敷设方式。</summary>
        [Fact]
        public void TunnelHasOnlyDashesAndPortals()
        {
            const float extra = 4f;
            var plan = Map(Street("tunnel"));
            plan.Transit = new[] { Metro() };
            var scene = OverlayGeometry.Build(plan, new LayerVisibility());
            foreach (var route in scene.Segments.GroupBy(s => s.Layer))
            {
                float width = StreetWidth;
                if (route.Key == "transit")
                {
                    width = CoordinateFrame.CellM;
                }
                Assert.Equal(5, route.Count());
                Assert.Single(route, s => s.WidthM == Tunnel && s.Dashed);
                Assert.Equal(2, route.Count(s => s.WidthM == Edge && s.Dashed));
                var portals = route.Where(s => !s.Dashed).ToArray();
                Assert.Equal(2, portals.Length);
                Assert.All(portals, s =>
                {
                    Assert.Equal(Portal, s.WidthM);
                    Assert.Equal(width + extra, Math.Abs(s.Start.Z - s.End.Z), Tolerance);
                });
                Assert.Equal(-100, portals.First().Start.X, Tolerance);
                Assert.Equal(100, portals.Last().Start.X, Tolerance);
            }
        }

        /// <summary>凹形分区中间的豁口必须保持空白，边界和斜纹使用独立线宽与透明度。</summary>
        [Fact]
        public void HatchClipsConcaveNotch()
        {
            const int blue = 0x2563eb;
            const float outline = 3f;
            const float hatchAlpha = 0.38f;
            var plan = Map();
            var zone = Zone();
            plan.Zones = new[] { zone };
            zone.Polygon = new[]
            {
                new Point2D(300, 300),
                new Point2D(450, 300),
                new Point2D(450, 550),
                new Point2D(550, 550),
                new Point2D(550, 300),
                new Point2D(700, 300),
                new Point2D(700, 700),
                new Point2D(300, 700)
            };
            var lines = OverlayGeometry.Build(plan, new LayerVisibility { Opacity = Opacity }).Segments;
            Assert.Equal(zone.Polygon.Length, lines.Count(s => s.WidthM == outline));
            var hatches = lines.Where(s => s.WidthM == Hatch).ToArray();
            Assert.InRange(hatches.Length, 1, MaxHatches);
            foreach (OverlaySegment hatch in hatches)
            {
                Assert.Equal(new OverlayColor(blue, hatchAlpha * Opacity), hatch.Color);
                Assert.Equal(hatch.End.X - hatch.Start.X, hatch.End.Z - hatch.Start.Z, Tolerance);
                Assert.InRange(hatch.Start.X, -200 - Tolerance, 200 + Tolerance);
                Assert.InRange(hatch.End.X, -200 - Tolerance, 200 + Tolerance);
                float right = Math.Min(hatch.End.X, 50);
                if (right > Math.Max(hatch.Start.X, -50) + Tolerance)
                {
                    Assert.True(hatch.Start.Z + right - hatch.Start.X <= -50 + Tolerance);
                }
            }
            plan.MapSizeKm = CoordinateFrame.Cs1SpanM / CoordinateFrame.MetresPerKm;
            var large = OverlayGeometry.Build(plan, new LayerVisibility());
            Assert.InRange(large.Segments.Count(s => s.WidthM == Hatch), 1, MaxHatches);
        }

        private static MapPlan Crossing()
        {
            var bridge = Street("elevated");
            bridge.Tier = "highway";
            bridge.Name = "北环";
            var map = Map(bridge, Street(null), Street("tunnel"));
            map.Zones = new[] { Zone() };
            map.Transit = new[] { Metro(), Metro("ground"), Metro("elevated") };
            map.Interchanges = new[]
            {
                new InterchangeNode { Kind = "stack", Name = "北门枢纽", Position = Center }
            };
            map.Landmarks = new[]
            {
                new LandmarkFeature { Kind = "hospital", Name = "市立医院", Position = Center }
            };
            return map;
        }

        /// <summary>无论输入先后，线段和站点都按地下、地面、高架合成，校准格独立常驻。</summary>
        [Theory]
        [InlineData(ElevationFilter.All)]
        [InlineData(ElevationFilter.Ground)]
        [InlineData(ElevationFilter.Elevated)]
        [InlineData(ElevationFilter.Underground)]
        public void OrderedLevels(ElevationFilter level)
        {
            var layers = new LayerVisibility { Elevation = level, ShowCalibration = true };
            var scene = OverlayGeometry.Build(Crossing(), layers);
            Assert.Contains(scene.Segments, s => s.Layer == "calibration");
            bool ground = level == ElevationFilter.All || level == ElevationFilter.Ground;
            bool elevated = level == ElevationFilter.All || level == ElevationFilter.Elevated;
            Assert.Equal(ground, scene.Segments.Any(s => s.Layer == "zones"));
            Assert.Equal(ground, scene.Segments.Any(s => s.Layer == "notes"));
            Assert.Equal(elevated, scene.Circles.Any(s => s.Layer == "highways"));
            var order = scene.Segments.Select(s => s.Elevation).ToArray();
            Assert.Equal(order.OrderBy(e => e), order);
            foreach (var ring in scene.Circles)
            {
                Assert.All(order.Take(ring.BeforeSegment), e => Assert.True(e <= ring.Elevation));
                Assert.All(order.Skip(ring.BeforeSegment), e => Assert.True(e >= ring.Elevation));
            }
            if (level == ElevationFilter.All)
            {
                Assert.Equal(Enum.GetValues<ElevationFilter>(), order.Distinct());
                return;
            }
            Assert.All(order, e => Assert.True(e == level || e == ElevationFilter.All));
            Assert.Equal(2, scene.Circles.Count(c => c.Layer == "transit" && c.Elevation == level));
            Assert.Contains(scene.Segments, s => s.Layer == "transit" && s.Elevation == level);
        }

        /// <summary>同一光标逐层关闭要素，验证中文名称、默认车道数、道路叠放和总开关。</summary>
        [Fact]
        public void InspectorHonorsVisibilityAndPriority()
        {
            var map = Crossing();
            var layers = new LayerVisibility();
            string Hit() => PlanInspector.DescribeAt(map, layers, Cursor);
            Assert.Equal("立交（四层全互通）：北门枢纽", Hit());
            map.Interchanges = Array.Empty<InterchangeNode>();
            Assert.Equal("地标（医院）：市立医院", Hit());
            map.Landmarks = Array.Empty<LandmarkFeature>();
            map.Notes = new[] { new NotePin { Title = "开工顺序", Position = Center } };
            Assert.Equal("提示：开工顺序", Hit());
            layers.Notes = false;
            layers.Elevation = ElevationFilter.Underground;
            Assert.Equal("地铁 · 地下（下层）：一号线", Hit());
            layers.Transit = false;
            Assert.Contains("地下（下层）", Hit());
            layers.Elevation = ElevationFilter.All;
            Assert.Equal("高速 · 高架（上层） · 双向 6 车道 36m：北环", Hit());
            layers.Highways = false;
            Assert.Equal("主干道 · 地面 · 4 车道 24m：中央大道", Hit());
            layers.Arterials = false;
            Assert.Equal("分区（商业区）：锦江商圈", Hit());
            layers.Visible = false;
            Assert.Empty(Hit());
        }

        /// <summary>在真实样条弦段中点命中，光标连续移动时只复用缓存文本和路径。</summary>
        [Fact]
        public void CachedInspectorUsesRenderedSplineWithoutAllocating()
        {
            const int samples = 1000;
            var map = PlanParser.Parse(PlanTests.Raw).Plan;
            var layers = new LayerVisibility { Elevation = ElevationFilter.Underground, Transit = false };
            var scene = OverlayGeometry.Build(map, layers);
            var curve = scene.Segments.Where(s => s.WidthM == Tunnel).ToArray();
            var edge = curve[curve.Length / 4];
            var cursor = new WorldXZ((edge.Start.X + edge.End.X) / 2, (edge.Start.Z + edge.End.Z) / 2);
            var hit = scene.Inspector.DescribeAt(cursor);
            Assert.Contains("地下（下层）", hit);
            // 先让运行时完成首次编译和分层优化，测量稳定查询阶段。
            for (int i = 0; i < samples; i++)
            {
                scene.Inspector.DescribeAt(cursor);
            }
            long before = GC.GetAllocatedBytesForCurrentThread();
            for (int i = 0; i < samples; i++)
            {
                hit = scene.Inspector.DescribeAt(cursor);
            }
            long bytes = GC.GetAllocatedBytesForCurrentThread() - before;
            Assert.Equal(0L, bytes);
            Assert.Same(hit, scene.Inspector.DescribeAt(cursor));
        }

        /// <summary>同层道路取最近的一条。立交和地标只在各自半径以内抢占道路提示。</summary>
        [Fact]
        public void NearestAtSameLevelAndPointRadii()
        {
            var distant = Street("ground");
            distant.Name = "南街";
            distant.Points = new[] { new Point2D(400, 510), new Point2D(600, 510) };
            var plan = Map(distant, Street(null));
            var layers = new LayerVisibility();
            Assert.Contains("中央大道", PlanInspector.DescribeAt(plan, layers, Cursor));
            Assert.Contains("南街", PlanInspector.DescribeAt(plan, layers, new WorldXZ(0, -9)));
            plan.Interchanges = Crossing().Interchanges;
            plan.Landmarks = Crossing().Landmarks;
            var inspector = OverlayGeometry.Build(plan, layers).Inspector;
            Assert.Contains("立交", inspector.DescribeAt(new WorldXZ(45, 0)));
            Assert.Contains("主干道", inspector.DescribeAt(new WorldXZ(46, 0)));
            layers.Highways = false;
            inspector = OverlayGeometry.Build(plan, layers).Inspector;
            Assert.Contains("地标", inspector.DescribeAt(new WorldXZ(30, 0)));
            Assert.Contains("主干道", inspector.DescribeAt(new WorldXZ(31, 0)));
            Assert.Empty(inspector.DescribeAt(new WorldXZ(50, 16)));
        }

        /// <summary>站点和线路命中半径不同，关闭图层后快照不能残留不可见的提示。</summary>
        [Fact]
        public void StationAndLineThresholds()
        {
            var plan = Map();
            plan.Transit = new[] { Metro() };
            var layers = new LayerVisibility();
            var inspector = OverlayGeometry.Build(plan, layers).Inspector;
            Assert.Contains("站点", inspector.DescribeAt(new WorldXZ(-100, 25)));
            Assert.Empty(inspector.DescribeAt(new WorldXZ(-100, 26)));
            Assert.Contains("地铁", inspector.DescribeAt(new WorldXZ(0, 18)));
            Assert.Empty(inspector.DescribeAt(new WorldXZ(0, 19)));
            layers.Elevation = ElevationFilter.Ground;
            Assert.Empty(PlanInspector.DescribeAt(plan, layers, Cursor));
        }
    }
}
