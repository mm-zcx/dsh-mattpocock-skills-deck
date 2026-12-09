/**
 * src/antigravity/sidecar-sdk.d.ts —— Antigravity 内置 sidecar_sdk 运行时模块的最小类型声明
 *
 * sidecar_sdk 由 Antigravity 宿主运行时注入（非 npm 依赖包），此处只声明本目录实际调用的最小表面。
 */
declare module 'sidecar_sdk' {
  export class Response {
    constructor(body: string | Uint8Array, options?: { status?: number; contentType?: string; headers?: Record<string, string> })
    static json?(data: unknown, init?: { status?: number; headers?: Record<string, string> }): Response
    static text?(text: string, init?: { status?: number; headers?: Record<string, string> }): Response
    static html?(html: string, init?: { status?: number; headers?: Record<string, string> }): Response
  }

  export class SidecarApp {
    constructor(options?: Record<string, unknown>)
    page(path: string, handler: (data?: Record<string, unknown>) => Response | string | Promise<Response | string>): void
    api(
      path: string,
      handler: (data: Record<string, unknown>) => unknown | Promise<unknown>,
      method?: 'GET' | 'POST' | 'PUT' | 'DELETE',
    ): void
    run(): Promise<void>
  }
}
