/**
 * src/web/inline/suggest-bubble/suggest-bubble-helpers.ts —— 对话内联建议气泡纯辅助函数
 *
 * 将推荐分归一化、语义色阶判定与胶囊键盘导航索引计算拆成无 DOM 依赖的纯函数，
 * 便于主视图保持简洁并让单元测试直接验证越界钳制与 Home/End 跳转行为。
 */

export type SuggestPriorityTone = 'high' | 'mid' | 'low'

/** 将推荐分钳制在 [0, 10] 区间；非有限值中正无穷映射为 10，其余异常值按 0 兜底。 */
export function clampPriorityScore(priority: number): number {
  if (!Number.isFinite(priority)) {
    return priority === Number.POSITIVE_INFINITY ? 10 : 0
  }
  return Math.min(10, Math.max(0, priority))
}

/** 将推荐分从 [0, 10] 归一化为百分比 [0, 100]（保留 1 位小数），供优先级进度条宽度使用。 */
export function clampPriorityPercent(priority: number): number {
  const clamped = clampPriorityScore(priority)
  return Math.round(clamped * 100) / 10
}

/** 根据归一化后的推荐分返回语义等级：高优先级使用成功色，中优先级使用主强调色，低优先级使用次要灰。 */
export function resolvePriorityTone(priority: number): SuggestPriorityTone {
  const clamped = clampPriorityScore(priority)
  if (clamped >= 8) return 'high'
  if (clamped >= 5) return 'mid'
  return 'low'
}

/**
 * 计算建议胶囊在方向键与 Home/End 下的目标索引。
 * 约定：仅在至少 2 条建议且当前索引合法时响应，未知按键返回 null 以免拦截浏览器默认行为。
 */
export function resolveSuggestNextIndex(key: string, currentIdx: number, count: number): number | null {
  if (count <= 1 || currentIdx < 0 || currentIdx >= count) return null
  if (key === 'ArrowRight' || key === 'ArrowDown') return (currentIdx + 1) % count
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (currentIdx - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

/**
 * 判断建议提示词是否仍包含待用户补全的空位（中文方括号、填写提示、连续下划线 ____ 或结尾冒号）。
 * 用于决定默认主动作是「附为上下文（补全后发送）」还是「直接发送」。
 */
export function needsPromptFill(prompt: string): boolean {
  return /【[^】]*】|\[在此填写|_{2,}|：\s*$|:\s*$/.test(prompt.trim())
}

/**
 * 安全复制文本到剪贴板：优先 Clipboard API，失败时回落临时 textarea + execCommand('copy')。
 * 仅在真实复制成功时返回 true，绝不伪造成功状态。
 */
export async function copyPromptSafely(text: string): Promise<boolean> {
  const clean = text.trim()
  if (!clean) return false
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(clean)
      return true
    }
  } catch {
    // 沙箱内 Clipboard API 可能被拦截，继续尝试 execCommand 回落。
  }
  if (typeof document === 'undefined' || !document.body) return false
  let el: HTMLTextAreaElement | null = null
  try {
    el = document.createElement('textarea')
    el.value = clean
    el.setAttribute('readonly', 'true')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    return typeof document.execCommand === 'function' ? document.execCommand('copy') === true : false
  } catch {
    return false
  } finally {
    try {
      if (el && el.parentNode) el.parentNode.removeChild(el)
    } catch {}
  }
}
