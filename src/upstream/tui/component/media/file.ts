import { isFileNotFoundError, mediaHashFromUri, type LocationRef } from "@opencode/client"
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  decodeDataUriBytes,
  decodeUniversalImageUri,
  expandHomePath,
  extensionForImageMime,
  extractLocalFilePath,
  fetchDshInProcessBytes,
  fetchExternalImageBytes,
  isDshLocalUrl,
  isExternalHttpUrl,
  precompositePngForTerminal,
  shouldResolveToBytes,
  sniffImageDimensions,
  type ImageDimensions,
  type PngPrecompositeOptions,
} from "../../util/media"
import { locationPath, MEDIA_EXTENSIONS, mediaMime, pathFlavor, type MediaItem } from "./model"

/**
 * Content-addressed files under `directory`, named `<sha256><extension>`. Each is written once to a temporary name and
 * renamed into place, so a reader never opens a partial file; concurrent writes of the same file share one write.
 * Creating them prunes the directory in the background (see `pruneMediaFiles`); a read waits for that to finish.
 */
const fileExists = (p: string) =>
  stat(expandHomePath(p)).then(
    (info) => info.isFile(),
    () => false,
  )

function normalizeCacheKey(hashOrKey: string | readonly string[]): string {
  if (typeof hashOrKey === "string") {
    const trimmed = hashOrKey.trim()
    if (/^[0-9a-f]{32,128}$/i.test(trimmed)) return trimmed.toLowerCase()
    return createHash("sha256").update(trimmed).digest("hex")
  }
  return createHash("sha256").update(JSON.stringify(hashOrKey)).digest("hex")
}

function inferExternalImageExtension(url: string, mime?: string): string {
  const pathname = URL.parse(url)?.pathname ?? ""
  const urlExt = path.posix.extname(pathname).toLowerCase()
  if (urlExt && MEDIA_EXTENSIONS[urlExt]?.startsWith("image/")) {
    return urlExt === ".jpeg" ? ".jpg" : urlExt
  }
  return extensionForImageMime(mime) ?? ".png"
}

export function createMediaFiles(directory: string, limits = MEDIA_FILE_LIMITS) {
  const inflight = new Map<string, Promise<string>>()
  const pruned = pruneMediaFiles(directory, limits).catch(() => {})

  function ensure(
    hashOrKey: string | readonly string[],
    extension: string,
    bytes: () => Promise<Uint8Array> | Uint8Array,
  ) {
    const hash = normalizeCacheKey(hashOrKey)
    const safeExtension = extension.startsWith(".") ? extension : extension ? `.${extension}` : ""
    const file = path.join(directory, hash + safeExtension)
    const pending =
      inflight.get(file) ??
      (async () => {
        await pruned
        if (await fileExists(file)) {
          const now = new Date()
          await utimes(file, now, now).catch(() => {})
          return file
        }
        const content = await bytes()
        const temporary = `${file}.${crypto.randomUUID()}.tmp`
        await mkdir(directory, { recursive: true })
        await writeFile(temporary, content)
        await rename(temporary, file).catch((error) => rm(temporary, { force: true }).then(() => Promise.reject(error)))
        return file
      })().finally(() => inflight.delete(file))
    inflight.set(file, pending)
    return pending
  }

  return {
    ensure,
    write: (bytes: Uint8Array, extension: string) =>
      ensure(createHash("sha256").update(bytes).digest("hex"), extension, () => bytes),
  }
}

export const MEDIA_FILE_LIMITS = {
  /** A file unused for this long goes (6 hours). */
  unusedMs: 6 * 60 * 60 * 1000,
  /** Then the least recently used go until the rest fit (64 MB). */
  bytes: 64 * 1024 * 1024,
  /** A temporary file this old is left over from a write that never finished (10 minutes). */
  temporaryMs: 10 * 60 * 1000,
}

export async function pruneMediaFiles(directory: string, limits = MEDIA_FILE_LIMITS) {
  const now = Date.now()
  const names = await readdir(directory).catch(() => [])
  const files = (
    await Promise.all(
      names.map(async (name) => {
        const file = path.join(directory, name)
        const info = await stat(file).catch(() => undefined)
        return info?.isFile() ? { file, temporary: name.endsWith(".tmp"), size: info.size, used: info.mtimeMs } : []
      }),
    )
  )
    .flat()
    .toSorted((a, b) => b.used - a.used)
  let total = 0
  const removed = files.filter((item) => {
    if (item.temporary) return now - item.used > limits.temporaryMs
    if (now - item.used > limits.unusedMs) return true
    total += item.size
    return total > limits.bytes
  })
  await Promise.all(removed.map((item) => rm(item.file, { force: true }).catch(() => {})))
}

export type MediaSources = Readonly<{
  files: ReturnType<typeof createMediaFiles>
  /** The server runs on this machine, so `file://` uris name local files. */
  localServer: boolean
  media?: Readonly<{ peek?: (uri: string) => Uint8Array | undefined; read: (uri: string) => Promise<Uint8Array> }>
  readFile?: (input: { path: string; location: LocationRef }) => Promise<Uint8Array>
  listFiles?: (input: { path: string; location: LocationRef }) => Promise<readonly { path: string; type: string }[]>
  onDimensions?: (item: MediaItem, dims: ImageDimensions) => void
}>

/** A local path `<video>` can open: the item's own file, or its bytes copied into the media files. */
export async function resolveVideoFile(item: MediaItem, sources: MediaSources) {
  const local = await localFile(item, sources.localServer)
  if (local) return local
  const find = (mime?: string) => Object.keys(MEDIA_EXTENSIONS).find((key) => MEDIA_EXTENSIONS[key] === mime)
  const extension = find(item.mime.toLowerCase()) ?? find(mediaMime(item.path ?? item.name ?? "")) ?? ".mp4"
  const hash = mediaHashFromUri(item.uri)
  if (hash) return sources.files.ensure(hash, extension, () => readMedia(item, sources))
  if (isDshLocalUrl(item.uri)) return sources.files.write(await fetchDshInProcessBytes(item.uri), extension)
  if (!item.uri.startsWith("data:")) return sources.files.write(await readServerFile(item, sources), extension)
  return sources.files.write(decodeDataUriBytes(item.uri), extension)
}

/**
 * Decodes `media:<sha256>`, `http(s)://dsh.local/...`, external `http(s)://...`, `file:///...` / `~/` / local paths,
 * and `data:image/...;base64,...` directly to `Uint8Array` (falling back to remote server file read if not local) for `<image>`.
 */
function recordDecodedBytes(item: MediaItem, bytes: Uint8Array, sources: MediaSources): Uint8Array {
  const dims = sniffImageDimensions(bytes)
  if (dims) sources.onDimensions?.(item, dims)
  return bytes
}

export async function resolveRawImageSource(item: MediaItem, sources: MediaSources): Promise<string | Uint8Array> {
  if (item.path) {
    const directBytes = await readLocalBytes(item.path)
    if (directBytes) return recordDecodedBytes(item, directBytes, sources)
  }
  if (isExternalHttpUrl(item.uri)) {
    const url = item.uri.trim()
    const ext = inferExternalImageExtension(url, item.mime)
    const cachedPath = await sources.files.ensure([url], ext, () => fetchExternalImageBytes(url)).catch(() => undefined)
    if (cachedPath) {
      const cachedBytes = await readLocalBytes(cachedPath)
      if (cachedBytes && cachedBytes.byteLength > 0) return recordDecodedBytes(item, cachedBytes, sources)
      return cachedPath
    }
    return recordDecodedBytes(item, await fetchExternalImageBytes(url), sources)
  }
  if (shouldResolveToBytes(item.uri)) {
    const decoded = await decodeUniversalImageUri(item.uri, {
      media: sources.media,
      pathHint: item.path,
      sourceUriHint: sources.localServer ? item.source : undefined,
      baseDirHint: sources.localServer ? item.location?.directory : undefined,
    }).catch(() => undefined)
    if (decoded && decoded.byteLength > 0) return recordDecodedBytes(item, decoded, sources)
  }
  const local = await localFile(item, sources.localServer)
  if (local) {
    const localBytes = await readLocalBytes(local)
    if (localBytes) return recordDecodedBytes(item, localBytes, sources)
    return local
  }
  return recordDecodedBytes(item, await readServerFile(item, sources), sources)
}

export async function resolveImageSource(
  item: MediaItem,
  sources: MediaSources,
  options?: PngPrecompositeOptions,
): Promise<string | Uint8Array> {
  const raw = await resolveRawImageSource(item, sources)
  if (raw instanceof Uint8Array) {
    return precompositePngForTerminal(raw, {
      variant: options?.variant ?? "tile",
      bgMode: options?.bgMode,
      bgRgb: options?.bgRgb,
      maxWidth: options?.maxWidth,
      maxHeight: options?.maxHeight,
      cacheKeyHash: options?.cacheKeyHash,
    })
  }
  return raw
}

async function readLocalBytes(filePath: string): Promise<Uint8Array | undefined> {
  try {
    const buf = await readFile(expandHomePath(filePath))
    return buf.byteLength > 0 ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : undefined
  } catch {
    return undefined
  }
}

async function localFile(item: MediaItem, localServer: boolean) {
  if (item.path) {
    const expanded = expandHomePath(item.path)
    if (await fileExists(expanded)) return expanded
  }
  const baseDir = item.location?.directory
  const uri = /^file:/i.test(item.uri) || extractLocalFilePath(item.uri, { baseDir }) ? item.uri : item.source
  const file = localServer && uri ? extractLocalFilePath(uri, { baseDir }) : undefined
  return file && (await fileExists(file)) ? file : undefined
}

async function readMedia(item: MediaItem, sources: MediaSources) {
  if (sources.media) {
    const viaClient = await sources.media.read(item.uri).catch(() => undefined)
    if (viaClient && viaClient.byteLength > 0) return viaClient
  }
  const hash = mediaHashFromUri(item.uri)
  if (hash) return fetchDshInProcessBytes(hash)
  throw new Error(`无法读取媒体引用: ${item.uri}`)
}

export async function serverFileExists(file: string, location: LocationRef, sources: MediaSources) {
  const expanded = expandHomePath(file)
  if (sources.localServer)
    return stat(expanded).then(
      (info) => info.isFile(),
      () => false,
    )
  const relative = locationPath(expanded, location.directory)
  if (relative === undefined || !sources.listFiles) return false
  const name = path.posix.basename(relative)
  const entries = await sources
    .listFiles({ path: path.posix.dirname(relative), location })
    .catch((error) => (isFileNotFoundError(error) ? [] : Promise.reject(error)))
  return entries.some((entry) => entry.type === "file" && pathFlavor(location.directory).basename(entry.path) === name)
}

async function readServerFile(item: MediaItem, sources: MediaSources) {
  if (isDshLocalUrl(item.uri)) {
    return fetchDshInProcessBytes(item.uri)
  }
  if (isExternalHttpUrl(item.uri)) {
    return fetchExternalImageBytes(item.uri)
  }
  const localPath = sources.localServer
    ? extractLocalFilePath(item.uri, { baseDir: item.location?.directory })
    : undefined
  if (localPath) {
    const bytes = await readLocalBytes(localPath)
    if (bytes) return bytes
  }
  const url = URL.parse(item.uri)
  const location = item.location
  if (url?.protocol !== "file:" || url.host || !location || !sources.readFile)
    throw new Error(`无法从当前终端读取 ${item.uri}`)
  const pathname = decodeURIComponent(url.pathname)
  const normalizedPathname = /^\/~(?:\/|$)/.test(pathname)
    ? expandHomePath(pathname.slice(1))
    : /^\/[a-z]:\//i.test(pathname)
      ? pathname.slice(1)
      : pathname
  const relative = locationPath(normalizedPathname, location.directory)
  if (relative === undefined) throw new Error(`${item.uri} 超出工作目录 ${location.directory}`)
  return sources.readFile({ path: relative, location })
}
