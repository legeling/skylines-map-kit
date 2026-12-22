import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { build, type Plugin } from 'esbuild';

const execFileAsync = promisify(execFile);

const SEA = Object.freeze({
  outDir: 'dist/binary',
  bundleFile: 'cli.cjs',
  configFile: 'sea-config.json',
  addonFile: 'skia.node',
  entryFile: 'src/cli/cli.ts',
  canvasPkg: '@napi-rs/canvas',
  bindingFilter: /@napi-rs[\\/]canvas[\\/]js-binding(\.js)?$/,
});

const CANVAS_LOADER_SHIM = [
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  "const { createRequire } = require('node:module');",
  'const execReal = fs.realpathSync(process.execPath);',
  'const baseDir = path.dirname(execReal);',
  `const addonPath = process.env.NAPI_RS_NATIVE_LIBRARY_PATH || path.join(baseDir, '${SEA.addonFile}');`,
  'if (!fs.existsSync(addonPath)) {',
  "  throw new Error('缺少原生绘图库文件：' + addonPath);",
  '}',
  'module.exports = createRequire(execReal)(addonPath);',
].join('\n');

/**
 * 定位当前系统下 `@napi-rs/canvas` 已安装的预编译原生 `.node` 动态库路径。
 * @throws 未找到当前平台的 canvas 原生绑定文件时抛出错误。
 */
async function resolveCanvasAddon(): Promise<string> {
  const localRequire = createRequire(import.meta.url);
  const canvasEntry = localRequire.resolve(SEA.canvasPkg);
  const canvasDir = path.dirname(canvasEntry);
  const canvasRequire = createRequire(canvasEntry);
  const pkg = JSON.parse(await readFile(path.join(canvasDir, 'package.json'), 'utf8')) as {
    optionalDependencies?: Record<string, string>;
  };

  for (const depName of Object.keys(pkg.optionalDependencies ?? {})) {
    try {
      return canvasRequire.resolve(depName);
    } catch {
      continue;
    }
  }
  throw new Error('未找到当前系统对应的 @napi-rs/canvas 原生绑定包');
}

/**
 * 将 `src/cli/cli.ts` 打包为免 Node.js 环境的独立单文件二进制（伴随单文件 `skia.node`）。
 * 依赖 Node.js 25.5+ 内置 `--build-sea`。
 * @throws 打包、生成可执行文件或签名失败时抛出错误。
 */
async function buildStandaloneBinary(): Promise<void> {
  const root = process.cwd();
  const outDir = path.join(root, SEA.outDir);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const canvasShimPlugin: Plugin = {
    name: 'canvas-sea-shim',
    setup(buildApi) {
      buildApi.onLoad({ filter: SEA.bindingFilter }, () => ({
        contents: CANVAS_LOADER_SHIM,
        loader: 'js',
      }));
    },
  };

  const bundlePath = path.join(outDir, SEA.bundleFile);
  await build({
    entryPoints: [path.join(root, SEA.entryFile)],
    outfile: bundlePath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    minify: true,
    plugins: [canvasShimPlugin],
  });

  const addonSource = await resolveCanvasAddon();
  const addonTarget = path.join(outDir, SEA.addonFile);
  await copyFile(addonSource, addonTarget);

  let binaryName = 'smp';
  if (process.platform === 'win32') {
    binaryName = 'smp.exe';
  }
  const binaryPath = path.join(outDir, binaryName);
  const seaConfigPath = path.join(outDir, SEA.configFile);

  const seaConfig = {
    main: bundlePath,
    output: binaryPath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
  };
  await writeFile(seaConfigPath, JSON.stringify(seaConfig, null, 2), 'utf8');

  await execFileAsync(process.execPath, ['--build-sea', seaConfigPath], {
    cwd: root,
  });

  if (process.platform === 'darwin') {
    // Apple Silicon 上注入 SEA 段后必须重新做本地签名，否则系统会直接 SIGKILL。
    await execFileAsync('codesign', ['--sign', '-', '--force', binaryPath]);
  }
  if (process.platform !== 'win32') {
    await chmod(binaryPath, 0o755);
  }

  await rm(bundlePath, { force: true });
  await rm(seaConfigPath, { force: true });

  console.log(`Built standalone binary -> ${binaryPath}`);
  console.log(`Bundled native canvas addon -> ${addonTarget}`);
}

await buildStandaloneBinary();
