using System.Collections.Generic;
using Colossal.Mathematics;
using Colossal.Serialization.Entities;
using Game;
using Game.Rendering;
using Game.SceneFlow;
using Game.Simulation;
using SkylinesMapPlanner.Core;
using Unity.Mathematics;
using UnityEngine;

namespace SkylinesMapPlanner.CS2
{
    /// <summary>在主循环消费请求和键位，避免一个系统在两个阶段重复绘制。</summary>
    public partial class CompanionMainLoop : GameSystemBase
    {
        /// <summary>切换前释放旧图纸，避免新城市沿用上个存档的数据。</summary>
        protected override void OnGamePreload(Purpose purpose, GameMode mode)
        {
            Mod.Settings?.CloseSession();
            base.OnGamePreload(purpose, mode);
        }

        /// <summary>按当前城市名匹配测绘工程的收件箱。</summary>
        protected override void OnGameLoadingComplete(Purpose purpose, GameMode mode)
        {
            base.OnGameLoadingComplete(purpose, mode);
            if ((mode & GameMode.Game) != 0)
            {
                Mod.Settings?.OpenSession(Cs2MapExporter.CurrentName(World));
            }
        }

        /// <summary>即使图层隐藏，也要响应导出和下一次快捷键。</summary>
        protected override void OnUpdate()
        {
            var settings = Mod.Settings;
            if (settings == null)
            {
                return;
            }
            // 存档已打开时启用 Mod 不会补发加载回调，只在游戏结束加载后补建一次会话。
            var manager = GameManager.instance;
            if (!settings.InCity && !manager.isGameLoading && (manager.gameMode & GameMode.Game) != 0)
            {
                settings.OpenSession(Cs2MapExporter.CurrentName(World));
            }
            settings.Tick(World);
        }

        /// <summary>世界销毁时释放主循环持有的会话。</summary>
        protected override void OnDestroy()
        {
            Mod.Settings?.CloseSession();
            base.OnDestroy();
        }
    }

    /// <summary>在原生渲染阶段提交已缓存的施工图，地形高程随地形编辑实时更新。</summary>
    public partial class OverlayRenderJobSystem : GameSystemBase
    {
        // CS2 原生 OverlayRenderSystem 走 GPU 实例化合批，放宽预算确保任意高空俯瞰全图时不丢线。
        private const int SegmentBudget = 65536;
        private const int InitialVisibleCapacity = 4096;
        private static readonly Vector2[] ViewCorners =
        {
            Vector2.zero,
            Vector2.right,
            Vector2.up,
            Vector2.one
        };
        private readonly List<int> visibleLines = new List<int>(InitialVisibleCapacity);
        private readonly List<int> visibleRings = new List<int>();
        private const float DiameterFactor = 2f;
        private const float RingWidthM = 2f;
        private const float NoOutline = 0f;
        private static readonly float2 FullCircle = new float2(0f, 1f);
        private OverlayRenderSystem overlay;
        private TerrainSystem terrain;

        /// <summary>仅缓存当前世界的系统引用，原生缓冲区只在当前帧借用。</summary>
        protected override void OnCreate()
        {
            base.OnCreate();
            overlay = World.GetOrCreateSystemManaged<OverlayRenderSystem>();
            terrain = World.GetOrCreateSystemManaged<TerrainSystem>();
        }

        /// <summary>等待原生写入依赖后同步提交；使用投影样式使长线中段也贴合地形。</summary>
        protected override void OnUpdate()
        {
            CompanionSettings settings = Mod.Settings;
            OverlayScene scene = settings?.Session?.Scene;
            if (scene == null || !settings.ShowOverlay || (scene.Segments.Length == 0 && scene.Circles.Length == 0))
            {
                return;
            }
            TerrainHeightData heightData = terrain.GetHeightData();
            if (!heightData.isCreated)
            {
                return;
            }
            QueryView(scene, ref heightData);
            if (visibleLines.Count == 0 && visibleRings.Count == 0)
            {
                return;
            }
            OverlayRenderSystem.Buffer buffer = overlay.GetBuffer(out var dependencies);
            dependencies.Complete();
            // 裁剪后相邻可见索引不再连续，跳过的线段之前的圆圈也要按原顺序提交。
            // 连续折线复用上一段的终点。只在当前帧内缓存，地形编辑后仍实时贴地。
            float3 previousEnd = default(float3);
            int circleIndex = 0;
            for (int i = 0; i <= visibleLines.Count; i++)
            {
                int nextLine = scene.Segments.Length;
                if (i < visibleLines.Count)
                {
                    nextLine = visibleLines[i];
                }
                while (circleIndex < visibleRings.Count && scene.Circles[visibleRings[circleIndex]].BeforeSegment <= nextLine)
                {
                    var ring = scene.Circles[visibleRings[circleIndex++]];
                    buffer.DrawCircle(
                        Tint(ring.Color),
                        Color.clear,
                        RingWidthM,
                        OverlayRenderSystem.StyleFlags.Projected,
                        FullCircle,
                        Sample(ref heightData, ring.Center),
                        ring.RadiusM * DiameterFactor);
                }
                if (i == visibleLines.Count)
                {
                    break;
                }
                var line = scene.Segments[nextLine];
                Color color = Tint(line.Color);
                float3 start = previousEnd;
                if (i == 0 || start.x != line.Start.X || start.z != line.Start.Z)
                {
                    start = Sample(ref heightData, line.Start);
                }
                previousEnd = Sample(ref heightData, line.End);
                var segment = new Line3.Segment(start, previousEnd);
                if (line.Dashed)
                {
                    // 显式开启地形投影标志，避免地下线路与空间不足红虚框在起伏山地穿山或悬空。
                    buffer.DrawDashedLine(
                        color,
                        color,
                        NoOutline,
                        OverlayRenderSystem.StyleFlags.Projected,
                        segment,
                        line.WidthM,
                        OverlayGeometry.DashM,
                        OverlayGeometry.GapM);
                    continue;
                }
                buffer.DrawLine(
                    color,
                    color,
                    NoOutline,
                    OverlayRenderSystem.StyleFlags.Projected,
                    segment,
                    line.WidthM,
                    default(float2));
            }
            // 本帧没有异步写任务，提交已完成的句柄，不能把借用的 Buffer 留给下一帧。
            overlay.AddBufferWriter(default);
        }

        /// <summary>在规划平面已有的 XZ 坐标处采样真实地形，禁止再次缩放或翻转。</summary>
        private static float3 Sample(ref TerrainHeightData heightData, WorldXZ point)
        {
            var pos = new float3(point.X, 0f, point.Z);
            pos.y = TerrainUtils.SampleHeight(ref heightData, pos);
            return pos;
        }

        /// <summary>只投影视口四角，不创建视锥平面数组。相机离地高度决定是否需要查询细节桶。</summary>
        private void QueryView(OverlayScene scene, ref TerrainHeightData heightData)
        {
            Camera camera = Camera.main;
            var view = new OverlayViewport();
            float height = 0;
            if (camera != null)
            {
                Vector3 position = camera.transform.position;
                float ground = TerrainUtils.SampleHeight(ref heightData, new float3(position.x, 0, position.z));
                height = position.y - ground;
                float near = camera.nearClipPlane;
                float far = camera.farClipPlane;
                foreach (Vector2 corner in ViewCorners)
                {
                    Vector3 a = camera.ViewportToWorldPoint(new Vector3(corner.x, corner.y, near));
                    Vector3 b = camera.ViewportToWorldPoint(new Vector3(corner.x, corner.y, far));
                    view.Include(
                        new WorldXZ(a.x, a.z),
                        new WorldXZ(b.x, b.z),
                        a.y - ground,
                        b.y - ground);
                }
            }
            view.Query(
                scene,
                height,
                SegmentBudget,
                visibleLines,
                visibleRings);
        }

        private static Color Tint(OverlayColor color)
        {
            return new Color(
                color.R,
                color.G,
                color.B,
                color.A);
        }

        /// <summary>释放本世界关联的图纸引用，原生系统及其缓冲区由世界自身销毁。</summary>
        protected override void OnDestroy()
        {
            Mod.Settings?.CloseSession();
            terrain = null;
            overlay = null;
            base.OnDestroy();
        }
    }
}
