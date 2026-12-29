/**
 * tests/r18-final-polish.test.mts
 *
 * Wave 5 R18 终局精修回归验证：
 *   1. B1：isImeComposingKeyEvent 谓词及 AppShell / BoardFilters / TicketDetail 输入法组词态 Escape 拦截；
 *   2. B2：TicketDetail 与 MapTicketDetailDrawer 阻塞依赖胶囊状态中文化（无裸 open/closed）；
 *   3. B3：suggest-bubble 源码与打包产物 dist/ui-suggest.html 的发送失败提示文案不再指向不存在的「复制」按钮；
 *   4. R17：Gitea matches 对 ENOENT / FS_NOT_FOUND 静默返回缺失，非 ENOENT 真实读错仍记 warn read.degraded；
 *   5. N3–N5：AppShell 手动路径输入 aria-label 与 Toast aria-atomic、NotificationCenter/PrefsPopover 去冗余 aria-label、
 *      TicketDetail Escape 跳过 contenteditable/textbox、CreateTicketForm 父容器选项本地化。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { matches as giteaMatches } from '../src/tracker/rooms/gitea/index.js'
import type { OpContext } from '../src/tracker/contract/contexts.js'
import { tr } from '../src/web/shell/i18n.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.endsWith('.js')
      && (specifier.startsWith('./') || specifier.startsWith('../'))
      && context.parentURL
    ) {
      try {
        const parentDir = path.dirname(fileURLToPath(context.parentURL))
        const tsxCandidate = path.resolve(parentDir, specifier.slice(0, -3) + '.tsx')
        if (fsSync.existsSync(tsxCandidate)) {
          return { url: pathToFileURL(tsxCandidate).href, shortCircuit: true }
        }
      } catch {
        // 忽略非文件 URL 上下文
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      const source = fsSync.readFileSync(fileURLToPath(url), 'utf8')
      const transformed = esbuild.transformSync(source, {
        loader: 'tsx',
        jsx: 'automatic',
        format: 'esm',
        target: 'es2020',
        sourcefile: fileURLToPath(url),
      })
      return { format: 'module', source: transformed.code, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

function makeGiteaCtx(
  readError: unknown,
): { ctx: OpContext; events: Array<{ level: string; name: string; fields: Record<string, unknown> }> } {
  const events: Array<{ level: string; name: string; fields: Record<string, unknown> }> = []
  const fsMock = {
    resolve: async (rel: string, opts?: { cwd?: string }) => `${opts?.cwd || '/repo'}/${rel}`,
    readText: async () => {
      throw readError
    },
  }
  const ctx = {
    cwd: '/repo',
    opId: 'r18-op-1',
    fs: fsMock,
    exec: async () => ({ stdout: '', stderr: '', code: 1 }),
    platform: { fs: fsMock, exec: async () => ({ stdout: '', stderr: '', code: 1 }) },
    logEvent: (level: string, name: string, fields: Record<string, unknown>) => {
      events.push({ level, name, fields })
    },
  } as unknown as OpContext
  return { ctx, events }
}

function makeStubApi() {
  return {
    getSwitchEpoch: () => 1,
    call: async () => ({ ok: true, data: {} }),
  }
}

function makeStubSync() {
  return {
    setContainerElement: () => {},
    applyWriteRev: async () => {},
    refreshCurrent: async () => {},
    refreshNotifications: async () => ({ ok: true }),
    ackNotifications: async () => {},
    updatePref: async () => {},
    addManualWorkspace: async () => {},
    switchWorkspace: async () => {},
    syncToHostWorkspace: async () => {},
  }
}

function makeStubHost() {
  return { openExternal: () => {}, openFile: () => {} }
}

function makeBoardItem(blockedBy: Array<{ key: string; title: string; state: 'open' | 'closed' }>) {
  return {
    key: '101',
    effortId: 'demo-effort',
    kind: 'issue' as const,
    title: '主工单',
    state: 'open' as const,
    url: '',
    labels: [],
    labelNamesLower: [],
    blockedBy,
    updatedAt: '',
    commentCount: 0,
    isReady: false,
    isBug: false,
    isTriage: false,
    isBlocked: blockedBy.some((b) => b.state !== 'closed'),
  }
}

describe('R18 终局精修回归', () => {
  it('B1/N4：isImeComposingKeyEvent 与 isEditableElement 覆盖组词态与富文本编辑区', async () => {
    const { isEditableElement, isImeComposingKeyEvent } = await import('../src/web/shell/shell-parts.tsx')
    assert.equal(isImeComposingKeyEvent({ isComposing: true }), true)
    assert.equal(isImeComposingKeyEvent({ keyCode: 229 }), true)
    assert.equal(isImeComposingKeyEvent({ nativeEvent: { isComposing: true } }), true)
    assert.equal(isImeComposingKeyEvent({ nativeEvent: { keyCode: 229 } }), true)
    assert.equal(isImeComposingKeyEvent({ isComposing: false, keyCode: 27, nativeEvent: { isComposing: false, keyCode: 27 } }), false)

    assert.equal(isEditableElement({ tagName: 'INPUT', disabled: false, readOnly: false }), true)
    assert.equal(isEditableElement({ tagName: 'INPUT', disabled: true, readOnly: false }), false)
    assert.equal(isEditableElement({ tagName: 'DIV', isContentEditable: true }), true)
    assert.equal(isEditableElement({ tagName: 'DIV', closest: (sel: string) => (sel === '[role="textbox"]' ? ({} as Element) : null) }), true)
    assert.equal(isEditableElement({ tagName: 'DIV', getAttribute: (name: string) => (name === 'contenteditable' ? 'true' : null) }), true)
    assert.equal(isEditableElement({ tagName: 'BUTTON', isContentEditable: false }), false)
  })

  it('B1/N4：AppShell / BoardFilters / TicketDetail 源码接线共享谓词并拦截组词态 Escape', async () => {
    const [appShellSrc, boardFiltersSrc, ticketDetailSrc] = await Promise.all([
      fsp.readFile(path.join(REPO_ROOT, 'src/web/shell/AppShell.tsx'), 'utf8'),
      fsp.readFile(path.join(REPO_ROOT, 'src/web/features/board/BoardFilters.tsx'), 'utf8'),
      fsp.readFile(path.join(REPO_ROOT, 'src/web/features/board/TicketDetail.tsx'), 'utf8'),
    ])

    const imeMatches = appShellSrc.match(/!isImeComposingKeyEvent\(/g) ?? []
    assert.equal(imeMatches.length, 2, 'AppShell 两处 Escape 处理（文档监听与根容器）均须拦截 IME 组词态')
    assert.ok(boardFiltersSrc.includes('!isImeComposingKeyEvent(e)'), 'BoardFilters 搜索框 Escape 须拦截 IME 组词态')
    assert.ok(ticketDetailSrc.includes('isImeComposingKeyEvent(e)'), 'TicketDetail Escape 须复用 isImeComposingKeyEvent')
    assert.ok(ticketDetailSrc.includes('isEditableElement(e.target)'), 'TicketDetail Escape 须复用 isEditableElement')
  })

  it('B2：TicketDetail 与 MapTicketDetailDrawer 阻塞依赖状态胶囊中文化且无裸 open/closed', async () => {
    const { TicketDetail } = await import('../src/web/features/board/TicketDetail.tsx')
    const { MapTicketDetailDrawer } = await import('../src/web/features/map-v2/MapTicketDetailDrawer.tsx')

    const blockedBy = [
      { key: '11', title: '前置已结案', state: 'closed' as const },
      { key: '12', title: '前置进行中', state: 'open' as const },
    ]
    const zhTr = (k: Parameters<typeof tr>[1], vars?: Parameters<typeof tr>[2]) => tr('zh', k, vars)

    const ticketHtml = renderToStaticMarkup(
      React.createElement(TicketDetail, {
        item: makeBoardItem(blockedBy),
        activeCwd: '/repo',
        api: makeStubApi() as never,
        sync: makeStubSync() as never,
        host: makeStubHost() as never,
        locale: 'zh',
        tr: zhTr,
        renderPrompt: () => '',
        commentDraft: '',
        colorByLabelLower: {},
        onUpdateCommentDraft: () => {},
        onCloseDetail: () => {},
        onDeliverPrompt: async () => ({ ok: true, mode: 'send' }),
        flashToast: () => {},
      }),
    )
    assert.ok(ticketHtml.includes(`(${tr('zh', 'card.closedSeal')})`), 'TicketDetail 应渲染本地化已结案状态')
    assert.ok(ticketHtml.includes(`(${tr('zh', 'card.openState')})`), 'TicketDetail 应渲染本地化在办状态')
    assert.equal(/\((open|closed)\)/.test(ticketHtml), false, 'TicketDetail 不应暴露裸英文 (open)/(closed)')

    const drawerHtml = renderToStaticMarkup(
      React.createElement(MapTicketDetailDrawer, {
        activeCwd: '/repo',
        ticketKey: '101',
        fallbackTitle: '地图子票',
        fallbackUrl: '',
        scope: { effort: 'demo-effort' },
        initialBlockedBy: blockedBy,
        api: makeStubApi() as never,
        sync: makeStubSync() as never,
        host: makeStubHost() as never,
        locale: 'zh',
        tr: zhTr,
        promptText: '',
        actionLabel: '执行',
        actionDisabled: false,
        onClose: () => {},
        onDeliverPrompt: async () => ({ ok: true, mode: 'send' }),
        flashToast: () => {},
      }),
    )
    assert.ok(drawerHtml.includes(`(${tr('zh', 'card.closedSeal')})`), 'MapTicketDetailDrawer 应渲染本地化已结案状态')
    assert.ok(drawerHtml.includes(`(${tr('zh', 'card.openState')})`), 'MapTicketDetailDrawer 应渲染本地化在办状态')
    assert.equal(/\((open|closed)\)/.test(drawerHtml), false, 'MapTicketDetailDrawer 不应暴露裸英文 (open)/(closed)')
  })

  it('B3：suggest-bubble 失败提示准确且不指向不存在的「复制」按钮', async () => {
    const src = await fsp.readFile(path.join(REPO_ROOT, 'src/web/inline/suggest-bubble/index.tsx'), 'utf8')
    const builtRaw = await fsp.readFile(path.join(REPO_ROOT, 'dist/ui-suggest.html'), 'utf8')
    const built = builtRaw.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    const badText = '可点击「附为上下文」或复制。'
    assert.equal(src.includes(badText), false, '源码不应再提示不存在的复制按钮')
    assert.equal(built.includes(badText), false, '打包产物 dist/ui-suggest.html 不应再包含旧提示')
    assert.ok(src.includes('手动选中上方提示词复制'), '源码应提示用户手动选中上方提示词复制')
    assert.ok(built.includes('手动选中上方提示词复制'), '打包产物应同步包含新提示')
  })

  it('R17：Gitea matches 对 ENOENT / FS_NOT_FOUND 静默，仅非 ENOENT 真实读错记 read.degraded', async () => {
    const missingCases: unknown[] = [
      Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }),
      Object.assign(new Error('not found'), { code: 'FS_NOT_FOUND' }),
      new Error('ENOENT: missing file without code'),
    ]
    for (const err of missingCases) {
      const { ctx, events } = makeGiteaCtx(err)
      const matched = await giteaMatches({ cwd: '/repo' }, ctx)
      assert.equal(matched, false)
      assert.equal(events.filter((e) => e.name === 'read.degraded').length, 0, '缺失文件不应上报 read.degraded')
    }

    const { ctx: errCtx, events: errEvents } = makeGiteaCtx(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
    const matchedOnErr = await giteaMatches({ cwd: '/repo' }, errCtx)
    assert.equal(matchedOnErr, false)
    const degradedReasons = errEvents
      .filter((e) => e.level === 'warn' && e.name === 'read.degraded')
      .map((e) => e.fields.reason)
    assert.deepEqual(degradedReasons, ['matches:tracker-doc', 'matches:git-config'])
  })

  it('N3/N5：Dialog 去冗余 aria-label、Toast aria-atomic、路径输入 aria-label 及父容器选项本地化', async () => {
    const { NotificationCenter } = await import('../src/web/shell/NotificationCenter.tsx')
    const { PrefsPopover } = await import('../src/web/shell/PrefsPopover.tsx')
    const { CreateTicketForm } = await import('../src/web/features/board/CreateTicketForm.tsx')

    const notifHtml = renderToStaticMarkup(
      React.createElement(NotificationCenter, {
        open: true,
        locale: 'zh',
        connectionStatus: 'connected',
        syncState: 'idle',
        lastError: null,
        notifications: { items: [], unreadCount: 0 },
        loading: false,
        loadError: null,
        anchorRef: { current: null },
        triggerRef: { current: null },
        onToggle: () => {},
        onClose: () => {},
        onRetrySync: () => {},
        onRefreshList: () => {},
        onAckAll: () => {},
        onAckOne: () => {},
      }),
    )
    const notifDialogTag = notifHtml.match(/<div id="ms-notif-popover"[^>]*>/)?.[0] ?? ''
    assert.ok(notifDialogTag.includes('aria-labelledby="ms-notif-popover-title"'))
    assert.equal(notifDialogTag.includes('aria-label='), false, 'NotificationCenter 对话框不应重复声明 aria-label')

    const prefsHtml = renderToStaticMarkup(
      React.createElement(PrefsPopover, {
        open: true,
        locale: 'zh',
        sendMode: 'send',
        paneBarPos: 'bottom',
        autoInlineBar: true,
        anchorRef: { current: null },
        triggerRef: { current: null },
        onToggle: () => {},
        onClose: () => {},
        onToggleSendMode: () => {},
        onToggleLocale: () => {},
        onCyclePaneBarPos: () => {},
        onToggleAutoInlineBar: () => {},
        onOpenSettings: () => {},
      }),
    )
    const prefsDialogTag = prefsHtml.match(/<div id="ms-prefs-popover"[^>]*>/)?.[0] ?? ''
    assert.ok(prefsDialogTag.includes('aria-labelledby="ms-prefs-popover-title"'))
    assert.equal(prefsDialogTag.includes('aria-label='), false, 'PrefsPopover 对话框不应重复声明 aria-label')

    const zhTr = (k: Parameters<typeof tr>[1], vars?: Parameters<typeof tr>[2]) => tr('zh', k, vars)
    const createHtml = renderToStaticMarkup(
      React.createElement(CreateTicketForm, {
        activeCwd: '/repo',
        api: makeStubApi() as never,
        sync: makeStubSync() as never,
        locale: 'zh',
        tr: zhTr,
        availableLabels: [],
        containers: [
          { key: '1', effortId: 'e1', kind: 'map', title: '探索总图' },
          { key: '2', effortId: 'e2', kind: 'spec', title: '接口规格' },
        ],
        onCancel: () => {},
        onCreated: () => {},
        flashToast: () => {},
      }),
    )
    assert.ok(createHtml.includes(`(${tr('zh', 'type.map')})`), '父容器地图选项应本地化')
    assert.ok(createHtml.includes(`(${tr('zh', 'type.spec')})`), '父容器规格选项应本地化')
    assert.equal(/\((map|spec)\)/.test(createHtml), false, '父容器选项不应暴露裸英文 (map)/(spec)')

    const appShellSrc = await fsp.readFile(path.join(REPO_ROOT, 'src/web/shell/AppShell.tsx'), 'utf8')
    assert.ok(/className="ms-path-input"\s+aria-label=/.test(appShellSrc), 'AppShell 手动路径输入应补齐 aria-label')
    assert.ok(appShellSrc.includes('className="ms-toast" role="status" aria-live="polite" aria-atomic="true"'), 'AppShell Toast 应补齐 aria-atomic="true"')
  })
})
