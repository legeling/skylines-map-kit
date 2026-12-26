using System;
using System.Collections.Generic;
using Obj = System.Collections.Generic.Dictionary<string, object>;

namespace SkylinesMapPlanner.Core
{
    /// <summary>只在入口拆解工程与分享外壳，后续渲染始终读取同一种方案。</summary>
    public static class PlanParser
    {
        private const double ProjectVersion = 1;
        private const int MaxLabel = 1024;
        private const int MaxNote = 8192;
        private const double MinAreaTwice = 1e-7;
        private static readonly string[] TierOptions =
            "highway arterial collector local".Split(' ');
        private static readonly string[] CurveOptions =
            "fillet spline".Split(' ');
        private static readonly string[] GradeOptions =
            "ground elevated tunnel".Split(' ');
        private static readonly string[] SeverityOptions =
            "info tip warning".Split(' ');
        private static readonly string[] CategoryOptions =
            "residential_low residential_medium residential_high mixed_use commercial office industrial agriculture forestry ore oil airport port rail_hub university power water_supply sewage park".Split(' ');
        private static readonly string[] ModeOptions =
            "bus metro train freight_rail tram ferry monorail cable_car bike_route".Split(' ');
        private static readonly string[] LandmarkFeatureOptions =
            "civic hospital police train_station freight_station airport port transit_hub park_ride power water university park_eco fire school culture recycling bus_station bus_stop taxi_stand metro_station bike_hub cemetery post_telecom sewage".Split(' ');
        private static readonly string[] InterchangeNodeOptions =
            "cloverleaf trumpet stack roundabout diamond turbine parclo y_stack".Split(' ');
        private static readonly string[] StyleOptions =
            "grid organic waterfront campus".Split(' ');
        private static readonly string[] SizeOptions =
            "compact standard loose".Split(' ');

        /// <summary>解析裸方案、工程或分享结果，保留来源元数据。</summary>
        /// <exception cref="FormatException">外壳、版本、图幅或任一要素不符合规划协议。</exception>
        public static PlanEnvelope Parse(string json)
        {
            var root = AsObject(MiniJson.Parse(json), "root");
            var data = root;
            var result = new PlanEnvelope { MapId = Label(root, "mapId", true) };
            if (root.ContainsKey("plan"))
            {
                data = ObjectAt(root, "plan");
                if (root.ContainsKey("projectVersion") && Number(root, "projectVersion") != ProjectVersion)
                {
                    throw Invalid("projectVersion");
                }
                result.Id = Label(root, "id", true);
                result.Title = Label(root, "title", true);
                result.Author = Label(root, "author", true);
                result.Game = Label(root, "game", true);
                result.MapName = Label(root, "mapName", true);
            }
            result.Plan = ReadPlan(data);
            result.Title = result.Title ?? result.Plan.Title;
            result.MapId = result.MapId ?? result.Plan.OfficialMapId;
            if (result.Game != null && result.Game != result.Plan.GameVersion)
            {
                throw Invalid("game");
            }
            return result;
        }

        /// <summary>在缩减到单精度之前校验边界，避免越界值被舍入为合法坐标。</summary>
        /// <exception cref="FormatException">方案版本错误或没有可绘制内容。</exception>
        private static MapPlan ReadPlan(Obj obj)
        {
            obj.TryGetValue("gameVersion", out object rawGame);
            string game = rawGame as string;
            double size = Number(obj, "mapSizeKm");
            if (game != "cs1" && game != "cs2")
            {
                throw Invalid("gameVersion");
            }
            if (size < CoordinateFrame.MinSizeKm || size > CoordinateFrame.MaxSizeKm)
            {
                throw Invalid("mapSizeKm");
            }
            if (!obj.TryGetValue("schemaVersion", out object schema) || schema as string != "1.0")
            {
                throw Invalid("schemaVersion");
            }
            var ids = new HashSet<string>();
            var plan = new MapPlan
            {
                SchemaVersion = "1.0",
                Title = Label(obj, "title"),
                Summary = Label(obj, "summary"),
                OfficialMapId = Label(obj, "officialMapId", true),
                GameVersion = game,
                MapSizeKm = (float)size,
                Roads = Features<RoadFeature>(
                    obj,
                    "roads",
                    ids,
                    ReadRoadFeature),
                Interchanges = Features<InterchangeNode>(
                    obj,
                    "interchanges",
                    ids,
                    ReadInterchangeNode),
                Zones = Features<ZoneFeature>(
                    obj,
                    "zones",
                    ids,
                    ReadZoneFeature),
                Transit = Features<TransitFeature>(
                    obj,
                    "transit",
                    ids,
                    ReadTransitFeature),
                Landmarks = Features<LandmarkFeature>(
                    obj,
                    "landmarks",
                    ids,
                    ReadLandmarkFeature),
                Notes = Features<NotePin>(
                    obj,
                    "notes",
                    ids,
                    ReadNotePin)
            };
            if (plan.Roads.Length + plan.Zones.Length + plan.Transit.Length == 0)
            {
                throw Invalid("roads / zones / transit");
            }
            return plan;
        }

        /// <summary>统一检查跨图层 ID，防止同一要素在不同图层被重复解释。</summary>
        /// <exception cref="FormatException">数组缺失、要素不是对象或 ID 重复。</exception>
        private static T[] Features<T>(
            Obj obj,
            string key,
            HashSet<string> ids,
            Func<Obj, T> read)
        {
            if (key == "landmarks" && !obj.ContainsKey(key))
            {
                return new T[0];
            }
            var items = ArrayAt(obj, key);
            var features = new T[items.Count];
            for (int i = 0; i < items.Count; i++)
            {
                var item = AsObject(items[i], key);
                if (!ids.Add(Label(item, "id")))
                {
                    throw Invalid(key + ".id 重复");
                }
                features[i] = read(item);
            }
            return features;
        }

        private static RoadFeature ReadRoadFeature(Obj item)
        {
            return new RoadFeature
            {
                Phase = Integer(
                    item,
                    "phase",
                    MapPlan.FirstPhase,
                    MapPlan.LastPhase) ?? MapPlan.AllPhases,
                Id = Label(item, "id"),
                Name = Label(item, "name"),
                Note = Label(item, "note", true),
                Tier = Choice(item, "tier", TierOptions),
                Lanes = Integer(
                    item,
                    "lanes",
                    1,
                    int.MaxValue) ?? 0,
                Curve = Choice(
                    item,
                    "curve",
                    CurveOptions,
                    true),
                Grade = Choice(
                    item,
                    "grade",
                    GradeOptions,
                    true),
                Oneway = Flag(item, "oneway"),
                BusLane = Flag(item, "busLane"),
                BikeLane = Flag(item, "bikeLane"),
                Pedestrian = Flag(item, "pedestrian"),
                Scenic = Flag(item, "scenic"),
                Points = Path(item, "points")
            };
        }

        private static InterchangeNode ReadInterchangeNode(Obj item)
        {
            return new InterchangeNode
            {
                Phase = Integer(
                    item,
                    "phase",
                    MapPlan.FirstPhase,
                    MapPlan.LastPhase) ?? MapPlan.AllPhases,
                Id = Label(item, "id"),
                Name = Label(item, "name"),
                Note = Label(item, "note", true),
                Position = Point(ObjectAt(item, "position")),
                Kind = Choice(item, "kind", InterchangeNodeOptions),
                Size = Choice(
                    item,
                    "size",
                    SizeOptions,
                    true)
            };
        }

        private static ZoneFeature ReadZoneFeature(Obj item)
        {
            return new ZoneFeature
            {
                DistrictId = Label(item, "districtId", true),
                Id = Label(item, "id"),
                Name = Label(item, "name"),
                Note = Label(item, "note", true),
                Category = Choice(item, "category", CategoryOptions),
                Style = Choice(
                    item,
                    "style",
                    StyleOptions,
                    true),
                Phase = Integer(
                    item,
                    "phase",
                    MapPlan.FirstPhase,
                    MapPlan.LastPhase) ?? MapPlan.AllPhases,
                TargetPopulation = Integer(
                    item,
                    "targetPopulation",
                    0,
                    int.MaxValue),
                TargetJobs = Integer(
                    item,
                    "targetJobs",
                    0,
                    int.MaxValue),
                Polygon = Path(item, "polygon")
            };
        }

        private static TransitFeature ReadTransitFeature(Obj item)
        {
            return new TransitFeature
            {
                Id = Label(item, "id"),
                Name = Label(item, "name"),
                Note = Label(item, "note", true),
                Mode = Choice(item, "mode", ModeOptions),
                Grade = Choice(
                    item,
                    "grade",
                    GradeOptions,
                    true),
                Phase = Integer(
                    item,
                    "phase",
                    MapPlan.FirstPhase,
                    MapPlan.LastPhase) ?? MapPlan.AllPhases,
                Stops = Path(item, "stops")
            };
        }

        private static LandmarkFeature ReadLandmarkFeature(Obj item)
        {
            return new LandmarkFeature
            {
                Id = Label(item, "id"),
                Name = Label(item, "name"),
                Note = Label(item, "note", true),
                Subtitle = Label(item, "subtitle", true),
                Kind = Choice(item, "kind", LandmarkFeatureOptions),
                Cluster = Label(item, "cluster", true),
                Phase = Integer(
                    item,
                    "phase",
                    MapPlan.FirstPhase,
                    MapPlan.LastPhase) ?? MapPlan.AllPhases,
                Position = Point(ObjectAt(item, "position"))
            };
        }

        private static NotePin ReadNotePin(Obj item)
        {
            return new NotePin
            {
                Phase = Integer(
                    item,
                    "phase",
                    MapPlan.FirstPhase,
                    MapPlan.LastPhase) ?? MapPlan.AllPhases,
                Id = Label(item, "id"),
                Title = Label(item, "title"),
                Detail = Label(item, "detail"),
                Severity = Choice(item, "severity", SeverityOptions),
                Position = Point(ObjectAt(item, "position"))
            };
        }

        /// <summary>拒绝退化折线和面积为零的多边形，避免生成不可用的切向量。</summary>
        /// <exception cref="FormatException">几何数据无效。</exception>
        private static Point2D[] Path(Obj obj, string key)
        {
            var items = ArrayAt(obj, key);
            bool polygon = key == "polygon";
            if (items.Count < 2 || (polygon && items.Count < 3))
            {
                throw Invalid(key);
            }
            var points = new Point2D[items.Count];
            double area = 0;
            bool distinct = false;
            for (int i = 0; i < items.Count; i++)
            {
                Point2D p = Point(AsObject(items[i], key));
                points[i] = p;
                distinct |= p.X != points[0].X || p.Y != points[0].Y;
                if (i > 0)
                {
                    area += Cross(points[i - 1], p);
                }
            }
            area += Cross(points[points.Length - 1], points[0]);
            if (!distinct || (polygon && Math.Abs(area) <= MinAreaTwice))
            {
                throw Invalid(key);
            }
            return points;
        }

        private static double Cross(Point2D a, Point2D b)
        {
            return (double)a.X * b.Y - (double)b.X * a.Y;
        }

        private static Point2D Point(Obj obj)
        {
            double x = Number(obj, "x");
            double y = Number(obj, "y");
            if (x < 0 || x > CoordinateFrame.UnitsPerMap || y < 0 || y > CoordinateFrame.UnitsPerMap)
            {
                throw Invalid("x / y");
            }
            return new Point2D((float)x, (float)y);
        }

        private static FormatException Invalid(string field)
        {
            return new FormatException("规划字段无效 " + field);
        }

        private static Obj AsObject(object value, string key)
        {
            return value as Obj ?? throw Invalid(key);
        }

        private static Obj ObjectAt(Obj obj, string key)
        {
            obj.TryGetValue(key, out object value);
            return AsObject(value, key);
        }

        private static List<object> ArrayAt(Obj obj, string key)
        {
            obj.TryGetValue(key, out object value);
            return value as List<object> ?? throw Invalid(key);
        }

        private static double Number(Obj obj, string key)
        {
            if (obj.TryGetValue(key, out object value) && value is double)
            {
                return (double)value;
            }
            throw Invalid(key);
        }

        private static int? Integer(
            Obj obj,
            string key,
            int min,
            int max)
        {
            if (!obj.ContainsKey(key))
            {
                return null;
            }
            double value = Number(obj, key);
            if (value < min || value > max || value != Math.Truncate(value))
            {
                throw Invalid(key);
            }
            return (int)value;
        }

        private static bool Flag(Obj obj, string key)
        {
            if (!obj.TryGetValue(key, out object value))
            {
                return false;
            }
            if (!(value is bool))
            {
                throw Invalid(key);
            }
            return (bool)value;
        }

        private static string Choice(
            Obj obj,
            string key,
            string[] options,
            bool optional = false)
        {
            string value = Label(obj, key, optional);
            if (value != null && Array.IndexOf(options, value) < 0)
            {
                throw Invalid(key);
            }
            return value;
        }

        private static string Label(Obj obj, string key, bool optional = false)
        {
            if (!obj.TryGetValue(key, out object value) && optional)
            {
                return null;
            }
            string label = value as string ?? throw Invalid(key);
            if (key == "note")
            {
                if (label.Length > MaxNote)
                {
                    throw Invalid(key);
                }
                return label;
            }
            label = label.Trim();
            if (label.Length == 0 || label.Length > MaxLabel)
            {
                throw Invalid(key);
            }
            return label;
        }
    }
}
