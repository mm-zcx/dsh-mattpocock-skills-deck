/**
 * src/tracker/rooms/gitea/client.ts —— 官方 `tea` CLI 执行封装、多实例登录匹配与请求计数。
 *
 * 关键职责：
 *   1. 严格经 `ctx.platform.resolveExecutable('tea')` 与 `ctx.exec('tea', ...)` 起进程，不直接用 `child_process`；
 *   2. 自动剥离 `tea api` 在非匹配工作区写到 `stdout` 首行的 `NOTE: ...` 提示噪音，避免破坏 JSON 解析；
 *   3. 读取当前工作区 `.git/config` 远端主机并与 `tea logins list -o simple` 比对，命中时自动附加 `--login <name>`，
 *      防止多 Gitea 实例（例如官方站与内网自建站并存）互相串号；
 *   4. 基于 `AsyncLocalStorage` 统计每次操作的实际出站命令次数并附到成功信封的 `usage` 字段。
 *
 * 安全约束：仅读取 `tea logins list` 返回的登录名与主机名，绝不读取或记录 `~/.config/tea/config.yml` 的明文令牌。
 */

import type { BackendContext, OpContext } from '../../contract/contexts.js'
import type { OpResult } from '../../contract/results.js'
import { remoteUrlsOfGitConfig } from '../../kernel/git-remote.js'
import { STATUS_CACHE_MS, OUTBOUND_PROBE_TIMEOUT_MS } from '../../../shared/time-config/src/values.js'
// 本域 tsconfig 有意将 types 置空（不加载 @types/node），与 gitlab 房保持同一写法。
// @ts-expect-error 本域类型配置未加载 @types/node
import { AsyncLocalStorage } from 'node:async_hooks'

/** 允许只传入半份上下文；缺平台或执行器时统一按退出码 127 返回，不抛空指针异常。 */
export type TeaCtx = Partial<OpContext> & Partial<BackendContext>

/** 单次执行 `tea` 命令的可选参数。 */
export interface TeaRunOpts {
  cwd?: string
  timeout?: number
  signal?: AbortSignal
}

/** `tea` 执行统一回包形状，不抛异常。 */
export interface TeaRunResult {
  stdout: string
  stderr: string
  code: number
}

/** `tea api` 快捷调用入参。 */
export interface TeaApiOpts {
  /** HTTP 方法（GET / POST / PATCH / PUT / DELETE）。 */
  method?: string
  /** JSON 请求体；序列化后通过 `-d <json>` 传递。 */
  body?: unknown
  /** 附加请求头。 */
  headers?: Record<string, string>
  /** 是否传入 `-i` 以在 stderr 输出 HTTP 状态行与响应头（用于读取 X-Total-Count / 限额头）。 */
  includeHeaders?: boolean
  /** 显式指定 `--login <name>`；省略且 `autoLogin !== false` 时自动按当前工作区远端主机匹配。 */
  login?: string
  /** 是否启用按 `.git/config` 自动匹配登录，默认 `true`。 */
  autoLogin?: boolean
}

/** `tea logins list -o simple` 解析出的一条已登录实例记录。 */
export interface TeaLoginEntry {
  name: string
  url: string
  host: string
  /** 从 `url` 提取的 `host[:port]`（小写，默认 80/443 不强补端口）。 */
  hostPort: string
  user: string
  isDefault: boolean
}

/** 客户端对外能力：原始子命令 `run` 与 REST 快捷 `api`。 */
export interface TeaClient {
  run(args: string[], opts?: TeaRunOpts): Promise<TeaRunResult>
  api(path: string, opts?: TeaApiOpts, runOpts?: TeaRunOpts): Promise<TeaRunResult>
}

interface TeaUsageBox {
  requests: number
  points: number
}

interface TeaUsageStore {
  run<T>(box: TeaUsageBox, fn: () => T): T
  getStore(): TeaUsageBox | undefined
}

const teaUsageStore = new AsyncLocalStorage() as TeaUsageStore

function noteTeaUsage(): void {
  const box = teaUsageStore.getStore()
  if (!box) return
  box.requests += 1
}

/**
 * 包装整个 Gitea 操作表，在每次异步操作的成功信封上附加 `usage: { requests, points: 0 }`。
 * 同步定位方法（如 `describe` / `issueAddress`）原样透传。
 */
export function attachTeaOpUsage<T extends object>(table: T): T {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(table)) {
    const value = (table as Record<string, unknown>)[key]
    if (typeof value !== 'function') {
      out[key] = value
      continue
    }
    out[key] = function (this: unknown, ...args: unknown[]): unknown {
      const box: TeaUsageBox = { requests: 0, points: 0 }
      const result = teaUsageStore.run(box, function () {
        return (value as (...a: unknown[]) => unknown).apply(table, args)
      })
      if (!result || typeof (result as Promise<unknown>).then !== 'function') return result
      return (result as Promise<unknown>).then(function (envelope) {
        const reply = envelope as OpResult<unknown> | null
        if (reply && reply.ok === true) {
          return Object.assign({}, reply, { usage: { requests: box.requests, points: box.points } })
        }
        return reply
      })
    }
  }
  return out as T
}

/**
 * 剥离 `tea api` 输出到 `stdout` 开头的前导 `NOTE: ...` 提示行。
 *
 * 实测 `tea v0.15.1` 在非 Gitea 仓库目录执行 `tea api` 时会在 JSON 之前打印：
 * `NOTE: no login matched this repository, falling back to login '...' in non-interactive mode.`
 * 若不剥离，调用方执行 `JSON.parse` 会必然失败。
 */
export function stripTeaStdoutNoise(stdout: unknown): string {
  if (typeof stdout !== 'string' || !stdout) return ''
  const lines = stdout.split(/\r?\n/)
  let idx = 0
  while (idx < lines.length) {
    const trimmed = lines[idx].trim()
    if (!trimmed) {
      idx += 1
      continue
    }
    if (/^NOTE:/i.test(trimmed)) {
      idx += 1
      continue
    }
    break
  }
  return lines.slice(idx).join('\n')
}

/**
 * 从 Git 远端地址或实例网址中提取小写 `host` 与 `hostPort`。
 * 支持 `http(s)://`、`ssh://`、`git://` 以及 SCP 写法 `git@host:owner/repo.git`。
 */
export function extractHostFromUrl(url: unknown): { host: string; hostPort: string } | null {
  if (typeof url !== 'string') return null
  const text = url.trim().split(/\r?\n/)[0].trim()
  if (!text) return null

  const withScheme = text.match(/^[a-z][a-z0-9+.-]*:\/\/([^/\s]+)/i)
  if (withScheme) {
    const scheme = text.slice(0, text.indexOf('://')).toLowerCase()
    const rawHostPort = withScheme[1].replace(/^[^@]*@/, '').toLowerCase()
    const colon = rawHostPort.lastIndexOf(':')
    const host = colon > 0 && !rawHostPort.includes(']') ? rawHostPort.slice(0, colon) : rawHostPort
    if (!host) return null
    // ssh/git 协议带的端口（如 22/2222）不是网页 HTTP 端口，hostPort 只对 http(s) 保留端口。
    const hostPort = scheme === 'http' || scheme === 'https' ? rawHostPort : host
    return { host, hostPort }
  }

  const scpLike = text.match(/^[^\s/@]+@([^/\s:]+):/)
  if (scpLike) {
    const host = scpLike[1].toLowerCase()
    return host ? { host, hostPort: host } : null
  }

  return null
}

/**
 * 解析 `tea logins list -o simple` 的逐行输出。
 *
 * `tea v0.15.1` 实测格式为 5 列空白分隔：
 * `mm-kzl http://192.168.2.31 192.168.2.31 mm-kzl false`
 * 同时兼容带表头（`NAME URL ...`）及夹杂 `NOTE:` 行的输出。
 */
export function parseTeaLoginsSimple(stdout: unknown): TeaLoginEntry[] {
  if (typeof stdout !== 'string' || !stdout) return []
  const cleaned = stripTeaStdoutNoise(stdout)
  const out: TeaLoginEntry[] = []
  const seen = new Set<string>()
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || /^NOTE:/i.test(line)) continue
    const cols = line.split(/\s+/)
    if (cols.length < 3) continue
    // 跳过表头行（如 NAME URL SSH-HOST USER DEFAULT）
    if (cols[0].toUpperCase() === 'NAME' && cols[1].toUpperCase() === 'URL') continue
    const name = cols[0]
    const url = cols[1]
    if (!name || !/^https?:\/\//i.test(url)) continue
    if (seen.has(name)) continue
    seen.add(name)

    const extracted = extractHostFromUrl(url)
    const sshHostCol = cols[2] ? cols[2].toLowerCase() : ''
    const host = extracted ? extracted.host : sshHostCol
    const hostPort = extracted ? extracted.hostPort : host
    const user = cols.length >= 4 ? cols[3] : ''
    const defaultCol = cols.length >= 5 ? cols[4].toLowerCase() : ''
    out.push({
      name,
      url: url.replace(/\/+$/, ''),
      host,
      hostPort,
      user,
      isDefault: defaultCol === 'true' || defaultCol === 'yes' || defaultCol === '1',
    })
  }
  return out
}

interface LoginCacheEntry {
  at: number
  entries: TeaLoginEntry[]
}

// 按 exec 函数引用做进程内短期缓存，测试里每次换新 mock exec 不会串缓存。
const loginsCacheByExec = new WeakMap<object, LoginCacheEntry>()

/**
 * 列出本机 `tea logins list -o simple` 的已登录实例（带 `STATUS_CACHE_MS` 短期缓存）。
 * 失败或未安装 `tea` 时返回空数组，不抛异常。
 */
export async function listTeaLogins(opCtx: TeaCtx, opts: { force?: boolean; timeout?: number } = {}): Promise<TeaLoginEntry[]> {
  const exec = opCtx && opCtx.exec
  if (typeof exec !== 'function') return []
  const now = Date.now()
  if (!opts.force) {
    const hit = loginsCacheByExec.get(exec as unknown as object)
    if (hit && now - hit.at < STATUS_CACHE_MS) return hit.entries
  }
  const client = teaClient(opCtx)
  const res = await client.run(['logins', 'list', '-o', 'simple'], {
    cwd: opCtx.cwd || undefined,
    signal: opCtx.signal || undefined,
    timeout: opts.timeout ?? OUTBOUND_PROBE_TIMEOUT_MS,
  })
  if (res.code !== 0) return []
  const entries = parseTeaLoginsSimple(res.stdout)
  loginsCacheByExec.set(exec as unknown as object, { at: now, entries })
  return entries
}

/**
 * 根据工作区 `.git/config` 中的远端主机自动匹配一个已配置的 `tea` 登录名。
 *
 * 匹配优先级：
 *   1. `hostPort` 精确匹配（区分同 IP 不同端口的自建实例，如 `192.168.2.31:3000`）；
 *   2. `host` 精确匹配（兼容 SSH 远端 `git@192.168.2.31:owner/repo.git` 命中 HTTP 登录）。
 * 找不到匹配或无 `.git/config` 时返回 `undefined`，交由 `tea` 自行处理默认登录。
 */
export async function resolveTeaLoginForCwd(opCtx: TeaCtx, cwd?: string): Promise<string | undefined> {
  const targetCwd = cwd || opCtx?.cwd || ''
  if (!targetCwd) return undefined
  const fs = (opCtx.platform && opCtx.platform.fs) || opCtx.fs || null
  if (!fs || typeof fs.resolve !== 'function' || typeof fs.readText !== 'function') return undefined

  let urls: string[] = []
  try {
    const cfgPath = await fs.resolve('.git/config', { cwd: targetCwd })
    const cfgText = await fs.readText(cfgPath)
    if (typeof cfgText === 'string' && cfgText) {
      urls = remoteUrlsOfGitConfig(cfgText)
    }
  } catch {
    return undefined
  }
  if (urls.length === 0) return undefined

  const logins = await listTeaLogins(opCtx)
  if (logins.length === 0) return undefined

  for (const url of urls) {
    const parsed = extractHostFromUrl(url)
    if (!parsed) continue
    const byHostPort = logins.find((entry) => entry.hostPort === parsed.hostPort)
    if (byHostPort) return byHostPort.name
    const byHost = logins.find((entry) => entry.host === parsed.host)
    if (byHost) return byHost.name
  }
  return undefined
}

/** 构造绑定当前调用上下文的 `tea` 客户端。 */
export function teaClient(opCtx: TeaCtx): TeaClient {
  const platform = opCtx && opCtx.platform
  const exec = opCtx && opCtx.exec

  async function run(args: string[], opts: TeaRunOpts = {}): Promise<TeaRunResult> {
    if (!platform || typeof platform.resolveExecutable !== 'function') {
      return { stdout: '', stderr: 'platform unavailable', code: 127 }
    }
    if (!exec || typeof exec !== 'function') {
      return { stdout: '', stderr: 'exec unavailable', code: 127 }
    }
    const exe = await platform.resolveExecutable('tea')
    if (!exe) {
      return { stdout: '', stderr: 'tea: command not found', code: 127 }
    }
    const cwd = opts.cwd || opCtx?.cwd || undefined
    const signal = opts.signal || opCtx?.signal || undefined
    const timeout = opts.timeout
    try {
      noteTeaUsage()
      const res = await exec('tea', args, { cwd, signal, timeout })
      const bag = res as unknown as Record<string, unknown>
      if (bag && typeof bag['code'] === 'number') {
        return {
          stdout: typeof bag['stdout'] === 'string' ? (bag['stdout'] as string) : '',
          stderr: typeof bag['stderr'] === 'string' ? (bag['stderr'] as string) : '',
          code: bag['code'] as number,
        }
      }
      if (bag && typeof bag['ok'] === 'boolean') {
        const out = typeof bag['out'] === 'string' ? (bag['out'] as string) : ''
        const errText = bag['error'] !== undefined && bag['error'] !== null ? String(bag['error']) : ''
        return { stdout: out, stderr: errText, code: (bag['ok'] as boolean) ? 0 : 1 }
      }
      return { stdout: String((res as unknown) ?? ''), stderr: '', code: 0 }
    } catch (e: unknown) {
      const bag = (e !== null && typeof e === 'object' ? e : {}) as Record<string, unknown>
      const msgSource = bag['message'] ?? bag['stderr'] ?? bag['stdout'] ?? e
      const msg = msgSource ? String(msgSource) : String(e)
      const code = typeof bag['code'] === 'number' ? (bag['code'] as number) : 1
      const out = typeof bag['stdout'] === 'string' ? String(bag['stdout']) : ''
      return { stdout: out, stderr: msg, code }
    }
  }

  async function api(path: string, opts: TeaApiOpts = {}, runOpts: TeaRunOpts = {}): Promise<TeaRunResult> {
    const cwd = runOpts.cwd || opCtx?.cwd || undefined
    const login = opts.login || (opts.autoLogin !== false ? await resolveTeaLoginForCwd(opCtx, cwd) : undefined)
    const args: string[] = ['api', path]
    if (login) {
      args.push('--login', login)
    }
    if (opts.method) {
      args.push('-X', opts.method)
    }
    if (opts.includeHeaders) {
      args.push('-i')
    }
    const headers: Record<string, string> = opts.headers ? Object.assign({}, opts.headers) : {}
    if (opts.body !== undefined) {
      const hasContentType = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')
      if (!hasContentType) {
        headers['Content-Type'] = 'application/json'
      }
    }
    for (const [k, v] of Object.entries(headers)) {
      args.push('-H', `${k}: ${v}`)
    }
    if (opts.body !== undefined) {
      args.push('-d', JSON.stringify(opts.body))
    }
    const res = await run(args, runOpts)
    return {
      stdout: stripTeaStdoutNoise(res.stdout),
      stderr: res.stderr,
      code: res.code,
    }
  }

  return { run, api }
}

/** 快捷调用：直接执行 `tea` 子命令。 */
export async function execTea(opCtx: TeaCtx, args: string[], opts: TeaRunOpts = {}): Promise<TeaRunResult> {
  return teaClient(opCtx).run(args, opts)
}

export default teaClient
