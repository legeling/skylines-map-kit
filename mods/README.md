# Skylines Map Kit — Companion Mods

本目录用于存放《都市：天际线 II》（Paradox Mods）与《城市：天际线》（Steam Workshop）原生伴侣 Mod 源码。

## 设计目标

伴侣 Mod 定位为游戏内轻量化「规划方案管理器」，直接读取 `*.smp.json` 轻量矢量方案并在地形上实时渲染可分层开关的真 1:1 施工线网（道路中心线与真实路幅、分区边线、固定设施外框、轨交线路与标注），无需手动管理数百 MB 的 4096 贴图。

## 三种导入方式

1. **在线分享码一键拉取**：输入网页端或图展广场生成的 10 位分享码，通过 HTTPS 直接拉取轻量 `plan.json` 并落盘缓存。
2. **本地 Agent 收件箱自动发现**：CLI（`smp send-to-game`）将 `*.smp.json` 写入游戏用户目录 `ModsData/SkylinesMapPlanner/inbox/<mapId>/`，游戏内打开面板即可自动识别并一键切换。
3. **离线下载目录一键扫描**：网页端下载 `*.smp.json` 后，游戏内点击「从下载目录导入」，仅扫描 `*.smp.json` 并导入到对应地图。

## 计划目录结构

- `mods/cs2-companion/` — CS2 原生伴侣 Mod（C# / Burst / `OverlayRenderSystem`，通过 Paradox Mods 分发）
- `mods/cs1-companion/` — CS1 原生伴侣 Mod（C# / `RenderManager`，通过 Steam Workshop AppID `255710` 分发）

## 兼容第三方叠图 Mod

在伴侣 Mod 之外，CLI 与网页端同时导出标准 4096 纯净施工描红图与对位校准图，可直接配合社区叠图工具使用：

- **CS2**：Image Overlay（`Ctrl+O`）
- **CS1**：Image Overlay Renewal（`Ctrl+I`）
