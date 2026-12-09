// 启动期运行时与内置 SQLite 探针。
// 在 Sidecar 装配入口最顶部执行：记录当前 Node / Electron 版本，加载 node:sqlite
// 并对内存库执行一次真实建表与读写校验；若 SQLite 不可用则结构化报错，绝不静默降级。

import { createRequire } from 'node:module'
import {
  DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE,
  type RuntimeHealthInfo,
} from '../shared/api-contract/index.js'

/** 最小化的 SQLite 同步连接接口，避免强依赖特定版本的类型声明。 */
interface SqliteDatabaseLike {
  exec(sql: string): unknown
  prepare(sql: string): {
    run(...params: unknown[]): unknown
    get(...params: unknown[]): unknown
  }
  close(): void
}

/** 自定义 SQLite 探针回调：返回正常则表示可用；抛错或返回 false 表示不可用。 */
export type SqliteProbeFn = () => boolean | void

export interface RuntimeCheckOptions {
  /** 可选覆盖 stderr 输出函数，默认写入 process.stderr.write。 */
  stderrWrite?: (line: string) => void
  /** 可选覆盖 Node/Electron 版本来源，便于单测控制输出。 */
  versions?: Record<string, string | undefined>
  /** 可选注入自定义 SQLite 探针，用于在单测中模拟 node:sqlite 缺失或执行失败。 */
  probeSqlite?: SqliteProbeFn
}

const require = createRequire(import.meta.url)

function defaultStderrWrite(line: string): void {
  try {
    process.stderr.write(line)
  } catch {
    // 忽略 stderr 不可写时的次生异常
  }
}

function writeDiagnosticLine(write: (line: string) => void, line: string): void {
  const normalized = line.endsWith('\n') ? line : `${line}\n`
  try {
    write(normalized)
  } catch {
    // 日志输出本身不应反过来阻断返回结构化诊断结果
  }
}

function defaultSqliteProbe(): void {
  // 通过标准同步 require 加载内置 node:sqlite，以便启动最顶部立即可见版本/原生库兼容性问题
  const sqliteMod = require('node:sqlite') as {
    DatabaseSync?: new (location: string) => SqliteDatabaseLike
  } | null

  const DatabaseSyncCtor = sqliteMod && typeof sqliteMod.DatabaseSync === 'function'
    ? sqliteMod.DatabaseSync
    : null

  if (!DatabaseSyncCtor) {
    throw new Error('node:sqlite 模块未导出 DatabaseSync 构造函数')
  }

  const db = new DatabaseSyncCtor(':memory:')
  try {
    db.exec('CREATE TABLE __runtime_probe (id INTEGER PRIMARY KEY, val TEXT NOT NULL)')
    const insertStmt = db.prepare('INSERT INTO __runtime_probe (id, val) VALUES (?, ?)')
    insertStmt.run(1, 'ok')
    const selectStmt = db.prepare('SELECT val FROM __runtime_probe WHERE id = ?')
    const row = selectStmt.get(1) as { val?: unknown } | undefined
    if (!row || row.val !== 'ok') {
      throw new Error(`SQLite 内存读写探针校验失败：期望 val='ok'，实际收到 ${String(row?.val)}`)
    }
  } finally {
    try {
      db.close()
    } catch {
      // 关闭失败不覆盖主错误；若前面已成功，则闭库错误不常见
    }
  }
}

/**
 * 执行 Sidecar 启动期运行时与 SQLite 可用性自检。
 *
 * 约定：
 * 1. 所有运行时摘要与故障告警仅写入 stderr（绝不写 stdout，防止干扰 stdio 通道或外层采集）。
 * 2. 一旦 node:sqlite 加载或内存建表/读写探针失败，立即返回带
 *    `diagnosticCode: 'runtime-sqlite-unavailable'` 与可读 `sqliteError` 的健康信息，不静默降级。
 */
export function runStartupRuntimeCheck(options: RuntimeCheckOptions = {}): RuntimeHealthInfo {
  const versions = options.versions ?? (process.versions as Record<string, string | undefined>)
  const nodeVersion = typeof versions.node === 'string' && versions.node.length > 0
    ? versions.node
    : process.version.replace(/^v/, '')
  const electronVersion = typeof versions.electron === 'string' && versions.electron.length > 0
    ? versions.electron
    : null
  const stderrWrite = typeof options.stderrWrite === 'function' ? options.stderrWrite : defaultStderrWrite
  const probe = typeof options.probeSqlite === 'function' ? options.probeSqlite : defaultSqliteProbe

  const runtimeTag = `node=${nodeVersion}, electron=${electronVersion ?? 'none'}`

  try {
    const result = probe()
    if (result === false) {
      const sqliteError = 'SQLite 运行时探针返回不可用（false）'
      writeDiagnosticLine(
        stderrWrite,
        `[mattskillsdeck:sidecar] ${DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE}: ${sqliteError} (${runtimeTag})`,
      )
      return {
        nodeVersion,
        electronVersion,
        sqliteAvailable: false,
        sqliteError,
        diagnosticCode: DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE,
      }
    }

    writeDiagnosticLine(
      stderrWrite,
      `[mattskillsdeck:sidecar] runtime check ok (${runtimeTag}, sqlite=ok)`,
    )
    return {
      nodeVersion,
      electronVersion,
      sqliteAvailable: true,
    }
  } catch (err) {
    const sqliteError = err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : String(err)
    const readableError = sqliteError.trim().length > 0 ? sqliteError : 'node:sqlite 探针执行失败'
    writeDiagnosticLine(
      stderrWrite,
      `[mattskillsdeck:sidecar] ${DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE}: ${readableError} (${runtimeTag})`,
    )
    return {
      nodeVersion,
      electronVersion,
      sqliteAvailable: false,
      sqliteError: readableError,
      diagnosticCode: DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE,
    }
  }
}
