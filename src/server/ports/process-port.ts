/**
 * src/server/ports/process-port.ts —— 基于 Node 24 `node:child_process` 的原生进程端口实现
 *
 * 约定与防线：
 *   1. 禁止走 shell 拼接命令，所有外部进程统一使用 `argv` 数组直起，彻底杜绝参数注入与引号转义漂移；
 *   2. 标准输出与标准错误默认实施字节上限截断（默认 4 MiB / 256 KiB），防止异常长输出撑爆内存；
 *   3. `terminate()` 先发优雅终止信号并在宽限期后升级为强杀，且宽限期定时器调用 `unref()` 不拖住进程退出；
 *   4. Windows 平台在扫描 `PATH` 时兼容大小写键名（`PATH` / `Path`）与 `PATHEXT` 扩展名。
 */

import { spawn as cpSpawn, spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as path from 'node:path'

import type { CollectedStream, ProcessPort, SpawnHandle, SpawnOptions, SpawnOutcome } from './types.js'

const DEFAULT_STDOUT_CAP = 4 * 1024 * 1024
const DEFAULT_STDERR_CAP = 256 * 1024
const DEFAULT_GRACE_MS = 1500

function makeByteSink(maxBytes: number): { push(chunk: Buffer): void; sink: CollectedStream } {
  const chunks: Buffer[] = []
  let total = 0
  const cap = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_STDOUT_CAP

  return {
    push(chunk: Buffer) {
      if (!chunk || chunk.length === 0) return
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

function readEnvCaseInsensitive(
  env: Record<string, string | undefined>,
  targetKey: string,
): string {
  const direct = env[targetKey]
  if (typeof direct === 'string' && direct.length > 0) return direct
  const lower = targetKey.toLowerCase()
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && typeof v === 'string' && v.length > 0) {
      return v
    }
  }
  return ''
}

function resolveExecutableSync(name: string, baseEnv: Record<string, string | undefined>): string | null {
  const raw = String(name || '').trim()
  if (!raw) return null

  if (path.isAbsolute(raw) || raw.includes('/') || raw.includes('\\')) {
    try {
      if (fsSync.statSync(raw).isFile()) return path.resolve(raw)
    } catch {}
    return null
  }

  const isWin = process.platform === 'win32'
  const pathEnv = readEnvCaseInsensitive(baseEnv, 'PATH')
  const dirs = pathEnv
    .split(path.delimiter)
    .map((dir) => dir.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)

  const pathextRaw = isWin
    ? (readEnvCaseInsensitive(baseEnv, 'PATHEXT') || '.EXE;.CMD;.BAT;.COM')
    : ''
  const exts = isWin
    ? ['', ...pathextRaw.split(';').map((ext) => ext.trim()).filter(Boolean)]
    : ['']

  for (const dir of dirs) {
    for (const ext of exts) {
      const fileName = ext && !raw.toLowerCase().endsWith(ext.toLowerCase()) ? raw + ext : raw
      const candidate = path.join(dir, fileName)
      try {
        if (fsSync.statSync(candidate).isFile()) return candidate
      } catch {}
    }
  }

  // 兜底：走系统自带的 where.exe / which，应对 PATH 中含特殊注册路径的情况
  const lookupCmd = isWin
    ? path.join(baseEnv.SystemRoot || 'C:\\Windows', 'System32', 'where.exe')
    : 'which'
  try {
    const result = spawnSync(lookupCmd, [raw], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
    })
    if (result.status === 0 && result.stdout) {
      const lines = result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      if (lines.length > 0) {
        if (isWin) {
          const preferred = lines.find((line) => /\.(exe|cmd|bat|com)$/i.test(line))
          return preferred || lines[0]
        }
        return lines[0]
      }
    }
  } catch {}

  return null
}

/** 创建基于 Node 24 的原生进程端口实例。 */
export function createProcessPort(baseEnv: Record<string, string | undefined> = process.env): ProcessPort {
  return {
    async resolveExecutable(name: string): Promise<string> {
      const found = resolveExecutableSync(name, baseEnv)
      if (!found) {
        throw new Error(`未在当前环境中找到可执行文件：${name}`)
      }
      return found
    },

    spawn(options: SpawnOptions): SpawnHandle {
      const argv = Array.isArray(options?.argv) ? options.argv.map((item) => String(item)) : []
      if (argv.length === 0) {
        throw new Error('processPort.spawn 需要非空 argv 参数数组')
      }

      const [command, ...args] = argv
      const cwd = options.cwd && String(options.cwd).trim() ? String(options.cwd).trim() : undefined
      const stdoutCap = options.stdio?.stdout?.maxBytes ?? DEFAULT_STDOUT_CAP
      const stderrCap = options.stdio?.stderr?.maxBytes ?? DEFAULT_STDERR_CAP
      const outSink = makeByteSink(stdoutCap)
      const errSink = makeByteSink(stderrCap)

      const stdinText = typeof options.stdin === 'string'
        ? options.stdin
        : (typeof options.stdio?.stdin === 'string' && options.stdio.stdin !== 'ignore' && options.stdio.stdin !== 'pipe'
          ? options.stdio.stdin
          : undefined)
      const hasStdin = typeof stdinText === 'string'

      const child = cpSpawn(command, args, {
        cwd,
        env: options.env ? { ...baseEnv, ...options.env } : baseEnv,
        stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })

      if (hasStdin && child.stdin) {
        try {
          child.stdin.write(stdinText)
          child.stdin.end()
        } catch {}
      }

      if (child.stdout) {
        child.stdout.on('data', (chunk: Buffer) => {
          outSink.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        })
      }
      if (child.stderr) {
        child.stderr.on('data', (chunk: Buffer) => {
          errSink.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        })
      }

      let settled = false
      const done = new Promise<SpawnOutcome>((resolve) => {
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

      const terminate = (): void => {
        if (settled) return
        try {
          child.kill('SIGTERM')
          const grace =
            typeof options.graceMs === 'number' && Number.isFinite(options.graceMs) && options.graceMs > 0
              ? options.graceMs
              : DEFAULT_GRACE_MS
          const killTimer = setTimeout(() => {
            if (!settled) {
              try {
                child.kill('SIGKILL')
              } catch {}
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
