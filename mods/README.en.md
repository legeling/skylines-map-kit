# Skylines Map Planner — In-Game Mods

[简体中文](README.md) | **English**

This directory contains the native in-game mods, shared C# core library, unit test suite, and standalone Windows GUI installer for **Cities: Skylines (CS1, Steam Workshop)** and **Cities: Skylines II (CS2, Paradox Mods)**.

## 3-Step Workflow

- **Unified Workspace Directory**: `Documents\SkylinesMapPlanner\<cs1|cs2>\<mapId>\` (customizable and cleanable in Mod Options). Both exported real map surveys (`map.project.json`) and AI-generated plans (`*.smp.json`) live together per map.

1. **One-Click Map Export & Universal AI Prompt**: Exports a 16-bit real heightmap, water mask, and native road/rail network to `map.project.json` (with automatic content deduplication) and copies a universal 3-step self-bootstrapping prompt for any local AI agent.
2. **Active-Map Filtering & Built-in Online Showcase**: Automatically filters local plans to the active map (`Show All Maps` toggle available) and searches public builds directly on `https://skylines.lingxiaotian.com` with one-click download and an **Open Website** shortcut.
3. **Elevation-Aware Overlay Rendering**: Distinct visual styles for elevated roads (white guardrails + pier ticks), ground roads (solid bands), and tunnels (dashed lines + portal bars) rendered in strict underground → ground → elevated order, paired with hatched zoning borders and elevation filters.

## Installation

- **Official Subscription (Recommended, Auto-Updated)**:
  - **CS1**: Subscribe directly on [Steam Workshop (ID 3861079348)](https://steamcommunity.com/sharedfiles/filedetails/?id=3861079348).
  - **CS2**: Subscribe directly on [Paradox Mods (ID 173664)](https://mods.paradoxplaza.com/mods/173664/Windows).
- **Windows Lightweight Mod Manager (Single EXE, For Offline or Local Testing)**: Download [SkylinesMapPlanner-Mod-Installer.exe](https://github.com/legeling/skylines-map-kit/releases/latest/download/SkylinesMapPlanner-Mod-Installer.exe) to auto-detect CS1/CS2 versions and existing Steam Workshop subscriptions (preventing duplicate installs), check GitHub Releases for updates, update online or install offline, and uninstall cleanly (source in `mods/installer/`).
- **Windows PowerShell One-Liner**:
  ```powershell
  irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.ps1 | iex
  ```
- **macOS / Linux One-Liner (CS1)**:
  ```sh
  curl -fsSL https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.sh | sh
  ```

> **Version Management & Conflict Guard**: All C# projects inherit `<Version>` from a single source of truth (`mods/Directory.Build.props`). Published tags are never overwritten in place; every new release increments SemVer (`v1.0.1`, `v1.1.0`, etc.), and both the installer and in-game mods guard against dual-channel duplicate loads.

## Directory Layout

- `mods/Directory.Build.props` — Single version source of truth shared by Core, CS1, CS2, and the Windows installer.
- `mods/installer/` — Standalone Windows WinForms + CLI Mod Manager (`net472`) with Steam Workshop duplicate detection, GitHub Releases update checking, online ZIP updates, embedded offline fallback DLLs, installed version detection, and safe uninstall.
- `mods/SkylinesMapPlanner.Core/` — Shared pure C# 7.3 core library with zero third-party NuGet dependencies (compatible with `net35`/Mono 2.0 and `net472`): JSON parser, pure C# 16-bit PNG encoder, `project.json` exporter, 1:1 coordinate & curve math, 32×32 zero-GC spatial index & viewport LOD, elevation geometry, hover inspector, online gallery client, and storage manager.
- `mods/SkylinesMapPlanner.Core.Tests/` — 145 xUnit tests covering 16-bit PNG encoding, water masks, map export deduplication, localization, spatial-index/zero-GC rendering performance, elevation filtering, hover inspection, active-map matching, and storage safety.
- `mods/cs1-companion/` — CS1 in-game mod (bottom-right draggable launcher button, pure native Colossal UI panel, live hover element inspector & legend, real map exporter, Options page; distributed via Steam Workshop AppID `255710` & GitHub Releases).
- `mods/cs2-companion/` — CS2 in-game mod (native `ModSetting` Options UI, real map exporter, terrain-conforming vector overlay renderer, customizable keybinds; distributed via Paradox Mods & GitHub Releases).

## In-Game Controls

- **CS1**:
  - Bottom-right **Planner** button: left-click opens the panel, right-click toggles overlay visibility, drag to reposition.
  - Hovering over any road, interchange, or zone displays a live identification bar; toggle the legend card or active-map filter directly in the panel.
  - Shortcuts: `Ctrl+Shift+M` toggle panel, `Ctrl+Shift+H` toggle overlay, `Ctrl+Shift+0` cycle elevation layer (All / Underground / Ground / Elevated), `Ctrl+Shift+1~5` toggle individual layers, `Ctrl+Shift+G` toggle reference grid.
- **CS2**:
  - Top-left persistent **compass toolbar button** (left-click toggles the floating control panel, right-click toggles overlay visibility): export your map & copy the AI prompt, browse local or online plans, switch presets/elevation/layers/opacity, and open the legend directly in-game.
  - Open `Esc → Options → Skylines Map Planner` to customize the workspace folder and rebind shortcuts (`Ctrl+Shift+M` toggle overlay, `Ctrl+Shift+L` cycle elevation layer, `Ctrl+Shift+1~5` toggle individual layers, `Ctrl+Shift+G` toggle reference grid).

## Building & Testing Locally

```bash
# Run all 145 core unit tests
dotnet test mods/SkylinesMapPlanner.Core.Tests -c Release
```

```powershell
# Build & install CS1 in-game mod (Windows)
.\mods\cs1-companion\build-cs1.ps1

# Build & install CS2 in-game mod (Windows)
.\mods\cs2-companion\build-cs2.ps1
```
