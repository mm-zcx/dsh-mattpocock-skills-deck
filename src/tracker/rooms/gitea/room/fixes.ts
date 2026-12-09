/**
 * src/tracker/rooms/gitea/room/fixes.ts —— Gitea 房间检查页的失败修复指引与动作。
 *
 * 用 `Object.freeze` 冻结导出对象，保持房间知识单源与运行期只读约束；
 * `prompt` 字符串键名对应同目录下 `prompts.ts` 中的词条键。
 */

export const fixes = Object.freeze({
  'tea:installed': {
    hint: {
      zh: '未检测到可用的 Gitea CLI（tea）。点「安装指引」按官方文档安装（或将 tea 所在目录加入 PATH 并重启宿主），完成后重查。',
      en: 'Gitea CLI (tea) was not found. Use "Install guide" to install it (or add tea to PATH and restart the host), then re-check.',
    },
    actions: [
      { type: 'inject-prompt', prompt: 'teaInstallFix', label: { zh: '安装指引', en: 'Install guide' } },
      { type: 'refresh', target: 'chain' },
    ],
  },
  'tea:authed': {
    hint: {
      zh: 'tea 尚未登录或凭据已失效。点「登录指引」运行 `tea login add` 或配置 `TEA_HOST` / `TEA_TOKEN`，完成后重查。',
      en: 'tea is not authenticated or the credentials expired. Use "Login guide" to run `tea login add` or configure `TEA_HOST` / `TEA_TOKEN`, then re-check.',
    },
    actions: [
      { type: 'inject-prompt', prompt: 'teaLoginFix', label: { zh: '登录指引', en: 'Login guide' } },
      { type: 'refresh', target: 'chain' },
    ],
  },
  'tea:repoAccess': {
    hint: {
      zh: '此目录未关联或无法访问对应的 Gitea 仓库。可点「创建并发布」新建仓库并推送，或点「排查权限与远端」核对 origin 地址与账号访问权限；想用本地 Markdown，可在顶端切换后端后再查。',
      en: 'This workspace is not linked to an accessible Gitea repository. Click "Create & publish" to create and push a new repo, or "Check access" to verify the origin URL and account permissions. To use local Markdown, switch the backend at the top and re-check.',
    },
    actions: [
      {
        type: 'wizard',
        label: { zh: '创建并发布', en: 'Create & publish' },
        steps: [
          {
            title: { zh: '仓库信息', en: 'Repository info' },
            schema: [
              {
                name: 'name',
                type: 'text',
                required: true,
                label: { zh: '仓库名', en: 'Repo name' },
                pattern: '^[A-Za-z0-9._-]{1,100}$',
                defaultFrom: 'cwd-basename',
                preview: {
                  zh: '将在当前 Gitea 实例创建 {owner}/{name}',
                  en: 'Will create {owner}/{name} on your Gitea instance',
                },
              },
            ],
          },
          {
            title: { zh: '可见性', en: 'Visibility' },
            schema: [
              {
                name: 'visibility',
                type: 'single',
                label: { zh: '可见性', en: 'Visibility' },
                options: ['private', 'public'],
                optionSubs: {
                  private: { zh: '仅自己/授权成员', en: 'Private' },
                  public: { zh: '所有人可见', en: 'Public' },
                },
                defaultValue: 'private',
              },
            ],
          },
        ],
        submitAction: { type: 'contract-op', op: 'initProject', params: {} },
      },
      { type: 'inject-prompt', prompt: 'teaRepoFix', label: { zh: '排查权限与远端', en: 'Check access' } },
      { type: 'refresh', target: 'chain' },
    ],
  },
})
