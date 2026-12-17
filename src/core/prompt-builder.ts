import type { PlanningStyle, PromptOptions } from '../types/planner';

const STYLE_GUIDANCE: Record<PlanningStyle, string> = {
  balanced:
    '均衡组团型：高速外环+跨江主干道串联多组团，居住与商业就近配套，工业与货运独立成区并直连高速口。',
  transit_first:
    '公交/轨交优先（TOD）：主干道沿线串联高密度组团与商业核心，优先规划环形或放射状地铁/城轨干线，减少私家车跨区长距离通勤。',
  grid_metro:
    '现代格网大都市：利用平坦地形构建规整主次干道方格网，高速绕城不穿核心区，通过多匝道立交均匀分流。',
  scenic_clusters:
    '山水顺形组团：严格避让陡坡、山脊与河道湿地，沿河岸留出滨水公园绿带，路网顺等高线柔和展开，打造自然天际线。',
};

export const PLANNER_SYSTEM_PROMPT = [
  '你是资深《都市：天际线 2 / 城市：天际线》城市交通与路网规划师。',
  '你的任务是根据玩家提供的地图地形、水系、风向和约束条件，输出一份可直接导入“天际线分层地图规划器”渲染的严格 JSON 蓝图。',
  '必须遵守游戏真实防堵车原则：',
  '1. 严格道路分级：高速（highway）仅通过立交接主干道（arterial），主干道接次干道（collector），避免高密度商业/工业直接紧贴高速匝道口。',
  '2. 货客分离与污染隔离：工业区放在下风向或边缘组团，配置独立货运通道或直连高速/火车货运枢纽，避免大货车穿行住宅主干道。',
  '3. 坐标规范：整个地图底图统一归一化为 0..1000 的正方形画布，(0,0) 为左上角，(1000,1000) 为右下角，所有点坐标必须在 [20, 980] 之间并贴合地形可建区域，绝不把住宅/工业画在水面中央。',
  '4. 仅输出一个完整合法的 JSON 对象，所有数组必填，所有要素 id 全局唯一，不要输出额外解释、注释或省略号。',
].join('\n');

/**
 * Builds a structured planning prompt tailored to the player's map and CS2/CS1 target.
 */
export function buildPlanningPrompt(options: PromptOptions): string {
  const gameName =
    options.gameVersion === 'cs2'
      ? '《都市：天际线 2》（Cities: Skylines II，标准可建图幅 14.336 km × 14.336 km）'
      : '《城市：天际线 1》（Cities: Skylines，标准 全幅 9×9 格 17.28 km × 17.28 km）';
  const mapSizeKm = options.gameVersion === 'cs2' ? 14.336 : 17.28;
  const terrainText =
    options.terrainSummary.trim() ||
    '请直接结合我附带的地图俯视图，自动识别海岸线、河流、山体高地与既有高速接口。';
  const extraText =
    options.extraConstraints.trim() || '无额外限制，优先保证前期启动顺手、后期不堵车。';

  return `请为我的 ${gameName} 存档设计一份可直接描红落地的分层路网与功能分区蓝图。

【规划需求】
- 规划风格：${STYLE_GUIDANCE[options.style]}
- 地形与地图说明：${terrainText}
- 主导风向（工业污染避让参考）：${options.windDirection}
- 补充要求：${extraText}

【输出格式要求（严格遵守以下 JSON Schema，只输出 JSON）】
\`\`\`json
{
  "schemaVersion": "1.0",
  "title": "城市规划方案名称（简洁有力）",
  "summary": "100字以内概述整体骨架、防堵车思路与开局建设顺序",
  "gameVersion": "${options.gameVersion}",
  "mapSizeKm": ${mapSizeKm},
  "roads": [
    {
      "id": "hw-1",
      "name": "北环高速",
      "tier": "highway",
      "lanes": 6,
      "points": [{ "x": 60, "y": 220 }, { "x": 480, "y": 210 }, { "x": 930, "y": 260 }],
      "note": "承担过境与货运分流"
    },
    {
      "id": "art-1",
      "name": "中央大道",
      "tier": "arterial",
      "lanes": 6,
      "points": [{ "x": 260, "y": 215 }, { "x": 280, "y": 520 }, { "x": 620, "y": 560 }],
      "note": "主干道串联老城与CBD"
    },
    {
      "id": "col-1",
      "name": "滨江次干道",
      "tier": "collector",
      "lanes": 4,
      "points": [{ "x": 280, "y": 380 }, { "x": 520, "y": 410 }],
      "note": "连接居住片区与主干道"
    }
  ],
  "interchanges": [
    {
      "id": "ic-1",
      "name": "北门枢纽立交",
      "kind": "stack",
      "position": { "x": 480, "y": 210 },
      "note": "连接北环高速与中央大道"
    }
  ],
  "zones": [
    {
      "id": "z-1",
      "name": "CBD核心商业办公区",
      "category": "commercial",
      "polygon": [
        { "x": 420, "y": 430 },
        { "x": 560, "y": 430 },
        { "x": 580, "y": 540 },
        { "x": 410, "y": 540 }
      ],
      "note": "配地铁换乘，不接工业车流"
    }
  ],
  "transit": [
    {
      "id": "tr-1",
      "name": "地铁1号线",
      "mode": "metro",
      "stops": [{ "x": 240, "y": 420 }, { "x": 490, "y": 480 }, { "x": 760, "y": 520 }],
      "note": "串联住宅组团与CBD"
    }
  ],
  "notes": [
    {
      "id": "n-1",
      "title": "开局第一步",
      "detail": "先接通北门立交与西侧低密住宅，工业放东南下风向",
      "position": { "x": 300, "y": 300 },
      "severity": "tip"
    }
  ]
}
\`\`\`

字段枚举限制：
- roads[].tier: "highway" | "arterial" | "collector"
- interchanges[].kind: "cloverleaf" | "trumpet" | "stack" | "roundabout" | "diamond"
- zones[].category: "residential_low" | "residential_high" | "commercial" | "industrial" | "office" | "park"
- transit[].mode: "metro" | "train" | "tram" | "ferry"
- notes[].severity: "info" | "tip" | "warning"

请至少规划 2 条高速、4 条主干道、4 条次干道、3 个立交枢纽、5 个功能分区、2 条公共交通线与 3 条防堵车批注。`;
}
