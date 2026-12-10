# Agent Instructions

This file gives an agent working in this repo the context it needs to operate well.

## Agent skills

### Issue tracker

Issues live as Local Markdown files in `.scratch/`; read and write them through the deck tools (`deck_*`), not hand-written tracker commands. See `docs/agents/issue-tracker.md`.

升级插件后、或 deck 工具报错 / 回执被判非法 / 整体不可用时，先跑自检并照 `docs/agents/issue-tracker.md` 的「工具故障」一节处理。

### Triage labels

五种 triage 角色（`needs-triage` / `needs-info` / `ready-for-agent` / `ready-for-human` / `wontfix`）加五种 wayfinder 标签（`wayfinder:map` / `research` / `prototype` / `grilling` / `task`）。建票时**类型标签按位置补，triage 状态由状态机决定**：探索地图补 `wayfinder:map`，地图工单补调用时给的那一枚 `wayfinder:<类型>`，缺陷票补 `bug`，普通票不补类型标签。triage 状态**没显式给时**才补位置默认值（规格与实施票默认 `ready-for-agent`，缺陷票默认 `needs-triage`）；调用方显式带了状态就按调用方的来。一张票任何时刻至多一枚 triage 状态：换状态是替换不是叠加，一次给两枚以上整笔拒绝。wayfinder 的地图与子票只带 wayfinder 标签，不叠 `ready-for-agent` 这类 triage 标签（它们是决策，不是实施工作）。`bug` / `needs-triage` / `wayfinder:grilling` 三枚仍保留，它们是面板上「修复」「诊断」「讨论」三个动作的入口，不是每张新票的必备项。详见 `docs/agents/triage-labels.md`。

### Domain docs

Single-context layout — root `GLOSSARY.md` plus `docs/adr/`. See `docs/agents/domain.md`.

### 配置归属

加新值、或者想把一个值搬进 `config/` 下的数据文件之前，先读 `docs/adr/20261021-config-ownership.md`。一句话：一个值只有一处定义；值该留在代码里还是搬成数据文件，用「编译器能不能直接把两份拷贝连起来」判断——能连起来的用导入连起来，连不上的才搬数据文件并配生成器与门禁。

### 提问方式

需要人拿主意时，把问题直接写在对话正文里，不用弹窗式提问工具——弹窗会挡住正文解释，人看不到完整的来龙去脉。

### Human-first wording

执行任务中写下的所有文字——对话回复、issue 标题与正文、markdown 文档、代码注释、任何文件——都以「人类第一次阅读就能准确理解」为第一标准：只使用 GLOSSARY.md 词典或此前交流中已确立含义的词语；确需表达新概念时，写成完整、平实的描述，而不是造一个需要另行解释的简称或比喻。先满足人的可读性，再谈机器的便利——AI 能读懂平实的完整句，却会替读者造出只有当次会话才明白的速记。

**发出去之前，都停一秒问自己：**
1. 没看过前文的人，能直接看懂这句话在说什么吗？
2. 有没有用了只有我们这次对话才懂的叫法？有就改成大白话。
3. 新东西是不是用一整句话说清楚了，而不是只扔一个词让别人去猜？

### 提交信息规范

所有 `git commit` 信息必须用中文，用通顺的完整句子说清“这次改了什么、为什么改”。标题至少 10 个字，不要只写 `fix` / `update`。详见 `docs/agents/commit-convention.md`。

### 及时提交与推送

每个可以独立交付的模块开发完成后，就马上把代码提交并推送到远端，避免本地改动因为误操作或换机器而丢失。不要把多个模块攒在一起一次性提交。

只用不会丢文件、不改写历史的命令，例如 `git status`、`git diff`、`git log`、`git add`、`git commit`、`git push`、`git pull --ff-only`。提交信息遵守上面“提交信息规范”里的中文要求。

提交前先跑一次 `git status` 看清这次到底动了哪些文件，只 `git add` 本任务动过的路径；不要用 `git commit -a` 或 `git add -A` 一把抓——同一个工作区里可能还有别的会话没提交的改动，一把抓会把别人的活卷进自己的提交，或者把别人暂存好的文件提前带走。

不要用任何可能丢文件或改写历史的命令，例如 `git reset --hard`、`git checkout .`、`git clean -f`、`git push --force`、`git rebase`、`git filter-branch`。拿不准某条命令会不会丢数据时，先停下来问人，不要自己试。

### 并行会话：同一工作区有多路会话时

默认每个会话去自己的工作树里干活，各自装一份依赖、各自构建，不同树之间不用排队；同一棵树里的第二个构建写者由文件锁排队。仓库本身是共享的：分支、`refs/stash`、面板看哪棵树只有一份；界面入口同一时刻也只指向一棵树——要看界面效果，按 `docs/agents/parallel-sessions.md` 把 profile 安装目录临时指到那棵树，看完还原。提交前先看 `git status`，只暂存自己确认过的路径，同一个分支一次只归一个会话。完整步骤见 `docs/agents/parallel-sessions.md`。

### TypeScript 优先，新三树与纯 TS 约定

本仓库手写源码已全面完成 TypeScript 化，核心架构由**新三树**（`src/server/`、`src/mcp/`、`src/web/`）、**四棵领域内核树**（`src/tracker/`、`src/workspace-snapshot/`、`src/refresh/`、`src/deck/`）、**共享契约与纯计算层**（`src/shared/`，含 `src/shared/api-contract/`）以及去壳后的原生宿主业务与 Git 层（`src/host/`）组成。

1. 新增手写代码一律写 `.ts` / `.tsx` / `.mts`，不再新增手写 `.js`；同步确保文件落在对应 `tsconfig` 覆盖范围内（全仓 19 份 `tsconfig`，由 `npm run typecheck` 核验 100% 覆盖与手写 JS 基线零增长）。
2. 严守 `.dependency-cruiser.ts` 22 条架构铁律（由 `npm run verify:deps` 守护）：`src/mcp/` 禁引领域内核与后端服务，`src/web/` 禁引后端/领域与 `node:*`，`src/server/assembly.ts` 为唯一装配点，四后端房间物理隔离且禁引第三方包。
3. 公开函数、类型、关键分支用中文完整句写清为什么、什么约定不能改、什么反例，不要复述类型名。样板看 `src/shared/label-color/src/colors.ts` 开头。
4. 涉及进程、持久化或时间边界的新增逻辑，遵守下一节「日志埋点纪律」。

### 构建与两级验证链（Node 24.15+ 本地唯一裁决口径）

本地验证必须使用 **Node 24.15 及以上版本**（内置 `node:sqlite`、同步 `module.registerHooks()` 与原生 TypeScript 类型剥离）。日常开发与提交前按两级验证链执行：

- **构建与本地安装**：`npm run build`（纯 5 步 esbuild 管线：中央 YAML 配置生成 → 无状态薄 MCP 代理 `dist/mcp-server.mjs` → 2 个对话内联 MCP App → 唯一 Sidecar 守护进程 `sidecars/deck_pane/main.mjs` → 6 页签零内容哈希经典 IIFE 前端分包 `sidecars/deck_pane/web/`）；`npm run install:local` 安装到 `~/.gemini/config/plugins/mattpocock-skills-deck`。纯前端改动构建安装后直接刷新右侧面板即热更新生效，零 404；如改动了 `main.mjs` 或新增静态路由，需重新启用插件或重启一次 Antigravity。
- **快链开发档**：`npm test`（运行 `tests/antigravity-mcp.test.mts`、Gitea 四套单测、阶段一至四全部端到端测试及 `phase4-t6-zero-legacy-audit.test.mts` 零旧壳审计）。单扇抽查可直跑 `node --import ./scripts/ts-hook.mts tests/你的测试.ts`。
- **核心领域全量档（提交与合并前必跑）**：
  - `npm run typecheck`（19 份 `tsconfig` 严格类型与覆盖率检查）；
  - `npm run verify:deps`（22 条架构依赖图铁律检查）；
  - `npm run verify:domain`（8 路并发运行 `tests/domain-gates-manifest.json` 登记的全部 430 扇核心领域门禁 + 38 份支撑模块，附 `GATE-RESULT` 校验与并发争抢串行复核，要求 0 失败）。

### 测试直载 `.ts` 与可剥离 TypeScript 约定

1. `scripts/ts-hook.mts` 通过同步 `module.registerHooks()` 将源码与测试中的相对 `.js` 说明符自动解析至同目录 `.ts` / `.tsx` / `.mts`（同名源码不存在时原样交还 Node）。`npm test` 与 `npm run verify:domain` 会自动挂载该钩子。
2. **装包守卫分两处**：npm 靠 `.npmrc` 的 `engine-strict=true`，pnpm 靠 `pnpm-workspace.yaml` 的 `engineStrict: true`，对应根 `package.json` 的 `engines.node`（`"^22.22.2 || ^24.15.0 || >=26.0.0"`）；本地跑验证链统一要求 Node 24.15+。
3. **测试侧只能写可剥离的 TypeScript**：禁止在源码与测试中使用 `enum` 或构造函数参数属性（`constructor(private x: T)`），否则 Node 类型剥离模式会报 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`。
4. **桌面端 `plugin://` 协议经典脚本铁律**：Antigravity 桌面端将 Sidecar 面板托管在 Electron 自定义协议 `plugin://` 下，Chromium 会拦截 `<script type="module">` 与 ESM `import`。因此 `sidecars/deck_pane/web/` 必须始终保持零 `type="module"`、零内容哈希的经典 IIFE 6 页签懒加载分包（主入口 `assets/app.js` 在 `window.__MSD_RUNTIME__` 暴露单例 React，各页签分包 `assets/chunks/tab-{board,map-v2,skills,checks,settings,vc}.js` 按需 `<script src>` 注入并注册至 `window.__MSD_TABS__`）。

### 日志埋点纪律（先读总纲票 #502：日志体系采用总纲与查阅入口）

目标：穿过不透明边界的流程做完，不用人补话，AI 只看本地诊断日志就能说出走到哪一步、停在哪个环节。日志多多益善，但只收信号、不收垃圾。

1. 只在三类边界留整趟轨迹：进程或模块边界、持久化边界、时间边界。每趟含起点输入摘要、分支原因、外部调用结果加耗时、状态变化、终点结论；异常行写清环节名、输入摘要、期望和实际差在哪、上游原因。老口径五种是这三类的例子。同一趟先用现有键串起来（工作区短指纹、方法名、时间）。
2. 垃圾四种，一律不加：无变化的心跳重复记、只记结果不记原因、把整个对象倒进日志、高频不判开关直接记。加前只问一句：这行能排除哪种故障、指到下一步查哪里，答不上就不加。事件名与字段含义稳定，改含义发新事件。
3. 量与内容分两层：常驻最小够用，按需可放宽，采样节流与开关外层判断按 `docs/design/335-logging-contract.md` 第 3 章。硬红线只有一条：可重放的凭证原文永不落盘（令牌、口令键值、授权头）。路径标题错误在按需里放宽到能定位为止，但门和表没改成按档松紧前，先按现行白名单记。
4. 验收分级：新流程与核心链路用当天导出包走一遍只看日志定位，走不通就是埋点缺；纯重构注释类型迁移免演练。动手前跑通相关 `tests/verify-log-*`，增删事件同步改 `research/489-appendix.md` 第 1 章对照表，现行条数以该附录为准。变红先补日志点，再谈功能。

### 终端与工具调用纪律

AI 的命令一律通过系统原生 `pwsh` 工具执行；跑什么、为什么跑，在对话正文里写清楚。

工具入参里不能有 `undefined`（可选参数要么不传、要么给值）；报 `lossless JSON` 时去掉该参数或给值，再重试一次同样的工具调用。

### 本地安装与真机验证

插件通过 `npm run build && npm run install:local` 安装至 `~/.gemini/config/plugins/mattpocock-skills-deck`。

真机验证时遇到的、因当前功能开发不到位而产生的故障，必须在当前票内修复并复验到通过，不允许为它另开新票。只有确认与本次改动无关、且不影响本票验收的既有缺陷，才可以另开票；另开票必须得到用户的明确批准，并在本票写清「本次不修、原因与影响」。

### 本地持久化归口与凭证安全

- 所有插件运行态数据（发现文件 `sidecar-ipc.json`、共享偏好 `ui-prefs.json`、活跃工作区 `host-workspace.json` 及宿主日志/通知/长任务 `cache/`）统一落盘在 `${PLUGIN_DATA}`（严禁在插件安装目录或 `process.cwd()` 生成 `.dsh-mattskillsdeck-cache`）；工作区快照 SQLite 仍落 `<工作区根>/.dsh-mattskillsdeck-cache/snapshot/<backend>.sqlite`。
- 任何可重放的凭证或令牌原文永不落盘、永不写入命令行参数或内联环境变量赋值。