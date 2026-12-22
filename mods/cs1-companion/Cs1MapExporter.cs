using System;
using ColossalFramework;
using SkylinesMapPlanner.Core;
using UnityEngine;

namespace SkylinesMapPlanner.CS1
{
    /// <summary>在模拟线程读取同一时刻的地形、水域和网络，避免分段数组在遍历中被玩家拆建。</summary>
    internal sealed class Cs1MapExporter
    {
        private const float WaterOffsetM = 0f;
        private const float WetDepthM = 0.01f;
        private const float FullWidth = 2f;
        private const int FirstSegment = 1;
        private const VehicleInfo.VehicleType Ships = VehicleInfo.VehicleType.Ship | VehicleInfo.VehicleType.Ferry;
        private volatile bool completed;
        private volatile bool cancelled;
        private MapExportSaveResult saved;
        private string prompt;
        private int lineCount;
        private Exception failure;

        /// <summary>优先取原始地图名，旧存档缺失该字段时改用城市名。</summary>
        internal static string CurrentName()
        {
            var meta = SimulationManager.instance.m_metaData;
            if (meta != null && !string.IsNullOrEmpty(meta.m_MapName))
            {
                return meta.m_MapName;
            }
            if (meta != null && !string.IsNullOrEmpty(meta.m_CityName))
            {
                return meta.m_CityName;
            }
            return "未命名地图";
        }

        /// <summary>只排队一次；模拟线程不会持有面板或操作 UI。</summary>
        /// <exception cref="InvalidOperationException">游戏模拟尚未就绪。</exception>
        internal void Start(PlanStorage storage)
        {
            string name = CurrentName();
            Debug.Log(CompanionLoading.Prefix + "开始导出 " + name);
            SimulationManager.instance.AddAction(delegate()
            {
                try
                {
                    if (!cancelled)
                    {
                        Export(storage, name);
                    }
                }
                catch (Exception ex)
                {
                    failure = ex;
                }
                finally
                {
                    completed = true;
                }
            });
        }

        /// <summary>通过完成标志把结果交给主线程，旧存档的结果不会更新新面板。</summary>
        internal bool Finish(PlanSession session)
        {
            if (!completed)
            {
                return false;
            }
            if (failure != null)
            {
                Debug.LogException(failure);
                if (saved.Path != null)
                {
                    session.Report(saved.Message + "，无法准备 AI 提示词：" + failure.Message + "\n" + saved.Path);
                }
                else
                {
                    session.Report("导出失败：" + failure.Message);
                }
            }
            else
            {
                // GUIUtility 依赖 Unity 主线程。即使系统剪贴板被占用，也不丢失导出成功的提示。
                string message = saved.Message;
                try
                {
                    GUIUtility.systemCopyBuffer = prompt;
                    message += "，已复制 AI 提示词！请粘贴给本地 AI 助手。";
                }
                catch (Exception ex)
                {
                    Debug.LogException(ex);
                    message += "，剪贴板写入失败，请打开工作目录。";
                }
                session.Report(message + "\n" + saved.Path);
                Debug.Log(CompanionLoading.Prefix + message + " 交通线 " + lineCount + " 段 " + saved.Path);
            }
            return true;
        }

        internal void Cancel()
        {
            cancelled = true;
        }

        /// <summary>使用返回米制高度的世界坐标重载，河湖水面与地表独立采样。</summary>
        /// <exception cref="System.IO.IOException">工作目录不可写或出现路径冲突。</exception>
        /// <exception cref="ArgumentException">测绘样本不符合工程契约。</exception>
        private void Export(PlanStorage storage, string name)
        {
            TerrainManager terrain = TerrainManager.instance;
            var input = new MapExportInput("cs1", name, terrain.WaterSimulation.m_currentSeaLevel);
            var geometry = new SurveyGeometry(input);
            for (int i = 0; i < input.HeightsM.Length; i++)
            {
                if (cancelled)
                {
                    return;
                }
                WorldXZ at = geometry.Position(i);
                var position = new Vector3(at.X, 0, at.Z);
                float ground = terrain.SampleRawHeightSmooth(position);
                float surface = terrain.SampleRawHeightSmoothWithWater(position, false, WaterOffsetM);
                input.HeightsM[i] = ground;
                if (surface - ground > WetDepthM)
                {
                    input.WetCells[i] = 1;
                }
            }
            ReadNetwork(geometry);
            string json = MapSurveyExport.BuildProjectJson(input);
            if (cancelled)
            {
                return;
            }
            string id = MapSurveyExport.MapId(input.GameVersion, name);
            saved = storage.SaveExportedMap(id, json);
            lineCount = input.Lines.Count;
            prompt = MapSurveyExport.BuildAgentPrompt(
                input.GameVersion,
                name,
                id,
                saved.Path,
                storage.MapFolder(id));
        }

        /// <summary>仅保留有效道路、铁路、船舶及航空路径，桥梁和隧道仍使用原生端点及切向。</summary>
        private static void ReadNetwork(SurveyGeometry geometry)
        {
            NetManager manager = NetManager.instance;
            var segments = manager.m_segments.m_buffer;
            var nodes = manager.m_nodes.m_buffer;
            const NetSegment.Flags state = NetSegment.Flags.Created | NetSegment.Flags.Deleted;
            for (int i = FirstSegment; i < segments.Length; i++)
            {
                NetSegment segment = segments[i];
                if ((segment.m_flags & state) != NetSegment.Flags.Created)
                {
                    continue;
                }
                NetInfo info = segment.Info;
                string transport = Classify(info);
                if (transport == null)
                {
                    continue;
                }
                NetNode start = nodes[segment.m_startNode];
                NetNode end = nodes[segment.m_endNode];
                NetSegment.CalculateMiddlePoints(
                    start.m_position,
                    segment.m_startDirection,
                    end.m_position,
                    segment.m_endDirection,
                    (start.m_flags & NetNode.Flags.Middle) != 0,
                    (end.m_flags & NetNode.Flags.Middle) != 0,
                    out Vector3 b,
                    out Vector3 c);
                geometry.AddCurve(
                    transport,
                    info.m_halfWidth * FullWidth,
                    XZ(start.m_position),
                    XZ(b),
                    XZ(c),
                    XZ(end.m_position));
            }
        }

        private static WorldXZ XZ(Vector3 point)
        {
            return new WorldXZ(point.x, point.z);
        }

        private static string Classify(NetInfo info)
        {
            if (info == null || info.m_class == null)
            {
                return null;
            }
            if (info.m_class.m_service == ItemClass.Service.Road
                && (info.m_vehicleTypes & VehicleInfo.VehicleType.Car) != 0)
            {
                return "road";
            }
            switch (info.m_class.m_subService)
            {
                case ItemClass.SubService.PublicTransportTrain: return "rail";
                case ItemClass.SubService.PublicTransportShip: return "navigation";
                case ItemClass.SubService.PublicTransportPlane: return "air";
            }
            if ((info.m_vehicleTypes & Ships) != 0)
            {
                return "navigation";
            }
            return null;
        }
    }
}
