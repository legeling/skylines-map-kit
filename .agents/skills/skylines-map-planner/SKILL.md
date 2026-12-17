---
name: skylines-map-planner
description: 为《都市：天际线 II》和初代玩家分析游戏高度图、Carto、地图 ZIP、俯视截图或 smp-bundle，设计或修改分区路网，推送到本机三维白模工作台，分层导出 Image Overlay 与 OverLayer 透明 PNG。适用于 Codex、Claude Code、Cursor 和 OpenBot。
---

# 从真实地图到游戏描红

优先用 skylines 的 stdio MCP。也可在仓库根目录运行 `pnpm smp` 或 `node bin/smp.mjs`，用 `pnpm smp --help` 查参数。MCP 文件相对 `--root`，只使用玩家授权的工作目录。写入使用新文件名，保留原件。

## 从玩家正在玩的地图开始

优先使用玩家从游戏导出的文件。没有文件时可按英文开档名用 `city_template` 获取对应参考图，如 `pnpm smp template --preset cs2-river-delta --out delta.json`。参考图 ID 以 `sheet-` 开头，不含高程。先用矢量了解水域和已有交通，不能用地名相似的城市替代。初代只观察到九格全图的中央五格。施工前提示复核岸线与枢纽位置。玩家可在网页选对应版本和官方地图，绑定自己导出的高度图、Carto 文件、俯视截图或地图包。绑定仅在本机当前站点生效。可以把同次导出的 Elevation.tif、可选 Depth.tif 和 Carto GeoJSON 一起拖入网页，再导出工程 JSON 交给 CLI / MCP。没有标尺的 PNG 先校准黑白高程，不从截图臆测坡度或楼高。

以下命令单独演示自定义地形包。仅当玩家要在游戏编辑器里另建地图时推荐「资产库 → 自定义游戏高度图」。CS2 有 xiamen、chongqing、hangzhou、hongkong，CS1 有 kobe、seattle。它们基于 NASA SRTM 制作，水域经过近似处理，与官方游戏地图没有对应关系。

用 `city_template` 生成工程，或用 `map_export` 的 restore 模式从玩家的本站 ZIP 还原。先备份，再调整。回传前用 `map_export` 的 kit 模式导出地图 ZIP，height 仅导出 16 位可建区高度图，world 仅适用于有外围的 CS2 图。CLI 等价流程如下。

```sh
pnpm smp template --preset xiamen --out bay.json
pnpm smp map-export bay.json --mode kit --out bay.zip
pnpm smp map-check bay.zip
pnpm smp map-import bay.zip --out bay-back.json
```

把校验结果交给玩家，说明可原包拖回本站再改。进游戏前解压并参考包内 README.txt，水源、外部连接、起始格与修路需要手动处理。文件校验不能证明游戏实机通过。若需要回传同图蓝图，从最新工程取 mapId，改地形会生成新的 ID。

## 选对地图

1. 确认代际、北向和完整可建范围。CS2 以 14.336 公里、初代以 17.28 公里为标准图幅。没有底图时先给游戏导出路径或全图俯视截图指引。只需示例时再用 `city_template` 列表。`heightmap` 为真可用于游戏高度图，`world` 标识是否附带外围。传入 id、out 得到独立工程，empty 为 true 仅载入地形。明确标注示例。
2. 用 `read_map` 读取工程或方案。用 `inspect_terrain` 看 PNG、JPEG 或 WebP 预览，辨认桥位、陡坡和外接高速。用 `analyze_geojson` 或 `pnpm smp geo river.geojson` 检查 Carto 线面。自动按边界居中的矢量不保证与截图重合。至少对照三个分散地标。记录缺失的风向、可建性和污染信息。
3. 收到交换包时，先用 `unpack_bundle` 只传 file 获取校验结果。地图包指定 out 解成空白工程。回传包指定匹配的 base 和新 out。地图 ID、游戏代际或图幅不符时停止叠加。勿改 ID 规避匹配。已发布的贴图模组只认 PNG。

## 规划与迭代

1. 用 `planning_spec` 获取规范和提示词，或运行 `pnpm smp prompt --game cs2 --style balanced --terrain "北高南低" --wind "西北风"`，示例输入需改成实际观测。坐标从西北 (0,0) 到东南 (1000,1000)。先让过境和港口货车绕开住宅，再连主干道和集散道，预留支路出入口与货站排队空间。检查住宅到就业区的公交路径、备用过河通道和匝道交织。为瓶颈准备两个可比较的做法，写明观察指标和施工顺序。没有游戏流量数据时不虚构拥堵率。
2. 生成完整方案并保持要素 ID 全局唯一、跨版本稳定。先 `validate_plan`，再 `write_plan` 或将 JSON 写入新文件后执行 `pnpm smp validate city.json`。在线生成可能计费，只在玩家明确允许相应数据外发时调用，密钥由本机密钥管理器交给进程，勿写入工程、提示词或配置。
3. 用 `patch_plan` 微调。示例参数为 `{"file":"city.json","out":"city-v2.json","ops":[{"group":"roads","id":"north","action":"update","changes":{"lanes":6}}]}`。用实际道路 ID 替换 north。数组整体替换，add 的 changes 包含除 id 外的完整要素，remove 不传 changes。CLI 模式编辑副本后重新校验。读回检查无关图层是否保持原状。
4. 需要同步时启动 `pnpm smp bridge`，从同机 localhost 或 127.0.0.1 的 5173 / 4173 页面打开匹配地图。先另存工程，再连接「Agent 桥接」。连接会收到最近缓存。用 `push_plan` 或 `pnpm smp push city-v2.json` 更新规划，网页自动重排白模。这个通道不传底图和模型。带地图 ID 的工程自动配对。纯规划请附上实际 `--map-id` 或 MCP 的 `mapId`，省略会广播给已连接的网页。listeners 为零仅表示方案已缓存，skipped 表示因地图不符跳过的连接数。确认画布标题、统计和地块位置后才报告同步成功。

## 分层出图

用 `render_png` 或 `pnpm smp render city-v2.json --mode cs2 --layers highways --size 4096 --out skeleton.png` 先导出高速。省略 layers 沿用工程开关。初代用 `--mode cs1 --out overlay.png`。展示图用 `--mode showcase`。三维封面在工作台相机导出。

下面是一套无需在线服务的协议往返练习。输入使用双江案例，所有输出文件必须尚不存在。

```sh
pnpm smp template --preset twin-rivers-cs2 --out source.json
pnpm smp validate source.json
pnpm smp pack-map source.json --out map.json
pnpm smp pack-overlay source.json --size 4096 --out return.json
pnpm smp bundle-check return.json
pnpm smp unpack map.json --out terrain.json
pnpm smp unpack return.json --base terrain.json --out roundtrip.json
pnpm smp unpack return.json --layer highways --out highways.png
```

MCP 使用 `pack_bundle` 的 kind 选择 map 或 overlay。校验和提取使用 `unpack_bundle`。交付前核对文件头、尺寸、实际透明与有色像素和地标坐标。列出地图 ID、图层、文件路径、施工次序及待确认项。原生伴侣模组尚未发布，游戏内加载与对齐需单独验证。
