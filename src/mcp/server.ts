/**
 * src/mcp/server.ts —— 无状态薄 MCP 代理总入口
 *
 * 单核架构职责边界（ADR 20261209 §2.3）：
 *   1. 不在进程内启动任何宿主引擎、后端房间或 SQLite 快照连接（100% 遵守 mcp-no-domain-import）。
 *   2. 模型可见工具共 12 个：10 个 `deck_*` 工单工具 + `suggest_next_steps`（纯内存本地直出）+
 *      `deck_status_bar`；应用可见（`visibility: ["app"]`）窄转发口仅保留 `deck_status_refresh` 与
 *      `deck_status_prefs`。彻底移除 `open_matt_skills_deck`、`deck_ui_rpc`、`deck_ui_storage`、
 *      `deck_ui_workspaces` 与 `ui://matt-skills-deck/app.html`。
 *   3. 所有业务工具经 `createThinMcpIpcClient` 通过本机 `127.0.0.1` 内部 IPC 通道转发至唯一 Sidecar
 *      守护进程；超过 4 秒不可达时诚实返回 `SidecarUnreachablePayload`，写操作断连绝不重发。
 *   4. Stdio 纯净性：CLI 模式下启动即把 `console.log/info/warn/debug` 重定向至 `stderr`。
 */

import * as fsSync from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  RootsListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js'

import { definition as deckContextDef } from '../deck/tools/context.js'
import { definition as deckIssueGetDef } from '../deck/tools/issue-get.js'
import { definition as deckMapSnapshotDef } from '../deck/tools/map-snapshot.js'
import { definition as deckIssueListDef } from '../deck/tools/issue-list.js'
import { definition as deckIssueCreateDef } from '../deck/tools/issue-create.js'
import { definition as deckMapPlanCreateDef } from '../deck/tools/map-plan-create.js'
import { definition as deckMapLinkDef } from '../deck/tools/map-link.js'
import { definition as deckIssuePatchDef } from '../deck/tools/issue-patch.js'
import { definition as deckIssueReportDef } from '../deck/tools/issue-report.js'
import { definition as deckWorkRouteDef } from '../deck/tools/work-route.js'
import {
  definition as suggestNextStepsDef,
  resolveSuggestItems,
} from '../deck/tools/suggest-next-steps.js'

import {
  type DeckToolName,
  type IpcPrefsMutateRequest,
  type IpcStatusBarReadData,
  type SidecarUnreachablePayload,
} from '../shared/api-contract/index.js'
import { resolvePluginDataDir, type EnvLookup } from '../shared/plugin-data-dir.js'
import {
  createThinMcpIpcClient,
  isSidecarUnreachablePayload,
  SidecarWriteDisconnectedError,
  type ThinMcpIpcClient,
  type ThinMcpIpcClientOptions,
} from './ipc-client.js'
import {
  createThinWorkspaceResolver,
  type ThinWorkspaceResolver,
} from './workspace-resolver.js'

export const SUGGEST_APP_URI = 'ui://matt-skills-deck/suggest.html'
export const STATUS_APP_URI = 'ui://matt-skills-deck/status.html'
export const MCP_APP_MIME = 'text/html;profile=mcp-app'

interface RawToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
}

const DECK_TOOL_DEFS: readonly RawToolDef[] = [
  deckContextDef,
  deckIssueGetDef,
  deckMapSnapshotDef,
  deckIssueListDef,
  deckIssueCreateDef,
  deckMapPlanCreateDef,
  deckMapLinkDef,
  deckIssuePatchDef,
  deckIssueReportDef,
  deckWorkRouteDef,
] as unknown as RawToolDef[]

const DECK_TOOL_NAMES = new Set<string>(DECK_TOOL_DEFS.map((d) => d.name))

const UI_RESOURCE_CSP = {
  connectDomains: [] as string[],
  resourceDomains: [] as string[],
}

export interface ThinMcpCliConfig {
  pluginRoot: string
  dataDir: string
}

export interface ThinMcpServerOptions {
  pluginRoot?: string
  dataDir?: string
  version?: string
  env?: EnvLookup | null
  homeDir?: string | null
  /** 可选注入自定义 IPC 客户端（单元测试用）。 */
  ipcClient?: ThinMcpIpcClient
  /** 可选透传给 `createThinMcpIpcClient` 的参数（如缩短测试退避窗口）。 */
  ipcClientOptions?: Omit<ThinMcpIpcClientOptions, 'dataDir' | 'env' | 'homeDir'>
  /** 可选诊断输出函数，默认写入 `process.stderr`。 */
  stderrWrite?: (line: string) => void
}

export interface ThinMcpServer {
  readonly server: Server
  readonly ipcClient: ThinMcpIpcClient
  readonly workspaces: ThinWorkspaceResolver
  readonly pluginRoot: string
  readonly dataDir: string
  readonly version: string
  connectStdio(): Promise<void>
  close(): Promise<void>
}

/** 保护 MCP Stdio stdout：将所有 `console` 非协议输出统一重定向到 `stderr`。 */
export function redirectConsoleToStderr(): void {
  const write = (tag: string, args: unknown[]) => {
    try {
      const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
      process.stderr.write(`[matt-deck:${tag}] ${line}\n`)
    } catch {
      // 忽略序列化或 stderr 异常
    }
  }
  console.log = (...args: unknown[]) => write('log', args)
  console.info = (...args: unknown[]) => write('info', args)
  console.warn = (...args: unknown[]) => write('warn', args)
  console.debug = (...args: unknown[]) => write('debug', args)
}

function detectDefaultPluginRoot(): string {
  const selfDir = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(selfDir, '..'), // 编译后 dist/mcp-server.mjs 的上一级
    path.resolve(selfDir, '..', '..'), // 源码 src/mcp/server.ts 的上两级
  ]
  for (const dir of candidates) {
    if (fsSync.existsSync(path.join(dir, 'plugin.json'))) {
      return dir
    }
  }
  return candidates[0]
}

/** 解析命令行 `--plugin-root` 与 `--data-dir` 参数，缺省遵循共享四级持久化目录推导。 */
export function parseThinMcpCliArgs(
  argv: string[],
  env: EnvLookup | null = process.env,
  homeDir: string | null = os.homedir(),
): ThinMcpCliConfig {
  let pluginRoot = detectDefaultPluginRoot()
  let dataDir = resolvePluginDataDir({ env, homeDir }) || path.join(os.homedir(), '.mattpocock-skills-deck')

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--plugin-root=')) {
      pluginRoot = path.resolve(arg.slice('--plugin-root='.length))
    } else if (arg === '--plugin-root' && argv[i + 1]) {
      pluginRoot = path.resolve(argv[++i])
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = path.resolve(arg.slice('--data-dir='.length))
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = path.resolve(argv[++i])
    }
  }

  return { pluginRoot, dataDir }
}

function readPluginVersion(pluginRoot: string): string {
  for (const name of ['plugin.json', 'package.json']) {
    try {
      const raw = fsSync.readFileSync(path.join(pluginRoot, name), 'utf8')
      const parsed = JSON.parse(raw) as { version?: string }
      if (parsed && typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim()
      }
    } catch {
      // 继续尝试下一个清单文件
    }
  }
  return '2.0.0'
}

function withOptionalCwdSchema(parameters: Record<string, unknown>): Record<string, unknown> {
  const props =
    parameters && typeof parameters.properties === 'object' && parameters.properties !== null
      ? { ...(parameters.properties as Record<string, unknown>) }
      : {}
  if (!('cwd' in props)) {
    props.cwd = {
      type: 'string',
      description: '可选：目标工作区目录绝对路径；省略时自动解析当前 Antigravity 工作区。',
    }
  }
  return {
    ...parameters,
    type: 'object',
    properties: props,
  }
}

function buildFallbackHtml(title: string): string {
  const safeTitle = title.replace(/[<>&"]/g, '')
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\';">',
    `<title>${safeTitle}</title>`,
    '</head>',
    '<body>',
    `<div id="root" data-fallback="true">${safeTitle}</div>`,
    '</body>',
    '</html>',
  ].join('')
}

function readUiHtmlResource(
  pluginRoot: string,
  filename: string,
  envOverrideKey: string,
  fallbackTitle: string,
): string {
  const overridePath = process.env[envOverrideKey]
  const candidates = [
    overridePath ? path.resolve(overridePath) : '',
    path.join(pluginRoot, 'dist', filename),
    path.join(pluginRoot, filename),
  ].filter(Boolean)

  for (const filePath of candidates) {
    try {
      if (fsSync.statSync(filePath).isFile()) {
        return fsSync.readFileSync(filePath, 'utf8')
      }
    } catch {
      // 继续检查下一个候选路径
    }
  }
  return buildFallbackHtml(fallbackTitle)
}

function formatShortTimestamp(epochMs: number): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return ''
  const d = new Date(epochMs)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatUnreachableToolResult(payload: SidecarUnreachablePayload) {
  const hintsText = payload.hints.map((h) => `- ${h}`).join('\n')
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: `${payload.message}\n${hintsText}`,
      },
    ],
    structuredContent: payload as unknown as Record<string, unknown>,
  }
}

function formatStatusBarResult(data: IpcStatusBarReadData, note: string) {
  const updatedAtStr = formatShortTimestamp(data.updatedAt)
  const payload = {
    ok: true,
    cwd: data.cwd,
    workspaceName: data.workspaceName,
    repoName: data.workspaceName,
    backendId: data.backendId ?? '',
    takeableCount: data.counts.ready,
    bugCount: data.counts.bugs,
    triageCount: data.counts.diagnostics,
    envPassed: data.counts.checksPassed,
    envTotal: data.counts.checksTotal,
    counts: data.counts,
    prefs: data.prefs,
    updatedAt: updatedAtStr,
    updatedAtMs: data.updatedAt,
    degraded: data.degraded === true,
    note,
  }

  const summaryText = data.cwd
    ? `MattSkills 状态（${data.workspaceName || data.cwd}）：可接 ${data.counts.ready} · 故障 ${data.counts.bugs} · 诊断 ${data.counts.diagnostics} · 环境 ${data.counts.checksPassed}/${data.counts.checksTotal}`
    : 'MattSkills 快捷状态条已加载（尚未检测到当前工作区，可在右侧面板选择项目）。'

  return {
    content: [{ type: 'text' as const, text: summaryText }],
    structuredContent: payload,
  }
}

/**
 * 创建无状态薄 MCP 代理服务器实例。
 */
export function createThinMcpServer(options: ThinMcpServerOptions = {}): ThinMcpServer {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const pluginRoot = options.pluginRoot ? path.resolve(options.pluginRoot) : detectDefaultPluginRoot()
  const dataDir = options.dataDir
    ? path.resolve(options.dataDir)
    : resolvePluginDataDir({ env, homeDir }) || path.join(os.homedir(), '.mattpocock-skills-deck')
  const version = options.version?.trim() || readPluginVersion(pluginRoot)
  const stderrWrite = options.stderrWrite ?? ((line: string) => process.stderr.write(line))

  const workspaces = createThinWorkspaceResolver({ dataDir, env, homeDir })
  const ipcClient =
    options.ipcClient ??
    createThinMcpIpcClient({
      dataDir,
      env,
      homeDir,
      ...options.ipcClientOptions,
    })

  const server = new Server(
    {
      name: 'mattpocock-skills-deck',
      version,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  )

  const refreshMcpRoots = async (): Promise<void> => {
    try {
      const caps = server.getClientCapabilities()
      if (!caps?.roots) return
      const res = await server.listRoots()
      if (res && Array.isArray(res.roots)) {
        workspaces.setMcpRoots(res.roots)
      }
    } catch {
      // 客户端未开放 roots 能力时静默跳过
    }
  }

  server.oninitialized = () => {
    void refreshMcpRoots()
  }

  server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
    await refreshMcpRoots()
  })

  // ---------- Resources：仅注册 suggest.html 与 status.html ----------
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: SUGGEST_APP_URI,
        name: 'MattSkillsDeck 下一步建议气泡',
        description: '在对话流中渲染 2~4 条可悬停查看理由与优缺点、点击即发送或附为上下文的下一步建议。',
        mimeType: MCP_APP_MIME,
        _meta: {
          ui: {
            prefersBorder: false,
            csp: UI_RESOURCE_CSP,
          },
        },
      },
      {
        uri: STATUS_APP_URI,
        name: 'MattSkillsDeck 对话内联快捷状态条',
        description: '在对话流中渲染紧凑胶囊快捷条（可接 / 故障 / 诊断 / 沉淀 / 交接 / 环境 / 刷新）。',
        mimeType: MCP_APP_MIME,
        _meta: {
          ui: {
            prefersBorder: false,
            csp: UI_RESOURCE_CSP,
          },
        },
      },
    ],
  }))

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params.uri
    if (uri === SUGGEST_APP_URI) {
      const html = readUiHtmlResource(
        pluginRoot,
        'ui-suggest.html',
        'SUGGEST_UI_HTML_PATH',
        'MattSkillsDeck 下一步建议',
      )
      return {
        contents: [
          {
            uri: SUGGEST_APP_URI,
            mimeType: MCP_APP_MIME,
            text: html,
            _meta: { ui: { prefersBorder: false, csp: UI_RESOURCE_CSP } },
          },
        ],
      }
    }
    if (uri === STATUS_APP_URI) {
      const html = readUiHtmlResource(
        pluginRoot,
        'ui-status.html',
        'STATUS_UI_HTML_PATH',
        'MattSkillsDeck 快捷状态条',
      )
      return {
        contents: [
          {
            uri: STATUS_APP_URI,
            mimeType: MCP_APP_MIME,
            text: html,
            _meta: { ui: { prefersBorder: false, csp: UI_RESOURCE_CSP } },
          },
        ],
      }
    }
    throw new Error(`未知资源地址：${uri}`)
  })

  // ---------- Tools：12 个模型可见工具 + 2 个 app-only 窄转发口 ----------
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const deckTools = DECK_TOOL_DEFS.map((def) => ({
      name: def.name,
      description: def.description,
      inputSchema: withOptionalCwdSchema(def.parameters),
    }))

    const suggestTool = {
      name: suggestNextStepsDef.name,
      description: suggestNextStepsDef.description,
      inputSchema: suggestNextStepsDef.parameters as Record<string, unknown>,
      _meta: {
        ui: {
          resourceUri: SUGGEST_APP_URI,
        },
      },
    }

    const statusBarTool = {
      name: 'deck_status_bar',
      title: 'MattSkills 快捷状态条',
      description:
        '在当前对话流下方渲染一条紧凑的 MattSkills 胶囊快捷状态条（展示当前项目的可接 / 故障 / 诊断 / 环境计数，并支持一键触发故障排查、诊断分诊、沉淀记录或交接上下文）。参数均可省略。',
      inputSchema: {
        type: 'object',
        properties: {
          cwd: {
            type: 'string',
            description: '可选：目标工作区目录绝对路径；省略时自动跟随当前 Antigravity 对话工作区。',
          },
          force: {
            type: 'boolean',
            description: '可选：是否强制跳过缓存重新拉取快照与环境链，默认 false。',
          },
          note: {
            type: 'string',
            description: '可选：在快捷条右侧显示的简短提示说明。',
          },
        },
      },
      _meta: {
        ui: {
          resourceUri: STATUS_APP_URI,
        },
      },
    }

    const appOnlyTools = [
      {
        name: 'deck_status_refresh',
        description: '内部接口：供对话内联快捷状态条经 Sidecar IPC 刷新实时项目计数与环境状态。',
        inputSchema: {
          type: 'object',
          properties: {
            cwd: { type: 'string' },
            force: { type: 'boolean' },
            note: { type: 'string' },
          },
        },
        _meta: {
          ui: { visibility: ['app'] },
        },
      },
      {
        name: 'deck_status_prefs',
        description: '内部接口：供对话内联快捷状态条经 Sidecar IPC 读写持久化偏好（ui-prefs.json）。',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['get', 'set', 'remove'] },
            key: { type: 'string' },
            value: { type: 'string' },
          },
          required: ['action'],
        },
        _meta: {
          ui: { visibility: ['app'] },
        },
      },
    ]

    return {
      tools: [...deckTools, suggestTool, statusBarTool, ...appOnlyTools],
    }
  })

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name
    const rawArgs = (
      request.params.arguments && typeof request.params.arguments === 'object'
        ? request.params.arguments
        : {}
    ) as Record<string, unknown>

    try {
      // 1. suggest_next_steps：纯内存本地直出，不依赖 Sidecar IPC
      if (name === suggestNextStepsDef.name) {
        const resolved = resolveSuggestItems(rawArgs)
        return {
          content: [
            {
              type: 'text',
              text: resolved.text,
            },
          ],
          structuredContent: {
            ok: resolved.accepted,
            reason: resolved.reason,
            items: resolved.items,
            counts: resolved.counts,
            notes: resolved.notes,
          },
        }
      }

      // 2. deck_status_bar 与 app-only deck_status_refresh：经 /ipc/v1/statusBar.read 转发
      if (name === 'deck_status_bar' || name === 'deck_status_refresh') {
        const explicitCwd =
          typeof rawArgs.cwd === 'string' && rawArgs.cwd.trim() ? rawArgs.cwd.trim() : undefined
        if (!explicitCwd) {
          await refreshMcpRoots()
        }
        const cwd = await workspaces.resolveCwd(explicitCwd)
        const forceRefresh = rawArgs.force === true
        const note = typeof rawArgs.note === 'string' ? rawArgs.note.trim() : ''

        const res = await ipcClient.readStatusBar({
          ...(cwd ? { cwd } : {}),
          forceRefresh,
        })
        if (isSidecarUnreachablePayload(res)) {
          return formatUnreachableToolResult(res)
        }
        if (!res.ok) {
          return {
            isError: true,
            content: [{ type: 'text', text: res.error.message }],
            structuredContent: { ok: false, error: res.error },
          }
        }
        return formatStatusBarResult(res.data, note)
      }

      // 3. app-only deck_status_prefs：经 /ipc/v1/prefs.mutate 转发
      if (name === 'deck_status_prefs') {
        const action = rawArgs.action
        let req: IpcPrefsMutateRequest
        if (action === 'get') {
          req = { action: 'get' }
        } else if (action === 'set' && typeof rawArgs.key === 'string' && rawArgs.key.trim()) {
          req = { action: 'set', key: rawArgs.key, value: String(rawArgs.value ?? '') }
        } else if (action === 'remove' && typeof rawArgs.key === 'string' && rawArgs.key.trim()) {
          req = { action: 'remove', key: rawArgs.key }
        } else {
          return {
            isError: true,
            content: [{ type: 'text', text: 'deck_status_prefs 参数无效：需要合法的 action 与 key' }],
            structuredContent: { ok: false, error: 'invalid prefs action' },
          }
        }

        const res = await ipcClient.mutatePrefs(req)
        if (isSidecarUnreachablePayload(res)) {
          return formatUnreachableToolResult(res)
        }
        if (!res.ok) {
          return {
            isError: true,
            content: [{ type: 'text', text: res.error.message }],
            structuredContent: { ok: false, error: res.error },
          }
        }
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            ok: true,
            prefs: res.data.prefs,
            entries: res.data.prefs,
          },
        }
      }

      // 4. 10 个 deck_* 工单工具：经 /ipc/v1/deck.exec 转发至唯一 Sidecar
      if (DECK_TOOL_NAMES.has(name)) {
        const explicitCwd =
          typeof rawArgs.cwd === 'string' && rawArgs.cwd.trim() ? rawArgs.cwd.trim() : undefined
        if (!explicitCwd) {
          await refreshMcpRoots()
        }
        const cwd = await workspaces.resolveCwd(explicitCwd)
        if (!cwd) {
          return {
            content: [
              {
                type: 'text',
                text: '未检测到当前工作区目录，请在调用参数中传入 cwd（工作区绝对路径），或先激活目标工作区后重试。',
              },
            ],
            structuredContent: { status: 'unsupported', reason: 'no-session-context' },
          }
        }

        const toolArgs = { ...rawArgs }
        delete toolArgs.cwd

        const sessionId = (await workspaces.resolveSessionId(cwd)) || 'antigravity-session'
        const res = await ipcClient.execDeckTool({
          tool: name as DeckToolName,
          args: toolArgs,
          cwd,
          sessionId,
        })
        if (isSidecarUnreachablePayload(res)) {
          return formatUnreachableToolResult(res)
        }
        if (!res.ok) {
          return {
            isError: true,
            content: [{ type: 'text', text: res.error.message }],
            structuredContent: { ok: false, error: res.error },
          }
        }

        return {
          content: res.data.content,
          ...(res.data.structuredContent !== undefined
            ? { structuredContent: res.data.structuredContent }
            : {}),
          ...(res.data.isError !== undefined ? { isError: res.data.isError } : {}),
        }
      }

      return {
        isError: true,
        content: [{ type: 'text', text: `未知工具：${name}` }],
      }
    } catch (err) {
      if (err instanceof SidecarWriteDisconnectedError) {
        stderrWrite(`[matt-deck] write disconnected after send (${name}): ${err.message}\n`)
        return {
          isError: true,
          content: [{ type: 'text', text: err.message }],
          structuredContent: {
            ok: false,
            error: {
              code: 'timeout',
              reason: err.code,
              tool: err.tool,
              message: err.message,
            },
          },
        }
      }
      const message = err instanceof Error ? err.message : String(err)
      stderrWrite(`[matt-deck] tool ${name} failed: ${message}\n`)
      return {
        isError: true,
        content: [{ type: 'text', text: `工具 ${name} 执行失败：${message}` }],
        structuredContent: { ok: false, error: message },
      }
    }
  })

  return {
    server,
    ipcClient,
    workspaces,
    pluginRoot,
    dataDir,
    version,
    async connectStdio(): Promise<void> {
      const transport = new StdioServerTransport()
      await server.connect(transport)
      stderrWrite(
        `[matt-deck] Thin MCP Proxy v${version} ready (pluginRoot=${pluginRoot}, dataDir=${dataDir})\n`,
      )
    },
    async close(): Promise<void> {
      await server.close()
    },
  }
}

/** CLI 入口：重定向 `console` 到 `stderr` 并启动 Stdio 薄 MCP 代理服务。 */
export async function runThinMcpCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  redirectConsoleToStderr()
  const config = parseThinMcpCliArgs(argv)
  const thinServer = createThinMcpServer({
    pluginRoot: config.pluginRoot,
    dataDir: config.dataDir,
  })
  await thinServer.connectStdio()
}

function isMainEntry(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const selfPath = fileURLToPath(import.meta.url)
    const entryResolved = path.resolve(entry)
    const selfResolved = path.resolve(selfPath)
    if (entryResolved === selfResolved) return true
    try {
      return fsSync.realpathSync(entryResolved) === fsSync.realpathSync(selfResolved)
    } catch {
      return false
    }
  } catch {
    return false
  }
}

if (isMainEntry()) {
  runThinMcpCli().catch((err) => {
    process.stderr.write(`[matt-deck] fatal error: ${String((err as Error)?.stack || err)}\n`)
    process.exit(1)
  })
}
