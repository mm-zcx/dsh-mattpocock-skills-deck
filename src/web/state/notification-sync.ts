/**
 * src/web/state/notification-sync.ts —— 通知列表拉取与已读确认辅助
 *
 * 全部请求显式携带 `skipReconnectProbe: true`，确保历史通知查询失败时绝不误把
 * 主面板连接状态标为重连或降级。
 */

import { isStaleOrAbortedResult, type WebApiClient } from '../api/client.js'
import type { WebClientStore } from './store.js'

export interface NotificationSyncDeps {
  readonly api: WebApiClient
  readonly store: WebClientStore
  readonly isStopped: () => boolean
}

export async function refreshNotificationsForActiveWorkspace(
  deps: NotificationSyncDeps,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const activeCwd = deps.store.getState().view.activeCwd
  if (!activeCwd || deps.isStopped()) return { ok: false }
  const epoch = deps.api.getSwitchEpoch()
  const res = await deps.api.call(
    '/api/v1/notifications.list',
    { cwd: activeCwd, limit: 50 },
    {
      epoch,
      workspaceScoped: true,
      domain: 'notifications-list',
      abortPreviousInDomain: true,
      skipReconnectProbe: true,
    },
  )
  if (deps.isStopped() || epoch !== deps.api.getSwitchEpoch() || isStaleOrAbortedResult(res)) {
    return { ok: false }
  }
  if (!res.ok) return { ok: false, error: res.error.message }
  deps.store.applyNotifications(activeCwd, res.data)
  return { ok: true }
}

export async function ackNotificationsForActiveWorkspace(
  deps: NotificationSyncDeps,
  req: { readonly ids?: string[]; readonly all?: boolean },
): Promise<boolean> {
  const activeCwd = deps.store.getState().view.activeCwd
  if (!activeCwd || deps.isStopped()) return false
  const epoch = deps.api.getSwitchEpoch()
  const res = await deps.api.call(
    '/api/v1/notifications.ack',
    { cwd: activeCwd, ...(req.all ? { all: true } : { ids: req.ids ?? [] }) },
    { epoch, workspaceScoped: true, domain: 'notifications-ack', skipReconnectProbe: true },
  )
  if (!res.ok || deps.isStopped() || epoch !== deps.api.getSwitchEpoch()) return false
  await refreshNotificationsForActiveWorkspace(deps)
  return true
}
