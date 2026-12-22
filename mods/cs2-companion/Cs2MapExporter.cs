using System;
using Game.City;
using Game.Common;
using Game.Net;
using Game.Prefabs;
using Game.Simulation;
using Game.Tools;
using SkylinesMapPlanner.Core;
using Unity.Collections;
using Unity.Entities;
using Unity.Mathematics;

namespace SkylinesMapPlanner.CS2
{
    /// <summary>只在游戏主循环借用当前世界的测绘数据，设置页不直接访问 ECS。</summary>
    internal static class Cs2MapExporter
    {
        private const float WetDepthM = 0.01f;
        private const string Untitled = "未命名城市";

        /// <summary>使用与导出一致的城市名生成工作目录。</summary>
        internal static string CurrentName(World world)
        {
            string city = world.GetOrCreateSystemManaged<CityConfigurationSystem>().cityName;
            if (string.IsNullOrWhiteSpace(city))
            {
                return Untitled;
            }
            return city;
        }

        /// <summary>等待水面写入完成，在同一帧内采样真实高程、水深、交通网络并原子落盘。</summary>
        /// <exception cref="InvalidOperationException">地形或水面尚未加载。</exception>
        /// <exception cref="System.IO.IOException">测绘目录无法写入。</exception>
        internal static string Export(World world, PlanStorage storage, string name)
        {
            var terrain = world.GetOrCreateSystemManaged<TerrainSystem>();
            var water = world.GetOrCreateSystemManaged<WaterSystem>();
            TerrainHeightData heights = terrain.GetHeightData(true);
            var surface = water.GetSurfaceData(out var dependencies);
            dependencies.Complete();
            if (!heights.isCreated || !surface.isCreated)
            {
                throw new InvalidOperationException("地形或水域尚未就绪，请在城市加载完成后再试");
            }

            var input = new MapExportInput("cs2", name, water.SeaLevel);
            var geometry = new SurveyGeometry(input);
            for (int i = 0; i < input.HeightsM.Length; i++)
            {
                WorldXZ at = geometry.Position(i);
                var position = new float3(at.X, 0, at.Z);
                position.y = TerrainUtils.SampleHeight(ref heights, position);
                input.HeightsM[i] = position.y;
                if (WaterUtils.SampleDepth(ref surface, position) > WetDepthM)
                {
                    input.WetCells[i] = 1;
                }
            }
            ReadNetwork(world.EntityManager, geometry);
            string mapId = MapSurveyExport.MapId(input.GameVersion, name);
            var saved = storage.SaveExportedMap(mapId, MapSurveyExport.BuildProjectJson(input));
            try
            {
                string prompt = MapSurveyExport.BuildAgentPrompt(
                    input.GameVersion,
                    name,
                    mapId,
                    saved.Path,
                    storage.MapFolder(mapId));
                // 仅在主循环触碰系统剪贴板；不允许后台搜索或下载改写玩家剪贴板。
#if HAS_IMGUI
                UnityEngine.GUIUtility.systemCopyBuffer = prompt;
#else
                // Game.dll 已引用此公开属性。精简参考包构建时，延迟到游戏加载后再绑定同一属性。
                Type utility = Type.GetType("UnityEngine.GUIUtility, UnityEngine.IMGUIModule", true);
                utility.GetProperty("systemCopyBuffer").SetValue(null, prompt, null);
#endif
                return saved.Message + "，已复制 AI 提示词！请粘贴给本地 AI 助手。 " + saved.Path;
            }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogException(ex);
                return saved.Message + "，未能复制提示词，请打开工作目录。 " + saved.Path;
            }
        }

        /// <summary>读取已建成的边而非车道，防止同一路段按车道重复导出，排除拆除和工具预览实体。</summary>
        private static void ReadNetwork(EntityManager manager, SurveyGeometry geometry)
        {
            var filter = new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<Edge>(),
                    ComponentType.ReadOnly<Curve>(),
                    ComponentType.ReadOnly<PrefabRef>()
                },
                Any = new[]
                {
                    ComponentType.ReadOnly<Road>(),
                    ComponentType.ReadOnly<TrainTrack>(),
                    ComponentType.ReadOnly<Waterway>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            };
            using (var query = manager.CreateEntityQuery(filter))
            using (var entities = query.ToEntityArray(Allocator.Temp))
            {
                foreach (Entity entity in entities)
                {
                    var curve = manager.GetComponentData<Curve>(entity).m_Bezier;
                    Entity prefab = manager.GetComponentData<PrefabRef>(entity).m_Prefab;
                    float width = 0;
                    if (manager.HasComponent<NetGeometryData>(prefab))
                    {
                        width = manager.GetComponentData<NetGeometryData>(prefab).m_DefaultWidth;
                    }
                    geometry.AddCurve(
                        Classify(manager, entity),
                        width,
                        XZ(curve.a),
                        XZ(curve.b),
                        XZ(curve.c),
                        XZ(curve.d));
                }
            }
        }

        private static string Classify(EntityManager manager, Entity entity)
        {
            if (manager.HasComponent<TrainTrack>(entity))
            {
                return "rail";
            }
            if (manager.HasComponent<Waterway>(entity))
            {
                return "navigation";
            }
            return "road";
        }

        private static WorldXZ XZ(float3 point)
        {
            return new WorldXZ(point.x, point.z);
        }
    }
}
