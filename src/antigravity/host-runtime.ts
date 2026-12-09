/**
 * src/antigravity/host-runtime.ts —— 引导原有宿主引擎并向 MCP Server 暴露统一调用口
 *
 * 复用 src/host/index.ts 注册的全部 65+ 条 wf.* / skill.readDoc 处理器以及
 * 同进程 deck 工具表（wf.deckExec），确保智能体工具与 MCP App 界面共享同一份
 * SQLite 快照库、出站闸、配额账本与后端房间。
 */

import hostPlugin from '../host/index.js'
import { createNodeHostCtx, type CapturedRpcBridge } from './node-ctx.js'

export interface HostRuntimeOptions {
  pluginRoot: string
  dataDir: string
}

export interface HostRuntime {
  callHost(method: string, args?: Record<string, unknown>): Promise<unknown>
  execDeckTool(tool: string, args: Record<string, unknown>, session: { cwd: string; sessionId: string }): Promise<unknown>
  listEndpoints(): string[]
  dispose(): void
}

export async function bootAntigravityHostRuntime(options: HostRuntimeOptions): Promise<HostRuntime> {
  // 让 skillDoc / bootstrap 优先命中本插件自带的 skills/ 与 skills-zh/ 目录
  process.env.MATT_DECK_PLUGIN_ROOT = options.pluginRoot
  process.env.MATT_DECK_DATA_DIR = options.dataDir

  let resolveBridge!: (bridge: CapturedRpcBridge) => void
  const bridgePromise = new Promise<CapturedRpcBridge>((resolve) => {
    resolveBridge = resolve
  })

  const ctx = createNodeHostCtx({
    pluginRoot: options.pluginRoot,
    dataDir: options.dataDir,
    onRpcReady: (bridge) => resolveBridge(bridge),
  })

  hostPlugin.apply(ctx)

  const timeoutMs = 15000
  const bridge = await Promise.race([
    bridgePromise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`Host RPC table did not initialize within ${timeoutMs}ms`)), timeoutMs)
    ),
  ])

  const callHost = async (method: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    const endpoint = String(method || '').replace(/^wf\./, '')
    const res = await bridge.dispatch(endpoint, args)
    if (res && res.ok) return res.value
    const msg = res?.error?.message || `宿主调用失败：${method}`
    throw new Error(msg)
  }

  const execDeckTool = async (
    tool: string,
    args: Record<string, unknown>,
    session: { cwd: string; sessionId: string },
  ): Promise<unknown> => {
    return await callHost('wf.deckExec', {
      tool,
      args,
      session,
    })
  }

  return {
    callHost,
    execDeckTool,
    listEndpoints: () => Array.from(bridge.handlers.keys()).sort(),
    dispose: () => ctx.disposeAll(),
  }
}
