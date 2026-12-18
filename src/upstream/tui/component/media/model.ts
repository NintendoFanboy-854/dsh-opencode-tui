import { mediaHashFromUri, type LocationRef, type PromptAttachment, type SessionMessageInfo } from "@opencode/client"
import path from "node:path"
import { deduplicateVisibleImages } from "../../prompt/attachment"
import { isDshLocalUrl, isLocalFilesystemPath } from "../../util/media"
import { toolDisplayContent } from "../../util/tool-display"

export type MediaItem = Readonly<{
  /** Stable for the same message and position, so a clicked item can be found again in a recollected gallery. */
  id: string
  kind: "image" | "video" | "other"
  mime: string
  /** A `data:` URI, `media:<hash>` ref, `http://dsh.local/...`, or `file://` / local path. */
  uri: string
  name?: string
  /** An absolute path on this terminal's machine, such as a composer draft's file. Preferred when it exists. */
  path?: string
  /** The `file://` URL of the file on the server's machine that a sent attachment's `uri` holds a copy of. */
  source?: string
  /** The Location a `file://` uri lies in, so a remote server can still read it. */
  location?: LocationRef
}>

export const MEDIA_EXTENSIONS: Record<string, string> = {
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
}

const PLAYABLE = Object.values(MEDIA_EXTENSIONS).filter((mime) => mime.startsWith("video/"))
const PLAYABLE_EXTENSION = /\.(?:mp4|mov|m4v)/i

export function mediaMime(name: string, flavor = path): string | undefined {
  return MEDIA_EXTENSIONS[flavor.extname(name).toLowerCase()]
}

/** The kind from the mime type, or from the name's extension when the mime type is missing or generic. */
export function mediaKind(mime: string, name?: string): MediaItem["kind"] {
  const type = mime.toLowerCase()
  if (type.startsWith("image/")) return "image"
  if (type.startsWith("video/")) return "video"
  if (type && type !== "application/octet-stream") return "other"
  const sniffed = name && mediaMime(name)
  return sniffed ? mediaKind(sniffed) : "other"
}

/** Whether `<video>` can open the container: MP4, MOV, or M4V. The codec inside is only known once it opens. */
export function isPlayableVideo(item: Pick<MediaItem, "kind" | "mime" | "name" | "path">) {
  return (
    item.kind === "video" &&
    [item.mime.toLowerCase(), mediaMime(item.path ?? item.name ?? "")].some((mime) => mime && PLAYABLE.includes(mime))
  )
}

export type MentionedFiles = Readonly<{
  /** This machine's home directory, for `~/` paths, when the server runs here. */
  home?: string
  /** Whether a server file exists. Read while collecting, so it may be a reactive read that starts a check. */
  exists: (file: string, location: LocationRef) => boolean
}>

function isCollectibleToolMediaUri(uri: string, localServer: boolean): boolean {
  const trimmed = uri.trim()
  if (!trimmed) return false
  if (trimmed.startsWith("data:")) return !trimmed.endsWith(",")
  if (mediaHashFromUri(trimmed)) return true
  if (isDshLocalUrl(trimmed)) return true
  if (/^file:/i.test(trimmed)) return true
  if (localServer && isLocalFilesystemPath(trimmed)) return true
  return false
}

export function collectSessionMedia(
  messages: readonly SessionMessageInfo[],
  location?: LocationRef,
  mentioned?: MentionedFiles,
  localServer = true,
): MediaItem[] {
  return messages.flatMap((message): MediaItem[] => {
    if (message.type === "user") {
      const files: readonly PromptAttachment[] = message.files ?? []
      return deduplicateVisibleImages(files).flatMap((file) =>
        item(
          `${message.id}:file:${files.indexOf(file)}`,
          file.mime,
          "uri" in file ? file.uri : `data:${file.mime};base64,${file.data}`,
          file.name,
          file.source?.type === "uri" && /^file:/i.test(file.source.uri) ? file.source.uri : undefined,
        ),
      )
    }
    if (message.type === "assistant") {
      const texts = message.content.filter((part) => part.type === "text")
      const named = new Set<string>()
      return message.content.flatMap((part): MediaItem[] => {
        if (part.type === "text") {
          if (!location || !mentioned || message.time.completed === undefined) return []
          return mentionedVideos(part.text, location.directory, mentioned.home).flatMap((video, index): MediaItem[] => {
            if (named.has(video.file)) return []
            named.add(video.file)
            if (!mentioned.exists(video.file, location)) return []
            const id = `${message.id}:text:${texts.indexOf(part)}:${index}`
            const name = pathFlavor(video.file).basename(video.file)
            return [{ id, kind: "video", mime: video.mime, uri: fileURL(video.file), name, location }]
          })
        }
        if (part.type !== "tool") return []
        return toolDisplayContent(part.state).flatMap((content, index) =>
          content.type === "file" && isCollectibleToolMediaUri(content.uri, localServer)
            ? item(`${message.id}:tool:${part.id}:${index}`, content.mime, content.uri, content.name ?? undefined)
            : [],
        )
      })
    }
    if (message.type !== "synthetic") return []
    const metadata = message.metadata
    if (metadata?.source !== "experimental_image_generate" || metadata.state !== "completed") return []
    const file = /Saved image: (.+) \([^()\r\n]+\)\./.exec(message.text)?.[1]
    if (!file || !/^(?:\/|[a-z]:[\\/])/i.test(file)) return []
    if (!localServer && (!location || locationPath(file, location.directory) === undefined)) return []
    return [
      {
        id: `${message.id}:generated`,
        kind: "image",
        mime: mediaMime(file) ?? "image/png",
        uri: fileURL(file),
        name: pathFlavor(file).basename(file),
        location,
      },
    ]
  })
}

const SPAN =
  /`([^`\n]+)`|(?<![\p{L}\p{N}_])"([^"\n]+)"(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])'([^'\n]+)'(?![\p{L}\p{N}_])|\[[^[\]\n]*\]\((?:<([^<>\n]+)>|([^()\n]*(?:\([^()\n]*\)[^()\n]*)*))\)/u
const WORD = /\(?((?:[^\s`"'()[\]<>]|\([^\s`"'()[\]<>]*\))+)\)?/gu
const MENTION = new RegExp(`${SPAN.source}|${WORD.source}`, "gu")

export function mentionedVideos(text: string, directory: string, home?: string) {
  const flavor = pathFlavor(directory)
  const files = text
    .split("\n")
    .filter((line) => PLAYABLE_EXTENSION.test(line))
    .flatMap(mentions)
    .flatMap((mention) => {
      const file = mentionPath(mention, flavor, home)
      return file ? [flavor.resolve(directory, file)] : []
    })
  return [...new Set(files)].flatMap((file) => {
    const mime = mediaMime(file, flavor)
    return mime && PLAYABLE.includes(mime) && !file.startsWith("\\\\") ? [{ file, mime }] : []
  })
}

export function pathFlavor(directory: string) {
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(directory) ? path.win32 : path.posix
}

export function locationPath(file: string, directory: string) {
  const flavor = pathFlavor(directory)
  const relative = flavor.relative(directory, file)
  if (!relative || relative === ".." || relative.startsWith(`..${flavor.sep}`) || flavor.isAbsolute(relative))
    return undefined
  return relative.replaceAll(flavor.sep, "/")
}

function mentions(line: string) {
  return [...line.matchAll(MENTION)].flatMap((match) => {
    const target = (match[4] ?? match[5]?.replace(/\s"[^"\n]*"$/, ""))?.trim()
    if (target !== undefined) return [/^file:/i.test(target) ? target : (decode(target) ?? target)]
    const span = (match[1] ?? match[2] ?? match[3] ?? match[6]).trim()
    if (!/\s/.test(span)) return [word(span)]
    return [span, ...[...span.matchAll(WORD)].map((part) => word(part[1]))]
  })
}

function word(text: string) {
  const bare = text.replace(/(?<![.,;:!?。、，．；：！？…])[.,;:!?。、，．；：！？…]+$/u, "")
  return bare
    .replace(/(?<!\*)\*+$/, "")
    .replace(/^\*+(?=[^*/.\\])/, "")
    .replace(/^[\w-]+=/, "")
}

function mentionPath(mention: string, flavor: typeof path.posix, home?: string) {
  const file = /[*?]/.test(mention) ? undefined : /^file:/i.test(mention) ? fileURLPath(mention) : mention
  if (!file || /^[\\/]{2}/.test(file)) return undefined
  if (/^[a-z]:[\\/]/i.test(file)) return flavor === path.win32 ? file : undefined
  if (/^[a-z][a-z\d+.-]*:/i.test(file)) return undefined
  if (/^~[\\/]/.test(file)) return home && flavor.join(home, file.slice(2))
  return file
}

function fileURLPath(mention: string) {
  const url = URL.parse(mention)
  if (url?.protocol !== "file:" || url.hash || url.host) return undefined
  return decode(url.pathname)?.replace(/^\/(?=[a-z]:\/)/i, "")
}

function decode(text: string) {
  try {
    return decodeURIComponent(text)
  } catch {
    return undefined
  }
}

function fileURL(file: string) {
  const url = new URL("file:///")
  url.pathname = file.replaceAll("%", "%25").replaceAll("\\", pathFlavor(file) === path.win32 ? "/" : "%5C")
  return url.href
}

export function viewerMedia(items: readonly MediaItem[], item?: MediaItem) {
  const seen = new Map<string, number>()
  const unique = items.filter((entry) => {
    const key = mediaSource(entry)
    if (seen.has(key)) return false
    seen.set(key, seen.size)
    return true
  })
  return { items: unique, index: item ? (seen.get(mediaSource(item)) ?? 0) : unique.length - 1 }
}

const KIND_NAMES = { image: "图片", video: "视频", other: "文件" }

export function mediaName(item: Pick<MediaItem, "name" | "kind">) {
  return (item.name && pathFlavor(item.name).basename(item.name)) || KIND_NAMES[item.kind]
}

export function mediaPath(item: Pick<MediaItem, "path" | "uri" | "source">) {
  if (item.path) return item.path
  const url = URL.parse(/^file:/i.test(item.uri) ? item.uri : (item.source ?? ""))
  if (url?.protocol !== "file:") return undefined
  const pathname = decode(url.pathname) ?? url.pathname
  if (url.host) return `\\\\${url.host}${pathname.replaceAll("/", "\\")}`
  if (/^\/[a-z]:\//i.test(pathname)) return pathname.slice(1).replaceAll("/", "\\")
  return pathname
}

export function mediaFileKey(item: Pick<MediaItem, "path" | "uri" | "source">) {
  return mediaPath(item)?.replace(/^[a-z]:/, (drive) => drive.toUpperCase())
}

function mediaSource(item: MediaItem) {
  return mediaFileKey({ uri: item.uri, source: item.source }) ?? item.uri
}

function item(id: string, mime: string, uri: string, name?: string, source?: string): MediaItem[] {
  const kind = mediaKind(mime, name)
  return kind === "other" ? [] : [{ id, kind, mime, uri, name, source }]
}
