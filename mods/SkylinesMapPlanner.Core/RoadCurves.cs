using System;
using System.Collections.Generic;

namespace SkylinesMapPlanner.Core
{
    /// <summary>在等比例世界平面上离散道路和轨交，避免屏幕缩放改变弯道形状。</summary>
    internal static class RoadCurves
    {
        private const float HighwayRadius = 72f;
        private const float ArterialRadius = 34f;
        private const float CollectorRadius = 15f;
        private const float LocalRadius = 6f;
        private const float AnchorTolerance = 0.5f;
        private const float ShortBlock = 36f;
        private const double RightAngle = Math.PI / 2;
        private const double OrthogonalTolerance = Math.PI / 18;
        private const float DeckScale = 0.96f;
        private const float MinScale = 0.72f;
        private const float MaxScale = 1.55f;
        private const float HighwayDeck = 4.6f;
        private const float ArterialDeck = 3f;
        private const float CollectorDeck = 2.2f;
        private const float LocalDeck = 1.5f;
        private const float HighwayLanes = 6f;
        private const float ArterialLanes = 4f;
        private const float StreetLanes = 2f;
        private const float MaxTrim = 0.45f;
        private const double MinTurn = 0.001;
        private const double MaxTurn = Math.PI * 5 / 6;
        private const double ArcStep = Math.PI / 24;
        private const float SampleSpacingM = 48f;
        private const float LocalSpacingM = 64f;
        private const float StraightM = 0.05f;
        private const float CurveErrorM = 0.3f;
        private const float SimplifyM = 0.5f;
        private const int MaxDepth = 10;
        private const float Half = 0.5f;
        private const float HandleRatio = 1f / 3f;

        /// <summary>去除连续重合点后给闭环补周期邻点，避免首尾接缝。</summary>
        internal static WorldXZ[] Sample(
            CoordinateFrame frame,
            Point2D[] points,
            RoadFeature road,
            HashSet<WorldXZ> fixedPoints,
            InterchangeNode[] nodes = null)
        {
            var path = new List<WorldXZ>();
            foreach (var point in points)
            {
                WorldXZ p = frame.ToWorldXZ(point);
                if (path.Count == 0 || !p.Equals(path[path.Count - 1]))
                {
                    path.Add(p);
                }
            }
            bool spline = road == null || road.Curve == "spline" || (road.Scenic && road.Curve == null);
            if (nodes != null && nodes.Length > 0)
            {
                AddJunctions(
                    frame,
                    path,
                    nodes,
                    fixedPoints,
                    spline);
            }
            if (path.Count <= 2)
            {
                return path.ToArray();
            }
            bool closed = path[0].Equals(path[path.Count - 1]);
            int end = path.Count - 1;
            var result = new List<WorldXZ>();
            if (spline)
            {
                WorldXZ before = path[0].Scale(2).Sub(path[1]);
                WorldXZ after = path[end].Scale(2).Sub(path[end - 1]);
                if (closed)
                {
                    before = path[end - 1];
                    after = path[1];
                }
                path.Insert(0, before);
                path.Add(after);
                float spacing = SampleSpacingM;
                if (road == null)
                {
                    // 站点不能因相邻区间共线而消失，轨交调用方没有提供道路锚点集。
                    fixedPoints = new HashSet<WorldXZ>(path);
                }
                else if (road.Tier == "local")
                {
                    spacing = LocalSpacingM;
                }
                for (int i = 1; i <= end; i++)
                {
                    Spline(
                        result,
                        path,
                        i,
                        spacing,
                        frame.SpanM * Half,
                        closed);
                }
                result.Add(path[end + 1]);
                return Simplify(result, fixedPoints);
            }

            float unit = frame.SpanM / CoordinateFrame.UnitsPerMap;
            float radius = Radius(road.Tier) * unit;
            float deck = DeckWidth(road) * unit;
            if (!closed)
            {
                result.Add(path[0]);
            }
            else
            {
                path.Insert(0, path[end - 1]);
                end++;
            }
            for (int i = 1; i < end; i++)
            {
                if (fixedPoints.Contains(path[i]))
                {
                    result.Add(path[i]);
                    continue;
                }
                float available = Math.Min(
                    path[i].Sub(path[i - 1]).Length,
                    path[i + 1].Sub(path[i]).Length);
                Fillet(
                    result,
                    path,
                    i,
                    radius,
                    deck,
                    road.Tier == "collector" && available <= ShortBlock * unit);
            }
            if (closed)
            {
                result.Add(result[0]);
            }
            else
            {
                result.Add(path[end]);
            }
            return Simplify(result, fixedPoints);
        }

        /// <summary>按原弦里程插入样条立交，邻近原控制点时只固定原点，避免两端路口错位。</summary>
        private static void AddJunctions(
            CoordinateFrame frame,
            List<WorldXZ> path,
            InterchangeNode[] nodes,
            HashSet<WorldXZ> anchors,
            bool spline)
        {
            float tolerance = AnchorTolerance * frame.SpanM / CoordinateFrame.UnitsPerMap;
            var hits = new List<WorldXZ>();
            // 从末尾向前插入，后续检测仍以未弯曲的原始控制段为准。
            for (int i = path.Count - 1; i > 0; i--)
            {
                WorldXZ a = path[i - 1];
                WorldXZ b = path[i];
                hits.Clear();
                foreach (var node in nodes)
                {
                    WorldXZ p = frame.ToWorldXZ(node.Position);
                    float start = p.Sub(a).Length;
                    float end = p.Sub(b).Length;
                    if (start <= tolerance)
                    {
                        anchors.Add(a);
                    }
                    if (end <= tolerance)
                    {
                        anchors.Add(b);
                    }
                    if (spline && start > tolerance && end > tolerance &&
                        DistanceSquared(p, a, b) <= tolerance * tolerance && !hits.Contains(p))
                    {
                        hits.Add(p);
                    }
                }
                if (hits.Count > 0)
                {
                    hits.Sort((p, q) => p.Sub(a).Length.CompareTo(q.Sub(a).Length));
                    path.InsertRange(i, hits);
                }
            }
        }

        /// <summary>沿用网页白模的内弯净空门槛，避免同一路口一端倒角、另一端保留直角。</summary>
        private static float DeckWidth(RoadFeature road)
        {
            float width = LocalDeck;
            float lanes = StreetLanes;
            switch (road.Tier)
            {
                case "highway":
                    width = HighwayDeck;
                    lanes = HighwayLanes;
                    break;
                case "arterial":
                    width = ArterialDeck;
                    lanes = ArterialLanes;
                    break;
                case "collector":
                    width = CollectorDeck;
                    break;
            }
            float scale = (float)Math.Sqrt(CoordinateFrame.LaneCount(road) / lanes);
            return width * Math.Min(MaxScale, Math.Max(MinScale, scale)) * DeckScale;
        }

        private static float Radius(string tier)
        {
            switch (tier)
            {
                case "highway": return HighwayRadius;
                case "arterial": return ArterialRadius;
                case "collector": return CollectorRadius;
                default: return LocalRadius;
            }
        }

        /// <summary>将向心 Catmull-Rom 的端点切向换成等价三次贝塞尔控制柄，保留非均匀节点的形状。</summary>
        private static void Spline(
            List<WorldXZ> output,
            List<WorldXZ> path,
            int i,
            float spacing,
            float bound,
            bool closed)
        {
            WorldXZ a = path[i - 1];
            WorldXZ b = path[i];
            WorldXZ c = path[i + 1];
            WorldXZ d = path[i + 2];
            WorldXZ chord = c.Sub(b);
            float bc = (float)Math.Sqrt(chord.Length);
            WorldXZ left = chord.Scale(HandleRatio);
            WorldXZ right = left;
            if (closed || i > 1)
            {
                left = Handle(
                    b,
                    b.Sub(a),
                    chord,
                    bc,
                    bound);
            }
            if (closed || i + 2 < path.Count - 1)
            {
                right = Handle(
                    c,
                    c.Sub(d),
                    b.Sub(c),
                    bc,
                    bound).Scale(-1);
            }
            Subdivide(
                output,
                b,
                b.Add(left),
                c.Sub(right),
                c,
                spacing,
                MaxDepth);
        }

        /// <summary>同时限制相邻两侧控制柄，保留闭环公共切向。世界坐标原点在图心，两个轴的可用区间均为正负半幅。</summary>
        private static WorldXZ Handle(
            WorldXZ point,
            WorldXZ neighbor,
            WorldXZ chord,
            float interval,
            float bound)
        {
            float adjacent = (float)Math.Sqrt(neighbor.Length);
            float weight = HandleRatio / (adjacent + interval);
            WorldXZ handle = neighbor.Scale(interval * interval * weight / adjacent).Add(chord.Scale(adjacent * weight));
            float ratio = interval / adjacent;
            return new WorldXZ(
                ClampHandle(
                    point.X,
                    handle.X,
                    bound,
                    ratio),
                ClampHandle(
                    point.Z,
                    handle.Z,
                    bound,
                    ratio));
        }

        /// <summary>对边界处的手柄分量限幅，不能在采样后逐点截断曲线。</summary>
        private static float ClampHandle(
            float coordinate,
            float delta,
            float bound,
            float ratio)
        {
            float low = coordinate + bound;
            float high = bound - coordinate;
            return Math.Max(Math.Max(-high * ratio, -low), Math.Min(delta, Math.Min(low * ratio, high)));
        }

        /// <summary>同时检查两个控制柄，避免 S 弯中点恰在弦线上而被当成直线。凸包限制每次近似的误差。</summary>
        private static void Subdivide(
            List<WorldXZ> output,
            WorldXZ a,
            WorldXZ b,
            WorldXZ c,
            WorldXZ d,
            float spacing,
            int depth)
        {
            float error = Math.Max(DistanceSquared(b, a, d), DistanceSquared(c, a, d));
            WorldXZ chord = d.Sub(a);
            if (depth == 0 || error <= StraightM * StraightM ||
                (error <= CurveErrorM * CurveErrorM && chord.Dot(chord) <= spacing * spacing))
            {
                output.Add(a);
                return;
            }
            WorldXZ ab = a.Add(b).Scale(Half);
            WorldXZ bc = b.Add(c).Scale(Half);
            WorldXZ cd = c.Add(d).Scale(Half);
            WorldXZ left = ab.Add(bc).Scale(Half);
            WorldXZ right = bc.Add(cd).Scale(Half);
            WorldXZ center = left.Add(right).Scale(Half);
            Subdivide(
                output,
                a,
                ab,
                left,
                center,
                spacing,
                depth - 1);
            Subdivide(
                output,
                center,
                right,
                cd,
                d,
                spacing,
                depth - 1);
        }

        /// <summary>使用有限线段距离，不能把共线折返或闭环首尾之间的控制点误删。</summary>
        private static float DistanceSquared(WorldXZ p, WorldXZ a, WorldXZ b)
        {
            WorldXZ chord = b.Sub(a);
            WorldXZ delta = p.Sub(a);
            float length = chord.Dot(chord);
            if (length > 0)
            {
                float t = Math.Min(1f, Math.Max(0f, delta.Dot(chord) / length));
                delta = delta.Sub(chord.Scale(t));
            }
            return delta.Dot(delta);
        }

        /// <summary>先在共享锚点切开，再迭代保留距整段弦线最远的拐点，避免逐点删除造成累计漂移。</summary>
        private static WorldXZ[] Simplify(List<WorldXZ> path, HashSet<WorldXZ> fixedPoints)
        {
            var result = new List<WorldXZ> { path[0] };
            var ends = new Stack<int>();
            int start = 0;
            for (int i = 1; i < path.Count; i++)
            {
                if (i != path.Count - 1 && !fixedPoints.Contains(path[i]))
                {
                    continue;
                }
                ends.Push(i);
                while (ends.Count > 0)
                {
                    int end = ends.Peek();
                    int split = Furthest(path, start, end);
                    if (split > start)
                    {
                        ends.Push(split);
                        continue;
                    }
                    result.Add(path[end]);
                    start = ends.Pop();
                }
            }
            return result.ToArray();
        }

        private static int Furthest(List<WorldXZ> path, int start, int end)
        {
            float max = SimplifyM * SimplifyM;
            int split = start;
            for (int i = start + 1; i < end; i++)
            {
                float distance = DistanceSquared(path[i], path[start], path[end]);
                if (distance > max)
                {
                    max = distance;
                    split = i;
                }
            }
            return split;
        }

        /// <summary>按切距确定圆心，给相邻转角留出足够直线，近折返处保留控制点。</summary>
        private static void Fillet(
            List<WorldXZ> output,
            List<WorldXZ> path,
            int i,
            float radius,
            float deck,
            bool shortCollector)
        {
            WorldXZ b = path[i];
            WorldXZ u = b.Sub(path[i - 1]);
            WorldXZ v = path[i + 1].Sub(b);
            double turn = Math.Atan2(u.Left.Dot(v), u.Dot(v));
            double angle = Math.Abs(turn);
            if (angle < MinTurn || angle >= MaxTurn ||
                (shortCollector && Math.Abs(angle - RightAngle) <= OrthogonalTolerance))
            {
                output.Add(b);
                return;
            }
            float tangent = (float)Math.Tan(angle / 2);
            float trim = Math.Min(radius * tangent, Math.Min(u.Length, v.Length) * MaxTrim);
            if (trim / tangent <= deck)
            {
                output.Add(b);
                return;
            }
            u = u.Scale(1 / u.Length);
            WorldXZ entry = b.Sub(u.Scale(trim));
            WorldXZ offset = u.Left.Scale(Math.Sign(turn) * trim / tangent);
            WorldXZ center = entry.Add(offset);
            int steps = (int)Math.Ceiling(angle / ArcStep);
            for (int k = 0; k <= steps; k++)
            {
                double a = turn * k / steps;
                output.Add(center.Sub(offset.Scale((float)Math.Cos(a))).Sub(offset.Left.Scale((float)Math.Sin(a))));
            }
        }
    }
}
