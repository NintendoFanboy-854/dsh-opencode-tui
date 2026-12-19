import { mediaHashFromUri, type LocationRef, type PromptAttachment, type SessionMessageInfo } from "@opencode/client"
import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import path from "node:path"
import { deduplicateVisibleImages } from "../../prompt/attachment"
import {
  decodeDataUriBytes,
  expandHomePath,
  isDshLocalUrl,
  isExternalHttpUrl,
  isLocalFilesystemPath,
  resolveHomeDir,
} from "../../util/media"
import { toolDisplayContent, toolDisplayMetadata } from "../../util/tool-display"

export const READ_INSPECTION_TOOLS = /^(?:read|fs_read|read_file|view|view_file|file_read)$/i

export function isReadInspectionToolPart(part: { readonly name: string; readonly state?: unknown }): boolean {
  const metadata = toolDisplayMetadata(part.state)
  if (typeof metadata.isInspection === "boolean") return metadata.isInspection
  if (READ_INSPECTION_TOOLS.test(part.name.trim())) return true
  const dshToolName = metadata.dshToolName
  return typeof dshToolName === "string" && READ_INSPECTION_TOOLS.test(dshToolName.trim())
}

export type MediaItem = Readonly<{
  /** Stable for the same message and position, so a clicked item can be found again in a recollected gallery. */
  id: string
  kind: "image" | "video" | "other"
  mime: string
  /** A `data:` URI, `media:<hash>` ref, `http://dsh.local/...`, external `http(s)://`, or `file://` / local path. */
  uri: string
  name?: string
  /** An absolute path on this terminal's machine, such as a composer draft's file. Preferred when it exists. */
  path?: string
  /** The `file://` URL of the file on the server's machine that a sent attachment's `uri` holds a copy of. */
  source?: string
  /** The Location a `file://` uri lies in, so a remote server can still read it. */
  location?: LocationRef
  /** Effective display width in pixels (post-EXIF orientation). */
  width?: number
  /** Effective display height in pixels (post-EXIF orientation). */
  height?: number
  /** EXIF orientation tag (1..8) when present. */
  orientation?: number
}>

export const MEDIA_EXTENSIONS: Record<string, string> = {
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|webp|gif|bmp)(?:$|[?#\s"'`)\]>])/i
const IMAGE_PATH_EXTENSION = /\.(?:png|jpe?g|webp|gif|bmp)$/i
const PLAYABLE = Object.values(MEDIA_EXTENSIONS).filter((mime) => mime.startsWith("video/"))
const PLAYABLE_EXTENSION = /\.(?:mp4|mov|m4v)/i

export function mediaMime(name: string, flavor = path): string | undefined {
  const clean = name.split(/[?#]/, 1)[0] ?? name
  return MEDIA_EXTENSIONS[flavor.extname(clean).toLowerCase()]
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

export type ParsedLineImageMatch = Readonly<{
  start: number
  end: number
  alt: string
  target: string
  syntax: "embed" | "link"
}>

export type MarkdownImageOccurrence = Readonly<{
  index: number
  alt: string
  target: string
  syntax: "embed" | "link"
  start: number
  end: number
}>

export type MarkdownMediaBlock =
  | Readonly<{ kind: "markdown"; content: string }>
  | Readonly<{
      kind: "images"
      uris: readonly string[]
      occurrenceIndices: readonly number[]
      fallbackContent: string
    }>

function isCollectibleToolMediaUri(uri: string, localServer: boolean): boolean {
  const trimmed = uri.trim()
  if (!trimmed) return false
  if (trimmed.startsWith("data:")) return !trimmed.endsWith(",")
  if (mediaHashFromUri(trimmed)) return true
  if (isDshLocalUrl(trimmed)) return true
  if (isExternalHttpUrl(trimmed)) return true
  if (/^file:/i.test(trimmed)) return true
  if (localServer && isLocalFilesystemPath(trimmed)) return true
  return false
}

function isExistingLocalRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath, { throwIfNoEntry: false })?.isFile() === true
  } catch {
    return false
  }
}

function matchFenceOpen(line: string): { char: "`" | "~"; length: number } | undefined {
  const match = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
  if (!match) return undefined
  const fence = match[1]!
  const info = match[2] ?? ""
  const char = fence[0] as "`" | "~"
  if (char === "`" && info.includes("`")) return undefined
  return { char, length: fence.length }
}

function isFenceClose(line: string, open: { char: "`" | "~"; length: number }): boolean {
  const match = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
  if (!match) return false
  const fence = match[1]!
  return fence[0] === open.char && fence.length >= open.length
}

function skipInlineCodeSpan(line: string, start: number): number {
  let ticks = 0
  while (start + ticks < line.length && line[start + ticks] === "`") ticks++
  let cursor = start + ticks
  while (cursor < line.length) {
    if (line[cursor] === "`") {
      let run = 0
      while (cursor + run < line.length && line[cursor + run] === "`") run++
      if (run === ticks) return cursor + run
      cursor += run
      continue
    }
    cursor++
  }
  return start + ticks
}

function scanBracketLabel(line: string, openBracketIndex: number): number | undefined {
  let depth = 1
  let i = openBracketIndex + 1
  while (i < line.length) {
    const ch = line[i]
    if (ch === "\\" && i + 1 < line.length) {
      i += 2
      continue
    }
    if (ch === "`") {
      i = skipInlineCodeSpan(line, i)
      continue
    }
    if (ch === "[") {
      depth++
      i++
      continue
    }
    if (ch === "]") {
      depth--
      if (depth === 0) return i
      i++
      continue
    }
    i++
  }
  return undefined
}

function scanParenDestination(
  line: string,
  openParenIndex: number,
): { target: string; closeParenIndex: number } | undefined {
  let i = openParenIndex + 1
  while (i < line.length && (line[i] === " " || line[i] === "\t")) i++
  if (i >= line.length) return undefined

  let target = ""
  if (line[i] === "<") {
    i++
    const start = i
    while (i < line.length && line[i] !== ">") {
      if (line[i] === "\\" && i + 1 < line.length) {
        i += 2
        continue
      }
      if (line[i] === "<") return undefined
      i++
    }
    if (i >= line.length || line[i] !== ">") return undefined
    target = line.slice(start, i).trim()
    i++
  } else {
    const start = i
    let parenDepth = 0
    while (i < line.length) {
      const ch = line[i]
      if (ch === "\\" && i + 1 < line.length) {
        i += 2
        continue
      }
      if (ch === "(") {
        parenDepth++
        i++
        continue
      }
      if (ch === ")") {
        if (parenDepth === 0) break
        parenDepth--
        i++
        continue
      }
      if ((ch === " " || ch === "\t") && parenDepth === 0) break
      i++
    }
    if (parenDepth !== 0) return undefined
    target = line.slice(start, i).trim()
  }

  if (!target) return undefined

  const wsStart = i
  while (i < line.length && (line[i] === " " || line[i] === "\t")) i++
  if (i < line.length && line[i] !== ")") {
    const quote = line[i]
    if (i === wsStart || (quote !== '"' && quote !== "'" && quote !== "(")) return undefined
    const closeQuote = quote === "(" ? ")" : quote
    i++
    while (i < line.length && line[i] !== closeQuote) {
      if (line[i] === "\\" && i + 1 < line.length) {
        i += 2
        continue
      }
      i++
    }
    if (i >= line.length || line[i] !== closeQuote) return undefined
    i++
    while (i < line.length && (line[i] === " " || line[i] === "\t")) i++
  }

  if (i >= line.length || line[i] !== ")") return undefined
  return { target, closeParenIndex: i }
}

function cleanMarkdownAlt(rawLabel: string): string {
  return rawLabel
    .replace(/\\([[\]()!*_`])/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
}

export function isImageLinkTarget(rawTarget: string): boolean {
  const trimmed = rawTarget.trim()
  if (!trimmed) return false
  if (mediaHashFromUri(trimmed)) return true
  if (/^data:image\//i.test(trimmed)) return !trimmed.endsWith(",")
  if (isDshLocalUrl(trimmed)) {
    const pathname = URL.parse(trimmed)?.pathname ?? trimmed
    return /^\/api\/(?:dsh|experimental)\/media\//i.test(pathname) || IMAGE_PATH_EXTENSION.test(pathname)
  }
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? trimmed
  return IMAGE_PATH_EXTENSION.test(withoutQuery)
}

export function parseLineMarkdownImages(line: string): ParsedLineImageMatch[] {
  const matches: ParsedLineImageMatch[] = []
  let i = 0
  while (i < line.length) {
    if (line[i] === "\\" && i + 1 < line.length) {
      i += 2
      continue
    }
    if (line[i] === "`") {
      i = skipInlineCodeSpan(line, i)
      continue
    }
    const isBang = line[i] === "!" && line[i + 1] === "["
    const isLink = !isBang && line[i] === "["
    if (isBang || isLink) {
      const openBracket = isBang ? i + 1 : i
      const closeBracket = scanBracketLabel(line, openBracket)
      if (closeBracket !== undefined && line[closeBracket + 1] === "(") {
        const dest = scanParenDestination(line, closeBracket + 1)
        if (dest) {
          const rawLabel = line.slice(openBracket + 1, closeBracket)
          if (isBang) {
            matches.push({
              start: i,
              end: dest.closeParenIndex + 1,
              alt: cleanMarkdownAlt(rawLabel),
              target: dest.target,
              syntax: "embed",
            })
            i = dest.closeParenIndex + 1
            continue
          }
          const nested = parseLineMarkdownImages(rawLabel)
          if (nested.length > 0) {
            const stripped = maskSpans(rawLabel, nested).trim()
            if (stripped === "") {
              for (const inner of nested) {
                matches.push({
                  start: i,
                  end: dest.closeParenIndex + 1,
                  alt: inner.alt,
                  target: inner.target,
                  syntax: inner.syntax,
                })
              }
              i = dest.closeParenIndex + 1
              continue
            }
            i = openBracket + 1
            continue
          }
          if (isImageLinkTarget(dest.target)) {
            matches.push({
              start: i,
              end: dest.closeParenIndex + 1,
              alt: cleanMarkdownAlt(rawLabel),
              target: dest.target,
              syntax: "link",
            })
          }
          i = dest.closeParenIndex + 1
          continue
        }
      }
    }
    i++
  }
  return matches
}

function maskSpans(line: string, spans: readonly { start: number; end: number }[]): string {
  if (spans.length === 0) return line
  const chars = Array.from(line)
  let cursor = 0
  let out = ""
  for (const span of spans) {
    if (span.start > cursor) out += line.slice(cursor, span.start)
    if (span.end > cursor) {
      out += " "
      cursor = Math.max(cursor, span.end)
    }
  }
  if (cursor < line.length && chars.length >= 0) out += line.slice(cursor)
  return out
}

function classifyStandaloneImageLine(
  line: string,
  matches: readonly ParsedLineImageMatch[],
): { type: "pure" } | { type: "numbered"; prefix: string } | { type: "prose" } {
  if (matches.length === 0) return { type: "prose" }
  const uniqueSpans: { start: number; end: number }[] = []
  for (const match of matches) {
    const last = uniqueSpans.at(-1)
    if (last && last.start === match.start && last.end === match.end) continue
    uniqueSpans.push({ start: match.start, end: match.end })
  }
  const leading = line.slice(0, uniqueSpans[0]!.start)
  for (let idx = 0; idx < uniqueSpans.length; idx++) {
    const current = uniqueSpans[idx]!
    const nextStart = idx + 1 < uniqueSpans.length ? uniqueSpans[idx + 1]!.start : line.length
    if (line.slice(current.end, nextStart).trim() !== "") {
      return { type: "prose" }
    }
  }
  if (/^\s*(?:>\s*)?(?:[-*+]\s+)?$/.test(leading)) {
    return { type: "pure" }
  }
  const numbered = /^(\s*\d+[.)]\s+)$/.exec(leading)
  if (numbered?.[1]) {
    return { type: "numbered", prefix: numbered[1] }
  }
  return { type: "prose" }
}

function analyzeMarkdownTextMedia(text: string): {
  occurrences: MarkdownImageOccurrence[]
  maskedProseLines: string[]
  blocks: MarkdownMediaBlock[]
} {
  const occurrences: MarkdownImageOccurrence[] = []
  const maskedProseLines: string[] = []
  const blocks: MarkdownMediaBlock[] = []
  const lines = text.split("\n")

  let openFence: { char: "`" | "~"; length: number } | undefined
  let mdLines: string[] = []
  let pendingInlineOccs: MarkdownImageOccurrence[] = []
  let activeImageBlock:
    | {
        uris: string[]
        occurrenceIndices: number[]
        rawLines: string[]
        trailingBlanks: string[]
      }
    | undefined

  const flushMdLines = () => {
    const content = mdLines.join("\n").trim()
    mdLines = []
    if (content.length > 0) {
      blocks.push({ kind: "markdown", content })
    }
  }

  const flushInlineOccs = () => {
    if (pendingInlineOccs.length === 0) return
    flushMdLines()
    blocks.push({
      kind: "images",
      uris: pendingInlineOccs.map((occ) => occ.target),
      occurrenceIndices: pendingInlineOccs.map((occ) => occ.index),
      fallbackContent: "",
    })
    pendingInlineOccs = []
  }

  const flushActiveImageBlock = () => {
    if (!activeImageBlock) return
    blocks.push({
      kind: "images",
      uris: activeImageBlock.uris,
      occurrenceIndices: activeImageBlock.occurrenceIndices,
      fallbackContent: activeImageBlock.rawLines.join("\n").trim(),
    })
    activeImageBlock = undefined
  }

  for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    if (openFence) {
      if (isFenceClose(line, openFence)) openFence = undefined
      mdLines.push(line)
      continue
    }

    const fence = matchFenceOpen(line)
    if (fence) {
      flushActiveImageBlock()
      flushInlineOccs()
      openFence = fence
      mdLines.push(line)
      continue
    }

    if (line.trim() === "") {
      if (activeImageBlock) {
        activeImageBlock.trailingBlanks.push("")
      } else if (pendingInlineOccs.length > 0) {
        flushInlineOccs()
      } else if (mdLines.length > 0) {
        mdLines.push("")
      }
      continue
    }

    const matches = parseLineMarkdownImages(line)
    const lineOccs = matches.map((match) => {
      const occ: MarkdownImageOccurrence = {
        index: occurrences.length,
        alt: match.alt,
        target: match.target,
        syntax: match.syntax,
        start: match.start,
        end: match.end,
      }
      occurrences.push(occ)
      return occ
    })
    maskedProseLines.push(maskSpans(line, matches))

    const classification = classifyStandaloneImageLine(line, matches)
    if (classification.type === "pure") {
      if (pendingInlineOccs.length > 0) flushInlineOccs()
      else flushMdLines()

      if (activeImageBlock) {
        activeImageBlock.uris.push(...lineOccs.map((occ) => occ.target))
        activeImageBlock.occurrenceIndices.push(...lineOccs.map((occ) => occ.index))
        if (activeImageBlock.trailingBlanks.length > 0) {
          activeImageBlock.rawLines.push(...activeImageBlock.trailingBlanks)
          activeImageBlock.trailingBlanks = []
        }
        activeImageBlock.rawLines.push(line)
      } else {
        activeImageBlock = {
          uris: lineOccs.map((occ) => occ.target),
          occurrenceIndices: lineOccs.map((occ) => occ.index),
          rawLines: [line],
          trailingBlanks: [],
        }
      }
      continue
    }

    if (classification.type === "numbered") {
      flushActiveImageBlock()
      flushInlineOccs()
      const labelText = lineOccs
        .map((occ) => occ.alt)
        .filter(Boolean)
        .join(" · ")
      if (labelText) {
        mdLines.push(`${classification.prefix}${labelText}`)
      }
      flushMdLines()
      blocks.push({
        kind: "images",
        uris: lineOccs.map((occ) => occ.target),
        occurrenceIndices: lineOccs.map((occ) => occ.index),
        fallbackContent: line.trim(),
      })
      continue
    }

    flushActiveImageBlock()
    mdLines.push(line)
    if (lineOccs.length > 0) {
      pendingInlineOccs.push(...lineOccs)
    }
  }

  flushActiveImageBlock()
  flushInlineOccs()
  flushMdLines()

  return { occurrences, maskedProseLines, blocks }
}

export function parseMarkdownMediaBlocks(text: string): MarkdownMediaBlock[] {
  return analyzeMarkdownTextMedia(text).blocks
}

function resolveMarkdownOccurrenceMediaItem(
  occ: MarkdownImageOccurrence,
  id: string,
  location: LocationRef | undefined,
  home: string,
  localServer: boolean,
): MediaItem | undefined {
  const raw = occ.target.trim()
  if (!raw) return undefined

  if (/^data:/i.test(raw)) {
    if (!/^data:image\//i.test(raw) || raw.endsWith(",")) return undefined
    const mime = /^data:(image\/[^;,]+)/i.exec(raw)?.[1]?.toLowerCase() ?? "image/png"
    return {
      id,
      kind: "image",
      mime,
      uri: raw,
      name: occ.alt || "图片",
    }
  }

  const hash = mediaHashFromUri(raw)
  if (hash) {
    return {
      id,
      kind: "image",
      mime: "image/png",
      uri: raw,
      name: occ.alt || hash.slice(0, 12),
    }
  }

  if (isDshLocalUrl(raw)) {
    const pathname = URL.parse(raw)?.pathname ?? ""
    const mime = mediaMime(pathname, path.posix) ?? "image/png"
    const base = decode(path.posix.basename(pathname)) ?? path.posix.basename(pathname)
    return {
      id,
      kind: "image",
      mime,
      uri: raw,
      name: occ.alt || base || "图片",
    }
  }

  if (isExternalHttpUrl(raw)) {
    const pathname = URL.parse(raw)?.pathname ?? ""
    const mime = mediaMime(pathname, path.posix) ?? "image/png"
    const rawBase = path.posix.basename(pathname)
    const base = (decode(rawBase) ?? rawBase).trim()
    return {
      id,
      kind: "image",
      mime,
      uri: raw,
      name: occ.alt || (base && base !== "/" ? base : "图片"),
    }
  }

  if (!/^file:/i.test(raw) && !/^[a-z]:[\\/]/i.test(raw) && /^[a-z][a-z\d+.-]*:/i.test(raw)) {
    return undefined
  }

  const baseDir = location?.directory || process.cwd()
  const flavor = pathFlavor(baseDir)
  let resolvedFile: string | undefined

  if (/^file:/i.test(raw)) {
    const tildeInFileUrl = /^file:\/\/\/?(~(?:[\\/].*)?)$/i.exec(raw)?.[1]
    if (tildeInFileUrl) {
      const decodedTilde = decode(tildeInFileUrl) ?? tildeInFileUrl
      resolvedFile = decodedTilde === "~" ? home : home ? flavor.join(home, decodedTilde.slice(2)) : undefined
    } else {
      resolvedFile = fileURLPath(raw)
      if (resolvedFile && /^\/~(?:\/|$)/.test(resolvedFile) && home) {
        resolvedFile = resolvedFile === "/~" ? home : flavor.join(home, resolvedFile.slice(3))
      }
    }
  } else if (raw === "~" || /^~[\\/]/.test(raw)) {
    resolvedFile = home ? (raw === "~" ? home : flavor.join(home, raw.slice(2))) : undefined
  } else {
    const cleanRaw = localServer && isExistingLocalRegularFile(flavor.resolve(baseDir, raw))
      ? raw
      : (raw.split(/[?#]/, 1)[0] ?? raw)
    const literal = flavor.resolve(baseDir, cleanRaw)
    if (localServer && !isExistingLocalRegularFile(literal) && /%[0-9a-f]{2}/i.test(cleanRaw)) {
      const decodedRaw = decode(cleanRaw)
      resolvedFile = decodedRaw ? flavor.resolve(baseDir, decodedRaw) : literal
    } else {
      resolvedFile = literal
    }
  }

  if (!resolvedFile || resolvedFile.startsWith("\\\\")) return undefined
  if (!localServer && (!location || locationPath(resolvedFile, location.directory) === undefined)) {
    return undefined
  }

  const mime = mediaMime(resolvedFile, flavor) ?? (occ.syntax === "embed" ? "image/png" : undefined)
  if (!mime || !mime.startsWith("image/")) return undefined

  return {
    id,
    kind: "image",
    mime,
    uri: fileURL(resolvedFile),
    path: localServer ? resolvedFile : undefined,
    name: occ.alt || flavor.basename(resolvedFile),
    location,
  }
}

function extractToolInputImagePaths(
  state: unknown,
  baseDir: string,
  home: string,
): string[] {
  if (!state || typeof state !== "object" || !("input" in state)) return []
  const input = (state as { input?: unknown }).input
  if (!input || typeof input !== "object" || Array.isArray(input)) return []
  const rec = input as Record<string, unknown>
  const rawPaths: string[] = []

  if (Array.isArray(rec.files)) {
    for (const entry of rec.files) {
      if (typeof entry === "string") rawPaths.push(entry)
      else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const entryRec = entry as Record<string, unknown>
        const p = entryRec.path ?? entryRec.filePath ?? entryRec.file_path
        if (typeof p === "string") rawPaths.push(p)
      }
    }
  }
  if (Array.isArray(rec.paths)) {
    for (const entry of rec.paths) {
      if (typeof entry === "string") rawPaths.push(entry)
    }
  }
  for (const key of ["filePath", "path", "file_path", "output_path", "image_path"]) {
    const val = rec[key]
    if (typeof val === "string") rawPaths.push(val)
  }

  const flavor = pathFlavor(baseDir)
  const resolved: string[] = []
  const seen = new Set<string>()
  for (const candidate of rawPaths) {
    const trimmed = candidate.trim()
    if (!trimmed || !IMAGE_PATH_EXTENSION.test(trimmed)) continue
    const file = mentionPath(trimmed, flavor, home)
    if (!file) continue
    const abs = flavor.resolve(baseDir, file)
    if (!seen.has(abs)) {
      seen.add(abs)
      resolved.push(abs)
    }
  }
  return resolved
}

function collectSingleMessageMedia(
  message: SessionMessageInfo,
  location?: LocationRef,
  mentioned?: MentionedFiles,
  localServer = true,
): MediaItem[] {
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
    const namedVideos = new Set<string>()
    const namedImagePaths = new Set<string>()
    const home = resolveHomeDir(mentioned?.home)
    const baseDir = location?.directory || process.cwd()
    const flavor = pathFlavor(baseDir)

    return message.content.flatMap((part): MediaItem[] => {
      if (part.type === "text") {
        const textOrdinal = texts.indexOf(part)
        const analyzed = analyzeMarkdownTextMedia(part.text)
        const emitted: MediaItem[] = []

        for (const occ of analyzed.occurrences) {
          const resolved = resolveMarkdownOccurrenceMediaItem(
            occ,
            `${message.id}:text:${textOrdinal}:md:${occ.index}`,
            location,
            home,
            localServer,
          )
          if (resolved) {
            const fileKey = mediaFileKey(resolved)
            if (fileKey) namedImagePaths.add(fileKey)
            emitted.push(resolved)
          }
        }

        const candidateBarePaths = analyzed.maskedProseLines
          .filter((line) => IMAGE_EXTENSION.test(line))
          .flatMap(mentions)
          .flatMap((mention) => {
            const file = mentionPath(mention, flavor, home)
            return file ? [flavor.resolve(baseDir, file)] : []
          })

        let pathIndex = 0
        for (const file of new Set(candidateBarePaths)) {
          const mime = mediaMime(file, flavor)
          if (!mime || !mime.startsWith("image/") || file.startsWith("\\\\")) continue
          const normalizedKey = file.replace(/^[a-z]:/, (drive) => drive.toUpperCase())
          if (namedImagePaths.has(normalizedKey)) continue
          if (!localServer && (!location || locationPath(file, location.directory) === undefined)) continue
          const exists =
            mentioned && location
              ? mentioned.exists(file, location)
              : localServer && isExistingLocalRegularFile(file)
          if (!exists) continue
          namedImagePaths.add(normalizedKey)
          emitted.push({
            id: `${message.id}:text:${textOrdinal}:path:${pathIndex++}`,
            kind: "image",
            mime,
            uri: fileURL(file),
            path: localServer ? file : undefined,
            name: flavor.basename(file),
            location,
          })
        }

        if (location && mentioned && message.time.completed !== undefined) {
          const videos = mentionedVideos(analyzed.maskedProseLines.join("\n"), location.directory, home)
          videos.forEach((video, index) => {
            if (namedVideos.has(video.file)) return
            namedVideos.add(video.file)
            if (!mentioned.exists(video.file, location)) return
            const id = `${message.id}:text:${textOrdinal}:${index}`
            const name = pathFlavor(video.file).basename(video.file)
            emitted.push({ id, kind: "video", mime: video.mime, uri: fileURL(video.file), name, location })
          })
        }

        return emitted
      }
      if (part.type !== "tool") return []
      if (isReadInspectionToolPart(part)) return []

      const displayItems = toolDisplayContent(part.state)
      const fileEntries = displayItems.flatMap((content, index) =>
        content.type === "file" && isCollectibleToolMediaUri(content.uri, localServer)
          ? [{ content, index }]
          : [],
      )
      const inputPaths = extractToolInputImagePaths(part.state, baseDir, home)

      return fileEntries.flatMap(({ content, index }, fileOrdinal) => {
        let inferredSource: string | undefined
        if (!/^file:/i.test(content.uri) && !isLocalFilesystemPath(content.uri)) {
          if (inputPaths.length === fileEntries.length && inputPaths[fileOrdinal]) {
            inferredSource = fileURL(inputPaths[fileOrdinal]!)
          } else if (content.name) {
            const targetBase = flavor.basename(content.name)
            const matchedInput = inputPaths.filter((p) => flavor.basename(p) === targetBase)
            if (matchedInput.length === 1) {
              inferredSource = fileURL(matchedInput[0]!)
            }
          }
        }
        const normalizedUri =
          localServer && /^~(?:[\\/]|$)/.test(content.uri.trim())
            ? fileURL(expandHomePath(content.uri.trim(), home))
            : content.uri
        return item(
          `${message.id}:tool:${part.id}:${index}`,
          content.mime,
          normalizedUri,
          content.name ?? undefined,
          inferredSource,
        )
      })
    })
  }
  if (message.type !== "synthetic") return []
  const metadata = message.metadata
  if (metadata?.source !== "experimental_image_generate" || metadata.state !== "completed") return []
  const rawFile = /Saved image: (.+) \([^()\r\n]+\)\./.exec(message.text)?.[1]
  const file = rawFile ? expandHomePath(rawFile) : undefined
  if (!file || !/^(?:\/|[a-z]:[\\/])/i.test(file)) return []
  if (!localServer && (!location || locationPath(file, location.directory) === undefined)) return []
  return [
    {
      id: `${message.id}:generated`,
      kind: "image",
      mime: mediaMime(file) ?? "image/png",
      uri: fileURL(file),
      path: localServer ? file : undefined,
      name: pathFlavor(file).basename(file),
      location,
    },
  ]
}

const localFileSha256Cache = new Map<string, { size: number; mtimeMs: number; hash: string }>()

function computeLocalFileMediaKey(filePath: string): string | undefined {
  try {
    const expanded = expandHomePath(filePath)
    const info = statSync(expanded, { throwIfNoEntry: false })
    if (!info?.isFile() || info.size <= 0) return undefined
    const cached = localFileSha256Cache.get(expanded)
    if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
      return `media:${cached.hash}`
    }
    const hash = createHash("sha256").update(readFileSync(expanded)).digest("hex")
    if (localFileSha256Cache.size >= 256) {
      const oldest = localFileSha256Cache.keys().next().value
      if (oldest !== undefined) localFileSha256Cache.delete(oldest)
    }
    localFileSha256Cache.set(expanded, { size: info.size, mtimeMs: info.mtimeMs, hash })
    return `media:${hash}`
  } catch {
    return undefined
  }
}

function extractCanonicalMediaHashKey(uri: string): string | undefined {
  const trimmed = uri.trim()
  const direct = mediaHashFromUri(trimmed)
  if (direct) return `media:${direct.toLowerCase()}`
  if (isDshLocalUrl(trimmed)) {
    const pathname = URL.parse(trimmed)?.pathname ?? ""
    const match = /^\/api\/(?:dsh|experimental)\/media\/([^/?#]+)$/u.exec(pathname)
    if (match?.[1]) {
      const clean = (decode(match[1]) ?? match[1]).replace(/^media:/i, "").toLowerCase()
      if (/^[0-9a-f]{32,128}$/.test(clean)) return `media:${clean}`
    }
  }
  return undefined
}

function itemDeduplicationKeys(entry: MediaItem, includeContentHash: boolean, localServer: boolean): string[] {
  const keys = new Set<string>()
  keys.add(mediaSource(entry))
  const hashKey = extractCanonicalMediaHashKey(entry.uri)
  if (hashKey) keys.add(hashKey)
  const fileKey = mediaFileKey(entry)
  if (fileKey) keys.add(fileKey)

  if (includeContentHash && !hashKey) {
    if (/^data:image\//i.test(entry.uri)) {
      try {
        const bytes = decodeDataUriBytes(entry.uri)
        keys.add(`media:${createHash("sha256").update(bytes).digest("hex")}`)
      } catch {
        // Ignore malformed data URI during deduplication
      }
    } else if (localServer) {
      const localPath = mediaPath(entry)
      if (localPath) {
        const hashed = computeLocalFileMediaKey(localPath)
        if (hashed) keys.add(hashed)
      }
    }
  }
  return [...keys]
}

/**
 * Groups `messages` into turns (each turn begins at a `user` message and spans subsequent `assistant` steps until the
 * next `user` message) and omits any assistant `tool` MediaItem whose canonical media key also appears in an assistant
 * `text` MediaItem within the same turn.
 */
export function deduplicateTurnMedia(
  messages: readonly SessionMessageInfo[],
  perMessageItems: readonly (readonly MediaItem[])[],
  localServer = true,
): MediaItem[] {
  if (messages.length === 0) return []

  const turns: number[][] = []
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]?.type === "user" || turns.length === 0) {
      turns.push([i])
    } else {
      turns[turns.length - 1]!.push(i)
    }
  }

  const result: MediaItem[] = []
  for (const indices of turns) {
    const textEntries: MediaItem[] = []
    const toolEntries: MediaItem[] = []

    for (const idx of indices) {
      const msg = messages[idx]
      const items = perMessageItems[idx] ?? []
      if (msg?.type !== "assistant") continue
      const textPrefix = `${msg.id}:text:`
      const toolPrefix = `${msg.id}:tool:`
      for (const entry of items) {
        if (entry.id.startsWith(textPrefix)) textEntries.push(entry)
        else if (entry.id.startsWith(toolPrefix)) toolEntries.push(entry)
      }
    }

    if (textEntries.length === 0 || toolEntries.length === 0) {
      for (const idx of indices) {
        const items = perMessageItems[idx]
        if (items?.length) result.push(...items)
      }
      continue
    }

    const needsContentHash =
      toolEntries.some((entry) => Boolean(extractCanonicalMediaHashKey(entry.uri)) || /^data:/i.test(entry.uri)) ||
      textEntries.some((entry) => Boolean(extractCanonicalMediaHashKey(entry.uri)) || /^data:/i.test(entry.uri))

    const textKeys = new Set<string>()
    for (const entry of textEntries) {
      for (const key of itemDeduplicationKeys(entry, needsContentHash, localServer)) {
        textKeys.add(key)
      }
    }

    for (const idx of indices) {
      const msg = messages[idx]
      const items = perMessageItems[idx] ?? []
      if (msg?.type !== "assistant") {
        result.push(...items)
        continue
      }
      const toolPrefix = `${msg.id}:tool:`
      for (const entry of items) {
        if (
          entry.id.startsWith(toolPrefix) &&
          itemDeduplicationKeys(entry, needsContentHash, localServer).some((key) => textKeys.has(key))
        ) {
          continue
        }
        result.push(entry)
      }
    }
  }

  return result
}

export function collectSessionMedia(
  messages: readonly SessionMessageInfo[],
  location?: LocationRef,
  mentioned?: MentionedFiles,
  localServer = true,
): MediaItem[] {
  const perMessage = messages.map((message) => collectSingleMessageMedia(message, location, mentioned, localServer))
  return deduplicateTurnMedia(messages, perMessage, localServer)
}

const SPAN =
  /`([^`\n]+)`|(?<![\p{L}\p{N}_])"([^"\n]+)"(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])'([^'\n]+)'(?![\p{L}\p{N}_])|\[[^[\]\n]*\]\((?:<([^<>\n]+)>|([^()\n]*(?:\([^()\n]*\)[^()\n]*)*))\)/u
const WORD = /\(?((?:[^\s`"'()[\]<>]|\([^\s`"'()[\]<>]*\))+)\)?/gu
const MENTION = new RegExp(`${SPAN.source}|${WORD.source}`, "gu")

export function mentionedVideos(text: string, directory: string, home?: string) {
  const effectiveHome = resolveHomeDir(home)
  const flavor = pathFlavor(directory)
  const files = text
    .split("\n")
    .filter((line) => PLAYABLE_EXTENSION.test(line))
    .flatMap(mentions)
    .flatMap((mention) => {
      const file = mentionPath(mention, flavor, effectiveHome)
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
  const effectiveHome = home ?? resolveHomeDir()
  const file = /[*?]/.test(mention) ? undefined : /^file:/i.test(mention) ? fileURLPath(mention) : mention
  if (!file || /^[\\/]{2}/.test(file)) return undefined
  if (/^[a-z]:[\\/]/i.test(file)) return flavor === path.win32 ? file : undefined
  if (/^[a-z][a-z\d+.-]*:/i.test(file)) return undefined
  if (file === "~") return effectiveHome || undefined
  if (/^~[\\/]/.test(file)) return effectiveHome ? flavor.join(effectiveHome, file.slice(2)) : undefined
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
  const raw = item.name?.trim()
  if (!raw) return KIND_NAMES[item.kind]
  if (/[\\/]/.test(raw) && !/\s\/\s/.test(raw) && /\.[a-z\d]{2,5}$/i.test(raw)) {
    return pathFlavor(raw).basename(raw) || KIND_NAMES[item.kind]
  }
  return raw
}

export function mediaPath(item: Pick<MediaItem, "path" | "uri" | "source">) {
  if (item.path) return expandHomePath(item.path)
  if (isLocalFilesystemPath(item.uri)) return expandHomePath(item.uri)
  const url = URL.parse(/^file:/i.test(item.uri) ? item.uri : (item.source ?? ""))
  if (url?.protocol !== "file:") return undefined
  const pathname = decode(url.pathname) ?? url.pathname
  if (/^\/~(?:\/|$)/.test(pathname)) return expandHomePath(pathname.slice(1))
  if (url.host) return `\\\\${url.host}${pathname.replaceAll("/", "\\")}`
  if (/^\/[a-z]:\//i.test(pathname)) return pathname.slice(1).replaceAll("/", "\\")
  return pathname
}

export function mediaFileKey(item: Pick<MediaItem, "path" | "uri" | "source">) {
  return mediaPath(item)?.replace(/^[a-z]:/, (drive) => drive.toUpperCase())
}

export function mediaSource(item: MediaItem) {
  return (
    mediaFileKey({ path: item.path, uri: item.uri, source: item.source }) ??
    extractCanonicalMediaHashKey(item.uri) ??
    item.uri.trim()
  )
}

function item(id: string, mime: string, uri: string, name?: string, source?: string): MediaItem[] {
  const kind = mediaKind(mime, name)
  return kind === "other" ? [] : [{ id, kind, mime, uri, name, source }]
}
