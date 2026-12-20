import type { PlanningStyle, PromptOptions } from '../types/planner';

const SCALE = Object.freeze({
  cs2Km: 14.336,
  cs1Km: 17.28,
});

const STYLE_GUIDANCE: Readonly<Record<PlanningStyle, string>> = Object.freeze({
  balanced:
    '均衡大都会型：高速外环 + 跨江双通道串联主副中心，可建区域饱满排布居住梯度、商办休闲、公园绿带与下风向/外围独立工业及货运枢纽。',
  transit_first:
    '公交/轨交优先（TOD）：先定多线成环 + 放射地铁与城轨干线，站周集聚商业核心、办公与高密住区，电车喂流，配套机场、大学城与铁路枢纽。',
  grid_metro:
    '美式/现代格网大都会（兼顾美学）：依托平地构建规整而富有韵律的主次干道方格网，融入中轴对景、滨水公园退界、街区广场与天际线层次，高速绕城不割裂街区，立体枢纽均匀分流。',
  scenic_clusters:
    '山水顺形组团：避让水域与陡坡山脊，沿河岸与山麓铺设滨水公园、休闲景区与农林生态带，路网顺等高线柔和展开，平地饱满落位住区与中心组团。',
});

const GAME_RULES = Object.freeze({
  cs2: [
    '代际机制（CS2 · 14.336 km · 529 格）：',
    '- 真实风向空气污染：重工业、石油、矿业与燃煤发电必须放在主导风向下风向，避开住宅、商住混合与大学城；',
    '- 完整居住梯度与商住混合：合理组合低/中/高密住宅与商住混合（mixed_use），在 CBD 与住区之间平滑过渡；',
    '- 道路自带水电管网：重点规划上游取水、下游排污（避开渔业上游）与下风向发电/高压外接；',
    '- 停车与跨航道桥港：CBD/枢纽周边留足停车与轨交分流，贴合航道布局深水港并注明跨航道桥净高。',
  ].join('\n'),
  cs1: [
    '代际机制（CS1 初代 · 17.28 km · 9/25/81 格）：',
    '- 无原版商住混合：高密商业与 After Dark 休闲/旅游区噪音极大，必须用办公区（office）或公园绿带隔开住宅（mixed_use 可用于标示休闲/旅游特色商业带并在 note 注明）；',
    '- 地面与噪音污染隔离：工业、矿油与发电以地面半径+噪音为主（风向主要用于风力发电），远离住宅与水塔；静止内陆湖排污须注明采用内陆水处理厂；',
    '- 主流 DLC 独立园区：合理落位 Parklife 公园景区、Industries 农/林/矿/油园区、Campus 大学城与 Airports 机场，水电独立铺设且第 1 期起步保持紧凑；',
    '- 防单道排队与铁路分线：遵循车道数学，主干道减少密集平交路口，工业港站配单向排队环路，客运铁路与货运铁路物理彻底分离。',
  ].join('\n'),
});

export const PLANNER_SYSTEM_PROMPT = [
  '你是资深《都市：天际线 II》（CS2）与《城市：天际线》（CS1）城市总体规划师。',
  '你的任务是根据玩家提供的地图地形、水系、风向、自然资源与既有路网，输出一份「整图规划饱满、分区与大设施齐全、路网与轨交成体系、可直接导入天际线规划器与游戏描红」的严格 JSON 总体规划。',
  '必须遵守真实城建与防堵车原则：',
  '1. 全图饱满且细致（美观 + 合理 + 不堵车并重）：默认按整图所有可建区域做终局规划（提示起始格与原版格数限制，仅当用户指定地块时才收缩范围）；同时交代清楚起步区细化接法与中长期拓展顺序，美式格网也须讲究轴线、公园退界与景观节奏。',
  '2. 全功能分区与按需产业：明确配置居住梯度、商业/休闲、办公、公园绿带，并落位机场、铁路枢纽、大学城、上游供水、发电、下游排污及适宜港口；自然资源（油/矿/农）按玩家流派按需精选，绝不强迫面面俱到硬塞重工业。',
  '3. 严格道路分级与五类真实立交：高速（highway）仅通过立交接主干道（arterial），主干道接片区集散道（collector）保证各建设片区有路可达；立交类型与真实接入臂数一致（三向用 trumpet 或半 diamond，四向高速枢纽用 stack / cloverleaf，高速接主干用 diamond / roundabout）。',
  '4. 尊重一代与二代真实机制差异：按目标游戏代际分别落实风向/地面污染隔离、商住混合或办公降噪、车道数学、货客分线与多线轨交。',
  '5. 坐标规范：整个地图底图统一归一化为 0..1000 的正方形画布，(0,0) 为左上角，(1000,1000) 为右下角，对外通道可直接接至图幅边界 0 或 1000，普通内部控制点落在 [0, 1000] 内并贴合真实可建地形，绝不把未声明填海的住宅/工业画在水面中央。',
  '6. 仅输出一个完整合法的 JSON 对象，所有数组必填，所有要素 id 全局唯一，不要输出额外解释、注释或省略号。',
].join('\n');

/**
 * 结合玩家地图代际、流派、风向与地形说明组装完整城市总规提示词。
 * @throws 无。
 */
export function buildPlanningPrompt(options: PromptOptions): string {
  let gameName = '《城市：天际线》（CS1 初代，全幅 9×9 = 81 格，17.28 km × 17.28 km）';
  let mapSizeKm: number = SCALE.cs1Km;
  let gameRules: string = GAME_RULES.cs1;
  if (options.gameVersion === 'cs2') {
    gameName = '《都市：天际线 II》（CS2，标准可建图幅 23×23 = 529 格，14.336 km × 14.336 km）';
    mapSizeKm = SCALE.cs2Km;
    gameRules = GAME_RULES.cs2;
  }

  let terrainText = options.terrainSummary.trim();
  if (!terrainText) {
    terrainText =
      '请直接结合附带地图勘测底图，识别水域、陡坡山地、优选平地、自然资源热区与既有高速/铁路接口。';
  }

  let extraText = options.extraConstraints.trim();
  if (!extraText) {
    extraText = '无额外限制，优先保证全图规划饱满、开局顺手且终局大都会不堵车。';
  }

  let officialLine = '';
  let officialJsonField = '';
  if (options.officialMapId) {
    let mapDisplay = options.officialMapId;
    if (options.officialMapName) {
      mapDisplay = options.officialMapName + ' (' + options.officialMapId + ')';
    }
    officialLine = `\n- 官方地图标识：${mapDisplay}（输出 JSON 请务必保留 "officialMapId": "${options.officialMapId}"，以便直接拖回网页自动匹配官方底图）`;
    officialJsonField = `\n  "officialMapId": "${options.officialMapId}",`;
  }

  return `请为我的 ${gameName} 存档设计一份「整图规划饱满、可直接进三维白模与游戏描红」的城市总体规划蓝图。

【规划需求】
- 规划风格：${STYLE_GUIDANCE[options.style]}
- 地形与地图说明：${terrainText}
- 风向参考：${options.windDirection}${officialLine}
- 补充要求：${extraText}

【${gameRules}】

【输出格式要求（严格遵守以下 JSON Schema，只输出 JSON）】
\`\`\`json
{
  "schemaVersion": "1.0",
  "title": "城市总体规划方案名称（简洁有力）",
  "summary": "120字以内概述全图格局、核心分区与大设施落位、防堵车思路与四期建设顺序",
  "gameVersion": "${options.gameVersion}",
  "mapSizeKm": ${mapSizeKm},${officialJsonField}
  "roads": [
    {
      "id": "hw-1",
      "name": "北环过境高速",
      "tier": "highway",
      "lanes": 6,
      "points": [{ "x": 0, "y": 140 }, { "x": 480, "y": 140 }, { "x": 1000, "y": 180 }],
      "note": "承担东西向过境与外环分流"
    },
    {
      "id": "art-1",
      "name": "中央大道",
      "tier": "arterial",
      "lanes": 6,
      "points": [{ "x": 480, "y": 140 }, { "x": 490, "y": 520 }, { "x": 620, "y": 780 }],
      "note": "主干道串联北城、CBD 与南岸组团"
    },
    {
      "id": "col-1",
      "name": "滨江片区集散环",
      "tier": "collector",
      "lanes": 2,
      "points": [{ "x": 490, "y": 380 }, { "x": 640, "y": 390 }, { "x": 640, "y": 510 }, { "x": 490, "y": 520 }],
      "note": "服务片区内部微循环与公交喂流"
    }
  ],
  "interchanges": [
    {
      "id": "ic-1",
      "name": "北门多层枢纽",
      "kind": "stack",
      "position": { "x": 480, "y": 140 },
      "note": "四向高速与中轴大流量立体分流"
    }
  ],
  "zones": [
    {
      "id": "z-cbd",
      "name": "中央商务核心区",
      "category": "commercial",
      "polygon": [
        { "x": 420, "y": 390 },
        { "x": 580, "y": 390 },
        { "x": 580, "y": 520 },
        { "x": 420, "y": 520 }
      ],
      "note": "多线地铁换乘核心，周边以办公与休闲/商住带合理过渡"
    },
    {
      "id": "z-airport",
      "name": "国际空港枢纽",
      "category": "airport",
      "polygon": [
        { "x": 760, "y": 160 },
        { "x": 960, "y": 160 },
        { "x": 960, "y": 290 },
        { "x": 760, "y": 290 }
      ],
      "note": "选址东北开阔平地，预留净空区并接入机场快线与高速口"
    },
    {
      "id": "z-oil",
      "name": "东南石油化工区",
      "category": "oil",
      "polygon": [
        { "x": 780, "y": 740 },
        { "x": 960, "y": 740 },
        { "x": 960, "y": 920 },
        { "x": 780, "y": 920 }
      ],
      "note": "远离住宅且直连独立货运铁路与高速口"
    }
  ],
  "transit": [
    {
      "id": "tr-1",
      "name": "地铁1号线",
      "mode": "metro",
      "stops": [{ "x": 240, "y": 420 }, { "x": 490, "y": 460 }, { "x": 840, "y": 230 }],
      "note": "串联主城住区、CBD 与国际机场"
    }
  ],
  "notes": [
    {
      "id": "n-1",
      "title": "第1期起步顺序",
      "detail": "先接北门立交与起步低密住区、农田/轻工业，供水置上游、排污置下游，现金流转正后逐期铺开全图。",
      "position": { "x": 300, "y": 300 },
      "severity": "tip"
    }
  ],
  "landmarks": [
    {
      "id": "lm-civic",
      "name": "市政中心",
      "subtitle": "行政服务核心",
      "kind": "civic",
      "position": { "x": 495, "y": 445 }
    },
    {
      "id": "lm-hospital",
      "name": "市中心医院",
      "subtitle": "医疗急救枢纽",
      "kind": "hospital",
      "position": { "x": 540, "y": 500 }
    },
    {
      "id": "lm-pr",
      "name": "北门 P+R 换乘",
      "subtitle": "外围停车换乘地铁",
      "kind": "park_ride",
      "position": { "x": 465, "y": 215 }
    }
  ]
}
\`\`\`

字段枚举限制：
- roads[].tier: "highway" | "arterial" | "collector"（风景绿道可附带 "scenic": true）
- interchanges[].kind: "cloverleaf" | "trumpet" | "stack" | "roundabout" | "diamond"
- zones[].category（19 类）: "residential_low" | "residential_medium" | "residential_high" | "mixed_use" | "commercial" | "office" | "industrial" | "agriculture" | "forestry" | "ore" | "oil" | "airport" | "port" | "rail_hub" | "university" | "power" | "water_supply" | "sewage" | "park"
- transit[].mode: "metro" | "train" | "tram" | "ferry"
- notes[].severity: "info" | "tip" | "warning"
- landmarks[].kind（可选，强烈建议填齐）: "civic" | "hospital" | "police" | "train_station" | "freight_station" | "airport" | "port" | "transit_hub" | "park_ride" | "power" | "water" | "university" | "park_eco"

全图完整度要求：
- 可建区域规划饱满（目标覆盖率 ≥ 85%），避免大片无用途空白；
- 至少规划完整的高速骨架（≥ 3 条高速、≥ 6 条主干道、≥ 6 条集散道）、≥ 4 座与接入臂数匹配的立交枢纽、≥ 14 个功能与设施分区（涵盖居住梯度、商业/休闲/办公、公园绿带、资源专精或工业、机场/港口/大学/铁路/市政水电排污）、≥ 3 条多制式公共交通线与 ≥ 4 条分期施工批注。`;
}
