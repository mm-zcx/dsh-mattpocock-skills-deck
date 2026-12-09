/**
 * src/server/ports/timer-port.ts —— 基于 Node 24 原生定时器的时间端口实现
 *
 * 为什么所有定时句柄都调用 `unref()`：
 *   Sidecar 优雅退出与单测收尾时，后台轮询或退避等待的定时器绝不应该阻止 Node 事件循环退出。
 */

import type { TimerPort } from './types.js'

/** 创建基于 Node 24 的原生定时器端口实例。 */
export function createTimerPort(): TimerPort {
  return {
    setTimeout(fn: () => void, ms: number): () => void {
      const wait = typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, ms) : 0
      const id = setTimeout(() => {
        try {
          fn()
        } catch {}
      }, wait)
      id.unref?.()
      return () => {
        clearTimeout(id)
      }
    },

    setInterval(fn: () => void, ms: number): () => void {
      const wait = typeof ms === 'number' && Number.isFinite(ms) ? Math.max(10, ms) : 1000
      const id = setInterval(() => {
        try {
          fn()
        } catch {}
      }, wait)
      id.unref?.()
      return () => {
        clearInterval(id)
      }
    },

    delay(ms: number): Promise<void> {
      const wait = typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, ms) : 0
      return new Promise<void>((resolve) => {
        const id = setTimeout(resolve, wait)
        id.unref?.()
      })
    },

    now(): number {
      return Date.now()
    },
  }
}
