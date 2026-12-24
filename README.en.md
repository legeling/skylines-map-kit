<p align="center">
  <a href="https://skylines.lingxiaotian.com">
    <img src=".github/assets/banner.jpg" alt="Skylines Map Planner — True 1:1 City Planning Toolkit for CS1 & CS2" width="100%" />
  </a>
</p>

<h1 align="center">Skylines Map Planner</h1>

<p align="center">
  <a href="README.md">简体中文</a>
  &nbsp;|&nbsp;
  <strong>English</strong>
</p>

<p align="center">
  <strong>True 1:1 Open-Source City Planning Toolkit for Cities: Skylines (CS1) & Cities: Skylines II (CS2)</strong><br />
  In-Game Real Map Export · AI Masterplanning & Auditing · Native In-Game Overlay Mod · Web 3D Massing Studio
</p>

<p align="center">
  <a href="https://skylines.lingxiaotian.com">Web Studio & Showcase</a>
  &nbsp;·&nbsp;
  <a href="https://steamcommunity.com/sharedfiles/filedetails/?id=3861079348">CS1 Steam Workshop</a>
  &nbsp;·&nbsp;
  <a href="https://mods.paradoxplaza.com/mods/173664/Windows">CS2 Paradox Mods</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/legeling/skylines-map-kit/releases/tag/v1.0.4">Release v1.0.4</a>
  &nbsp;·&nbsp;
  <a href="mods/README.en.md">In-Game Mod Docs</a>
  &nbsp;·&nbsp;
  <a href="LICENSE">MITNC-1.0 License</a>
</p>

---

## Overview

This repository (`skylines-map-kit`) is the open-source toolkit behind **Skylines Map Planner** for **Cities: Skylines (CS1)** and **Cities: Skylines II (CS2)**. It connects **in-game terrain & road export → AI / web masterplanning → native terrain-conforming in-game construction guides** with zero external third-party mods required:

| Module | Path | Responsibility |
| --- | --- | --- |
| **True 1:1 Engine & `smp` CLI** | `src/core/`, `src/cli/` | `.cok` unpacking, native highway/rail extraction, realistic street-grid generation, slope/waterway/clearance/footprint auditing, high-res masterplan rendering, and zero-Node standalone binaries |
| **Dedicated CS1 / CS2 AI Skills** | `skills/cs1-map-planner/`<br />`skills/cs2-map-planner/` | Game-specific planning skills tailored to CS1 and CS2 mechanics (pollution, wind, mixed-use zoning, shipping/fishing lanes, DLC districts) |
| **Skylines Map Planner Mod** | `mods/` | Native CS1 & CS2 in-game mod with one-click map export + universal AI prompt copy, built-in online showcase search matched to the active map, elevation-aware rendering (elevated / ground / tunnel), and hover inspection |
| **Open Exchange Protocol** | `src/protocol/` | `smp-bundle-v1.schema.json` interoperable plan and overlay contract |

> **Web Studio & Community Showcase**: Visit **[https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)** to explore 3D white-box previews, 2D blueprints, and masterplan sheets directly in your browser.

---

## 3-Step Player Workflow

All exported maps and city plans are stored in one unified workspace under your user Documents folder (customizable and cleanable inside Mod Options):

- **Windows**: `%USERPROFILE%\Documents\SkylinesMapPlanner\<cs1|cs2>\<mapId>\`
- **macOS / Linux**: `~/Documents/SkylinesMapPlanner/<cs1|cs2>/<mapId>/`

1. **Export your active map in-game (or search online plans)**
   - Install **Skylines Map Planner Mod** directly from Steam Workshop (CS1) or Paradox Mods (CS2), or use the Windows Mod Manager / shell scripts below for offline installs.
   - Click the **bottom-right Planner button (CS1)** or **top-left compass button (CS2)** to open the in-game floating panel, then click **Export Map & Copy AI Prompt** (automatic content deduplication prevents duplicate files when terrain/roads haven't changed), or click **Search Online Plans** to match and download public builds from [skylines.lingxiaotian.com](https://skylines.lingxiaotian.com).
2. **Paste into any local AI agent, or open in the Web Studio**
   - Paste the copied universal prompt into your local AI coding assistant (Codex, Cursor, Antigravity, etc.). Even on a fresh machine, the prompt guides the agent to verify/install the Skill and zero-Node `smp` CLI, plan against your real `map.project.json`, run audits, and save the `.smp.json` plan back into the same map folder.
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
| In-Game Mod distribution | [Steam Workshop](https://steamcommunity.com/sharedfiles/filedetails/?id=3861079348) / GitHub Release | [Paradox Mods](https://mods.paradoxplaza.com/mods/173664/Windows) / GitHub Release |

---

## Installing Skylines Map Planner Mod (CS1 & CS2)

### Option 1: Official Workshop Subscription (Recommended, Auto-Updated)

- **Cities: Skylines (CS1)**: Subscribe directly on **[Steam Workshop (ID 3861079348)](https://steamcommunity.com/sharedfiles/filedetails/?id=3861079348)**, enable it in **Content Manager → Mods**, and Steam will keep it up to date automatically.
- **Cities: Skylines II (CS2)**: Subscribe directly on **[Paradox Mods (ID 173664)](https://mods.paradoxplaza.com/mods/173664/Windows)** (or search `Skylines Map Planner` in-game) for automatic updates.

> **Avoid Dual-Channel Conflicts**: Keep only one installation channel per game. If you subscribe on Steam Workshop or Paradox Mods, do not keep a duplicate local folder copy; both our Mod Manager and the in-game mods include automatic duplicate detection and load guards.

### Option 2: Windows Lightweight Mod Manager (For Offline, Non-Workshop, or Local Testing)

Download **[SkylinesMapPlanner-Mod-Installer.exe](https://github.com/legeling/skylines-map-kit/releases/latest/download/SkylinesMapPlanner-Mod-Installer.exe)** and double-click to run:

- Auto-detects installed CS1 / CS2 folders, reads real installed DLL versions, and detects **existing CS1 Steam Workshop subscriptions** to avoid installing a conflicting duplicate local copy;
- Checks GitHub Releases for newer versions automatically, downloads online updates in one click, and embeds precompiled CS1 & CS2 DLLs for offline fallback with zero extra runtime required on Windows 10/11;
- Includes one-click uninstall (preserving your map plans), direct Mod/workspace folder shortcuts, and CLI flags (`--check-update`, `--online`, `--cs1`, `--cs2`, `--all`, `--uninstall`).

### Option 3: One-Line Shell Install or Manual ZIP (Developers / macOS / Linux)

```powershell
# Windows PowerShell (auto-detects CS1/CS2 and skips CS1 local copy if Steam Workshop is subscribed)
irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.ps1 | iex
```

```sh
# macOS / Linux (installs CS1 in-game mod)
curl -fsSL https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.sh | sh
```

> Manual ZIP archives (`SkylinesMapPlanner-CS1-Mod.zip` / `SkylinesMapPlanner-CS2-Mod.zip`) are also available on [GitHub Releases](https://github.com/legeling/skylines-map-kit/releases/latest).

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

# Push lightweight .smp.json into the unified Skylines Map Planner workspace
smp send-to-game planned.json

# Render high-resolution masterplan poster for review
smp render planned.json --mode showcase --sheet masterplan --out masterplan.png

# Sign in and publish directly to the online Showcase Square (add --draft for private cloud storage)
smp login
smp publish planned.json --title "My City Masterplan" --summary "Freight bypass + transit spine"
```

---

## Repository Structure

```text
skylines-map-kit/
├── mods/                     # Native CS1 & CS2 Game Mods (Core / 145 tests / CS1 / CS2 / Windows EXE installer)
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

For building, installing, and publishing the CS1 & CS2 in-game mods, see [mods/README.en.md](mods/README.en.md).

---

## Links & License

- **Web Studio & Showcase**: [https://skylines.lingxiaotian.com](https://skylines.lingxiaotian.com)
- **Cities: Skylines I In-Game Mod (Steam Workshop)**: [https://steamcommunity.com/sharedfiles/filedetails/?id=3861079348](https://steamcommunity.com/sharedfiles/filedetails/?id=3861079348)
- **Cities: Skylines II In-Game Mod (Paradox Mods)**: [https://mods.paradoxplaza.com/mods/173664/Windows](https://mods.paradoxplaza.com/mods/173664/Windows)
- **Community QQ Group**: `1106800681`
- **Repository**: [https://github.com/legeling/skylines-map-kit](https://github.com/legeling/skylines-map-kit)
- **Issues & Feedback**: [GitHub Issues](https://github.com/legeling/skylines-map-kit/issues)
- **License**: MIT + NO CLAUDE License (`MITNC-1.0` / `LicenseRef-MITNC-1.0`) — see [LICENSE](LICENSE).
