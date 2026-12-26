using System;
using System.IO;
using System.Linq;
using Xunit;

namespace SkylinesMapPlanner.Core.Tests
{
    /// <summary>与网页端读取同一份工程，按真实路幅从游戏图元中提取中心路径。</summary>
    public sealed class PlanningGeometryTests
    {
        private const string Fixture = "planning-geometry.fixture.json";
        private const float MainWidth = 24f;
        private const float HighwayWidth = 36f;
        private const float CollectorWidth = 16f;
        private const float BoundaryWidth = 3f;
        private const float HatchWidth = 1.4f;
        private const float SeamX = 300f;
        private const float ArcX = 100f;
        private const float ArcY = 134f;
        private const float EpsilonM = 0.02f;
        private const float Half = 0.5f;
        private const int ShortLegs = 2;
        private const float Perimeter = 1040f;

        /// <summary>短街保持直角、闭环首角倒圆、边界样条切向连续且不越出图幅。</summary>
        /// <exception cref="IOException">双端共享夹具不可读。</exception>
        [Fact]
        public void RoadControlsMatchWeb()
        {
            var plan = ReadPlan();
            var frame = new CoordinateFrame(plan);
            var lines = OverlayGeometry.Build(plan, new LayerVisibility()).Segments;
            var loop = lines.Where(s => s.WidthM == MainWidth).ToArray();
            var expected = frame.ToWorldXZ(new Point2D(ArcX, ArcY));
            Assert.Equal(expected.X, loop.First().Start.X, EpsilonM);
            Assert.Equal(expected.Z, loop.First().Start.Z, EpsilonM);
            Assert.Equal(loop.First().Start, loop.Last().End);

            var shortRoad = lines.Where(s => s.WidthM == CollectorWidth).ToArray();
            Assert.Equal(ShortLegs, shortRoad.Length);
            Assert.Equal(frame.ToWorldXZ(plan.Roads.Last().Points[1]), shortRoad.First().End);

            var edge = lines.Where(s => s.WidthM == HighwayWidth).ToArray();
            float bound = frame.SpanM * Half + EpsilonM;
            Assert.Equal(edge.First().Start, edge.Last().End);
            var anchor = frame.ToWorldXZ(plan.Interchanges.Single().Position);
            Assert.Contains(edge, segment => segment.Start.Equals(anchor));
            Assert.True(edge.First().End.Z > edge.First().Start.Z);
            Assert.True(edge.Last().Start.Z < edge.Last().End.Z);
            foreach (var segment in edge)
            {
                Assert.InRange(segment.Start.X, -bound, bound);
                Assert.InRange(segment.Start.Z, -bound, bound);
            }
        }

        /// <summary>显式分区与旧名称分片都只保留外周，斜纹在丁字缝两侧有相同交点。</summary>
        /// <exception cref="IOException">双端共享夹具不可读。</exception>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public void SharedOutlineAndHatch(bool legacy)
        {
            var plan = ReadPlan();
            Assert.All(plan.Zones, z => Assert.Equal("peak", z.DistrictId));
            if (legacy)
            {
                foreach (var zone in plan.Zones)
                {
                    zone.DistrictId = null;
                }
                plan.Zones[1].Name = "南峰 （2）";
                plan.Zones.Last().Name = "南峰 (3)";
            }

            var frame = new CoordinateFrame(plan);
            var lines = OverlayGeometry.Build(plan, new LayerVisibility()).Segments;
            var borders = lines.Where(s => s.Layer == "zones" && s.WidthM == BoundaryWidth);
            float total = borders.Sum(s => Math.Abs(s.Start.X - s.End.X) + Math.Abs(s.Start.Z - s.End.Z));
            Assert.Equal(Perimeter * plan.MapSizeKm, total, EpsilonM);
            float x = frame.ToWorldXZ(new Point2D(SeamX, 0)).X;
            var hits = lines.Where(s => s.Layer == "zones" && s.WidthM == HatchWidth)
                .SelectMany(s => new[] { s.Start, s.End })
                .Where(p => Math.Abs(p.X - x) < EpsilonM)
                .OrderBy(p => p.Z).ToArray();
            Assert.NotEmpty(hits);
            Assert.Equal(0, hits.Length % 2);
            for (int i = 1; i < hits.Length; i += 2)
            {
                Assert.Equal(hits[i - 1].Z, hits[i].Z, EpsilonM);
            }
        }

        /// <summary>远期立交虽然不可点击，其约束的高速曲线必须与终局逐点相同。</summary>
        /// <exception cref="IOException">共享夹具不可读。</exception>
        [Fact]
        public void FutureJunctionPreservesEarlyAlignment()
        {
            var plan = ReadPlan();
            plan.Interchanges.Single().Phase = MapPlan.LastPhase;
            var layers = new LayerVisibility();
            var early = OverlayGeometry.Build(plan, layers, MapPlan.FirstPhase);
            var final = OverlayGeometry.Build(plan, layers);
            Assert.Equal(final.Segments, early.Segments);
            Assert.Empty(early.Circles);
            Assert.NotEmpty(final.Circles);
            var cursor = new CoordinateFrame(plan).ToWorldXZ(plan.Interchanges.Single().Position);
            Assert.DoesNotContain("弦上立交", early.Inspector.DescribeAt(cursor));
            Assert.Contains("弦上立交", final.Inspector.DescribeAt(cursor));
        }

        /// <summary>所有六类要素共用分期契约，未标期的旧方案仍然可见。</summary>
        /// <exception cref="FormatException">测试计划不符合契约。</exception>
        [Fact]
        public void PhaseAppliesToDrawingAndInspection()
        {
            const string key = "\"id\":";
            string late = PlanTests.Raw.Replace(key, "\"phase\":4," + key);
            var plan = PlanParser.Parse(late).Plan;
            Assert.True(plan.HasPhasing);
            Assert.False(PlanParser.Parse(PlanTests.Raw).Plan.HasPhasing);
            var layers = new LayerVisibility();
            var scene = OverlayGeometry.Build(plan, layers, MapPlan.FirstPhase);
            Assert.Empty(scene.Segments);
            Assert.Empty(scene.Circles);
            var cursor = new CoordinateFrame(plan).ToWorldXZ(plan.Notes.Single().Position);
            Assert.Empty(PlanInspector.DescribeAt(plan, layers, cursor, true, MapPlan.FirstPhase));
            Assert.NotEmpty(OverlayGeometry.Build(plan, layers, MapPlan.LastPhase).Segments);
            Assert.Throws<FormatException>(() => PlanParser.Parse(PlanTests.Raw.Replace(key, "\"phase\":0," + key)));
        }

        /// <summary>保持测试与正式导入使用同一条解析路径。</summary>
        /// <exception cref="FormatException">夹具不再符合工程契约。</exception>
        private static MapPlan ReadPlan()
        {
            string path = Path.Combine(AppContext.BaseDirectory, Fixture);
            return PlanParser.Parse(File.ReadAllText(path)).Plan;
        }
    }
}
