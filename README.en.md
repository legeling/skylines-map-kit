<p align="center">
  <a href="https://skylines.lingxiaotian.com">
    <img src=".github/assets/banner.jpg" alt="Skylines Map Kit — True 1:1 City Planning Engine, AI Skills & Companion Mods" width="100%" />
  </a>
</p>

<h1 align="center">Skylines Map Kit</h1>

<p align="center">
  <a href="README.md">简体中文</a>
  &nbsp;|&nbsp;
  <strong>English</strong>
</p>

<p align="center">
  <strong>True 1:1 Open-Source City Planning Toolkit for Cities: Skylines (CS1) & Cities: Skylines II (CS2)</strong><br />
  In-Game Real Map Export · AI Masterplanning & Auditing · Native In-Game Overlay Mods · Web 3D Massing Studio
</p>

<p align="center">
  <a href="https://skylines.lingxiaotian.com">🌐 Web Studio & Showcase</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/legeling/skylines-map-kit/releases/latest/download/SkylinesMapPlanner-Mod-Installer.exe">⚡ Mod Installer (Windows EXE)</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/legeling/skylines-map-kit/releases/tag/v1.0.0">📦 Release v1.0.0</a>
  &nbsp;·&nbsp;
  <a href="mods/README.en.md">🧩 Companion Mods</a>
  &nbsp;·&nbsp;
  <a href="LICENSE">📄 MIT License</a>
</p>

---

## Overview

**Skylines Map Kit** provides an end-to-end, true 1:1 city planning workflow for **Cities: Skylines (CS1)** and **Cities: Skylines II (CS2)** — connecting **in-game terrain & road export → AI / web masterplanning → native terrain-conforming in-game construction guides**:

| Module | Path | Responsibility |
| --- | --- | --- |
| **True 1:1 Engine & `smp` CLI** | `src/core/`, `src/cli/` | `.cok` unpacking, native highway/rail extraction, realistic street-grid generation, slope/waterway/clearance/footprint auditing, 4096 overlay & poster rendering, and zero-Node standalone binaries |
| **Dedicated CS1 / CS2 AI Skills** | `skills/cs1-map-planner/`<br />`skills/cs2-map-planner/` | Game-specific planning skills tailored to CS1 and CS2 mechanics (pollution, wind, mixed-use zoning, shipping/fishing lanes, DLC districts) |
| **Native CS1 / CS2 Companion Mods** | `mods/` | One-click in-game map export + universal AI prompt copy, built-in online showcase search matched to the active map, elevation-aware rendering (elevated / ground / tunnel), and hover inspection |
| **Open Exchange Protocol** | `src/protocol/` | `smp-bundle-v1.schema.json` interoperable plan and overlay contract |

> **Web Studio & Community Showcase**: Visit **[https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)** to explore 3D white-box previews, 2D blueprints, masterplan sheets, and in-game overlay previews directly in your browser.

---

## 3-Step Player Workflow

All exported maps and city plans are stored in one unified workspace under your user Documents folder (customizable and cleanable inside Mod Options):

- **Windows**: `%USERPROFILE%\Documents\SkylinesMapPlanner\<cs1|cs2>\<mapId>\`
- **macOS / Linux**: `~/Documents/SkylinesMapPlanner/<cs1|cs2>/<mapId>/`

1. **Export your active map in-game (or search online plans)**
   - Install the companion mod for your game from [GitHub Releases](https://github.com/legeling/skylines-map-kit/releases/tag/v1.0.0) (or Steam Workshop / Paradox Mods).
   - Click **Export Map & Copy AI Prompt** (automatic content deduplication prevents duplicate files when terrain/roads haven't changed), or click **Search Online Plans** to match and download public builds from [skylines.lingxiaotian.com](https://skylines.lingxiaotian.com).
2. **Paste into any local AI agent, or open in the Web Studio**
   - Paste the copied universal prompt into your local AI coding assistant (Claude Code, Codex, Cursor, Antigravity, etc.). Even on a fresh machine, the prompt guides the agent to verify/install the Skill and zero-Node `smp` CLI, plan against your real `map.project.json`, run audits, and save the `.smp.json` plan back into the same map folder.
   - Or drop `map.project.json` into **[https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)** to inspect 3D massing and refine layouts visually.
3. **Trace and build directly in-game**
   - Return to the game, refresh the list, and select your plan. Elevated viaducts (guardrails + pier ticks), ground roads, tunnels (dashed lines + portals), hatched zones, fixed asset footprints, and buildable grids conform to your live terrain at exact 1:1 scale.
   - Filter plans to the active map by default, inspect hovered elements in real time, and toggle elevation layers or visibility via hotkeys.

---

## True 1:1 Game Scale Reference

All geometry, road widths, interchange radii, fixed asset footprints, and in-game overlays share a single physical source of truth (`src/core/scale.ts`):

| Metric | Cities: Skylines (CS1) | Cities: Skylines II (CS2) |
| --- | --- | --- |
| Playable area | `17,280 m × 17,280 m` (`17.28 km`) | `14,336 m × 14,336 m` (`14.336 km`) |
| Map tiles | `9 × 9 = 81` tiles (`1,920 m` each) | `23 × 23 = 529` tiles (`623.30 m` each) |
| Zoning grid & max depth | `1u = 8 m`, max `4u = 32 m` per side | `1u = 8 m`, max `6u = 48 m` per side |
| Physical road widths | 2 / 4 / 6-lane `16 / 24 / 32 m`; 1–4L 1-way highway `8 / 12 / 16 / 20 m`; 6L 2-way highway `36 m` | Same |
| Companion Mod distribution | Steam Workshop (AppID `255710`) / GitHub Release | Paradox Mods / GitHub Release |

---

## One-Click Companion Mod Installation (CS1 & CS2)

Install both companion mods right away without waiting for Steam Workshop or Paradox Mods approval:

### Option 1: Windows GUI Installer (Recommended, 227 KB Offline EXE)

Download **[SkylinesMapPlanner-Mod-Installer.exe](https://github.com/legeling/skylines-map-kit/releases/latest/download/SkylinesMapPlanner-Mod-Installer.exe)** and double-click to run:

- Embeds both precompiled CS1 & CS2 companion DLLs (**100% offline**, zero extra runtime on Windows 10/11);
- Auto-detects installed CS1 / CS2 user directories, supports one-click install/update/uninstall, plus silent CLI flags (`--cs1`, `--cs2`, `--all`, `--uninstall`).

### Option 2: One-Line Shell Install

```powershell
# Windows PowerShell (auto-detects CS1/CS2; override via $env:SMP_MOD_GAME="cs1"|"cs2"|"all")
irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.ps1 | iex
```

```sh
# macOS / Linux (installs CS1 companion mod)
curl -fsSL https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.sh | sh
```

> Manual ZIP archives (`SkylinesMapPlanner-CS1-Mod.zip` / `SkylinesMapPlanner-CS2-Mod.zip`) are also available on [GitHub Releases](https://github.com/legeling/skylines-map-kit/releases/tag/v1.0.0).

---

## Installing `smp` CLI & Skills

### Option 1: Standalone Zero-Node Binary (Recommended)

Downloads the prebuilt executable (with bundled Skia renderer, no Node.js required) from [GitHub Releases](https://github.com/legeling/skylines-map-kit/releases):

```powershell
# Windows (x64 PowerShell)
irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install.ps1 | iex
```

```sh
# macOS (Apple Silicon) / Linux (x64)
curl -fsSL https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install.sh | sh
```

### Option 2: Install CS1 & CS2 AI Agent Skills

```sh
npx skills add legeling/skylines-map-kit
```

### Option 3: Local Development (Node.js 22+ & pnpm)

```sh
git clone https://github.com/legeling/skylines-map-kit.git
cd skylines-map-kit
pnpm install
pnpm check
```

---

## Common `smp` CLI Commands

```sh
# Discover local Cities: Skylines maps & saves
smp discover

# Unpack a CS2 .cok map and lock native highways & rail
smp import-cok "/path/to/Map.cok" --out map.project.json
smp extract-native-roads map.project.json --out native-base.json

# Analyze terrain, grow districts, generate street grids, and audit masterplan
smp analyze-map native-base.json --out analysis.json
smp generate-districts skeleton.json --seeds seeds.json --out zoned.json
smp generate-streets zoned.json --out planned.json
smp audit-plan planned.json --mode masterplan --out audit.json

# Push lightweight .smp.json into the unified Companion Mod workspace
smp send-to-game planned.json

# Optional: render 4096 construction overlay & calibration PNGs for third-party overlay mods
smp render planned.json --mode cs2 --size 4096 --out cs2-overlay.png
smp render planned.json --mode calibration --size 4096 --out cs2-calibration.png
```

---

## Repository Structure

```text
skylines-map-kit/
├── mods/                     # Native CS1 & CS2 Companion Mods (Core / 120 tests / CS1 / CS2 / Windows EXE installer)
├── skills/                   # Dedicated CS1 & CS2 AI Agent Skills (`npx skills add`)
├── scripts/                  # One-line install scripts (install-mods.{ps1,sh} & install.{ps1,sh})
├── src/
│   ├── core/                 # 1:1 scale engine, .cok parser, street generator, auditor & renderers
│   ├── cli/                  # `smp` CLI entrypoint, game I/O, and standalone binary bundler
│   ├── content/              # Official map references & built-in sample plans
│   ├── protocol/             # `smp-bundle-v1.schema.json` interchange schema
│   └── types/                # Shared planning & geometry TypeScript types
├── tests/                    # Vitest test suite (134 tests)
├── README.md                 # Chinese documentation (default)
└── README.en.md              # English documentation
```

For building, installing, and publishing the CS1 & CS2 Companion Mods, see [mods/README.en.md](mods/README.en.md).

---

## Links & License

- **Web Studio & Showcase**: [https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)
- **Repository**: [https://github.com/legeling/skylines-map-kit](https://github.com/legeling/skylines-map-kit)
- **Issues & Feedback**: [GitHub Issues](https://github.com/legeling/skylines-map-kit/issues)
- **License**: MIT License — see [LICENSE](LICENSE).
