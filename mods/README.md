# Skylines Map Kit — Companion Mods

本目录包含《城市：天际线》（CS1，Steam Workshop）与《都市：天际线 II》（CS2，Paradox Mods）两代原生伴侣 Mod 源码、共享核心库与单元测试。

## 三步闭环（统一工作目录 + 通用自举提示词 + 内置官网广场）

- **默认统一工作目录**：`文档/SkylinesMapPlanner/<cs1|cs2>/<mapId>/`（可在游戏 Mod 选项中自定义或一键恢复默认），导出的真实地图 `map.project.json` 与所有 `.smp.json` 规划方案都放在同一个目录里维护。

1. **游戏内一键导出地图并复制通用 AI 提示词**：点击「导出地图并复制 AI 提示词」，以确定性文件名 `map.project.json` 导出 16 位真实地形高度图、水域掩膜和既有道路/铁路（地形与路网无变化时自动去重复用），并自动复制**完整三步自举提示词**（与网页端同构，第 1 步先自检并自动安装 Skill 与免 Node `smp` 二进制 CLI，第 2 步指向导出的地图与统一目录，第 3 步规划、校验并交付到同一目录）。
2. **智能搜索官网在线广场或本地规划**：内置官网地址（`https://skylines.lingxiaotian.com`），免手输网址，自动按当前地图名搜索在线规划并一键下载贴地显示；也提供一键「打开官网」直达网页端。
3. **随时一键开关图层**：CS1 默认入口在屏幕右下角（左键开面板、右键秒隐藏/显示、可拖动）；两代均提供「规划图总开关」、4 组场景快切（`全部显示 / 只看高速 / 道路+分区 / 只看公交`）、6 个图层开关、透明度与快捷键。

## 目录结构

- `mods/SkylinesMapPlanner.Core/` — 两代共享纯 C# 7.3 核心库（零第三方 NuGet 依赖，兼容 `net35` 与 `net472`）：JSON 解析、16 位灰度 PNG 编码（纯 C# RFC 1951 无压缩 zlib 块，免疫老 Mono `DeflateStream` 缺库）、标准 `project.json` 测绘导出、真 1:1 坐标与路幅几何、5 层叠图与对齐参考格、本机规划与导出目录管理。
- `mods/SkylinesMapPlanner.Core.Tests/` — xUnit 单元测试（69 项测试覆盖 16 位 PNG、水域掩膜、测绘导出、坐标路幅、存储安全与预设切换）。
- `mods/cs1-companion/` — CS1 伴侣 Mod（左上角常驻可拖动「规划图」按钮 + 纯原生 Colossal UI 面板 + 实机地图导出器 + 完整选项页，通过 Steam Workshop AppID `255710` 分发）。
- `mods/cs2-companion/` — CS2 伴侣 Mod（原生 `ModSetting` 选项页 + 实机地图导出器 + 贴地矢量渲染 + 7 组游戏内快捷键，通过 Paradox Mods 分发）。

## 游戏内操作

- **CS1**：
  - 进地图后屏幕右下角常驻「**规划图**」入口按钮（左键开面板，右键秒隐/秒显地面线条，拖拽移动位置）。
  - 鼠标指到地图任意线路/立交/分区时底部自动弹出实时中文识别提示条，面板内可一键展开「图例」卡片；支持「只看本图 / 显示全部地图」筛选。
  - 快捷键：`Ctrl+Shift+M` 开关面板、`Ctrl+Shift+H` 一键显隐、`Ctrl+Shift+0` 切全层、`Ctrl+Shift+1~5` 切换 5 个图层、`Ctrl+Shift+G` 切换对齐参考格。
- **CS2**：
  - 按 `Esc → 选项 → 城市规划图` 导出地图并复制通用 AI 提示词、按当前地图筛选或搜索官网在线规划、一键切换高程层与图层预设。
  - 游戏画面里直接按 `Ctrl+Shift+M` 一键显隐、`Ctrl+Shift+L` 循环切高程层（全层/地面/高架/地下）、`Ctrl+Shift+1~5` 切换 5 个图层、`Ctrl+Shift+G` 切换对齐参考格（均可在选项中改键）。

## 本地编译与测试

```bash
# 运行核心单元测试
dotnet test mods/SkylinesMapPlanner.Core.Tests -c Release
```

```powershell
# 编译并安装 CS1 伴侣 Mod（Windows）
.\mods\cs1-companion\build-cs1.ps1

# 编译并安装 CS2 伴侣 Mod（Windows，支持 CSII_TOOLPATH 或自动定位本地 CS2_DIR）
.\mods\cs2-companion\build-cs2.ps1
```
