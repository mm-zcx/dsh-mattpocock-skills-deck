/**
 * src/web/state/snapshot-merge.ts —— 工作区路径键归一、增量快照合入与计数摘要纯计算
 */

import { keyOf } from '../../shared/workspaceKey.js'

export interface WorkspaceChecksSummary {
  readonly items: Array<Record<string, unknown>>
  readonly passed: number
  readonly total: number
}

export interface WorkspaceStatusCounts {
  readonly ready: number
  readonly bugs: number
  readonly diagnostics: number
  readonly openTotal: number
  readonly closedTotal: number
  readonly checksPassed: number
  readonly checksTotal: number
}

export function canonicalizeWorkspaceCwd(cwd: string): string {
  const trimmed = String(cwd || '').trim()
  if (!trimmed) return ''
  return keyOf(trimmed) || trimmed
}

function itemIdentityKey(item: unknown): string {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return ''
  const rec = item as Record<string, unknown>
  const effort = String(rec.effortId ?? rec.effort ?? '')
  const key = rec.key ?? rec.number ?? rec.id
  if (key === undefined || key === null) return ''
  return `${effort}:${String(key).trim()}`
}

function mergeIssuesArray(
  prevList: unknown[],
  changedRows: unknown[],
  missingKeys: Set<string>,
): unknown[] {
  const byId = new Map<string, Record<string, unknown>>()
  const order: string[] = []

  for (const row of prevList) {
    const id = itemIdentityKey(row)
    if (!id || missingKeys.has(id)) continue
    if (!byId.has(id)) order.push(id)
    byId.set(id, row as Record<string, unknown>)
  }

  for (const row of changedRows) {
    const id = itemIdentityKey(row)
    if (!id) continue
    if (!byId.has(id)) order.push(id)
    const prev = byId.get(id)
    byId.set(id, prev ? { ...prev, ...(row as Record<string, unknown>) } : (row as Record<string, unknown>))
  }

  return order.map((id) => byId.get(id)!).filter(Boolean)
}

export function mergeIncrementalSnapshot(
  prevSnapshot: Record<string, unknown>,
  delta: Record<string, unknown>,
): Record<string, unknown> {
  const changedRows = Array.isArray(delta.changed) ? delta.changed : []
  const missingRaw = Array.isArray(delta.missing) ? delta.missing : []
  const missingKeys = new Set<string>()

  for (const item of missingRaw) {
    if (typeof item === 'string' && item.trim()) {
      missingKeys.add(`:${item.trim()}`)
      missingKeys.add(item.trim())
    } else {
      const id = itemIdentityKey(item)
      if (id) missingKeys.add(id)
    }
  }

  const prevIssues = Array.isArray(prevSnapshot.issues) ? prevSnapshot.issues : []
  const nextIssues = mergeIssuesArray(prevIssues, changedRows, missingKeys)

  const changedMap = new Map<string, Record<string, unknown>>()
  for (const row of changedRows) {
    const id = itemIdentityKey(row)
    if (id) changedMap.set(id, row as Record<string, unknown>)
  }

  const prevMaps = Array.isArray(prevSnapshot.maps) ? prevSnapshot.maps : []
  const nextMaps = prevMaps.map((m) => {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return m
    const mapRec = m as Record<string, unknown>
    const mapTickets = Array.isArray(mapRec.tickets) ? mapRec.tickets : null
    if (!mapTickets) return mapRec
    const updatedTickets = mapTickets
      .filter((t) => {
        const id = itemIdentityKey(t)
        return id ? !missingKeys.has(id) : true
      })
      .map((t) => {
        const id = itemIdentityKey(t)
        const patch = id ? changedMap.get(id) : undefined
        return patch ? { ...(t as Record<string, unknown>), ...patch } : t
      })
    return { ...mapRec, tickets: updatedTickets }
  })

  const prevDeck = prevSnapshot.deck && typeof prevSnapshot.deck === 'object' && !Array.isArray(prevSnapshot.deck)
    ? (prevSnapshot.deck as Record<string, unknown>)
    : {}
  const countsPatch = delta.counts && typeof delta.counts === 'object' && !Array.isArray(delta.counts)
    ? (delta.counts as Record<string, unknown>)
    : null

  return {
    ...prevSnapshot,
    issues: nextIssues,
    maps: nextMaps,
    ...(countsPatch ? { deck: { ...prevDeck, ...countsPatch } } : {}),
    ...(typeof delta.version === 'number' ? { version: delta.version } : {}),
  }
}

function collectLabelsLower(issue: Record<string, unknown>): Set<string> {
  const out = new Set<string>()
  const raw = issue.labels
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : [])

  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      out.add(item.trim().toLowerCase())
    } else if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
      const name = String((item as { name: string }).name).trim().toLowerCase()
      if (name) out.add(name)
    }
  }
  return out
}

export function summarizeWorkspaceCounts(
  bucket: { readonly snapshot: Record<string, unknown> | null; readonly checks: WorkspaceChecksSummary | null } | null | undefined,
): WorkspaceStatusCounts {
  const checksPassed = bucket?.checks?.passed ?? 0
  const checksTotal = bucket?.checks?.total ?? 0
  const snapshot = bucket?.snapshot
  if (!snapshot) {
    return { ready: 0, bugs: 0, diagnostics: 0, openTotal: 0, closedTotal: 0, checksPassed, checksTotal }
  }

  const seen = new Set<string>()
  const rows: Record<string, unknown>[] = []
  const pushRow = (row: unknown): void => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return
    const rec = row as Record<string, unknown>
    const key = `${String(rec.effortId ?? '')}:${String(rec.key ?? rec.number ?? rows.length)}`
    if (seen.has(key)) return
    seen.add(key)
    rows.push(rec)
  }

  if (Array.isArray(snapshot.issues)) {
    for (const item of snapshot.issues) pushRow(item)
  }
  if (Array.isArray(snapshot.maps)) {
    for (const m of snapshot.maps) {
      if (m && typeof m === 'object' && Array.isArray((m as { tickets?: unknown[] }).tickets)) {
        for (const t of (m as { tickets: unknown[] }).tickets) pushRow(t)
      }
    }
  }

  let ready = 0
  let bugs = 0
  let diagnostics = 0
  let openTotal = 0
  let closedTotal = 0

  for (const row of rows) {
    const state = String(row.state ?? row.status ?? 'OPEN').toUpperCase()
    if (state === 'CLOSED') {
      closedTotal += 1
      continue
    }
    openTotal += 1
    const labels = collectLabelsLower(row)
    const isBug = labels.has('bug')
    const isDiag = labels.has('needs-triage') || labels.has('needs-info')
    if (isBug) bugs += 1
    if (isDiag) diagnostics += 1
    if (
      labels.has('ready-for-agent')
      || (!isBug && !isDiag && !labels.has('ready-for-human') && !labels.has('wontfix'))
    ) {
      ready += 1
    }
  }

  return { ready, bugs, diagnostics, openTotal, closedTotal, checksPassed, checksTotal }
}
