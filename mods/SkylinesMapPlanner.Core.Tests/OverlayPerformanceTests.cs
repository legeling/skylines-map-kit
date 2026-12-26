using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;

namespace SkylinesMapPlanner.Core.Tests
{
    /// <summary>复现实机道路数量与控制点分布规模，固定几何输入，避免把机器速度当作正确性条件。</summary>
    public sealed class OverlayPerformanceTests
    {
        private const int HighwayCount = 22;
        private const int ArterialCount = 30;
        private const int CollectorCount = 20;
        private const int LocalCount = 3782;
        private const int Backbone = HighwayCount + ArterialCount + CollectorCount;
        private const int PointCount = 29869;
        private const int LongPathPoints = 16;
        private const int LocalPoints = PointCount - Backbone * LongPathPoints;
        private const int Columns = 62;
        private const int Rows = (LocalCount + Columns - 1) / Columns;
        private const int CurvePeriod = 5;
        private const int FilletPeriod = 4;
        private const int BridgePeriod = 9;
        private const float LocalBend = 1.2f;
        private const float ArterialBend = 8f;
        private const float Margin = 20f;
        private const float Width = CoordinateFrame.UnitsPerMap - Margin * 2;
        private const float LocalLength = 12f;
        private const float Center = CoordinateFrame.UnitsPerMap / 2f;
        private const float HalfMap = CoordinateFrame.Cs1SpanM / 2;
        private const float HalfView = 1000f;
        private const int Budget = 1800;
        private const int Queries = 1000;
        private const int MaxLocalFraction = 10;
        private const int MaximumSegments = PointCount;

        /// <summary>长干道横纵穿越全图，街坊中混有圆角、样条、直道和轻弯。总点数与实机文件一致。</summary>
        internal static MapPlan LargeMap()
        {
            var roads = new RoadFeature[Backbone + LocalCount];
            for (int i = 0; i < Backbone; i++)
            {
                roads[i] = MainRoad(i);
            }
            for (int i = 0; i < LocalCount; i++)
            {
                roads[Backbone + i] = Street(i);
            }
            return new MapPlan
            {
                GameVersion = "cs1",
                MapSizeKm = CoordinateFrame.Cs1SpanM / CoordinateFrame.MetresPerKm,
                Roads = roads
            };
        }

        private static RoadFeature MainRoad(int index)
        {
            var road = new RoadFeature { Tier = "collector", Curve = "spline" };
            if (index < HighwayCount)
            {
                road.Tier = "highway";
                if (index % BridgePeriod == 0)
                {
                    road.Grade = "elevated";
                }
            }
            else if (index < HighwayCount + ArterialCount)
            {
                road.Tier = "arterial";
            }
            road.Points = new Point2D[LongPathPoints];
            for (int j = 0; j < road.Points.Length; j++)
            {
                float x = Margin + Width * j / (LongPathPoints - 1);
                float y = Margin + Width * index / Backbone + ArterialBend * (float)Math.Sin(j);
                road.Points[j] = new Point2D(x, y);
                if (index % 2 == 0)
                {
                    road.Points[j] = new Point2D(y, x);
                }
            }
            return road;
        }

        private static RoadFeature Street(int index)
        {
            int count = LocalPoints / LocalCount;
            if (index < LocalPoints % LocalCount)
            {
                count++;
            }
            float left = Margin + Width * (index % Columns) / Columns;
            float top = Margin + Width * (index / Columns) / Rows;
            var road = new RoadFeature { Tier = "local", Curve = "spline", Points = new Point2D[count] };
            if (index % FilletPeriod == 0)
            {
                road.Curve = "fillet";
            }
            for (int j = 0; j < count; j++)
            {
                float t = (float)j / (count - 1);
                float x = left + LocalLength * t;
                float y = top;
                if (index % CurvePeriod == 0)
                {
                    y += LocalBend * (float)Math.Sin(t * Math.PI);
                }
                road.Points[j] = new Point2D(x, y);
                if (index % 2 == 0)
                {
                    road.Points[j] = new Point2D(y, x);
                }
            }
            return road;
        }

        /// <summary>视口只命中全景的一小部分，预热后反复移动视口不分配临时数组或比较器。</summary>
        [Fact]
        public void LargeMapQueriesAreOrderedAndAllocationFree()
        {
            MapPlan plan = LargeMap();
            Assert.Equal(PointCount, plan.Roads.Sum(r => r.Points.Length));
            var scene = OverlayGeometry.Build(plan, new LayerVisibility());
            Assert.InRange(scene.TotalSegmentCount, plan.Roads.Length, MaximumSegments);
            Assert.Equal(scene.TotalSegmentCount, scene.MainSegmentCount + scene.DetailSegmentCount);
            var lines = new List<int>();
            var rings = new List<int>();
            Query(scene, lines, rings);
            Assert.InRange(lines.Count, 1, scene.TotalSegmentCount / MaxLocalFraction);
            Assert.Contains(lines, i => scene.Segments[i].DetailOnly);
            Assert.Contains(lines, i => !scene.Segments[i].DetailOnly);
            Assert.Equal(lines.OrderBy(i => i).Distinct(), lines);
            Measure(scene, lines, rings);
            Assert.Equal(0L, Measure(scene, lines, rings));
        }

        /// <summary>阶段切换只在建场景时付费，预热后的视口迭代仍然不分配。</summary>
        [Fact]
        public void PhasedViewportDoesNotAllocate()
        {
            var plan = LargeMap();
            foreach (var road in plan.Roads)
            {
                if (road.Tier == "local")
                {
                    road.Phase = MapPlan.LastPhase;
                }
            }
            var scene = OverlayGeometry.Build(plan, new LayerVisibility(), MapPlan.FirstPhase);
            var lines = new List<int>();
            var rings = new List<int>();
            Assert.NotEmpty(scene.Segments);
            Measure(scene, lines, rings);
            Assert.Equal(0L, Measure(scene, lines, rings));
        }

        private static long Measure(OverlayScene scene, List<int> lines, List<int> rings)
        {
            long before = GC.GetAllocatedBytesForCurrentThread();
            for (int i = 0; i < Queries; i++)
            {
                Query(
                    scene,
                    lines,
                    rings,
                    i);
            }
            return GC.GetAllocatedBytesForCurrentThread() - before;
        }

        private static void Query(
            OverlayScene scene,
            List<int> lines,
            List<int> rings,
            float shift = 0)
        {
            scene.QueryVisible(
                shift - HalfView,
                shift + HalfView,
                -HalfView,
                HalfView,
                true,
                Budget,
                lines,
                rings);
        }

        /// <summary>骨架可单独超出预算，细节只能使用剩余额度，跨桶长线不会重复绘制。</summary>
        [Fact]
        public void BudgetKeepsEveryMainSegment()
        {
            const int spare = 37;
            var scene = OverlayGeometry.Build(LargeMap(), new LayerVisibility());
            var expected = Enumerable.Range(0, scene.TotalSegmentCount).Where(i => !scene.Segments[i].DetailOnly).ToArray();
            var lines = new List<int>();
            var rings = new List<int>();
            void Full(bool detail, int budget)
            {
                scene.QueryVisible(
                    -HalfMap,
                    HalfMap,
                    -HalfMap,
                    HalfMap,
                    detail,
                    budget,
                    lines,
                    rings);
            }
            Full(false, int.MaxValue);
            Assert.Equal(expected, lines);
            Full(true, 1);
            Assert.Equal(expected, lines);
            Full(true, expected.Length + spare);
            Assert.Equal(expected.Length + spare, lines.Count);
            Assert.Equal(expected, lines.Where(i => !scene.Segments[i].DetailOnly));
            Assert.Equal(lines.OrderBy(i => i).Distinct(), lines);
            Full(true, int.MaxValue);
            Assert.Equal(Enumerable.Range(0, scene.TotalSegmentCount), lines);
        }

        /// <summary>直线只留一条真实宽度支路带，若有交叉道路共享控制点则必须在该处断开。</summary>
        [Theory]
        [InlineData("spline")]
        [InlineData("fillet")]
        public void CollinearStreetsPreserveJunctions(string curve)
        {
            var street = new RoadFeature
            {
                Tier = "local",
                Curve = curve,
                Points = new[]
                {
                    new Point2D(Margin, Center),
                    new Point2D(Center / 2, Center),
                    new Point2D(Center, Center),
                    new Point2D(Width, Center)
                }
            };
            var plan = new MapPlan
            {
                GameVersion = "cs1",
                MapSizeKm = CoordinateFrame.Cs1SpanM / CoordinateFrame.MetresPerKm,
                Roads = new[] { street }
            };
            var layers = new LayerVisibility();
            var line = Assert.Single(OverlayGeometry.Build(plan, layers).Segments);
            Assert.Equal(CoordinateFrame.PhysicalRoadWidthM(street), line.WidthM);
            Assert.True(line.DetailOnly);
            var branch = new RoadFeature
            {
                Tier = "local",
                Points = new[] { street.Points[2], new Point2D(Center, Margin) }
            };
            plan.Roads = new[] { street, branch };
            var scene = OverlayGeometry.Build(plan, layers);
            Assert.Equal(3, scene.TotalSegmentCount);
            Assert.Equal(default(WorldXZ), scene.Segments[0].End);
            Assert.Equal(default(WorldXZ), scene.Segments[1].Start);
            Assert.Equal(default(WorldXZ), scene.Segments[2].Start);
        }

        /// <summary>视口恰好压住路幅外缘时仍须命中，斜线包围盒的空白角落则不得占用预算。</summary>
        [Fact]
        public void ClipToStrokeAndRejectEmptyDiagonalCorners()
        {
            const float width = 16f;
            const float outside = 100f;
            var street = new RoadFeature
            {
                Tier = "local",
                Points = new[] { new Point2D(Margin, Center), new Point2D(Width, Center) }
            };
            var diagonal = new RoadFeature
            {
                Tier = "local",
                Points = new[] { new Point2D(0, 0), new Point2D(Width, Width) }
            };
            var plan = new MapPlan
            {
                GameVersion = "cs1",
                MapSizeKm = 1,
                Roads = new[] { street, diagonal }
            };
            var scene = OverlayGeometry.Build(plan, new LayerVisibility());
            var lines = new List<int>();
            var rings = new List<int>();
            scene.QueryVisible(
                outside,
                outside + width,
                width / 2,
                width,
                true,
                Budget,
                lines,
                rings);
            Assert.Equal(0, Assert.Single(lines));
            scene.QueryVisible(
                outside,
                outside + width,
                width,
                outside,
                true,
                Budget,
                lines,
                rings);
            Assert.Empty(lines);
        }

        /// <summary>镜头任意抬高时始终保留全部支路与细节，不再因高空俯瞰导致线条消失。</summary>
        [Fact]
        public void CameraAltitudeAlwaysKeepsDetail()
        {
            const float drop = 500f;
            const float highAltitude = 6000f;
            var street = new RoadFeature
            {
                Tier = "local",
                Points = new[] { new Point2D(Margin, Center), new Point2D(Width, Center) }
            };
            var plan = new MapPlan
            {
                GameVersion = "cs1",
                MapSizeKm = 1,
                Roads = new[] { street, new RoadFeature { Tier = "arterial", Points = street.Points } }
            };
            var scene = OverlayGeometry.Build(plan, new LayerVisibility());
            var lines = new List<int>();
            var rings = new List<int>();
            var view = new OverlayViewport();
            view.Include(
                default(WorldXZ),
                default(WorldXZ),
                drop,
                -drop);
            view.Query(
                scene,
                OverlayScene.DetailHeightThresholdM,
                Budget,
                lines,
                rings);
            Assert.Equal(scene.TotalSegmentCount, lines.Count);
            view.Query(
                scene,
                highAltitude,
                Budget,
                lines,
                rings);
            Assert.Equal(scene.TotalSegmentCount, lines.Count);
            Assert.Contains(lines, i => scene.Segments[i].DetailOnly);
        }

        /// <summary>校准圈、站点、洞口杠和支路在全景查询下保持原始顺序且不丢失。</summary>
        [Fact]
        public void DistantViewRetainsCirclesPortalsAndStreets()
        {
            var plan = PlanParser.Parse(PlanTests.Raw).Plan;
            plan.Roads[0].Grade = "elevated";
            var scene = OverlayGeometry.Build(plan, new LayerVisibility { ShowCalibration = true });
            var lines = new List<int>();
            var rings = new List<int>();
            var view = new OverlayViewport();
            view.Query(
                scene,
                0,
                Budget,
                lines,
                rings);
            Assert.Equal(Enumerable.Range(0, scene.Circles.Length), rings);
            Assert.Equal(scene.TotalSegmentCount, lines.Count);
            Assert.Contains(scene.Segments, s => s.DetailOnly && s.Layer == "zones");
            Assert.Contains(scene.Segments, s => s.DetailOnly && s.Layer == "arterials");
            Assert.All(scene.Segments.Where(s => s.Layer == "highways"), s => Assert.False(s.DetailOnly));
            Query(scene, lines, rings);
            Assert.Single(rings);
            Assert.Equal("calibration", scene.Circles[rings[0]].Layer);
        }
    }
}
