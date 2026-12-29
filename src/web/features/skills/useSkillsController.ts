/**
 * src/web/features/skills/useSkillsController.ts —— 双语技能目录、3 层阅读栈与一键送达编排 Hook
 *
 * 约定与防线：
 *   1. 全量技能清单与重要程度来自 `skills-model.ts`（单一真源 `src/shared/matt-skills.ts`），
 *      再异步叠加 `/api/v1/skills.list` 返回的本机/工作区安装状态与路径；
 *   2. 点击详情调用 `POST /api/v1/skills.readDoc`（`lang: 'both'`），使用请求代次 + `activeCwd` + `layerId`
 *      三重防护杜绝切仓、快点或退栈导致的错位回填；
 *   3. 详情阅读栈上限 3 层，支持面包屑直跳、滚动与焦点恢复、双语零请求切换、统一 `aria-live` 复制与直发反馈。
 */

import * as React from 'react'

import { SKILL_DETAIL_COPIED_FLASH_MS } from '../../../shared/time-config/src/values.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import {
  copyTextSafely,
  createSkillDetailLayer,
  isPromptDeliverySucceeded,
  isStaleOrAborted,
  mergeSkillCatalog,
  popSkillLayer,
  popToSkillLayer,
  pushSkillLayer,
  resolveActiveCopyPath,
  SKILL_STACK_MAX,
  updateSkillLayerById,
  type SkillCatalogItem,
  type SkillDetailLayer,
  type SkillDocPayload,
  type SkillOpenOrigin,
  type SkillPendingRestore,
  type SkillTriggerFeedback,
} from './skills-model.js'
import { useSkillsNavMemory } from './useSkillsNavMemory.js'

export interface SkillsController {
  readonly catalog: ReadonlyArray<SkillCatalogItem>
  readonly listLoading: boolean
  readonly listError: string | null
  readonly stack: ReadonlyArray<SkillDetailLayer>
  readonly activeLayer: SkillDetailLayer | null
  readonly liveMessage: string
  readonly triggerFeedback: SkillTriggerFeedback | null
  readonly triggeringSkillName: string | null
  readonly listRootRef: React.RefObject<HTMLDivElement | null>
  readonly reloadList: () => Promise<void>
  readonly openSkill: (skillName: string, origin?: SkillOpenOrigin) => void
  readonly closeTopLayer: () => void
  readonly jumpToLayer: (layerId: number) => void
  readonly closeAllLayers: () => void
  readonly retryActiveLayer: () => void
  readonly toggleBodyLang: () => void
  readonly copyActivePath: () => Promise<void>
  readonly triggerSkill: (skillName: string) => Promise<void>
  readonly announceLive: (message: string) => void
  readonly recordLayerScroll: (layerId: number, scrollTop: number) => void
  readonly consumeRestoreForLayer: (layerId: number) => SkillPendingRestore | null
  readonly consumeRestoreForList: () => SkillPendingRestore | null
}

export function useSkillsController({
  api,
  locale,
  tr,
  activeCwd,
  flashToast,
  deliverPrompt,
}: Pick<FeatureTabProps, 'api' | 'locale' | 'tr' | 'activeCwd' | 'flashToast' | 'deliverPrompt'>): SkillsController {
  const [catalog, setCatalog] = React.useState<SkillCatalogItem[]>(() => mergeSkillCatalog(null))
  const [listLoading, setListLoading] = React.useState<boolean>(false)
  const [listError, setListError] = React.useState<string | null>(null)
  const [stack, setStack] = React.useState<SkillDetailLayer[]>([])
  const [liveMessage, setLiveMessage] = React.useState<string>('')
  const [triggerFeedback, setTriggerFeedback] = React.useState<SkillTriggerFeedback | null>(null)
  const [triggeringSkillName, setTriggeringSkillName] = React.useState<string | null>(null)

  const listRootRef = React.useRef<HTMLDivElement | null>(null)
  const navMemory = useSkillsNavMemory(listRootRef)
  const mountedRef = React.useRef<boolean>(true)
  const triggeringSkillRef = React.useRef<boolean>(false)
  const activeCwdRef = React.useRef<string>(activeCwd)
  activeCwdRef.current = activeCwd
  const stackRef = React.useRef<SkillDetailLayer[]>(stack)
  stackRef.current = stack

  const listSeqRef = React.useRef<number>(0)
  const docSeqRef = React.useRef<number>(0)
  const layerSeqRef = React.useRef<number>(0)
  const feedbackSeqRef = React.useRef<number>(0)
  const docCacheRef = React.useRef<Map<string, SkillDocPayload>>(new Map())
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const triggerTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevCwdRef = React.useRef<string>(activeCwd)

  const clearCopyTimer = React.useCallback((): void => {
    if (copyTimerRef.current !== null) {
      globalThis.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
  }, [])

  const clearTriggerTimer = React.useCallback((): void => {
    if (triggerTimerRef.current !== null) {
      globalThis.clearTimeout(triggerTimerRef.current)
      triggerTimerRef.current = null
    }
  }, [])

  const announceLive = React.useCallback((message: string): void => {
    if (!mountedRef.current) return
    setLiveMessage(message)
  }, [])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearCopyTimer()
      clearTriggerTimer()
      api.abortDomain('skills-list')
      api.abortDomain('skills-read-doc')
    }
  }, [api, clearCopyTimer, clearTriggerTimer])

  const reloadList = React.useCallback(async (): Promise<void> => {
    const reqCwd = activeCwdRef.current
    const seq = ++listSeqRef.current
    const epoch = api.getSwitchEpoch()
    setListLoading(true)
    setListError(null)
    const res = await api.call(
      '/api/v1/skills.list',
      { ...(reqCwd ? { cwd: reqCwd } : {}), lang: locale },
      { epoch, workspaceScoped: Boolean(reqCwd), domain: 'skills-list', abortPreviousInDomain: true },
    )
    if (!mountedRef.current || reqCwd !== activeCwdRef.current || seq !== listSeqRef.current) return
    setListLoading(false)
    if (isStaleOrAborted(res)) return
    if (!res.ok) {
      setListError(res.error.message)
      return
    }
    setCatalog(mergeSkillCatalog(res.data.skills))
  }, [api, locale])

  const resetNavMemory = navMemory.resetAll
  React.useEffect(() => {
    if (prevCwdRef.current !== activeCwd) {
      prevCwdRef.current = activeCwd
      docSeqRef.current += 1
      api.abortDomain('skills-read-doc')
      clearCopyTimer()
      clearTriggerTimer()
      resetNavMemory()
      triggeringSkillRef.current = false
      setTriggeringSkillName(null)
      setTriggerFeedback(null)
      setStack([])
    }
    void reloadList()
  }, [activeCwd, api, clearCopyTimer, clearTriggerTimer, reloadList, resetNavMemory])

  const fetchSkillDoc = React.useCallback(
    async (layerId: number, skillName: string, reqCwd: string): Promise<void> => {
      const seq = ++docSeqRef.current
      const epoch = api.getSwitchEpoch()
      const res = await api.call(
        '/api/v1/skills.readDoc',
        { skillName, ...(reqCwd ? { cwd: reqCwd } : {}), lang: 'both' },
        { epoch, workspaceScoped: Boolean(reqCwd), domain: 'skills-read-doc', abortPreviousInDomain: true },
      )
      if (!mountedRef.current || reqCwd !== activeCwdRef.current || seq !== docSeqRef.current) return
      if (isStaleOrAborted(res)) return
      if (!res.ok) {
        setStack((prev) =>
          updateSkillLayerById(prev, layerId, (cur) => ({ ...cur, phase: 'error', errorMessage: res.error.message })),
        )
        return
      }
      const en = typeof res.data.en === 'string' && res.data.en.trim() ? res.data.en : null
      const zh = typeof res.data.zh === 'string' && res.data.zh.trim() ? res.data.zh : null
      const docPath = typeof res.data.path === 'string' && res.data.path.trim() ? res.data.path.trim() : null
      const pathZh = typeof res.data.pathZh === 'string' && res.data.pathZh.trim() ? res.data.pathZh.trim() : null
      if (!en && !zh) {
        setStack((prev) =>
          updateSkillLayerById(prev, layerId, (cur) => ({ ...cur, phase: 'error', errorMessage: tr('sd.fail') })),
        )
        return
      }
      docCacheRef.current.set(`${reqCwd}::${skillName}`, { skillName, en, zh, path: docPath, pathZh })
      setStack((prev) =>
        updateSkillLayerById(prev, layerId, (cur) => ({
          ...cur,
          phase: 'ready',
          bodyLang: en ? 'en' : 'zh',
          en,
          zh,
          path: docPath,
          pathZh,
          errorMessage: null,
        })),
      )
    },
    [api, tr],
  )

  const openSkill = React.useCallback(
    (skillName: string, origin?: SkillOpenOrigin): void => {
      const cleanName = String(skillName || '').trim()
      if (!cleanName) return
      const currentStack = stackRef.current
      const top = currentStack[currentStack.length - 1]
      if (top && top.skillName === cleanName && top.phase !== 'error') return

      if (top) navMemory.captureLayerExit(top.layerId, cleanName, origin)
      else navMemory.captureListExit(cleanName, origin)

      const reqCwd = activeCwdRef.current
      const layerId = ++layerSeqRef.current
      const cached = docCacheRef.current.get(`${reqCwd}::${cleanName}`)
      const nextLayer = createSkillDetailLayer(layerId, cleanName, cached)

      const nextStack = pushSkillLayer(currentStack, nextLayer, SKILL_STACK_MAX)
      navMemory.prune(nextStack)
      setStack(nextStack)
      announceLive(
        locale === 'zh'
          ? `已打开 /${cleanName}，第 ${nextStack.length} 层，共 ${SKILL_STACK_MAX} 层`
          : `Opened /${cleanName}, layer ${nextStack.length} of ${SKILL_STACK_MAX}`,
      )
      if (!cached) void fetchSkillDoc(layerId, cleanName, reqCwd)
    },
    [announceLive, fetchSkillDoc, locale, navMemory],
  )

  const closeTopLayer = React.useCallback((): void => {
    const currentStack = stackRef.current
    if (currentStack.length === 0) return
    clearCopyTimer()
    docSeqRef.current += 1
    api.abortDomain('skills-read-doc')
    const nextStack = popSkillLayer(currentStack)
    if (nextStack.length > 0) {
      const target = nextStack[nextStack.length - 1]
      navMemory.scheduleReturnToLayer(target.layerId)
      announceLive(locale === 'zh' ? `已返回 /${target.skillName}` : `Returned to /${target.skillName}`)
    } else {
      navMemory.scheduleReturnToList()
      announceLive(locale === 'zh' ? '已返回技能列表' : 'Returned to skills list')
    }
    navMemory.prune(nextStack)
    setStack(nextStack)
  }, [announceLive, api, clearCopyTimer, locale, navMemory])

  const jumpToLayer = React.useCallback((layerId: number): void => {
    const currentStack = stackRef.current
    const top = currentStack[currentStack.length - 1]
    if (!top || top.layerId === layerId) return
    const nextStack = popToSkillLayer(currentStack, layerId)
    if (nextStack.length === currentStack.length) return
    clearCopyTimer()
    docSeqRef.current += 1
    api.abortDomain('skills-read-doc')
    const target = nextStack[nextStack.length - 1]
    navMemory.scheduleReturnToLayer(target.layerId)
    navMemory.prune(nextStack)
    setStack(nextStack)
    announceLive(locale === 'zh' ? `已跳转到 /${target.skillName}` : `Jumped to /${target.skillName}`)
  }, [announceLive, api, clearCopyTimer, locale, navMemory])

  const closeAllLayers = React.useCallback((): void => {
    if (stackRef.current.length === 0) return
    clearCopyTimer()
    docSeqRef.current += 1
    api.abortDomain('skills-read-doc')
    navMemory.scheduleReturnToList()
    navMemory.prune([])
    setStack([])
    announceLive(locale === 'zh' ? '已返回技能列表' : 'Returned to skills list')
  }, [announceLive, api, clearCopyTimer, locale, navMemory])

  const retryActiveLayer = React.useCallback((): void => {
    const currentStack = stackRef.current
    const top = currentStack[currentStack.length - 1]
    if (!top) return
    const reqCwd = activeCwdRef.current
    docCacheRef.current.delete(`${reqCwd}::${top.skillName}`)
    setStack((prev) =>
      updateSkillLayerById(prev, top.layerId, (cur) => ({ ...cur, phase: 'loading', errorMessage: null, copied: false })),
    )
    void fetchSkillDoc(top.layerId, top.skillName, reqCwd)
  }, [fetchSkillDoc])

  const toggleBodyLang = React.useCallback((): void => {
    const currentStack = stackRef.current
    const top = currentStack[currentStack.length - 1]
    if (!top || top.phase !== 'ready' || !top.zh || !top.en) return
    const nextLang = top.bodyLang === 'en' ? 'zh' : 'en'
    clearCopyTimer()
    setStack((prev) => updateSkillLayerById(prev, top.layerId, (cur) => ({ ...cur, bodyLang: nextLang, copied: false })))
    announceLive(locale === 'zh' ? (nextLang === 'zh' ? '已切换为中文译文' : '已切换为英文原文') : (nextLang === 'zh' ? 'Switched to Chinese' : 'Switched to English'))
  }, [announceLive, clearCopyTimer, locale])

  const copyActivePath = React.useCallback(async (): Promise<void> => {
    const currentStack = stackRef.current
    const top = currentStack[currentStack.length - 1]
    const targetPath = resolveActiveCopyPath(top ?? null)
    if (!top || !targetPath) return
    const outcome = await copyTextSafely(targetPath)
    if (!mountedRef.current) return
    clearCopyTimer()
    if (outcome.copied) {
      setStack((prev) => updateSkillLayerById(prev, top.layerId, (cur) => ({ ...cur, copied: true })))
      copyTimerRef.current = globalThis.setTimeout(() => {
        copyTimerRef.current = null
        if (!mountedRef.current) return
        setStack((prev) => updateSkillLayerById(prev, top.layerId, (cur) => ({ ...cur, copied: false })))
      }, SKILL_DETAIL_COPIED_FLASH_MS)
    } else {
      setStack((prev) => updateSkillLayerById(prev, top.layerId, (cur) => ({ ...cur, copied: false })))
    }
    const message = outcome.copied
      ? (locale === 'zh' ? `已复制 /${top.skillName} 的路径` : `Copied path for /${top.skillName}`)
      : (locale === 'zh' ? `路径：${targetPath}` : `Path: ${targetPath}`)
    announceLive(message)
    flashToast(outcome.copied ? tr('sd.copied') : message)
  }, [announceLive, clearCopyTimer, flashToast, locale, tr])

  const triggerSkill = React.useCallback(async (skillName: string): Promise<void> => {
    const cleanName = String(skillName || '').trim()
    if (!cleanName || triggeringSkillRef.current) return
    triggeringSkillRef.current = true
    setTriggeringSkillName(cleanName)
    const cmd = `/${cleanName}`
    let ok = false
    try {
      ok = isPromptDeliverySucceeded(await deliverPrompt(cmd, { label: cmd }))
    } catch {
      ok = false
    } finally {
      triggeringSkillRef.current = false
      if (mountedRef.current) setTriggeringSkillName(null)
    }
    if (!mountedRef.current) return
    clearTriggerTimer()
    const nonce = ++feedbackSeqRef.current
    setTriggerFeedback({ skillName: cleanName, status: ok ? 'done' : 'error', nonce })
    triggerTimerRef.current = globalThis.setTimeout(() => {
      triggerTimerRef.current = null
      if (!mountedRef.current) return
      setTriggerFeedback((cur) => (cur && cur.nonce === nonce ? null : cur))
    }, SKILL_DETAIL_COPIED_FLASH_MS)
    const message = ok
      ? (locale === 'zh' ? `已发送到对话：${cmd}` : `Sent ${cmd} to chat`)
      : (locale === 'zh' ? `发送 ${cmd} 失败，请重试` : `Failed to send ${cmd}, please retry`)
    announceLive(message)
    flashToast(message)
  }, [announceLive, clearTriggerTimer, deliverPrompt, flashToast, locale])

  const activeLayer = stack.length > 0 ? stack[stack.length - 1] : null
  return {
    catalog, listLoading, listError, stack, activeLayer,
    liveMessage, triggerFeedback, triggeringSkillName, listRootRef,
    reloadList, openSkill, closeTopLayer, jumpToLayer, closeAllLayers,
    retryActiveLayer, toggleBodyLang, copyActivePath, triggerSkill, announceLive,
    recordLayerScroll: navMemory.recordLayerScroll,
    consumeRestoreForLayer: navMemory.consumeRestoreForLayer,
    consumeRestoreForList: navMemory.consumeRestoreForList,
  }
}
