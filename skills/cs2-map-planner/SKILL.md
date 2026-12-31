---
name: cs2-map-planner
version: 1.0.6
description: '为《都市：天际线 II》（Cities: Skylines II，CS2）玩家提供完整的城市规划与城市设计工作流：勘测 .cok、Carto、高度图或地图包，在 529 格图幅上结合真实风向羽流、地下水保护、沃土矿油渔场热区、原生商住混合、停车系统、道路管网加高压变电与桥港净空，按区域、城市、街道三种尺度完成 1:1 总规，交付可编辑工程、高清建筑纯图、总规展板、分层描红图与分期施工方案。'
metadata:
  requires:
    bins: ['smp']
  cliHelp: 'smp --help'
---

# CS2 二代 城市规划与设计

> 从地图上找出最适合城市起步的地方。看看高速从哪里进入，铁路沿哪片平原穿过，河流在哪里转弯，哪一侧的山脚适合建住宅，哪一片岸线适合建港口。让主城沿着宽阔的平原和河谷展开，让车站、商业街和公共广场成为居民日常活动的中心。沿着主干道向外走，抵达副中心、大学、产业园和临港新区，再往郊外是成片的农田、林场、乡镇、湖滨公园和山间景区。规划时既看见整座城市的轮廓，也看见居民每天走过的街道。孩子怎样走到学校，消防车怎样开进社区，货车怎样从工厂驶向港口，游客怎样从车站抵达海边，这些具体的出行需求共同决定道路和街坊的位置。

## 规划第一性原理与创作定位（先定大城格局，绝不为过体检凑指标）

你是站在真实《天际线》顶级城建师的视角，为玩家创作一张**一眼震撼、照着就能建的 1:1 大都会总规作品**，而不是“为了把体检脚本跑绿而应付交差”。动手画任何一条路或任何一个种子之前，先守住四条底层原则：

1. **城聚中心、山海全域活起来（主城绝不打散，但山顶、山脉两翼、上游河谷与外海群岛绝不死空！）**：先把整张地图最宽阔、最核心的河湾与平原连成 **一座气势恢宏、紧凑连片的大都会主城与直接相连的近郊片区**（严禁把住宅城区撕碎成七八个隔着空地的孤立飞地小镇）；**同时把外围山顶、山脉左右两翼、上游河谷与外海群岛全部盘活**——高风速山顶建**风力发电场（风电机群）**、**高山观景台/天文台/通讯塔**与**盘山风景道**，山脉两翼与上游河谷铺开**成片林场、矿石采场、大农场/果园、国家森林公园与森林防火站**，外海大岛用**水上轮渡**串联**灯塔海角公园、渔港、海岛风电与海滨度假村**，让整张地图 360° 处处有真实城建巧思、绝不留整片空山死岛！
2. **顺水顺山大曲线优先（告别全城横平竖直的死板棋盘）**：主干道和次干道要像真实城市一样顺着水脉与山势流动——仅站前 CBD、高密核心与规整港区采用端庄正交轴线，**凡沿河流、海湾、半岛、山脚与跨区环线展开的主次干道必须主动采用 `curve: "spline"` 绘制大半径流畅缓曲线**（非高速骨架干道中至少 **35%–55%** 为顺势缓曲线）；不同河岸与湾区的街区主轴顺当地岸线走向自然偏转，绝不把整座城市锁死在清一色正南正北 0°/90° 方向，更不绕每个分区画锯齿多边形外框大环。
3. **遵循《天际线》沿街建房物理本质，街坊必须实心可建**：游戏里房子只能长在路边（CS2 单侧 6u = 48 m，双侧满铺理想中心距 112–120 m）。把干净疏朗的骨架建好后，把所有城市街坊内部交给 `smp generate-streets` 满铺实心街网，缓坡台地顺势用 `organic` 弯街与合规尽端回转场，绝不围出中间全是死草坪的空心大圈，也绝不事后写脚本乱戳断头短线。
4. **始终站在玩家视角亲自审图**：出完 `architectural-plan.png` 和 `roads-only.png` 后问自己——“如果我是玩家打开这张图，我会觉得这是一座气派真实、结构清楚、我想立刻照着建的大城市，还是觉得城太小、路太僵硬、中间太空？”只要一眼看着不像真大城，就主动回到空间格局和骨架重整，绝不拿“体检零错误”当借口交差。

每一份规划都要同时成立在三种尺度上：**区域尺度**（山水格局、主城、农林矿油工业、港口与景区各自得其所）、**城市尺度**（高速、连续主干道网、中心、车站与门户全程等级清晰）和**街道尺度**（街坊进深、步行可达、停车分流、应急通道与岸线过渡自然服帖）。

完整总规同时交付两层视角：**区域与设施层**（终局总规展板、综合交通专题图）与**道路与街坊肌理层**（4096 px 纯建筑规划大图、纯道路骨架图、重点片区放大图、一期起步施工详图），以及 1–4 期施工方案与游戏 Mod 直读文件。局部改造或专项任务保留其余既有规划，集中解决指定问题。全程通过 `smp` CLI（仓库内可用 `pnpm smp`）执行，所有输出另存新文件，保留原始底图与既有要素。

## 输出语言规则（Language Matching）

- **默认跟随用户当前对话使用的主要语言**：
  - 用户用**中文**提问或下达指令时，`title`、`summary`、所有分区名、道路名、立交名、设施名、线路名、图面标注、展板文字与分期建设方案书均使用自然地道的简体中文。
  - 用户用**英文**提问或下达指令时（包含从英文版官网或英文版游戏 Mod 复制的提示词），上述全部规划字段、图面标注、展板文字与建设方案书均使用自然地道的英文。
  - 用户显式指定语言时，按指定语言执行。

## 参考手册分工

- [城市设计与街坊组织](references/urban-design.md)：区域、城市、街道三尺度设计方法，开发边界，主干道连续成网，平原、滨水、山地街坊过渡，公共服务体系，一期生长与三图审图法。
- [地图尺度、游戏机制与设施组团](references/scales-and-mechanics.md)：CS2 `14.336 km` / 529 格图幅与 441 格额度、`6u = 48 m` 划区模数、风向羽流、地下水、资源热区、商住混合、停车、高压变电、资产及升级模块占地与六种设施组团。
- [道路、立交与公共交通](references/road-and-transit.md)：四级道路与车道配置、交织与停车分流、8 类米制立交、跨航道净空与 9 种轨交慢行。
- [玩法流派、分期生长与地形改造](references/playstyles-and-terraforming.md)：五种玩法流派、1–4 期开荒与沙盒购地顺序、改地复核与方案书模板。

## 分层递进工作流（7 层设计 + 1 层验审交付，共 8 步，逐层落盘防漏项）

**禁止把骨架、立交、铁路、特色产业、街坊、公服塞进同一步“一把梭”**——实测表明一步包打天下必然遗漏立交桥、农林矿油渔特色产业、客货铁路分线或九大生命线公服。所有完整总规按以下 **8 个明确步骤** 逐层叠加，每层落盘一个可核查文件，前层齐备再进下一层：

| 步骤        | 层级名称                  | 落盘产物                                            | 必交内容与防漏红线                                                                                                                                                                            |
| ----------- | ------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **第 1 层** | 勘测与资源底图            | `native-base.json` / `analysis.json` / `survey.png` | 锁定真实蓝水、原生高速/铁路/航道、起始 9 格、主导风向，并列出**沃土、林地、矿脉、油田、渔场**实测热区坐标表                                                                                   |
| **第 2 层** | 大城格局与刚性门户        | `anchors.json`                                      | 定出一城连片大都会腹地与外围留白；按原版真尺度先锁死**机场、深水港/渔港、客站、货站、大学城与核心水电污厂址**                                                                                 |
| **第 3 层** | 高速立交与曲线干道骨架    | `skeleton.json`                                     | 落全 **`interchanges[]` 米制高速互通立交**（`trumpet/parclo/diamond/stack` 等，杜绝 0 立交）+ 顺水顺山 `spline` 大曲线主次干道与跨水桥隧                                                      |
| **第 4 层** | 客货铁路与多式联运网      | `transit.json`                                      | 铺全**客货物理分线铁路**（`train` 进客站、`freight_rail` 进货站/深水港/工业矿油区）+ **地铁、电车、公交/BRT、水上轮渡（`ferry`）、慢行绿道**与换乘枢纽/P+R                                    |
| **第 5 层** | 游戏特色产业与生态景区    | `industries-parks.json`                             | 对照第 1 层实测热区与下风向，落全**农田（`agriculture`）、林场（`forestry`）、矿石采场（`ore`）、油田井场（`oil`）、近海渔港（`fish`）**及专用货运出货通道 + 中央/滨水/山麓公园景区（`park`） |
| **第 6 层** | 城镇共边生长与实心街网    | `zoned.json` → `streets.json`                       | 基于前 5 层完整底盘，跑 `smp generate-districts` + `smp generate-streets` 密铺背靠背实心街坊（主城 `grid`、多岸线 `waterfront`、缓坡 `organic`、校园 `campus`）                               |
| **第 7 层** | 生命线、九大公服与 1–4 期 | `planned.json`                                      | 按清单逐项补齐**电/水/污/环卫/殡葬 + 医/教/警/消/市政/文体/邮电**与交通站场微标，标注 `phase: 1..4`、核对开局 9 格自洽与人口岗位                                                              |
| **第 8 层** | 门禁复核、三图审图与交付  | `audit.json` / 四套图 / `*.smp.json` / 方案书       | 跑体检（0 错 0 警）+ 分层完整性清单核验 + 4096 建筑大图/核心详图/纯路网图/800px 封面亲看返修 + 全套游戏导出                                                                                   |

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
   - 用 `smp discover` 查找本机地图。使用原生 `.cok` 时，先运行 `smp import-cok "/path/to/Map.cok" --out base.json` 解包，再运行 `smp extract-native-roads base.json --out native-base.json` 提取既有双幅高速、桥梁、铁路、航道与外部接口（地图 ZIP 用 `smp map-import` 恢复，`map-bundle` 用 `smp unpack` 解包）。
   - 确认开荒或无限资金、玩法流派、改地策略（默认 `conservative` 顺地形）与扩展包（如 `Bridges & Ports`），按本局实际可用资产选配工程。

---

## 1. 第 1 层 · 核定 CS2 游戏底层条件并勘测场地与资源热区

1. **先锁定 CS2 的真实边界与仿真条件**：
   - **图幅与购地**：CS2 标准规划图幅为 `14.336 × 14.336 km`，共 `23×23 = 529` 格，每格边长约 `623.3 m`。原版通常可解锁 441 格，读取 `tiles.startTiles`、`tiles.startRegion`（外包框，实际施工以 `startTiles` 为准）与 `tiles.vanillaLimit`，按本局实际解锁地块安排施工。
   - **划区模数**：街坊按 `8 m` 小格组织，常规单侧划区进深为 `6u = 48 m`。两条 `16 m` 宽普通道路之间安排双侧满深建筑时，以 `112 m` 中心距作为起算值，站前高密街区、排屋社区、低密住宅与工业场地按各自需求调整街距。
   - **真实风向、地下水与资源热区**：勘测主导风向和局部风场，沿着污染物随风传播的方向检查住宅、学校、大学和商住街区，把重工业、矿油加工、污染电厂和垃圾焚烧安排在对居民影响较小的下风向地段。地下水泵站布置在清洁含水区域，核对补给能力与周边土地污染。河流上游取水、下游排污并保护渔业水域。**逐项记录 `fertile`（沃土）、`forest`（成片林地）、`ore`（矿脉）、`oil`（油田）、`fish`（渔场）的实测热区坐标**，作为第 5 层特色产业的硬依据。
   - **管网、供电、密度梯度与停车**：普通城市道路自带供水、污水和低压电网，跨高速、跨岛和远郊设施逐段核查管线连接，按用电负荷安排高压输电、变电站与外部供电。在城市中心、车站和主要商业街安排高密住宅、办公和原生 `mixed_use` 商住混合，沿集散街向外过渡到中密排屋和低密社区。按实际需求配套路边停车、停车场、停车楼与外围 P+R 换乘，分别组织过境、落客、配送和寻找停车位的车流。
   - **桥港与资产升级空间**：港口根据航道、水深、岸线和后场运输条件选址。公路与铁路跨越 `navigation` 航道时，按通航条件选择高架桥、适用的开合桥或隧道并核对净高、接坡与桥头交织。医院、学校、警消、火车站和港口按真实尺寸布置，为本局可用升级模块留出连续空间。
2. **勘测并亲自看图（产出 `native-base.json`、`analysis.json`、`survey.png`）**：
   - 运行 `smp analyze-map` 读取地形坡度、水系、航道、原生高速、铁路、风场、资源和未知项，再用 `smp render-review --view survey --wind --resource all` 出图并亲自看图，按 `0–1000` 坐标对齐实测地形。关键跨水点、山口和站场用 `smp probe-map` 实测高程和坡度，缺少实测依据的项目明确记为未知。

---

## 2. 第 2 层 · 全域大城格局与刚性门户大用地（产出 `anchors.json`）

从全图观察平原、河谷、山地、海岸、岛屿、风向和资源分布，沿着真实地形先定“大格局 + 刚性大场地”，不急着画细街：

1. **一城连片的饱满大都会（拒绝满图撒胡椒面，也拒绝林场农田替城）**：把最核心、最连贯的平原与湾岸建成 **一座连片生长的饱满大都会**（核心主城 + 跨河/跨湾直接相连的副中心、大学城、港口与空港门户）。`Project.developmentAreas` 应紧扣主城与近郊连片腹地自然延展，外围远角大胆留白给自然山水与郊野资源，**绝不把城市拆成七八个隔着几公里空地的孤立飞地小镇**：
   - **真实城市建成区体量**（仅统计 `residential_*`、`mixed_use`、`commercial`、`office`、`industrial` 七类城镇用地，不含农林矿油与公园）：平原/河谷/海岸大图目标 **30–48 km²** 高度连片的大都会核心城区，山地峡谷/群岛受限图目标 **24–34 km²**（占可建平坝约 40%–60%），对标《屏障岛 · 两桥一湾》（28.1 km²）与《伊甸谷 · 山海长街》（41.6 km²）的一城气魄；
   - 外围远角仅在靠近原生高速/铁路或实测资源热区处自然点缀 1–2 处紧凑郊野/资源组团，绝不拉 3 km 以上空荡长路去孤立角落建迷你飞地。
2. **先锁定 7 类刚性大型设施用地**：在 `anchors.json` 的 `zones[]` 中，为本局选定的 `port`（贴航道、留深水港池）、`airport`（平地与起降净空）、`rail_hub`（贴原生铁路直段，客货站分开留地）、`university`（上风向安静区）以及市政生命线 `power`、`water_supply`、`sewage` 按[尺度手册](references/scales-and-mechanics.md)的原版真实格数及升级模块空间留足场地和进出场道路。
3. **永久自然山水**：陡峭山脊（> 15%）、核心湿地、水源保护地、真实蓝水河道和外海群岛保持自然通透。

---

## 3. 第 3 层 · 高速互通立交与顺水顺山曲线骨架（产出 `skeleton.json`）

在 `anchors.json` 基础上，**单独专注做好两件事：高速米制立交 + 疏朗流畅的曲线干道网**：

1. **米制高速立交必须落全（严禁 `interchanges: 0`）**：
   - 检查高速进出主城、副中心、港区/空港和工业园的每一处主门户，在真实道路交汇点显式落位 **`interchanges[]`**（通常全城配置 **2–5 座**，按真实道路臂数选型：`trumpet`、`parclo`、`diamond`、`stack`、`turbine`、`y_stack`、`roundabout`），参考二代 10 m 层差按空间与纵坡选 `compact`、`standard` 或 `loose`，核对弯道半径（≥ 30 m）、纵坡（≤ 8%）与下匝道交织长度。
   - **禁止**让城市主干道直接平交戳进高速，也禁止只在口头说明里提立交却把 `interchanges[]` 留空。
2. **让主干道真正连成全城骨架**：
   - 从每座高速立交出发，顺着主城中心、副中心、铁路车站、港口、机场和各片区出入口画出贯穿全城的主干路网；经过桥梁、高架、隧道或不同建设阶段时，主线沿原方向连续延伸、共端点顺畅衔接。
3. **疏骨架、曲线优先、严守道路层级（杜绝多边形外框大环与突然折拐）**：
   - **骨架要疏、要顺**：`skeleton.json` 只画原生高速、立交、贯穿全城的主干轴线（间距约 600–1200 m）和少量跨片区主次干道（间距约 400–800 m），**严禁绕着每个分区手画一圈多边形次干道外框大环**（骨架手画 `collector` 条数原则上少于城镇分区数的 1.5 倍）。
   - **自然曲线优先红线**：拒绝全城清一色 2 点横平竖直 0°/90° 棋盘！除站前核心与港口直轴外，沿河、沿海岸、沿半岛、沿山麓与环城走廊必须用连续单个 `RoadFeature` 配 `curve: "spline"` 画大半径流畅缓弯（骨架非高速干道长度中至少 **35%–55%** 为 `spline` 优雅曲线），不同河岸/湾区片区顺岸线走向自然偏转轴向。**严禁在非 `spline` 骨架干道内部或同名续接段上出现 30°–75° 的突然硬折或 >110° 锐角三角环**。
   - 主干道（`arterial`）只承担跨片区骨干和门户联系，非高速道路中主干道总里程控制在 **22% 以内**；社区集散道（`collector`）默认 **2 车道**，公交/电车走廊、跨铁主桥与货运走廊按需 4 车道。桥隧（`elevated` / `tunnel`）按竖向分段共端点、异层不平交。

---

## 4. 第 4 层 · 客货铁路、港口与多式联运网（产出 `transit.json`）

在 `skeleton.json` 基础上，**独立完成全城轨道、水运与慢行网络**，确保车站、铁道、港口和公交体系不再被遗漏：

1. **客货铁路物理分线与站场贯通**：
   - 依托原生铁路直段接入 `train_station`（城际客运火车站），用 `train` 串联主城客站与远端副中心/城际站；
   - 从外部货运铁路分出独立 **`freight_rail` 货运专线**，直接串联 **深水货港（`port`）后场、货运火车站（`freight_station`）、下风向工业园及第 5 层矿油/林农大宗出货口**，严禁客货混跑堵死站台。
2. **多层次城市公共交通与水上/慢行系统**：
   - 按城市体量和地形配齐 **`metro`**（地下 `grade: "tunnel"` 骨干串联 CBD、客站、大学城、副中心与机场）、**`tram`**（沿商住混合轴与滨水商街）、**`bus`** / BRT（首期及全城社区接驳）、**`ferry`**（宽江、海湾或群岛间有直达优势的水上轮渡，避开货港作业面）与 **`bike_route`**（滨水绿道与校园慢行网），完整大都会通常形成 **12–25 条**清晰分工的客货与慢行线路。
   - 同步在关键换乘点落位 `transit_hub`（综合换乘枢纽）与外围 `park_ride`（P+R 停车换乘），所有轨交转弯均补足大半径平滑过渡点。

---

## 5. 第 5 层 · CS2 特色资源产业、山地风电与全域山海景廊（产出 `industries-parks.json`）

在 `transit.json` 基础上，**对照第 1 层实测资源热区与全图山脊、河谷、海岛地形，盘活主城以外的整张山海画卷**（绝不允许山脉左右两翼、山顶、上游河谷与外海群岛全部留成死白空地！）：

1. **山顶与高风速山脊开发（风电、观景、防火与盘山风景道）**：
   - 在高风速山脊与山顶平缓鞍部，沿顺等高线的盘山检修/景观道路（`scenic: true` + `spline`）布置 **山顶风力发电场（用 `landmarks[]` `kind: "power"` 命名含「风电/风力」，建筑图自动渲染专属「风」徽章且不触发燃煤风羽污染报错）**、**高山观景台/天文台/电视塔（`culture` / `post_telecom` / `park_eco`）** 与 **森林防火瞭望站（`fire`）**。
2. **四大资源采集产业精准对标热区与风向（铺活山脉两翼与上游河谷，不占主城平地）**：
   - **农牧果园（`agriculture`）**：落在上游宽阔河谷、近郊沃土平坝与南湾台地的 `fertile` 沃土热区，连片成田并接入农业集散路；
   - **林业采伐区（`forestry`）**：铺展在东西/南北山脉两翼成片林地与谷坡（`forestry` 豁免陡坡报错），依托林道直连外围货运走廊；
   - **矿石采场（`ore`）与油田井场（`oil`）**：对准全图实测 `ore` / `oil` 热区且避开住宅/校园上风向，接通货运主路或 `freight_rail`；
   - **近海渔业与外海群岛（`fish` / `Bridges & Ports` / `ferry`）**：在 `fish` 渔场临近岸线建独立渔港与冷链中心；用 **水上轮渡（`ferry`）** 串起外海重点大岛，布置 **海岛灯塔公园（`park` + `park_eco`）、离岸/海岛风电、渔村与海滨度假码头**，告别外海群岛全空。
   - 大图特色产业（`agriculture + forestry + ore + oil`）与公园景区（`park`）合计建议达到 **18–38 km²**（其中特色产业约 **8–18 km²**，山林/湿地/海岛公园景区约 **10–22 km²**），让山脉两翼、山顶、上游河谷与海岛处处生动有戏，同时绝不侵占核心主城平原。
3. **山林公园、滨水绿廊与全域风景道（`park` + `park_eco`）**：
   - 沿左右山脉主脊、上游河谷、河口湿地、海岛海角和主城中心布置成片国家森林公园、山地郊野公园、湿地步道与海岸沙滩（`park` 豁免陡坡报错），并配 `park_eco` 景区地标（建筑图渲染专属「景」徽章）。

---

## 6. 第 6 层 · 城镇分区共边生长与实心街坊细网（产出 `zoned.json` → `streets.json`）

按[城市设计手册](references/urban-design.md)将前 5 层确定的开发边界、刚性设施、曲线骨架、铁路与特色产业整合，用工具生成自然共边片区与背靠背实心街坊：

1. **平原、水岸、山麓与弯直交界的自然组织**：
   - 核心商贸与站前平原采用 `grid`；滨河、海湾与沙洲岛积极采用 `waterfront`（引擎支持同一连通组内多条独立长岸线各自顺岸成弯）；3%–8% 山麓缓坡与台地主动采用 `organic`（顺等高线缓弯街道与合规林缘回转场）；大学城等独立院落采用 `campus`。
   - 笔直街道遇到弯曲主干道时，按剩余宽度调整末排街距或设连续服务街，楔形角做成街角广场或亲水入口。
2. **工具生成共边片区与实心街网（严禁手写小方块或后插断头）**：
   - 仅第 2 层的 7 类刚性大型设施允许预置锁定。将主城城镇种子 + 第 5 层特色产业/公园种子统一传入 `smp generate-districts` 生长自然共边片区（同一逻辑片区保持共同 `districtId` 与主名），再交给 `smp generate-streets` 密铺 CS2 背靠背满铺中心距（112–120 m）实心街坊网。
   - **严禁**在 `generate-streets` 之后再用脚本批量补插不闭环 `lane-*` 短线，也严禁留直径 > 160 m 的空心大圈（大片留绿明划为 `park`）。
   - 分区 `name` 表达功能与地名，**严禁用“街/巷/路/道/弄/胡同”结尾命名分区**。

---

## 7. 第 7 层 · 市政生命线、九大公共服务与 1–4 期施工时序（产出 `planned.json`）

在 `streets.json` 基础上，**逐项清点九大公服体系与 1–4 期生长闭环，一个不漏**：

1. **生命线与九大公服清单打勾（克制精准，不扎堆也不漏项）**：
   - **水电生命线**：发电厂/高压变电（`power`）、上游清洁水厂/地下水井（`water`）、下游污水厂（`sewage`，远离取水口与渔场）；
   - **环卫与殡葬**：回收/垃圾处理厂（`recycling`）、公墓/火葬场（`cemetery`）；
   - **医教警消文体邮电**：综合医院与诊所（`hospital`）、小学/中学（`school`）、大学（`university`）、消防（`fire`，逐片核查主城/工业/林缘/港区/跨岛响应）、警局（`police`）、市政厅（`civic`）、文体中心（`culture`）、邮政通信（`post_telecom`）；
   - **交通与门户微标**：全部 `airport`、`port`、`train_station`、`freight_station`、`metro_station`、`transit_hub`、`park_ride` 精准对齐第 2 层用地与第 4 层线路。
   - 按真实服务半径克制布点（大城通常 **55–80 处**），禁止在同一片区扎堆塞十几个重复诊所/警务室。
2. **1–4 期施工时序与人口岗位核算**：
   - 所有道路、立交、分区、轨交和设施统一标 `phase: 1 | 2 | 3 | 4`，为各街坊核定 `targetPopulation` 与 `targetJobs`（`mixed_use` 同步核算底商岗位与楼上常住人口，不重复计数）。
   - **第 1 期**：严格落在 `tiles.startTiles` 内，从原生高速出口引出首条入城主街与首批上风向住商工街坊，水电污医消自洽；
   - **第 2 期**：沿走廊购地成网，补齐学校、社区商业、首条公交/BRT 与早期农林产业；
   - **第 3 期**：建设副中心、地铁/电车/客货铁、跨水通道、深水港与外围 P+R；
   - **第 4 期**：在 441 格额度内完善空港、矿油产业带、山林海岛景区与终局市政升级。

---

## 8. 第 8 层 · 工程体检、分层完整性核验、三图审图与交付

### 1. 工程体检与分层完整性核验

运行 `smp validate` 与 `smp audit-plan --mode masterplan --terraforming conservative`：

- 清零 `summary.errors` 与全部可修复 `warnings`（`arterial_overuse`、`hollow_urban_block`、`abrupt_road_kink`、`dead_end_streets`、`sparse_streets`、`rectangular_urban_zones` 均为 0），**严禁篡改原始 `survey` 数据**。
- **逐项核对前 7 层是否无漏项**：
  1. 真实蓝水与原生高速控制点完整保留；
  2. `interchanges[]` 不少于 2 座（凡高速进城门户均配米制合规立交）；
  3. `transit[]` 覆盖客货铁路分线（有原生铁路时）+ 城市多式联运（地铁/电车/公交/渡轮/慢行）；
  4. 实测存在的沃土、林地、矿脉、油田、渔场热区已有合理特色产业落位或明确说明未开发原因；
  5. 九大生命线与公服微标（电/水/污/环/殡/医/教/警/消/市政/门户）完整齐全；
  6. 一城连片、顺水顺山曲线自然、一期严格在起始格内。

### 2. 三图逐级审图（亲自看图返修）

1. **纯道路骨架图**：`smp poster planned.json --sheet plan --roads-only --size 2048 --out roads-only.png`——检验路网是否像真实城市：平原轴线是否舒展笔直、沿河沿山是否顺势缓弯、是否存在突然折拐的锯齿多边形，以及各片区内部是否填满实心街坊而非空心大圈。
2. **建筑纯规划大图与局部放大**：`smp poster planned.json --sheet plan --size 4096 --out architectural-plan.png` 与重点片区 `--region x1,y1,x2,y2 --size 2048`——核查沿街彩色建筑地块是否饱满自然、街坊是否顺海岸和等高线过渡、平地是否存在大片无故留白或孤立小方块、以及车站/港口/公园空间与隧道洞口。
3. **总规展板与一期工程复核图**：`smp render --mode showcase --sheet masterplan`、`--sheet traffic` 以及 `smp render-review --view crop --phase 1 --wind --resource all --region ...`——核对全图功能色块、风向羽流、消防/医院/学校/停车/轨交地标覆盖、立交转向与起步格边界。

### 3. 双层可视化交付清单

最终汇报在正文或展示型 Artifact 中直接呈现两层高清图，并列出完整绝对路径：

- **区域与设施层**：
  1. **终局规划全景展板**：`smp render planned.json --mode showcase --sheet masterplan --out <地图目录>/masterplan-overview.png`
  2. **综合交通专题图**：`smp render planned.json --mode showcase --sheet traffic --out <地图目录>/traffic-overview.png`
- **道路与街坊肌理层**：
  3. **整城 4096 px 纯建筑规划大图**：`smp poster planned.json --sheet plan --size 4096 --out <地图目录>/architectural-plan.png`（配合重点片区 2048 px 放大图与纯道路骨架图）
  4. **一期起步区施工详图**：`smp render-review planned.json --view crop --phase 1 --region <x1,y1,x2,y2> --size 2048 --out <地图目录>/starter-detail.png`

同步交付可编辑工程 `project.json`、轻量分享 `plan.json`、游戏 Mod 直读 `*.smp.json`（`smp send-to-game planned.json`）、`overlay-bundle.json`、对位校准图 `cs2-calibration.png` 与分期城市建设方案书。

### 4. 交付后互动与一键分享到官网

完成展示后主动与玩家沟通：

1. 询问满意度，并结合这张地图的真实地形与风向给出 2–3 个有差异化的深化方向（如强化 TOD 轨交与电车、扩展农林矿油产业链与海岸景区、优化开荒购地节奏），按玩家意愿通过 `smp patch` 快速迭代。
2. 询问是否一键分享到天际线规划器官网（`https://skylines.lingxiaotian.com`），生成 3D 互动白模链接并供游戏内 Mod 搜索加载（私有保存可加 `--draft`）。
3. 玩家同意分享时，先执行 `smp whoami` 检查登录状态，未登录则用 `smp login`（无图形终端用 `smp login --no-browser`），确认标题和简介后运行：
   ```sh
   smp publish <地图目录>/<slug>.smp.json --title "<方案标题>" --summary "<一句话规划思路>"
   ```
   将返回的官网 3D 展示链接发给玩家。

### 官方资源与统一工作目录

- **天际线规划器官网**：`https://skylines.lingxiaotian.com`
- **CS2 官方 Mod（Paradox Mods）**：`https://mods.paradoxplaza.com/mods/173664/Windows`
- **开源工具仓**：`https://github.com/legeling/skylines-map-kit`
- **玩家交流 QQ 群**：`1106800681`（「别问，问就是在修路」）
- **统一工作目录**：Windows `%USERPROFILE%\Documents\SkylinesMapPlanner\cs2\<mapId>\` · macOS / Linux `~/Documents/SkylinesMapPlanner/cs2/<mapId>\`（清理时直接删除不再需要的 `*.smp.json` 或 `<mapId>` 文件夹即可，不影响游戏本体与存档）。

### CLI 核心命令流（对齐 8 层递进落盘）

```sh
# 第 1 层：解包原图、锁定原生路网并勘测风向与资源热区
pnpm smp discover
pnpm smp import-cok "/path/to/Map.cok" --out base.json
pnpm smp extract-native-roads base.json --out native-base.json
pnpm smp analyze-map base.json --out analysis.json
pnpm smp render-review base.json --view survey --wind --resource all --size 1024 --out survey.png

# 第 2–5 层：逐层叠加落盘 anchors.json -> skeleton.json(含立交) -> transit.json -> industries-parks.json
# 第 6 层：城镇、特色产业与公园共边生长 + 实心街网密铺
pnpm smp generate-districts industries-parks.json --seeds seeds.json --out zoned.json
pnpm smp generate-streets zoned.json --out streets.json

# 第 7–8 层：补齐九大生命线公服与 1–4 期 -> planned.json，工程体检与三图审图
pnpm smp validate planned.json
pnpm smp audit-plan planned.json --mode masterplan --terraforming conservative --out audit.json
pnpm smp poster planned.json --sheet plan --roads-only --size 2048 --out roads-only.png
pnpm smp poster planned.json --sheet plan --size 4096 --out architectural-plan.png
pnpm smp render-review planned.json --view crop --phase 1 --region 400,400,600,600 --size 2048 --out starter-detail.png

# 展板与游戏导出
for sheet in masterplan traffic industry civic; do
  pnpm smp render planned.json --mode showcase --sheet "$sheet" --size 2048 --out "showcase-$sheet.png"
done
pnpm smp render planned.json --mode calibration --size 4096 --out cs2-calibration.png
pnpm smp send-to-game planned.json
pnpm smp pack-overlay planned.json --size 4096 --out overlay-bundle.json
pnpm smp bundle-check overlay-bundle.json
```
