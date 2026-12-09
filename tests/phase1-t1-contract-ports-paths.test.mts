/**
 * tests/phase1-t1-contract-ports-paths.test.mts
 *
 * 阶段一实施票 #01 端到端与模块验收测试：
 *   1. 三方共享 API 契约包：10 枚举错误码、统一响应信封、发现文件强校验、IPC 4 路由与写工具名单、Web 7 域精确路径路由；
 *   2. 4+1 原生 Node 24 宿主端口：process（查可执行、stdin/stdout/stderr 缓冲截断、terminate 终止）、fs 12 原语、timer、skills 定位与越界名拦截、env；
 *   3. 跨进程持久化目录四级优先级推导，并与 hooks/sync-workspace.mjs 真实子进程落盘路径逐字节对齐；
 *   4. git-execution.ts 的 getCacheDir() 归口验证：落点指向 ${PLUGIN_DATA}/cache，进程 cwd 与模拟安装目录零缓存污染；
 *   5. 本地 Markdown 后端显式工作区根路径越界护栏：拦截穿越/前缀伪装/跨盘符/空字节/根目录覆盖，合法读写与原子发布正常通过。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  API_ERROR_CODES,
  apiErr,
  apiOk,
  DISCOVERY_FILE_NAME,
  DISCOVERY_SCHEMA_VERSION,
  IPC_DECK_TOOLS,
  IPC_ROUTES,
  IPC_WRITE_DECK_TOOLS,
  isApiErrorCode,
  isDiscoveryFile,
  isWriteDeckTool,
  WEB_ROUTES,
} from '../src/shared/api-contract/index.js'
import {
  deriveAppDataFromExecutableDataDir,
  resolveDiscoveryFilePath,
  resolvePluginCacheDir,
  resolvePluginDataDir,
} from '../src/shared/plugin-data-dir.js'
import { createNativeHostPorts } from '../src/server/ports/index.js'
import { createRepoKeys } from '../src/refresh/rooms/host/git-execution.js'
import {
  assertWithinWorkspaceRoot,
  publishTextFile,
  renameFile,
  writeFile,
  writeTextFile,
} from '../src/tracker/rooms/markdown/write.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SYNC_HOOK_SCRIPT = path.join(REPO_ROOT, 'hooks', 'sync-workspace.mjs')

test('1. 共享 API 契约包：错误码、信封、发现文件与精确路径路由冻结', async (t) => {
  await t.test('10 个冻结错误码与统一响应信封行为准确', () => {
    assert.equal(API_ERROR_CODES.length, 10)
    for (const code of API_ERROR_CODES) {
      assert.equal(isApiErrorCode(code), true)
    }
    assert.equal(isApiErrorCode('unknown_code'), false)
    assert.equal(isApiErrorCode(123), false)

    const ok1 = apiOk({ count: 3 })
    assert.deepEqual(ok1, { ok: true, data: { count: 3 } })
    assert.equal('meta' in ok1, false)

    const ok2 = apiOk('done', { rev: 12, latencyMs: 5, degraded: false })
    assert.deepEqual(ok2, { ok: true, data: 'done', meta: { rev: 12, latencyMs: 5, degraded: false } })

    const err = apiErr('rate_limited', '远端配额已耗尽', { retryable: true, detail: { resetInSec: 60 } })
    assert.deepEqual(err, {
      ok: false,
      error: {
        code: 'rate_limited',
        message: '远端配额已耗尽',
        retryable: true,
        detail: { resetInSec: 60 },
      },
    })
  })

  await t.test('发现文件结构校验拦截畸形数据并放行合法负载', () => {
    assert.equal(DISCOVERY_SCHEMA_VERSION, 1)
    assert.equal(DISCOVERY_FILE_NAME, 'sidecar-ipc.json')

    const valid = {
      schemaVersion: 1,
      pid: 12345,
      instanceId: '8f14e45f-ea9a-4b11-9d2a-1234567890ab',
      startedAt: Date.now(),
      host: '127.0.0.1',
      port: 23456,
      token: 'a'.repeat(64),
      pluginVersion: '2.0.0',
    }
    assert.equal(isDiscoveryFile(valid), true)
    assert.equal(isDiscoveryFile({ ...valid, host: '0.0.0.0' }), false)
    assert.equal(isDiscoveryFile({ ...valid, port: 0 }), false)
    assert.equal(isDiscoveryFile({ ...valid, port: 70000 }), false)
    assert.equal(isDiscoveryFile({ ...valid, token: 'short-token' }), false)
    assert.equal(isDiscoveryFile({ ...valid, token: 'g'.repeat(64) }), false)
    assert.equal(isDiscoveryFile({ ...valid, pid: -1 }), false)
    assert.equal(isDiscoveryFile({ ...valid, schemaVersion: 2 }), false)
    assert.equal(isDiscoveryFile(null), false)
  })

  await t.test('IPC 4 条路由与 Web 7 大域路由均为精确路径且写接口全为 POST', () => {
    const ipcEntries = Object.values(IPC_ROUTES)
    assert.equal(ipcEntries.length, 4)
    for (const r of ipcEntries) {
      assert.match(r.path, /^\/ipc\/v1\/[a-zA-Z0-9._-]+$/)
      assert.equal(r.path.includes(':'), false)
      assert.equal(r.path.includes('*'), false)
    }

    assert.equal(IPC_DECK_TOOLS.length, 10)
    assert.equal(IPC_WRITE_DECK_TOOLS.length, 4)
    assert.equal(isWriteDeckTool('deck_issue_create'), true)
    assert.equal(isWriteDeckTool('deck_issue_patch'), true)
    assert.equal(isWriteDeckTool('deck_map_plan_create'), true)
    assert.equal(isWriteDeckTool('deck_map_link'), true)
    assert.equal(isWriteDeckTool('deck_issue_list'), false)

    const webEntries = Object.values(WEB_ROUTES)
    assert.ok(webEntries.length >= 25)
    const uniquePaths = new Set<string>()
    for (const r of webEntries) {
      assert.match(r.path, /^\/api\/v1\/[a-zA-Z0-9._-]+$/)
      assert.equal(r.path.includes(':'), false)
      assert.equal(r.path.includes('*'), false)
      uniquePaths.add(r.path)
      if (r.path !== '/api/v1/health') {
        assert.equal(r.method, 'POST', `非健康检查路由 ${r.path} 必须采用 POST`)
      }
    }
    assert.equal(uniquePaths.size, webEntries.length, 'Web 路由表存在重复精确路径')
  })
})

test('2. 4+1 原生 Node 24 宿主端口全量能力验证', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-deck-t1-ports-'))
  t.after(async () => {
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  })

  const pluginRoot = path.join(tempRoot, 'plugin-root')
  const dataDir = path.join(tempRoot, 'plugin-data')
  const workspaceDir = path.join(tempRoot, 'workspace')
  await fsp.mkdir(path.join(pluginRoot, 'skills', 'bundled-only'), { recursive: true })
  await fsp.mkdir(path.join(pluginRoot, 'skills', 'override-me'), { recursive: true })
  await fsp.mkdir(path.join(workspaceDir, '.agents', 'skills', 'override-me'), { recursive: true })
  await fsp.writeFile(path.join(pluginRoot, 'plugin.json'), JSON.stringify({ version: '2.9.9-test' }), 'utf8')
  await fsp.writeFile(path.join(pluginRoot, 'skills', 'bundled-only', 'SKILL.md'), '# bundled', 'utf8')
  await fsp.writeFile(path.join(pluginRoot, 'skills', 'override-me', 'SKILL.md'), '# plugin-copy', 'utf8')
  await fsp.writeFile(path.join(workspaceDir, '.agents', 'skills', 'override-me', 'SKILL.md'), '# workspace-copy', 'utf8')

  const stderrLines: string[] = []
  const ports = createNativeHostPorts({
    pluginRoot,
    dataDir,
    homeDir: path.join(tempRoot, 'fake-home'),
    stderrWrite: (line) => { stderrLines.push(line) },
  })

  await t.test('env 端口暴露一致根目录、缓存目录、版本与 stderr 输出', () => {
    assert.equal(ports.env.pluginRoot, path.resolve(pluginRoot))
    assert.equal(ports.env.dataDir, path.resolve(dataDir))
    assert.equal(ports.env.cacheDir, path.join(path.resolve(dataDir), 'cache'))
    assert.equal(ports.env.pluginVersion, '2.9.9-test')
    ports.env.stderrWrite('hello-stderr')
    assert.deepEqual(stderrLines, ['hello-stderr'])
  })

  await t.test('fs 端口完整覆盖 12 项文件与目录原语', async () => {
    const fileA = ports.fs.resolve('nested/a.txt', { cwd: workspaceDir })
    const fileB = ports.fs.resolve('nested/b.txt', { cwd: workspaceDir })
    assert.equal(await ports.fs.exists(fileA), false)

    await ports.fs.writeText(fileA, 'line1\n')
    await ports.fs.appendText(fileA, 'line2')
    assert.equal(await ports.fs.exists(fileA), true)
    assert.equal(await ports.fs.readText(fileA), 'line1\nline2')
    assert.equal(await ports.fs.sizeOf(fileA), Buffer.byteLength('line1\nline2', 'utf8'))

    const st = await ports.fs.stat({ path: fileA })
    assert.equal(st.isFile(), true)
    assert.equal(st.kind, 'file')
    const lst = await ports.fs.lstat(fileA)
    assert.equal(lst.isFile(), true)

    await ports.fs.rename(fileA, fileB)
    assert.equal(await ports.fs.exists(fileA), false)
    assert.equal(await ports.fs.exists(fileB), true)

    const dir = path.dirname(fileB)
    await ports.fs.mkdir(path.join(dir, 'sub'))
    const entries = await ports.fs.listDir(dir)
    assert.ok(entries.some((e) => e.name === 'b.txt' && e.isFile()))
    assert.ok(entries.some((e) => e.name === 'sub' && e.isDirectory()))

    await ports.fs.unlink(fileB)
    assert.equal(await ports.fs.exists(fileB), false)
  })

  await t.test('process 端口支持可执行查找、stdin/缓冲截断与优雅终止', async () => {
    const nodeExe = await ports.process.resolveExecutable(process.execPath)
    assert.equal(path.resolve(nodeExe), path.resolve(process.execPath))
    await assert.rejects(() => ports.process.resolveExecutable('definitely-not-an-existing-binary-xyz-999'))

    // stdin + stdout + stderr + maxBytes 截断
    const handle = ports.process.spawn({
      argv: [
        process.execPath,
        '-e',
        'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{process.stdout.write("OUT:"+s+"0123456789");process.stderr.write("ERR:"+s);});',
      ],
      stdin: 'ping',
      stdio: { stdout: { maxBytes: 10 }, stderr: { maxBytes: 64 } },
    })
    const outcome = await handle.done
    assert.equal(outcome.exitCode, 0)
    assert.equal(handle.collected.stdout.readFrom(0).text, 'OUT:ping01')
    assert.equal(handle.collected.stderr.readFrom(0).text, 'ERR:ping')

    // 长驻进程 terminate 优雅终止
    const sleeper = ports.process.spawn({
      argv: [process.execPath, '-e', 'setInterval(() => {}, 10000)'],
      graceMs: 120,
    })
    assert.ok(typeof sleeper.pid === 'number' && sleeper.pid > 0)
    sleeper.terminate()
    const killed = await sleeper.done
    assert.notEqual(killed.exitCode, 0)
  })

  await t.test('timer 端口支持延迟、定时与取消回调', async () => {
    const t0 = ports.timer.now()
    await ports.timer.delay(25)
    assert.ok(ports.timer.now() >= t0)

    let fired = false
    const cancelTimeout = ports.timer.setTimeout(() => { fired = true }, 40)
    cancelTimeout()
    await ports.timer.delay(70)
    assert.equal(fired, false)

    let ticks = 0
    const cancelInterval = ports.timer.setInterval(() => { ticks++ }, 15)
    await ports.timer.delay(65)
    cancelInterval()
    const snapshotTicks = ticks
    assert.ok(snapshotTicks >= 1)
    await ports.timer.delay(40)
    assert.equal(ticks, snapshotTicks)
  })

  await t.test('skills 端口按工作区覆盖优先并拦截路径穿越技能名', async () => {
    const overridden = await ports.skills.locate('override-me', { cwd: workspaceDir })
    assert.ok(overridden)
    assert.equal(overridden.source, 'workspace-agents')
    assert.equal(overridden.path, path.resolve(workspaceDir, '.agents', 'skills', 'override-me', 'SKILL.md'))

    const bundled = await ports.skills.locate('bundled-only', { cwd: workspaceDir })
    assert.ok(bundled)
    assert.equal(bundled.source, 'plugin-bundled')

    assert.equal(await ports.skills.locate('../escape', { cwd: workspaceDir }), null)
    assert.equal(await ports.skills.locate('a/b', { cwd: workspaceDir }), null)
    assert.equal(await ports.skills.locate('nonexistent-skill', { cwd: workspaceDir }), null)
  })
})

test('3. 持久化目录四级优先级推导及与 hooks/sync-workspace.mjs 逐字节一致', async (t) => {
  await t.test('POSIX 与 Windows 四级优先级与 sidecar_data 回溯边界', () => {
    // 第 1 级：PLUGIN_DATA 优先级最高
    assert.equal(
      resolvePluginDataDir({
        env: {
          PLUGIN_DATA: '/custom/plugin-data/',
          ANTIGRAVITY_SIDECAR_APP_DATA_DIR: '/app-data',
          ANTIGRAVITY_EXECUTABLE_DATA_DIR: '/other/sidecar_data/p/s',
        },
        homeDir: '/home/u',
        platform: 'posix',
      }),
      '/custom/plugin-data',
    )

    // 第 2 级：ANTIGRAVITY_SIDECAR_APP_DATA_DIR
    assert.equal(
      resolvePluginDataDir({
        env: {
          ANTIGRAVITY_SIDECAR_APP_DATA_DIR: 'C:\\Users\\alice\\.gemini\\antigravity',
          ANTIGRAVITY_EXECUTABLE_DATA_DIR: 'C:\\other\\sidecar_data\\p\\s',
        },
        homeDir: 'C:\\Users\\alice',
        platform: 'win32',
      }),
      'C:\\Users\\alice\\.gemini\\antigravity\\plugin_data\\mattpocock-skills-deck',
    )

    // 第 3 级：ANTIGRAVITY_EXECUTABLE_DATA_DIR 向上回溯 sidecar_data
    assert.equal(
      deriveAppDataFromExecutableDataDir(
        'C:\\Users\\alice\\.gemini\\antigravity\\sidecar_data\\mattpocock-skills-deck\\deck_pane',
        'win32',
      ),
      'C:\\Users\\alice\\.gemini\\antigravity',
    )
    assert.equal(
      resolvePluginDataDir({
        env: {
          ANTIGRAVITY_EXECUTABLE_DATA_DIR:
            '/Users/alice/.gemini/antigravity/sidecar_data/mattpocock-skills-deck/deck_pane',
        },
        homeDir: '/Users/alice',
        platform: 'posix',
      }),
      '/Users/alice/.gemini/antigravity/plugin_data/mattpocock-skills-deck',
    )

    // 第 3 级无 sidecar_data 目录段时跳过，回落第 4 级
    assert.equal(
      resolvePluginDataDir({
        env: { ANTIGRAVITY_EXECUTABLE_DATA_DIR: '/tmp/unrelated/dir' },
        homeDir: '/Users/alice',
        platform: 'posix',
      }),
      '/Users/alice/.gemini/antigravity/plugin_data/mattpocock-skills-deck',
    )

    // 派生 cache 与 discovery 文件路径
    const cacheDir = resolvePluginCacheDir({
      env: { PLUGIN_DATA: '/var/data/deck' },
      homeDir: '/home/u',
      platform: 'posix',
    })
    assert.equal(cacheDir, '/var/data/deck/cache')
    assert.equal(resolveDiscoveryFilePath('/var/data/deck', 'posix'), '/var/data/deck/sidecar-ipc.json')
  })

  await t.test('hooks/sync-workspace.mjs 与共享推导对全部优先级产出完全相同的落盘位置', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-deck-t1-hook-'))
    t.after(async () => {
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
    })

    const fakeWorkspace = path.join(tempRoot, 'demo-ws')
    await fsp.mkdir(fakeWorkspace, { recursive: true })

    const baseEnv = { ...process.env }
    delete baseEnv.PLUGIN_DATA
    delete baseEnv.ANTIGRAVITY_SIDECAR_APP_DATA_DIR
    delete baseEnv.ANTIGRAVITY_EXECUTABLE_DATA_DIR

    const scenarios: Array<{ name: string; extraEnv: Record<string, string> }> = [
      {
        name: 'tier1-PLUGIN_DATA',
        extraEnv: { PLUGIN_DATA: path.join(tempRoot, 'tier1-explicit') },
      },
      {
        name: 'tier2-ANTIGRAVITY_SIDECAR_APP_DATA_DIR',
        extraEnv: { ANTIGRAVITY_SIDECAR_APP_DATA_DIR: path.join(tempRoot, 'tier2-appdata') },
      },
      {
        name: 'tier3-ANTIGRAVITY_EXECUTABLE_DATA_DIR',
        extraEnv: {
          ANTIGRAVITY_EXECUTABLE_DATA_DIR: path.join(
            tempRoot,
            'tier3-root',
            'sidecar_data',
            'mattpocock-skills-deck',
            'deck_pane',
          ),
        },
      },
    ]

    for (const sc of scenarios) {
      const env = { ...baseEnv, ...sc.extraEnv }
      const expectedDataDir = resolvePluginDataDir({
        env,
        homeDir: os.homedir(),
        platform: process.platform === 'win32' ? 'win32' : 'posix',
      })
      const run = spawnSync(process.execPath, [SYNC_HOOK_SCRIPT], {
        input: JSON.stringify({
          hookEventName: 'SessionStart',
          cwd: fakeWorkspace,
          conversationId: `conv-${sc.name}`,
        }),
        encoding: 'utf8',
        env,
        windowsHide: true,
      })
      assert.equal(run.status, 0, `${sc.name} hook 退出失败: ${run.stderr}`)
      const writtenPath = path.join(expectedDataDir, 'host-workspace.json')
      assert.equal(fsSync.existsSync(writtenPath), true, `${sc.name} 未在预期目录写出 host-workspace.json: ${writtenPath}`)
      const parsed = JSON.parse(await fsp.readFile(writtenPath, 'utf8')) as { cwd: string }
      assert.equal(path.resolve(parsed.cwd), path.resolve(fakeWorkspace))
    }
  })
})

test('4. 宿主缓存目录归口：getCacheDir() 落向 ${PLUGIN_DATA}/cache 且进程 cwd 零污染', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-deck-t1-cache-'))
  t.after(async () => {
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  })

  const fakeInstallCwd = path.join(tempRoot, 'sidecars', 'deck_pane')
  const isolatedPluginData = path.join(tempRoot, 'plugin-data')
  await fsp.mkdir(fakeInstallCwd, { recursive: true })

  const createdDirs: string[] = []
  const platformStub = {
    resolveExecutable: async () => null,
    getHome: () => path.join(tempRoot, 'fake-home'),
    path: { join: (...parts: string[]) => path.join(...parts) },
    fs: {
      mkdir: async (dir: string) => {
        createdDirs.push(dir)
        await fsp.mkdir(dir, { recursive: true })
      },
      resolve: async (p: string) => path.resolve(p),
    },
    env: {
      get: (name: string) => (name === 'PLUGIN_DATA' ? isolatedPluginData : undefined),
    },
  }

  const repoKeys = createRepoKeys({
    subprocess: {
      spawn: () => { throw new Error('not used') },
    },
    timer: {
      timeout: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) as never,
    },
    DEFAULT_CWD: fakeInstallCwd,
    TIMEOUT_MS: 5000,
    repoKeys: {},
    repoRoots: {},
    getGhPath: () => null,
    setGhPath: () => {},
    getGhLastError: () => null,
    setGhLastError: () => {},
    getPlatform: async () => platformStub,
    getWorkspaceStore: async () => ({ clear: () => {} }),
    setCache: () => {},
    namingSweepSoon: () => {},
    parseGithubRepo: () => null,
    logCtx: { isEnabled: () => false, fire: () => {} },
  })

  const cacheDir = await repoKeys.getCacheDir()
  const expectedCacheDir = path.join(isolatedPluginData, 'cache')
  assert.equal(cacheDir, expectedCacheDir)
  assert.equal(fsSync.existsSync(expectedCacheDir), true)
  assert.equal(fsSync.existsSync(path.join(fakeInstallCwd, '.dsh-mattskillsdeck-cache')), false)
  assert.equal(createdDirs.some((d) => d.includes('.dsh-mattskillsdeck-cache')), false)
})

test('5. 本地 Markdown 后端显式工作区根路径越界护栏', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-deck-t1-md-guard-'))
  t.after(async () => {
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  })

  const wsRoot = path.join(tempRoot, 'workspace')
  const siblingEvil = path.join(tempRoot, 'workspace-evil')
  await fsp.mkdir(wsRoot, { recursive: true })
  await fsp.mkdir(siblingEvil, { recursive: true })

  const ports = createNativeHostPorts({
    pluginRoot: REPO_ROOT,
    dataDir: path.join(tempRoot, 'data'),
  })

  const ctx = {
    cwd: wsRoot,
    platform: {
      path,
      fs: ports.fs,
    },
    fs: ports.fs,
  } as never

  await t.test('合法工作区内写入与原子发布正常通过', async () => {
    const okPath = path.join(wsRoot, '.scratch', 'demo', 'issues', '01-valid.md')
    await writeTextFile(ctx, okPath, '# 01 valid\n')
    assert.equal(await fsp.readFile(okPath, 'utf8'), '# 01 valid\n')

    const published = await publishTextFile(ctx, okPath, '# 01 updated\n')
    assert.equal(published, 'rename')
    assert.equal(await fsp.readFile(okPath, 'utf8'), '# 01 updated\n')
  })

  await t.test('拒绝父目录穿越、兄弟前缀伪装、外部绝对路径、根目录覆盖与空字节', async () => {
    const traversalTarget = path.join(wsRoot, '.scratch', '..', '..', 'escaped.md')
    const siblingTarget = path.join(siblingEvil, 'steal.md')
    const outsideTarget = path.join(tempRoot, 'outside.md')

    for (const badPath of [traversalTarget, siblingTarget, outsideTarget, wsRoot, path.join(wsRoot, 'bad\0.md')]) {
      await assert.rejects(
        () => writeTextFile(ctx, badPath, 'malicious'),
        (err: unknown) => {
          const e = err as { kind?: string; message?: string }
          assert.equal(e.kind, 'env')
          assert.match(String(e.message), /拒绝写入工作区外路径/)
          return true
        },
      )
      const wrapped = await writeFile(ctx, badPath, 'malicious')
      assert.equal(wrapped.ok, false)
    }

    // publishTextFile 与 renameFile 同样拦截越界目标
    await assert.rejects(() => publishTextFile(ctx, traversalTarget, 'bad'))
    const insideSrc = path.join(wsRoot, '.scratch', 'inside.md')
    await writeTextFile(ctx, insideSrc, 'safe')
    await assert.rejects(() => renameFile(ctx, insideSrc, outsideTarget))

    // 确认盘上没有写出任何工作区外文件
    assert.equal(fsSync.existsSync(path.join(tempRoot, 'escaped.md')), false)
    assert.equal(fsSync.existsSync(siblingTarget), false)
    assert.equal(fsSync.existsSync(outsideTarget), false)

    // 跨平台 POSIX 与 Windows 盘符纯函数断言
    assert.throws(() => assertWithinWorkspaceRoot('/ws/../etc/passwd', '/ws'))
    assert.throws(() => assertWithinWorkspaceRoot('/ws-evil/a.md', '/ws'))
    assert.throws(() => assertWithinWorkspaceRoot('D:\\other\\a.md', 'C:\\ws'))
    assert.equal(assertWithinWorkspaceRoot('/ws/.scratch/01.md', '/ws'), '/ws/.scratch/01.md')
    assert.equal(assertWithinWorkspaceRoot('C:\\ws\\.scratch\\01.md', 'c:\\ws'), 'C:\\ws\\.scratch\\01.md')
  })
})
