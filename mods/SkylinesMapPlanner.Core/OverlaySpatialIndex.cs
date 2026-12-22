using System;
using System.Collections.Generic;

namespace SkylinesMapPlanner.Core
{
    /// <summary>场景独占网格和查询缓冲，两代游戏均在各自的渲染线程串行使用。</summary>
    public sealed partial class OverlayScene
    {
        public const float DetailHeightThresholdM = 1500f;
        public const float ViewMarginM = 120f;
        private readonly OverlaySpatialIndex index;
        public int TotalSegmentCount { get { return Segments.Length; } }
        public int MainSegmentCount { get { return Segments.Length - index.DetailCount; } }
        public int DetailSegmentCount { get { return index.DetailCount; } }

        /// <summary>按原始绘制次序返回可见索引。预算只削减细节，主骨架和圆圈始终保留。首次扩容后复用调用方列表。</summary>
        /// <exception cref="ArgumentNullException">调用方没有提供结果缓冲区。</exception>
        public void QueryVisible(
            float minX,
            float maxX,
            float minZ,
            float maxZ,
            bool includeDetail,
            int maxSegments,
            List<int> outSegmentIndices,
            List<int> outCircleIndices)
        {
            if (outSegmentIndices == null || outCircleIndices == null)
            {
                throw new ArgumentNullException("Missing overlay query buffers");
            }
            outSegmentIndices.Clear();
            outCircleIndices.Clear();
            if (minX > maxX || minZ > maxZ)
            {
                return;
            }

            // 一次预留最坏情况的容量，移动镜头进入高密度路网时不会再次分配。
            int capacity = Math.Min(TotalSegmentCount, Math.Max(MainSegmentCount, maxSegments));
            if (outSegmentIndices.Capacity < capacity)
            {
                outSegmentIndices.Capacity = capacity;
            }
            if (outCircleIndices.Capacity < Circles.Length)
            {
                outCircleIndices.Capacity = Circles.Length;
            }
            var viewport = new BoundsXZ
            {
                MinX = minX,
                MaxX = maxX,
                MinZ = minZ,
                MaxZ = maxZ
            };
            index.Collect(viewport, includeDetail && maxSegments > 0);
            index.Emit(maxSegments, outSegmentIndices, outCircleIndices);
        }

        private struct BoundsXZ
        {
            internal float MinX;
            internal float MaxX;
            internal float MinZ;
            internal float MaxZ;

            internal bool Intersects(BoundsXZ other)
            {
                return MinX <= other.MaxX && MaxX >= other.MinX &&
                    MinZ <= other.MaxZ && MaxZ >= other.MinZ;
            }
        }

        /// <summary>主骨架和细节分桶，高空时不遍历街坊支路。圆圈编号排在线段之后，共用去重和排序逻辑。</summary>
        private sealed class OverlaySpatialIndex
        {
            private const int Side = 32;
            private const int Cells = Side * Side;
            private const int WordBits = sizeof(uint) * 8;
            private const float Half = 0.5f;
            private readonly List<int>[] main = new List<int>[Cells];
            private readonly List<int>[] detail = new List<int>[Cells];
            private readonly OverlaySegment[] segments;
            private readonly BoundsXZ[] bounds;
            private readonly int[] visits;
            private readonly uint[] visible;
            private readonly float scale;
            private int stamp;
            private int mainHits;
            private int detailHits;
            internal readonly int DetailCount;

            internal OverlaySpatialIndex(OverlaySegment[] lines, OverlayCircle[] rings, float span)
            {
                scale = Side / span;
                segments = lines;
                int count = lines.Length + rings.Length;
                bounds = new BoundsXZ[count];
                visits = new int[count];
                visible = new uint[(count + WordBits - 1) / WordBits];
                for (int i = 0; i < lines.Length; i++)
                {
                    OverlaySegment line = lines[i];
                    float radius = line.WidthM * Half;
                    bounds[i] = new BoundsXZ
                    {
                        MinX = Math.Min(line.Start.X, line.End.X) - radius,
                        MaxX = Math.Max(line.Start.X, line.End.X) + radius,
                        MinZ = Math.Min(line.Start.Z, line.End.Z) - radius,
                        MaxZ = Math.Max(line.Start.Z, line.End.Z) + radius
                    };
                    if (line.DetailOnly)
                    {
                        DetailCount++;
                        Insert(detail, i);
                    }
                    else
                    {
                        Insert(main, i);
                    }
                }
                for (int i = 0; i < rings.Length; i++)
                {
                    OverlayCircle ring = rings[i];
                    bounds[lines.Length + i] = new BoundsXZ
                    {
                        MinX = ring.Center.X - ring.RadiusM,
                        MaxX = ring.Center.X + ring.RadiusM,
                        MinZ = ring.Center.Z - ring.RadiusM,
                        MaxZ = ring.Center.Z + ring.RadiusM
                    };
                    Insert(main, lines.Length + i);
                }
            }

            private int Cell(float position)
            {
                float cell = position * scale + Side * Half;
                return (int)Math.Max(0, Math.Min(Side - 1, cell));
            }

            private void Insert(List<int>[] grid, int id)
            {
                BoundsXZ box = bounds[id];
                int left = Cell(box.MinX);
                int right = Cell(box.MaxX);
                int bottom = Cell(box.MinZ);
                int top = Cell(box.MaxZ);
                for (int z = bottom; z <= top; z++)
                {
                    for (int x = left; x <= right; x++)
                    {
                        int cell = z * Side + x;
                        if (grid[cell] == null)
                        {
                            grid[cell] = new List<int>();
                        }
                        grid[cell].Add(id);
                    }
                }
            }

            /// <summary>长线和大圆可能横跨多格，每帧仅第一次遇到时做相交判断。</summary>
            internal void Collect(BoundsXZ view, bool includeDetail)
            {
                if (stamp == int.MaxValue)
                {
                    Array.Clear(visits, 0, visits.Length);
                    stamp = 0;
                }
                stamp++;
                mainHits = 0;
                detailHits = 0;
                int left = Cell(view.MinX);
                int right = Cell(view.MaxX);
                int bottom = Cell(view.MinZ);
                int top = Cell(view.MaxZ);
                for (int z = bottom; z <= top; z++)
                {
                    for (int x = left; x <= right; x++)
                    {
                        int cell = z * Side + x;
                        Visit(main[cell], view);
                        if (includeDetail)
                        {
                            Visit(detail[cell], view);
                        }
                    }
                }
            }

            private void Visit(List<int> bucket, BoundsXZ view)
            {
                if (bucket == null)
                {
                    return;
                }
                for (int i = 0; i < bucket.Count; i++)
                {
                    int id = bucket[i];
                    if (visits[id] == stamp)
                    {
                        continue;
                    }
                    visits[id] = stamp;
                    if (!bounds[id].Intersects(view))
                    {
                        continue;
                    }
                    if (id < segments.Length && !Crosses(segments[id], view))
                    {
                        continue;
                    }
                    visible[id / WordBits] |= 1u << (id % WordBits);
                    if (id >= segments.Length)
                    {
                        continue;
                    }
                    if (segments[id].DetailOnly)
                    {
                        detailHits++;
                    }
                    else
                    {
                        mainHits++;
                    }
                }
            }

            /// <summary>长斜线的包围盒可能覆盖整张地图。沿线段法向再投影一次，剔除只碰到包围盒的视口。</summary>
            private static bool Crosses(OverlaySegment line, BoundsXZ view)
            {
                WorldXZ normal = line.End.Sub(line.Start).Left;
                float dx = view.MinX + view.MaxX - line.Start.X - line.End.X;
                float dz = view.MinZ + view.MaxZ - line.Start.Z - line.End.Z;
                float extent = Math.Abs(normal.X) * (view.MaxX - view.MinX + line.WidthM)
                    + Math.Abs(normal.Z) * (view.MaxZ - view.MinZ + line.WidthM);
                return Math.Abs(normal.X * dx + normal.Z * dz) <= extent;
            }

            /// <summary>按位图顺序输出，跳过整块空索引，不调用老 Mono 可能分配比较器的 Sort。余量均匀分给细节。</summary>
            internal void Emit(int budget, List<int> lines, List<int> rings)
            {
                int quota = Math.Min(detailHits, Math.Max(0, budget) - mainHits);
                int accumulator = detailHits / 2;
                for (int word = 0; word < visible.Length; word++)
                {
                    uint mask = visible[word];
                    if (mask == 0)
                    {
                        continue;
                    }
                    visible[word] = 0;
                    for (int id = word * WordBits; mask != 0; id++, mask >>= 1)
                    {
                        if ((mask & 1u) == 0)
                        {
                            continue;
                        }
                        if (id >= segments.Length)
                        {
                            rings.Add(id - segments.Length);
                            continue;
                        }
                        if (!segments[id].DetailOnly || TakeDetail(quota, ref accumulator))
                        {
                            lines.Add(id);
                        }
                    }
                }
            }

            private bool TakeDetail(int quota, ref int accumulator)
            {
                if (quota <= 0)
                {
                    return false;
                }
                accumulator += quota;
                if (accumulator < detailHits)
                {
                    return false;
                }
                accumulator -= detailHits;
                return true;
            }
        }
    }
}
