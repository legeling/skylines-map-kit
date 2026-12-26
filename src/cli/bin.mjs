#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const PROXY_BOOTSTRAP = Object.freeze({
  argvOffset: 2,
  enableValue: '1',
  fallbackExitCode: 1,
  loopbackHosts: '127.0.0.1,localhost',
  networkCommands: new Set(['login', 'whoami', 'publish', 'logout', 'generate']),
});

const command = process.argv[PROXY_BOOTSTRAP.argvOffset];
const needsProxy = Boolean(
  command &&
  PROXY_BOOTSTRAP.networkCommands.has(command) &&
  (process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy),
);

// Node.js 原生 fetch 默认忽略环境变量代理；仅在联网子命令检测到系统代理时注入 NODE_USE_ENV_PROXY。
if (needsProxy && process.env.NODE_USE_ENV_PROXY === undefined) {
  const existingNoProxy = process.env.NO_PROXY || process.env.no_proxy || '';
  let nextNoProxy = PROXY_BOOTSTRAP.loopbackHosts;
  if (existingNoProxy) {
    nextNoProxy = existingNoProxy + ',' + PROXY_BOOTSTRAP.loopbackHosts;
  }
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), ...process.argv.slice(PROXY_BOOTSTRAP.argvOffset)],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        NODE_USE_ENV_PROXY: PROXY_BOOTSTRAP.enableValue,
        NO_PROXY: nextNoProxy,
        no_proxy: nextNoProxy,
      },
    },
  );
  let exitCode = PROXY_BOOTSTRAP.fallbackExitCode;
  if (typeof child.status === 'number') {
    exitCode = child.status;
  }
  process.exit(exitCode);
}

await import('tsx/esm');
await import('./cli.ts');
