import { createServer, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mapIdSchema, validatePlan, type Project } from '../src/core/schema';
import type { MapPlan } from '../src/types/planner';
export const defaultPort = 4777;

export function bridge(): Server {
  const listeners = new Map<ServerResponse, string | undefined>();
  let latestMap: string | undefined;
  function send(client: ServerResponse, target?: string): boolean {
    if (target && latestMap && target !== latestMap) {
      client.write('event: map-mismatch\ndata: ' + latestMap + '\n\n');
      return false;
    }
    client.write(latest);
    return true;
  }
  let latest = '',
    lastId = '';
  return createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (
      req.headers.host !== '127.0.0.1:' + req.socket.localPort ||
      (origin &&
        (!/^http:\/\/(localhost|127\.0\.0\.1):(5173|4173)$/.test(origin) || req.method !== 'GET'))
    ) {
      res.writeHead(403).end();
      return;
    }
    const [pathname, query] = (req.url ?? '').split('?');
    if (pathname === '/events' && req.method === 'GET') {
      const mapId = mapIdSchema
        .optional()
        .safeParse(new URLSearchParams(query).get('mapId') ?? undefined);
      if (!mapId.success) {
        res.writeHead(400).end('无效地图 ID');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}),
      });
      res.write('retry: 2000\n\n');
      listeners.set(res, mapId.data);
      if (latest && req.headers['last-event-id'] !== lastId) send(res, mapId.data);
      const timer = setInterval(() => res.write(': ping\n\n'), 15000);
      res.on('close', () => {
        clearInterval(timer);
        listeners.delete(res);
      });
      return;
    }
    if (
      req.url === '/plan' &&
      req.method === 'POST' &&
      req.headers['content-type'] === 'application/json'
    ) {
      try {
        let length = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          length += chunk.length;
          if (length > 4 * 1024 * 1024) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
        const plan = validatePlan(JSON.parse(Buffer.concat(chunks).toString()));
        latestMap = mapIdSchema.optional().parse(req.headers['x-smp-map-id']);
        lastId = randomUUID();
        latest = 'id: ' + lastId + '\ndata: ' + JSON.stringify(plan) + '\n\n';
        let delivered = 0;
        for (const [client, target] of listeners) if (send(client, target)) delivered++;
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            listeners: delivered,
            skipped: listeners.size - delivered,
            mapId: latestMap,
            title: plan.title,
          }),
        );
      } catch {
        res.writeHead(400).end('无效蓝图');
      }
      return;
    }
    res.writeHead(404).end();
  });
}
export async function push(
  { plan, project }: { plan: MapPlan; project?: Project },
  port = defaultPort,
  selectedMap?: string,
): Promise<unknown> {
  if (project?.mapId && selectedMap && project.mapId !== selectedMap)
    throw new Error('推送目标与工程地图 ID 不一致');
  const mapId = mapIdSchema.optional().parse(selectedMap ?? project?.mapId);
  const response = await fetch('http://127.0.0.1:' + port + '/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(mapId ? { 'X-SMP-Map-Id': mapId } : {}) },
    body: JSON.stringify(plan),
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('桥接拒绝更新 HTTP ' + response.status);
  return response.json();
}
