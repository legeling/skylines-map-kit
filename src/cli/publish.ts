import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { gameMap, referenceMap } from '../content/atlas/official';
import { renderArchitecturalPlan } from '../core/architectural-plan';
import { SAMPLE_PRESET_META } from '../core/preset-index';
import { newIdentity } from '../core/projects';
import { planSchema, projectSchema, type Project } from '../core/schema';
import type { MapPlan, PlanningStyle } from '../types/planner';
import type { Files } from './files';

const site = Object.freeze({
  origin: 'https://skylines.lingxiaotian.com',
  hostname: '127.0.0.1',
  randomPort: 0,
  stateBytes: 16,
  loginTimeoutMs: 5 * 60 * 1000,
  directory: 'skylines-map-kit',
  authFile: 'auth.json',
  directoryMode: 0o700,
  fileMode: 0o600,
  initialRevision: 0,
  coverRenderSide: 2048,
  coverSide: 800,
  webpHeaderBytes: 12,
  webpQuality: 78,
  webpPrefix: 'data:image/webp;base64,',
  expired: '官网登录已失效，请重新运行 `smp login`。',
});
const status = Object.freeze({
  ok: 200,
  badRequest: 400,
  unauthorized: 401,
  notFound: 404,
  failed: 500,
});

const text = z.string().trim().nonempty();
const userSchema = z.object({ publicId: text, nickname: text });
const exchangeSchema = z.object({
  token: text.regex(/^[\x21-\x7e]+$/),
  tokenId: text,
  expiresAt: z.number(),
  user: userSchema,
});
const credentialsSchema = z.record(
  z.string(),
  exchangeSchema.omit({ user: true }).extend({ ...userSchema.shape, savedAt: z.number() }),
);
type Credentials = z.infer<typeof credentialsSchema>;

/**
 * 只使用 HTTP(S) 源作为凭据键和 API 根地址，避免把令牌发往不同的主机。
 * @throws 官网地址含路径、用户信息或协议不合法时抛出错误。
 */
function website(input = process.env.SMP_ORIGIN || site.origin): string {
  const source = input.trim().replace(/\/+$/, '');
  if (!URL.canParse(source)) {
    throw new Error('请提供有效的官网源地址，例如 ' + site.origin);
  }
  const url = new URL(source);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    /["%]/.test(url.host)
  ) {
    throw new Error('请提供有效的官网源地址，例如 ' + site.origin);
  }
  return url.origin;
}

/**
 * 按系统约定选择专用配置目录，显式目录可用于隔离不同的登录环境。
 * @throws 无法确定用户主目录时抛出系统错误。
 */
function configDir(): string {
  if (process.env.SMP_CONFIG_DIR) {
    return process.env.SMP_CONFIG_DIR;
  }
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), site.directory);
  }
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), site.directory);
}

/**
 * 读取各官网源的凭据，不把可能含令牌的解析错误输出到终端。
 * @throws 文件不可读或格式损坏时停止操作，保留原文件。
 */
async function readCredentials(): Promise<Credentials> {
  const path = join(configDir(), site.authFile);
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw error;
  }
  try {
    return credentialsSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error('登录凭据格式错误，请检查 ' + path);
  }
}

/**
 * 在私有目录内原子替换凭据，最后一个账号退出时移除文件。
 * @throws 目录权限设置、写入或替换失败时抛出系统错误。
 */
async function saveCredentials(credentials: Credentials): Promise<void> {
  const directory = configDir();
  const path = join(directory, site.authFile);
  if (!Object.keys(credentials).length) {
    await rm(path, { force: true });
    return;
  }
  await mkdir(directory, { recursive: true, mode: site.directoryMode });
  if (process.platform !== 'win32') {
    await chmod(directory, site.directoryMode);
  }
  const temp = path + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(credentials), { flag: 'wx', mode: site.fileMode });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

/**
 * 调用官网接口，禁止重定向，错误只报告状态码，不回显响应正文或认证头。
 * @throws 请求失败、身份失效或服务器拒绝请求时抛出错误。
 */
async function request(
  url: string,
  method: 'GET' | 'POST' | 'PUT',
  token?: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const headers = new Headers();
  if (token) {
    headers.set('Authorization', 'Bearer ' + token);
  }
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(url, {
    method,
    headers,
    body: JSON.stringify(body),
    signal,
    redirect: 'error',
  });
  if (!response.ok && !(method === 'GET' && response.status === status.unauthorized)) {
    await response.body?.cancel();
    if (token && response.status === status.unauthorized) {
      throw new Error(site.expired);
    }
    throw new Error('官网请求失败（HTTP ' + response.status + '）');
  }
  return response;
}

/**
 * 仅提取接口约定的字段，丢弃非预期内容。
 * @throws 响应不是合法 JSON 或缺失必需字段时抛出错误。
 */
async function result<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  try {
    return schema.parse(await response.json());
  } catch {
    throw new Error('官网返回的数据格式不正确。');
  }
}

/**
 * 交换一次性授权码，确认凭据落盘后才报告登录成功。
 * @throws 授权码无效、请求失败或本地凭据不可写时抛出错误。
 */
async function exchange(origin: string, code: string, signal?: AbortSignal): Promise<void> {
  const response = await request(
    origin + '/api/auth/cli/exchange',
    'POST',
    undefined,
    { code },
    signal,
  );
  const { user, ...credential } = await result(response, exchangeSchema);
  const credentials = await readCredentials();
  signal?.throwIfAborted();
  credentials[origin] = { ...credential, ...user, savedAt: Date.now() };
  await saveCredentials(credentials);
  console.log('已登录官网，欢迎 ' + user.nickname + '！');
}

/**
 * 使用系统默认浏览器打开官网，失败时用户仍可复制终端里的链接。
 * @throws 无，打开失败静默忽略。
 */
function openBrowser(url: string): void {
  let command = 'xdg-open';
  let args = [url];
  if (process.platform === 'darwin') {
    command = 'open';
  } else if (process.platform === 'win32') {
    command = 'cmd';
    args = ['/d', '/c', 'start', '""', '"' + url + '"'];
  }
  try {
    const child = spawn(command, args, { stdio: 'ignore', windowsVerbatimArguments: true });
    child.on('error', () => {}).unref();
  } catch {
    // 链接已打印，用户可在浏览器手动打开。
  }
}

const successPage = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>天际线规划器 · 授权成功</title>
<style>body{margin:0;display:grid;place-items:center;min-height:100vh;background:#eff7f5;
color:#174642;font:1rem system-ui,sans-serif}main{text-align:center;padding:2rem}
h1{font-size:1.5rem}p{color:#416561}</style>
<main><h1>授权成功，请返回终端继续</h1><p>你可以关闭此页面了。</p></main></html>`;

/**
 * 拒绝非本机、错误或重复的回调，错误请求不会中断合法用户的登录。
 * @throws 服务器出错或等待授权超时时抛出错误。
 */
function waitForCallback(
  server: Server,
  state: string,
  signal: AbortSignal,
): Promise<{ code: string; response: ServerResponse }> {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    server.once('error', reject);
    let used = false;
    server.on('request', (req, res) => {
      const [path, query] = (req.url ?? '').split('?');
      if (
        req.method !== 'GET' ||
        path !== '/callback' ||
        req.headers.host !== site.hostname + ':' + req.socket.localPort
      ) {
        res.writeHead(status.notFound).end();
        return;
      }
      const params = new URLSearchParams(query);
      const code = params.get('code')?.trim();
      if (used || !code || params.get('state') !== state) {
        res.writeHead(status.badRequest).end('Invalid callback');
        return;
      }
      used = true;
      resolve({ code, response: res });
    });
  });
}

/**
 * 手动码直接交换，否则仅在本机等待一次匹配本次登录的回调。
 * @throws 监听失败、五分钟超时、授权或凭据保存失败时抛出错误。
 */
export async function login(input?: string, code?: string, noBrowser = false): Promise<void> {
  const origin = website(input);
  if (code !== undefined) {
    return exchange(origin, text.parse(code));
  }
  const state = randomBytes(site.stateBytes).toString('hex');
  const server = createServer();
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort(new Error('登录超时，请重新运行 `smp login`。'));
  }, site.loginTimeoutMs);
  let callback: ServerResponse | undefined;
  try {
    const { signal } = controller;
    server.listen(site.randomPort, site.hostname);
    await once(server, 'listening', { signal });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('无法获取本机授权端口');
    }
    const url = new URL('/', origin);
    const hashParams = new URLSearchParams({
      cli_state: state,
      cli_port: String(address.port),
    });
    url.hash = '/account?' + hashParams.toString();
    console.log('请在浏览器打开以下链接。首次使用会引导注册/登录浮游账号，确认授权后自动完成。');
    console.log(url.href);
    if (!noBrowser) {
      openBrowser(url.href);
    }
    const accepted = await waitForCallback(server, state, signal);
    callback = accepted.response;
    await exchange(origin, accepted.code, controller.signal);
    callback
      .writeHead(status.ok, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      .end(successPage);
  } catch (error) {
    callback
      ?.writeHead(status.failed, { 'Content-Type': 'text/plain; charset=utf-8' })
      .end('授权失败，请返回终端重试。');
    throw error;
  } finally {
    clearTimeout(timeout);
    server.close();
    server.closeAllConnections();
  }
}

/**
 * 向官网核实当前用户，机器输出只包含公开身份和官网源。
 * @throws 未登录且要求文本输出、网络失败或响应异常时抛出错误。
 */
export async function whoami(input?: string, json = false): Promise<void> {
  const origin = website(input);
  const credential = (await readCredentials())[origin];
  if (credential) {
    const response = await request(origin + '/api/auth/me', 'GET', credential.token);
    if (response.status === status.unauthorized) {
      await response.body?.cancel();
    } else {
      const { authenticated, user } = await result(
        response,
        z.object({
          authenticated: z.boolean(),
          user: userSchema.nullable(),
        }),
      );
      if (authenticated && user) {
        if (json) {
          console.log(JSON.stringify({ authenticated, origin, user }));
        } else {
          console.log(`已登录 ${user.nickname}（${user.publicId}） · ${origin}`);
        }
        return;
      }
    }
  }
  if (json) {
    console.log(JSON.stringify({ authenticated: false, origin }));
    return;
  }
  if (credential) {
    throw new Error(site.expired);
  }
  throw new Error('尚未登录官网，运行 `smp login` 即可在浏览器一键登录');
}

/**
 * 尝试吊销当前源的令牌，即使服务不可用也清除相应的本地记录。
 * @throws 本地凭据无法读取或清理时抛出错误。
 */
export async function logout(input?: string): Promise<void> {
  const origin = website(input);
  const credentials = await readCredentials();
  const credential = credentials[origin];
  if (!credential) {
    console.log('尚未登录 ' + origin);
    return;
  }
  try {
    const response = await request(origin + '/api/auth/cli/logout', 'POST', credential.token);
    await response.body?.cancel();
  } catch {
    console.warn('未能确认官网令牌已吊销。');
  }
  delete credentials[origin];
  await saveCredentials(credentials);
  console.log('已退出 ' + origin + '，本地凭据已清除。');
}

interface PublishOptions {
  origin?: string;
  title?: string;
  summary?: string;
  style?: string;
  mapName?: string;
  cover?: string;
  draft?: boolean;
  planId?: string;
  json?: boolean;
}

const metadataSchema = z.object({
  title: text.optional(),
  summary: text.optional(),
  style: text.optional(),
  mapName: text.optional(),
  projectName: text.optional(),
  terrainLabel: text.optional(),
  mapId: text.optional(),
  officialMapId: text.optional(),
  presetId: text.optional(),
  revision: z.number().int().nonnegative().optional(),
});

/**
 * 校验纯规划、工程或包装文件，仅为本地制图保留完整工程。
 * @throws 文件不可读、JSON 损坏或规划不符合契约时抛出错误。
 */
async function readPlan(
  files: Files,
  file: string,
): Promise<{
  plan: MapPlan;
  meta: z.infer<typeof metadataSchema>;
  project?: Readonly<Project>;
}> {
  const raw: unknown = JSON.parse((await files.read(file, ['.json'])).toString());
  if (!raw || typeof raw !== 'object' || !('plan' in raw)) {
    return {
      plan: planSchema.parse(raw),
      meta: {},
    };
  }

  const meta = metadataSchema.parse(raw);
  if ('projectVersion' in raw) {
    // 工程契约已包含 planSchema，完整工程只校验一次规划。
    const parsed = projectSchema.safeParse(raw);
    if (parsed.success) {
      return {
        plan: parsed.data.plan,
        meta,
        project: parsed.data,
      };
    }
  }

  // 包装文件可能含有额外字段，未经工程校验的底图不参与绘制。
  return {
    plan: planSchema.parse(raw.plan),
    meta,
  };
}

/**
 * 先以高分辨率绘制与网页一致的建筑总图再缩图，避免低分辨率触发最小线宽像素下限吞没沿街地块。
 * 纯规划不根据地图编号推测地形。
 * @throws 无。
 */
async function autoCover(plan: MapPlan, project?: Readonly<Project>): Promise<string | undefined> {
  try {
    const { createCanvas } = await import('@napi-rs/canvas');
    const source = createCanvas(site.coverRenderSide, site.coverRenderSide);
    const sourceCtx = source.getContext('2d') as unknown as CanvasRenderingContext2D;
    renderArchitecturalPlan(sourceCtx, plan, {
      size: site.coverRenderSide,
      project,
      geojsonOverlay: project?.geojson ?? null,
    });
    const canvas = createCanvas(site.coverSide, site.coverSide);
    const targetCtx = canvas.getContext('2d');
    targetCtx.imageSmoothingEnabled = true;
    targetCtx.imageSmoothingQuality = 'high';
    targetCtx.drawImage(source, 0, 0, site.coverSide, site.coverSide);
    const bytes = await canvas.encode('webp', site.webpQuality);
    return site.webpPrefix + bytes.toString('base64');
  } catch {
    return undefined;
  }
}

/**
 * 已有 WebP 可直接上传，其他图片按长边等比缩小并压缩为 WebP。
 * @throws 用户指定的封面无法读取、解码或转换时抛出错误。
 */
async function customCover(files: Files, file: string): Promise<string> {
  const bytes = await files.image(file);
  if (/^RIFF[\s\S]{4}WEBP/.test(bytes.toString('latin1', 0, site.webpHeaderBytes))) {
    return site.webpPrefix + bytes.toString('base64');
  }
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const image = await loadImage(bytes);
  const scale = Math.min(1, site.coverSide / Math.max(image.width, image.height));
  const canvas = createCanvas(
    Math.max(1, Math.round(image.width * scale)),
    Math.max(1, Math.round(image.height * scale)),
  );
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  const encoded = await canvas.encode('webp', site.webpQuality);
  return site.webpPrefix + encoded.toString('base64');
}

/**
 * 根据规划里的公共交通线路和分区布局推断规划风格。
 * @throws 无。
 */
function inferStyle(plan: MapPlan): PlanningStyle {
  if (plan.transit.length) {
    return 'transit_first';
  }
  if (plan.zones.some((zone) => zone.style === 'grid')) {
    return 'grid_metro';
  }
  if (plan.zones.some((zone) => zone.style === 'waterfront' || zone.style === 'organic')) {
    return 'scenic_clusters';
  }
  return 'balanced';
}

/**
 * 发布规划到官网广场，或以指定标识和文件版本保存私有草稿。
 * @throws 未登录、规划或封面无效、官网请求失败时抛出错误。
 */
export async function publish(files: Files, file: string, options: PublishOptions): Promise<void> {
  const origin = website(options.origin);
  const credential = (await readCredentials())[origin];
  if (!credential) {
    throw new Error('尚未登录官网，请先运行 `smp login` 登录后再发布。');
  }
  const { plan, meta, project } = await readPlan(files, file);
  const title = options.title ?? meta.title ?? plan.title;
  const officialMapId =
    plan.officialMapId ??
    meta.officialMapId ??
    referenceMap(meta.mapId)?.id ??
    gameMap(meta.mapId)?.id;
  const preset = SAMPLE_PRESET_META.find(
    (item) => item.id === meta.presetId || 'smp-' + item.id === meta.mapId,
  );
  const mapName =
    options.mapName ??
    meta.mapName ??
    gameMap(officialMapId)?.label ??
    meta.projectName ??
    meta.terrainLabel ??
    plan.title;
  let coverDataUrl: string | undefined;
  if (options.cover !== undefined) {
    coverDataUrl = await customCover(files, options.cover);
  } else {
    coverDataUrl = await autoCover(plan, project);
  }

  // 公开分享和私有草稿都只发送规划与成图，禁止展开本地工程或原始底图。
  const common = {
    game: plan.gameVersion,
    mapName,
    officialMapId,
    plan,
    coverDataUrl,
  };
  if (options.draft) {
    const planId = options.planId ?? newIdentity();
    if (!planId.trim() || planId === '.' || planId === '..') {
      throw new Error('私有方案 ID 无效');
    }
    const response = await request(
      origin + '/api/plans/' + encodeURIComponent(planId),
      'PUT',
      credential.token,
      {
        ...common,
        name: title,
        revision: meta.revision ?? site.initialRevision,
      },
    );
    const saved = await result(response, z.object({ id: text, revision: z.number() }));
    if (options.json) {
      console.log(JSON.stringify({ ...saved, title, draft: true }));
    } else {
      console.log(`已保存私有方案《${title}》（ID ${saved.id}，版本 ${saved.revision}）。`);
    }
    return;
  }
  const response = await request(origin + '/api/shares', 'POST', credential.token, {
    ...common,
    title,
    summary: options.summary ?? meta.summary ?? plan.summary,
    style: options.style ?? meta.style ?? preset?.style ?? inferStyle(plan),
    presetId: meta.presetId ?? preset?.id,
  });
  const share = await result(
    response,
    z.object({ id: text, title: text, shareUrl: text.optional() }),
  );
  const shareUrl = share.shareUrl ?? origin + '/#/showcase/' + encodeURIComponent(share.id);
  if (options.json) {
    console.log(JSON.stringify({ ...share, shareUrl }));
  } else {
    console.log(
      `已发布《${share.title}》\n${shareUrl}\n已同步上线，在游戏伴侣 Mod 内按地图名即可搜到。`,
    );
  }
}
