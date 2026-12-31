import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { login } from '../src/cli/publish';
import { buildRelief } from '../src/core/planning/analyze';
import { renderShowcasePoster } from '../src/core/poster-renderer';
import { blankPlan, newProject } from '../src/core/projects';
import { SAMPLE_PRESETS } from '../src/core/presets';
import { encodeWaterMask } from '../src/core/survey';
import type { Project } from '../src/core/schema';
import type { MapPlan } from '../src/types/planner';
import { heightProject } from './height-project';

const fixture = Object.freeze({
  bin: resolve('src/cli/bin.mjs'),
  host: '127.0.0.1',
  port: 0,
  code: 'smpc_local_test',
  token: 'only-for-mock-worker',
  tokenId: 'local-id',
  expiresAt: 2_000_000_000_000,
  user: { publicId: 'user-id', nickname: '江岸' },
  shareId: '河谷/1',
  shareUrl: 'https://example.org/plan/river',
  fileMode: 0o600,
  dirMode: 0o700,
  permissions: 0o777,
  renderSide: 2048,
  side: 800,
  width: 1600,
  height: 900,
  webpPrefix: 'data:image/webp;base64,',
  webpQuality: 78,
  maskSide: 2,
  wetCells: Uint8Array.of(1, 0, 0, 0),
  railway: [
    { x: 100, y: 600 },
    { x: 900, y: 800 },
  ],
  timeoutMs: 20_000,
  loginTimeoutMs: 5 * 60 * 1000,
  ok: 200,
  invalid: 400,
  unauthorized: 401,
  notFound: 404,
  failure: 1,
  success: 0,
});
interface Call {
  method?: string;
  path?: string;
  authorized: boolean;
  body: Record<string, unknown>;
}
interface Output {
  code: number | string;
  stdout: string;
  stderr: string;
}
let server: Server;
let root: string;
let config: string;
let auth: string;
let origin: string;
let env: NodeJS.ProcessEnv;
let revoked: boolean;
let shareUrl: string | undefined;
let calls: Call[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'smp-publish-'));
  config = join(root, 'config');
  auth = join(config, 'auth.json');
  revoked = false;
  shareUrl = undefined;
  calls = [];
  server = createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      raw += chunk;
    }
    const body = JSON.parse(raw || '{}');
    const authorized = req.headers.authorization === 'Bearer ' + fixture.token;
    calls.push({ method: req.method, path: req.url, authorized, body });
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/auth/cli/exchange' && req.method === 'POST') {
      if (body.code !== fixture.code) {
        res.writeHead(fixture.invalid).end(fixture.token);
        return;
      }
      const { token, tokenId, expiresAt, user } = fixture;
      res.end(JSON.stringify({ token, tokenId, expiresAt, user }));
      return;
    }
    if (revoked || !authorized) {
      res.writeHead(fixture.unauthorized).end(fixture.token);
      return;
    }
    if (req.method === 'GET' && req.url === '/api/auth/me') {
      res.end(
        JSON.stringify({
          authenticated: true,
          user: { ...fixture.user, nickname: '江岸在线', token: fixture.token },
        }),
      );
      return;
    }
    if (req.method === 'POST' && req.url === '/api/auth/cli/logout') {
      revoked = true;
      res.end();
      return;
    }
    if (req.method === 'POST' && req.url === '/api/shares') {
      res.end(
        JSON.stringify({ id: fixture.shareId, title: body.title, shareUrl, token: fixture.token }),
      );
      return;
    }
    if (req.method === 'PUT' && req.url?.startsWith('/api/plans/')) {
      res.end(
        JSON.stringify({
          id: decodeURIComponent(req.url.split('/').pop()!),
          revision: body.revision + 1,
        }),
      );
      return;
    }
    res.writeHead(fixture.notFound).end();
  });
  server.listen(fixture.port, fixture.host);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('模拟官网未获取到端口');
  }
  origin = 'http://' + fixture.host + ':' + address.port;
  env = { ...process.env, SMP_CONFIG_DIR: config, SMP_ORIGIN: origin + '///' };
});

afterEach(async () => {
  if (server.listening) {
    await server[Symbol.asyncDispose]();
  }
  await rm(root, { recursive: true, force: true });
});

/**
 * 在隔离目录运行命令，检查实际退出码以及标准输出和错误流里的敏感信息。
 * @throws 进程执行失败或输出包含凭据时抛出错误。
 */
async function run(...args: string[]): Promise<Output> {
  const output = await new Promise<Output>((done) => {
    execFile(
      process.execPath,
      [fixture.bin, ...args],
      { cwd: root, env, timeout: fixture.timeoutMs },
      (error, stdout, stderr) => {
        if (error) {
          done({ code: error.code ?? error.signal ?? 'failed', stdout, stderr });
          return;
        }
        done({ code: fixture.success, stdout, stderr });
      },
    );
  });
  expect(output.stdout + output.stderr).not.toContain(fixture.token);
  expect(output.stdout + output.stderr).not.toContain(fixture.code);
  return output;
}

/**
 * 运行手动码登录，后续请求必须使用本地凭据。
 * @throws 登录失败或输出异常时抛出错误。
 */
async function signIn(): Promise<void> {
  const output = await run('login', '--code', fixture.code);
  expect(output.code).toBe(fixture.success);
  expect(output.stdout).toContain(fixture.user.nickname);
}

/**
 * 验证上传的 WebP 可被真实解码且长宽符合预期。
 * @throws 封面格式错误或解码失败时抛出错误。
 */
async function checkCover(body: Call['body'], height: number): Promise<Buffer> {
  const data = String(body.coverDataUrl);
  expect(data.startsWith(fixture.webpPrefix)).toBe(true);
  const bytes = Buffer.from(data.slice(fixture.webpPrefix.length), 'base64');
  expect(bytes.toString('latin1')).toMatch(/^RIFF[\s\S]{4}WEBP/);
  const image = await loadImage(bytes);
  expect([image.width, image.height]).toEqual([fixture.side, height]);
  return bytes;
}

/**
 * 模拟网页端只传已解码的地形和原始矢量，与 CLI 上传的 WebP 逐字节对照。
 * @throws 地形解码、建筑制图或 WebP 编码失败时透传错误。
 */
async function webCover(plan: MapPlan, project?: Project): Promise<Buffer> {
  const source = createCanvas(fixture.renderSide, fixture.renderSide);
  const sourceCtx = source.getContext('2d') as unknown as CanvasRenderingContext2D;
  let relief = null;
  if (project) {
    relief = buildRelief(project);
  }
  renderShowcasePoster(sourceCtx, plan, {
    size: fixture.renderSide,
    sheet: 'plan',
    relief,
    geojsonOverlay: project?.geojson ?? null,
  });
  const canvas = createCanvas(fixture.side, fixture.side);
  const targetCtx = canvas.getContext('2d');
  targetCtx.imageSmoothingEnabled = true;
  targetCtx.imageSmoothingQuality = 'high';
  targetCtx.drawImage(source, 0, 0, fixture.side, fixture.side);
  return canvas.encode('webp', fixture.webpQuality);
}

it(
  '未登录时提供明确指引，JSON 返回官网源，发布前不读取文件或联网',
  async () => {
    const help = await run('--help');
    for (const name of ['login', 'whoami', 'publish', 'logout']) {
      expect(help.stdout).toContain(name + ' ');
    }
    const identity = await run('whoami');
    expect(identity.code).toBe(fixture.failure);
    expect(identity.stderr).toContain('尚未登录官网，运行 `smp login` 即可在浏览器一键登录');
    expect(JSON.parse((await run('whoami', '--json')).stdout)).toEqual({
      authenticated: false,
      origin,
    });
    const publish = await run('publish', 'missing.json');
    expect(publish.code).toBe(fixture.failure);
    expect(publish.stderr).toContain('尚未登录官网，请先运行 `smp login` 登录后再发布。');
    delete env.SMP_ORIGIN;
    expect(JSON.parse((await run('whoami', '--json')).stdout).origin).toBe(
      'https://skylines.lingxiaotian.com',
    );
    expect(calls).toEqual([]);
  },
  fixture.timeoutMs,
);

it(
  '手动码换取私有凭据，按源隔离，在线核实身份并吊销',
  async () => {
    await signIn();
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/auth/cli/exchange',
        authorized: false,
        body: { code: fixture.code },
      },
    ]);
    if (process.platform !== 'win32') {
      expect((await stat(config)).mode & fixture.permissions).toBe(fixture.dirMode);
      expect((await stat(auth)).mode & fixture.permissions).toBe(fixture.fileMode);
    }
    expect(JSON.parse(await readFile(auth, 'utf8'))).toEqual({
      [origin]: {
        token: fixture.token,
        tokenId: fixture.tokenId,
        ...fixture.user,
        expiresAt: fixture.expiresAt,
        savedAt: expect.any(Number),
      },
    });
    const other = 'https://example.org';
    expect(JSON.parse((await run('whoami', '--json', '--origin', other + '/')).stdout)).toEqual({
      authenticated: false,
      origin: other,
    });
    const identity = await run('whoami');
    expect(identity.stdout).toContain('江岸在线');
    expect(identity.stdout).toContain(fixture.user.publicId);
    expect(identity.stdout).toContain(origin);
    expect(JSON.parse((await run('whoami', '--json')).stdout)).toEqual({
      authenticated: true,
      origin,
      user: { ...fixture.user, nickname: '江岸在线' },
    });
    expect((await run('logout', '--origin', origin + '/')).stdout).toContain('已退出');
    expect(calls.at(-1)).toMatchObject({
      method: 'POST',
      path: '/api/auth/cli/logout',
      authorized: true,
    });
    expect(revoked).toBe(true);
    await expect(stat(auth)).rejects.toMatchObject({ code: 'ENOENT' });
  },
  fixture.timeoutMs,
);

it(
  '登录回调拒绝错误方法、路径及 state，正确授权后才落盘并关闭端口',
  async () => {
    const child = spawn(process.execPath, [fixture.bin, 'login', '--no-browser'], {
      cwd: root,
      env,
      timeout: fixture.timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    let output = '';
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    try {
      let start: URL | undefined;
      for await (const line of lines) {
        output += line;
        if (line.startsWith(origin)) {
          start = new URL(line);
          break;
        }
      }
      expect(output).toContain('首次使用会引导注册/登录浮游账号，确认授权后自动完成');
      expect(start?.pathname).toBe('/');
      const [hashPath, hashQuery] = (start?.hash ?? '').split('?');
      expect(hashPath).toBe('#/account');
      const hashParams = new URLSearchParams(hashQuery);
      const state = hashParams.get('cli_state');
      expect(state).toMatch(/^[0-9a-f]{32}$/);
      const base = 'http://' + fixture.host + ':' + hashParams.get('cli_port');
      const callback = base + '/callback?code=' + fixture.code + '&state=';
      expect((await fetch(base + '/wrong')).status).toBe(fixture.notFound);
      expect((await fetch(callback + state, { method: 'POST' })).status).toBe(fixture.notFound);
      expect((await fetch(callback + 'incorrect')).status).toBe(fixture.invalid);
      expect(calls).toHaveLength(0);
      const response = await fetch(callback + state);
      expect(response.status).toBe(fixture.ok);
      expect(await response.text()).toContain('授权成功，请返回终端继续');
      expect((await closed)[0]).toBe(fixture.success);
      expect(output).not.toContain(fixture.token);
      expect(calls.map((call) => call.body)).toEqual([{ code: fixture.code }]);
      expect(JSON.parse(await readFile(auth, 'utf8'))[origin].nickname).toBe(fixture.user.nickname);
      await expect(fetch(callback + state)).rejects.toThrow();
    } finally {
      lines.close();
      if (child.exitCode === null) {
        child.kill();
      }
      await closed;
    }
  },
  fixture.timeoutMs,
);

it(
  '拒绝错误授权码，401 提示重新登录，离线退出也清理本地文件',
  async () => {
    expect((await run('login', '--code', 'bad')).code).toBe(fixture.failure);
    await expect(stat(auth)).rejects.toMatchObject({ code: 'ENOENT' });
    await signIn();
    revoked = true;
    const identity = await run('whoami');
    expect(identity.code).toBe(fixture.failure);
    expect(identity.stderr).toContain('重新运行 `smp login`');
    expect(JSON.parse((await run('whoami', '--json')).stdout)).toEqual({
      authenticated: false,
      origin,
    });
    await server[Symbol.asyncDispose]();
    const logout = await run('logout');
    expect(logout.code).toBe(fixture.success);
    expect(logout.stderr).toContain('未能确认');
    await expect(stat(auth)).rejects.toMatchObject({ code: 'ENOENT' });
  },
  fixture.timeoutMs,
);

it(
  '发布纯规划，自动生成方形 WebP，缺省链接按 ID 编码',
  async () => {
    await signIn();
    const plan = { ...SAMPLE_PRESETS[0]!.plan, officialMapId: 'cs2-river-delta' };
    await writeFile(join(root, 'river.smp.json'), JSON.stringify(plan));
    const output = await run('publish', 'river.smp.json');
    expect(output.code).toBe(fixture.success);
    expect(output.stdout).toContain(plan.title);
    expect(output.stdout).toContain(origin + '/#/showcase/' + encodeURIComponent(fixture.shareId));
    expect(output.stdout).toContain('已同步上线，在游戏伴侣 Mod 内按地图名即可搜到');
    const call = calls.at(-1)!;
    expect(call).toMatchObject({ method: 'POST', path: '/api/shares', authorized: true });
    expect(call.body).toEqual({
      plan,
      title: plan.title,
      summary: plan.summary,
      game: plan.gameVersion,
      officialMapId: plan.officialMapId,
      mapName: '河谷三角洲',
      style: expect.any(String),
      coverDataUrl: expect.any(String),
    });
    const bytes = await checkCover(call.body, fixture.side);
    expect(bytes.equals(await webCover(plan))).toBe(true);
  },
  fixture.timeoutMs,
);

it(
  '完整工程的封面使用本地高程、水域掩膜和原版铁路，公开接口只收到规划与成图',
  async () => {
    await signIn();
    const project = heightProject('cs2', true);
    project.landscape!.survey = {
      waterMask: encodeWaterMask(fixture.maskSide, fixture.wetCells),
    };
    project.geojson!.lines.push({
      kind: 'road',
      transport: 'rail',
      points: fixture.railway,
    });
    project.geojson!.featureCount++;
    await writeFile(join(root, 'valley.json'), JSON.stringify(project));

    const output = await run('publish', 'valley.json', '--json');
    expect(output.code).toBe(fixture.success);
    const { body } = calls.at(-1)!;
    const { plan } = project;
    expect(body).toEqual({
      title: plan.title,
      summary: plan.summary,
      mapName: project.projectName,
      game: plan.gameVersion,
      style: 'balanced',
      plan,
      coverDataUrl: expect.any(String),
    });
    expect(JSON.stringify(body)).not.toContain(project.terrain!);
    const bytes = await checkCover(body, fixture.side);
    expect(bytes.equals(await webCover(plan, project))).toBe(true);
    expect(bytes.equals(await webCover(plan))).toBe(false);
  },
  fixture.timeoutMs,
);

it(
  '从工程识别官方地图，接受参数和 PNG 封面，JSON 使用官网返回的链接',
  async () => {
    await signIn();
    shareUrl = fixture.shareUrl;
    const project = newProject('cs1', '河岸', null, 'diagram', null, 'sheet-cs1-two-rivers');
    await writeFile(join(root, 'project.json'), JSON.stringify(project));
    const canvas = createCanvas(fixture.width, fixture.height);
    await writeFile(join(root, 'cover.png'), await canvas.encode('png'));
    const output = await run(
      'publish',
      'project.json',
      '--title',
      '新城',
      '--map-name',
      '河口',
      '--summary',
      '河口片区',
      '--style',
      '滨水',
      '--cover',
      'cover.png',
      '--json',
    );
    expect(JSON.parse(output.stdout)).toEqual({ id: fixture.shareId, title: '新城', shareUrl });
    const { body } = calls.at(-1)!;
    expect(body).toEqual({
      title: '新城',
      mapName: '河口',
      summary: '河口片区',
      style: '滨水',
      game: 'cs1',
      officialMapId: 'cs1-two-rivers',
      plan: project.plan,
      coverDataUrl: expect.any(String),
    });
    await checkCover(body, (fixture.height * fixture.side) / fixture.width);
  },
  fixture.timeoutMs,
);

it(
  '私有保存使用包装文件版本和指定 ID，无绘图库时省略封面，缺省 ID 自动生成',
  async () => {
    await signIn();
    env.NAPI_RS_NATIVE_LIBRARY_PATH = join(root, 'missing.node');
    const plan = blankPlan('cs1', '河口新城');
    const wrapper = { plan, mapName: '双河', revision: 7, officialMapId: 'cs1-two-rivers' };
    await writeFile(join(root, 'wrapped.json'), JSON.stringify(wrapper));
    const id = '私有/方案';
    const output = await run('publish', 'wrapped.json', '--draft', '--plan-id', id, '--json');
    expect(output.code).toBe(fixture.success);
    expect(JSON.parse(output.stdout)).toEqual({
      id,
      revision: wrapper.revision + 1,
      title: plan.title,
      draft: true,
    });
    expect(calls.at(-1)).toEqual({
      method: 'PUT',
      path: '/api/plans/' + encodeURIComponent(id),
      authorized: true,
      body: { ...wrapper, game: 'cs1', name: plan.title },
    });
    await writeFile(join(root, 'plan.json'), JSON.stringify(plan));
    const created = await run('publish', 'plan.json', '--draft');
    expect(created.stdout).toContain('已保存私有方案');
    expect(created.stdout).not.toContain('showcase');
    expect(calls.at(-1)?.path).toMatch(/^\/api\/plans\/[a-f0-9]{32}$/);
    expect(calls.at(-1)?.body.revision).toBe(0);
  },
  fixture.timeoutMs,
);

it(
  '无效规划或指定封面出错时不上传，不把私有方案误发到广场',
  async () => {
    await signIn();
    const plan = blankPlan('cs2', '旧城');
    await writeFile(join(root, 'bad.json'), JSON.stringify({ plan: { ...plan, typo: true } }));
    await writeFile(join(root, 'ok.json'), JSON.stringify(plan));
    expect((await run('publish', 'bad.json')).code).toBe(fixture.failure);
    expect((await run('publish', 'ok.json', '--cover', 'missing.png')).code).toBe(fixture.failure);
    expect((await run('publish', 'ok.json', '--plan-id', 'private')).code).toBe(fixture.failure);
    expect(calls.map((call) => call.path)).toEqual(['/api/auth/cli/exchange']);
  },
  fixture.timeoutMs,
);

it('五分钟内未收到回调会超时，并释放监听端口', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const printed = vi.spyOn(console, 'log');
  try {
    const start = new Promise<URL>((resolve) => {
      printed.mockImplementation((line: string) => {
        if (line.startsWith(origin)) {
          resolve(new URL(line));
        }
      });
    });
    const pending = expect(login(origin, undefined, true)).rejects.toThrow('登录超时');
    const port = (await start).searchParams.get('port');
    vi.advanceTimersByTime(fixture.loginTimeoutMs);
    await pending;
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    await expect(fetch('http://' + fixture.host + ':' + port + '/callback')).rejects.toThrow();
    expect(calls).toEqual([]);
  } finally {
    printed.mockRestore();
    vi.useRealTimers();
  }
});

it(
  '更新和退出一个官网源时保留另一个源的凭据',
  async () => {
    await signIn();
    const other = origin.replace(fixture.host, 'localhost');
    const login = await run('login', '--origin', other + '/', '--code', fixture.code);
    expect(login.code).toBe(fixture.success);
    const stored = JSON.parse(await readFile(auth, 'utf8'));
    expect(Object.keys(stored).sort()).toEqual([origin, other].sort());
    expect((await run('logout', '--origin', other)).code).toBe(fixture.success);
    expect(JSON.parse(await readFile(auth, 'utf8'))).toEqual({ [origin]: stored[origin] });
  },
  fixture.timeoutMs,
);
