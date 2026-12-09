/**
 * src/antigravity/mcp-server.ts —— MattSkillsDeck 原生 Antigravity MCP Server
 *
 * 单进程承载整套后端与界面服务：
 *   - 10 个 deck_* 工单追踪工具（模型直接调用，与面板共用同一套 SQLite 快照库、闸与房间）
 *   - suggest_next_steps 工具（附带 ui://matt-skills-deck/suggest.html 对话内联气泡界面）
 *   - open_matt_skills_deck 工具（附带 ui://matt-skills-deck/app.html，注册 aux_pane + global 双入口）
 *   - 仅界面可见（visibility: ["app"]）的 deck_ui_rpc / deck_ui_storage / deck_ui_workspaces
 *
 * Stdio 安全约束：所有非协议日志统一写向 process.stderr，严禁向 process.stdout 输出杂音。
 */

import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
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

import { bootAntigravityHostRuntime, type HostRuntime } from './host-runtime.js'
import { WorkspaceResolver } from './workspace-resolver.js'

// 保护 MCP Stdio stdout：将所有 console 输出重定向到 stderr
function redirectConsoleToStderr(): void {
  const write = (tag: string, args: unknown[]) => {
    try {
      const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
      process.stderr.write(`[matt-deck:${tag}] ${line}\n`)
    } catch {}
  }
  console.log = (...args: unknown[]) => write('log', args)
  console.info = (...args: unknown[]) => write('info', args)
  console.warn = (...args: unknown[]) => write('warn', args)
  console.debug = (...args: unknown[]) => write('debug', args)
}

redirectConsoleToStderr()

const DECK_APP_URI = 'ui://matt-skills-deck/app.html'
const SUGGEST_APP_URI = 'ui://matt-skills-deck/suggest.html'
const MCP_APP_MIME = 'text/html;profile=mcp-app'

interface CliConfig {
  pluginRoot: string
  dataDir: string
}

function parseCliArgs(argv: string[]): CliConfig {
  const selfDir = path.dirname(fileURLToPath(import.meta.url))
  // 编译后在 dist/mcp-server.mjs，插件根目录为其上一级
  let pluginRoot = path.resolve(selfDir, '..')
  let dataDir = path.join(os.homedir(), '.mattpocock-skills-deck')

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
    } catch {}
  }
  return '2.0.0'
}

interface RawToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
}

const DECK_TOOL_DEFS: RawToolDef[] = [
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

function withOptionalCwdSchema(parameters: Record<string, unknown>): Record<string, unknown> {
  const props =
    parameters && typeof parameters.properties === 'object' && parameters.properties !== null
      ? { ...(parameters.properties as Record<string, unknown>) }
      : {}
  if (!('cwd' in props)) {
    props.cwd = {
      type: 'string',
      description: '可选：目标工作区目录绝对路径；省略时自动使用 Antigravity 当前工作区。',
    }
  }
  return {
    ...parameters,
    type: 'object',
    properties: props,
  }
}

class UiPrefsStore {
  private readonly filePath: string
  private data: Record<string, string> | null = null

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'ui-prefs.json')
  }

  async load(): Promise<Record<string, string>> {
    if (this.data !== null) return { ...this.data }
    try {
      const raw = await fsp.readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const clean: Record<string, string> = {}
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string') clean[k] = v
        }
        this.data = clean
        return { ...clean }
      }
    } catch {}
    this.data = {}
    return {}
  }

  private async save(): Promise<void> {
    if (!this.data) return
    try {
      await fsp.mkdir(path.dirname(this.filePath), { recursive: true })
      await fsp.writeFile(this.filePath, JSON.stringify(this.data, null, 2), 'utf8')
    } catch {}
  }

  async set(key: string, value: string): Promise<void> {
    await this.load()
    if (!this.data) this.data = {}
    this.data[String(key)] = String(value)
    await this.save()
  }

  async remove(key: string): Promise<void> {
    await this.load()
    if (!this.data) return
    delete this.data[String(key)]
    await this.save()
  }
}

function readHtmlResource(pluginRoot: string, filename: string, envOverrideKey: string): string {
  const overridePath = process.env[envOverrideKey]
  const candidates = [
    overridePath ? path.resolve(overridePath) : '',
    path.join(pluginRoot, 'dist', filename),
    path.join(pluginRoot, filename),
  ].filter(Boolean)

  for (const p of candidates) {
    try {
      if (fsSync.statSync(p).isFile()) {
        return fsSync.readFileSync(p, 'utf8')
      }
    } catch {}
  }
  throw new Error(`找不到 MCP App 界面文件 ${filename}，请先运行 npm run build 生成产物。`)
}

async function main(): Promise<void> {
  const config = parseCliArgs(process.argv.slice(2))
  const version = readPluginVersion(config.pluginRoot)
  await fsp.mkdir(config.dataDir, { recursive: true })

  const workspaces = new WorkspaceResolver(config.dataDir)
  const uiPrefs = new UiPrefsStore(config.dataDir)

  let hostRuntimePromise: Promise<HostRuntime> | null = null
  const getHostRuntime = (): Promise<HostRuntime> => {
    if (!hostRuntimePromise) {
      hostRuntimePromise = bootAntigravityHostRuntime({
        pluginRoot: config.pluginRoot,
        dataDir: config.dataDir,
      })
    }
    return hostRuntimePromise
  }

  // 提前预热宿主引擎（不阻塞 MCP 握手响应）
  getHostRuntime().catch((err) => {
    process.stderr.write(`[matt-deck] host preload error: ${String(err?.message || err)}\n`)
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

  // ---------- Resources: MCP App HTML ----------
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: DECK_APP_URI,
        name: 'MattSkillsDeck 主面板',
        description: '任务板、探索地图卡片墙、单票详情、技能双语文档、环境自检与 Git 版本管理交互面板。',
        mimeType: MCP_APP_MIME,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
      {
        uri: SUGGEST_APP_URI,
        name: 'MattSkillsDeck 下一步建议气泡',
        description: '在对话流中渲染 2~4 条可悬停查看理由与优缺点、点击即发送或附为上下文的下一步建议。',
        mimeType: MCP_APP_MIME,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }))

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params.uri
    if (uri === DECK_APP_URI) {
      const html = readHtmlResource(config.pluginRoot, 'ui-deck.html', 'DECK_UI_HTML_PATH')
      return {
        contents: [
          {
            uri: DECK_APP_URI,
            mimeType: MCP_APP_MIME,
            text: html,
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      }
    }
    if (uri === SUGGEST_APP_URI) {
      const html = readHtmlResource(config.pluginRoot, 'ui-suggest.html', 'SUGGEST_UI_HTML_PATH')
      return {
        contents: [
          {
            uri: SUGGEST_APP_URI,
            mimeType: MCP_APP_MIME,
            text: html,
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      }
    }
    throw new Error(`未知资源地址：${uri}`)
  })

  // ---------- Tools ----------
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

    const openDeckTool = {
      name: 'open_matt_skills_deck',
      title: 'MattSkillsDeck',
      description:
        '打开或刷新 MattSkillsDeck 可视化任务面板（含任务板、探索地图卡片墙、技能双语说明、环境自检与 Git 版本管理）。参数均可省略。',
      inputSchema: {
        type: 'object',
        properties: {
          cwd: {
            type: 'string',
            description: '可选：要打开的工作区目录绝对路径；省略时使用当前 Antigravity 工作区。',
          },
          tab: {
            type: 'string',
            enum: ['list', 'skills', 'checks', 'vc', 'settings'],
            description: '可选：初始切换到的页签（list=任务板，skills=技能，checks=环境检查，vc=版本管理，settings=设置）。',
          },
          issueNumber: {
            type: 'number',
            description: '可选：直接定位并打开指定编号的工单详情。',
          },
        },
      },
      _meta: {
        ui: {
          resourceUri: DECK_APP_URI,
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'MattSkillsDeck' },
            { type: 'global', title: 'MattSkillsDeck' },
          ],
        },
      },
    }

    const appOnlyTools = [
      {
        name: 'deck_ui_rpc',
        description: '内部接口：供 MattSkillsDeck 面板调用宿主 wf.* 与 skill.readDoc 方法。',
        inputSchema: {
          type: 'object',
          properties: {
            method: { type: 'string' },
            args: { type: 'object', additionalProperties: true },
          },
          required: ['method'],
        },
        _meta: {
          ui: { visibility: ['app'] },
        },
      },
      {
        name: 'deck_ui_storage',
        description: '内部接口：供 MattSkillsDeck 面板读写持久化偏好设置。',
        inputSchema: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: ['load', 'set', 'remove'] },
            key: { type: 'string' },
            value: { type: 'string' },
          },
          required: ['op'],
        },
        _meta: {
          ui: { visibility: ['app'] },
        },
      },
      {
        name: 'deck_ui_workspaces',
        description: '内部接口：供 MattSkillsDeck 面板列出与切换当前工作区。',
        inputSchema: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: ['list', 'select', 'refreshRoots'] },
            cwd: { type: 'string' },
          },
          required: ['op'],
        },
        _meta: {
          ui: { visibility: ['app'] },
        },
      },
    ]

    return {
      tools: [...deckTools, suggestTool, openDeckTool, ...appOnlyTools],
    }
  })

  const deckToolNames = new Set(DECK_TOOL_DEFS.map((d) => d.name))

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name
    const rawArgs = (request.params.arguments && typeof request.params.arguments === 'object'
      ? request.params.arguments
      : {}) as Record<string, unknown>

    try {
      // 1. 打开主面板
      if (name === 'open_matt_skills_deck') {
        await refreshMcpRoots()
        if (typeof rawArgs.cwd === 'string' && rawArgs.cwd.trim()) {
          try { await workspaces.setActiveCwd(rawArgs.cwd) } catch {}
        }
        const wsList = await workspaces.listWorkspaces()
        const payload = {
          version,
          activeCwd: wsList.activeCwd,
          workspaces: wsList.workspaces,
          initialTab: typeof rawArgs.tab === 'string' ? rawArgs.tab : undefined,
          initialIssueNumber: typeof rawArgs.issueNumber === 'number' ? rawArgs.issueNumber : undefined,
        }
        return {
          content: [
            {
              type: 'text',
              text: wsList.activeCwd
                ? `已打开 MattSkillsDeck 面板（当前工作区：${wsList.activeCwd}）。`
                : '已打开 MattSkillsDeck 面板，请在顶部选择或输入目标工作区路径。',
            },
          ],
          structuredContent: payload,
        }
      }

      // 2. suggest_next_steps（附带内联气泡 UI）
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

      // 3. 10 个 deck_* 工单追踪工具
      if (deckToolNames.has(name)) {
        const explicitCwd = typeof rawArgs.cwd === 'string' ? rawArgs.cwd : undefined
        if (!explicitCwd) await refreshMcpRoots()
        const cwd = await workspaces.resolveCwd(explicitCwd)
        if (!cwd) {
          return {
            content: [
              {
                type: 'text',
                text: '未检测到当前工作区目录，请在调用参数中传入 cwd（工作区绝对路径），或先在 MattSkillsDeck 面板中选择工作区。',
              },
            ],
            structuredContent: { status: 'unsupported', reason: 'no-session-context' },
          }
        }
        const toolArgs = { ...rawArgs }
        delete toolArgs.cwd
        const host = await getHostRuntime()
        const res = (await host.execDeckTool(name, toolArgs, {
          cwd,
          sessionId: 'antigravity-session',
        })) as { status?: string; text?: string; reason?: string; data?: unknown } | null
        const summary = res && typeof res.text === 'string' ? res.text : ''
        let text = summary
        if (res && res.data !== undefined && res.data !== null) {
          const dataJson = JSON.stringify(res.data, null, 2)
          text = summary ? `${summary}\n\n${dataJson}` : dataJson
        }
        if (!text) text = JSON.stringify(res)
        return {
          content: [{ type: 'text', text }],
          structuredContent: (res && typeof res === 'object' ? res : { value: res }) as Record<string, unknown>,
        }
      }

      // 4. 仅界面可见：宿主 RPC 转发
      if (name === 'deck_ui_rpc') {
        const method = String(rawArgs.method || '')
        const rpcArgs =
          rawArgs.args && typeof rawArgs.args === 'object' && !Array.isArray(rawArgs.args)
            ? { ...(rawArgs.args as Record<string, unknown>) }
            : {}

        if (method === 'wf.cwd' || method === 'cwd') {
          const activeCwd = await workspaces.resolveCwd(rpcArgs.cwd)
          const value = activeCwd ? { ok: true, cwd: activeCwd } : { ok: false, error: 'no-workspace' }
          return {
            content: [{ type: 'text', text: JSON.stringify(value) }],
            structuredContent: { ok: true, value },
          }
        }

        if (!rpcArgs.cwd) {
          const fallbackCwd = await workspaces.resolveCwd()
          if (fallbackCwd) rpcArgs.cwd = fallbackCwd
        }

        const host = await getHostRuntime()
        const value = await host.callHost(method, rpcArgs)
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: { ok: true, value },
        }
      }

      // 5. 仅界面可见：偏好存储
      if (name === 'deck_ui_storage') {
        const op = String(rawArgs.op || '')
        if (op === 'load') {
          const entries = await uiPrefs.load()
          return {
            content: [{ type: 'text', text: 'ok' }],
            structuredContent: { ok: true, entries },
          }
        }
        if (op === 'set' && typeof rawArgs.key === 'string') {
          await uiPrefs.set(rawArgs.key, String(rawArgs.value ?? ''))
          return {
            content: [{ type: 'text', text: 'ok' }],
            structuredContent: { ok: true },
          }
        }
        if (op === 'remove' && typeof rawArgs.key === 'string') {
          await uiPrefs.remove(rawArgs.key)
          return {
            content: [{ type: 'text', text: 'ok' }],
            structuredContent: { ok: true },
          }
        }
        return {
          content: [{ type: 'text', text: 'invalid storage op' }],
          structuredContent: { ok: false, error: 'invalid storage op' },
        }
      }

      // 6. 仅界面可见：工作区列表与切换
      if (name === 'deck_ui_workspaces') {
        const op = String(rawArgs.op || 'list')
        if (op === 'refreshRoots') {
          await refreshMcpRoots()
        } else if (op === 'select' && typeof rawArgs.cwd === 'string' && rawArgs.cwd.trim()) {
          await workspaces.setActiveCwd(rawArgs.cwd)
        }
        const wsList = await workspaces.listWorkspaces()
        return {
          content: [{ type: 'text', text: wsList.activeCwd || '' }],
          structuredContent: { ok: true, ...wsList },
        }
      }

      return {
        isError: true,
        content: [{ type: 'text', text: `未知工具：${name}` }],
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      process.stderr.write(`[matt-deck] tool ${name} failed: ${message}\n`)
      return {
        isError: true,
        content: [{ type: 'text', text: `工具 ${name} 执行失败：${message}` }],
        structuredContent: { ok: false, error: message },
      }
    }
  })

  const transport = new StdioServerTransport()
  await server.connect(transport)
  process.stderr.write(`[matt-deck] Antigravity MCP Server v${version} ready (pluginRoot=${config.pluginRoot})\n`)
}

main().catch((err) => {
  process.stderr.write(`[matt-deck] fatal error: ${String(err?.stack || err)}\n`)
  process.exit(1)
})
