// src/server/sidecar-sdk.d.ts —— Antigravity 原生运行时注入包 sidecar_sdk 的最小类型声明。
// 该包仅在 Antigravity Sidecar 进程中由 --import sidecar_sdk/register_loader.js 提供，构建期保持 external。

declare module 'sidecar_sdk' {
  export interface SidecarResponseInit {
    contentType?: string
    status?: number
    headers?: Record<string, string>
  }

  export class Response {
    readonly body: string | Uint8Array
    readonly contentType: string
    readonly status: number
    readonly headers?: Record<string, string>
    constructor(body: string | Uint8Array, init?: SidecarResponseInit)
  }

  export type SidecarPageHandler = () => Promise<Response | string> | Response | string
  export type SidecarApiHandler = (
    data: Record<string, unknown>,
    req?: { headers?: Record<string, string | string[] | undefined> | Headers },
  ) => Promise<unknown> | unknown

  export class SidecarApp {
    readonly config: {
      readonly projectId?: string
      readonly conversationId?: string
    }
    page(routePath: string, handler: SidecarPageHandler): void
    api(routePath: string, handler: SidecarApiHandler, method?: string): void
    run(): Promise<unknown>
    close?(): Promise<void>
  }
}
