/**
 * Content-addressed SHA-256 binary cache backing `media:<sha256>` URIs and
 * `GET /api/experimental/media/:hash` + `GET /api/dsh/media/:hash` (`Uint8Array` responses)
 * for `document_render`, `read`, `present` raster deliverables, and `@image` user attachments.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import mimeTypes from 'mime-types'
import { jsonResponse, type DshMediaStore, type RouteHandler } from './shared-types.ts'

export interface MediaStoreEntry {
  readonly hash: string
  readonly bytes: Uint8Array
  readonly mime: string
  readonly path?: string
  readonly name?: string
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
    entriesByHash.set(hash, {
      hash,
      bytes: normalizedBytes,
      mime: resolvedMime,
      path: normalizedPath ?? existing?.path,
      name: derivedName ?? existing?.name,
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

  const get = (rawHash: string): { readonly bytes: Uint8Array; readonly mime: string; readonly path?: string; readonly name?: string } | undefined => {
    const cleanHash = rawHash.startsWith('media:') ? rawHash.slice('media:'.length) : rawHash
    const hit = entriesByHash.get(cleanHash.toLowerCase())
    if (!hit) return undefined
    return {
      bytes: hit.bytes,
      mime: hit.mime,
      ...(hit.path !== undefined ? { path: hit.path } : {}),
      ...(hit.name !== undefined ? { name: hit.name } : {}),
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
    return new Response(new Uint8Array(entry.bytes), {
      status: 200,
      headers: {
        'content-type': entry.mime,
        'content-length': String(entry.bytes.byteLength),
        'cache-control': 'private, max-age=3600',
      },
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
