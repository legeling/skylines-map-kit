using System;
using System.Collections.Generic;

namespace SkylinesMapPlanner.Core
{
    /// <summary>随图元一起缓存可见要素和双语说明，悬停时只比较世界平面距离。</summary>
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
            internal PlannerText Text;
            internal WorldXZ[] Path;
            internal AssetFootprints Zone;
            internal float RadiusSquared;
            internal float MinX;
            internal float MaxX;
            internal float MinZ;
            internal float MaxZ;
        }

        private readonly List<Target> targets = new List<Target>();

        private static readonly Dictionary<string, PlannerText> Names = new Dictionary<string, PlannerText>
        {
            { "highway", new PlannerText("高速", "Highway") },
            { "arterial", new PlannerText("主干道", "Arterial Road") },
            { "collector", new PlannerText("次干道", "Collector Road") },
            { "local", new PlannerText("支路", "Local Road") },
            { "cloverleaf", new PlannerText("苜蓿叶", "Cloverleaf") },
            { "trumpet", new PlannerText("喇叭形", "Trumpet") },
            { "stack", new PlannerText("四层全互通", "Four-Level Stack") },
            { "roundabout", new PlannerText("环形", "Roundabout") },
            { "diamond", new PlannerText("菱形", "Diamond") },
            { "turbine", new PlannerText("涡轮形", "Turbine") },
            { "parclo", new PlannerText("部分苜蓿叶", "Partial Cloverleaf") },
            { "y_stack", new PlannerText("Y 形互通", "Y-Stack") },
            { "bus", new PlannerText("公交", "Bus") },
            { "metro", new PlannerText("地铁", "Metro") },
            { "train", new PlannerText("火车", "Train") },
            { "freight_rail", new PlannerText("货运铁路", "Freight Rail") },
            { "tram", new PlannerText("有轨电车", "Tram") },
            { "ferry", new PlannerText("轮渡", "Ferry") },
            { "monorail", new PlannerText("单轨", "Monorail") },
            { "cable_car", new PlannerText("缆车", "Cable Car") },
            { "bike_route", new PlannerText("自行车道", "Bike Route") },
            { "residential_low", new PlannerText("低密度住宅区", "Low-Density Residential Zone") },
            { "residential_medium", new PlannerText("中密度住宅区", "Medium-Density Residential Zone") },
            { "residential_high", new PlannerText("高密度住宅区", "High-Density Residential Zone") },
            { "mixed_use", new PlannerText("商住混合区", "Mixed-Use Zone") },
            { "commercial", new PlannerText("商业区", "Commercial Zone") },
            { "office", new PlannerText("办公区", "Office Zone") },
            { "industrial", new PlannerText("工业区", "Industrial Zone") },
            { "agriculture", new PlannerText("农业区", "Agricultural Zone") },
            { "forestry", new PlannerText("林业区", "Forestry Zone") },
            { "ore", new PlannerText("矿业区", "Ore Industry Zone") },
            { "oil", new PlannerText("石油区", "Oil Industry Zone") },
            { "airport", new PlannerText("机场", "Airport") },
            { "port", new PlannerText("港口", "Port") },
            { "rail_hub", new PlannerText("铁路枢纽", "Rail Hub") },
            { "university", new PlannerText("大学", "University") },
            { "power", new PlannerText("发电设施", "Power Plant") },
            { "water_supply", new PlannerText("供水设施", "Water Supply") },
            { "sewage", new PlannerText("污水处理", "Sewage Treatment") },
            { "park", new PlannerText("公园", "Park") },
            { "civic", new PlannerText("市政设施", "Civic Building") },
            { "hospital", new PlannerText("医院", "Hospital") },
            { "police", new PlannerText("警察局", "Police Station") },
            { "train_station", new PlannerText("火车站", "Train Station") },
            { "freight_station", new PlannerText("货运站", "Cargo Station") },
            { "transit_hub", new PlannerText("交通枢纽", "Transit Hub") },
            { "park_ride", new PlannerText("换乘停车场", "Park and Ride") },
            { "water", new PlannerText("供水设施", "Water Supply") },
            { "park_eco", new PlannerText("生态公园", "Nature Park") },
            { "fire", new PlannerText("消防站", "Fire Station") },
            { "school", new PlannerText("学校", "School") },
            { "culture", new PlannerText("文化设施", "Cultural Facility") },
            { "recycling", new PlannerText("回收中心", "Recycling Center") },
            { "bus_station", new PlannerText("公交总站", "Bus Station") },
            { "bus_stop", new PlannerText("公交站", "Bus Stop") },
            { "taxi_stand", new PlannerText("出租车站", "Taxi Stand") },
            { "metro_station", new PlannerText("地铁站", "Metro Station") },
            { "bike_hub", new PlannerText("自行车枢纽", "Bike Hub") },
            { "cemetery", new PlannerText("墓园", "Cemetery") },
            { "post_telecom", new PlannerText("邮政通信", "Post and Telecom") }
        };

        internal PlanInspector() { }

        /// <summary>独立查询一次可见要素。游戏画面连续查询复用场景内已构建的同一识别器。</summary>
        /// <exception cref="ArgumentException">地图尺度或游戏版本无效。</exception>
        public static string DescribeAt(
            MapPlan plan,
            LayerVisibility layers,
            WorldXZ cursor)
        {
            return DescribeAt(
                plan,
                layers,
                cursor,
                true);
        }

        /// <summary>按指定语言查询要素，保留规划作者提供的专名。</summary>
        /// <exception cref="ArgumentException">地图尺度或游戏版本无效。</exception>
        public static string DescribeAt(
            MapPlan plan,
            LayerVisibility layers,
            WorldXZ cursor,
            bool useChinese,
            int visiblePhase = MapPlan.AllPhases)
        {
            if (plan == null || !layers.Visible)
            {
                return "";
            }
            return OverlayGeometry.Build(plan, layers, visiblePhase).Inspector.DescribeAt(cursor, useChinese);
        }

        /// <summary>按类别、道路层次和距离依次决胜。先排除包围盒外的要素，避免逐帧重采样。</summary>
        public string DescribeAt(WorldXZ cursor)
        {
            return DescribeAt(cursor, true);
        }

        /// <summary>命中后直接取对应语言的缓存，鼠标轮询不拼接字符串。</summary>
        public string DescribeAt(WorldXZ cursor, bool useChinese)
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
            return best.Text.Get(useChinese);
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

        private static string Name(string key, bool useChinese = true)
        {
            if (key != null && Names.TryGetValue(key, out PlannerText name))
            {
                return name.Get(useChinese);
            }
            return new PlannerText("未分类", "Other").Get(useChinese);
        }

        private static string Level(ElevationFilter grade, bool useChinese = true)
        {
            if (!useChinese)
            {
                switch (grade)
                {
                    case ElevationFilter.Underground: return "Tunnel";
                    case ElevationFilter.Elevated: return "Elevated";
                    default: return "Ground";
                }
            }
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
                "立交（" + Name(node.Kind) + "）：" + node.Name,
                Name(node.Kind, false) + " Interchange: " + node.Name);
        }

        internal void Mark(LandmarkFeature mark, WorldXZ point)
        {
            Add(
                Priority.Mark,
                new[] { point },
                MarkM,
                "地标（" + Name(mark.Kind) + "）：" + mark.Name,
                Name(mark.Kind, false) + ": " + mark.Name);
        }

        internal void Note(NotePin pin, WorldXZ point)
        {
            Add(
                Priority.Mark,
                new[] { point },
                MarkM,
                "提示：" + pin.Title,
                "Note: " + pin.Title);
        }

        internal void Zone(ZoneFeature zone, WorldXZ[] polygon, AssetFootprints area)
        {
            Add(
                Priority.Zone,
                polygon,
                0,
                "分区（" + Name(zone.Category) + "）：" + zone.Name,
                Name(zone.Category, false) + ": " + zone.Name,
                zone: area);
        }

        internal void Transit(
            TransitFeature line,
            ElevationFilter grade,
            WorldXZ[] path,
            CoordinateFrame frame)
        {
            string english = Name(line.Mode, false) + " (" + Level(grade, false) + "): " + line.Name;
            string text = Name(line.Mode) + " · " + Level(grade) + "：" + line.Name;
            Add(
                Priority.Transit,
                path,
                LineM,
                text,
                english);
            foreach (Point2D stop in line.Stops)
            {
                Add(
                    Priority.Station,
                    new[] { frame.ToWorldXZ(stop) },
                    StationM,
                    text + "（站点）",
                    english + " (stop)");
            }
        }

        internal void Road(
            RoadFeature road,
            ElevationFilter grade,
            WorldXZ[] path,
            float width)
        {
            string direction = "";
            string travel = "";
            if (road.Oneway)
            {
                direction = "单向 ";
                travel = "one-way, ";
            }
            else if (road.Tier == "highway")
            {
                direction = "双向 ";
                travel = "two-way, ";
            }
            int count = CoordinateFrame.LaneCount(road);
            string lanes = " lanes";
            if (count == 1)
            {
                lanes = " lane";
            }
            Add(
                Priority.Road,
                path,
                Math.Max(RoadM, width * RoadRatio),
                Name(road.Tier) + " · " + Level(grade) + " · " + direction +
                    count + " 车道 " + width + "m：" + road.Name,
                Name(road.Tier, false) + " (" + Level(grade, false) + ") · " + travel +
                    count + lanes + ", " + width + " m: " + road.Name,
                grade);
        }

        /// <summary>只在重建场景时分配提示文字和命中范围，曲线直接引用绘制时的离散点。</summary>
        private void Add(
            Priority rank,
            WorldXZ[] path,
            float radius,
            string text,
            string english,
            ElevationFilter elevation = ElevationFilter.All,
            AssetFootprints zone = null)
        {
            var item = new Target
            {
                Rank = rank,
                Path = path,
                Zone = zone,
                Text = new PlannerText(text, english),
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
