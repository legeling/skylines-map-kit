import { posterSheetSchema } from '../core/poster-renderer';
import { catalog, mapOptions, mapAction } from './maps';
import { readKit, kitLimit } from '../core/terrain/package';
import { bundleJsonSchema } from '../core/protocol/schema';
import { cartoPrompt } from '../core/geojson-parser';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { Files, mode, patch, revise, selection, size } from './files';
import { defaultPort, bridge, push } from './bridge';
import { planSchema, phaseSchema } from '../core/schema';
import { SAMPLE_PRESETS } from '../core/presets';
import { buildPlanningPrompt, PLANNER_SYSTEM_PROMPT } from '../core/prompt-builder';
import { generateMapPlanViaAi } from '../core/ai-client';
import {
  analyzeMap,
  auditModeSchema,
  auditPlan,
  probeMap,
  terraformingSchema,
  type Region,
} from '../core/planning';
import type { Point2D } from '../types/planner';
import { discoverMaps } from './discover';
import { login, logout, publish, whoami } from './publish';

const coordinateCount = Object.freeze({
  point: 2,
  region: 4,
});

const help = `smp <command> [file] [options]
login [--origin URL] [--code CODE] [--no-browser]       浏览器一键登录或使用授权码
whoami [--origin URL] [--json]                        在线核实官网身份
publish <file.json> [--title TEXT] [--summary TEXT] [--style TEXT] [--map-name TEXT]
  [--cover FILE] [--draft [--plan-id ID]] [--origin URL] [--json]
  默认公开发布到方案广场，--draft 保存为个人私有方案。可用 SMP_ORIGIN 指定官网。
logout [--origin URL]                                 吊销令牌并清除本地登录
catalog | template --preset ID [--empty] --out project.json
discover [--dir DIR]
analyze-map <file> [--region x1,y1,x2,y2] [--out report.json]
probe-map <file> (--point x,y | --line "x1,y1;x2,y2" | --polygon "x1,y1;x2,y2;x3,y3") [--out probe.json]
generate-districts <project.json> --seeds seeds.json --out planned.json [--no-preserve-locked] [--no-road-barriers]
generate-streets <project.json> --out planned.json [--minimum-length N] [--keep-existing]
audit-plan <file> [--mode default|masterplan] [--terraforming conservative|active] [--out audit.json]
render-review <file> --out review.png [--resource oil|ore|fertile|fish|all] [--wind] [--view survey|plan|crop] [--phase 1|2|3|4] [--size 1024|2048] [--region x1,y1,x2,y2]
import-cok map.cok --out project.json
extract-native-roads <project.json> [--out seeded.json]
map-export project.json --mode kit|height|world --out city.zip|heightmap.png|worldmap.png
map-check city.zip | map-import city.zip --out restored.json
sample [--preset ID] [--out plan.json] | validate plan.json | schema [--out schema.json] | geo map.geojson
patch <plan-or-project.json> --ops ops.json --out edited.json
prompt | generate --out new.json [--model gpt-4.1] [--base URL] [--image map.png]
  [--game cs2|cs1] [--style balanced|transit_first|grid_metro|scenic_clusters]
  [--terrain TEXT] [--wind TEXT] [--extra TEXT] [--geo map.geojson]
poster plan.json --sheet plan [--roads-only] --out plan.png [--region x1,y1,x2,y2] [--size 2048|4096]
render plan.json --mode cs2|cs1|showcase|calibration --out map.png [--phase 1|2|3|4] [--size 2048|4096]
  [--sheet masterplan|traffic|industry|civic|plan] (showcase only)
  [--layers highways,arterials,zones,transit,notes] [--image map.png] [--geo map.geojson]
send-to-game <plan-or-project.json> [--dir DIR] [--map-id ID] [--name SLUG]
bundle-schema [--out schema.json] | bundle-check bundle.json
pack-map project.json --out map.json [--map-id ID] [--connections exits.json]
pack-overlay project.json --out overlay.json [--map-id ID] [--layers highways,transit] [--size 4096]
unpack bundle.json --out copy.json [--base project.json] | unpack overlay.json --layer highways --out road.png
bridge | push plan.json [--map-id ID]
OPENAI_API_KEY for OpenAI, SMP_API_KEY for other providers. Outputs must be new files.`;

/**
 * 拆分逗号坐标，不把空字段转换成零，范围由核心契约校验。
 * @throws 坐标个数不符或存在空字段时抛出错误。
 */
function coordinates(text: string, count: number): number[] {
  const parts = text.split(',');
  if (parts.length !== count || parts.some((part) => !part.trim())) {
    throw new Error('坐标格式错误');
  }
  return parts.map(Number);
}

/**
 * 将命令行点位转换成规划坐标。
 * @throws 坐标格式错误时抛出错误。
 */
function point(text: string): Point2D {
  const [x, y] = coordinates(text, coordinateCount.point);
  if (x === undefined || y === undefined) {
    throw new Error('坐标格式错误');
  }
  return {
    x,
    y,
  };
}

/**
 * 将左上、右下四个坐标转换成区域。
 * @throws 区域格式错误时抛出错误。
 */
function region(text?: string): Region | undefined {
  if (text === undefined) {
    return undefined;
  }
  const [minX, minY, maxX, maxY] = coordinates(text, coordinateCount.region);
  if (minX === undefined || minY === undefined || maxX === undefined || maxY === undefined) {
    throw new Error('区域格式错误');
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
  };
}

/**
 * 解析命令行参数并调度本地文件、勘测和渲染操作。
 * @throws 参数、文件或工具执行失败时交由入口设置非零退出码。
 */
async function main(): Promise<void> {
  const str = { type: 'string' } as const;
  // 仅复核图将风场作为开关，生成提示词仍接收风向文本。
  const args = process.argv.slice(2);
  let wind: typeof str | { type: 'boolean' } = str;
  if (args[0] === 'render-review') {
    wind = { type: 'boolean' };
  }
  const {
    values: v,
    positionals: [command, file, ...extra],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      origin: str,
      code: str,
      'no-browser': { type: 'boolean' },
      json: { type: 'boolean' },
      title: str,
      summary: str,
      'map-name': str,
      cover: str,
      draft: { type: 'boolean' },
      'plan-id': str,
      out: str,
      preset: str,
      empty: { type: 'boolean' },
      'map-id': str,
      layer: str,
      connections: str,
      mode: str,
      sheet: str,
      'roads-only': { type: 'boolean' },
      phase: str,
      size: str,
      layers: str,
      image: str,
      geo: str,
      game: str,
      style: str,
      terrain: str,
      wind,
      extra: str,
      model: str,
      base: str,
      port: str,
      ops: str,
      dir: {
        ...str,
        multiple: true,
      },
      region: str,
      point: str,
      line: str,
      polygon: str,
      terraforming: str,
      seeds: str,
      'minimum-length': str,
      'keep-existing': { type: 'boolean' },
      'no-preserve-locked': {
        type: 'boolean',
      },
      'no-road-barriers': {
        type: 'boolean',
      },
      view: str,
      resource: str,
      name: str,
    },
  });
  if (v['roads-only'] && (command !== 'poster' || v.sheet !== 'plan')) {
    throw new Error('--roads-only 仅适用于 poster --sheet plan');
  }
  if (!command || v.help || command === 'help') {
    console.log(help);
    return;
  }
  if (extra.length || (file && ['login', 'whoami', 'logout'].includes(command))) {
    throw new Error(help);
  }
  if (command === 'login') {
    return login(v.origin, v.code, v['no-browser']);
  }
  if (command === 'whoami') {
    return whoami(v.origin, v.json);
  }
  if (command === 'logout') {
    return logout(v.origin);
  }
  if (command === 'publish') {
    if (!file || (v['plan-id'] !== undefined && !v.draft)) {
      throw new Error('用法：smp publish <file.json> [--draft [--plan-id ID]]');
    }
    return publish(new Files(), file, {
      origin: v.origin,
      title: v.title,
      summary: v.summary,
      style: v.style,
      mapName: v['map-name'],
      cover: v.cover,
      draft: v.draft,
      planId: v['plan-id'],
      json: v.json,
    });
  }
  const port = Number(v.port ?? defaultPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口无效');
  if (command === 'bridge') {
    const server = bridge();
    server.on('error', (err) => {
      console.error(err.message);
      process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => console.log('SSE http://127.0.0.1:' + port + '/events'));
    return;
  }
  // 官网命令在此之前分发，缺少原生绘图库时仍可登录和发布。
  const { template, nodeIO, pack, extract, packOptions, unpackOptions } =
    await import('./exchange');
  const { promptSpec, saveDistricts, saveStreets } = await import('./plan-ops');
  const { saveNativeRoads, sendPlanToGame } = await import('./game-io');
  const { planningProject, renderReview, reviewSchema } = await import('./review');
  let maxPhase;
  if (v.phase !== undefined) {
    if (command !== 'render' && command !== 'poster' && command !== 'render-review') {
      throw new Error('--phase 仅用于 render、poster 和 render-review');
    }
    maxPhase = phaseSchema.parse(Number(v.phase));
  }
  const files = new Files();
  const output = async (data: unknown): Promise<void> => {
    console.log(v.out ? await files.save(v.out, data) : JSON.stringify(data));
  };
  if (command === 'discover') {
    return output(await discoverMaps(v.dir));
  }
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
  if (command === 'schema') {
    return output(z.toJSONSchema(planSchema));
  }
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
  if (command === 'analyze-map') {
    return output(analyzeMap(await planningProject(files, file), region(v.region)));
  }
  if (command === 'probe-map') {
    let location: Point2D | undefined;
    if (v.point !== undefined) {
      location = point(v.point);
    }
    return output(
      probeMap(await planningProject(files, file), {
        point: location,
        polyline: v.line?.split(';').map(point),
        polygon: v.polygon?.split(';').map(point),
      }),
    );
  }
  if (command === 'generate-districts') {
    if (!v.seeds || !v.out) {
      throw new Error('生成分区需要 --seeds 和 --out');
    }
    const overrides: { preserveLocked?: boolean; roadBarriers?: boolean } = {};
    if (v['no-preserve-locked']) {
      overrides.preserveLocked = false;
    }
    if (v['no-road-barriers']) {
      overrides.roadBarriers = false;
    }
    const summary = await saveDistricts(files, {
      file,
      out: v.out,
      seedsFile: v.seeds,
      ...overrides,
    });
    console.log(JSON.stringify(summary));
    return;
  }
  if (command === 'generate-streets') {
    if (!v.out) {
      throw new Error('生成街坊支路需要 --out 指定新工程文件');
    }
    let minimumLength: number | undefined;
    if (v['minimum-length'] !== undefined) {
      minimumLength = Number(v['minimum-length']);
    }
    const summary = await saveStreets(files, {
      file,
      out: v.out,
      minimumLength,
      replaceExisting: !v['keep-existing'],
    });
    console.log(JSON.stringify(summary));
    return;
  }
  if (command === 'audit-plan') {
    return output(
      auditPlan(await planningProject(files, file), {
        mode: auditModeSchema.optional().parse(v.mode),
        terraforming: terraformingSchema.optional().parse(v.terraforming),
      }),
    );
  }
  if (command === 'render-review') {
    const opts = reviewSchema.parse({
      file,
      out: v.out,
      size: v.size && Number(v.size),
      view: v.view,
      maxPhase,
      resource: v.resource,
      wind: v.wind,
      region: region(v.region),
    });
    const { path, size: side, bytes } = await renderReview(files, opts);
    console.log(
      JSON.stringify({
        path,
        size: side,
        bytes,
      }),
    );
    return;
  }
  if (command === 'import-cok') {
    if (!/\.cok$/i.test(file) || !v.out)
      throw new Error('用法：smp import-cok map.cok --out project.json');
    const { project } = await files.document(file);
    if (!project) throw new Error('没有可读的地图');
    return output(project);
  }
  if (command === 'extract-native-roads') {
    const summary = await saveNativeRoads(files, {
      file,
      out: v.out,
    });
    console.log(JSON.stringify(summary));
    return;
  }
  if (command === 'send-to-game') {
    if (v.dir && v.dir.length > 1) {
      throw new Error('send-to-game 仅支持一个 --dir 目录');
    }
    const shipped = await sendPlanToGame(files, {
      file,
      dir: v.dir?.[0],
      mapId: v['map-id'],
      name: v.name,
    });
    console.log(JSON.stringify(shipped));
    return;
  }
  if (command === 'geo') return output(await files.geo(file));
  if (command === 'patch') {
    if (!v.ops || !v.out) {
      throw new Error('用法：smp patch <file> --ops ops.json --out edited.json');
    }
    const rawOps: unknown = JSON.parse((await files.read(v.ops, ['.json'])).toString());
    const ops = z.array(patch).min(1).parse(rawOps);
    const doc = await files.document(file);
    const updatedPlan = revise(doc.plan, ops);
    let nextDoc: unknown = updatedPlan;
    if (doc.project) {
      nextDoc = {
        ...doc.project,
        plan: updatedPlan,
      };
    }
    console.log(JSON.stringify({ path: await files.save(v.out, nextDoc) }));
    return;
  }
  if (command === 'render' || command === 'poster') {
    let target = mode.parse(v.mode ?? 'cs2');
    if (command === 'poster') {
      target = 'showcase';
    }
    let defaultName = target + '.png';
    if (target === 'cs1') {
      defaultName = 'overlay.png';
    }
    const out = v.out ?? defaultName;
    // 文件读取层仍按完整工程校验。阶段只随本次绘图副本传递，不写回源文件。
    const through = maxPhase;
    class RenderFiles extends Files {
      /**
       * 复用既有文件渲染入口，保留完整路网供展板与施工图取锚点。
       * @throws 源工程校验失败时透传原始错误。
       */
      override async document(path: string): ReturnType<Files['document']> {
        const doc = await super.document(path);
        const plan = { ...doc.plan, maxPhase: through };
        return { ...doc, plan };
      }
    }
    console.log(
      JSON.stringify(
        await new RenderFiles().render({
          file,
          out,
          size: size.parse(Number(v.size ?? 2048)),
          mode: target,
          roadsOnly: v['roads-only'],
          sheet: posterSheetSchema.optional().parse(v.sheet),
          region: region(v.region),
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
