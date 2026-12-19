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

export type ImageDimensions = Readonly<{
  width: number
  height: number
  rawWidth: number
  rawHeight: number
  orientation?: number
}>

export type FittedMediaCells = Readonly<{
  cols: number
  rows: number
}>

function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) >>> 0) +
    ((bytes[offset + 1] ?? 0) << 16) +
    ((bytes[offset + 2] ?? 0) << 8) +
    (bytes[offset + 3] ?? 0)
  )
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) +
    ((bytes[offset + 1] ?? 0) << 8) +
    ((bytes[offset + 2] ?? 0) << 16) +
    (((bytes[offset + 3] ?? 0) << 24) >>> 0)
  )
}

function readI32LE(bytes: Uint8Array, offset: number): number {
  return readU32LE(bytes, offset) | 0
}

function parseExifOrientation(bytes: Uint8Array, start: number, end: number): number | undefined {
  if (end - start < 14) return undefined
  // "Exif\0\0"
  if (
    bytes[start] !== 0x45 ||
    bytes[start + 1] !== 0x78 ||
    bytes[start + 2] !== 0x69 ||
    bytes[start + 3] !== 0x66 ||
    bytes[start + 4] !== 0x00 ||
    bytes[start + 5] !== 0x00
  ) {
    return undefined
  }
  const tiff = start + 6
  const b0 = bytes[tiff]
  const b1 = bytes[tiff + 1]
  const littleEndian = b0 === 0x49 && b1 === 0x49
  const bigEndian = b0 === 0x4d && b1 === 0x4d
  if (!littleEndian && !bigEndian) return undefined
  const u16 = (off: number) => (littleEndian ? readU16LE(bytes, off) : readU16BE(bytes, off))
  const u32 = (off: number) => (littleEndian ? readU32LE(bytes, off) : readU32BE(bytes, off))
  if (u16(tiff + 2) !== 0x002a) return undefined
  const ifdOffset = u32(tiff + 4)
  const ifd = tiff + ifdOffset
  if (ifd + 2 > end) return undefined
  const count = u16(ifd)
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > end) break
    const tag = u16(entry)
    if (tag === 0x0112) {
      const value = u16(entry + 8)
      return value >= 1 && value <= 8 ? value : undefined
    }
  }
  return undefined
}

function toOrientedDimensions(rawWidth: number, rawHeight: number, orientation?: number): ImageDimensions | undefined {
  if (!Number.isFinite(rawWidth) || !Number.isFinite(rawHeight) || rawWidth <= 0 || rawHeight <= 0) {
    return undefined
  }
  const swapped = orientation === 5 || orientation === 6 || orientation === 7 || orientation === 8
  return {
    width: swapped ? rawHeight : rawWidth,
    height: swapped ? rawWidth : rawHeight,
    rawWidth,
    rawHeight,
    ...(orientation !== undefined ? { orientation } : {}),
  }
}

export function sniffImageDimensions(bytes: Uint8Array): ImageDimensions | undefined {
  const len = bytes.byteLength
  if (len < 10) return undefined

  // PNG (IHDR)
  if (
    len >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    return toOrientedDimensions(readU32BE(bytes, 16), readU32BE(bytes, 20))
  }

  // GIF (Logical Screen Descriptor)
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return toOrientedDimensions(readU16LE(bytes, 6), readU16LE(bytes, 8))
  }

  // BMP (BITMAPCOREHEADER / BITMAPINFOHEADER, handles negative top-down height)
  if (len >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const headerSize = readU32LE(bytes, 14)
    if (headerSize === 12) {
      return toOrientedDimensions(readU16LE(bytes, 18), readU16LE(bytes, 20))
    }
    if (headerSize >= 40) {
      const w = readI32LE(bytes, 18)
      const h = readI32LE(bytes, 22)
      return toOrientedDimensions(Math.abs(w), Math.abs(h))
    }
  }

  // WebP (VP8X / VP8L / VP8 )
  if (
    len >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    let offset = 12
    while (offset + 8 <= len) {
      const c0 = bytes[offset]
      const c1 = bytes[offset + 1]
      const c2 = bytes[offset + 2]
      const c3 = bytes[offset + 3]
      const chunkSize = readU32LE(bytes, offset + 4)
      const payload = offset + 8
      if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58 && payload + 10 <= len) {
        // VP8X
        const rawW = 1 + ((bytes[payload + 4] ?? 0) | ((bytes[payload + 5] ?? 0) << 8) | ((bytes[payload + 6] ?? 0) << 16))
        const rawH = 1 + ((bytes[payload + 7] ?? 0) | ((bytes[payload + 8] ?? 0) << 8) | ((bytes[payload + 9] ?? 0) << 16))
        return toOrientedDimensions(rawW, rawH)
      }
      if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c && payload + 5 <= len && bytes[payload] === 0x2f) {
        // VP8L
        const bits = readU32LE(bytes, payload + 1)
        const rawW = (bits & 0x3fff) + 1
        const rawH = ((bits >> 14) & 0x3fff) + 1
        return toOrientedDimensions(rawW, rawH)
      }
      if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20 && payload + 10 <= len) {
        // VP8 (lossy)
        if (bytes[payload + 3] === 0x9d && bytes[payload + 4] === 0x01 && bytes[payload + 5] === 0x2a) {
          const rawW = readU16LE(bytes, payload + 6) & 0x3fff
          const rawH = readU16LE(bytes, payload + 8) & 0x3fff
          return toOrientedDimensions(rawW, rawH)
        }
      }
      const next = payload + chunkSize + (chunkSize & 1)
      if (next <= offset) break
      offset = next
    }
    return undefined
  }

  // JPEG (SOF0..SOF2/SOF5..SOF7/SOF9..SOF11/SOF13..SOF15 + APP1 Exif Orientation)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    let rawWidth = 0
    let rawHeight = 0
    let orientation: number | undefined
    while (offset < len) {
      if (bytes[offset] !== 0xff) {
        offset++
        continue
      }
      while (offset < len && bytes[offset] === 0xff) offset++
      if (offset >= len) break
      const marker = bytes[offset++]!
      if (marker === 0xd9 || marker === 0xda) break // EOI / SOS
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
      if (offset + 2 > len) break
      const segLen = readU16BE(bytes, offset)
      if (segLen < 2 || offset + segLen > len) break
      const payload = offset + 2
      const segEnd = offset + segLen
      if (marker === 0xe1 && orientation === undefined) {
        orientation = parseExifOrientation(bytes, payload, segEnd)
      } else if (
        rawWidth === 0 &&
        ((marker >= 0xc0 && marker <= 0xc2) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf))
      ) {
        if (payload + 5 <= segEnd) {
          rawHeight = readU16BE(bytes, payload + 1)
          rawWidth = readU16BE(bytes, payload + 3)
        }
      }
      if (rawWidth > 0 && rawHeight > 0 && orientation !== undefined) break
      offset = segEnd
    }
    if (rawWidth > 0 && rawHeight > 0) {
      return toOrientedDimensions(rawWidth, rawHeight, orientation)
    }
  }

  return undefined
}

export function computeFittedMediaCells(
  dims: { width: number; height: number } | undefined,
  maxCols: number,
  maxRows: number,
  cellAspect = 2,
): FittedMediaCells {
  const safeMaxCols = Math.max(2, Math.floor(maxCols))
  const safeMaxRows = Math.max(2, Math.floor(maxRows))
  const aspect = Number.isFinite(cellAspect) && cellAspect > 0 ? cellAspect : 2
  const w = dims && Number.isFinite(dims.width) && dims.width > 0 ? dims.width : 1
  const h = dims && Number.isFinite(dims.height) && dims.height > 0 ? dims.height : 1
  const displayRatio = (w / h) * aspect
  const r = Math.min(safeMaxRows, safeMaxCols / displayRatio)
  const cols = Math.max(2, Math.min(safeMaxCols, Math.round(r * displayRatio)))
  const rows = Math.max(2, Math.min(safeMaxRows, Math.round(r)))
  return { cols, rows }
}

export function singleImageBudget(safeWidth: number, termHeight: number): { maxWidth: number; maxHeight: number } {
  const clampedWidth = Math.max(2, Math.floor(safeWidth))
  const maxHeight = Math.max(8, Math.min(20, Math.floor(termHeight * 0.45)))
  const maxWidth = Math.min(clampedWidth, Math.max(16, Math.floor(clampedWidth * 0.88)))
  return { maxWidth, maxHeight }
}

export function multiImageRowHeight(termHeight: number): number {
  return Math.max(5, Math.min(10, Math.floor(termHeight / 3.5)))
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
