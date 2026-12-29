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

import {
  definition as suggestNextStepsDef,
  resolveSuggestItems,
} from '../deck/tools/suggest-next-steps.js'
import {
  type DeckToolName,
  type IpcPrefsMutateRequest,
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
  parseOptionalCwdArg,
  parsePrefsMutateArgs,
  sanitizeStatusNote,
  sanitizeUpstreamError,
} from './ipc-transport.js'
import {
  buildToolList,
  DECK_TOOL_NAMES,
  detectDefaultPluginRoot,
  formatStatusBarResult,
  formatToolFailureMessage,
  formatUnreachableToolResult,
  MCP_APP_MIME,
  parseThinMcpCliArgs,
  readPluginVersion,
  readUiHtmlResource,
  redirectConsoleToStderr,
  STATUS_APP_URI,
  SUGGEST_APP_URI,
  UI_RESOURCE_CSP,
  type ThinMcpCliConfig,
} from './server-helpers.js'
import {
  createThinWorkspaceResolver,
  type ThinWorkspaceResolver,
} from './workspace-resolver.js'

export {
  MCP_APP_MIME,
  parseThinMcpCliArgs,
  redirectConsoleToStderr,
  STATUS_APP_URI,
  SUGGEST_APP_URI,
  type ThinMcpCliConfig,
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
    { name: 'mattpocock-skills-deck', version },
    { capabilities: { tools: {}, resources: {} } },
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
      // 客户端未开放 roots 能力时静默跳过。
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
        _meta: { ui: { prefersBorder: false, csp: UI_RESOURCE_CSP } },
      },
      {
        uri: STATUS_APP_URI,
        name: 'MattSkillsDeck 对话内联快捷状态条',
        description: '在对话流中渲染紧凑胶囊快捷条（可接 / 故障 / 诊断 / 沉淀 / 交接 / 环境 / 刷新）。',
        mimeType: MCP_APP_MIME,
        _meta: { ui: { prefersBorder: false, csp: UI_RESOURCE_CSP } },
      },
    ],
  }))

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params.uri
    if (uri === SUGGEST_APP_URI) {
      const html = readUiHtmlResource(pluginRoot, 'ui-suggest.html', 'SUGGEST_UI_HTML_PATH', 'MattSkillsDeck 下一步建议')
      return {
        contents: [{ uri: SUGGEST_APP_URI, mimeType: MCP_APP_MIME, text: html, _meta: { ui: { prefersBorder: false, csp: UI_RESOURCE_CSP } } }],
      }
    }
    if (uri === STATUS_APP_URI) {
      const html = readUiHtmlResource(pluginRoot, 'ui-status.html', 'STATUS_UI_HTML_PATH', 'MattSkillsDeck 快捷状态条')
      return {
        contents: [{ uri: STATUS_APP_URI, mimeType: MCP_APP_MIME, text: html, _meta: { ui: { prefersBorder: false, csp: UI_RESOURCE_CSP } } }],
      }
    }
    throw new Error(`未知资源地址：${formatToolFailureMessage(uri)}`)
  })

  // ---------- Tools：12 个模型可见工具 + 2 个 app-only 窄转发口 ----------
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: buildToolList(),
  }))

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = typeof request.params?.name === 'string' ? request.params.name : ''
    const rawArgs = (
      request.params?.arguments && typeof request.params.arguments === 'object' && !Array.isArray(request.params.arguments)
        ? request.params.arguments
        : {}
    ) as Record<string, unknown>

    try {
      // 1. suggest_next_steps：纯内存本地直出，不依赖 Sidecar IPC。
      if (name === suggestNextStepsDef.name) {
        const resolved = resolveSuggestItems(rawArgs)
        return {
          content: [{ type: 'text', text: resolved.text }],
          structuredContent: {
            ok: resolved.accepted,
            reason: resolved.reason,
            items: resolved.items,
            counts: resolved.counts,
            notes: resolved.notes,
          },
        }
      }

      // 2. deck_status_bar 与 app-only deck_status_refresh：经 /ipc/v1/statusBar.read 转发。
      if (name === 'deck_status_bar' || name === 'deck_status_refresh') {
        const cwdArg = parseOptionalCwdArg(rawArgs.cwd)
        if (!cwdArg.ok) return { isError: true, content: [{ type: 'text', text: cwdArg.message }], structuredContent: { ok: false, error: 'invalid_input' } }
        if (!cwdArg.cwd) await refreshMcpRoots()
        const cwd = await workspaces.resolveCwd(cwdArg.cwd)
        const forceRefresh = rawArgs.force === true
        const note = sanitizeStatusNote(rawArgs.note)

        const res = await ipcClient.readStatusBar({ ...(cwd ? { cwd } : {}), forceRefresh })
        if (isSidecarUnreachablePayload(res)) return formatUnreachableToolResult(res)
        if (!res.ok) {
          const safeErr = sanitizeUpstreamError(res.error as { code: string; message: string; [k: string]: unknown })
          return { isError: true, content: [{ type: 'text', text: safeErr.message }], structuredContent: { ok: false, error: safeErr } }
        }
        return formatStatusBarResult(res.data, note)
      }

      // 3. app-only deck_status_prefs：经 /ipc/v1/prefs.mutate 转发。
      if (name === 'deck_status_prefs') {
        const parsed = parsePrefsMutateArgs(rawArgs)
        if (!parsed.ok) return { isError: true, content: [{ type: 'text', text: parsed.message }], structuredContent: { ok: false, error: 'invalid prefs action' } }
        const res = await ipcClient.mutatePrefs(parsed.req as IpcPrefsMutateRequest)
        if (isSidecarUnreachablePayload(res)) return formatUnreachableToolResult(res)
        if (!res.ok) {
          const safeErr = sanitizeUpstreamError(res.error as { code: string; message: string; [k: string]: unknown })
          return { isError: true, content: [{ type: 'text', text: safeErr.message }], structuredContent: { ok: false, error: safeErr } }
        }
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: { ok: true, prefs: res.data.prefs, entries: res.data.prefs },
        }
      }

      // 4. 10 个 deck_* 工单工具：经 /ipc/v1/deck.exec 转发至唯一 Sidecar。
      if (DECK_TOOL_NAMES.has(name)) {
        const cwdArg = parseOptionalCwdArg(rawArgs.cwd)
        if (!cwdArg.ok) return { isError: true, content: [{ type: 'text', text: cwdArg.message }], structuredContent: { ok: false, error: 'invalid_input' } }
        if (!cwdArg.cwd) await refreshMcpRoots()
        const cwd = await workspaces.resolveCwd(cwdArg.cwd)
        if (!cwd) {
          return {
            content: [{ type: 'text', text: '未检测到当前工作区目录，请在调用参数中传入 cwd（工作区绝对路径），或先激活目标工作区后重试。' }],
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
        if (isSidecarUnreachablePayload(res)) return formatUnreachableToolResult(res)
        if (!res.ok) {
          const safeErr = sanitizeUpstreamError(res.error as { code: string; message: string; [k: string]: unknown })
          return { isError: true, content: [{ type: 'text', text: safeErr.message }], structuredContent: { ok: false, error: safeErr } }
        }
        if (!res.data || !Array.isArray(res.data.content)) {
          return {
            isError: true,
            content: [{ type: 'text', text: `工具 ${name} 收到格式异常的 Sidecar 响应，请先查询确认当前状态后再决定是否重试。` }],
            structuredContent: { ok: false, error: 'invalid_sidecar_response' },
          }
        }
        return {
          content: res.data.content,
          ...(res.data.structuredContent !== undefined ? { structuredContent: res.data.structuredContent } : {}),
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
      const message = formatToolFailureMessage(err)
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
      stderrWrite(`[matt-deck] Thin MCP Proxy v${version} ready (pluginRoot=${pluginRoot}, dataDir=${dataDir})\n`)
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
    process.stderr.write(`[matt-deck] fatal error: ${formatToolFailureMessage(err)}\n`)
    process.exit(1)
  })
}
