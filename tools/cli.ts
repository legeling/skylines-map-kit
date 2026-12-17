import { catalog, mapOptions, mapAction } from './maps';
import { readKit, kitLimit } from '../src/core/terrain/package';
import { template, nodeIO, pack, extract, packOptions, unpackOptions } from './exchange';
import { bundleJsonSchema } from '../src/core/protocol/schema';
import { cartoPrompt } from '../src/core/geojson-parser';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { Files, mode, size, selection } from './files';
import { defaultPort, bridge, push } from './bridge';
import { start, promptSpec } from './mcp';
import { SAMPLE_PRESETS } from '../src/core/presets';
import { buildPlanningPrompt, PLANNER_SYSTEM_PROMPT } from '../src/core/prompt-builder';
import { generateMapPlanViaAi } from '../src/core/ai-client';
const help = `smp <command> [file] [options]
catalog | template --preset ID [--empty] --out project.json
import-cok map.cok --out project.json
map-export project.json --mode kit|height|world --out city.zip|heightmap.png|worldmap.png
map-check city.zip | map-import city.zip --out restored.json
sample [--preset ID] [--out plan.json] | validate plan.json | geo map.geojson
prompt | generate --out new.json [--model gpt-4.1] [--base URL] [--image map.png]
  [--game cs2|cs1] [--style balanced|transit_first|grid_metro|scenic_clusters]
  [--terrain TEXT] [--wind TEXT] [--extra TEXT] [--geo map.geojson]
render plan.json --mode cs2|cs1|showcase --out map.png [--size 2048|4096]
  [--layers highways,arterials,zones,transit,notes] [--image map.png] [--geo map.geojson]
bundle-schema [--out schema.json] | bundle-check bundle.json
pack-map project.json --out map.json [--map-id ID] [--connections exits.json]
pack-overlay project.json --out overlay.json [--map-id ID] [--layers highways,transit] [--size 4096]
unpack bundle.json --out copy.json [--base project.json] | unpack overlay.json --layer highways --out road.png
bridge | push plan.json [--map-id ID] | mcp [--root DIR] [--port 4777]
OPENAI_API_KEY for OpenAI, SMP_API_KEY for other providers. Outputs must be new files.`;
async function main(): Promise<void> {
  const str = { type: 'string' } as const;
  const {
    values: v,
    positionals: [command, file, ...extra],
  } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      out: str,
      preset: str,
      empty: { type: 'boolean' },
      'map-id': str,
      layer: str,
      connections: str,
      mode: str,
      size: str,
      layers: str,
      image: str,
      geo: str,
      game: str,
      style: str,
      terrain: str,
      wind: str,
      extra: str,
      model: str,
      base: str,
      port: str,
      root: str,
    },
  });
  if (!command || v.help || command === 'help') {
    console.log(help);
    return;
  }
  if (extra.length) throw new Error(help);
  const port = Number(v.port ?? defaultPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口无效');
  if (command === 'mcp') return start(resolve(v.root ?? '.'), port);
  if (command === 'bridge') {
    const server = bridge();
    server.on('error', (err) => {
      console.error(err.message);
      process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => console.log('SSE http://127.0.0.1:' + port + '/events'));
    return;
  }
  const files = new Files();
  const output = async (data: unknown): Promise<void> => {
    console.log(v.out ? await files.save(v.out, data) : JSON.stringify(data));
  };
  if (command === 'catalog') return output(catalog());
  if (command === 'map-export' || command === 'map-import') {
    if (command === 'map-export' && v.mode === 'restore')
      throw new Error('恢复工程请用 map-import');
    const opts = mapOptions.parse({
      file,
      out: v.out,
      mode: command === 'map-import' ? 'restore' : v.mode,
    });
    console.log(JSON.stringify(await mapAction(files, nodeIO, opts)));
    return;
  }
  if (command === 'map-check' && file)
    return output(readKit(await files.read(file, ['.zip'], kitLimit)).manifest);
  if (command === 'sample' || command === 'template') {
    const doc = template(v.preset ?? SAMPLE_PRESETS[0]!.id, v.empty);
    return output(command === 'sample' ? doc.plan : doc);
  }
  if (command === 'bundle-schema') return output(bundleJsonSchema());
  if (command === 'pack-map' || command === 'pack-overlay') {
    const options = packOptions.parse({
      file,
      out: v.out,
      kind: command === 'pack-map' ? 'map' : 'overlay',
      mapId: v['map-id'],
      layers: v.layers?.split(','),
      size: v.size ? Number(v.size) : undefined,
      connections: v.connections,
    });
    console.log(JSON.stringify(await pack(files, options)));
    return;
  }
  if (command === 'unpack' || command === 'bundle-check') {
    if ((command === 'unpack') !== !!v.out)
      throw new Error('unpack 需要 --out，bundle-check 只校验文件');
    console.log(
      JSON.stringify(
        await extract(
          files,
          unpackOptions.parse({ file, base: v.base, layer: v.layer, out: v.out }),
        ),
      ),
    );
    return;
  }
  if (command === 'prompt' || command === 'generate') {
    const options = promptSpec.parse({
      gameVersion: v.game,
      style: v.style,
      terrainSummary: v.terrain,
      windDirection: v.wind,
      extraConstraints: v.extra,
    });
    if (v.geo) options.terrainSummary += cartoPrompt(await files.geo(v.geo));
    if (command === 'prompt') {
      console.log(PLANNER_SYSTEM_PROMPT + '\n' + buildPlanningPrompt(options));
      return;
    }
    if (!v.out) throw new Error('生成需要 --out 指定新 JSON 文件');
    const baseUrl = v.base ?? 'https://api.openai.com/v1';
    const official = new URL(baseUrl).origin === 'https://api.openai.com';
    const apiKey = (official ? process.env.OPENAI_API_KEY : process.env.SMP_API_KEY) ?? '';
    if (official && !apiKey) throw new Error('需要 OPENAI_API_KEY');
    const { plan } = await generateMapPlanViaAi({
      provider: {
        baseUrl,
        model: v.model ?? 'gpt-4.1',
        providerLabel: 'CLI',
        apiKey,
        sendImage: !!v.image,
      },
      terrainImageDataUrl: v.image
        ? 'data:image/jpeg;base64,' + (await files.preview(v.image)).data
        : null,
      promptOptions: options,
    });
    return output(plan);
  }
  if (!file) throw new Error(help);
  if (command === 'import-cok') {
    if (!/\.cok$/i.test(file) || !v.out)
      throw new Error('用法：smp import-cok map.cok --out project.json');
    const { project } = await files.document(file);
    if (!project) throw new Error('没有可读的地图');
    return output(project);
  }
  if (command === 'geo') return output(await files.geo(file));
  if (command === 'render') {
    const target = mode.parse(v.mode ?? 'cs2');
    const out = v.out ?? (target === 'cs1' ? 'overlay.png' : target + '.png');
    console.log(
      JSON.stringify(
        await files.render({
          file,
          out,
          size: size.parse(Number(v.size ?? 2048)),
          mode: target,
          layers: selection.optional().parse(v.layers?.split(',')),
          image: v.image,
          geo: v.geo,
        }),
      ),
    );
    return;
  }
  if (command === 'validate' || command === 'push') {
    const doc = await files.document(file);
    console.log(
      JSON.stringify(
        command === 'push'
          ? await push(doc, port, v['map-id'])
          : { valid: true, title: doc.plan.title },
      ),
    );
    return;
  }
  throw new Error(help);
}
main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
