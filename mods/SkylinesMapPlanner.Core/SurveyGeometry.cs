using System;
using System.Collections.Generic;

namespace SkylinesMapPlanner.Core
{
    /// <summary>两代游戏共用测绘方向、曲线采样和图幅裁剪，避免外部连接沿地图边缘折返。</summary>
    internal sealed class SurveyGeometry
    {
        // 直线只需两个端点。每段最多切成八弦，防止大型城市按米采样产生海量重复点。
        private const int MaxChords = 8;
        private const float ToleranceM = 1f;
        private const float Half = 0.5f;
        private const int CubicCoefficient = 3;
        private readonly CoordinateFrame frame;
        private readonly int side;
        private readonly IList<MapExportLine> lines;
        private readonly List<Point2D> points = new List<Point2D>(MaxChords + 1);

        internal SurveyGeometry(MapExportInput input)
        {
            float span = CoordinateFrame.Cs2SpanM;
            if (input.GameVersion == "cs1")
            {
                span = CoordinateFrame.Cs1SpanM;
            }
            frame = new CoordinateFrame(new MapPlan
            {
                GameVersion = input.GameVersion,
                MapSizeKm = span / CoordinateFrame.MetresPerKm
            });
            side = input.Side;
            lines = input.Lines;
        }

        /// <summary>两端像素均落在图幅边界，行号增加时 Z 减小，首行指向正北。</summary>
        internal WorldXZ Position(int index)
        {
            float x = (float)(index % side) / (side - 1);
            float y = (float)(index / side) / (side - 1);
            return new WorldXZ((x - Half) * frame.SpanM, (Half - y) * frame.SpanM);
        }

        /// <summary>根据控制点偏离弦线的距离选择点数，每段原生网络至少保留首尾接点。</summary>
        internal void AddCurve(
            string transport,
            float width,
            WorldXZ a,
            WorldXZ b,
            WorldXZ c,
            WorldXZ d)
        {
            WorldXZ chord = d.Sub(a);
            float length = chord.Length;
            if (length == 0)
            {
                return;
            }
            WorldXZ normal = chord.Left.Scale(1 / length);
            float bend = Math.Max(Math.Abs(b.Sub(a).Dot(normal)), Math.Abs(c.Sub(a).Dot(normal)));
            int steps = Math.Max(1, Math.Min(MaxChords, (int)Math.Ceiling(Math.Sqrt(bend / ToleranceM))));
            WorldXZ previous = a;
            for (int i = 1; i <= steps; i++)
            {
                float t = (float)i / steps;
                float u = 1 - t;
                WorldXZ next = a.Scale(u * u * u)
                    .Add(b.Scale(CubicCoefficient * t * u * u))
                    .Add(c.Scale(CubicCoefficient * t * t * u))
                    .Add(d.Scale(t * t * t));
                if (!AppendClipped(previous, next))
                {
                    Flush(transport, width);
                }
                previous = next;
            }
            Flush(transport, width);
        }

        /// <summary>在世界平面先求弦线与正方形的交点，不能把边界外的整条线压到图框上。</summary>
        private bool AppendClipped(WorldXZ a, WorldXZ b)
        {
            WorldXZ delta = b.Sub(a);
            float start = 0;
            float end = 1;
            if (!ClipAxis(
                a.X,
                delta.X,
                ref start,
                ref end) || !ClipAxis(
                a.Z,
                delta.Z,
                ref start,
                ref end) || start >= end)
            {
                return false;
            }
            if (points.Count == 0)
            {
                points.Add(Normalize(a.Add(delta.Scale(start))));
            }
            points.Add(Normalize(a.Add(delta.Scale(end))));
            return end >= 1;
        }

        private bool ClipAxis(
            float at,
            float delta,
            ref float start,
            ref float end)
        {
            float limit = frame.SpanM * Half;
            if (delta == 0)
            {
                return Math.Abs(at) <= limit;
            }
            float first = (-limit - at) / delta;
            float last = (limit - at) / delta;
            start = Math.Max(start, Math.Min(first, last));
            end = Math.Min(end, Math.Max(first, last));
            return start < end;
        }

        private Point2D Normalize(WorldXZ position)
        {
            Point2D point = frame.FromWorldXZ(position);
            return new Point2D(
                Math.Min(CoordinateFrame.UnitsPerMap, Math.Max(0, point.X)),
                Math.Min(CoordinateFrame.UnitsPerMap, Math.Max(0, point.Y)));
        }

        private void Flush(string transport, float width)
        {
            if (points.Count < 2)
            {
                return;
            }
            var line = new MapExportLine { Transport = transport, Points = points.ToArray() };
            if (width > 0 && width <= MapSurveyExport.MaxWidthM)
            {
                line.Width = width;
            }
            lines.Add(line);
            points.Clear();
        }
    }
}
