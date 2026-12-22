using System;
using System.Collections.Generic;

namespace SkylinesMapPlanner.Core
{
    /// <summary>按 assets.ts 的 8 米小格表和候选顺序放置固定设施。</summary>
    internal sealed class AssetFootprints
    {
        private static readonly Dictionary<string, WorldXZ[]> CS1 =
            new Dictionary<string, WorldXZ[]>
            {
                { "airport", new[]
                    {
                        new WorldXZ(64, 64),
                        new WorldXZ(64, 22)
                    }
                },
                { "port", new[] { new WorldXZ(15, 8) } },
                { "rail_hub", new[]
                    {
                        new WorldXZ(16, 3),
                        new WorldXZ(16, 6)
                    }
                },
                { "university", new[] { new WorldXZ(14, 8) } },
                { "power", new[] { new WorldXZ(6, 5) } },
                { "water_supply", new[] { new WorldXZ(3, 5) } },
                { "sewage", new[] { new WorldXZ(8, 9) } }
            };
        private static readonly Dictionary<string, WorldXZ[]> CS2 =
            new Dictionary<string, WorldXZ[]>
            {
                { "airport", new[]
                    {
                        new WorldXZ(170, 158),
                        new WorldXZ(142, 47)
                    }
                },
                { "port", new[]
                    {
                        new WorldXZ(56, 33),
                        new WorldXZ(38, 11)
                    }
                },
                { "rail_hub", new[]
                    {
                        new WorldXZ(25, 14),
                        new WorldXZ(38, 17)
                    }
                },
                { "university", new[] { new WorldXZ(40, 28) } },
                { "power", new[] { new WorldXZ(50, 40) } },
                { "water_supply", new[] { new WorldXZ(4, 6) } },
                { "sewage", new[] { new WorldXZ(12, 10) } }
            };
        private static readonly float[] Slides =
        {
            0f,
            -0.5f,
            0.5f,
            -1f,
            1f
        };
        private readonly WorldXZ[] polygon;
        private readonly WorldXZ axis;
        private readonly WorldXZ center;
        private readonly WorldXZ size;

        /// <summary>取最长边方向的包围框，避免倾斜地块被强制转成正北朝向。</summary>
        internal AssetFootprints(WorldXZ[] polygon)
        {
            this.polygon = polygon;
            WorldXZ longest = default(WorldXZ);
            for (int i = 0; i < polygon.Length; i++)
            {
                WorldXZ edge = polygon[(i + 1) % polygon.Length].Sub(polygon[i]);
                if (edge.Length > longest.Length)
                {
                    longest = edge;
                }
            }
            axis = longest.Scale(1 / longest.Length);
            float minU = float.MaxValue;
            float minV = float.MaxValue;
            float maxU = float.MinValue;
            float maxV = float.MinValue;
            foreach (WorldXZ p in polygon)
            {
                minU = Math.Min(minU, p.Dot(axis));
                minV = Math.Min(minV, p.Dot(axis.Left));
                maxU = Math.Max(maxU, p.Dot(axis));
                maxV = Math.Max(maxV, p.Dot(axis.Left));
            }
            center = axis.Scale((minU + maxU) / 2).Add(axis.Left.Scale((minV + maxV) / 2));
            size = new WorldXZ(maxU - minU, maxV - minV);
        }

        /// <summary>先匹配货运锚点，再尝试两个朝向。放不下仍返回实际尺寸供红色虚线警示。</summary>
        internal WorldXZ[] Place(
            MapPlan plan,
            CoordinateFrame frame,
            string category,
            out bool fits)
        {
            fits = false;
            var table = CS2;
            if (plan.GameVersion == "cs1")
            {
                table = CS1;
            }
            if (!table.TryGetValue(category, out WorldXZ[] options))
            {
                return null;
            }
            if (category == "rail_hub")
            {
                int station = 0;
                foreach (var mark in plan.Landmarks)
                {
                    if (mark.Kind == "freight_station" && Inside(frame.ToWorldXZ(mark.Position)))
                    {
                        station = 1;
                        break;
                    }
                }
                options = new[] { options[station] };
            }
            WorldXZ half = default(WorldXZ);
            foreach (WorldXZ cells in options)
            {
                half = cells.Scale(CoordinateFrame.CellM / 2);
                WorldXZ[] outline = Seat(half, axis, size) ??
                    Seat(half, axis.Left, new WorldXZ(size.Z, size.X));
                if (outline != null)
                {
                    fits = true;
                    return outline;
                }
            }
            return Rectangle(center, axis, half);
        }

        /// <summary>按主轴可用余量滑动外框，避免仅检查包围框时误判凹形地块。</summary>
        private WorldXZ[] Seat(WorldXZ half, WorldXZ u, WorldXZ span)
        {
            WorldXZ slack = span.Scale(0.5f).Sub(half);
            if (slack.X < 0 || slack.Z < 0)
            {
                return null;
            }
            foreach (float x in Slides)
            {
                foreach (float z in Slides)
                {
                    WorldXZ at = center.Add(u.Scale(x * slack.X)).Add(u.Left.Scale(z * slack.Z));
                    var corners = Rectangle(at, u, half);
                    if (Within(corners))
                    {
                        return corners;
                    }
                }
            }
            return null;
        }

        private static WorldXZ[] Rectangle(WorldXZ at, WorldXZ u, WorldXZ half)
        {
            WorldXZ width = u.Scale(half.X);
            WorldXZ depth = u.Left.Scale(half.Z);
            return new[]
            {
                at.Sub(width).Sub(depth),
                at.Add(width).Sub(depth),
                at.Add(width).Add(depth),
                at.Sub(width).Add(depth)
            };
        }

        private bool Within(WorldXZ[] corners)
        {
            for (int i = 0; i < corners.Length; i++)
            {
                WorldXZ mid = corners[i].Add(corners[(i + 1) % corners.Length]).Scale(0.5f);
                if (!Inside(corners[i]) || !Inside(mid))
                {
                    return false;
                }
            }
            return true;
        }

        internal bool Inside(WorldXZ p)
        {
            bool hit = false;
            WorldXZ a = polygon[polygon.Length - 1];
            foreach (WorldXZ b in polygon)
            {
                if ((a.Z > p.Z) != (b.Z > p.Z)
                    && p.X < (b.X - a.X) * (p.Z - a.Z) / (b.Z - a.Z) + a.X)
                {
                    hit = !hit;
                }
                a = b;
            }
            return hit;
        }
    }
}
