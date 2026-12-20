/**
 * Content-addressed SHA-256 binary cache backing `media:<sha256>` URIs and
 * `GET /api/experimental/media/:hash` + `GET /api/dsh/media/:hash` (`Uint8Array` responses)
 * for `document_render`, `read`, `present` raster deliverables, and `@image` user attachments.
 */
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import mimeTypes from 'mime-types'
import { precompositePngForTerminal, type PngCompositeVariant, type PngViewerBgMode } from '../upstream/tui/util/media.ts'
import { jsonResponse, type DshMediaStore, type RouteHandler } from './shared-types.ts'

export interface ParsedImageDimensions {
  readonly width: number
  readonly height: number
  readonly orientation?: number
}

export interface MediaStoreEntry {
  readonly hash: string
  readonly bytes: Uint8Array
  readonly mime: string
  readonly path?: string
  readonly name?: string
  readonly width?: number
  readonly height?: number
  readonly orientation?: number
}

export interface ExtendedDshMediaStore extends DshMediaStore {
  registerFilePathSync(absPath: string, mime?: string): string | undefined
  listEntries(): ReadonlyArray<MediaStoreEntry>
  evict(hashOrPath: string): boolean
  clear(): void
  size(): number
  handleMediaRoute: RouteHandler
}

export function inferMimeFromPath(filePath: string, fallback = 'application/octet-stream'): string {
  const lookedUp = mimeTypes.lookup(path.extname(filePath))
  return typeof lookedUp === 'string' && lookedUp.length > 0 ? lookedUp : fallback
}

export function computeSha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function readU16BE(buf: Uint8Array, offset: number): number {
  return (buf[offset]! << 8) | buf[offset + 1]!
}

function readU16LE(buf: Uint8Array, offset: number): number {
  return buf[offset]! | (buf[offset + 1]! << 8)
}

function readU32BE(buf: Uint8Array, offset: number): number {
  return ((buf[offset]! << 24) | (buf[offset + 1]! << 16) | (buf[offset + 2]! << 8) | buf[offset + 3]!) >>> 0
}

function readU32LE(buf: Uint8Array, offset: number): number {
  return (buf[offset]! | (buf[offset + 1]! << 8) | (buf[offset + 2]! << 16) | (buf[offset + 3]! << 24)) >>> 0
}

function parseExifOrientationFromApp1(buf: Uint8Array, start: number, end: number): number | undefined {
  if (end - start < 14) return undefined
  if (
    buf[start] !== 0x45 || buf[start + 1] !== 0x78 || buf[start + 2] !== 0x69
    || buf[start + 3] !== 0x66 || buf[start + 4] !== 0x00 || buf[start + 5] !== 0x00
  ) {
    return undefined
  }
  const tiff = start + 6
  const littleEndian = buf[tiff] === 0x49 && buf[tiff + 1] === 0x49
  const bigEndian = buf[tiff] === 0x4d && buf[tiff + 1] === 0x4d
  if (!littleEndian && !bigEndian) return undefined
  const r16 = littleEndian ? readU16LE : readU16BE
  const r32 = littleEndian ? readU32LE : readU32BE
  if (tiff + 8 > end || r16(buf, tiff + 2) !== 0x002a) return undefined
  const ifd0Offset = tiff + r32(buf, tiff + 4)
  if (ifd0Offset + 2 > end) return undefined
  const entryCount = r16(buf, ifd0Offset)
  let pos = ifd0Offset + 2
  for (let i = 0; i < entryCount && pos + 12 <= end; i++, pos += 12) {
    const tag = r16(buf, pos)
    if (tag === 0x0112) {
      const value = r16(buf, pos + 8)
      return value >= 1 && value <= 8 ? value : undefined
    }
  }
  return undefined
}

/**
 * Synchronously parse raster image dimensions (and JPEG EXIF orientation) from binary headers.
 * Supports PNG (IHDR), GIF, BMP, WebP (VP8/VP8L/VP8X), and JPEG (SOF0..SOF15 + APP1 EXIF).
 */
export function parseImageDimensions(bytes: Uint8Array): ParsedImageDimensions | undefined {
  const len = bytes.byteLength
  if (len < 10) return undefined

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
  if (
    len >= 24
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52
  ) {
    const width = readU32BE(bytes, 16)
    const height = readU32BE(bytes, 20)
    if (width > 0 && height > 0) return { width, height }
    return undefined
  }

  // GIF: GIF87a / GIF89a
  if (
    len >= 10
    && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46
    && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    const width = readU16LE(bytes, 6)
    const height = readU16LE(bytes, 8)
    if (width > 0 && height > 0) return { width, height }
    return undefined
  }

  // BMP: 'BM'
  if (len >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const width = Math.abs(readU32LE(bytes, 18) | 0)
    const height = Math.abs(readU32LE(bytes, 22) | 0)
    if (width > 0 && height > 0) return { width, height }
    return undefined
  }

  // WebP: RIFF....WEBP
  if (
    len >= 30
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    const c0 = bytes[12]!
    const c1 = bytes[13]!
    const c2 = bytes[14]!
    const c3 = bytes[15]!
    // VP8X
    if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
      if (width > 0 && height > 0) return { width, height }
      return undefined
    }
    // VP8L
    if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c && bytes[20] === 0x2f) {
      const b1 = bytes[21]!
      const b2 = bytes[22]!
      const b3 = bytes[23]!
      const b4 = bytes[24]!
      const width = 1 + (((b2 & 0x3f) << 8) | b1)
      const height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6))
      if (width > 0 && height > 0) return { width, height }
      return undefined
    }
    // VP8 (lossy)
    if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = readU16LE(bytes, 26) & 0x3fff
      const height = readU16LE(bytes, 28) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
      return undefined
    }
    return undefined
  }

  // JPEG: FF D8
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    let orientation: number | undefined
    while (offset + 3 < len) {
      if (bytes[offset] !== 0xff) {
        offset++
        continue
      }
      while (offset < len && bytes[offset] === 0xff) offset++
      if (offset >= len) break
      const marker = bytes[offset++]!
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue
      }
      if (offset + 2 > len) break
      const segLen = readU16BE(bytes, offset)
      if (segLen < 2 || offset + segLen > len) break
      if (marker === 0xe1 && orientation === undefined) {
        orientation = parseExifOrientationFromApp1(bytes, offset + 2, offset + segLen)
      }
      // SOF0..SOF15 excluding DHT (0xC4), JPG (0xC8), DAC (0xCC)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (segLen >= 7) {
          const rawHeight = readU16BE(bytes, offset + 3)
          const rawWidth = readU16BE(bytes, offset + 5)
          if (rawWidth > 0 && rawHeight > 0) {
            const swapped = orientation !== undefined && orientation >= 5 && orientation <= 8
            return {
              width: swapped ? rawHeight : rawWidth,
              height: swapped ? rawWidth : rawHeight,
              ...(orientation !== undefined ? { orientation } : {}),
            }
          }
        }
        return undefined
      }
      offset += segLen
    }
  }

  return undefined
}

export function createDshMediaStore(): ExtendedDshMediaStore {
  const entriesByHash = new Map<string, MediaStoreEntry>()
  const hashByPath = new Map<string, string>()

  const registerBuffer = (bytes: Uint8Array, mime: string, pathHint?: string, nameHint?: string): string => {
    const normalizedBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    const hash = computeSha256Hex(normalizedBytes)
    const hintForMime = pathHint || nameHint
    const resolvedMime = mime.trim().length > 0 && mime.trim() !== 'application/octet-stream'
      ? mime.trim()
      : (hintForMime ? inferMimeFromPath(hintForMime, mime.trim() || 'application/octet-stream') : 'application/octet-stream')
    const isFilesystemHint = Boolean(pathHint && (path.isAbsolute(pathHint) || pathHint.includes('/') || pathHint.includes(path.sep)))
    const normalizedPath = isFilesystemHint && pathHint ? path.resolve(pathHint) : undefined
    const derivedName = (nameHint?.trim() || (pathHint ? path.basename(pathHint) : '')) || undefined
    const existing = entriesByHash.get(hash)
    const dims = existing?.width !== undefined && existing?.height !== undefined
      ? { width: existing.width, height: existing.height, orientation: existing.orientation }
      : (resolvedMime.startsWith('image/') ? parseImageDimensions(normalizedBytes) : undefined)
    entriesByHash.set(hash, {
      hash,
      bytes: normalizedBytes,
      mime: resolvedMime,
      path: normalizedPath ?? existing?.path,
      name: derivedName ?? existing?.name,
      ...(dims?.width !== undefined ? { width: dims.width } : {}),
      ...(dims?.height !== undefined ? { height: dims.height } : {}),
      ...(dims?.orientation !== undefined ? { orientation: dims.orientation } : {}),
    })
    if (normalizedPath) {
      hashByPath.set(normalizedPath, hash)
    }
    return hash
  }

  const registerFilePath = async (absPath: string, mime?: string): Promise<string | undefined> => {
    if (!absPath || !absPath.trim()) return undefined
    const resolvedPath = path.resolve(absPath)
    const cachedHash = hashByPath.get(resolvedPath)
    if (cachedHash && entriesByHash.has(cachedHash)) {
      return cachedHash
    }
    try {
      const buf = await readFile(resolvedPath)
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
      return registerBuffer(bytes, mime ?? inferMimeFromPath(resolvedPath), resolvedPath)
    } catch {
      return undefined
    }
  }

  const registerFilePathSync = (absPath: string, mime?: string): string | undefined => {
    if (!absPath || !absPath.trim()) return undefined
    const resolvedPath = path.resolve(absPath)
    const cachedHash = hashByPath.get(resolvedPath)
    if (cachedHash && entriesByHash.has(cachedHash)) {
      return cachedHash
    }
    try {
      const buf = readFileSync(resolvedPath)
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
      return registerBuffer(bytes, mime ?? inferMimeFromPath(resolvedPath), resolvedPath)
    } catch {
      return undefined
    }
  }

  const get = (
    rawHash: string,
  ): {
    readonly bytes: Uint8Array
    readonly mime: string
    readonly path?: string
    readonly name?: string
    readonly width?: number
    readonly height?: number
    readonly orientation?: number
  } | undefined => {
    const cleanHash = rawHash.startsWith('media:') ? rawHash.slice('media:'.length) : rawHash
    const hit = entriesByHash.get(cleanHash.toLowerCase())
    if (!hit) return undefined
    return {
      bytes: hit.bytes,
      mime: hit.mime,
      ...(hit.path !== undefined ? { path: hit.path } : {}),
      ...(hit.name !== undefined ? { name: hit.name } : {}),
      ...(hit.width !== undefined ? { width: hit.width } : {}),
      ...(hit.height !== undefined ? { height: hit.height } : {}),
      ...(hit.orientation !== undefined ? { orientation: hit.orientation } : {}),
    }
  }

  const evict = (hashOrPath: string): boolean => {
    if (!hashOrPath) return false
    const clean = hashOrPath.startsWith('media:') ? hashOrPath.slice('media:'.length) : hashOrPath
    const directHit = entriesByHash.get(clean.toLowerCase())
    if (directHit) {
      entriesByHash.delete(clean.toLowerCase())
      if (directHit.path && hashByPath.get(directHit.path) === directHit.hash) {
        hashByPath.delete(directHit.path)
      }
      return true
    }
    const resolvedPath = path.resolve(hashOrPath)
    const mappedHash = hashByPath.get(resolvedPath)
    if (mappedHash) {
      hashByPath.delete(resolvedPath)
      entriesByHash.delete(mappedHash)
      return true
    }
    for (const [key, entry] of entriesByHash.entries()) {
      if (entry.path === hashOrPath || entry.path === resolvedPath) {
        entriesByHash.delete(key)
        if (entry.path) hashByPath.delete(entry.path)
        return true
      }
    }
    return false
  }

  const clear = (): void => {
    entriesByHash.clear()
    hashByPath.clear()
  }

  const handleMediaRoute: RouteHandler = (url, request) => {
    if (request.method !== 'GET') return undefined
    const match = /^\/api\/(?:experimental|dsh)\/media\/([^/]+)$/u.exec(url.pathname)
    if (!match) return undefined
    const hash = decodeURIComponent(match[1] ?? '').toLowerCase()
    const entry = get(hash)
    if (!entry) {
      return jsonResponse(
        { error: { type: 'media_not_found', message: `未找到媒体资源: ${hash}` } },
        { status: 404 },
      )
    }
    const rawVariant = url.searchParams.get('variant')
    const rawBg = url.searchParams.get('bg')
    const isPng = entry.mime === 'image/png'
    let payload = entry.bytes
    if (isPng && (rawVariant === 'tile' || rawVariant === 'viewer')) {
      const variant: PngCompositeVariant = rawVariant
      const bgMode: PngViewerBgMode | undefined =
        rawBg === 'checker' || rawBg === 'black' || rawBg === 'white' ? rawBg : undefined
      payload = precompositePngForTerminal(entry.bytes, {
        variant,
        bgMode,
        cacheKeyHash: hash,
      })
    }
    const headers: Record<string, string> = {
      'content-type': entry.mime,
      'content-length': String(payload.byteLength),
      'cache-control': 'private, max-age=3600',
    }
    if (entry.width !== undefined && entry.width > 0) headers['x-image-width'] = String(entry.width)
    if (entry.height !== undefined && entry.height > 0) headers['x-image-height'] = String(entry.height)
    const body = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)
    return new Response(body, {
      status: 200,
      headers,
    })
  }

  return {
    registerBuffer,
    registerFilePath,
    registerFilePathSync,
    get,
    listEntries: () => [...entriesByHash.values()],
    evict,
    clear,
    size: () => entriesByHash.size,
    handleMediaRoute,
  }
}
