---
name: cs1-map-planner
version: 1.0.6
description: "为《城市：天际线》初代（Cities: Skylines，CS1）玩家提供完整的城市规划与城市设计工作流：勘测高度图、Carto 或地图包，在 9 格、25 格或 81 格边界内结合地面污染、噪音隔离、水文流向、独立管网、单车道排队治理与 DLC 机制，按区域、城市、街道三种尺度完成 1:1 总规，交付可编辑工程、高清建筑纯图、总规展板、分层描红图与分期施工方案。"
metadata:
  requires:
    bins: ["smp"]
  cliHelp: "smp --help"
---

# CS1 初代 城市规划与设计

> 从地图上找出最适合城市起步的地方。看看高速从哪里进入，铁路沿哪片平原穿过，河流在哪里转弯，哪一侧的山脚适合建住宅，哪一片岸线适合建港口。让主城沿着宽阔的平原和河谷展开，让车站、商业街和公共广场成为居民日常活动的中心。沿着主干道向外走，抵达副中心、大学、产业园和临港新区，再往郊外是成片的农田、林场、乡镇、湖滨公园和山间景区。规划时既看见整座城市的轮廓，也看见居民每天走过的街道。孩子怎样走到学校，消防车怎样开进社区，货车怎样从工厂驶向港口，游客怎样从车站抵达海边，这些具体的出行需求共同决定道路和街坊的位置。

每一份规划都要同时成立在三种尺度上：**区域尺度**（山水格局、主城、农林矿油工业、港口与景区各自得其所）、**城市尺度**（高速、连续主干道网、中心、车站与门户全程等级清晰）和**街道尺度**（街坊进深、步行可达、应急通道与岸线过渡自然服帖）。

完整总规同时交付两层视角：**区域与设施层**（终局总规展板、综合交通专题图）与**道路与街坊肌理层**（4096 px 纯建筑规划大图、纯道路骨架图、重点片区放大图、一期起步施工详图），以及 1–4 期施工方案与游戏 Mod 直读文件。局部改造或专项任务保留其余既有规划，集中解决指定问题。全程通过 `smp` CLI（仓库内可用 `pnpm smp`）执行，所有输出另存新文件，保留原始底图与既有要素。

## 输出语言规则（Language Matching）

- **默认跟随用户当前对话使用的主要语言**：
  - 用户用**中文**提问或下达指令时，`title`、`summary`、所有分区名、道路名、立交名、设施名、线路名、图面标注、展板文字与分期建设方案书均使用自然地道的简体中文。
  - 用户用**英文**提问或下达指令时（包含从英文版官网或英文版游戏 Mod 复制的提示词），上述全部规划字段、图面标注、展板文字与建设方案书均使用自然地道的英文。
  - 用户显式指定语言时，按指定语言执行。

## 参考手册分工

- [城市设计与街坊组织](references/urban-design.md)：区域、城市、街道三尺度设计方法，开发边界，主干道连续成网，平原、滨水、山地街坊过渡，公共服务体系，一期生长与三图审图法。
- [地图尺度、游戏机制与设施组团](references/scales-and-mechanics.md)：CS1 `17.28 km` / 9·25·81 格边界、`4u = 32 m` 划区模数、地面污染、噪音、水文、独立水电管网、原版资产尺寸、DLC 机制与六种设施组团。
- [道路、立交与公共交通](references/road-and-transit.md)：四级道路与车道配置、车道数学治单车道排队、8 类米制立交、桥隧分层与 9 种轨交慢行。
- [玩法流派、分期生长与地形改造](references/playstyles-and-terraforming.md)：五种玩法流派、1–4 期开荒与沙盒施工顺序、改地复核与方案书模板。

---

## 0. 环境准备与任务边界

1. **检查或安装 `smp` CLI**（仓库内直接用 `pnpm smp`，缺失时优先安装免 Node 独立二进制，装完运行 `smp --help` 确认可用）：
   - macOS（Apple Silicon）/ Linux（x64）：
     ```sh
     curl -fsSL https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install.sh | sh
     ```
   - Windows（PowerShell，x64）：
     ```powershell
     irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install.ps1 | iex
     ```
   - 备用（本机已有 Node.js 22+）：`pnpm add -g github:legeling/skylines-map-kit`
2. **核对工程输入与本局边界**：
   - 运行 `smp schema` 查看最新字段结构。修改既有工程时用 `smp patch <file> --ops ops.json --out edited.json` 另存副本，完整保留底图与外围数据。
   - 优先使用 CS1 高度图工程、Carto 或 `map-bundle`（地图 ZIP 用 `smp map-import` 恢复，`map-bundle` 用 `smp unpack` 解包，无真实底图时可用 `smp template --preset lakeside-cs1` 示范并写明来源）。
   - 确认开荒或无限资金、玩法流派、改地策略（默认 `conservative` 顺地形）以及本局启用的 DLC（`Industries`、`Parklife`、`Campus`、`Airports`、`Sunset Harbor`、`After Dark`、`Mass Transit`、`Snowfall`），按本局实际可用资产选配工程。

---

## 1. 核定 CS1 游戏底层条件并勘测场地

1. **先锁定 CS1 的真实边界与仿真条件**：
   - **图幅与购地**：CS1 标准全图为 `17.28 × 17.28 km`，共 `9×9 = 81` 格，每格边长 `1.92 km`。根据实际起始格、原版 9 格额度和玩家启用的 25 格或 81 格 Mod，分别确定开局、扩展和终局能够施工的范围。
   - **划区模数**：街坊按 `8 m` 小格组织，常规单侧划区进深为 `4u = 32 m`。两条 `16 m` 宽普通道路之间布置双侧满深建筑时，以 `80 m` 中心距作为起算值，再按商业、工业与大型设施的实际建筑进深调整。
   - **地面污染、噪音与水文**：读取水流方向、地面污染与噪音条件。通用工业、矿油加工、燃煤发电和垃圾处理与住宅、水塔和学校保持足够间距。高密商业、夜间休闲街和繁忙站场靠近住宅时，用办公街坊和宽公园组织过渡（初代商住组合通过相邻街坊实现，`mixed_use` 作规划标记时写明实建方式）。河流上游布置取水设施，下游安排排污设施，复核抽水回流和静水湖排放条件，保护取水区与渔业水域。水塔建在清洁土地上。风向主要用于风力发电选址。
   - **独立水电管网**：初代普通道路需要单独铺设水管和电线。在起步区和远端设施之间交代清楚供水、排污管道与输电线路走廊。
   - **交通与 DLC**：沿着主要车流核查出口、汇入口和转向车道，结合货车到发方向设计货站入口与园内排队区，繁忙区段将客运列车与货运列车分线组织。结合本局启用的 DLC 安排 `Industries` 农林矿油生产链、`Parklife` 景区、`Campus` 大学城、`Airports` 机场、`Sunset Harbor` 渔业与内陆污水处理以及 `After Dark`、`Mass Transit`、`Snowfall` 的特色商业和交通制式。
2. **勘测并亲自看图**：
   - 运行 `smp analyze-map` 读取地形坡度、水系、原生高速、铁路、航道、外部接口和未知项，再用 `smp render-review --view survey` 出图并亲自看图，按 `0–1000` 坐标系对齐实测地形。关键跨河点、山口和站场用 `smp probe-map` 实测高程和坡度，缺少实测依据的项目明确记为未知。

---

## 2. 区域尺度：安排全图多层次空间与开发边界

从全图观察平原、河谷、山地、海岸和资源分布，沿着真实地形逐片判断最适合的用途，让整张地图每一类土地都有清晰的规划价值：

1. **连片主城与功能组团**：最宽阔、交通条件最好的平地和河湾用来建设连续主城。城市中心围绕车站、商业街和市民广场展开，高密住宅和办公楼集中在交通便利地段，向外平稳过渡到安静社区、学校、公园和副中心。根据中心联系、人口就业、地形与基础设施，在 `Project.developmentAreas` 中沿着真实海岸线、河湾曲率、山脚坡折和原生高速划出清晰的城市开发边界。
2. **农林矿油与特色休闲带**：在郊外肥沃土地上划出连片农田，结合植被资料与林木分布安排林场。矿区和油田围绕实测资源热区组织采场、井场、仓储和加工设施。工业园贴近高速、货运铁路或港口，货车出厂经过园区货运道路就能直达对外通道。湖岸、海湾、河口和山脚按各自游憩价值分别安排沙滩、游艇码头、滨水商业街、湿地公园、环湖步道与山林景区。
3. **永久自然山水**：让陡峭山脊（> 15%）、核心湿地、河道和连续林带贯穿整个区域，城市从自然空间之间展开，每个组团边界清楚，又能沿着道路、铁路和绿道彼此连通。
4. **先锁定刚性大型设施用地**：在 `zones[]` 为本局选定的 `port`（贴航道）、`airport`（平地与起降净空）、`rail_hub`（贴原生铁路直段）、`university`（远离污染与噪音）以及市政生命线 `power`、`water_supply`（上游清洁区）、`sewage`（下游）按[尺度手册](references/scales-and-mechanics.md)的原版真实格数留足场地和进出场道路。

---

## 3. 城市尺度：组织连续成网的交通与市政骨架

1. **让主干道真正连成全城骨架**：
   - 先在地图上标出原生高速立交、主城中心、副中心、铁路车站、港口、机场和各片区主要出入口，顺着这些地点之间的出行方向画出贯穿全城的主干路网。
   - 沿一条主干道（通常 4–6 车道）从起点向前走，它会经过一系列清楚的交叉口，穿过商业中心和住宅片区，继续通向下一条主干道、另一座城市中心，或抵达港口、机场、车站和大学的主要入口。经过桥梁、高架、隧道或不同建设阶段时，主线沿原来的方向连续延伸，各段在同一个接点顺畅衔接。
   - 平原上的东西向和南北向主干道彼此相交形成连续大街坊。滨海段按岸线用途布置顺岸主干道，再由纵向主干道连接内陆中心和高速立交。山谷段沿谷底展开主干道，在宽阔台地分出通向社区的集散街。
   - **骨架走查**：完成骨架后，从每座立交出发沿主干道分别走到主城中心、各个副中心和重要门户，核对沿途道路等级、桥头接线和交叉口。两条主干道处在同一条交通走廊上时，让中间连接段延续主线的方向和交通职能。
2. **按真实需求配置集散道与立交**：
   - 社区集散道（`collector`）默认采用 **2 车道**，把居民平稳送往住宅街、学校、商店和公园。公交走廊、跨铁主桥、工业货运道路和承担较大跨片区车流的集散道按实际需要拓宽为 4 车道。
   - 道路线形服从走廊本身：平原主轴与工业回路顺直配 `curve: "fillet"`，顺岸、顺谷、盘山与环城走廊用连续单个 `RoadFeature` 配 `curve: "spline"`。桥隧（`elevated` / `tunnel`）按竖向分段共端点，接坡顺滑，异层互不平交。
   - 立交按真实道路臂数选型（`trumpet`、`parclo`、`diamond`、`stack`、`turbine`、`y_stack`、`roundabout`），参考初代 12 m 层差按空间与纵坡选 `compact`、`standard` 或 `loose`，核对弯道半径（≥ 30 m）与纵坡（≤ 8%）。
3. **治堵、客货与多式联运**：
   - 高速分合流遵循车道数学（出口分走一条匝道后主线减少一条车道，下游汇入后恢复），货站和港口门前用单向回环把货车队列留在园区内。
   - 繁忙区段将 `train`（客运）和 `freight_rail`（货运）分别组织进站、待避和通过线路。结合本局体量和 DLC 选配 `bus`、`metro`（默认 `grade: "tunnel"`）、`tram`、`ferry`、`monorail`、`cable_car`、`bike_route`。

---

## 4. 街道尺度：生成连续街坊并落实用地与公共服务

按[城市设计手册](references/urban-design.md)将开发边界内的可建用地划分为连续地形单元，先成连续街坊，再细化功能用地：

1. **平原、水岸、山麓与弯直交界的自然组织**：
   - 同一片平原先确定一条主街方向，平行街和横向街沿这个方向穿过住宅、商业和办公街坊（`grid`）。
   - 城市接近河湾与海岸时，沿岸留出连续公共空间，按岸段用途分别布置滨水大道、步道、公园或港口。靠近水岸的最后几排街坊逐渐顺岸调整方向，向内陆平稳接回主城街网（`waterfront`）。
   - 坡度适宜、台地宽度足够成片且道路纵坡可控在 8% 以内的山麓社区，沿真实等高线展开缓弯街道和林缘回转场（`organic`）。大学城等独立院落园区使用 `campus`。
   - 笔直街道遇到弯曲主干道时，先量出两者间的剩余宽度。空间足以形成街坊时调整最后几排街距，主干道需要控制路口时在内侧安排连续服务街，剩余楔形空间做成街角广场、小公园或亲水步行入口。
2. **用工具生成连续街网并赋值**：
   - 运行 `smp generate-districts`（传入开发边界 `developmentAreas` 与种子，同一逻辑片区保持共同 `districtId` 与主名）与 `smp generate-streets`，生成满足实体路幅净距的连续街坊网。
   - 为各街坊确定 `category`、`phase: 1 | 2 | 3 | 4`、`targetPopulation` 与 `targetJobs`（非负整数，避免重复计数）。
3. **沿着居民日常路线布置公共服务与地标**：
   - 逐项核对**消防、医疗、警务、教育、水电环卫、社区生活、公共交通、产业服务与景区服务**九大体系：小学靠近住宅与安全过街点，消防站和警局沿能够快速驶向多个社区的集散道路布置，跨河、跨铁、工业园和港口分别核查应急车辆实际可达路线。
   - 在 `landmarks[]` 标出每座设施的真实入口、所属 `cluster` 组团和启用 `phase`，并交代站前广场、步行换乘与周边街坊的联系。

---

## 5. 城市生长时序（1–4 期）

所有道路、立交、分区、轨交和设施统一用结构化字段 `phase: 1 | 2 | 3 | 4` 标注：

- **第 1 期（起步与生长原点）**：从起始格内的原生高速出口引出第一条入城主街，在平地接上一条集散街，围合首批能够沿街建设的住宅、商业和就业街坊，把供水、供电、排污和早期服务接入这套道路系统。主街朝向未来城市中心，集散街向两侧延伸通往下一批街坊，沿河或临山一侧留出公园与步道。
- **第 2 期（9 格成网）**：沿已有街道扩展住宅与就业，完善社区商业、教育医疗和首条公交，核查单车道排队。纯 9 格玩法在 9 格边界内完成终局服务闭环。
- **第 3 期（副中心与轨交）**：根据客流和产业发展建设副中心、轨道交通、跨河通道和产业园。
- **第 4 期（终局完善）**：完善远郊农林矿油组团、区域交通和大型门户设施。
- 每一期单独打开施工图检查：当期居民如何通勤、企业如何出货、应急与市政服务如何抵达每个社区。

---

## 6. 工程检验、三图审图与双层交付

### 1. 工程体检与设计复核
运行 `smp validate` 与 `smp audit-plan --mode masterplan --terraforming conservative`：
- 先清零 `summary.errors` 中的全部工程错误（格式、重复 ID、泡水、超坡、实体路幅重叠、真实断连、跨层错误、当期依赖缺失、资产尺寸放不下、原生高速偏差）。
- 认真查看每一条 `warnings`、`advisories`（包括 `arterial_downgrade` 主干道中途降级提示、沿街利用提示与边缘残地提示）和 `unknowns`：能通过理顺主干延续、优化街坊或调整开发边界改善的直接修正，缺测的水文与污染条件如实列出待游戏内复核。

### 2. 三图逐级审图（亲自看图返修）
1. **纯道路骨架图**：`smp poster planned.json --sheet plan --roads-only --size 2048 --out roads-only.png`——检验区域轮廓、主干道连续性与街坊秩序。
2. **建筑纯规划大图与局部放大**：`smp poster planned.json --sheet plan --size 4096 --out architectural-plan.png` 与重点片区 `--region x1,y1,x2,y2 --size 2048`——核查街坊进深、弯直收口、农林矿油纹理、车站/港口/公园空间与隧道洞口。
3. **总规展板与一期工程复核图**：`smp render --mode showcase --sheet masterplan`、`--sheet traffic` 以及 `smp render-review --view crop --phase 1 --region ...`——核对全图功能色块、消防/医院/学校/轨交地标覆盖、立交转向与一期水电污落位。

### 3. 双层可视化交付清单
最终汇报在正文或展示型 Artifact 中直接呈现两层高清图，并列出完整绝对路径：
- **区域与设施层**：
  1. **终局规划全景展板**：`smp render planned.json --mode showcase --sheet masterplan --out <地图目录>/masterplan-overview.png`
  2. **综合交通专题图**：`smp render planned.json --mode showcase --sheet traffic --out <地图目录>/traffic-overview.png`
- **道路与街坊肌理层**：
  3. **整城 4096 px 纯建筑规划大图**：`smp poster planned.json --sheet plan --size 4096 --out <地图目录>/architectural-plan.png`（配合重点片区 2048 px 放大图与纯道路骨架图）
  4. **一期起步区施工详图**：`smp render-review planned.json --view crop --phase 1 --region <x1,y1,x2,y2> --size 2048 --out <地图目录>/starter-detail.png`

同步交付可编辑工程 `project.json`、轻量分享 `plan.json`、游戏 Mod 直读 `*.smp.json`（`smp send-to-game planned.json`）、`overlay-bundle.json`、对位校准图 `cs1-calibration.png` 与分期城市建设方案书。

### 4. 交付后互动与一键分享到官网
完成展示后主动与玩家沟通：
1. 询问满意度，并结合这张地图的真实地形给出 2–3 个有差异化的深化方向（如强化公交慢行、扩展农林矿油产业链与景区、调整原版 9 格低预算开荒），按玩家意愿通过 `smp patch` 快速迭代。
2. 询问是否一键分享到天际线规划器官网（`https://skylines.lingxiaotian.com`），生成 3D 互动白模链接并供游戏内 Mod 搜索加载（私有保存可加 `--draft`）。
3. 玩家同意分享时，先执行 `smp whoami` 检查登录状态，未登录则用 `smp login`（无图形终端用 `smp login --no-browser`），确认标题和简介后运行：
   ```sh
   smp publish <地图目录>/<slug>.smp.json --title "<方案标题>" --summary "<一句话规划思路>"
   ```
   将返回的官网 3D 展示链接发给玩家。

### 官方资源与统一工作目录

- **天际线规划器官网**：`https://skylines.lingxiaotian.com`
- **CS1 官方 Mod（Steam 创意工坊）**：`https://steamcommunity.com/sharedfiles/filedetails/?id=3861079348`
- **开源工具仓**：`https://github.com/legeling/skylines-map-kit`
- **玩家交流 QQ 群**：`1106800681`（「别问，问就是在修路」）
- **统一工作目录**：Windows `%USERPROFILE%\Documents\SkylinesMapPlanner\cs1\<mapId>\` · macOS / Linux `~/Documents/SkylinesMapPlanner/cs1/<mapId>\`（清理时直接删除不再需要的 `*.smp.json` 或 `<mapId>` 文件夹即可，不影响游戏本体与存档）。

### CLI 核心命令流

```sh
# 1. 场地勘测（有真实底图时直接用 base.json）
pnpm smp analyze-map base.json --out analysis.json
pnpm smp render-review base.json --view survey --size 1024 --out survey.png

# 2. 开发边界 + 骨架 + 连续街坊生成
pnpm smp generate-districts skeleton.json --seeds seeds.json --out zoned.json
pnpm smp generate-streets zoned.json --out planned.json

# 3. 工程校验与三图审图
pnpm smp validate planned.json
pnpm smp audit-plan planned.json --mode masterplan --terraforming conservative --out audit.json
pnpm smp poster planned.json --sheet plan --roads-only --size 2048 --out roads-only.png
pnpm smp poster planned.json --sheet plan --size 4096 --out architectural-plan.png
pnpm smp render-review planned.json --view crop --phase 1 --region 400,400,600,600 --size 2048 --out starter-detail.png

# 4. 展板与游戏导出
for sheet in masterplan traffic industry civic; do
  pnpm smp render planned.json --mode showcase --sheet "$sheet" --size 2048 --out "showcase-$sheet.png"
done
pnpm smp render planned.json --mode calibration --size 4096 --out cs1-calibration.png
pnpm smp send-to-game planned.json
pnpm smp pack-overlay planned.json --size 4096 --out overlay-bundle.json
pnpm smp bundle-check overlay-bundle.json
```
