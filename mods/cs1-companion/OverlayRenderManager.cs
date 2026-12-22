using System;
using System.Reflection;
using ColossalFramework;
using ColossalFramework.Math;
using SkylinesMapPlanner.Core;
using UnityEngine;
using OverlayProperties = RenderProperties;

namespace SkylinesMapPlanner.CS1
{
    /// <summary>复用游戏的渲染属性类型，只提交原生地形叠加层，不创建材质或修改模拟数据。</summary>
    public sealed class OverlayRenderManager :
        SimulationManagerBase<OverlayRenderManager, OverlayProperties>,
        IRenderableManager
    {
        private const float MinimumY = -100000f;
        private const float MaximumY = 100000f;
        private const float DiameterFactor = 2f;
        private const BindingFlags RegistryFlags = BindingFlags.NonPublic | BindingFlags.Public | BindingFlags.Static;
        private bool attached;
        private PlanSession session;
        private PlanManagerPanel panel;

        /// <summary>注册只依赖游戏公开方法，反射访问失败不能阻止入口面板显示。</summary>
        internal void Attach(PlanSession current, PlanManagerPanel view)
        {
            if (attached)
            {
                return;
            }
            session = current;
            panel = view;
            RenderManager.RegisterRenderableManager(this);
            attached = true;
            Debug.Log(CompanionLoading.Prefix + "原生叠加渲染已注册");
        }

        /// <summary>立即停止绘制并清掉引用。游戏无公开注销方法，只有此处读取内部列表。</summary>
        internal void Detach()
        {
            attached = false;
            session = null;
            panel = null;
            try
            {
                FieldInfo field = typeof(RenderManager).GetField("m_renderables", RegistryFlags);
                if (field != null && field.GetValue(null) is FastList<IRenderableManager> registry)
                {
                    registry.Remove(this);
                    Debug.Log(CompanionLoading.Prefix + "已移除原生渲染管理器");
                    return;
                }
                Debug.LogWarning(CompanionLoading.Prefix + "未发现渲染列表，已停止绘制");
            }
            catch (Exception ex)
            {
                Debug.LogWarning(CompanionLoading.Prefix + "注销渲染管理器失败，已停止绘制");
                Debug.LogException(ex);
            }
        }

        // 独立于面板显隐，隐藏后仍可接收快捷键及模拟线程的测绘结果。
        private void Update()
        {
            if (panel != null)
            {
                panel.Tick();
            }
        }

        /// <summary>只遍历已缓存的结构体数组。零高度端点配合全高程范围交由原生效果投影。</summary>
        protected override void EndOverlayImpl(RenderManager.CameraInfo cameraInfo)
        {
            if (!attached || session == null || session.Scene == null)
            {
                return;
            }
            OverlayScene scene = session.Scene;
            var effect = RenderManager.instance.OverlayEffect;
            // 按构建顺序穿插站点与立交，避免地下圆圈最后绘制而盖住桥面。
            int circleIndex = 0;
            for (int i = 0; i <= scene.Segments.Length; i++)
            {
                while (circleIndex < scene.Circles.Length && scene.Circles[circleIndex].BeforeSegment == i)
                {
                    OverlayCircle circle = scene.Circles[circleIndex++];
                    effect.DrawCircle(
                        cameraInfo,
                        Tint(circle.Color),
                        Position(circle.Center),
                        circle.RadiusM * DiameterFactor,
                        MinimumY,
                        MaximumY,
                        false,
                        true);
                }
                if (i == scene.Segments.Length)
                {
                    break;
                }
                OverlaySegment line = scene.Segments[i];
                float dash = 0f;
                if (line.Dashed)
                {
                    dash = OverlayGeometry.DashM;
                }
                effect.DrawSegment(
                    cameraInfo,
                    Tint(line.Color),
                    new Segment3(Position(line.Start), Position(line.End)),
                    line.WidthM,
                    dash,
                    MinimumY,
                    MaximumY,
                    false,
                    true);
            }
        }

        private static Color Tint(OverlayColor color)
        {
            return new Color(
                color.R,
                color.G,
                color.B,
                color.A);
        }

        private static Vector3 Position(WorldXZ point)
        {
            return new Vector3(point.X, 0, point.Z);
        }
    }
}
