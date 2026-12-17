/**
 * Zero-TCP in-process `fetch` router dispatching OpenCode v2 HTTP REST, RPC, binary media,
 * and SSE requests directly to registered `RouteHandler` modules without opening a loopback port.
 */
import { empty204, jsonResponse, type DshAdapterSharedContext, type DshLocationEnvelope, type DshMediaStore, type DshSseBus, type RouteHandler } from './shared-types.ts'

export interface InProcessFetchOptions {
  readonly sse?: DshSseBus
  readonly media?: DshMediaStore
}

export type InProcessFetch = typeof globalThis.fetch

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
): Response | undefined {
  const { pathname } = url
  const method = request.method.toUpperCase()
  const loc = getLocation()
  const publicLoc = { directory: loc.directory }

  // Safe empty defaults for optional upstream experimental/auxiliary endpoints so background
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
      return jsonResponse({ location: publicLoc, data: [] })
    }
    if (pathname === '/api/debug/location') {
      return jsonResponse([loc])
    }
    if (pathname === '/api/experimental/session/stats') {
      const now = Date.now()
      return jsonResponse({
        data: {
          range: { from: now - 7 * 86_400_000, to: now },
          sessions: 1,
          subagents: 0,
          prompts: 0,
          steps: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          cost: 0,
          tools: { total: 0, failed: 0, top: [] },
          activeDays: 1,
          streak: 1,
          activity: [],
          models: [],
        },
      })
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

  if (Array.isArray(handlersOrShared)) {
    handlers = handlersOrShared
    const locArg = fallbackLocationOrHandlers as DshLocationEnvelope | (() => DshLocationEnvelope)
    getLocation = typeof locArg === 'function' ? locArg : () => locArg
    sse = options?.sse
    media = options?.media
  } else {
    const shared = handlersOrShared as DshAdapterSharedContext
    handlers = fallbackLocationOrHandlers as readonly RouteHandler[]
    getLocation = shared.location
    sse = options?.sse ?? shared.sse
    media = options?.media ?? shared.media
  }

  const dispatch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const { url, request } = toRequest(input, init)
    const method = request.method.toUpperCase()

    try {
      // Built-in SSE stream route (`GET /api/event` and legacy `GET /event`)
      if (method === 'GET' && (url.pathname === '/api/event' || url.pathname === '/event') && sse !== undefined) {
        const openWithReq = sse.openStream as (req?: Request) => Response
        return openWithReq(request)
      }

      // Built-in content-addressed media binary route (`GET /api/experimental/media/:hash`)
      if (method === 'GET' && url.pathname.startsWith('/api/experimental/media/') && media !== undefined) {
        const rawHash = decodeURIComponent(url.pathname.slice('/api/experimental/media/'.length)).toLowerCase()
        const hit = media.get(rawHash)
        if (!hit) {
          return jsonResponse(
            { error: { type: 'media_not_found', message: `Media blob not found: ${rawHash}` } },
            { status: 404 },
          )
        }
        return new Response(new Uint8Array(hit.bytes), {
          status: 200,
          headers: {
            'content-type': hit.mime,
            'content-length': String(hit.bytes.byteLength),
          },
        })
      }

      for (const handler of handlers) {
        const response = await handler(url, request)
        if (response !== undefined) {
          return response
        }
      }

      const fallback = handleOptionalUnconfiguredFallback(url, request, getLocation)
      if (fallback !== undefined) {
        return fallback
      }

      return jsonResponse(
        {
          error: {
            type: 'not_found',
            message: `Unmatched in-process OpenCode route: ${method} ${url.pathname}`,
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
