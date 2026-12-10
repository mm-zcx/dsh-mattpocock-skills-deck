// 阶段一票 #03 隔离集成测试：
// 验证 runtime-check、A 组原地去壳、零全局单例槽、内存设置事件总线、
// 本地 Markdown 工单与 SQLite 快照库、双语技能读取、单核视野上限（2）及干净释放。

import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import {
  createNativeHostPorts,
  createSidecarAssembly,
  runStartupRuntimeCheck,
} from '../src/server/index.js'
import { createPlatform } from '../src/host/platform/index.js'
import { createSettingsPhones } from '../src/host/settingsPhones.js'
import { createBootstrap } from '../src/host/bootstrap.js'
import { createSkillProbe } from '../src/host/skillProbe.js'
import { createSessionLifecycle } from '../src/host/sessionLifecycle.js'
import {
  DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE,
  IPC_DECK_TOOLS,
} from '../src/shared/api-contract/index.js'

const REPO_ROOT = process.cwd()
const LEGACY_HOST_LOG_SLOT = '__dsh_mattskillsdeck_host_log__'
const LEGACY_SETTINGS_BUS_SLOT = '__dsh_mattskillsdeck_settings_bus__'

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function createIsolatedPluginRoot(baseDir: string): string {
  const pluginRoot = path.join(baseDir, 'plugin-install')
  const enSrc = path.join(REPO_ROOT, 'skills', 'wayfinder', 'SKILL.md')
  const zhSrc = path.join(REPO_ROOT, 'skills-zh', 'wayfinder', 'SKILL.md')

  const enDstDir = path.join(pluginRoot, 'skills', 'wayfinder')
  const zhDstDir = path.join(pluginRoot, 'skills-zh', 'wayfinder')
  fs.mkdirSync(enDstDir, { recursive: true })
  fs.mkdirSync(zhDstDir, { recursive: true })
  fs.copyFileSync(enSrc, path.join(enDstDir, 'SKILL.md'))
  fs.copyFileSync(zhSrc, path.join(zhDstDir, 'SKILL.md'))
  return pluginRoot
}

function createMarkdownWorkspace(dirPath: string): void {
  fs.mkdirSync(path.join(dirPath, 'docs', 'agents'), { recursive: true })
  fs.mkdirSync(path.join(dirPath, '.scratch'), { recursive: true })
  fs.writeFileSync(
    path.join(dirPath, 'docs', 'agents', 'issue-tracker.md'),
    '# Issue tracker: Local Markdown\n\nIssues and specs live in `.scratch/`.\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(dirPath, 'docs', 'agents', 'workspace.yaml'),
    'version: 1\nbackend: markdown\nsource: user\npickedAt: 1700000000000\n',
    'utf8',
  )
}

test('阶段一 #03：runtime-check 正常探针与 SQLite 失效诊断行为', () => {
  const okLines: string[] = []
  const okHealth = runStartupRuntimeCheck({
    stderrWrite: (line) => okLines.push(line),
    versions: { node: '24.15.0' },
  })
  assert.equal(okHealth.nodeVersion, '24.15.0')
  assert.equal(okHealth.electronVersion, null)
  assert.equal(okHealth.sqliteAvailable, true)
  assert.equal(okHealth.diagnosticCode, undefined)
  assert.ok(okLines.some((l) => l.includes('sqlite=ok')))

  const failLines: string[] = []
  const failHealth = runStartupRuntimeCheck({
    stderrWrite: (line) => failLines.push(line),
    versions: { node: '22.22.2', electron: '34.1.0' },
    probeSqlite: () => {
      throw new Error('模拟缺失 node:sqlite 原生扩展')
    },
  })
  assert.equal(failHealth.nodeVersion, '22.22.2')
  assert.equal(failHealth.electronVersion, '34.1.0')
  assert.equal(failHealth.sqliteAvailable, false)
  assert.equal(failHealth.diagnosticCode, DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE)
  assert.ok(failHealth.sqliteError && failHealth.sqliteError.includes('模拟缺失 node:sqlite'))
  assert.ok(failLines.some((l) => l.includes(DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE)))

  const falseHealth = runStartupRuntimeCheck({
    stderrWrite: () => {},
    probeSqlite: () => false,
  })
  assert.equal(falseHealth.sqliteAvailable, false)
  assert.equal(falseHealth.diagnosticCode, DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE)
  assert.ok(typeof falseHealth.sqliteError === 'string' && falseHealth.sqliteError.length > 0)
})

test('阶段一 #03：Sidecar 静态装配点全链路隔离集成（零全局槽、内存总线、工单/快照、双语技能、视野上限与释放）', async () => {
  const tempRoot = makeTempDir('msd-phase1-t3-')
  const pluginDataDir = path.join(tempRoot, 'plugin-data')
  const homeDir = path.join(tempRoot, 'user-home')
  const pluginRoot = createIsolatedPluginRoot(tempRoot)
  const wsPrimary = path.join(tempRoot, 'ws-primary')
  const wsSecond = path.join(tempRoot, 'ws-second')
  const wsThird = path.join(tempRoot, 'ws-third')
  createMarkdownWorkspace(wsPrimary)
  createMarkdownWorkspace(wsSecond)
  createMarkdownWorkspace(wsThird)

  const g = globalThis as Record<string, unknown>
  const hadHostLogBefore = Object.prototype.hasOwnProperty.call(g, LEGACY_HOST_LOG_SLOT)
  const hadSettingsBusBefore = Object.prototype.hasOwnProperty.call(g, LEGACY_SETTINGS_BUS_SLOT)
  const prevHostLog = g[LEGACY_HOST_LOG_SLOT]
  const prevSettingsBus = g[LEGACY_SETTINGS_BUS_SLOT]
  delete g[LEGACY_HOST_LOG_SLOT]
  delete g[LEGACY_SETTINGS_BUS_SLOT]

  const stderrLines: string[] = []
  let assembly: Awaited<ReturnType<typeof createSidecarAssembly>> | null = null

  try {
    assembly = await createSidecarAssembly({
      pluginRoot,
      dataDir: pluginDataDir,
      homeDir,
      pluginVersion: '2.0.0-test',
      stderrWrite: (line) => stderrLines.push(line),
    })

    // ① 正常启动 runtime.sqliteAvailable === true
    assert.equal(assembly.runtime.sqliteAvailable, true)
    assert.ok(assembly.runtime.nodeVersion.length > 0)
    assert.ok(stderrLines.some((l) => l.includes('sqlite=ok')))

    // 启动即注入失败探针也保持显式失败
    const failedAssembly = await createSidecarAssembly({
      pluginRoot,
      dataDir: path.join(tempRoot, 'plugin-data-fail'),
      homeDir,
      pluginVersion: '2.0.0-test',
      stderrWrite: () => {},
      probeSqlite: () => {
        throw new Error('SQLite probe disabled in test')
      },
    })
    try {
      assert.equal(failedAssembly.runtime.sqliteAvailable, false)
      assert.equal(failedAssembly.runtime.diagnosticCode, DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE)
      assert.ok(failedAssembly.runtime.sqliteError?.includes('SQLite probe disabled'))
    } finally {
      await failedAssembly.dispose()
    }

    // ③ 装配点与全链路绝不向 globalThis 写入旧 HOST_LOG_SLOT 或 LEGACY_SETTINGS_BUS_SLOT（且 host-log-slot.ts 已物理清零）
    assert.equal(fs.existsSync(path.join(REPO_ROOT, 'src', 'shared', 'host-log-slot.ts')), false)
    assert.equal(g[LEGACY_HOST_LOG_SLOT], undefined)
    assert.equal(g[LEGACY_SETTINGS_BUS_SLOT], undefined)

    // ④ 设置变更通过内存 SettingsBus 精确送达订阅者，不碰 globalThis
    const receivedUpdates: Array<Record<string, unknown>> = []
    const unsub = assembly.settingsBus.subscribe((next) => {
      receivedUpdates.push(next)
    })

    const nextSettings = {
      version: 1,
      debug: { enabled: true },
      workspaces: {
        [wsPrimary]: { deckTools: 'on', statusBar: 'show', suggest: 'on' },
      },
    }
    const setRes = await assembly.settings.handleSetSettings({ value: nextSettings })
    assert.equal(setRes.ok, true)
    assert.equal(receivedUpdates.length, 1)
    assert.deepEqual((receivedUpdates[0].debug as Record<string, unknown>)?.enabled, true)

    const getRes = await assembly.settings.handleGetSettings()
    assert.equal(getRes.ok, true)
    assert.equal((getRes.value.debug as Record<string, unknown>)?.enabled, true)
    assert.equal(receivedUpdates.length, 2)

    unsub()
    assert.equal(g[LEGACY_HOST_LOG_SLOT], undefined)
    assert.equal(g[LEGACY_SETTINGS_BUS_SLOT], undefined)

    // 验证设置确实写进隔离的 homeDir 而不是系统真实用户主目录
    const expectedSettingsFile = path.join(homeDir, '.dsh', 'mattskillsdeck', 'settings.yaml')
    assert.equal(fs.existsSync(expectedSettingsFile), true)

    // ⑤a 本地 Markdown 工作区通过 deckTools 读写工单
    assert.equal(assembly.deckTools.names.length, IPC_DECK_TOOLS.length)
    for (const toolName of IPC_DECK_TOOLS) {
      assert.ok(assembly.deckTools.names.includes(toolName), `缺少工具 ${toolName}`)
    }

    const ctxRes = await assembly.deckTools.exec('deck_context', {}, { cwd: wsPrimary, sessionId: 'sess-t3' })
    assert.ok(ctxRes.status === 'ok' || ctxRes.status === 'partial', `deck_context 返回异常: ${JSON.stringify(ctxRes)}`)

    const createRes = await assembly.deckTools.exec(
      'deck_issue_create',
      {
        kind: 'bug',
        title: '验证 Sidecar 本地 Markdown 工单写入',
        body: '由阶段一 #03 集成测试创建的本地工单',
      },
      { cwd: wsPrimary, sessionId: 'sess-t3' },
    )
    assert.equal(createRes.status, 'ok', `deck_issue_create 失败: ${JSON.stringify(createRes)}`)
    const createdData = ((createRes as unknown as {
      data?: { ticket?: { key?: string; effortId?: string }; issue?: { key?: string; id?: string } }
    }).data)
    const createdKey = createdData?.ticket?.key || createdData?.issue?.key || createdData?.issue?.id || ''
    const createdEffortId = createdData?.ticket?.effortId
    assert.ok(createdKey.length > 0, `应返回已创建的工单号，实际：${JSON.stringify(createRes)}`)

    const getIssueRes = await assembly.deckTools.exec(
      'deck_issue_get',
      createdEffortId ? { key: createdKey, effortId: createdEffortId } : { key: createdKey },
      { cwd: wsPrimary, sessionId: 'sess-t3' },
    )
    assert.equal(getIssueRes.status, 'ok', `deck_issue_get 失败: ${JSON.stringify(getIssueRes)}`)
    const fetchedTicket = (getIssueRes as unknown as { data?: { ticket?: { key?: string; title?: string } } }).data?.ticket
    assert.equal(fetchedTicket?.key, createdKey)
    assert.equal(fetchedTicket?.title, '验证 Sidecar 本地 Markdown 工单写入')

    const listRes = await assembly.deckTools.exec(
      'deck_issue_list',
      {},
      { cwd: wsPrimary, sessionId: 'sess-t3' },
    )
    assert.equal(listRes.status, 'ok', `deck_issue_list 失败: ${JSON.stringify(listRes)}`)
    assert.ok(JSON.stringify(listRes).includes('验证 Sidecar 本地 Markdown 工单写入'))

    // ⑤b SQLite 快照库门面真实写入并回放查询
    const canonicalWsPrimary = await assembly.canonicalKey(wsPrimary)
    const repoRef = {
      backend: 'markdown',
      refId: canonicalWsPrimary,
      name: path.basename(canonicalWsPrimary),
      url: '',
    }
    const writeSnapRes = await assembly.snapshotLibrary.recordIssueRows({
      workspaceRoot: canonicalWsPrimary,
      backend: 'markdown',
      repoIdentity: canonicalWsPrimary,
      atomic: true,
      rows: [
        {
          id: '1',
          key: '01-verify-sidecar',
          title: '快照回放验证票',
          state: 'open',
          labels: [{ name: 'bug' }, { name: 'needs-triage' }],
          assignees: [],
          blockedBy: [],
          parent: null,
          updatedAt: '2026-12-09T12:00:00Z',
          url: '',
          body: '快照库验证内容',
        },
      ],
    })
    assert.equal(writeSnapRes.ok, true, `recordIssueRows 失败: ${JSON.stringify(writeSnapRes)}`)

    const replay = await assembly.snapshotLibrary.readSnapshotReplay({
      workspaceRoot: canonicalWsPrimary,
      backend: 'markdown',
      repoIdentity: canonicalWsPrimary,
      repo: repoRef,
    })
    assert.ok(replay !== null && replay.rows === 1, '应从 SQLite 快照库回放出 1 条记录')
    const counts = await assembly.snapshotLibrary.readSnapshotCounts({
      workspaceRoot: canonicalWsPrimary,
      backend: 'markdown',
      repoIdentity: canonicalWsPrimary,
    })
    assert.ok(counts !== null)

    // ⑤c 双语技能文档读取（同时包含英文 md 与中文 mdZh）
    const docRes = await assembly.skills.readDoc({ name: 'wayfinder' })
    assert.equal(docRes.ok, true)
    assert.ok(typeof docRes.md === 'string' && docRes.md.length > 0)
    assert.ok(typeof docRes.mdZh === 'string' && docRes.mdZh.length > 0)

    // ⑤d 单核视野模型硬上限为 2：3 个窗口依次上报 3 个不同工作区
    assert.equal(assembly.attention.maxActive, 2)
    await assembly.attention.reportAttention('win-1', wsPrimary, true)
    await new Promise((r) => setTimeout(r, 5))
    await assembly.attention.reportAttention('win-2', wsSecond, true)
    await new Promise((r) => setTimeout(r, 5))
    const thirdFocus = (await assembly.attention.reportAttention('win-3', wsThird, true)) as {
      active?: number
      keepers?: number
      limit?: number
      standing?: string
    }
    assert.equal(thirdFocus.limit, 2)
    assert.equal(thirdFocus.keepers, 2)
    assert.equal(thirdFocus.standing, 'active')

    const activeRoots = assembly.attention.getActiveRoots()
    assert.equal(activeRoots.length, 2, `活跃工作区应被硬限制为 2，实得 ${JSON.stringify(activeRoots)}`)
    const canon1 = await assembly.canonicalKey(wsPrimary)
    const canon2 = await assembly.canonicalKey(wsSecond)
    const canon3 = await assembly.canonicalKey(wsThird)
    assert.equal(activeRoots.includes(canon1), false, '最早未活动工作区应被淘汰')
    assert.equal(activeRoots.includes(canon2), true)
    assert.equal(activeRoots.includes(canon3), true)

    // 超过收尾窗口后（>30s）或被新窗口挤出收尾槽，最早窗口的处境确认为 evicted
    const firstReFocus = (await assembly.attention.handleFocus({
      windowId: 'win-1',
      workspaceRoot: wsPrimary,
      visible: true,
      kind: 'panel-open',
      atMs: Date.now() - 40000,
    })) as { standing?: string; keepers?: number }
    assert.equal(firstReFocus.standing, 'evicted')
    assert.equal(firstReFocus.keepers, 2)

    // ⑥ 缓存归口验证与 dispose 清理（再次检查全程零 globalThis 污染）
    assert.equal(assembly.ports.env.cacheDir, path.join(pluginDataDir, 'cache'))
    assert.equal(await assembly.repoKeys.getCacheDir(), path.join(pluginDataDir, 'cache'))
    assert.equal(g[LEGACY_HOST_LOG_SLOT], undefined)
    assert.equal(g[LEGACY_SETTINGS_BUS_SLOT], undefined)

    await assembly.dispose()
    // 验证 dispose 幂等可重复调用
    await assembly.dispose()
    assert.equal(assembly.snapshotLibrary.handleCount(), 0)

    // 验证插件安装目录与未写快照的工作区均无杂散 .dsh-mattskillsdeck-cache
    assert.equal(fs.existsSync(path.join(pluginRoot, '.dsh-mattskillsdeck-cache')), false)
    assert.equal(fs.existsSync(path.join(wsSecond, '.dsh-mattskillsdeck-cache')), false)
    assert.equal(fs.existsSync(path.join(wsThird, '.dsh-mattskillsdeck-cache')), false)

    // 主工作区仅应存在按契约放置的 snapshot/*.sqlite，而不应有宿主杂散缓存子文件（如 notifications / repo-key）
    const primaryCacheDir = path.join(wsPrimary, '.dsh-mattskillsdeck-cache')
    if (fs.existsSync(primaryCacheDir)) {
      const entries = fs.readdirSync(primaryCacheDir)
      assert.deepEqual(entries, ['snapshot'], `工作区缓存目录只应含 snapshot，不应落入杂散缓存: ${JSON.stringify(entries)}`)
    }
  } finally {
    if (assembly) {
      await assembly.dispose()
    }
    if (hadHostLogBefore) g[LEGACY_HOST_LOG_SLOT] = prevHostLog
    else delete g[LEGACY_HOST_LOG_SLOT]
    if (hadSettingsBusBefore) g[LEGACY_SETTINGS_BUS_SLOT] = prevSettingsBus
    else delete g[LEGACY_SETTINGS_BUS_SLOT]
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('阶段一 #03：A 组去壳模块无 HostCtx 时直接传入原生端口正常运行', async () => {
  const tempRoot = makeTempDir('msd-phase1-t3-deshell-')
  const pluginRoot = createIsolatedPluginRoot(tempRoot)
  const homeDir = path.join(tempRoot, 'home')
  const dataDir = path.join(tempRoot, 'data')
  const g = globalThis as Record<string, unknown>
  const hadSettingsBusBefore = Object.prototype.hasOwnProperty.call(g, LEGACY_SETTINGS_BUS_SLOT)
  const prevSettingsBus = g[LEGACY_SETTINGS_BUS_SLOT]
  delete g[LEGACY_SETTINGS_BUS_SLOT]

  try {
    const ports = createNativeHostPorts({ pluginRoot, dataDir, homeDir, pluginVersion: '2.0.0-test' })
    const plat = await createPlatform({
      subprocess: ports.process,
      fs: ports.fs,
      timer: ports.timer,
      homedir: () => homeDir,
    })
    assert.equal(await plat.getHome(), homeDir)

    const events: unknown[] = []
    const sp = createSettingsPhones({
      getPlatform: async () => plat,
      disableGlobalBus: true,
      onSettingsChanged: (next: unknown) => events.push(next),
    })
    assert.equal(typeof sp.handleGetSettings, 'function')
    assert.equal(g[LEGACY_SETTINGS_BUS_SLOT], undefined)

    const boot = createBootstrap({ pluginRoot })
    const probeNames = await boot.getMattSkillProbeNames()
    const chainNames = await boot.getChainSkillNames()
    assert.ok(probeNames.includes('wayfinder'))
    assert.ok(Array.isArray(chainNames) && chainNames.length > 0)

    const spProbe = createSkillProbe({
      skills: ports.skills,
      fs: ports.fs,
      getPlatform: async () => plat,
      getWorkspaceStore: async () => ({}),
    })
    const probed = await spProbe.probeSkill('wayfinder', 'zh', tempRoot, { force: true })
    assert.equal(probed.ok, true)
    assert.equal(probed.level, 'ok')
    spProbe.dispose?.()

    const life = createSessionLifecycle({
      fs: ports.fs,
      DEFAULT_CWD: dataDir,
      errText: (e: unknown) => String(e),
      getDetectionService: async () => null,
      getTrackerRegistry: async () => null,
      getPlatform: async () => plat,
      canonicalKey: async (raw: string) => raw,
      logCtx: null,
    })
    const cwdRes = await life.handleCwd({ sessionId: 'no-ctx-session' })
    assert.equal(cwdRes.ok, false)
    assert.equal(cwdRes.kind, 'no-service')
  } finally {
    if (hadSettingsBusBefore) g[LEGACY_SETTINGS_BUS_SLOT] = prevSettingsBus
    else delete g[LEGACY_SETTINGS_BUS_SLOT]
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})

