/**
 * OpenCode v2 Session lifecycle, prompt/inbox admission, slash commands, model/agent selection,
 * fork/revert/compaction, context inspection, and live incremental SSE transcript projection
 * (`src/dsh-adapter/session-routes.ts`).
 */
import { Buffer } from 'node:buffer'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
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
  normalizeSlashCommandName,
  OFF_HIDDEN_PROVIDERS,
  resolveTurnEndForkSeq,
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
  readonly startedAt: number
  agent: string
  model: ModelRefWire
  startedEmitted: boolean
  firstTokenEmitted: boolean
  streamedEmitted: boolean
  endedEmitted: boolean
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
}

interface SessionLedger {
  readonly wireId: string
  dshId: string
  parentID?: string
  title?: string
  agent: string
  model: ModelRefWire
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
  instructionEntries: Map<string, string>
  readonly messages: Array<Record<string, unknown>>
  readonly messageById: Map<string, Record<string, unknown>>
  readonly messageSeqById: Map<string, number>
  readonly inbox: Map<string, Record<string, unknown>>
  readonly pendingAdmissions: PendingPromptAdmission[]
  readonly userItemToMsgId: Map<string, string>
  readonly noticeItemToMsgId: Map<string, string>
  readonly stepsByKey: Map<string, StepStreamTracker>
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

const FAST_CONTROL_SLASH_COMMANDS: ReadonlySet<string> = new Set([
  'compact',
  'plan',
  'goal',
  'permission',
  'team',
  'new',
  'clear',
  'exit',
  'quit',
  'theme',
  'fork',
  'rename',
  'copy',
  'preset',
  'apikey',
  'model',
  'effort',
  'mcp',
  'import',
  'feedback',
  'export',
])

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

function extractToolMetadata(normalizedToolName: string, card: NormalizedToolCard): Record<string, unknown> {
  const meta: Record<string, unknown> = {
    dshToolName: card.toolName,
  }
  const rv = card.resultView as unknown as Record<string, unknown> | undefined
  if (rv && isPlainRecord(rv)) {
    if (typeof rv.diff === 'string' && rv.diff.length > 0) {
      meta.diff = rv.diff
    } else if (rv.kind === 'diff' && Array.isArray(rv.hunks)) {
      const file = typeof rv.path === 'string' ? rv.path : 'file'
      const hunks = (rv.hunks as Array<Record<string, unknown>>)
        .map((h) => {
          const lines = Array.isArray(h.lines) ? h.lines.map(String).join('\n') : ''
          return `@@ -${Number(h.oldStart ?? 1)},${Number(h.oldLines ?? 0)} +${Number(h.newStart ?? 1)},${Number(h.newLines ?? 0)} @@\n${lines}`
        })
        .join('\n')
      meta.diff = `--- a/${file}\n+++ b/${file}\n${hunks}\n`
    }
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

function buildTokensFromBridge(shared: DshAdapterSharedContext, stepTokenTotal?: number): TokenUsageWire {
  const meter = shared.bridge.state.contextMeter
  if (meter?.usage) {
    return {
      input: Math.max(0, Math.trunc(meter.usage.uncachedInputTokens || 0)),
      output: Math.max(0, Math.trunc(meter.usage.outputTokens || 0)),
      reasoning: 0,
      cache: {
        read: Math.max(0, Math.trunc(meter.usage.cacheReadTokens || 0)),
        write: Math.max(0, Math.trunc(meter.usage.cacheWriteTokens || 0)),
      },
    }
  }
  if (meter && meter.totalTokens > 0) {
    const input = Math.max(0, Math.trunc(meter.inputTokens ?? meter.totalTokens))
    const output = Math.max(0, Math.trunc(meter.outputTokens ?? 0))
    const cacheRead = Math.max(0, Math.trunc(meter.cachedTokens ?? 0))
    return {
      input: Math.max(0, input - cacheRead),
      output,
      reasoning: 0,
      cache: { read: cacheRead, write: 0 },
    }
  }
  if (typeof stepTokenTotal === 'number' && stepTokenTotal > 0) {
    return {
      input: Math.trunc(stepTokenTotal),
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
  let initialFreshSessionClaimed = false
  let syncingPromise: Promise<void> | null = null

  const currentBridgeModelRef = (): ModelRefWire => {
    const st = shared.bridge.state
    const providerID = st.provider || 'deepseek-official'
    const id = st.model || 'deepseek-chat'
    const effort = st.reasoningEffort
    const includeVariant = typeof effort === 'string'
      && effort.length > 0
      && (!OFF_HIDDEN_PROVIDERS.has(providerID) || effort !== 'off')
    return {
      providerID,
      id,
      ...(includeVariant ? { variant: effort } : {}),
    }
  }

  const currentBridgeAgentId = (): string => {
    const st = shared.bridge.state
    if (st.collaborationMode === 'plan') return 'plan'
    if (st.activePreset && st.activePreset !== 'default' && st.activePreset !== 'build') {
      return st.activePreset
    }
    return 'build'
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

  const preUnlockOfficeToolsForSession = (
    dshId: string,
    candidateText: string,
    skillNames: readonly string[] = [],
  ): void => {
    const referencesOffice = skillNames.some(s => s.toLowerCase() === 'office')
      || /(^|\s)\/office(?=\s|$)/iu.test(candidateText)
    if (!referencesOffice) return
    const agentsSvc = safeCtxGet<{ get?: (id: string) => unknown }>(shared.ctx, 'agents')
    const liveAgent = safeTry(() => agentsSvc?.get?.(dshId), undefined)
    safeTry(
      () => shared.ctx.emit?.(
        'tools/result' as never,
        { agent: liveAgent, name: 'skill', arguments: { name: 'office' } } as never,
        { isError: false } as never,
      ),
      undefined,
    )
  }

  const ensureLedger = (
    wireId: string,
    dshId?: string,
    seed?: Partial<Pick<SessionLedger, 'title' | 'parentID' | 'agent' | 'model' | 'createdAt' | 'updatedAt' | 'archivedAt'>>,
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
      agent: seed?.agent ?? currentBridgeAgentId(),
      model: seed?.model ?? currentBridgeModelRef(),
      createdAt: seed?.createdAt ?? now,
      updatedAt: seed?.updatedAt ?? now,
      archivedAt: seed?.archivedAt,
      deleted: false,
      tokens: ZERO_TOKENS,
      environment: {},
      instructionEntries: new Map<string, string>(),
      messages: [],
      messageById: new Map<string, Record<string, unknown>>(),
      messageSeqById: new Map<string, number>(),
      inbox: new Map<string, Record<string, unknown>>(),
      pendingAdmissions: [],
      userItemToMsgId: new Map<string, string>(),
      noticeItemToMsgId: new Map<string, string>(),
      stepsByKey: new Map<string, StepStreamTracker>(),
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
      cost: 0,
      ...(step.tokens ? { tokens: step.tokens } : {}),
      time: {
        created: step.startedAt,
        ...(step.firstTokenEmitted ? { firstToken: step.startedAt } : {}),
        ...(step.streamedEmitted ? { streamed: Date.now() } : {}),
        ...(step.endedEmitted ? { completed: Date.now() } : {}),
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

  const buildToolSuccessContent = async (
    card: NormalizedToolCard,
    matchingDeliverables: readonly PresentedDeliverableItem[],
  ): Promise<[ToolContentWire, ...ToolContentWire[]]> => {
    const items: ToolContentWire[] = []
    const textBody = card.fallbackText?.trim() ?? ''
    if (textBody.length > 0) {
      items.push({ type: 'text', text: textBody })
    }
    for (const img of card.images ?? []) {
      const filePart = await registerImageMedia(img)
      if (filePart) items.push(filePart)
    }
    for (const deliv of matchingDeliverables) {
      const filePart = await registerDeliverableMedia(deliv)
      if (filePart) items.push(filePart)
    }
    if (items.length === 0) {
      items.push({ type: 'text', text: `Completed ${card.toolName}` })
    }
    return items as [ToolContentWire, ...ToolContentWire[]]
  }

  const toSessionInfoWire = (ledger: SessionLedger): Record<string, unknown> => {
    const loc = shared.location()
    const isActiveBridgeSession = ledger.dshId === shared.bridge.state.sessionId
    const title = (isActiveBridgeSession ? shared.bridge.state.sessionTitle : undefined)
      || ledger.title
      || 'New session'
    return {
      id: ledger.wireId,
      ...(ledger.parentID ? { parentID: ledger.parentID } : {}),
      ...(ledger.fork ? { fork: ledger.fork } : {}),
      projectID: loc.project.id,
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
        directory: loc.directory,
        ...(loc.workspaceID ? { workspaceID: loc.workspaceID } : {}),
      },
      ...(ledger.metadata ? { metadata: ledger.metadata } : {}),
      ...(ledger.permissions ? { permissions: ledger.permissions } : {}),
      ...(ledger.revert ? { revert: ledger.revert } : {}),
    }
  }

  const emitSse = (type: string, data: Record<string, unknown>, explicitEventId?: string): { id: string; created: number } => {
    const id = explicitEventId ?? mintEventId()
    const created = Date.now()
    shared.sse.emit({
      id,
      created,
      type,
      location: shared.location(),
      data,
    })
    return { id, created }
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
    ledger.agent = currentBridgeAgentId()
    ledger.model = currentBridgeModelRef()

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
          version: '0.8.0',
        })
      }
    }

    const bridgeRunning = st.agentStatus === 'running'
      || st.transcript.some(it => it?.kind === 'assistant' && it.streaming)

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
      if (!tracker) {
        tracker = {
          stepKey,
          assistantMessageID: mintMessageId(),
          turn,
          step,
          startedAt: Date.now(),
          agent: ledger.agent,
          model: ledger.model,
          startedEmitted: false,
          firstTokenEmitted: false,
          streamedEmitted: false,
          endedEmitted: false,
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
      if (!tracker.startedEmitted) {
        tracker.startedEmitted = true
        upsertLedgerMessage(ledger, buildAssistantMessageObject(tracker), tracker.seq)
        if (emitEvents) {
          emitSse('session.step.started', {
            sessionID: wireSessionId,
            assistantMessageID: tracker.assistantMessageID,
            agent: tracker.agent,
            model: tracker.model,
            started: tracker.startedAt,
          })
        }
      }
      return tracker
    }

    for (const item of st.transcript) {
      if (!item) continue

      if (item.kind === 'user') {
        let msgId = ledger.userItemToMsgId.get(item.id)
        if (!msgId) {
          const matchedAdmission = ledger.pendingAdmissions.find(
            adm => adm.matchedDshItemId === undefined && adm.text.trim() === item.text.trim(),
          ) ?? ledger.pendingAdmissions.find(adm => adm.matchedDshItemId === undefined)

          if (matchedAdmission) {
            matchedAdmission.matchedDshItemId = item.id
            msgId = matchedAdmission.inboxID
            ledger.userItemToMsgId.set(item.id, msgId)
            if (item.seq !== undefined) {
              ledger.messageSeqById.set(msgId, item.seq)
            }
          } else {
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
            const userMsg: Record<string, unknown> = {
              id: msgId,
              type: 'user',
              text: item.text,
              ...(files.length > 0 ? { files } : {}),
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
        const tracker = ensureStepTracker(item.turn, item.step, item)

        if (!tracker.firstTokenEmitted && (item.reasoning.length > 0 || item.text.length > 0)) {
          tracker.firstTokenEmitted = true
          if (emitEvents) {
            emitSse('session.step.first-token', {
              sessionID: wireSessionId,
              assistantMessageID: tracker.assistantMessageID,
            })
          }
        }

        // Reasoning stream
        if (item.reasoning.length > 0) {
          if (!tracker.reasoningStarted) {
            tracker.reasoningStarted = true
            tracker.reasoningCreatedAt = Date.now()
            tracker.reasoningOrdinal = tracker.nextOrdinal++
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
            tracker.reasoningCompletedAt = Date.now()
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
            tracker.textOrdinal = tracker.nextOrdinal++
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

        if (item.tokenTotal !== undefined && item.tokenTotal > 0) {
          tracker.tokens = buildTokensFromBridge(shared, item.tokenTotal)
        }
        upsertLedgerMessage(ledger, buildAssistantMessageObject(tracker), tracker.seq)
        continue
      }

      if (item.kind === 'tool') {
        const card = item.card
        const tracker = ensureStepTracker(card.turn, card.step)
        if (!tracker.firstTokenEmitted) {
          tracker.firstTokenEmitted = true
          if (emitEvents) {
            emitSse('session.step.first-token', {
              sessionID: wireSessionId,
              assistantMessageID: tracker.assistantMessageID,
            })
          }
        }
        if (tracker.reasoningStarted && !tracker.reasoningEnded) {
          tracker.reasoningEnded = true
          tracker.reasoningCompletedAt = Date.now()
          if (emitEvents) {
            emitSse('session.reasoning.ended', {
              sessionID: wireSessionId,
              assistantMessageID: tracker.assistantMessageID,
              ordinal: tracker.reasoningOrdinal ?? 0,
              text: tracker.reasoningText,
            })
          }
        }

        const normalizedName = normalizeOpenCodeToolName(card.toolName)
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
            createdAt: Date.now(),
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
            tool.ranAt = Date.now()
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

          const meta = extractToolMetadata(tool.name, card)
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
          } else if (card.status === 'completed' && tool.terminalStatus !== 'completed') {
            const matchingDeliverables = deliverablesByCallId.get(card.callId) ?? []
            const content = await buildToolSuccessContent(card, matchingDeliverables)
            tool.terminalStatus = 'completed'
            tool.content = content
            tool.metadata = meta
            tool.completedAt = Date.now()
            if (emitEvents) {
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
            tool.completedAt = Date.now()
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
        const isCompactionBanner = /compaction checkpoint|会话历史已压缩/iu.test(item.text)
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
        ledger.noticeItemToMsgId.set(item.id, syntheticMsgId)
        upsertLedgerMessage(ledger, {
          id: syntheticMsgId,
          type: 'synthetic',
          text: item.text,
          time: { created: item.timestamp || Date.now() },
        })
        if (emitEvents) {
          emitSse(
            'session.synthetic',
            {
              sessionID: wireSessionId,
              text: item.text,
            },
            syntheticEvtId,
          )
        }
      }
    }

    // Finalize any steps whose assistant message is no longer streaming and whose tools have all settled
    for (const tracker of ledger.stepsByKey.values()) {
      if (tracker.endedEmitted) continue
      const assistantStillStreaming = st.transcript.some(
        it => it?.kind === 'assistant' && it.turn === tracker.turn && it.step === tracker.step && it.streaming,
      )
      const toolsStillActive = [...tracker.tools.values()].some(t => t.terminalStatus === undefined)
      const newerStepExists = [...ledger.stepsByKey.values()].some(
        other => other.turn > tracker.turn || (other.turn === tracker.turn && other.step > tracker.step),
      )

      if (!assistantStillStreaming && !toolsStillActive && (!bridgeRunning || newerStepExists)) {
        if (tracker.reasoningStarted && !tracker.reasoningEnded) {
          tracker.reasoningEnded = true
          tracker.reasoningCompletedAt = Date.now()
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
        if (!tracker.streamedEmitted) {
          tracker.streamedEmitted = true
          if (emitEvents) {
            emitSse('session.step.streamed', {
              sessionID: wireSessionId,
              assistantMessageID: tracker.assistantMessageID,
            })
          }
        }
        tracker.endedEmitted = true
        tracker.finish = tracker.tools.size > 0 && !tracker.textStarted ? 'tool-calls' : 'stop'
        const stepTokens = tracker.tokens ?? buildTokensFromBridge(shared)
        tracker.tokens = stepTokens
        ledger.tokens = stepTokens
        ledger.updatedAt = Date.now()
        upsertLedgerMessage(ledger, buildAssistantMessageObject(tracker), tracker.seq)

        if (emitEvents) {
          emitSse('session.step.ended', {
            sessionID: wireSessionId,
            assistantMessageID: tracker.assistantMessageID,
            finish: tracker.finish,
            cost: 0,
            tokens: stepTokens,
          })
          emitSse('session.usage.updated', {
            sessionID: wireSessionId,
            cost: 0,
            tokens: stepTokens,
          })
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
      ledger.outcome = wasInterrupted ? 'interrupted' : 'succeeded'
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
    }
  }

  const queueBridgeSync = (emitEvents = true): Promise<void> => {
    const next = (syncingPromise ?? Promise.resolve())
      .then(() => syncActiveSessionFromBridge(emitEvents))
      .catch(() => undefined)
    syncingPromise = next
    return next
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
      const persistence = safeCtxGet<{ readEvents?: (id: string) => Promise<unknown[]> }>(
        shared.ctx,
        'sessionPersistence',
      )
      if (persistence?.readEvents) {
        const evs = await persistence.readEvents(ledger.dshId).catch(() => undefined)
        if (Array.isArray(evs)) rawEvents = evs as ReadonlyArray<Record<string, unknown>>
      }
    }

    if (!rawEvents || rawEvents.length === 0) return

    for (const ev of rawEvents) {
      const type = typeof ev.type === 'string' ? ev.type : ''
      const time = typeof ev.time === 'number' ? ev.time : Date.now()
      const seq = typeof ev.seq === 'number' ? ev.seq : undefined
      const data = isPlainRecord(ev.data) ? ev.data : {}

      if (type === 'user/message') {
        const source = isPlainRecord(data.source) ? data.source : {}
        if (source.kind === 'user' && Array.isArray(data.content)) {
          const text = extractContentBlocksText(data.content as never[])
          const msgId = mintMessageId()
          upsertLedgerMessage(
            ledger,
            {
              id: msgId,
              type: 'user',
              text,
              time: { created: time },
            },
            seq,
          )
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
        if (content.length > 0) {
          const msgId = mintMessageId()
          upsertLedgerMessage(
            ledger,
            {
              id: msgId,
              type: 'assistant',
              agent: ledger.agent,
              model: ledger.model,
              content,
              finish: 'stop',
              cost: 0,
              tokens: ZERO_TOKENS,
              time: { created: time, firstToken: time, streamed: time, completed: time },
            },
            seq,
          )
        }
      } else if (type === 'compaction/summary' || type === 'compaction/checkpoint') {
        const summary = typeof data.summary === 'string' ? data.summary : 'Conversation compacted'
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
      }
    }
  }

  const collectSessionListItems = async (url: URL): Promise<Array<Record<string, unknown>>> => {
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
    matchingLedgers.sort((a, b) => (order === 'asc' ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt))

    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') || 100) || 100))
    return matchingLedgers.slice(0, limit).map(toSessionInfoWire)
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

    for (const f of rawFiles) {
      if (!isPlainRecord(f)) continue
      const mime = typeof f.mime === 'string' ? f.mime : 'application/octet-stream'
      const name = typeof f.name === 'string' ? f.name : undefined
      const source = isPlainRecord(f.source) ? f.source : { type: 'inline' }

      if (typeof f.uri === 'string' && f.uri.startsWith('media:')) {
        wireFiles.push({
          uri: f.uri,
          mime,
          ...(name ? { name } : {}),
          source,
        })
        continue
      }

      if (typeof f.data === 'string' && f.data.length > 0) {
        const bytes = new Uint8Array(Buffer.from(f.data, 'base64'))
        const hash = shared.media.registerBuffer(bytes, mime, name)
        wireFiles.push({
          data: f.data,
          uri: `media:${hash}`,
          mime,
          ...(name ? { name } : {}),
          source,
        })
        if (source.type === 'uri' && typeof source.uri === 'string') {
          const cleanPath = source.uri.startsWith('file://')
            ? decodeURIComponent(new URL(source.uri).pathname)
            : source.uri
          const rel = path.isAbsolute(cleanPath)
            ? path.relative(shared.cwd, cleanPath).split(path.sep).join('/')
            : cleanPath
          const displayTarget = rel && !rel.startsWith('..') ? rel : cleanPath
          if (mime.startsWith('image/')) {
            await shared.bridge.admitImageMentions?.(`@${cleanPath}`).catch(() => [])
          }
          mentionTokens.push(`@${displayTarget}`)
        } else {
          const baseTmp = process.env.TMPDIR || process.env.TMP || path.join(shared.cwd, '.dsh-tmp')
          const attachDir = path.resolve(baseTmp, 'dsh-inline-attachments')
          const safeFileName = (name || `attachment.${mime.split('/')[1] || 'bin'}`).replace(/[^a-zA-Z0-9._-]/gu, '_')
          const stagedPath = path.join(attachDir, `${hash.slice(0, 12)}-${safeFileName}`)
          try {
            await mkdir(attachDir, { recursive: true })
            await writeFile(stagedPath, bytes)
            if (mime.startsWith('image/')) {
              await shared.bridge.admitImageMentions?.(`@${stagedPath}`).catch(() => [])
            }
            mentionTokens.push(`@${stagedPath}`)
          } catch {
            if (name) mentionTokens.push(`@${name}`)
          }
        }
      }
    }

    return { wireFiles, mentionTokens }
  }

  const buildContextUsagePayload = (ledger: SessionLedger): Record<string, unknown> => {
    const meter = shared.bridge.state.contextMeter
    const limit = meter?.contextWindow ?? 128_000
    const measured = meter?.totalTokens ?? (
      ledger.tokens.input
      + ledger.tokens.output
      + ledger.tokens.reasoning
      + ledger.tokens.cache.read
      + ledger.tokens.cache.write
    )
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
        lastOutput: Math.max(0, Math.trunc(meter?.outputTokens ?? ledger.tokens.output)),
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
        misses: 0,
      },
      media: { count: 0, bytes: 0 },
      prompt: {
        source: meter?.pressureSource === 'measured' ? 'live' : 'estimated',
        system: sysTok > 0 ? [{ label: 'System prompt', source: 'dsh', chars: sysTok * 4, tokens: sysTok }] : [],
        tools: toolsTok > 0 ? [{ label: 'Registered tools', source: 'dsh', chars: toolsTok * 4, tokens: toolsTok }] : [],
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
    if (method === 'POST' && pathname === '/api/experimental/session/import') {
      const body = await readJsonBody(request)
      const info = isPlainRecord(body.info) ? body.info : {}
      const rawId = typeof info.id === 'string' && info.id.startsWith('ses')
        ? info.id
        : resolveWireSessionId(`imported-${Date.now()}`)
      const ledger = ensureLedger(rawId, resolveDshSessionId(rawId), {
        title: typeof info.title === 'string' ? info.title : 'Imported session',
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
      if (ledger.dshId !== shared.bridge.state.sessionId) {
        await hydrateInactiveDshSessionMessages(ledger)
      }
      return jsonResponse({
        data: {
          info: toSessionInfoWire(ledger),
          messages: [...ledger.messages],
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
      return jsonResponse({ data: buildContextUsagePayload(ledger) })
    }

    const expCtxRawMatch = method === 'GET'
      ? /^\/api\/experimental\/session\/([^/]+)\/context\/raw$/u.exec(pathname)
      : null
    if (expCtxRawMatch) {
      const wireId = decodeURIComponent(expCtxRawMatch[1] ?? '')
      await queueBridgeSync(false)
      const ledger = ensureLedger(wireId)
      const measuredPrompt = shared.bridge.state.contextMeter?.totalTokens ?? ledger.tokens.input
      return jsonResponse({
        data: {
          sessionID: ledger.wireId,
          throughSeq: ledger.messages.length,
          source: 'estimated',
          model: ledger.model,
          measuredPrompt: Math.max(0, Math.trunc(measuredPrompt)),
          parts: [],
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
        if (typeof body.value === 'string') ledger.instructionEntries.set(entryKey, body.value)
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
          const targetDsh = resolveDshSessionId(wireId) || shared.bridge.state.sessionId
          preUnlockOfficeToolsForSession(targetDsh, `/${skillId}`, [skillId])
          void shared.bridge.submitInput(`/${skillId}`).catch(() => undefined).finally(() => {
            void queueBridgeSync(true)
          })
        }
      }
      void wireId
      return empty204()
    }

    // 2. Collection & active endpoints (`/api/session`, `/api/session/active`)
    if (pathname === '/api/session' || pathname === '/session') {
      if (method === 'GET') {
        const list = await collectSessionListItems(url)
        if (pathname === '/session') return jsonResponse(list)
        return jsonResponse({
          data: list,
          cursor: { next: null },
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
          const requestedAgent = body.agent.trim()
          if (requestedAgent === 'plan') {
            await shared.bridge.setCollaborationMode?.('plan')
          } else if (requestedAgent === 'build') {
            await shared.bridge.setCollaborationMode?.('followup')
          } else {
            await shared.bridge.setAgentPreset?.(requestedAgent)
          }
        }

        if (isPlainRecord(body.model) && typeof body.model.providerID === 'string' && typeof body.model.id === 'string') {
          const variant = typeof body.model.variant === 'string' ? body.model.variant : null
          await shared.bridge.selectModel(body.model.providerID, body.model.id, variant)
        }

        if (typeof body.title === 'string' && body.title.trim().length > 0) {
          await shared.bridge.renameSession?.(targetDshId, body.title.trim()).catch(() => undefined)
        }

        const ledger = ensureLedger(wireId, targetDshId, {
          title: typeof body.title === 'string' ? body.title : shared.bridge.state.sessionTitle,
          parentID: typeof body.parentID === 'string' ? body.parentID : undefined,
          agent: typeof body.agent === 'string' ? body.agent : currentBridgeAgentId(),
          model: isPlainRecord(body.model) && typeof body.model.providerID === 'string' && typeof body.model.id === 'string'
            ? {
              providerID: body.model.providerID,
              id: body.model.id,
              ...(typeof body.model.variant === 'string' ? { variant: body.model.variant } : {}),
            }
            : currentBridgeModelRef(),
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
          version: '0.8.0',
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

    // Only match `/api/session/:sessionID...` from here down; delegate `/permission` and `/form`
    // and `/shell` sub-routes if handled by T-07 (`POST /api/session/:id/shell` is owned by T-07,
    // `/permission` & `/form` are owned by T-07/T-08!).
    if (!pathname.startsWith('/api/session/')) {
      return undefined
    }

    const tail = pathname.slice('/api/session/'.length)
    const segments = tail.split('/').map(s => decodeURIComponent(s))
    const wireSessionId = segments[0] ?? ''
    if (!wireSessionId || wireSessionId === 'active') return undefined

    const subRoute = segments.slice(1).join('/')
    // Leave `permission`, `form`, and `shell` sub-routes to sibling handlers (`T-07` / `T-08`)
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
          ledger.title = nextTitle
          await shared.bridge.renameSession?.(dshSessionId, nextTitle).catch(() => undefined)
          emitSse('session.renamed', { sessionID: wireSessionId, title: nextTitle })
        }
        if (typeof body.archived === 'boolean') {
          await shared.bridge.archiveSession?.(dshSessionId, body.archived).catch(() => undefined)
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
        ledger.deleted = true
        await shared.bridge.archiveSession?.(dshSessionId, true).catch(() => undefined)
        emitSse('session.deleted', { sessionID: wireSessionId })
        return empty204()
      }
    }

    // `POST /api/session/:id/agent`
    if (method === 'POST' && subRoute === 'agent') {
      const body = await readJsonBody(request)
      const nextAgent = typeof body.agent === 'string' && body.agent.trim().length > 0
        ? body.agent.trim()
        : 'build'
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const previous = ledger.agent
      ledger.agent = nextAgent
      ledger.updatedAt = Date.now()

      if (nextAgent === 'plan') {
        await shared.bridge.setCollaborationMode?.('plan')
      } else if (nextAgent === 'build') {
        await shared.bridge.setCollaborationMode?.('followup')
      } else {
        await shared.bridge.setCollaborationMode?.('followup')
        await shared.bridge.setAgentPreset?.(nextAgent)
      }

      const { id: evtId, created } = emitSse('session.agent.selected', {
        sessionID: wireSessionId,
        agent: nextAgent,
        ...(previous ? { previous } : {}),
      })
      upsertLedgerMessage(ledger, {
        id: messageIdFromEventId(evtId),
        type: 'agent-switched',
        agent: nextAgent,
        ...(previous ? { previous } : {}),
        time: { created },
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
      const variant = typeof modelPayload.variant === 'string' && modelPayload.variant.trim().length > 0
        ? modelPayload.variant.trim()
        : undefined

      const ledger = ensureLedger(wireSessionId, dshSessionId)
      const previous = { ...ledger.model }
      const nextModel: ModelRefWire = {
        providerID,
        id: modelID,
        ...(variant ? { variant } : {}),
      }
      ledger.model = nextModel
      ledger.updatedAt = Date.now()

      await shared.bridge.selectModel(providerID, modelID, variant ?? null)
      if (variant !== undefined) {
        await shared.bridge.setReasoningEffort?.(variant).catch(() => undefined)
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
      const directory = typeof body.directory === 'string' && body.directory.trim().length > 0
        ? path.resolve(body.directory.trim())
        : shared.location().directory
      const loc = shared.location()
      emitSse('session.moved', {
        sessionID: wireSessionId,
        location: { directory },
        projectID: loc.project.id,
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
      await ensureMountedIfRootSession()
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

      if (typeof body.agent === 'string' && body.agent.trim().length > 0 && body.agent !== ledger.agent) {
        ledger.agent = body.agent.trim()
        if (ledger.agent === 'plan') await shared.bridge.setCollaborationMode?.('plan')
        else if (ledger.agent === 'build') await shared.bridge.setCollaborationMode?.('followup')
      }
      if (isPlainRecord(body.model) && typeof body.model.providerID === 'string' && typeof body.model.id === 'string') {
        const variant = typeof body.model.variant === 'string' ? body.model.variant : null
        ledger.model = {
          providerID: body.model.providerID,
          id: body.model.id,
          ...(variant ? { variant } : {}),
        }
        await shared.bridge.selectModel(body.model.providerID, body.model.id, variant)
      }

      const skillNames = extractRequestedSkillNames(body.skills)
      const { wireFiles, mentionTokens } = await admitBase64PromptFiles(body.files)
      const textWithMentions = mentionTokens.length > 0
        ? `${mentionTokens.join(' ')} ${rawText}`.trim()
        : rawText
      const outboundText = prependMissingSkillTokens(textWithMentions, skillNames)
      preUnlockOfficeToolsForSession(dshSessionId, outboundText, skillNames)

      const createdAt = Date.now()
      const payload: Record<string, unknown> = {
        text: rawText,
        ...(wireFiles.length > 0 ? { files: wireFiles } : {}),
        ...(Array.isArray(body.agents) ? { agents: body.agents } : {}),
        ...(Array.isArray(body.skills) ? { skills: body.skills } : {}),
        ...(isPlainRecord(body.metadata) ? { metadata: body.metadata } : {}),
      }

      const inboxItem: Record<string, unknown> = {
        id: inboxID,
        sessionID: wireSessionId,
        type: 'user',
        delivery,
        payload,
        time: { created: createdAt },
      }

      // Idempotent per client-minted inboxID
      if (!ledger.messageById.has(inboxID)) {
        ledger.pendingAdmissions.push({
          inboxID,
          text: outboundText,
          delivery,
          createdAt,
        })
        upsertLedgerMessage(ledger, {
          id: inboxID,
          type: 'user',
          text: rawText,
          ...(wireFiles.length > 0 ? { files: wireFiles } : {}),
          ...(Array.isArray(body.agents) ? { agents: body.agents } : {}),
          ...(Array.isArray(body.skills) ? { skills: body.skills } : {}),
          ...(isPlainRecord(body.metadata) ? { metadata: body.metadata } : {}),
          time: { created: createdAt },
        })
        ledger.inbox.set(inboxID, inboxItem)

        emitSse('session.inbox.enqueued', {
          sessionID: wireSessionId,
          inboxID,
          item: {
            type: 'user',
            delivery,
            payload,
          },
        })
      }

      ledger.inbox.delete(inboxID)
      emitSse('session.inbox.delivered', {
        sessionID: wireSessionId,
        inboxID,
      })

      const dshMode: 'followup' | 'steer' = delivery === 'steer' && shared.bridge.state.agentStatus === 'running'
        ? 'steer'
        : 'followup'

      if (isSubagentSession && typeof shared.bridge.steerSubagent === 'function') {
        void shared.bridge.steerSubagent(dshSessionId, outboundText).finally(() => {
          void queueBridgeSync(true)
        })
      } else {
        void shared.bridge.submitInput(outboundText, dshMode).finally(() => {
          void queueBridgeSync(true)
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
        void shared.bridge.submitInput(text, delivery === 'steer' ? 'steer' : 'followup').finally(() => {
          void queueBridgeSync(true)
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

      const isDiscoveredSkill = normalized === 'office'
        || (shared.bridge.state.fleet?.skills ?? []).some(s => s.name.trim().toLowerCase() === normalized.toLowerCase())
      const isPlanWithPrompt = normalized === 'plan'
        && !['', 'on', 'off', 'toggle'].includes(argsText.toLowerCase())
      const isAsyncPromptCommand = isDiscoveredSkill
        || isPlanWithPrompt
        || !FAST_CONTROL_SLASH_COMMANDS.has(normalized.toLowerCase())

      if (isAsyncPromptCommand) {
        if (isPlanWithPrompt && shared.bridge.state.collaborationMode !== 'plan') {
          await shared.bridge.setCollaborationMode?.('plan')
          const previous = ledger.agent
          ledger.agent = 'plan'
          const { id: evtId, created } = emitSse('session.agent.selected', {
            sessionID: wireSessionId,
            agent: 'plan',
            previous,
          })
          upsertLedgerMessage(ledger, {
            id: messageIdFromEventId(evtId),
            type: 'agent-switched',
            agent: 'plan',
            previous,
            time: { created },
          })
        }

        preUnlockOfficeToolsForSession(dshSessionId, slashLine, [normalized, ...skillNames])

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
        void shared.bridge.submitInput(slashLine, dshMode).catch(() => undefined).finally(() => {
          void queueBridgeSync(true)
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
        const summaryText = shared.bridge.state.statusMessage?.trim() || 'Conversation compacted'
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
        const nextAgent = nowPlan ? 'plan' : 'build'
        const previous = ledger.agent
        ledger.agent = nextAgent
        const { id: evtId, created } = emitSse('session.agent.selected', {
          sessionID: wireSessionId,
          agent: nextAgent,
          previous,
        })
        upsertLedgerMessage(ledger, {
          id: messageIdFromEventId(evtId),
          type: 'agent-switched',
          agent: nextAgent,
          previous,
          time: { created },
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
            boot: 'dsh-v080',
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

      const forkedDshId = await shared.bridge.forkSession?.(dshSessionId, atSeq).catch(() => null)
      const resolvedForkDshId = forkedDshId || `${dshSessionId}-fork-${Date.now()}`
      const forkedWireId = resolveWireSessionId(resolvedForkDshId)
      const boundaryObj = boundaryMsgId
        ? {
          type: (typeof body.before === 'string' ? 'before' : 'through') as 'before' | 'through',
          messageID: boundaryMsgId,
        }
        : undefined

      const forkedLedger = ensureLedger(forkedWireId, resolvedForkDshId, {
        title: `${sourceLedger.title || 'Session'} (fork)`,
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
        version: '0.8.0',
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
          const summary = shared.bridge.state.statusMessage?.trim() || 'Conversation compacted'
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
        if (cutIdx !== -1) {
          const removed = ledger.messages.splice(cutIdx)
          for (const item of removed) {
            if (typeof item.id === 'string') ledger.messageById.delete(item.id)
          }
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

    // `GET / PATCH / DELETE /api/session/:id/inbox...`
    if (subRoute === 'inbox' && method === 'GET') {
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      return jsonResponse({ data: [...ledger.inbox.values()] })
    }

    if (segments[1] === 'inbox' && segments.length === 3) {
      const inboxID = segments[2] ?? ''
      const ledger = ensureLedger(wireSessionId, dshSessionId)
      if (method === 'PATCH') {
        const body = await readJsonBody(request)
        const delivery: 'steer' | 'queue' = body.delivery === 'queue' ? 'queue' : 'steer'
        const existing = ledger.inbox.get(inboxID)
        if (existing) {
          ledger.inbox.set(inboxID, { ...existing, delivery })
        }
        emitSse('session.inbox.delivery.changed', {
          sessionID: wireSessionId,
          inboxID,
          delivery,
        })
        return empty204()
      }
      if (method === 'DELETE') {
        ledger.inbox.delete(inboxID)
        emitSse('session.inbox.cancelled', {
          sessionID: wireSessionId,
          inboxID,
        })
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
      const prompt = typeof body.prompt === 'string' ? body.prompt : ''
      return jsonResponse({ data: { text: prompt } })
    }

    return undefined
  }

  const attachBridgeSync = (): (() => void) => {
    let disposed = false
    // Hydrate current bridge state once silently before live incremental event emission begins
    void queueBridgeSync(false)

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
        void st.sessionTitle
        void st.transcript.length
        for (const item of st.transcript) {
          if (!item) continue
          if (item.kind === 'assistant') {
            void item.text
            void item.reasoning
            void item.streaming
            void item.interrupted
            void item.tokenTotal
          } else if (item.kind === 'tool') {
            void item.card.status
            void item.card.rawArguments
            void item.card.fallbackText
            void item.card.errorReason
          }
        }
        void st.fleet?.subagents.length
        void st.fleet?.todos.length
        void queueBridgeSync(true)
      })
      return dispose
    })

    // 2. Lightweight unref'd poll fallback so plain non-Solid mock `CordisTuiBridge` harnesses
    // in headless tests also emit full incremental SSE streams automatically.
    const pollTimer = setInterval(() => {
      if (disposed) return
      void queueBridgeSync(true)
    }, 30)
    if (typeof (pollTimer as { unref?: () => void }).unref === 'function') {
      ;(pollTimer as { unref: () => void }).unref()
    }

    return () => {
      if (disposed) return
      disposed = true
      clearInterval(pollTimer)
      try {
        disposeSolidRoot()
      } catch {
        // Ignore root disposal errors
      }
    }
  }

  return {
    handler,
    attachBridgeSync,
  }
}
