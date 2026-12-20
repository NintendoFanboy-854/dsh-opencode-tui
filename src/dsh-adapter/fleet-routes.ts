/**
 * OpenCode v2 Fleet, MCP, Shell, Background Jobs, LSP, and Custom `/api/dsh/*` Routes:
 * - MCP server & resource catalog + connect/disconnect/add/remove/auth (`DialogMcp` & `SidebarMcp`)
 * - `!command` & `/api/shell` + `/api/experimental/job` (Subagents, PTC `[PTC]` `codemode` scripts, background jobs)
 * - Honest LSP availability projection (`/lsp` & `/api/lsp`)
 * - `/api/dsh/state` & `/api/dsh/action` JSON endpoints for the DSH builtin OpenCode plugin
 */
import { Buffer } from 'node:buffer'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  JobInfo,
  McpResource,
  McpResourceTemplate,
  McpServer,
  ShellInfo,
} from '@opencode/client'
import { Event } from '@opencode/schema/event'
import { Shell } from '@opencode/schema/shell'
import { createEffect, createRoot } from 'solid-js'
import { errorMessageText, isPlainRecord, safeCtxGet, safeTry } from '../bridge/adaptive-schema.ts'
import { classifyToolSemantics } from '../bridge/fleet-bridge.ts'
import {
  getOrCreatePluginUpdateController,
  PLUGIN_UPDATE_SETTINGS_NS,
  sanitizeChildShellEnvironment,
  type PluginUpdateSource,
} from '../bridge/host-services.ts'
import type {
  BackgroundJobRow,
  McpServerRow,
  PluginMarketRow,
  PresentedDeliverableItem,
  ShellExecutionItem,
  SubagentMemberRow,
  TranscriptImageItem,
  WorkflowRunRow,
} from '../types.ts'
import { inferMimeFromPath } from './media-store.ts'
import {
  empty204,
  jsonResponse,
  type DshAdapterSharedContext,
  type RouteHandler,
} from './shared-types.ts'

const IMAGE_TARGET_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp)(?:[?#].*)?$/iu
const IMAGE_URI_SCHEME_RE = /^(?:media:|data:image\/|http:\/\/dsh\.local\/api\/(?:experimental|dsh)\/media\/)/iu
const DSH_LOCAL_MEDIA_HASH_RE = /^http:\/\/dsh\.local\/api\/(?:experimental|dsh)\/media\/([^/?#]+)/iu

function resolveCtxService<T>(ctx: DshAdapterSharedContext['ctx'], key: string): T | undefined {
  const viaGet = safeCtxGet<T>(ctx, key)
  if (viaGet !== undefined) return viaGet
  return safeTry(() => {
    if (ctx === null || (typeof ctx !== 'object' && typeof ctx !== 'function')) return undefined
    return (ctx as unknown as Record<string, unknown>)[key] as T | undefined
  }, undefined)
}

const MAX_SHELL_OUTPUT_BYTES = 1024 * 1024

interface ManagedShellEntry {
  readonly id: string
  readonly dshExecId?: string
  readonly sessionID?: string
  readonly command: string
  readonly cwd: string
  readonly shell: string
  readonly file: string
  status: 'running' | 'exited' | 'timeout' | 'killed'
  pid?: number
  exit?: number
  signal?: string
  metadata: Record<string, unknown>
  startedAt: number
  completedAt?: number
  outputBuffer: Buffer
  truncated: boolean
  child?: ChildProcess
}

interface RenderedImageDescriptor {
  readonly id: string
  readonly title: string
  readonly mime: string
  readonly uri?: string
  readonly hostPath?: string
  readonly bytes?: number
  readonly width?: number
  readonly height?: number
}

function errorResponse(status: number, tag: string, message: string): Response {
  return jsonResponse(
    {
      _tag: tag,
      message,
      error: { type: tag, message },
    },
    { status },
  )
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text().catch(() => '')
  if (raw.trim().length === 0) return {}
  const parsed = safeTry(() => JSON.parse(raw) as unknown, undefined)
  return isPlainRecord(parsed) ? parsed : {}
}

function ensureSessionIdPrefix(id: string): string {
  return id.startsWith('ses') ? id : `ses_${id}`
}

function mapMcpRowToServer(row: McpServerRow, locallyDisabled: ReadonlySet<string>): McpServer {
  const hasOauth =
    (typeof row.authorizationUrl === 'string' && row.authorizationUrl.trim().length > 0)
    || row.state === 'authorizing'
  const integrationID = hasOauth ? `mcp:${row.name}` : undefined

  let status: McpServer['status']
  if (locallyDisabled.has(row.name) || row.state === 'disabled' || row.state === 'disconnected') {
    status = { status: 'disabled' }
  } else if (row.state === 'connected') {
    status = { status: 'connected' }
  } else if (row.state === 'connecting' || row.state === 'reconnecting') {
    status = { status: 'pending' }
  } else if (row.state === 'authorizing' || (hasOauth && row.state !== 'failed')) {
    status = {
      status: 'needs_auth',
      error: row.lastError ?? '连接此 MCP 服务需要先完成登录授权。',
    }
  } else if (row.state === 'failed') {
    status = {
      status: 'failed',
      error: row.lastError ?? 'MCP 服务连接失败。',
    }
  } else {
    status = { status: 'disabled' }
  }

  return {
    name: row.name,
    status,
    ...(integrationID !== undefined ? { integrationID } : {}),
  }
}

function collectRawMcpRows(shared: DshAdapterSharedContext): readonly McpServerRow[] {
  const fleetRows = shared.bridge.state.fleet?.mcpServers
  if (Array.isArray(fleetRows) && fleetRows.length > 0) return fleetRows
  const stateRec = shared.bridge.state as unknown as Record<string, unknown>
  if (Array.isArray(stateRec.mcpServers)) {
    return stateRec.mcpServers as McpServerRow[]
  }
  return fleetRows ?? []
}

function collectMcpResources(shared: DshAdapterSharedContext): {
  readonly resources: McpResource[]
  readonly templates: McpResourceTemplate[]
} {
  const resources: McpResource[] = []
  const templates: McpResourceTemplate[] = []
  const stateRec = shared.bridge.state as unknown as Record<string, unknown>
  const fleetRec = shared.bridge.state.fleet as unknown as Record<string, unknown> | undefined

  const appendResource = (item: unknown, fallbackServer = 'mcp'): void => {
    if (!isPlainRecord(item)) return
    const server = typeof item.server === 'string' && item.server.length > 0
      ? item.server
      : (typeof item.serverName === 'string' && item.serverName.length > 0 ? item.serverName : fallbackServer)
    const name = typeof item.name === 'string' && item.name.length > 0 ? item.name : String(item.uri ?? item.uriTemplate ?? '')
    if (typeof item.uri === 'string' && item.uri.length > 0) {
      resources.push({
        server,
        name: name || item.uri,
        uri: item.uri,
        ...(typeof item.description === 'string' ? { description: item.description } : {}),
        ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
      })
    } else if (typeof item.uriTemplate === 'string' && item.uriTemplate.length > 0) {
      templates.push({
        server,
        name: name || item.uriTemplate,
        uriTemplate: item.uriTemplate,
        ...(typeof item.description === 'string' ? { description: item.description } : {}),
        ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
      })
    }
  }

  for (const candidateList of [stateRec.mcpResources, fleetRec?.mcpResources]) {
    if (Array.isArray(candidateList)) {
      for (const item of candidateList) appendResource(item)
    }
  }

  const mcpResourcesSvc = resolveCtxService<{
    list?: () => unknown
    catalog?: () => unknown
  }>(shared.ctx, 'mcpResources')
  if (mcpResourcesSvc !== undefined) {
    const rawCatalog = typeof mcpResourcesSvc.catalog === 'function'
      ? safeTry(() => mcpResourcesSvc.catalog!(), undefined)
      : (typeof mcpResourcesSvc.list === 'function' ? safeTry(() => mcpResourcesSvc.list!(), undefined) : undefined)
    if (Array.isArray(rawCatalog)) {
      for (const item of rawCatalog) appendResource(item)
    } else if (isPlainRecord(rawCatalog)) {
      if (Array.isArray(rawCatalog.resources)) {
        for (const item of rawCatalog.resources) appendResource(item)
      }
      if (Array.isArray(rawCatalog.templates)) {
        for (const item of rawCatalog.templates) appendResource(item)
      }
    }
  }

  return { resources, templates }
}

function collectRawSubagents(shared: DshAdapterSharedContext): readonly SubagentMemberRow[] {
  const fleetSubs = shared.bridge.state.fleet?.subagents
  if (Array.isArray(fleetSubs) && fleetSubs.length > 0) return fleetSubs
  const stateRec = shared.bridge.state as unknown as Record<string, unknown>
  if (Array.isArray(stateRec.subagents)) {
    return stateRec.subagents as SubagentMemberRow[]
  }
  return fleetSubs ?? []
}

function collectRawBackgroundJobs(shared: DshAdapterSharedContext): readonly BackgroundJobRow[] {
  const fleetJobs = shared.bridge.state.fleet?.jobs
  if (Array.isArray(fleetJobs) && fleetJobs.length > 0) return fleetJobs
  const fleetRec = shared.bridge.state.fleet as unknown as Record<string, unknown> | undefined
  if (Array.isArray(fleetRec?.backgroundJobs)) {
    return fleetRec.backgroundJobs as BackgroundJobRow[]
  }
  return fleetJobs ?? []
}

function toShellInfo(entry: ManagedShellEntry): ShellInfo {
  return {
    id: entry.id,
    status: entry.status,
    command: entry.command,
    cwd: entry.cwd,
    shell: entry.shell,
    file: entry.file,
    ...(entry.pid !== undefined ? { pid: entry.pid } : {}),
    ...(entry.exit !== undefined ? { exit: entry.exit } : {}),
    ...(entry.signal !== undefined ? { signal: entry.signal } : {}),
    metadata: { ...entry.metadata },
    time: {
      started: entry.startedAt,
      ...(entry.completedAt !== undefined ? { completed: entry.completedAt } : {}),
    },
  } as ShellInfo
}

function sliceShellOutput(entry: ManagedShellEntry, cursorParam?: number, limitParam?: number): Shell.Output {
  const total = entry.outputBuffer.byteLength
  const limit =
    typeof limitParam === 'number' && Number.isFinite(limitParam) && limitParam >= 0
      ? Math.floor(limitParam)
      : 65536
  const requestedCursor =
    typeof cursorParam === 'number' && Number.isFinite(cursorParam) && cursorParam >= 0
      ? Math.floor(cursorParam)
      : 0

  if (requestedCursor >= total) {
    return {
      output: '',
      cursor: total,
      size: total,
      truncated: entry.truncated,
    }
  }

  const end = Math.min(total, requestedCursor + limit)
  return {
    output: entry.outputBuffer.subarray(requestedCursor, end).toString('utf8'),
    cursor: end,
    size: total,
    truncated: entry.truncated,
  }
}

function appendShellBytes(entry: ManagedShellEntry, chunk: string | Uint8Array): void {
  const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
  if (buf.byteLength === 0) return
  const combined = Buffer.concat([entry.outputBuffer, buf])
  if (combined.byteLength > MAX_SHELL_OUTPUT_BYTES) {
    entry.outputBuffer = combined.subarray(combined.byteLength - MAX_SHELL_OUTPUT_BYTES)
    entry.truncated = true
  } else {
    entry.outputBuffer = combined
  }
}

function collectFeedbackRatings(shared: DshAdapterSharedContext): Record<string, 'up' | 'down'> {
  const ratings: Record<string, 'up' | 'down'> = {}
  const stateRec = shared.bridge.state as unknown as Record<string, unknown>
  if (isPlainRecord(stateRec.feedbackRatings)) {
    for (const [k, v] of Object.entries(stateRec.feedbackRatings)) {
      if (v === 'up' || v === 'down') ratings[k] = v
    }
  }
  for (const item of shared.bridge.state.transcript ?? []) {
    if ((item?.kind === 'assistant' || item?.kind === 'user') && item.feedbackRating !== undefined) {
      const key = item.messageId ?? item.id
      ratings[key] = item.feedbackRating
    }
  }
  return ratings
}

function stripMarkdownCodeFences(markdown: string): string {
  const lines = markdown.split(/\r?\n/u)
  const kept: string[] = []
  let activeFence: '```' | '~~~' | null = null
  for (const line of lines) {
    const trimmed = line.trimStart()
    if (activeFence === null) {
      if (trimmed.startsWith('```')) {
        activeFence = '```'
        continue
      }
      if (trimmed.startsWith('~~~')) {
        activeFence = '~~~'
        continue
      }
      kept.push(line)
    } else if (trimmed.startsWith(activeFence)) {
      activeFence = null
    }
  }
  return kept.join('\n')
}

function extractMarkdownImageReferences(text: string): Array<{ readonly alt: string; readonly target: string }> {
  if (!text || (!text.includes('(') && !text.includes('.'))) return []
  const outsideFences = stripMarkdownCodeFences(text)
  const results: Array<{ readonly alt: string; readonly target: string }> = []
  const linkOrImageRe = /(!?)\[([^\]]*)\]\(\s*(?:<([^>\r\n]+)>|([^\s)\r\n]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/gu

  for (const line of outsideFences.split('\n')) {
    let matchedOnLine = false
    linkOrImageRe.lastIndex = 0
    for (const match of line.matchAll(linkOrImageRe)) {
      const isBang = match[1] === '!'
      const alt = (match[2] ?? '').trim()
      const target = (match[3] ?? match[4] ?? '').trim()
      if (!target) continue
      if (isBang || IMAGE_TARGET_EXT_RE.test(target) || IMAGE_URI_SCHEME_RE.test(target)) {
        results.push({ alt, target })
        matchedOnLine = true
      }
    }
    if (!matchedOnLine) {
      const bareCandidate = line.trim().replace(/^[-*+]\s+/u, '').replace(/^`|`$/gu, '').trim()
      if (
        bareCandidate.length > 0
        && !/\s/u.test(bareCandidate)
        && IMAGE_TARGET_EXT_RE.test(bareCandidate)
        && !/^https?:\/\//iu.test(bareCandidate)
      ) {
        results.push({ alt: '', target: bareCandidate })
      }
    }
  }

  return results
}

function collectRenderedImages(shared: DshAdapterSharedContext): RenderedImageDescriptor[] {
  const out: RenderedImageDescriptor[] = []
  const seen = new Set<string>()
  const seenUris = new Set<string>()
  const seenPaths = new Set<string>()
  const baseDir = shared.location().directory || shared.bridge.state.cwd || shared.cwd
  const homeDir = process.env.HOME || os.homedir() || baseDir

  const pushUnique = (desc: RenderedImageDescriptor): void => {
    const normPath = desc.hostPath ? path.resolve(desc.hostPath) : undefined
    if (desc.uri && seenUris.has(desc.uri)) return
    if (normPath && seenPaths.has(normPath)) return
    if (desc.uri) seenUris.add(desc.uri)
    if (normPath) seenPaths.add(normPath)
    out.push(desc)
  }

  const readMediaDims = (hash: string | undefined): { readonly width?: number; readonly height?: number } => {
    if (!hash) return {}
    const entry = shared.media.get(hash) as { readonly width?: number; readonly height?: number } | undefined
    return {
      ...(typeof entry?.width === 'number' && entry.width > 0 ? { width: entry.width } : {}),
      ...(typeof entry?.height === 'number' && entry.height > 0 ? { height: entry.height } : {}),
    }
  }

  const registerDeliverableItem = (deliv: PresentedDeliverableItem): void => {
    if (!deliv.isImage) return
    const key = deliv.hostPath ?? deliv.path
    if (seen.has(key)) return
    seen.add(key)
    const mime = inferMimeFromPath(deliv.displayPath || deliv.path, 'image/png')
    const rawTarget = deliv.hostPath ?? deliv.path
    const expandedTarget = rawTarget
      ? (rawTarget.startsWith('~/') || rawTarget.startsWith('~\\')
        ? path.join(homeDir, rawTarget.slice(2))
        : rawTarget)
      : undefined
    const targetPath = expandedTarget ? path.resolve(baseDir, expandedTarget) : undefined
    const hash = targetPath ? shared.media.registerFilePathSync?.(targetPath, mime) : undefined
    if (hash) seen.add(`media:${hash}`)
    const dims = readMediaDims(hash)
    pushUnique({
      id: `deliverable:${deliv.callId}:${deliv.displayPath}`,
      title: deliv.description ? `${deliv.displayPath} — ${deliv.description}` : deliv.displayPath,
      mime,
      ...(hash !== undefined ? { uri: `media:${hash}` } : {}),
      ...(targetPath !== undefined ? { hostPath: targetPath } : {}),
      ...dims,
    })
  }

  const registerTranscriptImage = (img: TranscriptImageItem, titleFallback: string): void => {
    if (img.offloaded === true) return
    const dedupKey = img.hostPath ?? img.id
    if (seen.has(dedupKey)) return
    seen.add(dedupKey)
    const mime = img.mediaType || 'image/png'
    let uri: string | undefined
    let hash: string | undefined
    if (img.pngBytes !== undefined && img.pngBytes.byteLength > 0) {
      hash = shared.media.registerBuffer(img.pngBytes, mime, img.hostPath)
      uri = `media:${hash}`
    } else if (img.hostPath !== undefined) {
      hash = shared.media.registerFilePathSync?.(img.hostPath, mime)
      if (hash) uri = `media:${hash}`
    }
    const mediaDims = readMediaDims(hash)
    const width = img.width ?? mediaDims.width
    const height = img.height ?? mediaDims.height
    pushUnique({
      id: img.id,
      title: img.name || titleFallback,
      mime,
      ...(uri !== undefined ? { uri } : {}),
      ...(img.hostPath !== undefined ? { hostPath: img.hostPath } : {}),
      ...(img.bytes !== undefined ? { bytes: img.bytes } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    })
  }

  const registerMarkdownTarget = (itemId: string, refIdx: number, alt: string, rawTarget: string): void => {
    if (rawTarget.startsWith('media:')) {
      const hash = rawTarget.slice('media:'.length).trim()
      if (!hash) return
      const entry = shared.media.get(hash) as {
        readonly hash?: string
        readonly bytes: Uint8Array
        readonly mime: string
        readonly path?: string
        readonly name?: string
        readonly width?: number
        readonly height?: number
      } | undefined
      const canonicalHash = entry?.hash ?? hash
      const mediaUri = `media:${canonicalHash}`
      pushUnique({
        id: `md:${itemId}:${String(refIdx)}`,
        title: alt || entry?.name || (entry?.path ? path.basename(entry.path) : `图像 ${canonicalHash.slice(0, 10)}`),
        mime: entry?.mime || 'image/png',
        uri: mediaUri,
        ...(entry?.path !== undefined ? { hostPath: entry.path } : {}),
        ...(entry?.bytes !== undefined ? { bytes: entry.bytes.byteLength } : {}),
        ...(typeof entry?.width === 'number' && entry.width > 0 ? { width: entry.width } : {}),
        ...(typeof entry?.height === 'number' && entry.height > 0 ? { height: entry.height } : {}),
      })
      return
    }

    const dshLocalMatch = DSH_LOCAL_MEDIA_HASH_RE.exec(rawTarget)
    if (dshLocalMatch?.[1]) {
      const hash = decodeURIComponent(dshLocalMatch[1]).trim()
      if (!hash) return
      const entry = shared.media.get(hash) as {
        readonly hash?: string
        readonly bytes: Uint8Array
        readonly mime: string
        readonly path?: string
        readonly name?: string
        readonly width?: number
        readonly height?: number
      } | undefined
      const canonicalHash = entry?.hash ?? hash
      pushUnique({
        id: `md:${itemId}:${String(refIdx)}`,
        title: alt || entry?.name || (entry?.path ? path.basename(entry.path) : `图像 ${canonicalHash.slice(0, 10)}`),
        mime: entry?.mime || 'image/png',
        uri: `media:${canonicalHash}`,
        ...(entry?.path !== undefined ? { hostPath: entry.path } : {}),
        ...(entry?.bytes !== undefined ? { bytes: entry.bytes.byteLength } : {}),
        ...(typeof entry?.width === 'number' && entry.width > 0 ? { width: entry.width } : {}),
        ...(typeof entry?.height === 'number' && entry.height > 0 ? { height: entry.height } : {}),
      })
      return
    }

    if (rawTarget.startsWith('data:image/')) {
      const commaIdx = rawTarget.indexOf(',')
      const header = commaIdx >= 0 ? rawTarget.slice(5, commaIdx) : 'image/png'
      const mime = header.split(';')[0]?.trim() || 'image/png'
      const isBase64 = header.split(';').slice(1).some(part => part.trim().toLowerCase() === 'base64')
      if (commaIdx >= 0 && isBase64) {
        const bytes = new Uint8Array(Buffer.from(rawTarget.slice(commaIdx + 1), 'base64'))
        if (bytes.byteLength > 0) {
          const hash = shared.media.registerBuffer(bytes, mime, undefined, alt || undefined)
          const dims = readMediaDims(hash)
          pushUnique({
            id: `md:${itemId}:${String(refIdx)}`,
            title: alt || `内联图像 ${String(refIdx + 1)}`,
            mime,
            uri: `media:${hash}`,
            bytes: bytes.byteLength,
            ...dims,
          })
          return
        }
      }
      pushUnique({
        id: `md:${itemId}:${String(refIdx)}`,
        title: alt || `内联图像 ${String(refIdx + 1)}`,
        mime,
        uri: rawTarget,
      })
      return
    }

    if (/^https?:\/\//iu.test(rawTarget)) {
      const urlPathname = safeTry(() => new URL(rawTarget).pathname, '') || ''
      const mime = inferMimeFromPath(urlPathname, 'image/png')
      pushUnique({
        id: `md:${itemId}:${String(refIdx)}`,
        title: alt || (urlPathname ? path.basename(urlPathname) : '') || rawTarget,
        mime,
        uri: rawTarget,
      })
      return
    }

    let localPathCandidate = rawTarget
    if (localPathCandidate.startsWith('file://')) {
      const decoded = safeTry(() => decodeURIComponent(new URL(localPathCandidate).pathname), '')
      if (!decoded) return
      localPathCandidate = decoded
    } else if (localPathCandidate === '~') {
      localPathCandidate = homeDir
    } else if (localPathCandidate.startsWith('~/') || localPathCandidate.startsWith('~\\')) {
      localPathCandidate = path.join(homeDir, localPathCandidate.slice(2))
    }

    const cleanLocal = localPathCandidate.split(/[?#]/u)[0]?.trim() ?? ''
    if (!cleanLocal) return
    const absPath = path.resolve(baseDir, cleanLocal)
    const isFile = safeTry(() => existsSync(absPath) && statSync(absPath).isFile(), false)
    if (!isFile) return
    const mime = inferMimeFromPath(absPath, 'image/png')
    const hash = shared.media.registerFilePathSync?.(absPath, mime)
    const dims = readMediaDims(hash)
    pushUnique({
      id: `md:${itemId}:${String(refIdx)}`,
      title: alt || path.basename(absPath),
      mime,
      uri: hash !== undefined ? `media:${hash}` : pathToFileURL(absPath).href,
      hostPath: absPath,
      ...dims,
    })
  }

  for (const preview of shared.bridge.state.imagePreview?.items ?? []) {
    const key = preview.hostPath ?? preview.id
    if (seen.has(key)) continue
    seen.add(key)
    const mime = preview.mediaType || 'image/png'
    let uri: string | undefined
    let hash: string | undefined
    if (preview.pngBytes !== undefined && preview.pngBytes.byteLength > 0) {
      hash = shared.media.registerBuffer(preview.pngBytes, mime, preview.hostPath)
      uri = `media:${hash}`
    } else if (preview.hostPath !== undefined) {
      hash = shared.media.registerFilePathSync?.(preview.hostPath, mime)
      if (hash) uri = `media:${hash}`
    }
    const mediaDims = readMediaDims(hash)
    const width = preview.width ?? mediaDims.width
    const height = preview.height ?? mediaDims.height
    pushUnique({
      id: preview.id,
      title: preview.title,
      mime,
      ...(uri !== undefined ? { uri } : {}),
      ...(preview.hostPath !== undefined ? { hostPath: preview.hostPath } : {}),
      ...(preview.bytes !== undefined ? { bytes: preview.bytes } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    })
  }

  for (const item of shared.bridge.state.transcript ?? []) {
    if (!item) continue
    if (item.kind === 'user' && Array.isArray(item.images)) {
      for (const img of item.images) registerTranscriptImage(img, item.id)
    } else if (item.kind === 'assistant') {
      if (Array.isArray(item.images)) {
        for (const img of item.images) registerTranscriptImage(img, item.id)
      }
      if (typeof item.text === 'string' && item.text.length > 0) {
        const mdRefs = extractMarkdownImageReferences(item.text)
        for (let idx = 0; idx < mdRefs.length; idx++) {
          const ref = mdRefs[idx]!
          registerMarkdownTarget(item.id, idx, ref.alt, ref.target)
        }
      }
    } else if (item.kind === 'tool' && Array.isArray(item.card.images)) {
      const sem = classifyToolSemantics(
        shared.ctx,
        undefined,
        item.card.toolName,
        item.card.parsedArguments,
        undefined,
        (item.card.callView as { readonly kind?: string } | undefined)?.kind,
        item.card.resultView?.card,
      )
      if (sem.isInspection) continue
      for (const img of item.card.images) registerTranscriptImage(img, item.card.toolName)
    } else if (item.kind === 'deliverables' && Array.isArray(item.files)) {
      for (const deliv of item.files) registerDeliverableItem(deliv)
    }
  }

  for (const deliv of shared.bridge.state.fleet?.deliverables ?? []) {
    registerDeliverableItem(deliv)
  }

  for (const entry of shared.media.listEntries?.() ?? []) {
    if (!entry.mime.startsWith('image/')) continue
    const mediaUri = `media:${entry.hash}`
    const typedEntry = entry as { readonly width?: number; readonly height?: number }
    pushUnique({
      id: mediaUri,
      title: entry.name || (entry.path ? path.basename(entry.path) : `图像 ${entry.hash.slice(0, 10)}`),
      mime: entry.mime,
      uri: mediaUri,
      ...(entry.path !== undefined ? { hostPath: entry.path } : {}),
      bytes: entry.bytes.byteLength,
      ...(typeof typedEntry.width === 'number' && typedEntry.width > 0 ? { width: typedEntry.width } : {}),
      ...(typeof typedEntry.height === 'number' && typedEntry.height > 0 ? { height: typedEntry.height } : {}),
    })
  }

  return out
}


function resolvePermissionPresetName(
  rawMode: string,
  options: ReadonlyArray<{ readonly name: string }> | undefined,
): string {
  const clean = rawMode.trim()
  const availableNames = (options ?? []).map(o => o.name)
  if (availableNames.includes(clean)) return clean
  const lower = clean.toLowerCase()
  if (availableNames.includes(lower)) return lower

  if (lower === 'default' || lower === 'ask' || lower === 'workspace-write') {
    return 'workspace-write'
  }
  if (lower === 'accept-edits' || lower === 'auto') {
    if (
      availableNames.length > 0
      && !availableNames.includes('auto')
      && availableNames.includes('workspace-write')
    ) {
      return 'workspace-write'
    }
    return 'auto'
  }
  if (lower === 'plan-only' || lower === 'readonly' || lower === 'read-only') {
    return 'read-only'
  }
  if (
    lower === 'bypass'
    || lower === 'yolo'
    || lower === 'bypasspermissions'
    || lower === 'bypass-permissions'
    || lower === 'allow-all'
    || lower === 'unrestricted'
    || lower === 'full-access'
    || lower === 'danger-full-access'
  ) {
    return 'danger-full-access'
  }
  return clean
}

function normalizeFeedbackRating(payload: Record<string, unknown>): 'up' | 'down' | undefined {
  const mapSingle = (val: unknown): 'up' | 'down' | undefined => {
    if (typeof val !== 'string') return undefined
    const norm = val.trim().toLowerCase()
    if (norm === 'up' || norm === 'helpful' || norm === 'positive') return 'up'
    if (norm === 'down' || norm === 'unhelpful' || norm === 'negative') return 'down'
    return undefined
  }
  return mapSingle(payload.rating) ?? mapSingle(payload.vote)
}

function parseDurationToSeconds(raw: string): number | null {
  const match = /^(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)?$/i.exec(
    raw.trim(),
  )
  if (match === null) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return null
  const unit = (match[2] ?? 's').toLowerCase()
  const multiplier = unit.startsWith('d')
    ? 86400
    : unit.startsWith('h')
      ? 3600
      : unit.startsWith('m')
        ? 60
        : 1
  const total = Math.floor(amount * multiplier)
  return Number.isSafeInteger(total) && total > 0 ? total : null
}

function resolveScheduleTiming(
  payload: Record<string, unknown>,
): { readonly ok: true; readonly timing: Record<string, unknown> } | { readonly ok: false; readonly message: string } {
  const systemTz = safeTry(() => Intl.DateTimeFormat().resolvedOptions().timeZone, 'UTC') || 'UTC'
  const timeZone =
    (typeof payload.time_zone === 'string' && payload.time_zone.trim().length > 0
      ? payload.time_zone.trim()
      : undefined)
    ?? (typeof payload.timeZone === 'string' && payload.timeZone.trim().length > 0
      ? payload.timeZone.trim()
      : undefined)
    ?? systemTz

  if (isPlainRecord(payload.timing)) {
    const t = payload.timing
    if (t.kind === 'after') {
      const sec = Number(t.after_seconds ?? t.afterSeconds)
      if (!Number.isFinite(sec) || sec <= 0) {
        return { ok: false, message: 'after schedule timing requires positive after_seconds.' }
      }
      return { ok: true, timing: { kind: 'after', after_seconds: Math.floor(sec) } }
    }
    if (t.kind === 'every') {
      const sec = Number(t.every_seconds ?? t.everySeconds)
      if (!Number.isFinite(sec) || sec < 60) {
        return { ok: false, message: 'every schedule timing requires every_seconds >= 60.' }
      }
      return { ok: true, timing: { kind: 'every', every_seconds: Math.floor(sec) } }
    }
    if (t.kind === 'at') {
      const atVal = t.at ?? t.scheduledAt
      if ((typeof atVal === 'string' && atVal.trim().length > 0) || isPlainRecord(atVal)) {
        return {
          ok: true,
          timing: { kind: 'at', at: typeof atVal === 'string' ? atVal.trim() : atVal },
        }
      }
      return { ok: false, message: 'at schedule timing requires a valid timestamp or local date/time.' }
    }
    if (t.kind === 'cron') {
      if (isPlainRecord(t.cron) && typeof t.cron.expression === 'string') {
        const tz =
          (typeof t.cron.time_zone === 'string' && t.cron.time_zone.trim().length > 0
            ? t.cron.time_zone.trim()
            : undefined)
          ?? (typeof t.cron.timeZone === 'string' && t.cron.timeZone.trim().length > 0
            ? t.cron.timeZone.trim()
            : undefined)
          ?? timeZone
        return {
          ok: true,
          timing: { kind: 'cron', cron: { expression: t.cron.expression.trim(), time_zone: tz } },
        }
      }
      if (typeof t.expression === 'string' && t.expression.trim().length > 0) {
        const tz =
          (typeof t.time_zone === 'string' && t.time_zone.trim().length > 0 ? t.time_zone.trim() : undefined)
          ?? (typeof t.timeZone === 'string' && t.timeZone.trim().length > 0 ? t.timeZone.trim() : undefined)
          ?? timeZone
        return {
          ok: true,
          timing: { kind: 'cron', cron: { expression: t.expression.trim(), time_zone: tz } },
        }
      }
      return { ok: false, message: 'cron schedule timing requires a 5-field cron expression.' }
    }
    return { ok: true, timing: t }
  }

  if (isPlainRecord(payload.cron) && typeof payload.cron.expression === 'string' && payload.cron.expression.trim().length > 0) {
    const tz =
      (typeof payload.cron.time_zone === 'string' && payload.cron.time_zone.trim().length > 0
        ? payload.cron.time_zone.trim()
        : undefined)
      ?? (typeof payload.cron.timeZone === 'string' && payload.cron.timeZone.trim().length > 0
        ? payload.cron.timeZone.trim()
        : undefined)
      ?? timeZone
    return {
      ok: true,
      timing: { kind: 'cron', cron: { expression: payload.cron.expression.trim(), time_zone: tz } },
    }
  }

  if (typeof payload.cron === 'string' && payload.cron.trim().length > 0) {
    return {
      ok: true,
      timing: { kind: 'cron', cron: { expression: payload.cron.trim(), time_zone: timeZone } },
    }
  }

  const rawEvery = payload.every_seconds ?? payload.everySeconds
  if (typeof rawEvery === 'number' && Number.isFinite(rawEvery)) {
    if (rawEvery < 60) {
      return { ok: false, message: 'Recurring schedule interval must be at least 60 seconds.' }
    }
    return { ok: true, timing: { kind: 'every', every_seconds: Math.floor(rawEvery) } }
  }

  if (
    (typeof payload.at === 'string' && payload.at.trim().length > 0)
    || isPlainRecord(payload.at)
  ) {
    return {
      ok: true,
      timing: { kind: 'at', at: typeof payload.at === 'string' ? payload.at.trim() : payload.at },
    }
  }

  const rawAfter = payload.after_seconds ?? payload.afterSeconds
  if (typeof rawAfter === 'number' && Number.isFinite(rawAfter)) {
    if (rawAfter <= 0) {
      return { ok: false, message: 'One-shot schedule delay must be greater than 0 seconds.' }
    }
    return { ok: true, timing: { kind: 'after', after_seconds: Math.floor(rawAfter) } }
  }

  const specStr =
    typeof payload.delay === 'string' && payload.delay.trim().length > 0
      ? payload.delay.trim()
      : typeof payload.schedule === 'string' && payload.schedule.trim().length > 0
        ? payload.schedule.trim()
        : ''

  if (specStr.length > 0) {
    const everyMatch = /^(?:every[\s:]+|@every\s+)(.+)$/i.exec(specStr)
    if (everyMatch !== null) {
      const sec = parseDurationToSeconds(everyMatch[1]!)
      if (sec === null || sec < 60) {
        return {
          ok: false,
          message: `Invalid recurring interval "${specStr}". Minimum recurring interval is 60s (e.g. "every 5m").`,
        }
      }
      return { ok: true, timing: { kind: 'every', every_seconds: sec } }
    }

    if (specStr.split(/\s+/u).length === 5) {
      return {
        ok: true,
        timing: { kind: 'cron', cron: { expression: specStr, time_zone: timeZone } },
      }
    }

    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/i.test(specStr)) {
      return { ok: true, timing: { kind: 'at', at: specStr } }
    }

    const strippedDelay = specStr.replace(/^in\s+/i, '').trim()
    const delaySec = parseDurationToSeconds(strippedDelay)
    if (delaySec !== null) {
      return { ok: true, timing: { kind: 'after', after_seconds: delaySec } }
    }

    return {
      ok: false,
      message: `Invalid schedule timing "${specStr}". Use duration (e.g. 10s, 10m, 2h, 1d), ISO timestamp, or 5-field cron.`,
    }
  }

  return { ok: true, timing: { kind: 'after', after_seconds: 3600 } }
}

export function createFleetRoutes(shared: DshAdapterSharedContext): {
  handler: RouteHandler
  attachFleetSync(): () => void
} {
  const locallyDisabledMcp = new Set<string>()
  const shellsById = new Map<string, ManagedShellEntry>()
  const shellIdByDshExecId = new Map<string, string>()
  const jobStartedAtById = new Map<string, number>()
  const knownJobSignatures = new Map<string, { readonly sig: string; readonly info: JobInfo }>()

  let lastMcpSignature = ''
  let lastResourceSignature = ''

  const emitSse = (type: string, data: Record<string, unknown>): void => {
    const loc = shared.location()
    shared.sse.emit({
      id: Event.ID.create(),
      type,
      created: Date.now(),
      location: {
        directory: loc.directory,
        ...(loc.workspaceID !== undefined ? { workspaceID: loc.workspaceID } : {}),
      },
      data,
    })
  }

  const buildMcpList = (): McpServer[] =>
    collectRawMcpRows(shared).map(row => mapMcpRowToServer(row, locallyDisabledMcp))

  const buildJobsList = (): JobInfo[] => {
    const now = Date.now()
    const rootSessionID = ensureSessionIdPrefix(
      shared.idCodec.toSessionId(shared.bridge.state.sessionId || 'default'),
    )
    const jobs: JobInfo[] = []

    // 1. Child subagents (`Job.Subagent`)
    for (const sub of collectRawSubagents(shared)) {
      const jobId = `job_sub_${sub.sessionId}`
      let started = jobStartedAtById.get(jobId)
      if (started === undefined) {
        started = typeof sub.elapsedMs === 'number' && sub.elapsedMs > 0 ? Math.max(0, now - sub.elapsedMs) : now
        jobStartedAtById.set(jobId, started)
      }
      const isRunning = sub.status === 'running' || sub.activeTurn === true
      const status: JobInfo['status'] = isRunning
        ? 'running'
        : sub.status === 'failed'
          ? 'error'
          : sub.status === 'cancelled'
            ? 'cancelled'
            : 'completed'
      const parentSessionID = ensureSessionIdPrefix(
        shared.idCodec.toSessionId(sub.parentSessionId || shared.bridge.state.sessionId || 'default'),
      )
      const childSessionID = ensureSessionIdPrefix(shared.idCodec.toSessionId(sub.sessionId))
      const description =
        (typeof sub.label === 'string' && sub.label.trim().length > 0 ? sub.label.trim() : undefined)
        ?? (typeof sub.role === 'string' && sub.role.trim().length > 0 ? sub.role.trim() : undefined)
        ?? sub.name
        ?? `Subagent ${sub.sessionId}`

      jobs.push({
        kind: 'subagent',
        id: jobId,
        sessionID: parentSessionID,
        childSessionID,
        agent: sub.role || sub.mode || sub.name || 'subagent',
        title: sub.label || sub.name || `Subagent ${sub.sessionId.slice(0, 8)}`,
        description,
        status,
        time: {
          started,
          ...(!isRunning ? { completed: started + Math.max(0, sub.elapsedMs ?? 0) } : {}),
        },
      } as JobInfo)
    }

    // 2. PTC workflow runs (`Job.CodeMode` for `ScriptsTab`)
    for (const wf of (shared.bridge.state.fleet?.workflows ?? []) as readonly WorkflowRunRow[]) {
      const jobId = wf.runId
      let started = jobStartedAtById.get(jobId)
      if (started === undefined) {
        started = now
        jobStartedAtById.set(jobId, started)
      }
      const wfSessionID = ensureSessionIdPrefix(
        shared.idCodec.toSessionId(wf.sessionId || shared.bridge.state.sessionId || 'default'),
      )
      const lastLog = wf.logs.length > 0 ? wf.logs[wf.logs.length - 1] : undefined
      jobs.push({
        kind: 'codemode',
        id: jobId,
        sessionID: wfSessionID,
        title: wf.name.startsWith('[PTC]') ? wf.name : `[PTC] ${wf.name}`,
        status: wf.status,
        time: {
          started,
          ...(wf.status !== 'running' ? { completed: now } : {}),
        },
        ...(wf.currentPhase !== undefined || lastLog !== undefined || wf.totalAgents > 0
          ? {
              progress: {
                ...(wf.currentPhase !== undefined ? { phase: wf.currentPhase } : {}),
                ...(lastLog !== undefined ? { message: lastLog } : {}),
                ...(wf.totalAgents > 0
                  ? { progress: Math.max(0, wf.totalAgents - wf.activeAgents), total: wf.totalAgents }
                  : {}),
              },
            }
          : {}),
      } as JobInfo)
    }

    // 3. Session background jobs (`Job.Shell`)
    for (const bg of collectRawBackgroundJobs(shared)) {
      const status: JobInfo['status'] =
        bg.status === 'running'
          ? 'running'
          : bg.status === 'killed'
            ? 'cancelled'
            : bg.status === 'failed'
              ? 'error'
              : 'completed'
      const shellID = bg.jobId.startsWith('sh_') ? bg.jobId : `sh_job_${bg.jobId}`
      jobs.push({
        kind: 'shell',
        id: bg.jobId,
        sessionID: rootSessionID,
        shellID,
        command: bg.detail || bg.label,
        title: bg.label,
        status,
        time: {
          started: bg.startedAt || now,
          ...(bg.finishedAt !== undefined ? { completed: bg.finishedAt } : {}),
        },
        ...(bg.outputPreview !== undefined ? { progress: { message: bg.outputPreview } } : {}),
      } as JobInfo)
    }

    return jobs
  }

  const syncBridgeShellExecutions = (emitEvents: boolean): void => {
    const executions: readonly ShellExecutionItem[] = shared.bridge.state.shellExecutions ?? []
    const defaultSessionID = ensureSessionIdPrefix(
      shared.idCodec.toSessionId(shared.bridge.state.sessionId || 'default'),
    )

    for (const exec of executions) {
      let shellId = shellIdByDshExecId.get(exec.id)
      let entry = shellId !== undefined ? shellsById.get(shellId) : undefined
      const combinedText = [exec.stdout, exec.stderr].filter(s => s && s.length > 0).join(exec.stdout && exec.stderr ? '\n' : '')
      const mappedStatus: ManagedShellEntry['status'] =
        exec.status === 'running'
          ? 'running'
          : exec.status === 'cancelled'
            ? 'killed'
            : 'exited'

      if (entry === undefined) {
        shellId = exec.id.startsWith('sh_') ? exec.id : Shell.ID.create()
        shellIdByDshExecId.set(exec.id, shellId)
        entry = {
          id: shellId,
          dshExecId: exec.id,
          sessionID: defaultSessionID,
          command: exec.command,
          cwd: shared.bridge.state.cwd || shared.cwd,
          shell: process.env.SHELL || '/bin/bash',
          file: path.join(process.env.TMPDIR || os.tmpdir(), `${shellId}.log`),
          status: mappedStatus,
          ...(exec.exitCode !== null ? { exit: exec.exitCode } : {}),
          metadata: { sessionID: defaultSessionID },
          startedAt: exec.startedAt || Date.now(),
          ...(exec.endedAt !== undefined ? { completedAt: exec.endedAt } : {}),
          outputBuffer: Buffer.from(combinedText, 'utf8'),
          truncated: false,
        }
        shellsById.set(shellId, entry)
        if (emitEvents) {
          const info = toShellInfo(entry)
          emitSse('shell.created', { info })
          emitSse('session.shell.started', { sessionID: defaultSessionID, shell: info })
          if (entry.status !== 'running') {
            emitSse('shell.exited', {
              id: entry.id,
              ...(entry.exit !== undefined ? { exit: entry.exit } : {}),
              status: entry.status,
            })
            emitSse('session.shell.ended', {
              sessionID: defaultSessionID,
              shell: info,
              output: sliceShellOutput(entry, 0, MAX_SHELL_OUTPUT_BYTES),
            })
          }
        }
      } else {
        const wasRunning = entry.status === 'running'
        entry.outputBuffer = Buffer.from(combinedText, 'utf8')
        entry.status = mappedStatus
        if (exec.exitCode !== null) entry.exit = exec.exitCode
        if (exec.endedAt !== undefined) entry.completedAt = exec.endedAt
        else if (wasRunning && mappedStatus !== 'running') entry.completedAt = Date.now()
        if (emitEvents && wasRunning && mappedStatus !== 'running') {
          const info = toShellInfo(entry)
          emitSse('shell.exited', {
            id: entry.id,
            ...(entry.exit !== undefined ? { exit: entry.exit } : {}),
            status: entry.status,
          })
          if (entry.sessionID !== undefined) {
            emitSse('session.shell.ended', {
              sessionID: entry.sessionID,
              shell: info,
              output: sliceShellOutput(entry, 0, MAX_SHELL_OUTPUT_BYTES),
            })
          }
        }
      }
    }
  }

  const executeShellCommand = async (
    command: string,
    options?: {
      readonly cwd?: string
      readonly timeoutMs?: number
      readonly sessionID?: string
      readonly metadata?: Record<string, unknown>
    },
  ): Promise<ManagedShellEntry> => {
    const cleanCommand = command.trim()
    const targetCwd = options?.cwd || shared.bridge.state.cwd || shared.cwd
    const sessionID = options?.sessionID
    const bridgeExt = shared.bridge as unknown as {
      runInlineShell?: (cmd: string, cwd?: string) => Promise<{ stdout?: string; stderr?: string; exitCode?: number } | void>
    }

    // Path A: Bridge provides `runInlineShell` or `runShellCommand`
    if (typeof bridgeExt.runInlineShell === 'function') {
      const shellId = Shell.ID.create()
      const entry: ManagedShellEntry = {
        id: shellId,
        ...(sessionID !== undefined ? { sessionID } : {}),
        command: cleanCommand,
        cwd: targetCwd,
        shell: process.env.SHELL || '/bin/bash',
        file: path.join(process.env.TMPDIR || os.tmpdir(), `${shellId}.log`),
        status: 'running',
        metadata: {
          ...(options?.metadata ?? {}),
          ...(sessionID !== undefined ? { sessionID } : {}),
        },
        startedAt: Date.now(),
        outputBuffer: Buffer.alloc(0),
        truncated: false,
      }
      shellsById.set(shellId, entry)
      const initialInfo = toShellInfo(entry)
      emitSse('shell.created', { info: initialInfo })
      if (sessionID !== undefined) {
        emitSse('session.shell.started', { sessionID, shell: initialInfo })
      }
      void bridgeExt
        .runInlineShell(cleanCommand, targetCwd)
        .then((res) => {
          if (isPlainRecord(res)) {
            if (typeof res.stdout === 'string') appendShellBytes(entry, res.stdout)
            if (typeof res.stderr === 'string') appendShellBytes(entry, res.stderr)
            entry.exit = typeof res.exitCode === 'number' ? res.exitCode : 0
          } else {
            entry.exit = 0
          }
          if (entry.status === 'running') entry.status = 'exited'
          entry.completedAt = Date.now()
          const endedInfo = toShellInfo(entry)
          emitSse('shell.exited', { id: entry.id, ...(entry.exit !== undefined ? { exit: entry.exit } : {}), status: entry.status })
          if (sessionID !== undefined) {
            emitSse('session.shell.ended', {
              sessionID,
              shell: endedInfo,
              output: sliceShellOutput(entry, 0, MAX_SHELL_OUTPUT_BYTES),
            })
          }
        })
        .catch((err) => {
          appendShellBytes(entry, errorMessageText(err))
          entry.exit = 1
          if (entry.status === 'running') entry.status = 'exited'
          entry.completedAt = Date.now()
          const endedInfo = toShellInfo(entry)
          emitSse('shell.exited', { id: entry.id, exit: 1, status: entry.status })
          if (sessionID !== undefined) {
            emitSse('session.shell.ended', {
              sessionID,
              shell: endedInfo,
              output: sliceShellOutput(entry, 0, MAX_SHELL_OUTPUT_BYTES),
            })
          }
        })
      return entry
    }

    if (typeof shared.bridge.runShellCommand === 'function') {
      const beforeIds = new Set((shared.bridge.state.shellExecutions ?? []).map(e => e.id))
      const runPromise = shared.bridge.runShellCommand(cleanCommand)
      syncBridgeShellExecutions(true)
      const createdExec = (shared.bridge.state.shellExecutions ?? []).find(e => !beforeIds.has(e.id))
      if (createdExec !== undefined) {
        const mappedId = shellIdByDshExecId.get(createdExec.id)
        const existing = mappedId !== undefined ? shellsById.get(mappedId) : undefined
        if (existing !== undefined) {
          void runPromise.finally(() => {
            syncBridgeShellExecutions(true)
          })
          return existing
        }
      }

      const shellId = Shell.ID.create()
      const entry: ManagedShellEntry = {
        id: shellId,
        ...(sessionID !== undefined ? { sessionID } : {}),
        command: cleanCommand,
        cwd: targetCwd,
        shell: process.env.SHELL || '/bin/bash',
        file: path.join(process.env.TMPDIR || os.tmpdir(), `${shellId}.log`),
        status: 'running',
        metadata: {
          ...(options?.metadata ?? {}),
          ...(sessionID !== undefined ? { sessionID } : {}),
        },
        startedAt: Date.now(),
        outputBuffer: Buffer.alloc(0),
        truncated: false,
      }
      shellsById.set(shellId, entry)
      const initialInfo = toShellInfo(entry)
      emitSse('shell.created', { info: initialInfo })
      if (sessionID !== undefined) {
        emitSse('session.shell.started', { sessionID, shell: initialInfo })
      }
      void runPromise
        .then(() => {
          const postExec = (shared.bridge.state.shellExecutions ?? []).find(e => !beforeIds.has(e.id))
          if (postExec !== undefined) {
            const combined = [postExec.stdout, postExec.stderr].filter(Boolean).join('\n')
            entry.outputBuffer = Buffer.from(combined, 'utf8')
            entry.exit = postExec.exitCode ?? 0
          } else {
            entry.exit = 0
          }
          if (entry.status === 'running') entry.status = 'exited'
          entry.completedAt = Date.now()
          const endedInfo = toShellInfo(entry)
          emitSse('shell.exited', { id: entry.id, ...(entry.exit !== undefined ? { exit: entry.exit } : {}), status: entry.status })
          if (sessionID !== undefined) {
            emitSse('session.shell.ended', {
              sessionID,
              shell: endedInfo,
              output: sliceShellOutput(entry, 0, MAX_SHELL_OUTPUT_BYTES),
            })
          }
        })
        .catch((err) => {
          appendShellBytes(entry, errorMessageText(err))
          entry.exit = 1
          if (entry.status === 'running') entry.status = 'exited'
          entry.completedAt = Date.now()
          const endedInfo = toShellInfo(entry)
          emitSse('shell.exited', { id: entry.id, exit: 1, status: entry.status })
          if (sessionID !== undefined) {
            emitSse('session.shell.ended', {
              sessionID,
              shell: endedInfo,
              output: sliceShellOutput(entry, 0, MAX_SHELL_OUTPUT_BYTES),
            })
          }
        })
      return entry
    }

    // Path B: Fallback sanitized child process execution when mock bridge omits runShellCommand
    const shellBin = process.env.SHELL || '/bin/bash'
    const childEnv: NodeJS.ProcessEnv = { ...process.env }
    sanitizeChildShellEnvironment(childEnv)
    const shellId = Shell.ID.create()
    const entry: ManagedShellEntry = {
      id: shellId,
      ...(sessionID !== undefined ? { sessionID } : {}),
      command: cleanCommand,
      cwd: targetCwd,
      shell: shellBin,
      file: path.join(process.env.TMPDIR || os.tmpdir(), `${shellId}.log`),
      status: 'running',
      metadata: {
        ...(options?.metadata ?? {}),
        ...(sessionID !== undefined ? { sessionID } : {}),
      },
      startedAt: Date.now(),
      outputBuffer: Buffer.alloc(0),
      truncated: false,
    }
    shellsById.set(shellId, entry)

    const child = spawn(shellBin, ['-c', cleanCommand], {
      cwd: targetCwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    entry.child = child
    if (child.pid !== undefined) entry.pid = child.pid

    const initialInfo = toShellInfo(entry)
    emitSse('shell.created', { info: initialInfo })
    if (sessionID !== undefined) {
      emitSse('session.shell.started', { sessionID, shell: initialInfo })
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined
    if (typeof options?.timeoutMs === 'number' && options.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        if (entry.status === 'running') {
          entry.status = 'timeout'
          child.kill('SIGTERM')
        }
      }, options.timeoutMs)
      timeoutHandle.unref?.()
    }

    child.stdout?.on('data', (chunk: Buffer) => appendShellBytes(entry, chunk))
    child.stderr?.on('data', (chunk: Buffer) => appendShellBytes(entry, chunk))
    child.on('close', (code, signal) => {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle)
      entry.child = undefined
      if (code !== null) entry.exit = code
      if (signal !== null) entry.signal = signal
      if (entry.status === 'running') {
        entry.status = 'exited'
      }
      entry.completedAt = Date.now()
      const endedInfo = toShellInfo(entry)
      emitSse('shell.exited', {
        id: entry.id,
        ...(entry.exit !== undefined ? { exit: entry.exit } : {}),
        status: entry.status,
      })
      if (sessionID !== undefined) {
        emitSse('session.shell.ended', {
          sessionID,
          shell: endedInfo,
          output: sliceShellOutput(entry, 0, MAX_SHELL_OUTPUT_BYTES),
        })
      }
    })

    return entry
  }

  const reconcileFleetState = (emitEvents: boolean): void => {
    // 1. MCP servers & resources
    const mcpServers = buildMcpList()
    const nextMcpSig = JSON.stringify(mcpServers)
    if (nextMcpSig !== lastMcpSignature) {
      const initialized = lastMcpSignature !== ''
      lastMcpSignature = nextMcpSig
      if (emitEvents && initialized) {
        emitSse('mcp.status.changed', {})
      }
    }

    const resourceCatalog = collectMcpResources(shared)
    const nextResSig = JSON.stringify(resourceCatalog)
    if (nextResSig !== lastResourceSignature) {
      const initialized = lastResourceSignature !== ''
      lastResourceSignature = nextResSig
      if (emitEvents && initialized) {
        emitSse('mcp.resources.changed', {})
      }
    }

    // 2. Shell executions from bridge store
    syncBridgeShellExecutions(emitEvents)

    // 3. Jobs (subagents, PTC scripts, background jobs)
    const currentJobs = buildJobsList()
    const seenJobIds = new Set<string>()
    for (const job of currentJobs) {
      seenJobIds.add(job.id)
      const sig = JSON.stringify([job.status, job.title ?? '', job.progress ?? null])
      const prev = knownJobSignatures.get(job.id)
      if (prev === undefined || prev.sig !== sig) {
        knownJobSignatures.set(job.id, { sig, info: job })
        if (emitEvents) {
          emitSse('experimental.job.updated', { info: job })
        }
      }
    }
    for (const [oldId, prev] of [...knownJobSignatures.entries()]) {
      if (!seenJobIds.has(oldId)) {
        knownJobSignatures.delete(oldId)
        if (emitEvents && prev.info.status === 'running') {
          emitSse('experimental.job.updated', {
            info: {
              ...prev.info,
              status: 'completed',
              time: { ...prev.info.time, completed: Date.now() },
            },
          })
        }
      }
    }
  }

  const buildDshCustomStateSnapshot = (overrides?: {
    readonly marketPlugins?: readonly PluginMarketRow[]
    readonly includeImages?: boolean
  }) => {
    const state = shared.bridge.state
    const fleet = state.fleet
    const fleetRec = fleet as unknown as Record<string, unknown> | undefined
    const account = state.account ?? null
    const inspectingSubagentId =
      typeof state.inspectingSubagentId === 'string' && state.inspectingSubagentId.length > 0
        ? ensureSessionIdPrefix(shared.idCodec.toSessionId(state.inspectingSubagentId))
        : null
    const teamTasks = fleet?.teamTasks ?? []
    const teamEnabled = Boolean(fleet?.teamEnabled)
    const activeGoal =
      fleet?.activeGoal
      ?? (isPlainRecord(fleetRec?.goal) ? fleetRec.goal : null)
    const subagents = collectRawSubagents(shared)
    const includeImages = overrides?.includeImages ?? true

    return {
      team: teamTasks,
      teamTasks,
      teamEnabled,
      goal: activeGoal,
      activeGoal,
      subagents,
      schedules: fleet?.schedules ?? [],
      marketPlugins: overrides?.marketPlugins ?? fleet?.marketPlugins ?? [],
      marketIndexes: fleet?.marketIndexes ?? [],
      marketError: fleet?.marketError ?? null,
      presets: state.availablePresets ?? [],
      activePreset: state.activePreset ?? 'default',
      presetLocked: Boolean(state.presetLocked) || (state.transcript?.some((m) => m?.kind === 'user') ?? false),
      permissionMode: state.permissionPreset ?? 'workspace-write',
      permissionPresetOptions: state.permissionPresetOptions ?? [],
      registeredToolNames: state.registeredToolNames ?? [],
      capabilities: (() => {
        const bridgeAny = shared.bridge as unknown as Record<string, unknown>
        return {
          subagents: resolveCtxService(shared.ctx, 'subagents') !== undefined || typeof bridgeAny.inspectSubagent === 'function' || (state.fleet?.subagents?.length ?? 0) > 0,
          teams: resolveCtxService(shared.ctx, 'teams') !== undefined || resolveCtxService(shared.ctx, 'agentTeams') !== undefined || typeof bridgeAny.setTeamMode === 'function' || typeof bridgeAny.toggleTeam === 'function' || Boolean(state.fleet?.teamEnabled) || (state.fleet?.teamTasks?.length ?? 0) > 0 || (state.commands?.some((c) => c.name === 'team') ?? false),
          goals: resolveCtxService(shared.ctx, 'goals') !== undefined || resolveCtxService(shared.ctx, 'goal') !== undefined || Boolean(state.fleet?.activeGoal),
          schedules: resolveCtxService(shared.ctx, 'schedules') !== undefined || resolveCtxService(shared.ctx, 'schedule') !== undefined || typeof bridgeAny.createSchedule === 'function' || typeof bridgeAny.addSchedule === 'function' || Array.isArray(state.fleet?.schedules),
          workflows: resolveCtxService(shared.ctx, 'workflows') !== undefined || resolveCtxService(shared.ctx, 'workflow') !== undefined || (state.fleet?.workflows?.length ?? 0) > 0,
          skills: resolveCtxService(shared.ctx, 'skills') !== undefined,
          settings: resolveCtxService(shared.ctx, 'settings') !== undefined,
          permissionPresets: resolveCtxService(shared.ctx, 'permissionPresets') !== undefined || typeof shared.bridge.setPermissionPreset === 'function' || state.permissionPreset !== null || (state.permissionPresetOptions?.length ?? 0) > 0,
          accountAuth: resolveCtxService(shared.ctx, 'authorization') !== undefined || resolveCtxService(shared.ctx, 'credentials') !== undefined || Boolean(account),
          persistentPty: resolveCtxService(shared.ctx, 'pty') !== undefined || resolveCtxService(shared.ctx, 'terminal') !== undefined,
          pluginManager: resolveCtxService(shared.ctx, 'pluginManager') !== undefined,
        }
      })(),
      connectorAccounts: account?.connectorAccounts ?? [],
      accountState: account,
      feedbackRatings: collectFeedbackRatings(shared),
      inspectingSubagentId,
      rawInspectingSubagentId: state.inspectingSubagentId ?? null,
      renderedImages: includeImages ? collectRenderedImages(shared) : [],
    }
  }

  const handleDshAction = async (request: Request): Promise<Response> => {
    const body = await readJsonBody(request)
    const action = typeof body.action === 'string' ? body.action.trim() : ''
    const payload = isPlainRecord(body.payload) ? body.payload : body
    if (action.length === 0) {
      return errorResponse(400, 'BadRequest', 'Missing required "action" string in /api/dsh/action.')
    }

    try {
      let resultData: unknown = null
      let stateOverrides: { readonly marketPlugins?: readonly PluginMarketRow[] } | undefined

      switch (action) {
        case 'setPermissionMode':
        case 'setPermissionPreset': {
          const preset =
            (typeof payload.mode === 'string' ? payload.mode : undefined)
            ?? (typeof payload.preset === 'string' ? payload.preset : undefined)
            ?? (typeof payload.permissionMode === 'string' ? payload.permissionMode : undefined)
            ?? (typeof payload.permissionPreset === 'string' ? payload.permissionPreset : '')
          if (preset.trim().length === 0) {
            return errorResponse(400, 'BadRequest', `${action} requires a non-empty mode/preset.`)
          }
          const resolvedPreset = resolvePermissionPresetName(
            preset,
            shared.bridge.state.permissionPresetOptions,
          )
          shared.bridge.clearInlineError?.('permission')
          await shared.bridge.setPermissionPreset?.(resolvedPreset)
          const permErr = shared.bridge.state.inlineErrors?.permission
          if (typeof permErr === 'string' && permErr.length > 0) {
            return errorResponse(400, 'PermissionPresetError', permErr)
          }
          const effectivePreset = shared.bridge.state.permissionPreset ?? resolvedPreset
          resultData = {
            permissionMode: effectivePreset,
            permissionPreset: effectivePreset,
          }
          break
        }

        case 'selectPreset': {
          const presetName =
            (typeof payload.preset === 'string' ? payload.preset : undefined)
            ?? (typeof payload.name === 'string' ? payload.name : '')
          if (presetName.trim().length === 0) {
            return errorResponse(400, 'BadRequest', 'selectPreset requires a non-empty preset name.')
          }
          shared.bridge.clearInlineError?.('prompt')
          await shared.bridge.setAgentPreset?.(presetName.trim())
          const err = shared.bridge.state.inlineErrors?.prompt
          if (typeof err === 'string' && err.length > 0) {
            return errorResponse(400, 'PresetSelectionError', err)
          }
          resultData = { activePreset: shared.bridge.state.activePreset ?? presetName.trim() }
          break
        }

        case 'searchPluginMarket': {
          const query = typeof payload.query === 'string' ? payload.query : ''
          const rows = (await shared.bridge.searchPluginMarket?.(query)) ?? []
          stateOverrides = { marketPlugins: rows }
          resultData = {
            marketPlugins: rows,
            marketIndexes: shared.bridge.state.fleet?.marketIndexes ?? [],
            marketError: shared.bridge.state.fleet?.marketError ?? null,
          }
          break
        }

        case 'installMarketPlugin': {
          shared.bridge.clearInlineError?.('plugin')
          if (payload.remove === true && typeof payload.name === 'string') {
            await shared.bridge.removePluginBundle?.(payload.name)
          } else {
            const target: PluginMarketRow | string | undefined = isPlainRecord(payload.row)
              ? (payload.row as unknown as PluginMarketRow)
              : isPlainRecord(payload.plugin)
                ? (payload.plugin as unknown as PluginMarketRow)
                : typeof payload.spec === 'string'
                  ? payload.spec
                  : typeof payload.plugin === 'string'
                    ? payload.plugin
                    : typeof payload.installSpec === 'string'
                      ? payload.installSpec
                      : undefined
            if (target === undefined || (typeof target === 'string' && target.trim().length === 0)) {
              return errorResponse(400, 'BadRequest', 'installMarketPlugin requires row, plugin, or spec.')
            }
            await shared.bridge.installMarketPlugin?.(target)
          }
          const pluginErr = shared.bridge.state.inlineErrors?.plugin
          if (typeof pluginErr === 'string' && pluginErr.length > 0) {
            return errorResponse(400, 'PluginMarketError', pluginErr)
          }
          resultData = { installed: true }
          break
        }

        case 'setPluginMarketIndexes': {
          const urls = Array.isArray(payload.urls)
            ? payload.urls.filter((u): u is string => typeof u === 'string')
            : []
          shared.bridge.clearInlineError?.('plugin')
          await shared.bridge.setPluginMarketIndexes?.(urls)
          const idxErr = shared.bridge.state.inlineErrors?.plugin
          if (typeof idxErr === 'string' && idxErr.length > 0) {
            return errorResponse(400, 'PluginMarketError', idxErr)
          }
          resultData = { marketIndexes: shared.bridge.state.fleet?.marketIndexes ?? [] }
          break
        }

        case 'createSchedule': {
          const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : ''
          if (prompt.length === 0) {
            return errorResponse(400, 'BadRequest', 'createSchedule requires a non-empty prompt.')
          }
          const title =
            typeof payload.title === 'string' && payload.title.trim().length > 0
              ? payload.title.trim().slice(0, 120)
              : prompt.slice(0, 60)
          const scheduleSvc = resolveCtxService<{
            remoteCreate?: (req: Record<string, unknown>) => Promise<unknown>
            create?: (req: Record<string, unknown>, actorSessionId?: string) => Promise<unknown>
          }>(shared.ctx, 'schedule')

          const timingRes = resolveScheduleTiming(payload)
          if (!timingRes.ok) {
            return errorResponse(400, 'BadRequest', timingRes.message)
          }
          const timing = timingRes.timing

          if (scheduleSvc !== undefined && typeof scheduleSvc.remoteCreate === 'function') {
            resultData = await scheduleSvc.remoteCreate({
              title,
              prompt,
              timing,
              ...(isPlainRecord(payload.target) ? { target: payload.target } : {}),
            })
            await shared.bridge.refreshFleet?.()
          } else if (scheduleSvc !== undefined && typeof scheduleSvc.create === 'function') {
            resultData = await scheduleSvc.create(
              {
                title,
                prompt,
                timing,
                ...(isPlainRecord(payload.target) ? { target: payload.target } : {}),
              },
              shared.bridge.state.sessionId || undefined,
            )
            await shared.bridge.refreshFleet?.()
          } else {
            const bridgeExt = shared.bridge as unknown as {
              createScheduleTask?: (input: Record<string, unknown>) => Promise<unknown>
            }
            if (typeof bridgeExt.createScheduleTask === 'function') {
              resultData = await bridgeExt.createScheduleTask({ title, prompt, timing })
            } else {
              return errorResponse(400, 'ScheduleServiceUnavailable', 'Schedule service (ctx.schedule) is not mounted.')
            }
          }
          break
        }

        case 'deleteSchedule': {
          const id = typeof payload.id === 'string' ? payload.id.trim() : ''
          if (id.length === 0) return errorResponse(400, 'BadRequest', 'deleteSchedule requires schedule id.')
          shared.bridge.clearInlineError?.('prompt')
          await shared.bridge.manageScheduleTask?.('delete', id)
          const err = shared.bridge.state.inlineErrors?.prompt
          if (typeof err === 'string' && err.length > 0) return errorResponse(400, 'ScheduleError', err)
          resultData = { deleted: id }
          break
        }

        case 'toggleSchedule': {
          const id = typeof payload.id === 'string' ? payload.id.trim() : ''
          if (id.length === 0) return errorResponse(400, 'BadRequest', 'toggleSchedule requires schedule id.')
          const existing = (shared.bridge.state.fleet?.schedules ?? []).find(s => s.id === id)
          const explicitAction =
            payload.action === 'pause' || payload.action === 'resume'
              ? payload.action
              : typeof payload.enabled === 'boolean'
                ? (payload.enabled ? 'resume' : 'pause')
                : typeof payload.active === 'boolean'
                  ? (payload.active ? 'resume' : 'pause')
                  : existing?.status === 'active'
                    ? 'pause'
                    : 'resume'
          shared.bridge.clearInlineError?.('prompt')
          await shared.bridge.manageScheduleTask?.(explicitAction, id)
          const err = shared.bridge.state.inlineErrors?.prompt
          if (typeof err === 'string' && err.length > 0) return errorResponse(400, 'ScheduleError', err)
          resultData = { id, action: explicitAction }
          break
        }

        case 'importChatArchive': {
          const archivePath =
            (typeof payload.path === 'string' ? payload.path : undefined)
            ?? (typeof payload.archivePath === 'string' ? payload.archivePath : '')
          shared.bridge.clearInlineError?.('prompt')
          await shared.bridge.importDeepseekChatArchive?.(archivePath.trim())
          const rawErr = shared.bridge.state.inlineErrors?.prompt
          if (typeof rawErr === 'string' && rawErr.length > 0) {
            const localizedErr = /manifest\.json|conversations\.json/i.test(rawErr)
              ? '导入失败：归档中缺少 manifest.json 或 conversations.json 清单文件'
              : /not a zip|invalid zip|end of central directory|corrupt/i.test(rawErr)
                ? '导入失败：文件不是有效的 DeepSeek .zip 导出归档'
                : rawErr
            return errorResponse(400, 'ImportError', localizedErr)
          }
          resultData = { imported: true }
          break
        }

        case 'exportSessionLog': {
          shared.bridge.clearInlineError?.('prompt')
          const bridgeExt = shared.bridge as unknown as {
            exportSessionLog?: (arg?: string) => Promise<unknown>
          }
          const targetArg =
            typeof payload.path === 'string' && payload.path.trim().length > 0
              ? payload.path.trim()
              : (typeof payload.format === 'string' && payload.format.trim().length > 0 ? payload.format.trim() : 'zip')
          if (payload.source === 'account') {
            await shared.bridge.openChatHistoryExport?.()
          } else if (typeof bridgeExt.exportSessionLog === 'function') {
            resultData = await bridgeExt.exportSessionLog(targetArg)
          } else {
            await shared.bridge.submitInput(`/export ${targetArg}`)
          }
          const err = shared.bridge.state.inlineErrors?.prompt
          if (typeof err === 'string' && err.length > 0) return errorResponse(400, 'ExportError', err)
          resultData = resultData ?? { exported: targetArg }
          break
        }

        case 'submitMessageFeedback': {
          const rating = normalizeFeedbackRating(payload)
          if (rating === undefined) {
            return errorResponse(
              400,
              'BadRequest',
              'submitMessageFeedback requires rating or vote ("up" | "down" | "helpful" | "unhelpful").',
            )
          }
          const note = typeof payload.note === 'string' ? payload.note : (typeof payload.comment === 'string' ? payload.comment : undefined)
          shared.bridge.clearInlineError?.('prompt')
          await shared.bridge.submitMessageFeedback?.(rating, note)
          const err = shared.bridge.state.inlineErrors?.prompt
          if (typeof err === 'string' && err.length > 0) return errorResponse(400, 'FeedbackError', err)
          resultData = { rating }
          break
        }

        case 'inspectSubagent': {
          const rawId = payload.sessionId ?? payload.childSessionId ?? null
          const targetDshId =
            typeof rawId === 'string' && rawId.trim().length > 0
              ? safeTry(() => shared.idCodec.fromSessionId(rawId.trim()), rawId.trim())
              : null
          await shared.bridge.inspectSubagent?.(targetDshId)
          resultData = {
            inspectingSubagentId:
              targetDshId !== null ? ensureSessionIdPrefix(shared.idCodec.toSessionId(targetDshId)) : null,
          }
          break
        }

        case 'pauseResumeGoal': {
          const activePhase = shared.bridge.state.fleet?.activeGoal?.phase
          const goalAction: 'pause' | 'resume' =
            payload.action === 'pause' || payload.action === 'resume'
              ? payload.action
              : activePhase === 'active'
                ? 'pause'
                : 'resume'
          shared.bridge.clearInlineError?.('prompt')
          await shared.bridge.pauseResumeGoal?.(goalAction)
          const err = shared.bridge.state.inlineErrors?.prompt
          if (typeof err === 'string' && err.length > 0) return errorResponse(400, 'GoalError', err)
          resultData = { action: goalAction, goal: shared.bridge.state.fleet?.activeGoal ?? null }
          break
        }

        case 'stopGoal': {
          shared.bridge.clearInlineError?.('prompt')
          const goalsSvc = resolveCtxService<{
            clear?: (agent: unknown, ref: { id: string; revision: number }) => unknown
          }>(shared.ctx, 'goals')
          const curGoal = shared.bridge.state.fleet?.activeGoal ?? null
          const liveAgent = safeTry(
            () => (shared.ctx as unknown as { agents?: { get?: (id: string) => unknown } }).agents?.get?.(shared.bridge.state.sessionId),
            undefined,
          )
          if (goalsSvc !== undefined && typeof goalsSvc.clear === 'function' && curGoal !== null && liveAgent !== undefined) {
            safeTry(() => goalsSvc.clear!(liveAgent, { id: curGoal.id, revision: curGoal.revision }), undefined)
            await shared.bridge.refreshFleet?.()
          } else {
            const bridgeExt = shared.bridge as unknown as { stopGoal?: () => Promise<void> }
            if (typeof bridgeExt.stopGoal === 'function') {
              await bridgeExt.stopGoal()
            } else {
              await shared.bridge.submitInput('/goal clear')
            }
          }
          resultData = { stopped: true }
          break
        }

        case 'cancelWorkflowRun': {
          const runId = typeof payload.runId === 'string' ? payload.runId.trim() : (typeof payload.id === 'string' ? payload.id.trim() : '')
          if (runId.length === 0) return errorResponse(400, 'BadRequest', 'cancelWorkflowRun requires runId.')
          await shared.bridge.cancelWorkflowRun?.(runId)
          reconcileFleetState(true)
          resultData = { cancelled: runId }
          break
        }

        case 'runConnectorOp': {
          const key = typeof payload.key === 'string' ? payload.key.trim() : ''
          if (key.length === 0) return errorResponse(400, 'BadRequest', 'runConnectorOp requires connector key.')
          const operation = typeof payload.operation === 'string' ? payload.operation : undefined
          await shared.bridge.runConnectorAccountOperation?.(key, operation)
          resultData = { key, operation: operation ?? 'default' }
          break
        }

        case 'cancelConnectorOp': {
          const key = typeof payload.key === 'string' ? payload.key.trim() : ''
          if (key.length === 0) return errorResponse(400, 'BadRequest', 'cancelConnectorOp requires connector key.')
          const operationId = typeof payload.operationId === 'string' ? payload.operationId : undefined
          await shared.bridge.cancelConnectorAccountOperation?.(key, operationId)
          resultData = { key, cancelled: true }
          break
        }

        case 'setAgentTeamEnabled': {
          const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : !shared.bridge.state.fleet?.teamEnabled
          shared.bridge.clearInlineError?.('prompt')
          await shared.bridge.setAgentTeamEnabled?.(enabled)
          const err = shared.bridge.state.inlineErrors?.prompt
          if (typeof err === 'string' && err.length > 0) return errorResponse(400, 'TeamError', err)
          resultData = { enabled }
          break
        }

        case 'steerSubagent': {
          const rawChild = typeof payload.childSessionId === 'string' ? payload.childSessionId : (typeof payload.sessionId === 'string' ? payload.sessionId : '')
          const text = typeof payload.text === 'string' ? payload.text : ''
          const childDshId = safeTry(() => shared.idCodec.fromSessionId(rawChild), rawChild)
          await shared.bridge.steerSubagent?.(childDshId, text)
          resultData = { steered: childDshId }
          break
        }

        case 'interruptSubagent': {
          const rawChild = typeof payload.childSessionId === 'string' ? payload.childSessionId : (typeof payload.sessionId === 'string' ? payload.sessionId : '')
          const childDshId = safeTry(() => shared.idCodec.fromSessionId(rawChild), rawChild)
          await shared.bridge.interruptSubagent?.(childDshId)
          resultData = { interrupted: childDshId }
          break
        }

        case 'triggerActionCard': {
          const cardId = typeof payload.cardId === 'string' ? payload.cardId : ''
          const verb = typeof payload.verb === 'string' ? payload.verb : ''
          await shared.bridge.triggerActionCard?.(cardId, verb)
          resultData = { cardId, verb }
          break
        }

        case 'signOutAccount': {
          shared.bridge.clearInlineError?.('account')
          const bridgeExt = shared.bridge as unknown as {
            clearApiKey?: (ref?: string) => Promise<void>
          }
          if (typeof payload.ref === 'string' && payload.ref.trim().length > 0) {
            await shared.bridge.deleteApiKey?.(payload.ref.trim())
          } else {
            if (typeof shared.bridge.signOutAccount === 'function') {
              await shared.bridge.signOutAccount()
            }
            if (payload.clearApiKey === true || typeof shared.bridge.signOutAccount !== 'function') {
              if (typeof bridgeExt.clearApiKey === 'function') {
                await bridgeExt.clearApiKey()
              }
            }
          }
          await shared.bridge.refreshAvailableModels?.()
          const accErr = shared.bridge.state.inlineErrors?.account
          if (typeof accErr === 'string' && accErr.length > 0) {
            return errorResponse(400, 'AccountSignOutError', accErr)
          }
          resultData = { signedOut: true }
          break
        }

        default:
          return errorResponse(400, 'UnsupportedDshAction', `Unknown /api/dsh/action: ${action}`)
      }

      return jsonResponse({
        ok: true,
        data: resultData,
        state: buildDshCustomStateSnapshot(stateOverrides),
      })
    } catch (error) {
      return errorResponse(500, 'DshActionFailed', errorMessageText(error))
    }
  }

  const handler: RouteHandler = async (url, request) => {
    const pathname = url.pathname
    const method = request.method.toUpperCase()

    // --- Custom `/api/dsh/*` Endpoints for DSH Builtin Plugin ---
    if (method === 'GET' && pathname === '/api/dsh/state') {
      const excludeParam = url.searchParams.get('excludeImages')
      const includeParam = url.searchParams.get('includeImages')
      const excludeImages =
        excludeParam === '1'
        || excludeParam === 'true'
        || includeParam === '0'
        || includeParam === 'false'
      return jsonResponse(buildDshCustomStateSnapshot({ includeImages: !excludeImages }))
    }
    if (method === 'POST' && pathname === '/api/dsh/action') {
      return handleDshAction(request)
    }
    type NormalizedSettingField = {
      readonly key: string
      readonly path: string[]
      readonly type: 'boolean' | 'string' | 'number' | 'integer' | 'enum' | 'json'
      readonly enum?: unknown[]
      readonly description?: string
      readonly default?: unknown
      readonly current?: unknown
      readonly isSecret?: boolean
    }
    const extractDescription = (meta: unknown): string | undefined => {
      if (!isPlainRecord(meta)) return undefined
      const desc = meta.description
      if (typeof desc === 'string' && desc.trim().length > 0) return desc.trim()
      if (isPlainRecord(desc)) {
        const zh = desc['zh-CN'] ?? desc.zh ?? desc['zh-cn']
        if (typeof zh === 'string' && zh.trim().length > 0) return zh.trim()
        const en = desc.en ?? desc['en-US']
        if (typeof en === 'string' && en.trim().length > 0) return en.trim()
      }
      return undefined
    }
    const classifySchemaNode = (
      node: unknown,
    ): { type: NormalizedSettingField['type']; enumVals?: unknown[]; description?: string; defaultVal?: unknown; jsonSchema: Record<string, unknown> } => {
      if (!isPlainRecord(node)) return { type: 'json', jsonSchema: {} }
      const rawType = typeof node.type === 'string' ? node.type : ''
      const meta = isPlainRecord(node.meta) ? node.meta : undefined
      const description = extractDescription(meta) ?? (typeof node.description === 'string' ? node.description : undefined)
      const defaultVal = meta !== undefined && 'default' in meta ? meta.default : node.default

      if (rawType === 'boolean') {
        return { type: 'boolean', description, defaultVal, jsonSchema: { type: 'boolean', ...(description ? { description } : {}), ...(defaultVal !== undefined ? { default: defaultVal } : {}) } }
      }
      if (rawType === 'natural') {
        return { type: 'integer', description, defaultVal, jsonSchema: { type: 'integer', ...(description ? { description } : {}), ...(defaultVal !== undefined ? { default: defaultVal } : {}) } }
      }
      if (rawType === 'number' || rawType === 'percent' || rawType === 'integer') {
        const t = rawType === 'integer' ? 'integer' : 'number'
        return { type: t, description, defaultVal, jsonSchema: { type: t, ...(description ? { description } : {}), ...(defaultVal !== undefined ? { default: defaultVal } : {}) } }
      }
      if (rawType === 'string') {
        const enumVals = Array.isArray(node.enum) ? node.enum : undefined
        return {
          type: enumVals && enumVals.length > 0 ? 'enum' : 'string',
          enumVals,
          description,
          defaultVal,
          jsonSchema: { type: 'string', ...(enumVals ? { enum: enumVals } : {}), ...(description ? { description } : {}), ...(defaultVal !== undefined ? { default: defaultVal } : {}) },
        }
      }
      if (rawType === 'union' && Array.isArray(node.list)) {
        const constVals: unknown[] = []
        let allConst = node.list.length > 0
        for (const item of node.list) {
          if (isPlainRecord(item) && item.type === 'const' && 'value' in item) {
            constVals.push(item.value)
          } else {
            allConst = false
          }
        }
        if (allConst) {
          return {
            type: 'enum',
            enumVals: constVals,
            description,
            defaultVal,
            jsonSchema: { enum: constVals, ...(description ? { description } : {}), ...(defaultVal !== undefined ? { default: defaultVal } : {}) },
          }
        }
        const nonNull = node.list.find(item => isPlainRecord(item) && item.type !== 'const' && item.type !== 'never')
        if (nonNull !== undefined) {
          const inner = classifySchemaNode(nonNull)
          return {
            ...inner,
            description: description ?? inner.description,
            defaultVal: defaultVal !== undefined ? defaultVal : inner.defaultVal,
          }
        }
      }
      if (rawType === 'const' && 'value' in node) {
        return { type: 'enum', enumVals: [node.value], description, defaultVal: defaultVal ?? node.value, jsonSchema: { enum: [node.value], ...(description ? { description } : {}) } }
      }
      if (rawType === 'array' || rawType === 'list' || rawType === 'dict' || rawType === 'object') {
        return { type: 'json', description, defaultVal, jsonSchema: { type: rawType === 'array' || rawType === 'list' ? 'array' : 'object', ...(description ? { description } : {}), ...(defaultVal !== undefined ? { default: defaultVal } : {}) } }
      }
      return { type: 'json', description, defaultVal, jsonSchema: { ...(description ? { description } : {}), ...(defaultVal !== undefined ? { default: defaultVal } : {}) } }
    }
    const extractSchemaDictEntries = (node: unknown, out: Map<string, unknown>): void => {
      if (!isPlainRecord(node)) return
      const rawType = typeof node.type === 'string' ? node.type : ''
      if ((rawType === 'object' || rawType === 'dict') && isPlainRecord(node.dict)) {
        for (const [k, v] of Object.entries(node.dict)) {
          if (!out.has(k)) out.set(k, v)
        }
      }
      if (isPlainRecord(node.properties)) {
        for (const [k, v] of Object.entries(node.properties)) {
          if (!out.has(k)) out.set(k, v)
        }
      }
      if (rawType === 'intersect' && Array.isArray(node.list)) {
        for (const branch of node.list) {
          extractSchemaDictEntries(branch, out)
        }
      }
    }
    const inferFieldTypeFromValue = (val: unknown): NormalizedSettingField['type'] => {
      if (typeof val === 'boolean') return 'boolean'
      if (typeof val === 'number') return Number.isInteger(val) ? 'integer' : 'number'
      if (typeof val === 'string') return 'string'
      return 'json'
    }
    const redactSettingsDescriptors = (rawDescriptors: unknown): unknown[] => {
      if (!Array.isArray(rawDescriptors)) return []
      return rawDescriptors.map((raw) => {
        if (!isPlainRecord(raw)) return raw
        const secrets = Array.isArray(raw.secrets) ? raw.secrets : []
        const secretKeySet = new Set<string>()
        const redactedValue = isPlainRecord(raw.value) ? { ...raw.value } : raw.value
        const secretMeta = secrets.map((sec) => {
          if (!isPlainRecord(sec)) return sec
          const fieldPath = typeof sec.path === 'string'
            ? sec.path
            : (Array.isArray(sec.path) ? sec.path.join('.') : undefined)
          const hasSecret = sec.hasSecret === true || sec.configured === true || sec.present === true
          if (fieldPath) {
            secretKeySet.add(fieldPath)
            const leaf = fieldPath.split('.').pop()
            if (leaf) secretKeySet.add(leaf)
          }
          if (isPlainRecord(redactedValue) && fieldPath && fieldPath in redactedValue) {
            redactedValue[fieldPath] = '••••••••'
          }
          return { ...sec, hasSecret }
        })

        const maskSecretValue = (val: unknown, isSecretField: boolean): unknown => {
          if (typeof val === 'string') {
            if (isSecretField && val.length > 0) return '••••••••'
            return val.replace(/sk-[A-Za-z0-9_-]{6,}/g, '••••••••')
          }
          return val
        }

        const dictEntries = new Map<string, unknown>()
        extractSchemaDictEntries(raw.schema, dictEntries)
        const valueObj = isPlainRecord(redactedValue) ? redactedValue : undefined
        if (valueObj !== undefined) {
          for (const k of Object.keys(valueObj)) {
            if (!dictEntries.has(k)) dictEntries.set(k, undefined)
          }
        }
        const normalizedProperties: Record<string, unknown> = {}
        const fields: NormalizedSettingField[] = []
        for (const [key, schemaNode] of dictEntries.entries()) {
          if (isPlainRecord(schemaNode) && isPlainRecord(schemaNode.meta) && schemaNode.meta.hidden === true) {
            continue
          }
          const hasSecretRole = isPlainRecord(schemaNode) && isPlainRecord(schemaNode.meta) && schemaNode.meta.role === 'secret'
          const isSecret = secretKeySet.has(key) || hasSecretRole || /(?:api[_-]?key|secret|token|password)/iu.test(key)
          const rawCurrent = valueObj !== undefined && key in valueObj ? valueObj[key] : undefined
          const current = maskSecretValue(rawCurrent, isSecret)
          if (valueObj !== undefined && key in valueObj && current !== rawCurrent) {
            valueObj[key] = current
          }
          if (schemaNode !== undefined) {
            const info = classifySchemaNode(schemaNode)
            const maskedDefault = maskSecretValue(info.defaultVal, isSecret)
            normalizedProperties[key] = info.jsonSchema
            fields.push({
              key,
              path: [key],
              type: info.type,
              ...(info.enumVals !== undefined ? { enum: info.enumVals } : {}),
              ...(info.description !== undefined ? { description: info.description } : {}),
              ...(maskedDefault !== undefined ? { default: maskedDefault } : {}),
              ...(current !== undefined ? { current } : {}),
              ...(isSecret ? { isSecret: true } : {}),
            })
          } else {
            const inferred = inferFieldTypeFromValue(rawCurrent)
            normalizedProperties[key] = { type: inferred === 'json' ? 'object' : inferred }
            fields.push({
              key,
              path: [key],
              type: inferred,
              ...(current !== undefined ? { current } : {}),
              ...(isSecret ? { isSecret: true } : {}),
            })
          }
        }
        const normalizedSchema = isPlainRecord(raw.schema)
          ? { ...raw.schema, type: 'object', properties: normalizedProperties }
          : (fields.length > 0 ? { type: 'object', properties: normalizedProperties } : raw.schema)

        return {
          ...raw,
          ...(raw.value !== undefined ? { value: redactedValue } : {}),
          ...(normalizedSchema !== undefined ? { schema: normalizedSchema } : {}),
          fields,
          ...(secrets.length > 0 ? { secrets: secretMeta } : {}),
        }
      })
    }
    const updateController = getOrCreatePluginUpdateController({
      ctx: shared.ctx,
      enableAutoCheck: false,
    })
    const mergeUpdateSettingsDescriptor = (descriptors: unknown[]): unknown[] => {
      const hasUpdateNs = descriptors.some(
        d => isPlainRecord(d) && (d.ns === PLUGIN_UPDATE_SETTINGS_NS || d.namespace === PLUGIN_UPDATE_SETTINGS_NS),
      )
      if (hasUpdateNs) return descriptors
      return [...descriptors, updateController.getSettingsDescriptor()]
    }
    if (method === 'GET' && pathname === '/api/dsh/settings') {
      const settingsSvc = resolveCtxService<{ describe?: (opts?: { redactSecrets?: boolean }) => unknown }>(shared.ctx, 'settings')
      if (settingsSvc === undefined || typeof settingsSvc.describe !== 'function') {
        return jsonResponse({ available: true, descriptors: [updateController.getSettingsDescriptor()] })
      }
      const rawDescriptors = safeTry(() => settingsSvc.describe!({ redactSecrets: true }), [])
      return jsonResponse({ available: true, descriptors: mergeUpdateSettingsDescriptor(redactSettingsDescriptors(rawDescriptors)) })
    }
    if (method === 'POST' && pathname === '/api/dsh/settings') {
      const body = await readJsonBody(request)
      const ns = typeof body.ns === 'string' ? body.ns.trim() : (typeof body.namespace === 'string' ? body.namespace.trim() : '')
      const ops = Array.isArray(body.ops) ? body.ops : []
      const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined
      if (ns.length === 0) {
        return errorResponse(400, 'BadRequest', 'Missing required "ns" string in /api/dsh/settings.')
      }
      if (ns === PLUGIN_UPDATE_SETTINGS_NS) {
        const nextSettings = updateController.applySettingsOps(ops)
        const settingsSvc = resolveCtxService<{ describe?: (opts?: { redactSecrets?: boolean }) => unknown }>(shared.ctx, 'settings')
        const rawHostDescriptors = settingsSvc !== undefined && typeof settingsSvc.describe === 'function'
          ? safeTry(() => settingsSvc.describe!({ redactSecrets: true }), [])
          : []
        return jsonResponse({
          ok: true,
          result: nextSettings,
          descriptors: mergeUpdateSettingsDescriptor(redactSettingsDescriptors(rawHostDescriptors)),
        })
      }
      const settingsSvc = resolveCtxService<{
        describe?: (opts?: { redactSecrets?: boolean }) => unknown
        mutate?: (ns: string, ops: readonly unknown[], expectedRevision?: number) => Promise<unknown> | unknown
      }>(shared.ctx, 'settings')
      if (settingsSvc === undefined || typeof settingsSvc.mutate !== 'function') {
        return errorResponse(503, 'ServiceUnavailable', 'Host settings service is not mounted.')
      }
      try {
        const result = await settingsSvc.mutate(ns, ops, expectedRevision)
        const latest = typeof settingsSvc.describe === 'function'
          ? safeTry(() => settingsSvc.describe!({ redactSecrets: true }), [])
          : []
        const redactedDescriptors = mergeUpdateSettingsDescriptor(redactSettingsDescriptors(latest))
        const secretFieldNames = new Set<string>()
        for (const desc of redactedDescriptors) {
          if (!isPlainRecord(desc) || !Array.isArray(desc.secrets)) continue
          for (const sec of desc.secrets) {
            if (!isPlainRecord(sec)) continue
            const fp = typeof sec.path === 'string'
              ? sec.path
              : (Array.isArray(sec.path) ? sec.path.join('.') : undefined)
            if (fp) {
              secretFieldNames.add(fp)
              const leaf = fp.split('.').pop()
              if (leaf) secretFieldNames.add(leaf)
            }
          }
        }
        const redactMutatePayload = (val: unknown): unknown => {
          if (typeof val === 'string') {
            return /^sk-[A-Za-z0-9_-]{8,}$/.test(val.trim()) ? '••••••••' : val
          }
          if (Array.isArray(val)) return val.map(redactMutatePayload)
          if (!isPlainRecord(val)) return val
          const out: Record<string, unknown> = {}
          for (const [k, v] of Object.entries(val)) {
            if (
              secretFieldNames.has(k)
              || /(?:api[_-]?key|secret|token|password)/iu.test(k)
            ) {
              out[k] = typeof v === 'string' && v.length > 0 ? '••••••••' : v
            } else {
              out[k] = redactMutatePayload(v)
            }
          }
          return out
        }
        const safeResult = redactMutatePayload(result)
        return jsonResponse({ ok: true, result: safeResult, descriptors: redactedDescriptors })
      } catch (err) {
        const msg = errorMessageText(err)
        const code = typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : ''
        if (code === 'SETTINGS_CONFLICT' || /\brevision\b.*\bconflict\b|\brevision\b.*\bmismatch\b/iu.test(msg)) {
          return jsonResponse(
            { error: { type: 'SETTINGS_CONFLICT', message: msg }, code: 'SETTINGS_CONFLICT' },
            { status: 409 },
          )
        }
        return errorResponse(500, 'SettingsMutateError', msg)
      }
    }

    // --- Plugin Auto-Update & Upstream Sync Endpoints (`/api/dsh/update/*`) ---
    if (method === 'GET' && pathname === '/api/dsh/update/status') {
      return jsonResponse(updateController.getStatus())
    }
    if (method === 'POST' && pathname === '/api/dsh/update/check') {
      const body = await readJsonBody(request)
      const source: PluginUpdateSource | undefined =
        body.source === 'git' || body.source === 'registry' ? body.source : undefined
      const checkUpstreamRemote = body.checkUpstreamRemote === true
      const bundleName = typeof body.bundleName === 'string' && body.bundleName.trim().length > 0
        ? body.bundleName.trim()
        : undefined
      const status = await updateController.checkUpdates({ source, checkUpstreamRemote, bundleName })
      return jsonResponse(status)
    }
    if (method === 'POST' && pathname === '/api/dsh/update/apply') {
      const body = await readJsonBody(request)
      const bundleName = typeof body.bundleName === 'string' && body.bundleName.trim().length > 0
        ? body.bundleName.trim()
        : undefined
      const version = typeof body.version === 'string' && body.version.trim().length > 0
        ? body.version.trim()
        : undefined
      const requestId = typeof body.requestId === 'string' && body.requestId.trim().length > 0
        ? body.requestId.trim()
        : undefined
      const result = await updateController.applyUpdate({ bundleName, version, requestId })
      return jsonResponse(result, { status: result.application === 'failed' ? 500 : 200 })
    }
    if (method === 'POST' && pathname === '/api/dsh/update/cancel') {
      const body = await readJsonBody(request)
      const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : ''
      if (requestId.length === 0) {
        return errorResponse(400, 'BadRequest', 'Missing required "requestId" string in /api/dsh/update/cancel.')
      }
      const outcome = await updateController.cancelUpdate(requestId)
      return jsonResponse(outcome)
    }

    // --- MCP Servers & Resources ---
    if (method === 'GET' && pathname === '/api/mcp') {
      return jsonResponse({ location: shared.location(), data: buildMcpList() })
    }
    if (method === 'GET' && pathname === '/mcp') {
      const legacyMap = Object.fromEntries(buildMcpList().map(srv => [srv.name, srv.status]))
      return jsonResponse(legacyMap)
    }
    if (method === 'GET' && pathname === '/api/mcp/resource') {
      return jsonResponse({ location: shared.location(), data: collectMcpResources(shared) })
    }
    if (method === 'GET' && pathname === '/experimental/resource') {
      return jsonResponse({})
    }

    const mcpConnectMatch = /^\/api\/(?:experimental\/)?mcp\/([^/]+)\/(connect|disconnect|auth)$/.exec(pathname)
    if (mcpConnectMatch !== null && method === 'POST') {
      const serverName = decodeURIComponent(mcpConnectMatch[1]!)
      const op = mcpConnectMatch[2]!
      if (op === 'connect') {
        locallyDisabledMcp.delete(serverName)
        await shared.bridge.restartMcpServer?.(serverName)
        await shared.bridge.refreshFleet?.()
        lastMcpSignature = JSON.stringify(buildMcpList())
        emitSse('mcp.status.changed', {})
        emitSse('mcp.resources.changed', {})
        return empty204()
      }
      if (op === 'disconnect') {
        locallyDisabledMcp.add(serverName)
        const mcpManagerEntry = shared.bridge.state.pluginConfigs.find(
          e => e.pluginName.includes('mcp-manager') || e.id.includes('mcp-manager'),
        )
        if (mcpManagerEntry !== undefined) {
          await shared.bridge
            .savePluginConfigField(mcpManagerEntry.id, ['servers', serverName, 'enabled'], false)
            .catch(() => {})
        }
        await shared.bridge.refreshFleet?.()
        lastMcpSignature = JSON.stringify(buildMcpList())
        emitSse('mcp.status.changed', {})
        emitSse('mcp.resources.changed', {})
        return empty204()
      }
      if (op === 'auth') {
        await shared.bridge.authorizeMcpServer?.(serverName, 'start')
        await shared.bridge.refreshFleet?.()
        const updatedRow = collectRawMcpRows(shared).find(r => r.name === serverName)
        emitSse('mcp.status.changed', {})
        emitSse('integration.updated', {})
        return jsonResponse({
          location: shared.location(),
          data: {
            ...(updatedRow?.authorizationUrl !== undefined ? { authorizationUrl: updatedRow.authorizationUrl } : {}),
          },
        })
      }
    }

    const mcpCrudMatch = /^\/api\/(?:experimental\/)?mcp\/([^/]+)$/.exec(pathname)
    if (mcpCrudMatch !== null && mcpCrudMatch[1] !== 'resource') {
      const serverName = decodeURIComponent(mcpCrudMatch[1]!)
      if (method === 'PUT') {
        const body = await readJsonBody(request)
        const cfg = isPlainRecord(body.config) ? body.config : body
        locallyDisabledMcp.delete(serverName)
        const mcpManagerEntry = shared.bridge.state.pluginConfigs.find(
          e => e.pluginName.includes('mcp-manager') || e.id.includes('mcp-manager'),
        )
        if (mcpManagerEntry !== undefined) {
          const dshEntry =
            cfg.type === 'remote' && typeof cfg.url === 'string'
              ? { transport: 'streamable-http', url: cfg.url, enabled: cfg.disabled !== true }
              : Array.isArray(cfg.command) && cfg.command.length > 0
                ? {
                    transport: 'stdio',
                    command: String(cfg.command[0]),
                    args: cfg.command.slice(1).map(String),
                    enabled: cfg.disabled !== true,
                  }
                : cfg
          try {
            await shared.bridge.savePluginConfigField(mcpManagerEntry.id, ['servers', serverName], dshEntry)
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error)
            return errorResponse(500, 'McpConfigSaveError', `保存 MCP 配置失败：${msg}`)
          }
        }
        await shared.bridge.refreshFleet?.()
        emitSse('mcp.status.changed', {})
        emitSse('mcp.resources.changed', {})
        return empty204()
      }
      if (method === 'DELETE') {
        locallyDisabledMcp.delete(serverName)
        const mcpManagerEntry = shared.bridge.state.pluginConfigs.find(
          e => e.pluginName.includes('mcp-manager') || e.id.includes('mcp-manager'),
        )
        if (mcpManagerEntry !== undefined) {
          try {
            await shared.bridge.savePluginConfigField(mcpManagerEntry.id, ['servers', serverName], undefined)
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error)
            return errorResponse(500, 'McpConfigDeleteError', `删除 MCP 配置失败：${msg}`)
          }
        }
        await shared.bridge.refreshFleet?.()
        emitSse('mcp.status.changed', {})
        emitSse('mcp.resources.changed', {})
        return empty204()
      }
    }

    // --- Shell / `!command` Routes ---
    if (pathname === '/api/shell') {
      syncBridgeShellExecutions(false)
      if (method === 'GET') {
        const list = [...shellsById.values()].map(toShellInfo)
        return jsonResponse({ location: shared.location(), data: list })
      }
      if (method === 'POST') {
        const body = await readJsonBody(request)
        const command = typeof body.command === 'string' ? body.command : ''
        if (command.trim().length === 0) {
          return errorResponse(400, 'BadRequest', 'Shell command cannot be empty.')
        }
        const entry = await executeShellCommand(command, {
          ...(typeof body.cwd === 'string' ? { cwd: body.cwd } : {}),
          ...(typeof body.timeout === 'number' ? { timeoutMs: body.timeout } : {}),
          ...(isPlainRecord(body.metadata) ? { metadata: body.metadata } : {}),
        })
        return jsonResponse({ location: shared.location(), data: toShellInfo(entry) })
      }
    }

    const sessionShellMatch = /^\/api\/session\/([^/]+)\/shell$/.exec(pathname)
    if (sessionShellMatch !== null && method === 'POST') {
      const sessionID = decodeURIComponent(sessionShellMatch[1]!)
      const body = await readJsonBody(request)
      const command = typeof body.command === 'string' ? body.command : ''
      if (command.trim().length === 0) {
        return errorResponse(400, 'BadRequest', 'Shell command cannot be empty.')
      }
      await executeShellCommand(command, { sessionID })
      return empty204()
    }

    const shellOutputMatch = /^\/api\/shell\/([^/]+)\/output$/.exec(pathname)
    if (shellOutputMatch !== null && method === 'GET') {
      syncBridgeShellExecutions(false)
      const id = decodeURIComponent(shellOutputMatch[1]!)
      const entry = shellsById.get(id)
      if (entry === undefined) {
        return errorResponse(404, 'ShellNotFoundError', `Shell ${id} not found`)
      }
      const cursorStr = url.searchParams.get('cursor')
      const limitStr = url.searchParams.get('limit')
      const cursor = cursorStr !== null ? Number(cursorStr) : undefined
      const limit = limitStr !== null ? Number(limitStr) : undefined
      return jsonResponse({
        location: shared.location(),
        data: sliceShellOutput(entry, cursor, limit),
      })
    }

    const shellItemMatch = /^\/api\/shell\/([^/]+)$/.exec(pathname)
    if (shellItemMatch !== null) {
      syncBridgeShellExecutions(false)
      const id = decodeURIComponent(shellItemMatch[1]!)
      const entry = shellsById.get(id)
      if (method === 'GET') {
        if (entry === undefined) {
          return errorResponse(404, 'ShellNotFoundError', `Shell ${id} not found`)
        }
        return jsonResponse({ location: shared.location(), data: toShellInfo(entry) })
      }
      if (method === 'DELETE') {
        if (entry !== undefined) {
          if (entry.status === 'running') {
            entry.status = 'killed'
            entry.completedAt = Date.now()
            entry.child?.kill('SIGTERM')
            await Promise.resolve(shared.bridge.interruptShellCommand?.()).catch(() => {})
            emitSse('shell.exited', { id: entry.id, status: 'killed' })
            if (entry.sessionID !== undefined) {
              emitSse('session.shell.ended', {
                sessionID: entry.sessionID,
                shell: toShellInfo(entry),
                output: sliceShellOutput(entry, 0, MAX_SHELL_OUTPUT_BYTES),
              })
            }
          }
          shellsById.delete(id)
          emitSse('shell.deleted', { id })
        }
        return empty204()
      }
    }

    // --- Background Jobs, Subagents & PTC Scripts (`/api/experimental/job`) ---
    if (method === 'GET' && pathname === '/api/experimental/job') {
      const sessionIDFilter = url.searchParams.get('sessionID')
      const kindFilter = url.searchParams.get('kind')
      const statusFilter = url.searchParams.get('status')
      let list = buildJobsList()
      if (sessionIDFilter !== null && sessionIDFilter.length > 0) {
        list = list.filter(
          job =>
            job.sessionID === sessionIDFilter
            || (job.kind === 'subagent' && job.childSessionID === sessionIDFilter),
        )
      }
      if (kindFilter !== null && kindFilter.length > 0) {
        list = list.filter(job => job.kind === kindFilter)
      }
      if (statusFilter !== null && statusFilter.length > 0) {
        list = list.filter(job => job.status === statusFilter)
      }
      return jsonResponse({ data: list })
    }

    const jobCancelMatch = /^\/api\/experimental\/job\/([^/]+)\/cancel$/.exec(pathname)
    if (jobCancelMatch !== null && method === 'POST') {
      const jobId = decodeURIComponent(jobCancelMatch[1]!)
      const existing = buildJobsList().find(j => j.id === jobId)

      if (jobId.startsWith('job_sub_')) {
        const dshChildId = jobId.slice('job_sub_'.length)
        await shared.bridge.interruptSubagent?.(dshChildId)
      } else if (
        existing?.kind === 'codemode'
        || (shared.bridge.state.fleet?.workflows ?? []).some(w => w.runId === jobId)
      ) {
        await shared.bridge.cancelWorkflowRun?.(jobId)
      } else {
        await shared.bridge.killBackgroundJob?.(jobId)
      }

      if (existing !== undefined) {
        const cancelledInfo: JobInfo = {
          ...existing,
          status: 'cancelled',
          time: { ...existing.time, completed: Date.now() },
        }
        knownJobSignatures.set(jobId, {
          sig: JSON.stringify(['cancelled', cancelledInfo.title ?? '', cancelledInfo.progress ?? null]),
          info: cancelledInfo,
        })
        emitSse('experimental.job.updated', { info: cancelledInfo })
      }
      return empty204()
    }

    // --- Honest LSP Status Projection (`/lsp` & `/api/lsp`) ---
    if (method === 'GET' && (pathname === '/lsp' || pathname === '/api/lsp')) {
      const stateRec = shared.bridge.state as unknown as Record<string, unknown>
      const explicitServers = Array.isArray(stateRec.lspServers) ? stateRec.lspServers : undefined
      const lspItems =
        explicitServers !== undefined
          ? explicitServers
          : shared.bridge.state.lspAvailable
            ? [
                {
                  id: 'dsh-lsp',
                  name: shared.bridge.state.lspLabel || 'LSP',
                  root: shared.bridge.state.cwd || shared.cwd,
                  status: 'connected',
                },
              ]
            : []
      if (pathname === '/api/lsp') {
        return jsonResponse({ location: shared.location(), data: lspItems })
      }
      return jsonResponse(lspItems)
    }

    return undefined
  }

  const attachFleetSync = (): (() => void) => {
    const disposers: Array<() => void> = []
    let initialized = false

    const disposeRoot = createRoot((dispose) => {
      createEffect(() => {
        const st = shared.bridge.state
        void st.sessionId
        void st.shellExecutions?.length
        void st.fleet?.mcpServers?.length
        void st.fleet?.subagents?.length
        void st.fleet?.workflows?.length
        void st.fleet?.jobs?.length
        reconcileFleetState(initialized)
        initialized = true
      })
      return dispose
    })
    disposers.push(disposeRoot)

    const pollTimer = setInterval(() => {
      reconcileFleetState(true)
    }, 200)
    pollTimer.unref?.()
    disposers.push(() => clearInterval(pollTimer))

    if (typeof shared.ctx?.on === 'function') {
      const onDyn = shared.ctx.on.bind(shared.ctx) as unknown as (
        ev: string,
        fn: (...args: unknown[]) => void,
      ) => () => void
      disposers.push(
        onDyn('mcp-manager/status', () => {
          reconcileFleetState(true)
        }),
        onDyn('subagent/start', () => {
          reconcileFleetState(true)
        }),
        onDyn('subagent/end', () => {
          reconcileFleetState(true)
        }),
      )
    }

    return () => {
      while (disposers.length > 0) {
        safeTry(() => disposers.pop()?.(), undefined)
      }
    }
  }

  return {
    handler,
    attachFleetSync,
  }
}
