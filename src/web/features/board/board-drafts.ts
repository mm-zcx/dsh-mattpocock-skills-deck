/**
 * src/web/features/board/board-drafts.ts —— 任务板筛选统计、分票评论草稿与离开页面防丢提醒
 *
 * 为何不直接把全仓共用的一格 `commentDraft` 直接绑定到所有工单：
 *   `store` 每个工作区只保留一格 `commentDraft`，若不按工单分桶，用户在工单 #1 写了半截评论后
 *   切去工单 #2，#1 的草稿会误显甚至误发到 #2。此处用模块级 Map 按「工作区 + 工单」隔离保存，
 *   并由入口组件同步回写当前打开工单对应的 `store.commentDraft`，兼顾切仓恢复与分票隔离。
 */

import * as React from 'react'

import { canonicalizeWorkspaceCwd, type WorkspaceDraftState } from '../../state/store.js'

const perTicketCommentDrafts = new Map<string, string>()
const lastDraftTicketByWorkspace = new Map<string, string>()

function makeWorkspaceKey(cwd: string): string {
  return canonicalizeWorkspaceCwd(cwd) || cwd.trim()
}

function makeDraftKey(cwd: string, ticketIdOrKey: string): string {
  return `${makeWorkspaceKey(cwd)}::${ticketIdOrKey.trim()}`
}

/** 读取指定工单的未发送评论草稿；仅当 store 中的单格草稿确实属于同一张票时才作为回退。 */
export function readTicketCommentDraft(cwd: string, ticketIdOrKey: string, storeFallback = ''): string {
  if (!cwd || !ticketIdOrKey) return ''
  const perTicket = perTicketCommentDrafts.get(makeDraftKey(cwd, ticketIdOrKey))
  if (perTicket !== undefined) return perTicket
  const wsKey = makeWorkspaceKey(cwd)
  const lastTicket = lastDraftTicketByWorkspace.get(wsKey)
  if (storeFallback && (!lastTicket || lastTicket === ticketIdOrKey.trim())) {
    return storeFallback
  }
  return ''
}

/** 写入或清理指定工单的未发送评论草稿，并登记当前工作区最后编辑的工单键。 */
export function writeTicketCommentDraft(cwd: string, ticketIdOrKey: string, value: string): void {
  if (!cwd || !ticketIdOrKey) return
  const wsKey = makeWorkspaceKey(cwd)
  const key = makeDraftKey(cwd, ticketIdOrKey)
  if (!value) {
    perTicketCommentDrafts.delete(key)
    if (lastDraftTicketByWorkspace.get(wsKey) === ticketIdOrKey.trim()) {
      lastDraftTicketByWorkspace.delete(wsKey)
    }
  } else {
    perTicketCommentDrafts.set(key, value)
    lastDraftTicketByWorkspace.set(wsKey, ticketIdOrKey.trim())
  }
}

/** 统计当前生效的筛选条件数量，用于筛选栏重置按钮与空态引导文案。 */
export function countActiveBoardFilters(draft: WorkspaceDraftState): number {
  let count = 0
  if (draft.quickFilter !== 'all') count += 1
  if (draft.filterState !== 'open') count += 1
  count += draft.filterLabels.length
  if (draft.searchQuery.trim().length > 0) count += 1
  return count
}

/** 当存在未保存修改或未发送草稿时，在刷新或关闭窗口前触发浏览器原生提醒。 */
export function useUnsavedBeforeUnload(isDirty: boolean): void {
  React.useEffect(() => {
    if (!isDirty || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [isDirty])
}

/** 由创建向导按所选工单类型自动补齐的保留标签，避免用户手填重复或冲突项。 */
export const RESERVED_CREATE_TYPE_LABELS = new Set([
  'wayfinder:map',
  'wayfinder:research',
  'wayfinder:prototype',
  'wayfinder:grilling',
  'wayfinder:task',
  'bug',
])

/** 拆分逗号分隔的标签输入并识别会被自动跳过的保留类型标签。 */
export function parseCreateLabels(
  labelsText: string,
  kind: 'issue' | 'bug' | 'spec' | 'map',
): { readonly all: string[]; readonly ignored: string[]; readonly submitLabels: string[] } {
  const all = labelsText.split(',').map((s) => s.trim()).filter(Boolean)
  const ignored = kind === 'issue' ? [] : all.filter((s) => RESERVED_CREATE_TYPE_LABELS.has(s.toLowerCase()))
  const submitLabels = kind === 'issue' ? all : all.filter((s) => !RESERVED_CREATE_TYPE_LABELS.has(s.toLowerCase()))
  return { all, ignored, submitLabels }
}

/** 判断页面是否存在可见的模态对话框，防止任务板列表快捷键穿透弹窗误触。 */
export function hasVisibleDialog(): boolean {
  if (typeof document === 'undefined') return false
  const queryTarget = typeof document.querySelectorAll === 'function'
    ? document
    : (document.documentElement && typeof document.documentElement.querySelectorAll === 'function'
        ? document.documentElement
        : null)
  if (!queryTarget) return false
  const dialogs = queryTarget.querySelectorAll('[role="dialog"], [role="alertdialog"]')
  for (const el of Array.from(dialogs)) {
    const node = el as HTMLElement
    if (node.hidden || node.hasAttribute?.('hidden') || node.getAttribute?.('aria-hidden') === 'true') continue
    if (typeof node.closest === 'function' && node.closest('[hidden]')) continue
    if (node.style?.display === 'none' || node.style?.visibility === 'hidden') continue
    return true
  }
  return false
}
