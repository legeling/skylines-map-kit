using Colossal.Mathematics;
using Colossal.Serialization.Entities;
using Game;
using Game.Rendering;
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
            Mod.Settings?.Tick(World);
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
            OverlayRenderSystem.Buffer buffer = overlay.GetBuffer(out var dependencies);
            dependencies.Complete();
            // 按构建顺序穿插站点与立交，避免地下圆圈最后绘制而盖住桥面。
            int circleIndex = 0;
            for (int i = 0; i <= scene.Segments.Length; i++)
            {
                while (circleIndex < scene.Circles.Length && scene.Circles[circleIndex].BeforeSegment == i)
                {
                    var ring = scene.Circles[circleIndex++];
                    buffer.DrawCircle(
                        Tint(ring.Color),
                        Color.clear,
                        RingWidthM,
                        OverlayRenderSystem.StyleFlags.Projected,
                        FullCircle,
                        Sample(ref heightData, ring.Center),
                        ring.RadiusM * DiameterFactor);
                }
                if (i == scene.Segments.Length)
                {
                    break;
                }
                var line = scene.Segments[i];
                Color color = Tint(line.Color);
                var segment = new Line3.Segment(
                    Sample(ref heightData, line.Start),
                    Sample(ref heightData, line.End));
                if (line.Dashed)
                {
                    buffer.DrawDashedLine(
                        color,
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
