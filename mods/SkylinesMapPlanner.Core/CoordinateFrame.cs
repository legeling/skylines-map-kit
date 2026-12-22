using System;

namespace SkylinesMapPlanner.Core
{
    /// <summary>Unity 水平面上的米制位置，高程由各游戏单独采样。</summary>
    public struct WorldXZ
    {
        public readonly float X;
        public readonly float Z;

        /// <summary>保存向东和向北的两个分量。</summary>
        public WorldXZ(float x, float z)
        {
            X = x;
            Z = z;
        }

        internal WorldXZ Add(WorldXZ v) { return new WorldXZ(X + v.X, Z + v.Z); }
        internal WorldXZ Sub(WorldXZ v) { return new WorldXZ(X - v.X, Z - v.Z); }
        internal WorldXZ Scale(float k) { return new WorldXZ(X * k, Z * k); }
        internal float Dot(WorldXZ v) { return X * v.X + Z * v.Z; }
        internal float Length { get { return (float)Math.Sqrt(Dot(this)); } }
        internal WorldXZ Left { get { return new WorldXZ(-Z, X); } }
    }

    /// <summary>对应 scale.ts 的图幅、购地和道路尺度，坐标原点位于世界中心。</summary>
    public sealed class CoordinateFrame
    {
        public const int UnitsPerMap = 1000;
        public const int MetresPerKm = 1000;
        public const float CellM = 8f;
        public const int Cs1Tiles = 9;
        public const int Cs2Tiles = 23;
        public const float Cs1SpanM = 17280f;
        public const float Cs2SpanM = 14336f;
        public const double MinSizeKm = 0.1;
        public const double MaxSizeKm = 1000;
        private const float Half = 0.5f;
        private const float LaneM = 4f;
        private const float StreetEdgeM = 8f;
        private const float CarriagewayEdgeM = 4f;
        private const float MedianM = 4f;
        private const int Directions = 2;
        private const int HighwayLanes = 6;
        private const int ArterialLanes = 4;
        private const int StreetLanes = 2;

        public readonly float SpanM;
        public readonly int Tiles;

        /// <summary>以工程的实际图幅换算，允许自定义尺寸地图。</summary>
        /// <exception cref="ArgumentException">游戏或图幅超出规划协议。</exception>
        public CoordinateFrame(MapPlan plan)
        {
            if (!(plan.MapSizeKm >= MinSizeKm && plan.MapSizeKm <= MaxSizeKm))
            {
                throw new ArgumentException("mapSizeKm 超出范围");
            }
            SpanM = plan.MapSizeKm * MetresPerKm;
            switch (plan.GameVersion)
            {
                case "cs1": Tiles = Cs1Tiles; break;
                case "cs2": Tiles = Cs2Tiles; break;
                default: throw new ArgumentException("未知 gameVersion");
            }
        }

        /// <summary>规划画布向下是南方，因此要将 Y 翻转为正北方向的 Z。</summary>
        public WorldXZ ToWorldXZ(Point2D point)
        {
            return new WorldXZ(
                (point.X / UnitsPerMap - Half) * SpanM,
                (Half - point.Y / UnitsPerMap) * SpanM);
        }

        /// <summary>执行相反的平移和翻转，保留亚米级位置。</summary>
        public Point2D FromWorldXZ(WorldXZ point)
        {
            return new Point2D(
                (point.X / SpanM + Half) * UnitsPerMap,
                (Half - point.Z / SpanM) * UnitsPerMap);
        }

        /// <summary>按总车道数计算真实路幅，双向高速每侧车道向上取整。</summary>
        public static float PhysicalRoadWidthM(RoadFeature road)
        {
            int lanes = LaneCount(road);
            if (road.Tier != "highway")
            {
                return StreetEdgeM + LaneM * lanes;
            }
            if (road.Oneway)
            {
                return CarriagewayEdgeM + LaneM * lanes;
            }
            float perSide = (float)Math.Ceiling((double)lanes / Directions);
            return Directions * (CarriagewayEdgeM + LaneM * perSide) + MedianM;
        }

        /// <summary>提示与路幅计算必须采用相同的缺省车道数。</summary>
        internal static int LaneCount(RoadFeature road)
        {
            int lanes = road.Lanes;
            if (lanes == 0)
            {
                switch (road.Tier)
                {
                    case "highway": lanes = HighwayLanes; break;
                    case "arterial": lanes = ArterialLanes; break;
                    default: lanes = StreetLanes; break;
                }
            }
            return lanes;
        }
    }
}
