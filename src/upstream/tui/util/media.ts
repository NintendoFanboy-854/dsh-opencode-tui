import { mediaHashFromUri, type OpenCodeClient } from "@opencode/client"
import { Buffer } from "node:buffer"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync, inflateSync } from "node:zlib"
import { resolveDshTuiVersion } from "../editor"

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
  return Math.max(4, Math.min(6, Math.floor(termHeight / 6)))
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
        "User-Agent": `Mozilla/5.0 (compatible; DeepSeek-TUI/${resolveDshTuiVersion()}; +https://www.deepseek.com)`,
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

export type PngCompositeVariant = "tile" | "viewer"
export type PngViewerBgMode = "checker" | "black" | "white"

export const PNG_VIEWER_BG_LABELS: Readonly<Record<PngViewerBgMode, string>> = {
  checker: "棋盘格",
  black: "纯黑",
  white: "纯白",
}

export const PNG_TILE_MAX_WIDTH = 320
export const PNG_TILE_MAX_HEIGHT = 200
export const DEFAULT_TILE_BG_RGB: readonly [number, number, number] = [0x0f, 0x11, 0x17]
export const CHECKER_BG_DARK_RGB: readonly [number, number, number] = [0x14, 0x17, 0x1f]
export const CHECKER_BG_LIGHT_RGB: readonly [number, number, number] = [0x1e, 0x22, 0x2d]

export type PngPrecompositeOptions = Readonly<{
  variant?: PngCompositeVariant
  bgMode?: PngViewerBgMode
  bgRgb?: readonly [number, number, number]
  maxWidth?: number
  maxHeight?: number
  cacheKeyHash?: string
}>

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
const MAX_PNG_PIXELS = 64_000_000
const PNG_LRU_MAX_ENTRIES = 64
const PNG_LRU_MAX_BYTES = 32 * 1024 * 1024

const pngLruCache = new Map<string, Uint8Array>()
let pngLruBytes = 0

function pngCacheGet(key: string): Uint8Array | undefined {
  const hit = pngLruCache.get(key)
  if (!hit) return undefined
  pngLruCache.delete(key)
  pngLruCache.set(key, hit)
  return hit
}

function pngCacheSet(key: string, value: Uint8Array): void {
  const prev = pngLruCache.get(key)
  if (prev) {
    pngLruBytes -= prev.byteLength
    pngLruCache.delete(key)
  }
  pngLruCache.set(key, value)
  pngLruBytes += value.byteLength
  while (pngLruCache.size > PNG_LRU_MAX_ENTRIES || pngLruBytes > PNG_LRU_MAX_BYTES) {
    const oldest = pngLruCache.keys().next()
    if (oldest.done) break
    const removed = pngLruCache.get(oldest.value)
    pngLruCache.delete(oldest.value)
    if (removed) pngLruBytes -= removed.byteLength
  }
}

export function clearPngCompositeCache(): void {
  pngLruCache.clear()
  pngLruBytes = 0
}

export function getPngCompositeCacheStats(): { entries: number; bytes: number } {
  return { entries: pngLruCache.size, bytes: pngLruBytes }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Uint8Array, start = 0, end = buf.byteLength): number {
  let c = 0xffffffff
  for (let i = start; i < end; i++) {
    c = (CRC32_TABLE[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function writeU32BE(out: Uint8Array, offset: number, value: number): void {
  out[offset] = (value >>> 24) & 0xff
  out[offset + 1] = (value >>> 16) & 0xff
  out[offset + 2] = (value >>> 8) & 0xff
  out[offset + 3] = value & 0xff
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const len = data.byteLength
  const chunk = new Uint8Array(12 + len)
  writeU32BE(chunk, 0, len)
  chunk[4] = type.charCodeAt(0)
  chunk[5] = type.charCodeAt(1)
  chunk[6] = type.charCodeAt(2)
  chunk[7] = type.charCodeAt(3)
  if (len > 0) chunk.set(data, 8)
  const crc = crc32(chunk, 4, 8 + len)
  writeU32BE(chunk, 8 + len, crc)
  return chunk
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function isPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 24) return false
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false
  }
  return true
}

function encodeRgbPng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const stride = width * 3
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowOut = y * (stride + 1)
    raw[rowOut] = 0
    const rowIn = y * stride
    raw.set(rgb.subarray(rowIn, rowIn + stride), rowOut + 1)
  }
  const compressed = deflateSync(raw, { level: 3 })
  const idatData = new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength)

  const ihdrData = new Uint8Array(13)
  writeU32BE(ihdrData, 0, width)
  writeU32BE(ihdrData, 4, height)
  ihdrData[8] = 8
  ihdrData[9] = 2
  ihdrData[10] = 0
  ihdrData[11] = 0
  ihdrData[12] = 0

  const ihdr = makePngChunk("IHDR", ihdrData)
  const idat = makePngChunk("IDAT", idatData)
  const iend = makePngChunk("IEND", new Uint8Array(0))

  const out = new Uint8Array(8 + ihdr.byteLength + idat.byteLength + iend.byteLength)
  out.set(PNG_SIGNATURE, 0)
  let pos = 8
  out.set(ihdr, pos)
  pos += ihdr.byteLength
  out.set(idat, pos)
  pos += idat.byteLength
  out.set(iend, pos)
  return out
}

function downsampleRgbaPremultiplied(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8Array {
  if (srcW === dstW && srcH === dstH) return src
  const dst = new Uint8Array(dstW * dstH * 4)
  const scaleX = srcW / dstW
  const scaleY = srcH / dstH

  for (let y = 0; y < dstH; y++) {
    const y0 = Math.floor(y * scaleY)
    const y1 = Math.min(srcH, Math.max(y0 + 1, Math.floor((y + 1) * scaleY)))
    for (let x = 0; x < dstW; x++) {
      const x0 = Math.floor(x * scaleX)
      const x1 = Math.min(srcW, Math.max(x0 + 1, Math.floor((x + 1) * scaleX)))

      let sumR = 0
      let sumG = 0
      let sumB = 0
      let sumA = 0
      let count = 0

      for (let sy = y0; sy < y1; sy++) {
        const rowBase = sy * srcW * 4
        for (let sx = x0; sx < x1; sx++) {
          const i = rowBase + sx * 4
          const a = src[i + 3] ?? 0
          sumR += (src[i] ?? 0) * a
          sumG += (src[i + 1] ?? 0) * a
          sumB += (src[i + 2] ?? 0) * a
          sumA += a
          count += 1
        }
      }

      const outIdx = (y * dstW + x) * 4
      if (sumA > 0 && count > 0) {
        dst[outIdx] = Math.min(255, Math.round(sumR / sumA))
        dst[outIdx + 1] = Math.min(255, Math.round(sumG / sumA))
        dst[outIdx + 2] = Math.min(255, Math.round(sumB / sumA))
        dst[outIdx + 3] = Math.min(255, Math.round(sumA / count))
      } else {
        dst[outIdx] = 0
        dst[outIdx + 1] = 0
        dst[outIdx + 2] = 0
        dst[outIdx + 3] = 0
      }
    }
  }
  return dst
}

function resolveBgKey(options: {
  variant: PngCompositeVariant
  bgMode?: PngViewerBgMode
  bgRgb?: readonly [number, number, number]
  maxWidth: number
  maxHeight: number
}): string {
  if (options.bgRgb) {
    return `rgb:${options.bgRgb[0]},${options.bgRgb[1]},${options.bgRgb[2]}:${options.maxWidth}x${options.maxHeight}`
  }
  if (options.variant === "tile") {
    return `dark:${DEFAULT_TILE_BG_RGB[0]},${DEFAULT_TILE_BG_RGB[1]},${DEFAULT_TILE_BG_RGB[2]}:${options.maxWidth}x${options.maxHeight}`
  }
  const mode = options.bgMode ?? "checker"
  return `mode:${mode}`
}

/**
 * Pure-Node zero-dependency PNG alpha pre-compositor and thumbnail downsampler.
 * Converts transparent-capable PNGs (RGBA, Gray+Alpha, Indexed/RGB/Gray with tRNS)
 * into strictly opaque 24-bit RGB PNGs (colorType = 2) to eliminate Windows Terminal
 * Sixel P2 = 1 ghosting bleed-through. Also downsamples `variant = "tile"` PNGs to
 * `<= maxWidth x maxHeight` (default 320 x 200) using premultiplied-alpha box averaging.
 */
export function precompositePngForTerminal(bytes: Uint8Array, options?: PngPrecompositeOptions): Uint8Array {
  if (!isPngSignature(bytes)) return bytes
  const variant: PngCompositeVariant = options?.variant ?? "tile"
  const maxWidth = Math.max(1, Math.floor(options?.maxWidth ?? PNG_TILE_MAX_WIDTH))
  const maxHeight = Math.max(1, Math.floor(options?.maxHeight ?? PNG_TILE_MAX_HEIGHT))
  const bgMode: PngViewerBgMode = options?.bgMode ?? (variant === "viewer" ? "checker" : "black")
  const customBg = options?.bgRgb
  const sha = options?.cacheKeyHash ?? createHash("sha256").update(bytes).digest("hex")
  const bgKey = resolveBgKey({
    variant,
    bgMode: variant === "viewer" ? bgMode : undefined,
    bgRgb: customBg,
    maxWidth,
    maxHeight,
  })
  const cacheKey = `${sha}:${variant}:${bgKey}`
  const cached = pngCacheGet(cacheKey)
  if (cached) return cached

  try {
    let offset = 8
    let width = 0
    let height = 0
    let bitDepth = 0
    let colorType = 0
    let interlace = 0
    let plte: Uint8Array | undefined
    let trns: Uint8Array | undefined
    const idatChunks: Uint8Array[] = []

    while (offset + 8 <= bytes.byteLength) {
      const length = readU32BE(bytes, offset)
      const type = String.fromCharCode(
        bytes[offset + 4] ?? 0,
        bytes[offset + 5] ?? 0,
        bytes[offset + 6] ?? 0,
        bytes[offset + 7] ?? 0,
      )
      const dataStart = offset + 8
      const dataEnd = dataStart + length
      if (dataEnd + 4 > bytes.byteLength) return bytes
      const data = bytes.subarray(dataStart, dataEnd)

      if (type === "IHDR") {
        if (length < 13) return bytes
        width = readU32BE(data, 0)
        height = readU32BE(data, 4)
        bitDepth = data[8] ?? 0
        colorType = data[9] ?? 0
        interlace = data[12] ?? 0
      } else if (type === "PLTE") {
        plte = data
      } else if (type === "tRNS") {
        trns = data
      } else if (type === "IDAT") {
        idatChunks.push(data)
      } else if (type === "IEND") {
        break
      }
      offset = dataEnd + 4
    }

    if (width <= 0 || height <= 0 || width * height > MAX_PNG_PIXELS) return bytes
    if (interlace !== 0 || idatChunks.length === 0) return bytes

    const canHaveAlpha = colorType === 6 || colorType === 4 || (trns !== undefined && trns.byteLength > 0)
    const needsResize = variant === "tile" && (width > maxWidth || height > maxHeight)
    if (!canHaveAlpha && !needsResize) {
      pngCacheSet(cacheKey, bytes)
      return bytes
    }

    let channels = 0
    if (colorType === 0) channels = 1
    else if (colorType === 2) channels = 3
    else if (colorType === 3) channels = 1
    else if (colorType === 4) channels = 2
    else if (colorType === 6) channels = 4
    else return bytes

    if (colorType === 3 && (bitDepth !== 1 && bitDepth !== 2 && bitDepth !== 4 && bitDepth !== 8)) return bytes
    if (colorType !== 3 && bitDepth !== 8 && bitDepth !== 16) return bytes

    let idatTotal = 0
    for (const c of idatChunks) idatTotal += c.byteLength
    const idatBuf = new Uint8Array(idatTotal)
    let idatPos = 0
    for (const c of idatChunks) {
      idatBuf.set(c, idatPos)
      idatPos += c.byteLength
    }

    const inflated = inflateSync(idatBuf)
    const inflatedBytes = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength)
    const stride = Math.ceil((width * channels * bitDepth) / 8)
    const bpp = Math.max(1, Math.floor((channels * bitDepth) / 8))
    const expectedLen = (stride + 1) * height
    if (inflatedBytes.byteLength < expectedLen) return bytes

    const rgba = new Uint8Array(width * height * 4)
    let prevRow = new Uint8Array(stride)
    let currRow = new Uint8Array(stride)

    const trnsGray = colorType === 0 && trns && trns.byteLength >= 2 ? readU16BE(trns, 0) : undefined
    const trnsR = colorType === 2 && trns && trns.byteLength >= 6 ? readU16BE(trns, 0) : undefined
    const trnsG = colorType === 2 && trns && trns.byteLength >= 6 ? readU16BE(trns, 2) : undefined
    const trnsB = colorType === 2 && trns && trns.byteLength >= 6 ? readU16BE(trns, 4) : undefined

    for (let y = 0; y < height; y++) {
      const rowOffset = y * (stride + 1)
      const filterType = inflatedBytes[rowOffset] ?? 0
      const srcRow = inflatedBytes.subarray(rowOffset + 1, rowOffset + 1 + stride)

      if (filterType === 0) {
        currRow.set(srcRow)
      } else if (filterType === 1) {
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? (currRow[i - bpp] ?? 0) : 0
          currRow[i] = ((srcRow[i] ?? 0) + left) & 0xff
        }
      } else if (filterType === 2) {
        for (let i = 0; i < stride; i++) {
          const up = prevRow[i] ?? 0
          currRow[i] = ((srcRow[i] ?? 0) + up) & 0xff
        }
      } else if (filterType === 3) {
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? (currRow[i - bpp] ?? 0) : 0
          const up = prevRow[i] ?? 0
          currRow[i] = ((srcRow[i] ?? 0) + ((left + up) >> 1)) & 0xff
        }
      } else if (filterType === 4) {
        for (let i = 0; i < stride; i++) {
          const a = i >= bpp ? (currRow[i - bpp] ?? 0) : 0
          const b = prevRow[i] ?? 0
          const c = i >= bpp ? (prevRow[i - bpp] ?? 0) : 0
          currRow[i] = ((srcRow[i] ?? 0) + paethPredictor(a, b, c)) & 0xff
        }
      } else {
        return bytes
      }

      const dstRowBase = y * width * 4
      if (colorType === 6 && bitDepth === 8) {
        rgba.set(currRow.subarray(0, width * 4), dstRowBase)
      } else if (colorType === 6 && bitDepth === 16) {
        for (let x = 0; x < width; x++) {
          const s = x * 8
          const d = dstRowBase + x * 4
          rgba[d] = currRow[s] ?? 0
          rgba[d + 1] = currRow[s + 2] ?? 0
          rgba[d + 2] = currRow[s + 4] ?? 0
          rgba[d + 3] = currRow[s + 6] ?? 0
        }
      } else if (colorType === 4 && bitDepth === 8) {
        for (let x = 0; x < width; x++) {
          const g = currRow[x * 2] ?? 0
          const a = currRow[x * 2 + 1] ?? 0
          const d = dstRowBase + x * 4
          rgba[d] = g
          rgba[d + 1] = g
          rgba[d + 2] = g
          rgba[d + 3] = a
        }
      } else if (colorType === 4 && bitDepth === 16) {
        for (let x = 0; x < width; x++) {
          const g = currRow[x * 4] ?? 0
          const a = currRow[x * 4 + 2] ?? 0
          const d = dstRowBase + x * 4
          rgba[d] = g
          rgba[d + 1] = g
          rgba[d + 2] = g
          rgba[d + 3] = a
        }
      } else if (colorType === 2 && bitDepth === 8) {
        for (let x = 0; x < width; x++) {
          const s = x * 3
          const r = currRow[s] ?? 0
          const g = currRow[s + 1] ?? 0
          const b = currRow[s + 2] ?? 0
          const isTrans = trnsR !== undefined && r === trnsR && g === trnsG && b === trnsB
          const d = dstRowBase + x * 4
          rgba[d] = r
          rgba[d + 1] = g
          rgba[d + 2] = b
          rgba[d + 3] = isTrans ? 0 : 255
        }
      } else if (colorType === 2 && bitDepth === 16) {
        for (let x = 0; x < width; x++) {
          const s = x * 6
          const r16 = readU16BE(currRow, s)
          const g16 = readU16BE(currRow, s + 2)
          const b16 = readU16BE(currRow, s + 4)
          const isTrans = trnsR !== undefined && r16 === trnsR && g16 === trnsG && b16 === trnsB
          const d = dstRowBase + x * 4
          rgba[d] = (r16 >>> 8) & 0xff
          rgba[d + 1] = (g16 >>> 8) & 0xff
          rgba[d + 2] = (b16 >>> 8) & 0xff
          rgba[d + 3] = isTrans ? 0 : 255
        }
      } else if (colorType === 0 && bitDepth === 8) {
        for (let x = 0; x < width; x++) {
          const g = currRow[x] ?? 0
          const isTrans = trnsGray !== undefined && g === trnsGray
          const d = dstRowBase + x * 4
          rgba[d] = g
          rgba[d + 1] = g
          rgba[d + 2] = g
          rgba[d + 3] = isTrans ? 0 : 255
        }
      } else if (colorType === 0 && bitDepth === 16) {
        for (let x = 0; x < width; x++) {
          const g16 = readU16BE(currRow, x * 2)
          const g = (g16 >>> 8) & 0xff
          const isTrans = trnsGray !== undefined && g16 === trnsGray
          const d = dstRowBase + x * 4
          rgba[d] = g
          rgba[d + 1] = g
          rgba[d + 2] = g
          rgba[d + 3] = isTrans ? 0 : 255
        }
      } else if (colorType === 3) {
        if (!plte) return bytes
        const mask = (1 << bitDepth) - 1
        const pixelsPerByte = Math.floor(8 / bitDepth)
        for (let x = 0; x < width; x++) {
          const byteIdx = Math.floor(x / pixelsPerByte)
          const shift = 8 - bitDepth - (x % pixelsPerByte) * bitDepth
          const palIdx = ((currRow[byteIdx] ?? 0) >>> shift) & mask
          const pOff = palIdx * 3
          const d = dstRowBase + x * 4
          rgba[d] = plte[pOff] ?? 0
          rgba[d + 1] = plte[pOff + 1] ?? 0
          rgba[d + 2] = plte[pOff + 2] ?? 0
          rgba[d + 3] = trns && palIdx < trns.byteLength ? (trns[palIdx] ?? 255) : 255
        }
      }

      const swap = prevRow
      prevRow = currRow
      currRow = swap
    }

    let outW = width
    let outH = height
    if (needsResize) {
      const scale = Math.min(maxWidth / width, maxHeight / height, 1)
      outW = Math.max(1, Math.round(width * scale))
      outH = Math.max(1, Math.round(height * scale))
    }

    const working = outW !== width || outH !== height ? downsampleRgbaPremultiplied(rgba, width, height, outW, outH) : rgba
    const rgbOut = new Uint8Array(outW * outH * 3)
    const useChecker = !customBg && variant === "viewer" && bgMode === "checker"
    const checkerSize = Math.max(8, Math.round(Math.min(outW, outH) / 32))
    const solidBg: readonly [number, number, number] =
      customBg ?? (variant === "tile" ? DEFAULT_TILE_BG_RGB : bgMode === "white" ? [255, 255, 255] : [0, 0, 0])

    for (let y = 0; y < outH; y++) {
      const cy = Math.floor(y / checkerSize)
      for (let x = 0; x < outW; x++) {
        const i = (y * outW + x) * 4
        const o = (y * outW + x) * 3
        const r = working[i] ?? 0
        const g = working[i + 1] ?? 0
        const b = working[i + 2] ?? 0
        const a = working[i + 3] ?? 255

        if (a === 255) {
          rgbOut[o] = r
          rgbOut[o + 1] = g
          rgbOut[o + 2] = b
        } else {
          let br = solidBg[0]
          let bg = solidBg[1]
          let bb = solidBg[2]
          if (useChecker) {
            const isLight = ((Math.floor(x / checkerSize) + cy) & 1) === 1
            const cell = isLight ? CHECKER_BG_LIGHT_RGB : CHECKER_BG_DARK_RGB
            br = cell[0]
            bg = cell[1]
            bb = cell[2]
          }
          if (a === 0) {
            rgbOut[o] = br
            rgbOut[o + 1] = bg
            rgbOut[o + 2] = bb
          } else {
            const inv = 255 - a
            rgbOut[o] = Math.round((r * a + br * inv) / 255)
            rgbOut[o + 1] = Math.round((g * a + bg * inv) / 255)
            rgbOut[o + 2] = Math.round((b * a + bb * inv) / 255)
          }
        }
      }
    }

    const encoded = encodeRgbPng(outW, outH, rgbOut)
    pngCacheSet(cacheKey, encoded)
    return encoded
  } catch {
    return bytes
  }
}
