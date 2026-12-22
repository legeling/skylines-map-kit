<p align="center">
  <a href="https://skylines.lingxiaotian.com">
    <img src=".github/assets/banner.jpg" alt="天际线规划器 (Skylines Map Planner) — CS1 & CS2 真 1:1 城市规划工具" width="100%" />
  </a>
</p>

<h1 align="center">天际线规划器 · Skylines Map Planner</h1>

<p align="center">
  <strong>简体中文</strong>
  &nbsp;|&nbsp;
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <strong>《城市：天际线》（CS1）与《都市：天际线 II》（CS2）真 1:1 城市规划开源套件</strong><br />
  游戏内导出真实地图 · AI 自动规划与审计 · 游戏内 Mod 贴地施工描红 · 网页 3D 白模与总规展板
</p>

<p align="center">
  <a href="https://skylines.lingxiaotian.com">官网与图展广场</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/legeling/skylines-map-kit/releases/latest/download/SkylinesMapPlanner-Mod-Installer.exe">下载 Mod 管理器（Windows EXE）</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/legeling/skylines-map-kit/releases/tag/v1.0.0">Release v1.0.0</a>
  &nbsp;·&nbsp;
  <a href="mods/README.md">游戏内 Mod 文档</a>
  &nbsp;·&nbsp;
  <a href="LICENSE">MITNC-1.0 License</a>
</p>

---

## 这是什么？

本仓库（`skylines-map-kit`）是 **天际线规划器（Skylines Map Planner）** 的开源核心套件，面向《城市：天际线》（CS1）与《都市：天际线 II》（CS2），打通**「游戏内导出真实地图 → AI / 网页做真 1:1 总体规划 → 回到游戏内直接贴地施工」**的完整闭环，无需任何外部第三方 Mod：

| 模块 | 路径 | 作用 |
| --- | --- | --- |
| **真 1:1 引擎与 CLI (`smp`)** | `src/core/`、`src/cli/` | 按游戏真实米制与地格尺度解包 `.cok`、提取原版高速/铁路、生成真实街坊路网、审计坡度/水运/航道/设施占地、渲染高清总规展板，并提供免 Node.js 独立二进制 |
| **两代独立 AI Skills** | `skills/cs1-map-planner/`<br />`skills/cs2-map-planner/` | 分别针对 CS1 与 CS2 机制差异（污染、风向、商住混合、渔业航道、DLC 园区）定制的专业规划技能包 |
| **天际线规划器游戏内 Mod** | `mods/` | CS1 与 CS2 原生游戏内模组，支持一键导出当前地图并复制通用 AI 提示词、内置官网广场按当前地图匹配下载、高架/地面/地下分层清晰贴地渲染与悬停识别 |
| **开放交换协议** | `src/protocol/` | `smp-bundle-v1.schema.json` 标准规划与叠图交换契约 |

> **在线工作台 & 社区图展广场**：访问 **[https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)**，无需配置即可在浏览器里预览 3D 白模、2D 蓝图与总规展板，也可直接浏览或发布城市规划方案。

---

## 玩家三步上手闭环

默认所有导出地图与规划方案统一保存在当前系统用户的「文档」目录下（可在游戏内天际线规划器 Mod 选项中自定义或一键清理）：

- **Windows**：`%USERPROFILE%\Documents\SkylinesMapPlanner\<cs1|cs2>\<mapId>\`
- **macOS / Linux**：`~/Documents/SkylinesMapPlanner/<cs1|cs2>/<mapId>/`

1. **在游戏里导出当前地图（或直接搜在线规划）**
   - 安装 **天际线规划器 Mod**（下方提供 Windows 双击 EXE 安装器与一行命令，无需等待创意工坊上架）；
   - 进图后点击 **「导出地图并复制 AI 提示词」**（同地图无地形/路网变化自动去重，不生成冗余副本），或直接点击 **「搜当前地图在线规划」**，从官网 [skylines.lingxiaotian.com](https://skylines.lingxiaotian.com) 自动匹配并一键下载当前地图的公开方案。
2. **粘贴给本地 AI 助手规划，或拖进官网工作台**
   - 将剪贴板里的通用提示词发给任意本地 AI 助手（Codex、Cursor、Antigravity 等）——即使本机还没装过 Skill 或 CLI，提示词也会引导助手自动检查并装齐工具，基于实测地形 `map.project.json` 完成真 1:1 规划、自动校验并把 `.smp.json` 存回同一个地图目录；
   - 也可以把 `map.project.json` 拖到 **[https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)** 在线微调、看 3D 白模和导出高清总规展板。
3. **回游戏一键贴地施工**
   - 切回游戏刷新列表点一下规划名称，高架（白护栏+桥墩）、地面道路、地下隧道（虚线+洞口）、斜线分区、固定设施外框与购地参考格立刻按真实尺度贴合地形显示；
   - 支持默认只看本图方案、悬停实时识别当前元素，以及快捷键一键切换高程层与图层。

---

## 真 1:1 游戏物理尺度对照

所有规划几何、路幅、立交弯道半径、固定设施占地与游戏内贴地渲染均以两代游戏真实物理尺度为唯一真源（`src/core/scale.ts`）：

| 维度 | 《城市：天际线》（CS1） | 《都市：天际线 II》（CS2） |
| --- | --- | --- |
| 可玩图幅 | `17,280 m × 17,280 m`（`17.28 km`） | `14,336 m × 14,336 m`（`14.336 km`） |
| 购地区块 | `9 × 9 = 81` 块（每块 `1,920 m`） | `23 × 23 = 529` 块（每块 `623.30 m`） |
| 划区网格与最大进深 | `1u = 8 m`，单侧最大 `4u = 32 m` | `1u = 8 m`，单侧最大 `6u = 48 m` |
| 道路真实路幅 | 2 / 4 / 6 车道 `16 / 24 / 32 m`，单向高速 `8 / 12 / 16 / 20 m`，双向六车道高速 `36 m` | 同左 |
| 游戏内 Mod 分发渠道 | Steam 创意工坊（AppID `255710`） / GitHub Release | Paradox Mods / GitHub Release |

---

## 一键安装天际线规划器 Mod（CS1 / CS2）

### 方式一：Windows 轻量 Mod 管理器（推荐，单文件 EXE，支持检查更新与离线安装）

直接下载 **[SkylinesMapPlanner-Mod-Installer.exe](https://github.com/legeling/skylines-map-kit/releases/latest/download/SkylinesMapPlanner-Mod-Installer.exe)** 并双击运行：

- 自动识别本机 CS1 / CS2 目录及已安装的 Mod 真实版本号，启动后静默检查 GitHub Releases 最新版本，发现新版可一键在线拉取更新；
- 内置当前正式版 CS1 与 CS2 Mod，**断网也可离线安装**，基于 Windows 10 / 11 自带 `.NET Framework 4.8` 运行、免装运行库；
- 内置一键卸载（保留规划文件）、直达 Mod 目录、直达规划工作目录与官网入口；
- 命令行模式支持 `--check-update`、`--online`、`--cs1`、`--cs2`、`--all`、`--uninstall`。

### 方式二：一行命令自动安装（PowerShell / macOS / Linux）

```powershell
# Windows PowerShell（自动识别本机 CS1 / CS2 并安装；可用 $env:SMP_MOD_GAME="cs1"|"cs2"|"all" 指定）
irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.ps1 | iex
```

```sh
# macOS / Linux（安装 CS1 游戏内 Mod）
curl -fsSL https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.sh | sh
```

> 也可以直接从 [GitHub Releases](https://github.com/legeling/skylines-map-kit/releases/tag/v1.0.0) 下载 `SkylinesMapPlanner-CS1-Mod.zip` / `SkylinesMapPlanner-CS2-Mod.zip` 手动解压。

---

## 安装 `smp` CLI 与 Skills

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

### 方式二：安装两代 AI Agent Skills

```sh
npx skills add legeling/skylines-map-kit
```

### 方式三：通过 Node.js 22+ 与 pnpm 源码开发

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

# 推送轻量 .smp.json 到统一工作目录（供天际线规划器 Mod 一键加载）
smp send-to-game planned.json

# 渲染高清总规展板或静态底图用于复核与分享
smp render planned.json --mode showcase --sheet master --out masterplan.png
```

---

## 仓库目录结构

```text
skylines-map-kit/
├── mods/                     # 天际线规划器游戏内 Mod（Core / 120 项单测 / CS1 / CS2 / Windows EXE 安装器）
├── skills/                   # CS1 & CS2 独立 AI 规划技能包（npx skills add 入口）
├── scripts/                  # install-mods.{ps1,sh} 与 install.{ps1,sh} 一键安装脚本
├── src/
│   ├── core/                 # 真 1:1 尺度、.cok 解包、街坊生成、审计、描红与展板渲染引擎
│   ├── cli/                  # smp 命令行入口、游戏目录交互与免 Node 二进制打包脚本
│   ├── content/              # 官方地图索引与内置示范案例
│   ├── protocol/             # smp-bundle-v1.schema.json 标准交换契约
│   └── types/                # 规划与几何类型定义
├── tests/                    # Vitest 自动化测试（134 项测试）
├── README.md                 # 简体中文文档（默认）
└── README.en.md              # English documentation
```

游戏内 Mod 的详细编译、安装与上架步骤请查阅 [mods/README.md](mods/README.md)。

---

## 相关链接与开源协议

- **官方规划网站 & 图展广场**：[https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)
- **开源仓库**：[https://github.com/legeling/skylines-map-kit](https://github.com/legeling/skylines-map-kit)
- **问题反馈**：[GitHub Issues](https://github.com/legeling/skylines-map-kit/issues)
- **许可协议**：MIT + NO CLAUDE License (`MITNC-1.0` / `LicenseRef-MITNC-1.0`)，详见 [LICENSE](LICENSE)。
