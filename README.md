# Skylines Map Kit

Open-source toolkit, Agent Skill, stdio MCP server, `smp` CLI, open exchange protocol (`smp-bundle v1` / `smp-map-kit v1`), and Companion Native Mod specifications for **Cities: Skylines II** and **Cities: Skylines I**.

## What Is Open-Sourced Here

- **Agent Skill (`.agents/skills/skylines-map-planner/SKILL.md`)**: Ready-to-install planning workflow for Codex, Claude Code, Cursor, and OpenBot — from game heightmap / Carto GeoJSON analysis to road hierarchy planning and transparent overlay rendering.
- **CLI & stdio MCP Server (`bin/smp.mjs`, `tools/`)**:
  - `pnpm smp --help`: Validate plans, analyze Carto GeoJSON, build planning prompts, render 4096×4096 transparent RGBA overlays for CS2 `ImageOverlay` and CS1 `OverLayer`, pack/unpack `smp-bundle v1` and `smp-map-kit v1` ZIP archives, and run the local SSE bridge.
  - `pnpm mcp`: Launch the stdio MCP server exposing all planning, terrain inspection, GeoJSON analysis, template, bundle, and PNG rendering tools.
- **Open Exchange Protocol (`src/core/protocol/`, `public/protocol/smp-bundle-v1.schema.json`)**: Strict Zod + JSON Schema specification and coordinate mapping (`14.336 km` for CS2, `17.28 km` for CS1, NW origin `0..1000`).
- **Companion Native Mod Architecture (`docs/architecture/companion.md`)**: Interface contract, Windows game directory layout, and verification checklist for the upcoming native CS2/CS1 companion Mod (one-click in-game map export and ground overlay projection).

## Quick Start

```bash
pnpm install
pnpm check
pnpm smp --help
```

### Common Workflows

```bash
# 1. Generate a planning prompt for a Cities: Skylines II map
pnpm smp prompt --game cs2 --style balanced --terrain "北高南低，双江汇流" --wind "西北风"

# 2. Export a CS2 official reference map template or sample terrain
pnpm smp template --preset cs2-river-delta --out delta.json

# 3. Validate a plan and render a 4096x4096 transparent highway overlay for CS2 ImageOverlay
pnpm smp validate delta.json
pnpm smp render delta.json --mode cs2 --layers highways --size 4096 --out highways.png

# 4. Pack & verify an smp-bundle v1 exchange file
pnpm smp pack-overlay delta.json --size 4096 --out overlay-bundle.json
pnpm smp bundle-check overlay-bundle.json

# 5. Start the stdio MCP server for local Agents
pnpm mcp --root /path/to/your/workspace
```

## Documentation

- [Documentation Index](docs/README.md)
- [Companion Native Mod Architecture & Contract](docs/architecture/companion.md)
- [Agent Skill](.agents/skills/skylines-map-planner/SKILL.md)
- [JSON Schema (`smp-bundle v1`)](public/protocol/smp-bundle-v1.schema.json)

## License

MIT — see [LICENSE](LICENSE).
