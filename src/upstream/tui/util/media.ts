import { mediaHashFromUri, type OpenCodeClient } from "@opencode/client"
import { Buffer } from "node:buffer"
import { readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

export type MediaCache = ReturnType<typeof createMediaCache>

type GlobalWithDshFetch = typeof globalThis & {
  __dshInProcessFetch?: typeof globalThis.fetch
  __dshOriginalFetch?: typeof globalThis.fetch
}

const IMAGE_MIME_EXTENSIONS: Record<string, string> = {
  "image/bmp": ".bmp",
  "image/gif": ".gif",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
}

function getDshInProcessFetch(): typeof globalThis.fetch | undefined {
  return (globalThis as GlobalWithDshFetch).__dshInProcessFetch
}

export function resolveHomeDir(explicitHome?: string): string {
  if (explicitHome && explicitHome.trim()) return explicitHome.trim()
  const envHome = process.env.HOME || process.env.USERPROFILE
  if (envHome && envHome.trim()) return envHome.trim()
  return os.homedir()
}

export function expandHomePath(rawPath: string, explicitHome?: string): string {
  const trimmed = rawPath.trim()
  if (trimmed === "~") return resolveHomeDir(explicitHome)
  if (/^~[\\/]/.test(trimmed)) {
    const home = resolveHomeDir(explicitHome)
    return home ? path.join(home, trimmed.slice(2)) : trimmed
  }
  return trimmed
}

export function isDshLocalUrl(uri: string): boolean {
  return /^https?:\/\/dsh\.local(?:\/|$)/i.test(uri.trim())
}

export function isExternalHttpUrl(uri: string): boolean {
  const trimmed = uri.trim()
  return /^https?:\/\//i.test(trimmed) && !isDshLocalUrl(trimmed)
}

export function isLocalFilesystemPath(uri: string): boolean {
  return /^(?:\/|~(?:[\\/]|$)|[a-z]:[\\/])/i.test(uri.trim())
}

export function extensionForImageMime(mime?: string): string | undefined {
  if (!mime) return undefined
  return IMAGE_MIME_EXTENSIONS[mime.trim().toLowerCase()]
}

export function sniffImageMagicMime(bytes: Uint8Array): string | undefined {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png"
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif"
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp"
  }
  if (bytes.byteLength >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp"
  }
  return undefined
}

function looksLikeHtmlDocument(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 64)))
    .toString("utf8")
    .trimStart()
    .toLowerCase()
  return head.startsWith("<!doctype html") || head.startsWith("<html")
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

const inflightExternalFetches = new Map<string, Promise<Uint8Array>>()

export async function fetchExternalImageBytes(url: string): Promise<Uint8Array> {
  const trimmed = url.trim()
  if (!isExternalHttpUrl(trimmed)) {
    throw new Error(`无效的远程图片地址: ${trimmed}`)
  }
  const existing = inflightExternalFetches.get(trimmed)
  if (existing) return existing

  const pending = (async () => {
    const networkFetch = (globalThis as GlobalWithDshFetch).__dshOriginalFetch ?? globalThis.fetch
    if (typeof networkFetch !== "function") {
      throw new Error("当前运行环境不支持网络图片请求")
    }
    const response = await networkFetch(trimmed, {
      headers: {
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        "User-Agent": "Mozilla/5.0 (compatible; DeepSeek-TUI/0.9.1; +https://www.deepseek.com)",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) {
      throw new Error(`无法下载远程图片 (HTTP ${response.status})`)
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength === 0) {
      throw new Error("远程图片数据为空")
    }
    const magicMime = sniffImageMagicMime(bytes)
    const contentType = (response.headers?.get?.("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? ""
    const hasImageContentType = contentType.startsWith("image/")
    if (!magicMime && (!hasImageContentType || looksLikeHtmlDocument(bytes))) {
      throw new Error(`远程响应不是有效图片 (${contentType || "未知类型"})`)
    }
    return bytes
  })().finally(() => {
    inflightExternalFetches.delete(trimmed)
  })

  inflightExternalFetches.set(trimmed, pending)
  return pending
}

export function extractLocalFilePath(
  uri: string,
  options?: { home?: string; baseDir?: string },
): string | undefined {
  const trimmed = uri.trim()
  if (!trimmed) return undefined
  if (/^file:/i.test(trimmed)) {
    const tildeMatch = /^file:\/\/\/?(~(?:[\\/].*)?)$/i.exec(trimmed)
    if (tildeMatch?.[1]) {
      const decodedTilde = (() => {
        try {
          return decodeURIComponent(tildeMatch[1])
        } catch {
          return tildeMatch[1]
        }
      })()
      return expandHomePath(decodedTilde, options?.home)
    }
    try {
      const resolved = fileURLToPath(trimmed)
      return /^\/~(?:\/|$)/.test(resolved)
        ? expandHomePath(resolved.slice(1), options?.home)
        : resolved
    } catch {
      const parsed = URL.parse(trimmed)
      if (parsed?.protocol === "file:" && !parsed.host) {
        const pathname = decodeURIComponent(parsed.pathname)
        if (/^\/~(?:\/|$)/.test(pathname)) {
          return expandHomePath(pathname.slice(1), options?.home)
        }
        return /^\/[a-z]:\//i.test(pathname) ? pathname.slice(1) : pathname
      }
      return undefined
    }
  }
  if (/^~(?:[\\/]|$)/.test(trimmed)) {
    return expandHomePath(trimmed, options?.home)
  }
  if (/^(?:\/|[a-z]:[\\/])/i.test(trimmed)) {
    return trimmed
  }
  if (options?.baseDir && !/^[a-z][a-z\d+.-]*:/i.test(trimmed)) {
    return path.resolve(expandHomePath(options.baseDir, options.home), trimmed)
  }
  return undefined
}

export async function readLocalFileBytes(filePath: string, explicitHome?: string): Promise<Uint8Array> {
  const expanded = expandHomePath(filePath, explicitHome)
  const buf = await readFile(expanded)
  if (buf.byteLength === 0) throw new Error(`图片文件为空: ${expanded}`)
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
    isExternalHttpUrl(trimmed) ||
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
    baseDirHint?: string
    homeHint?: string
  },
): Promise<Uint8Array> {
  const trimmed = uri.trim()
  if (!trimmed && !options?.pathHint) throw new Error("图片地址为空")

  if (options?.pathHint) {
    const fromHint = await readLocalFileBytes(options.pathHint, options.homeHint).catch(() => undefined)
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
      const sourcePath = extractLocalFilePath(options.sourceUriHint, {
        home: options.homeHint,
        baseDir: options.baseDirHint,
      })
      if (sourcePath) {
        const fromSource = await readLocalFileBytes(sourcePath, options.homeHint).catch(() => undefined)
        if (fromSource) return fromSource
      }
    }
    throw new Error(`未找到媒体资源: ${trimmed}`)
  }

  if (isDshLocalUrl(trimmed)) {
    return fetchDshInProcessBytes(trimmed)
  }

  if (isExternalHttpUrl(trimmed)) {
    return fetchExternalImageBytes(trimmed)
  }

  const localPath =
    extractLocalFilePath(trimmed, { home: options?.homeHint, baseDir: options?.baseDirHint }) ??
    (options?.sourceUriHint
      ? extractLocalFilePath(options.sourceUriHint, { home: options.homeHint, baseDir: options.baseDirHint })
      : undefined)
  if (localPath) {
    return readLocalFileBytes(localPath, options?.homeHint)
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
