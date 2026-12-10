// src/server/sidecar-main.ts —— MattSkillsDeck 唯一 Sidecar 守护进程打包入口。
//
// 单核运行模型（ADR 20261209 §2.1 / §2.5）：
//   1. 进程顶部只创建一份 SidecarAssembly（含启动期 SQLite/Node/Electron 自检）与 7 大应用服务；
//   2. 同时拉起本机回环内部 IPC 服务（/ipc/v1/*），并将 { pid, instanceId, port, token } 原子写入
//      ${dataDir}/sidecar-ipc.json 供无状态薄 MCP 代理直连复用；
//   3. 正常宿主模式下经 sidecar_sdk 的 SidecarApp 挂接右侧面板页面与 /api/v1/* 强类型路由；
//      在 --standalone / MATT_DECK_SIDECAR_STANDALONE=1 模式下支持纯 Node 24 独立运行双通道与打包验证。

import * as fsSync from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  isWriteDeckTool,
  type IpcDeckExecData,
  type IpcDeckExecRequest,
  type IpcPrefsMutateData,
  type IpcPrefsMutateRequest,
  type IpcStatusBarReadData,
  type IpcStatusBarReadRequest,
  type StatusBarCounts,
} from '../shared/api-contract/index.js'
import { resolvePluginDataDir } from '../shared/plugin-data-dir.js'
import { createSidecarAssembly, type SidecarAssembly } from './assembly.js'
import { startInternalIpcServer, type InternalIpcServer } from './http/ipc-server.js'
import {
  createStaticWebHandler,
  createStaticWebRegistry,
  registerStaticWebRoutes,
} from './http/static-web.js'
import { createWebRouteHandler, registerWebRoutes } from './http/web-routes.js'
import { createSidecarServices, type SidecarServices } from './services/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export interface SidecarMainOptions {
  pluginRoot?: string
  dataDir?: string
  homeDir?: string
  env?: Record<string, string | undefined>
  standalone?: boolean
  webPort?: number
  webToken?: string
  webDir?: string
  stderrWrite?: (line: string) => void
  stdoutWrite?: (line: string) => void
  installSignalHandlers?: boolean
}

export interface RunningSidecarDaemon {
  readonly assembly: SidecarAssembly
  readonly services: SidecarServices
  readonly ipcServer: InternalIpcServer
  readonly webPort: number | null
  readonly standalone: boolean
  close(): Promise<void>
}

export function resolveSidecarPluginRoot(explicitRoot?: string): string {
  const candidates = [
    explicitRoot ? path.resolve(explicitRoot) : '',
    process.env.PLUGIN_ROOT ? path.resolve(process.env.PLUGIN_ROOT) : '',
    // 编译后位于 <pluginRoot>/sidecars/deck_pane/main.mjs
    path.resolve(__dirname, '../..'),
    process.cwd(),
  ].filter(Boolean)

  for (const dir of candidates) {
    try {
      if (fsSync.existsSync(path.join(dir, 'plugin.json'))) {
        return dir
      }
    } catch {
      // 继续尝试下一个候选根
    }
  }
  return candidates[0] || process.cwd()
}

export function resolveSidecarPluginVersion(pluginRoot: string): string {
  for (const name of ['plugin.json', 'package.json']) {
    try {
      const parsed = JSON.parse(fsSync.readFileSync(path.join(pluginRoot, name), 'utf8')) as {
        version?: string
      }
      if (parsed && typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim()
      }
    } catch {
      // 忽略缺省或解析失败的清单文件
    }
  }
  return '2.0.0'
}

export function parseSidecarMainArgs(argv: string[]): SidecarMainOptions {
  const opts: SidecarMainOptions = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--standalone') {
      opts.standalone = true
    } else if (arg.startsWith('--plugin-root=')) {
      opts.pluginRoot = arg.slice('--plugin-root='.length)
    } else if (arg === '--plugin-root' && argv[i + 1]) {
      opts.pluginRoot = argv[++i]
    } else if (arg.startsWith('--data-dir=')) {
      opts.dataDir = arg.slice('--data-dir='.length)
    } else if (arg === '--data-dir' && argv[i + 1]) {
      opts.dataDir = argv[++i]
    } else if (arg.startsWith('--home-dir=')) {
      opts.homeDir = arg.slice('--home-dir='.length)
    } else if (arg === '--home-dir' && argv[i + 1]) {
      opts.homeDir = argv[++i]
    } else if (arg.startsWith('--web-port=')) {
      const p = Number(arg.slice('--web-port='.length))
      if (Number.isInteger(p) && p >= 0 && p <= 65535) opts.webPort = p
    } else if (arg === '--web-port' && argv[i + 1]) {
      const p = Number(argv[++i])
      if (Number.isInteger(p) && p >= 0 && p <= 65535) opts.webPort = p
    } else if (arg.startsWith('--web-token=')) {
      opts.webToken = arg.slice('--web-token='.length)
    } else if (arg === '--web-token' && argv[i + 1]) {
      opts.webToken = argv[++i]
    } else if (arg.startsWith('--web-dir=')) {
      opts.webDir = arg.slice('--web-dir='.length)
    } else if (arg === '--web-dir' && argv[i + 1]) {
      opts.webDir = argv[++i]
    }
  }
  return opts
}

function collectIssueLabels(issue: Record<string, unknown>): Set<string> {
  const out = new Set<string>()
  const raw = issue.labels
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : [])

  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      out.add(item.trim().toLowerCase())
    } else if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
      const name = String((item as { name: string }).name).trim().toLowerCase()
      if (name) out.add(name)
    }
  }
  return out
}

function summarizeSnapshotOpenCounts(snapshot: Record<string, unknown> | null): {
  ready: number
  bugs: number
  diagnostics: number
} {
  if (!snapshot) return { ready: 0, bugs: 0, diagnostics: 0 }

  const seen = new Set<string>()
  const openRows: Record<string, unknown>[] = []

  const pushRow = (row: unknown): void => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return
    const rec = row as Record<string, unknown>
    const state = String(rec.state ?? rec.status ?? 'OPEN').toUpperCase()
    if (state === 'CLOSED') return
    const key = String(rec.effortId ?? '') + ':' + String(rec.key ?? rec.number ?? openRows.length)
    if (seen.has(key)) return
    seen.add(key)
    openRows.push(rec)
  }

  if (Array.isArray(snapshot.issues)) {
    for (const iss of snapshot.issues) pushRow(iss)
  }
  if (Array.isArray(snapshot.maps)) {
    for (const m of snapshot.maps) {
      if (m && typeof m === 'object' && Array.isArray((m as { tickets?: unknown[] }).tickets)) {
        for (const t of (m as { tickets: unknown[] }).tickets) pushRow(t)
      }
    }
  }

  let ready = 0
  let bugs = 0
  let diagnostics = 0

  for (const row of openRows) {
    const labels = collectIssueLabels(row)
    const isBug = labels.has('bug')
    const isDiagnostic = labels.has('needs-triage') || labels.has('needs-info')
    if (isBug) bugs += 1
    if (isDiagnostic) diagnostics += 1
    if (
      labels.has('ready-for-agent')
      || (!isBug && !isDiagnostic && !labels.has('ready-for-human') && !labels.has('wontfix'))
    ) {
      ready += 1
    }
  }

  return { ready, bugs, diagnostics }
}

function buildIpcHandlers(assembly: SidecarAssembly, services: SidecarServices) {
  return {
    health: () => assembly.runtime,

    async deckExec(req: IpcDeckExecRequest): Promise<IpcDeckExecData> {
      const res = await assembly.deckTools.exec(req.tool, req.args ?? {}, {
        cwd: req.cwd ?? '',
        sessionId: req.sessionId ?? 'antigravity-session',
      })
      if (isWriteDeckTool(req.tool) && (res.status === 'ok' || res.status === 'partial')) {
        const rawCwd = typeof req.cwd === 'string' ? req.cwd.trim() : ''
        if (rawCwd && typeof assembly.snapshotOps?.handleRefresh === 'function') {
          try {
            const cwd = await assembly.canonicalKey(rawCwd).catch(() => rawCwd)
            if (cwd) {
              await assembly.snapshotOps.handleRefresh({
                cwd,
                force: true,
                reason: 'write',
              })
            }
          } catch {
            // 吞掉次生刷新异常，不掩盖已成功执行的写工具回包
          }
        }
      }
      const rawData = (res as { data?: unknown }).data
      const summary = typeof res.text === 'string' ? res.text : ''
      let text = summary
      if (rawData !== undefined && rawData !== null) {
        const dataJson = JSON.stringify(rawData, null, 2)
        text = summary ? `${summary}\n\n${dataJson}` : dataJson
      }
      if (!text) {
        text = JSON.stringify(res)
      }
      return {
        content: [{ type: 'text', text }],
        structuredContent: res as unknown as Record<string, unknown>,
      }
    },

    async statusBarRead(req: IpcStatusBarReadRequest): Promise<IpcStatusBarReadData> {
      const prefsRes = await services.settingsLogs.getPrefs()
      const prefs = prefsRes.ok ? prefsRes.data.prefs : {}

      const rawCwd = typeof req.cwd === 'string' ? req.cwd.trim() : ''
      const cwd = rawCwd ? await assembly.canonicalKey(rawCwd).catch(() => rawCwd) : ''

      if (!cwd || !fsSync.existsSync(cwd)) {
        return {
          cwd: '',
          workspaceName: '',
          backendId: null,
          counts: {
            ready: 0,
            bugs: 0,
            diagnostics: 0,
            checksPassed: 0,
            checksTotal: 0,
          },
          prefs,
          updatedAt: Date.now(),
        }
      }

      let degraded = !assembly.runtime.sqliteAvailable
      if (req.forceRefresh === true && assembly.runtime.sqliteAvailable) {
        await services.snapshot.refresh({ cwd, force: true, reason: 'manual' }).catch(() => {
          degraded = true
        })
      }

      const [snapRes, checksRes] = await Promise.all([
        services.snapshot.read({ cwd }).catch(() => null),
        (req.forceRefresh === true
          ? services.checksSkills.runChecks({ cwd, force: true })
          : services.checksSkills.listChecks({ cwd })
        ).catch(() => null),
      ])

      let backendId: string | null = null
      let issueCounts = { ready: 0, bugs: 0, diagnostics: 0 }
      let updatedAt = Date.now()

      if (snapRes && snapRes.ok) {
        backendId = snapRes.data.backendId
        issueCounts = summarizeSnapshotOpenCounts(snapRes.data.snapshot)
        if (typeof snapRes.data.updatedAt === 'number' && snapRes.data.updatedAt > 0) {
          updatedAt = snapRes.data.updatedAt
        }
        if (snapRes.meta?.degraded) degraded = true
      } else {
        degraded = true
      }

      let checksPassed = 0
      let checksTotal = 0
      if (checksRes && checksRes.ok) {
        checksPassed = checksRes.data.passed
        checksTotal = checksRes.data.total
        if (!backendId && checksRes.data.backendId) {
          backendId = checksRes.data.backendId
        }
      } else {
        degraded = true
      }

      const counts: StatusBarCounts = {
        ready: issueCounts.ready,
        bugs: issueCounts.bugs,
        diagnostics: issueCounts.diagnostics,
        checksPassed,
        checksTotal,
      }

      return {
        cwd,
        workspaceName: path.basename(cwd) || cwd,
        backendId,
        counts,
        prefs,
        updatedAt,
        ...(degraded ? { degraded: true } : {}),
      }
    },

    async prefsMutate(req: IpcPrefsMutateRequest): Promise<IpcPrefsMutateData> {
      if (req.action === 'set') {
        const res = await services.settingsLogs.setPrefs({ key: req.key, value: req.value })
        if (!res.ok) throw new Error(res.error.message)
        return { prefs: res.data.prefs }
      }
      if (req.action === 'remove') {
        const res = await services.settingsLogs.removePrefs({ key: req.key })
        if (!res.ok) throw new Error(res.error.message)
        return { prefs: res.data.prefs }
      }
      const res = await services.settingsLogs.getPrefs()
      if (!res.ok) throw new Error(res.error.message)
      return { prefs: res.data.prefs }
    },
  }
}

/** 启动 MattSkillsDeck 唯一 Sidecar 守护进程（支持 Antigravity `sidecar_sdk` 模式与 `--standalone` 纯 Node 测试模式）。 */
export async function startSidecarDaemon(options: SidecarMainOptions = {}): Promise<RunningSidecarDaemon> {
  const envVars = options.env ?? process.env
  const standalone = options.standalone === true || envVars.MATT_DECK_SIDECAR_STANDALONE === '1'
  const homeDir = options.homeDir ? path.resolve(options.homeDir) : os.homedir()
  const pluginRoot = resolveSidecarPluginRoot(options.pluginRoot)
  const pluginVersion = resolveSidecarPluginVersion(pluginRoot)
  const dataDir = options.dataDir
    ? path.resolve(options.dataDir)
    : resolvePluginDataDir({
        env: envVars,
        homeDir,
        platform: process.platform === 'win32' ? 'win32' : 'posix',
      }) || path.join(homeDir, '.mattpocock-skills-deck')
  const stderrWrite = options.stderrWrite ?? ((line: string) => process.stderr.write(line))
  const stdoutWrite = options.stdoutWrite ?? ((line: string) => process.stdout.write(line))

  const assembly = await createSidecarAssembly({
    pluginRoot,
    dataDir,
    homeDir,
    pluginVersion,
    env: envVars,
    stderrWrite,
  })
  const services = createSidecarServices(assembly, {
    ...(options.env ? { shell: { env: envVars } } : {}),
  })

  let ipcServer: InternalIpcServer | null = null
  let closeWebServer: (() => Promise<void>) | null = null
  let webPort: number | null = null

  try {
    ipcServer = await startInternalIpcServer({
      dataDir,
      pluginVersion,
      handlers: buildIpcHandlers(assembly, services),
      stderrWrite,
    })

    const staticWeb = createStaticWebRegistry({
      pluginRoot,
      ...(options.webDir ? { webDir: options.webDir } : {}),
    })

    if (standalone) {
      const handleWeb = createWebRouteHandler(services, {
        ...(options.webToken ? { webToken: options.webToken } : {}),
      })
      const handleStaticWeb = createStaticWebHandler(staticWeb)
      const standaloneServer = http.createServer(async (req, res) => {
        try {
          if (await handleWeb(req, res)) return
          if (handleStaticWeb(req, res)) return
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: { code: 'workspace_not_found', message: 'Not Found' } }))
        } catch {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: { code: 'internal', message: 'Sidecar 内部异常' } }))
        }
      })

      await new Promise<void>((resolveReady, rejectReady) => {
        standaloneServer.once('error', rejectReady)
        standaloneServer.listen(options.webPort ?? 0, '127.0.0.1', () => resolveReady())
      })

      const addr = standaloneServer.address()
      webPort = addr && typeof addr === 'object' ? addr.port : null
      closeWebServer = () => new Promise<void>((resolveClose) => standaloneServer.close(() => resolveClose()))

      stdoutWrite(
        `SIDECAR_READY:${JSON.stringify({
          pid: ipcServer.pid,
          instanceId: ipcServer.instanceId,
          ipcPort: ipcServer.port,
          webPort,
          pluginVersion,
        })}\n`,
      )
    } else {
      const sdk = await import('sidecar_sdk')
      const app = new sdk.SidecarApp()
      registerStaticWebRoutes(app, staticWeb, { ResponseClass: sdk.Response })
      registerWebRoutes(app, services)
      await app.run()
      const parsedPort = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || '')
      webPort = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : null
      closeWebServer = async () => {
        if (typeof app.close === 'function') {
          await app.close()
        }
      }
    }
  } catch (err) {
    if (closeWebServer) await closeWebServer().catch(() => {})
    if (ipcServer) await ipcServer.close().catch(() => {})
    await assembly.dispose().catch(() => {})
    throw err
  }

  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    try {
      await closeWebServer?.()
    } catch {
      // 忽略 Web 端口关闭异常，确保继续清理 IPC 发现文件
    }
    try {
      await ipcServer?.close()
    } catch {
      // 忽略 IPC 关闭异常
    }
    try {
      await assembly.dispose()
    } catch {
      // 忽略装配释放异常
    }
  }

  if (options.installSignalHandlers !== false) {
    const shutdownAndExit = (): void => {
      void close().finally(() => {
        process.exit(0)
      })
    }
    process.once('SIGINT', shutdownAndExit)
    process.once('SIGTERM', shutdownAndExit)
    process.on('message', (msg: unknown) => {
      if (msg === 'shutdown') shutdownAndExit()
    })
  }

  return {
    assembly,
    services,
    ipcServer,
    webPort,
    standalone,
    close,
  }
}

function isMainEntry(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const selfPath = fileURLToPath(import.meta.url)
    const entryResolved = path.resolve(entry)
    const selfResolved = path.resolve(selfPath)
    if (entryResolved === selfResolved) return true
    return fsSync.realpathSync(entryResolved) === fsSync.realpathSync(selfResolved)
  } catch {
    return false
  }
}

if (isMainEntry()) {
  const cliOpts = parseSidecarMainArgs(process.argv.slice(2))
  startSidecarDaemon({ ...cliOpts, installSignalHandlers: true }).catch((err) => {
    process.stderr.write(`[mattskillsdeck:sidecar] fatal error: ${String((err as Error)?.stack || err)}\n`)
    process.exit(1)
  })
}
