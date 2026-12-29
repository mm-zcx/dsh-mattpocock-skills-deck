/**
 * src/web/features/skills/useSkillsNavMemory.ts —— 双语技能 3 层详情栈的滚动位置与返回焦点记忆 Hook
 *
 * 设计约定：
 *   1. 将滚动位置与返回焦点追踪从主控制器拆出，保持各文件职责单一且不超过 350 有效行；
 *   2. 同时保存语义选择器与触发元素引用，避免列表卸载重挂载或 Markdown 重渲染后丢失焦点；
 *   3. 退回某层或回到列表时按一次性票据消费恢复，避免后续无关重渲染重复抢焦点或跳滚动条。
 */

import * as React from 'react'

import {
  findScrollableAncestor,
  pruneLayerRecordMap,
  type SkillDetailLayer,
  type SkillOpenOrigin,
  type SkillPendingRestore,
} from './skills-model.js'

interface ReturnFocusEntry {
  readonly focusSelector: string
  readonly fallbackElement: HTMLElement | null
}

export interface SkillsNavMemory {
  readonly recordLayerScroll: (layerId: number, scrollTop: number) => void
  readonly captureListExit: (skillName: string, origin?: SkillOpenOrigin) => void
  readonly captureLayerExit: (fromLayerId: number, targetSkillName: string, origin?: SkillOpenOrigin) => void
  readonly scheduleReturnToLayer: (layerId: number) => void
  readonly scheduleReturnToList: () => void
  readonly consumeRestoreForLayer: (layerId: number) => SkillPendingRestore | null
  readonly consumeRestoreForList: () => SkillPendingRestore | null
  readonly prune: (nextStack: ReadonlyArray<SkillDetailLayer>) => void
  readonly resetAll: () => void
}

function resolveListReturnSelector(skillName: string, from?: SkillOpenOrigin['from']): string {
  if (from === 'rec') return '[data-testid="skill-rec-ask-matt"]'
  return `[data-testid="skill-detail-btn-${skillName}"]`
}

function resolveLayerReturnSelector(targetSkillName: string, from?: SkillOpenOrigin['from']): string {
  if (from === 'rec') return '[data-testid="skill-rec-ask-matt"]'
  return `[data-skill-ref="${targetSkillName}"]`
}

export function useSkillsNavMemory(listRootRef: React.RefObject<HTMLElement | null>): SkillsNavMemory {
  const scrollByLayerIdRef = React.useRef<Map<number, number>>(new Map())
  const returnFocusByLayerIdRef = React.useRef<Map<number, ReturnFocusEntry>>(new Map())
  const listScrollTopRef = React.useRef<number>(0)
  const listScrollTargetRef = React.useRef<HTMLElement | null>(null)
  const listReturnSelectorRef = React.useRef<string | null>(null)
  const pendingRestoreRef = React.useRef<SkillPendingRestore | null>(null)

  const recordLayerScroll = React.useCallback((layerId: number, scrollTop: number): void => {
    scrollByLayerIdRef.current.set(layerId, Math.max(0, scrollTop))
  }, [])

  const captureListExit = React.useCallback((skillName: string, origin?: SkillOpenOrigin): void => {
    const anchor = listRootRef.current ?? origin?.element ?? null
    const scroller = findScrollableAncestor(anchor)
    listScrollTargetRef.current = scroller
    if (typeof origin?.scrollTop === 'number') {
      listScrollTopRef.current = Math.max(0, origin.scrollTop)
    } else if (scroller) {
      listScrollTopRef.current = Math.max(0, scroller.scrollTop)
    } else {
      listScrollTopRef.current = 0
    }
    listReturnSelectorRef.current = resolveListReturnSelector(skillName, origin?.from)
    pendingRestoreRef.current = null
  }, [listRootRef])

  const captureLayerExit = React.useCallback(
    (fromLayerId: number, targetSkillName: string, origin?: SkillOpenOrigin): void => {
      if (typeof origin?.scrollTop === 'number') {
        scrollByLayerIdRef.current.set(fromLayerId, Math.max(0, origin.scrollTop))
      }
      returnFocusByLayerIdRef.current.set(fromLayerId, {
        focusSelector: resolveLayerReturnSelector(targetSkillName, origin?.from),
        fallbackElement: origin?.element ?? null,
      })
      pendingRestoreRef.current = null
    },
    [],
  )

  const scheduleReturnToLayer = React.useCallback((layerId: number): void => {
    const savedScroll = scrollByLayerIdRef.current.get(layerId) ?? 0
    const returnEntry = returnFocusByLayerIdRef.current.get(layerId)
    returnFocusByLayerIdRef.current.delete(layerId)
    pendingRestoreRef.current = {
      mode: 'layer',
      layerId,
      scrollTop: savedScroll,
      focusSelector: returnEntry?.focusSelector ?? null,
      fallbackElement: returnEntry?.fallbackElement ?? null,
    }
  }, [])

  const scheduleReturnToList = React.useCallback((): void => {
    pendingRestoreRef.current = {
      mode: 'list',
      scrollTop: listScrollTopRef.current,
      focusSelector: listReturnSelectorRef.current,
      fallbackElement: listScrollTargetRef.current,
    }
  }, [])

  const consumeRestoreForLayer = React.useCallback((layerId: number): SkillPendingRestore | null => {
    const pending = pendingRestoreRef.current
    if (!pending || pending.mode !== 'layer' || pending.layerId !== layerId) return null
    pendingRestoreRef.current = null
    return pending
  }, [])

  const consumeRestoreForList = React.useCallback((): SkillPendingRestore | null => {
    const pending = pendingRestoreRef.current
    if (!pending || pending.mode !== 'list') return null
    pendingRestoreRef.current = null
    return pending
  }, [])

  const prune = React.useCallback((nextStack: ReadonlyArray<SkillDetailLayer>): void => {
    pruneLayerRecordMap(scrollByLayerIdRef.current, nextStack)
    pruneLayerRecordMap(returnFocusByLayerIdRef.current, nextStack)
  }, [])

  const resetAll = React.useCallback((): void => {
    scrollByLayerIdRef.current.clear()
    returnFocusByLayerIdRef.current.clear()
    listScrollTopRef.current = 0
    listScrollTargetRef.current = null
    listReturnSelectorRef.current = null
    pendingRestoreRef.current = null
  }, [])

  return React.useMemo(
    () => ({
      recordLayerScroll,
      captureListExit,
      captureLayerExit,
      scheduleReturnToLayer,
      scheduleReturnToList,
      consumeRestoreForLayer,
      consumeRestoreForList,
      prune,
      resetAll,
    }),
    [
      captureLayerExit,
      captureListExit,
      consumeRestoreForLayer,
      consumeRestoreForList,
      prune,
      recordLayerScroll,
      resetAll,
      scheduleReturnToLayer,
      scheduleReturnToList,
    ],
  )
}
