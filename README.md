<p align="center">
  <a href="https://skylines.lingxiaotian.com">
    <img src=".github/assets/banner.jpg" alt="Skylines Map Kit — 《城市：天际线》1 & 2 真 1:1 城市规划工具包" width="100%" />
  </a>
</p>

<h1 align="center">Skylines Map Kit</h1>

<p align="center">
  <strong>简体中文</strong>
  &nbsp;|&nbsp;
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <strong>《城市：天际线》（CS1）与《都市：天际线 II》（CS2）真 1:1 开源城市规划工具包</strong><br />
  游戏内导出真实地图 · AI 自动规划与审计 · 伴侣 Mod 贴地施工描红 · 网页 3D 白模与总规展板
</p>

<p align="center">
  <a href="https://skylines.lingxiaotian.com">🌐 官网与图展广场</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/legeling/skylines-map-kit/releases/latest/download/SkylinesMapPlanner-Mod-Installer.exe">⚡ 下载 Mod 一键安装器（Windows EXE）</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/legeling/skylines-map-kit/releases/tag/v1.0.0">📦 Release v1.0.0</a>
  &nbsp;·&nbsp;
  <a href="mods/README.md">🧩 伴侣 Mod 文档</a>
  &nbsp;·&nbsp;
  <a href="LICENSE">📄 MIT License</a>
</p>

---

## 这是什么？

**Skylines Map Kit** 是一套面向天际线一代（CS1）与二代（CS2）的开源城市规划基础设施，打通了**「游戏内导出真图 → AI / 网页做真 1:1 总体规划 → 回到游戏贴地描红施工」**的完整闭环：

| 模块 | 路径 | 作用 |
| --- | --- | --- |
| **真 1:1 引擎与 CLI (`smp`)** | `src/core/`、`src/cli/` | 按游戏真实米制与地格尺度解包 `.cok`、提取原版高速/铁路、生成真实街坊路网、审计坡度/水运/航道/设施占地、渲染 4096 施工描红图与总规展板，并提供免 Node.js 独立二进制 |
| **两代独立 AI Skills** | `skills/cs1-map-planner/`<br />`skills/cs2-map-planner/` | 分别针对 CS1 与 CS2 的机制差异（污染、风向、商住混合、渔业航道、DLC 园区）定制的专业规划技能包 |
| **CS1 / CS2 原生伴侣 Mod** | `mods/` | 游戏内一键导出当前地图并复制通用 AI 提示词、内置官网在线广场按当前地图匹配下载、高架/地面/地下分层清晰贴地渲染与悬停识别 |
| **开放交换协议** | `src/protocol/` | `smp-bundle-v1.schema.json` 标准规划与叠图交换契约 |

> **在线规划工作台 & 社区图展广场**：访问 **[https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)**，无需配置即可在浏览器里预览 3D 白模、2D 蓝图、总规展板与「导入游戏效果预览」，也可直接浏览或发布城市规划方案。

---

## 玩家三步上手闭环

默认所有导出地图与规划方案统一保存在当前系统用户的「文档」目录下（可在 Mod 选项中自定义或一键清理）：

- **Windows**：`%USERPROFILE%\Documents\SkylinesMapPlanner\<cs1|cs2>\<mapId>\`
- **macOS / Linux**：`~/Documents/SkylinesMapPlanner/<cs1|cs2>/<mapId>/`

1. **在游戏里导出当前地图（或直接搜在线规划）**
   - 从 [GitHub Releases](https://github.com/legeling/skylines-map-kit/releases/tag/v1.0.0)（或 Steam 创意工坊 / Paradox Mods）安装对应代际的伴侣 Mod；
   - 进图后点击 **「导出地图并复制 AI 提示词」**（同地图无地形/路网变化自动去重，不生成冗余副本），或直接点击 **「搜当前地图在线规划」**，从官网 [skylines.lingxiaotian.com](https://skylines.lingxiaotian.com) 自动匹配并一键下载当前地图的公开方案。
2. **粘贴给本地 AI 助手规划，或拖进官网工作台**
   - 将剪贴板里的通用提示词发给任意本地 AI 助手（Claude Code、Codex、Cursor、Antigravity 等）——即使本机还没装过 Skill 或 CLI，提示词也会引导助手自动检查并装齐工具，基于实测地形 `map.project.json` 完成真 1:1 规划、自动校验并把 `.smp.json` 存回同一个地图目录；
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
| 伴侣 Mod 分发渠道 | Steam 创意工坊（AppID `255710`） / GitHub Release | Paradox Mods / GitHub Release |

---

## 一键安装伴侣 Mod（创意工坊上架前直接装好 CS1 / CS2）

### 方式一：Windows 图形一键安装器（推荐，227 KB 离线直装）

直接下载 **[SkylinesMapPlanner-Mod-Installer.exe](https://github.com/legeling/skylines-map-kit/releases/latest/download/SkylinesMapPlanner-Mod-Installer.exe)** 并双击运行：

- 内置已编译好的 CS1 与 CS2 伴侣 Mod，**全程离线、免装运行库**（Windows 10 / 11 自带 `.NET Framework 4.8` 直接运行）；
- 自动检测本机已安装的一代与二代目录，勾选后点击「一键安装 / 更新选中 Mod」即可完成，也支持一键卸载与打开官网；
- 命令行玩家还支持静默参数：`--cs1`、`--cs2`、`--all`、`--uninstall`。

### 方式二：一行命令自动安装（PowerShell / macOS / Linux）

```powershell
# Windows PowerShell（自动识别本机 CS1 / CS2 并安装；可用 $env:SMP_MOD_GAME="cs1"|"cs2"|"all" 指定）
irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.ps1 | iex
```

```sh
# macOS / Linux（安装 CS1 伴侣 Mod）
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
├── mods/                     # CS1 & CS2 原生伴侣 Mod（Core / 120 项单测 / CS1 / CS2 / Windows EXE 安装器）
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

伴侣 Mod 的详细编译、安装与上架步骤请查阅 [mods/README.md](mods/README.md)。

---

## 相关链接与开源协议

- **官方规划网站 & 图展广场**：[https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)
- **开源仓库**：[https://github.com/legeling/skylines-map-kit](https://github.com/legeling/skylines-map-kit)
- **问题反馈**：[GitHub Issues](https://github.com/legeling/skylines-map-kit/issues)
- **开源协议**：MIT License，详见 [LICENSE](LICENSE)。
