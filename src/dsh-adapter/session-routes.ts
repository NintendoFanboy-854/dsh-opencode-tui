/**
 * OpenCode v2 Session lifecycle, prompt/inbox admission, slash commands, model/agent selection,
 * fork/revert/compaction, context inspection, and live incremental SSE transcript projection
 * (`src/dsh-adapter/session-routes.ts`).
 */
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync, rmSync, statSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createEffect, createRoot } from 'solid-js'
import {
  extractContentBlocksText,
  extractReasoningText,
  isPlainRecord,
  safeCtxGet,
  safeTry,
  tryParseRawArgs,
} from '../bridge/adaptive-schema.ts'
import {
  isBridgeMessageClaimed,
  readBridgeMutationSeq,
  readBridgeStepTelemetry,
  readBridgeTurnError,
} from '../bridge/cordis-store.ts'
import {
  classifyToolSemantics,
  normalizeSlashCommandName,
  resolveTurnEndForkSeq,
  rewindSessionAction,
} from '../bridge/fleet-bridge.ts'
import type {
  NormalizedToolCard,
  PresentedDeliverableItem,
  SessionSummaryItem,
  TodoRowView,
  TranscriptImageItem,
  TranscriptItem,
} from '../types.ts'
import { formatWorkspaceFileDiffPatch } from './catalog-routes.ts'
import {
  messageIdFromEventId,
  mintEventId,
  mintMessageId,
} from './id-codec.ts'
import { inferMimeFromPath } from './media-store.ts'
import {
  empty204,
  jsonResponse,
  type DshAdapterSharedContext,
  type RouteHandler,
} from './shared-types.ts'
import { DSH_TUI_VERSION } from './version.ts'

export interface SessionRoutesController {
  readonly handler: RouteHandler
  attachBridgeSync(): () => void
}

interface TokenUsageWire {
  readonly input: number
  readonly output: number
  readonly reasoning: number
  readonly cache: {
    readonly read: number
    readonly write: number
  }
}

interface ModelRefWire {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
}

interface ToolContentWire {
  readonly type: 'text' | 'file'
  readonly text?: string
  readonly uri?: string
  readonly mime?: string
  readonly name?: string
}

interface ToolStreamTracker {
  readonly callId: string
  name: string
  inputStarted: boolean
  emittedRawLen: number
  inputEnded: boolean
  calledEmitted: boolean
  lastProgressJson: string
  terminalStatus?: 'completed' | 'error'
  normalizedInput: Record<string, unknown>
  content: [ToolContentWire, ...ToolContentWire[]]
  metadata?: Record<string, unknown>
  error?: { readonly type: string; readonly message: string }
  readonly createdAt: number
  ranAt?: number
  completedAt?: number
}

interface StepStreamTracker {
  readonly stepKey: string
  readonly assistantMessageID: string
  readonly turn: number
  readonly step: number
  startedAt: number
  firstTokenAt?: number
  streamedAt?: number
  completedAt?: number
  agent: string
  readonly modeSnapshot?: Record<string, unknown>
  model: ModelRefWire
  startedEmitted: boolean
  firstTokenEmitted: boolean
  streamedEmitted: boolean
  endedEmitted: boolean
  hasAuthoritativeUsage: boolean
  nextOrdinal: number
  reasoningOrdinal?: number
  reasoningStarted: boolean
  reasoningEnded: boolean
  emittedReasoningLen: number
  reasoningText: string
  reasoningCreatedAt?: number
  reasoningCompletedAt?: number
  textOrdinal?: number
  textStarted: boolean
  textEnded: boolean
  emittedTextLen: number
  textContent: string
  readonly tools: Map<string, ToolStreamTracker>
  readonly partOrder: Array<
    | { readonly kind: 'reasoning' }
    | { readonly kind: 'text' }
    | { readonly kind: 'tool'; readonly callId: string }
  >
  tokens?: TokenUsageWire
  finish?: string
  error?: { readonly type: string; readonly message: string; readonly retryAfterMs?: number }
  retry?: { readonly attempt: number; readonly at: number; readonly error: { readonly type: string; readonly message: string } }
  retryEmittedAttempt?: number
  abandoned?: boolean
  dshMessageId?: string
  seq?: number
}

interface PendingPromptAdmission {
  readonly inboxID: string
  readonly text: string
  readonly delivery: 'steer' | 'queue'
  readonly files?: ReadonlyArray<Record<string, unknown>>
  readonly agents?: ReadonlyArray<Record<string, unknown>>
  readonly skills?: ReadonlyArray<Record<string, unknown>>
  readonly metadata?: Record<string, unknown>
  readonly createdAt: number
  matchedDshItemId?: string
  dshMessageId?: string
  delivered?: boolean
}

interface SessionLedger {
  readonly wireId: string
  dshId: string
  parentID?: string
  title?: string
  directory?: string
  projectID?: string
  agent: string
  model: ModelRefWire
  explicitVariant?: string | null
  createdAt: number
  updatedAt: number
  busyAt?: number
  idleAt?: number
  viewedAt?: number
  archivedAt?: number
  deleted: boolean
  outcome?: 'succeeded' | 'failed' | 'interrupted'
  tokens: TokenUsageWire
  revert?: {
    readonly messageID: string
    readonly partID?: string
    readonly snapshot?: string
    readonly files?: ReadonlyArray<Record<string, unknown>>
  }
  fork?: {
    readonly sessionID: string
    readonly boundary: { readonly type: 'before' | 'through'; readonly messageID: string }
  }
  metadata?: Record<string, unknown>
  permissions?: ReadonlyArray<Record<string, unknown>>
  environment: Record<string, string>
  instructionEntries: Map<string, unknown>
  readonly messages: Array<Record<string, unknown>>
  readonly messageById: Map<string, Record<string, unknown>>
  readonly messageSeqById: Map<string, number>
  readonly inbox: Map<string, Record<string, unknown>>
  readonly pendingAdmissions: PendingPromptAdmission[]
  readonly userItemToMsgId: Map<string, string>
  readonly noticeItemToMsgId: Map<string, string>
  readonly stepsByKey: Map<string, StepStreamTracker>
  readonly durableEvents: Array<Record<string, unknown>>
  readonly logSubscribers: Set<(event: Record<string, unknown>) => void>
  nextLogSeq: number
  isExecuting: boolean
  lastCompactionSummary?: string
  lastTodos: ReadonlyArray<{ readonly content: string; readonly status: 'pending' | 'in_progress' | 'completed' | 'cancelled' }>
}

const ZERO_TOKENS: TokenUsageWire = {
  input: 0,
  output: 0,
  reasoning: 0,
  cache: { read: 0, write: 0 },
}

const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp)$/iu

const PACKAGE_RUNTIME_VERSION: string = DSH_TUI_VERSION

interface ToolPresentationClassification {
  readonly category: string
  readonly isInspection: boolean
  readonly mutatesFiles: boolean
}

function deriveToolCategoryAndFlags(
  normalizedToolName: string,
  card: NormalizedToolCard,
  hasDeliverables = false,
): ToolPresentationClassification {
  const cv = card.callView as unknown as Record<string, unknown> | undefined
  const rv = card.resultView as unknown as Record<string, unknown> | undefined
  const callKind = typeof cv?.kind === 'string' ? cv.kind.trim().toLowerCase() : ''
  const resultCard = typeof rv?.card === 'string' ? rv.card.trim().toLowerCase() : ''

  let category: string
  if (callKind) {
    category = callKind
  } else if (resultCard === 'diff') {
    category = 'edit'
  } else if (resultCard === 'terminal' || resultCard === 'command') {
    category = 'execute'
  } else if (resultCard === 'search' || resultCard === 'grep' || resultCard === 'glob') {
    category = 'search'
  } else if (normalizedToolName === 'read') {
    category = 'read'
  } else if (normalizedToolName === 'edit' || normalizedToolName === 'write' || normalizedToolName === 'patch') {
    category = 'edit'
  } else if (normalizedToolName === 'shell' || normalizedToolName === 'execute') {
    category = 'execute'
  } else if (normalizedToolName === 'grep' || normalizedToolName === 'glob') {
    category = 'search'
  } else if (normalizedToolName === 'subagent') {
    category = 'agent'
  } else if (normalizedToolName === 'todowrite') {
    category = 'todo'
  } else {
    category = 'other'
  }

  const sem = classifyToolSemantics(
    undefined,
    undefined,
    card.toolName || normalizedToolName,
    card.parsedArguments,
    undefined,
    callKind || undefined,
    resultCard || undefined,
  )
  const mutatesFiles = sem.mutatesFiles || category === 'edit' || resultCard === 'diff'
  const isInspection = (sem.isInspection || category === 'read') && resultCard !== 'diff' && !hasDeliverables
  return { category, isInspection, mutatesFiles }
}

function extractRequestedSkillNames(rawSkills: unknown): string[] {
  if (!Array.isArray(rawSkills) || rawSkills.length === 0) return []
  const seen = new Set<string>()
  const names: string[] = []
  for (const item of rawSkills) {
    let raw = ''
    if (typeof item === 'string') {
      raw = item
    } else if (isPlainRecord(item)) {
      raw = typeof item.name === 'string'
        ? item.name
        : (typeof item.id === 'string' ? item.id : '')
    }
    const clean = raw.replace(/^\/+/u, '').trim()
    if (!clean) continue
    const lower = clean.toLowerCase()
    if (!seen.has(lower)) {
      seen.add(lower)
      names.push(clean)
    }
  }
  return names
}

function prependMissingSkillTokens(baseText: string, skillNames: readonly string[]): string {
  if (skillNames.length === 0) return baseText
  const prefixes: string[] = []
  for (const name of skillNames) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    const re = new RegExp(`(^|\\s)/${escaped}(?=\\s|$)`, 'iu')
    if (!re.test(baseText)) {
      prefixes.push(`/${name}`)
    }
  }
  if (prefixes.length === 0) return baseText
  return baseText.trim().length > 0
    ? `${prefixes.join(' ')} ${baseText.trim()}`
    : prefixes.join(' ')
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const raw = await request.text()
    if (!raw.trim()) return {}
    const parsed: unknown = JSON.parse(raw)
    return isPlainRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function normalizeOpenCodeToolName(rawToolName: string): string {
  const lower = rawToolName.trim()
  switch (lower) {
    case 'todo_write':
    case 'todowrite':
      return 'todowrite'
    case 'bash':
    case 'shell':
    case 'execute_command':
    case 'run_command':
    case 'exec_command':
      return 'shell'
    case 'read_file':
    case 'fs_read':
    case 'view':
    case 'view_file':
    case 'file_read':
    case 'read':
      return 'read'
    case 'write_file':
    case 'write_to_file':
    case 'write':
      return 'write'
    case 'edit_file':
    case 'str_replace_editor':
    case 'replace_in_file':
    case 'edit':
      return 'edit'
    case 'apply_patch':
    case 'patch':
      return 'patch'
    case 'find_files':
    case 'glob':
      return 'glob'
    case 'search_files':
    case 'ripgrep':
    case 'grep':
      return 'grep'
    case 'spawn_agent':
    case 'subagent':
    case 'task':
      return 'subagent'
    case 'code_mode':
    case 'ptc':
    case 'run_python_ptc':
    case 'run_code':
    case 'execute':
      return 'execute'
    case 'ask_user_question':
    case 'ask_question':
      return 'question'
    case 'use_skill':
    case 'load_skill':
      return 'skill'
    default:
      return lower || 'tool'
  }
}

function normalizeTodosArray(
  rawTodos: unknown,
  fallbackTodos?: readonly TodoRowView[],
): Array<{ readonly content: string; readonly status: 'pending' | 'in_progress' | 'completed' | 'cancelled' }> {
  const validStatuses = new Set(['pending', 'in_progress', 'completed', 'cancelled'])
  const source = Array.isArray(rawTodos) ? rawTodos : (fallbackTodos ?? [])
  const out: Array<{ readonly content: string; readonly status: 'pending' | 'in_progress' | 'completed' | 'cancelled' }> = []
  for (const entry of source) {
    if (!isPlainRecord(entry)) continue
    const content = typeof entry.content === 'string'
      ? entry.content.trim()
      : (typeof entry.text === 'string' ? entry.text.trim() : '')
    if (!content) continue
    const rawStatus = typeof entry.status === 'string' ? entry.status : 'pending'
    const status = validStatuses.has(rawStatus)
      ? (rawStatus as 'pending' | 'in_progress' | 'completed' | 'cancelled')
      : 'pending'
    out.push({ content, status })
  }
  return out
}

function normalizeToolInputRecord(
  normalizedToolName: string,
  card: NormalizedToolCard,
  fallbackTodos?: readonly TodoRowView[],
): Record<string, unknown> {
  const parsed = card.parsedArguments !== undefined
    ? card.parsedArguments
    : tryParseRawArgs(card.rawArguments)
  const base: Record<string, unknown> = isPlainRecord(parsed)
    ? { ...parsed }
    : (typeof parsed === 'string' && parsed.length > 0 ? { input: parsed } : {})

  if (normalizedToolName === 'todowrite') {
    const todos = normalizeTodosArray(base.todos ?? base.items, fallbackTodos)
    return { ...base, todos }
  }
  if (normalizedToolName === 'shell') {
    const cmd = typeof base.command === 'string'
      ? base.command
      : (typeof base.cmd === 'string' ? base.cmd : card.rawArguments.trim())
    return { ...base, ...(cmd ? { command: cmd } : {}) }
  }
  if (normalizedToolName === 'read' || normalizedToolName === 'write' || normalizedToolName === 'edit') {
    const fp = base.filePath ?? base.path ?? base.file_path ?? base.target_file
    if (typeof fp === 'string' && fp.length > 0 && base.filePath === undefined) {
      return { ...base, filePath: fp }
    }
  }
  return base
}

function extractToolMetadata(
  normalizedToolName: string,
  card: NormalizedToolCard,
  hasDeliverables = false,
): Record<string, unknown> {
  const { category, isInspection, mutatesFiles } = deriveToolCategoryAndFlags(
    normalizedToolName,
    card,
    hasDeliverables,
  )
  const rawCallView = card.callView as unknown as Record<string, unknown> | undefined
  const parsedArgs = isPlainRecord(card.parsedArguments) ? card.parsedArguments : undefined
  const inferredTarget = parsedArgs
    ? (typeof parsedArgs.input === 'string' && parsedArgs.input.trim()
      ? parsedArgs.input.trim()
      : (typeof parsedArgs.filePath === 'string' && parsedArgs.filePath.trim()
        ? parsedArgs.filePath.trim()
        : (typeof parsedArgs.path === 'string' && parsedArgs.path.trim()
          ? parsedArgs.path.trim()
          : (typeof parsedArgs.file === 'string' && parsedArgs.file.trim()
            ? parsedArgs.file.trim()
            : undefined))))
    : undefined
  const hasLocations = Array.isArray(rawCallView?.locations) && rawCallView.locations.length > 0
  const callViewForMeta = rawCallView && !hasLocations && inferredTarget
    && (!rawCallView.title || rawCallView.title === card.toolName)
    ? { ...rawCallView, locations: [inferredTarget] }
    : card.callView
  const meta: Record<string, unknown> = {
    dshToolName: card.toolName,
    harnessPresentation: {
      callView: callViewForMeta,
      ...(card.resultView !== undefined ? { resultView: card.resultView } : {}),
    },
    category,
    isInspection,
    mutatesFiles,
  }
  const rawCardResultMeta = (card as unknown as { readonly resultMeta?: unknown }).resultMeta
  populatePatchDiffMetadata(meta, {
    toolName: normalizedToolName,
    resultMeta: rawCardResultMeta,
    resultView: card.resultView,
    input: parsedArgs,
    outputText: card.fallbackText,
    fallbackPath: inferredTarget,
  })
  const rv = card.resultView as unknown as Record<string, unknown> | undefined
  if (rv && isPlainRecord(rv)) {
    if (Array.isArray(rv.nestedCalls) || Array.isArray(rv.toolCalls)) {
      const rawCalls = (rv.toolCalls ?? rv.nestedCalls) as Array<Record<string, unknown>>
      meta.toolCalls = rawCalls.map(c => ({
        tool: typeof c.tool === 'string' ? c.tool : String(c.name ?? 'tool'),
        status: c.status === 'running' || c.status === 'error' || c.status === 'interrupted' ? c.status : 'completed',
        ...(isPlainRecord(c.input) ? { input: c.input } : {}),
      }))
    }
  }
  if (normalizedToolName === 'shell' && card.fallbackText) {
    meta.output = card.fallbackText
  }
  return meta
}

/**
 * Fallback single-step context occupancy when a step lacks per-step `BridgeStepTelemetry.usage`.
 * NEVER reads session-cumulative `meter.usage` (`projections.tokenUsage`), and sets `output: 0, reasoning: 0`
 * so fallback steps never inflate `SessionTurn.tokensPerSecond` or exceed single-step context occupancy.
 */

interface NormalizedPatchFileEntry {
  readonly type: 'update' | 'add' | 'delete' | 'move'
  readonly status: 'modified' | 'added' | 'deleted'
  readonly file: string
  readonly relativePath: string
  readonly filePath: string
  readonly patch: string
  readonly additions: number
  readonly deletions: number
  readonly movePath?: string
}

function countUnifiedDiffLines(patchText: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of patchText.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) additions += 1
    else if (line.startsWith('-')) deletions += 1
  }
  return { additions, deletions }
}

function extractPatchFilePathFromDiff(patchText: string): string | undefined {
  for (const line of patchText.split('\n')) {
    if (line.startsWith('+++ b/')) return line.slice(6).trim()
    if (line.startsWith('+++ ') && line.slice(4).trim() !== '/dev/null') return line.slice(4).trim()
    if (line.startsWith('--- a/')) return line.slice(6).trim()
  }
  return undefined
}

function synthesizeUnifiedPatch(filePath: string, oldText: string, newText: string): string {
  const oldLines = oldText.split('\n')
  const newLines = newText.split('\n')
  return (
    `--- a/${filePath}\n+++ b/${filePath}\n@@ -1,${oldLines.length} +1,${newLines.length} @@\n`
    + `${oldLines.map((l) => `-${l}`).join('\n')}\n`
    + `${newLines.map((l) => `+${l}`).join('\n')}`
  )
}

function normalizePatchFileEntry(raw: unknown, fallbackPath?: string): NormalizedPatchFileEntry | undefined {
  if (!isPlainRecord(raw)) return undefined
  const rawType = typeof raw.type === 'string' ? raw.type : undefined
  const rawStatus = typeof raw.status === 'string' ? raw.status : undefined
  const type: NormalizedPatchFileEntry['type'] =
    rawType === 'add' || rawType === 'delete' || rawType === 'move' || rawType === 'update'
      ? rawType
      : rawStatus === 'added'
        ? 'add'
        : rawStatus === 'deleted'
          ? 'delete'
          : 'update'
  const status: NormalizedPatchFileEntry['status'] =
    rawStatus === 'added' || rawStatus === 'deleted' || rawStatus === 'modified'
      ? rawStatus
      : type === 'add'
        ? 'added'
        : type === 'delete'
          ? 'deleted'
          : 'modified'
  const patch = typeof raw.patch === 'string'
    ? raw.patch
    : (typeof raw.diff === 'string' ? raw.diff : undefined)
  const filePath =
    (typeof raw.filePath === 'string' && raw.filePath.trim() ? raw.filePath.trim() : undefined)
    ?? (typeof raw.relativePath === 'string' && raw.relativePath.trim() ? raw.relativePath.trim() : undefined)
    ?? (typeof raw.file === 'string' && raw.file.trim() ? raw.file.trim() : undefined)
    ?? (typeof raw.path === 'string' && raw.path.trim() ? raw.path.trim() : undefined)
    ?? (patch ? extractPatchFilePathFromDiff(patch) : undefined)
    ?? fallbackPath
  if (!filePath || patch === undefined || patch.length === 0) return undefined
  const relativePath =
    (typeof raw.relativePath === 'string' && raw.relativePath.trim() ? raw.relativePath.trim() : undefined)
    ?? (typeof raw.file === 'string' && raw.file.trim() ? raw.file.trim() : undefined)
    ?? filePath
  const counted = countUnifiedDiffLines(patch)
  const additions = typeof raw.additions === 'number' && Number.isFinite(raw.additions) ? raw.additions : counted.additions
  const deletions = typeof raw.deletions === 'number' && Number.isFinite(raw.deletions) ? raw.deletions : counted.deletions
  const movePath = typeof raw.movePath === 'string' && raw.movePath.trim() ? raw.movePath.trim() : undefined
  return {
    type,
    status,
    file: relativePath,
    relativePath,
    filePath,
    patch,
    additions,
    deletions,
    ...(movePath ? { movePath } : {}),
  }
}

function populatePatchDiffMetadata(
  meta: Record<string, unknown>,
  opts: {
    readonly toolName: string
    readonly resultMeta?: unknown
    readonly resultView?: unknown
    readonly input?: unknown
    readonly outputText?: string
    readonly fallbackPath?: string
  },
): void {
  const files: NormalizedPatchFileEntry[] = []
  const inputRec = isPlainRecord(opts.input) ? opts.input : undefined
  const inferredPath =
    opts.fallbackPath
    ?? (inputRec && typeof inputRec.filePath === 'string' && inputRec.filePath.trim() ? inputRec.filePath.trim() : undefined)
    ?? (inputRec && typeof inputRec.path === 'string' && inputRec.path.trim() ? inputRec.path.trim() : undefined)
    ?? (inputRec && typeof inputRec.file === 'string' && inputRec.file.trim() ? inputRec.file.trim() : undefined)

  // Source A: tool/result event.data.meta (files / diff)
  if (isPlainRecord(opts.resultMeta)) {
    if (Array.isArray(opts.resultMeta.files)) {
      for (const item of opts.resultMeta.files) {
        const entry = normalizePatchFileEntry(item, inferredPath)
        if (entry) files.push(entry)
      }
    }
    if (typeof opts.resultMeta.diff === 'string' && opts.resultMeta.diff.trim().length > 0 && typeof meta.diff !== 'string') {
      meta.diff = opts.resultMeta.diff
    }
    if (files.length === 0 && typeof opts.resultMeta.diff === 'string' && opts.resultMeta.diff.trim().length > 0) {
      const entry = normalizePatchFileEntry({ patch: opts.resultMeta.diff, filePath: inferredPath }, inferredPath)
      if (entry) files.push(entry)
    }
  }

  // Source B: host resultView (card === 'diff' / diffs / diff)
  const rv = isPlainRecord(opts.resultView) ? opts.resultView : undefined
  if (rv) {
    if (typeof rv.diff === 'string' && rv.diff.trim().length > 0) {
      if (typeof meta.diff !== 'string') meta.diff = rv.diff
      if (files.length === 0) {
        const entry = normalizePatchFileEntry({ patch: rv.diff, filePath: inferredPath }, inferredPath)
        if (entry) files.push(entry)
      }
    } else if (rv.card === 'diff' && Array.isArray(rv.diffs)) {
      meta.card = 'diff'
      meta.diffs = rv.diffs
      const patches: string[] = []
      for (const entry of rv.diffs) {
        if (!isPlainRecord(entry)) continue
        const file = typeof entry.path === 'string' ? entry.path : (typeof rv.path === 'string' ? rv.path : (inferredPath ?? 'file'))
        let patchStr: string | undefined
        if (typeof entry.patch === 'string' && entry.patch.trim().length > 0) {
          patchStr = entry.patch
        } else if (Array.isArray(entry.hunks)) {
          const hunks = (entry.hunks as Array<Record<string, unknown>>)
            .map((h) => {
              const lines = Array.isArray(h.lines) ? h.lines.map(String).join('\n') : ''
              return `@@ -${Number(h.oldStart ?? 1)},${Number(h.oldLines ?? 0)} +${Number(h.newStart ?? 1)},${Number(h.newLines ?? 0)} @@\n${lines}`
            })
            .join('\n')
          patchStr = `--- a/${file}\n+++ b/${file}\n${hunks}`
        } else {
          const oldText = typeof entry.oldText === 'string' ? entry.oldText : (typeof entry.before === 'string' ? entry.before : undefined)
          const newText = typeof entry.newText === 'string' ? entry.newText : (typeof entry.after === 'string' ? entry.after : undefined)
          if (oldText !== undefined && newText !== undefined) {
            patchStr = synthesizeUnifiedPatch(file, oldText, newText)
          }
        }
        if (patchStr) {
          patches.push(patchStr)
          const normalized = normalizePatchFileEntry({ ...entry, filePath: file, patch: patchStr }, file)
          if (normalized) files.push(normalized)
        }
      }
      if (patches.length > 0 && typeof meta.diff !== 'string') {
        meta.diff = `${patches.join('\n')}\n`
      }
    }
  }

  // Source C: synthesize from unified diff output or edit input oldString/newString
  const lowerTool = opts.toolName.trim().toLowerCase()
  const isPatchLikeTool =
    lowerTool === 'edit' || lowerTool === 'apply_patch' || lowerTool === 'write' || lowerTool.includes('edit') || lowerTool.includes('patch')
  if (files.length === 0 && isPatchLikeTool) {
    const outText = opts.outputText ?? ''
    if (/^(?:--- |@@ )/mu.test(outText.trim())) {
      const entry = normalizePatchFileEntry({ patch: outText, filePath: inferredPath }, inferredPath)
      if (entry) {
        files.push(entry)
        if (typeof meta.diff !== 'string') meta.diff = outText
      }
    } else if (inputRec) {
      const oldStr = typeof inputRec.oldString === 'string'
        ? inputRec.oldString
        : (typeof inputRec.old_string === 'string' ? inputRec.old_string : undefined)
      const newStr = typeof inputRec.newString === 'string'
        ? inputRec.newString
        : (typeof inputRec.new_string === 'string' ? inputRec.new_string : undefined)
      if (oldStr !== undefined && newStr !== undefined && inferredPath) {
        const patchStr = synthesizeUnifiedPatch(inferredPath, oldStr, newStr)
        const entry = normalizePatchFileEntry({ type: 'update', filePath: inferredPath, patch: patchStr }, inferredPath)
        if (entry) {
          files.push(entry)
          if (typeof meta.diff !== 'string') meta.diff = patchStr
        }
      }
    }
  }

  if (files.length > 0) {
    meta.files = files
    if (typeof meta.diff !== 'string') {
      meta.diff = `${files.map((f) => f.patch).join('\n')}\n`
    }
  }
}

function buildTokensFromBridge(shared: DshAdapterSharedContext, stepTokenTotal?: number): TokenUsageWire {
  const meter = shared.bridge.state.contextMeter
  if (meter && meter.totalTokens > 0 && meter.pressureSource !== 'usage') {
    const total = Math.max(0, Math.trunc(meter.totalTokens))
    const rawCacheRead = Math.max(0, Math.trunc(meter.cachedTokens ?? 0))
    const cacheRead = rawCacheRead > 0 && rawCacheRead <= total ? rawCacheRead : 0
    return {
      input: Math.max(0, total - cacheRead),
      output: 0,
      reasoning: 0,
      cache: { read: cacheRead, write: 0 },
    }
  }
  if (typeof stepTokenTotal === 'number' && stepTokenTotal > 0) {
    return {
      input: Math.max(0, Math.trunc(stepTokenTotal)),
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    }
  }
  if (meter && meter.totalTokens > 0) {
    return {
      input: Math.max(0, Math.trunc(meter.totalTokens)),
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    }
  }
  return ZERO_TOKENS
}

export function createSessionRoutes(shared: DshAdapterSharedContext): SessionRoutesController {
  const ledgersByWireId = new Map<string, SessionLedger>()
  const fallbackWireAliasByDshId = new Map<string, string>()
  const fallbackDshIdByWireAlias = new Map<string, string>()
  const stagedInlineFiles = new Set<string>()
  const cleanupStagedInlineFiles = (): void => {
    for (const p of stagedInlineFiles) {
      try {
        rmSync(p, { force: true })
      } catch {
        // Ignore already-removed temporary attachment files.
      }
    }
    stagedInlineFiles.clear()
  }
  let initialFreshSessionClaimed = false
  let syncingPromise: Promise<void> | null = null

  const currentBridgeModelRef = (): ModelRefWire => {
    const st = shared.bridge.state
    const providerID = st.provider || 'deepseek-official'
    const id = st.model || 'deepseek-chat'
    const effort = st.reasoningEffort
    const includeVariant = typeof effort === 'string' && effort.length > 0
    return {
      providerID,
      id,
      ...(includeVariant ? { variant: effort } : {}),
    }
  }

  const normalizeCanonicalModeId = (raw: string | undefined): string => {
    const clean = (raw ?? '').trim()
    if (!clean || clean === 'default' || clean === 'build') return 'workspace-write'
    return clean
  }

  const currentBridgeAgentId = (): string => {
    const st = shared.bridge.state
    if (st.collaborationMode === 'plan') return 'plan'
    const candidate = st.permissionPreset && st.permissionPreset !== 'workspace-write'
      ? st.permissionPreset
      : st.activePreset
    return normalizeCanonicalModeId(candidate)
  }

  const resolveModeSnapshot = (
    effectiveModeInput?: string,
    permissionPresetInput?: string,
    planModeInput?: boolean,
  ): { agent: string; effectiveMode: string; permissionPreset: string; planMode: boolean; color: string } => {
    const st = shared.bridge.state
    const planMode = planModeInput ?? (st.collaborationMode === 'plan')
    const permissionPreset = normalizeCanonicalModeId(
      permissionPresetInput ?? st.permissionPreset ?? st.activePreset ?? 'workspace-write',
    )
    const rawEffective = effectiveModeInput ? normalizeCanonicalModeId(effectiveModeInput) : undefined
    const effectiveMode = rawEffective
      ?? (planMode ? 'plan' : permissionPreset)
    const color =
      effectiveMode === 'plan'
        ? '#f5a742'
        : effectiveMode === 'danger-full-access'
          ? '#ef5350'
          : effectiveMode === 'read-only'
            ? '#38bdf8'
            : effectiveMode === 'auto'
              ? '#a78bfa'
              : effectiveMode === 'custom'
                ? '#c084fc'
                : '#5b9bd5'
    return { agent: effectiveMode, effectiveMode, permissionPreset, planMode, color }
  }

  const buildInboxUpdatedItems = (ledger: SessionLedger): Array<{
    id: string
    text: string
    placement: 'steering' | 'queued'
    delivery: 'nextStep' | 'nextTurn'
    mode: 'steer' | 'queue'
    createdAt: number
  }> => {
    const out: Array<{
      id: string
      text: string
      placement: 'steering' | 'queued'
      delivery: 'nextStep' | 'nextTurn'
      mode: 'steer' | 'queue'
      createdAt: number
    }> = []
    for (const raw of ledger.inbox.values()) {
      const id = typeof raw.id === 'string' ? raw.id : ''
      if (!id) continue
      const payload = isPlainRecord(raw.payload) ? raw.payload : {}
      const text = typeof payload.text === 'string' ? payload.text : ''
      const rawDelivery = typeof raw.delivery === 'string' ? raw.delivery : 'steer'
      const isSteer = rawDelivery === 'steer' || rawDelivery === 'steering' || rawDelivery === 'nextStep'
      const timeRec = isPlainRecord(raw.time) ? raw.time : {}
      const createdAt = typeof timeRec.created === 'number' ? timeRec.created : Date.now()
      out.push({
        id,
        text,
        placement: isSteer ? 'steering' : 'queued',
        delivery: isSteer ? 'nextStep' : 'nextTurn',
        mode: isSteer ? 'steer' : 'queue',
        createdAt,
      })
    }
    return out
  }

  const emitInboxUpdated = (ledger: SessionLedger, wireSessionId: string): void => {
    emitSse('session.inbox.updated', {
      sessionID: wireSessionId,
      items: buildInboxUpdatedItems(ledger),
    })
  }

  const resolveWireSessionId = (dshId: string): string => {
    const clean = dshId.trim()
    if (!clean) return shared.idCodec.toSessionId('default')
    return fallbackWireAliasByDshId.get(clean) ?? shared.idCodec.toSessionId(clean)
  }

  const resolveDshSessionId = (wireId: string): string => {
    const clean = wireId.trim()
    const fallback = fallbackDshIdByWireAlias.get(clean)
    if (fallback) return fallback
    return shared.idCodec.fromSessionId(clean)
  }

  const bindWireAlias = (wireId: string, dshId: string): void => {
    const cleanWire = wireId.trim()
    const cleanDsh = dshId.trim()
    if (!cleanWire || !cleanDsh) return
    if (typeof shared.idCodec.bindSessionAlias === 'function') {
      shared.idCodec.bindSessionAlias(cleanWire, cleanDsh)
    } else {
      fallbackWireAliasByDshId.set(cleanDsh, cleanWire)
      fallbackDshIdByWireAlias.set(cleanWire, cleanDsh)
    }
  }

  const buildLedgerProjectId = (directory: string): string => {
    const digest = createHash('sha1').update(directory).digest('hex').slice(0, 16)
    return `prj_${digest}`
  }

  const ensureLedger = (
    wireId: string,
    dshId?: string,
    seed?: Partial<Pick<SessionLedger, 'title' | 'parentID' | 'directory' | 'projectID' | 'agent' | 'model' | 'explicitVariant' | 'createdAt' | 'updatedAt' | 'archivedAt'>>,
  ): SessionLedger => {
    const resolvedDshId = dshId ?? resolveDshSessionId(wireId)
    const existing = ledgersByWireId.get(wireId)
    if (existing) {
      if (resolvedDshId && existing.dshId !== resolvedDshId) {
        existing.dshId = resolvedDshId
      }
      if (seed?.parentID && !existing.parentID) existing.parentID = seed.parentID
      if (seed?.title && !existing.title) existing.title = seed.title
      if (seed?.archivedAt !== undefined) existing.archivedAt = seed.archivedAt
      return existing
    }
    const canonicalWireForDsh = resolvedDshId ? resolveWireSessionId(resolvedDshId) : undefined
    if (canonicalWireForDsh && ledgersByWireId.has(canonicalWireForDsh)) {
      return ledgersByWireId.get(canonicalWireForDsh)!
    }
    const now = Date.now()
    const created: SessionLedger = {
      wireId,
      dshId: resolvedDshId,
      parentID: seed?.parentID,
      title: seed?.title,
      ...(seed?.directory ? { directory: seed.directory } : {}),
      ...(seed?.projectID ? { projectID: seed.projectID } : {}),
      agent: seed?.agent ?? currentBridgeAgentId(),
      model: seed?.model ?? currentBridgeModelRef(),
      explicitVariant: seed?.explicitVariant ?? null,
      createdAt: seed?.createdAt ?? now,
      updatedAt: seed?.updatedAt ?? now,
      archivedAt: seed?.archivedAt,
      deleted: false,
      tokens: ZERO_TOKENS,
      environment: {},
      instructionEntries: new Map<string, unknown>(),
      messages: [],
      messageById: new Map<string, Record<string, unknown>>(),
      messageSeqById: new Map<string, number>(),
      inbox: new Map<string, Record<string, unknown>>(),
      pendingAdmissions: [],
      userItemToMsgId: new Map<string, string>(),
      noticeItemToMsgId: new Map<string, string>(),
      stepsByKey: new Map<string, StepStreamTracker>(),
      durableEvents: [],
      logSubscribers: new Set<(event: Record<string, unknown>) => void>(),
      nextLogSeq: 0,
      isExecuting: false,
      lastTodos: [],
    }
    ledgersByWireId.set(wireId, created)
    return created
  }

  const upsertLedgerMessage = (ledger: SessionLedger, msg: Record<string, unknown>, seq?: number): void => {
    const id = String(msg.id ?? '')
    if (!id) return
    const existing = ledger.messageById.get(id)
    if (existing) {
      Object.assign(existing, msg)
      if (msg.type === 'assistant' || msg.role === 'assistant') {
        if ('retry' in existing && msg.retry === undefined) {
          delete existing.retry
        }
        if ('error' in existing && msg.error === undefined) {
          delete existing.error
        }
      }
    } else {
      ledger.messages.push(msg)
      ledger.messageById.set(id, msg)
    }
    if (typeof seq === 'number' && Number.isFinite(seq)) {
      ledger.messageSeqById.set(id, seq)
    }
  }

  const buildAssistantMessageObject = (step: StepStreamTracker): Record<string, unknown> => {
    const content: Array<Record<string, unknown>> = []
    for (const entry of step.partOrder) {
      if (entry.kind === 'reasoning') {
        if (step.reasoningStarted || step.reasoningText.length > 0) {
          content.push({
            type: 'reasoning',
            text: step.reasoningText,
            time: {
              created: step.reasoningCreatedAt ?? step.startedAt,
              ...(step.reasoningCompletedAt !== undefined ? { completed: step.reasoningCompletedAt } : {}),
            },
          })
        }
      } else if (entry.kind === 'text') {
        if (step.textStarted || step.textContent.length > 0) {
          content.push({
            type: 'text',
            text: step.textContent,
          })
        }
      } else if (entry.kind === 'tool') {
        const tool = step.tools.get(entry.callId)
        if (!tool) continue
        let state: Record<string, unknown>
        if (tool.terminalStatus === 'completed') {
          state = {
            status: 'completed',
            input: tool.normalizedInput,
            content: tool.content,
            ...(tool.metadata ? { metadata: tool.metadata } : {}),
          }
        } else if (tool.terminalStatus === 'error') {
          state = {
            status: 'error',
            input: tool.normalizedInput,
            error: tool.error ?? { type: 'tool_error', message: 'Tool execution failed' },
            ...(tool.metadata ? { metadata: tool.metadata } : {}),
          }
        } else if (tool.calledEmitted) {
          state = {
            status: 'running',
            input: tool.normalizedInput,
            metadata: tool.metadata ?? {},
          }
        } else {
          state = {
            status: 'streaming',
            input: '',
          }
        }
        content.push({
          type: 'tool',
          id: tool.callId,
          name: tool.name,
          executed: tool.calledEmitted,
          state,
          time: {
            created: tool.createdAt,
            ...(tool.ranAt !== undefined ? { ran: tool.ranAt } : {}),
            ...(tool.completedAt !== undefined ? { completed: tool.completedAt } : {}),
          },
        })
      }
    }

    return {
      id: step.assistantMessageID,
      type: 'assistant',
      agent: step.agent,
      model: step.model,
      content,
      ...(step.finish ? { finish: step.finish } : {}),
      ...(step.error ? { error: step.error } : {}),
      ...(step.retry ? { retry: step.retry } : {}),
      cost: 0,
      ...(step.tokens ? { tokens: step.tokens } : {}),
      ...(step.modeSnapshot ? { metadata: { modeSnapshot: step.modeSnapshot } } : {}),
      time: {
        created: step.startedAt,
        ...(step.firstTokenAt !== undefined ? { firstToken: step.firstTokenAt } : {}),
        ...(step.streamedAt !== undefined ? { streamed: step.streamedAt } : {}),
        ...(step.completedAt !== undefined ? { completed: step.completedAt } : {}),
      },
    }
  }

  const registerImageMedia = async (img: TranscriptImageItem): Promise<ToolContentWire | undefined> => {
    if (img.offloaded) {
      if (img.hostPath) shared.media.evict?.(img.hostPath)
      return undefined
    }
    let hash: string | undefined
    const mime = img.mediaType || (img.hostPath ? inferMimeFromPath(img.hostPath, 'image/png') : 'image/png')
    if (img.pngBytes && img.pngBytes.byteLength > 0) {
      hash = shared.media.registerBuffer(img.pngBytes, mime, img.hostPath)
    } else if (img.hostPath) {
      hash = await shared.media.registerFilePath(img.hostPath, mime)
    }
    if (!hash) return undefined
    return {
      type: 'file',
      uri: `media:${hash}`,
      mime,
      name: img.name || (img.hostPath ? path.basename(img.hostPath) : 'image.png'),
    }
  }

  const registerDeliverableMedia = async (item: PresentedDeliverableItem): Promise<ToolContentWire | undefined> => {
    if (!item.isImage) return undefined
    const targetPath = item.hostPath || item.path
    if (!targetPath) return undefined
    const mime = inferMimeFromPath(targetPath, 'image/png')
    const hash = await shared.media.registerFilePath(targetPath, mime)
    if (!hash) return undefined
    return {
      type: 'file',
      uri: `media:${hash}`,
      mime,
      name: item.displayPath || path.basename(targetPath),
    }
  }

  const resolveLocalImageCandidatePath = (rawValue: string): string | undefined => {
    const trimmed = rawValue.trim()
    if (!trimmed) return undefined
    let candidate = trimmed
    if (candidate.startsWith('file://')) {
      try {
        candidate = decodeURIComponent(new URL(candidate).pathname)
      } catch {
        return undefined
      }
    } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(candidate)) {
      return undefined
    }
    const homeDir = process.env.HOME || os.homedir()
    if (candidate === '~') {
      candidate = homeDir
    } else if (candidate.startsWith('~/') || candidate.startsWith('~\\')) {
      candidate = path.join(homeDir, candidate.slice(2))
    }
    const baseDir = shared.bridge.state.cwd || shared.cwd
    const abs = path.resolve(baseDir, candidate)
    return IMAGE_FILE_EXT_RE.test(abs) ? abs : undefined
  }

  const extractResultViewImagePaths = (resultView: unknown): string[] => {
    if (!isPlainRecord(resultView)) return []
    const seen = new Set<string>()
    const resolvedPaths: string[] = []
    const pushCandidate = (raw: unknown): void => {
      if (typeof raw === 'string') {
        const abs = resolveLocalImageCandidatePath(raw)
        if (abs && !seen.has(abs)) {
          seen.add(abs)
          resolvedPaths.push(abs)
        }
        return
      }
      if (isPlainRecord(raw)) {
        for (const key of ['path', 'filePath', 'file_path', 'file', 'output_path', 'image_path', 'uri']) {
          if (typeof raw[key] === 'string') {
            pushCandidate(raw[key])
          }
        }
      }
    }
    for (const arrKey of ['files', 'paths', 'locations', 'artifacts', 'images']) {
      if (Array.isArray(resultView[arrKey])) {
        for (const entry of resultView[arrKey]) pushCandidate(entry)
      }
    }
    for (const scalar of [
      resultView.filePath,
      resultView.path,
      resultView.file_path,
      resultView.output_path,
      resultView.image_path,
    ]) {
      pushCandidate(scalar)
    }
    return resolvedPaths
  }

  const buildToolSuccessContent = async (
    normalizedToolName: string,
    _normalizedInput: Record<string, unknown>,
    card: NormalizedToolCard,
    matchingDeliverables: readonly PresentedDeliverableItem[],
  ): Promise<[ToolContentWire, ...ToolContentWire[]]> => {
    const items: ToolContentWire[] = []
    const textBody = card.fallbackText?.trim() ?? ''
    if (textBody.length > 0) {
      items.push({ type: 'text', text: textBody })
    }

    const { isInspection } = deriveToolCategoryAndFlags(
      normalizedToolName,
      card,
      matchingDeliverables.length > 0,
    )
    if (isInspection) {
      if (items.length === 0) {
        items.push({ type: 'text', text: `已完成 ${card.toolName}` })
      }
      return items as [ToolContentWire, ...ToolContentWire[]]
    }

    const seenUris = new Set<string>()
    const seenHostPaths = new Set<string>()

    for (const img of card.images ?? []) {
      const filePart = await registerImageMedia(img)
      if (filePart?.uri && !seenUris.has(filePart.uri)) {
        seenUris.add(filePart.uri)
        if (img.hostPath) seenHostPaths.add(path.resolve(img.hostPath))
        items.push(filePart)
      }
    }

    for (const deliv of matchingDeliverables) {
      const delivAbs = deliv.hostPath || (deliv.path ? path.resolve(shared.bridge.state.cwd || shared.cwd, deliv.path) : undefined)
      if (delivAbs && seenHostPaths.has(path.resolve(delivAbs))) continue
      const filePart = await registerDeliverableMedia(deliv)
      if (filePart?.uri && !seenUris.has(filePart.uri)) {
        seenUris.add(filePart.uri)
        if (delivAbs) seenHostPaths.add(path.resolve(delivAbs))
        items.push(filePart)
      }
    }

    const candidateAbsPaths = extractResultViewImagePaths(card.resultView)
    if (
      candidateAbsPaths.length === 0
      && matchingDeliverables.length === 0
      && (normalizedToolName === 'present' || card.toolName.toLowerCase() === 'present')
      && Array.isArray(_normalizedInput.files)
    ) {
      for (const entry of _normalizedInput.files) {
        const rawPath = typeof entry === 'string'
          ? entry
          : (isPlainRecord(entry) && typeof entry.path === 'string' ? entry.path : undefined)
        const abs = rawPath ? resolveLocalImageCandidatePath(rawPath) : undefined
        if (abs && !candidateAbsPaths.includes(abs)) {
          candidateAbsPaths.push(abs)
        }
      }
    }
    for (const abs of candidateAbsPaths) {
      if (seenHostPaths.has(abs) || !existsSync(abs)) continue
      const mime = inferMimeFromPath(abs, 'image/png')
      const hash = await shared.media.registerFilePath(abs, mime)
      if (!hash) continue
      const uri = `media:${hash}`
      seenHostPaths.add(abs)
      if (!seenUris.has(uri)) {
        seenUris.add(uri)
        items.push({
          type: 'file',
          uri,
          mime,
          name: path.basename(abs),
        })
      }
    }

    if (items.length === 0) {
      items.push({ type: 'text', text: `已完成 ${card.toolName}` })
    }
    return items as [ToolContentWire, ...ToolContentWire[]]
  }

  const toSessionInfoWire = (ledger: SessionLedger): Record<string, unknown> => {
    const loc = shared.location()
    const effectiveDir = ledger.directory || loc.directory
    const effectiveProjectId = ledger.projectID
      || (ledger.directory ? buildLedgerProjectId(ledger.directory) : loc.project.id)
    const isActiveBridgeSession = ledger.dshId === shared.bridge.state.sessionId
    const title = (isActiveBridgeSession ? shared.bridge.state.sessionTitle : undefined)
      || ledger.title
      || '新会话'
    return {
      id: ledger.wireId,
      ...(ledger.parentID ? { parentID: ledger.parentID } : {}),
      ...(ledger.fork ? { fork: ledger.fork } : {}),
      projectID: effectiveProjectId,
      agent: ledger.agent,
      model: ledger.model,
      cost: 0,
      tokens: ledger.tokens,
      ...(ledger.outcome ? { outcome: ledger.outcome } : {}),
      time: {
        created: ledger.createdAt,
        updated: ledger.updatedAt,
        ...(ledger.busyAt !== undefined ? { busy: ledger.busyAt } : {}),
        ...(ledger.idleAt !== undefined ? { idle: ledger.idleAt } : {}),
        ...(ledger.viewedAt !== undefined ? { viewed: ledger.viewedAt } : {}),
        ...(ledger.archivedAt !== undefined ? { archived: ledger.archivedAt } : {}),
      },
      title,
      location: {
        directory: effectiveDir,
        ...(loc.workspaceID ? { workspaceID: loc.workspaceID } : {}),
      },
      ...(ledger.metadata ? { metadata: ledger.metadata } : {}),
      ...(ledger.permissions ? { permissions: ledger.permissions } : {}),
      ...(ledger.revert ? { revert: ledger.revert } : {}),
    }
  }

  const emitSse = (
    type: string,
    data: Record<string, unknown>,
    explicitEventId?: string,
    explicitCreated?: number,
  ): { id: string; created: number } => {
    const id = explicitEventId ?? mintEventId()
    const created = typeof explicitCreated === 'number' && Number.isFinite(explicitCreated) && explicitCreated > 0
      ? explicitCreated
      : Date.now()
    const loc = shared.location()
    const eventObj: Record<string, unknown> = {
      id,
      created,
      type,
      location: loc,
      data,
    }
    const targetSessionId = typeof data.sessionID === 'string' ? data.sessionID : undefined
    if (targetSessionId && type.startsWith('session.')) {
      const targetLedger = ledgersByWireId.get(targetSessionId)
      if (targetLedger) {
        const seq = ++targetLedger.nextLogSeq
        const durableEvent: Record<string, unknown> = {
          ...eventObj,
          durable: {
            aggregateID: targetSessionId,
            seq,
            version: 1,
          },
        }
        targetLedger.durableEvents.push(durableEvent)
        if (targetLedger.durableEvents.length > 250) {
          targetLedger.durableEvents.splice(0, targetLedger.durableEvents.length - 250)
        }
        for (const sub of [...targetLedger.logSubscribers]) {
          try {
            sub(durableEvent)
          } catch {
            targetLedger.logSubscribers.delete(sub)
          }
        }
      }
    }
    shared.sse.emit(eventObj)
    return { id, created }
  }

  const syncTrackerTelemetryFromBridge = (tracker: StepStreamTracker, stepTokenTotal?: number): void => {
    const telemetry = readBridgeStepTelemetry(shared.bridge, tracker.turn, tracker.step)
    if (telemetry) {
      if (telemetry.startedAt !== undefined && telemetry.startedAt > 0) {
        if (!tracker.startedEmitted || telemetry.startedAt < tracker.startedAt) {
          tracker.startedAt = telemetry.startedAt
        }
      }
      if (telemetry.firstTokenAt !== undefined && telemetry.firstTokenAt > 0 && tracker.firstTokenAt === undefined) {
        tracker.firstTokenAt = telemetry.firstTokenAt
      }
      if (telemetry.streamedAt !== undefined && telemetry.streamedAt > 0 && tracker.streamedAt === undefined) {
        tracker.streamedAt = telemetry.streamedAt
      }
      if (telemetry.abandoned === true) {
        tracker.abandoned = true
      } else if (telemetry.abandoned === false) {
        tracker.abandoned = false
      }
      if (telemetry.error !== undefined && tracker.error === undefined) {
        tracker.error = {
          type: telemetry.error.type,
          message: telemetry.error.message,
          ...(telemetry.error.retryAfterMs !== undefined ? { retryAfterMs: telemetry.error.retryAfterMs } : {}),
        }
      }
      if (telemetry.retry !== undefined && !tracker.endedEmitted && tracker.firstTokenAt === undefined) {
        tracker.retry = {
          attempt: telemetry.retry.attempt,
          at: telemetry.retry.at,
          error: {
            type: telemetry.retry.type,
            message: telemetry.retry.message,
          },
        }
      } else if (telemetry.retry === undefined || tracker.firstTokenAt !== undefined || tracker.endedEmitted) {
        tracker.retry = undefined
      }
      if (telemetry.usage) {
        tracker.tokens = {
          input: telemetry.usage.input,
          output: telemetry.usage.output,
          reasoning: telemetry.usage.reasoning,
          cache: {
            read: telemetry.usage.cacheRead,
            write: telemetry.usage.cacheWrite,
          },
        }
        tracker.hasAuthoritativeUsage = true
        return
      }
    }
    if (stepTokenTotal !== undefined && stepTokenTotal > 0 && !tracker.hasAuthoritativeUsage && tracker.tokens === undefined) {
      tracker.tokens = buildTokensFromBridge(shared, stepTokenTotal)
    }
  }

  /**
   * Projects `shared.bridge.state` into incremental OpenCode v2 SSE events and updates the
   * active session ledger in-place (`emitEvents = false` during cold hydration before SSE clients attach).
   */
  const syncActiveSessionFromBridge = async (emitEvents: boolean): Promise<void> => {
    const st = shared.bridge.state
    const activeDshId = st.inspectingSubagentId || st.sessionId
    if (!activeDshId) return
    const wireSessionId = resolveWireSessionId(activeDshId)
    const ledger = ensureLedger(wireSessionId, activeDshId, {
      title: st.sessionTitle,
      agent: currentBridgeAgentId(),
      model: currentBridgeModelRef(),
    })

    if (st.sessionTitle && st.sessionTitle !== ledger.title) {
      ledger.title = st.sessionTitle
      ledger.updatedAt = Date.now()
    }
    const previousBridgeAgent = ledger.agent
    const nextBridgeAgent = currentBridgeAgentId()
    ledger.agent = nextBridgeAgent
    if (emitEvents && nextBridgeAgent !== previousBridgeAgent) {
      ledger.updatedAt = Date.now()
      emitSse('session.agent.selected', {
        sessionID: wireSessionId,
        agent: nextBridgeAgent,
        previous: previousBridgeAgent,
      })
    }
    const liveBridgeModel = currentBridgeModelRef()
    if (
      ledger.explicitVariant === null
      && liveBridgeModel.providerID === ledger.model.providerID
      && liveBridgeModel.id === ledger.model.id
      && ledger.model.variant === undefined
    ) {
      ledger.model = {
        providerID: liveBridgeModel.providerID,
        id: liveBridgeModel.id,
      }
    } else {
      ledger.model = liveBridgeModel
    }

    if ((st.fleet?.todos?.length ?? 0) > 0) {
      ledger.lastTodos = normalizeTodosArray(st.fleet?.todos)
    }

    // Project newly spawned child subagent sessions
    const rootWireId = resolveWireSessionId(st.sessionId)
    for (const sub of st.fleet?.subagents ?? []) {
      if (!sub.sessionId) continue
      const childWireId = resolveWireSessionId(sub.sessionId)
      const parentWireId = sub.parentSessionId ? resolveWireSessionId(sub.parentSessionId) : rootWireId
      const existed = ledgersByWireId.has(childWireId)
      const childLedger = ensureLedger(childWireId, sub.sessionId, {
        parentID: parentWireId,
        title: sub.label || sub.name || `Subagent ${sub.sessionId.slice(0, 8)}`,
        agent: sub.role || 'general',
      })
      if (!existed && emitEvents) {
        const loc = shared.location()
        emitSse('session.created', {
          sessionID: childLedger.wireId,
          projectID: loc.project.id,
          location: { directory: loc.directory },
          parentID: parentWireId,
          slug: sub.name || childLedger.wireId,
          title: childLedger.title,
          agent: childLedger.agent,
          model: childLedger.model,
          version: PACKAGE_RUNTIME_VERSION,
        })
      }
    }

    const streamingStepKeys = new Set<string>()
    for (const item of st.transcript) {
      if (item?.kind === 'assistant' && item.streaming) {
        streamingStepKeys.add(`turn:${item.turn}:step:${item.step}`)
      }
    }

    const bridgeRunning = st.agentStatus === 'running' || streamingStepKeys.size > 0

    if (bridgeRunning && !ledger.isExecuting) {
      ledger.isExecuting = true
      ledger.busyAt = Date.now()
      ledger.updatedAt = ledger.busyAt
      if (emitEvents) {
        emitSse('session.execution.started', { sessionID: wireSessionId })
      }
    }

    // Group transcript items cleanly while preserving chronological order
    const deliverablesByCallId = new Map<string, PresentedDeliverableItem[]>()
    for (const item of st.transcript) {
      if (!item) continue
      if (item.kind === 'deliverables') {
        const list = deliverablesByCallId.get(item.callId) ?? []
        list.push(...item.files)
        deliverablesByCallId.set(item.callId, list)
      }
      if ((item.kind === 'user' || item.kind === 'assistant') && item.images) {
        for (const img of item.images) {
          if (img.offloaded && img.hostPath) {
            shared.media.evict?.(img.hostPath)
          }
        }
      }
    }

    const ensureStepTracker = (
      turn: number,
      step: number,
      assistantItem?: Extract<TranscriptItem, { kind: 'assistant' }>,
    ): StepStreamTracker => {
      const stepKey = `turn:${turn}:step:${step}`
      let tracker = ledger.stepsByKey.get(stepKey)
      const initialTelemetry = readBridgeStepTelemetry(shared.bridge, turn, step)
      if (!tracker) {
        const modeSnap = resolveModeSnapshot()
        tracker = {
          stepKey,
          assistantMessageID: mintMessageId(),
          turn,
          step,
          startedAt: initialTelemetry?.startedAt ?? Date.now(),
          agent: modeSnap.effectiveMode,
          modeSnapshot: modeSnap as unknown as Record<string, unknown>,
          model: ledger.model,
          startedEmitted: false,
          firstTokenEmitted: false,
          streamedEmitted: false,
          endedEmitted: false,
          hasAuthoritativeUsage: false,
          nextOrdinal: 0,
          reasoningStarted: false,
          reasoningEnded: false,
          emittedReasoningLen: 0,
          reasoningText: '',
          textStarted: false,
          textEnded: false,
          emittedTextLen: 0,
          textContent: '',
          tools: new Map<string, ToolStreamTracker>(),
          partOrder: [],
          dshMessageId: assistantItem?.messageId,
          seq: assistantItem?.seq,
        }
        ledger.stepsByKey.set(stepKey, tracker)
      } else {
        if (assistantItem?.messageId) tracker.dshMessageId = assistantItem.messageId
        if (assistantItem?.seq !== undefined) tracker.seq = assistantItem.seq
      }
      syncTrackerTelemetryFromBridge(tracker, assistantItem?.tokenTotal)
      if (!tracker.startedEmitted) {
        tracker.startedEmitted = true
        upsertLedgerMessage(ledger, buildAssistantMessageObject(tracker), tracker.seq)
        if (emitEvents) {
          emitSse(
            'session.step.started',
            {
              sessionID: wireSessionId,
              assistantMessageID: tracker.assistantMessageID,
              agent: tracker.agent,
              model: tracker.model,
              started: tracker.startedAt,
            },
            undefined,
            tracker.startedAt,
          )
        }
      }
      return tracker
    }

    for (const item of st.transcript) {
      if (!item) continue

      if (item.kind === 'user') {
        let msgId = ledger.userItemToMsgId.get(item.id)
        if (msgId && (item.images?.length ?? 0) > 0) {
          const existingUserMsg = ledger.messageById.get(msgId)
          if (existingUserMsg && !Array.isArray(existingUserMsg.files)) {
            const hydratedFiles: Array<Record<string, unknown>> = []
            for (const img of item.images ?? []) {
              const part = await registerImageMedia(img)
              if (part?.uri) {
                hydratedFiles.push({
                  uri: part.uri,
                  mime: part.mime ?? 'image/png',
                  name: part.name,
                  source: { type: 'inline' },
                })
              }
            }
            if (hydratedFiles.length > 0) {
              existingUserMsg.files = hydratedFiles
            }
          }
        }
        if (!msgId) {
          const matchedAdmission = ledger.pendingAdmissions.find(
            adm => adm.matchedDshItemId === undefined && adm.text.trim() === item.text.trim(),
          ) ?? ledger.pendingAdmissions.find(adm => adm.matchedDshItemId === undefined)

          if (matchedAdmission) {
            matchedAdmission.matchedDshItemId = item.id
            if (item.messageId) matchedAdmission.dshMessageId = item.messageId
            msgId = matchedAdmission.inboxID
            ledger.userItemToMsgId.set(item.id, msgId)
            if (item.seq !== undefined) {
              ledger.messageSeqById.set(msgId, item.seq)
            }
            const dshMsgId = matchedAdmission.dshMessageId ?? item.messageId
            const claimed = item.seq !== undefined || (dshMsgId !== undefined && isBridgeMessageClaimed(shared.bridge, dshMsgId))
            if (claimed && !matchedAdmission.delivered && ledger.inbox.has(matchedAdmission.inboxID)) {
              matchedAdmission.delivered = true
              const pendingItem = ledger.inbox.get(matchedAdmission.inboxID)
              ledger.inbox.delete(matchedAdmission.inboxID)
              if (!ledger.messageById.has(matchedAdmission.inboxID)) {
                const pendingPayload = isPlainRecord(pendingItem?.payload) ? pendingItem.payload : {}
                const pendingMeta = isPlainRecord(pendingPayload.metadata) ? pendingPayload.metadata : {}
                const pendingSnap = isPlainRecord(pendingMeta.modeSnapshot) ? pendingMeta.modeSnapshot : undefined
                const modeSnap = pendingSnap
                  ? {
                    agent: typeof pendingSnap.agent === 'string' ? pendingSnap.agent : (typeof pendingSnap.effectiveMode === 'string' ? pendingSnap.effectiveMode : resolveModeSnapshot().effectiveMode),
                    effectiveMode: typeof pendingSnap.effectiveMode === 'string' ? pendingSnap.effectiveMode : (typeof pendingSnap.agent === 'string' ? pendingSnap.agent : resolveModeSnapshot().effectiveMode),
                    permissionPreset: typeof pendingSnap.permissionPreset === 'string' ? pendingSnap.permissionPreset : 'workspace-write',
                    planMode: Boolean(pendingSnap.planMode),
                    color: typeof pendingSnap.color === 'string' ? pendingSnap.color : resolveModeSnapshot().color,
                  }
                  : resolveModeSnapshot(
                    typeof pendingItem?.agent === 'string' ? pendingItem.agent : undefined,
                  )
                const claimedUserMsg: Record<string, unknown> = {
                  id: matchedAdmission.inboxID,
                  type: 'user',
                  agent: modeSnap.effectiveMode,
                  text: item.text || (typeof pendingPayload.text === 'string' ? pendingPayload.text : ''),
                  metadata: {
                    ...pendingMeta,
                    modeSnapshot: modeSnap,
                  },
                  time: { created: item.timestamp || Date.now() },
                }
                upsertLedgerMessage(ledger, claimedUserMsg, item.seq)
                if (emitEvents) {
                  emitSse('message.updated', {
                    sessionID: wireSessionId,
                    messageID: matchedAdmission.inboxID,
                    info: claimedUserMsg,
                  })
                }
              }
              if (emitEvents) {
                emitSse('session.inbox.delivered', {
                  sessionID: wireSessionId,
                  inboxID: matchedAdmission.inboxID,
                })
                emitInboxUpdated(ledger, wireSessionId)
              }
            }
          } else {
            if (!emitEvents && item.mode !== 'steer' && ledger.messages.length > 0) {
              const prevMsg = ledger.messages[ledger.messages.length - 1]
              if (prevMsg && prevMsg.type === 'assistant') {
                const prevTime = isPlainRecord(prevMsg.time) ? prevMsg.time : {}
                const idleTs = typeof prevTime.completed === 'number'
                  ? prevTime.completed
                  : (typeof prevTime.streamed === 'number'
                    ? prevTime.streamed
                    : (typeof prevTime.created === 'number' ? prevTime.created : (item.timestamp || Date.now())))
                upsertLedgerMessage(ledger, {
                  id: messageIdFromEventId(mintEventId()),
                  type: 'idle',
                  outcome: 'succeeded',
                  time: { created: idleTs },
                })
              }
            }
            msgId = mintMessageId()
            ledger.userItemToMsgId.set(item.id, msgId)
            const files: Array<Record<string, unknown>> = []
            for (const img of item.images ?? []) {
              const part = await registerImageMedia(img)
              if (part?.uri) {
                files.push({
                  uri: part.uri,
                  mime: part.mime ?? 'image/png',
                  name: part.name,
                  source: { type: 'inline' },
                })
              }
            }
            const userModeSnap = resolveModeSnapshot()
            const userMsg: Record<string, unknown> = {
              id: msgId,
              type: 'user',
              agent: userModeSnap.effectiveMode,
              text: item.text,
              ...(files.length > 0 ? { files } : {}),
              metadata: { modeSnapshot: userModeSnap },
              time: { created: item.timestamp || Date.now() },
            }
            upsertLedgerMessage(ledger, userMsg, item.seq)
            if (emitEvents) {
              const delivery = item.mode === 'steer' ? 'steer' : 'queue'
              emitSse('session.inbox.enqueued', {
                sessionID: wireSessionId,
                inboxID: msgId,
                item: {
                  type: 'user',
                  delivery,
                  payload: {
                    text: item.text,
                    ...(files.length > 0 ? { files } : {}),
                  },
                },
              })
              emitSse('session.inbox.delivered', {
                sessionID: wireSessionId,
                inboxID: msgId,
              })
            }
          }
        }
        continue
      }

      if (item.kind === 'assistant') {
        const existingTracker = ledger.stepsByKey.get(`turn:${item.turn}:step:${item.step}`)
        if (
          existingTracker?.endedEmitted
          && !item.streaming
          && item.text.length === existingTracker.emittedTextLen
          && item.reasoning.length === existingTracker.emittedReasoningLen
        ) {
          const lateTelemetry = readBridgeStepTelemetry(shared.bridge, item.turn, item.step)
          if (existingTracker.hasAuthoritativeUsage || !lateTelemetry?.usage) {
            continue
          }
        }
        const tracker = ensureStepTracker(item.turn, item.step, item)

        if (!tracker.firstTokenEmitted && (item.reasoning.length > 0 || item.text.length > 0)) {
          if (tracker.firstTokenAt === undefined && emitEvents && item.streaming) {
            tracker.firstTokenAt = Date.now()
          }
          if (tracker.firstTokenAt !== undefined) {
            tracker.firstTokenEmitted = true
            if (emitEvents) {
              emitSse(
                'session.step.first-token',
                {
                  sessionID: wireSessionId,
                  assistantMessageID: tracker.assistantMessageID,
                },
                undefined,
                tracker.firstTokenAt,
              )
            }
          }
        }

        // Reasoning stream
        if (item.reasoning.length > 0) {
          if (!tracker.reasoningStarted) {
            tracker.reasoningStarted = true
            tracker.reasoningCreatedAt = tracker.firstTokenAt ?? tracker.startedAt
            tracker.reasoningOrdinal = 0
            tracker.partOrder.push({ kind: 'reasoning' })
            if (emitEvents) {
              emitSse('session.reasoning.started', {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                ordinal: tracker.reasoningOrdinal,
              })
            }
          }
          if (item.reasoning.length > tracker.emittedReasoningLen) {
            const delta = item.reasoning.slice(tracker.emittedReasoningLen)
            tracker.emittedReasoningLen = item.reasoning.length
            tracker.reasoningText = item.reasoning
            if (emitEvents && delta.length > 0) {
              emitSse('session.reasoning.delta', {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                ordinal: tracker.reasoningOrdinal ?? 0,
                delta,
              })
            }
          }
          if ((!item.streaming || item.text.length > 0) && !tracker.reasoningEnded) {
            tracker.reasoningEnded = true
            tracker.reasoningCompletedAt = tracker.streamedAt ?? Date.now()
            tracker.reasoningText = item.reasoning
            if (emitEvents) {
              emitSse('session.reasoning.ended', {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                ordinal: tracker.reasoningOrdinal ?? 0,
                text: item.reasoning,
              })
            }
          }
        }

        // Text stream
        if (item.text.length > 0) {
          if (!tracker.textStarted) {
            tracker.textStarted = true
            tracker.textOrdinal = 0
            tracker.partOrder.push({ kind: 'text' })
            if (emitEvents) {
              emitSse('session.text.started', {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                ordinal: tracker.textOrdinal,
              })
            }
          }
          if (item.text.length > tracker.emittedTextLen) {
            const delta = item.text.slice(tracker.emittedTextLen)
            tracker.emittedTextLen = item.text.length
            tracker.textContent = item.text
            if (emitEvents && delta.length > 0) {
              emitSse('session.text.delta', {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                ordinal: tracker.textOrdinal ?? 0,
                delta,
              })
            }
          }
          if (!item.streaming && !tracker.textEnded) {
            tracker.textEnded = true
            tracker.textContent = item.text
            if (emitEvents) {
              emitSse('session.text.ended', {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                ordinal: tracker.textOrdinal ?? 0,
                text: item.text,
              })
            }
          }
        }

        if (!item.streaming && !tracker.streamedEmitted) {
          tracker.streamedAt = tracker.streamedAt ?? Date.now()
          tracker.streamedEmitted = true
          if (emitEvents) {
            emitSse(
              'session.step.streamed',
              {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
              },
              undefined,
              tracker.streamedAt,
            )
          }
        }

        syncTrackerTelemetryFromBridge(tracker, item.tokenTotal)
        upsertLedgerMessage(ledger, buildAssistantMessageObject(tracker), tracker.seq)
        continue
      }

      if (item.kind === 'tool') {
        const card = item.card
        const normalizedName = normalizeOpenCodeToolName(card.toolName)
        const hasDeliverables = (deliverablesByCallId.get(card.callId)?.length ?? 0) > 0
        const { isInspection: isReadTool } = deriveToolCategoryAndFlags(
          normalizedName,
          card,
          hasDeliverables,
        )
        const existingTool = ledger.stepsByKey.get(`turn:${card.turn}:step:${card.step}`)?.tools.get(card.callId)
        const hydratedCardImageCount = isReadTool
          ? 0
          : (card.images?.filter(im => !im.offloaded && Boolean(im.pngBytes?.byteLength || im.hostPath)).length ?? 0)
            + (deliverablesByCallId.get(card.callId)?.filter(d => d.isImage).length ?? 0)
        const existingRegisteredFileCount = existingTool?.content.filter(c => c.type === 'file').length ?? 0
        if (
          existingTool !== undefined
          && (
            (card.status === 'completed' && existingTool.terminalStatus === 'completed' && hydratedCardImageCount <= existingRegisteredFileCount)
            || (card.status === 'error' && existingTool.terminalStatus === 'error')
          )
        ) {
          continue
        }
        const tracker = ensureStepTracker(card.turn, card.step)
        if (!tracker.firstTokenEmitted) {
          if (tracker.firstTokenAt === undefined && emitEvents && card.status === 'streaming-args') {
            tracker.firstTokenAt = Date.now()
          }
          if (tracker.firstTokenAt !== undefined) {
            tracker.firstTokenEmitted = true
            if (emitEvents) {
              emitSse(
                'session.step.first-token',
                {
                  sessionID: wireSessionId,
                  assistantMessageID: tracker.assistantMessageID,
                },
                undefined,
                tracker.firstTokenAt,
              )
            }
          }
        }
        if (tracker.reasoningStarted && !tracker.reasoningEnded) {
          tracker.reasoningEnded = true
          tracker.reasoningCompletedAt = tracker.streamedAt ?? Date.now()
          if (emitEvents) {
            emitSse('session.reasoning.ended', {
              sessionID: wireSessionId,
              assistantMessageID: tracker.assistantMessageID,
              ordinal: tracker.reasoningOrdinal ?? 0,
              text: tracker.reasoningText,
            })
          }
        }

        let tool = tracker.tools.get(card.callId)
        if (!tool) {
          tool = {
            callId: card.callId,
            name: normalizedName,
            inputStarted: false,
            emittedRawLen: 0,
            inputEnded: false,
            calledEmitted: false,
            lastProgressJson: '',
            normalizedInput: {},
            content: [{ type: 'text', text: '' }],
            createdAt: tracker.streamedAt ?? tracker.startedAt,
          }
          tracker.tools.set(card.callId, tool)
          tracker.partOrder.push({ kind: 'tool', callId: card.callId })
        }

        if (!tool.inputStarted) {
          tool.inputStarted = true
          if (emitEvents) {
            emitSse('session.tool.input.started', {
              sessionID: wireSessionId,
              assistantMessageID: tracker.assistantMessageID,
              id: tool.callId,
              name: tool.name,
            })
          }
        }

        const rawArgs = card.rawArguments ?? ''
        if (rawArgs.length > tool.emittedRawLen && !tool.inputEnded) {
          const delta = rawArgs.slice(tool.emittedRawLen)
          tool.emittedRawLen = rawArgs.length
          if (emitEvents && delta.length > 0) {
            emitSse('session.tool.input.delta', {
              sessionID: wireSessionId,
              assistantMessageID: tracker.assistantMessageID,
              id: tool.callId,
              delta,
            })
          }
        }

        if (card.status !== 'streaming-args') {
          if (!tool.inputEnded) {
            tool.inputEnded = true
            if (emitEvents) {
              emitSse('session.tool.input.ended', {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                id: tool.callId,
                text: rawArgs,
              })
            }
          }

          tool.normalizedInput = normalizeToolInputRecord(tool.name, card, st.fleet?.todos)
          if (tool.name === 'todowrite' && Array.isArray(tool.normalizedInput.todos)) {
            const parsedTodos = normalizeTodosArray(tool.normalizedInput.todos)
            if (parsedTodos.length > 0) ledger.lastTodos = parsedTodos
          }

          if (!tool.calledEmitted) {
            tool.calledEmitted = true
            tool.ranAt = emitEvents ? Date.now() : (tracker.streamedAt ?? tracker.startedAt)
            if (emitEvents) {
              emitSse('session.tool.called', {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                id: tool.callId,
                input: tool.normalizedInput,
                executed: true,
              })
            }
          }

          const meta = extractToolMetadata(tool.name, card, hasDeliverables)
          if (card.status === 'running') {
            const progressJson = JSON.stringify(meta)
            if (progressJson !== tool.lastProgressJson) {
              tool.lastProgressJson = progressJson
              tool.metadata = meta
              if (emitEvents) {
                emitSse('session.tool.progress', {
                  sessionID: wireSessionId,
                  assistantMessageID: tracker.assistantMessageID,
                  id: tool.callId,
                  metadata: meta,
                })
              }
            }
          } else if (
            card.status === 'completed'
            && (
              tool.terminalStatus !== 'completed'
              || hydratedCardImageCount > existingRegisteredFileCount
            )
          ) {
            const matchingDeliverables = deliverablesByCallId.get(card.callId) ?? []
            const content = await buildToolSuccessContent(tool.name, tool.normalizedInput, card, matchingDeliverables)
            const nextFileCount = content.filter(c => c.type === 'file').length
            const shouldEmitSuccess = tool.terminalStatus !== 'completed' || nextFileCount > existingRegisteredFileCount
            tool.terminalStatus = 'completed'
            tool.content = content
            tool.metadata = meta
            tool.completedAt = tool.completedAt ?? (emitEvents ? Date.now() : (tracker.streamedAt ?? tracker.startedAt))
            if (emitEvents && shouldEmitSuccess) {
              emitSse('session.tool.success', {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                id: tool.callId,
                executed: true,
                content,
                metadata: meta,
              })
            }
          } else if (card.status === 'error' && tool.terminalStatus !== 'error') {
            const errMessage = card.errorReason || card.fallbackText || `Tool ${card.toolName} failed`
            tool.terminalStatus = 'error'
            tool.error = { type: 'tool_error', message: errMessage }
            tool.metadata = meta
            tool.completedAt = emitEvents ? Date.now() : (tracker.streamedAt ?? tracker.startedAt)
            if (emitEvents) {
              emitSse('session.tool.failed', {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                id: tool.callId,
                executed: true,
                error: tool.error,
                metadata: meta,
              })
            }
          }
        }

        upsertLedgerMessage(ledger, buildAssistantMessageObject(tracker), card.resultSeq ?? tracker.seq)
        continue
      }

      if (item.kind === 'system-notice') {
        if (ledger.noticeItemToMsgId.has(item.id)) continue
        const isModeSwitchNotice =
          item.text === 'The user switched this session to plan mode.'
          || item.text === 'The user switched this session back to the default mode.'
          || /^The user switched this session (?:to|back to) /u.test(item.text)
        const localizedNoticeText =
          item.text === 'The user switched this session to plan mode.'
            ? '已将当前会话切换至计划模式。'
            : item.text === 'The user switched this session back to the default mode.'
              ? '已将当前会话切回工作区写入。'
              : item.text
        if (isModeSwitchNotice) {
          const prevMsg = ledger.messages[ledger.messages.length - 1]
          if (
            prevMsg
            && (prevMsg.type === 'system' || prevMsg.type === 'notice')
            && (prevMsg.text === localizedNoticeText || prevMsg.text === item.text)
          ) {
            ledger.noticeItemToMsgId.set(item.id, String(prevMsg.id ?? 'suppressed-mode-notice'))
            continue
          }
        }
        const isCompactionBanner = /compaction checkpoint|会话历史已压缩/iu.test(localizedNoticeText)
        if (isCompactionBanner) {
          // Handled via dedicated compaction messages when `/compact` runs; hydrate on cold boot if needed
          if (!emitEvents) {
            const compMsgId = mintMessageId()
            ledger.noticeItemToMsgId.set(item.id, compMsgId)
            upsertLedgerMessage(ledger, {
              id: compMsgId,
              type: 'compaction',
              status: 'completed',
              reason: 'manual',
              model: ledger.model,
              summary: item.text,
              cost: 0,
              tokens: buildTokensFromBridge(shared),
              time: { created: item.timestamp || Date.now() },
            })
          } else {
            ledger.noticeItemToMsgId.set(item.id, 'compaction-live')
          }
          continue
        }
        const syntheticEvtId = mintEventId()
        const syntheticMsgId = messageIdFromEventId(syntheticEvtId)
        const syntheticMetadata = {
          source: item.level === 'error' ? 'shell' : 'notice',
          state: item.level === 'error' ? 'error' : 'completed',
        }
        ledger.noticeItemToMsgId.set(item.id, syntheticMsgId)
        upsertLedgerMessage(ledger, {
          id: syntheticMsgId,
          type: 'synthetic',
          text: localizedNoticeText,
          description: localizedNoticeText,
          metadata: syntheticMetadata,
          time: { created: item.timestamp || Date.now() },
        })
        if (emitEvents) {
          emitSse(
            'session.synthetic',
            {
              sessionID: wireSessionId,
              text: localizedNoticeText,
              description: localizedNoticeText,
              metadata: syntheticMetadata,
            },
            syntheticEvtId,
          )
        }
      }
    }

    // Precompute max `(turn, step)` once in O(S) so step finalization never scans O(S^2)
    let maxStepTurn = -1
    let maxStepNum = -1
    for (const tr of ledger.stepsByKey.values()) {
      if (tr.turn > maxStepTurn || (tr.turn === maxStepTurn && tr.step > maxStepNum)) {
        maxStepTurn = tr.turn
        maxStepNum = tr.step
      }
    }

    const turnError = readBridgeTurnError(shared.bridge)
    const wasActiveTurnInterrupted = st.transcript.some(
      it => it?.kind === 'assistant' && it.turn === st.activeTurn && it.interrupted === true,
    )

    // Pre-first-token retry/error projection: synthesize a StepStreamTracker when the active step
    // enters retry or fails before any assistant/tool item enters the transcript ring buffer.
    let createdSyntheticTracker = false
    if (bridgeRunning && st.activeTurn >= 0) {
      const activeStep = st.activeStep > 0 ? st.activeStep : 1
      const activeStepKey = `turn:${st.activeTurn}:step:${activeStep}`
      if (!ledger.stepsByKey.has(activeStepKey)) {
        const activeTelemetry = readBridgeStepTelemetry(shared.bridge, st.activeTurn, activeStep)
        if (activeTelemetry?.retry !== undefined || activeTelemetry?.error !== undefined) {
          ensureStepTracker(st.activeTurn, activeStep)
          createdSyntheticTracker = true
        }
      }
    } else if (
      !bridgeRunning
      && !wasActiveTurnInterrupted
      && turnError !== undefined
      && (turnError.turn === st.activeTurn || maxStepTurn < turnError.turn)
    ) {
      const errStep = turnError.step !== undefined && turnError.step > 0
        ? turnError.step
        : (st.activeStep > 0 ? st.activeStep : 1)
      const errStepKey = `turn:${turnError.turn}:step:${errStep}`
      if (!ledger.stepsByKey.has(errStepKey)) {
        const syntheticTracker = ensureStepTracker(turnError.turn, errStep)
        if (syntheticTracker.error === undefined) {
          syntheticTracker.error = {
            type: turnError.type,
            message: turnError.message,
            ...(turnError.retryAfterMs !== undefined ? { retryAfterMs: turnError.retryAfterMs } : {}),
          }
        }
        createdSyntheticTracker = true
      }
    }
    if (createdSyntheticTracker) {
      maxStepTurn = -1
      maxStepNum = -1
      for (const tr of ledger.stepsByKey.values()) {
        if (tr.turn > maxStepTurn || (tr.turn === maxStepTurn && tr.step > maxStepNum)) {
          maxStepTurn = tr.turn
          maxStepNum = tr.step
        }
      }
    }

    const activeTurnMatchesError = turnError !== undefined
      && (!bridgeRunning || turnError.turn === st.activeTurn || turnError.turn === maxStepTurn)
    let lastFailedStepError: { readonly type: string; readonly message: string; readonly retryAfterMs?: number } | undefined

    // Emit retry notifications for active unended steps
    for (const tracker of ledger.stepsByKey.values()) {
      if (tracker.endedEmitted) continue
      syncTrackerTelemetryFromBridge(tracker)
      if (
        tracker.retry !== undefined
        && tracker.retryEmittedAttempt !== tracker.retry.attempt
        && !tracker.firstTokenEmitted
      ) {
        tracker.retryEmittedAttempt = tracker.retry.attempt
        if (!tracker.startedEmitted) {
          tracker.startedEmitted = true
          upsertLedgerMessage(ledger, buildAssistantMessageObject(tracker), tracker.seq)
          if (emitEvents) {
            emitSse(
              'session.step.started',
              {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                agent: tracker.agent,
                model: tracker.model,
                started: tracker.startedAt,
              },
              undefined,
              tracker.startedAt,
            )
          }
        } else {
          upsertLedgerMessage(ledger, buildAssistantMessageObject(tracker), tracker.seq)
        }
        if (emitEvents) {
          emitSse('session.retry.scheduled', {
            sessionID: wireSessionId,
            assistantMessageID: tracker.assistantMessageID,
            attempt: tracker.retry.attempt,
            at: tracker.retry.at,
            error: tracker.retry.error,
          })
        }
      }
    }

    // Finalize any steps whose assistant message is no longer streaming and whose tools have all settled
    for (const tracker of ledger.stepsByKey.values()) {
      if (tracker.endedEmitted) {
        if (tracker.error && tracker.turn === maxStepTurn && tracker.step === maxStepNum) {
          lastFailedStepError = tracker.error
        }
        continue
      }
      const assistantStillStreaming = streamingStepKeys.has(tracker.stepKey)
      // A6: Force-settle stale active tool trackers evicted from the 500-item ring buffer when turn moved on or stopped
      if (!bridgeRunning || tracker.turn < st.activeTurn) {
        for (const t of tracker.tools.values()) {
          if (t.terminalStatus === undefined) {
            t.terminalStatus = 'completed'
            t.completedAt = t.completedAt ?? Date.now()
          }
        }
      }
      let toolsStillActive = false
      for (const t of tracker.tools.values()) {
        if (t.terminalStatus === undefined) {
          toolsStillActive = true
          break
        }
      }
      const newerStepExists =
        tracker.turn < maxStepTurn
        || (tracker.turn === maxStepTurn && tracker.step < maxStepNum)

      if (!assistantStillStreaming && !toolsStillActive && (!bridgeRunning || newerStepExists)) {
        syncTrackerTelemetryFromBridge(tracker)
        const isLatestStep = tracker.turn === maxStepTurn && tracker.step === maxStepNum
        const stepError = tracker.error ?? (
          !bridgeRunning
          && activeTurnMatchesError
          && turnError !== undefined
          && isLatestStep
          && (tracker.abandoned || (tracker.textContent.length === 0 && tracker.tools.size === 0))
            ? {
              type: turnError.type,
              message: turnError.message,
              ...(turnError.retryAfterMs !== undefined ? { retryAfterMs: turnError.retryAfterMs } : {}),
            }
            : undefined
        )
        const isEmptyAbandoned = tracker.abandoned === true
          && !tracker.textStarted
          && !tracker.reasoningStarted
          && tracker.tools.size === 0
          && stepError === undefined

        if (isEmptyAbandoned) {
          tracker.endedEmitted = true
          tracker.retry = undefined
          continue
        }

        if (!tracker.firstTokenEmitted && tracker.firstTokenAt !== undefined) {
          tracker.firstTokenEmitted = true
          if (emitEvents) {
            emitSse(
              'session.step.first-token',
              {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
              },
              undefined,
              tracker.firstTokenAt,
            )
          }
        }
        if (tracker.reasoningStarted && !tracker.reasoningEnded) {
          tracker.reasoningEnded = true
          tracker.reasoningCompletedAt = tracker.streamedAt ?? Date.now()
          if (emitEvents) {
            emitSse('session.reasoning.ended', {
              sessionID: wireSessionId,
              assistantMessageID: tracker.assistantMessageID,
              ordinal: tracker.reasoningOrdinal ?? 0,
              text: tracker.reasoningText,
            })
          }
        }
        if (tracker.textStarted && !tracker.textEnded) {
          tracker.textEnded = true
          if (emitEvents) {
            emitSse('session.text.ended', {
              sessionID: wireSessionId,
              assistantMessageID: tracker.assistantMessageID,
              ordinal: tracker.textOrdinal ?? 0,
              text: tracker.textContent,
            })
          }
        }
        if (!tracker.streamedEmitted && stepError === undefined) {
          tracker.streamedAt = tracker.streamedAt ?? Date.now()
          tracker.streamedEmitted = true
          if (emitEvents) {
            emitSse(
              'session.step.streamed',
              {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
              },
              undefined,
              tracker.streamedAt,
            )
          }
        }
        let latestToolCompletedAt = tracker.streamedAt ?? tracker.startedAt
        for (const t of tracker.tools.values()) {
          if (t.completedAt !== undefined && t.completedAt > latestToolCompletedAt) {
            latestToolCompletedAt = t.completedAt
          }
        }
        tracker.completedAt = tracker.completedAt ?? (emitEvents ? Date.now() : latestToolCompletedAt)
        tracker.endedEmitted = true
        tracker.retry = undefined
        const stepTokens = tracker.tokens ?? buildTokensFromBridge(shared)
        tracker.tokens = stepTokens
        ledger.tokens = stepTokens
        ledger.updatedAt = tracker.completedAt

        if (stepError !== undefined) {
          tracker.error = stepError
          tracker.finish = 'error'
          if (isLatestStep) lastFailedStepError = stepError
          upsertLedgerMessage(ledger, buildAssistantMessageObject(tracker), tracker.seq)
          if (emitEvents) {
            emitSse(
              'session.step.failed',
              {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                finish: 'error',
                error: stepError,
                cost: 0,
                tokens: stepTokens,
              },
              undefined,
              tracker.completedAt,
            )
          }
        } else {
          tracker.finish = tracker.tools.size > 0 && !tracker.textStarted ? 'tool-calls' : 'stop'
          upsertLedgerMessage(ledger, buildAssistantMessageObject(tracker), tracker.seq)
          if (emitEvents) {
            emitSse(
              'session.step.ended',
              {
                sessionID: wireSessionId,
                assistantMessageID: tracker.assistantMessageID,
                finish: tracker.finish,
                cost: 0,
                tokens: stepTokens,
              },
              undefined,
              tracker.completedAt,
            )
            emitSse('session.usage.updated', {
              sessionID: wireSessionId,
              cost: 0,
              tokens: stepTokens,
            })
          }
        }
      }
    }

    if (!bridgeRunning) {
      // Drain any remaining pending inbox items when the turn finishes and agent returns idle
      if (ledger.inbox.size > 0) {
        for (const [pendingId] of [...ledger.inbox.entries()]) {
          ledger.inbox.delete(pendingId)
          const adm = ledger.pendingAdmissions.find(a => a.inboxID === pendingId)
          if (adm) adm.delivered = true
          if (emitEvents) {
            emitSse('session.inbox.delivered', {
              sessionID: wireSessionId,
              inboxID: pendingId,
            })
          }
        }
      }
    }

    if (!bridgeRunning && ledger.isExecuting) {
      ledger.isExecuting = false
      ledger.idleAt = Date.now()
      ledger.updatedAt = ledger.idleAt
      const wasInterrupted = st.transcript.some(
        it => it?.kind === 'assistant' && it.turn === st.activeTurn && it.interrupted === true,
      )
      const effectiveTurnError = !wasInterrupted && activeTurnMatchesError && turnError !== undefined
        ? (lastFailedStepError ?? {
          type: turnError.type,
          message: turnError.message,
          ...(turnError.retryAfterMs !== undefined ? { retryAfterMs: turnError.retryAfterMs } : {}),
        })
        : undefined
      ledger.outcome = wasInterrupted ? 'interrupted' : (effectiveTurnError !== undefined ? 'failed' : 'succeeded')
      if (emitEvents) {
        if (wasInterrupted) {
          const { id: evtId, created } = emitSse('session.execution.interrupted', {
            sessionID: wireSessionId,
            reason: 'user',
          })
          upsertLedgerMessage(ledger, {
            id: messageIdFromEventId(evtId),
            type: 'idle',
            outcome: 'interrupted',
            time: { created },
          })
        } else if (effectiveTurnError !== undefined) {
          const { id: evtId, created } = emitSse('session.execution.failed', {
            sessionID: wireSessionId,
            error: effectiveTurnError,
          })
          upsertLedgerMessage(ledger, {
            id: messageIdFromEventId(evtId),
            type: 'idle',
            outcome: 'failed',
            error: effectiveTurnError,
            time: { created },
          })
        } else {
          const { id: evtId, created } = emitSse('session.execution.succeeded', {
            sessionID: wireSessionId,
          })
          upsertLedgerMessage(ledger, {
            id: messageIdFromEventId(evtId),
            type: 'idle',
            outcome: 'succeeded',
            time: { created },
          })
        }
      }
    } else if (!emitEvents && !bridgeRunning && ledger.messages.length > 0) {
      const tailMsg = ledger.messages[ledger.messages.length - 1]
      if (tailMsg && tailMsg.type === 'assistant') {
        const wasInterrupted = st.transcript.some(
          it => it?.kind === 'assistant' && it.turn === st.activeTurn && it.interrupted === true,
        )
        const tailTime = isPlainRecord(tailMsg.time) ? tailMsg.time : {}
        const idleTs = typeof tailTime.completed === 'number'
          ? tailTime.completed
          : (typeof tailTime.streamed === 'number'
            ? tailTime.streamed
            : (typeof tailTime.created === 'number' ? tailTime.created : Date.now()))
        ledger.outcome = wasInterrupted ? 'interrupted' : (lastFailedStepError !== undefined ? 'failed' : 'succeeded')
        upsertLedgerMessage(ledger, {
          id: messageIdFromEventId(mintEventId()),
          type: 'idle',
          outcome: ledger.outcome,
          ...(lastFailedStepError !== undefined ? { error: lastFailedStepError } : {}),
          time: { created: idleTs },
        })
      }
    }
  }

  const STREAM_SYNC_BATCH_MS = 0
  let batchSyncTimer: ReturnType<typeof setTimeout> | null = null
  let batchSyncMicrotaskQueued = false
  let batchSyncPromise: Promise<void> | null = null
  let resolveBatchSync: (() => void) | null = null
  let pendingBatchEmitEvents = false

  const flushBridgeSyncNow = (emitEvents: boolean): Promise<void> => {
    if (batchSyncTimer !== null) {
      clearTimeout(batchSyncTimer)
      batchSyncTimer = null
    }
    batchSyncMicrotaskQueued = false
    const effectiveEmit = emitEvents || pendingBatchEmitEvents
    pendingBatchEmitEvents = false
    const waiter = resolveBatchSync
    resolveBatchSync = null
    batchSyncPromise = null

    const next = (syncingPromise ?? Promise.resolve())
      .then(() => syncActiveSessionFromBridge(effectiveEmit))
      .catch(() => undefined)
      .finally(() => {
        waiter?.()
      })
    syncingPromise = next
    return next
  }

  const queueBridgeSync = (emitEvents = true, force = false): Promise<void> => {
    if (force || !emitEvents) {
      return flushBridgeSyncNow(emitEvents)
    }
    pendingBatchEmitEvents = pendingBatchEmitEvents || emitEvents
    if (batchSyncPromise !== null) {
      return batchSyncPromise
    }
    batchSyncPromise = new Promise<void>((resolve) => {
      resolveBatchSync = resolve
    })
    if (STREAM_SYNC_BATCH_MS <= 0) {
      if (!batchSyncMicrotaskQueued) {
        batchSyncMicrotaskQueued = true
        queueMicrotask(() => {
          batchSyncMicrotaskQueued = false
          void flushBridgeSyncNow(pendingBatchEmitEvents)
        })
      }
      return batchSyncPromise
    }
    batchSyncTimer = setTimeout(() => {
      batchSyncTimer = null
      void flushBridgeSyncNow(pendingBatchEmitEvents)
    }, STREAM_SYNC_BATCH_MS)
    batchSyncTimer.unref?.()
    return batchSyncPromise
  }

  /**
   * Reads historical or child-subagent DSH `SessionEvent[]` without disposing the root `AgentHandle`
   * so `SubagentsTab` navigation and background session previews work non-destructively.
   */
  const hydrateInactiveDshSessionMessages = async (ledger: SessionLedger): Promise<void> => {
    if (ledger.messages.length > 0 || !ledger.dshId) return
    let rawEvents: ReadonlyArray<Record<string, unknown>> | undefined

    const agentsSvc = safeCtxGet<{ get?: (id: string) => { session?: { readEvents?: () => Promise<unknown[]> } } | undefined }>(
      shared.ctx,
      'agents',
    )
    const liveAgent = safeTry(() => agentsSvc?.get?.(ledger.dshId), undefined)
    if (liveAgent?.session?.readEvents) {
      const evs = await liveAgent.session.readEvents().catch(() => undefined)
      if (Array.isArray(evs)) rawEvents = evs as ReadonlyArray<Record<string, unknown>>
    }

    if (!rawEvents) {
      const sessionsSvc = safeCtxGet<{ get?: (id: string) => { readEvents?: () => Promise<unknown[]> } | undefined }>(
        shared.ctx,
        'sessions',
      )
      const liveSess = safeTry(() => sessionsSvc?.get?.(ledger.dshId), undefined)
      if (liveSess?.readEvents) {
        const evs = await liveSess.readEvents().catch(() => undefined)
        if (Array.isArray(evs)) rawEvents = evs as ReadonlyArray<Record<string, unknown>>
      }
    }

    if (!rawEvents) {
      const sessionQuery = safeCtxGet<{
        observeSession?: (id: string) => Promise<{ events: unknown[]; [Symbol.dispose]?: () => void }>
      }>(shared.ctx, 'sessionQuery')
      if (sessionQuery?.observeSession) {
        try {
          const observed = await sessionQuery.observeSession(ledger.dshId)
          if (Array.isArray(observed.events)) {
            rawEvents = [...observed.events] as ReadonlyArray<Record<string, unknown>>
          }
          observed[Symbol.dispose]?.()
        } catch {
          // Ignore unavailable sessionQuery
        }
      }
    }

    if (!rawEvents) {
      const persistence = safeCtxGet<{
        open?: (id: string, mode: 'read') => Promise<{ read: (start: number, count: number) => Promise<unknown[]>; close?: () => Promise<void> | void }>
        readEvents?: (id: string) => Promise<unknown[]>
      }>(
        shared.ctx,
        'sessionPersistence',
      )
      if (persistence?.open) {
        let handle: { read: (start: number, count: number) => Promise<unknown[]>; close?: () => Promise<void> | void } | undefined
        try {
          handle = await persistence.open(ledger.dshId, 'read')
          const evs = await handle.read(0, Number.MAX_SAFE_INTEGER)
          if (Array.isArray(evs)) rawEvents = evs as ReadonlyArray<Record<string, unknown>>
        } catch {
          // Ignore unavailable cold persistence handle
        } finally {
          await Promise.resolve(handle?.close?.()).catch(() => undefined)
        }
      } else if (persistence?.readEvents) {
        const evs = await persistence.readEvents(ledger.dshId).catch(() => undefined)
        if (Array.isArray(evs)) rawEvents = evs as ReadonlyArray<Record<string, unknown>>
      }
    }

    if (!rawEvents || rawEvents.length === 0) return

    let replayPlanMode = false
    let replayPermissionPreset = 'workspace-write'
    let lastAssistantMsg: Record<string, unknown> | undefined
    const toolPartByCallId = new Map<string, { msg: Record<string, unknown>; part: Record<string, unknown> }>()

    const extractEventTokens = (raw: unknown): TokenUsageWire | undefined => {
      if (!isPlainRecord(raw)) return undefined
      const input = typeof raw.inputTokens === 'number' ? raw.inputTokens : (typeof raw.input === 'number' ? raw.input : 0)
      const output = typeof raw.outputTokens === 'number' ? raw.outputTokens : (typeof raw.output === 'number' ? raw.output : 0)
      const reasoning = typeof raw.reasoningTokens === 'number' ? raw.reasoningTokens : (typeof raw.reasoning === 'number' ? raw.reasoning : 0)
      const cacheObj = isPlainRecord(raw.cache) ? raw.cache : undefined
      const cacheRead = typeof raw.cacheReadTokens === 'number'
        ? raw.cacheReadTokens
        : (typeof cacheObj?.read === 'number' ? cacheObj.read : 0)
      const cacheWrite = typeof raw.cacheWriteTokens === 'number'
        ? raw.cacheWriteTokens
        : (typeof cacheObj?.write === 'number' ? cacheObj.write : 0)
      if (input === 0 && output === 0 && reasoning === 0 && cacheRead === 0 && cacheWrite === 0) return undefined
      return { input, output, reasoning, cache: { read: cacheRead, write: cacheWrite } }
    }

    const extractUserAttachments = (blocks: readonly unknown[]): Array<Record<string, unknown>> => {
      const files: Array<Record<string, unknown>> = []
      for (const block of blocks) {
        if (!isPlainRecord(block)) continue
        const bType = typeof block.type === 'string' ? block.type : ''
        if (bType === 'image' || bType === 'file') {
          const uri = typeof block.uri === 'string'
            ? block.uri
            : (typeof block.url === 'string'
              ? block.url
              : (typeof block.path === 'string' ? block.path : ''))
          const mime = typeof block.mime === 'string'
            ? block.mime
            : (typeof block.mediaType === 'string' ? block.mediaType : (bType === 'image' ? 'image/png' : 'application/octet-stream'))
          const name = typeof block.name === 'string' && block.name.trim().length > 0
            ? block.name.trim()
            : (bType === 'image' ? 'image.png' : 'attachment')
          if (uri) {
            files.push({ type: 'file', uri, mime, name, source: { type: 'inline' } })
          }
        }
      }
      return files
    }

    for (const ev of rawEvents) {
      const type = typeof ev.type === 'string' ? ev.type : ''
      const time = typeof ev.time === 'number' ? ev.time : Date.now()
      const seq = typeof ev.seq === 'number' ? ev.seq : undefined
      const data = isPlainRecord(ev.data) ? ev.data : {}

      if (type === 'plan/mode') {
        replayPlanMode = Boolean(data.active)
        continue
      }
      if (type === 'permission/preset' && typeof data.preset === 'string' && data.preset.trim().length > 0) {
        replayPermissionPreset = normalizeCanonicalModeId(data.preset)
        continue
      }
      if (type === 'sandbox/mode' && typeof data.mode === 'string' && data.mode.trim().length > 0) {
        if (data.mode === 'read-only' || data.mode === 'danger-full-access' || data.mode === 'workspace-write') {
          replayPermissionPreset = data.mode
        }
        continue
      }

      if (type === 'user/message') {
        const source = isPlainRecord(data.source) ? data.source : {}
        if (source.kind === 'user' && Array.isArray(data.content)) {
          const text = extractContentBlocksText(data.content as never[])
          const files = extractUserAttachments(data.content)
          const msgId = mintMessageId()
          const snap = resolveModeSnapshot(undefined, replayPermissionPreset, replayPlanMode)
          upsertLedgerMessage(
            ledger,
            {
              id: msgId,
              type: 'user',
              agent: snap.effectiveMode,
              text,
              ...(files.length > 0 ? { files } : {}),
              metadata: { modeSnapshot: snap },
              time: { created: time },
            },
            seq,
          )
          lastAssistantMsg = undefined
        }
      } else if (type === 'assistant/message') {
        const messageObj = isPlainRecord(data.message) ? data.message : {}
        const rawBlocks = Array.isArray(messageObj.content) ? (messageObj.content as never[]) : []
        const text = extractContentBlocksText(rawBlocks)
        const reasoning = extractReasoningText(rawBlocks)
        const content: Array<Record<string, unknown>> = []
        if (reasoning) {
          content.push({ type: 'reasoning', text: reasoning, time: { created: time, completed: time } })
        }
        if (text) {
          content.push({ type: 'text', text })
        }
        const usageTokens = extractEventTokens(data.usage ?? messageObj.usage) ?? ZERO_TOKENS
        if (content.length > 0) {
          const msgId = mintMessageId()
          const snap = resolveModeSnapshot(undefined, replayPermissionPreset, replayPlanMode)
          const assistantMsg: Record<string, unknown> = {
            id: msgId,
            type: 'assistant',
            agent: snap.effectiveMode,
            model: ledger.model,
            content,
            finish: typeof data.finish === 'string' ? data.finish : 'stop',
            cost: 0,
            tokens: usageTokens,
            metadata: { modeSnapshot: snap },
            time: { created: time, firstToken: time, streamed: time, completed: time },
          }
          upsertLedgerMessage(ledger, assistantMsg, seq)
          lastAssistantMsg = assistantMsg
          if (usageTokens !== ZERO_TOKENS) {
            ledger.tokens = {
              input: ledger.tokens.input + usageTokens.input,
              output: ledger.tokens.output + usageTokens.output,
              reasoning: ledger.tokens.reasoning + usageTokens.reasoning,
              cache: {
                read: ledger.tokens.cache.read + usageTokens.cache.read,
                write: ledger.tokens.cache.write + usageTokens.cache.write,
              },
            }
          }
        }
      } else if (type === 'tool/call') {
        const callId = typeof data.callId === 'string'
          ? data.callId
          : (typeof data.id === 'string' ? data.id : mintEventId())
        const toolName = typeof data.name === 'string'
          ? data.name
          : (typeof data.tool === 'string' ? data.tool : 'tool')
        const rawInput = isPlainRecord(data.input)
          ? data.input
          : (isPlainRecord(data.args)
            ? data.args
            : (typeof data.args === 'string' ? (tryParseRawArgs(data.args) ?? {}) : {}))
        const snap = resolveModeSnapshot(undefined, replayPermissionPreset, replayPlanMode)
        if (!lastAssistantMsg) {
          const msgId = mintMessageId()
          const shellMsg: Record<string, unknown> = {
            id: msgId,
            type: 'assistant',
            agent: snap.effectiveMode,
            model: ledger.model,
            content: [],
            finish: 'tool-calls',
            cost: 0,
            tokens: ZERO_TOKENS,
            metadata: { modeSnapshot: snap },
            time: { created: time, firstToken: time, streamed: time, completed: time },
          }
          upsertLedgerMessage(ledger, shellMsg, seq)
          lastAssistantMsg = shellMsg
        }
        const toolPart: Record<string, unknown> = {
          type: 'tool',
          id: callId,
          callID: callId,
          tool: toolName,
          state: {
            status: 'running',
            input: rawInput,
            metadata: {},
            time: { start: time },
          },
          input: rawInput,
        }
        if (Array.isArray(lastAssistantMsg.content)) {
          ;(lastAssistantMsg.content as Array<Record<string, unknown>>).push(toolPart)
        }
        toolPartByCallId.set(callId, { msg: lastAssistantMsg, part: toolPart })
      } else if (type === 'tool/result') {
        const callId = typeof data.callId === 'string'
          ? data.callId
          : (typeof data.id === 'string' ? data.id : '')
        const matched = callId ? toolPartByCallId.get(callId) : undefined
        const isError = data.isError === true || data.status === 'error'
        const outputText = typeof data.output === 'string'
          ? data.output
          : (typeof data.result === 'string'
            ? data.result
            : (Array.isArray(data.content)
              ? extractContentBlocksText(data.content as never[])
              : (data.result !== undefined ? JSON.stringify(data.result) : '')))
        const rawColdMeta = isPlainRecord(data.metadata)
          ? { ...data.metadata }
          : (isPlainRecord(data.meta) ? { ...data.meta } : {})
        const resultMeta: Record<string, unknown> = { ...rawColdMeta }
        if (matched) {
          const prevState = isPlainRecord(matched.part.state) ? matched.part.state : {}
          const prevTime = isPlainRecord(prevState.time) ? prevState.time : { start: time }
          populatePatchDiffMetadata(resultMeta, {
            toolName: typeof matched.part.tool === 'string' ? matched.part.tool : (typeof data.name === 'string' ? data.name : 'tool'),
            resultMeta: data.meta ?? data.metadata,
            resultView: data.resultView,
            input: matched.part.input ?? prevState.input,
            outputText,
          })
          matched.part.state = {
            ...prevState,
            status: isError ? 'error' : 'completed',
            output: outputText,
            metadata: resultMeta,
            ...(isError ? { error: outputText || '工具执行失败' } : {}),
            time: { ...prevTime, end: time },
          }
          matched.part.output = outputText
          matched.part.metadata = resultMeta
        } else if (callId) {
          const snap = resolveModeSnapshot(undefined, replayPermissionPreset, replayPlanMode)
          if (!lastAssistantMsg) {
            const msgId = mintMessageId()
            const shellMsg: Record<string, unknown> = {
              id: msgId,
              type: 'assistant',
              agent: snap.effectiveMode,
              model: ledger.model,
              content: [],
              finish: 'tool-calls',
              cost: 0,
              tokens: ZERO_TOKENS,
              metadata: { modeSnapshot: snap },
              time: { created: time, firstToken: time, streamed: time, completed: time },
            }
            upsertLedgerMessage(ledger, shellMsg, seq)
            lastAssistantMsg = shellMsg
          }
          const orphanToolPart: Record<string, unknown> = {
            type: 'tool',
            id: callId,
            callID: callId,
            tool: typeof data.name === 'string' ? data.name : 'tool',
            state: {
              status: isError ? 'error' : 'completed',
              input: {},
              output: outputText,
              metadata: resultMeta,
              ...(isError ? { error: outputText || '工具执行失败' } : {}),
              time: { start: time, end: time },
            },
            input: {},
            output: outputText,
            metadata: resultMeta,
          }
          if (Array.isArray(lastAssistantMsg.content)) {
            ;(lastAssistantMsg.content as Array<Record<string, unknown>>).push(orphanToolPart)
          }
        }
      } else if (type === 'compaction/summary' || type === 'compaction/checkpoint') {
        const summary = typeof data.summary === 'string' ? data.summary : '会话上下文已压缩'
        const msgId = mintMessageId()
        upsertLedgerMessage(
          ledger,
          {
            id: msgId,
            type: 'compaction',
            status: 'completed',
            reason: 'manual',
            model: ledger.model,
            summary,
            cost: 0,
            tokens: ZERO_TOKENS,
            time: { created: time },
          },
          seq,
        )
        lastAssistantMsg = undefined
      }
    }

    // Safely close any interrupted reasoning blocks that were hydrated without a completed timestamp
    for (const msg of ledger.messages) {
      if (msg.type === 'assistant' && Array.isArray(msg.content)) {
        for (const part of msg.content as Array<Record<string, unknown>>) {
          if (part?.type === 'reasoning') {
            const t = isPlainRecord(part.time) ? part.time : {}
            if (typeof t.completed !== 'number') {
              part.time = { created: typeof t.created === 'number' ? t.created : Date.now(), completed: Date.now() }
            }
          }
        }
      }
    }
  }

  const collectSessionListPage = async (url: URL): Promise<{ items: Array<Record<string, unknown>>; nextCursor: string | null }> => {
    const search = (url.searchParams.get('search') ?? '').trim()
    const parentFilter = url.searchParams.get('parentID')
    const rootsParam = url.searchParams.get('roots')
    const archivedParam = url.searchParams.get('archived')

    await queueBridgeSync(false)

    let summaries: readonly SessionSummaryItem[]
    if (search.length > 0 && typeof shared.bridge.searchSessions === 'function') {
      summaries = await shared.bridge.searchSessions(search).catch(() => shared.bridge.state.recentSessions)
    } else if (shared.bridge.state.recentSessions.length > 0) {
      summaries = shared.bridge.state.recentSessions
    } else {
      summaries = await shared.bridge.refreshSessions().catch(() => [])
    }

    for (const s of summaries) {
      const wireId = resolveWireSessionId(s.sessionId)
      const parentWireId = s.parentSessionId ? resolveWireSessionId(s.parentSessionId) : undefined
      const ledger = ensureLedger(wireId, s.sessionId, {
        title: s.title,
        parentID: parentWireId,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt ?? s.createdAt,
        ...(s.archived ? { archivedAt: s.updatedAt ?? s.createdAt } : {}),
      })
      if (s.title) ledger.title = s.title
      if (s.updatedAt && s.updatedAt > ledger.updatedAt) ledger.updatedAt = s.updatedAt
      if (s.archived && ledger.archivedAt === undefined) {
        ledger.archivedAt = s.updatedAt ?? Date.now()
      } else if (s.archived === false) {
        ledger.archivedAt = undefined
      }
    }

    // Ensure current active bridge session is always registered
    if (shared.bridge.state.sessionId) {
      const activeWire = resolveWireSessionId(shared.bridge.state.sessionId)
      ensureLedger(activeWire, shared.bridge.state.sessionId, {
        title: shared.bridge.state.sessionTitle,
      })
    }

    const lowerSearch = search.toLowerCase()
    const matchingLedgers = [...ledgersByWireId.values()].filter((ledger) => {
      if (ledger.deleted) return false
      if (archivedParam === 'true' && ledger.archivedAt === undefined) return false
      if (archivedParam === 'false' && ledger.archivedAt !== undefined) return false
      if (rootsParam === 'true' || parentFilter === 'null') {
        if (ledger.parentID !== undefined) return false
      } else if (parentFilter !== null && parentFilter.length > 0) {
        if (ledger.parentID !== parentFilter) return false
      }
      if (lowerSearch.length > 0) {
        const titleHit = (ledger.title ?? '').toLowerCase().includes(lowerSearch)
        const summaryHit = summaries.some(s => s.sessionId === ledger.dshId)
        const msgHit = ledger.messages.some(
          m => (typeof m.text === 'string' && m.text.toLowerCase().includes(lowerSearch))
            || (typeof m.summary === 'string' && m.summary.toLowerCase().includes(lowerSearch))
            || (Array.isArray(m.content) && m.content.some(
              (p: Record<string, unknown>) => typeof p?.text === 'string' && p.text.toLowerCase().includes(lowerSearch),
            )),
        )
        if (!titleHit && !summaryHit && !msgHit) return false
      }
      return true
    })

    const order = url.searchParams.get('order') === 'asc' ? 'asc' : 'desc'
    matchingLedgers.sort((a, b) => {
      const diff = order === 'asc' ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt
      return diff !== 0 ? diff : a.wireId.localeCompare(b.wireId)
    })

    const rawLimit = Number(url.searchParams.get('limit'))
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : undefined
    const rawCursor = (url.searchParams.get('cursor') ?? '').trim()
    let offset = 0
    if (rawCursor.length > 0) {
      const numericOffset = Number(rawCursor)
      if (Number.isInteger(numericOffset) && numericOffset >= 0) {
        offset = numericOffset
      } else {
        const idx = matchingLedgers.findIndex(l => l.wireId === rawCursor)
        if (idx !== -1) offset = idx + 1
      }
    }

    if (limit === undefined) {
      return {
        items: matchingLedgers.slice(offset).map(toSessionInfoWire),
        nextCursor: null,
      }
    }
    const page = matchingLedgers.slice(offset, offset + limit)
    const nextOffset = offset + page.length
    const nextCursor = nextOffset < matchingLedgers.length ? String(nextOffset) : null
    return {
      items: page.map(toSessionInfoWire),
      nextCursor,
    }
  }

  const collectSessionListItems = async (url: URL): Promise<Array<Record<string, unknown>>> =>
    (await collectSessionListPage(url)).items

  const decodeFileUriToPath = (rawUri: string): string | undefined => {
    const trimmed = rawUri.trim()
    if (!trimmed) return undefined
    if (trimmed.startsWith('file://')) {
      try {
        return decodeURIComponent(new URL(trimmed).pathname)
      } catch {
        return undefined
      }
    }
    return trimmed
  }

  const formatMentionToken = (targetPath: string): string =>
    /\s/u.test(targetPath) ? `@"${targetPath.replace(/"/gu, '')}"` : `@${targetPath}`

  const mimeToAttachmentExt = (mimeStr: string): string => {
    const lower = mimeStr.trim().toLowerCase()
    if (lower === 'image/jpeg' || lower === 'image/jpg') return 'jpg'
    if (lower === 'image/png') return 'png'
    if (lower === 'image/webp') return 'webp'
    if (lower === 'image/gif') return 'gif'
    return lower.split('/')[1]?.replace(/[^a-zA-Z0-9]/gu, '') || 'bin'
  }

  const sanitizeAttachmentFileName = (rawName: string | undefined, mimeStr: string): string => {
    const ext = mimeToAttachmentExt(mimeStr)
    const base = (rawName || `attachment.${ext}`).replace(/[^a-zA-Z0-9._-]/gu, '_')
    if (mimeStr.startsWith('image/') && !/\.(?:png|jpe?g|webp|gif)$/iu.test(base)) {
      return `${base}.${ext}`
    }
    return base
  }

  const stageInlineAttachmentBytes = async (
    bytes: Uint8Array,
    mimeStr: string,
    rawName: string | undefined,
    activeCwd: string,
  ): Promise<string | undefined> => {
    const baseTmp = process.env.TMPDIR || process.env.TMP || os.tmpdir() || path.join(activeCwd, '.dsh-tmp')
    const attachDir = path.resolve(baseTmp, 'dsh-inline-attachments')
    const safeFileName = sanitizeAttachmentFileName(rawName, mimeStr)
    const tempHashPrefix = createHash('sha256').update(bytes).digest('hex').slice(0, 12)
    const stagedPath = path.join(attachDir, `${tempHashPrefix}-${safeFileName}`)
    try {
      await mkdir(attachDir, { recursive: true })
      await writeFile(stagedPath, bytes)
      stagedInlineFiles.add(stagedPath)
      return stagedPath
    } catch {
      return undefined
    }
  }

  const admitBase64PromptFiles = async (
    rawFiles: unknown,
  ): Promise<{
    readonly wireFiles: Array<Record<string, unknown>>
    readonly mentionTokens: string[]
  }> => {
    if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
      return { wireFiles: [], mentionTokens: [] }
    }
    const wireFiles: Array<Record<string, unknown>> = []
    const mentionTokens: string[] = []
    const imageMentionTokens: string[] = []
    const activeCwd = shared.location().directory || shared.bridge.state.cwd || shared.cwd

    for (const f of rawFiles) {
      if (!isPlainRecord(f)) continue
      const rawMime = typeof f.mime === 'string' ? f.mime.trim() : ''
      const name = typeof f.name === 'string' && f.name.trim().length > 0
        ? f.name.trim()
        : (typeof f.filename === 'string' && f.filename.trim().length > 0 ? f.filename.trim() : undefined)
      const description = typeof f.description === 'string' ? f.description : undefined
      const mention = isPlainRecord(f.mention) ? f.mention : undefined
      const source = isPlainRecord(f.source) ? f.source : { type: 'inline' }

      let cleanSourcePath: string | undefined
      if (source.type === 'uri' && typeof source.uri === 'string') {
        cleanSourcePath = decodeFileUriToPath(source.uri)
      } else if (typeof f.uri === 'string' && f.uri.startsWith('file:')) {
        cleanSourcePath = decodeFileUriToPath(f.uri)
      } else if (typeof f.path === 'string' && f.path.trim().length > 0) {
        cleanSourcePath = f.path.trim()
      } else if (name && !path.isAbsolute(name)) {
        const candidateInCwd = path.resolve(activeCwd, name)
        try {
          if (existsSync(candidateInCwd) && statSync(candidateInCwd).isFile()) {
            cleanSourcePath = candidateInCwd
          }
        } catch {
          // Ignore unreadable candidate path
        }
      }

      if (typeof f.uri === 'string' && (f.uri.startsWith('media:') || /^http:\/\/dsh\.local\/api\/(?:experimental|dsh)\/media\//iu.test(f.uri))) {
        const existing = shared.media.get(f.uri)
        if (!existing && typeof f.data === 'string' && f.data.length > 0) {
          // Fall through to inline `f.data` decoding below when `media:` entry is not yet cached.
        } else if (!existing) {
          continue
        } else {
          const effectiveName = name ?? existing.name
          const resolvedMime = (rawMime && rawMime !== 'application/octet-stream' ? rawMime : '')
            || (existing.mime && existing.mime !== 'application/octet-stream' ? existing.mime : '')
            || (effectiveName ? inferMimeFromPath(effectiveName, '') : '')
            || (cleanSourcePath ? inferMimeFromPath(cleanSourcePath, '') : '')
            || existing.mime
            || 'application/octet-stream'
          const b64 = Buffer.from(existing.bytes).toString('base64')
          let effectivePath = cleanSourcePath ?? existing.path
          if ((!effectivePath || !existsSync(effectivePath)) && existing.bytes.byteLength > 0) {
            const stagedPath = await stageInlineAttachmentBytes(
              existing.bytes,
              resolvedMime,
              effectiveName,
              activeCwd,
            )
            if (stagedPath) {
              effectivePath = stagedPath
            }
          }
          const fallbackHash = f.uri.startsWith('media:')
            ? f.uri.slice('media:'.length)
            : decodeURIComponent(f.uri.split('/media/')[1]?.split(/[?#]/u)[0] ?? '')
          const canonicalHash = existing.bytes.byteLength > 0
            ? shared.media.registerBuffer(existing.bytes, resolvedMime, effectivePath, effectiveName)
            : ((existing as { readonly hash?: string }).hash ?? fallbackHash)
          wireFiles.push({
            ...(b64 ? { data: b64 } : {}),
            uri: `media:${canonicalHash}`,
            mime: resolvedMime,
            ...(effectiveName ? { name: effectiveName } : {}),
            ...(description !== undefined ? { description } : {}),
            ...(mention !== undefined ? { mention } : {}),
            source: effectivePath ? { type: 'uri', uri: pathToFileURL(path.resolve(effectivePath)).href } : source,
          })
          if (effectivePath) {
            const rel = path.isAbsolute(effectivePath)
              ? path.relative(activeCwd, effectivePath).split(path.sep).join('/')
              : effectivePath
            const displayTarget = rel && !rel.startsWith('..') ? rel : effectivePath
            const tok = formatMentionToken(displayTarget)
            mentionTokens.push(tok)
            if (resolvedMime.startsWith('image/')) imageMentionTokens.push(tok)
          }
          continue
        }
      }

      let bytes: Uint8Array | undefined
      let base64Data: string | undefined
      let dataUriMime: string | undefined

      if (typeof f.uri === 'string' && f.uri.startsWith('data:')) {
        const commaIdx = f.uri.indexOf(',')
        if (commaIdx >= 0) {
          const header = f.uri.slice(5, commaIdx)
          const headerParts = header.split(';')
          dataUriMime = headerParts[0]?.trim() || undefined
          const isBase64 = headerParts.slice(1).some(p => p.trim().toLowerCase() === 'base64')
          const rawPayload = f.uri.slice(commaIdx + 1)
          if (rawPayload.length > 0) {
            bytes = isBase64
              ? new Uint8Array(Buffer.from(rawPayload, 'base64'))
              : new Uint8Array(Buffer.from(decodeURIComponent(rawPayload), 'utf8'))
            base64Data = isBase64 ? rawPayload : Buffer.from(bytes).toString('base64')
          }
        }
      }

      if (bytes === undefined && typeof f.data === 'string' && f.data.length > 0) {
        base64Data = f.data
        bytes = new Uint8Array(Buffer.from(f.data, 'base64'))
      }

      if (bytes === undefined && cleanSourcePath) {
        const buf = await readFile(cleanSourcePath).catch(() => undefined)
        if (buf) {
          bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
          base64Data = Buffer.from(bytes).toString('base64')
        }
      }

      if (bytes && bytes.byteLength > 0) {
        const mime = (rawMime && rawMime !== 'application/octet-stream' ? rawMime : '')
          || (dataUriMime && dataUriMime !== 'application/octet-stream' ? dataUriMime : '')
          || (name ? inferMimeFromPath(name, '') : '')
          || (cleanSourcePath ? inferMimeFromPath(cleanSourcePath, '') : '')
          || rawMime
          || 'application/octet-stream'
        const b64 = base64Data ?? Buffer.from(bytes).toString('base64')

        let hostFilePath = cleanSourcePath
        if (!hostFilePath || !existsSync(hostFilePath)) {
          const stagedPath = await stageInlineAttachmentBytes(bytes, mime, name, activeCwd)
          if (stagedPath) {
            hostFilePath = stagedPath
          }
        }

        const hash = shared.media.registerBuffer(bytes, mime, hostFilePath, name)
        wireFiles.push({
          data: b64,
          uri: `media:${hash}`,
          mime,
          ...(name ? { name } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(mention !== undefined ? { mention } : {}),
          source: hostFilePath
            ? { type: 'uri', uri: pathToFileURL(path.resolve(hostFilePath)).href }
            : source,
        })

        if (hostFilePath) {
          const rel = path.isAbsolute(hostFilePath)
            ? path.relative(activeCwd, hostFilePath).split(path.sep).join('/')
            : hostFilePath
          const displayTarget = rel && !rel.startsWith('..') ? rel : hostFilePath
          const tok = formatMentionToken(displayTarget)
          mentionTokens.push(tok)
          if (mime.startsWith('image/')) {
            imageMentionTokens.push(tok)
          }
        } else if (name) {
          mentionTokens.push(formatMentionToken(name))
        }
      }
    }

    if (imageMentionTokens.length > 0) {
      await shared.bridge.admitImageMentions?.(imageMentionTokens.join(' ')).catch(() => [])
    }

    return { wireFiles, mentionTokens }
  }

  const buildContextUsagePayload = (ledger: SessionLedger): Record<string, unknown> => {
    const meter = shared.bridge.state.contextMeter
    const limit = meter?.contextWindow ?? 128_000
    const ledgerSingleStepSum =
      ledger.tokens.input
      + ledger.tokens.output
      + ledger.tokens.reasoning
      + ledger.tokens.cache.read
      + ledger.tokens.cache.write
    const measured = ledgerSingleStepSum > 0
      ? ledgerSingleStepSum
      : (meter && meter.pressureSource !== 'usage' ? meter.totalTokens : 0)
    const sysTok = Math.max(0, Math.trunc(meter?.breakdown?.systemTokens ?? 0))
    const toolsTok = Math.max(0, Math.trunc(meter?.breakdown?.toolsTokens ?? 0))
    const msgTok = Math.max(0, Math.trunc(meter?.breakdown?.messageTokens ?? Math.max(0, measured - sysTok - toolsTok)))

    return {
      sessionID: ledger.wireId,
      throughSeq: ledger.messages.length,
      compacted: ledger.messages.some(m => m.type === 'compaction'),
      compactionCount: ledger.messages.filter(m => m.type === 'compaction').length,
      estimatedTotal: Math.max(0, Math.trunc(measured)),
      window: {
        measured: Math.max(0, Math.trunc(measured)),
        limit: Math.max(1, Math.trunc(limit)),
        lastOutput: ledger.tokens.output,
        lastReasoning: ledger.tokens.reasoning,
        model: ledger.model,
      },
      cache: {
        last: {
          input: ledger.tokens.input,
          cacheRead: ledger.tokens.cache.read,
          cacheWrite: ledger.tokens.cache.write,
        },
        session: {
          input: Math.max(0, Math.trunc(meter?.usage?.uncachedInputTokens ?? ledger.tokens.input)),
          cacheRead: Math.max(0, Math.trunc(meter?.usage?.cacheReadTokens ?? ledger.tokens.cache.read)),
          cacheWrite: Math.max(0, Math.trunc(meter?.usage?.cacheWriteTokens ?? ledger.tokens.cache.write)),
        },
        misses: (() => {
          let misses = 0
          let prevCacheRead: number | undefined
          let prevModelKey: string | undefined
          for (const msg of ledger.messages) {
            if (msg.type !== 'assistant') continue
            const toks = isPlainRecord(msg.tokens) ? msg.tokens : undefined
            if (!toks) continue
            const inp = typeof toks.input === 'number' && Number.isFinite(toks.input) ? toks.input : 0
            const cache = isPlainRecord(toks.cache) ? toks.cache : undefined
            const read = typeof cache?.read === 'number' && Number.isFinite(cache.read) ? cache.read : 0
            const modelRec = isPlainRecord(msg.model) ? msg.model : undefined
            const modelKey = `${String(modelRec?.providerID ?? '')}:${String(modelRec?.id ?? '')}`
            if (inp > 0 && read === 0) {
              misses += 1
            } else if (prevCacheRead !== undefined && prevModelKey === modelKey && read < prevCacheRead) {
              misses += 1
            }
            if (inp > 0 || read > 0) {
              prevCacheRead = read
              prevModelKey = modelKey
            }
          }
          return misses
        })(),
      },
      media: { count: 0, bytes: 0 },
      prompt: {
        source: meter?.pressureSource === 'measured' ? 'live' : 'estimated',
        system: sysTok > 0 ? [{ label: '系统提示词', source: 'dsh', chars: sysTok * 4, tokens: sysTok }] : [],
        tools: toolsTok > 0 ? [{ label: '已注册工具', source: 'dsh', chars: toolsTok * 4, tokens: toolsTok }] : [],
      },
      buckets: [
        ...(sysTok > 0 ? [{ id: 'baseline', tokens: sysTok, count: 1, items: [] }] : []),
        ...(toolsTok > 0 ? [{ id: 'mcp', tokens: toolsTok, count: 1, items: [] }] : []),
        ...(msgTok > 0 ? [{ id: 'chat', tokens: msgTok, count: ledger.messages.length, items: [] }] : []),
      ],
      steps: [],
    }
  }

  const handler: RouteHandler = async (url: URL, request: Request): Promise<Response | undefined> => {
    const method = request.method.toUpperCase()
    const { pathname } = url

    // 1. Experimental session endpoints (`/api/experimental/session/...`)
    if (method === 'GET' && pathname === '/api/experimental/session/stats') {
      await queueBridgeSync(false)
      const summaries = shared.bridge.state.recentSessions.length > 0
        ? shared.bridge.state.recentSessions
        : await shared.bridge.refreshSessions().catch(() => [])
      for (const s of summaries) {
        const wireId = resolveWireSessionId(s.sessionId)
        const parentWireId = s.parentSessionId ? resolveWireSessionId(s.parentSessionId) : undefined
        ensureLedger(wireId, s.sessionId, {
          title: s.title,
          parentID: parentWireId,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt ?? s.createdAt,
          ...(s.archived ? { archivedAt: s.updatedAt ?? s.createdAt } : {}),
        })
      }
      if (shared.bridge.state.sessionId) {
        const activeWire = resolveWireSessionId(shared.bridge.state.sessionId)
        ensureLedger(activeWire, shared.bridge.state.sessionId, {
          title: shared.bridge.state.sessionTitle,
        })
      }

      const rawTo = Number(url.searchParams.get('to'))
      const to = Number.isFinite(rawTo) && rawTo > 0 ? Math.trunc(rawTo) : Date.now()
      const rawFrom = Number(url.searchParams.get('from'))
      const from = Number.isFinite(rawFrom) && rawFrom > 0 ? Math.trunc(rawFrom) : Math.max(0, to - 30 * 86_400_000)
      const projectFilter = url.searchParams.get('project')?.trim() || undefined
      const requestedTz = url.searchParams.get('timezone')?.trim() || 'UTC'
      const toolsModeRaw = url.searchParams.get('tools')?.trim()
      const toolsMode: 'none' | 'summary' | 'detail' =
        toolsModeRaw === 'none' || toolsModeRaw === 'detail' || toolsModeRaw === 'summary'
          ? toolsModeRaw
          : 'summary'

      let dateFormatter: Intl.DateTimeFormat
      try {
        dateFormatter = new Intl.DateTimeFormat('en-CA', {
          timeZone: requestedTz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        })
      } catch {
        dateFormatter = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'UTC',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        })
      }
      const formatDayKey = (epochMs: number): string => {
        const safeMs = Number.isFinite(epochMs) && epochMs > 0 ? epochMs : to
        return dateFormatter.format(new Date(safeMs))
      }

      const loc = shared.location()
      let rootSessions = 0
      const subagentIds = new Set<string>()
      for (const sub of shared.bridge.state.fleet?.subagents ?? []) {
        if (sub.sessionId) subagentIds.add(resolveWireSessionId(sub.sessionId))
      }

      let prompts = 0
      let steps = 0
      let totalInput = 0
      let totalOutput = 0
      let totalReasoning = 0
      let totalCacheRead = 0
      let totalCacheWrite = 0
      let totalCost = 0

      let toolCalls = 0
      let toolSucceeded = 0
      let toolFailed = 0
      let toolUnfinished = 0
      const toolMap = new Map<string, {
        calls: number
        succeeded: number
        failed: number
        unfinished: number
        durations: number[]
      }>()
      const activityStepsByDate = new Map<string, number>()
      const activeDateSet = new Set<string>()
      const modelUsageMap = new Map<string, {
        model: ModelRefWire
        steps: number
        input: number
        output: number
        reasoning: number
        cacheRead: number
        cacheWrite: number
        cost: number
      }>()

      const allLedgers = [...ledgersByWireId.values()].filter(l => !l.deleted)
      for (const ledger of allLedgers) {
        const ledgerProj = ledger.projectID || (ledger.directory ? buildLedgerProjectId(ledger.directory) : loc.project.id)
        if (projectFilter && ledgerProj !== projectFilter) continue
        if (ledger.updatedAt < from && ledger.createdAt < from) continue
        if (ledger.createdAt > to) continue

        if (ledger.dshId !== shared.bridge.state.sessionId && ledger.messages.length === 0) {
          await hydrateInactiveDshSessionMessages(ledger)
        }

        if (ledger.parentID) {
          subagentIds.add(ledger.wireId)
        } else {
          rootSessions += 1
        }

        let ledgerStepTokensSum = 0
        let ledgerAssistantSteps = 0

        for (const msg of ledger.messages) {
          const msgTimeObj = isPlainRecord(msg.time) ? msg.time : {}
          const created = typeof msgTimeObj.created === 'number' && Number.isFinite(msgTimeObj.created)
            ? msgTimeObj.created
            : ledger.updatedAt
          if (created < from || created > to) continue

          if (msg.type === 'user') {
            prompts += 1
            activeDateSet.add(formatDayKey(created))
          } else if (msg.type === 'assistant') {
            steps += 1
            ledgerAssistantSteps += 1
            const dayKey = formatDayKey(created)
            activeDateSet.add(dayKey)
            activityStepsByDate.set(dayKey, (activityStepsByDate.get(dayKey) ?? 0) + 1)

            const tok = isPlainRecord(msg.tokens) ? msg.tokens : undefined
            const tokCache = tok && isPlainRecord(tok.cache) ? tok.cache : undefined
            const inTok = Math.max(0, Math.trunc(Number(tok?.input ?? 0) || 0))
            const outTok = Math.max(0, Math.trunc(Number(tok?.output ?? 0) || 0))
            const reasTok = Math.max(0, Math.trunc(Number(tok?.reasoning ?? 0) || 0))
            const cRead = Math.max(0, Math.trunc(Number(tokCache?.read ?? 0) || 0))
            const cWrite = Math.max(0, Math.trunc(Number(tokCache?.write ?? 0) || 0))
            const msgCost = typeof msg.cost === 'number' && Number.isFinite(msg.cost) ? msg.cost : 0

            totalInput += inTok
            totalOutput += outTok
            totalReasoning += reasTok
            totalCacheRead += cRead
            totalCacheWrite += cWrite
            totalCost += msgCost
            ledgerStepTokensSum += inTok + outTok + reasTok + cRead + cWrite

            const msgModelRaw = isPlainRecord(msg.model) ? msg.model : undefined
            const msgModel: ModelRefWire = msgModelRaw
              && typeof msgModelRaw.providerID === 'string'
              && typeof msgModelRaw.id === 'string'
              ? {
                providerID: msgModelRaw.providerID,
                id: msgModelRaw.id,
                ...(typeof msgModelRaw.variant === 'string' ? { variant: msgModelRaw.variant } : {}),
              }
              : ledger.model
            const modelKey = `${msgModel.providerID}/${msgModel.id}`
            const existingModelUsage = modelUsageMap.get(modelKey) ?? {
              model: { providerID: msgModel.providerID, id: msgModel.id },
              steps: 0,
              input: 0,
              output: 0,
              reasoning: 0,
              cacheRead: 0,
              cacheWrite: 0,
              cost: 0,
            }
            existingModelUsage.steps += 1
            existingModelUsage.input += inTok
            existingModelUsage.output += outTok
            existingModelUsage.reasoning += reasTok
            existingModelUsage.cacheRead += cRead
            existingModelUsage.cacheWrite += cWrite
            existingModelUsage.cost += msgCost
            modelUsageMap.set(modelKey, existingModelUsage)

            if (Array.isArray(msg.content)) {
              for (const part of msg.content) {
                if (!isPlainRecord(part) || part.type !== 'tool') continue
                const toolName = typeof part.name === 'string' && part.name.length > 0 ? part.name : 'tool'
                const state = isPlainRecord(part.state) ? part.state : {}
                const status = typeof state.status === 'string' ? state.status : ''
                toolCalls += 1
                const entry = toolMap.get(toolName) ?? {
                  calls: 0,
                  succeeded: 0,
                  failed: 0,
                  unfinished: 0,
                  durations: [],
                }
                entry.calls += 1
                if (status === 'completed') {
                  toolSucceeded += 1
                  entry.succeeded += 1
                } else if (status === 'error') {
                  toolFailed += 1
                  entry.failed += 1
                } else {
                  toolUnfinished += 1
                  entry.unfinished += 1
                }
                const pTime = isPlainRecord(part.time) ? part.time : {}
                const startedMs = typeof pTime.ran === 'number'
                  ? pTime.ran
                  : (typeof pTime.created === 'number' ? pTime.created : undefined)
                const completedMs = typeof pTime.completed === 'number' ? pTime.completed : undefined
                if (startedMs !== undefined && completedMs !== undefined && completedMs >= startedMs) {
                  entry.durations.push(completedMs - startedMs)
                }
                toolMap.set(toolName, entry)
              }
            }
          }
        }

        const ledgerTokSum =
          ledger.tokens.input
          + ledger.tokens.output
          + ledger.tokens.reasoning
          + ledger.tokens.cache.read
          + ledger.tokens.cache.write
        if (ledgerStepTokensSum === 0 && ledgerTokSum > 0) {
          totalInput += ledger.tokens.input
          totalOutput += ledger.tokens.output
          totalReasoning += ledger.tokens.reasoning
          totalCacheRead += ledger.tokens.cache.read
          totalCacheWrite += ledger.tokens.cache.write
          const modelKey = `${ledger.model.providerID}/${ledger.model.id}`
          const existingModelUsage = modelUsageMap.get(modelKey) ?? {
            model: { providerID: ledger.model.providerID, id: ledger.model.id },
            steps: Math.max(1, ledgerAssistantSteps),
            input: 0,
            output: 0,
            reasoning: 0,
            cacheRead: 0,
            cacheWrite: 0,
            cost: 0,
          }
          existingModelUsage.input += ledger.tokens.input
          existingModelUsage.output += ledger.tokens.output
          existingModelUsage.reasoning += ledger.tokens.reasoning
          existingModelUsage.cacheRead += ledger.tokens.cache.read
          existingModelUsage.cacheWrite += ledger.tokens.cache.write
          modelUsageMap.set(modelKey, existingModelUsage)
        }
      }

      const sortedDates = [...activeDateSet].sort()
      let longestStreak = 0
      let currentRun = 0
      let prevDayEpoch: number | null = null
      for (const dateStr of sortedDates) {
        const parsedMs = Date.parse(`${dateStr}T00:00:00Z`)
        if (!Number.isFinite(parsedMs)) continue
        const dayIndex = Math.round(parsedMs / 86_400_000)
        if (prevDayEpoch !== null && dayIndex === prevDayEpoch + 1) {
          currentRun += 1
        } else {
          currentRun = 1
        }
        if (currentRun > longestStreak) longestStreak = currentRun
        prevDayEpoch = dayIndex
      }

      const activity = [...activityStepsByDate.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, daySteps]) => ({ date, steps: daySteps }))

      const toolTotals = {
        calls: toolCalls,
        succeeded: toolSucceeded,
        failed: toolFailed,
        unfinished: toolUnfinished,
      }
      const toolsPayload = toolsMode === 'none'
        ? { mode: 'none' as const }
        : toolsMode === 'summary'
          ? { mode: 'summary' as const, totals: toolTotals }
          : {
            mode: 'detail' as const,
            totals: toolTotals,
            usage: [...toolMap.entries()]
              .sort((a, b) => b[1].calls - a[1].calls || a[0].localeCompare(b[0]))
              .map(([name, item]) => {
                const sortedDur = [...item.durations].sort((x, y) => x - y)
                const p50 = sortedDur.length > 0
                  ? sortedDur[Math.floor((sortedDur.length - 1) * 0.5)]
                  : undefined
                return {
                  name,
                  calls: item.calls,
                  succeeded: item.succeeded,
                  failed: item.failed,
                  unfinished: item.unfinished,
                  ...(p50 !== undefined ? { durationP50: Math.round(p50) } : {}),
                }
              }),
          }

      const modelsPayload = [...modelUsageMap.values()]
        .sort((a, b) => b.steps - a.steps)
        .map(entry => ({
          model: entry.model,
          steps: entry.steps,
          tokens: {
            input: entry.input,
            output: entry.output,
            reasoning: entry.reasoning,
            cache: {
              read: entry.cacheRead,
              write: entry.cacheWrite,
            },
          },
          cost: entry.cost,
        }))

      return jsonResponse({
        data: {
          range: { from, to },
          sessions: rootSessions,
          subagents: subagentIds.size,
          prompts,
          steps,
          tokens: {
            input: totalInput,
            output: totalOutput,
            reasoning: totalReasoning,
            cache: {
              read: totalCacheRead,
              write: totalCacheWrite,
            },
          },
          cost: totalCost,
          tools: toolsPayload,
          activeDays: activeDateSet.size,
          streak: longestStreak,
          activity,
          models: modelsPayload,
        },
      })
    }

    if (method === 'POST' && pathname === '/api/experimental/session/import') {
      const body = await readJsonBody(request)
      const info = isPlainRecord(body.info) ? body.info : {}
      const rawId = typeof info.id === 'string' && info.id.startsWith('ses')
        ? info.id
        : resolveWireSessionId(`imported-${Date.now()}`)
      const ledger = ensureLedger(rawId, resolveDshSessionId(rawId), {
        title: typeof info.title === 'string' ? info.title : '已导入会话',
      })
      if (Array.isArray(body.messages)) {
        for (const msg of body.messages) {
          if (isPlainRecord(msg) && typeof msg.id === 'string') {
            upsertLedgerMessage(ledger, msg)
          }
        }
      }
      return jsonResponse({ data: toSessionInfoWire(ledger) })
    }

    const expExportMatch = method === 'GET'
      ? /^\/api\/experimental\/session\/([^/]+)\/export$/u.exec(pathname)
      : null
    if (expExportMatch) {
      const wireId = decodeURIComponent(expExportMatch[1] ?? '')
      await queueBridgeSync(false)
      const ledger = ensureLedger(wireId)
      if (ledger.deleted) {
        return jsonResponse(
          { _tag: 'SessionNotFoundError', sessionID: wireId, message: `未找到会话：${wireId}` },
          { status: 404 },
        )
      }
      if (ledger.dshId !== shared.bridge.state.sessionId) {
        await hydrateInactiveDshSessionMessages(ledger)
      }
      const sanitize = url.searchParams.get('sanitize') !== 'false'
      const scrubExportValue = (val: unknown): unknown => {
        if (typeof val === 'string') {
          if (!sanitize) return val
          return val
            .replace(/sk-[A-Za-z0-9_-]{16,}/gu, '[REDACTED_API_KEY]')
            .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gu, 'Bearer [REDACTED_TOKEN]')
        }
        if (Array.isArray(val)) {
          return val.map(item => scrubExportValue(item))
        }
        if (isPlainRecord(val)) {
          const out: Record<string, unknown> = {}
          for (const [k, v] of Object.entries(val)) {
            out[k] = scrubExportValue(v)
          }
          return out
        }
        return val
      }
      const exportedMessages = ledger.messages.map(m => scrubExportValue(m) as Record<string, unknown>)
      return jsonResponse({
        data: {
          info: toSessionInfoWire(ledger),
          messages: exportedMessages,
        },
      })
    }

    const expCtxUsageMatch = method === 'GET'
      ? /^\/api\/experimental\/session\/([^/]+)\/context\/usage$/u.exec(pathname)
      : null
    if (expCtxUsageMatch) {
      const wireId = decodeURIComponent(expCtxUsageMatch[1] ?? '')
      await queueBridgeSync(false)
      const ledger = ensureLedger(wireId)
      if (ledger.dshId !== shared.bridge.state.sessionId) {
        await hydrateInactiveDshSessionMessages(ledger)
      }
      return jsonResponse({ data: buildContextUsagePayload(ledger) })
    }

    const expCtxRawMatch = method === 'GET'
      ? /^\/api\/experimental\/session\/([^/]+)\/context\/raw$/u.exec(pathname)
      : null
    if (expCtxRawMatch) {
      const wireId = decodeURIComponent(expCtxRawMatch[1] ?? '')
      await queueBridgeSync(false)
      const ledger = ensureLedger(wireId)
      if (ledger.dshId !== shared.bridge.state.sessionId) {
        await hydrateInactiveDshSessionMessages(ledger)
      }
      const includeText = url.searchParams.get('includePrompt') !== 'false'
      let offsetTokens = 0
      const parts = ledger.messages.flatMap((msg, idx) => {
        if (msg.type !== 'user' && msg.type !== 'assistant') return []
        const text = msg.type === 'user'
          ? (typeof msg.text === 'string' ? msg.text : '')
          : (Array.isArray(msg.content)
            ? msg.content
              .filter((p): p is Record<string, unknown> => isPlainRecord(p) && typeof p.text === 'string')
              .map(p => String(p.text))
              .join('\n')
            : '')
        const chars = text.length
        const estTok = Math.max(1, Math.ceil(chars / 4))
        const part: Record<string, unknown> = {
          index: idx,
          slot: 'messages',
          wire: String(msg.type),
          role: msg.type === 'user' ? 'user' : 'assistant',
          category: 'chat',
          title: msg.type === 'user' ? '用户消息' : '助手回复',
          chars,
          tokens: estTok,
          offsetTokens,
          ...(typeof msg.id === 'string' ? { ref: { kind: 'message', messageID: msg.id } } : {}),
          ...(includeText ? { text } : {}),
        }
        offsetTokens += estTok
        return [part]
      })
      const meter = shared.bridge.state.contextMeter
      const measuredPrompt = (meter && meter.pressureSource !== 'usage' ? meter.totalTokens : undefined)
        ?? Math.max(ledger.tokens.input + ledger.tokens.cache.read, offsetTokens)
      return jsonResponse({
        data: {
          sessionID: ledger.wireId,
          throughSeq: ledger.messages.length,
          source: meter?.pressureSource === 'measured' ? 'live' : 'estimated',
          model: ledger.model,
          measuredPrompt: Math.max(0, Math.trunc(measuredPrompt)),
          parts,
        },
      })
    }

    const expLogMatch = method === 'GET'
      ? /^\/api\/experimental\/session\/([^/]+)\/log$/u.exec(pathname)
      : null
    if (expLogMatch) {
      const wireId = decodeURIComponent(expLogMatch[1] ?? '')
      await queueBridgeSync(false)
      const ledger = ensureLedger(wireId)
      if (ledger.deleted) {
        return jsonResponse(
          { _tag: 'SessionNotFoundError', sessionID: wireId, message: `未找到会话：${wireId}` },
          { status: 404 },
        )
      }
      const afterRaw = Number(url.searchParams.get('after'))
      const afterSeq = Number.isFinite(afterRaw) && afterRaw >= 0 ? Math.trunc(afterRaw) : 0
      const follow = url.searchParams.get('follow') === 'true'
      const encoder = new TextEncoder()
      const encodeSse = (payload: Record<string, unknown>): Uint8Array =>
        encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)

      let unsubscribeLog: (() => void) | undefined
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const ev of ledger.durableEvents) {
            const durable = isPlainRecord(ev.durable) ? ev.durable : {}
            const seq = typeof durable.seq === 'number' ? durable.seq : 0
            if (seq > afterSeq) {
              controller.enqueue(encodeSse(ev))
            }
          }
          controller.enqueue(
            encodeSse({
              type: 'log.synced',
              aggregateID: ledger.wireId,
              seq: ledger.nextLogSeq,
            }),
          )
          if (!follow || request.signal?.aborted) {
            try {
              controller.close()
            } catch {
              // Already closed
            }
            return
          }
          let closed = false
          const keepalive = setInterval(() => {
            if (closed) return
            try {
              controller.enqueue(encoder.encode(':keepalive\n\n'))
            } catch {
              cleanup()
            }
          }, 15_000)
          ;(keepalive as { unref?: () => void }).unref?.()

          const onEvent = (ev: Record<string, unknown>): void => {
            if (closed) return
            try {
              controller.enqueue(encodeSse(ev))
            } catch {
              cleanup()
            }
          }
          const cleanup = (): void => {
            if (closed) return
            closed = true
            clearInterval(keepalive)
            ledger.logSubscribers.delete(onEvent)
            try {
              controller.close()
            } catch {
              // Already closed
            }
          }
          unsubscribeLog = cleanup
          ledger.logSubscribers.add(onEvent)
          request.signal?.addEventListener('abort', cleanup, { once: true })
        },
        cancel() {
          unsubscribeLog?.()
        },
      })

      return new Response(stream, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        },
      })
    }

    const expInstrListMatch = /^\/api\/experimental\/session\/([^/]+)\/instructions\/entries(?:\/([^/]+))?$/u.exec(pathname)
    if (expInstrListMatch) {
      const wireId = decodeURIComponent(expInstrListMatch[1] ?? '')
      const entryKey = expInstrListMatch[2] ? decodeURIComponent(expInstrListMatch[2]) : undefined
      const ledger = ensureLedger(wireId)
      if (method === 'GET' && !entryKey) {
        const entries = [...ledger.instructionEntries.entries()].map(([key, value]) => ({ key, value }))
        return jsonResponse({ data: entries })
      }
      if (method === 'PUT' && entryKey) {
        const body = await readJsonBody(request)
        if ('value' in body && body.value !== undefined) {
          const serializedBytes = Buffer.byteLength(JSON.stringify(body.value), 'utf8')
          const maxBytes = 65_536
          if (serializedBytes > maxBytes) {
            return jsonResponse(
              {
                _tag: 'InstructionEntryValueTooLargeError',
                actualBytes: serializedBytes,
                maxBytes,
                message: `会话附加指令条目超过大小上限（${serializedBytes} > ${maxBytes} 字节）`,
              },
              { status: 413 },
            )
          }
          ledger.instructionEntries.set(entryKey, body.value)
        }
        return empty204()
      }
      if (method === 'DELETE' && entryKey) {
        ledger.instructionEntries.delete(entryKey)
        return empty204()
      }
    }

    const expWaitOrSkillMatch = method === 'POST'
      ? /^\/api\/experimental\/session\/([^/]+)\/(wait|skill)$/u.exec(pathname)
      : null
    if (expWaitOrSkillMatch) {
      const wireId = decodeURIComponent(expWaitOrSkillMatch[1] ?? '')
      const action = expWaitOrSkillMatch[2]
      if (action === 'skill') {
        const body = await readJsonBody(request)
        const skillId = typeof body.id === 'string' ? body.id.replace(/^\/+/u, '').trim() : ''
        if (skillId) {
          setImmediate(() => {
            void Promise.resolve(shared.bridge.submitInput(`/${skillId}`))
              .catch(() => undefined)
              .finally(() => {
                void queueBridgeSync(true)
              })
          })
        }
        return empty204()
      }

      // `action === 'wait'`: poll until target session settles (up to 5,000 ms, 25 ms interval)
      const ledger = ensureLedger(wireId)
      const targetDsh = ledger.dshId || resolveDshSessionId(wireId)
      const deadline = Date.now() + 5_000
      const isTargetRunning = (): boolean => {
        const sub = (shared.bridge.state.fleet?.subagents ?? []).find(s => s.sessionId === targetDsh)
        if (sub) {
          return sub.status === 'running' || ledger.isExecuting
        }
        if (targetDsh === shared.bridge.state.sessionId || !targetDsh) {
          const streamingInTranscript = shared.bridge.state.transcript.some(
            it => it?.kind === 'assistant' && it.streaming,
          )
          return shared.bridge.state.agentStatus === 'running' || streamingInTranscript || ledger.isExecuting
        }
        return ledger.isExecuting
      }

      while (Date.now() < deadline && !request.signal?.aborted) {
        await queueBridgeSync(true, false)
        if (!isTargetRunning()) break
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 25)
          ;(timer as { unref?: () => void }).unref?.()
        })
      }
      await queueBridgeSync(true, true)
      return empty204()
    }

    // 2. Collection & active endpoints (`/api/session`, `/api/session/active`)
    if (pathname === '/api/session' || pathname === '/session') {
      if (method === 'GET') {
        const page = await collectSessionListPage(url)
        if (pathname === '/session') return jsonResponse(page.items)
        return jsonResponse({
          data: page.items,
          cursor: { next: page.nextCursor },
        })
      }

      if (method === 'POST') {
        const body = await readJsonBody(request)
        const requestedWireId = typeof body.id === 'string' && body.id.startsWith('ses')
          ? body.id
          : undefined

        const currentDshId = shared.bridge.state.sessionId
        const canReuseFreshInitial = !initialFreshSessionClaimed
          && Boolean(currentDshId)
          && shared.bridge.state.transcript.length === 0
          && shared.bridge.state.agentStatus === 'idle'

        if (canReuseFreshInitial) {
          initialFreshSessionClaimed = true
        } else {
          await shared.bridge.createNewSession()
          initialFreshSessionClaimed = true
        }

        const targetDshId = shared.bridge.state.sessionId || `session-${Date.now()}`
        const wireId = requestedWireId ?? resolveWireSessionId(targetDshId)
        if (requestedWireId) {
          bindWireAlias(requestedWireId, targetDshId)
        }

        if (typeof body.agent === 'string' && body.agent.trim().length > 0) {
          const requestedAgent = normalizeCanonicalModeId(body.agent)
          if (requestedAgent === 'plan') {
            await shared.bridge.setCollaborationMode?.('plan')
          } else {
            await shared.bridge.setCollaborationMode?.('followup')
            await shared.bridge.setAgentPreset?.(requestedAgent)
          }
        }

        if (isPlainRecord(body.model) && typeof body.model.providerID === 'string' && typeof body.model.id === 'string') {
          const rawVariant = body.model.variant
          const hasExplicitVariant = typeof rawVariant === 'string' && rawVariant.trim().length > 0
          const variant = hasExplicitVariant ? rawVariant.trim() : null
          const curProvider = shared.bridge.state.provider || ''
          const curModel = shared.bridge.state.model || ''
          const curEffort = shared.bridge.state.reasoningEffort ?? ''
          const omittedOrEmptyVariant = rawVariant === undefined || (typeof rawVariant === 'string' && rawVariant.trim() === '')
          const modelChanged =
            body.model.providerID !== curProvider
            || body.model.id !== curModel
            || (!omittedOrEmptyVariant && (variant ?? '') !== curEffort)
          if (modelChanged) {
            await shared.bridge.selectModel(body.model.providerID, body.model.id, variant)
          }
        }

        if (typeof body.title === 'string' && body.title.trim().length > 0) {
          await shared.bridge.renameSession?.(targetDshId, body.title.trim()).catch(() => undefined)
        }

        const explicitCreationLocation = isPlainRecord(body.location) && typeof body.location.directory === 'string'
          ? path.resolve(shared.location().directory, body.location.directory.trim())
          : undefined
        const explicitCreationVariant = isPlainRecord(body.model) && typeof body.model.variant === 'string' && body.model.variant.trim().length > 0
          ? body.model.variant.trim()
          : null
        const ledger = ensureLedger(wireId, targetDshId, {
          title: typeof body.title === 'string' ? body.title : shared.bridge.state.sessionTitle,
          parentID: typeof body.parentID === 'string' ? body.parentID : undefined,
          ...(explicitCreationLocation ? {
            directory: explicitCreationLocation,
            projectID: buildLedgerProjectId(explicitCreationLocation),
          } : {}),
          agent: typeof body.agent === 'string' ? body.agent : currentBridgeAgentId(),
          model: isPlainRecord(body.model) && typeof body.model.providerID === 'string' && typeof body.model.id === 'string'
            ? {
              providerID: body.model.providerID,
              id: body.model.id,
              ...(explicitCreationVariant ? { variant: explicitCreationVariant } : {}),
            }
            : currentBridgeModelRef(),
          explicitVariant: isPlainRecord(body.model) ? explicitCreationVariant : null,
        })
        if (isPlainRecord(body.metadata)) ledger.metadata = body.metadata
        if (Array.isArray(body.permissions)) ledger.permissions = body.permissions as Array<Record<string, unknown>>

        const loc = shared.location()
        const info = toSessionInfoWire(ledger)
        emitSse('session.created', {
          sessionID: ledger.wireId,
          projectID: loc.project.id,
          location: { directory: loc.directory },
          ...(ledger.parentID ? { parentID: ledger.parentID } : {}),
          slug: ledger.wireId,
          ...(ledger.title ? { title: ledger.title } : {}),
          agent: ledger.agent,
          model: ledger.model,
          version: PACKAGE_RUNTIME_VERSION,
        })

        if (pathname === '/session') return jsonResponse(info)
        return jsonResponse({ data: info })
      }
    }

    if (method === 'GET' && pathname === '/api/session/active') {
      const activeMap: Record<string, { readonly type: 'running' }> = {}
      if (shared.bridge.state.agentStatus === 'running' && shared.bridge.state.sessionId) {
        activeMap[resolveWireSessionId(shared.bridge.state.sessionId)] = { type: 'running' }
      }
      for (const sub of shared.bridge.state.fleet?.subagents ?? []) {
        if (sub.status === 'running' && sub.sessionId) {
          activeMap[resolveWireSessionId(sub.sessionId)] = { type: 'running' }
        }
      }
      for (const ledger of ledgersByWireId.values()) {
        if (ledger.isExecuting && !ledger.deleted) {
          activeMap[ledger.wireId] = { type: 'running' }
        }
      }
      return jsonResponse({ data: activeMap })
    }

    if (!pathname.startsWith('/api/session/')) {
      return undefined
    }

    const tail = pathname.slice('/api/session/'.length)
    const segments = tail.split('/').map(s => decodeURIComponent(s))
    const wireSessionId = segments[0] ?? ''
    if (!wireSessionId || wireSessionId === 'active') return undefined

    const subRoute = segments.slice(1).join('/')
    if (
      segments[1] === 'permission'
      || segments[1] === 'form'
      || segments[1] === 'shell'
    ) {
      return undefined
    }

    const dshSessionId = resolveDshSessionId(wireSessionId)
    const isSubagentSession = (shared.bridge.state.fleet?.subagents ?? []).some(s => s.sessionId === dshSessionId)

    const ensureMountedIfRootSession = async (): Promise<void> => {
      if (
        !isSubagentSession
        && dshSessionId
        && dshSessionId !== shared.bridge.state.sessionId
        && shared.bridge.state.agentStatus === 'idle'
      ) {
        const knownHistorical = shared.bridge.state.recentSessions.some(s => s.sessionId === dshSessionId)
        if (knownHistorical) {
          await shared.bridge.switchSession(dshSessionId).catch(() => undefined)
        }
      }
    }

    // `GET / PATCH / DELETE /api/session/:id`
    if (segments.length === 1) {
      if (method === 'GET') {
        await queueBridgeSync(false)
        const summary = shared.bridge.state.recentSessions.find(s => s.sessionId === dshSessionId)
        const sub = (shared.bridge.state.fleet?.subagents ?? []).find(s => s.sessionId === dshSessionId)
        const ledger = ensureLedger(wireSessionId, dshSessionId, {
          title: summary?.title ?? sub?.label ?? sub?.name,
          parentID: summary?.parentSessionId
            ? resolveWireSessionId(summary.parentSessionId)
            : (sub ? resolveWireSessionId(sub.parentSessionId || shared.bridge.state.sessionId) : undefined),
          createdAt: summary?.createdAt,
          updatedAt: summary?.updatedAt,
        })
        if (ledger.deleted) {
          return jsonResponse(
            { error: { type: 'session_not_found', message: `Session not found: ${wireSessionId}`, sessionID: wireSessionId } },
            { status: 404 },
          )
        }
        return jsonResponse({ data: toSessionInfoWire(ledger) })
      }

      if (method === 'PATCH') {
        const body = await readJsonBody(request)
        const ledger = ensureLedger(wireSessionId, dshSessionId)
        ledger.updatedAt = Date.now()

        if (typeof body.title === 'string') {
          const nextTitle = body.title.trim()
          try {
            await shared.bridge.renameSession?.(dshSessionId, nextTitle)
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error)
            return jsonResponse(
              { error: { type: 'session_rename_error', message: `重命名会话失败：${msg}` } },
              { status: 500 },
            )
          }
          ledger.title = nextTitle
          emitSse('session.renamed', { sessionID: wireSessionId, title: nextTitle })
        }
        if (typeof body.archived === 'boolean') {
          try {
            await shared.bridge.archiveSession?.(dshSessionId, body.archived)
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error)
            return jsonResponse(
              { error: { type: 'session_archive_error', message: `${body.archived ? '归档' : '取消归档'}会话失败：${msg}` } },
              { status: 500 },
            )
          }
          if (body.archived) {
            ledger.archivedAt = Date.now()
            emitSse('session.archived', { sessionID: wireSessionId })
          } else {
            ledger.archivedAt = undefined
            emitSse('session.unarchived', { sessionID: wireSessionId })
          }
        }
        if (isPlainRecord(body.metadata)) {
          ledger.metadata = body.metadata
          emitSse('session.metadata.updated', { sessionID: wireSessionId, metadata: body.metadata })
        }
        if (Array.isArray(body.permissions)) {
          ledger.permissions = body.permissions as Array<Record<string, unknown>>
          emitSse('session.permissions', { sessionID: wireSessionId, permissions: ledger.permissions })
        }
        return empty204()
      }

      if (method === 'DELETE') {
        const ledger = ensureLedger(wireSessionId, dshSessionId)
        try {
          await shared.bridge.archiveSession?.(dshSessionId, true)
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          return jsonResponse(
            { error: { type: 'session_archive_error', message: `归档会话失败：${msg}` } },
            { status: 500 },
          )
        }
        ledger.deleted = true
        emitSse('session.deleted', { sessionID: wireSessionId })
        return empty204()
      }
    }

    // `POST /api/session/:id/agent`
    if (method === 'POST' && subRoute === 'agent') {
      const body = await readJsonBody(request)
      const nextAgent = normalizeCanonicalModeId(
        typeof body.agent === 'string' && body.agent.trim().length > 0
          ? body.agent.trim()
          : 'workspace-write',
      )
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const previous = ledger.agent
      const bridgeCollab = shared.bridge.state.collaborationMode
      const bridgePreset = normalizeCanonicalModeId(shared.bridge.state.permissionPreset ?? shared.bridge.state.activePreset ?? 'workspace-write')
      const bridgeAgentMatches =
        (nextAgent === 'plan' && bridgeCollab === 'plan')
        || (nextAgent !== 'plan' && bridgeCollab !== 'plan' && bridgePreset === nextAgent)
      if (previous === nextAgent && bridgeAgentMatches) {
        return empty204()
      }
      ledger.agent = nextAgent
      ledger.updatedAt = Date.now()

      if (nextAgent === 'plan') {
        await shared.bridge.setCollaborationMode?.('plan')
      } else {
        await shared.bridge.setCollaborationMode?.('followup')
        await shared.bridge.setAgentPreset?.(nextAgent)
      }

      if (previous === nextAgent) {
        return empty204()
      }

      emitSse('session.agent.selected', {
        sessionID: wireSessionId,
        agent: nextAgent,
        ...(previous ? { previous } : {}),
      })
      return empty204()
    }

    // `POST /api/session/:id/model`
    if (method === 'POST' && subRoute === 'model') {
      const body = await readJsonBody(request)
      const modelPayload = isPlainRecord(body.model) ? body.model : body
      const providerID = typeof modelPayload.providerID === 'string'
        ? modelPayload.providerID.trim()
        : shared.bridge.state.provider
      const modelID = typeof modelPayload.id === 'string'
        ? modelPayload.id.trim()
        : (typeof modelPayload.modelID === 'string' ? modelPayload.modelID.trim() : shared.bridge.state.model)
      const rawVariant = modelPayload.variant
      const omittedOrEmptyVariant =
        rawVariant === undefined || (typeof rawVariant === 'string' && rawVariant.trim() === '')
      const variant = typeof rawVariant === 'string' && rawVariant.trim().length > 0
        ? rawVariant.trim()
        : undefined

      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const previous = { ...ledger.model }
      const curProvider = shared.bridge.state.provider || ''
      const curModel = shared.bridge.state.model || ''
      const curEffort = shared.bridge.state.reasoningEffort ?? ''
      const nextEffort = variant ?? ''

      // Contract 2.2: Omitted/empty variant (`undefined` or `""`) is non-mutating whenever provider & model already match bridge.state.
      if (omittedOrEmptyVariant && providerID === curProvider && modelID === curModel) {
        return empty204()
      }

      const nextModel: ModelRefWire = {
        providerID,
        id: modelID,
        ...(variant ? { variant } : {}),
      }
      const ledgerUnchanged =
        previous.providerID === providerID
        && previous.id === modelID
        && (previous.variant ?? '') === nextEffort
      const bridgeUnchanged =
        providerID === curProvider
        && modelID === curModel
        && nextEffort === curEffort
      if (ledgerUnchanged && bridgeUnchanged) {
        return empty204()
      }

      const modelOrExplicitVariantChanged =
        previous.providerID !== providerID
        || previous.id !== modelID
        || (previous.variant ?? '') !== nextEffort

      ledger.model = nextModel
      ledger.explicitVariant = variant ?? null
      ledger.updatedAt = Date.now()

      await shared.bridge.selectModel(providerID, modelID, variant ?? null)
      if (variant !== undefined) {
        await shared.bridge.setReasoningEffort?.(variant).catch(() => undefined)
      }

      const hasConversationHistory = ledger.messages.some(m => m.type === 'user' || m.type === 'assistant')
      if (!hasConversationHistory || !modelOrExplicitVariantChanged) {
        return empty204()
      }

      const evtId = mintEventId()
      const msgId = messageIdFromEventId(evtId)
      const created = Date.now()
      upsertLedgerMessage(ledger, {
        id: msgId,
        type: 'model-switched',
        model: nextModel,
        previous,
        time: { created },
      })
      emitSse(
        'session.model.selected',
        {
          sessionID: wireSessionId,
          model: nextModel,
          previous,
        },
        evtId,
      )
      return empty204()
    }

    // `POST /api/session/:id/move`
    if (method === 'POST' && subRoute === 'move') {
      const body = await readJsonBody(request)
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const curLoc = shared.location()
      const baseDir = ledger.directory || curLoc.directory
      const prevProjectId = ledger.projectID || (ledger.directory ? buildLedgerProjectId(ledger.directory) : curLoc.project.id)

      const rawDir = typeof body.directory === 'string' ? body.directory.trim() : ''
      if (!rawDir) {
        const errMsg = '目标目录不存在或不是有效文件夹：(空路径)'
        return jsonResponse(
          {
            _tag: 'LocationNotFoundError',
            location: { directory: rawDir },
            message: errMsg,
            error: { type: 'invalid_directory', message: errMsg },
          },
          { status: 400 },
        )
      }

      const homeDir = process.env.HOME || os.homedir() || baseDir
      const expanded = rawDir === '~'
        ? homeDir
        : (rawDir.startsWith('~/') || rawDir.startsWith('~\\')
          ? path.join(homeDir, rawDir.slice(2))
          : rawDir)
      const resolved = path.resolve(baseDir, expanded)

      let isValidDir = false
      try {
        isValidDir = existsSync(resolved) && statSync(resolved).isDirectory()
      } catch {
        isValidDir = false
      }
      if (!isValidDir) {
        const errMsg = `目标目录不存在或不是有效文件夹：${rawDir}`
        return jsonResponse(
          {
            _tag: 'LocationNotFoundError',
            location: { directory: rawDir },
            message: errMsg,
            error: { type: 'invalid_directory', message: errMsg },
          },
          { status: 400 },
        )
      }

      const nextLoc = shared.setDirectory
        ? await shared.setDirectory(resolved)
        : {
          directory: resolved,
          project: {
            id: buildLedgerProjectId(resolved),
            directory: resolved,
            canonical: resolved,
          },
        }

      ledger.directory = nextLoc.directory
      ledger.projectID = nextLoc.project.id
      ledger.updatedAt = Date.now()

      const evtId = mintEventId()
      const msgId = messageIdFromEventId(evtId)
      const { created } = emitSse(
        'session.moved',
        {
          sessionID: wireSessionId,
          location: { directory: nextLoc.directory },
          projectID: nextLoc.project.id,
        },
        evtId,
      )
      upsertLedgerMessage(ledger, {
        id: msgId,
        type: 'location-switched',
        projectID: nextLoc.project.id,
        location: { directory: nextLoc.directory },
        previous: {
          location: { directory: baseDir },
          projectID: prevProjectId,
        },
        time: { created },
      })
      return empty204()
    }

    // `GET /api/session/:id/message` (E3 cursor-paginated, newest-first when `order=desc`)
    if (method === 'GET' && subRoute === 'message') {
      await ensureMountedIfRootSession()
      await queueBridgeSync(false)
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      if (dshSessionId !== shared.bridge.state.sessionId) {
        await hydrateInactiveDshSessionMessages(ledger)
      }

      const order = url.searchParams.get('order')
      const typeFilter = url.searchParams.get('type')
      const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get('limit') || 200) || 200))
      const cursor = url.searchParams.get('cursor')

      let items = [...ledger.messages]
      if (typeFilter) {
        const allowed = new Set(typeFilter.split(',').map(s => s.trim()).filter(Boolean))
        if (allowed.size > 0) items = items.filter(m => allowed.has(String(m.type)))
      }

      // If no todowrite message exists in hydrated messages after compaction/resume, retain lastSessionTodos
      const hasTodoTool = items.some(
        m => m.type === 'assistant'
          && Array.isArray(m.content)
          && m.content.some((p: Record<string, unknown>) => p?.type === 'tool' && p?.name === 'todowrite'),
      )
      if (!hasTodoTool && ledger.lastTodos.length > 0) {
        items = [
          {
            id: `msg_todos_${ledger.wireId.replace(/[^a-zA-Z0-9]/gu, '').slice(-18)}`,
            type: 'assistant',
            agent: ledger.agent,
            model: ledger.model,
            content: [
              {
                type: 'tool',
                id: 'call_restored_todos',
                name: 'todowrite',
                executed: true,
                state: {
                  status: 'completed',
                  input: { todos: ledger.lastTodos },
                  content: [{ type: 'text', text: 'Restored session todos' }],
                },
                time: { created: ledger.createdAt, ran: ledger.createdAt, completed: ledger.createdAt },
              },
            ],
            finish: 'tool-calls',
            cost: 0,
            tokens: ZERO_TOKENS,
            time: { created: ledger.createdAt, completed: ledger.createdAt },
          },
          ...items,
        ]
      }

      if (order === 'desc') {
        items.reverse()
      }

      let startIdx = 0
      if (cursor) {
        const idx = items.findIndex(m => m.id === cursor)
        if (idx !== -1) startIdx = idx + 1
      }
      const page = items.slice(startIdx, startIdx + limit)
      const hasMore = startIdx + limit < items.length
      const nextCursor = hasMore && page.length > 0 ? String(page[page.length - 1]?.id ?? '') : null

      return jsonResponse({
        data: page,
        cursor: {
          previous: null,
          next: nextCursor,
        },
      })
    }

    // `GET /api/session/:id/message/:messageID`
    if (method === 'GET' && segments[1] === 'message' && segments.length === 3) {
      const messageID = segments[2] ?? ''
      await queueBridgeSync(false)
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const hit = ledger.messageById.get(messageID)
      if (!hit) {
        return jsonResponse(
          { error: { type: 'message_not_found', message: `Message not found: ${messageID}` } },
          { status: 404 },
        )
      }
      return jsonResponse({ data: hit })
    }

    // `POST /api/session/:id/prompt` (plus `/prompt_async` & `POST /api/session/:id/message` aliases)
    if (method === 'POST' && (subRoute === 'prompt' || subRoute === 'prompt_async' || subRoute === 'message')) {
      if (!isSubagentSession && (!shared.bridge.state.sessionId || dshSessionId !== shared.bridge.state.sessionId)) {
        await ensureMountedIfRootSession()
      }
      const body = await readJsonBody(request)
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const inboxID = typeof body.id === 'string' && body.id.startsWith('msg_')
        ? body.id
        : mintMessageId()
      const delivery: 'steer' | 'queue' = body.delivery === 'queue' ? 'queue' : 'steer'
      const rawText = typeof body.text === 'string'
        ? body.text
        : (Array.isArray(body.parts)
          ? (body.parts as Array<Record<string, unknown>>)
            .map(p => (typeof p?.text === 'string' ? p.text : ''))
            .join('\n')
          : '')

      if (typeof body.agent === 'string' && body.agent.trim().length > 0) {
        const requestedAgent = normalizeCanonicalModeId(body.agent)
        ledger.agent = requestedAgent
        const currentlyPlan = shared.bridge.state.collaborationMode === 'plan'
        const currentHostPreset = normalizeCanonicalModeId(
          shared.bridge.state.permissionPreset ?? shared.bridge.state.activePreset ?? 'workspace-write',
        )
        if (requestedAgent === 'plan') {
          if (!currentlyPlan) {
            await shared.bridge.setCollaborationMode?.('plan')
          }
        } else {
          if (currentlyPlan) {
            await shared.bridge.setCollaborationMode?.('followup')
          }
          if (currentHostPreset !== requestedAgent) {
            await shared.bridge.setAgentPreset?.(requestedAgent)
          }
        }
      }
      if (isPlainRecord(body.model) && typeof body.model.providerID === 'string' && typeof body.model.id === 'string') {
        const rawVariant = body.model.variant
        const omittedOrEmptyVariant =
          rawVariant === undefined || (typeof rawVariant === 'string' && rawVariant.trim() === '')
        const hasExplicitVariant = typeof rawVariant === 'string' && rawVariant.trim().length > 0
        const variant = hasExplicitVariant ? rawVariant.trim() : null
        const curProvider = shared.bridge.state.provider || ''
        const curModel = shared.bridge.state.model || ''
        const curEffort = shared.bridge.state.reasoningEffort ?? ''
        const nextEffort = variant ?? ''
        const providerAndModelMatch =
          body.model.providerID === curProvider
          && body.model.id === curModel
        // Contract 2.2: Omitted/empty variant (`undefined` or `""`) is non-mutating whenever provider & model already match bridge.state.
        const modelChanged =
          !providerAndModelMatch
          || (!omittedOrEmptyVariant && nextEffort !== curEffort)
        if (hasExplicitVariant) {
          ledger.explicitVariant = variant
          ledger.model = {
            providerID: body.model.providerID,
            id: body.model.id,
            variant: variant!,
          }
        } else if (!providerAndModelMatch) {
          ledger.explicitVariant = null
          ledger.model = {
            providerID: body.model.providerID,
            id: body.model.id,
          }
        }
        if (modelChanged) {
          await shared.bridge.selectModel(body.model.providerID, body.model.id, variant)
        }
      }

      const skillNames = extractRequestedSkillNames(body.skills)
      const { wireFiles, mentionTokens } = Array.isArray(body.files) && body.files.length > 0
        ? await admitBase64PromptFiles(body.files)
        : { wireFiles: [] as Array<Record<string, unknown>>, mentionTokens: [] as string[] }
      const textWithMentions = mentionTokens.length > 0
        ? `${mentionTokens.join(' ')} ${rawText}`.trim()
        : rawText
      const outboundText = prependMissingSkillTokens(textWithMentions, skillNames)

      const createdAt = Date.now()
      const userModeSnap = resolveModeSnapshot(
        typeof body.agent === 'string' && body.agent.trim().length > 0
          ? normalizeCanonicalModeId(body.agent)
          : undefined,
      )
      const mergedMetadata: Record<string, unknown> = {
        ...(isPlainRecord(body.metadata) ? body.metadata : {}),
        modeSnapshot: userModeSnap,
      }
      const payload: Record<string, unknown> = {
        text: rawText,
        agent: userModeSnap.effectiveMode,
        ...(wireFiles.length > 0 ? { files: wireFiles } : {}),
        ...(Array.isArray(body.agents) ? { agents: body.agents } : {}),
        ...(Array.isArray(body.skills) ? { skills: body.skills } : {}),
        metadata: mergedMetadata,
      }

      const inboxItem: Record<string, unknown> = {
        id: inboxID,
        sessionID: wireSessionId,
        type: 'user',
        agent: userModeSnap.effectiveMode,
        delivery,
        payload,
        time: { created: createdAt },
      }

      const isRunningNow = shared.bridge.state.agentStatus === 'running'
      // Idempotent per client-minted inboxID
      if (!ledger.messageById.has(inboxID) && !ledger.inbox.has(inboxID)) {
        ledger.pendingAdmissions.push({
          inboxID,
          text: outboundText,
          delivery,
          createdAt,
        })
        ledger.inbox.set(inboxID, inboxItem)

        // Native ReactLoopInbox semantics: while a turn is running, keep the message in `ledger.inbox`
        // until claimed by `preStep` / `user/message` instead of injecting a premature user bubble.
        if (!isRunningNow) {
          upsertLedgerMessage(ledger, {
            id: inboxID,
            type: 'user',
            agent: userModeSnap.effectiveMode,
            text: rawText,
            ...(wireFiles.length > 0 ? { files: wireFiles } : {}),
            ...(Array.isArray(body.agents) ? { agents: body.agents } : {}),
            ...(Array.isArray(body.skills) ? { skills: body.skills } : {}),
            metadata: mergedMetadata,
            time: { created: createdAt },
          })
        }

        emitSse('session.inbox.enqueued', {
          sessionID: wireSessionId,
          inboxID,
          agent: userModeSnap.effectiveMode,
          modeSnapshot: userModeSnap,
          item: {
            type: 'user',
            agent: userModeSnap.effectiveMode,
            delivery,
            payload,
          },
        })
        emitInboxUpdated(ledger, wireSessionId)
      }

      if (!isRunningNow) {
        ledger.inbox.delete(inboxID)
        const adm = ledger.pendingAdmissions.find(a => a.inboxID === inboxID)
        if (adm) adm.delivered = true
        emitSse('session.inbox.delivered', {
          sessionID: wireSessionId,
          inboxID,
        })
        emitInboxUpdated(ledger, wireSessionId)
      }

      const dshMode: 'followup' | 'steer' = delivery === 'steer' && shared.bridge.state.agentStatus === 'running'
        ? 'steer'
        : 'followup'

      // Yield onto `setImmediate(...)` so OpenTUI paints the cleared `<textarea>` and optimistic user bubble
      // within a single 16 ms frame before agent execution starts.
      if (isSubagentSession && typeof shared.bridge.steerSubagent === 'function') {
        const steerFn = shared.bridge.steerSubagent
        setImmediate(() => {
          void Promise.resolve(steerFn(dshSessionId, outboundText))
            .catch(() => undefined)
            .finally(() => {
              void queueBridgeSync(true, true)
            })
        })
      } else {
        setImmediate(() => {
          void Promise.resolve(shared.bridge.submitInput(outboundText, dshMode))
            .catch(() => undefined)
            .finally(() => {
              void queueBridgeSync(true, true)
            })
        })
      }

      return jsonResponse({ data: inboxItem })
    }

    // `POST /api/session/:id/synthetic`
    if (method === 'POST' && subRoute === 'synthetic') {
      const body = await readJsonBody(request)
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const id = typeof body.id === 'string' && body.id.startsWith('msg_') ? body.id : mintMessageId()
      const text = typeof body.text === 'string' ? body.text : ''
      const description = typeof body.description === 'string' ? body.description : undefined
      const delivery: 'steer' | 'queue' = body.delivery === 'queue' ? 'queue' : 'steer'
      const created = Date.now()

      const evtId = `evt_${id.slice(4)}`
      upsertLedgerMessage(ledger, {
        id,
        type: 'synthetic',
        text,
        ...(description ? { description } : {}),
        time: { created },
      })
      emitSse(
        'session.synthetic',
        {
          sessionID: wireSessionId,
          text,
          ...(description ? { description } : {}),
        },
        evtId,
      )
      if (text.trim().length > 0) {
        const synthMode = delivery === 'steer' ? 'steer' : 'followup'
        setImmediate(() => {
          void Promise.resolve(shared.bridge.submitInput(text, synthMode))
            .catch(() => undefined)
            .finally(() => {
              void queueBridgeSync(true)
            })
        })
      }
      return jsonResponse({
        data: {
          id,
          sessionID: wireSessionId,
          type: 'synthetic',
          delivery,
          payload: {
            text,
            ...(description ? { description } : {}),
          },
          time: { created },
        },
      })
    }

    // `POST /api/session/:id/command`
    if (method === 'POST' && subRoute === 'command') {
      await ensureMountedIfRootSession()
      const body = await readJsonBody(request)
      const rawName = typeof body.name === 'string'
        ? body.name.replace(/^\/+/u, '').trim()
        : (typeof body.command === 'string' ? body.command.replace(/^\/+/u, '').trim() : '')
      const argsText = typeof body.text === 'string'
        ? body.text.trim()
        : (typeof body.arguments === 'string' ? body.arguments.trim() : '')

      if (!rawName) return empty204()

      const normalized = normalizeSlashCommandName(rawName, shared.ctx)
      const skillNames = extractRequestedSkillNames(body.skills)
      const { wireFiles, mentionTokens } = await admitBase64PromptFiles(body.files)
      const combinedArgs = [...mentionTokens, ...(argsText ? [argsText] : [])].join(' ').trim()
      const baseSlashLine = combinedArgs.length > 0 ? `/${normalized} ${combinedArgs}` : `/${normalized}`
      const slashLine = prependMissingSkillTokens(baseSlashLine, skillNames)
      const ledger = ensureLedger(wireSessionId, dshSessionId)

      const lowerNorm = normalized.toLowerCase()
      const fleetSkills = shared.bridge.state.fleet?.skills ?? []
      let isDiscoveredSkill = fleetSkills.some(s => s.name.trim().toLowerCase() === lowerNorm)
      if (!isDiscoveredSkill) {
        const skillsSvc = safeCtxGet<{
          list?: (opts?: { cwd?: string }) => Promise<ReadonlyArray<Record<string, unknown>>>
        }>(shared.ctx, 'skills')
        if (skillsSvc && typeof skillsSvc.list === 'function') {
          const listed = await skillsSvc.list({ cwd: shared.bridge.state.cwd || shared.cwd }).catch(() => [])
          isDiscoveredSkill = listed.some(s => typeof s?.name === 'string' && s.name.trim().toLowerCase() === lowerNorm)
        }
      }

      let isLiveHostControlCommand = false
      if (!isDiscoveredSkill) {
        const commandsSvc = safeCtxGet<{
          list?: (agent?: unknown) => ReadonlyArray<Record<string, unknown>>
          get?: (name: string) => unknown
        }>(shared.ctx, 'commands')
        if (commandsSvc) {
          if (typeof commandsSvc.get === 'function') {
            isLiveHostControlCommand = Boolean(safeTry(() => commandsSvc.get!(normalized) ?? commandsSvc.get!(lowerNorm), undefined))
          }
          if (!isLiveHostControlCommand && typeof commandsSvc.list === 'function') {
            const agentsSvc = safeCtxGet<{ get?: (id: string) => unknown }>(shared.ctx, 'agents')
            const liveAgent = safeTry(() => agentsSvc?.get?.(dshSessionId), undefined)
            const hostCmds = safeTry(() => commandsSvc.list!(liveAgent) ?? [], [])
            isLiveHostControlCommand = hostCmds.some((cmd) => {
              if (!isPlainRecord(cmd) || typeof cmd.name !== 'string') return false
              const cName = cmd.name.trim().toLowerCase()
              if (cName === lowerNorm) return true
              return Array.isArray(cmd.aliases)
                && cmd.aliases.some(a => typeof a === 'string' && a.trim().toLowerCase() === lowerNorm)
            })
          }
        }
        // Minimal safety check for `/compact` when compact test mocks omit `ctx.commands`
        if (!isLiveHostControlCommand && !commandsSvc && lowerNorm === 'compact') {
          isLiveHostControlCommand = true
        }
      }

      const isPlanWithPrompt = lowerNorm === 'plan'
        && !['', 'on', 'off', 'toggle'].includes(argsText.toLowerCase())
      const isAsyncPromptCommand = isDiscoveredSkill
        || isPlanWithPrompt
        || !isLiveHostControlCommand

      if (isAsyncPromptCommand) {
        if (isPlanWithPrompt && shared.bridge.state.collaborationMode !== 'plan') {
          await shared.bridge.setCollaborationMode?.('plan')
          const previous = ledger.agent
          ledger.agent = 'plan'
          emitSse('session.agent.selected', {
            sessionID: wireSessionId,
            agent: 'plan',
            previous,
          })
        }

        const delivery: 'steer' | 'queue' = body.delivery === 'queue' ? 'queue' : 'steer'
        const inboxID = mintMessageId()
        const createdAt = Date.now()
        const payload: Record<string, unknown> = {
          text: slashLine,
          ...(wireFiles.length > 0 ? { files: wireFiles } : {}),
          ...(Array.isArray(body.agents) ? { agents: body.agents } : {}),
          ...(Array.isArray(body.skills) ? { skills: body.skills } : {}),
        }
        ledger.pendingAdmissions.push({
          inboxID,
          text: slashLine,
          delivery,
          createdAt,
        })
        upsertLedgerMessage(ledger, {
          id: inboxID,
          type: 'user',
          text: slashLine,
          ...(wireFiles.length > 0 ? { files: wireFiles } : {}),
          ...(Array.isArray(body.agents) ? { agents: body.agents } : {}),
          ...(Array.isArray(body.skills) ? { skills: body.skills } : {}),
          time: { created: createdAt },
        })
        emitSse('session.inbox.enqueued', {
          sessionID: wireSessionId,
          inboxID,
          item: {
            type: 'user',
            delivery,
            payload,
          },
        })
        emitSse('session.inbox.delivered', {
          sessionID: wireSessionId,
          inboxID,
        })

        const dshMode: 'followup' | 'steer' = delivery === 'steer' && shared.bridge.state.agentStatus === 'running'
          ? 'steer'
          : 'followup'
        setImmediate(() => {
          void Promise.resolve(shared.bridge.submitInput(slashLine, dshMode))
            .catch(() => undefined)
            .finally(() => {
              void queueBridgeSync(true)
            })
        })
        return empty204()
      }

      if (normalized === 'compact') {
        emitSse('session.compaction.started', {
          sessionID: wireSessionId,
          reason: 'manual',
        })
        await shared.bridge.submitInput('/compact')
        await queueBridgeSync(true)
        const postTokens = buildTokensFromBridge(shared)
        ledger.tokens = postTokens
        const summaryText = shared.bridge.state.statusMessage?.trim() || '会话上下文已压缩'
        emitSse('session.compaction.ended', {
          sessionID: wireSessionId,
          reason: 'manual',
          model: ledger.model,
          text: summaryText,
          cost: 0,
          tokens: postTokens,
        })
        emitSse('session.usage.updated', {
          sessionID: wireSessionId,
          cost: 0,
          tokens: postTokens,
        })
        return empty204()
      }

      const prevPlan = shared.bridge.state.collaborationMode === 'plan'
      const prevGoalJson = JSON.stringify(shared.bridge.state.fleet?.activeGoal ?? null)

      await shared.bridge.submitInput(slashLine)
      await queueBridgeSync(true)

      const nowPlan = shared.bridge.state.collaborationMode === 'plan'
      if (nowPlan !== prevPlan) {
        const nextAgent = nowPlan
          ? 'plan'
          : normalizeCanonicalModeId(shared.bridge.state.permissionPreset ?? shared.bridge.state.activePreset ?? 'workspace-write')
        const previous = ledger.agent
        ledger.agent = nextAgent
        emitSse('session.agent.selected', {
          sessionID: wireSessionId,
          agent: nextAgent,
          previous,
        })
      }

      const nextGoal = shared.bridge.state.fleet?.activeGoal ?? null
      if (JSON.stringify(nextGoal) !== prevGoalJson) {
        const mappedGoal = nextGoal
          ? {
            id: nextGoal.id,
            objective: nextGoal.objective,
            status: nextGoal.phase === 'complete'
              ? 'complete'
              : (nextGoal.phase === 'active' && nextGoal.activation !== 'disarmed' ? 'active' : 'paused'),
            ...(nextGoal.blockedReason?.message ? { reason: nextGoal.blockedReason.message } : {}),
            rounds: nextGoal.roundsStarted,
            maxRounds: nextGoal.maxGoalRounds,
            boot: 'dsh-v090',
            updatedAt: Date.now(),
          }
          : null
        emitSse('rpc.opencode.goal.changed', {
          sessionID: wireSessionId,
          goal: mappedGoal,
        })
      }

      return empty204()
    }

    // `POST /api/session/:id/interrupt` & `/abort`
    if (method === 'POST' && (subRoute === 'interrupt' || subRoute === 'abort')) {
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      if (isSubagentSession && typeof shared.bridge.interruptSubagent === 'function') {
        await shared.bridge.interruptSubagent(dshSessionId).catch(() => undefined)
      } else {
        shared.bridge.cancelActiveTurn()
      }
      if (ledger.isExecuting) {
        ledger.isExecuting = false
        ledger.idleAt = Date.now()
        ledger.outcome = 'interrupted'
        const { id: evtId, created } = emitSse('session.execution.interrupted', {
          sessionID: wireSessionId,
          reason: 'user',
        })
        upsertLedgerMessage(ledger, {
          id: messageIdFromEventId(evtId),
          type: 'idle',
          outcome: 'interrupted',
          time: { created },
        })
      }
      await queueBridgeSync(true)
      return jsonResponse({ interrupted: true })
    }

    // `POST /api/session/:id/fork`
    if (method === 'POST' && subRoute === 'fork') {
      const body = await readJsonBody(request)
      const boundaryMsgId = typeof body.before === 'string'
        ? body.before
        : (typeof body.messageID === 'string' ? body.messageID : undefined)
      const sourceLedger = ensureLedger(wireSessionId, dshSessionId)

      let atSeq: number | undefined
      if (boundaryMsgId) {
        const recordedSeq = sourceLedger.messageSeqById.get(boundaryMsgId)
        if (recordedSeq !== undefined) {
          // `before: messageID` forks prior to `boundaryMsgId`; `messageID` forks through that turn
          atSeq = typeof body.before === 'string' ? Math.max(0, recordedSeq - 1) : recordedSeq
        } else {
          void resolveTurnEndForkSeq
        }
      }

      let forkedDshId: string | null | undefined
      try {
        forkedDshId = await shared.bridge.forkSession?.(dshSessionId, atSeq)
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        return jsonResponse(
          { error: { type: 'session_fork_error', message: `分叉会话失败：${msg}` } },
          { status: 500 },
        )
      }
      if (!forkedDshId) {
        return jsonResponse(
          { error: { type: 'session_fork_error', message: '宿主未能创建持久化分叉会话。' } },
          { status: 500 },
        )
      }
      const resolvedForkDshId = forkedDshId
      const forkedWireId = resolveWireSessionId(resolvedForkDshId)
      const boundaryObj = boundaryMsgId
        ? {
          type: (typeof body.before === 'string' ? 'before' : 'through') as 'before' | 'through',
          messageID: boundaryMsgId,
        }
        : undefined

      const forkedLedger = ensureLedger(forkedWireId, resolvedForkDshId, {
        title: `${sourceLedger.title || '会话'}（分支）`,
        agent: sourceLedger.agent,
        model: sourceLedger.model,
      })
      if (boundaryObj) {
        forkedLedger.fork = {
          sessionID: wireSessionId,
          boundary: boundaryObj,
        }
      }
      if (sourceLedger.lastTodos.length > 0) {
        forkedLedger.lastTodos = [...sourceLedger.lastTodos]
      }

      // Copy messages up to boundary if not already populated by bridge switch
      if (forkedLedger.messages.length === 0 && sourceLedger.messages.length > 0) {
        const cutIdx = boundaryMsgId
          ? sourceLedger.messages.findIndex(m => m.id === boundaryMsgId)
          : -1
        const sliceEnd = cutIdx === -1
          ? sourceLedger.messages.length
          : (typeof body.before === 'string' ? cutIdx : cutIdx + 1)
        for (const msg of sourceLedger.messages.slice(0, sliceEnd)) {
          upsertLedgerMessage(forkedLedger, { ...msg })
        }
      }

      const loc = shared.location()
      emitSse('session.created', {
        sessionID: forkedLedger.wireId,
        projectID: loc.project.id,
        location: { directory: loc.directory },
        slug: forkedLedger.wireId,
        title: forkedLedger.title,
        agent: forkedLedger.agent,
        model: forkedLedger.model,
        version: PACKAGE_RUNTIME_VERSION,
      })
      if (boundaryObj) {
        emitSse('session.forked', {
          sessionID: forkedLedger.wireId,
          parentID: wireSessionId,
          boundary: boundaryObj,
        })
      }

      await queueBridgeSync(false)
      return jsonResponse({ data: toSessionInfoWire(forkedLedger) })
    }

    // `POST /api/session/:id/compact` & `/summarize`
    if (method === 'POST' && (subRoute === 'compact' || subRoute === 'summarize')) {
      await ensureMountedIfRootSession()
      const body = await readJsonBody(request)
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const inboxID = typeof body.id === 'string' && body.id.startsWith('msg_')
        ? body.id
        : mintMessageId()
      const delivery: 'steer' | 'queue' = body.delivery === 'queue' ? 'queue' : 'steer'
      const created = Date.now()

      const compactionInbox = {
        id: inboxID,
        sessionID: wireSessionId,
        type: 'compaction' as const,
        delivery,
        payload: {},
        time: { created },
      }

      emitSse('session.inbox.enqueued', {
        sessionID: wireSessionId,
        inboxID,
        item: {
          type: 'compaction',
          delivery,
          payload: {},
        },
      })
      emitSse('session.inbox.delivered', {
        sessionID: wireSessionId,
        inboxID,
      })
      emitSse('session.compaction.started', {
        sessionID: wireSessionId,
        reason: 'manual',
        inputID: inboxID,
      })

      upsertLedgerMessage(ledger, {
        id: inboxID,
        type: 'compaction',
        status: 'running',
        reason: 'manual',
        summary: '',
        time: { created },
      })

      void (async () => {
        try {
          await shared.bridge.submitInput('/compact')
          await queueBridgeSync(true)
          const postTokens = buildTokensFromBridge(shared)
          ledger.tokens = postTokens
          const summary = shared.bridge.state.statusMessage?.trim() || '会话上下文已压缩'
          ledger.lastCompactionSummary = summary
          upsertLedgerMessage(ledger, {
            id: inboxID,
            type: 'compaction',
            status: 'completed',
            reason: 'manual',
            model: ledger.model,
            summary,
            cost: 0,
            tokens: postTokens,
            time: { created },
          })
          emitSse('session.compaction.ended', {
            sessionID: wireSessionId,
            reason: 'manual',
            model: ledger.model,
            text: summary,
            cost: 0,
            tokens: postTokens,
          })
          emitSse('session.usage.updated', {
            sessionID: wireSessionId,
            cost: 0,
            tokens: postTokens,
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          emitSse('session.compaction.failed', {
            sessionID: wireSessionId,
            reason: 'manual',
            inputID: inboxID,
            error: { type: 'compaction_error', message },
          })
        }
      })()

      return jsonResponse({ data: compactionInbox })
    }

    // `POST /api/session/:id/revert/stage`, `DELETE /api/session/:id/revert`, `POST /api/session/:id/revert/commit`
    if (method === 'POST' && subRoute === 'revert/stage') {
      const body = await readJsonBody(request)
      const messageID = typeof body.messageID === 'string' ? body.messageID : ''
      if (!messageID) {
        return jsonResponse(
          { error: { type: 'invalid_revert', message: 'messageID is required' } },
          { status: 400 },
        )
      }
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const revert = {
        messageID,
        ...(Array.isArray(body.files) ? { files: body.files as Array<Record<string, unknown>> } : {}),
      }
      ledger.revert = revert
      emitSse('session.revert.staged', { sessionID: wireSessionId, revert })
      return jsonResponse({ data: revert })
    }

    if (method === 'DELETE' && subRoute === 'revert') {
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      ledger.revert = undefined
      emitSse('session.revert.cleared', { sessionID: wireSessionId })
      return empty204()
    }

    if (method === 'POST' && subRoute === 'revert/commit') {
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const targetMsgId = ledger.revert?.messageID
      ledger.revert = undefined
      if (targetMsgId) {
        const cutIdx = ledger.messages.findIndex(m => m.id === targetMsgId)
        const recordedSeq = ledger.messageSeqById.get(targetMsgId)
        let cutSeq = recordedSeq !== undefined ? Math.max(0, recordedSeq - 1) : undefined
        const hasPersistentHost = Boolean(
          safeCtxGet(shared.ctx, 'sessionQuery')
          || (safeCtxGet<{ get?: (id: string) => { data?: { fork?: unknown } } | undefined }>(shared.ctx, 'sessions')?.get?.(dshSessionId)?.data?.fork),
        )

        if (hasPersistentHost && cutSeq === undefined && cutIdx !== -1) {
          const targetMsg = ledger.messages[cutIdx]
          if (targetMsg && (targetMsg.type === 'user' || targetMsg.role === 'user')) {
            const targetUserOrdinal = ledger.messages
              .slice(0, cutIdx)
              .filter(m => m.type === 'user' || m.role === 'user')
              .length
            let hostEvents: ReadonlyArray<Record<string, unknown>> | undefined
            const liveAgent = safeTry(
              () => safeCtxGet<{ get?: (id: string) => { session?: { readEvents?: () => Promise<unknown[]> } } | undefined }>(shared.ctx, 'agents')?.get?.(dshSessionId),
              undefined,
            )
            if (liveAgent?.session?.readEvents) {
              const evs = await liveAgent.session.readEvents().catch(() => undefined)
              if (Array.isArray(evs)) hostEvents = evs as ReadonlyArray<Record<string, unknown>>
            }
            if (!hostEvents) {
              const liveSess = safeTry(
                () => safeCtxGet<{ get?: (id: string) => { readEvents?: () => Promise<unknown[]> } | undefined }>(shared.ctx, 'sessions')?.get?.(dshSessionId),
                undefined,
              )
              if (liveSess?.readEvents) {
                const evs = await liveSess.readEvents().catch(() => undefined)
                if (Array.isArray(evs)) hostEvents = evs as ReadonlyArray<Record<string, unknown>>
              }
            }
            if (!hostEvents) {
              const sessionQuery = safeCtxGet<{
                observeSession?: (id: string) => Promise<{ events: unknown[]; [Symbol.dispose]?: () => void }>
              }>(shared.ctx, 'sessionQuery')
              if (sessionQuery?.observeSession) {
                try {
                  const observed = await sessionQuery.observeSession(dshSessionId)
                  if (Array.isArray(observed.events)) {
                    hostEvents = [...observed.events] as ReadonlyArray<Record<string, unknown>>
                  }
                  observed[Symbol.dispose]?.()
                } catch {
                  // Ignore unavailable sessionQuery
                }
              }
            }
            if (!hostEvents) {
              const persistence = safeCtxGet<{
                open?: (id: string, mode: 'read') => Promise<{ read: (start: number, count: number) => Promise<unknown[]>; close?: () => Promise<void> | void }>
                readEvents?: (id: string) => Promise<unknown[]>
              }>(shared.ctx, 'sessionPersistence')
              if (persistence?.open) {
                let handle: { read: (start: number, count: number) => Promise<unknown[]>; close?: () => Promise<void> | void } | undefined
                try {
                  handle = await persistence.open(dshSessionId, 'read')
                  const evs = await handle.read(0, Number.MAX_SAFE_INTEGER)
                  if (Array.isArray(evs)) hostEvents = evs as ReadonlyArray<Record<string, unknown>>
                } catch {
                  // Ignore unavailable cold persistence handle
                } finally {
                  await Promise.resolve(handle?.close?.()).catch(() => undefined)
                }
              } else if (persistence?.readEvents) {
                const evs = await persistence.readEvents(dshSessionId).catch(() => undefined)
                if (Array.isArray(evs)) hostEvents = evs as ReadonlyArray<Record<string, unknown>>
              }
            }
            if (hostEvents) {
              let seenUserCount = 0
              for (const ev of hostEvents) {
                if (ev.type !== 'user/message') continue
                const evData = isPlainRecord(ev.data) ? ev.data : {}
                const evSource = isPlainRecord(evData.source) ? evData.source : {}
                if (evSource.kind !== 'user') continue
                if (seenUserCount === targetUserOrdinal) {
                  if (typeof ev.seq === 'number' && Number.isFinite(ev.seq)) {
                    cutSeq = Math.max(0, ev.seq - 1)
                  }
                  break
                }
                seenUserCount += 1
              }
            }
          }
        }

        if (hasPersistentHost && cutSeq !== undefined) {
          const rewindOutcome = await rewindSessionAction(
            shared.ctx,
            dshSessionId,
            cutSeq,
            shared.bridge.state.locale ?? 'zh-CN',
          )
          if (!rewindOutcome.ok) {
            return jsonResponse(
              { error: { type: 'session_rewind_error', message: rewindOutcome.error } },
              { status: 500 },
            )
          }
          const rewoundDshId = rewindOutcome.value.sessionId
          // Keep the active frontend `wireSessionId` intact by transparently rebinding it to `rewoundDshId`.
          bindWireAlias(wireSessionId, rewoundDshId)
          ledger.dshId = rewoundDshId
          if (shared.bridge.state.sessionId === dshSessionId) {
            const bridgeSwitch = shared.bridge as unknown as {
              switchSession?: (id: string) => Promise<void>
              selectSession?: (id: string) => Promise<void>
            }
            if (typeof bridgeSwitch.switchSession === 'function') {
              await bridgeSwitch.switchSession(rewoundDshId).catch(() => undefined)
            } else if (typeof bridgeSwitch.selectSession === 'function') {
              await bridgeSwitch.selectSession(rewoundDshId).catch(() => undefined)
            }
          }
          if (cutIdx !== -1) {
            const removed = ledger.messages.splice(cutIdx)
            for (const item of removed) {
              if (typeof item.id === 'string') {
                ledger.messageById.delete(item.id)
                ledger.messageSeqById.delete(item.id)
              }
            }
          }
          ledger.updatedAt = Date.now()
          emitSse('session.revert.committed', {
            sessionID: wireSessionId,
            rewindDshSessionID: rewoundDshId,
            to: targetMsgId,
            cutSeq,
          })
          emitSse('session.updated', {
            sessionID: wireSessionId,
            time: { updated: ledger.updatedAt },
          })
          return empty204()
        }

        if (cutIdx !== -1) {
          const removed = ledger.messages.splice(cutIdx)
          for (const item of removed) {
            if (typeof item.id === 'string') {
              ledger.messageById.delete(item.id)
              ledger.messageSeqById.delete(item.id)
            }
          }
          ledger.updatedAt = Date.now()
        }
        emitSse('session.revert.committed', { sessionID: wireSessionId, to: targetMsgId })
      } else {
        emitSse('session.revert.cleared', { sessionID: wireSessionId })
      }
      return empty204()
    }

    // `GET /api/session/:id/context` (E2 `{ data: Array<SessionMessageInfo> }`)
    if (method === 'GET' && subRoute === 'context') {
      await queueBridgeSync(false)
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      return jsonResponse({ data: [...ledger.messages] })
    }

    // `GET /api/session/:id/diff` (E2 `{ data: Array<FileDiffInfo> }`)
    if (method === 'GET' && subRoute === 'diff') {
      const rows = shared.bridge.state.fleet?.workspaceChanges ?? []
      const diffs = await Promise.all(
        rows.map(async (row) => {
          const diffView = await shared.bridge.loadWorkspaceFileDiff?.(row).catch(() => null)
          const status: 'added' | 'deleted' | 'modified' = row.added > 0 && row.deleted === 0
            ? 'added'
            : (row.deleted > 0 && row.added === 0 ? 'deleted' : 'modified')
          return {
            file: row.display || row.path,
            patch: formatWorkspaceFileDiffPatch(row, diffView),
            additions: Math.max(0, Math.trunc(row.added || 0)),
            deletions: Math.max(0, Math.trunc(row.deleted || 0)),
            status,
          }
        }),
      )
      return jsonResponse({ data: diffs })
    }

    // `GET / POST / PATCH / DELETE /api/session/:id/inbox...`
    if (subRoute === 'inbox' && method === 'GET') {
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      return jsonResponse({ items: buildInboxUpdatedItems(ledger), data: [...ledger.inbox.values()] })
    }

    if (subRoute === 'inbox' && method === 'POST') {
      const body = await readJsonBody(request)
      const rawText = typeof body.text === 'string' ? body.text : ''
      const rawDelivery = typeof body.placement === 'string'
        ? body.placement
        : (typeof body.delivery === 'string' ? body.delivery : (typeof body.mode === 'string' ? body.mode : 'steering'))
      const delivery: 'steer' | 'queue' =
        rawDelivery === 'queue' || rawDelivery === 'queued' || rawDelivery === 'nextTurn' ? 'queue' : 'steer'
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const inboxID = mintMessageId()
      const createdAt = Date.now()
      const payload: Record<string, unknown> = { text: rawText }
      ledger.pendingAdmissions.push({ inboxID, text: rawText, delivery, createdAt })
      ledger.inbox.set(inboxID, {
        id: inboxID,
        sessionID: wireSessionId,
        type: 'user',
        delivery,
        payload,
        time: { created: createdAt },
      })
      emitSse('session.inbox.enqueued', {
        sessionID: wireSessionId,
        inboxID,
        item: { type: 'user', delivery, payload },
      })
      emitInboxUpdated(ledger, wireSessionId)
      if (rawText.trim().length > 0) {
        const dshMode: 'followup' | 'steer' = delivery === 'steer' ? 'steer' : 'followup'
        setImmediate(() => {
          void Promise.resolve(shared.bridge.submitInput(rawText, dshMode))
            .catch(() => undefined)
            .finally(() => {
              void queueBridgeSync(true, true)
            })
        })
      }
      return jsonResponse({ id: inboxID, items: buildInboxUpdatedItems(ledger) }, { status: 201 })
    }

    if (segments[1] === 'inbox' && segments.length === 3) {
      const inboxID = segments[2] ?? ''
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const matchedAdm = ledger.pendingAdmissions.find(a => a.inboxID === inboxID)
      const dshMsgId = matchedAdm?.dshMessageId
        ?? (matchedAdm?.matchedDshItemId?.startsWith('user-') ? matchedAdm.matchedDshItemId.slice(5) : undefined)
      if (method === 'PATCH') {
        const body = await readJsonBody(request)
        const rawDelivery = typeof body.placement === 'string'
          ? body.placement
          : (typeof body.delivery === 'string' ? body.delivery : undefined)
        const existing = ledger.inbox.get(inboxID)
        const prevDelivery = existing && typeof existing.delivery === 'string' ? existing.delivery : 'steer'
        const delivery: 'steer' | 'queue' = rawDelivery === undefined
          ? (prevDelivery === 'queue' ? 'queue' : 'steer')
          : (rawDelivery === 'queue' || rawDelivery === 'queued' || rawDelivery === 'nextTurn' ? 'queue' : 'steer')
        if (existing) {
          const prevPayload = isPlainRecord(existing.payload) ? existing.payload : {}
          const nextText = typeof body.text === 'string' ? body.text : prevPayload.text
          ledger.inbox.set(inboxID, {
            ...existing,
            delivery,
            payload: { ...prevPayload, ...(nextText !== undefined ? { text: nextText } : {}) },
          })
        }
        if (delivery === 'steer' && dshMsgId !== undefined) {
          shared.bridge.promoteQueuedPromptToSteer?.(dshMsgId)
        }
        emitSse('session.inbox.delivery.changed', {
          sessionID: wireSessionId,
          inboxID,
          delivery,
        })
        emitInboxUpdated(ledger, wireSessionId)
        return empty204()
      }
      if (method === 'DELETE') {
        if (dshMsgId !== undefined) {
          shared.bridge.cancelQueuedPrompt?.(dshMsgId)
        }
        ledger.inbox.delete(inboxID)
        emitSse('session.inbox.cancelled', {
          sessionID: wireSessionId,
          inboxID,
        })
        emitInboxUpdated(ledger, wireSessionId)
        return empty204()
      }
    }

    // `POST /api/session/:id/view`, `PUT /api/session/:id/environment`, `POST /api/session/:id/background`
    if (method === 'POST' && subRoute === 'view') {
      const body = await readJsonBody(request)
      const idle = typeof body.idle === 'number' && Number.isFinite(body.idle) ? body.idle : Date.now()
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      ledger.viewedAt = idle
      emitSse('session.viewed', { sessionID: wireSessionId, idle })
      return empty204()
    }

    if (method === 'PUT' && subRoute === 'environment') {
      const body = await readJsonBody(request)
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      if (isPlainRecord(body.variables)) {
        for (const [k, v] of Object.entries(body.variables)) {
          if (typeof v === 'string') ledger.environment[k] = v
        }
      }
      return empty204()
    }

    if (method === 'POST' && subRoute === 'background') {
      return empty204()
    }

    if (method === 'POST' && subRoute === 'generate') {
      const body = await readJsonBody(request)
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
      if (!prompt) {
        return jsonResponse({ data: { text: '', tokens: ZERO_TOKENS, cost: 0 } })
      }

      await queueBridgeSync(false)
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      if (dshSessionId !== shared.bridge.state.sessionId && ledger.messages.length === 0) {
        await hydrateInactiveDshSessionMessages(ledger)
      }

      const systemPrompt = '你是 DeepSeek 终端助手。请基于提供的当前会话只读上下文，直接、简明地用中文回答用户的旁路快问（/btw），不要修改会话状态。'

      // Build read-only snapshot from last <= 12 user/assistant messages (<= 24,000 chars total)
      const rawTurnMessages: Array<{ readonly role: 'user' | 'assistant'; readonly text: string }> = []
      for (const msg of ledger.messages) {
        if (msg.type === 'user' && typeof msg.text === 'string' && msg.text.trim().length > 0) {
          rawTurnMessages.push({ role: 'user', text: msg.text.trim() })
        } else if (msg.type === 'assistant' && Array.isArray(msg.content)) {
          const joined = msg.content
            .filter((part): part is Record<string, unknown> => isPlainRecord(part) && part.type === 'text' && typeof part.text === 'string')
            .map(part => String(part.text).trim())
            .filter(Boolean)
            .join('\n')
          if (joined.length > 0) {
            rawTurnMessages.push({ role: 'assistant', text: joined })
          }
        }
      }
      const recentSlice = rawTurnMessages.slice(-12)
      let remainingBudget = 24_000
      const boundedContextReversed: Array<{ readonly role: 'user' | 'assistant'; readonly text: string }> = []
      for (let i = recentSlice.length - 1; i >= 0 && remainingBudget > 0; i -= 1) {
        const item = recentSlice[i]!
        const clipped = item.text.length <= remainingBudget
          ? item.text
          : item.text.slice(item.text.length - remainingBudget)
        remainingBudget -= clipped.length
        boundedContextReversed.push({ role: item.role, text: clipped })
      }
      const contextTurns = boundedContextReversed.reverse()

      const activeProvider = ledger.model.providerID || shared.bridge.state.provider || 'deepseek-official'
      const activeModel = ledger.model.id || shared.bridge.state.model || 'deepseek-chat'
      const unconfiguredFallbackMsg =
        '当前尚未配置可用的模型服务商密钥，请先通过 /account 配置账号或 API 密钥后再使用 /btw 旁路快问。'

      // Ephemeral stateless side-question via mounted Cordis `ctx.llm` service (zero session mutation)
      const llmSvc = safeCtxGet<{
        listProviders?: () => ReadonlyArray<{ readonly id: string }>
        stream?: (opts: Record<string, unknown>) => AsyncIterable<Record<string, unknown>>
        generate?: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>
        complete?: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>
        chat?: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>
      }>(shared.ctx, 'llm')

      if (!llmSvc || (typeof llmSvc.stream !== 'function' && typeof llmSvc.generate !== 'function' && typeof llmSvc.complete !== 'function' && typeof llmSvc.chat !== 'function')) {
        return jsonResponse({
          data: {
            text: unconfiguredFallbackMsg,
            tokens: ZERO_TOKENS,
            cost: 0,
          },
        })
      }

      const registeredProviders = safeTry(() => llmSvc.listProviders?.() ?? [], [])
      if (registeredProviders.length === 0) {
        return jsonResponse({
          data: {
            text: unconfiguredFallbackMsg,
            tokens: ZERO_TOKENS,
            cost: 0,
          },
        })
      }

      const providerRegistered = registeredProviders.some(p => p.id === activeProvider)
      const targetProvider = providerRegistered
        ? activeProvider
        : (registeredProviders[0]?.id ?? activeProvider)

      const contextSummaryBlock = contextTurns.length > 0
        ? [
          '以下是当前会话最近的只读对话上下文（仅供参考）：',
          ...contextTurns.map(t => `[${t.role === 'user' ? '用户' : '助手'}]: ${t.text}`),
          '---',
          prompt,
        ].join('\n\n')
        : prompt

      const llmRequestOpts: Record<string, unknown> = {
        provider: targetProvider,
        model: activeModel,
        system: systemPrompt,
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: contextSummaryBlock }],
          },
        ],
        maxTokens: 1024,
        signal: request.signal,
      }

      if (typeof llmSvc.stream === 'function') {
        try {
          const streamIter = llmSvc.stream(llmRequestOpts)
          let accText = ''
          let streamTokens: TokenUsageWire = ZERO_TOKENS
          let terminalFailureCode: string | undefined
          let terminalFailureMessage: string | undefined

          for await (const chunk of streamIter) {
            const cType = typeof chunk.type === 'string' ? chunk.type : ''
            if (cType === 'text-delta' && typeof chunk.text === 'string') {
              accText += chunk.text
            } else if (cType === 'block-end' && isPlainRecord(chunk.block) && chunk.block.type === 'text' && typeof chunk.block.text === 'string' && accText.length === 0) {
              accText = chunk.block.text
            } else if (cType === 'usage' && isPlainRecord(chunk.usage)) {
              const totalOut = Math.max(0, Math.trunc(Number(chunk.usage.outputTokens ?? 0) || 0))
              const rawReason = Math.max(0, Math.trunc(Number(chunk.usage.reasoningTokens ?? 0) || 0))
              const reasTok = rawReason > 0 ? Math.min(totalOut, rawReason) : 0
              streamTokens = {
                input: Math.max(0, Math.trunc(Number(chunk.usage.inputTokens ?? 0) || 0)),
                output: Math.max(0, totalOut - reasTok),
                reasoning: reasTok,
                cache: {
                  read: Math.max(0, Math.trunc(Number(chunk.usage.cacheReadTokens ?? 0) || 0)),
                  write: Math.max(0, Math.trunc(Number(chunk.usage.cacheWriteTokens ?? 0) || 0)),
                },
              }
            } else if (cType === 'finish' && isPlainRecord(chunk.reason) && chunk.reason.kind === 'error' && isPlainRecord(chunk.reason.failure)) {
              terminalFailureCode = typeof chunk.reason.failure.code === 'string' ? chunk.reason.failure.code : 'ERROR'
              terminalFailureMessage = typeof chunk.reason.failure.message === 'string' ? chunk.reason.failure.message : undefined
            }
          }

          if (accText.trim().length > 0) {
            return jsonResponse({
              data: {
                text: accText.trim(),
                tokens: streamTokens,
                cost: 0,
              },
            })
          }
          if (terminalFailureMessage) {
            return jsonResponse({
              data: {
                text: terminalFailureCode === 'AUTH' || terminalFailureCode === 'NO_ADAPTER'
                  ? unconfiguredFallbackMsg
                  : `旁路快问请求失败：${terminalFailureMessage}`,
                tokens: streamTokens,
                cost: 0,
              },
            })
          }
          return jsonResponse({
            data: {
              text: '模型未返回有效文本内容。',
              tokens: streamTokens,
              cost: 0,
            },
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return jsonResponse({
            data: {
              text: `旁路快问请求异常：${message}`,
              tokens: ZERO_TOKENS,
              cost: 0,
            },
          })
        }
      }

      const nonStreamFn = llmSvc.generate ?? llmSvc.complete ?? llmSvc.chat
      try {
        const result = await nonStreamFn!(llmRequestOpts)
        const answerText = typeof result?.text === 'string'
          ? result.text.trim()
          : (typeof result?.content === 'string' ? result.content.trim() : '')
        const rawUsage = isPlainRecord(result?.usage) ? result.usage : undefined
        const usageWire: TokenUsageWire = rawUsage
          ? {
            input: Math.max(0, Math.trunc(Number(rawUsage.inputTokens ?? rawUsage.prompt_tokens ?? 0) || 0)),
            output: Math.max(0, Math.trunc(Number(rawUsage.outputTokens ?? rawUsage.completion_tokens ?? 0) || 0)),
            reasoning: Math.max(0, Math.trunc(Number(rawUsage.reasoningTokens ?? 0) || 0)),
            cache: {
              read: Math.max(0, Math.trunc(Number(rawUsage.cacheReadTokens ?? rawUsage.prompt_cache_hit_tokens ?? 0) || 0)),
              write: Math.max(0, Math.trunc(Number(rawUsage.cacheWriteTokens ?? 0) || 0)),
            },
          }
          : ZERO_TOKENS
        return jsonResponse({
          data: {
            text: answerText || '模型未返回有效文本内容。',
            tokens: usageWire,
            cost: 0,
          },
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return jsonResponse({
          data: {
            text: `旁路快问请求异常：${message}`,
            tokens: ZERO_TOKENS,
            cost: 0,
          },
        })
      }
    }

    return undefined
  }

  const attachBridgeSync = (): (() => void) => {
    let disposed = false
    let lastAgentStatus = shared.bridge.state.agentStatus
    process.once('exit', cleanupStagedInlineFiles)
    let lastObservedMutationSeq = readBridgeMutationSeq(shared.bridge)
    // Hydrate current bridge state once silently before live incremental event emission begins
    void queueBridgeSync(false, true)

    // 1. SolidJS reactive observer for zero-latency tracking of `createStore` bridge state
    const disposeSolidRoot = createRoot((dispose) => {
      createEffect(() => {
        if (disposed) return
        const st = shared.bridge.state
        // Touch reactive slices
        void st.sessionId
        void st.inspectingSubagentId
        void st.agentStatus
        void st.provider
        void st.model
        void st.reasoningEffort
        void st.collaborationMode
        void st.permissionPreset
        void st.activePreset
        void st.sessionTitle
        const transcriptLen = st.transcript.length
        void transcriptLen
        const scanStart = transcriptLen > 64 ? transcriptLen - 64 : 0
        for (let i = scanStart; i < transcriptLen; i += 1) {
          const item = st.transcript[i]
          if (!item) continue
          if (item.kind === 'user') {
            void item.text
            void item.images?.length
          } else if (item.kind === 'assistant') {
            void item.text
            void item.reasoning
            void item.streaming
            void item.interrupted
            void item.tokenTotal
            void item.images?.length
          } else if (item.kind === 'tool') {
            const status = item.card.status
            void status
            if (status !== 'completed' && status !== 'error') {
              void item.card.rawArguments
            }
            void item.card.fallbackText
            void item.card.errorReason
            void item.card.images?.length
            if (item.card.images && item.card.images.length > 0 && i >= transcriptLen - 16) {
              for (const im of item.card.images) {
                void im.hostPath
                void im.pngBytes
                void im.offloaded
              }
            }
          } else if (item.kind === 'deliverables') {
            void item.files.length
          } else if (item.kind === 'system-notice') {
            void item.text
          }
        }
        void st.fleet?.subagents.length
        void st.fleet?.todos.length
        const statusNow = st.agentStatus
        const transitionedToIdle = lastAgentStatus === 'running' && statusNow !== 'running'
        lastAgentStatus = statusNow
        lastObservedMutationSeq = readBridgeMutationSeq(shared.bridge)
        void queueBridgeSync(true, transitionedToIdle)
      })
      return dispose
    })

    // 1b. Zero-hold live assistant-stream hook for same-turn microtask flushing
    const bridgeWithStreamHook = shared.bridge as unknown as {
      onLiveStreamUpdate?: (listener: () => void) => () => void
    }
    const disposeLiveStreamHook =
      typeof bridgeWithStreamHook.onLiveStreamUpdate === 'function'
        ? bridgeWithStreamHook.onLiveStreamUpdate(() => {
            if (disposed) return
            void queueBridgeSync(true, false)
          })
        : undefined

    // 2. Lightweight unref'd poll fallback gated on `readBridgeMutationSeq(shared.bridge)` (`O(1)` skip when idle/unchanged,
    // while plain non-Solid mock bridges with `seq === 0` continue to sync automatically).
    const pollTimer = setInterval(() => {
      if (disposed) return
      const seq = readBridgeMutationSeq(shared.bridge)
      if (seq > 0 && seq === lastObservedMutationSeq) return
      lastObservedMutationSeq = seq
      void queueBridgeSync(true, false)
    }, 48)
    if (typeof (pollTimer as { unref?: () => void }).unref === 'function') {
      ;(pollTimer as { unref: () => void }).unref()
    }

    return () => {
      if (disposed) return
      disposed = true
      disposeLiveStreamHook?.()
      clearInterval(pollTimer)
      if (batchSyncTimer !== null) {
        clearTimeout(batchSyncTimer)
        batchSyncTimer = null
      }
      try {
        disposeSolidRoot()
      } catch {
        // Ignore root disposal errors
      }
      process.off('exit', cleanupStagedInlineFiles)
      for (const p of stagedInlineFiles) {
        try {
          rmSync(p, { force: true })
        } catch {
          // Ignore already-removed temporary attachment files.
        }
      }
      stagedInlineFiles.clear()
    }
  }

  shared.resolveToolStepMessageId = (
    dshSessionId: string,
    callId?: string,
    turn?: number,
    step?: number,
  ): string | undefined => {
    const wireId = resolveWireSessionId(dshSessionId || shared.bridge.state.sessionId || 'default')
    const ledger = ledgersByWireId.get(wireId)
      ?? [...ledgersByWireId.values()].find(l => l.dshId === dshSessionId)
    if (!ledger) return undefined
    if (callId !== undefined && callId.length > 0) {
      for (const tracker of ledger.stepsByKey.values()) {
        if (tracker.tools.has(callId)) return tracker.assistantMessageID
      }
    }
    if (turn !== undefined && step !== undefined) {
      const exact = ledger.stepsByKey.get(`turn:${turn}:step:${step}`)
      if (exact) return exact.assistantMessageID
    }
    let latest: StepStreamTracker | undefined
    for (const tracker of ledger.stepsByKey.values()) {
      if (!latest || tracker.turn > latest.turn || (tracker.turn === latest.turn && tracker.step >= latest.step)) {
        latest = tracker
      }
    }
    return latest?.assistantMessageID
  }

  return {
    handler,
    attachBridgeSync,
  }
}
