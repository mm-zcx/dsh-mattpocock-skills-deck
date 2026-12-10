/**
 * scripts/verify-domain.mts —— 核心领域全量保留门禁并行执行器（阶段一 #02）
 *
 * 为什么单独建立两级验证链的「核心领域全量档」：
 *   1. `npm test` 保持秒级快速开发反馈（Antigravity MCP、Gitea 与阶段一新架构单测）；
 *   2. `npm run verify:domain` 负责以 8 路并发拉起仓内全部 269 扇保留领域门禁（连同其导入的
 *      tracker-contract 与 tests/lib 支撑模块覆盖近三百份高价值领域代码文件），守护四后端房间隔离、
 *      26 条能力上限、SQLite 快照读写锁与崩溃回滚、出站唯一闸与配额账本、纯规则零 IO 与依赖图铁律；
 *   3. 全部读取 `tests/domain-gates-manifest.json` 唯一清单真源，不依赖已退役的旧客户端或 DSH 壳层。
 *
 * 用法：
 *   node scripts/verify-domain.mts                # 默认 8 路并发全量运行
 *   node scripts/verify-domain.mts --jobs 12      # 自定义并发数
 *   node scripts/verify-domain.mts --only 1862    # 仅抽查文件名包含子串的门禁（可重复传参）
 *   node scripts/verify-domain.mts --list         # 仅列出待执行门禁清单，不运行
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

interface DomainGatesManifest {
  schemaVersion: number
  note?: string
  runnableGates: string[]
  supportingModules: string[]
}

interface GateRunResult {
  file: string
  code: number
  timedOut: boolean
  ms: number
  evidenceError: string
  outputTail: string
}

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const MANIFEST_PATH = path.join(ROOT, 'tests', 'domain-gates-manifest.json')
// 阶段四合入 28 扇 VC 门禁后，verify-841-write-phones.ts 单跑（296 条真实 git 子进程断言）实测约 133s，
// 8 路并发争抢时部分重门禁亦会超过 90s，故单门禁超时放宽至 240s 以免误杀。
const DEFAULT_TIMEOUT_MS = 240_000

const argv = process.argv.slice(2)
const listOnly = argv.includes('--list')
const onlyFilters: string[] = []
let jobs = Math.max(2, Math.min(8, os.cpus().length || 4))

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === '--only' && argv[i + 1] && !argv[i + 1].startsWith('--')) {
    onlyFilters.push(argv[++i].toLowerCase())
  } else if (arg === '--jobs' && argv[i + 1]) {
    const parsed = Number(argv[++i])
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 32) {
      jobs = parsed
    }
  }
}

function loadManifest(): DomainGatesManifest {
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error(`找不到核心领域门禁清单：${MANIFEST_PATH}`)
  }
  const parsed = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as DomainGatesManifest
  if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.runnableGates)) {
    throw new Error(`核心领域门禁清单格式无效：${MANIFEST_PATH}`)
  }
  return parsed
}

/** 校验门禁输出的 GATE-RESULT 行，防「退出码 0 但内部断言有失败」的假绿。 */
function inspectGateEvidence(stdout: string): string {
  const lines = stdout.split(/\r?\n/)
  for (const line of lines) {
    const idx = line.indexOf('GATE-RESULT ')
    if (idx < 0) continue
    const jsonPart = line.slice(idx + 'GATE-RESULT '.length).trim()
    try {
      const rec = JSON.parse(jsonPart) as { failed?: unknown; assertions?: unknown }
      if (typeof rec.failed === 'number' && rec.failed > 0) {
        return `GATE-RESULT 报告失败 ${rec.failed} 条`
      }
    } catch {}
  }
  return ''
}

function runOneGate(relFile: string): Promise<GateRunResult> {
  return new Promise((resolve) => {
    const absFile = path.join(ROOT, relFile)
    if (!fs.existsSync(absFile)) {
      resolve({
        file: relFile,
        code: 1,
        timedOut: false,
        ms: 0,
        evidenceError: '磁盘上找不到该门禁文件',
        outputTail: '',
      })
      return
    }

    const t0 = Date.now()
    const isNodeTest = /\.test\.(ts|mts)$/.test(relFile)
    const nodeArgs = isNodeTest
      ? ['--import', './scripts/ts-hook.mts', '--test', relFile]
      : ['--import', './scripts/ts-hook.mts', relFile]

    const child = spawn(process.execPath, nodeArgs, {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false

    child.stdout?.on('data', (chunk: { toString(enc?: string): string }) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: { toString(enc?: string): string }) => {
      stderr += chunk.toString('utf8')
    })

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGKILL')
      } catch {}
    }, DEFAULT_TIMEOUT_MS)
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref()
    }

    child.on('error', (err: Error) => {
      clearTimeout(timer)
      resolve({
        file: relFile,
        code: 1,
        timedOut,
        ms: Date.now() - t0,
        evidenceError: `启动失败：${err.message}`,
        outputTail: '',
      })
    })

    child.on('close', (code: number | null) => {
      clearTimeout(timer)
      const exitCode = typeof code === 'number' ? code : -1
      const evidenceError = timedOut
        ? `超过 ${Math.round(DEFAULT_TIMEOUT_MS / 1000)} 秒超时中止`
        : inspectGateEvidence(stdout)
      const combined = (stderr + '\n' + stdout).trim()
      const tail = combined.length > 600 ? combined.slice(-600) : combined
      resolve({
        file: relFile,
        code: evidenceError ? 1 : exitCode,
        timedOut,
        ms: Date.now() - t0,
        evidenceError,
        outputTail: tail,
      })
    })
  })
}

async function main(): Promise<void> {
  const manifest = loadManifest()
  const selected = onlyFilters.length > 0
    ? manifest.runnableGates.filter((file) => {
      const lower = file.toLowerCase()
      return onlyFilters.some((sub) => lower.includes(sub))
    })
    : manifest.runnableGates

  const totalCodeFiles = manifest.runnableGates.length + (manifest.supportingModules?.length || 0)
  console.log(
    `[核心领域门禁] 清单覆盖 ${totalCodeFiles} 份领域测试代码文件（共 ${manifest.runnableGates.length} 扇可执行保留领域门禁 + ${manifest.supportingModules?.length || 0} 份支撑模块）`,
  )

  if (listOnly) {
    for (const file of selected) console.log('  ' + file)
    console.log(`[核心领域门禁] 待执行 ${selected.length} 扇（--list 仅展示，未运行）`)
    return
  }

  if (selected.length === 0) {
    console.error('[核心领域门禁] 过滤条件未命中任何门禁（空集合不许判绿）')
    process.exitCode = 1
    return
  }

  console.log(`[核心领域门禁] 启动 ${Math.min(jobs, selected.length)} 路并发执行 ${selected.length} 扇门禁...`)
  const wallStart = Date.now()
  const results: GateRunResult[] = []
  let cursor = 0
  let finished = 0

  const workers = Array.from({ length: Math.min(jobs, selected.length) }, async () => {
    while (cursor < selected.length) {
      const file = selected[cursor++]
      const res = await runOneGate(file)
      results.push(res)
      finished++
      if (res.code !== 0) {
        console.log(`  FAIL [${finished}/${selected.length}] ${res.file} (${res.ms}ms) ${res.evidenceError || `exit=${res.code}`}`)
      } else if (finished % 50 === 0 || finished === selected.length) {
        console.log(`  进度 ${finished}/${selected.length}（已用 ${((Date.now() - wallStart) / 1000).toFixed(1)}s）`)
      }
    }
  })

  await Promise.all(workers)

  // 对齐原 verify-parallel.mts 口径：高并发 CPU 争抢可能导致极少数依赖真实时钟 TTL 的门禁（如 SQLite 重建锁）
  // 偶发超时假红；池子结束后按串行（并发度 1）复核首轮失败项一次，复核仍失败则视为真红。
  const firstRoundFailed = results.filter((r) => r.code !== 0)
  const flakyRecovered: string[] = []
  if (firstRoundFailed.length > 0 && jobs > 1) {
    console.log(`[核心领域门禁] 串行复核并发首轮失败的 ${firstRoundFailed.length} 扇门禁...`)
    for (const item of firstRoundFailed) {
      const retry = await runOneGate(item.file)
      if (retry.code === 0) {
        item.code = 0
        item.timedOut = false
        item.evidenceError = ''
        flakyRecovered.push(item.file)
        console.log(`  PASS [串行复核通过] ${item.file} (${retry.ms}ms)`)
      } else {
        item.code = retry.code
        item.timedOut = retry.timedOut
        item.evidenceError = retry.evidenceError
        item.outputTail = retry.outputTail
        console.log(`  FAIL [串行复核仍失败] ${item.file} (${retry.ms}ms)`)
      }
    }
  }

  const wallSec = ((Date.now() - wallStart) / 1000).toFixed(1)
  const failed = results.filter((r) => r.code !== 0)
  const passedCount = results.length - failed.length

  console.log('')
  console.log(
    `[核心领域门禁] 汇总：通过 ${passedCount}/${results.length}，失败 ${failed.length}` +
      (flakyRecovered.length > 0 ? `（其中并发争抢串行复核通过 ${flakyRecovered.length} 扇）` : '') +
      `，墙钟耗时 ${wallSec}s`,
  )

  if (failed.length > 0) {
    console.log('')
    console.log('失败明细：')
    for (const item of failed) {
      console.log(`  · ${item.file}（exit=${item.code}${item.evidenceError ? '，' + item.evidenceError : ''}）`)
      if (item.outputTail) {
        const compact = item.outputTail.replace(/\r?\n/g, ' | ').slice(-320)
        console.log(`    尾段输出：${compact}`)
      }
    }
    process.exitCode = 1
    return
  }

  console.log('[核心领域门禁] 全部通过（0 失败）')
}

main().catch((err: Error) => {
  console.error('[核心领域门禁] 执行器异常：' + (err?.message || String(err)))
  process.exitCode = 2
})
