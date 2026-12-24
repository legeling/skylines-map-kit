import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// 复用仓库的 esbuild 和 TypeScript。发布 DLL 时使用随源码提交的产物，无需在游戏电脑上安装 Node。
const here = fileURLToPath(new URL('.', import.meta.url))
const require = createRequire(import.meta.url)
execFileSync(process.execPath, [
  require.resolve('typescript/bin/tsc'),
  '--project',
  'tsconfig.json'
], { cwd: here, stdio: 'inherit' })

const props = readFileSync(new URL('../../Directory.Build.props', import.meta.url), 'utf8')
const version = props.match(/<Version>([\d.]+)<\/Version>/)?.[1]
if (!version) {
  throw new Error('Missing Mod version')
}

// UIModuleAsset.ParseModuleInfo 逐行解析星号开头的字段，不可用普通压缩注释替代。
const banner = `/*!
 * Cities: Skylines II UI Module
 *
 * Id: SkylinesMapPlanner
 * Author: legeling
 * Version: ${version}
 * Dependencies:
 */`

await build({
  absWorkingDir: here,
  entryPoints: ['index.tsx'],
  outfile: 'SkylinesMapPlanner.mjs',
  bundle: true,
  format: 'esm',
  target: 'es2019',
  charset: 'utf8',
  external: ['react', 'react-dom', 'cs2/*'],
  banner: { js: banner },
  logLevel: 'info'
})
