using System;
using System.Collections.Generic;

namespace SkylinesMapPlanner.Core
{
    /// <summary>在相机四角射线上投影地面附近的高度范围，避免把整片远裁剪面当作可见地块。</summary>
    public struct OverlayViewport
    {
        private const float MapLimitM = (float)CoordinateFrame.MaxSizeKm * CoordinateFrame.MetresPerKm;
        private const float Parallel = 0.00001f;
        private float minX;
        private float maxX;
        private float minZ;
        private float maxZ;
        private bool initialized;

        /// <summary>用近、远裁剪面对应的角点限定射线。掠过地平线时保留远端，避免平视时缺图。</summary>
        public void Include(
            WorldXZ near,
            WorldXZ far,
            float nearHeight,
            float farHeight)
        {
            float drop = nearHeight - farHeight;
            if (drop <= Parallel || farHeight >= -OverlayScene.ViewMarginM)
            {
                Expand(near);
                Expand(far);
                return;
            }
            // 近端可能位于山坡上方，远端可能落入河谷，同时覆盖参考高度上下的安全余量。
            WorldXZ delta = far.Sub(near);
            float start = Math.Max(0, (nearHeight - OverlayScene.ViewMarginM) / drop);
            float end = Math.Max(0, (nearHeight + OverlayScene.ViewMarginM) / drop);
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

        /// <summary>相机尚未就绪时只查全图主骨架，不把全部支路送入渲染器。</summary>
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
                    false,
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
                height <= OverlayScene.DetailHeightThresholdM,
                budget,
                lines,
                rings);
        }
    }
}
