/**
 * src/host/updateFromPackage.ts —— Antigravity 纯原生插件版本状态桩
 *
 * Antigravity 插件通过本地安装脚本或插件市场管理更新，不再依赖 DSH 专属的 dsh-plugin-update 包。
 * 本文件保留原有的宿主方法导出签名（wf.updateStatus / wf.updateCheck / wf.updateInstall /
 * wf.updateChangelog / wf.logAppend），使面板设置页与既有调用方无需改动即可平稳运行。
 */

export const UPDATE_PLUGIN_ID = 'mattpocock-skills-deck'
export const UPDATE_PHONE_PREFIX = 'wf'
export const UPDATE_RELEASE_CHANNEL = 'stable'
export const DEFAULT_TARGET_PACKAGE = 'mattpocock-skills-deck'
export const DEFAULT_REGISTRY = ''
export const DEFAULT_PREFIX = 'wf'

export function createUpdatePhoneHandlers(_deps?: any) {
  const notManagedByDsh = {
    ok: true,
    managedBy: 'antigravity',
    hasUpdate: false,
    updateAvailable: false,
    status: 'up-to-date',
    message: 'Antigravity 插件由本机安装脚本或插件市场管理更新。',
  }
  return {
    handleUpdateStatus: async () => notManagedByDsh,
    handleUpdateCheck: async () => notManagedByDsh,
    handleUpdateInstall: async () => ({
      ok: false,
      error: '请使用 Antigravity 插件管理或仓库 npm run install:local 完成更新。',
    }),
    handleUpdateChangelog: async () => ({
      ok: true,
      changelog: '',
      entries: [],
    }),
    handleLogAppend: async () => ({ ok: true }),
  }
}

export function resetUpdatePhoneHandlers(): void {}
