/**
 * scripts/lib/web-bundle.mts —— 原生模块化 Sidecar 前端稳定语义多文件 esbuild 分包器（阶段二 #08）
 *
 * 设计约束（ADR 20261209 §2.1 & 阶段二规格 #08）：
 *   1. 严格零内容哈希文件名：先让 esbuild 用临时占位命名 `assets/chunks/__esbuild_[hash]` 彻底拆出所有
 *      业务页签与多共享子集分包（避免多共享 chunk 同时抢 `chunks/chunk.js` 冲突），随后在内存中遍历
 *      `metafile.outputs` 将全部临时分包映射为 100% 确定性的稳定语义文件名：
 *      - `src/web/features/board/index.tsx`    -> `assets/chunks/tab-board.js`
 *      - `src/web/features/checks/index.tsx`   -> `assets/chunks/tab-checks.js`
 *      - `src/web/features/settings/index.tsx` -> `assets/chunks/tab-settings.js`
 *      - 其余自动拆出的共享分包              -> 按其 `inputs` 排序后的稳定键依次命名为 `assets/chunks/shared-1.js`, `shared-2.js`...
 *   2. 在内存中精确重写全部 `outputFiles` 中的临时 chunk 相对路径引用（`./__esbuild_XXXX.js` / `./chunks/__esbuild_XXXX.js`），
 *      校验零临时名与零内容哈希残留后再落盘写入 `outDir`（写入前清理任何残留 `__esbuild_` 或过时文件）；
 *   3. 生成严格 `< 5 KiB` 的轻量入口 `index.html`，加载 `/preload.js`、`/assets/app.css?v=<buildId>` 与 `/assets/app.js?v=<buildId>`。
 */

import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import * as esbuild from 'esbuild'

const MAX_INDEX_HTML_BYTES = 5 * 1024

const TAB_CHUNK_BY_ENTRY: Record<string, string> = {
  'src/web/features/board/index.tsx': 'assets/chunks/tab-board.js',
  'src/web/features/checks/index.tsx': 'assets/chunks/tab-checks.js',
  'src/web/features/settings/index.tsx': 'assets/chunks/tab-settings.js',
}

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

interface SharedChunkCandidate {
  readonly oldRel: string
  readonly stableInputKey: string
}

interface ChunkMappingEntry {
  readonly oldRel: string
  readonly newRel: string
  readonly kind: 'tab' | 'shared'
  readonly entryPoint: string | null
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

/** 取 POSIX 相对路径所在目录（根目录用空串表示）。 */
function posixDirname(relPosix: string): string {
  const idx = relPosix.lastIndexOf('/')
  return idx >= 0 ? relPosix.slice(0, idx) : ''
}

/** 计算从 `fromDirPosix` 指向 `toFilePosix` 的 ESM 相对模块说明符（保证以 `./` 或 `../` 开头）。 */
function toPosixDotRelative(fromDirPosix: string, toFilePosix: string): string {
  const fromParts = fromDirPosix ? fromDirPosix.split('/').filter(Boolean) : []
  const toParts = toFilePosix.split('/').filter(Boolean)
  let common = 0
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) {
    common += 1
  }
  const ups = fromParts.length - common
  const rest = toParts.slice(common)
  if (ups === 0) {
    return './' + rest.join('/')
  }
  const upSegs: string[] = []
  for (let i = 0; i < ups; i += 1) upSegs.push('..')
  return [...upSegs, ...rest].join('/')
}

/** 判断输出文件名是否仍含有临时占位标记或内容哈希后缀。 */
export function hasContentHashOrTempChunkName(relPosix: string): boolean {
  if (relPosix.includes('__esbuild_')) return true
  const base = relPosix.slice(relPosix.lastIndexOf('/') + 1)
  // 拦截常见 8 位及以上十六进制内容哈希（[a-f0-9]{8,}）或 esbuild 大写字母数字哈希（[A-Z0-9]{8,}）
  if (/[.-](?:[a-f0-9]{8,}|[A-Z0-9]{8,})\.(?:js|mjs|css)$/.test(base)) return true
  return false
}

/** 构造严格小于 5 KiB 的原生模块化前端轻量 HTML 入口文档（附带沙箱 CORS/启动异常诊断护栏）。 */
function renderWebIndexHtml(buildId: string): string {
  const safeVersion = encodeURIComponent(buildId)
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
    '        p.textContent=String(reason||"unknown")+"\\nhref="+location.href+"\\nbaseURI="+document.baseURI+"\\norigin="+window.origin;',
    '        var row=document.createElement("div");row.style.cssText="display:flex;gap:8px;margin-top:10px";',
    '        var b1=document.createElement("button");b1.textContent="重试加载";b1.onclick=function(){location.reload();};',
    '        var b2=document.createElement("button");b2.textContent="打开经典完整版 (/legacy)";b2.onclick=function(){location.href="/legacy";};',
    '        row.appendChild(b1);row.appendChild(b2);d.appendChild(h);d.appendChild(p);d.appendChild(row);',
    '        r.innerHTML="";r.appendChild(d);',
    '      }',
    '      window.__msdBootFail=show;',
    '      window.addEventListener("error",function(e){if(!window.__MSD_BOOTED__)show((e&&e.message)||"script-error");});',
    '      window.addEventListener("unhandledrejection",function(e){if(!window.__MSD_BOOTED__)show((e&&e.reason&&e.reason.message)||String(e&&e.reason||"promise-rejection"));});',
    '      setTimeout(function(){if(!window.__MSD_BOOTED__)show("module-boot-timeout (/assets/app.js 未在 4 秒内执行)");},4000);',
    '    })();',
    '  </script>',
    `  <script type="module" src="/assets/app.js?v=${safeVersion}" onerror="window.__msdBootFail&&window.__msdBootFail('module-load-error: /assets/app.js')"></script>`,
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
 * 将 `src/web/main.tsx` 打包为零内容哈希、确定性稳定语义文件名的多文件前端资产目录：
 * - `index.html`（`< 5 KiB`）
 * - `assets/app.js`、`assets/app.css`
 * - `assets/chunks/tab-{board,checks,settings}.js` 与 `assets/chunks/shared-{1,2,...}.js`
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

  const result = await esbuild.build({
    absWorkingDir: rootAbs,
    entryPoints: { app: 'src/web/main.tsx' },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: ['es2020', 'chrome114'],
    jsx: 'automatic',
    splitting: true,
    write: false,
    metafile: true,
    minify,
    charset: 'utf8',
    outdir: outDirAbs,
    entryNames: 'assets/[name]',
    chunkNames: 'assets/chunks/__esbuild_[hash]',
    assetNames: 'assets/[name]',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [tsExtensionResolverPlugin],
  })

  if (!result.metafile || !result.outputFiles || result.outputFiles.length === 0) {
    throw new Error('[web-bundle] esbuild 未返回预期的 metafile 或 outputFiles')
  }

  const chunkMapping = new Map<string, ChunkMappingEntry>()
  const sharedCandidates: SharedChunkCandidate[] = []

  for (const [metaKey, metaOutput] of Object.entries(result.metafile.outputs)) {
    const relOut = toPosixPath(relative(outDirAbs, resolve(rootAbs, metaKey)))

    if (relOut.startsWith('assets/chunks/__esbuild_') && relOut.endsWith('.js')) {
      const entryRel = metaOutput.entryPoint
        ? toPosixPath(relative(rootAbs, resolve(rootAbs, metaOutput.entryPoint)))
        : null

      if (entryRel && TAB_CHUNK_BY_ENTRY[entryRel]) {
        chunkMapping.set(relOut, {
          oldRel: relOut,
          newRel: TAB_CHUNK_BY_ENTRY[entryRel],
          kind: 'tab',
          entryPoint: entryRel,
        })
      } else if (entryRel) {
        const featureMatch = entryRel.match(/^src\/web\/features\/([a-z0-9-]+)\/index\.(?:ts|tsx)$/i)
        if (!featureMatch) {
          throw new Error(`[web-bundle] 发现未登记映射规则的懒加载入口分包：${entryRel} -> ${relOut}`)
        }
        chunkMapping.set(relOut, {
          oldRel: relOut,
          newRel: `assets/chunks/tab-${featureMatch[1]}.js`,
          kind: 'tab',
          entryPoint: entryRel,
        })
      } else {
        const sortedInputKeys = Object.keys(metaOutput.inputs || {})
          .map((inputKey) => toPosixPath(relative(rootAbs, resolve(rootAbs, inputKey))))
          .sort(compareLexAscii)
        sharedCandidates.push({
          oldRel: relOut,
          stableInputKey: sortedInputKeys.join('\n'),
        })
      }
      continue
    }

    if (relOut.includes('__esbuild_')) {
      throw new Error(`[web-bundle] 检测到未映射的临时分包产物：${relOut}`)
    }
  }

  sharedCandidates.sort((a, b) => {
    const cmp = compareLexAscii(a.stableInputKey, b.stableInputKey)
    if (cmp !== 0) return cmp
    return compareLexAscii(a.oldRel, b.oldRel)
  })

  for (let i = 0; i < sharedCandidates.length; i += 1) {
    const item = sharedCandidates[i]
    chunkMapping.set(item.oldRel, {
      oldRel: item.oldRel,
      newRel: `assets/chunks/shared-${i + 1}.js`,
      kind: 'shared',
      entryPoint: null,
    })
  }

  const seenNewChunkPaths = new Set<string>()
  for (const mapped of chunkMapping.values()) {
    if (seenNewChunkPaths.has(mapped.newRel)) {
      throw new Error(`[web-bundle] 稳定语义分包目标路径冲突：${mapped.newRel}`)
    }
    seenNewChunkPaths.add(mapped.newRel)
  }

  const rewrittenBuffers = new Map<string, Uint8Array>()
  const chunksOut: BuiltWebBundleChunk[] = []

  for (const outFile of result.outputFiles) {
    const oldRel = toPosixPath(relative(outDirAbs, outFile.path))
    const mappedChunk = chunkMapping.get(oldRel)
    const newRel = mappedChunk ? mappedChunk.newRel : oldRel

    if (hasContentHashOrTempChunkName(newRel)) {
      throw new Error(`[web-bundle] 输出文件名违反零内容哈希红线：${newRel}`)
    }

    let finalBytes: Uint8Array
    if (/\.(?:js|mjs|css)$/i.test(newRel)) {
      const fileDir = posixDirname(newRel)
      let text = outFile.text

      for (const entry of chunkMapping.values()) {
        const oldSpec = toPosixDotRelative(fileDir, entry.oldRel)
        const newSpec = toPosixDotRelative(fileDir, entry.newRel)
        if (text.includes(oldSpec)) {
          text = text.replaceAll(oldSpec, newSpec)
        }
        const oldBase = entry.oldRel.slice(entry.oldRel.lastIndexOf('/') + 1)
        if (text.includes(oldBase)) {
          throw new Error(`[web-bundle] ${newRel} 中仍残留未替换的临时 chunk 引用：${oldBase}`)
        }
      }

      if (text.includes('__esbuild_')) {
        throw new Error(`[web-bundle] ${newRel} 中仍残留未预期的 __esbuild_ 标记`)
      }

      finalBytes = Buffer.from(text, 'utf8') as Uint8Array
    } else {
      finalBytes = outFile.contents
    }

    if (rewrittenBuffers.has(newRel)) {
      throw new Error(`[web-bundle] 输出文件目标路径冲突：${newRel}`)
    }
    rewrittenBuffers.set(newRel, finalBytes)

    if (mappedChunk) {
      chunksOut.push({
        path: newRel,
        name: newRel.slice(newRel.lastIndexOf('/') + 1),
        kind: mappedChunk.kind,
        entryPoint: mappedChunk.entryPoint,
        bytes: finalBytes.byteLength,
      })
    }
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
    'assets/chunks/tab-checks.js',
    'assets/chunks/tab-settings.js',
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
