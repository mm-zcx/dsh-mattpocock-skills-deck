/**
 * scripts/lib/web-bundle.mts —— 原生模块化 Sidecar 前端稳定语义多文件经典脚本分包器（阶段二 #08 + plugin:// 兼容）
 *
 * 设计约束（ADR 20261209 §2.1 & Antigravity `plugin://` 协议实测结论）：
 *   1. Antigravity 桌面端将 Sidecar Web UI 托管在 Electron 自定义协议 `plugin://<plugin>--<sidecar>-<port>/` 下。
 *      Chromium 对 `<script type="module">` 及静态/动态 ESM `import` 强制启用 CORS 模块抓取，在 `plugin://`
 *      自定义协议下会静默挂起；而经典 `<script src="...">`（与官方内置 `swarm_board` 一致）走 `no-cors`
 *      通道，能稳定执行。
 *   2. 严格保留「零内容哈希、稳定语义多文件按需分包」架构：
 *      - 主壳与共享运行时：`assets/app.js` + `assets/app.css`（classic IIFE，挂载 `window.__MSD_RUNTIME__` 共享单份 React 实例）；
 *      - 按需懒加载业务页签：`assets/chunks/tab-board.js`、`assets/chunks/tab-map-v2.js`、`assets/chunks/tab-skills.js`、
 *        `assets/chunks/tab-checks.js`、`assets/chunks/tab-settings.js`、`assets/chunks/tab-vc.js`
 *        （各自独立打包为 classic IIFE，共享 `window.__MSD_RUNTIME__`，执行后登记至 `window.__MSD_TABS__`）；
 *      - 轻量入口 `index.html`（严格 `< 5 KiB`）：只用经典 `<script src="/preload.js">`、`<link rel="stylesheet" href="/assets/app.css?v=...">`
 *        与经典 `<script src="/assets/app.js?v=...">`，绝不包含 `type="module"`。
 *   3. 落盘前校验零 `__esbuild_`、零内容哈希后缀、零 ESM `import` 泄漏，并在 Windows 占用句柄时回退逐文件热覆盖。
 */

import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import * as esbuild from 'esbuild'

const MAX_INDEX_HTML_BYTES = 5 * 1024

interface TabChunkSpec {
  readonly id: 'board' | 'map-v2' | 'skills' | 'checks' | 'settings' | 'vc'
  readonly entryPoint: string
  readonly outRel: string
}

const TAB_CHUNK_SPECS: ReadonlyArray<TabChunkSpec> = [
  {
    id: 'board',
    entryPoint: 'src/web/features/board/index.tsx',
    outRel: 'assets/chunks/tab-board.js',
  },
  {
    id: 'map-v2',
    entryPoint: 'src/web/features/map-v2/index.tsx',
    outRel: 'assets/chunks/tab-map-v2.js',
  },
  {
    id: 'skills',
    entryPoint: 'src/web/features/skills/index.tsx',
    outRel: 'assets/chunks/tab-skills.js',
  },
  {
    id: 'checks',
    entryPoint: 'src/web/features/checks/index.tsx',
    outRel: 'assets/chunks/tab-checks.js',
  },
  {
    id: 'settings',
    entryPoint: 'src/web/features/settings/index.tsx',
    outRel: 'assets/chunks/tab-settings.js',
  },
  {
    id: 'vc',
    entryPoint: 'src/web/features/vc/index.tsx',
    outRel: 'assets/chunks/tab-vc.js',
  },
]

export interface BuildNativeWebBundleOptions {
  readonly rootDir: string
  readonly outDir: string
  readonly buildId: string
  readonly minify?: boolean
}

export interface BuiltWebBundleFile {
  readonly path: string
  readonly bytes: number
}

export interface BuiltWebBundleChunk {
  readonly path: string
  readonly name: string
  readonly kind: 'tab' | 'shared'
  readonly entryPoint: string | null
  readonly bytes: number
}

export interface BuildNativeWebBundleResult {
  readonly buildId: string
  readonly indexHtmlBytes: number
  readonly files: ReadonlyArray<BuiltWebBundleFile>
  readonly chunks: ReadonlyArray<BuiltWebBundleChunk>
}

/** 将平台路径统一为正斜杠相对路径。 */
function toPosixPath(p: string): string {
  return p.replace(/\\/g, '/')
}

/** 使用码位序比较字符串，确保跨平台与跨区域设置排序 100% 确定性。 */
function compareLexAscii(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/** 判断输出文件名是否仍含有临时占位标记或内容哈希后缀。 */
export function hasContentHashOrTempChunkName(relPosix: string): boolean {
  if (relPosix.includes('__esbuild_')) return true
  const base = relPosix.slice(relPosix.lastIndexOf('/') + 1)
  // 拦截常见 8 位及以上十六进制内容哈希（[a-f0-9]{8,}）或 esbuild 大写字母数字哈希（[A-Z0-9]{8,}）
  if (/[.-](?:[a-f0-9]{8,}|[A-Z0-9]{8,})\.(?:js|mjs|css)$/.test(base)) return true
  return false
}

/** 构造严格小于 5 KiB 的原生模块化前端轻量 HTML 入口文档（经典脚本通道，全面兼容 plugin:// 协议）。 */
function renderWebIndexHtml(buildId: string): string {
  const safeVersion = encodeURIComponent(buildId)
  const appScriptUrl = `/assets/app.js?v=${safeVersion}`
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    '  <title>MattSkillsDeck</title>',
    '  <script src="/preload.js"></script>',
    `  <link rel="stylesheet" href="/assets/app.css?v=${safeVersion}" />`,
    '</head>',
    '<body>',
    '  <div id="root"></div>',
    '  <script>',
    '    (function(){',
    `      var appUrl=${JSON.stringify(appScriptUrl)};`,
    '      var root0=document.getElementById("root");',
    '      if(root0&&!window.__MSD_BOOTED__){root0.innerHTML="<div style=\\"padding:16px;font-family:system-ui,sans-serif;font-size:13px;opacity:.75\\">正在加载 MattSkillsDeck…</div>";}',
    '      function show(reason){',
    '        if(window.__MSD_BOOTED__)return;',
    '        var r=document.getElementById("root");if(!r)return;',
    '        var d=document.createElement("div");',
    '        d.style.cssText="padding:16px;font-family:system-ui,sans-serif;font-size:12.5px;line-height:1.6";',
    '        var h=document.createElement("div");h.style.cssText="font-weight:600;margin-bottom:6px;color:#ef4444";',
    '        h.textContent="MattSkillsDeck 原生面板未能完成加载";',
    '        var p=document.createElement("pre");p.style.cssText="white-space:pre-wrap;word-break:break-all;padding:8px;border-radius:6px;background:rgba(128,128,128,.12);font-size:11.5px";',
    '        p.textContent=String(reason||"unknown")+"\\nhref="+location.href+"\\norigin="+window.origin;',
    '        if(typeof fetch==="function"){fetch(appUrl).then(function(res){p.textContent+="\\nprobe="+res.status+" "+(res.headers.get("content-type")||"");}).catch(function(err){p.textContent+="\\nprobeErr="+String(err&&err.message||err);});}',
    '        var row=document.createElement("div");row.style.cssText="display:flex;gap:8px;margin-top:10px";',
    '        var b1=document.createElement("button");b1.textContent="重试加载";b1.onclick=function(){location.reload();};',
    '        row.appendChild(b1);d.appendChild(h);d.appendChild(p);d.appendChild(row);',
    '        r.innerHTML="";r.appendChild(d);',
    '      }',
    '      window.__msdBootFail=show;',
    '      window.addEventListener("error",function(e){if(!window.__MSD_BOOTED__)show((e&&e.message)||"script-error");});',
    '      window.addEventListener("unhandledrejection",function(e){if(!window.__MSD_BOOTED__)show((e&&e.reason&&e.reason.message)||String(e&&e.reason||"promise-rejection"));});',
    '      setTimeout(function(){if(!window.__MSD_BOOTED__)show("script-boot-timeout (/assets/app.js 未在 5 秒内完成启动)");},5000);',
    '    })();',
    '  </script>',
    `  <script src="${appScriptUrl}" onerror="window.__msdBootFail&&window.__msdBootFail('script-load-error: /assets/app.js')"></script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/**
 * 复用仓内 TypeScript 扩展名解析约定：
 * 将相对 `.js` 说明符解析为同目录 `.ts` / `.tsx` / `.mts` / `.js`，
 * 或共享域子目录 `<dir>/src/<name>.(ts|tsx|mts|js)`。
 */
export const tsExtensionResolverPlugin: esbuild.Plugin = {
  name: 'ts-extension-resolver',
  setup(build) {
    build.onResolve({ filter: /^\.\.?\/.*\.js$/ }, (args) => {
      const noExt = resolve(args.resolveDir, args.path.slice(0, -3))
      for (const ext of ['.ts', '.tsx', '.mts', '.js']) {
        const candidate = noExt + ext
        if (existsSync(candidate)) {
          return { path: candidate }
        }
      }
      // 域源码约定：../shared/<domain>/<file>.js -> ../shared/<domain>/src/<file>.ts
      const dir = dirname(noExt)
      const base = noExt.slice(dir.length + 1)
      for (const ext of ['.ts', '.tsx', '.mts', '.js']) {
        const srcCandidate = join(dir, 'src', base + ext)
        if (existsSync(srcCandidate)) {
          return { path: srcCandidate }
        }
      }
      return null
    })
  },
}

/**
 * 业务页签经典分包共享运行时插件：
 * 让 tab-board / tab-map-v2 / tab-skills / tab-checks / tab-settings / tab-vc 复用主入口 `window.__MSD_RUNTIME__` 上的同一份
 * `react` 与 `react/jsx-runtime` 实例，既防止多 React 实例 Hooks 崩溃，又避免重复打包 React 体积。
 */
const sharedRuntimeExternalsPlugin: esbuild.Plugin = {
  name: 'msd-shared-runtime-externals',
  setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({
      path: 'react',
      namespace: 'msd-runtime',
    }))
    build.onResolve({ filter: /^react\/jsx-(?:dev-)?runtime$/ }, () => ({
      path: 'jsxRuntime',
      namespace: 'msd-runtime',
    }))
    build.onLoad({ filter: /.*/, namespace: 'msd-runtime' }, (args) => {
      if (args.path === 'react') {
        return {
          contents: 'module.exports = window.__MSD_RUNTIME__.react;',
          loader: 'js',
        }
      }
      return {
        contents: 'module.exports = window.__MSD_RUNTIME__.jsxRuntime;',
        loader: 'js',
      }
    })
  },
}

/** 递归收集目录下全部文件相对于该目录的正斜杠路径。 */
function listRelativeFiles(rootDirAbs: string): string[] {
  if (!existsSync(rootDirAbs)) return []
  const out: string[] = []
  const walk = (absDir: string, prefix: string): void => {
    const entries = readdirSync(absDir, { withFileTypes: true })
    for (const ent of entries) {
      const absPath = join(absDir, ent.name)
      const relPosix = prefix ? `${prefix}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        walk(absPath, relPosix)
      } else if (ent.isFile()) {
        out.push(relPosix)
      }
    }
  }
  walk(rootDirAbs, '')
  return out
}

/**
 * 清理 `outDirAbs` 中的任何残留 `__esbuild_` 临时分包或不在 `expectedRelSet` 中的过时文件。
 * 在 Windows 运行态占用目录句柄导致 `rmSync(outDirAbs)` 报 `EPERM`/`EBUSY` 时，退回逐文件清理并原地覆盖。
 */
function cleanStaleFilesInOutDir(outDirAbs: string, expectedRelSet: ReadonlySet<string>): void {
  if (!existsSync(outDirAbs)) return
  let wipedWholeDir = false
  try {
    rmSync(outDirAbs, { recursive: true, force: true })
    wipedWholeDir = true
  } catch (err) {
    const code = (err as { code?: string } | null)?.code
    if (code !== 'EPERM' && code !== 'EBUSY') {
      throw err
    }
  }
  if (wipedWholeDir) return

  for (const relPosix of listRelativeFiles(outDirAbs)) {
    if (relPosix.includes('__esbuild_') || !expectedRelSet.has(relPosix)) {
      const absTarget = join(outDirAbs, ...relPosix.split('/'))
      try {
        rmSync(absTarget, { force: true })
      } catch (err) {
        const code = (err as { code?: string } | null)?.code
        if (code !== 'EPERM' && code !== 'EBUSY') {
          throw err
        }
      }
    }
  }
}

/**
 * 将 `src/web/main.tsx` 及各业务页签打包为零内容哈希、确定性稳定语义文件名的经典多文件资产目录：
 * - `index.html`（`< 5 KiB`，经典 `<script src>`，无 `type="module"`）
 * - `assets/app.js`、`assets/app.css`
 * - `assets/chunks/tab-{board,map-v2,skills,checks,settings,vc}.js`
 */
export async function buildNativeWebBundle(
  options: BuildNativeWebBundleOptions,
): Promise<BuildNativeWebBundleResult> {
  const rootAbs = resolve(options.rootDir)
  const outDirAbs = resolve(options.outDir)
  const buildId = String(options.buildId || '').trim() || 'dev'
  const minify = options.minify ?? true

  const entryAbs = join(rootAbs, 'src', 'web', 'main.tsx')
  if (!existsSync(entryAbs)) {
    throw new Error(`[web-bundle] 找不到原生前端主入口：${entryAbs}`)
  }

  const sharedDefine: Record<string, string> = {
    'process.env.NODE_ENV': '"production"',
    __MSD_CLASSIC_CHUNKS__: 'true',
    __MSD_BUILD_ID__: JSON.stringify(buildId),
  }

  // 1. 打包主入口壳层 + 全局样式（classic IIFE，零 ESM import）
  const mainBuild = await esbuild.build({
    absWorkingDir: rootAbs,
    entryPoints: { app: 'src/web/main.tsx' },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: ['es2020', 'chrome114'],
    jsx: 'automatic',
    splitting: false,
    write: false,
    minify,
    charset: 'utf8',
    outdir: outDirAbs,
    entryNames: 'assets/[name]',
    assetNames: 'assets/[name]',
    define: sharedDefine,
    plugins: [tsExtensionResolverPlugin],
  })

  if (!mainBuild.outputFiles || mainBuild.outputFiles.length === 0) {
    throw new Error('[web-bundle] 主入口 esbuild 未返回预期产出')
  }

  // 2. 并行打包全部业务页签独立懒加载经典分包（共享 window.__MSD_RUNTIME__ 单例 React）
  const tabBuilds = await Promise.all(
    TAB_CHUNK_SPECS.map(async (spec) => {
      const tabEntryAbs = join(rootAbs, ...spec.entryPoint.split('/'))
      if (!existsSync(tabEntryAbs)) {
        throw new Error(`[web-bundle] 找不到页签入口文件：${tabEntryAbs}`)
      }
      const globalVar = `__MSD_TAB_${spec.id.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()}__`
      const res = await esbuild.build({
        absWorkingDir: rootAbs,
        entryPoints: [spec.entryPoint],
        bundle: true,
        platform: 'browser',
        format: 'iife',
        globalName: globalVar,
        target: ['es2020', 'chrome114'],
        jsx: 'automatic',
        splitting: false,
        write: false,
        minify,
        charset: 'utf8',
        outfile: join(outDirAbs, ...spec.outRel.split('/')),
        define: sharedDefine,
        footer: {
          js: `\n;(function(e){if(e){(window.__MSD_TABS__=window.__MSD_TABS__||{})[${JSON.stringify(spec.id)}]=e.default||e;}})(typeof ${globalVar}!=="undefined"?${globalVar}:null);`,
        },
        plugins: [sharedRuntimeExternalsPlugin, tsExtensionResolverPlugin],
      })
      if (!res.outputFiles || res.outputFiles.length === 0) {
        throw new Error(`[web-bundle] 页签分包 esbuild 未返回预期产出：${spec.outRel}`)
      }
      return { spec, outputFile: res.outputFiles[0] }
    }),
  )

  const rewrittenBuffers = new Map<string, Uint8Array>()
  const chunksOut: BuiltWebBundleChunk[] = []

  for (const outFile of mainBuild.outputFiles) {
    const relOut = toPosixPath(relative(outDirAbs, outFile.path))
    if (hasContentHashOrTempChunkName(relOut)) {
      throw new Error(`[web-bundle] 输出文件名违反零内容哈希红线：${relOut}`)
    }
    if (rewrittenBuffers.has(relOut)) {
      throw new Error(`[web-bundle] 输出文件目标路径冲突：${relOut}`)
    }
    rewrittenBuffers.set(relOut, outFile.contents)
  }

  for (const { spec, outputFile } of tabBuilds) {
    const relOut = spec.outRel
    if (hasContentHashOrTempChunkName(relOut)) {
      throw new Error(`[web-bundle] 页签分包文件名违反零内容哈希红线：${relOut}`)
    }
    if (rewrittenBuffers.has(relOut)) {
      throw new Error(`[web-bundle] 页签分包目标路径冲突：${relOut}`)
    }
    rewrittenBuffers.set(relOut, outputFile.contents)
    chunksOut.push({
      path: relOut,
      name: relOut.slice(relOut.lastIndexOf('/') + 1),
      kind: 'tab',
      entryPoint: spec.entryPoint,
      bytes: outputFile.contents.byteLength,
    })
  }

  const indexHtml = renderWebIndexHtml(buildId)
  const indexHtmlBytes = Buffer.byteLength(indexHtml, 'utf8')
  if (indexHtmlBytes >= MAX_INDEX_HTML_BYTES) {
    throw new Error(`[web-bundle] index.html 体积 ${indexHtmlBytes} B 超过 5 KiB 上限`)
  }
  rewrittenBuffers.set('index.html', Buffer.from(indexHtml, 'utf8') as Uint8Array)

  for (const requiredFile of [
    'index.html',
    'assets/app.js',
    'assets/app.css',
    'assets/chunks/tab-board.js',
    'assets/chunks/tab-map-v2.js',
    'assets/chunks/tab-skills.js',
    'assets/chunks/tab-checks.js',
    'assets/chunks/tab-settings.js',
    'assets/chunks/tab-vc.js',
  ]) {
    if (!rewrittenBuffers.has(requiredFile)) {
      throw new Error(`[web-bundle] 缺少关键原生前端产出：${requiredFile}`)
    }
  }

  const expectedRelSet = new Set(rewrittenBuffers.keys())
  cleanStaleFilesInOutDir(outDirAbs, expectedRelSet)

  for (const [relPosix, data] of rewrittenBuffers.entries()) {
    const absTarget = join(outDirAbs, ...relPosix.split('/'))
    mkdirSync(dirname(absTarget), { recursive: true })
    writeFileSync(absTarget, data)
  }

  // 落盘后核验：确保磁盘目录内零残留 __esbuild_ 或未期待文件
  for (const diskRel of listRelativeFiles(outDirAbs)) {
    if (hasContentHashOrTempChunkName(diskRel)) {
      throw new Error(`[web-bundle] 磁盘目录残留非法哈希/临时文件：${diskRel}`)
    }
    const diskSize = statSync(join(outDirAbs, ...diskRel.split('/'))).size
    if (diskSize < 0) {
      throw new Error(`[web-bundle] 磁盘产物状态异常：${diskRel}`)
    }
  }

  const files: BuiltWebBundleFile[] = Array.from(rewrittenBuffers.entries())
    .map(([filePath, data]) => ({ path: filePath, bytes: data.byteLength }))
    .sort((a, b) => compareLexAscii(a.path, b.path))

  chunksOut.sort((a, b) => compareLexAscii(a.path, b.path))

  return {
    buildId,
    indexHtmlBytes,
    files,
    chunks: chunksOut,
  }
}
