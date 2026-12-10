/**
 * tests/web-auto-refresh.test.mts
 *
 * Wave 1 / Track C：改动即时刷新 + 切项目/失焦/隐藏即停止 + 切回恢复（无 30 秒强制定时重刷）：
 *   1. 无 30 秒强制定时重刷逻辑：启动后推进 90s 不触发任何 snapshot.refresh；
 *   2. 窗口焦点感知 isWindowFocused：无 hasFocus 的 Node mock 默认 true；blur 或 hasFocus()=false 判失焦，focus 恢复；
 *   3. 面板内写改动 applyWriteRev 立即刷新一次（reason='write' + snapshot.read）；
 *   4. AI 经 MCP 写入推进 rev 时，轻量 snapshot.changes 立刻感知并同步最新列表（含增量合并与 rev-only 全量补读）；
 *   5. 窗口 blur 失焦时立刻停止 pollTimer 与 attentionTimer，推进 90s 零轮询零心跳；focus 恢复后重启并立即查一次增量；
 *   6. 面板 0x0 / document.hidden 时立刻停止 pollTimer 与 attentionTimer，恢复可见后重启并立即查一次增量；
 *   7. 固定在项目 A 时宿主切到项目 B（hostCwd !== activeCwd）立刻停轮询与心跳；宿主切回项目 A 后恢复并立即拉取期间变化。
 */

import * as assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// ---------------------------------------------------------------------------
// 轻量窗口/文档夹具 + 虚拟时钟
// ---------------------------------------------------------------------------

class MiniEvent {
  readonly type: string
  readonly bubbles: boolean
  target: unknown = null

  constructor(type: string, init: { bubbles?: boolean } = {}) {
    this.type = type
    this.bubbles = Boolean(init.bubbles)
  }
}

class MiniDocument {
  hidden = false
  focused = true
  private readonly listeners = new Map<string, Array<() => void>>()

  hasFocus(): boolean {
    return this.focused
  }

  addEventListener(type: string, fn: () => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, fn: () => void): void {
    const list = this.listeners.get(type)
    if (!list) return
    this.listeners.set(type, list.filter((x) => x !== fn))
  }

  emit(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn()
    }
  }
}

class MiniWindow {
  innerWidth = 420
  innerHeight = 760
  readonly document = new MiniDocument()
  private readonly listeners = new Map<string, Array<() => void>>()

  addEventListener(type: string, fn: () => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, fn: () => void): void {
    const list = this.listeners.get(type)
    if (!list) return
    this.listeners.set(type, list.filter((x) => x !== fn))
  }

  emit(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn()
    }
  }

  setFocus(focused: boolean): void {
    this.document.focused = focused
    this.emit(focused ? 'focus' : 'blur')
  }

  setViewport(width: number, height: number): void {
    this.innerWidth = width
    this.innerHeight = height
    this.emit('resize')
  }

  setDocumentHidden(hidden: boolean): void {
    this.document.hidden = hidden
    this.document.emit('visibilitychange')
  }
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setTimeout(r, 0))
  }
}

interface FakeTimerEntry {
  id: number
  fn: () => void
  ms: number
  nextAt: number
}

function createFakeIntervalClock() {
  let now = 0
  let nextId = 1
  const timers = new Map<number, FakeTimerEntry>()

  return {
    get now() { return now },
    activeIntervals(): Array<{ id: number; ms: number }> {
      return Array.from(timers.values()).map((t) => ({ id: t.id, ms: t.ms }))
    },
    setIntervalImpl: (fn: () => void, ms: number): ReturnType<typeof setInterval> => {
      const id = nextId++
      timers.set(id, { id, fn, ms, nextAt: now + ms })
      return id as unknown as ReturnType<typeof setInterval>
    },
    clearIntervalImpl: (id: ReturnType<typeof setInterval>): void => {
      timers.delete(Number(id))
    },
    async advanceBy(deltaMs: number): Promise<void> {
      const target = now + deltaMs
      while (true) {
        let earliest: FakeTimerEntry | null = null
        for (const entry of timers.values()) {
          if (entry.nextAt <= target && (!earliest || entry.nextAt < earliest.nextAt)) {
            earliest = entry
          }
        }
        if (!earliest) break
        now = earliest.nextAt
        earliest.nextAt += earliest.ms
        earliest.fn()
        await flushMicrotasks(6)
      }
      now = target
      await flushMicrotasks(4)
    },
  }
}

const [
  { createClientStore },
  { createWebApiClient },
  { createSidecarHostBridge },
  { createSyncController, isWindowFocused },
] = await Promise.all([
  import('../src/web/state/store.js'),
  import('../src/web/api/client.js'),
  import('../src/web/shell/sidecar-host.js'),
  import('../src/web/state/sync-controller.js'),
])

function createSyncHarness() {
  const wsA = 'D:\\Repos\\project-alpha'
  const wsB = 'D:\\Repos\\project-beta'
  const win = new MiniWindow()
  const clock = createFakeIntervalClock()

  let currentHostCwd = wsA
  let serverRev = 10
  let serverTitle = 'Initial Issue'
  let changesPayloadMode: 'delta' | 'rev-only' = 'delta'
  let workspaceListener: ((uris: string[]) => void) | null = null

  const counts = {
    snapshotRefresh: 0,
    snapshotRead: 0,
    snapshotChanges: 0,
    attention: 0,
    refreshReasons: [] as string[],
  }

  const fetchMock = async (url: string, init?: RequestInit): Promise<Response> => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    const jsonResp = (data: unknown) =>
      new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

    if (url === '/api/v1/prefs.get') {
      return jsonResp({ ok: true, data: { prefs: {} } })
    }
    if (url === '/api/v1/workspace.list') {
      return jsonResp({
        ok: true,
        data: {
          workspaces: [
            { cwd: wsA, name: 'project-alpha', backendId: 'markdown', active: currentHostCwd === wsA },
            { cwd: wsB, name: 'project-beta', backendId: 'markdown', active: currentHostCwd === wsB },
          ],
          resolvedCwd: currentHostCwd,
        },
      })
    }
    if (url === '/api/v1/workspace.attention') {
      counts.attention += 1
      return jsonResp({ ok: true, data: { activeRoots: [currentHostCwd], maxActiveRoots: 2 } })
    }
    if (url === '/api/v1/checks.list') {
      return jsonResp({ ok: true, data: { cwd: String(body.cwd || ''), backendId: 'markdown', items: [], passed: 1, total: 1 } })
    }
    if (url === '/api/v1/workspace.labelColors.list') {
      return jsonResp({ ok: true, data: { cwd: String(body.cwd || ''), backendId: 'markdown', rows: [] } })
    }
    if (url === '/api/v1/snapshot.refresh') {
      counts.snapshotRefresh += 1
      counts.refreshReasons.push(String(body.reason || ''))
      return jsonResp({ ok: true, data: { cwd: String(body.cwd || ''), rev: serverRev } })
    }
    if (url === '/api/v1/snapshot.read') {
      counts.snapshotRead += 1
      return jsonResp({
        ok: true,
        data: {
          cwd: String(body.cwd || ''),
          backendId: 'markdown',
          rev: serverRev,
          updatedAt: Date.now(),
          snapshot: {
            issues: [{ key: 'I-1', title: serverTitle, state: 'OPEN', labels: ['ready-for-agent'] }],
            maps: [],
          },
        },
      })
    }
    if (url === '/api/v1/snapshot.changes') {
      counts.snapshotChanges += 1
      const sinceRev = Number(body.sinceRev ?? 0)
      if (sinceRev < serverRev) {
        if (changesPayloadMode === 'rev-only') {
          return jsonResp({
            ok: true,
            data: {
              cwd: String(body.cwd || ''),
              rev: serverRev,
              changed: true,
              unchanged: false,
              full: false,
              etag: `etag-${serverRev}`,
            },
          })
        }
        return jsonResp({
          ok: true,
          data: {
            cwd: String(body.cwd || ''),
            rev: serverRev,
            changed: true,
            unchanged: false,
            full: false,
            etag: `etag-${serverRev}`,
            snapshot: {
              version: serverRev,
              full: false,
              changed: [{ key: 'I-1', title: serverTitle, state: 'OPEN', labels: ['ready-for-agent'] }],
              missing: [],
            },
          },
        })
      }
      return jsonResp({
        ok: true,
        data: {
          cwd: String(body.cwd || ''),
          rev: serverRev,
          changed: false,
          unchanged: true,
          etag: `etag-${serverRev}`,
        },
      })
    }
    return jsonResp({ ok: true, data: {} })
  }

  const store = createClientStore()
  const api = createWebApiClient({ fetchImpl: fetchMock })
  const host = createSidecarHostBridge({
    sidecarApi: {
      getWorkspaceUris: async () => [currentHostCwd],
      onWorkspaceChange: (fn) => { workspaceListener = fn; return () => { workspaceListener = null } },
      ui: { setTabTitle: () => {} },
    },
  })
  const sync = createSyncController({
    api,
    store,
    host,
    pollIntervalMs: 4000,
    attentionIntervalMs: 20_000,
    windowObj: win,
    documentObj: win.document,
    ResizeObserverCtor: null,
    setIntervalImpl: clock.setIntervalImpl,
    clearIntervalImpl: clock.clearIntervalImpl,
  })

  return {
    wsA,
    wsB,
    win,
    clock,
    store,
    sync,
    counts,
    setServerState(rev: number, title: string, mode: 'delta' | 'rev-only' = 'delta') {
      serverRev = rev
      serverTitle = title
      changesPayloadMode = mode
    },
    pushHostWorkspace(nextCwd: string) {
      currentHostCwd = nextCwd
      workspaceListener?.([nextCwd])
    },
    dispose() {
      sync.stop()
      api.dispose()
      host.dispose()
    },
  }
}

describe('Wave 1 / Track C：改动即时刷新 + 切项目/失焦/隐藏即停止', () => {
  it('1. 无 30 秒强制定时重刷，且无 hasFocus 的 Node 测试 mock 默认视为聚焦', async (t) => {
    const headlessWin = new MiniWindow()
    const headlessDoc = { hidden: false }
    assert.equal(isWindowFocused(headlessWin, headlessDoc), true)
    assert.equal(isWindowFocused(headlessWin, headlessDoc, true), false)

    const h = createSyncHarness()
    t.after(() => h.dispose())

    await h.sync.start()
    const initialReads = h.counts.snapshotRead
    assert.equal(h.counts.snapshotRefresh, 0)
    assert.equal(
      h.clock.activeIntervals().some((entry) => entry.ms === 30_000),
      false,
      '不应注册任何 30 秒强制定时重刷定时器',
    )

    // 推进 90s 且 rev 无变化：不得有任何 snapshot.refresh 或 snapshot.read
    await h.clock.advanceBy(90_000)
    assert.equal(h.counts.snapshotRefresh, 0, '推进 90s 不应触发强制定时 snapshot.refresh')
    assert.equal(h.counts.snapshotRead, initialReads, 'rev 未变时不应触发 snapshot.read')
    assert.ok(h.counts.snapshotChanges >= 1, '聚焦当前项目期间应保持轻量 snapshot.changes 变更检测')
  })

  it('2. 写改动即时刷新：applyWriteRev 立即刷新，且 MCP 写入推进 rev 后自动同步最新列表', async (t) => {
    const h = createSyncHarness()
    t.after(() => h.dispose())

    await h.sync.start()
    assert.equal(h.store.getWorkspaceBucket(h.wsA)?.rev, 10)

    // 2a. 面板内写改动（创建/更新/关闭任务或地图、评论）-> applyWriteRev 立刻刷新
    h.setServerState(11, 'Panel Write Ticket')
    await h.sync.applyWriteRev(h.wsA)
    assert.equal(h.counts.snapshotRefresh, 1)
    assert.equal(h.counts.refreshReasons[0], 'write')
    assert.equal(h.store.getWorkspaceBucket(h.wsA)?.rev, 11)
    assert.equal(
      (h.store.getWorkspaceBucket(h.wsA)?.snapshot?.issues as Array<{ title: string }>)[0].title,
      'Panel Write Ticket',
    )

    // 2b. AI 经 MCP 写入推进 rev（增量模式）-> 轻量 snapshot.changes 立刻合并更新
    h.setServerState(12, 'MCP Delta Ticket', 'delta')
    await h.clock.advanceBy(4_000)
    assert.equal(h.store.getWorkspaceBucket(h.wsA)?.rev, 12)
    assert.equal(
      (h.store.getWorkspaceBucket(h.wsA)?.snapshot?.issues as Array<{ title: string }>)[0].title,
      'MCP Delta Ticket',
    )

    // 2c. AI 经 MCP 写入推进 rev（仅返回 changed: true 无明细行）-> 自动触发 snapshot.read 拉取最新列表
    const readsBefore = h.counts.snapshotRead
    h.setServerState(13, 'MCP Rev-Only Ticket', 'rev-only')
    await h.clock.advanceBy(4_000)
    assert.equal(h.counts.snapshotRead, readsBefore + 1, 'changed=true 无明细时应立刻自动补读最新列表')
    assert.equal(h.store.getWorkspaceBucket(h.wsA)?.rev, 13)
    assert.equal(
      (h.store.getWorkspaceBucket(h.wsA)?.snapshot?.issues as Array<{ title: string }>)[0].title,
      'MCP Rev-Only Ticket',
    )
  })

  it('3. 窗口 blur 失焦时立刻停止 pollTimer 与 attentionTimer；focus 恢复后重启并立即检查一次增量变化', async (t) => {
    const h = createSyncHarness()
    t.after(() => h.dispose())

    await h.sync.start()
    assert.equal(h.sync.isFocused(), true)
    assert.equal(h.sync.isFocusedOnActiveProject(), true)
    assert.equal(h.clock.activeIntervals().length, 2, '聚焦可见时应运行 pollTimer 与 attentionTimer')

    // 窗口 blur 失焦
    h.win.setFocus(false)
    assert.equal(h.sync.isFocused(), false)
    assert.equal(h.sync.isFocusedOnActiveProject(), false)
    assert.equal(h.store.getState().view.windowFocused, false)
    assert.equal(h.clock.activeIntervals().length, 0, 'blur 失焦后必须立刻停止 pollTimer 与 attentionTimer')

    const changesAtBlur = h.counts.snapshotChanges
    const attentionAtBlur = h.counts.attention
    h.setServerState(15, 'Changed While Blurred')

    await h.clock.advanceBy(90_000)
    assert.equal(h.counts.snapshotChanges, changesAtBlur, '失焦期间推进 90s 不得发送 snapshot.changes')
    assert.equal(h.counts.attention, attentionAtBlur, '失焦期间推进 90s 不得发送 workspace.attention')

    // focus 恢复 -> 重启定时器并立刻检查一次增量，同步期间变更
    h.win.setFocus(true)
    await flushMicrotasks(10)
    assert.equal(h.sync.isFocused(), true)
    assert.equal(h.sync.isFocusedOnActiveProject(), true)
    assert.equal(h.store.getState().view.windowFocused, true)
    assert.equal(h.clock.activeIntervals().length, 2, 'focus 恢复后应重新启动 pollTimer 与 attentionTimer')
    assert.ok(h.counts.snapshotChanges >= changesAtBlur + 1, 'focus 恢复瞬间应立刻检查一次增量变化')
    assert.ok(h.counts.attention >= attentionAtBlur + 1, 'focus 恢复瞬间应立刻补报一次 attention')
    assert.equal(h.store.getWorkspaceBucket(h.wsA)?.rev, 15)
    assert.equal(
      (h.store.getWorkspaceBucket(h.wsA)?.snapshot?.issues as Array<{ title: string }>)[0].title,
      'Changed While Blurred',
    )
  })

  it('4. 面板 0x0 或 document.hidden 时立刻停止定时器，恢复可见后重启并立即检查增量', async (t) => {
    const h = createSyncHarness()
    t.after(() => h.dispose())

    await h.sync.start()
    assert.equal(h.clock.activeIntervals().length, 2)

    // 4a. 0x0 缩窄隐藏
    h.win.setViewport(0, 0)
    assert.equal(h.sync.isVisible(), false)
    assert.equal(h.clock.activeIntervals().length, 0, '0x0 隐藏时应立即清空定时器')

    const changesAt0x0 = h.counts.snapshotChanges
    const attentionAt0x0 = h.counts.attention
    h.setServerState(16, 'Changed While 0x0')
    await h.clock.advanceBy(60_000)
    assert.equal(h.counts.snapshotChanges, changesAt0x0)
    assert.equal(h.counts.attention, attentionAt0x0)

    h.win.setViewport(420, 760)
    await flushMicrotasks(10)
    assert.equal(h.sync.isVisible(), true)
    assert.equal(h.clock.activeIntervals().length, 2)
    assert.equal(h.store.getWorkspaceBucket(h.wsA)?.rev, 16)

    // 4b. document.hidden = true
    h.win.setDocumentHidden(true)
    assert.equal(h.sync.isVisible(), false)
    assert.equal(h.clock.activeIntervals().length, 0, 'document.hidden=true 时应立即清空定时器')

    const changesAtHidden = h.counts.snapshotChanges
    h.setServerState(17, 'Changed While Hidden')
    await h.clock.advanceBy(60_000)
    assert.equal(h.counts.snapshotChanges, changesAtHidden)

    h.win.setDocumentHidden(false)
    await flushMicrotasks(10)
    assert.equal(h.sync.isVisible(), true)
    assert.equal(h.clock.activeIntervals().length, 2)
    assert.equal(h.store.getWorkspaceBucket(h.wsA)?.rev, 17)
  })

  it('5. 固定在项目 A 时宿主切到项目 B 立刻停止轮询与心跳；切回项目 A 后恢复并立即检查增量', async (t) => {
    const h = createSyncHarness()
    t.after(() => h.dispose())

    await h.sync.start()
    await h.sync.switchWorkspace(h.wsA, 'pinned')
    assert.equal(h.sync.isFocusedOnActiveProject(), true)
    assert.equal(h.clock.activeIntervals().length, 2)

    // 宿主在 Antigravity 切换到项目 B（activeCwd 仍固定在 A，hostCwd 变为 B）
    h.pushHostWorkspace(h.wsB)
    await flushMicrotasks(10)
    assert.equal(h.store.getState().view.activeCwd, h.wsA)
    assert.equal(h.store.getState().view.hostCwd, h.wsB)
    assert.equal(h.sync.isFocusedOnActiveProject(), false)
    assert.equal(h.clock.activeIntervals().length, 0, '宿主切到其他项目后应立即停止 pollTimer 与 attentionTimer')

    const changesAway = h.counts.snapshotChanges
    const attentionAway = h.counts.attention
    h.setServerState(18, 'Changed While Host On B')
    await h.clock.advanceBy(90_000)
    assert.equal(h.counts.snapshotChanges, changesAway)
    assert.equal(h.counts.attention, attentionAway)

    // 宿主切回项目 A -> 立刻恢复定时器并同步一次增量变化
    h.pushHostWorkspace(h.wsA)
    await flushMicrotasks(10)
    assert.equal(h.sync.isFocusedOnActiveProject(), true)
    assert.equal(h.clock.activeIntervals().length, 2, '宿主切回项目 A 后应恢复 pollTimer 与 attentionTimer（不重复叠加）')
    assert.ok(h.counts.snapshotChanges >= changesAway + 1, '切回项目 A 后应立即检查一次增量变化')
    assert.equal(h.store.getWorkspaceBucket(h.wsA)?.rev, 18)
    assert.equal(
      (h.store.getWorkspaceBucket(h.wsA)?.snapshot?.issues as Array<{ title: string }>)[0].title,
      'Changed While Host On B',
    )
  })
})
