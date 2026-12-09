/**
 * src/web/features/board/board-prompts.ts —— 基于中央 YAML 提示词真源构造工单动作清单
 */

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { RenderPromptFn } from '../../shell/i18n.js'
import type { BoardItemKind } from './board-snapshot.js'

export const TRIAGE_STATE_LABELS = [
  'needs-triage',
  'needs-info',
  'ready-for-agent',
  'ready-for-human',
  'wontfix',
] as const

export interface TicketPromptAction {
  readonly id: string
  readonly label: string
  readonly prompt: string
  readonly templateId: string
  readonly accentColor?: string
}

export interface PromptActionTarget {
  readonly key: string
  readonly effortId: string
  readonly kind: BoardItemKind
  readonly title: string
  readonly url: string
  readonly labelNamesLower: readonly string[]
  readonly childTotal: number
  readonly childClosed: number
}

/** 基于 YAML 生成的 ESM renderPrompt 构造工单主动作与常用次级动作。 */
export function buildTicketPromptActions(
  item: PromptActionTarget,
  locale: LocaleCode,
  renderPrompt: RenderPromptFn,
): TicketPromptAction[] {
  const itemRef = item.url.trim() || `#${item.key}${item.effortId ? ` (${item.effortId})` : ''}`
  const has = (lbl: string): boolean => item.labelNamesLower.includes(lbl)
  const labelText = (zh: string, en: string): string => (locale === 'zh' ? zh : en)

  if (item.kind === 'spec') {
    if (item.childTotal === 0) {
      return [{
        id: 'spec-split',
        label: labelText('拆票', 'Split'),
        templateId: 'specSplit',
        prompt: renderPrompt('specSplit', { url: itemRef }),
        accentColor: 'var(--ms-spec-blue)',
      }]
    }
    if (item.childClosed >= item.childTotal) {
      return [{
        id: 'spec-complete',
        label: labelText('核对完成', 'Verify & Complete'),
        templateId: 'specComplete',
        prompt: renderPrompt('specComplete', {
          url: itemRef,
          closed: item.childClosed,
          total: item.childTotal,
        }),
        accentColor: 'var(--ms-spec-blue)',
      }]
    }
    return [{
      id: 'spec-execute',
      label: labelText('推进规格', 'Execute Spec'),
      templateId: 'specExecute',
      prompt: renderPrompt('specExecute', { url: itemRef }),
      accentColor: 'var(--ms-spec-blue)',
    }]
  }

  if (item.kind === 'map') {
    if (item.childTotal > 0 && item.childClosed >= item.childTotal) {
      return [{
        id: 'map-complete',
        label: labelText('核对收尾', 'Complete Map'),
        templateId: 'complete',
        prompt: renderPrompt('complete', {
          url: itemRef,
          closed: item.childClosed,
          total: item.childTotal,
        }),
        accentColor: 'var(--ms-map-purple)',
      }]
    }
    const base = renderPrompt('mapExecute')
    return [{
      id: 'map-execute',
      label: labelText('推进地图', 'Advance Map'),
      templateId: 'mapExecute',
      prompt: `/wayfinder ${itemRef}\n\n${base}`,
      accentColor: 'var(--ms-map-purple)',
    }]
  }

  let primary: TicketPromptAction
  if (has('needs-triage') || item.labelNamesLower.length === 0) {
    primary = {
      id: 'diagnose',
      label: labelText('分诊讨论', 'Diagnose'),
      templateId: 'tpl.diagnose',
      prompt: renderPrompt('tpl.diagnose', { url: itemRef }),
      accentColor: 'var(--ms-warning)',
    }
  } else if (has('ready-for-human')) {
    primary = {
      id: 'takeover',
      label: labelText('接手确认', 'Take over'),
      templateId: 'tpl.takeover',
      prompt: renderPrompt('tpl.takeover', { url: itemRef }),
      accentColor: 'var(--ms-map-purple)',
    }
  } else if (has('needs-info')) {
    primary = {
      id: 'supplement',
      label: labelText('补充信息', 'Supplement'),
      templateId: 'tpl.supplement',
      prompt: renderPrompt('tpl.supplement', { url: itemRef }),
      accentColor: 'var(--ms-warning)',
    }
  } else if (has('bug')) {
    primary = {
      id: 'fix',
      label: labelText('故障排查', 'Fix Bug'),
      templateId: 'tpl.fix',
      prompt: renderPrompt('tpl.fix', { url: itemRef }),
      accentColor: 'var(--ms-danger)',
    }
  } else if (has('wayfinder:grilling')) {
    primary = {
      id: 'discuss',
      label: labelText('分诊讨论', 'Discuss'),
      templateId: 'tpl.discuss',
      prompt: renderPrompt('tpl.discuss', { url: itemRef }),
    }
  } else if (has('wayfinder:research')) {
    primary = {
      id: 'research',
      label: labelText('调研推进', 'Research'),
      templateId: 'tpl.research',
      prompt: renderPrompt('tpl.research', { url: itemRef }),
    }
  } else if (has('wayfinder:prototype')) {
    primary = {
      id: 'prototype',
      label: labelText('原型验证', 'Prototype'),
      templateId: 'tpl.prototype',
      prompt: renderPrompt('tpl.prototype', { url: itemRef }),
    }
  } else if (has('ready-for-agent')) {
    primary = {
      id: 'implement',
      label: labelText('推进工单', 'Implement'),
      templateId: 'tpl.implement',
      prompt: renderPrompt('tpl.implement', { url: itemRef }),
      accentColor: 'var(--ms-success)',
    }
  } else {
    primary = {
      id: 'execute',
      label: labelText('推进工单', 'Advance'),
      templateId: 'tpl.execute',
      prompt: renderPrompt('tpl.execute', { url: itemRef }),
    }
  }

  const secondary: TicketPromptAction[] = []
  if (primary.id !== 'implement' && primary.id !== 'execute') {
    secondary.push({
      id: 'implement',
      label: labelText('推进工单', 'Advance'),
      templateId: 'tpl.implement',
      prompt: renderPrompt('tpl.implement', { url: itemRef }),
    })
  }
  if (primary.id !== 'fix') {
    secondary.push({
      id: 'fix',
      label: labelText('故障排查', 'Troubleshoot'),
      templateId: 'tpl.fix',
      prompt: renderPrompt('tpl.fix', { url: itemRef }),
    })
  }
  if (primary.id !== 'diagnose' && primary.id !== 'discuss') {
    secondary.push({
      id: 'diagnose',
      label: labelText('分诊讨论', 'Triage'),
      templateId: 'tpl.diagnose',
      prompt: renderPrompt('tpl.diagnose', { url: itemRef }),
    })
  }

  return [primary, ...secondary]
}
