/**
 * src/mcp/server-helpers.ts —— 无状态薄 MCP 代理的工具清单、资源读取与输出格式化辅助
 *
 * 严格遵守单核架构铁律（mcp-no-domain-import）：
 *   仅引用 `src/deck/tools/*` 元数据定义（不引入后端实现）、`src/shared/*` 与 `./ipc-transport.js`。
 */

import * as fsSync from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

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
import { definition as suggestNextStepsDef } from '../deck/tools/suggest-next-steps.js'

import {
  type IpcStatusBarReadData,
  type SidecarUnreachablePayload,
} from '../shared/api-contract/index.js'
import { resolvePluginDataDir, type EnvLookup } from '../shared/plugin-data-dir.js'
import { sanitizeDiagnosticText } from './ipc-transport.js'

export const SUGGEST_APP_URI = 'ui://matt-skills-deck/suggest.html'
export const STATUS_APP_URI = 'ui://matt-skills-deck/status.html'
export const MCP_APP_MIME = 'text/html;profile=mcp-app'

export interface RawToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export const DECK_TOOL_DEFS: readonly RawToolDef[] = [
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

export const DECK_TOOL_NAMES = new Set<string>(DECK_TOOL_DEFS.map((d) => d.name))

export const UI_RESOURCE_CSP = {
  connectDomains: [] as string[],
  resourceDomains: [] as string[],
}

export interface ThinMcpCliConfig {
  pluginRoot: string
  dataDir: string
}

const SAFE_CONTROL_RE = /[\x00-\x1f\x7f]/

function safeStringifyArg(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** 保护 MCP Stdio stdout：将所有 `console` 非协议输出统一重定向到 `stderr`。 */
export function redirectConsoleToStderr(): void {
  const write = (tag: string, args: unknown[]) => {
    try {
      const line = sanitizeDiagnosticText(args.map(safeStringifyArg).join(' '), 512)
      process.stderr.write(`[matt-deck:${tag}] ${line}\n`)
    } catch {
      // 忽略序列化或 stderr 异常，确保协议 stdout 不被污染。
    }
  }
  console.log = (...args: unknown[]) => write('log', args)
  console.info = (...args: unknown[]) => write('info', args)
  console.warn = (...args: unknown[]) => write('warn', args)
  console.debug = (...args: unknown[]) => write('debug', args)
}

export function detectDefaultPluginRoot(): string {
  const selfDir = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(selfDir, '..'), // 编译后 dist/mcp-server.mjs 的上一级
    path.resolve(selfDir, '..', '..'), // 源码 src/mcp/server-helpers.ts 的上两级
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

  const resolveCliPath = (raw: string): string | null => {
    if (!raw || raw.includes('\0') || SAFE_CONTROL_RE.test(raw)) return null
    try {
      return path.resolve(raw)
    } catch {
      return null
    }
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--plugin-root=')) {
      const p = resolveCliPath(arg.slice('--plugin-root='.length))
      if (p) pluginRoot = p
    } else if (arg === '--plugin-root' && argv[i + 1]) {
      const p = resolveCliPath(argv[++i])
      if (p) pluginRoot = p
    } else if (arg.startsWith('--data-dir=')) {
      const p = resolveCliPath(arg.slice('--data-dir='.length))
      if (p) dataDir = p
    } else if (arg === '--data-dir' && argv[i + 1]) {
      const p = resolveCliPath(argv[++i])
      if (p) dataDir = p
    }
  }

  return { pluginRoot, dataDir }
}

export function readPluginVersion(pluginRoot: string): string {
  for (const name of ['plugin.json', 'package.json']) {
    try {
      const raw = fsSync.readFileSync(path.join(pluginRoot, name), 'utf8')
      const parsed = JSON.parse(raw) as { version?: string }
      if (parsed && typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim()
      }
    } catch {
      // 继续尝试下一个清单文件。
    }
  }
  return '2.0.0'
}

export function withOptionalCwdSchema(parameters: Record<string, unknown>): Record<string, unknown> {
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

export function readUiHtmlResource(
  pluginRoot: string,
  filename: string,
  envOverrideKey: string,
  fallbackTitle: string,
): string {
  const overridePath = process.env[envOverrideKey]
  const safeOverride =
    overridePath && !SAFE_CONTROL_RE.test(overridePath) ? path.resolve(overridePath) : ''
  const candidates = [
    safeOverride,
    path.join(pluginRoot, 'dist', filename),
    path.join(pluginRoot, filename),
  ].filter(Boolean)

  for (const filePath of candidates) {
    try {
      if (fsSync.statSync(filePath).isFile()) {
        return fsSync.readFileSync(filePath, 'utf8')
      }
    } catch {
      // 继续检查下一个候选路径。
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

export function formatUnreachableToolResult(payload: SidecarUnreachablePayload) {
  const hints = Array.isArray(payload.hints) ? payload.hints : []
  const hintsText = hints.map((h) => `- ${h}`).join('\n')
  const body = hintsText ? `${payload.message}\n${hintsText}` : payload.message
  return {
    isError: true,
    content: [{ type: 'text' as const, text: body }],
    structuredContent: payload as unknown as Record<string, unknown>,
  }
}

export function formatStatusBarResult(data: IpcStatusBarReadData, note: string) {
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

/** 构造工具异常的单行脱敏摘要，避免裸调用栈或凭证片段外泄到工具响应与 stderr。 */
export function formatToolFailureMessage(err: unknown): string {
  return sanitizeDiagnosticText(err)
}

/** 生成 12 个模型可见工具与 2 个 app-only 窄转发口的完整 MCP 工具清单。 */
export function buildToolList() {
  const deckTools = DECK_TOOL_DEFS.map((def) => ({
    name: def.name,
    description: def.description,
    inputSchema: withOptionalCwdSchema(def.parameters),
  }))

  const suggestTool = {
    name: suggestNextStepsDef.name,
    description: suggestNextStepsDef.description,
    inputSchema: suggestNextStepsDef.parameters as Record<string, unknown>,
    _meta: { ui: { resourceUri: SUGGEST_APP_URI } },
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
    _meta: { ui: { resourceUri: STATUS_APP_URI } },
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
      _meta: { ui: { visibility: ['app'] } },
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
      _meta: { ui: { visibility: ['app'] } },
    },
  ]

  return [...deckTools, suggestTool, statusBarTool, ...appOnlyTools]
}
