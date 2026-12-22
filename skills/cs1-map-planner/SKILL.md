---
name: cs1-map-planner
version: 1.0.1
description: "为《城市：天际线》初代（Cities: Skylines，CS1）玩家勘测高度图、Carto 或地图包，规划 9 格、25 格或 81 格城市。适用于 DLC 园区、单车道排队治理、原生弧线与立交、公交慢行、污染隔离、分区和设施组团设计，交付可编辑工程、分层描红图与分期施工方案。"
metadata:
  requires:
    bins: ["smp"]
  cliHelp: "smp --help"
---

# CS1 初代 城市总体规划

**引擎提供完整能力，规划按玩家需求精选。** 先定本局要解决的出行、就业、居住和景观问题，再按地形、游戏代际、DLC / Mod、预算和玩法决定采用哪些要素。8 类立交、9 种交通制式、25 类设施都是可选工具。每个选项要有服务对象、落位依据和启用条件，不以用齐种类、图标数量或线路数量验收。

完整总规要同时给出起步区施工详图、终局全景和第 1–4 期扩展路线。玩家只要求局部改造或专项时，保留其余规划，集中解决指定问题。全程通过 `smp` CLI（仓库内可用 `pnpm smp`）执行勘测、生成、体检和出图，所有输出均写为新文件，保留原始工程、底图与既有要素。

## 输出语言规则（Language Matching）

- **默认跟随用户当前对话使用的主要语言**：
  - 用户用**中文**提问或指令时：规划 `title`、`summary`、所有分区名、道路名、立交名、地标/设施名、线路名、图面标注、展板文字与分期建设方案书均使用**简体中文**。
  - 用户用**英文**提问或指令时（含从英文版官网或英文版游戏 Mod 复制的英文提示词）：上述所有规划字段、图面标注、展板说明与建设方案书均使用**自然地道的英文**（不混杂中文地名或中文备注）。
  - 若用户显式要求特定语言（如「请用英文出图」或 "write in Chinese"），严格按用户指定语言执行。

## 按任务查阅

- [地图尺度、用地核算与设施组团](references/scales-and-mechanics.md)给出9 / 25 / 81 格边界、地面污染和 DLC 用地、分区字段、25 类设施与六种组团配方。
- [道路、立交与公共交通](references/road-and-transit.md)列出曲线与路权、8 类立交的实测样例尺寸、9 种制式与车道数学。
- [玩法选择、分期施工与地形改造](references/playstyles-and-terraforming.md)提供五种流派、开荒与沙盒差异、改地检查和方案书模板。

## 0. 环境检测与自动安装 `smp` CLI

开始规划前先检查 `smp` 是否可用（在工具仓内可直接用 `pnpm smp`）。如果本机尚未安装 `smp`，由 Agent 按以下顺序自动安装，装完运行 `smp --help` 确认通过后再继续：

1. **优先安装免环境独立二进制（无需安装 Node.js）**：
   - macOS（Apple Silicon）/ Linux（x64）：
     ```sh
     curl -fsSL https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install.sh | sh
     ```
   - Windows（PowerShell，x64）：
     ```powershell
     irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install.ps1 | iex
     ```
2. **备用（本机已有 Node.js 22+ 时）**：
   ```sh
   pnpm add -g github:legeling/skylines-map-kit
   # 或 npm install -g github:legeling/skylines-map-kit
   ```

## 1. 核对输入和施工边界

1. 运行 `smp schema` 查看最新 Schema，或用 `smp prompt --game cs1` 获取规划规范。各数组的 `id` 全局唯一。修改已有工程时用 `smp patch <file> --ops ops.json --out edited.json` 另存副本，保留 `plan` 之外的数据。区分规划器能表达的能力与玩家本局可施工的资产。
2. 优先使用 CS1 高度图工程、Carto 或 `map-bundle`。高度 PNG 先在工作台标定高程和水位。发现 `.crp` 不代表已解出地形，不能走 CS2 的 `.cok` 解包流程。仅在没有真图时可用 `smp template --preset lakeside-cs1` 示范，明确写出模板来源。地图 ZIP 用 `smp map-import` 恢复，`map-bundle` 用 `smp unpack`，回传的 `overlay-bundle` 应匹配原底图。
3. 标准全幅 17.28 km × 17.28 km，每格 1.92 km。标明实际起始格、原版 9 格额度、居中 25 格和全幅 81 格的 Mod 边界。只玩 9 格时，核心区和生命线都要在选定地块内。默认做全图可建区远景，单列需额外解锁的项目。玩家指定范围时严格收敛，缺起始格数据时标注待核。
4. 记录开荒或无限资金、流派、启用内容与改地策略。分别核查 After Dark、Parklife、Industries、Campus、Airports、Sunset Harbor、Snowfall、Mass Transit 等与本局项目有关的 DLC。不默认玩家已装齐资产。

## 2. 勘测、看图并确定选址

- 用 `smp analyze-map` 读取 `landSummary`、`sectors`、`existingNetwork`、`tiles` 和 `unknowns`。用 `smp render-review --view survey` 出图并直接看图，按 0–1000 坐标对齐平地、坡面、水体、已有道路、铁路、航道和外部接口。用 `smp probe-map` 测关键点、线路和用地。没有实测依据的项目标为未知。
- CS1 按**地面污染半径与噪音**隔离矿油、工业、电厂和垃圾处理。检查水塔远离污染，河流上游取水、下游排污，静水湖核实回流与内陆处理条件。起步街坊保持紧凑，单独铺设水管、电线。
- 资源有资料就标明。玩家要 Industries 时再按热区选 `agriculture`、`forestry`、`ore` 或 `oil`，核对仓储、加工与出货。无重工需求时优先发展商业、科教、旅游或宜居社区。
- 从起点画出第一条接入路、首批街坊、就业与服务位置、水电排污接法、后期拓宽和换乘预留。查清起始高速来向和早期货车去向，避免让车流在一个出口排队。

## 3. 先定城市造型与路网骨架，再落大型设施

游戏里的建筑都是沿着道路两侧长出来的，**路网怎么走，城市的造型和天际线就怎么长**。动笔前先顺着底图山水想清楚整体构图——核心区用中轴线、广场或规整街廓立住秩序，海湾、河岸与湖畔顺着岸线拉出流畅的滨水弧线，山坡和低密住区用舒展的弯道和组团环路贴合地形，再借公园绿带把不同片区自然衔接到一起，让整座城市既有造型感，沿街又能规整建房。

- **四级道路体系**：在 `roads[]` 规划 `highway`（过境高速与环线）、`arterial`（串联各中心的主干道）、`collector`（衔接街坊与站场的次干道）以及 `local`（按片区风貌生成的街坊支路）。有原生路网数据时优先对齐既有高速与外部接口；街坊按真实 `4u`（32 m）进深以 `80–96 m` 间距密铺，避免大片留空。
- **线形流畅、路口舒展**：高速、环城快线、滨水景观大道、盘山道和风景绿道用 `curve: "spline"`，顺地形柔和布点；核心街区和立交短直入段用 `curve: "fillet"`。路口交汇尽量保持接近直角或舒展夹角，少出现尖角碎地和急弯死角，这样游戏里沿路两侧的建筑网格才能规整落地。
- **立交与跨线衔接**：地面道路只在立交节点接入高速；跨高速而不互通的主干道标为 `grade: "elevated"` 或 `"tunnel"` 利落跨越；车站和公交枢纽都贴靠城市道路布置。

- `grade: "ground" | "elevated" | "tunnel"` 分别表达地面、高架或跨海大桥、老城穿心地下高速或穿山隧道。变层分段、共端点、留接坡，异层交叉不接路口。
- `oneway` 用于工业回环和单行配对，沿点序行驶。`busLane` 预留公交或 BRT 专用道，`bikeLane` 标随路自行车道，`pedestrian` 标无车步行商业街，`scenic` 标观海或山麓风景绿道。均为布尔值，按实际路权填写。
- 用车道数学治理单车道排队。单向 3 车道分走 1 条匝道，主线保留 2 条，汇入后再恢复 3 条。站前单向大回环把货车队尾留在园区内。

选择 **InterchangeNode.kind** 时先数真实道路臂，再把 `position` 落在共用锚点，并按空间与坡度选择 `size`（`compact` / `standard` / `loose`；初代跨线层差较大，喇叭/叠层/涡轮/Y 形优先考虑 `loose`）。三向用 `trumpet` 喇叭或大流量 `y_stack` 定向 Y 形全互通。四向高速按交织、空间与高差选 `cloverleaf` 苜蓿叶、`stack` 四层叠层或 `turbine` 高吞吐涡轮。高速接城市主干道优先比较四臂 `parclo` 半苜蓿叶和 `diamond` 菱形，DDI 在 `note` 写明换侧方案。中低流量三或四臂可选 `roundabout` 环岛立交。按交通手册复核匝道外缘、最小半径（≥ 30 m）与纵坡（≤ 8%），不能只放节点图标。

按本局需要先在 `zones` 圈定 `airport`、`port`、`rail_hub`、`university` 和市政 `power`、`water_supply`、`sewage`。机场校核净空，港口贴航道，Campus 远离污染，Parklife 景区大门留公共交通接入。只为选定项目锁地。完整总规须用分区交代供电、供水和排污，设施点不能替代用地。

## 4. 组织多级商业网并核算用地

终局目标范围的可建平地须满足两项硬标准，**城市建设用地 65%–75%，公园生态 20%–30%**。保护陡坡山岭，平地绿地集中于中央市民公园、连续滨水绿带和污染隔离带。核查剩余每片平地的用途，严禁大片闲置或用泛绿地填空。

主城 CBD 承担全市商业办公，副中心或高铁 TOD 分担就业。有机场或港口时发展临空或港口商业城。社区商业沿住区步行路径布置，按各层级人口和岗位校核容量。CS1 无原生商住混合。以 `residential_low` 和 `residential_high` 为主，高密 `commercial`、After Dark 休闲旅游与住宅之间用 `office` 或宽 `park` 隔音。`mixed_use` 仅作商业办公组合或休闲旅游标记，`note` 注明实建方式。

1. 实测高程与水域依据齐全时，用 `smp generate-districts` 生成共边分区。`seeds` 写 `id`、`name`、`category`、`x`、`y`，可加 `weight` 和 `note`；外围分区顺地形坡度、水岸和道路自然收口，避免靠圆形 `maxRadius` 切出不自然的半圆弧，高速外侧无路山坡放置公园绿地或自然留林。默认保留上述大型设施及市政面，其他需保留的已有面用 `lockedIds` 指定。缺测时手绘概念分区并注明待核。
2. 在生成后的 **ZoneFeature** 上结合地形和片区气质搭配 `style`，让城市肌理富于变化而不单调：
   - `grid`：适合 CBD、核心商业街与高密主城，呈现挺括有序的都市街坊；
   - `waterfront`：适合海岸、海湾、半岛与河湖沿岸，道路顺水岸自然舒展并留出观景通廊；
   - `organic`：适合山麓、丘陵与低密花园社区，顺坡走势拉出柔和弯道与错位街口，兼顾造型与隔音减流；
   - `campus`：仅适合 Campus 大学城等大型园区；办公区与工业区优先按临水与否选 `waterfront` 或 `grid`，保证区内部铺满可划区街网，不留整片空地。
   同步填写 `phase: 1 | 2 | 3 | 4`、`targetPopulation` 与 `targetJobs`（非负整数，避免重复统计）。
3. 运行 `smp generate-streets`，按各片区风貌与底图地形生成连贯的 `local` 街坊支路。
4. 检查越界、重叠、未覆盖平地、隔离带、分区接路和服务半径。生成统计只反映覆盖，建设与生态占比按尺度手册另算。

## 5. 补全线路、站点和设施组团

绘制 **TransitFeature** 时，在 `transit[]` 按序写 `stops`，用 `grade` 标竖向、`phase` 标 1–4 期。九种制式按需求组合，不强迫一张图用齐。

- `bus` 常规公交或 BRT 负责接驳，`tram` 有轨电车服务中运量走廊。`metro` 地铁默认按地下规划，显式写 `grade: "tunnel"`，也可选 `"elevated"` 高架或 `"ground"` 地面，站层与线路一致。
- `train` 只承担客运，`freight_rail` 为货运铁路专线。从外接、正线到站场彻底客货分线，不能共用同一段轨道。`ferry` 轮渡适用于有可达码头的河湾与群岛。
- `monorail` 单轨适合高架中运量，`cable_car` 缆车适合山城跨谷，结合 Mass Transit 选择。`bike_route` 组织独立自行车干线，与随路车道和驿站接通。

**LandmarkFeature** 的 `landmarks[].kind` 覆盖以下 25 类。用 `position` 定位，`cluster` 写共同的非空组团名，`phase` 写每个点的启用期。线路、分区和点位分别表达运行路径、用地边界和服务入口。

| 设施组 | 可选 `kind` |
| --- | --- |
| 交通站场 9 类 | `train_station`、`freight_station`、`metro_station`、`bus_station`、`bus_stop`、`taxi_stand`、`bike_hub`、`transit_hub`、`park_ride` |
| 海空门户 2 类 | `airport`、`port` |
| 市政医教警消文体 8 类 | `civic`、`hospital`、`police`、`fire`、`school`、`university`、`culture`、`cemetery` |
| 生命线与生态 6 类 | `power`、`water`、`sewage`、`recycling`、`post_telecom`、`park_eco` |

**设施成团配套，禁止孤立图标。** 高铁 TOD 配站前商业、住房与换乘，市政文体核心接广场和办公，大学城科教园配科研与青年住区，临空经济城分开客货两侧，深水港物流城连接货铁和仓储，15 分钟片区生活圈沿步行网串联住宅、社区商业、学校和医疗。逐组追查入口、周边支撑、路网与启用期。市政维护路和服务范围也要交代。

## 6. 校验、体检与放大返修

1. 运行 `smp validate` 校验格式，再用 `smp audit-plan` 做体检。完整总规用 `--mode masterplan`，按真实改地策略选 `conservative` 或 `active`。修复格式、重复 ID、重叠、泡水、陡坡、悬空立交和孤岛等错误，并重点排查 `junction_fit`、`asset_fit`、`sparse_streets`、`native_alignment`、`port_navigation` 与 `navigation_clearance`，复查后仅在 `summary.errors` 为 0 时报告通过。局部专项用 `default`，说明检查范围。
2. 分列警告、建议和未知项。未采用的资源、机场、港口或额外线路要结合本局目标解释，不能为消除提示硬塞设施。重点复查噪音隔离、水塔、单行方向与站前货车排队。
3. 用 `smp render-review --view plan` 出全景图并亲自查看，再用 `--view crop --region` 放大起始区与关键立交。起始区外扩约 40 单位并裁到图幅内，检查第一条接路、水电与后续扩建。逐臂核对转向，再查桥隧分层、换乘步行和组团支撑。返修后复查受影响区域。

## 7. 交付工程与施工说明

交付可编辑的完整工程备份 `project.json`、轻量分享 `plan.json`、`overlay-bundle`、总规全景/交通/产业/居住公服展板、起步区和关键节点放大图，以及分期城市建设方案书。玩家把 `project.json` 或 `plan.json` 拖进天际线规划器官网工作台即可在 **3D 白模 / 2D 蓝图 / 总规展板** 实时查看并导出高清图；使用游戏内天际线规划器 Mod 时，直接运行 `smp send-to-game planned.json` 将轻量 `*.smp.json` 写入统一工作目录，回到游戏点一下即可贴地施工。只报告真实生成和检查过的结果。

### 最终汇报必含可视化成果（硬性要求）

向玩家交付最终结果时，**严禁只发纯文字方案和 JSON 路径**，必须先渲染并**在最终回复或展示型 Artifact 中直接展示以下两张高清预览图**（同时列出完整绝对路径）：

1. **终局规划全景图**：运行 `smp render planned.json --mode showcase --sheet masterplan --out <地图目录>/masterplan-overview.png` 生成，并在汇报中直接展示该图；
2. **起步区施工详图**：针对起步核心区坐标范围运行 `smp render-review planned.json --view crop --region <x1,y1,x2,y2> --size 2048 --out <地图目录>/starter-detail.png` 生成放大施工图，并在汇报中直接展示该图（如有复杂立交枢纽，可额外附 1 张枢纽放大图）。

## 8. 交付复盘、改进建议与一键分享到官网

每次完成规划并展示全景图与起步区详图后，**不要直接草草结束对话**，必须主动用自然口语向玩家做一次收尾互动，涵盖以下三点：

1. **询问满意度并给出 2–3 个具体改进或重规划方向**：
   - 结合这张地图的真实地形与刚刚落地的布局，提出 2–3 个有差异化的后续方向供玩家挑选（例如：「把主城改成强公交/电车慢行版、收窄高速立交占地」「把港口/工业货流彻底外移绕城」「换一种更舒展的山水低密生态风格或规整大都会格网重排」「针对 9 格/25 格原版开荒压低前期预算」）。
   - 如果玩家选了某个方向或提出修改意见，优先用 `smp patch` 或重跑对应阶段快速迭代，不必从零返工。
2. **主动询问是否一键分享到天际线规划器官网（`https://skylines.lingxiaotian.com`）**：
   - 告诉玩家：如果对这版方案满意，可以直接通过命令行一键分享到官网方案广场；发布后不仅会生成一个可发给朋友、发 B 站或小黑盒的 **3D 互动白模分享链接**，其他玩家也能在游戏伴侣 Mod 里按地图名直接搜到并贴地加载。
   - 若玩家只想自己多设备保存不想公开，也可以加 `--draft` 存到个人云端私有方案。
3. **玩家同意分享时的标准执行流程（`smp login` + `smp publish`）**：
   - 先运行 `smp whoami` 检查本机是否已登录官网。
   - **未登录时**：明确引导玩家去官网注册/登录（首次会自动注册浮游账号，10 秒完成），直接执行 `smp login` 拉起浏览器一键授权（远程无图形终端可改用 `smp login --no-browser` 打印链接并用 `--code` 完成）。
   - **已登录时**：与玩家简短确认标题、简介和规划风格后，直接执行：
     ```sh
     smp publish <地图目录>/<slug>.smp.json --title "<方案标题>" --summary "<一句话规划思路>"
     # 若玩家只想私有云端保存：在末尾追加 --draft
     ```
   - 发布成功后，把命令行返回的官网 3D 展示链接（`https://skylines.lingxiaotian.com/#/showcase/<id>`）直接发给玩家；若网络或终端环境不便使用命令行登录，可提示玩家直接打开 `https://skylines.lingxiaotian.com`，拖入生成的 `*.smp.json` 到工作台后点击右上角「发布」。

### 官方平台与配套资源

- **天际线规划器官网（3D 白模预览 / 方案广场 / 云端保存）**：`https://skylines.lingxiaotian.com`
- **天际线 1 伴侣 Mod（Steam 创意工坊）**：`https://steamcommunity.com/sharedfiles/filedetails/?id=3861079348`
- **开源工具仓（CLI / Skill / Mod 源码）**：`https://github.com/legeling/skylines-map-kit`
- **玩家交流 QQ 群**：`1106800681`（「别问，问就是在修路」）

### 统一工作目录与清理说明

- **默认统一工作目录**（动态按当前系统用户主目录解析，可在天际线规划器 Mod 选项中自定义）：
  - Windows：`%USERPROFILE%\Documents\SkylinesMapPlanner\cs1\<mapId>\`
  - macOS / Linux：`~/Documents/SkylinesMapPlanner/cs1/<mapId>/`
- **目录内容与体积**：游戏导出的实测底图 `map.project.json`（约 1 MB，无变化自动去重）与所有规划文件 `*.smp.json`（单份约 0.5 MB）均归档在此处，整体占用极小。
- **如何清理**：在游戏内天际线规划器 Mod 点击「打开工作目录」，直接删除不再需要的 `*.smp.json` 或整张旧地图的 `<mapId>` 文件夹即可，不影响游戏本体与存档。

### CLI 分步示例

在仓库根目录运行，各阶段使用未占用的输出名。首条命令仅用于无真图的模板演示。有工程时直接从 `base.json` 勘测。示例裁图坐标需换成实际起步区与立交范围。

```sh
pnpm smp template --preset lakeside-cs1 --empty --out base.json
pnpm smp analyze-map base.json --out analysis.json
pnpm smp render-review base.json --view survey --size 1024 --out survey.png
```

保留底图并完成骨架工程 `skeleton.json` 和种子文件 `seeds.json` 后执行分区生成；为各片区搭配合适的 `style`（`grid` / `waterfront` / `organic` / `campus`）并补齐轨交与设施组团后，调用 `generate-streets` 生成沿街支路，再校验并复核。

```sh
pnpm smp generate-districts skeleton.json --seeds seeds.json --out zoned.json
# 为 zoned.json 中各分区配置 style / phase / 人口岗位，并补全轨交与设施后：
pnpm smp generate-streets zoned.json --out planned.json
```

```sh
pnpm smp validate planned.json
pnpm smp audit-plan planned.json --mode masterplan --terraforming conservative --out audit.json
pnpm smp render-review planned.json --view plan --size 2048 --out review.png
pnpm smp render-review planned.json --view crop --region 400,400,600,600 --size 2048 --out start.png
pnpm smp render-review planned.json --view crop --region 100,200,400,500 --size 2048 --out junction.png
```

返修并通过复核后导出。

```sh
for sheet in masterplan traffic industry civic; do
  pnpm smp render planned.json --mode showcase --sheet "$sheet" --size 2048 --out "showcase-$sheet.png"
done
for layer in highways arterials zones transit; do
  mkdir -p "cs1-$layer"
  pnpm smp render planned.json --mode cs1 --layers "$layer" --size 4096 --out "cs1-$layer/overlay.png"
done
pnpm smp render planned.json --mode calibration --size 4096 --out cs1-calibration.png
pnpm smp send-to-game planned.json
pnpm smp pack-overlay planned.json --size 4096 --out overlay-bundle.json
pnpm smp bundle-check overlay-bundle.json
```
