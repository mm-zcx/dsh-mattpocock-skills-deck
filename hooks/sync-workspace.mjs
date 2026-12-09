#!/usr/bin/env node
/**
 * hooks/sync-workspace.mjs —— Antigravity 生命周期钩子：同步当前活跃对话的工作区路径
 *
 * 挂接事件（hooks.json）：
 *   - SessionStart：新对话启动时写入当前对话工作区
 *   - PreInvocation（仅 invocationNum === 0）：每次用户输入开启新一轮对话前更新当前对话工作区
 *
 * 写入位置：${PLUGIN_DATA}/host-workspace.json（原子替换，供 MCP Server 实时读取）
 * 契约：无论成功或异常均向 stdout 输出合法空 JSON `{}` 并以 0 退出（fail-open，绝不阻塞对话）。
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

function readStdinSync() {
  try {
    return fs.readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

function normalizeDir(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  try {
    const resolved = path.resolve(s)
    if (fs.statSync(resolved).isDirectory()) return resolved
  } catch {}
  return ''
}

function main() {
  const raw = readStdinSync()
  if (!raw.trim()) {
    process.stdout.write('{}\n')
    return
  }

  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    process.stdout.write('{}\n')
    return
  }

  // PreInvocation 在单轮多次工具调用时会反复触发，仅在轮次起点（invocationNum === 0 或未传）执行落盘
  if (
    payload.hookEventName === 'PreInvocation' &&
    typeof payload.invocationNum === 'number' &&
    payload.invocationNum > 0
  ) {
    process.stdout.write('{}\n')
    return
  }

  const candidates = []
  if (typeof payload.cwd === 'string') candidates.push(payload.cwd)
  if (Array.isArray(payload.workspacePaths)) {
    for (const p of payload.workspacePaths) {
      if (typeof p === 'string') candidates.push(p)
    }
  }

  const validDirs = []
  const seen = new Set()
  for (const c of candidates) {
    const dir = normalizeDir(c)
    if (!dir) continue
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    validDirs.push(dir)
  }

  if (validDirs.length === 0) {
    process.stdout.write('{}\n')
    return
  }

  const dataDir = process.env.PLUGIN_DATA || path.join(os.homedir(), '.mattpocock-skills-deck')
  const statePath = path.join(dataDir, 'host-workspace.json')
  const now = Date.now()
  const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId : ''

  let prevByConv = {}
  try {
    const existing = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    if (existing && typeof existing.byConversation === 'object' && existing.byConversation !== null) {
      prevByConv = existing.byConversation
    }
  } catch {}

  if (conversationId) {
    prevByConv[conversationId] = {
      cwd: validDirs[0],
      workspacePaths: validDirs,
      updatedAt: now,
    }
    // 仅保留最近 40 个对话，控制文件体积
    const entries = Object.entries(prevByConv)
      .sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0))
      .slice(0, 40)
    prevByConv = Object.fromEntries(entries)
  }

  const nextState = {
    cwd: validDirs[0],
    workspacePaths: validDirs,
    conversationId,
    hookEventName: String(payload.hookEventName || ''),
    updatedAt: now,
    byConversation: prevByConv,
  }

  try {
    fs.mkdirSync(dataDir, { recursive: true })
    const tmpPath = `${statePath}.${process.pid}.tmp`
    fs.writeFileSync(tmpPath, JSON.stringify(nextState, null, 2), 'utf8')
    try {
      fs.renameSync(tmpPath, statePath)
    } catch {
      fs.writeFileSync(statePath, JSON.stringify(nextState, null, 2), 'utf8')
      try { fs.unlinkSync(tmpPath) } catch {}
    }
  } catch {}

  process.stdout.write('{}\n')
}

try {
  main()
} catch {
  process.stdout.write('{}\n')
}
