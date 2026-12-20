# Skylines Map Kit

《都市：天际线 II》（Cities: Skylines II）与《城市：天际线》（Cities: Skylines）开源城市规划核心工具包，提供真 1:1 游戏物理尺度规划引擎、本地 CLI（`smp`）、两代独立 AI Agent 规划 Skills、开放数据交换协议（`smp-bundle`）与游戏伴侣 Mod 规范。

## 目录结构

- `src/core/` — 真 1:1 物理尺度换算、`.cok` 地图/存档解包、原版高速中心线提取、分区与满铺街坊生成、总规审计、4096 纯净施工描红与对位校准图渲染、展示海报合成与 `smp-bundle` 协议。
- `src/types/` — 规划数据结构与几何类型定义。
- `src/content/` — 官方地图参考索引、底图样式与内置示范方案。
- `tools/` & `bin/smp.mjs` — `smp` 命令行工具与本地工作台实时桥接。
- `skills/` — 两代独立 Agent 规划技能：
  - `skills/cs2-map-planner/` — CS2（14.336 km / 529 格）
  - `skills/cs1-map-planner/` — CS1（17.28 km / 9、25、81 格）
- `protocol/` — `smp-bundle` JSON Schema（`smp-bundle-v1.schema.json`）。
- `mods/` — 原生游戏伴侣 Mod 规范与源码目录（CS2 Paradox Mods / CS1 Steam Workshop）。

## 安装 `smp` CLI

### 方式一：免 Node.js 独立二进制（推荐，零环境依赖）

从 [GitHub Releases](https://github.com/legeling/skylines-map-kit/releases) 自动下载当前平台的独立可执行文件（含预编译 Skia 绘图库，无需安装 Node.js）：

```sh
# macOS (Apple Silicon) / Linux (x64)
curl -fsSL https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install.sh | sh
```

```powershell
# Windows (x64 PowerShell)
irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install.ps1 | iex
```

### 方式二：通过 Node.js 22+ 全局安装或源码运行

```sh
pnpm add -g github:legeling/skylines-map-kit
# 或本地开发：
pnpm install
pnpm check
```

## 常用 CLI 命令

```sh
# 发现本机游戏地图与存档
pnpm smp discover

# 解包 CS2 .cok 地图并提取原版高速与铁路基准
pnpm smp import-cok "/path/to/Map.cok" --out base.json
pnpm smp extract-native-roads base.json --out native-base.json

# 地形勘测、分区生长、真实街坊生成与总规审计
pnpm smp analyze-map native-base.json --out analysis.json
pnpm smp generate-districts skeleton.json --seeds seeds.json --out zoned.json
pnpm smp generate-streets zoned.json --out planned.json
pnpm smp audit-plan planned.json --mode masterplan --out audit.json

# 导出 4096 施工描红图、对位校准图并推送到伴侣 Mod 收件箱
pnpm smp render planned.json --mode cs2 --size 4096 --out cs2-overlay.png
pnpm smp render planned.json --mode calibration --size 4096 --out cs2-calibration.png
pnpm smp send-to-game planned.json
```

## 开源协议

MIT License，详见 [LICENSE](LICENSE)。
