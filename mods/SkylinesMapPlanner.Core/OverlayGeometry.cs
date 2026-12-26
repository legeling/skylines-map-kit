using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace SkylinesMapPlanner.Core
{
    /// <summary>归一化直通色，透明度只在重建场景时应用一次。</summary>
    public struct OverlayColor
    {
        private const int Channel = 255;
        private const int ChannelBits = 8;
        public readonly float R;
        public readonly float G;
        public readonly float B;
        public readonly float A;

        /// <summary>将施工图的 RGB 色值解包到游戏使用的浮点通道。</summary>
        public OverlayColor(int rgb, float alpha)
        {
            R = ((rgb >> (ChannelBits * 2)) & Channel) / (float)Channel;
            G = ((rgb >> ChannelBits) & Channel) / (float)Channel;
            B = (rgb & Channel) / (float)Channel;
            A = alpha;
        }
    }

    /// <summary>场景中的一条米制线段，不依赖具体游戏的向量类型。</summary>
    public struct OverlaySegment
    {
        public WorldXZ Start;
        public WorldXZ End;
        public float WidthM;
        public OverlayColor Color;
        public string Layer;
        public ElevationFilter Elevation;
        public bool Dashed;
        public bool DetailOnly;
    }

    /// <summary>原生叠加层圆圈，两端适配器负责将半径转为直径。</summary>
    public struct OverlayCircle
    {
        // 圆圈按生成位置插回线段序列，避免地下站点压住高架。
        public int BeforeSegment;
        public WorldXZ Center;
        public float RadiusM;
        public OverlayColor Color;
        public string Layer;
        public ElevationFilter Elevation;
    }

    /// <summary>缓存的连续图元数组，两代渲染器按索引读取，无需逐帧筛选分配。</summary>
    public sealed partial class OverlayScene
    {
        public readonly OverlaySegment[] Segments;
        public readonly OverlayCircle[] Circles;

        public readonly PlanInspector Inspector;

        internal OverlayScene(
            List<OverlaySegment> segments,
            List<OverlayCircle> circles,
            PlanInspector inspector,
            float spanM)
        {
            Inspector = inspector;
            Segments = segments.ToArray();
            Circles = circles.ToArray();
            index = new OverlaySpatialIndex(Segments, Circles, spanM);
        }
    }

    /// <summary>在方案、图层和透明度发生变化时生成一份世界坐标快照。</summary>
    public sealed class OverlayGeometry
    {
        public const float DashM = 12f;
        public const float GapM = 8f;
        private const int White = 0xffffff;
        private const int North = 0xef4444;
        private const int Warning = 0xff3b3b;
        private const int Note = 0xf8fafc;
        private const int Ramp = 0xffb04d;
        private const float LocalAlpha = 0.65f;
        private const float BandAlpha = 0.38f;
        private const int GuardColor = 0xf8fafc;
        private const float GuardM = 1.5f;
        private const float PierPitchM = 48f;
        private const float TunnelCenterM = 2.4f;
        private const float TunnelEdgeM = 1.2f;
        private const float PortalStrokeM = 2.5f;
        private const float PortalExtraM = 4f;
        private const float Half = 0.5f;
        private const float SeamTolerance = 0.0001f;
        private const string PartSuffix = @"\s*[（(]\s*\d+\s*[）)]\s*$";
        private const float HatchPitchM = 40f;
        private const float HatchWidthM = 1.4f;
        private const float HatchAlpha = 0.38f;
        private const int MaxHatches = 64;
        // 轨交协议只提供站点和方式，用一个划区格表示走廊，不推算道路车道数。
        private const float TransitBandM = CoordinateFrame.CellM;
        private const float GridAlpha = 0.6f;
        private const float CenterM = 1.25f;
        private const float ZoneM = 3f;
        private const float AssetM = 2f;
        private const float TransitM = 2f;
        private const float StopM = 5f;
        private const float JunctionM = 32f;
        private const float NoteM = 10f;
        private const float LandmarkM = 14f;
        private const float GridM = 1f;
        private const float BorderM = 3f;
        private const float BracketM = 4f;
        private const float BracketRatio = 0.06f;
        private const float CrossRatio = 0.04f;
        private const float RingRatio = 0.015f;
        private const float NorthTop = 18f;
        private const float NorthHalf = 9f;
        private const float NorthHeight = 26f;
        private static readonly Dictionary<string, int> RoadColors = new Dictionary<string, int>
        {
            { "highway", 0xff8a1f },
            { "arterial", 0xf5c518 },
            { "collector", 0x38bdf8 },
            { "local", 0xe8eef3 }
        };
        private static readonly Dictionary<string, int> ZoneColors = new Dictionary<string, int>
        {
            { "residential_low", 0x22c55e },
            { "residential_medium", 0x16a34a },
            { "residential_high", 0x15803d },
            { "mixed_use", 0x14b8a6 },
            { "commercial", 0x2563eb },
            { "office", 0x8b5cf6 },
            { "industrial", 0xeab308 },
            { "agriculture", 0x877c14 },
            { "forestry", 0x154c27 },
            { "ore", 0x7d491b },
            { "oil", 0x5c3818 },
            { "airport", 0x334155 },
            { "port", 0x164e66 },
            { "rail_hub", 0x2c3d5e },
            { "university", 0x3840a6 },
            { "power", 0xa84b08 },
            { "water_supply", 0x0b7285 },
            { "sewage", 0x27544e },
            { "park", 0x1c7c54 }
        };
        private static readonly Dictionary<string, int> LandmarkColors = new Dictionary<string, int>
        {
            { "bus_station", 0x0284c7 },
            { "bus_stop", 0x0ea5e9 },
            { "taxi_stand", 0xca8a04 },
            { "metro_station", 0x0f766e },
            { "bike_hub", 0x16a34a },
            { "cemetery", 0x475569 },
            { "post_telecom", 0x4f46e5 },
            { "civic", 0xcf4852 },
            { "hospital", 0xe5394e },
            { "police", 0x2062be },
            { "airport", 0x233444 },
            { "train_station", 0x233445 },
            { "freight_station", 0x303b52 },
            { "port", 0x086f91 },
            { "transit_hub", 0x137eb7 },
            { "park_ride", 0x1868a3 },
            { "power", 0xdf8d1c },
            { "water", 0x0789ae },
            { "sewage", 0x277e87 },
            { "university", 0x495db5 },
            { "park_eco", 0x198050 },
            { "fire", 0xea580c },
            { "school", 0x0d9488 },
            { "culture", 0x7c3aed },
            { "recycling", 0x15803d }
        };
        private static readonly Dictionary<string, int> TransitColors = new Dictionary<string, int>
        {
            { "bus", 0xfbbf24 },
            { "freight_rail", 0xfb923c },
            { "monorail", 0xa78bfa },
            { "cable_car", 0xe879f9 },
            { "bike_route", 0x4ade80 },
            { "metro", 0xff81c2 },
            { "train", 0xf43f5e },
            { "tram", 0x22d3ee },
            { "ferry", 0x38bdf8 }
        };

        private readonly List<OverlaySegment> segments = new List<OverlaySegment>();
        private readonly List<OverlayCircle> circles = new List<OverlayCircle>();
        private readonly CoordinateFrame frame;
        private readonly float opacity;
        private readonly PlanInspector inspector = new PlanInspector();
        private ElevationFilter elevation;
        private bool detailOnly;
        private string layer;

        private OverlayGeometry(MapPlan plan, float opacity)
        {
            frame = new CoordinateFrame(plan);
            this.opacity = opacity;
        }

        private int visiblePhase;

        /// <summary>未标期的要素是公共参考，不受施工进度影响。</summary>
        private bool Hidden(int phase)
        {
            return visiblePhase != MapPlan.AllPhases && phase > visiblePhase;
        }

        /// <summary>按施工图的叠放顺序生成可见图层，网格独立于五个施工开关。</summary>
        /// <exception cref="ArgumentException">方案的游戏版本或图幅无效。</exception>
        public static OverlayScene Build(
            MapPlan plan,
            LayerVisibility layers,
            int visiblePhase = MapPlan.AllPhases)
        {
            var g = new OverlayGeometry(plan, layers.Opacity) { visiblePhase = visiblePhase };
            if (layers.Visible && layers.ShowCalibration)
            {
                g.Calibration();
            }
            if (layers.Visible)
            {
                var anchors = g.Anchors(plan);
                g.Level(
                    plan,
                    layers,
                    anchors,
                    ElevationFilter.Underground);
                g.Level(
                    plan,
                    layers,
                    anchors,
                    ElevationFilter.Ground);
                g.Level(
                    plan,
                    layers,
                    anchors,
                    ElevationFilter.Elevated);
            }
            return new OverlayScene(
                g.segments,
                g.circles,
                g.inspector,
                g.frame.SpanM);
        }

        /// <summary>按实际叠放次序分批绘制。命中信息随可见图元生成，隐藏层不会截获鼠标。</summary>
        private void Level(
            MapPlan plan,
            LayerVisibility layers,
            HashSet<WorldXZ> anchors,
            ElevationFilter level)
        {
            if (layers.Elevation != ElevationFilter.All && layers.Elevation != level)
            {
                return;
            }
            elevation = level;
            if (level == ElevationFilter.Ground && layers.Zones)
            {
                Zones(plan);
            }
            if (layers.Arterials)
            {
                layer = "arterials";
                RoadGroup(plan, anchors, false);
            }
            if (layers.Highways)
            {
                layer = "highways";
                RoadGroup(plan, anchors, true);
            }
            if (layers.Transit)
            {
                Transit(plan);
            }
            if (level == ElevationFilter.Ground && layers.Notes)
            {
                Notes(plan);
            }
            if (level == ElevationFilter.Elevated && layers.Highways)
            {
                layer = "highways";
                foreach (var node in plan.Interchanges)
                {
                    if (Hidden(node.Phase))
                    {
                        continue;
                    }
                    WorldXZ point = frame.ToWorldXZ(node.Position);
                    Circle(point, JunctionM, Ramp);
                    inspector.Junction(node, point);
                }
            }
        }

        /// <summary>仅生成对位参考图，方便未加载图纸时先核实正北和购地格。</summary>
        /// <exception cref="ArgumentException">方案的游戏版本或图幅无效。</exception>
        public static OverlayScene BuildCalibration(MapPlan plan, float opacity = LayerVisibility.DefaultOpacity)
        {
            var layers = new LayerVisibility { Opacity = opacity };
            var g = new OverlayGeometry(plan, layers.Opacity);
            g.Calibration();
            return new OverlayScene(
                g.segments,
                g.circles,
                g.inspector,
                g.frame.SpanM);
        }

        /// <summary>共享控制点和立交节点不可倒角内收，否则相交道路会出现缝隙。</summary>
        private HashSet<WorldXZ> Anchors(MapPlan plan)
        {
            var seen = new Dictionary<WorldXZ, RoadFeature>();
            var anchors = new HashSet<WorldXZ>();
            foreach (var node in plan.Interchanges)
            {
                anchors.Add(frame.ToWorldXZ(node.Position));
            }
            foreach (var road in plan.Roads)
            {
                foreach (var point in road.Points)
                {
                    var position = frame.ToWorldXZ(point);
                    // 同一条闭环首尾共点不构成路口，否则接缝不能倒圆。
                    if (seen.TryGetValue(position, out RoadFeature owner) && owner != road)
                    {
                        anchors.Add(position);
                    }
                    seen[position] = road;
                }
            }
            return anchors;
        }

        private static ElevationFilter Grade(string grade, bool metro = false)
        {
            if (grade == "tunnel" || (metro && string.IsNullOrEmpty(grade)))
            {
                return ElevationFilter.Underground;
            }
            if (grade == "elevated")
            {
                return ElevationFilter.Elevated;
            }
            return ElevationFilter.Ground;
        }

        private void RoadGroup(MapPlan plan, HashSet<WorldXZ> anchors, bool highway)
        {
            foreach (RoadFeature road in plan.Roads)
            {
                if ((road.Tier == "highway") != highway || Grade(road.Grade) != elevation)
                {
                    continue;
                }
                var points = RoadCurves.Sample(
                    frame,
                    road.Points,
                    road,
                    anchors,
                    plan.Interchanges);
                // 远期接路与立交也约束本期切向。采样始终使用全图锚点和立交，再筛选绘制和拾取。
                if (Hidden(road.Phase))
                {
                    continue;
                }
                float width = CoordinateFrame.PhysicalRoadWidthM(road);
                detailOnly = road.Tier == "local";
                Route(
                    points,
                    width,
                    CenterM,
                    RoadColors[road.Tier]);
                detailOnly = false;
                inspector.Road(
                    road,
                    elevation,
                    points,
                    width);
            }
        }

        /// <summary>地下只留三条虚线，桥面和地面保留按米计算的实心带。</summary>
        private void Route(
            WorldXZ[] points,
            float width,
            float center,
            int rgb)
        {
            if (points.Length < 2)
            {
                return;
            }
            // 地面支路只保留真实宽度的单带。高架与隧道仍需要护栏和洞口区分层次。
            if (detailOnly && elevation == ElevationFilter.Ground)
            {
                Stroke(
                    points,
                    width,
                    rgb,
                    alpha: LocalAlpha);
                return;
            }
            bool tunnel = elevation == ElevationFilter.Underground;
            if (tunnel)
            {
                center = TunnelCenterM;
            }
            else
            {
                Stroke(
                    points,
                    width,
                    rgb,
                    alpha: BandAlpha);
            }
            Stroke(
                points,
                center,
                rgb,
                dashed: tunnel);
            if (elevation == ElevationFilter.Ground)
            {
                return;
            }

            var color = new OverlayColor(GuardColor, opacity);
            float thickness = GuardM;
            if (tunnel)
            {
                color = new OverlayColor(rgb, opacity);
                thickness = TunnelEdgeM;
            }
            float remaining = PierPitchM;
            float half = width * Half;
            WorldXZ startOffset = default(WorldXZ);
            for (int i = 1; i < points.Length; i++)
            {
                WorldXZ a = points[i - 1];
                WorldXZ b = points[i];
                WorldXZ edge = b.Sub(a);
                float length = edge.Length;
                if (length == 0)
                {
                    continue;
                }
                // 合并共线边后跨度可能很长。分量直接相除可让轴向单位向量精确为 ±1，护栏不漂移。
                WorldXZ direction = new WorldXZ(edge.X / length, edge.Z / length);
                WorldXZ normal = direction.Left;
                if (i == 1)
                {
                    startOffset = normal.Scale(half);
                }
                WorldXZ endOffset = Joint(points, i, normal).Scale(half);
                Line(
                    a.Add(startOffset),
                    b.Add(endOffset),
                    thickness,
                    color,
                    tunnel);
                Line(
                    a.Sub(startOffset),
                    b.Sub(endOffset),
                    thickness,
                    color,
                    tunnel);
                startOffset = endOffset;
                if (tunnel)
                {
                    var portal = normal.Scale((width + PortalExtraM) * Half);
                    if (i == 1)
                    {
                        Bar(
                            a,
                            portal,
                            PortalStrokeM,
                            color);
                    }
                    if (i == points.Length - 1)
                    {
                        Bar(
                            b,
                            portal,
                            PortalStrokeM,
                            color);
                    }
                    continue;
                }
                // 沿完整曲线累计里程，跨采样点保留余量，短弦段也不会漏掉桥墩。
                while (remaining <= length)
                {
                    Bar(
                        a.Add(direction.Scale(remaining)),
                        normal.Scale(half),
                        GuardM,
                        color,
                        isPier: true);
                    remaining += PierPitchM;
                }
                remaining -= length;
            }
        }

        /// <summary>相邻弦段共享护栏端点。急弯限制斜接长度，防止折返时生成尖刺。</summary>
        private static WorldXZ Joint(WorldXZ[] path, int index, WorldXZ normal)
        {
            if (index == path.Length - 1)
            {
                return normal;
            }
            WorldXZ next = path[index + 1].Sub(path[index]);
            if (next.Length == 0)
            {
                return normal;
            }
            WorldXZ sum = normal.Add(next.Left.Scale(1 / next.Length));
            float divisor = normal.Dot(sum);
            if (divisor < Half)
            {
                return normal;
            }
            return sum.Scale(1 / divisor);
        }

        private void Bar(
            WorldXZ center,
            WorldXZ offset,
            float width,
            OverlayColor color,
            bool isPier = false)
        {
            Line(
                center.Sub(offset),
                center.Add(offset),
                width,
                color,
                detail: isPier);
        }

        /// <summary>与网页端共用分片归属规则，旧图只清除末尾括号序号。</summary>
        private static string DistrictKey(ZoneFeature zone)
        {
            if (!string.IsNullOrEmpty(zone.DistrictId))
            {
                return "id:" + zone.DistrictId;
            }
            string name = Regex.Replace(zone.Name ?? "", PartSuffix, "").Trim();
            return zone.Category + ":" + Regex.Replace(name, @"\s+", " ");
        }

        /// <summary>把同片区的共线边投影为有序区间。长边只减去被短边实际覆盖的部分。</summary>
        private void Exterior(
            WorldXZ a,
            WorldXZ b,
            WorldXZ[] polygon,
            List<WorldXZ[]> parts,
            OverlayColor color)
        {
            float span = b.Sub(a).Length;
            float epsilon = SeamTolerance * frame.SpanM / CoordinateFrame.UnitsPerMap;
            if (span <= epsilon)
            {
                return;
            }

            WorldXZ axis = b.Sub(a).Scale(1f / span);
            var cuts = new List<KeyValuePair<float, float>>();
            foreach (var other in parts)
            {
                if (other == polygon)
                {
                    continue;
                }
                WorldXZ u = other[other.Length - 1].Sub(a);
                foreach (var point in other)
                {
                    WorldXZ v = point.Sub(a);
                    if (Math.Abs(axis.Left.Dot(u)) <= epsilon && Math.Abs(axis.Left.Dot(v)) <= epsilon)
                    {
                        float from = Math.Max(0f, Math.Min(u.Dot(axis), v.Dot(axis)));
                        float to = Math.Min(span, Math.Max(u.Dot(axis), v.Dot(axis)));
                        if (to - from > epsilon)
                        {
                            cuts.Add(new KeyValuePair<float, float>(from, to));
                        }
                    }
                    u = v;
                }
            }
            cuts.Sort((x, y) => x.Key.CompareTo(y.Key));
            float cursor = 0;
            foreach (var cut in cuts)
            {
                if (cut.Key > cursor + epsilon)
                {
                    Line(
                        a.Add(axis.Scale(cursor)),
                        a.Add(axis.Scale(cut.Key)),
                        ZoneM,
                        color);
                }
                cursor = Math.Max(cursor, cut.Value);
            }
            if (span > cursor + epsilon)
            {
                Line(
                    a.Add(axis.Scale(cursor)),
                    b,
                    ZoneM,
                    color);
            }
        }

        /// <summary>用整片区的世界投影范围计算一次排线节距和相位，避免切缝两侧斜纹错位。</summary>
        private void District(List<WorldXZ[]> parts, int rgb)
        {
            float min = float.MaxValue;
            float max = float.MinValue;
            var color = new OverlayColor(rgb, opacity);
            foreach (var polygon in parts)
            {
                WorldXZ a = polygon[polygon.Length - 1];
                foreach (WorldXZ p in polygon)
                {
                    min = Math.Min(min, p.X - p.Z);
                    max = Math.Max(max, p.X - p.Z);
                    if (parts.Count > 1)
                    {
                        Exterior(
                            a,
                            p,
                            polygon,
                            parts,
                            color);
                    }
                    a = p;
                }
                if (parts.Count == 1)
                {
                    Stroke(
                        polygon,
                        ZoneM,
                        rgb,
                        closed: true);
                }
            }
            int count = Math.Min(MaxHatches, Math.Max(1,
                (int)Math.Ceiling((max - min) / (HatchPitchM * Math.Sqrt(2)))));
            foreach (var polygon in parts)
            {
                Hatch(
                    polygon,
                    rgb,
                    min,
                    (max - min) / count,
                    count);
            }
        }

        /// <summary>在 x-z 常量线上做半开边相交测试，顶点只计一次，凹多边形的空隙不填色。</summary>
        private void Hatch(
            WorldXZ[] polygon,
            int rgb,
            float min,
            float pitch,
            int count)
        {
            var color = new OverlayColor(rgb, opacity * HatchAlpha);
            var hits = new List<float>();
            int budget = MaxHatches;
            for (int i = 0; i < count && budget > 0; i++)
            {
                float scan = min + pitch * (i + Half);
                hits.Clear();
                WorldXZ a = polygon[polygon.Length - 1];
                foreach (WorldXZ b in polygon)
                {
                    float u = a.X - a.Z;
                    float v = b.X - b.Z;
                    if ((u > scan) != (v > scan))
                    {
                        hits.Add(a.X + (b.X - a.X) * ((scan - u) / (v - u)));
                    }
                    a = b;
                }
                hits.Sort();
                for (int j = 1; j < hits.Count && budget > 0; j += 2)
                {
                    Line(
                        new WorldXZ(hits[j - 1], hits[j - 1] - scan),
                        new WorldXZ(hits[j], hits[j] - scan),
                        HatchWidthM,
                        color,
                        detail: true);
                    budget--;
                }
            }
        }

        /// <summary>分区与资产共用边界坐标，超出范围的资产按原尺寸加警示虚线。</summary>
        private void Zones(MapPlan plan)
        {
            layer = "zones";
            var groups = new Dictionary<string, List<WorldXZ[]>>();
            var polygons = new Dictionary<ZoneFeature, WorldXZ[]>();
            foreach (var zone in plan.Zones)
            {
                if (Hidden(zone.Phase))
                {
                    continue;
                }
                WorldXZ[] polygon = Array.ConvertAll(zone.Polygon, frame.ToWorldXZ);
                string key = DistrictKey(zone);
                if (!groups.TryGetValue(key, out List<WorldXZ[]> parts))
                {
                    parts = new List<WorldXZ[]>();
                    groups.Add(key, parts);

                }
                parts.Add(polygon);
                polygons.Add(zone, polygon);
            }
            foreach (var zone in plan.Zones)
            {
                if (Hidden(zone.Phase))
                {
                    continue;
                }
                string key = DistrictKey(zone);
                if (groups.TryGetValue(key, out List<WorldXZ[]> parts))
                {
                    // 先画片区，再画设施外框，避免斜纹盖住施工警示线。
                    District(parts, ZoneColors[zone.Category]);
                    groups.Remove(key);
                }
                WorldXZ[] polygon = polygons[zone];
                var seat = new AssetFootprints(polygon);
                inspector.Zone(zone, polygon, seat);
                var outline = seat.Place(
                    plan,
                    frame,
                    zone.Category,
                    out bool fits);
                if (outline == null)
                {
                    continue;
                }
                int color = White;
                if (!fits)
                {
                    color = Warning;
                }
                Stroke(
                    outline,
                    AssetM,
                    color,
                    closed: true,
                    dashed: !fits);
            }
        }

        /// <summary>曲线穿过所有站点，地铁未指定敷设方式时按地下线处理。</summary>
        private void Transit(MapPlan plan)
        {
            layer = "transit";
            foreach (var line in plan.Transit)
            {
                if (Hidden(line.Phase))
                {
                    continue;
                }
                int color = TransitColors[line.Mode];
                if (Grade(line.Grade, line.Mode == "metro") != elevation)
                {
                    continue;
                }
                var points = RoadCurves.Sample(
                    frame,
                    line.Stops,
                    null,
                    null);
                Route(
                    points,
                    TransitBandM,
                    TransitM,
                    color);
                inspector.Transit(
                    line,
                    elevation,
                    points,
                    frame);
                foreach (Point2D stop in FilterTransitStopMarkers(line, plan.Landmarks))
                {
                    Circle(frame.ToWorldXZ(stop), StopM, color);
                }
            }
        }

        private static List<Point2D> FilterTransitStopMarkers(TransitFeature line, LandmarkFeature[] landmarks)
        {
            var result = new List<Point2D>();
            if (line.Stops == null || line.Stops.Length == 0)
            {
                return result;
            }

            const double railLandmarkRadius = 24.0;
            const double minUrbanStopSpacing = 14.0;
            bool isRail = line.Mode == "train" || line.Mode == "freight_rail";
            if (isRail && landmarks != null && landmarks.Length > 0)
            {
                var railHubs = new List<LandmarkFeature>();
                foreach (var mark in landmarks)
                {
                    if (mark.Kind == "train_station"
                        || mark.Kind == "freight_station"
                        || mark.Kind == "transit_hub"
                        || mark.Kind == "port"
                        || mark.Kind == "airport")
                    {
                        railHubs.Add(mark);
                    }
                }
                if (railHubs.Count > 0)
                {
                    var picked = new HashSet<int>();
                    foreach (var hub in railHubs)
                    {
                        int bestIndex = -1;
                        double bestDistance = railLandmarkRadius;
                        for (int i = 0; i < line.Stops.Length; i++)
                        {
                            double dx = line.Stops[i].X - hub.Position.X;
                            double dy = line.Stops[i].Y - hub.Position.Y;
                            double dist = Math.Sqrt(dx * dx + dy * dy);
                            if (dist <= bestDistance)
                            {
                                bestDistance = dist;
                                bestIndex = i;
                            }
                        }
                        if (bestIndex >= 0)
                        {
                            picked.Add(bestIndex);
                        }
                    }
                    for (int i = 0; i < line.Stops.Length; i++)
                    {
                        if (picked.Contains(i))
                        {
                            result.Add(line.Stops[i]);
                        }
                    }
                    return result;
                }
            }

            result.Add(line.Stops[0]);
            for (int i = 1; i < line.Stops.Length; i++)
            {
                Point2D prev = result[result.Count - 1];
                double dx = line.Stops[i].X - prev.X;
                double dy = line.Stops[i].Y - prev.Y;
                if (Math.Sqrt(dx * dx + dy * dy) >= minUrbanStopSpacing)
                {
                    result.Add(line.Stops[i]);
                }
            }
            return result;
        }

        private void Notes(MapPlan plan)
        {
            layer = "notes";
            foreach (var pin in plan.Notes)
            {
                if (Hidden(pin.Phase))
                {
                    continue;
                }
                inspector.Note(pin, frame.ToWorldXZ(pin.Position));
                Cross(
                    frame.ToWorldXZ(pin.Position),
                    NoteM,
                    CenterM,
                    Note);
            }
            foreach (var mark in plan.Landmarks)
            {
                if (Hidden(mark.Phase))
                {
                    continue;
                }
                inspector.Mark(mark, frame.ToWorldXZ(mark.Position));
                Cross(
                    frame.ToWorldXZ(mark.Position),
                    LandmarkM,
                    CenterM,
                    LandmarkColors[mark.Kind]);
            }
        }

        /// <summary>外框只画一次，内部每条购地边线贯穿图幅；北箭头指向世界正 Z。</summary>
        private void Calibration()
        {
            layer = "calibration";
            float span = frame.SpanM;
            float h = span / 2;
            var white = new OverlayColor(White, opacity);
            var grid = new OverlayColor(White, opacity * GridAlpha);
            for (int i = 1; i < frame.Tiles; i++)
            {
                float at = i * span / frame.Tiles - h;
                Line(
                    new WorldXZ(at, -h),
                    new WorldXZ(at, h),
                    GridM,
                    grid);
                Line(
                    new WorldXZ(-h, at),
                    new WorldXZ(h, at),
                    GridM,
                    grid);
            }
            var corners = new[]
            {
                new WorldXZ(-h, h),
                new WorldXZ(h, h),
                new WorldXZ(h, -h),
                new WorldXZ(-h, -h)
            };
            Stroke(
                corners,
                BorderM,
                White,
                closed: true);
            foreach (WorldXZ p in corners)
            {
                float dx = Math.Sign(p.X) * BracketRatio * span;
                float dz = Math.Sign(p.Z) * BracketRatio * span;
                Line(
                    p,
                    new WorldXZ(p.X - dx, p.Z),
                    BracketM,
                    white);
                Line(
                    p,
                    new WorldXZ(p.X, p.Z - dz),
                    BracketM,
                    white);
            }
            Cross(
                default(WorldXZ),
                span * CrossRatio,
                BorderM,
                White);
            Circle(default(WorldXZ), span * RingRatio, White);
            var arrow = new[]
            {
                frame.ToWorldXZ(new Point2D(CoordinateFrame.UnitsPerMap / 2, NorthTop)),
                frame.ToWorldXZ(new Point2D(CoordinateFrame.UnitsPerMap / 2 + NorthHalf, NorthTop + NorthHeight)),
                frame.ToWorldXZ(new Point2D(CoordinateFrame.UnitsPerMap / 2 - NorthHalf, NorthTop + NorthHeight))
            };
            Stroke(
                arrow,
                BorderM,
                North,
                closed: true);
        }

        private void Cross(
            WorldXZ p,
            float half,
            float width,
            int rgb)
        {
            var color = new OverlayColor(rgb, opacity);
            Line(
                new WorldXZ(p.X - half, p.Z),
                new WorldXZ(p.X + half, p.Z),
                width,
                color);
            Line(
                new WorldXZ(p.X, p.Z - half),
                new WorldXZ(p.X, p.Z + half),
                width,
                color);
        }

        private void Stroke(
            WorldXZ[] points,
            float width,
            int rgb,
            bool closed = false,
            bool dashed = false,
            float alpha = 1f)
        {
            var color = new OverlayColor(rgb, opacity * alpha);
            int last = points.Length - 1;
            for (int i = 0; i < last; i++)
            {
                Line(
                    points[i],
                    points[i + 1],
                    width,
                    color,
                    dashed);
            }
            if (closed)
            {
                Line(
                    points[last],
                    points[0],
                    width,
                    color,
                    dashed);
            }
        }

        private void Line(
            WorldXZ a,
            WorldXZ b,
            float width,
            OverlayColor color,
            bool dashed = false,
            bool detail = false)
        {
            if (a.X == b.X && a.Z == b.Z)
            {
                return;
            }
            segments.Add(new OverlaySegment
            {
                Start = a,
                End = b,
                WidthM = width,
                Color = color,
                Elevation = elevation,
                Layer = layer,
                DetailOnly = detailOnly || detail,
                Dashed = dashed
            });
        }

        private void Circle(WorldXZ p, float radius, int rgb)
        {
            circles.Add(new OverlayCircle
            {
                BeforeSegment = segments.Count,
                Center = p,
                RadiusM = radius,
                Color = new OverlayColor(rgb, opacity),
                Elevation = elevation,
                Layer = layer
            });
        }
    }
}
