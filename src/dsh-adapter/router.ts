/**
 * Zero-TCP in-process `fetch` router dispatching HTTP REST, RPC, binary media,
 * and SSE requests directly to registered `RouteHandler` modules without opening a loopback port.
 */
import { Buffer } from 'node:buffer'
import { inferMimeFromPath } from './media-store.ts'
import {
  empty204,
  jsonResponse,
  type DshAdapterSharedContext,
  type DshLocationEnvelope,
  type DshMediaStore,
  type DshSseBus,
  type RouteHandler,
} from './shared-types.ts'

export interface InProcessFetchOptions {
  readonly sse?: DshSseBus
  readonly media?: DshMediaStore
}

export type InProcessFetch = typeof globalThis.fetch

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractInProcessMediaHash(rawUri: string): string | undefined {
  const trimmed = rawUri.trim()
  if (!trimmed) return undefined
  if (/^media:[0-9a-fA-F]+$/u.test(trimmed)) {
    return trimmed.slice('media:'.length).toLowerCase()
  }
  const httpOrRelMatch = /^(?:https?:\/\/dsh\.local)?\/api\/(?:experimental|dsh)\/media\/([^/?#]+)$/iu.exec(trimmed)
  if (httpOrRelMatch?.[1]) {
    const decoded = decodeURIComponent(httpOrRelMatch[1]).replace(/^media:/iu, '').trim().toLowerCase()
    return decoded.length > 0 ? decoded : undefined
  }
  return undefined
}

async function normalizePromptAttachmentRequest(
  url: URL,
  request: Request,
  media: DshMediaStore | undefined,
): Promise<Request> {
  if (request.method.toUpperCase() !== 'POST') return request
  if (!/^\/api\/session\/[^/]+\/(?:prompt|prompt_async|message|command)$/u.exec(url.pathname)) {
    return request
  }
  let rawBodyText: string
  try {
    rawBodyText = await request.clone().text()
  } catch {
    return request
  }
  if (!rawBodyText.trim()) return request
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBodyText)
  } catch {
    return request
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.files) || parsed.files.length === 0) {
    return request
  }

  let mutated = false
  const normalizedFiles = parsed.files.map((item) => {
    if (!isPlainObject(item)) return item
    const source = isPlainObject(item.source) ? item.source : undefined
    const rawUri =
      (typeof item.uri === 'string' && item.uri.trim().length > 0 ? item.uri.trim() : undefined)
      ?? (source?.type === 'uri' && typeof source.uri === 'string' && source.uri.trim().length > 0
        ? source.uri.trim()
        : undefined)
      ?? (typeof item.url === 'string' && item.url.trim().length > 0 ? item.url.trim() : undefined)

    if (!rawUri) return item

    const mediaHash = extractInProcessMediaHash(rawUri)
    if (mediaHash !== undefined) {
      mutated = true
      const rawMime = typeof item.mime === 'string' ? item.mime.trim() : ''
      const name = typeof item.name === 'string' && item.name.trim().length > 0
        ? item.name.trim()
        : (typeof item.filename === 'string' && item.filename.trim().length > 0 ? item.filename.trim() : undefined)
      let hit = media?.get(mediaHash)
      let canonicalHash = mediaHash
      if (!hit && media && typeof item.data === 'string' && item.data.length > 0) {
        const bytes = new Uint8Array(Buffer.from(item.data, 'base64'))
        const fallbackMime =
          (rawMime && rawMime !== 'application/octet-stream' ? rawMime : '')
          || (name ? inferMimeFromPath(name, '') : '')
          || 'image/png'
        canonicalHash = media.registerBuffer(bytes, fallbackMime, undefined, name)
        hit = media.get(canonicalHash)
      } else if (hit && media) {
        const resolvedMime =
          (rawMime && rawMime !== 'application/octet-stream' ? rawMime : '')
          || (hit.mime && hit.mime !== 'application/octet-stream' ? hit.mime : '')
          || (name ? inferMimeFromPath(name, '') : '')
          || (hit.path ? inferMimeFromPath(hit.path, '') : '')
          || hit.mime
          || 'application/octet-stream'
        canonicalHash = media.registerBuffer(hit.bytes, resolvedMime, hit.path, name ?? hit.name)
        hit = media.get(canonicalHash)
      }
      return {
        ...item,
        uri: `media:${canonicalHash}`,
        ...(hit?.mime ? { mime: hit.mime } : {}),
        source: { type: 'inline' },
      }
    }

    if (rawUri.startsWith('data:')) {
      if (item.uri !== rawUri || source?.type === 'uri') {
        mutated = true
        return {
          ...item,
          uri: rawUri,
          source: { type: 'inline' },
        }
      }
      return item
    }

    if (rawUri.startsWith('file://') && item.uri !== rawUri) {
      mutated = true
      return {
        ...item,
        uri: rawUri,
      }
    }

    return item
  })

  if (!mutated) return request

  const rewrittenBody = JSON.stringify({
    ...parsed,
    files: normalizedFiles,
  })
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: rewrittenBody,
    signal: request.signal,
  })
}

function toRequest(input: string | URL | Request, init?: RequestInit): { readonly url: URL; readonly request: Request } {
  if (input instanceof Request) {
    const merged = init !== undefined ? new Request(input, init) : input
    return { url: new URL(merged.url), request: merged }
  }
  const rawUrl = input instanceof URL ? input.toString() : String(input)
  const resolvedUrl = rawUrl.startsWith('http://') || rawUrl.startsWith('https://')
    ? new URL(rawUrl)
    : new URL(rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`, 'http://dsh.local')
  return { url: resolvedUrl, request: new Request(resolvedUrl.toString(), init) }
}

function handleOptionalUnconfiguredFallback(
  url: URL,
  request: Request,
  getLocation: () => DshLocationEnvelope,
  sharedCtx?: DshAdapterSharedContext,
): Response | undefined {
  const { pathname } = url
  const method = request.method.toUpperCase()
  const loc = getLocation()
  const publicLoc = { directory: loc.directory }

  // Safe empty defaults for optional experimental/auxiliary endpoints so background
  // TUI queries never crash when a feature domain is not actively configured.
  if (method === 'GET') {
    if (pathname === '/api/experimental/automation' || pathname === '/api/experimental/secret' || pathname === '/api/experimental/machine') {
      return jsonResponse({ data: [] })
    }
    if (pathname === '/api/experimental/voice/models') {
      return jsonResponse({ data: [] })
    }
    if (pathname === '/api/experimental/push') {
      return jsonResponse({ data: { enabled: false, paused: false, devices: [] } })
    }
    if (pathname === '/api/experimental/blob') {
      return jsonResponse({ data: [], cursor: { next: null } })
    }
    if (pathname === '/api/experimental/artifacts' || pathname === '/api/experimental/artifacts/providers') {
      return jsonResponse({ location: publicLoc, data: [] })
    }
    if (pathname === '/api/pty') {
      const ctxAny = sharedCtx?.ctx as { get?: (k: string) => unknown } | undefined
      const terminalsSvc = (ctxAny && typeof ctxAny.get === 'function' ? ctxAny.get('terminals') : undefined) as
        | { list?: () => ReadonlyArray<Record<string, unknown>> }
        | undefined
      const rawList = terminalsSvc && typeof terminalsSvc.list === 'function'
        ? (() => {
            try { return terminalsSvc.list!() } catch { return [] }
          })()
        : []
      const data = Array.isArray(rawList)
        ? rawList.map((entry, idx) => ({
            id: typeof entry.id === 'string' || typeof entry.id === 'number' ? String(entry.id) : `pty-${idx + 1}`,
            title: typeof entry.title === 'string' ? entry.title : 'Terminal',
            cwd: typeof entry.cwd === 'string' ? entry.cwd : loc.directory,
            status: typeof entry.status === 'string' ? entry.status : 'running',
          }))
        : []
      return jsonResponse({ location: publicLoc, data })
    }
    if (pathname === '/api/debug/location') {
      return jsonResponse([loc])
    }
  }

  if (method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH') {
    if (
      pathname.startsWith('/api/experimental/space/')
      || pathname === '/api/experimental/fs/watch'
      || pathname === '/api/experimental/persistent-pty/shutdown'
    ) {
      if (pathname === '/api/experimental/space/sync' || pathname === '/api/experimental/space/write') {
        return jsonResponse({ changes: [], spaces: {} })
      }
      return empty204()
    }
  }

  return undefined
}

export function createInProcessFetch(
  handlersOrShared: readonly RouteHandler[] | DshAdapterSharedContext,
  fallbackLocationOrHandlers: DshLocationEnvelope | (() => DshLocationEnvelope) | readonly RouteHandler[],
  options?: InProcessFetchOptions,
): InProcessFetch {
  let handlers: readonly RouteHandler[]
  let getLocation: () => DshLocationEnvelope
  let sse: DshSseBus | undefined
  let media: DshMediaStore | undefined
  let sharedContext: DshAdapterSharedContext | undefined

  if (Array.isArray(handlersOrShared)) {
    handlers = handlersOrShared
    const locArg = fallbackLocationOrHandlers as DshLocationEnvelope | (() => DshLocationEnvelope)
    getLocation = typeof locArg === 'function' ? locArg : () => locArg
    sse = options?.sse
    media = options?.media
  } else {
    const shared = handlersOrShared as DshAdapterSharedContext
    sharedContext = shared
    handlers = fallbackLocationOrHandlers as readonly RouteHandler[]
    getLocation = shared.location
    sse = options?.sse ?? shared.sse
    media = options?.media ?? shared.media
  }

  const dispatch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const { url, request: rawRequest } = toRequest(input, init)
    const method = rawRequest.method.toUpperCase()

    try {
      const request = await normalizePromptAttachmentRequest(url, rawRequest, media)

      // Built-in SSE stream route (`GET /api/event` and legacy `GET /event`)
      if (method === 'GET' && (url.pathname === '/api/event' || url.pathname === '/event') && sse !== undefined) {
        const openWithReq = sse.openStream as (req?: Request) => Response
        return openWithReq(request)
      }

      // Built-in content-addressed media binary routes (`GET /api/experimental/media/:hash` & `GET /api/dsh/media/:hash`)
      const mediaMatch = method === 'GET'
        ? /^\/api\/(?:experimental|dsh)\/media\/([^/]+)$/u.exec(url.pathname)
        : null
      if (mediaMatch !== null && media !== undefined) {
        const rawHash = decodeURIComponent(mediaMatch[1] ?? '').toLowerCase()
        const hit = media.get(rawHash)
        if (!hit) {
          return jsonResponse(
            { error: { type: 'media_not_found', message: `未找到媒体资源: ${rawHash}` } },
            { status: 404 },
          )
        }
        return new Response(new Uint8Array(hit.bytes), {
          status: 200,
          headers: {
            'content-type': hit.mime,
            'content-length': String(hit.bytes.byteLength),
            'cache-control': 'private, max-age=3600',
          },
        })
      }

      for (const handler of handlers) {
        const response = await handler(url, request)
        if (response !== undefined) {
          return response
        }
      }

      const fallback = handleOptionalUnconfiguredFallback(url, request, getLocation, sharedContext)
      if (fallback !== undefined) {
        return fallback
      }

      return jsonResponse(
        {
          error: {
            type: 'not_found',
            message: `未匹配的内置接口路由: ${method} ${url.pathname}`,
          },
        },
        { status: 404 },
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return jsonResponse(
        {
          error: {
            type: 'internal_error',
            message,
          },
        },
        { status: 500 },
      )
    }
  }

  return Object.assign(dispatch, {
    preconnect: () => {},
  }) as InProcessFetch
}
