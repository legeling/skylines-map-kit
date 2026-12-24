using System;
using System.Collections.Generic;

namespace SkylinesMapPlanner.Core
{
    /// <summary>在相机四角射线上投影地面附近的高度范围，避免把整片远裁剪面当作可见地块。</summary>
    public struct OverlayViewport
    {
        private const float MapLimitM = (float)CoordinateFrame.MaxSizeKm * CoordinateFrame.MetresPerKm;
        private const float VerticalMarginM = 2000f;
        private const float Parallel = 0.00001f;
        private float minX;
        private float maxX;
        private float minZ;
        private float maxZ;
        private bool initialized;

        /// <summary>用近、远裁剪面对应的角点限定射线。掠过地平线时保留远端，并覆盖整张地图的地形高差。</summary>
        public void Include(
            WorldXZ near,
            WorldXZ far,
            float nearHeight,
            float farHeight)
        {
            float drop = nearHeight - farHeight;
            if (drop <= Parallel || farHeight >= -VerticalMarginM)
            {
                Expand(near);
                Expand(far);
                return;
            }
            // 相机可能位于高山俯视低谷或海上俯视山地，扩大垂直安全余量防止抬高或斜视时裁剪掉可见地形。
            WorldXZ delta = far.Sub(near);
            float start = Math.Max(0, (nearHeight - VerticalMarginM) / drop);
            float end = Math.Max(0, (nearHeight + VerticalMarginM) / drop);
            Expand(near.Add(delta.Scale(start)));
            Expand(near.Add(delta.Scale(end)));
        }

        private void Expand(WorldXZ point)
        {
            if (!initialized)
            {
                minX = maxX = point.X;
                minZ = maxZ = point.Z;
                initialized = true;
                return;
            }
            minX = Math.Min(minX, point.X);
            maxX = Math.Max(maxX, point.X);
            minZ = Math.Min(minZ, point.Z);
            maxZ = Math.Max(maxZ, point.Z);
        }

        /// <summary>任意视角高度都保留完整街坊与支路线条，仅按屏幕可见区域与上限做视锥裁剪。</summary>
        public void Query(
            OverlayScene scene,
            float height,
            int budget,
            List<int> lines,
            List<int> rings)
        {
            if (!initialized)
            {
                scene.QueryVisible(
                    -MapLimitM,
                    MapLimitM,
                    -MapLimitM,
                    MapLimitM,
                    true,
                    budget,
                    lines,
                    rings);
                return;
            }
            scene.QueryVisible(
                minX - OverlayScene.ViewMarginM,
                maxX + OverlayScene.ViewMarginM,
                minZ - OverlayScene.ViewMarginM,
                maxZ + OverlayScene.ViewMarginM,
                true,
                budget,
                lines,
                rings);
        }
    }
}
