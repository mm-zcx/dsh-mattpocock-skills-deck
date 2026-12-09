/**
 * src/tracker/rooms/gitea/support/capability-register.ts —— Gitea 后端对 27 条契约能力的声明（纯数据）。
 *
 * 与 GitHub、GitLab 房同一口径：26 条真提供，仅 `ensureLabelColorsFile` 按设计标记为
 * `unsupported-by-design`（Gitea 标签颜色的真源在远端仓库标签表，不在工作区本地配置文件）。
 *
 * 严格遵守 G5 红线：本文件只有静态声明数据，不包含任何运行时逻辑，数据路径不读取它。
 */
import type { CapabilityRegister } from '../../../contract/capability-answer.js'

export const GITEA_CAPABILITY_REGISTER = {
  // —— 操作 24 条：23 条真提供，1 条按设计不支持 ——
  preflight: { tier: 'provided' },
  list: { tier: 'provided' },
  get: { tier: 'provided' },
  getDependencies: { tier: 'provided' },
  create: { tier: 'provided' },
  close: { tier: 'provided' },
  reopen: { tier: 'provided' },
  comment: { tier: 'provided' },
  update: { tier: 'provided' },
  setLabels: { tier: 'provided' },
  setAssignees: { tier: 'provided' },
  setParent: { tier: 'provided' },
  setBlockedBy: { tier: 'provided' },
  counts: { tier: 'provided' },
  listPage: { tier: 'provided' },
  listLabels: { tier: 'provided' },
  setLabelColors: { tier: 'provided' },
  getCurrentUser: { tier: 'provided' },
  getRepoPermissions: { tier: 'provided' },
  listSubIssues: { tier: 'provided' },
  initProject: { tier: 'provided' },
  ensureLabelColorsFile: { tier: 'unsupported-by-design', stubBy: 'registry' },
  readBudget: { tier: 'provided' },
  listMaps: { tier: 'provided' },

  // —— 定位口 3 条：全部提供 ——
  getRepoKey: { tier: 'provided' },
  describe: { tier: 'provided' },
  issueAddress: { tier: 'provided' },
} as const satisfies CapabilityRegister
