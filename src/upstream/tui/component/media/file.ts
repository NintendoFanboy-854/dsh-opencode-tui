import { isFileNotFoundError, mediaHashFromUri, type LocationRef } from "@opencode/client"
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  decodeDataUriBytes,
  decodeUniversalImageUri,
  extractLocalFilePath,
  fetchDshInProcessBytes,
  isDshLocalUrl,
  shouldResolveToBytes,
} from "../../util/media"
import { locationPath, MEDIA_EXTENSIONS, mediaMime, pathFlavor, type MediaItem } from "./model"

/**
 * Content-addressed files under `directory`, named `<sha256><extension>`. Each is written once to a temporary name and
 * renamed into place, so a reader never opens a partial file; concurrent writes of the same file share one write.
 * Creating them prunes the directory in the background (see `pruneMediaFiles`); a read waits for that to finish.
 */
const fileExists = (p: string) =>
  stat(p).then(
    (info) => info.isFile(),
    () => false,
  )

export function createMediaFiles(directory: string, limits = MEDIA_FILE_LIMITS) {
  const inflight = new Map<string, Promise<string>>()
  const pruned = pruneMediaFiles(directory, limits).catch(() => {})

  function ensure(hash: string, extension: string, bytes: () => Promise<Uint8Array>) {
    const file = path.join(directory, hash + extension)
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
      ensure(createHash("sha256").update(bytes).digest("hex"), extension, () => Promise.resolve(bytes)),
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

export const MEDIA_FILE_LIMITS = {
  /** A file unused for this long goes. */
  unusedMs: 7 * DAY_MS,
  /** Then the least recently used go until the rest fit. */
  bytes: 2 * 1024 * 1024 * 1024,
  /** A temporary file this old is left over from a write that never finished; a younger one may be being written. */
  temporaryMs: DAY_MS,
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
 * Decodes `media:<sha256>`, `http(s)://dsh.local/...`, `file:///...` / local paths, and `data:image/...;base64,...`
 * directly to `Uint8Array` (falling back to remote server file read if not local) for `<image>`.
 */
export async function resolveImageSource(item: MediaItem, sources: MediaSources): Promise<string | Uint8Array> {
  if (item.path) {
    const directBytes = await readLocalBytes(item.path)
    if (directBytes) return directBytes
  }
  if (shouldResolveToBytes(item.uri)) {
    const decoded = await decodeUniversalImageUri(item.uri, {
      media: sources.media,
      pathHint: item.path,
      sourceUriHint: sources.localServer ? item.source : undefined,
    }).catch(() => undefined)
    if (decoded && decoded.byteLength > 0) return decoded
  }
  const local = await localFile(item, sources.localServer)
  if (local) {
    const localBytes = await readLocalBytes(local)
    if (localBytes) return localBytes
    return local
  }
  return readServerFile(item, sources)
}

async function readLocalBytes(filePath: string): Promise<Uint8Array | undefined> {
  try {
    const buf = await readFile(filePath)
    return buf.byteLength > 0 ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : undefined
  } catch {
    return undefined
  }
}

async function localFile(item: MediaItem, localServer: boolean) {
  if (item.path && (await fileExists(item.path))) return item.path
  const uri = /^file:/i.test(item.uri) || extractLocalFilePath(item.uri) ? item.uri : item.source
  const file = localServer && uri ? extractLocalFilePath(uri) : undefined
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
  if (sources.localServer)
    return stat(file).then(
      (info) => info.isFile(),
      () => false,
    )
  const relative = locationPath(file, location.directory)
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
  const localPath = sources.localServer ? extractLocalFilePath(item.uri) : undefined
  if (localPath) {
    const bytes = await readLocalBytes(localPath)
    if (bytes) return bytes
  }
  const url = URL.parse(item.uri)
  const location = item.location
  if (url?.protocol !== "file:" || url.host || !location || !sources.readFile)
    throw new Error(`无法从当前终端读取 ${item.uri}`)
  const pathname = decodeURIComponent(url.pathname)
  const relative = locationPath(/^\/[a-z]:\//i.test(pathname) ? pathname.slice(1) : pathname, location.directory)
  if (relative === undefined) throw new Error(`${item.uri} 超出工作目录 ${location.directory}`)
  return sources.readFile({ path: relative, location })
}
