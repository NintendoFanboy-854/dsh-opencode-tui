/**
 * In-process Server-Sent Events (`GET /api/event`) multiplexer satisfying upstream `@opencode/client`
 * `solid/connection.ts` (`connectTimeout = 2_000 ms`, `defaultIdleTimeout = 45_000 ms`) and
 * `solid/data.ts` (`event.location` envelope requirement).
 */
import { mintEventId } from './id-codec.ts'
import type { DshLocationEnvelope, DshSseBus } from './shared-types.ts'

const KEEPALIVE_INTERVAL_MS = 15_000

interface ActiveSseSubscriber {
  readonly controller: ReadableStreamDefaultController<Uint8Array>
  readonly timer: ReturnType<typeof setInterval>
  readonly allowedTypes: ReadonlySet<string> | null
  closed: boolean
}

export interface CreateDshSseBusOptions {
  readonly keepaliveIntervalMs?: number
}

export interface ExtendedDshSseBus extends DshSseBus {
  openStream(request?: Request): Response
  subscriberCount(): number
}

export function createDshSseBus(
  locationGetter: () => DshLocationEnvelope,
  options?: CreateDshSseBusOptions,
): ExtendedDshSseBus {
  const encoder = new TextEncoder()
  const subscribers = new Set<ActiveSseSubscriber>()
  const keepaliveMs = options?.keepaliveIntervalMs ?? KEEPALIVE_INTERVAL_MS

  const cleanupSubscriber = (sub: ActiveSseSubscriber): void => {
    if (sub.closed) return
    sub.closed = true
    clearInterval(sub.timer)
    subscribers.delete(sub)
    try {
      sub.controller.close()
    } catch {
      // Stream already cancelled or closed by reader.
    }
  }

  const formatSseDataFrame = (payload: Record<string, unknown>): Uint8Array => {
    return encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)
  }

  const normalizeOutgoingEvent = (rawEvent: Record<string, unknown>): Record<string, unknown> => {
    const id = typeof rawEvent.id === 'string' && rawEvent.id.startsWith('evt_')
      ? rawEvent.id
      : mintEventId()
    const created = typeof rawEvent.created === 'number' && Number.isFinite(rawEvent.created)
      ? rawEvent.created
      : Date.now()
    const loc = rawEvent.location !== undefined ? rawEvent.location : locationGetter()
    const data = rawEvent.data !== undefined ? rawEvent.data : {}
    return {
      ...rawEvent,
      id,
      created,
      location: loc,
      data,
    }
  }

  const parseAllowedTypes = (request?: Request): ReadonlySet<string> | null => {
    if (!request) return null
    try {
      const url = new URL(request.url)
      const rawTypes = url.searchParams.getAll('types')
        .flatMap(entry => entry.split(','))
        .map(s => s.trim())
        .filter(Boolean)
      return rawTypes.length > 0 ? new Set(rawTypes) : null
    } catch {
      return null
    }
  }

  const emit = (event: Record<string, unknown>): void => {
    const normalized = normalizeOutgoingEvent(event)
    const eventType = typeof normalized.type === 'string' ? normalized.type : ''
    const frame = formatSseDataFrame(normalized)
    for (const sub of [...subscribers]) {
      if (sub.closed) continue
      if (sub.allowedTypes !== null && eventType !== 'server.connected' && !sub.allowedTypes.has(eventType)) {
        continue
      }
      try {
        sub.controller.enqueue(frame)
      } catch {
        cleanupSubscriber(sub)
      }
    }
  }

  const openStream = (request?: Request): Response => {
    const allowedTypes = parseAllowedTypes(request)
    let activeSub: ActiveSseSubscriber | undefined
    const keepaliveBytes = encoder.encode(':keepalive\n\n')

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Synchronously enqueue `server.connected` before returning so `connection.ts`
        // resolves its first reader.read() immediately (well under the 2,000 ms deadline).
        const connectedEvent = normalizeOutgoingEvent({
          id: mintEventId(),
          created: Date.now(),
          type: 'server.connected',
          location: locationGetter(),
          data: {},
        })
        controller.enqueue(formatSseDataFrame(connectedEvent))

        const timer = setInterval(() => {
          if (!activeSub || activeSub.closed) return
          try {
            activeSub.controller.enqueue(keepaliveBytes)
          } catch {
            cleanupSubscriber(activeSub)
          }
        }, keepaliveMs)
        // Prevent keepalive timer from keeping Node process alive on sudden exit
        if (typeof (timer as { unref?: () => void }).unref === 'function') {
          ;(timer as { unref: () => void }).unref()
        }

        const sub: ActiveSseSubscriber = {
          controller,
          timer,
          allowedTypes,
          closed: false,
        }
        activeSub = sub
        subscribers.add(sub)

        if (request?.signal) {
          if (request.signal.aborted) {
            cleanupSubscriber(sub)
          } else {
            request.signal.addEventListener('abort', () => cleanupSubscriber(sub), { once: true })
          }
        }
      },
      cancel() {
        if (activeSub) cleanupSubscriber(activeSub)
      },
    })

    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      },
    })
  }

  const closeAll = (): void => {
    for (const sub of [...subscribers]) {
      cleanupSubscriber(sub)
    }
    subscribers.clear()
  }

  return {
    emit,
    openStream,
    closeAll,
    subscriberCount: () => subscribers.size,
  }
}
