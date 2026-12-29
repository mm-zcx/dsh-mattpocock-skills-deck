/**
 * src/web/inline/status-bar/status-bar-actions.ts —— 对话内联快捷状态条纯辅助与指令配置
 *
 * 将数据结构、后端名称可读化、工具条键盘导航与快捷指令文案从主视图拆出，
 * 让主视图保持在单文件行数上限内，同时保证提示词边界与既有轻量功能完全一致。
 */

import type * as React from 'react'
import type { App } from '@modelcontextprotocol/ext-apps'
import type { SendMode } from '../shared-prefs.js'

export type PrefsNarrowResult =
  | { ok: true; prefs: Record<string, unknown> }
  | { ok: false; unreachable: boolean }

export interface DeliverPromptResult {
  message: string
}

export interface StatusBarPayload {
  ok?: boolean
  cwd?: string
  repoName?: string
  backendId?: string
  takeableCount?: number
  bugCount?: number
  triageCount?: number
  openTotal?: number
  envPassed?: number
  envTotal?: number
  updatedAt?: string
  note?: string
  prefs?: Record<string, string>
  reason?: string
}

export interface StatusPromptSet {
  takeable: string
  newReq: string
  bugs: string
  newBug: string
  triage: string
  note: string
  handoff: string
  env: string
}

/** 将内部后端标识转换为用户可读的名称，未知值原样返回以便排查。 */
export function formatBackendLabel(backendId?: string): string {
  if (!backendId) return ''
  if (backendId === 'markdown') return '本地文档'
  if (backendId === 'github') return 'GitHub'
  if (backendId === 'gitlab') return 'GitLab'
  if (backendId === 'gitea') return 'Gitea'
  return backendId
}

/** 构造工作区标识胶囊的完整悬浮提示文本，长工作区名省略后仍可查看完整名称、后端类型与路径。 */
export function buildWorkspaceBrandTitle(repoName?: string, backendId?: string, cwd?: string): string {
  const cleanName = repoName?.trim() || 'MattSkills'
  const backendLabel = formatBackendLabel(backendId)
  const cleanCwd = cwd?.trim() || ''
  return `${cleanName}${backendLabel ? `（${backendLabel}）` : ''}${cleanCwd ? `\n${cleanCwd}` : ''}`
}

/** 按工作区提示构造既有 8 项快捷指令正文，严守轻量功能边界不新增扩展动作。 */
export function buildStatusPrompts(cwdHint: string): StatusPromptSet {
  return {
    takeable: `请用 deck_issue_list 查看当前项目${cwdHint}的可接工单（open 且 ready-for-agent / 未阻塞），按优先级推荐下一张最适合立即推进的票。`,
    newReq: `/wayfinder\n请结合当前项目${cwdHint}开启一张新的需求探索地图，先向我了解需求目标与边界。`,
    bugs: `请用 deck_issue_list 查看当前项目${cwdHint}带 bug 标签的未关闭缺陷单，并结合 diagnosing-bugs 技能协助定位优先级最高的故障。`,
    newBug: `请帮我在当前项目${cwdHint}记录一张新的缺陷工单（bug + needs-triage），先问我复现现象、预期行为和影响范围，确认后用 deck_issue_create 建票。`,
    triage: `请用 deck_issue_list 查看当前项目${cwdHint}带 needs-triage 标签的待诊断工单，逐条评估状态并给出分诊建议。`,
    note: `请整理本轮对话中已经确认的领域术语、架构决策或避坑约定${cwdHint}，给出可沉淀到 GLOSSARY.md、docs/adr/ 或项目规则文档的改动建议。`,
    handoff: `请为当前对话生成一份结构化交接摘要${cwdHint}（已完成项、当前卡点、未提交改动、下一步行动与验证命令），方便在新会话中无缝接手。`,
    env: `请用 deck_context 检查当前项目${cwdHint}的追踪器后端与运行环境是否全部就绪，列出任何缺失项和修复方式。`,
  }
}

/**
 * 计算工具条在水平方向键与首尾键下的下一个可聚焦按钮索引。
 * 约定：仅在非禁用按钮间循环，若当前焦点不在工具条内则不拦截按键。
 */
export function resolveToolbarNextIndex(key: string, currentIdx: number, count: number): number | null {
  if (count <= 0 || currentIdx < 0) return null
  if (key === 'ArrowRight') return (currentIdx + 1) % count
  if (key === 'ArrowLeft') return (currentIdx - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

export function handleToolbarKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
  if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent?.isComposing) return
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
  )
  const currentIdx = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const nextIdx = resolveToolbarNextIndex(event.key, currentIdx, buttons.length)
  if (nextIdx === null) return
  event.preventDefault()
  buttons[nextIdx]?.focus()
}

/** 经窄转发口读写共享偏好，区分面板服务不可达与其他错误以便界面给出准确反馈。 */
export async function requestPrefsNarrow(
  app: App,
  action: 'get' | 'set' | 'remove',
  key?: string,
  value?: string,
): Promise<PrefsNarrowResult> {
  try {
    const res = await app.callServerTool({
      name: 'deck_status_prefs',
      arguments: action === 'get' ? { action: 'get' } : { action, key, value },
    })
    if (!res?.isError) {
      const sc = res?.structuredContent as { prefs?: Record<string, unknown>; entries?: Record<string, unknown> } | undefined
      return { ok: true, prefs: sc?.prefs || sc?.entries || {} }
    }
    const errSc = res?.structuredContent as { reason?: string } | undefined
    return { ok: false, unreachable: errSc?.reason === 'sidecar-unreachable' }
  } catch {
    return { ok: false, unreachable: false }
  }
}

/** 按当前发送方式与宿主能力把指令发送到对话或附为待编辑上下文。 */
export async function deliverPromptViaApp(opts: {
  app: App
  prompt: string
  label: string
  sendMode: SendMode
  canMessage: boolean
  canContext: boolean
}): Promise<DeliverPromptResult> {
  const { app, prompt, label, sendMode, canMessage, canContext } = opts
  if (sendMode === 'send' && canMessage) {
    try {
      await app.sendMessage({ role: 'user', content: [{ type: 'text', text: prompt }] })
      return { message: `已发送「${label}」到当前对话` }
    } catch {}
  }
  if (canContext) {
    try {
      await app.updateModelContext({
        content: [
          {
            type: 'text',
            text: prompt,
            _meta: { 'com.google.antigravity/ui': { label } },
          } as unknown as NonNullable<Parameters<App['updateModelContext']>[0]['content']>[number],
        ],
      })
      return { message: `已将「${label}」附为待编辑上下文` }
    } catch {}
  }
  if (canMessage) {
    try {
      await app.sendMessage({ role: 'user', content: [{ type: 'text', text: prompt }] })
      return { message: `已发送「${label}」到当前对话` }
    } catch {}
  }
  return { message: '当前视图不支持发送指令' }
}
