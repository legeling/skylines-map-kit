<p align="center">
  <a href="https://skylines.lingxiaotian.com">
    <img src="docs/banner.jpg" alt="Skylines Map Kit — True 1:1 City Planning Engine, AI Skills & Companion Mods" width="100%" />
  </a>
</p>

<h1 align="center">Skylines Map Kit</h1>

<p align="center">
  <strong>《城市：天际线》（CS1）与《都市：天际线 II》（CS2）真 1:1 开源城市规划工具包</strong><br />
  游戏内导出真实地图 · AI 自动规划与审计 · 伴侣 Mod 贴地施工描红 · 网页 3D 白模与总规展板
</p>

<p align="center">
  <a href="https://skylines.lingxiaotian.com">🌐 在线规划官网与图展广场（skylines.lingxiaotian.com）</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/legeling/skylines-map-kit/releases">📦 下载免 Node 二进制 CLI</a>
  &nbsp;·&nbsp;
  <a href="mods/README.md">🧩 CS1 / CS2 伴侣 Mod</a>
  &nbsp;·&nbsp;
  <a href="LICENSE">📄 MIT License</a>
</p>

---

## 这是什么？

**Skylines Map Kit** 是一套面向天际线一代（CS1）与二代（CS2）的开源城市规划基础设施，打通了**「游戏内导出真图 → AI / 网页做真 1:1 总体规划 → 回到游戏贴地描红施工」**的完整闭环：

| 模块 | 路径 | 作用 |
| --- | --- | --- |
| **真 1:1 规划与审计引擎** | `src/core/` | 按游戏真实米制与地格尺度解包地图、提取原版高速/铁路、生成真实街坊路网、审计坡度/水运/航道/设施占地、渲染 4096 施工描红图与四套总规展板 |
| **独立命令行 `smp`** | `tools/`、`bin/smp.mjs` | 提供 Windows / macOS / Linux 免 Node.js 独立二进制，支持地图分析、规划校验、审图、出图与一键推送游戏 |
| **两代独立 AI Skills** | `skills/cs1-map-planner/`<br />`skills/cs2-map-planner/` | 分别针对一代与二代的机制差异（污染、风向、商住混合、渔业航道、DLC 园区）定制的专业规划技能包 |
| **CS1 / CS2 原生伴侣 Mod** | `mods/cs1-companion/`<br />`mods/cs2-companion/` | 游戏内一键导出当前地图并复制通用 AI 提示词、内置官网在线广场按当前地图搜索导入、实时贴地显示 5 个施工图层与对齐参考格 |
| **开放交换协议** | `protocol/` | `smp-bundle-v1.schema.json` 标准规划与叠图交换契约 |

> **在线规划工作台 & 社区图展广场**：访问 **[https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)**，无需配置即可在浏览器里预览 3D 白模、2D 蓝图、总规展板与「导入游戏效果预览」，也可直接浏览或发布城市规划方案。

---

## 玩家三步上手闭环

默认所有导出地图与规划方案统一保存在当前系统用户的「文档」目录下（无需手工翻找隐藏的 `AppData`，且可在 Mod 选项中自定义路径）：

- **Windows**：`%USERPROFILE%\Documents\SkylinesMapPlanner\<cs1|cs2>\<mapId>\`
- **macOS / Linux**：`~/Documents/SkylinesMapPlanner/<cs1|cs2>/<mapId>/`

1. **在游戏里导出当前地图（或直接搜在线规划）**
   - 安装对应代际的伴侣 Mod（CS1 走 Steam 创意工坊，CS2 走 Paradox Mods），进图后点击 **「导出地图并复制 AI 提示词」**（同地图无地形/路网变化自动去重，不生成冗余副本）；
   - 也可以直接点击 **「搜当前地图在线规划」**，从官网 [skylines.lingxiaotian.com](https://skylines.lingxiaotian.com) 自动匹配并一键下载当前地图的公开方案。
2. **粘贴给本地 AI 助手规划，或拖进官网工作台**
   - 将剪贴板里的通用提示词直接发给任意本地 AI 助手（Claude Code、Codex、Cursor、Antigravity 等）——即使本机还没装过 Skill 或 CLI，提示词也会引导助手自动检查并装齐工具，基于实测地形 `map.project.json` 完成真 1:1 规划、自动校验并把 `.smp.json` 存回同一个地图目录；
   - 也可以把 `map.project.json` 拖到 **[https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)** 在线调整、看 3D 白模和导出高清总规展板。
3. **回游戏一键贴地施工**
   - 切回游戏刷新列表点一下规划名称，真实路幅带、分区边线、固定设施外框、轨交线与购地参考格立刻贴合地形显示；
   - 随时一键隐藏/显示、按施工阶段快切「全部显示 / 只看高速 / 道路+分区 / 只看公交」，或用快捷键 `Ctrl+Shift+1~5 / G` 免进菜单秒切单个图层。

---

## 真 1:1 游戏物理尺度对照

所有规划几何、路幅、立交弯道半径、固定设施占地与游戏内贴地渲染均严格以两代游戏真实物理尺度为唯一真源（`src/core/scale.ts`）：

| 维度 | 《城市：天际线》（CS1） | 《都市：天际线 II》（CS2） |
| --- | --- | --- |
| 可玩图幅 | `17,280 m × 17,280 m`（`17.28 km`） | `14,336 m × 14,336 m`（`14.336 km`） |
| 购地区块 | `9 × 9 = 81` 块（每块 `1,920 m`） | `23 × 23 = 529` 块（每块 `623.30 m`） |
| 划区网格与最大进深 | `1u = 8 m`，单侧最大 `4u = 32 m` | `1u = 8 m`，单侧最大 `6u = 48 m` |
| 道路真实路幅 | 2 / 4 / 6 车道 `16 / 24 / 32 m`，单向高速 `8 / 12 / 16 / 20 m`，双向六车道高速 `36 m` | 同左 |
| 伴侣 Mod 分发渠道 | Steam 创意工坊（AppID `255710`） | Paradox Mods |

---

## 安装 `smp` CLI

### 方式一：免 Node.js 独立二进制（推荐，零环境依赖）

从 [GitHub Releases](https://github.com/legeling/skylines-map-kit/releases) 自动下载对应平台的独立可执行文件（内置预编译 Skia 绘图引擎，无需安装 Node.js）：

```powershell
# Windows (x64 PowerShell)
irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install.ps1 | iex
```

```sh
# macOS (Apple Silicon) / Linux (x64)
curl -fsSL https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install.sh | sh
```

### 方式二：通过 Node.js 22+ 与 pnpm 源码安装

```sh
git clone https://github.com/legeling/skylines-map-kit.git
cd skylines-map-kit
pnpm install
pnpm check
```

---

## 常用 `smp` CLI 命令

```sh
# 发现本机游戏地图与存档
smp discover

# 解包 CS2 .cok 地图并提取原版高速与铁路基准
smp import-cok "/path/to/Map.cok" --out map.project.json
smp extract-native-roads map.project.json --out native-base.json

# 地形勘测、分区生长、真实街坊生成与总规审计（含坡度/水运/航道净空/设施占地检查）
smp analyze-map native-base.json --out analysis.json
smp generate-districts skeleton.json --seeds seeds.json --out zoned.json
smp generate-streets zoned.json --out planned.json
smp audit-plan planned.json --mode masterplan --out audit.json

# 推送轻量 .smp.json 到统一工作目录（供伴侣 Mod 一键加载）
smp send-to-game planned.json

# 备选：导出 4096 纯净施工描红图与对位校准图（兼容第三方叠图 Mod）
smp render planned.json --mode cs2 --size 4096 --out cs2-overlay.png
smp render planned.json --mode calibration --size 4096 --out cs2-calibration.png
```

---

## 仓库目录结构

```text
skylines-map-kit/
├── docs/banner.jpg              # 项目介绍横幅
├── src/
│   ├── core/                    # 1:1 尺度换算、.cok 解包、街坊生成、总规审计、描红与展板渲染
│   ├── types/                   # 规划数据结构与几何类型定义
│   └── content/                 # 官方地图参考索引与内置示范案例
├── tools/ & bin/smp.mjs         # smp 命令行入口、游戏目录交互与免 Node 二进制构建脚本
├── scripts/                     # install.sh / install.ps1 一键安装脚本
├── skills/
│   ├── cs1-map-planner/         # 天际线 1 独立 AI 规划技能（v1.0.0）
│   └── cs2-map-planner/         # 天际线 2 独立 AI 规划技能（v1.0.0）
├── mods/
│   ├── SkylinesMapPlanner.Core/ # 两代共享纯 C# 7.3 核心库（零第三方依赖）
│   ├── SkylinesMapPlanner.Core.Tests/ # 105 项 xUnit 核心单元测试
│   ├── cs1-companion/           # 天际线 1 伴侣 Mod（net35 / Steam Workshop）
│   └── cs2-companion/           # 天际线 2 伴侣 Mod（net472 / Paradox Mods）
└── protocol/                    # smp-bundle-v1.schema.json 交换协议
```

伴侣 Mod 的详细编译、安装与上架步骤请查阅 [mods/README.md](mods/README.md)。

---

## 相关链接与开源协议

- **官方规划网站 & 图展广场**：[https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)
- **开源仓库**：[https://github.com/legeling/skylines-map-kit](https://github.com/legeling/skylines-map-kit)
- **问题反馈**：[GitHub Issues](https://github.com/legeling/skylines-map-kit/issues)
- **开源协议**：MIT License，详见 [LICENSE](LICENSE)。
