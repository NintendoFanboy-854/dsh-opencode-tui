import { mediaHashFromUri, type OpenCodeClient } from "@opencode/client"
import { Buffer } from "node:buffer"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

export type MediaCache = ReturnType<typeof createMediaCache>

type GlobalWithDshFetch = typeof globalThis & {
  __dshInProcessFetch?: typeof globalThis.fetch
}

function getDshInProcessFetch(): typeof globalThis.fetch | undefined {
  return (globalThis as GlobalWithDshFetch).__dshInProcessFetch
}

export function isDshLocalUrl(uri: string): boolean {
  return /^https?:\/\/dsh\.local(?:\/|$)/i.test(uri.trim())
}

export function isLocalFilesystemPath(uri: string): boolean {
  return /^(?:\/|[a-z]:[\\/])/i.test(uri.trim())
}

export function decodeDataUriBytes(uri: string): Uint8Array {
  const trimmed = uri.trim()
  const comma = trimmed.indexOf(",")
  if (comma < 0) throw new Error("无效的 data URI")
  const header = trimmed.slice(0, comma)
  const payload = trimmed.slice(comma + 1)
  const buf = /;base64$/i.test(header)
    ? Buffer.from(payload, "base64")
    : Buffer.from(decodeURIComponent(payload), "utf8")
  if (buf.byteLength === 0) throw new Error("空的图片数据")
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

export async function fetchDshInProcessBytes(urlOrHash: string): Promise<Uint8Array> {
  const dshFetch = getDshInProcessFetch()
  if (!dshFetch) throw new Error("进程内媒体服务未就绪")

  const candidates: string[] = []
  const trimmed = urlOrHash.trim()
  if (isDshLocalUrl(trimmed)) {
    candidates.push(trimmed)
    const parsed = URL.parse(trimmed)
    const dshMatch = parsed ? /^\/api\/dsh\/media\/([^/?#]+)$/u.exec(parsed.pathname) : null
    const expMatch = parsed ? /^\/api\/experimental\/media\/([^/?#]+)$/u.exec(parsed.pathname) : null
    if (dshMatch?.[1]) {
      const clean = decodeURIComponent(dshMatch[1]).replace(/^media:/i, "")
      candidates.push(`http://dsh.local/api/experimental/media/${encodeURIComponent(clean)}`)
    } else if (expMatch?.[1]) {
      const clean = decodeURIComponent(expMatch[1]).replace(/^media:/i, "")
      candidates.push(`http://dsh.local/api/dsh/media/${encodeURIComponent(clean)}`)
    }
  } else {
    const cleanHash = trimmed.replace(/^media:/i, "").toLowerCase()
    candidates.push(`http://dsh.local/api/dsh/media/${encodeURIComponent(cleanHash)}`)
    candidates.push(`http://dsh.local/api/experimental/media/${encodeURIComponent(cleanHash)}`)
  }

  let lastStatus = 0
  for (const candidate of candidates) {
    const response = await dshFetch(candidate)
    lastStatus = response.status
    if (!response.ok) continue
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > 0) return bytes
  }
  throw new Error(`无法读取媒体资源 (${lastStatus || "未找到"})`)
}

export function extractLocalFilePath(uri: string): string | undefined {
  const trimmed = uri.trim()
  if (/^file:/i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed)
    } catch {
      const parsed = URL.parse(trimmed)
      if (parsed?.protocol === "file:" && !parsed.host) {
        const pathname = decodeURIComponent(parsed.pathname)
        return /^\/[a-z]:\//i.test(pathname) ? pathname.slice(1) : pathname
      }
      return undefined
    }
  }
  if (isLocalFilesystemPath(trimmed)) return trimmed
  return undefined
}

export async function readLocalFileBytes(filePath: string): Promise<Uint8Array> {
  const buf = await readFile(filePath)
  if (buf.byteLength === 0) throw new Error(`图片文件为空: ${filePath}`)
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

export function peekUniversalImageBytes(
  uri: string,
  media?: Readonly<{ peek?: (uri: string) => Uint8Array | undefined }>,
): Uint8Array | undefined {
  const trimmed = uri.trim()
  if (!trimmed) return undefined
  if (/^data:/i.test(trimmed)) {
    try {
      return decodeDataUriBytes(trimmed)
    } catch {
      return undefined
    }
  }
  const hash = mediaHashFromUri(trimmed)
  if (hash) return media?.peek?.(trimmed)
  return undefined
}

export function shouldResolveToBytes(uri: string): boolean {
  const trimmed = uri.trim()
  return (
    Boolean(mediaHashFromUri(trimmed)) ||
    isDshLocalUrl(trimmed) ||
    /^data:/i.test(trimmed) ||
    /^file:/i.test(trimmed) ||
    isLocalFilesystemPath(trimmed)
  )
}

export async function decodeUniversalImageUri(
  uri: string,
  options?: {
    media?: Readonly<{ peek?: (uri: string) => Uint8Array | undefined; read: (uri: string) => Promise<Uint8Array> }>
    pathHint?: string
    sourceUriHint?: string
  },
): Promise<Uint8Array> {
  const trimmed = uri.trim()
  if (!trimmed && !options?.pathHint) throw new Error("图片地址为空")

  if (options?.pathHint) {
    const fromHint = await readLocalFileBytes(options.pathHint).catch(() => undefined)
    if (fromHint) return fromHint
  }

  if (/^data:/i.test(trimmed)) {
    return decodeDataUriBytes(trimmed)
  }

  const hash = mediaHashFromUri(trimmed)
  if (hash) {
    const cached = options?.media?.peek?.(trimmed)
    if (cached && cached.byteLength > 0) return cached
    if (options?.media) {
      const viaClient = await options.media.read(trimmed).catch(() => undefined)
      if (viaClient && viaClient.byteLength > 0) return viaClient
    }
    const viaInProcess = await fetchDshInProcessBytes(hash).catch(() => undefined)
    if (viaInProcess && viaInProcess.byteLength > 0) return viaInProcess
    if (options?.sourceUriHint) {
      const sourcePath = extractLocalFilePath(options.sourceUriHint)
      if (sourcePath) {
        const fromSource = await readLocalFileBytes(sourcePath).catch(() => undefined)
        if (fromSource) return fromSource
      }
    }
    throw new Error(`未找到媒体资源: ${trimmed}`)
  }

  if (isDshLocalUrl(trimmed)) {
    return fetchDshInProcessBytes(trimmed)
  }

  const localPath = extractLocalFilePath(trimmed) ?? (options?.sourceUriHint ? extractLocalFilePath(options.sourceUriHint) : undefined)
  if (localPath) {
    return readLocalFileBytes(localPath)
  }

  throw new Error(`不支持的本地媒体地址: ${trimmed}`)
}

/**
 * Bytes for `media:<hash>` refs, read from the server the first time something shows or restores them. A hash names
 * its bytes, so entries stay valid across reconnects. Falls back to `globalThis.__dshInProcessFetch` if needed.
 */
export function createMediaCache(
  api: () => { experimental: { media: Pick<OpenCodeClient["experimental"]["media"], "get"> } },
) {
  const bytes = new Map<string, Uint8Array>()
  const inflight = new Map<string, Promise<Uint8Array>>()

  return {
    peek: (uri: string) => {
      const hash = mediaHashFromUri(uri)
      return hash ? bytes.get(hash) : undefined
    },
    read: (uri: string) => {
      const hash = mediaHashFromUri(uri)
      if (!hash) return Promise.reject(new Error(`无效的媒体引用: ${uri}`))
      const cached = bytes.get(hash)
      if (cached) return Promise.resolve(cached)
      const pending =
        inflight.get(hash) ??
        api()
          .experimental.media.get({ hash })
          .catch(() => fetchDshInProcessBytes(hash))
          .then((result) => {
            bytes.set(hash, result)
            return result
          })
          .finally(() => inflight.delete(hash))
      inflight.set(hash, pending)
      return pending
    },
  }
}

/** The server answered that the blob is gone (404), as opposed to a failure where it may still exist. */
export function isMissingMedia(error: unknown) {
  return error instanceof Error && error.name === "FileNotFoundError"
}
