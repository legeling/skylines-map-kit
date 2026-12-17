import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, it } from 'vitest';
import { bridge } from '../tools/bridge';
import { SAMPLE_PRESETS } from '../src/core/presets';
import { officialMaps } from '../src/content/atlas/official';
import { locations } from '../src/content/atlas/locations';
import { validatePlan } from '../src/core/schema';

const bin = resolve('bin/smp.mjs');
const plan = SAMPLE_PRESETS[0]!.plan;
async function inspect(file: string, size: number, transparent: boolean): Promise<void> {
  const png = await readFile(file);
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect([png.readUInt32BE(16), png.readUInt32BE(20), png[25]]).toEqual([size, size, 6]);
  const img = await loadImage(png);
  const ctx = createCanvas(size, size).getContext('2d');
  ctx.drawImage(img, 0, 0);
  const pixel = (x: number, y: number): number =>
    ctx.getImageData(Math.floor((x * size) / 1000), Math.floor((y * size) / 1000), 1, 1).data[3]!;
  expect(pixel(10, 10)).toBe(transparent ? 0 : 255);
  expect(pixel(260, 185)).toBeGreaterThan(0);
  if (transparent) expect(pixel(180, 320)).toBe(0);
}
it('rejects duplicate IDs, fractional lanes, unknown fields and unsupported versions', () => {
  for (const bad of [
    { schemaVersion: '2' },
    { typo: 0 },
    { roads: [plan.roads[0], plan.roads[0]] },
    { roads: [{ ...plan.roads[0], lanes: 1.5 }] },
  ])
    expect(() => validatePlan({ ...plan, ...bad })).toThrow();
});
it('runs CLI and all stdio tools against real files, Skia and SSE', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'smp-'));
  const run = async (...args: string[]): Promise<string> =>
    (await promisify(execFile)(process.execPath, [bin, ...args], { cwd })).stdout;
  const server = bridge().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  const port = String(address.port),
    base = 'http://127.0.0.1:' + port;
  const client = new Client({ name: 'integration', version: '1' });
  const cancel = new AbortController();
  try {
    await run('sample', '--out', 'base.json');
    expect(JSON.parse(await run('validate', 'base.json')).valid).toBe(true);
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
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [bin, 'mcp', '--port', port, '--root', cwd],
      }),
    );
    const called = new Set<string>();
    const call = async (
      name: string,
      args: Record<string, unknown>,
      ok = true,
    ): Promise<string> => {
      called.add(name);
      const reply = await client.callTool({ name, arguments: args });
      expect(Boolean(reply.isError), JSON.stringify(reply.content).slice(0, 250)).toBe(!ok);
      return (reply.content as { text: string }[])[0]!.text;
    };
    const tools = await client.listTools();
    expect(JSON.parse(await call('planning_spec', {})).schema.type).toBe('object');
    const list = JSON.parse(await call('city_template', {}));
    expect(list.map((p: { id: string }) => p.id)).toEqual(
      [...SAMPLE_PRESETS, ...officialMaps, ...locations].map((p) => p.id),
    );
    expect(JSON.parse(await run('catalog'))).toEqual(list);
    const reference = JSON.parse(
      await call('city_template', { id: 'cs2-river-delta', out: 'delta.json' }),
    );
    expect(reference.mapId).toBe('sheet-cs2-river-delta');
    expect(reference.plan.roads).toEqual([]);
    await call('map_export', { file: 'delta.json', out: 'unavailable.png', mode: 'height' }, false);
    await run('template', '--preset', 'cs1-two-rivers', '--out', 'rivers.json');
    const classic = JSON.parse(await readFile(join(cwd, 'rivers.json'), 'utf8'));
    expect(classic).toMatchObject({
      mapId: 'sheet-cs1-two-rivers',
      plan: { gameVersion: 'cs1' },
      terrainMode: 'diagram',
    });
    expect(classic.geojson.featureCount).toBeGreaterThan(0);
    const entry = JSON.parse(await call('city_template', { id: 'xiamen', out: 'xiamen.json' }));
    expect(entry.mapId).toBe('srtm-xiamen');
    const built = JSON.parse(
      await call('map_export', { file: 'xiamen.json', out: 'xiamen.zip', mode: 'kit' }),
    );
    expect(built.manifest).toMatchObject({
      side: 4096,
      game: 'cs2',
      bitDepth: 16,
      waterLevelM: 64,
    });
    expect(JSON.parse(await run('map-check', 'xiamen.zip'))).toEqual(built.manifest);
    await run('map-import', 'xiamen.zip', '--out', 'roundtrip.json');
    expect(
      (await readFile(join(cwd, 'xiamen.json'))).equals(
        await readFile(join(cwd, 'roundtrip.json')),
      ),
    ).toBe(true);
    await run('template', '--preset', 'kobe', '--empty', '--out', 'kobe.json');
    await run('map-export', 'kobe.json', '--out', 'kobe.zip');
    const imported = JSON.parse(
      await call('map_export', { file: 'kobe.zip', mode: 'restore', out: 'kobe-roundtrip.json' }),
    );
    expect(imported.manifest).toMatchObject({ side: 1081, game: 'cs1', waterLevelM: 40 });
    expect(Object.keys(imported.manifest.files)).toEqual([
      'heightmap.png',
      'project.json',
      'README.txt',
    ]);
    await call('map_export', { file: 'kobe.json', mode: 'world', out: 'invalid.png' }, false);
    await call('map_export', { file: 'kobe.json', mode: 'height', out: 'kobe.png' });
    const kobe = await readFile(join(cwd, 'kobe.png'));
    expect([kobe.readUInt32BE(16), kobe[24], kobe[25]]).toEqual([1081, 16, 0]);
    await call('map_export', { file: 'kobe.json', mode: 'height', out: 'kobe.png' }, false);
    await call('city_template', { id: list[0].id, out: 'web.json' });
    const map = JSON.parse(
      await call('pack_bundle', { kind: 'map', file: 'web.json', out: 'map.json' }),
    );
    expect(map.features).toBe(2);
    expect(JSON.parse(await run('bundle-check', 'map.json')).mapId).toBe(map.mapId);
    await run('unpack', 'map.json', '--out', 'terrain.json');
    expect(JSON.parse(await call('read_map', { file: 'terrain.json' })).plan.roads).toHaveLength(0);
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
    const summary = JSON.parse(await call('unpack_bundle', { file: 'out.json' }));
    expect(summary.valid).toBe(true);
    expect(summary.layers).toEqual([{ id: 'highways', opacity: 1 }]);
    await call('unpack_bundle', { file: 'out.json', base: 'terrain.json', out: 'restored.json' });
    const restored = JSON.parse(await call('read_map', { file: 'restored.json' }));
    expect(restored.plan.zones).toHaveLength(0);
    expect(restored.mapId).toBe(map.mapId);
    await call('unpack_bundle', { file: 'out.json', layer: 'highways', out: 'layer.png' });
    await inspect(join(cwd, 'layer.png'), 4096, true);
    await call('pack_bundle', {
      file: 'web.json',
      kind: 'overlay',
      out: 'layer.json',
      size: 2048,
      layers: ['zones', 'notes'],
    });
    await run('unpack', 'layer.json', '--out', 'zones.json');
    expect(JSON.parse(await call('read_map', { file: 'zones.json' })).plan.zones).toHaveLength(
      plan.zones.length,
    );
    await call('unpack_bundle', { file: 'out.json', layer: 'notes', out: 'absent.png' }, false);
    await call('pack_bundle', { kind: 'map', file: 'base.json', out: 'empty.json' }, false);
    await expect(
      run('pack-overlay', 'web.json', '--out', 'new.json', '--layers', 'terrain'),
    ).rejects.toThrow();
    expect(JSON.parse(await call('analyze_geojson', { file: 'water.geojson' })).featureCount).toBe(
      1,
    );
    expect(JSON.parse(await call('inspect_terrain', { file: 'overlay.png' })).width).toBe(4096);
    await call('read_map', { file: resolve('package.json') }, false);
    await call('validate_plan', { plan: { ...plan, schemaVersion: '4' } }, false);
    await call('validate_plan', { plan });
    await call('write_plan', { plan, out: 'city.json' });
    await call('write_plan', { plan, out: 'city.json' }, false);
    const file = 'edited.json';
    await call('patch_plan', {
      file: 'city.json',
      out: file,
      ops: [{ group: 'roads', action: 'update', id: 'hw-north', changes: { lanes: 8 } }],
    });
    expect(JSON.parse(await call('read_map', { file })).plan.roads[0].lanes).toBe(8);
    await call('render_png', {
      file,
      out: 'roads.png',
      mode: 'cs2',
      size: 4096,
      layers: ['highways'],
    });
    await inspect(join(cwd, 'roads.png'), 4096, true);
    await call('render_png', {
      file,
      out: 'poster.png',
      mode: 'showcase',
      geo: 'water.geojson',
      image: 'overlay.png',
    });
    await inspect(join(cwd, 'poster.png'), 2048, false);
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
        if (done) throw new Error('SSE ended');
        text += decoder.decode(value, { stream: true });
      }
      return JSON.parse(text.split('data: ')[1]!).roads[0].lanes;
    }
    expect(JSON.parse(await call('push_plan', { file })).listeners).toBe(1);
    expect(await receive()).toBe(8);
    await run('push', 'base.json', '--port', port);
    expect(await receive()).toBe(plan.roads[0]!.lanes);
    expect(tools.tools.length).toBe(13);
    const matching = await fetch(base + '/events?mapId=' + map.mapId, { signal: cancel.signal });
    const other = await fetch(base + '/events?mapId=other-city', { signal: cancel.signal });
    const targeted = JSON.parse(await call('push_plan', { file: 'web.json' }));
    expect(targeted).toMatchObject({ listeners: 2, skipped: 1, mapId: map.mapId });
    const { value } = await other.body!.getReader().read();
    expect(value?.length).toBeGreaterThan(0);
    const replay = await fetch(base + '/events?mapId=unrelated', { signal: cancel.signal });
    const replayReader = replay.body!.getReader();
    let mismatch = '';
    while (!mismatch.includes('data: '))
      mismatch += new TextDecoder().decode((await replayReader.read()).value);
    expect(mismatch).toContain('event: map-mismatch');
    expect(mismatch).not.toContain(plan.title);
    expect(matching.status).toBe(200);
    await call('push_plan', { file: 'web.json', mapId: 'different' }, false);
    expect(
      JSON.parse(await run('push', 'base.json', '--port', port, '--map-id', map.mapId)),
    ).toMatchObject({ listeners: 2, skipped: 2 });
    expect([...called].sort()).toEqual(tools.tools.map((t) => t.name).sort());
  } finally {
    cancel.abort();
    server.close();
    server.closeAllConnections();
    await client.close();
    await rm(cwd, { recursive: true, force: true });
  }
}, 60000);
