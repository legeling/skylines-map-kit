using System;
using System.Collections.Generic;

namespace SkylinesMapPlanner.Core
{
    /// <summary>随图元一起缓存可见要素和中文说明，悬停时只比较世界平面距离。</summary>
    public sealed class PlanInspector
    {
        private const float JunctionM = 45f;
        private const float MarkM = 30f;
        private const float StationM = 25f;
        private const float LineM = 18f;
        private const float RoadM = 14f;
        private const float RoadRatio = 0.65f;

        private enum Priority
        {
            Zone,
            Road,
            Transit,
            Station,
            Mark,
            Junction
        }

        private sealed class Target
        {
            internal Priority Rank;
            internal ElevationFilter Elevation;
            internal string Text;
            internal WorldXZ[] Path;
            internal AssetFootprints Zone;
            internal float RadiusSquared;
            internal float MinX;
            internal float MaxX;
            internal float MinZ;
            internal float MaxZ;
        }

        private readonly List<Target> targets = new List<Target>();

        private static readonly Dictionary<string, string> Names = new Dictionary<string, string>
        {
            { "highway", "高速" },
            { "arterial", "主干道" },
            { "collector", "次干道" },
            { "local", "支路" },
            { "cloverleaf", "苜蓿叶" },
            { "trumpet", "喇叭形" },
            { "stack", "四层全互通" },
            { "roundabout", "环形" },
            { "diamond", "菱形" },
            { "turbine", "涡轮形" },
            { "parclo", "部分苜蓿叶" },
            { "y_stack", "Y 形互通" },
            { "bus", "公交" },
            { "metro", "地铁" },
            { "train", "火车" },
            { "freight_rail", "货运铁路" },
            { "tram", "有轨电车" },
            { "ferry", "轮渡" },
            { "monorail", "单轨" },
            { "cable_car", "缆车" },
            { "bike_route", "自行车道" },
            { "residential_low", "低密度住宅区" },
            { "residential_medium", "中密度住宅区" },
            { "residential_high", "高密度住宅区" },
            { "mixed_use", "商住混合区" },
            { "commercial", "商业区" },
            { "office", "办公区" },
            { "industrial", "工业区" },
            { "agriculture", "农业区" },
            { "forestry", "林业区" },
            { "ore", "矿业区" },
            { "oil", "石油区" },
            { "airport", "机场" },
            { "port", "港口" },
            { "rail_hub", "铁路枢纽" },
            { "university", "大学" },
            { "power", "发电设施" },
            { "water_supply", "供水设施" },
            { "sewage", "污水处理" },
            { "park", "公园" },
            { "civic", "市政设施" },
            { "hospital", "医院" },
            { "police", "警察局" },
            { "train_station", "火车站" },
            { "freight_station", "货运站" },
            { "transit_hub", "交通枢纽" },
            { "park_ride", "换乘停车场" },
            { "water", "供水设施" },
            { "park_eco", "生态公园" },
            { "fire", "消防站" },
            { "school", "学校" },
            { "culture", "文化设施" },
            { "recycling", "回收中心" },
            { "bus_station", "公交总站" },
            { "bus_stop", "公交站" },
            { "taxi_stand", "出租车站" },
            { "metro_station", "地铁站" },
            { "bike_hub", "自行车枢纽" },
            { "cemetery", "墓园" },
            { "post_telecom", "邮政通信" }
        };

        internal PlanInspector() { }

        /// <summary>独立查询一次可见要素。游戏画面连续查询复用场景内已构建的同一识别器。</summary>
        /// <exception cref="ArgumentException">地图尺度或游戏版本无效。</exception>
        public static string DescribeAt(
            MapPlan plan,
            LayerVisibility layers,
            WorldXZ cursor)
        {
            if (plan == null || !layers.Visible)
            {
                return "";
            }
            return OverlayGeometry.Build(plan, layers).Inspector.DescribeAt(cursor);
        }

        /// <summary>按类别、道路层次和距离依次决胜。先排除包围盒外的要素，避免逐帧重采样。</summary>
        public string DescribeAt(WorldXZ cursor)
        {
            Target best = null;
            float nearest = float.MaxValue;
            foreach (Target item in targets)
            {
                if (cursor.X < item.MinX || cursor.X > item.MaxX ||
                    cursor.Z < item.MinZ || cursor.Z > item.MaxZ)
                {
                    continue;
                }
                float distance = DistanceSquared(item, cursor);
                if (distance > item.RadiusSquared)
                {
                    continue;
                }
                if (best == null || item.Rank > best.Rank ||
                    (item.Rank == best.Rank && item.Elevation > best.Elevation) ||
                    (item.Rank == best.Rank && item.Elevation == best.Elevation && distance < nearest))
                {
                    best = item;
                    nearest = distance;
                }
            }
            if (best == null)
            {
                return "";
            }
            return best.Text;
        }

        /// <summary>将光标投影到有限线段，端点外侧按端点距离判断，分区共用设施定位的奇偶规则。</summary>
        private static float DistanceSquared(Target item, WorldXZ cursor)
        {
            if (item.Zone != null)
            {
                if (item.Zone.Inside(cursor))
                {
                    return 0;
                }
                return float.MaxValue;
            }
            WorldXZ delta = cursor.Sub(item.Path[0]);
            float best = delta.Dot(delta);
            for (int i = 1; i < item.Path.Length; i++)
            {
                WorldXZ edge = item.Path[i].Sub(item.Path[i - 1]);
                float lengthSquared = edge.Dot(edge);
                if (lengthSquared == 0)
                {
                    continue;
                }
                delta = cursor.Sub(item.Path[i - 1]);
                float t = Math.Max(0, Math.Min(1, delta.Dot(edge) / lengthSquared));
                WorldXZ offset = delta.Sub(edge.Scale(t));
                best = Math.Min(best, offset.Dot(offset));
            }
            return best;
        }

        private static string Name(string key)
        {
            if (key != null && Names.TryGetValue(key, out string name))
            {
                return name;
            }
            return "未分类";
        }

        private static string Level(ElevationFilter grade)
        {
            switch (grade)
            {
                case ElevationFilter.Underground: return "地下（下层）";
                case ElevationFilter.Elevated: return "高架（上层）";
                default: return "地面";
            }
        }

        internal void Junction(InterchangeNode node, WorldXZ point)
        {
            Add(
                Priority.Junction,
                new[] { point },
                JunctionM,
                "立交（" + Name(node.Kind) + "）：" + node.Name);
        }

        internal void Mark(LandmarkFeature mark, WorldXZ point)
        {
            Add(
                Priority.Mark,
                new[] { point },
                MarkM,
                "地标（" + Name(mark.Kind) + "）：" + mark.Name);
        }

        internal void Note(NotePin pin, WorldXZ point)
        {
            Add(
                Priority.Mark,
                new[] { point },
                MarkM,
                "提示：" + pin.Title);
        }

        internal void Zone(ZoneFeature zone, WorldXZ[] polygon, AssetFootprints area)
        {
            Add(
                Priority.Zone,
                polygon,
                0,
                "分区（" + Name(zone.Category) + "）：" + zone.Name,
                zone: area);
        }

        internal void Transit(
            TransitFeature line,
            ElevationFilter grade,
            WorldXZ[] path,
            CoordinateFrame frame)
        {
            string text = Name(line.Mode) + " · " + Level(grade) + "：" + line.Name;
            Add(
                Priority.Transit,
                path,
                LineM,
                text);
            foreach (Point2D stop in line.Stops)
            {
                Add(
                    Priority.Station,
                    new[] { frame.ToWorldXZ(stop) },
                    StationM,
                    text + "（站点）");
            }
        }

        internal void Road(
            RoadFeature road,
            ElevationFilter grade,
            WorldXZ[] path,
            float width)
        {
            string direction = "";
            if (road.Oneway)
            {
                direction = "单向 ";
            }
            else if (road.Tier == "highway")
            {
                direction = "双向 ";
            }
            Add(
                Priority.Road,
                path,
                Math.Max(RoadM, width * RoadRatio),
                Name(road.Tier) + " · " + Level(grade) + " · " + direction +
                    CoordinateFrame.LaneCount(road) + " 车道 " + width + "m：" + road.Name,
                grade);
        }

        /// <summary>只在重建场景时分配提示文字和命中范围，曲线直接引用绘制时的离散点。</summary>
        private void Add(
            Priority rank,
            WorldXZ[] path,
            float radius,
            string text,
            ElevationFilter elevation = ElevationFilter.All,
            AssetFootprints zone = null)
        {
            var item = new Target
            {
                Rank = rank,
                Path = path,
                Zone = zone,
                Text = text,
                Elevation = elevation,
                RadiusSquared = radius * radius,
                MinX = float.MaxValue,
                MinZ = float.MaxValue,
                MaxX = float.MinValue,
                MaxZ = float.MinValue
            };
            foreach (WorldXZ point in path)
            {
                item.MinX = Math.Min(item.MinX, point.X - radius);
                item.MaxX = Math.Max(item.MaxX, point.X + radius);
                item.MinZ = Math.Min(item.MinZ, point.Z - radius);
                item.MaxZ = Math.Max(item.MaxZ, point.Z + radius);
            }
            targets.Add(item);
        }
    }
}
