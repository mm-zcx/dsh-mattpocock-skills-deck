/**
 * src/server/ports/skills-port.ts —— 基于本地目录扫描的原生技能定位端口实现
 *
 * 查找优先级（高优先级允许项目覆盖同名内置技能）：
 *   1. `<cwd>/.agents/skills/<skillName>/SKILL.md`
 *   2. `<cwd>/.agent/skills/<skillName>/SKILL.md`
 *   3. `<pluginRoot>/skills/<skillName>/SKILL.md`
 *   4. `<home>/.gemini/config/plugins/mattpocock-skills-deck/skills/<skillName>/SKILL.md`
 *   5. `<home>/.gemini/config/skills/<skillName>/SKILL.md`
 *
 * 安全护栏：拒绝包含路径分隔符（`/`、`\`）、父目录穿越（`..`）或空字节的技能名。
 */

import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

import type { LocatedSkill, SkillLocatorPort } from './types.js'

export interface CreateSkillLocatorPortOptions {
  pluginRoot: string
  homeDir?: string
}

interface CandidateLocation {
  file: string
  source: LocatedSkill['source']
}

function isSafeSkillName(skillName: string): boolean {
  if (!skillName) return false
  if (skillName.includes('\0')) return false
  if (/[/\\]/.test(skillName)) return false
  if (skillName === '.' || skillName === '..' || skillName.includes('..')) return false
  return true
}

/** 创建原生技能定位端口实例。 */
export function createSkillLocatorPort(options: CreateSkillLocatorPortOptions): SkillLocatorPort {
  const pluginRoot = String(options.pluginRoot || '').trim()
  const homeDir = typeof options.homeDir === 'string' ? options.homeDir.trim() : os.homedir()

  function buildCandidates(skillName: string, cwd?: string): CandidateLocation[] {
    const clean = String(skillName || '').trim()
    if (!isSafeSkillName(clean)) return []

    const list: CandidateLocation[] = []
    const cleanCwd = typeof cwd === 'string' ? cwd.trim() : ''
    if (cleanCwd) {
      list.push({
        file: path.join(cleanCwd, '.agents', 'skills', clean, 'SKILL.md'),
        source: 'workspace-agents',
      })
      list.push({
        file: path.join(cleanCwd, '.agent', 'skills', clean, 'SKILL.md'),
        source: 'workspace-agent',
      })
    }
    if (pluginRoot) {
      list.push({
        file: path.join(pluginRoot, 'skills', clean, 'SKILL.md'),
        source: 'plugin-bundled',
      })
    }
    if (homeDir) {
      list.push({
        file: path.join(homeDir, '.gemini', 'config', 'plugins', 'mattpocock-skills-deck', 'skills', clean, 'SKILL.md'),
        source: 'user-plugin',
      })
      list.push({
        file: path.join(homeDir, '.gemini', 'config', 'skills', clean, 'SKILL.md'),
        source: 'user-global',
      })
    }
    return list
  }

  return {
    async locate(skillName: string, opts?: { cwd?: string }): Promise<LocatedSkill | null> {
      const clean = String(skillName || '').trim()
      const candidates = buildCandidates(clean, opts?.cwd)
      for (const candidate of candidates) {
        try {
          const st = await fsp.stat(candidate.file)
          if (st.isFile()) {
            const resolved = path.resolve(candidate.file)
            return {
              name: clean,
              path: resolved,
              dir: path.dirname(resolved),
              source: candidate.source,
            }
          }
        } catch {}
      }
      return null
    },
  }
}
