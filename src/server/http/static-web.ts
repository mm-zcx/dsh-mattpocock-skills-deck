// src/server/http/static-web.ts —— Sidecar 静态 Web 分包扫描、精确路由注册与基于 mtimeMs + size 的内存缓存服务。
//
// 设计约束（ADR 20261209 §2.1 &调研笔记 §1.1 / §2.3）：
//   1. 启动时递归扫描 Web 静态目录（默认 <pluginRoot>/sidecars/deck_pane/web），按正斜杠规范化后
//      逐一注册精确路径（严禁通配符、严禁路径穿越）；
//   2. 内存缓存通过 statSync(absPath) 的 mtimeMs + size 双重校验：未变化命中缓存；
//      Windows 运行期就地覆写（如 cpSync 热更新）后立即重读最新字节，零 404；文件被删则返回 404；
//   3. 统一附带 Cache-Control: no-cache 与精确 Content-Type；
//   4. 单独提供 /legacy 经典旧壳回退路由（服务 <pluginRoot>/sidecars/deck_pane/index.html），
//      并在 web/index.html 尚未构建就绪时由 / 安全兜底经典旧壳，保证过渡期零中断。

import * as fsSync from 'node:fs'
import type * as http from 'node:http'
import * as path from 'node:path'

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
}

const RESERVED_WEB_ROUTES = new Set(['/legacy', '/preload.js'])

export interface SidecarPageResponse {
  readonly body: string | Uint8Array
  readonly contentType: string
  readonly status: number
  readonly headers?: Record<string, string>
}

export type SidecarResponseConstructor<TResponse = SidecarPageResponse> = new (
  body: string | Uint8Array,
  init?: {
    contentType?: string
    status?: number
    headers?: Record<string, string>
  },
) => TResponse

export interface StaticWebSidecarAppLike<TResponse = SidecarPageResponse> {
  page(
    routePath: string,
    handler: () => Promise<TResponse | string> | TResponse | string,
  ): void
}

export interface StaticWebRouteEntry {
  readonly routePath: string
  readonly absPath: string
  readonly rootRealPath: string | null
  readonly contentType: string
}

export interface StaticWebAssetCacheEntry {
  readonly mtimeMs: number
  readonly size: number
  readonly body: Buffer
}

export type StaticWebReadResult =
  | {
      readonly ok: true
      readonly status: 200
      readonly contentType: string
      readonly body: Buffer
      readonly cacheHit: boolean
    }
  | {
      readonly ok: false
      readonly status: 404
    }

export interface StaticWebRegistryOptions {
  /** 插件根目录，用于推导默认 webDir 与经典 legacy HTML 路径。 */
  pluginRoot: string
  /** 可选自定义 Web 静态分包目录，默认 `<pluginRoot>/sidecars/deck_pane/web`。 */
  webDir?: string
  /** 可选自定义经典回退 HTML 路径，默认 `<pluginRoot>/sidecars/deck_pane/index.html`。 */
  legacyHtmlPath?: string
}

export interface StaticWebRegistry {
  readonly webDir: string
  readonly legacyHtmlPath: string
  readonly usingLegacyRootFallback: boolean
  readonly routes: ReadonlyMap<string, StaticWebRouteEntry>
  readAsset(routePath: string): StaticWebReadResult
}

export interface RegisterStaticWebRoutesOptions<TResponse = SidecarPageResponse> {
  ResponseClass?: SidecarResponseConstructor<TResponse>
}

/** 按文件扩展名解析精确 MIME 类型，默认回退 application/octet-stream。 */
export function resolveStaticMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  return MIME_TYPES[ext] ?? 'application/octet-stream'
}

/**
 * 从 HTTP 请求 URL 中提取并严格校验精确静态路由路径：
 * - 剥离 `?query` 与 `#hash`（兼容 `?v=<buildId>` 参数）；
 * - 拒绝任何 `.`、`..`、反斜杠 `\`、空字节 `\0` 与百分号编码穿越（如 `/%2e%2e/`）；
 * - 不做路径折叠，确保越界请求一律无法命中任何静态路由。
 */
export function normalizeStaticRequestPath(rawUrl: string | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null
  const queryIdx = rawUrl.indexOf('?')
  const hashIdx = rawUrl.indexOf('#')
  const cutIdx =
    queryIdx >= 0 && hashIdx >= 0
      ? Math.min(queryIdx, hashIdx)
      : Math.max(queryIdx, hashIdx)
  const rawPath = cutIdx >= 0 ? rawUrl.slice(0, cutIdx) : rawUrl
  if (!rawPath.startsWith('/') || rawPath.includes('\\') || rawPath.includes('\0')) {
    return null
  }
  if (rawPath === '/') return '/'

  const rawSegments = rawPath.split('/')
  const decodedSegments: string[] = ['']
  for (let i = 1; i < rawSegments.length; i += 1) {
    const seg = rawSegments[i]
    if (seg === '.' || seg === '..') return null
    let decoded: string
    try {
      decoded = decodeURIComponent(seg)
    } catch {
      return null
    }
    if (
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0')
    ) {
      return null
    }
    decodedSegments.push(decoded)
  }
  return decodedSegments.join('/')
}

function isWithinRealRoot(rootRealPath: string, targetPath: string): boolean {
  try {
    const targetRealPath = fsSync.realpathSync(targetPath)
    const rel = path.relative(rootRealPath, targetRealPath)
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  } catch {
    return false
  }
}

function isReservedWebRoute(routePath: string): boolean {
  if (RESERVED_WEB_ROUTES.has(routePath)) return true
  return (
    routePath.startsWith('/api/') ||
    routePath.startsWith('/ipc/') ||
    routePath.startsWith('/_sidecar/')
  )
}

function scanWebDirectory(
  webDir: string,
  routes: Map<string, StaticWebRouteEntry>,
): void {
  let rootRealPath: string
  try {
    const rootStat = fsSync.statSync(webDir)
    if (!rootStat.isDirectory()) return
    rootRealPath = fsSync.realpathSync(webDir)
  } catch {
    return
  }

  const walk = (currentDir: string, relPrefix: string): void => {
    let entries: fsSync.Dirent[]
    try {
      entries = fsSync.readdirSync(currentDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      const absPath = path.join(currentDir, entry.name)
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name

      let isDir = entry.isDirectory()
      let isFile = entry.isFile()
      if (entry.isSymbolicLink()) {
        try {
          const st = fsSync.statSync(absPath)
          isDir = st.isDirectory()
          isFile = st.isFile()
        } catch {
          continue
        }
      }

      if (isDir) {
        if (isWithinRealRoot(rootRealPath, absPath)) {
          walk(absPath, relPosix)
        }
        continue
      }

      if (!isFile) continue
      if (!isWithinRealRoot(rootRealPath, absPath)) continue

      const routePath = `/${relPosix}`
      if (isReservedWebRoute(routePath)) continue

      const contentType = resolveStaticMimeType(absPath)
      routes.set(routePath, {
        routePath,
        absPath,
        rootRealPath,
        contentType,
      })

      if (relPosix === 'index.html') {
        routes.set('/', {
          routePath: '/',
          absPath,
          rootRealPath,
          contentType: 'text/html; charset=utf-8',
        })
      }
    }
  }

  walk(webDir, '')
}

/** 创建静态 Web 资源扫描表与按 `mtimeMs` + `size` 校验的内存缓存器。 */
export function createStaticWebRegistry(options: StaticWebRegistryOptions): StaticWebRegistry {
  const pluginRoot = path.resolve(options.pluginRoot)
  const webDir = options.webDir
    ? path.resolve(options.webDir)
    : path.join(pluginRoot, 'sidecars', 'deck_pane', 'web')
  const legacyHtmlPath = options.legacyHtmlPath
    ? path.resolve(options.legacyHtmlPath)
    : path.join(pluginRoot, 'sidecars', 'deck_pane', 'index.html')

  const routes = new Map<string, StaticWebRouteEntry>()
  const cache = new Map<string, StaticWebAssetCacheEntry>()

  scanWebDirectory(webDir, routes)

  // /legacy 始终精确指向经典单文件 HTML，供过渡期未迁移页签回退使用
  routes.set('/legacy', {
    routePath: '/legacy',
    absPath: legacyHtmlPath,
    rootRealPath: null,
    contentType: 'text/html; charset=utf-8',
  })

  // 当 web/index.html 尚未构建就绪时，/ 安全回退至经典旧壳，保证过渡期零中断
  const usingLegacyRootFallback = !routes.has('/')
  if (usingLegacyRootFallback) {
    routes.set('/', {
      routePath: '/',
      absPath: legacyHtmlPath,
      rootRealPath: null,
      contentType: 'text/html; charset=utf-8',
    })
  }

  const readAsset = (routePath: string): StaticWebReadResult => {
    const entry = routes.get(routePath)
    if (!entry) return { ok: false, status: 404 }

    let stat: fsSync.Stats
    try {
      stat = fsSync.statSync(entry.absPath)
    } catch {
      cache.delete(entry.absPath)
      return { ok: false, status: 404 }
    }

    if (!stat.isFile()) {
      cache.delete(entry.absPath)
      return { ok: false, status: 404 }
    }

    if (entry.rootRealPath && !isWithinRealRoot(entry.rootRealPath, entry.absPath)) {
      cache.delete(entry.absPath)
      return { ok: false, status: 404 }
    }

    const cached = cache.get(entry.absPath)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return {
        ok: true,
        status: 200,
        contentType: entry.contentType,
        body: cached.body,
        cacheHit: true,
      }
    }

    let body: Buffer
    try {
      body = fsSync.readFileSync(entry.absPath)
    } catch {
      cache.delete(entry.absPath)
      return { ok: false, status: 404 }
    }

    cache.set(entry.absPath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      body,
    })

    return {
      ok: true,
      status: 200,
      contentType: entry.contentType,
      body,
      cacheHit: false,
    }
  }

  return {
    webDir,
    legacyHtmlPath,
    usingLegacyRootFallback,
    routes,
    readAsset,
  }
}

/** 将扫描到的精确静态资源路由与 `/legacy` 逐条注册到 Antigravity `SidecarApp.page`。 */
export function registerStaticWebRoutes<TResponse = SidecarPageResponse>(
  app: StaticWebSidecarAppLike<TResponse>,
  registry: StaticWebRegistry,
  options: RegisterStaticWebRoutesOptions<TResponse> = {},
): string[] {
  const registeredPaths: string[] = []

  for (const entry of registry.routes.values()) {
    const routePath = entry.routePath
    app.page(routePath, () => {
      const result = registry.readAsset(routePath)
      const init: {
        status: number
        contentType: string
        headers: Record<string, string>
      } = result.ok
        ? {
            status: 200,
            contentType: result.contentType,
            headers: {
              'Cache-Control': 'no-cache',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            },
          }
        : {
            status: 404,
            contentType: 'text/plain; charset=utf-8',
            headers: {
              'Cache-Control': 'no-store',
              'Access-Control-Allow-Origin': '*',
            },
          }
      const body = result.ok ? result.body : 'Not Found'

      if (options.ResponseClass) {
        return new options.ResponseClass(body, init)
      }
      return {
        body,
        contentType: init.contentType,
        status: init.status,
        headers: init.headers,
      } as unknown as TResponse
    })
    registeredPaths.push(routePath)
  }

  return registeredPaths
}

/** 创建供 `--standalone` 独立模式与自动化测试使用的标准 `node:http` 静态资源请求处理器。 */
export function createStaticWebHandler(
  registry: StaticWebRegistry,
): (req: http.IncomingMessage, res: http.ServerResponse) => boolean {
  return (req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      return false
    }

    const routePath = normalizeStaticRequestPath(req.url)
    if (!routePath || !registry.routes.has(routePath)) {
      return false
    }

    const result = registry.readAsset(routePath)
    if (!result.ok) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(method === 'HEAD' ? undefined : 'Not Found')
      return true
    }

    res.writeHead(200, {
      'Content-Type': result.contentType,
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Content-Length': String(result.body.length),
    })
    res.end(method === 'HEAD' ? undefined : result.body)
    return true
  }
}
