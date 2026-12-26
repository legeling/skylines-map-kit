import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { expect, it } from 'vitest';
import { bridge } from '../src/cli/bridge';
import { discoverMaps } from '../src/cli/discover';
import { Files } from '../src/cli/files';
import { sendPlanToGame } from '../src/cli/game-io';
import { SAMPLE_PRESETS } from '../src/core/presets';
import { officialMaps } from '../src/content/atlas/official';
import { heightProject } from './height-project';
import { validatePlan } from '../src/core/schema';
import { posterDimensions } from '../src/core/poster-renderer';

const bin = resolve('src/cli/bin.mjs');
const plan = SAMPLE_PRESETS[0]!.plan;

/**
 * 校验导出 PNG 的文件头、尺寸、透明背景与有效着墨像素。
 * @throws 文件读取或图像解码失败时抛出错误。
 */
async function inspect(
  file: string,
  size: number,
  transparent: boolean,
  height: number = size,
): Promise<void> {
  const png = await readFile(file);
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect([png.readUInt32BE(16), png.readUInt32BE(20), png[25]]).toEqual([size, height, 6]);
  const img = await loadImage(png);
  const ctx = createCanvas(size, height).getContext('2d');
  ctx.drawImage(img, 0, 0);
  const pixel = (x: number, y: number): number =>
    ctx.getImageData(Math.floor((x * size) / 1000), Math.floor((y * size) / 1000), 1, 1).data[3]!;
  let expectedCornerAlpha = 255;
  if (transparent) {
    expectedCornerAlpha = 0;
  }
  expect(pixel(10, 10)).toBe(expectedCornerAlpha);
  expect(pixel(260, 185)).toBeGreaterThan(0);
  if (transparent) {
    expect(pixel(180, 320)).toBe(0);
  }
}

it('rejects duplicate IDs, fractional lanes, unknown fields and unsupported versions', () => {
  for (const bad of [
    { schemaVersion: '2' },
    { typo: 0 },
    { roads: [plan.roads[0], plan.roads[0]] },
    { roads: [{ ...plan.roads[0], lanes: 1.5 }] },
  ]) {
    expect(() => validatePlan({ ...plan, ...bad })).toThrow();
  }
});

it('runs full CLI pipeline against real files, Skia and SSE bridge', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'smp-'));
  const run = async (...args: string[]): Promise<string> =>
    (await promisify(execFile)(process.execPath, [bin, ...args], { cwd })).stdout;
  const server = bridge().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('no port');
  }
  const port = String(address.port);
  const base = 'http://127.0.0.1:' + port;
  const cancel = new AbortController();
  const sandboxFiles = new Files(cwd);

  try {
    await run('sample', '--out', 'base.json');
    expect(JSON.parse(await run('validate', 'base.json')).valid).toBe(true);
    expect(JSON.parse(await run('schema')).type).toBe('object');

    await writeFile(
      join(cwd, 'water.geojson'),
      JSON.stringify({
        type: 'Feature',
        properties: { layer: 'water' },
        geometry: {
          type: 'LineString',
          coordinates: [
            [0, 1],
            [1, 0],
          ],
        },
      }),
    );
    expect(JSON.parse(await run('geo', 'water.geojson')).lines[0].kind).toBe('water');
    expect(await run('prompt', '--game', 'cs1', '--extra', '避开西岸')).toContain('避开西岸');

    await run('render', 'base.json', '--mode', 'cs1', '--layers', 'highways', '--size', '4096');
    await inspect(join(cwd, 'overlay.png'), 4096, true);
    await expect(run('render', 'base.json', '--layers', 'grid')).rejects.toThrow();

    const list = JSON.parse(await run('catalog'));
    expect(list.map((p: { id: string }) => p.id)).toEqual(
      [...SAMPLE_PRESETS, ...officialMaps].map((p) => p.id),
    );
    expect(list.every((item: { heightmap: boolean }) => !item.heightmap)).toBe(true);

    await run('template', '--preset', 'cs2-river-delta', '--out', 'delta.json');
    const delta = JSON.parse(await readFile(join(cwd, 'delta.json'), 'utf8'));
    expect(delta.mapId).toBe('sheet-cs2-river-delta');
    expect(delta.plan.roads).toEqual([]);
    await expect(
      run('map-export', 'delta.json', '--mode', 'height', '--out', 'unavailable.png'),
    ).rejects.toThrow();

    await run('template', '--preset', 'cs1-two-rivers', '--out', 'rivers.json');
    const classicRef = JSON.parse(await readFile(join(cwd, 'rivers.json'), 'utf8'));
    expect(classicRef).toMatchObject({
      mapId: 'sheet-cs1-two-rivers',
      plan: { gameVersion: 'cs1' },
      terrainMode: 'diagram',
    });
    expect(classicRef.geojson.featureCount).toBeGreaterThan(0);

    const valley = heightProject();
    await writeFile(join(cwd, 'valley.json'), JSON.stringify(valley));
    const built = JSON.parse(
      await run('map-export', 'valley.json', '--mode', 'kit', '--out', 'valley.zip'),
    );
    expect(built.manifest).toMatchObject({
      side: 4096,
      game: 'cs2',
      bitDepth: 16,
      waterLevelM: 64,
    });
    expect(built.manifest.files).toHaveProperty(['worldmap.png']);
    expect(built.manifest.files).toHaveProperty(['overlay.png']);
    expect(JSON.parse(await run('map-check', 'valley.zip'))).toEqual(built.manifest);

    await run('map-import', 'valley.zip', '--out', 'roundtrip.json');
    expect(
      (await readFile(join(cwd, 'valley.json'))).equals(
        await readFile(join(cwd, 'roundtrip.json')),
      ),
    ).toBe(true);

    await run('template', '--preset', 'lakeside-cs1', '--empty', '--out', 'empty.json');
    const empty = JSON.parse(await readFile(join(cwd, 'empty.json'), 'utf8'));
    expect(empty.plan.roads).toEqual([]);

    await writeFile(join(cwd, 'classic.json'), JSON.stringify(heightProject('cs1', true)));
    await run('map-export', 'classic.json', '--out', 'classic.zip');
    const imported = JSON.parse(
      await run('map-import', 'classic.zip', '--out', 'classic-roundtrip.json'),
    );
    expect(imported.manifest).toMatchObject({ side: 1081, game: 'cs1', waterLevelM: 40 });
    expect(Object.keys(imported.manifest.files)).toEqual([
      'heightmap.png',
      'project.json',
      'README.txt',
    ]);
    await expect(
      run('map-export', 'classic.json', '--mode', 'world', '--out', 'invalid.png'),
    ).rejects.toThrow();
    await run('map-export', 'classic.json', '--mode', 'height', '--out', 'classic.png');
    const heightPng = await readFile(join(cwd, 'classic.png'));
    expect([heightPng.readUInt32BE(16), heightPng[24], heightPng[25]]).toEqual([1081, 16, 0]);
    await expect(
      run('map-export', 'classic.json', '--mode', 'height', '--out', 'classic.png'),
    ).rejects.toThrow();

    await run('template', '--preset', list[0].id, '--out', 'web.json');
    const map = JSON.parse(await run('pack-map', 'web.json', '--out', 'map.json'));
    expect(map.features).toBe(2);

    const discovered = JSON.parse(await run('discover', '--dir', cwd));
    expect(discovered).toContainEqual(
      expect.objectContaining({
        filename: 'map.json',
        format: 'map-bundle',
      }),
    );
    await expect(discoverMaps(['..'], cwd)).rejects.toThrow();

    const survey = JSON.parse(await run('analyze-map', 'classic.json'));
    expect(survey.hasElevation).toBe(true);
    expect(survey.sectors).toHaveLength(25);

    const probe = JSON.parse(await run('probe-map', 'classic.json', '--point', '500,500'));
    expect(probe.heightM).toBeTypeOf('number');

    expect(JSON.parse(await run('audit-plan', 'web.json')).summary.unknowns).toBeGreaterThan(0);

    await run('render-review', 'classic.json', '--view', 'survey', '--out', 'review.png');
    await inspect(join(cwd, 'review.png'), 1024, false);

    expect(JSON.parse(await run('bundle-check', 'map.json')).mapId).toBe(map.mapId);
    await run('unpack', 'map.json', '--out', 'terrain.json');
    expect(JSON.parse(await readFile(join(cwd, 'terrain.json'), 'utf8')).plan.roads).toHaveLength(
      0,
    );

    await run(
      'pack-overlay',
      'web.json',
      '--layers',
      'highways',
      '--out',
      'out.json',
      '--size',
      '4096',
    );
    const summary = JSON.parse(await run('bundle-check', 'out.json'));
    expect(summary.valid).toBe(true);
    expect(summary.layers).toEqual([{ id: 'highways', opacity: 1 }]);

    await run('unpack', 'out.json', '--base', 'terrain.json', '--out', 'restored.json');
    const restored = JSON.parse(await readFile(join(cwd, 'restored.json'), 'utf8'));
    expect(restored.plan.zones).toHaveLength(plan.zones.length);
    expect(restored.layers.zones.visible).toBe(false);
    expect(restored.layers.highways.visible).toBe(true);
    expect(restored.mapId).toBe(map.mapId);

    await run('unpack', 'out.json', '--layer', 'highways', '--out', 'layer.png');
    await inspect(join(cwd, 'layer.png'), 4096, true);

    await run(
      'pack-overlay',
      'web.json',
      '--out',
      'layer.json',
      '--size',
      '2048',
      '--layers',
      'zones,notes',
    );
    await run('unpack', 'layer.json', '--out', 'zones.json');
    expect(JSON.parse(await readFile(join(cwd, 'zones.json'), 'utf8')).plan.zones).toHaveLength(
      plan.zones.length,
    );
    await expect(
      run('unpack', 'out.json', '--layer', 'notes', '--out', 'absent.png'),
    ).rejects.toThrow();
    await expect(run('pack-map', 'base.json', '--out', 'empty-map.json')).rejects.toThrow();
    await expect(
      run('pack-overlay', 'web.json', '--out', 'new.json', '--layers', 'terrain'),
    ).rejects.toThrow();

    await writeFile(
      join(cwd, 'ops.json'),
      JSON.stringify([{ group: 'roads', action: 'update', id: 'hw-north', changes: { lanes: 8 } }]),
    );
    await run('patch', 'base.json', '--ops', 'ops.json', '--out', 'edited.json');
    expect(JSON.parse(await readFile(join(cwd, 'edited.json'), 'utf8')).roads[0].lanes).toBe(8);
    await expect(
      run('patch', 'base.json', '--ops', 'ops.json', '--out', 'edited.json'),
    ).rejects.toThrow();

    await run(
      'render',
      'edited.json',
      '--mode',
      'cs2',
      '--size',
      '4096',
      '--layers',
      'highways',
      '--out',
      'roads.png',
    );
    await inspect(join(cwd, 'roads.png'), 4096, true);

    await expect(
      run(
        'render',
        'edited.json',
        '--mode',
        'calibration',
        '--layers',
        'highways',
        '--out',
        'bad-calibration.png',
      ),
    ).rejects.toThrow();
    const calibration = JSON.parse(
      await run(
        'render',
        'web.json',
        '--mode',
        'calibration',
        '--size',
        '2048',
        '--out',
        'calibration.png',
      ),
    );
    expect(calibration.size).toBe(2048);
    expect(calibration.bytes).toBeGreaterThan(0);
    const calPng = await readFile(join(cwd, 'calibration.png'));
    expect(calPng.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect([calPng.readUInt32BE(16), calPng.readUInt32BE(20), calPng[25]]).toEqual([2048, 2048, 6]);

    const native = JSON.parse(
      await run('extract-native-roads', 'web.json', '--out', 'native-seeded.json'),
    );
    expect(native.counts).toMatchObject({
      highways: expect.any(Number),
      interchanges: expect.any(Number),
      railways: expect.any(Number),
    });
    expect(native.path).toContain('native-seeded.json');

    const shipped = JSON.parse(
      await run('send-to-game', 'web.json', '--dir', 'game-inbox', '--name', 'my-city'),
    );
    expect(shipped.path).toContain(join('game-inbox', map.mapId, 'my-city.smp.json'));
    expect(shipped.gameVersion).toBe('cs2');
    const shippedPlan = validatePlan(JSON.parse(await readFile(shipped.path, 'utf8')));
    expect(shippedPlan.title).toBe(plan.title);
    await expect(
      run('send-to-game', 'web.json', '--dir', 'game-inbox', '--name', 'my-city'),
    ).rejects.toThrow();
    await expect(
      sendPlanToGame(sandboxFiles, { file: 'web.json', dir: '..' }, cwd),
    ).rejects.toThrow();
    await expect(sendPlanToGame(sandboxFiles, { file: 'web.json' }, cwd)).rejects.toThrow();

    const cliShipped = JSON.parse(
      await run('send-to-game', 'base.json', '--dir', 'cli-inbox', '--map-id', 'demo-map'),
    );
    expect(cliShipped.mapId).toBe('demo-map');
    expect(cliShipped.path).toContain(join('cli-inbox', 'demo-map'));

    await run(
      'render',
      'edited.json',
      '--mode',
      'showcase',
      '--geo',
      'water.geojson',
      '--image',
      'overlay.png',
      '--out',
      'poster.png',
    );
    await inspect(join(cwd, 'poster.png'), 2048, false, posterDimensions(2048).height);

    await writeFile(
      join(cwd, 'seeds.json'),
      JSON.stringify([
        { id: 'd-home', name: '岛心住区', category: 'residential_high', x: 460, y: 450 },
        { id: 'd-work', name: '海湾产区', category: 'industrial', x: 760, y: 240 },
      ]),
    );
    const generated = JSON.parse(
      await run(
        'generate-districts',
        'valley.json',
        '--seeds',
        'seeds.json',
        '--out',
        'districts.json',
      ),
    );
    expect(generated.stats.generated).toBeGreaterThan(0);

    const streets = JSON.parse(
      await run('generate-streets', 'districts.json', '--out', 'streets.json'),
    );
    expect(streets.stats.generated).toBeGreaterThan(0);
    const streetMap = JSON.parse(await readFile(join(cwd, 'streets.json'), 'utf8'));
    expect(
      streetMap.plan.roads.filter(
        (road: { tier: string; id: string }) =>
          road.tier === 'local' || road.id.startsWith('collector-auto-'),
      ),
    ).toHaveLength(streets.stats.generated);

    expect(
      (await fetch(base + '/events', { headers: { Origin: 'https://example.org' } })).status,
    ).toBe(403);
    const stream = await fetch(base + '/events', {
      headers: { Origin: 'http://localhost:5173' },
      signal: cancel.signal,
    });
    expect(stream.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const reader = stream.body!.getReader();
    async function receive(): Promise<number> {
      let text = '';
      const decoder = new TextDecoder();
      while (!text.match(/data: .*\n\n/)) {
        const { value, done } = await reader.read();
        if (done) {
          throw new Error('SSE ended');
        }
        text += decoder.decode(value, { stream: true });
      }
      return JSON.parse(text.split('data: ')[1]!).roads[0].lanes;
    }

    expect(JSON.parse(await run('push', 'edited.json', '--port', port)).listeners).toBe(1);
    expect(await receive()).toBe(8);
    await run('push', 'base.json', '--port', port);
    expect(await receive()).toBe(plan.roads[0]!.lanes);

    const matching = await fetch(base + '/events?mapId=' + map.mapId, { signal: cancel.signal });
    const other = await fetch(base + '/events?mapId=other-city', { signal: cancel.signal });
    const targeted = JSON.parse(await run('push', 'web.json', '--port', port));
    expect(targeted).toMatchObject({ listeners: 2, skipped: 1, mapId: map.mapId });
    const { value } = await other.body!.getReader().read();
    expect(value?.length).toBeGreaterThan(0);

    const replay = await fetch(base + '/events?mapId=unrelated', { signal: cancel.signal });
    const replayReader = replay.body!.getReader();
    let mismatch = '';
    while (!mismatch.includes('data: ')) {
      mismatch += new TextDecoder().decode((await replayReader.read()).value);
    }
    expect(mismatch).toContain('event: map-mismatch');
    expect(mismatch).not.toContain(plan.title);
    expect(matching.status).toBe(200);
    await expect(
      run('push', 'web.json', '--port', port, '--map-id', 'different'),
    ).rejects.toThrow();
    expect(
      JSON.parse(await run('push', 'base.json', '--port', port, '--map-id', map.mapId)),
    ).toMatchObject({ listeners: 2, skipped: 2 });
  } finally {
    cancel.abort();
    server.close();
    server.closeAllConnections();
    await rm(cwd, { recursive: true, force: true });
  }
}, 60000);
