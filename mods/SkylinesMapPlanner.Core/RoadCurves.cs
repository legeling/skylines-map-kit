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
        private const float MaxTrim = 0.45f;
        private const double MinTurn = 0.001;
        private const double MaxTurn = Math.PI * 5 / 6;
        private const double ArcStep = Math.PI / 24;
        private const float SampleSpacingM = 32f;
        private const int MinSamples = 8;
        private const int MaxSamples = 128;

        /// <summary>去除连续重合点后给闭环补周期邻点，避免首尾接缝。</summary>
        internal static WorldXZ[] Sample(
            CoordinateFrame frame,
            Point2D[] points,
            RoadFeature road,
            HashSet<WorldXZ> fixedPoints)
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
            if (path.Count <= 2)
            {
                return path.ToArray();
            }
            bool closed = path[0].Equals(path[path.Count - 1]);
            int end = path.Count - 1;
            var result = new List<WorldXZ>();
            bool spline = road == null || road.Curve == "spline" || (road.Scenic && road.Curve == null);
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
                for (int i = 1; i <= end; i++)
                {
                    Spline(result, path, i);
                }
                result.Add(path[end + 1]);
                return result.ToArray();
            }

            float radius = Radius(road.Tier) * frame.SpanM / CoordinateFrame.UnitsPerMap;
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
                Fillet(
                    result,
                    path,
                    i,
                    radius);
            }
            if (closed)
            {
                result.Add(result[0]);
            }
            else
            {
                result.Add(path[end]);
            }
            return result.ToArray();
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

        /// <summary>向心 Catmull-Rom 的节点间隔取弦长平方根，非等距控制点也能平滑过渡。</summary>
        private static void Spline(List<WorldXZ> output, List<WorldXZ> path, int i)
        {
            WorldXZ a = path[i - 1];
            WorldXZ b = path[i];
            WorldXZ c = path[i + 1];
            WorldXZ d = path[i + 2];
            float length = c.Sub(b).Length;
            float ab = (float)Math.Sqrt(b.Sub(a).Length);
            float bc = (float)Math.Sqrt(length);
            float cd = (float)Math.Sqrt(d.Sub(c).Length);
            int steps = Math.Max(MinSamples, Math.Min(MaxSamples, (int)Math.Ceiling(length / SampleSpacingM)));
            for (int j = 0; j < steps; j++)
            {
                float t = bc * j / steps;
                WorldXZ p = Mix(a, b, (t + ab) / ab);
                WorldXZ q = Mix(b, c, t / bc);
                WorldXZ r = Mix(c, d, (t - bc) / cd);
                WorldXZ left = Mix(p, q, (t + ab) / (ab + bc));
                WorldXZ right = Mix(q, r, t / (bc + cd));
                output.Add(Mix(left, right, t / bc));
            }
        }

        private static WorldXZ Mix(WorldXZ a, WorldXZ b, float t)
        {
            return a.Scale(1 - t).Add(b.Scale(t));
        }

        /// <summary>按切距确定圆心，给相邻转角留出足够直线，近折返处保留控制点。</summary>
        private static void Fillet(
            List<WorldXZ> output,
            List<WorldXZ> path,
            int i,
            float radius)
        {
            WorldXZ b = path[i];
            WorldXZ u = b.Sub(path[i - 1]);
            WorldXZ v = path[i + 1].Sub(b);
            double turn = Math.Atan2(u.Left.Dot(v), u.Dot(v));
            double angle = Math.Abs(turn);
            if (angle < MinTurn || angle >= MaxTurn)
            {
                output.Add(b);
                return;
            }
            float tangent = (float)Math.Tan(angle / 2);
            float trim = Math.Min(radius * tangent, Math.Min(u.Length, v.Length) * MaxTrim);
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
