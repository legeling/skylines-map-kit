import { nodeIO, pack, extract, packOptions, unpackOptions, template } from './exchange';
import { catalog, mapOptions, mapAction } from './maps';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Files, mode, size, selection, revise, patch } from './files';
import { planSchema, mapIdSchema, validatePlan } from '../src/core/schema';
import { buildPlanningPrompt, PLANNER_SYSTEM_PROMPT } from '../src/core/prompt-builder';
import { push } from './bridge';
const path = z.string().min(1);
const input = { file: path };
const result = (value: unknown): { content: [{ type: 'text'; text: string }] } => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
});
export const promptSpec = z.strictObject({
  gameVersion: z.enum(['cs2', 'cs1']).default('cs2'),
  style: z.enum(['balanced', 'transit_first', 'grid_metro', 'scenic_clusters']).default('balanced'),
  terrainSummary: z.string().default(''),
  windDirection: z.string().default('未知'),
  extraConstraints: z.string().default(''),
});
export async function start(root: string, port: number): Promise<void> {
  const files = new Files(root);
  const server = new McpServer({ name: 'skylines-map-planner', version: '0.7.0' });
  server.registerTool(
    'planning_spec',
    {
      description:
        'Return JSON Schema and customized traffic planning instructions. IDs must be globally unique.',
      inputSchema: promptSpec,
    },
    (options) =>
      result({
        schema: z.toJSONSchema(planSchema),
        system: PLANNER_SYSTEM_PROMPT,
        prompt: buildPlanningPrompt(options),
      }),
  );
  server.registerTool(
    'read_map',
    {
      description:
        'Read a plan, Web project or local CS2 .cok, with terrain, layers and geometry counts. Paths relative to workspace. Optional out saves a decoded .cok as editable project JSON.',
      inputSchema: { ...input, out: path.optional() },
    },
    async ({ file, out }) => {
      const { plan, project } = await files.document(file);
      if (out && (!/\.cok$/i.test(file) || !project)) throw new Error('仅解包 .cok 时可指定 out');

      return result({
        plan,
        layers: project?.layers,
        terrain: project?.terrainLabel,
        gameSource: project?.landscape?.cok,
        elevation: project?.elevation,
        routes: project?.geojson?.lines.length,
        polygons: project?.geojson?.polygons.length,
        output: out ? await files.save(out, project) : undefined,
        carto: project?.geojson?.featureCount,
        mapId: project?.mapId,
        connections: project?.geojson?.connections,
      });
    },
  );
  server.registerTool(
    'inspect_terrain',
    {
      description:
        'Read a PNG, JPEG or WebP as an image for visual analysis. North up, normalized top left 0,0 bottom right 1000,1000.',
      inputSchema: input,
    },
    async ({ file }) => {
      const { width, height, data } = await files.preview(file);
      return {
        content: [
          { type: 'text', text: JSON.stringify({ width, height, square: width === height }) },
          { type: 'image', data, mimeType: 'image/jpeg' },
        ],
      };
    },
  );
  server.registerTool(
    'analyze_geojson',
    {
      description:
        'Normalize Carto GeoJSON; inspect classified roads, water, boundaries and polygons.',
      inputSchema: input,
    },
    async ({ file }) => result(await files.geo(file)),
  );
  server.registerTool(
    'validate_plan',
    {
      description: 'Strictly validate a complete plan, including geometry and unique IDs.',
      inputSchema: { plan: z.unknown() },
    },
    ({ plan }) => result({ valid: true, title: validatePlan(plan).title }),
  );
  server.registerTool(
    'write_plan',
    {
      description: 'Validate and save a new JSON plan. Never overwrites files.',
      inputSchema: { plan: z.unknown(), out: path },
    },
    async ({ plan, out }) => result({ path: await files.save(out, validatePlan(plan)) }),
  );
  server.registerTool(
    'patch_plan',
    {
      description:
        'Update fields by ID, add features without id in changes, or remove by id. Save as a new file preserving project data.',
      inputSchema: { ...input, out: path, ops: z.array(patch).min(1) },
    },
    async ({ file, out, ops }) => {
      const doc = await files.document(file);
      const plan = revise(doc.plan, ops);
      return result({ path: await files.save(out, doc.project ? { ...doc.project, plan } : plan) });
    },
  );
  server.registerTool(
    'render_png',
    {
      description:
        'Export selected layers (cs2 or cs1 overlay.png) or full showcase with optional terrain image and geo file.',
      inputSchema: {
        ...input,
        out: path,
        mode,
        size: size.default(2048),
        layers: selection.optional(),
        image: path.optional(),
        geo: path.optional(),
      },
    },
    async (options) => result(await files.render(options)),
  );
  server.registerTool(
    'push_plan',
    {
      description:
        'Push a plan to the local SSE bridge. Project mapId is carried automatically. Specify mapId to target a plain plan. Returns matching and skipped listener counts.',
      inputSchema: { ...input, mapId: mapIdSchema.optional() },
    },
    async ({ file, mapId }) => result(await push(await files.document(file), port, mapId)),
  );
  server.registerTool(
    'pack_bundle',
    {
      description:
        'Pack a map (project with raster or vectors, optional connections JSON) or the selected transparent overlay sheets. A bare plan requires mapId. Output must be a new JSON file.',
      inputSchema: packOptions,
    },
    async (opts) => result(await pack(files, opts)),
  );
  server.registerTool(
    'unpack_bundle',
    {
      description:
        'Check smp-bundle v1 and list metadata. Supply out for project JSON, optionally base to preserve matching map, or layer and out to extract an individual PNG.',
      inputSchema: unpackOptions,
    },
    async (opts) => result(await extract(files, opts)),
  );
  server.registerTool(
    'city_template',
    {
      description:
        'List planning references for game maps (approximate, no heights), educational cases and SRTM landscapes, or save an editable project. Set empty for terrain only. Only entries with heightmap=true support editor export.',
      inputSchema: z.strictObject({
        id: path.optional(),
        out: path.optional(),
        empty: z.boolean().optional(),
      }),
    },
    async ({ id, out, empty }) => {
      if (!id && !out && !empty) return result(catalog());
      if (!id || !out) throw new Error('载入模板需要 id 和 out');
      const doc = template(id, empty);
      return result({ path: await files.save(out, doc), mapId: doc.mapId, plan: doc.plan });
    },
  );
  server.registerTool(
    'map_export',
    {
      description:
        'Save a game editor 16-bit PNG (height or CS2 world), build a checked ZIP kit including the visible overlay and editable project, or restore a kit to a new JSON file. Never a game save.',
      inputSchema: mapOptions,
    },
    async (opts) => result(await mapAction(files, nodeIO, opts)),
  );
  await server.connect(new StdioServerTransport());
}
