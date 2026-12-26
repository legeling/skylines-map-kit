using System;

namespace SkylinesMapPlanner.Core
{
    /// <summary>左上角为原点的规划点，纵向坐标朝南递增。</summary>
    public struct Point2D
    {
        public readonly float X;
        public readonly float Y;

        /// <summary>保存已校验的平面坐标。</summary>
        public Point2D(float x, float y)
        {
            X = x;
            Y = y;
        }
    }

    /// <summary>道路控制点、方向及真实车道配置。</summary>
    public sealed class RoadFeature
    {
        public int Phase;
        public string Id;
        public string Name;
        public string Note;
        public string Tier;
        public int Lanes;
        public string Curve;
        public string Grade;
        public bool Oneway;
        public bool BusLane;
        public bool BikeLane;
        public bool Pedestrian;
        public bool Scenic;
        public Point2D[] Points = new Point2D[0];
    }

    /// <summary>立交锚点，使用原始规划位置。</summary>
    public sealed class InterchangeNode
    {
        public int Phase;
        public string Id;
        public string Name;
        public string Note;
        public Point2D Position;
        public string Kind;
        public string Size;
    }

    /// <summary>分区边界与规划指标。</summary>
    public sealed class ZoneFeature
    {
        public string Id;
        public string DistrictId;
        public string Name;
        public string Note;
        public string Category;
        public string Style;
        public int Phase;
        public int? TargetPopulation;
        public int? TargetJobs;
        public Point2D[] Polygon = new Point2D[0];
    }

    /// <summary>按行驶顺序排列的站点。</summary>
    public sealed class TransitFeature
    {
        public string Id;
        public string Name;
        public string Note;
        public string Mode;
        public string Grade;
        public int Phase;
        public Point2D[] Stops = new Point2D[0];
    }

    /// <summary>设施与关键点锚点。</summary>
    public sealed class LandmarkFeature
    {
        public string Id;
        public string Name;
        public string Note;
        public string Subtitle;
        public string Kind;
        public string Cluster;
        public int Phase;
        public Point2D Position;
    }

    /// <summary>施工批注及其定位点。</summary>
    public sealed class NotePin
    {
        public int Phase;
        public string Id;
        public string Title;
        public string Detail;
        public string Severity;
        public Point2D Position;
    }

    /// <summary>施工图的唯一数据源，坐标使用规划单位。</summary>
    public sealed class MapPlan
    {
        public const int AllPhases = 0;
        public const int FirstPhase = 1;
        public const int LastPhase = 4;

        /// <summary>只在选中方案时读取一次，避免界面轮询时逐帧遍历全图。</summary>
        public bool HasPhasing
        {
            get
            {
                return Array.Exists(Roads, item => item.Phase > AllPhases)
                    || Array.Exists(Interchanges, item => item.Phase > AllPhases)
                    || Array.Exists(Zones, item => item.Phase > AllPhases)
                    || Array.Exists(Transit, item => item.Phase > AllPhases)
                    || Array.Exists(Notes, item => item.Phase > AllPhases)
                    || Array.Exists(Landmarks, item => item.Phase > AllPhases);
            }
        }

        public string SchemaVersion;
        public string Title;
        public string Summary;
        public string GameVersion;
        public float MapSizeKm;
        public string OfficialMapId;
        public RoadFeature[] Roads = new RoadFeature[0];
        public InterchangeNode[] Interchanges = new InterchangeNode[0];
        public ZoneFeature[] Zones = new ZoneFeature[0];
        public TransitFeature[] Transit = new TransitFeature[0];
        public LandmarkFeature[] Landmarks = new LandmarkFeature[0];
        public NotePin[] Notes = new NotePin[0];
    }

    /// <summary>保留工程和分享元数据，裸方案也使用同一个读取结果。</summary>
    public sealed class PlanEnvelope
    {
        public string Id;
        public string Title;
        public string Author;
        public string Game;
        public string MapName;
        public string MapId;
        public MapPlan Plan;
    }

    /// <summary>施工高程独立于用途图层，枚举顺序也决定道路重叠时的命中优先级。</summary>
    public enum ElevationFilter
    {
        All,
        Underground,
        Ground,
        Elevated
    }

    /// <summary>本地规划的地图归属，按列表展示顺序排列。</summary>
    public enum MatchKind
    {
        CurrentMap,
        Shared,
        OtherMap
    }

    /// <summary>一次扫描得到的展示信息。选择时只用相对路径，避免同名规划互相覆盖。</summary>
    public sealed class PlanEntry
    {
        public string RelativePath;
        public string Title;
        public string MapId;
        public MatchKind MatchKind;
        public string DisplayLabel;
        internal PlannerText Caption;

        /// <summary>切换语言时只更新来源标签和错误占位文字，不更改相对路径或用户标题。</summary>
        internal void Localize(bool useChinese)
        {
            Title = Caption.Get(useChinese);
            PlannerText suffix;
            switch (MatchKind)
            {
                case MatchKind.CurrentMap:
                    suffix = new PlannerText(" [本图]", " [This map]");
                    break;
                case MatchKind.Shared:
                    suffix = new PlannerText(" [通用示范]", " [Shared]");
                    break;
                default:
                    suffix = new PlannerText(" [其他地图: " + MapId + "]", " [Other map: " + MapId + "]");
                    break;
            }
            DisplayLabel = Title + suffix.Get(useChinese);
        }
    }

    /// <summary>按施工阶段一键切换常用图层组合。</summary>
    public enum LayerPreset
    {
        All,
        HighwaysOnly,
        RoadsAndZones,
        TransitOnly
    }

    /// <summary>两款游戏共用开关及透明度边界，避免各面板自行定义默认值。</summary>
    public sealed class LayerVisibility
    {
        public const float MinOpacity = 0.1f;
        public const float MaxOpacity = 1f;
        public const float DefaultOpacity = 0.85f;

        public ElevationFilter Elevation = ElevationFilter.All;
        public bool Visible = true;
        public bool Zones = true;
        public bool Arterials = true;
        public bool Highways = true;
        public bool Transit = true;
        public bool Notes = true;
        public bool ShowCalibration;
        private float opacity = DefaultOpacity;

        /// <summary>套用预设组合并自动打开总开关，省去逐个勾选图层。</summary>
        public void ApplyPreset(LayerPreset preset)
        {
            Visible = true;
            switch (preset)
            {
                case LayerPreset.HighwaysOnly:
                    Zones = false;
                    Arterials = false;
                    Highways = true;
                    Transit = false;
                    Notes = false;
                    break;
                case LayerPreset.RoadsAndZones:
                    Zones = true;
                    Arterials = true;
                    Highways = false;
                    Transit = false;
                    Notes = false;
                    break;
                case LayerPreset.TransitOnly:
                    Zones = false;
                    Arterials = false;
                    Highways = false;
                    Transit = true;
                    Notes = true;
                    break;
                default:
                    Zones = true;
                    Arterials = true;
                    Highways = true;
                    Transit = true;
                    Notes = true;
                    break;
            }
        }

        /// <summary>拒绝将非数传给渲染器。</summary>
        public float Opacity
        {
            get { return opacity; }
            set
            {
                if (float.IsNaN(value))
                {
                    value = DefaultOpacity;
                }
                opacity = Math.Min(MaxOpacity, Math.Max(MinOpacity, value));
            }
        }
    }
}
