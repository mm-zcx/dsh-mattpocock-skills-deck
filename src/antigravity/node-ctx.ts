/**
 * src/antigravity/node-ctx.ts —— 纯 Node 24 宿主上下文（替代 DSH/Cordis 运行时）
 *
 * 为复用的 src/host/*、src/tracker/*、src/refresh/* 模块提供标准 Node 24 实现：
 *   - subprocess: 基于 node:child_process，支持 spawn（含 collected stdout/stderr 缓冲与 terminate）与 resolveExecutable
 *   - timer: 兼容「双形态」timeout（单参返回 Promise，双参返回可调用撤销函数）与 interval
 *   - fs: 同时兼容裸路径串与 resolve() 返回的目标对象，提供 readText/writeText/appendText/rename/unlink/sizeOf/stat/lstat/listDir/mkdir/exists
 *   - skills: 直接扫描本插件 skills/、当前工作区 .agents/skills 与用户 ~/.gemini/config/skills
 *   - logger: 一律定向输出到 process.stderr，严禁向 stdout 写入任何非 MCP 协议字节
 *   - connection: 同进程直连截获宿主注册的全部 wf.* 与 skill.readDoc 端点表
 */

import { spawn as cpSpawn, spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

export type HostHandler = (args?: Record<string, unknown>) => Promise<unknown> | unknown

export interface CapturedRpcBridge {
  handlers: Map<string, HostHandler>
  dispatch: (endpoint: string, payload?: unknown) => Promise<{ ok: boolean; value?: unknown; error?: { code?: string; message?: string } }>
}

export interface NodeHostCtxOptions {
  pluginRoot: string
  dataDir: string
  onRpcReady?: (bridge: CapturedRpcBridge) => void
}

interface ByteSink {
  readFrom(from: number): { text: string }
}

function makeByteSink(maxBytes: number): { push(chunk: Buffer): void; sink: ByteSink } {
  const chunks: Buffer[] = []
  let total = 0
  const cap = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : 4 * 1024 * 1024
  return {
    push(chunk: Buffer) {
      if (!chunk || !chunk.length) return
      if (total >= cap) return
      const remain = cap - total
      if (chunk.length <= remain) {
        chunks.push(chunk)
        total += chunk.length
      } else {
        chunks.push(chunk.subarray(0, remain))
        total += remain
      }
    },
    sink: {
      readFrom(from: number) {
        const buf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total)
        const start = typeof from === 'number' && from > 0 ? Math.min(from, buf.length) : 0
        return { text: buf.subarray(start).toString('utf8') }
      },
    },
  }
}

function unwrapPath(target: unknown): string {
  if (typeof target === 'string') return target
  if (target && typeof target === 'object') {
    const rec = target as Record<string, unknown>
    if (typeof rec.path === 'string') return rec.path
    if (typeof rec.target === 'string') return rec.target
    if (typeof rec.filePath === 'string') return rec.filePath
  }
  return String(target ?? '')
}

function resolveExecutableSync(name: string): string | null {
  const raw = String(name || '').trim()
  if (!raw) return null
  if (path.isAbsolute(raw) || raw.includes('/') || raw.includes('\\')) {
    try {
      if (fsSync.statSync(raw).isFile()) return raw
    } catch {}
    return null
  }
  const isWin = process.platform === 'win32'
  // 1. 直接扫描环境变量 PATH / Path（兼容 Windows 大小写键名且不依赖外部 where.exe）
  const pathEnv =
    process.env.PATH ||
    process.env.Path ||
    Object.entries(process.env).find(([k]) => k.toLowerCase() === 'path')?.[1] ||
    ''
  const dirs = pathEnv.split(path.delimiter).map((d) => d.trim().replace(/^"|"$/g, '')).filter(Boolean)
  const pathextRaw = isWin
    ? (process.env.PATHEXT || process.env.PathExt || '.EXE;.CMD;.BAT;.COM')
    : ''
  const exts = isWin
    ? ['', ...pathextRaw.split(';').map((e) => e.trim()).filter(Boolean)]
    : ['']

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, ext && !raw.toLowerCase().endsWith(ext.toLowerCase()) ? raw + ext : raw)
      try {
        const st = fsSync.statSync(candidate)
        if (st.isFile()) return candidate
      } catch {}
    }
  }

  // 2. 兜底：走系统自带 where.exe / which
  const cmd = isWin ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'where.exe') : 'which'
  try {
    const r = spawnSync(cmd, [raw], { encoding: 'utf8', windowsHide: true, timeout: 4000 })
    if (r.status === 0 && r.stdout) {
      const lines = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      if (lines.length > 0) {
        if (isWin) {
          const exe = lines.find((l) => /\.(exe|cmd|bat|com)$/i.test(l))
          return exe || lines[0]
        }
        return lines[0]
      }
    }
  } catch {}
  return null
}

function createSubprocessService() {
  return {
    async resolveExecutable(name: string): Promise<string> {
      const found = resolveExecutableSync(name)
      if (!found) throw new Error(`Executable not found: ${name}`)
      return found
    },
    spawn(opts: {
      argv: string[]
      cwd?: string
      env?: Record<string, string | undefined>
      stdin?: string
      stdio?: {
        stdin?: string
        stdout?: { maxBytes?: number }
        stderr?: { maxBytes?: number }
      }
      graceMs?: number
    }) {
      const argv = Array.isArray(opts?.argv) ? opts.argv.map((x) => String(x)) : []
      if (argv.length === 0) throw new Error('subprocess.spawn requires non-empty argv')
      const [cmd, ...args] = argv
      const cwd = opts?.cwd && String(opts.cwd).trim() ? String(opts.cwd) : undefined
      const stdoutCap = opts?.stdio?.stdout?.maxBytes ?? 4 * 1024 * 1024
      const stderrCap = opts?.stdio?.stderr?.maxBytes ?? 256 * 1024
      const outSink = makeByteSink(stdoutCap)
      const errSink = makeByteSink(stderrCap)

      const hasStdin = typeof opts?.stdin === 'string'
      const child = cpSpawn(cmd, args, {
        cwd,
        env: opts?.env ? { ...process.env, ...opts.env } : process.env,
        stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })

      if (hasStdin && child.stdin) {
        try {
          child.stdin.write(opts.stdin as string)
          child.stdin.end()
        } catch {}
      }

      if (child.stdout) child.stdout.on('data', (chunk: Buffer) => outSink.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
      if (child.stderr) child.stderr.on('data', (chunk: Buffer) => errSink.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))

      let settled = false
      const done = new Promise<{ exitCode: number; signal?: string }>((resolve) => {
        child.on('error', (err) => {
          if (settled) return
          settled = true
          errSink.push(Buffer.from(String(err?.message || err || 'spawn error'), 'utf8'))
          resolve({ exitCode: -1, signal: 'spawn-error' })
        })
        child.on('close', (code, signal) => {
          if (settled) return
          settled = true
          resolve({
            exitCode: typeof code === 'number' ? code : -1,
            signal: signal ? String(signal) : undefined,
          })
        })
      })

      const terminate = () => {
        if (settled) return
        try {
          child.kill('SIGTERM')
          const grace = typeof opts?.graceMs === 'number' && opts.graceMs > 0 ? opts.graceMs : 1500
          const killTimer = setTimeout(() => {
            if (!settled) {
              try { child.kill('SIGKILL') } catch {}
            }
          }, grace)
          killTimer.unref?.()
        } catch {}
      }

      return {
        pid: child.pid,
        terminate,
        done,
        collected: {
          stdout: outSink.sink,
          stderr: errSink.sink,
        },
      }
    },
  }
}

function createTimerService() {
  const timeout = (fnOrMs: (() => void) | number, ms?: number): unknown => {
    if (typeof fnOrMs === 'number') {
      return new Promise<void>((resolve) => {
        const id = setTimeout(resolve, Math.max(0, fnOrMs))
        id.unref?.()
      })
    }
    const delay = typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, ms) : 0
    const id = setTimeout(() => {
      try { fnOrMs() } catch {}
    }, delay)
    id.unref?.()
    return () => { clearTimeout(id) }
  }

  const interval = (fn: () => void, ms?: number): (() => void) => {
    const delay = typeof ms === 'number' && Number.isFinite(ms) ? Math.max(10, ms) : 1000
    const id = setInterval(() => {
      try { fn() } catch {}
    }, delay)
    id.unref?.()
    return () => { clearInterval(id) }
  }

  return {
    timeout,
    setTimeout: timeout,
    interval,
    setInterval: interval,
  }
}

function createFsService() {
  return {
    resolve(target: unknown, optsOrRel?: unknown): string {
      const p = unwrapPath(target)
      if (optsOrRel && typeof optsOrRel === 'object' && !Array.isArray(optsOrRel)) {
        const cwd = (optsOrRel as { cwd?: unknown }).cwd
        if (typeof cwd === 'string' && cwd.trim()) {
          return path.resolve(cwd.trim(), p)
        }
      }
      if (typeof optsOrRel === 'string' && optsOrRel.trim()) {
        return path.resolve(p, optsOrRel.trim())
      }
      return p ? path.resolve(p) : ''
    },
    processPath(target: unknown): string {
      return path.resolve(unwrapPath(target))
    },
    async exists(target: unknown): Promise<boolean> {
      const p = unwrapPath(target)
      if (!p) return false
      try {
        await fsp.access(p)
        return true
      } catch {
        return false
      }
    },
    async stat(target: unknown) {
      const st = await fsp.stat(unwrapPath(target))
      return {
        isFile: () => st.isFile(),
        isDirectory: () => st.isDirectory(),
        isSymbolicLink: () => st.isSymbolicLink(),
        size: st.size,
        mtimeMs: st.mtimeMs,
        kind: st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other',
      }
    },
    async lstat(target: unknown) {
      const st = await fsp.lstat(unwrapPath(target))
      return {
        isFile: () => st.isFile(),
        isDirectory: () => st.isDirectory(),
        isSymbolicLink: () => st.isSymbolicLink(),
        size: st.size,
        mtimeMs: st.mtimeMs,
        kind: st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other',
      }
    },
    async sizeOf(target: unknown): Promise<number> {
      const st = await fsp.stat(unwrapPath(target))
      return st.size
    },
    async readText(target: unknown): Promise<string> {
      return await fsp.readFile(unwrapPath(target), 'utf8')
    },
    async writeText(target: unknown, content: string): Promise<void> {
      const p = unwrapPath(target)
      await fsp.mkdir(path.dirname(p), { recursive: true })
      await fsp.writeFile(p, String(content ?? ''), 'utf8')
    },
    async appendText(target: unknown, content: string): Promise<void> {
      const p = unwrapPath(target)
      await fsp.mkdir(path.dirname(p), { recursive: true })
      await fsp.appendFile(p, String(content ?? ''), 'utf8')
    },
    async mkdir(target: unknown, opts?: { recursive?: boolean }): Promise<void> {
      await fsp.mkdir(unwrapPath(target), { recursive: opts?.recursive !== false })
    },
    async rename(from: unknown, to: unknown): Promise<void> {
      const dst = unwrapPath(to)
      await fsp.mkdir(path.dirname(dst), { recursive: true })
      await fsp.rename(unwrapPath(from), dst)
    },
    async unlink(target: unknown): Promise<void> {
      await fsp.unlink(unwrapPath(target))
    },
    async listDir(target: unknown): Promise<Array<{ name: string; kind: string; isFile: () => boolean; isDirectory: () => boolean }>> {
      const ents = await fsp.readdir(unwrapPath(target), { withFileTypes: true })
      return ents.map((e) => ({
        name: e.name,
        kind: e.isDirectory() ? 'directory' : e.isFile() ? 'file' : 'other',
        isFile: () => e.isFile(),
        isDirectory: () => e.isDirectory(),
      }))
    },
  }
}

function createSkillsService(pluginRoot: string) {
  const home = os.homedir()
  const listeners = new Set<(detail?: unknown) => void>()

  function candidateSkillFiles(skillName: string, cwd?: string): string[] {
    const clean = String(skillName || '').trim()
    if (!clean || /[/\\]|\.\./.test(clean)) return []
    const dirs: string[] = []
    if (cwd) {
      dirs.push(path.join(cwd, '.agents', 'skills', clean, 'SKILL.md'))
      dirs.push(path.join(cwd, '.agent', 'skills', clean, 'SKILL.md'))
    }
    if (pluginRoot) {
      dirs.push(path.join(pluginRoot, 'skills', clean, 'SKILL.md'))
    }
    if (home) {
      dirs.push(path.join(home, '.gemini', 'config', 'plugins', 'mattpocock-skills-deck', 'skills', clean, 'SKILL.md'))
      dirs.push(path.join(home, '.gemini', 'config', 'skills', clean, 'SKILL.md'))
    }
    return dirs
  }

  return {
    async get(skillName: string, opts?: { cwd?: string }) {
      const files = candidateSkillFiles(skillName, opts?.cwd)
      for (const file of files) {
        try {
          if (fsSync.statSync(file).isFile()) {
            return {
              name: skillName,
              path: file,
              dir: path.dirname(file),
              source: 'antigravity-plugin',
            }
          }
        } catch {}
      }
      return null
    },
    onDidInvalidate(fn: (detail?: unknown) => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    registerProvider() {
      return () => {}
    },
  }
}

export function createNodeHostCtx(options: NodeHostCtxOptions) {
  const services = new Map<string, unknown>()
  const disposers: Array<() => void> = []

  const logger = {
    info: (...args: unknown[]) => { try { process.stderr.write(`[matt-deck][info] ${args.map(String).join(' ')}\n`) } catch {} },
    warn: (...args: unknown[]) => { try { process.stderr.write(`[matt-deck][warn] ${args.map(String).join(' ')}\n`) } catch {} },
    error: (...args: unknown[]) => { try { process.stderr.write(`[matt-deck][error] ${args.map(String).join(' ')}\n`) } catch {} },
    debug: () => {},
  }

  const connection = {
    onHandlersReady(bridge: CapturedRpcBridge) {
      services.set('__antigravity_rpc__', bridge)
      options.onRpcReady?.(bridge)
    },
    fetch: {
      register() {
        return () => {}
      },
    },
  }

  services.set('subprocess', createSubprocessService())
  services.set('timer', createTimerService())
  services.set('fs', createFsService())
  services.set('skills', createSkillsService(options.pluginRoot))
  services.set('logger', logger)
  services.set('connection', connection)
  services.set('antigravityDataDir', options.dataDir)
  services.set('antigravityPluginRoot', options.pluginRoot)

  return {
    get(key: string): any {
      return services.get(key)
    },
    set(key: string, value: unknown): void {
      services.set(key, value)
      if (key === '__antigravity_rpc__' && value && typeof value === 'object') {
        options.onRpcReady?.(value as CapturedRpcBridge)
      }
    },
    inject(_keys: string[], fn: () => void): () => void {
      try { fn() } catch (e) { logger.warn('inject callback failed:', e) }
      return () => {}
    },
    effect(fn: () => (() => void) | void, _label?: string): () => void {
      try {
        const d = fn()
        if (typeof d === 'function') disposers.push(d)
      } catch {}
      return () => {}
    },
    disposeAll(): void {
      while (disposers.length > 0) {
        const d = disposers.pop()
        try { d?.() } catch {}
      }
    },
  }
}
