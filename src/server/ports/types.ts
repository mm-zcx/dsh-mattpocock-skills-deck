/**
 * src/server/ports/types.ts —— 唯一 Sidecar 后端的 4+1 最小原生宿主端口接口定义
 *
 * 为什么收敛为 4+1 最小端口而不是继续沿用旧虚拟上下文（HostCtx）：
 *   旧版虚拟上下文混杂了插件框架生命周期、隐式服务注册表与弱类型字符串查表，导致领域模块
 *   无法清晰声明自己究竟依赖什么运行环境能力。按领域解耦 ADR 收敛为 4 个能力端口
 *   （进程、文件系统、定时器、技能定位）加 1 个只读运行时环境对象，既覆盖全部核心宿主需求，
 *   也让单元测试能够直接注入内存或隔离目录实现。
 */

/** 受字节上限保护的子进程标准输出/错误缓冲读取口。 */
export interface CollectedStream {
  /** 从给定字节偏移量开始读取已收集的 UTF-8 文本。 */
  readFrom(from: number): { text: string }
}

/** 启动子进程时的配置项。 */
export interface SpawnOptions {
  argv: string[]
  cwd?: string
  env?: Record<string, string | undefined>
  stdin?: string
  stdio?: {
    stdin?: string
    stdout?: { maxBytes?: number }
    stderr?: { maxBytes?: number }
  }
  /** 发出优雅终止信号后，在强制查杀前等待的宽限毫秒数。 */
  graceMs?: number
}

/** 子进程结束后的退出事实。 */
export interface SpawnOutcome {
  exitCode: number
  signal?: string
}

/** 已启动子进程的受控句柄。 */
export interface SpawnHandle {
  readonly pid: number | undefined
  terminate(): void
  readonly done: Promise<SpawnOutcome>
  readonly collected: {
    readonly stdout: CollectedStream
    readonly stderr: CollectedStream
  }
}

/** 进程端口：查找可执行文件与受控启动子进程（永不经 shell 拼接命令）。 */
export interface ProcessPort {
  resolveExecutable(name: string): Promise<string>
  spawn(options: SpawnOptions): SpawnHandle
}

/** 可解析为本地文件路径的入参：兼容裸路径字符串与旧契约目标包装对象。 */
export type FsPathTarget =
  | string
  | { readonly path?: string; readonly target?: string; readonly filePath?: string }

/** 规范化后的文件状态信息。 */
export interface FsStat {
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
  readonly size: number
  readonly mtimeMs: number
  readonly kind: 'file' | 'directory' | 'symlink' | 'other'
}

/** 目录列举单项。 */
export interface FsDirEntry {
  readonly name: string
  readonly kind: 'file' | 'directory' | 'other'
  isFile(): boolean
  isDirectory(): boolean
}

/** 文件系统端口：提供宿主核心所需的 12 项文件与目录原语。 */
export interface FsPort {
  resolve(target: FsPathTarget, optsOrRel?: { cwd?: string } | string): string
  exists(target: FsPathTarget): Promise<boolean>
  stat(target: FsPathTarget): Promise<FsStat>
  lstat(target: FsPathTarget): Promise<FsStat>
  sizeOf(target: FsPathTarget): Promise<number>
  readText(target: FsPathTarget): Promise<string>
  writeText(target: FsPathTarget, content: string): Promise<void>
  appendText(target: FsPathTarget, content: string): Promise<void>
  mkdir(target: FsPathTarget, opts?: { recursive?: boolean }): Promise<void>
  rename(from: FsPathTarget, to: FsPathTarget): Promise<void>
  unlink(target: FsPathTarget): Promise<void>
  listDir(target: FsPathTarget): Promise<FsDirEntry[]>
}

/** 定时器端口：所有真实定时句柄均自动 unref，避免残留句柄阻止进程正常退出。 */
export interface TimerPort {
  setTimeout(fn: () => void, ms: number): () => void
  setInterval(fn: () => void, ms: number): () => void
  delay(ms: number): Promise<void>
  now(): number
}

/** 定位到的技能文档元数据。 */
export interface LocatedSkill {
  readonly name: string
  readonly path: string
  readonly dir: string
  readonly source: 'workspace-agents' | 'workspace-agent' | 'plugin-bundled' | 'user-plugin' | 'user-global'
}

/** 技能定位端口：按工作区覆盖优先、插件内置兜底、用户目录回落的顺序定位技能文档。 */
export interface SkillLocatorPort {
  locate(skillName: string, opts?: { cwd?: string }): Promise<LocatedSkill | null>
}

/** 运行时只读环境描述（+1 环境边界）。 */
export interface RuntimeEnv {
  readonly pluginRoot: string
  readonly dataDir: string
  readonly cacheDir: string
  readonly pluginVersion: string
  /** 仅向 stderr 输出诊断信息，严禁触碰 stdout。 */
  stderrWrite(line: string): void
}

/** Sidecar 后端唯一的 4+1 原生宿主端口集合。 */
export interface NativeHostPorts {
  readonly process: ProcessPort
  readonly fs: FsPort
  readonly timer: TimerPort
  readonly skills: SkillLocatorPort
  readonly env: RuntimeEnv
}

/** 创建原生宿主端口集合时的可选覆盖项（便于隔离测试注入临时目录与假环境）。 */
export interface CreateNativeHostPortsOptions {
  pluginRoot?: string
  dataDir?: string
  pluginVersion?: string
  env?: Record<string, string | undefined>
  homeDir?: string
  stderrWrite?: (line: string) => void
}
