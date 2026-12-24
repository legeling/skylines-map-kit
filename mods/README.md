# 天际线规划器（Skylines Map Planner）— 游戏内 Mod

**简体中文** | [English](README.en.md)

本目录包含《城市：天际线》（CS1，Steam Workshop）与《都市：天际线 II》（CS2，Paradox Mods）两代原生游戏内 Mod 源码、共享核心库、单元测试与 Windows 图形一键安装器。

## 三步闭环（统一工作目录 + 通用自举提示词 + 内置官网广场）

- **默认统一工作目录**：`文档\SkylinesMapPlanner\<cs1|cs2>\<mapId>\`（可在游戏 Mod 选项中自定义或一键恢复默认），导出的真实地图 `map.project.json` 与所有 `.smp.json` 规划方案统一放在同一地图目录中管理。

1. **游戏内一键导出地图并复制通用 AI 提示词**：点击「导出地图并复制 AI 提示词」，以确定性文件名 `map.project.json` 导出 16 位真实地形高度图、水域掩膜与既有道路/铁路（地形与路网无变化时自动去重复用），并自动复制**完整三步自举提示词**（与官网工作台同构，自动引导 AI 助手检查安装 Skill 与免 Node `smp` 二进制 CLI）。
2. **按当前地图智能筛选与官网广场直连**：内置官网地址（`https://skylines.lingxiaotian.com`），免手输网址，自动按当前地图匹配本地规划与线上方案并一键下载；支持「只看当前地图 / 显示全部地图」切换，并提供「打开官网」直达按钮。
3. **分层清晰渲染与快捷控制**：高架桥（双侧白护栏 + 桥墩刻度）、地面实带与地下隧道（虚线 + 洞口端杠）严格按「地下 → 地面 → 高架」层级叠加；分区采用细边 + 45° 内斜线增强可读性；支持 4 档高程过滤（全层 / 地下 / 地面 / 高架）与 4 组场景快切。

## 安装方式

- **官方订阅（推荐，自动更新）**：
  - **CS1**：直接在 [Steam 创意工坊（ID 3861079348）](https://steamcommunity.com/sharedfiles/filedetails/?id=3861079348) 订阅启用。
  - **CS2**：直接在 [Paradox Mods（ID 173664）](https://mods.paradoxplaza.com/mods/173664/Windows) 订阅启用。
- **Windows 轻量 Mod 管理器（单文件 EXE，适合离线或本地测试）**：下载 [SkylinesMapPlanner-Mod-Installer.exe](https://github.com/legeling/skylines-map-kit/releases/latest/download/SkylinesMapPlanner-Mod-Installer.exe)，自动识别本机 CS1/CS2 版本与 Steam 创意工坊订阅状态（防止双份重复安装），支持检查 GitHub 最新版本、一键在线更新、离线兜底安装与卸载（源码位于 `mods/installer/`）。
- **Windows PowerShell 一行安装**：
  ```powershell
  irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.ps1 | iex
  ```
- **macOS / Linux 一行安装（CS1）**：
  ```sh
  curl -fsSL https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.sh | sh
  ```

> **版本号管理与防冲突**：所有 C# 工程与安装包统一继承 `mods/Directory.Build.props` 中的 `<Version>` 单一真源，已发布版本号不再原地覆盖，后续迭代按 `v1.0.1`、`v1.1.0` 递进；游戏内 Mod 与安装器均内置双渠道重复加载保护。

## 目录结构

- `mods/Directory.Build.props` — 统一版本号真源（Core、CS1、CS2、Installer 全部自动继承）。
- `mods/installer/` — Windows 轻量 Mod 管理器（`net472` WinForms + CLI，支持 Steam 创意工坊防重复检测、GitHub Releases 检查更新与在线拉取更新、内嵌 CS1/CS2 离线兜底 DLL、已装版本识别与安全卸载）。
- `mods/SkylinesMapPlanner.Core/` — 两代共享纯 C# 7.3 核心库（零第三方 NuGet 依赖，兼容 `net35` 与 `net472`）：JSON 解析、16 位灰度 PNG 编码、标准 `project.json` 测绘导出、真 1:1 坐标与分层几何、32×32 零 GC 空间索引与视口 LOD、悬停元素识别器、在线广场客户端与本地存储管理。
- `mods/SkylinesMapPlanner.Core.Tests/` — xUnit 单元测试（145 项测试覆盖 16 位 PNG、水域掩膜、测绘导出、双语本地化、空间索引与零 GC 渲染性能、高程分层、悬停识别、地图匹配与存储安全）。
- `mods/cs1-companion/` — CS1 游戏内 Mod（右下角常驻可拖动「规划图」按钮 + 纯原生 Colossal UI 面板 + 悬停元素提示条与图例卡 + 实机地图导出器 + 完整选项页，通过 Steam Workshop AppID `255710` 与 GitHub Release 分发）。
- `mods/cs2-companion/` — CS2 游戏内 Mod（原生 `ModSetting` 选项页 + 实机地图导出器 + 贴地分层矢量渲染 + 快捷键绑定，通过 Paradox Mods 与 GitHub Release 分发）。

## 游戏内操作

- **CS1**：
  - 进地图后屏幕右下角常驻「**规划图**」入口按钮（左键开面板，右键秒隐/秒显地面线条，拖拽移动位置）。
  - 鼠标指向任意线路、立交或分区时底部弹出实时中文识别提示条，面板内可展开「图例」卡片；默认只显示匹配当前地图的规划方案（可随时切换查看全部地图）。
  - 快捷键：`Ctrl+Shift+M` 开关面板、`Ctrl+Shift+H` 一键显隐、`Ctrl+Shift+0` 循环切换高程层（全层/地下/地面/高架）、`Ctrl+Shift+1~5` 切换 5 个图层、`Ctrl+Shift+G` 切换对齐参考格。
- **CS2**：
  - 进地图后屏幕**左上角常驻罗盘按钮**（左键开关游戏内浮控面板，右键一键显隐地面线条）：直接在浮窗内导出地图并复制 AI 提示词、按当前地图筛选本机/在线规划、一键切换预设、高程层、图层与透明度，以及展开图例。
  - 按 `Esc → 选项 → 天际线规划器` 可自定义工作目录与修改快捷键（游戏内默认支持 `Ctrl+Shift+M` 一键显隐、`Ctrl+Shift+L` 循环切高程层、`Ctrl+Shift+1~5` 切换 5 个图层、`Ctrl+Shift+G` 切换对齐参考格）。

## 本地编译与测试

```bash
# 运行 145 项核心单元测试
dotnet test mods/SkylinesMapPlanner.Core.Tests -c Release
```

```powershell
# 编译并安装 CS1 游戏内 Mod（Windows）
.\mods\cs1-companion\build-cs1.ps1

# 编译并安装 CS2 游戏内 Mod（Windows，支持 CSII_TOOLPATH 或自动定位本地 CS2_DIR）
.\mods\cs2-companion\build-cs2.ps1
```
