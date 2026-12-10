#!/usr/bin/env node
/**
 * scripts/build-antigravity.mts —— MattSkillsDeck 原生 Antigravity 插件统一构建脚本
 *
 * 产出单核 Antigravity 插件构建产物（5 步纯 esbuild 管线）：
 *   1. dist/mcp-server.mjs          —— Node 24 ESM 无状态薄 MCP 代理（压缩后严格 < 350 KiB）
 *   2. dist/ui-suggest.html         —— 单文件自包含「下一步建议」内联气泡 MCP App
 *   3. dist/ui-status.html          —— 单文件自包含「快捷状态条」对话内联 MCP App
 *   4. sidecars/deck_pane/main.mjs  —— 唯一 Sidecar 守护进程（承接内部 IPC + Web /api/v1/*）
 *   5. sidecars/deck_pane/web/      —— 原生模块化右侧辅助面板多文件稳定语义分包（index.html < 5 KiB + 零内容哈希）
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'
import * as esbuild from 'esbuild'

import {
  buildNativeWebBundle,
  hasContentHashOrTempChunkName,
  tsExtensionResolverPlugin,
} from './lib/web-bundle.mts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(ROOT)

const DIST_DIR = join(ROOT, 'dist')
const SIDECAR_DIR = join(ROOT, 'sidecars', 'deck_pane')
const MAX_HTML_BYTES = Math.floor(9.5 * 1024 * 1024)
const MAX_MCP_SERVER_BYTES = 350 * 1024

function runNodeScript(relPath: string): void {
  const r = spawnSync(process.execPath, [join(ROOT, relPath)], {
    cwd: ROOT,
    stdio: 'inherit',
  })
  if (r.status !== 0) {
    throw new Error(`[build-antigravity] 生成脚本失败：${relPath} (exit ${r.status})`)
  }
}

function readPluginMeta(): { version: string; repoUrl: string; buildCommit: string } {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'plugin.json'), 'utf8')) as {
    version?: string
    repository?: string | { url?: string }
  }
  const version = String(manifest.version || '2.0.0')
  const repoUrl =
    typeof manifest.repository === 'string'
      ? manifest.repository
      : String(manifest.repository?.url || 'https://github.com/mm-zcx/dsh-mattpocock-skills-deck')
  let buildCommit = process.env.DSW_BUILD_COMMIT || ''
  if (!buildCommit) {
    const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' })
    buildCommit = git.status === 0 ? git.stdout.trim() : 'unknown'
  }
  return { version, repoUrl, buildCommit }
}

const THIN_MCP_DECK_TOOL_FILES = [
  'context',
  'issue-get',
  'map-snapshot',
  'issue-list',
  'issue-create',
  'map-plan-create',
  'map-link',
  'issue-patch',
  'issue-report',
  'work-route',
] as const

/**
 * 构建期从 src/deck/tools/*.ts 真源提取 10 个工单工具的纯 JSON Schema `definition`，
 * 避免 `src/mcp/server.ts` 在仅读取元数据时连带把后端会话、yaml 解析器与领域运行期打进薄 MCP 产物。
 */
function createThinMcpToolDefPlugin(): esbuild.Plugin {
  const targetPaths = THIN_MCP_DECK_TOOL_FILES.map((name) => join(ROOT, 'src', 'deck', 'tools', `${name}.ts`))
  const script = `
    const files = JSON.parse(process.argv[1]);
    const out = {};
    for (const f of files) {
      const mod = await import(f.url);
      out[f.abs] = mod.definition;
    }
    process.stdout.write(JSON.stringify(out));
  `
  const payload = JSON.stringify(
    targetPaths.map((abs) => ({ abs, url: pathToFileURL(abs).href })),
  )
  const raw = execFileSync(
    process.execPath,
    ['--import', pathToFileURL(join(ROOT, 'scripts', 'ts-hook.mts')).href, '--input-type=module', '-e', script, payload],
    { cwd: ROOT, encoding: 'utf8' },
  )
  const defsByAbs = JSON.parse(raw) as Record<string, unknown>
  const normalizedLookup = new Map<string, string>()
  for (const [abs, def] of Object.entries(defsByAbs)) {
    const norm = process.platform === 'win32' ? resolve(abs).toLowerCase() : resolve(abs)
    normalizedLookup.set(norm, `export const definition = ${JSON.stringify(def)};\n`)
  }

  return {
    name: 'thin-mcp-tool-definitions',
    setup(build) {
      build.onLoad({ filter: /[/\\]src[/\\]deck[/\\]tools[/\\].*\.ts$/ }, (args) => {
        const norm = process.platform === 'win32' ? resolve(args.path).toLowerCase() : resolve(args.path)
        const contents = normalizedLookup.get(norm)
        if (!contents) return null
        return { contents, loader: 'js' }
      })
    },
  }
}

/** 打包 Node 24 无状态薄 MCP 代理 → dist/mcp-server.mjs（严格压缩并守住 350 KiB 上限） */
async function buildMcpServer(): Promise<void> {
  mkdirSync(DIST_DIR, { recursive: true })
  const outfile = join(DIST_DIR, 'mcp-server.mjs')
  await esbuild.build({
    entryPoints: [join(ROOT, 'src/mcp/server.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile,
    minify: true,
    sourcemap: false,
    plugins: [tsExtensionResolverPlugin, createThinMcpToolDefPlugin()],
    external: ['node:*'],
    banner: {
      js: [
        '#!/usr/bin/env node',
        "import { createRequire as __agCreateRequire } from 'node:module';",
        'const require = __agCreateRequire(import.meta.url);',
      ].join('\n'),
    },
  })
  const bytes = readFileSync(outfile).length
  const kib = bytes / 1024
  console.log(`[build-antigravity] dist/mcp-server.mjs (${kib.toFixed(1)} KiB / ${bytes} B)`)
  if (bytes >= MAX_MCP_SERVER_BYTES) {
    throw new Error(
      `[build-antigravity] dist/mcp-server.mjs 体积 ${kib.toFixed(1)} KiB (${bytes} B) 超过 350 KiB 单核瘦身红线`,
    )
  }
}

/** 打包唯一 Sidecar 守护进程 → sidecars/deck_pane/main.mjs */
async function buildSidecarServer(): Promise<void> {
  mkdirSync(SIDECAR_DIR, { recursive: true })
  const outfile = join(SIDECAR_DIR, 'main.mjs')
  await esbuild.build({
    entryPoints: [join(ROOT, 'src/server/sidecar-main.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile,
    minify: false,
    sourcemap: false,
    plugins: [tsExtensionResolverPlugin],
    external: ['node:*', 'sidecar_sdk'],
    banner: {
      js: [
        '#!/usr/bin/env node',
        "import { createRequire as __agCreateRequire } from 'node:module';",
        'const require = __agCreateRequire(import.meta.url);',
      ].join('\n'),
    },
  })
  const bytes = readFileSync(outfile).length
  console.log(`[build-antigravity] sidecars/deck_pane/main.mjs (${(bytes / 1024).toFixed(1)} KiB / ${bytes} B)`)
}

function wrapSingleFileHtml(title: string, jsBundle: string, cssBundle = ''): string {
  // 防止内联脚本里的 </script> 或样式里的 </style> 提前闭合 HTML 标签
  const safeJs = jsBundle.replace(/<\/script/gi, '<\\/script')
  const safeCss = cssBundle.replace(/<\/style/gi, '<\\/style')
  const styleBlock = safeCss ? ['  <style>', safeCss, '  </style>'] : []
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `  <title>${title}</title>`,
    ...styleBlock,
    '</head>',
    '<body>',
    '  <div id="root"></div>',
    '  <script type="module">',
    safeJs,
    '  </script>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

async function buildSingleFileHtmlApp(opts: {
  entry: string
  title: string
  outFile: string
}): Promise<void> {
  const entryPath = join(ROOT, opts.entry)

  const result = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    outdir: DIST_DIR,
    platform: 'browser',
    format: 'esm',
    target: ['es2020', 'chrome114'],
    jsx: 'automatic',
    minify: true,
    define: {
      'process.env.NODE_ENV': '"production"',
    },
    plugins: [tsExtensionResolverPlugin],
  })

  const outputFiles = result.outputFiles ?? []
  const cssCode = outputFiles
    .filter((f) => f.path.endsWith('.css'))
    .map((f) => f.text)
    .join('\n')
  const jsCode = outputFiles
    .filter((f) => f.path.endsWith('.js') || f.path.endsWith('.mjs'))
    .map((f) => f.text)
    .join('\n')
  const html = wrapSingleFileHtml(opts.title, jsCode, cssCode)
  mkdirSync(DIST_DIR, { recursive: true })
  const outAbs = join(DIST_DIR, opts.outFile)
  writeFileSync(outAbs, html, 'utf8')

  const bytes = Buffer.byteLength(html, 'utf8')
  const mib = bytes / (1024 * 1024)
  const relLabel = `dist/${opts.outFile}`
  console.log(`[build-antigravity] ${relLabel} (${(bytes / 1024).toFixed(1)} KiB / ${mib.toFixed(2)} MiB)`)
  if (bytes > MAX_HTML_BYTES) {
    throw new Error(`[build-antigravity] ${relLabel} 体积 ${mib.toFixed(2)} MiB 超过 Antigravity 9.5 MiB 安全阈值`)
  }
}

async function main(): Promise<void> {
  const t0 = Date.now()
  console.log('[build-antigravity] 1/5 生成中央配置并清理遗留旧壳产物...')
  runNodeScript('scripts/generate-locale-config.mts')
  runNodeScript('scripts/generate-prompt-config.mts')
  runNodeScript('scripts/generate-time-config.mts')
  runNodeScript('scripts/generate-md-format-config.mts')

  const meta = readPluginMeta()

  // 彻底清理遗留的旧全页壳、旧拼接客户端产物与缓存目录，禁止在产物目录残留
  rmSync(join(DIST_DIR, 'ui-deck.html'), { force: true })
  rmSync(join(DIST_DIR, 'client.js'), { force: true })
  rmSync(join(SIDECAR_DIR, 'index.html'), { force: true })
  rmSync(join(SIDECAR_DIR, '.dsh-mattskillsdeck-cache'), { recursive: true, force: true })

  console.log('[build-antigravity] 2/5 打包 Node 24 无状态薄 MCP 代理 (dist/mcp-server.mjs)...')
  await buildMcpServer()

  console.log('[build-antigravity] 3/5 打包内联 MCP Apps (ui-suggest.html & ui-status.html)...')
  await buildSingleFileHtmlApp({
    entry: 'src/web/inline/suggest-bubble/index.tsx',
    title: 'MattSkillsDeck Suggestions',
    outFile: 'ui-suggest.html',
  })
  await buildSingleFileHtmlApp({
    entry: 'src/web/inline/status-bar/index.tsx',
    title: 'MattSkillsDeck StatusBar',
    outFile: 'ui-status.html',
  })

  console.log('[build-antigravity] 4/5 打包唯一 Sidecar 守护进程 (sidecars/deck_pane/main.mjs)...')
  await buildSidecarServer()

  console.log('[build-antigravity] 5/5 打包原生模块化 Sidecar 前端分包 (sidecars/deck_pane/web/)...')
  const shortCommit = meta.buildCommit && meta.buildCommit !== 'unknown'
    ? meta.buildCommit.slice(0, 8)
    : 'local'
  const buildId = `${meta.version}-${shortCommit}-${Date.now().toString(36)}`
  const webBundle = await buildNativeWebBundle({
    rootDir: ROOT,
    outDir: join(SIDECAR_DIR, 'web'),
    buildId,
    minify: true,
  })
  if (webBundle.indexHtmlBytes >= 5 * 1024) {
    throw new Error(`[build-antigravity] sidecars/deck_pane/web/index.html 体积 ${webBundle.indexHtmlBytes} B 超过 5 KiB 红线`)
  }
  for (const f of webBundle.files) {
    if (hasContentHashOrTempChunkName(f.path)) {
      throw new Error(`[build-antigravity] sidecars/deck_pane/web/${f.path} 含非法内容哈希或临时名`)
    }
  }
  const appJsBytes = webBundle.files.find((f) => f.path === 'assets/app.js')?.bytes ?? 0
  const appCssBytes = webBundle.files.find((f) => f.path === 'assets/app.css')?.bytes ?? 0
  console.log(
    `[build-antigravity] sidecars/deck_pane/web/index.html (${webBundle.indexHtmlBytes} B), `
    + `assets/app.js (${(appJsBytes / 1024).toFixed(1)} KiB), `
    + `assets/app.css (${(appCssBytes / 1024).toFixed(1)} KiB), `
    + `chunks=${webBundle.chunks.map((c) => `${c.name}(${(c.bytes / 1024).toFixed(1)} KiB)`).join(', ')}`,
  )

  console.log(`[build-antigravity] OK (v${meta.version}, ${Date.now() - t0}ms)`)
}

main().catch((err) => {
  console.error('[build-antigravity] FAILED:', err)
  process.exit(1)
})
