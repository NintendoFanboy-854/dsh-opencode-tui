/**
 * Shared internal context contract for `src/dsh-adapter/` modules (`T-06`, `T-07`, `T-08`, `T-09`).
 * Keeps parallel M3 tasks 100% type-compatible before `T-09` wires `src/dsh-adapter/index.ts`.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { CordisTuiBridge, DshTuiPluginConfig, TuiStartupOptions } from '../types.ts'

export type RouteHandler = (url: URL, request: Request) => Promise<Response | undefined> | Response | undefined

export interface DshLocationEnvelope {
  readonly directory: string
  readonly workspaceID?: string
  readonly project: {
    readonly id: string
    readonly directory: string
    readonly canonical: string
  }
}

export interface DshSseBus {
  emit(event: Record<string, unknown>): void
  openStream(): Response
  closeAll(): void
}

export interface DshMediaStore {
  registerBuffer(bytes: Uint8Array, mime: string, pathHint?: string): string
  registerFilePath(absPath: string, mime?: string): Promise<string | undefined>
  get(hash: string): { readonly bytes: Uint8Array; readonly mime: string; readonly path?: string } | undefined
  evict?(hashOrPath: string): boolean
}

export interface DshAdapterSharedContext {
  readonly ctx: Context
  readonly bridge: CordisTuiBridge
  readonly cwd: string
  readonly startup: TuiStartupOptions
  getConfig(): DshTuiPluginConfig
  updateConfig(mutator: (draft: Record<string, unknown>) => void): Promise<Record<string, unknown>>
  readonly location: () => DshLocationEnvelope
  readonly sse: DshSseBus
  readonly media: DshMediaStore
  readonly idCodec: {
    toSessionId(dshId: string): string
    fromSessionId(openCodeId: string): string
    bindSessionAlias?(openCodeId: string, dshId: string): void
    toPermissionId(dshId: string): string
    fromPermissionId(openCodeId: string): string
    toFormId(dshId: string): string
    fromFormId(openCodeId: string): string
  }
}

export function jsonResponse(data: unknown, init?: ResponseInit): Response {
  const headers = new Headers(init?.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(data), { ...init, headers })
}

export function empty204(): Response {
  return new Response(null, { status: 204 })
}
