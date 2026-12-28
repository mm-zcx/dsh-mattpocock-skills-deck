#!/usr/bin/env node
/**
 * hooks/sync-workspace.mjs —— Antigravity 生命周期钩子
 *
 * 承担两项轻量职责（严格 fail-open，绝不阻塞对话）：
 *   1. 在 SessionStart 与 PreInvocation（invocationNum === 0）记录当前活跃对话工作区到
 *      ${PLUGIN_DATA}/host-workspace.json（供 MCP 工具与 Sidecar 兜底查表）。
 *   2. 在 PreInvocation（invocationNum === 0）读取 ${PLUGIN_DATA}/ui-prefs.json 中的
 *      `matt-deck:auto-inline-bar` 开关（默认开启，设为 "off" 关闭）：开启时注入一条简洁
 *      systemMessage，提醒助手在本轮最终回复末尾调用一次 deck_status_bar（带当前工作区 cwd），
 *      使中间聊天区最新回复底部紧贴输入框上方常驻一条超薄胶囊快捷状态条。
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const AUTO_INLINE_BAR_KEY = 'matt-deck:auto-inline-bar'
const PLUGIN_DATA_ID = 'mattpocock-skills-deck'

/**
 * 与 src/shared/plugin-data-dir.ts 保持完全一致的四级优先级推导，
 * 确保 Hooks、薄 MCP 代理与 Sidecar 永远读写同一份 host-workspace.json / ui-prefs.json。
 */
function deriveAppDataFromExecutableDataDir(executableDataDir) {
  const raw = String(executableDataDir || '').trim()
  if (!raw) return ''
  const resolved = path.resolve(raw)
  const parsed = path.parse(resolved)
  const rest = resolved.slice(parsed.root.length)
  const parts = rest.split(path.sep).filter(Boolean)
  const isWin = process.platform === 'win32'
  let targetIndex = -1
  for (let i = parts.length - 1; i >= 0; i--) {
    if ((isWin ? parts[i].toLowerCase() : parts[i]) === 'sidecar_data') {
      targetIndex = i
      break
    }
  }
  if (targetIndex < 0) return ''
  return path.join(parsed.root, ...parts.slice(0, targetIndex))
}

function resolvePluginDataDir() {
  const explicit = String(process.env.PLUGIN_DATA || '').trim()
  if (explicit) return path.resolve(explicit)

  const sidecarAppData = String(process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR || '').trim()
  if (sidecarAppData) {
    return path.join(path.resolve(sidecarAppData), 'plugin_data', PLUGIN_DATA_ID)
  }

  const execDataDir = String(process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '').trim()
  if (execDataDir) {
    const appData = deriveAppDataFromExecutableDataDir(execDataDir)
    if (appData) return path.join(appData, 'plugin_data', PLUGIN_DATA_ID)
  }

  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', PLUGIN_DATA_ID)
}

function readStdinSync() {
  try {
    return fs.readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

/**
 * 判断目录是否属于 Antigravity 内部 brain 会话产物/暂存目录，
 * 避免将其误记为用户项目工作区并污染 host-workspace.json。
 */
function isInternalBrainDir(dirPath) {
  const normalized = String(dirPath || '').replace(/\\/g, '/').toLowerCase()
  return /(?:^|\/)\.gemini\/antigravity\/brain(?:\/|$)/.test(normalized)
}

function normalizeDir(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  try {
    const resolved = path.resolve(s)
    if (isInternalBrainDir(resolved)) return ''
    if (fs.statSync(resolved).isDirectory()) return resolved
  } catch {}
  return ''
}

function isAutoInlineBarEnabled(dataDir) {
  try {
    const raw = fs.readFileSync(path.join(dataDir, 'ui-prefs.json'), 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && parsed[AUTO_INLINE_BAR_KEY] === 'off') {
      return false
    }
  } catch {}
  // 默认开启（用户可在右侧面板顶栏或中间胶囊条内一键切换为 "off"）
  return true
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

  const eventName = String(payload.hookEventName || '')

  // PreInvocation 在单轮多次工具调用时会反复触发，仅在轮次起点（invocationNum === 0 或未传）执行
  if (
    eventName === 'PreInvocation' &&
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

  const envProjectId = typeof process.env.ANTIGRAVITY_PROJECT_ID === 'string'
    ? process.env.ANTIGRAVITY_PROJECT_ID.trim()
    : ''
  const payloadProjectId = typeof payload.projectId === 'string'
    ? payload.projectId.trim()
    : ''
  const projectId = envProjectId || payloadProjectId

  const dataDir = resolvePluginDataDir()

  if (validDirs.length > 0) {
    const statePath = path.join(dataDir, 'host-workspace.json')
    const now = Date.now()
    const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : ''

    let prevByConv = {}
    let prevByWorkspace = {}
    try {
      const existing = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      if (existing && typeof existing.byConversation === 'object' && existing.byConversation !== null && !Array.isArray(existing.byConversation)) {
        // 清理历史版本已误写入的 Antigravity 内部 brain/ 目录条目
        for (const [cid, entry] of Object.entries(existing.byConversation)) {
          if (!entry || typeof entry !== 'object') continue
          const cleanPaths = Array.isArray(entry.workspacePaths)
            ? entry.workspacePaths.filter((p) => typeof p === 'string' && !isInternalBrainDir(p))
            : undefined
          const rawCwd = typeof entry.cwd === 'string' ? entry.cwd : ''
          const nextCwd = rawCwd && !isInternalBrainDir(rawCwd) ? rawCwd : (cleanPaths && cleanPaths[0] ? cleanPaths[0] : '')
          if (!nextCwd) continue
          prevByConv[cid] = {
            ...entry,
            cwd: nextCwd,
            ...(cleanPaths ? { workspacePaths: cleanPaths } : {}),
          }
        }
      }
      if (existing && typeof existing.byWorkspace === 'object' && existing.byWorkspace !== null && !Array.isArray(existing.byWorkspace)) {
        for (const [wsKey, entry] of Object.entries(existing.byWorkspace)) {
          if (isInternalBrainDir(wsKey)) continue
          if (entry && typeof entry === 'object' && typeof entry.cwd === 'string' && isInternalBrainDir(entry.cwd)) continue
          prevByWorkspace[wsKey] = entry
        }
      }
    } catch {}

    if (conversationId) {
      const prevEntry = prevByConv[conversationId]
      const prevProjectId = prevEntry && typeof prevEntry === 'object' && typeof prevEntry.projectId === 'string'
        ? prevEntry.projectId.trim()
        : ''
      const effectiveProjectId = projectId || prevProjectId
      prevByConv[conversationId] = {
        cwd: validDirs[0],
        workspacePaths: validDirs,
        ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}),
        updatedAt: now,
      }
      const entries = Object.entries(prevByConv)
        .sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0))
        .slice(0, 40)
      prevByConv = Object.fromEntries(entries)
    }

    if (projectId) {
      for (const dir of validDirs) {
        const wsKey = process.platform === 'win32' ? dir.toLowerCase() : dir
        const prevWs = prevByWorkspace[wsKey]
        const prevWsConvId = prevWs && typeof prevWs === 'object' && typeof prevWs.conversationId === 'string'
          ? prevWs.conversationId.trim()
          : ''
        prevByWorkspace[wsKey] = {
          cwd: dir,
          projectId,
          conversationId: conversationId || prevWsConvId,
          updatedAt: now,
        }
      }
    }
    const wsEntries = Object.entries(prevByWorkspace)
      .filter(([, entry]) => entry && typeof entry === 'object' && typeof entry.projectId === 'string' && entry.projectId.trim().length > 0)
      .sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0))
      .slice(0, 60)
    prevByWorkspace = Object.fromEntries(wsEntries)

    const nextState = {
      cwd: validDirs[0],
      workspacePaths: validDirs,
      conversationId,
      ...(projectId ? { projectId } : {}),
      hookEventName: eventName,
      updatedAt: now,
      byConversation: prevByConv,
      byWorkspace: prevByWorkspace,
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
  }

  // 方案 3：PreInvocation 起点且用户开启了自动附带内联组件时，同步提醒下一步建议卡片与快捷状态条
  if (eventName === 'PreInvocation' && validDirs.length > 0 && isAutoInlineBarEnabled(dataDir)) {
    const activeDir = validDirs[0]
    const out = {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: `[MattSkillsDeck] 已开启对话内联组件自动附带（全项目生效）：1) 每轮完整回复结束前先判断一次「用户接下来几乎一定会做什么」——若能明确判断出 2–4 个高概率下一步（尤其是等用户拍板、完成阶段工作、排查出结论或有明确后续操作时），请在输出正文的同时调用 suggest_next_steps（传入 items 数组 2–4 项，每项必填 intro(≤15字)、prompt(用户口吻，待补项留空位)、reason(≤48字)、gain(≤48字)、cost(≤48字)、priority(0–10)）渲染推荐下一步卡片；若当前仍在执行未完成步骤或确实无法预判下一步则不调用。2) 在同一轮末尾附带调用一次 deck_status_bar（务必传入 cwd="${activeDir}"）；工具返回后只需一句极短收尾（如「✓」或不再赘述），确保超薄胶囊条固定渲染在整段回复的最下方、紧贴输入框上方。若用户本轮明确要求关闭或不显示状态条，则跳过调用。`,
          },
        },
      ],
    }
    process.stdout.write(JSON.stringify(out) + '\n')
    return
  }

  process.stdout.write('{}\n')
}

try {
  main()
} catch {
  process.stdout.write('{}\n')
}
