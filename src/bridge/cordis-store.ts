/**
 * Layer 2 (`bridge`): Unified reactive Solid store bridging `deepseek-harness` Cordis services,
 * multi-session lifecycle (switch/new/fork/rename/archive/pin/search), `L1` FIFO drawer queue,
 * single-slot `L2` modal arbiter, `3000 ms` `Transient` pure-text toast, persistent `inlineErrors`,
 * terminal image/file attachment hydration, `workflow/*` tracking, and slash/`!shell` routing.
 */
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Entry } from '@deepseek-ai/cordis-plugin-loader'
import { installModelSelection, type Agent, type AgentHandle, type AssistantStreamFrame, type ModelSelection } from '@deepseek-ai/dsh-agent'
import type { AgentDefaultModelConfig } from '@deepseek-ai/dsh-agent-default-model'
import type { AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import { JobId, type JobRegistry } from '@deepseek-ai/dsh-jobs'
import {
  assistantStreamFirstTokenTime,
  createUserMessage,
  lastAssistantStreamChunk,
  type AssistantStreamRecord,
  type ContentBlock,
  type LlmRuntime,
  type ReasoningEffortId,
  type TokenUsage,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import type { MessageFeedbackService } from '@deepseek-ai/dsh-message-feedback'
import { SessionId, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import {
  DEFAULT_SESSION_LOG_COMPRESSION_LEVEL, formatSessionMarkdown, readSessionLogText,
  serializeSessionLog, sessionLogExportDeps, sessionLogZipFilename, streamSessionLogZip,
  type SessionLogExportReady,
} from '@deepseek-ai/dsh-session-log-export'
import type { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type SkillRegistry from '@deepseek-ai/dsh-skill'
import type { ToolDefinition, ToolResult } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import { UserQuestionError, type AskUserQuestionAnswer, type AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { createStore, reconcile, unwrap } from 'solid-js/store'
import type {
  ActiveDialogKind, CollaborationMode, CordisTuiBridge, DshTuiPluginConfig, FileMentionSuggestion,
  ImagePreviewEntry, InlineErrorScope, L1InlineDrawerItem, ModalRouteTarget, ModelOptionItem, NormalizedToolCard,
  PendingApprovalItem, PendingPlanReviewItem, PendingUserQuestionItem, PluginConfigFormEntry,
  PluginMarketRow, PromptDeliveryMode, SessionSummaryItem, SkillCatalogRow, TerminalAdaptationState, ThemeModeName,
  ThemeName, TodoRowView, TranscriptImageItem, TranscriptItem, TransientToastItem, TuiStartupOptions,
  TuiStoreState, UiLocale, WorkflowRunRow, WorkspaceChangedFileRow, WorkspaceFileDiffView,
} from '../types.ts'
import {
  computeTokenTotal, detectLspAvailability, detectTerminalAdaptation, errorMessageText,
  extractContentBlocksText, extractFileBlocks, extractImageBlocks, extractReasoningText,
  firstHeadingOf, hasGuiDisplay, inspectLivePluginConfigs, isPlainRecord, normalizeToolCallView,
  normalizeToolResultView, resolvePlainTuiConfig, safeCtxGet, safeTry, thawForStore, tryParseRawArgs,
} from './adaptive-schema.ts'
import {
  applyCollaborationModeToHost, archiveSessionAction, authorizeMcpServerAction, buildLiveDefaultAgentOptions,
  buildMergedCommands, classifyToolSemantics, collectFleetSnapshot, collectModelCatalogResult, collectPermissionPresetOptions, invalidateFleetSnapshotCache,
  collectRecentSessions, computeContextMeterView, createEmptyFleetSnapshot, cycleModelReasoningEffort,
  discoverAgentPresets, filterAndRankModels, forkSessionAction, formatCanonicalSessionMention,
  importDeepseekChatArchiveAction, inspectModelCapabilities, installMarketPluginAction, installPluginBundleAction,
  interruptSubagentAction, killBackgroundJobAction, loadWorkspaceFileDiffAction, manageScheduleTaskAction,
  normalizeSlashCommandName, parsePresentedDeliverableFiles, pauseResumeGoalAction,
  pinSessionAction, queryWorkspaceFileMentions, removePluginBundleAction, renameSessionAction,
  resolveEffectiveCollaborationMode, restartMcpServerAction, savePluginConfigFieldOnHost, searchPluginMarketAction,
  searchSessionsAction, selectAgentPresetAction, setAgentTeamEnabledAction, setModelReasoningEffort,
  setPluginBundleEnabledAction, setPluginMarketIndexesAction, steerSubagentAction, submitMessageFeedbackAction,
  THEME_REGISTRY, triggerActionCardAction, type FleetActionOutcome, type ForkedSessionOutcome, type SubagentSettlementRecord,
} from './fleet-bridge.ts'
import {
  createHostServicesController, createInitialAccountSnapshot, extractImageMentionTokens,
  type HostServicesController, looksLikeLoopbackOAuthCallback, resolveSlashModalRoute, resolveWebServerOrigin,
} from './host-services.ts'

export { looksLikeLoopbackOAuthCallback } from './host-services.ts'

export interface BridgeStepUsage {
  readonly input: number
  readonly output: number
  readonly reasoning: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

export interface BridgeStepRetryTelemetry {
  readonly attempt: number
  readonly at: number
  readonly message: string
  readonly type: string
}

export interface BridgeErrorTelemetry {
  readonly turn: number
  readonly step?: number
  readonly code?: string
  readonly status?: number
  readonly type: string
  readonly message: string
  readonly retryAfterMs?: number
  readonly timestamp: number
}

export interface BridgeStepTelemetry {
  readonly startedAt?: number
  readonly firstTokenAt?: number
  readonly streamedAt?: number
  readonly usage?: BridgeStepUsage
  readonly retry?: BridgeStepRetryTelemetry
  readonly error?: BridgeErrorTelemetry
  readonly abandoned?: boolean
}

interface MutableStepTelemetry {
  startedAt?: number
  firstTokenAt?: number
  streamedAt?: number
  usage?: BridgeStepUsage
  retry?: BridgeStepRetryTelemetry
  error?: BridgeErrorTelemetry
  abandoned?: boolean
}

interface BridgeInternalTelemetry {
  readonly getSessionId: () => string
  readonly getMutationSeq: () => number
  readonly stepTelemetryByKey: Map<string, MutableStepTelemetry>
  readonly getLastTurnError: () => BridgeErrorTelemetry | undefined
  readonly isMessageClaimed: (dshMessageId: string) => boolean
  readonly getClaimedMessageIds: () => ReadonlySet<string>
}

const BRIDGE_TELEMETRY = new WeakMap<CordisTuiBridge, BridgeInternalTelemetry>()
const MAX_STEP_TELEMETRY_ENTRIES = 1024

export function formatFriendlyBridgeError(
  rawMessage: string,
  extra?: { readonly code?: string; readonly status?: number; readonly retryAfterMs?: number },
): { readonly type: string; readonly message: string; readonly status?: number; readonly code?: string; readonly retryAfterMs?: number } {
  const cleanRaw = rawMessage.trim()
  const lower = cleanRaw.toLowerCase()
  const status = extra?.status
  const code = extra?.code
  const retryAfterMs = extra?.retryAfterMs
  const suffix = cleanRaw.length > 0 ? `（原始信息：${cleanRaw}）` : ''
  const commonExtra = {
    ...(status !== undefined ? { status } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  }
  if (status === 402 || /\b402\b/.test(cleanRaw) || lower.includes('insufficient balance') || lower.includes('insufficient_balance')) {
    return {
      type: 'provider.insufficient-balance',
      message: `账户余额不足（HTTP 402），请输入 /balance 查询余额或通过 /account 切换密钥${suffix}`,
      ...commonExtra,
      status: status ?? 402,
    }
  }
  if (status === 401 || /\b401\b/.test(cleanRaw) || lower.includes('invalid api key') || lower.includes('unauthorized') || lower.includes('authentication')) {
    return {
      type: 'provider.auth-error',
      message: `鉴权失败 (HTTP 401)：API 密钥无效或已失效，请输入 /account 检查密钥配置${suffix}`,
      ...commonExtra,
      status: status ?? 401,
    }
  }
  if (status === 429 || /\b429\b/.test(cleanRaw) || lower.includes('rate limit') || lower.includes('too many requests')) {
    return {
      type: 'provider.rate-limit',
      message: `请求过于频繁或并发超限 (HTTP 429)，请稍后重试${suffix}`,
      ...commonExtra,
      status: status ?? 429,
    }
  }
  if (
    lower.includes('etimedout')
    || lower.includes('timeout')
    || lower.includes('timed out')
    || code === 'ETIMEDOUT'
    || code === 'ABORT_ERR'
    || (lower.includes('aborterror') && !lower.includes('user'))
  ) {
    return {
      type: 'provider.timeout',
      message: `模型响应或网络连接超时，请重试或检查网络状态${suffix}`,
      ...commonExtra,
    }
  }
  if (status === 500 || /\b500\b/.test(cleanRaw) || lower.includes('internal server error')) {
    return {
      type: 'provider.server-error',
      message: `服务端内部错误 (HTTP 500)，请稍后重试${suffix}`,
      ...commonExtra,
      status: status ?? 500,
    }
  }
  if (
    status === 503
    || /\b503\b/.test(cleanRaw)
    || lower.includes('service unavailable')
    || lower.includes('overloaded')
    || lower.includes('server busy')
  ) {
    return {
      type: 'provider.service-unavailable',
      message: `服务当前繁忙或暂不可用 (HTTP 503)，系统将自动重试或请稍后再试${suffix}`,
      ...commonExtra,
      status: status ?? 503,
    }
  }
  return {
    type: 'provider.error',
    message: cleanRaw.length > 0 ? cleanRaw : '模型请求失败，请稍后重试',
    ...commonExtra,
  }
}

export function readBridgeStepTelemetry(
  bridge: CordisTuiBridge,
  turn: number,
  step: number,
): BridgeStepTelemetry | undefined {
  const entry = BRIDGE_TELEMETRY.get(bridge)
  if (entry === undefined) return undefined
  const sid = entry.getSessionId() || bridge.state.sessionId
  return entry.stepTelemetryByKey.get(`${sid}:${String(turn)}:${String(step)}`)
}

export function readBridgeTurnError(bridge: CordisTuiBridge): BridgeErrorTelemetry | undefined {
  return BRIDGE_TELEMETRY.get(bridge)?.getLastTurnError()
}

export function isBridgeMessageClaimed(bridge: CordisTuiBridge, dshMessageId: string): boolean {
  return BRIDGE_TELEMETRY.get(bridge)?.isMessageClaimed(dshMessageId) ?? false
}

export function getBridgeClaimedMessageIds(bridge: CordisTuiBridge): ReadonlySet<string> {
  return BRIDGE_TELEMETRY.get(bridge)?.getClaimedMessageIds() ?? new Set<string>()
}

export function readBridgeMutationSeq(bridge: CordisTuiBridge): number {
  return BRIDGE_TELEMETRY.get(bridge)?.getMutationSeq() ?? 0
}

export interface CreateCordisTuiBridgeOptions {
  ctx: Context; startup: TuiStartupOptions; config?: DshTuiPluginConfig; isSshSession?: boolean
  openExternalUrl?: (url: string) => Promise<boolean> | boolean | void
  writeOsc52?: (sequence: string) => void; runSystemClipboard?: (text: string) => Promise<boolean>
}

type MutableTuiStoreState = {
  -readonly [K in keyof TuiStoreState]: TuiStoreState[K] extends readonly (infer U)[]
    ? U[] : TuiStoreState[K] extends Readonly<Record<string, unknown>> ? Record<string, unknown> : TuiStoreState[K]
}

const [DEFAULT_MAX_TRANSCRIPT_ITEMS, DEFAULT_TOAST_DURATION_MS, MAX_PROMPT_HISTORY, MAX_WORKFLOW_LOGS] = [400, 3000, 100, 50]
const LIVE_PROJECTION_COALESCE_MS = 24
const VALID_THEME_NAMES: ReadonlySet<string> = new Set<string>(
  THEME_REGISTRY.map(entry => entry.id),
)

function readFiniteNumberField(rec: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const val = rec[key]
    if (typeof val === 'number' && Number.isFinite(val)) return val
  }
  return undefined
}

function splitStepUsage(rawUsage: unknown): BridgeStepUsage | undefined {
  if (!isPlainRecord(rawUsage)) return undefined
  const hasExplicitInput = readFiniteNumberField(rawUsage, 'inputTokens') !== undefined
  const promptCacheMiss = readFiniteNumberField(rawUsage, 'prompt_cache_miss_tokens')
  const promptTokens = readFiniteNumberField(rawUsage, 'prompt_tokens')
  const rawCacheRead = readFiniteNumberField(rawUsage, 'cacheReadTokens', 'prompt_cache_hit_tokens')
  const rawCacheWrite = readFiniteNumberField(rawUsage, 'cacheWriteTokens', 'cache_creation_input_tokens')
  const rawOut = readFiniteNumberField(rawUsage, 'outputTokens', 'completion_tokens')
  const rawReason = readFiniteNumberField(rawUsage, 'reasoningTokens', 'reasoning_tokens')
  const hasAnyField =
    hasExplicitInput
    || promptCacheMiss !== undefined
    || promptTokens !== undefined
    || rawOut !== undefined
    || rawReason !== undefined
    || rawCacheRead !== undefined
    || rawCacheWrite !== undefined
  if (!hasAnyField) return undefined
  const cacheRead = Math.max(0, Math.trunc(rawCacheRead ?? 0))
  const cacheWrite = Math.max(0, Math.trunc(rawCacheWrite ?? 0))
  let rawIn: number
  if (hasExplicitInput) {
    rawIn = readFiniteNumberField(rawUsage, 'inputTokens') ?? 0
  } else if (promptCacheMiss !== undefined) {
    rawIn = promptCacheMiss
  } else if (promptTokens !== undefined) {
    // Avoid double-counting cached prompt tokens when only prompt_tokens + prompt_cache_hit_tokens are provided
    rawIn = Math.max(0, promptTokens - (rawCacheRead !== undefined ? cacheRead : 0))
  } else {
    rawIn = 0
  }
  const input = Math.max(0, Math.trunc(rawIn))
  const totalOut = Math.max(0, Math.trunc(rawOut ?? 0))
  const reasoning = (rawReason ?? 0) > 0 ? Math.min(totalOut, Math.trunc(rawReason ?? 0)) : 0
  const output = Math.max(0, totalOut - reasoning)
  return { input, output, reasoning, cacheRead, cacheWrite }
}

function safeLastStreamUsage(stream: unknown): TokenUsage | undefined {
  if (!Array.isArray(stream)) return undefined
  return safeTry(
    () => lastAssistantStreamChunk(stream as readonly AssistantStreamRecord[], 'usage')?.usage,
    undefined,
  )
}

function safeStreamFirstTokenTime(stream: unknown): number | undefined {
  if (!Array.isArray(stream)) return undefined
  const t = safeTry(
    () => assistantStreamFirstTokenTime(stream as readonly AssistantStreamRecord[]),
    undefined,
  )
  return typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : undefined
}

function extractImagesWithSyncHostPath(
  ctx: Context,
  rawBlocks: readonly ContentBlock[],
): TranscriptImageItem[] {
  const extracted = extractImageBlocks(rawBlocks)
  if (extracted.length === 0) return []
  const attachments = safeCtxGet<{ imageHostPath?: (ref: unknown) => string | undefined }>(ctx, 'attachments')
  const refById = new Map<string, unknown>()
  if (attachments !== undefined && typeof attachments.imageHostPath === 'function') {
    for (const block of rawBlocks) {
      const raw = block as unknown
      if (isPlainRecord(raw) && raw.type === 'image' && isPlainRecord(raw.attachment) && typeof raw.attachment.attachmentId === 'string') {
        refById.set(raw.attachment.attachmentId, raw.attachment)
      }
    }
  }
  return extracted.map((img) => {
    if (img.offloaded === true) return toOffloadedTranscriptImage(img)
    if (img.hostPath !== undefined || attachments === undefined || typeof attachments.imageHostPath !== 'function') {
      return img
    }
    const fallbackRef = {
      attachmentId: brandString(img.id),
      mediaType:
        img.mediaType === 'image/png' ||
        img.mediaType === 'image/jpeg' ||
        img.mediaType === 'image/webp' ||
        img.mediaType === 'image/gif'
          ? img.mediaType
          : 'image/png',
      bytes: img.bytes ?? 0,
      width: img.width ?? 1,
      height: img.height ?? 1,
      ...(img.name !== undefined ? { name: img.name } : {}),
    }
    const ref = refById.get(img.id) ?? fallbackRef
    const resolvedPath = safeTry(() => attachments.imageHostPath!(ref), undefined)
    return typeof resolvedPath === 'string' && resolvedPath.length > 0
      ? { ...img, hostPath: resolvedPath }
      : img
  })
}

function toLegacyBridgeTheme(raw: string | undefined): ThemeName {
  if (!raw || raw === 'deepseek') return 'opencode'
  return VALID_THEME_NAMES.has(raw as ThemeName) ? (raw as ThemeName) : 'opencode'
}
const DIALOG_SLASH_ROUTES: Readonly<Record<string, ActiveDialogKind>> = {
  login: 'account', account: 'account', plugins: 'plugins', market: 'plugins', settings: 'settings',
  skills: 'skills', jobs: 'tasks', tasks: 'tasks', team: 'tasks', schedule: 'tasks',
  changes: 'changes', sessions: 'sessions', timeline: 'sessions',
  status: 'status', context: 'status', stats: 'status', help: 'help',
}

interface LiveStreamAccumulator {
  readonly attemptId: string; readonly turn: number; readonly step: number; text: string; reasoning: string; tokenTotal?: number
  readonly toolCallsByIndex: Map<number, { callId: string; name: string; rawArgs: string }>
}

interface WorkflowDedupState {
  readonly startedKeys: Set<string>
  readonly endedKeys: Set<string>
  readonly seqByChildId: Map<string, string>
  unkeyedWorkflowStarts: number
  unkeyedToolStarts: number
  unkeyedWorkflowEnds: number
  unkeyedToolEnds: number
}

const getInjectedSessionProjections = (ctx: Context): SessionProjectionRegistry | undefined =>
  safeCtxGet<SessionProjectionRegistry>(ctx, 'sessionProjections') ?? safeTry(() => ctx.sessionProjections, undefined)
const mintFreshSessionId = (): SessionId => SessionId(`tui-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`)
const safeResolveTool = (ctx: Context, agent: Agent, name: string): ToolDefinition | undefined => safeTry(() => ctx.tools.get(name, agent), undefined)
function listRegisteredToolNames(ctx: Context, agent: Agent): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const pushName = (raw: unknown): void => {
    if (typeof raw === 'string' && raw.trim().length > 0 && !seen.has(raw)) {
      seen.add(raw)
      out.push(raw)
    }
  }
  for (const def of safeTry(() => ctx.tools?.getAll?.(agent) ?? [], [])) pushName(def?.name)
  const decls = safeTry(
    () => (ctx.tools as unknown as { declarations?: (a: Agent) => ReadonlyArray<{ name?: string }> })?.declarations?.(agent) ?? [],
    [],
  )
  for (const d of decls) pushName(d?.name)
  return out
}
const safeListToolNames = listRegisteredToolNames

function resolveCanonicalClientTimeZone(): string {
  try {
    const raw = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof raw === 'string' && raw.trim().length > 0) {
      const canonical = new Intl.DateTimeFormat('en-US', { timeZone: raw.trim() }).resolvedOptions().timeZone
      if (canonical === 'UTC' || /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/u.test(canonical)) {
        return canonical
      }
    }
  } catch {
    // Fall back to canonical UTC when runtime Intl timeZone cannot be resolved.
  }
  return 'UTC'
}
const safeReadLastTurn = (ctx: Context, session: Session): number =>
  safeTry(() => (typeof ctx.agents.turnBoundaryOf === 'function' ? ctx.agents.turnBoundaryOf(session).lastTurn : 0), 0)
const safeReadOpenTurn = (ctx: Context, session: Session | undefined): boolean =>
  session !== undefined && safeTry(
    () => typeof ctx.agents?.turnBoundaryOf === 'function' && ctx.agents.turnBoundaryOf(session).openTurnStartSeq !== null,
    false,
  )
const safeReadProjections = (projectionsSvc: SessionProjectionRegistry | undefined, session: Session): Record<string, unknown> =>
  projectionsSvc !== undefined && typeof projectionsSvc.getProjections === 'function'
    ? safeTry(() => thawForStore({ ...(projectionsSvc.getProjections(session).values as Record<string, unknown>) }), {}) : {}

function toOffloadedTranscriptImage(img: TranscriptImageItem): TranscriptImageItem {
  return {
    id: img.id,
    name: img.name,
    mediaType: img.mediaType,
    ...(img.bytes !== undefined ? { bytes: img.bytes } : {}),
    ...(img.width !== undefined ? { width: img.width } : {}),
    ...(img.height !== undefined ? { height: img.height } : {}),
    offloaded: true,
  }
}

function mergeImageItemsWithExisting(
  extracted: readonly TranscriptImageItem[],
  existing: readonly TranscriptImageItem[] | undefined,
): TranscriptImageItem[] {
  if (existing === undefined || existing.length === 0) {
    return extracted.map(img => (img.offloaded === true ? toOffloadedTranscriptImage(img) : img))
  }
  const byId = new Map(existing.map(img => [img.id, img]))
  return extracted.map((img, idx) => {
    const prev = byId.get(img.id) ?? existing[idx]
    if (img.offloaded === true || prev?.offloaded === true) return toOffloadedTranscriptImage(img)
    if (prev === undefined) return img
    return {
      ...prev,
      ...img,
      ...(img.hostPath === undefined && prev.hostPath !== undefined ? { hostPath: prev.hostPath } : {}),
      ...(img.pngBytes === undefined && prev.pngBytes !== undefined ? { pngBytes: prev.pngBytes } : {}),
    }
  })
}

function reconcileHydratedImages(
  hydrated: readonly TranscriptImageItem[],
  current: readonly TranscriptImageItem[] | undefined,
): TranscriptImageItem[] {
  return hydrated.map((img, idx) => {
    const cur = current?.[idx]
    return img.offloaded === true || cur?.offloaded === true
      ? toOffloadedTranscriptImage(cur ?? img)
      : img
  })
}

function deriveProjectedContent(
  agent: Agent,
  event: SessionEvent,
  fallback: readonly ContentBlock[],
): readonly ContentBlock[] {
  const derived = typeof agent.session.deriveEventMessage === 'function'
    ? safeTry(() => agent.session.deriveEventMessage(event), undefined)
    : undefined
  return derived !== null && derived !== undefined && Array.isArray(derived.content)
    ? derived.content
    : fallback
}

function rewriteShorthandSessionMentions(text: string): string {
  return text.replace(
    /(^|\s)@session:(?:"([^"]+)"|([^\s]+))/gu,
    (full, prefix: string, quotedId: string | undefined, bareId: string | undefined) => {
      const sessionId = (quotedId ?? bareId ?? '').trim()
      return sessionId.length > 0 ? `${prefix}${formatCanonicalSessionMention(sessionId, sessionId)}` : full
    },
  )
}

function readWorkflowIdentity(info: unknown): { readonly runId: string; readonly name: string; readonly description: string } | undefined {
  if (!isPlainRecord(info)) return undefined
  const runId = typeof info.id === 'string' && info.id.length > 0
    ? info.id
    : (typeof info.runId === 'string' && info.runId.length > 0 ? info.runId : '')
  if (runId.length === 0) return undefined
  const meta = isPlainRecord(info.meta) ? info.meta : info
  const name = typeof meta.name === 'string' && meta.name.length > 0 ? meta.name : runId.slice(0, 12)
  const description = typeof meta.description === 'string' ? meta.description : ''
  return { runId, name, description }
}

/** Create and initialize the reactive Cordis-to-OpenTUI controller and store. */
export async function createCordisTuiBridge(options: CreateCordisTuiBridgeOptions): Promise<CordisTuiBridge> {
  const { ctx, startup } = options
  const config = resolvePlainTuiConfig(options.config)
  const maxTranscriptItems = typeof config?.maxTranscriptItems === 'number' && Number.isFinite(config.maxTranscriptItems) && config.maxTranscriptItems > 0
    ? Math.max(20, Math.floor(config.maxTranscriptItems)) : DEFAULT_MAX_TRANSCRIPT_ITEMS
  const [initialLsp, projectionsSvc] = [detectLspAvailability(ctx), getInjectedSessionProjections(ctx)]
  const initialTerminalCaps = detectTerminalAdaptation(ctx, undefined, config?.sidebarMinColumns)
  const initialLocale: UiLocale = startup.locale ?? config?.locale ?? 'zh-CN'
  const initialHeadlessDisplay = !hasGuiDisplay(process.env)
  let lastNonPlanMode: PromptDeliveryMode = config?.defaultSubmitMode ?? 'followup'
  const initialCollabMode: CollaborationMode = config?.defaultCollaborationMode ?? lastNonPlanMode
  if (initialCollabMode === 'followup' || initialCollabMode === 'steer') lastNonPlanMode = initialCollabMode

  const [state, setState] = createStore<MutableTuiStoreState>({
    sessionId: startup.resumeSessionId ?? '', cwd: startup.cwd, agentStatus: 'idle', provider: '', model: '',
    activeTurn: 0, activeStep: 0, transcript: [], projections: {}, commands: [], registeredToolNames: [],
    pendingApprovals: [], pendingQuestions: [], pluginConfigs: [], recentSessions: [], availableModels: [],
    lspAvailable: initialLsp.available, lspLabel: initialLsp.label, activeDialog: 'none',
    activeModalSubview: undefined, activeModalItemId: undefined, activeModalRoute: null, leaderPending: false,
    showReasoning: typeof config?.showReasoning === 'boolean' ? config.showReasoning : false,
    sidebarPinnedOpen: true, themeName: toLegacyBridgeTheme(startup.themeName ?? config?.themeName),
    themeMode: startup.theme ?? config?.theme ?? 'dark', statusMessage: '', locale: initialLocale,
    sessionTitle: initialLocale === 'zh-CN' ? '新会话' : 'New session', collaborationMode: initialCollabMode,
    reasoningEffort: null, supportedEfforts: [], permissionPreset: 'workspace-write', activePreset: 'default',
    availablePresets: [], contextMeter: { totalTokens: 0, percentUsed: 0 },
    account: thawForStore(createInitialAccountSnapshot(resolveWebServerOrigin(ctx))),
    fleet: thawForStore(createEmptyFleetSnapshot()),
    l1Queue: [], activeToast: null, inlineErrors: {}, shellExecutions: [],
    attachedImages: [], attachedFiles: [], selectedDiff: null,
    imagePreview: null, promptHistory: [], scrollTargetTurn: null,
    terminalCapabilities: thawForStore(initialTerminalCaps),
    modelCatalogFailures: [],
    currentModelRoutable: false,
    modelBadge: null,
    permissionPresetOptions: thawForStore(collectPermissionPresetOptions(ctx, initialLocale)),
    isHeadlessDisplay: initialHeadlessDisplay,
    modelPickerQuery: '',
    presetLocked: false,
    inspectingSubagentId: null,
  })

  let [disposed, lastAppliedSeq, hasOpenSessionTurn] = [false, -1, false]
  let mutationSeq = 1
  const bumpMutationSeq = (): void => { mutationSeq += 1 }
  let syncingModalRoute = false
  let applyModalDialogState: ((dialog: ActiveDialogKind, subview?: string, itemId?: string) => void) | undefined
  let [noticeCounter, approvalCounter, questionCounter, toastCounter, jumpTurnNonce] = [0, 0, 0, 0, 0]
  let activeHandle: AgentHandle | undefined
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  let projectionSyncTimer: ReturnType<typeof setTimeout> | undefined
  let activeModelContextWindow: number | undefined
  let lastTurnErrorNotice: { readonly turn: number; readonly message: string; readonly timestamp: number } | null = null
  let lastTurnError: BridgeErrorTelemetry | null = null
  let [activeCommandController, fileQueryController]: Array<AbortController | undefined> = [undefined, undefined]
  let transitionChain: Promise<void> = Promise.resolve()
  let startupPromptDedup: string | undefined
  const [globalDisposers, perAgentDisposers] = [[] as Array<() => unknown>, [] as Array<() => unknown>]
  const scheduledAgentHandles = new Map<string, AgentHandle>()
  const activeStreams = new Map<string, LiveStreamAccumulator>()
  const stepTelemetryByKey = new Map<string, MutableStepTelemetry>()
  const claimedMessageIds = new Set<string>()
  const seenApprovalRequests = new WeakSet<object>()
  const skillScannedSeqBySession = new Map<string, number>()
  const activatedSkillsBySession = new Map<string, Set<string>>()
  const submittedModes = new Map<string, 'followup' | 'steer'>()
  const approvalMap = new Map<string, PendingApprovalItem>()
  const questionMap = new Map<string, PendingUserQuestionItem>()
  const pluginEntryRefsById = new Map<string, Entry>()
  const workflowRunsById = new Map<string, WorkflowRunRow>()
  const workflowDedupByRunId = new Map<string, WorkflowDedupState>()
  const ownedWorkflowRunIds = new Set<string>()
  const pendingWorkflowRunIds = new Set<string>()
  const foreignWorkflowRunIds = new Set<string>()
  const subagentSettlementById = new Map<string, SubagentSettlementRecord>()
  const lastSessionTodosBySessionId = new Map<string, readonly TodoRowView[]>()
  const explicitEmptyTodoSessions = new Set<string>()
  const seenSkillNotices = new Set<string>()
  const seenCompactionIds = new Set<string>()
  const quitHandlers = new Set<() => void>()
  const feedbackByMessageId = new Map<string, 'up' | 'down'>()
  let inspectedChildLastSeq = -1
  let l1QueueOrder: L1InlineDrawerItem[] = []

  const getOrCreateStepTelemetry = (sessionId: string, turn: number, step: number): MutableStepTelemetry => {
    const key = `${sessionId}:${String(turn)}:${String(step)}`
    let entry = stepTelemetryByKey.get(key)
    if (entry === undefined) {
      entry = {}
      stepTelemetryByKey.set(key, entry)
      while (stepTelemetryByKey.size > MAX_STEP_TELEMETRY_ENTRIES) {
        const oldestKey = stepTelemetryByKey.keys().next().value
        if (oldestKey === undefined) break
        stepTelemetryByKey.delete(oldestKey)
      }
    }
    return entry
  }

  const clearProjectionSyncTimer = (): void => {
    if (projectionSyncTimer !== undefined) {
      clearTimeout(projectionSyncTimer)
      projectionSyncTimer = undefined
    }
  }

  const getOrCreateWorkflowDedup = (runId: string): WorkflowDedupState => {
    let entry = workflowDedupByRunId.get(runId)
    if (entry === undefined) {
      entry = {
        startedKeys: new Set<string>(),
        endedKeys: new Set<string>(),
        seqByChildId: new Map<string, string>(),
        unkeyedWorkflowStarts: 0,
        unkeyedToolStarts: 0,
        unkeyedWorkflowEnds: 0,
        unkeyedToolEnds: 0,
      }
      workflowDedupByRunId.set(runId, entry)
    }
    return entry
  }

  const resolveWorkflowAgentKey = (
    runId: string,
    payload: unknown,
    channel: 'workflow' | 'tool-workflow',
    kind: 'start' | 'end',
  ): string => {
    const dedup = getOrCreateWorkflowDedup(runId)
    const rec = isPlainRecord(payload) ? payload : undefined
    const rawSeq = rec !== undefined && typeof rec.seq === 'number' && Number.isFinite(rec.seq)
      ? `seq:${String(rec.seq)}`
      : undefined
    const rawChild = rec !== undefined
      ? (typeof rec.childId === 'string' && rec.childId.length > 0
          ? rec.childId
          : (typeof rec.agentId === 'string' && rec.agentId.length > 0
              ? rec.agentId
              : (typeof rec.sessionId === 'string' && rec.sessionId.length > 0
                  ? rec.sessionId
                  : (typeof rec.id === 'string' && rec.id.length > 0 && rec.id !== runId ? rec.id : undefined))))
      : undefined

    if (rawSeq !== undefined) {
      if (rawChild !== undefined) dedup.seqByChildId.set(rawChild, rawSeq)
      return rawSeq
    }
    if (rawChild !== undefined) {
      const mappedSeq = dedup.seqByChildId.get(rawChild)
      return mappedSeq ?? `child:${rawChild}`
    }
    if (kind === 'start') {
      const ordinal = channel === 'workflow' ? ++dedup.unkeyedWorkflowStarts : ++dedup.unkeyedToolStarts
      return `unkeyed:${String(ordinal)}`
    }
    const ordinal = channel === 'workflow' ? ++dedup.unkeyedWorkflowEnds : ++dedup.unkeyedToolEnds
    return `unkeyed:${String(ordinal)}`
  }

  const recordWorkflowAgentStart = (
    runId: string,
    payload: unknown,
    channel: 'workflow' | 'tool-workflow',
  ): boolean => {
    const prev = workflowRunsById.get(runId)
    if (prev === undefined) return false
    const dedup = getOrCreateWorkflowDedup(runId)
    const key = resolveWorkflowAgentKey(runId, payload, channel, 'start')
    const phase = isPlainRecord(payload) && typeof payload.phase === 'string' ? payload.phase : prev.currentPhase
    if (dedup.startedKeys.has(key)) {
      if (phase !== undefined && phase !== prev.currentPhase) {
        workflowRunsById.set(runId, { ...prev, currentPhase: phase })
        return true
      }
      return false
    }
    dedup.startedKeys.add(key)
    workflowRunsById.set(runId, {
      ...prev,
      ...(phase !== undefined ? { currentPhase: phase } : {}),
      activeAgents: prev.activeAgents + 1,
      totalAgents: prev.totalAgents + 1,
    })
    return true
  }

  const recordWorkflowAgentEnd = (
    runId: string,
    payload: unknown,
    channel: 'workflow' | 'tool-workflow',
  ): boolean => {
    const prev = workflowRunsById.get(runId)
    if (prev === undefined) return false
    const dedup = getOrCreateWorkflowDedup(runId)
    const key = resolveWorkflowAgentKey(runId, payload, channel, 'end')
    if (dedup.endedKeys.has(key)) return false
    dedup.endedKeys.add(key)
    workflowRunsById.set(runId, { ...prev, activeAgents: Math.max(0, prev.activeAgents - 1) })
    return true
  }

  const hasOtherRunningBackgroundAgent = (): boolean => {
    const activeSid = activeHandle?.agent.session.id
    for (const [sid, h] of scheduledAgentHandles) {
      if (sid !== activeSid && h.agent.status === 'running') return true
    }
    if (typeof ctx.sessions?.list === 'function' && typeof ctx.agents?.get === 'function') {
      for (const sess of safeTry(() => [...ctx.sessions.list()], [])) {
        if (sess.id === activeSid) continue
        const other = safeTry(() => ctx.agents.get(sess.id), undefined)
        if (other?.status === 'running') return true
      }
    }
    return false
  }

  const canAcceptGlobalWorkflowEvent = (runId: string, info: unknown): boolean => {
    if (foreignWorkflowRunIds.has(runId)) return false
    if (ownedWorkflowRunIds.has(runId) || pendingWorkflowRunIds.has(runId) || workflowRunsById.has(runId)) return true
    if (isPlainRecord(info) && typeof info.sessionId === 'string' && activeHandle !== undefined) {
      if (info.sessionId !== activeHandle.agent.session.id) {
        foreignWorkflowRunIds.add(runId)
        return false
      }
      ownedWorkflowRunIds.add(runId)
      return true
    }
    const activeSessionRunning = (
      state.agentStatus === 'running'
      || hasOpenSessionTurn
      || activeHandle?.agent.status === 'running'
      || safeReadOpenTurn(ctx, activeHandle?.agent.session)
    )
    if (activeSessionRunning || !hasOtherRunningBackgroundAgent()) {
      pendingWorkflowRunIds.add(runId)
      return true
    }
    return false
  }

  const setInlineError = (scope: InlineErrorScope, message: string): void => {
    if (disposed) return
    const clean = hostServices.redactText(message.trim())
    if (clean.length > 0) {
      setState('inlineErrors', reconcile(thawForStore({ ...(state.inlineErrors ?? {}), [scope]: clean })))
      bumpMutationSeq()
    }
  }
  const clearInlineError = (scope: InlineErrorScope): void => {
    if (disposed || state.inlineErrors?.[scope] === undefined) return
    const next = { ...state.inlineErrors }
    Reflect.deleteProperty(next, scope)
    setState('inlineErrors', reconcile(thawForStore(next)))
    bumpMutationSeq()
  }
  const dismissToast = (id?: string): void => {
    if (id !== undefined && state.activeToast?.id !== id) return
    if (toastTimer !== undefined) { clearTimeout(toastTimer); toastTimer = undefined }
      if (fleetDebounceTimer !== null) { clearTimeout(fleetDebounceTimer); fleetDebounceTimer = null }
      if (resolveFleetDebounce !== null) { const r = resolveFleetDebounce; resolveFleetDebounce = null; fleetDebouncePromise = null; r() }
    if (!disposed) setState('activeToast', null)
  }
  const pushToast = (message: string, durationMs = DEFAULT_TOAST_DURATION_MS): void => {
    if (disposed) return
    const clean = hostServices.redactText(message.trim())
    if (clean.length === 0) return
    if (toastTimer !== undefined) { clearTimeout(toastTimer); toastTimer = undefined }
    const [now, bounded] = [Date.now(), Number.isFinite(durationMs) && durationMs > 0 ? Math.floor(durationMs) : DEFAULT_TOAST_DURATION_MS]
    const item: TransientToastItem = { id: `toast-${String(++toastCounter)}`, message: clean, createdAt: now, durationMs: bounded, expiresAt: now + bounded }
    setState('activeToast', thawForStore(item))
    toastTimer = setTimeout(() => {
      toastTimer = undefined
      if (!disposed && state.activeToast?.id === item.id) setState('activeToast', null)
    }, bounded)
    toastTimer.unref?.()
  }
  const requireActiveAgent = (): Agent => {
    if (activeHandle === undefined) throw new Error('No live AgentHandle is mounted in CordisTuiBridge')
    return activeHandle.agent
  }
  const readDefaultAgentOptionsSnapshot = (): { provider: string; model: string; reasoningEffort?: string } | undefined => {
    const sel = safeCtxGet<AgentDefaultModelConfig>(ctx, 'agentDefaultModel')?.currentSelection()
    if (sel === undefined || sel.provider.length === 0 || sel.model.length === 0) return undefined
    const rawEffort = sel.reasoningEffort !== undefined ? String(sel.reasoningEffort) : undefined
    const visibleEffort = rawEffort !== undefined && rawEffort.length > 0 ? rawEffort : undefined
    return {
      provider: sel.provider,
      model: sel.model,
      ...(visibleEffort !== undefined ? { reasoningEffort: visibleEffort } : {}),
    }
  }
  const refreshRegisteredToolNames = (targetAgent?: Agent): void => {
    if (disposed) return
    const ag = targetAgent ?? activeHandle?.agent
    if (ag === undefined) return
    setState('registeredToolNames', thawForStore(listRegisteredToolNames(ctx, ag)))
    bumpMutationSeq()
  }

  const getRegisteredSkillNames = (agent: Agent): ReadonlySet<string> => {
    const names = new Set<string>()
    for (const sk of state.fleet?.skills ?? []) {
      if (typeof sk.name === 'string' && sk.name.trim().length > 0) {
        names.add(sk.name.trim().toLowerCase())
      }
    }
    for (const cmd of state.commands ?? []) {
      if (cmd.isSkill === true && typeof cmd.name === 'string' && cmd.name.trim().length > 0) {
        names.add(cmd.name.trim().toLowerCase())
      }
    }
    const skillsSvc = safeCtxGet<{ list?: (a?: Agent) => unknown }>(ctx, 'skills')
    if (skillsSvc !== undefined && typeof skillsSvc.list === 'function') {
      const raw = safeTry(() => skillsSvc.list!(agent), [])
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (isPlainRecord(item) && typeof item.name === 'string' && item.name.trim().length > 0) {
            names.add(item.name.trim().toLowerCase())
          }
        }
      }
    }
    return names
  }

  const activateSkillsOnHost = (agent: Agent, skillNames: readonly string[]): void => {
    if (skillNames.length === 0) return
    const sid = String(agent.session.id)
    let activated = activatedSkillsBySession.get(sid)
    if (activated === undefined) {
      activated = new Set<string>()
      activatedSkillsBySession.set(sid, activated)
    }
    let emittedAny = false
    for (const rawName of skillNames) {
      const name = rawName.trim().toLowerCase()
      if (name.length === 0 || activated.has(name)) continue
      activated.add(name)
      emittedAny = true
      safeTry(
        () => ctx.emit?.('tools/result' as never, { agent, name: 'skill', arguments: { name } } as never, { isError: false } as never),
        undefined,
      )
    }
    if (emittedAny) {
      refreshRegisteredToolNames(agent)
    }
  }

  const ensureReferencedSkillsUnlocked = (
    agent: Agent,
    promptText?: string,
    preReadEvents?: readonly SessionEvent[],
  ): void => {
    const registeredSkills = getRegisteredSkillNames(agent)
    if (registeredSkills.size === 0) return
    const sid = String(agent.session.id)
    const activated = activatedSkillsBySession.get(sid)
    const toActivate: string[] = []
    const collectSlashSkills = (text: string): void => {
      for (const m of text.matchAll(/(?:^|\s)\/([a-z0-9][a-z0-9_-]*)(?=\s|$)/giu)) {
        const candidate = (m[1] ?? '').trim().toLowerCase()
        if (candidate.length > 0 && registeredSkills.has(candidate) && !(activated?.has(candidate))) {
          if (!toActivate.includes(candidate)) toActivate.push(candidate)
        }
      }
    }
    if (typeof promptText === 'string' && promptText.includes('/')) {
      collectSlashSkills(promptText)
    }
    if (preReadEvents !== undefined || toActivate.length === 0) {
      const prevScannedSeq = skillScannedSeqBySession.get(sid) ?? -1
      const events = preReadEvents ?? safeTry(
        () => (typeof (agent.session as unknown as { events?: () => readonly SessionEvent[] }).events === 'function'
          ? (agent.session as unknown as { events: () => readonly SessionEvent[] }).events()
          : []),
        [],
      )
      const lastEv = events.length > 0 ? events[events.length - 1] : undefined
      const lastEvSeq = typeof lastEv?.seq === 'number' ? lastEv.seq : -1
      if (events.length > 0 && (lastEvSeq < 0 || lastEvSeq > prevScannedSeq)) {
        let highestSeq = prevScannedSeq
        let startIdx = events.length
        for (let i = events.length - 1; i >= 0; i -= 1) {
          const ev = events[i]
          if (ev === undefined) continue
          if (typeof ev.seq === 'number' && ev.seq <= prevScannedSeq) break
          startIdx = i
        }
        for (let i = startIdx; i < events.length; i += 1) {
          const ev = events[i]
          if (ev === undefined) continue
          if (typeof ev.seq === 'number' && ev.seq > highestSeq) highestSeq = ev.seq
          if (ev.type === 'user/message') {
            const src = ev.data?.source as unknown as { readonly kind?: string; readonly name?: string } | undefined
            if (src?.kind === 'skill-invocation' && typeof src.name === 'string' && src.name.trim().length > 0) {
              const sk = src.name.trim().toLowerCase()
              if (registeredSkills.has(sk) && !(activated?.has(sk)) && !toActivate.includes(sk)) {
                toActivate.push(sk)
              }
            } else if (src?.kind === 'user') {
              const txt = extractContentBlocksText(ev.data.content)
              if (txt.includes('/')) collectSlashSkills(txt)
            }
          } else if (ev.type === 'tool/result') {
            const txt = extractContentBlocksText(ev.data?.message?.content ?? [])
            for (const m of txt.matchAll(/<skill_content name="([^"]+)">/giu)) {
              const sk = (m[1] ?? '').trim().toLowerCase()
              if (registeredSkills.has(sk) && !(activated?.has(sk)) && !toActivate.includes(sk)) {
                toActivate.push(sk)
              }
            }
          }
        }
        if (highestSeq > prevScannedSeq) {
          skillScannedSeqBySession.set(sid, highestSeq)
        }
      }
    }
    if (toActivate.length > 0) {
      activateSkillsOnHost(agent, toActivate)
    }
  }

  const correlateWorkflowRowsWithJobs = (
    rows: readonly WorkflowRunRow[],
    jobs: ReadonlyArray<{ readonly jobId: string; readonly kind: string; readonly label: string }>,
  ): WorkflowRunRow[] => {
    const activeSid = activeHandle?.agent.session.id
    return rows
      .filter(row => !foreignWorkflowRunIds.has(row.runId))
      .map((row) => {
        const matchedJob = row.jobId !== undefined
          ? undefined
          : jobs.find(j => j.kind === 'workflow' && j.label === row.name)
        return {
          ...row,
          ...(row.sessionId === undefined && activeSid !== undefined && ownedWorkflowRunIds.has(row.runId) ? { sessionId: activeSid } : {}),
          ...(row.jobId === undefined && matchedJob !== undefined ? { jobId: matchedJob.jobId } : {}),
        }
      })
  }

  const syncWorkflowRowsToFleet = (): void => {
    if (disposed || state.fleet === undefined) return
    const correlated = correlateWorkflowRowsWithJobs([...workflowRunsById.values()], state.fleet.jobs)
    setState('fleet', thawForStore({ ...state.fleet, workflows: correlated }))
    bumpMutationSeq()
  }

  const pruneOffloadedFromImagePreview = (offloadedIds?: ReadonlySet<string>, offloadedPaths?: ReadonlySet<string>): void => {
    if (disposed || state.imagePreview === null || state.imagePreview === undefined) return
    const offIds = new Set<string>(offloadedIds ?? [])
    const offPaths = new Set<string>(offloadedPaths ?? [])
    for (const item of state.transcript) {
      if (!item) continue
      const imgs = (item.kind === 'user' || item.kind === 'assistant')
        ? item.images
        : (item.kind === 'tool' ? item.card.images : undefined)
      if (imgs === undefined) continue
      for (const img of imgs) {
        if (img.offloaded === true) {
          offIds.add(img.id)
          if (img.hostPath !== undefined) offPaths.add(img.hostPath)
        }
      }
    }
    if (offIds.size === 0 && offPaths.size === 0) return
    const remaining = state.imagePreview.items.filter(
      entry => !offIds.has(entry.id) && !(entry.hostPath !== undefined && offPaths.has(entry.hostPath)),
    )
    if (remaining.length === state.imagePreview.items.length) return
    if (remaining.length === 0) {
      setState('imagePreview', null)
      if (state.activeDialog === 'image-preview') {
        applyModalDialogState?.('none')
      }
      return
    }
    const nextIdx = Math.max(0, Math.min(remaining.length - 1, state.imagePreview.index))
    setState('imagePreview', thawForStore({ items: remaining, index: nextIdx }))
  }

  const syncDerivedSessionViews = (
    agent: Agent,
    projections: Record<string, unknown>,
    fallbackCollabMode?: CollaborationMode,
  ): void => {
    const effectiveLocale = state.locale ?? 'zh-CN'
    const titleText = typeof projections.title === 'string' && projections.title.trim().length > 0
      ? projections.title.trim() : (effectiveLocale === 'en-US' ? 'New session' : '新会话')
    const permFromProj = isPlainRecord(projections.permissions) && typeof projections.permissions.currentValue === 'string'
      ? projections.permissions.currentValue : undefined
    const effectivePreset = hostServices.readCurrentPermissionPreset(agent) ?? permFromProj ?? state.permissionPreset ?? 'workspace-write'
    const collabMode = resolveEffectiveCollaborationMode(
      ctx,
      agent,
      projections,
      lastNonPlanMode,
      fallbackCollabMode ?? state.collaborationMode,
    )
    let fallbackTokens = 0
    for (const item of state.transcript) {
      if (!item) continue
      if (item.kind === 'assistant' && typeof item.tokenTotal === 'number' && item.tokenTotal > fallbackTokens) fallbackTokens = item.tokenTotal
    }
    const activeSel = agent.model.current()
    const route = {
      provider: activeSel?.provider || state.provider,
      model: activeSel?.model || state.model,
    }
    const meter = computeContextMeterView(
      ctx, agent.session, projections, activeModelContextWindow, fallbackTokens,
      route.provider.length > 0 && route.model.length > 0 ? route : undefined,
    )
    const presetOptions = collectPermissionPresetOptions(ctx, effectiveLocale)
    const presetLocked = projections.agentPresetSelectable === false
    setState({
      sessionTitle: titleText,
      permissionPreset: effectivePreset,
      permissionPresetOptions: thawForStore(presetOptions),
      collaborationMode: collabMode,
      contextMeter: thawForStore(meter),
      presetLocked,
    })
    bumpMutationSeq()
    pruneOffloadedFromImagePreview()
  }

  const flushLiveProjectionSync = (targetAgent?: Agent): void => {
    clearProjectionSyncTimer()
    if (disposed) return
    const ag = targetAgent ?? activeHandle?.agent
    if (ag === undefined || state.inspectingSubagentId !== null) return
    const nextProj = safeReadProjections(projectionsSvc, ag.session)
    setState('projections', reconcile(nextProj))
    syncDerivedSessionViews(ag, nextProj)
  }

  const scheduleOrFlushProjectionSync = (targetAgent: Agent, immediate: boolean): void => {
    if (disposed || state.inspectingSubagentId !== null) return
    const isLiveTurn =
      hasOpenSessionTurn ||
      state.agentStatus === 'running' ||
      targetAgent.status === 'running'
    if (immediate || !isLiveTurn) {
      flushLiveProjectionSync(targetAgent)
      return
    }
    if (projectionSyncTimer !== undefined) return
    projectionSyncTimer = setTimeout(() => {
      projectionSyncTimer = undefined
      flushLiveProjectionSync(targetAgent)
    }, LIVE_PROJECTION_COALESCE_MS)
    projectionSyncTimer.unref?.()
  }

  const syncModelCapabilities = async (provider: string, model: string, agent?: Agent): Promise<void> => {
    if (disposed) return
    if (provider.length === 0 || model.length === 0) {
      activeModelContextWindow = undefined
      setState({ supportedEfforts: [], reasoningEffort: null })
      bumpMutationSeq()
      return
    }
    const caps = await inspectModelCapabilities(ctx, provider, model)
    if (disposed) return
    activeModelContextWindow = caps.contextWindow
    const currentSel = agent?.model.current()
    const rawCurrentEffort = currentSel?.reasoningEffort !== undefined ? String(currentSel.reasoningEffort) : undefined
    const matchedCurrent = rawCurrentEffort !== undefined
      ? caps.efforts.find(e => e.toLowerCase() === rawCurrentEffort.toLowerCase())
      : undefined
    const effort = caps.efforts.length > 0
      ? (matchedCurrent ?? caps.defaultEffort ?? null)
      : null
    setState({ supportedEfforts: thawForStore([...caps.efforts]), reasoningEffort: effort })
    bumpMutationSeq()
    if (activeHandle !== undefined) syncDerivedSessionViews(activeHandle.agent, state.projections)
  }
  const refreshAvailableModels = async (): Promise<readonly ModelOptionItem[]> => {
    if (disposed || activeHandle === undefined) return state.availableModels
    const catalogResult = await collectModelCatalogResult(
      ctx,
      activeHandle.agent.model.current(),
      state.provider,
      state.model,
      state.account?.status === 'credential-stored',
      state.locale ?? 'zh-CN',
    )
    if (!disposed) {
      setState({
        availableModels: thawForStore(catalogResult.models),
        modelCatalogFailures: thawForStore(catalogResult.failures),
        currentModelRoutable: catalogResult.currentModelRoutable,
        modelBadge: catalogResult.modelBadge === null ? null : thawForStore(catalogResult.modelBadge),
      })
      bumpMutationSeq()
    }
    return catalogResult.models
  }
  const FLEET_STREAMING_DEBOUNCE_MS = 300
  let fleetInFlight: Promise<void> | null = null
  let fleetPendingRerun = false
  let fleetDebounceTimer: ReturnType<typeof setTimeout> | null = null
  let fleetDebouncePromise: Promise<void> | null = null
  let resolveFleetDebounce: (() => void) | null = null
  let lastFleetRefreshAt = 0

  const executeFleetRefreshOnce = async (): Promise<void> => {
    if (disposed) return
    const agent = activeHandle?.agent
    const locale = state.locale ?? 'zh-CN'
    const latestProjections = agent !== undefined && projectionsSvc !== undefined
      ? safeReadProjections(projectionsSvc, agent.session)
      : state.projections
    const [rawSnapshot, presetsInfo] = await Promise.all([
      collectFleetSnapshot(
        ctx,
        agent,
        latestProjections,
        state.cwd || startup.cwd,
        locale,
        [...workflowRunsById.values()],
        subagentSettlementById,
      ),
      discoverAgentPresets(ctx, agent),
    ])
    if (disposed) return

    for (const sub of rawSnapshot.subagents) {
      if (sub.model !== undefined || sub.elapsedMs !== undefined) {
        const prev = subagentSettlementById.get(sub.sessionId)
        subagentSettlementById.set(sub.sessionId, {
          ...(prev ?? {}),
          ...(sub.model !== undefined ? { model: sub.model } : {}),
          ...(sub.elapsedMs !== undefined ? { elapsedMs: sub.elapsedMs } : {}),
        })
      }
    }

    const currentSid = agent?.session.id ?? state.sessionId
    let effectiveTodos = rawSnapshot.todos
    if (rawSnapshot.todos.length > 0) {
      if (currentSid.length > 0) {
        lastSessionTodosBySessionId.set(currentSid, rawSnapshot.todos)
        explicitEmptyTodoSessions.delete(currentSid)
      }
    } else if (currentSid.length > 0 && !explicitEmptyTodoSessions.has(currentSid) && lastSessionTodosBySessionId.has(currentSid)) {
      effectiveTodos = lastSessionTodosBySessionId.get(currentSid)!
    }

    const correlatedWorkflows = correlateWorkflowRowsWithJobs(rawSnapshot.workflows ?? [], rawSnapshot.jobs)
    const snapshot = {
      ...rawSnapshot,
      todos: effectiveTodos,
      workflows: correlatedWorkflows,
    }
    if (agent !== undefined && projectionsSvc !== undefined) {
      setState('projections', reconcile(latestProjections))
    }
    setState({
      fleet: thawForStore(snapshot),
      activePreset: presetsInfo.activePreset,
      availablePresets: thawForStore([...presetsInfo.availablePresets]),
      ...(agent !== undefined ? { commands: buildMergedCommands(ctx, agent, locale, snapshot.skills) } : {}),
    })
    bumpMutationSeq()
    if (agent !== undefined) syncDerivedSessionViews(agent, latestProjections)
  }

  const runFleetRefreshSingleFlight = (): Promise<void> => {
    if (disposed) return Promise.resolve()
    if (fleetInFlight !== null) {
      fleetPendingRerun = true
      return fleetInFlight
    }
    const task = executeFleetRefreshOnce()
      .catch(() => undefined)
      .finally(() => {
        lastFleetRefreshAt = Date.now()
        fleetInFlight = null
        if (fleetPendingRerun && !disposed) {
          fleetPendingRerun = false
          if (state.agentStatus === 'running') {
            void refreshFleet()
          } else {
            void runFleetRefreshSingleFlight()
          }
        }
      })
    fleetInFlight = task
    return task
  }

  const triggerFleetRefresh = (immediate: boolean): Promise<void> => {
    if (disposed) return Promise.resolve()
    const shouldDebounce =
      !immediate
      && state.agentStatus === 'running'
      && lastFleetRefreshAt > 0
    if (!shouldDebounce) {
      if (fleetDebounceTimer !== null) {
        clearTimeout(fleetDebounceTimer)
        fleetDebounceTimer = null
      }
      const pendingResolve = resolveFleetDebounce
      resolveFleetDebounce = null
      fleetDebouncePromise = null
      return runFleetRefreshSingleFlight().finally(() => {
        pendingResolve?.()
      })
    }
    if (fleetDebouncePromise !== null) {
      return fleetDebouncePromise
    }
    fleetDebouncePromise = new Promise<void>((resolve) => {
      resolveFleetDebounce = resolve
    })
    fleetDebounceTimer = setTimeout(() => {
      fleetDebounceTimer = null
      const pendingResolve = resolveFleetDebounce
      resolveFleetDebounce = null
      fleetDebouncePromise = null
      void runFleetRefreshSingleFlight().finally(() => {
        pendingResolve?.()
      })
    }, FLEET_STREAMING_DEBOUNCE_MS)
    fleetDebounceTimer.unref?.()
    return fleetDebouncePromise
  }

  const refreshFleet = (): Promise<void> => triggerFleetRefresh(false)

  const initialCallbackPort = startup.port ?? config?.callbackPort
  const hostServices: HostServicesController = createHostServicesController({
    ctx, getActiveAgent: () => activeHandle?.agent, getLocale: () => state.locale ?? 'zh-CN',
    getThemeMode: () => state.themeMode, getCwd: () => state.cwd || startup.cwd,
    isAgentTurnRunning: () => state.agentStatus === 'running',
    cancelActiveTurn: () => { activeCommandController?.abort(); activeHandle?.agent.cancel({ kind: 'user' }) },
    onAccountSnapshot: (snapshot) => { if (!disposed) { setState('account', thawForStore(snapshot)); bumpMutationSeq() } },
    onShellExecutions: (items) => { if (!disposed) { setState('shellExecutions', thawForStore([...items])); bumpMutationSeq() } },
    onAttachedImages: (items) => { if (!disposed) setState('attachedImages', thawForStore([...items])) },
    onAttachedFiles: (items) => { if (!disposed) setState('attachedFiles', thawForStore([...items])) },
    onModalRouteChanged: (route) => {
      if (disposed || syncingModalRoute) return
      if (route === null || route.surface === 'none') applyModalDialogState?.('none')
      else applyModalDialogState?.(route.surface, route.subview, route.itemId)
    },
    onPermissionPresetChanged: (preset) => {
      if (disposed) return
      setState('permissionPreset', preset)
      bumpMutationSeq()
      if (activeHandle !== undefined) {
        flushLiveProjectionSync(activeHandle.agent)
      }
    },
    onModelsMayHaveChanged: async () => {
      if (disposed || activeHandle === undefined) return
      const [defaultOpts, current] = [readDefaultAgentOptionsSnapshot(), activeHandle.agent.model.current()]
      if ((current === undefined || current.provider === '' || current.model === '') && defaultOpts !== undefined) {
        activeHandle.agent.model.select({
          provider: defaultOpts.provider,
          model: defaultOpts.model,
          ...(defaultOpts.reasoningEffort !== undefined
            ? { reasoningEffort: brandString<ReasoningEffortId>(defaultOpts.reasoningEffort) }
            : {}),
        })
      }
      await refreshAvailableModels()
      syncModelSelectionFromAgent(activeHandle.agent)
    },
    pushToast: msg => pushToast(msg), setInlineError, clearInlineError,
    ...(typeof initialCallbackPort === 'number' ? { initialCallbackPort } : {}),
    ...(options.isSshSession !== undefined ? { isSshSession: () => Boolean(options.isSshSession) } : {}),
    ...(options.openExternalUrl !== undefined ? { openExternalUrl: options.openExternalUrl } : {}),
    ...(options.writeOsc52 !== undefined ? { writeOsc52: options.writeOsc52 } : {}),
    ...(options.runSystemClipboard !== undefined ? { runSystemClipboard: options.runSystemClipboard } : {}),
  })

  const defaultModelAgentOpts = () => {
    const liveOpts = buildLiveDefaultAgentOptions(ctx)
    return liveOpts !== undefined ? { agentOptions: liveOpts } : {}
  }
  const createSessionAgent = (sessionId: SessionId, cwd: string, agentPreset?: string): Promise<AgentHandle> => {
    const presetsSvc = safeCtxGet<AgentPresetRegistry>(ctx, 'agentPresets')
    const targetPreset = agentPreset ?? presetsSvc?.defaultId
    return ctx.agents.create({
      sessionId,
      meta: { cwd, ...(agentPreset !== undefined ? { agentPreset } : {}) },
      ...defaultModelAgentOpts(),
      async setup(agentCtx) {
        installModelSelection(agentCtx)
        if (presetsSvc !== undefined && typeof presetsSvc.mount === 'function' && targetPreset !== undefined && targetPreset.length > 0) {
          await presetsSvc.mount(agentCtx, targetPreset)
        }
      },
    })
  }
  const resumeSessionAgent = (resumeId: string): Promise<AgentHandle> =>
    ctx.agents.resume({ resumeSessionId: SessionId(resumeId), ...defaultModelAgentOpts(), setup(agentCtx) { installModelSelection(agentCtx) } })

  const unwrapAgentResult = (candidate: unknown, trackKey?: string): Agent | undefined => {
    if (!isPlainRecord(candidate)) return undefined
    if ('agent' in candidate && isPlainRecord(candidate.agent)) {
      const handle = candidate as unknown as AgentHandle
      if (trackKey !== undefined && typeof handle.dispose === 'function') {
        scheduledAgentHandles.set(trackKey, handle)
      }
      return handle.agent
    }
    if ('session' in candidate && 'model' in candidate) {
      return candidate as unknown as Agent
    }
    return undefined
  }

  const resolveOrRestoreScheduledAgent = async (
    targetSessionId: SessionId,
  ): Promise<{ readonly agent?: Agent; readonly error?: unknown }> => {
    if (activeHandle?.agent.session.id === targetSessionId) {
      return { agent: activeHandle.agent }
    }
    const existingLive = safeTry(() => ctx.agents?.get?.(targetSessionId), undefined)
    if (existingLive !== undefined) {
      return { agent: existingLive }
    }

    const storedSession = typeof ctx.sessions?.get === 'function'
      ? await Promise.resolve(safeTry(() => ctx.sessions.get(targetSessionId), undefined)).catch(() => undefined)
      : undefined

    if (storedSession !== undefined) {
      const recheckedLive = safeTry(() => ctx.agents?.get?.(targetSessionId), undefined)
      if (recheckedLive !== undefined) return { agent: recheckedLive }
      if (typeof ctx.agents?.resume === 'function') {
        try {
          const resumed = await resumeSessionAgent(targetSessionId)
          const agent = unwrapAgentResult(resumed, targetSessionId)
          if (agent !== undefined) return { agent }
        } catch {
          // Fall through to ctx.agents.create when session is in-memory only.
        }
      }
      if (typeof ctx.agents?.create === 'function') {
        try {
          const createFn = ctx.agents.create as unknown as (...args: unknown[]) => Promise<unknown>
          const created = createFn.length >= 2
            ? await createFn(storedSession, buildLiveDefaultAgentOptions(ctx))
            : await createSessionAgent(targetSessionId, storedSession.header?.cwd ?? (state.cwd || startup.cwd))
          const agent = unwrapAgentResult(created, targetSessionId)
          if (agent !== undefined) return { agent }
        } catch (error) {
          return { error }
        }
      }
    }

    if (typeof ctx.agents?.resume === 'function') {
      try {
        const resumed = await resumeSessionAgent(targetSessionId)
        const agent = unwrapAgentResult(resumed, targetSessionId)
        if (agent !== undefined && agent.session.id === targetSessionId) {
          return { agent }
        }
      } catch (error) {
        return { error }
      }
    }

    const notFoundError = Object.assign(
      new Error(`Session "${String(targetSessionId)}" not found`),
      { code: 'session/not-found' },
    )
    return { error: notFoundError }
  }

  if (safeCtxGet(ctx, 'sessionController') === undefined && typeof ctx.provide === 'function') {
    const activationShim = {
      async resolveAgent(sessionId: SessionId): Promise<{ readonly agent: Agent } | { readonly error: Error }> {
        const outcome = await resolveOrRestoreScheduledAgent(sessionId)
        if (outcome.agent !== undefined) return { agent: outcome.agent }
        const err = outcome.error instanceof Error
          ? outcome.error
          : Object.assign(new Error(String(outcome.error ?? `Session "${String(sessionId)}" not found`)), { code: 'session/not-found' })
        return { error: err }
      },
      async create(req: { readonly sessionId?: SessionId; readonly cwd?: string; readonly agentPreset?: string }): Promise<{ readonly sessionId: SessionId }> {
        const targetId = req.sessionId ?? mintFreshSessionId()
        const existing = safeTry(() => ctx.agents?.get?.(targetId), undefined)
        if (existing !== undefined) return { sessionId: existing.session.id }
        const handle = await createSessionAgent(targetId, req.cwd ?? (state.cwd || startup.cwd), req.agentPreset)
        const agent = unwrapAgentResult(handle, targetId)
        return { sessionId: agent?.session.id ?? targetId }
      },
    }
    safeTry(() => ctx.provide('sessionController', activationShim), undefined)
  }

  const prepareTranscriptItemForStore = (item: TranscriptItem): TranscriptItem => {
    const raw = unwrap(item)
    return raw !== item ? raw : thawForStore(item)
  }

  const appendOrReplaceTranscriptItem = (
    matchPredicate: (item: TranscriptItem) => boolean,
    nextItem: TranscriptItem,
  ): void => {
    const currentLen = state.transcript.length
    let foundIdx = -1
    for (let i = currentLen - 1; i >= 0; i -= 1) {
      const candidate = state.transcript[i]
      if (candidate !== undefined && matchPredicate(candidate)) {
        foundIdx = i
        break
      }
    }
    if (foundIdx !== -1) {
      const prepared = thawForStore(nextItem)
      if (state.transcript[foundIdx]!.id === prepared.id) {
        setState('transcript', foundIdx, reconcile(prepared, { key: 'id', merge: true }))
      } else {
        setState('transcript', foundIdx, prepared)
      }
      bumpMutationSeq()
      return
    }
    if (currentLen < maxTranscriptItems) {
      setState('transcript', currentLen, thawForStore(nextItem))
      bumpMutationSeq()
      return
    }
    const trimmed = [
      ...state.transcript.slice(currentLen - maxTranscriptItems + 1).map(prepareTranscriptItemForStore),
      thawForStore(nextItem),
    ]
    setState('transcript', reconcile(trimmed, { key: 'id', merge: true }))
    bumpMutationSeq()
  }

  const mutateTranscript = (updater: (current: TranscriptItem[]) => TranscriptItem[]): void => {
    const rawLen = state.transcript.length
    const currentSnapshot = state.transcript.filter((it): it is TranscriptItem => it !== undefined)
    const updated = updater(currentSnapshot).filter((it): it is TranscriptItem => it !== undefined)
    const bounded =
      updated.length <= maxTranscriptItems
        ? updated
        : updated.slice(updated.length - maxTranscriptItems)

    if (
      rawLen === currentSnapshot.length &&
      bounded.length === currentSnapshot.length &&
      bounded.every((item, idx) => item === currentSnapshot[idx])
    ) {
      return
    }

    // P0 Fix: SolidJS reconcile leaves trailing undefined holes when shrinking an array.
    // Replace the array directly with unwrapped store objects (preserving surviving proxy references) whenever shrinking!
    if (bounded.length < rawLen || bounded.length < currentSnapshot.length) {
      setState('transcript', bounded.map(prepareTranscriptItemForStore))
      bumpMutationSeq()
      return
    }

    if (
      bounded.length === currentSnapshot.length + 1 &&
      bounded.slice(0, currentSnapshot.length).every((item, idx) => item === currentSnapshot[idx])
    ) {
      setState(
        'transcript',
        currentSnapshot.length,
        prepareTranscriptItemForStore(bounded[currentSnapshot.length]!),
      )
      bumpMutationSeq()
      return
    }

    if (bounded.length === currentSnapshot.length) {
      let diffCount = 0
      let diffIdx = -1
      for (let i = 0; i < bounded.length; i += 1) {
        if (bounded[i] !== currentSnapshot[i]) {
          diffCount += 1
          diffIdx = i
          if (diffCount > 1) break
        }
      }
      if (
        diffCount === 1 &&
        diffIdx >= 0 &&
        bounded[diffIdx]!.id === currentSnapshot[diffIdx]!.id
      ) {
        setState(
          'transcript',
          diffIdx,
          reconcile(prepareTranscriptItemForStore(bounded[diffIdx]!), {
            key: 'id',
            merge: true,
          }),
        )
        bumpMutationSeq()
        return
      }
    }

    setState(
      'transcript',
      reconcile(bounded.map(prepareTranscriptItemForStore), {
        key: 'id',
        merge: true,
      }),
    )
    bumpMutationSeq()
  }
  const liveStreamListeners = new Set<() => void>()
  const seenStreamFrames = new WeakSet<object>()
  const notifyLiveStreamListeners = (): void => {
    for (const listener of liveStreamListeners) {
      safeTry(() => listener(), undefined)
    }
  }
  let lastModeNoticeText: string | undefined
  const localizePlanModeNotice = (raw: string): string => {
    if (raw === 'The user switched this session to plan mode.') {
      return '已将当前会话切换至计划模式。'
    }
    if (raw === 'The user switched this session back to the default mode.') {
      return '已将当前会话切回工作区写入。'
    }
    return raw
  }
  const pushSystemNotice = (level: 'info' | 'warning' | 'error', text: string, timestamp = Date.now()): void => {
    const trimmed = text.trim()
    const isModeSwitchNotice =
      trimmed === 'The user switched this session to plan mode.'
      || trimmed === 'The user switched this session back to the default mode.'
      || /^The user switched this session (?:to|back to) /u.test(trimmed)
    const sanitized = localizePlanModeNotice(hostServices.redactText(trimmed))
    if (sanitized.length === 0) return
    if (isModeSwitchNotice) {
      if (lastModeNoticeText === sanitized) return
      lastModeNoticeText = sanitized
    } else {
      lastModeNoticeText = undefined
    }
    mutateTranscript(items => [...items, { kind: 'system-notice', id: `notice-${String(++noticeCounter)}`, level, text: sanitized, timestamp }])
  }
  const extractErrorMeta = (
    err: unknown,
  ): { code?: string; status?: number; retryAfterMs?: number; message: string } => {
    const rec = isPlainRecord(err) ? err : undefined
    const nested = rec && isPlainRecord(rec.error) ? rec.error : undefined
    const code = typeof rec?.code === 'string'
      ? rec.code
      : (typeof nested?.code === 'string' ? nested.code : undefined)
    const rawStatus = rec?.status ?? rec?.statusCode ?? nested?.status ?? nested?.statusCode
    const status = typeof rawStatus === 'number' && Number.isFinite(rawStatus)
      ? Math.trunc(rawStatus)
      : undefined
    const rawRetryAfter = rec?.retryAfterMs ?? nested?.retryAfterMs
    const retryAfterMs = typeof rawRetryAfter === 'number' && Number.isFinite(rawRetryAfter) && rawRetryAfter > 0
      ? Math.trunc(rawRetryAfter)
      : undefined
    let message = ''
    if (typeof err === 'string') {
      message = err
    } else if (err instanceof Error) {
      message = errorMessageText(err)
    } else if (typeof rec?.message === 'string' && rec.message.trim().length > 0) {
      message = rec.message
    } else if (typeof nested?.message === 'string' && nested.message.trim().length > 0) {
      message = nested.message
    } else if (rec !== undefined) {
      try {
        message = JSON.stringify(rec)
      } catch {
        message = errorMessageText(err)
      }
    } else {
      message = errorMessageText(err)
    }
    return {
      ...(code !== undefined ? { code } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      message,
    }
  }
  const recordTurnErrorNotice = (
    rawMessage: string,
    timestamp = Date.now(),
    meta?: { readonly turn?: number; readonly step?: number; readonly code?: string; readonly status?: number; readonly retryAfterMs?: number },
  ): void => {
    const sanitized = hostServices.redactText(rawMessage.trim())
    if (sanitized.length === 0) return
    const curTurn = meta?.turn ?? state.activeTurn
    const curStep = meta?.step ?? (state.activeStep > 0 ? state.activeStep : undefined)
    const formatted = formatFriendlyBridgeError(sanitized, {
      ...(meta?.code !== undefined ? { code: meta.code } : {}),
      ...(meta?.status !== undefined ? { status: meta.status } : {}),
      ...(meta?.retryAfterMs !== undefined ? { retryAfterMs: meta.retryAfterMs } : {}),
    })
    const structuredError: BridgeErrorTelemetry = {
      turn: curTurn,
      ...(curStep !== undefined ? { step: curStep } : {}),
      ...(formatted.code !== undefined ? { code: formatted.code } : {}),
      ...(formatted.status !== undefined ? { status: formatted.status } : {}),
      ...(formatted.retryAfterMs !== undefined ? { retryAfterMs: formatted.retryAfterMs } : {}),
      type: formatted.type,
      message: formatted.message,
      timestamp,
    }
    lastTurnError = structuredError
    const sid = activeHandle?.agent.session.id ?? state.sessionId
    if (sid && curStep !== undefined && curStep > 0) {
      const telemetryEntry = getOrCreateStepTelemetry(String(sid), curTurn, curStep)
      telemetryEntry.error = structuredError
      telemetryEntry.retry = undefined
    }
    if (formatted.type === 'provider.insufficient-balance' || formatted.status === 402) {
      ;(state as unknown as Record<string, unknown>).lowBalanceAlert = true
    }
    setState('statusMessage', formatted.message)
    bumpMutationSeq()
    if (
      lastTurnErrorNotice !== null
      && lastTurnErrorNotice.message === formatted.message
      && (lastTurnErrorNotice.turn === curTurn || Math.abs(timestamp - lastTurnErrorNotice.timestamp) < 2000)
    ) {
      return
    }
    lastTurnErrorNotice = { turn: curTurn, message: formatted.message, timestamp }
    pushSystemNotice('error', formatted.message, timestamp)
  }
  const hydrateItemAttachmentsAsync = (
    sessionId: string,
    targetId: string,
    rawBlocks: readonly ContentBlock[],
    extractedImages: readonly TranscriptImageItem[],
  ): void => {
    const extractedFiles = extractFileBlocks(rawBlocks)
    const hasHydratableImages = extractedImages.some(img => img.offloaded !== true)
    if (!hasHydratableImages && extractedFiles.length === 0) return
    void (async () => {
      const [hydratedImages, hydratedFiles] = await Promise.all([
        hasHydratableImages
          ? hostServices.hydrateTranscriptImages(extractedImages, rawBlocks)
          : Promise.resolve(extractedImages.map(toOffloadedTranscriptImage)),
        extractedFiles.length > 0 ? hostServices.hydrateTranscriptFiles(extractedFiles, rawBlocks) : Promise.resolve([]),
      ])
      if (disposed || activeHandle?.agent.session.id !== sessionId) return
      mutateTranscript(items => items.map((it) => {
        if (it.id !== targetId) return it
        if (it.kind === 'user' || it.kind === 'assistant') {
          const safeImages = hydratedImages.length > 0 ? reconcileHydratedImages(hydratedImages, it.images) : undefined
          return {
            ...it,
            ...(safeImages !== undefined ? { images: safeImages } : {}),
            ...(hydratedFiles.length > 0 ? { files: hydratedFiles } : {}),
          }
        }
        return it
      }))
    })()
  }
  const hydrateToolImagesAsync = (
    sessionId: string,
    callId: string,
    rawBlocks: readonly ContentBlock[],
    extractedImages: readonly TranscriptImageItem[],
  ): void => {
    if (extractedImages.length === 0 || !extractedImages.some(img => img.offloaded !== true)) return
    void (async () => {
      const hydrated = await hostServices.hydrateTranscriptImages(extractedImages, rawBlocks)
      if (disposed || activeHandle?.agent.session.id !== sessionId) return
      mutateTranscript(items => items.map((it) => {
        if (it.kind === 'tool' && it.callId === callId) {
          return { ...it, card: { ...it.card, images: reconcileHydratedImages(hydrated, it.card.images) } }
        }
        return it
      }))
    })()
  }
  const hydrateSessionFeedbackAsync = (sessionId: SessionId): void => {
    const feedbackSvc = safeCtxGet<MessageFeedbackService>(ctx, 'messageFeedback')
    if (feedbackSvc === undefined || typeof feedbackSvc.list !== 'function') return
    void (async () => {
      const listed = await feedbackSvc.list({ sessionId }).catch(() => undefined)
      if (disposed || activeHandle?.agent.session.id !== sessionId || listed?.ok !== true) return
      for (const entry of listed.value.items) {
        feedbackByMessageId.set(String(entry.messageId), entry.rating === 'negative' ? 'down' : 'up')
      }
      if (feedbackByMessageId.size === 0) return
      mutateTranscript(items => items.map((it) => {
        if (it.kind === 'assistant' && it.messageId !== undefined && feedbackByMessageId.has(it.messageId)) {
          return { ...it, feedbackRating: feedbackByMessageId.get(it.messageId)! }
        }
        return it
      }))
    })()
  }

  const syncModelSelectionFromAgent = (agent: Agent): void => {
    const [current, defaultOpts, headerCfg] = [agent.model.current(), readDefaultAgentOptionsSnapshot(), agent.session.requestHeader?.()?.config]
    const nextProvider = current?.provider ?? headerCfg?.provider ?? defaultOpts?.provider ?? state.provider
    const nextModel = current?.model ?? headerCfg?.model ?? defaultOpts?.model ?? state.model
    const rawEffort = current?.reasoningEffort !== undefined
      ? String(current.reasoningEffort)
      : (defaultOpts?.reasoningEffort ?? state.reasoningEffort ?? null)
    const nextEffort = rawEffort !== null && rawEffort !== undefined && rawEffort.length > 0 ? rawEffort : null
    const matchedCatalog = nextProvider.length > 0 && nextModel.length > 0
      ? state.availableModels.find(opt => opt.provider === nextProvider && opt.model === nextModel)
      : undefined
    setState({
      provider: nextProvider,
      model: nextModel,
      reasoningEffort: nextEffort,
      currentModelRoutable: matchedCatalog !== undefined && matchedCatalog.routable !== false,
      modelBadge: matchedCatalog?.badge !== undefined ? thawForStore(matchedCatalog.badge) : null,
      ...(state.availableModels.length > 0 ? {
        availableModels: thawForStore(state.availableModels.map(opt => ({ ...opt, isCurrent: opt.provider === nextProvider && opt.model === nextModel }))),
      } : {}),
    })
    bumpMutationSeq()
    void syncModelCapabilities(nextProvider, nextModel, agent)
  }
  const syncL1QueueState = (): void => {
    setState({
      pendingApprovals: thawForStore([...approvalMap.values()]),
      pendingQuestions: thawForStore([...questionMap.values()]),
      l1Queue: thawForStore([...l1QueueOrder]),
    })
    bumpMutationSeq()
  }
  const cancelAllPendingPrompts = (): void => {
    for (const item of [...approvalMap.values()]) item.resolve('cancelled')
    for (const item of [...questionMap.values()]) item.rejectCancel()
  }
  const upsertToolCardItem = (items: TranscriptItem[], nextCard: NormalizedToolCard): TranscriptItem[] => {
    let idx = -1
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const candidate = items[i]!
      if (candidate.kind === 'tool' && candidate.callId === nextCard.callId) {
        idx = i
        break
      }
    }
    const entry: TranscriptItem = { kind: 'tool', id: `tool-${nextCard.callId}`, callId: nextCard.callId, card: nextCard }
    if (idx === -1) return [...items, entry]
    const copy = [...items]; copy[idx] = entry; return copy
  }
  const upsertToolCardInStore = (nextCard: NormalizedToolCard): void => {
    const entry: TranscriptItem = {
      kind: 'tool',
      id: `tool-${nextCard.callId}`,
      callId: nextCard.callId,
      card: nextCard,
    }
    appendOrReplaceTranscriptItem(
      (item) => item.kind === 'tool' && item.callId === nextCard.callId,
      entry,
    )
  }
  const buildPendingToolCard = (
    agent: Agent, callId: string, toolName: string, turn: number, step: number, status: 'streaming-args' | 'running', rawArguments: string,
  ): NormalizedToolCard => {
    const parsedArguments = tryParseRawArgs(rawArguments)
    const callView = normalizeToolCallView(safeResolveTool(ctx, agent, toolName), toolName, parsedArguments, rawArguments)
    return { callId, toolName, turn, step, status, rawArguments, callView, fallbackText: '', ...(parsedArguments !== undefined ? { parsedArguments } : {}) }
  }

  const applySessionEvent = (agent: Agent, event: SessionEvent, isLiveEvent = false): void => {
    switch (event.type) {
      case 'turn/start': {
        hasOpenSessionTurn = true
        lastTurnErrorNotice = null
        lastTurnError = null
        const boundaryTurn = safeReadLastTurn(ctx, agent.session)
        setState({ activeTurn: boundaryTurn > 0 ? boundaryTurn : event.data.turn, activeStep: 0 })
        bumpMutationSeq()
        break
      }
      case 'step/start': {
        const ts = typeof event.time === 'number' && event.time > 0 ? event.time : Date.now()
        const entry = getOrCreateStepTelemetry(String(agent.session.id), event.data.turn, event.data.step)
        if (entry.startedAt === undefined) entry.startedAt = ts
        entry.abandoned = false
        setState({ activeTurn: event.data.turn, activeStep: event.data.step })
        bumpMutationSeq()
        break
      }
      case 'step/end':
        setState({ activeTurn: event.data.turn, activeStep: event.data.step })
        bumpMutationSeq()
        break
      case 'turn/end': {
        hasOpenSessionTurn = false
        invalidateFleetSnapshotCache()
        const boundaryTurn = safeReadLastTurn(ctx, agent.session)
        if (boundaryTurn > 0) setState('activeTurn', boundaryTurn)
        if (event.data?.reason?.kind === 'error') {
          const errMeta = extractErrorMeta(event.data.reason.error)
          recordTurnErrorNotice(errMeta.message || 'Turn ended with error', event.time, {
            turn: boundaryTurn > 0 ? boundaryTurn : state.activeTurn,
            ...(errMeta.code !== undefined ? { code: errMeta.code } : {}),
            ...(errMeta.status !== undefined ? { status: errMeta.status } : {}),
            ...(errMeta.retryAfterMs !== undefined ? { retryAfterMs: errMeta.retryAfterMs } : {}),
          })
        } else if (event.data?.reason?.kind === 'aborted') {
          mutateTranscript(items => items.map(it => (it && it.kind === 'assistant' && it.streaming ? { ...it, streaming: false, interrupted: true } : it)))
        }
        bumpMutationSeq()
        break
      }
      case 'user/message': {
        const msg = event.data
        if (msg.source.kind === 'user') {
          claimedMessageIds.add(String(msg.id))
          const projectedContent = deriveProjectedContent(agent, event, msg.content)
          const [text, targetId, recordedMode] = [hostServices.redactText(extractContentBlocksText(projectedContent)), `user-${msg.id}`, submittedModes.get(msg.id) ?? 'followup']
          const [rawImages, rawFiles] = [
            extractImagesWithSyncHostPath(ctx, projectedContent),
            extractFileBlocks(projectedContent),
          ]
          let mergedImages = rawImages
          mutateTranscript((items) => {
            const existingIdx = items.findIndex(it => it.kind === 'user' && it.id === targetId)
            const prev = existingIdx !== -1 ? items[existingIdx] : undefined
            if (prev !== undefined && prev.kind === 'user') {
              mergedImages = mergeImageItemsWithExisting(rawImages, prev.images)
              const next = [...items]
              next[existingIdx] = {
                ...prev,
                messageId: String(msg.id),
                seq: event.seq,
                text: text.length > 0 ? text : prev.text,
                timestamp: event.time,
                ...(mergedImages.length > 0 ? { images: mergedImages } : {}),
                ...(rawFiles.length > 0 ? { files: rawFiles } : {}),
              }
              return next
            }
            return [
              ...items,
              {
                kind: 'user',
                id: targetId,
                messageId: String(msg.id),
                seq: event.seq,
                text,
                timestamp: event.time,
                mode: recordedMode,
                ...(rawImages.length > 0 ? { images: rawImages } : {}),
                ...(rawFiles.length > 0 ? { files: rawFiles } : {}),
              },
            ]
          })
          hydrateItemAttachmentsAsync(agent.session.id, targetId, projectedContent, mergedImages)
        } else {
          const dynSource = msg.source as unknown as Record<string, unknown>
          if (dynSource.kind === 'skill-invocation' && typeof dynSource.name === 'string' && dynSource.name.trim().length > 0) {
            const skillName = dynSource.name.trim()
            const dedupKey = `${String(state.activeTurn)}:${skillName}`
            if (!seenSkillNotices.has(dedupKey)) {
              seenSkillNotices.add(dedupKey)
              const notice = state.locale === 'en-US' ? `Loaded skill /${skillName}` : `已加载技能 /${skillName}`
              pushSystemNotice('info', notice, event.time)
            }
            refreshRegisteredToolNames(agent)
          } else if (dynSource.kind === 'goal') {
            const roundVal = dynSource.round
            const roundStr = typeof roundVal === 'number' || typeof roundVal === 'string' ? String(roundVal).trim() : ''
            const divider = state.locale === 'en-US'
              ? (roundStr.length > 0 ? `Goal Round ${roundStr}` : 'Goal Round')
              : (roundStr.length > 0 ? `目标自动推进 · 第 ${roundStr} 轮` : '目标自动推进')
            pushSystemNotice('info', divider, event.time)
          } else if (dynSource.kind === 'compact-checkpoint') {
            const compKey = typeof dynSource.compactionId === 'string' && dynSource.compactionId.length > 0
              ? dynSource.compactionId
              : `seq:${String(event.seq)}`
            if (!seenCompactionIds.has(compKey)) {
              seenCompactionIds.add(compKey)
              const banner = state.locale === 'en-US'
                ? 'Conversation compacted (Compaction Checkpoint)'
                : '会话历史已压缩（Compaction Checkpoint）'
              pushSystemNotice('info', banner, event.time)
            }
          } else if ('form' in msg.source && msg.source.form === 'notice') {
            pushSystemNotice('info', msg.source.summary, event.time)
          }
        }
        break
      }
      case 'assistant/message': {
        const { turn, step, message, usage, interrupted } = event.data
        const streamRec = (event.data as { readonly stream?: unknown }).stream
        const resolvedRawUsage = usage ?? safeLastStreamUsage(streamRec)
        const parsedUsage = splitStepUsage(resolvedRawUsage)
        const streamFirstToken = safeStreamFirstTokenTime(streamRec)
        const eventTs = typeof event.time === 'number' && event.time > 0 ? event.time : Date.now()
        const telemetryEntry = getOrCreateStepTelemetry(String(agent.session.id), turn, step)
        if (telemetryEntry.startedAt === undefined) {
          telemetryEntry.startedAt =
            streamFirstToken !== undefined && streamFirstToken <= eventTs ? streamFirstToken : eventTs
        }
        if (telemetryEntry.firstTokenAt === undefined && streamFirstToken !== undefined) {
          telemetryEntry.firstTokenAt = streamFirstToken
        }
        if (telemetryEntry.streamedAt === undefined) {
          telemetryEntry.streamedAt = eventTs
        }
        telemetryEntry.retry = undefined
        telemetryEntry.abandoned = false
        if (parsedUsage !== undefined) {
          telemetryEntry.usage = parsedUsage
        }
        bumpMutationSeq()

        const projectedContent = deriveProjectedContent(agent, event, message.content)
        const [text, reasoning, tokenTotal] = [
          extractContentBlocksText(projectedContent),
          extractReasoningText(projectedContent),
          computeTokenTotal(resolvedRawUsage),
        ]
        const [images, files] = [
          extractImagesWithSyncHostPath(ctx, projectedContent),
          extractFileBlocks(projectedContent),
        ]
        const msgIdStr = String(message.id)
        const rating = feedbackByMessageId.get(msgIdStr)
        const hasVisibleBody = text.length > 0 || reasoning.length > 0 || images.length > 0 || files.length > 0 || interrupted === true
        let assignedId = `assistant-seq-${String(event.seq)}`
        mutateTranscript((items) => {
          let nextItems = [...items]
          const streamIdx = nextItems.findIndex(it => it.kind === 'assistant' && it.streaming && it.turn === turn && it.step === step)
          if (streamIdx !== -1) {
            const prev = nextItems[streamIdx]
            if (!hasVisibleBody) nextItems.splice(streamIdx, 1)
            else if (prev !== undefined && prev.kind === 'assistant') {
              assignedId = prev.id
              nextItems[streamIdx] = {
                kind: 'assistant', id: prev.id, messageId: msgIdStr, seq: event.seq, turn, step, text, reasoning, streaming: false,
                ...(prev.attemptId !== undefined ? { attemptId: prev.attemptId } : {}),
                ...(interrupted ? { interrupted: true } : {}), ...(tokenTotal !== undefined ? { tokenTotal } : {}),
                ...(images.length > 0 ? { images } : {}), ...(files.length > 0 ? { files } : {}),
                ...(rating !== undefined ? { feedbackRating: rating } : {}),
              }
            }
          } else if (hasVisibleBody) {
            nextItems.push({
              kind: 'assistant', id: assignedId, messageId: msgIdStr, seq: event.seq, turn, step, text, reasoning, streaming: false,
              ...(interrupted ? { interrupted: true } : {}), ...(tokenTotal !== undefined ? { tokenTotal } : {}),
              ...(images.length > 0 ? { images } : {}), ...(files.length > 0 ? { files } : {}),
              ...(rating !== undefined ? { feedbackRating: rating } : {}),
            })
          }
          for (const block of projectedContent) {
            if (block.type === 'tool-call') {
              const { id: callId, name, arguments: rawArgs } = block
              if (!nextItems.some(it => it.kind === 'tool' && it.callId === callId)) {
                nextItems = upsertToolCardItem(nextItems, buildPendingToolCard(agent, callId, name, turn, step, 'running', rawArgs))
              }
            }
          }
          return nextItems
        })
        if (hasVisibleBody) hydrateItemAttachmentsAsync(agent.session.id, assignedId, projectedContent, images)
        break
      }
      case 'tool/call': {
        const { turn, step, callId, name, arguments: rawArgs } = event.data
        upsertToolCardInStore(buildPendingToolCard(agent, callId, name, turn, step, 'running', rawArgs))
        break
      }
      case 'tool/result': {
        const { turn, step, message, error: errMeta, meta } = event.data
        const projectedContent = deriveProjectedContent(agent, event, message.content)
        const [callId, isError] = [message.toolCallId, Boolean(message.isError)]
        const toolResult: ToolResult = { content: [...projectedContent], isError, ...(meta !== undefined ? { meta } : {}) }
        const images = extractImagesWithSyncHostPath(ctx, projectedContent)
        let completedToolName = 'tool'
        let completedFallbackText = ''
        mutateTranscript((items) => {
          const existing = items.find((it): it is Extract<TranscriptItem, { kind: 'tool' }> => Boolean(it) && it.kind === 'tool' && it.callId === callId)
          const [toolName, rawArguments] = [existing?.card.toolName ?? 'tool', existing?.card.rawArguments ?? '']
          completedToolName = toolName
          const parsedArguments = existing?.card.parsedArguments ?? tryParseRawArgs(rawArguments)
          const toolDef = safeResolveTool(ctx, agent, toolName)
          const callView = existing?.card.callView ?? normalizeToolCallView(toolDef, toolName, parsedArguments, rawArguments)
          const { view: resultView, fallbackText } = normalizeToolResultView(toolDef, parsedArguments, toolResult)
          completedFallbackText = fallbackText
          const errorReason = isError ? (errMeta?.reason ?? (fallbackText.length > 0 ? fallbackText : (errMeta?.code ?? 'Tool execution failed'))) : undefined
          return upsertToolCardItem(items, {
            callId, toolName, turn: existing?.card.turn ?? turn, step: existing?.card.step ?? step,
            resultSeq: event.seq,
            status: isError ? 'error' : 'completed', rawArguments, callView, resultView, fallbackText,
            ...(parsedArguments !== undefined ? { parsedArguments } : {}),
            ...(errorReason !== undefined ? { errorReason } : {}),
            ...(images.length > 0 ? { images } : {}),
            ...(meta !== undefined ? { resultMeta: meta } : {}),
          } as NormalizedToolCard)
        })
        if (classifyToolSemantics(ctx, agent, completedToolName, undefined, toolResult).mutatesFiles) {
          invalidateFleetSnapshotCache()
          if (isLiveEvent) void refreshFleet()
        }
        if (!isError && completedToolName === 'skill') {
          refreshRegisteredToolNames(agent)
        }
        if (!isError && completedToolName === 'workflow') {
          const jobMatch = /started in the background as job ([^.\s]+)/iu.exec(completedFallbackText)
          const matchedJobId = jobMatch?.[1]
          if (matchedJobId !== undefined) {
            for (const [rId, wfRow] of workflowRunsById) {
              if (wfRow.jobId === undefined && wfRow.status === 'running') {
                workflowRunsById.set(rId, { ...wfRow, jobId: matchedJobId })
              }
            }
            if (isLiveEvent) syncWorkflowRowsToFleet()
          }
        }
        hydrateToolImagesAsync(agent.session.id, callId, projectedContent, images)
        break
      }
      case 'model/selection':
      case 'request/header':
        syncModelSelectionFromAgent(agent); break
      case 'workspace/changes':
        invalidateFleetSnapshotCache()
        void refreshFleet(); break
      case 'goal/change':
        void refreshFleet(); break
      case 'plan/mode': {
        const pmData = (event as unknown as { readonly data?: unknown }).data
        if (isPlainRecord(pmData) && typeof pmData.active === 'boolean') {
          const nextCollab: CollaborationMode = pmData.active ? 'plan' : lastNonPlanMode
          if (state.collaborationMode !== nextCollab) {
            setState('collaborationMode', nextCollab)
            bumpMutationSeq()
            refreshRegisteredToolNames()
          }
        }
        void refreshFleet(); break
      }
      case 'permission/preset': {
        const ppData = (event as unknown as { readonly data?: unknown }).data
        if (isPlainRecord(ppData) && typeof ppData.preset === 'string' && ppData.preset.trim().length > 0) {
          const nextPreset = ppData.preset.trim()
          setState('activePreset', nextPreset)
          if (nextPreset === 'workspace-write' || nextPreset === 'read-only' || nextPreset === 'danger-full-access' || nextPreset === 'auto') {
            setState('permissionPreset', nextPreset)
          }
          bumpMutationSeq()
        }
        void refreshFleet(); break
      }
      default: {
        const dyn = event as unknown as { readonly type: string; readonly seq: number; readonly time: number; readonly data?: unknown }
        if (dyn.type === 'llm/retry-started' && isPlainRecord(dyn.data) && typeof dyn.data.turn === 'number' && typeof dyn.data.step === 'number') {
          const retryTurn = dyn.data.turn
          const retryStep = dyn.data.step
          const retryData = dyn.data
          const nowTs = typeof dyn.time === 'number' && dyn.time > 0 ? dyn.time : Date.now()
          const retryEntry = getOrCreateStepTelemetry(String(agent.session.id), retryTurn, retryStep)
          retryEntry.startedAt = nowTs
          retryEntry.firstTokenAt = undefined
          retryEntry.streamedAt = undefined
          retryEntry.usage = undefined
          retryEntry.error = undefined
          retryEntry.abandoned = false
          const attempt = typeof retryData.attempt === 'number' && Number.isFinite(retryData.attempt) && retryData.attempt > 0
            ? Math.trunc(retryData.attempt)
            : ((retryEntry.retry?.attempt ?? 0) + 1)
          const rawAt = readFiniteNumberField(retryData, 'retryAt', 'at')
          const rawDelay = readFiniteNumberField(retryData, 'delayMs', 'delay', 'backoffMs')
          const retryAt = rawAt !== undefined && rawAt > 0
            ? Math.trunc(rawAt)
            : (nowTs + Math.max(0, Math.trunc(rawDelay ?? 1000)))
          const rawErr = retryData.error ?? retryData.failure ?? retryData.reason
          const errMeta = rawErr !== undefined ? extractErrorMeta(rawErr) : undefined
          const friendly = formatFriendlyBridgeError(errMeta?.message ?? '模型请求失败，正在自动重试', {
            ...(errMeta?.code !== undefined ? { code: errMeta.code } : {}),
            ...(errMeta?.status !== undefined ? { status: errMeta.status } : {}),
          })
          retryEntry.retry = {
            attempt,
            at: retryAt,
            type: 'retry_error',
            message: friendly.message,
          }
          bumpMutationSeq()
        } else if (dyn.type === 'turn/error' && isPlainRecord(dyn.data)) {
          const errSource = 'error' in dyn.data ? dyn.data.error : dyn.data
          const errMeta = extractErrorMeta(errSource)
          const errMsg = typeof dyn.data.message === 'string' && dyn.data.message.length > 0
            ? dyn.data.message
            : errMeta.message
          const errTurn = typeof dyn.data.turn === 'number' && Number.isFinite(dyn.data.turn) ? dyn.data.turn : undefined
          const errStep = typeof dyn.data.step === 'number' && Number.isFinite(dyn.data.step) ? dyn.data.step : undefined
          if (errMsg.length > 0) {
            recordTurnErrorNotice(errMsg, dyn.time, {
              ...(errTurn !== undefined ? { turn: errTurn } : {}),
              ...(errStep !== undefined ? { step: errStep } : {}),
              ...(errMeta.code !== undefined ? { code: errMeta.code } : {}),
              ...(errMeta.status !== undefined ? { status: errMeta.status } : {}),
              ...(errMeta.retryAfterMs !== undefined ? { retryAfterMs: errMeta.retryAfterMs } : {}),
            })
          }
        } else if ((dyn.type === 'compaction/summary' || dyn.type === 'compaction/checkpoint') && isPlainRecord(dyn.data)) {
          const compKey = typeof dyn.data.compactionId === 'string' && dyn.data.compactionId.length > 0
            ? dyn.data.compactionId
            : `seq:${String(dyn.seq)}`
          if (!seenCompactionIds.has(compKey)) {
            seenCompactionIds.add(compKey)
            const banner = state.locale === 'en-US'
              ? 'Conversation compacted (Compaction Checkpoint)'
              : '会话历史已压缩（Compaction Checkpoint）'
            pushSystemNotice('info', banner, dyn.time)
          }
        } else if (dyn.type === 'tool/ptc-dispatch-start' && isPlainRecord(dyn.data) && typeof dyn.data.subCallId === 'string' && typeof dyn.data.name === 'string') {
          const dynData = dyn.data
          const subCallId = dynData.subCallId as string
          const subToolName = dynData.name as string
          const rawArgs = typeof dynData.arguments === 'string'
            ? dynData.arguments
            : (safeTry(() => JSON.stringify(dynData.arguments), '') ?? '')
          const parsedArguments = typeof dynData.arguments === 'string'
            ? tryParseRawArgs(dynData.arguments)
            : dynData.arguments
          const toolDef = safeResolveTool(ctx, agent, subToolName)
          const callView = normalizeToolCallView(toolDef, subToolName, parsedArguments, rawArgs)
          upsertToolCardInStore({
            callId: subCallId,
            toolName: subToolName,
            turn: state.activeTurn,
            step: state.activeStep,
            status: 'running',
            rawArguments: rawArgs,
            ...(parsedArguments !== undefined ? { parsedArguments } : {}),
            callView,
            fallbackText: '',
          })
        } else if (dyn.type === 'tool/ptc-dispatch' && isPlainRecord(dyn.data) && typeof dyn.data.subCallId === 'string' && typeof dyn.data.name === 'string') {
          const dynData = dyn.data
          const subCallId = dynData.subCallId as string
          const subToolName = dynData.name as string
          const isError = Boolean(dynData.isError)
          const rawArgs = typeof dynData.arguments === 'string'
            ? dynData.arguments
            : (safeTry(() => JSON.stringify(dynData.arguments), '') ?? '')
          const parsedArguments = typeof dynData.arguments === 'string'
            ? tryParseRawArgs(dynData.arguments)
            : dynData.arguments
          const rawContent = Array.isArray(dyn.data.content) ? (dyn.data.content as ContentBlock[]) : []
          const projectedContent = deriveProjectedContent(agent, event, rawContent)
          const meta = dyn.data.meta as ToolResult['meta']
          const toolResult: ToolResult = { content: [...projectedContent], isError, ...(meta !== undefined ? { meta } : {}) }
          const images = extractImagesWithSyncHostPath(ctx, projectedContent)
          const errMeta = isPlainRecord(dyn.data.error) ? dyn.data.error : undefined
          mutateTranscript((items) => {
            const existing = items.find((it): it is Extract<TranscriptItem, { kind: 'tool' }> => Boolean(it) && it.kind === 'tool' && it.callId === subCallId)
            const toolDef = safeResolveTool(ctx, agent, subToolName)
            const callView = existing?.card.callView ?? normalizeToolCallView(toolDef, subToolName, parsedArguments, rawArgs)
            const { view: resultView, fallbackText } = normalizeToolResultView(toolDef, parsedArguments, toolResult)
            const errReason = isError
              ? (typeof errMeta?.reason === 'string' ? errMeta.reason : (fallbackText.length > 0 ? fallbackText : (typeof errMeta?.code === 'string' ? errMeta.code : 'PTC tool call failed')))
              : undefined
            return upsertToolCardItem(items, {
              callId: subCallId,
              toolName: subToolName,
              turn: existing?.card.turn ?? state.activeTurn,
              step: existing?.card.step ?? state.activeStep,
              resultSeq: dyn.seq,
              status: isError ? 'error' : 'completed',
              rawArguments: rawArgs,
              ...(parsedArguments !== undefined ? { parsedArguments } : {}),
              callView,
              resultView,
              fallbackText,
              ...(errReason !== undefined ? { errorReason: errReason } : {}),
              ...(images.length > 0 ? { images } : {}),
              ...(meta !== undefined ? { resultMeta: meta } : {}),
            } as NormalizedToolCard)
          })
          if (classifyToolSemantics(ctx, agent, subToolName, parsedArguments, toolResult).mutatesFiles) {
            invalidateFleetSnapshotCache()
          }
          hydrateToolImagesAsync(agent.session.id, subCallId, projectedContent, images)
        } else if (dyn.type === 'image/offload' && isPlainRecord(dyn.data) && Array.isArray(dyn.data.targets)) {
          const offloadedIds = new Set<string>()
          const offloadedPaths = new Set<string>()
          for (const rawTarget of dyn.data.targets) {
            if (!isPlainRecord(rawTarget) || typeof rawTarget.seq !== 'number' || !Array.isArray(rawTarget.imageIndexes)) continue
            const seq = rawTarget.seq
            const indexSet = new Set<number>(
              rawTarget.imageIndexes.filter((idx): idx is number => typeof idx === 'number' && Number.isInteger(idx) && idx >= 0),
            )
            if (indexSet.size === 0) continue
            mutateTranscript(items => items.map((item) => {
              if (!item) return item
              if ((item.kind === 'user' || item.kind === 'assistant') && item.seq === seq && item.images !== undefined) {
                let changed = false
                const nextImages = item.images.map((img, idx) => {
                  if (!indexSet.has(idx)) return img
                  changed = true
                  offloadedIds.add(img.id)
                  if (img.hostPath !== undefined) offloadedPaths.add(img.hostPath)
                  return toOffloadedTranscriptImage(img)
                })
                return changed ? { ...item, images: nextImages } : item
              }
              if (item.kind === 'tool' && item.card.resultSeq === seq && item.card.images !== undefined) {
                let changed = false
                const nextImages = item.card.images.map((img, idx) => {
                  if (!indexSet.has(idx)) return img
                  changed = true
                  offloadedIds.add(img.id)
                  if (img.hostPath !== undefined) offloadedPaths.add(img.hostPath)
                  return toOffloadedTranscriptImage(img)
                })
                return changed ? { ...item, card: { ...item.card, images: nextImages } } : item
              }
              return item
            }))
          }
          pruneOffloadedFromImagePreview(offloadedIds, offloadedPaths)
        } else if (dyn.type === 'deliverables/presented' && isPlainRecord(dyn.data)) {
          const turn = typeof dyn.data.turn === 'number' ? dyn.data.turn : state.activeTurn
          const callId = typeof dyn.data.callId === 'string' ? dyn.data.callId : `call-${String(dyn.seq)}`
          const files = parsePresentedDeliverableFiles(dyn.data.files, turn, callId, state.cwd || startup.cwd)
          if (files.length > 0) {
            const delivId = `deliverables-${String(dyn.seq)}`
            mutateTranscript(items => (
              items.some(it => it.id === delivId)
                ? items
                : [...items, { kind: 'deliverables', id: delivId, turn, callId, files, timestamp: dyn.time }]
            ))
          }
          invalidateFleetSnapshotCache()
          void refreshFleet()
        } else if ((dyn.type === 'tool-workflow/run-start' || dyn.type === 'tool-workflow/run-started') && isPlainRecord(dyn.data) && typeof dyn.data.runId === 'string') {
          const runId = dyn.data.runId
          foreignWorkflowRunIds.delete(runId)
          ownedWorkflowRunIds.add(runId)
          pendingWorkflowRunIds.delete(runId)
          const existing = workflowRunsById.get(runId)
          getOrCreateWorkflowDedup(runId)
          workflowRunsById.set(runId, {
            runId,
            name: typeof dyn.data.name === 'string' ? dyn.data.name : (existing?.name ?? runId.slice(0, 12)),
            description: existing?.description ?? '',
            status: existing?.status ?? 'running',
            ...(existing?.currentPhase !== undefined ? { currentPhase: existing.currentPhase } : {}),
            logs: existing?.logs ?? [],
            activeAgents: existing?.activeAgents ?? 0,
            totalAgents: existing?.totalAgents ?? 0,
            sessionId: agent.session.id,
            ...(existing?.jobId !== undefined ? { jobId: existing.jobId } : {}),
          })
          if (isLiveEvent) syncWorkflowRowsToFleet()
        } else if ((dyn.type === 'tool-workflow/agent-start' || dyn.type === 'tool-workflow/agent-started') && isPlainRecord(dyn.data) && typeof dyn.data.runId === 'string') {
          if (recordWorkflowAgentStart(dyn.data.runId, dyn.data, 'tool-workflow') && isLiveEvent) {
            syncWorkflowRowsToFleet()
          }
        } else if ((dyn.type === 'tool-workflow/agent-end' || dyn.type === 'tool-workflow/agent-ended') && isPlainRecord(dyn.data) && typeof dyn.data.runId === 'string') {
          if (recordWorkflowAgentEnd(dyn.data.runId, dyn.data, 'tool-workflow') && isLiveEvent) {
            syncWorkflowRowsToFleet()
          }
        } else if ((dyn.type === 'tool-workflow/run-end' || dyn.type === 'tool-workflow/run-ended') && isPlainRecord(dyn.data) && typeof dyn.data.runId === 'string') {
          const prev = workflowRunsById.get(dyn.data.runId)
          if (prev !== undefined) {
            const sr = dyn.data.stopReason
            const status: WorkflowRunRow['status'] = sr === 'cancelled' ? 'cancelled' : (sr === 'error' ? 'error' : 'completed')
            workflowRunsById.set(dyn.data.runId, { ...prev, status, activeAgents: 0 })
            if (isLiveEvent) syncWorkflowRowsToFleet()
          }
        } else if (dyn.type === 'workspace-root/change' && isPlainRecord(dyn.data) && typeof dyn.data.cwd === 'string') {
          setState('cwd', dyn.data.cwd)
          bumpMutationSeq()
        } else if (dyn.type === 'todo/write') {
          if (isPlainRecord(dyn.data) && Array.isArray(dyn.data.todos)) {
            const mappedTodos: TodoRowView[] = []
            for (const [idx, item] of dyn.data.todos.entries()) {
              if (!isPlainRecord(item) || typeof item.content !== 'string') continue
              const status = item.status === 'pending' || item.status === 'in_progress' || item.status === 'completed' || item.status === 'cancelled'
                ? item.status : 'pending'
              const priority = item.priority === 'high' || item.priority === 'medium' || item.priority === 'low' ? item.priority : undefined
              mappedTodos.push({
                id: typeof item.id === 'string' && item.id.length > 0 ? item.id : `todo-${String(idx + 1)}`,
                content: item.content,
                status,
                ...(priority !== undefined ? { priority } : {}),
              })
            }
            if (mappedTodos.length === 0) {
              explicitEmptyTodoSessions.add(agent.session.id)
              lastSessionTodosBySessionId.delete(agent.session.id)
            } else {
              explicitEmptyTodoSessions.delete(agent.session.id)
              lastSessionTodosBySessionId.set(agent.session.id, mappedTodos)
            }
          }
          if (isLiveEvent) void refreshFleet()
        } else if (
          dyn.type === 'sandbox/mode'
          || dyn.type === 'team/mode'
          || dyn.type === 'team/task'
          || dyn.type === 'action-cards/decision'
          || dyn.type === 'session/title'
          || dyn.type === 'approval/asked'
          || dyn.type === 'approval/decided'
          || dyn.type === 'approval/policy'
          || dyn.type === 'command/run'
          || dyn.type === 'command/done'
          || dyn.type === 'compaction/start'
          || dyn.type === 'compaction/end'
          || dyn.type === 'compaction/prune'
          || dyn.type === 'job/registered'
          || dyn.type === 'job/settled'
          || dyn.type === 'team/member'
          || dyn.type === 'subagent/descriptor'
          || dyn.type === 'subagent/model-selection-policy'
          || dyn.type === 'working-directory/change'
          || dyn.type === 'feedback/rated'
          || dyn.type === 'feedback/submitted'
        ) {
          bumpMutationSeq()
          if (dyn.type === 'working-directory/change' && isPlainRecord(dyn.data) && typeof dyn.data.cwd === 'string') {
            setState('cwd', dyn.data.cwd)
          } else if (dyn.type === 'compaction/start' && isLiveEvent) {
            pushSystemNotice('info', '正在压缩会话上下文…', event.time)
          } else if (dyn.type === 'compaction/end' && isLiveEvent) {
            pushSystemNotice('info', '会话上下文压缩完成。', event.time)
          }
          void refreshFleet()
        }
        break
      }
    }
  }

  const handleStreamFrame = (agent: Agent, frame: AssistantStreamFrame): void => {
    if (frame && typeof frame === 'object') {
      if (seenStreamFrames.has(frame as unknown as object)) return
      seenStreamFrames.add(frame as unknown as object)
    }
    if (frame.type === 'start') {
      const telemetryEntry = getOrCreateStepTelemetry(String(agent.session.id), frame.turn, frame.step)
      if (telemetryEntry.startedAt === undefined) {
        telemetryEntry.startedAt = Date.now()
      }
      activeStreams.set(frame.attemptId, { attemptId: frame.attemptId, turn: frame.turn, step: frame.step, text: '', reasoning: '', toolCallsByIndex: new Map() })
      setState({ activeTurn: frame.turn, activeStep: frame.step })
      bumpMutationSeq()
      const id = `assistant-attempt-${frame.attemptId}`
      mutateTranscript(items => (items.some(it => it.id === id) ? items : [
        ...items, { kind: 'assistant', id, attemptId: frame.attemptId, turn: frame.turn, step: frame.step, text: '', reasoning: '', streaming: true },
      ]))
      notifyLiveStreamListeners()
      return
    }
    if (frame.type === 'chunk') {
      let acc = activeStreams.get(frame.attemptId)
      if (acc === undefined) {
        acc = { attemptId: frame.attemptId, turn: state.activeTurn, step: state.activeStep, text: '', reasoning: '', toolCallsByIndex: new Map() }
        activeStreams.set(frame.attemptId, acc)
      }
      const telemetryEntry = getOrCreateStepTelemetry(String(agent.session.id), acc.turn, acc.step)
      if (telemetryEntry.startedAt === undefined) {
        telemetryEntry.startedAt = Date.now()
      }
      const chunk = frame.chunk
      if (chunk.type === 'text-delta') {
        if (chunk.text.length > 0 && telemetryEntry.firstTokenAt === undefined) {
          telemetryEntry.firstTokenAt = Date.now()
          telemetryEntry.retry = undefined
        }
        acc.text += chunk.text
      } else if (chunk.type === 'reasoning-delta') {
        if (chunk.text.length > 0 && telemetryEntry.firstTokenAt === undefined) {
          telemetryEntry.firstTokenAt = Date.now()
          telemetryEntry.retry = undefined
        }
        acc.reasoning += chunk.text
      } else if (chunk.type === 'usage') {
        acc.tokenTotal = computeTokenTotal(chunk.usage)
        const parsedUsage = splitStepUsage(chunk.usage)
        if (parsedUsage !== undefined) {
          telemetryEntry.usage = parsedUsage
          bumpMutationSeq()
        }
      } else if (chunk.type === 'tool-call-delta') {
        if (telemetryEntry.firstTokenAt === undefined && ((chunk.name && chunk.name.length > 0) || chunk.argumentsDelta.length > 0)) {
          telemetryEntry.firstTokenAt = Date.now()
          telemetryEntry.retry = undefined
        }
        const existingCall = acc.toolCallsByIndex.get(chunk.index)
        const [nextName, nextRaw] = [chunk.name ?? existingCall?.name ?? 'tool', (existingCall?.rawArgs ?? '') + chunk.argumentsDelta]
        acc.toolCallsByIndex.set(chunk.index, { callId: chunk.id, name: nextName, rawArgs: nextRaw })
        upsertToolCardInStore(buildPendingToolCard(agent, chunk.id, nextName, acc.turn, acc.step, 'streaming-args', nextRaw))
        return
      } else if (chunk.type === 'block-end') {
        if (chunk.block.type === 'text' && acc.text.length === 0) {
          if (chunk.block.text.length > 0 && telemetryEntry.firstTokenAt === undefined) {
            telemetryEntry.firstTokenAt = Date.now()
            telemetryEntry.retry = undefined
          }
          acc.text = chunk.block.text
        } else if (chunk.block.type === 'reasoning' && acc.reasoning.length === 0) {
          if (chunk.block.text.length > 0 && telemetryEntry.firstTokenAt === undefined) {
            telemetryEntry.firstTokenAt = Date.now()
            telemetryEntry.retry = undefined
          }
          acc.reasoning = chunk.block.text
        } else if (chunk.block.type === 'tool-call') {
          if (telemetryEntry.firstTokenAt === undefined) {
            telemetryEntry.firstTokenAt = Date.now()
            telemetryEntry.retry = undefined
          }
          const card = buildPendingToolCard(agent, chunk.block.id, chunk.block.name, acc.turn, acc.step, 'streaming-args', chunk.block.arguments)
          upsertToolCardInStore(card)
          return
        }
      }
      const targetAttemptId = acc.attemptId
      const updatedItem: TranscriptItem = {
        kind: 'assistant', id: `assistant-attempt-${targetAttemptId}`, attemptId: targetAttemptId,
        turn: acc.turn, step: acc.step, text: acc.text, reasoning: acc.reasoning, streaming: true,
        ...(acc.tokenTotal !== undefined ? { tokenTotal: acc.tokenTotal } : {}),
      }
      appendOrReplaceTranscriptItem(
        (it) => it.kind === 'assistant' && it.attemptId === targetAttemptId,
        updatedItem,
      )
      notifyLiveStreamListeners()
      return
    }
    if (frame.type === 'end') {
      const acc = activeStreams.get(frame.attemptId)
      activeStreams.delete(frame.attemptId)
      const outcomeRec = frame.outcome as unknown as Record<string, unknown>
      const dropTransient = frame.outcome.kind === 'abandoned' || frame.outcome.eventType === 'assistant/attempt'
      const rawOutcomeErr = 'error' in outcomeRec ? outcomeRec.error : undefined
      if (acc !== undefined) {
        const telemetryEntry = getOrCreateStepTelemetry(String(agent.session.id), acc.turn, acc.step)
        if (rawOutcomeErr !== undefined) {
          const errMeta = extractErrorMeta(rawOutcomeErr)
          if (errMeta.message.length > 0) {
            recordTurnErrorNotice(errMeta.message, Date.now(), {
              turn: acc.turn,
              step: acc.step,
              ...(errMeta.code !== undefined ? { code: errMeta.code } : {}),
              ...(errMeta.status !== undefined ? { status: errMeta.status } : {}),
              ...(errMeta.retryAfterMs !== undefined ? { retryAfterMs: errMeta.retryAfterMs } : {}),
            })
          }
        }
        if (dropTransient) {
          telemetryEntry.firstTokenAt = undefined
          telemetryEntry.streamedAt = undefined
          telemetryEntry.usage = undefined
          telemetryEntry.abandoned = true
        } else if (telemetryEntry.streamedAt === undefined) {
          telemetryEntry.streamedAt = Date.now()
          telemetryEntry.retry = undefined
        }
        bumpMutationSeq()
      }
      mutateTranscript((items) => {
        const idx = items.findIndex(it => it.kind === 'assistant' && it.attemptId === frame.attemptId && it.streaming)
        const current = idx !== -1 ? items[idx] : undefined
        if (current === undefined || current.kind !== 'assistant') return items
        const copy = [...items]
        if (dropTransient || (current.text.length === 0 && current.reasoning.length === 0)) copy.splice(idx, 1)
        else copy[idx] = { ...current, streaming: false }
        return copy
      })
    }
  }

  const handleApprovalRequest = (req: ApprovalRequest): Promise<ApprovalOutcome> => {
    if (req.signal?.aborted) return Promise.resolve('cancelled')
    return new Promise<ApprovalOutcome>((resolvePromise) => {
      const id = `approval-${String(++approvalCounter)}`
      let settled = false
      const settle = (outcome: ApprovalOutcome): void => {
        if (settled) return
        settled = true; req.signal?.removeEventListener('abort', onAbort); approvalMap.delete(id)
        l1QueueOrder = l1QueueOrder.filter(entry => entry.id !== id); syncL1QueueState(); resolvePromise(outcome)
      }
      const onAbort = (): void => settle('cancelled')
      req.signal?.addEventListener('abort', onAbort, { once: true })
      const display = req.displayReason as Record<string, string | undefined> | undefined
      const reason = (state.locale === 'zh-CN' ? display?.['zh-CN'] ?? display?.zh : undefined) ?? req.displayReason?.en ?? req.reason
      const sessionId = String(req.agent?.session?.id ?? state.sessionId)
      const item: PendingApprovalItem = {
        id, toolName: req.toolName, resolve: settle,
        ...(sessionId.length > 0 ? { sessionId } : {}),
        ...(req.callId !== undefined ? { callId: req.callId } : {}), ...(reason !== undefined ? { reason } : {}),
      }
      approvalMap.set(id, item)
      l1QueueOrder = [...l1QueueOrder, { kind: 'approval', id, item }]
      syncL1QueueState()
    })
  }
  const onApprovalRequest = (req: ApprovalRequest, next?: () => Promise<ApprovalOutcome>): Promise<ApprovalOutcome> => {
    if (seenApprovalRequests.has(req)) {
      return typeof next === 'function' ? next() : Promise.resolve('unavailable')
    }
    seenApprovalRequests.add(req)
    return handleApprovalRequest(req)
  }

  const handleUserQuestionRequest = (req: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> => {
    if (req.signal?.aborted) return Promise.reject(new UserQuestionError('question dismissed by user', 'ASK_CANCELLED'))
    return new Promise<AskUserQuestionAnswer>((resolvePromise, rejectPromise) => {
      const firstQ = req.questions.length === 1 ? req.questions[0] : undefined
      const rawIntent = firstQ !== undefined && isPlainRecord((firstQ as unknown as { intent?: unknown }).intent)
        ? (firstQ as unknown as { intent: Record<string, unknown> }).intent : undefined
      const isPlanReview = firstQ !== undefined && (firstQ.id === 'plan-review' || rawIntent?.kind === 'plan-review')
      const id = isPlanReview ? `plan-review-${String(++questionCounter)}` : `question-${String(++questionCounter)}`
      let settled = false
      const cleanup = (): void => {
        req.signal?.removeEventListener('abort', onAbort); questionMap.delete(id)
        l1QueueOrder = l1QueueOrder.filter(entry => entry.id !== id); syncL1QueueState()
      }
      const settleResolve = (answer: AskUserQuestionAnswer): void => { if (!settled) { settled = true; cleanup(); resolvePromise(answer) } }
      const settleCancel = (): void => { if (!settled) { settled = true; cleanup(); rejectPromise(new UserQuestionError('question dismissed by user', 'ASK_CANCELLED')) } }
      const onAbort = (): void => settleCancel()
      req.signal?.addEventListener('abort', onAbort, { once: true })
      const qItem: PendingUserQuestionItem = { id, items: thawForStore([...req.questions]), resolve: settleResolve, rejectCancel: settleCancel }
      questionMap.set(id, qItem)
      if (isPlanReview && firstQ !== undefined) {
        const rawDetail = (firstQ as unknown as { detail?: unknown }).detail
        const planMarkdown = typeof rawDetail === 'string' && rawDetail.trim().length > 0 ? rawDetail : firstQ.question
        const planTitle = firstHeadingOf(planMarkdown) ?? firstQ.header
        const planItem: PendingPlanReviewItem = {
          id, planMarkdown, ...(planTitle !== undefined ? { title: planTitle } : {}),
          approve() { settleResolve({ answers: [{ id: 'plan-review', selected: ['Approve'] }] }); setState('collaborationMode', lastNonPlanMode); bumpMutationSeq() },
          keepPlanning(feedback?: string) {
            const cleanFb = feedback?.trim()
            settleResolve({ answers: [{ id: 'plan-review', selected: ['Keep planning'], ...(cleanFb ? { custom: cleanFb } : {}) }] })
          },
          cancel() { settleCancel() },
        }
        l1QueueOrder = [...l1QueueOrder, { kind: 'plan-review', id, item: planItem }]
      } else l1QueueOrder = [...l1QueueOrder, { kind: 'question', id, item: qItem }]
      syncL1QueueState()
    })
  }

  const teardownPerAgentListeners = (): void => {
    clearProjectionSyncTimer()
    while (perAgentDisposers.length > 0) safeTry(() => perAgentDisposers.pop()?.(), undefined)
    activeStreams.clear()
  }
  const bindHandle = async (handle: AgentHandle): Promise<void> => {
    clearProjectionSyncTimer()
    activeHandle = handle; lastAppliedSeq = -1; inspectedChildLastSeq = -1; hasOpenSessionTurn = false; lastTurnErrorNotice = null; lastTurnError = null
    activeStreams.clear(); submittedModes.clear(); claimedMessageIds.clear(); workflowRunsById.clear(); workflowDedupByRunId.clear()
    ownedWorkflowRunIds.clear(); pendingWorkflowRunIds.clear(); foreignWorkflowRunIds.clear()
    seenSkillNotices.clear(); seenCompactionIds.clear(); feedbackByMessageId.clear()
    hostServices.clearStagedAttachments()
    const agent = handle.agent
    const sessionEvents = await agent.session.readEvents()
    ensureReferencedSkillsUnlocked(agent, undefined, sessionEvents)
    setState({
      sessionId: agent.session.id, cwd: agent.session.header.cwd ?? startup.cwd, agentStatus: agent.status,
      activeTurn: 0, activeStep: 0, transcript: [], selectedDiff: null,
      attachedImages: [], attachedFiles: [], imagePreview: null, scrollTargetTurn: null,
      inspectingSubagentId: null,
      commands: buildMergedCommands(ctx, agent, state.locale ?? 'zh-CN', state.fleet?.skills ?? []),
      registeredToolNames: safeListToolNames(ctx, agent),
    })
    bumpMutationSeq()
    for (const ev of sessionEvents) {
      if (ev.seq > lastAppliedSeq) { lastAppliedSeq = ev.seq; applySessionEvent(agent, ev, false) }
    }
    syncWorkflowRowsToFleet()
    hydrateSessionFeedbackAsync(agent.session.id)
    const lastTurn = safeReadLastTurn(ctx, agent.session)
    if (lastTurn > 0) setState('activeTurn', lastTurn)
    syncModelSelectionFromAgent(agent)
    const initialProj = safeReadProjections(projectionsSvc, agent.session)
    setState('projections', reconcile(initialProj)); syncDerivedSessionViews(agent, initialProj)
    if (typeof ctx.on === 'function') {
      const onDynamicCtxEvent = ctx.on.bind(ctx) as unknown as (
        event: string,
        listener: (...args: unknown[]) => void,
      ) => () => void
      perAgentDisposers.push(
        ctx.on('session/event', (session, ev) => {
          if (state.inspectingSubagentId !== null) {
            if (session.id === state.inspectingSubagentId && ev.seq > inspectedChildLastSeq) {
              inspectedChildLastSeq = ev.seq
              const childAgent = safeTry(() => ctx.agents?.get?.(session.id), undefined)
                ?? ({ ...agent, session } as unknown as Agent)
              applySessionEvent(childAgent, ev, false)
            }
            return
          }
          if (session.id !== agent.session.id || ev.seq <= lastAppliedSeq) return
          lastAppliedSeq = ev.seq; applySessionEvent(agent, ev, true)
          const rawEvType = (ev as unknown as { readonly type?: string }).type ?? ''
          const flushImmediately =
            rawEvType === 'turn/end' ||
            rawEvType === 'session/disposed' ||
            rawEvType === 'permission/preset' ||
            rawEvType === 'plan/mode' ||
            rawEvType === 'model/selection' ||
            rawEvType === 'session/title'
          scheduleOrFlushProjectionSync(agent, flushImmediately)
        }),
        onDynamicCtxEvent('session/disposed', (payload: unknown) => {
          const sid = isPlainRecord(payload) && typeof payload.id === 'string'
            ? payload.id
            : (typeof payload === 'string' ? payload : '')
          if (sid === '' || sid === agent.session.id) {
            skillScannedSeqBySession.delete(String(agent.session.id))
            activatedSkillsBySession.delete(String(agent.session.id))
            flushLiveProjectionSync(agent)
          }
        }),
        onDynamicCtxEvent('approval/request', (req: unknown, next?: unknown) =>
          onApprovalRequest(
            req as ApprovalRequest,
            typeof next === 'function' ? (next as () => Promise<ApprovalOutcome>) : undefined,
          ),
        ),
      )
      const registerGlobalAssistantStream = (): (() => void) | undefined => {
        const ctxOn = ctx.on as unknown as (
          event: string,
          listener: (payload: { readonly agent?: Agent; readonly frame?: AssistantStreamFrame }) => void,
          options?: { readonly global?: boolean },
        ) => () => void
        const listener = (payload: { readonly agent?: Agent; readonly frame?: AssistantStreamFrame }): void => {
          if (state.inspectingSubagentId !== null) return
          if (!payload || !payload.frame) return
          if (payload.agent && payload.agent.session.id !== agent.session.id) return
          handleStreamFrame(agent, payload.frame)
        }
        return safeTry(() => ctxOn.call(ctx, 'agent/assistant-stream', listener, { global: true }), undefined)
      }
      const globalStreamDisposer = registerGlobalAssistantStream()
      if (typeof globalStreamDisposer === 'function') {
        perAgentDisposers.push(globalStreamDisposer)
      }
    }
    if (agent.ctx !== undefined && typeof agent.ctx.on === 'function') {
      const onDynamicAgentEvent = agent.ctx.on.bind(agent.ctx) as unknown as (
        event: string,
        listener: (...args: unknown[]) => void,
      ) => () => void
      perAgentDisposers.push(
        agent.ctx.on('agent/status', ({ status }) => {
          setState('agentStatus', status)
          bumpMutationSeq()
          if (status === 'idle') {
            flushLiveProjectionSync(agent)
            invalidateFleetSnapshotCache()
            void triggerFleetRefresh(true)
          }
        }),
        agent.ctx.on('agent/assistant-stream', ({ frame }) => { if (state.inspectingSubagentId === null) handleStreamFrame(agent, frame) }),
        agent.ctx.on('agent/error', ({ error }) => {
          const errMeta = extractErrorMeta(error)
          recordTurnErrorNotice(errMeta.message, Date.now(), {
            ...(errMeta.code !== undefined ? { code: errMeta.code } : {}),
            ...(errMeta.status !== undefined ? { status: errMeta.status } : {}),
            ...(errMeta.retryAfterMs !== undefined ? { retryAfterMs: errMeta.retryAfterMs } : {}),
          })
        }),
        onDynamicAgentEvent('turn/error', (payload) => {
          const errObj = isPlainRecord(payload) && 'error' in payload ? payload.error : payload
          const errMeta = extractErrorMeta(errObj)
          const errTurn = isPlainRecord(payload) && typeof payload.turn === 'number' ? payload.turn : undefined
          const errStep = isPlainRecord(payload) && typeof payload.step === 'number' ? payload.step : undefined
          recordTurnErrorNotice(errMeta.message, Date.now(), {
            ...(errTurn !== undefined ? { turn: errTurn } : {}),
            ...(errStep !== undefined ? { step: errStep } : {}),
            ...(errMeta.code !== undefined ? { code: errMeta.code } : {}),
            ...(errMeta.status !== undefined ? { status: errMeta.status } : {}),
            ...(errMeta.retryAfterMs !== undefined ? { retryAfterMs: errMeta.retryAfterMs } : {}),
          })
        }),
        onDynamicAgentEvent('agent/request-error', (payload) => {
          if (!isPlainRecord(payload)) return
          const errTurn = typeof payload.turn === 'number' ? payload.turn : state.activeTurn
          const errStep = typeof payload.step === 'number' ? payload.step : state.activeStep
          const errObj = 'error' in payload ? payload.error : payload
          const errMeta = extractErrorMeta(errObj)
          const entry = getOrCreateStepTelemetry(String(agent.session.id), errTurn, Math.max(1, errStep))
          const friendly = formatFriendlyBridgeError(errMeta.message, {
            ...(errMeta.code !== undefined ? { code: errMeta.code } : {}),
            ...(errMeta.status !== undefined ? { status: errMeta.status } : {}),
            ...(errMeta.retryAfterMs !== undefined ? { retryAfterMs: errMeta.retryAfterMs } : {}),
          })
          entry.error = {
            turn: errTurn,
            step: Math.max(1, errStep),
            ...(friendly.code !== undefined ? { code: friendly.code } : {}),
            ...(friendly.status !== undefined ? { status: friendly.status } : {}),
            ...(friendly.retryAfterMs !== undefined ? { retryAfterMs: friendly.retryAfterMs } : {}),
            type: friendly.type,
            message: friendly.message,
            timestamp: Date.now(),
          }
          bumpMutationSeq()
        }),
        onDynamicAgentEvent('agent/inbox/spliced', () => {
          bumpMutationSeq()
          notifyLiveStreamListeners()
        }),
        onDynamicAgentEvent('agent/inbox/claimed', (payload) => {
          if (isPlainRecord(payload) && isPlainRecord(payload.message) && typeof payload.message.id === 'string') {
            claimedMessageIds.add(payload.message.id)
            bumpMutationSeq()
            notifyLiveStreamListeners()
          }
        }),
        agent.ctx.on('agent/inbox/discarded', ({ message }) => {
          const targetId = `user-${message.id}`
          mutateTranscript(items => items.filter(it => !(it.kind === 'user' && it.id === targetId && it.seq === undefined)))
          bumpMutationSeq()
          notifyLiveStreamListeners()
        }),
        onDynamicAgentEvent('approval/request', (req: unknown, next?: unknown) =>
          onApprovalRequest(
            req as ApprovalRequest,
            typeof next === 'function' ? (next as () => Promise<ApprovalOutcome>) : undefined,
          ),
        ),
        agent.ctx.on('user-questions/request', req => handleUserQuestionRequest(req)),
      )
    }
  }

  const refreshSessions = async (): Promise<readonly SessionSummaryItem[]> => {
    if (disposed || activeHandle === undefined) return state.recentSessions
    const summaries = await collectRecentSessions(ctx, projectionsSvc, activeHandle.agent.session)
    if (!disposed) {
      setState('recentSessions', thawForStore(summaries))
      bumpMutationSeq()
    }
    return summaries
  }
  const refreshPluginConfigs = async (): Promise<void> => {
    if (disposed) return
    const lsp = detectLspAvailability(ctx)
    const entries = await inspectLivePluginConfigs(ctx, activeHandle?.agent, new AbortController().signal)
    pluginEntryRefsById.clear()
    const sanitizedEntries: PluginConfigFormEntry[] = entries.map((item) => {
      if (item.entryRef !== undefined) pluginEntryRefsById.set(item.id, item.entryRef)
      return {
        ...thawForStore({
          id: item.id, patchId: item.patchId, pluginName: item.pluginName, status: item.status,
          currentValues: item.currentValues, inheritedValues: item.inheritedValues, fields: item.fields, limitations: item.limitations,
        }),
        ...(item.entryRef !== undefined ? { entryRef: item.entryRef } : {}),
      }
    })
    setState({ lspAvailable: lsp.available, lspLabel: lsp.label, pluginConfigs: sanitizedEntries })
    bumpMutationSeq()
  }
  const runSessionTransition = (task: () => Promise<void>): Promise<void> => {
    const next = transitionChain.then(task, task)
    transitionChain = next.catch(() => {})
    return next
  }
  const replaceActiveHandle = async (acquireNext: () => Promise<AgentHandle>, statusText: string): Promise<void> => {
    // P0 Fix: Acquire the next AgentHandle FIRST so if acquireNext() throws, the active handle remains live and unbroken!
    const nextHandle = await acquireNext()
    const previousHandle = activeHandle
    cancelAllPendingPrompts()
    activeCommandController?.abort(); activeCommandController = undefined
    if (hostServices.isShellCommandRunning()) await hostServices.interruptShellCommand()
    teardownPerAgentListeners()
    if (previousHandle !== undefined && previousHandle !== nextHandle) {
      await hostServices.closeIdleTerminalsForAgent(previousHandle.agent, 'switching session')
      if (typeof ctx.sessions?.flush === 'function') {
        await ctx.sessions.flush(previousHandle.agent.session).catch(() => false)
      }
      await previousHandle.dispose()
    }
    await bindHandle(nextHandle)
    await Promise.all([refreshSessions(), refreshAvailableModels(), refreshFleet()])
    setState('statusMessage', statusText)
    bumpMutationSeq()
  }
  const collectSessionImagePreviewEntries = (): ImagePreviewEntry[] => {
    const entries: ImagePreviewEntry[] = []
    const seen = new Set<string>()
    const pushUnique = (entry: ImagePreviewEntry): void => {
      const key = entry.hostPath ?? entry.id
      if (seen.has(key)) return
      seen.add(key)
      entries.push(entry)
    }
    for (const item of state.transcript) {
      if (!item) continue
      if ((item.kind === 'user' || item.kind === 'assistant') && item.images !== undefined) {
        for (const img of item.images) {
          if (img.offloaded === true) continue
          pushUnique({
            id: img.id, title: img.name, mediaType: img.mediaType,
            ...(img.bytes !== undefined ? { bytes: img.bytes } : {}),
            ...(img.hostPath !== undefined ? { hostPath: img.hostPath } : {}),
            ...(img.pngBytes !== undefined ? { pngBytes: img.pngBytes } : {}),
            ...(img.width !== undefined ? { width: img.width } : {}),
            ...(img.height !== undefined ? { height: img.height } : {}),
          })
        }
      } else if (item.kind === 'tool' && item.card.images !== undefined) {
        if (classifyToolSemantics(ctx, activeHandle?.agent, item.card.toolName, item.card.parsedArguments, undefined, (item.card.callView as { readonly kind?: string } | undefined)?.kind, item.card.resultView?.card).isInspection) continue
        for (const img of item.card.images) {
          if (img.offloaded === true) continue
          pushUnique({
            id: img.id, title: `${item.card.toolName}: ${img.name}`, mediaType: img.mediaType,
            ...(img.bytes !== undefined ? { bytes: img.bytes } : {}),
            ...(img.hostPath !== undefined ? { hostPath: img.hostPath } : {}),
            ...(img.pngBytes !== undefined ? { pngBytes: img.pngBytes } : {}),
            ...(img.width !== undefined ? { width: img.width } : {}),
            ...(img.height !== undefined ? { height: img.height } : {}),
          })
        }
      } else if (item.kind === 'deliverables') {
        for (const f of item.files) {
          if (!f.isImage) continue
          const hostPath = f.hostPath ?? path.resolve(state.cwd || startup.cwd, f.path)
          pushUnique({
            id: `deliverable-${item.callId}-${f.displayPath}`,
            title: f.description !== undefined ? `${f.displayPath} — ${f.description}` : f.displayPath,
            hostPath,
          })
        }
      }
    }
    for (const f of state.fleet?.deliverables ?? []) {
      if (!f.isImage) continue
      const hostPath = f.hostPath ?? path.resolve(state.cwd || startup.cwd, f.path)
      pushUnique({
        id: `deliverable-${f.callId}-${f.displayPath}`,
        title: f.description !== undefined ? `${f.displayPath} — ${f.description}` : f.displayPath,
        hostPath,
      })
    }
    for (const m of state.attachedImages ?? []) {
      const hostPath = m.hostPath ?? path.resolve(state.cwd || startup.cwd, m.path)
      pushUnique({
        id: m.attachmentId ?? m.path,
        title: path.basename(m.path),
        mediaType: m.mediaType,
        bytes: m.bytes,
        hostPath,
      })
    }
    return entries
  }
  const openImagePreview = (items: readonly ImagePreviewEntry[], initialIndex = 0): void => {
    if (disposed) return
    const resolved = items.length > 0 ? [...items] : collectSessionImagePreviewEntries()
    if (resolved.length === 0) {
      pushToast(state.locale === 'en-US' ? 'No images in current session' : '当前会话暂无可预览的图像')
      return
    }
    const clampedIndex = Math.max(0, Math.min(resolved.length - 1, Math.floor(Number.isFinite(initialIndex) ? initialIndex : 0)))
    setState({
      imagePreview: thawForStore({ items: resolved, index: clampedIndex }),
      activeDialog: 'image-preview',
      activeModalSubview: undefined,
      activeModalItemId: undefined,
      activeModalRoute: null,
    })
    void (async () => {
      const hydrated = await hostServices.hydrateImagePreviewEntries(resolved)
      if (!disposed && state.activeDialog === 'image-preview') {
        const curIdx = state.imagePreview?.index ?? clampedIndex
        setState('imagePreview', thawForStore({ items: hydrated, index: Math.max(0, Math.min(hydrated.length - 1, curIdx)) }))
      }
    })()
  }
  const applyDialogState = (dialog: ActiveDialogKind, subview?: string, itemId?: string): void => {
    if (disposed) return
    if (dialog !== 'account') hostServices.resetSignOutConfirmation()
    if (dialog === 'image-preview' && (state.imagePreview === null || state.imagePreview === undefined || state.imagePreview.items.length === 0)) {
      openImagePreview([], 0)
      return
    }
    const nextSubview = dialog === 'none' ? undefined : subview
    const nextItemId = dialog === 'none' ? undefined : itemId
    const nextRoute: ModalRouteTarget | null = dialog === 'none'
      ? null
      : (nextSubview !== undefined || nextItemId !== undefined
        ? thawForStore({
            surface: dialog,
            ...(nextSubview !== undefined ? { subview: nextSubview } : {}),
            ...(nextItemId !== undefined ? { itemId: nextItemId } : {}),
          })
        : null)
    setState({
      activeDialog: dialog,
      activeModalSubview: nextSubview,
      activeModalItemId: nextItemId,
      activeModalRoute: nextRoute,
      ...(dialog === 'none' ? { modelPickerQuery: '' } : {}),
    })
    if (dialog === 'settings' || dialog === 'plugins') { void refreshPluginConfigs(); void refreshFleet() }
    else if (dialog === 'sessions') { void refreshSessions(); void refreshFleet() }
    else if (dialog === 'models') void refreshAvailableModels()
    else if (dialog === 'account') void hostServices.refreshAccountState()
    else if (dialog === 'mcp' || dialog === 'skills' || dialog === 'tasks' || dialog === 'changes' || dialog === 'status') void refreshFleet()
  }
  applyModalDialogState = applyDialogState
  const setActiveDialog = (dialog: ActiveDialogKind, subview?: string, itemId?: string): void => {
    if (disposed) return
    syncingModalRoute = true
    try {
      if (dialog === 'none') hostServices.closeModalRoute()
      else if (subview !== undefined || itemId !== undefined) {
        hostServices.openModalWithRoute({
          surface: dialog,
          ...(subview !== undefined ? { subview } : {}),
          ...(itemId !== undefined ? { itemId } : {}),
        })
      } else {
        hostServices.closeModalRoute()
      }
    } finally {
      syncingModalRoute = false
    }
    applyDialogState(dialog, subview, itemId)
  }
  const openModalWithRoute = (target: ModalRouteTarget): void => {
    if (disposed) return
    hostServices.openModalWithRoute(target)
  }
  const applyTheme = (themeName: ThemeName, mode?: ThemeModeName): void => {
    if (disposed) return
    const nextMode = mode ?? state.themeMode
    setState({ themeName, themeMode: nextMode, statusMessage: `Theme: ${themeName} (${nextMode})` })
    bumpMutationSeq()
    if (state.account?.attempt?.phase === 'waiting-browser') void hostServices.refreshAccountState()
  }
  const setCollaborationMode = async (mode: CollaborationMode): Promise<void> => {
    if (disposed) return
    if (mode === 'followup' || mode === 'steer') lastNonPlanMode = mode
    applyCollaborationModeToHost(ctx, activeHandle?.agent, mode)
    setState('collaborationMode', mode)
    bumpMutationSeq()
    refreshRegisteredToolNames()
  }
  const togglePlanMode = async (): Promise<void> => setCollaborationMode(state.collaborationMode === 'plan' ? lastNonPlanMode : 'plan')
  const cycleReasoningEffort = async (): Promise<void> => {
    if (disposed) return
    const res = await cycleModelReasoningEffort(
      ctx,
      activeHandle?.agent,
      state.provider,
      state.model,
      state.reasoningEffort,
      state.locale ?? 'zh-CN',
    )
    setState({ supportedEfforts: thawForStore([...res.efforts]), reasoningEffort: res.nextEffort })
    bumpMutationSeq()
    pushToast(res.toast)
    await refreshAvailableModels()
  }
  const setReasoningEffort = async (effort: string | null): Promise<void> => {
    if (disposed) return
    const res = await setModelReasoningEffort(
      ctx,
      activeHandle?.agent,
      state.provider,
      state.model,
      effort,
      state.locale ?? 'zh-CN',
    )
    if (!res.ok) {
      setInlineError('prompt', res.error)
      return
    }
    clearInlineError('prompt')
    setState({ supportedEfforts: thawForStore([...res.efforts]), reasoningEffort: res.nextEffort })
    bumpMutationSeq()
    pushToast(res.toast)
    await refreshAvailableModels()
  }
  const applyFleetOutcome = async <T>(scope: InlineErrorScope, res: FleetActionOutcome<T>, onOk?: (val: T) => Promise<void> | void): Promise<void> => {
    if (!res.ok) { setInlineError(scope, res.error); return }
    clearInlineError(scope)
    if (res.toast !== undefined) pushToast(res.toast)
    await onOk?.(res.value)
  }

  const initialHandle = startup.resumeSessionId !== undefined && startup.resumeSessionId.trim().length > 0
    ? await resumeSessionAgent(startup.resumeSessionId.trim()) : await createSessionAgent(mintFreshSessionId(), startup.cwd)
  await bindHandle(initialHandle)
  if (initialCollabMode === 'plan') applyCollaborationModeToHost(ctx, initialHandle.agent, 'plan')

  if (typeof ctx.on === 'function') {
    const onDynamicEvent = ctx.on.bind(ctx) as unknown as (event: string, listener: (...args: unknown[]) => void) => () => void
    const ensureWorkflowEntry = (info: unknown): WorkflowRunRow | undefined => {
      const idMeta = readWorkflowIdentity(info)
      if (idMeta === undefined || !canAcceptGlobalWorkflowEvent(idMeta.runId, info)) return undefined
      const existing = workflowRunsById.get(idMeta.runId)
      if (existing !== undefined) return existing
      getOrCreateWorkflowDedup(idMeta.runId)
      const created: WorkflowRunRow = {
        runId: idMeta.runId,
        name: idMeta.name,
        description: idMeta.description,
        status: 'running',
        logs: [],
        activeAgents: 0,
        totalAgents: 0,
      }
      workflowRunsById.set(idMeta.runId, created)
      return created
    }
    const handleGlobalWorkflowAgentStart = (info: unknown, child: unknown): void => {
      if (disposed) return
      const cur = ensureWorkflowEntry(info)
      if (cur === undefined) return
      if (recordWorkflowAgentStart(cur.runId, child, 'workflow')) {
        syncWorkflowRowsToFleet()
      }
    }
    const handleGlobalWorkflowAgentEnd = (info: unknown, child: unknown): void => {
      if (disposed) return
      const cur = ensureWorkflowEntry(info)
      if (cur === undefined) return
      if (recordWorkflowAgentEnd(cur.runId, child, 'workflow')) {
        syncWorkflowRowsToFleet()
      }
    }
    const onConfigReload = (): void => { if (!disposed) void refreshPluginConfigs() }
    const onModelsReload = (): void => { if (!disposed) void refreshAvailableModels() }
    const onFleetReload = (): void => { if (!disposed) void refreshFleet() }
    globalDisposers.push(
      ctx.on('schedule/resolve-agent', async (sessionId, next) => {
        const outcome = await resolveOrRestoreScheduledAgent(sessionId)
        if (outcome.agent !== undefined) return outcome.agent
        return next()
      }),
      ctx.on('session/event', (session, ev) => {
        if (disposed || activeHandle === undefined) return
        const dyn = ev as unknown as { readonly type: string; readonly data?: unknown }
        if ((dyn.type === 'tool-workflow/run-start' || dyn.type === 'tool-workflow/run-started') && isPlainRecord(dyn.data) && typeof dyn.data.runId === 'string') {
          const runId = dyn.data.runId
          if (session.id !== activeHandle.agent.session.id) {
            foreignWorkflowRunIds.add(runId)
            ownedWorkflowRunIds.delete(runId)
            pendingWorkflowRunIds.delete(runId)
            workflowDedupByRunId.delete(runId)
            if (workflowRunsById.delete(runId)) syncWorkflowRowsToFleet()
          } else {
            foreignWorkflowRunIds.delete(runId)
            ownedWorkflowRunIds.add(runId)
            pendingWorkflowRunIds.delete(runId)
          }
        }
      }),
      ctx.on('commands/change', () => {
        if (!disposed && activeHandle !== undefined) {
          setState('commands', buildMergedCommands(ctx, activeHandle.agent, state.locale ?? 'zh-CN', state.fleet?.skills ?? []))
          bumpMutationSeq()
        }
      }),
      ctx.on('tools/change', () => { if (!disposed && activeHandle !== undefined) refreshRegisteredToolNames(activeHandle.agent) }),
      onDynamicEvent('tools/result', (exec) => {
        if (!disposed && activeHandle !== undefined && isPlainRecord(exec) && exec.name === 'skill' && exec.agent === activeHandle.agent) {
          refreshRegisteredToolNames(activeHandle.agent)
        }
      }),
      onDynamicEvent('agent-preset/selected', (sessionId, agentPreset) => {
        if (!disposed && activeHandle !== undefined && sessionId === activeHandle.agent.session.id && typeof agentPreset === 'string') {
          setState('activePreset', agentPreset)
          refreshRegisteredToolNames(activeHandle.agent)
          setState('commands', buildMergedCommands(ctx, activeHandle.agent, state.locale ?? 'zh-CN', state.fleet?.skills ?? []))
          bumpMutationSeq()
          void refreshFleet()
        }
      }),
      ctx.on('app-boot/config-reload', onConfigReload), ctx.on('loader/config-update', onConfigReload),
      onDynamicEvent('settings/document-updated', () => {
        if (!disposed) {
          void refreshPluginConfigs()
          void refreshAvailableModels()
        }
      }),
      ctx.on('llm/adapters-updated', onModelsReload), ctx.on('llm/models-updated', onModelsReload),
      ctx.on('mcp-manager/status', onFleetReload), ctx.on('skills/change', onFleetReload), ctx.on('schedule/changed', onFleetReload),
      ctx.on('goal/activation-changed', onFleetReload),
      onDynamicEvent('subagent/catalog', onFleetReload),
      ctx.on('subagent/start', (info) => {
        if (!disposed && isPlainRecord(info) && typeof info.id === 'string') {
          const prev = subagentSettlementById.get(info.id)
          if (prev?.stopReason !== undefined) {
            const { stopReason: _cleared, ...rest } = prev
            subagentSettlementById.set(info.id, rest)
          }
        }
        onFleetReload()
      }),
      ctx.on('subagent/end', (info) => {
        if (!disposed && isPlainRecord(info) && typeof info.id === 'string') {
          const prev = subagentSettlementById.get(info.id)
          const existingRow = state.fleet?.subagents.find(s => s.sessionId === info.id)
          const liveChild = safeTry(() => ctx.agents?.get?.(SessionId(info.id as string)), undefined)
          const liveSel = liveChild?.model?.current?.()
          const model = liveSel !== undefined && liveSel.provider.length > 0 && liveSel.model.length > 0
            ? `${liveSel.provider}/${liveSel.model}`
            : (existingRow?.model ?? prev?.model)
          const elapsedMs = existingRow?.elapsedMs ?? prev?.elapsedMs
          const stopReason = typeof info.stopReason === 'string' ? info.stopReason : prev?.stopReason
          subagentSettlementById.set(info.id, {
            ...(stopReason !== undefined ? { stopReason } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(elapsedMs !== undefined ? { elapsedMs } : {}),
          })
        }
        onFleetReload()
      }),
      ctx.on('plugin-manager/changed', () => { if (!disposed) { invalidateFleetSnapshotCache(); void triggerFleetRefresh(true); void refreshPluginConfigs() } }),
      onDynamicEvent('plugin-market/changed', onFleetReload),
      ctx.on('permission-presets/catalog-changed', () => {
        if (!disposed && activeHandle !== undefined) syncDerivedSessionViews(activeHandle.agent, state.projections)
      }),
      onDynamicEvent('workflow/start', (info) => {
        if (disposed) return
        const idMeta = readWorkflowIdentity(info)
        if (idMeta === undefined || !canAcceptGlobalWorkflowEvent(idMeta.runId, info)) return
        const existing = workflowRunsById.get(idMeta.runId)
        getOrCreateWorkflowDedup(idMeta.runId)
        workflowRunsById.set(idMeta.runId, {
          runId: idMeta.runId,
          name: idMeta.name,
          description: idMeta.description || (existing?.description ?? ''),
          status: 'running',
          ...(existing?.currentPhase !== undefined ? { currentPhase: existing.currentPhase } : {}),
          logs: existing?.logs ?? [],
          activeAgents: existing?.activeAgents ?? 0,
          totalAgents: existing?.totalAgents ?? 0,
        })
        syncWorkflowRowsToFleet()
      }),
      onDynamicEvent('workflow/phase', (info, title) => {
        if (disposed) return
        const cur = ensureWorkflowEntry(info)
        if (cur === undefined || typeof title !== 'string') return
        workflowRunsById.set(cur.runId, { ...cur, currentPhase: title })
        syncWorkflowRowsToFleet()
      }),
      onDynamicEvent('workflow/log', (info, msg) => {
        if (disposed) return
        const cur = ensureWorkflowEntry(info)
        if (cur === undefined || typeof msg !== 'string') return
        const safeLine = hostServices.redactText(msg)
        const nextLogs = [...cur.logs, safeLine]
        workflowRunsById.set(cur.runId, {
          ...cur,
          logs: nextLogs.length > MAX_WORKFLOW_LOGS ? nextLogs.slice(nextLogs.length - MAX_WORKFLOW_LOGS) : nextLogs,
        })
        syncWorkflowRowsToFleet()
      }),
      onDynamicEvent('workflow/agent-start', handleGlobalWorkflowAgentStart),
      onDynamicEvent('workflow/agent-started', handleGlobalWorkflowAgentStart),
      onDynamicEvent('workflow/agent-end', handleGlobalWorkflowAgentEnd),
      onDynamicEvent('workflow/agent-ended', handleGlobalWorkflowAgentEnd),
      onDynamicEvent('workflow/end', (info, result) => {
        if (disposed) return
        const cur = ensureWorkflowEntry(info)
        if (cur === undefined) return
        const sr = isPlainRecord(result) ? result.stopReason : undefined
        const status: WorkflowRunRow['status'] = sr === 'cancelled' ? 'cancelled' : (sr === 'error' ? 'error' : 'completed')
        const totalAgents = isPlainRecord(result) && typeof result.agentsStarted === 'number'
          ? Math.max(cur.totalAgents, result.agentsStarted)
          : cur.totalAgents
        workflowRunsById.set(cur.runId, { ...cur, status, activeAgents: 0, totalAgents })
        syncWorkflowRowsToFleet()
      }),
    )
  }
  const jobsSvc = safeCtxGet<JobRegistry>(ctx, 'jobs')
  if (jobsSvc?.events !== undefined && typeof jobsSvc.events.subscribe === 'function') {
    globalDisposers.push(jobsSvc.events.subscribe({ owners: 'all' }, () => { if (!disposed) void refreshFleet() }))
  }
  if (projectionsSvc !== undefined && typeof projectionsSvc.onEventChanged === 'function') {
    globalDisposers.push(projectionsSvc.onEventChanged((session) => {
      if (!disposed && activeHandle !== undefined && session.id === activeHandle.agent.session.id) {
        scheduleOrFlushProjectionSync(activeHandle.agent, false)
      }
    }))
  }

  await Promise.all([refreshAvailableModels(), refreshSessions(), refreshPluginConfigs(), hostServices.refreshAccountState(), refreshFleet()])

  const selectModel = async (provider: string, model: string, reasoningEffort?: string | null): Promise<void> => {
    if (disposed) return
    const [cleanProvider, cleanModel] = [provider.trim(), model.trim()]
    if (cleanProvider.length === 0 || cleanModel.length === 0) return

    const llm = safeCtxGet<LlmRuntime>(ctx, 'llm')
    if (llm !== undefined && typeof llm.isModelInCatalog === 'function') {
      let inCatalog = false
      try {
        inCatalog = Boolean(await llm.isModelInCatalog(cleanProvider, cleanModel))
      } catch {
        inCatalog = false
      }
      if (!inCatalog) {
        setInlineError(
          'prompt',
          state.locale === 'en-US'
            ? `Model ${cleanProvider}/${cleanModel} is not in the active model catalog. Configure credentials first or choose an enabled model.`
            : `模型 ${cleanProvider}/${cleanModel} 不在当前可用模型目录中，请先配置对应凭证或选择已启用模型。`,
        )
        return
      }
    }

    const agent = requireActiveAgent()
    const caps = await inspectModelCapabilities(ctx, cleanProvider, cleanModel)
    let resolvedEffort: string | undefined
    if (caps.efforts.length > 0) {
      if (typeof reasoningEffort === 'string' && reasoningEffort.trim().length > 0) {
        const matched = caps.efforts.find(e => e.toLowerCase() === reasoningEffort.trim().toLowerCase())
        if (matched !== undefined) resolvedEffort = matched
      }
      if (resolvedEffort === undefined && reasoningEffort === undefined) {
        const currentEffort = agent.model.current()?.reasoningEffort
        if (currentEffort !== undefined) {
          const matchedCur = caps.efforts.find(e => e.toLowerCase() === String(currentEffort).toLowerCase())
          if (matchedCur !== undefined) resolvedEffort = matchedCur
        }
      }
      if (resolvedEffort === undefined && caps.defaultEffort !== undefined) {
        const matchedDef = caps.efforts.find(e => e.toLowerCase() === caps.defaultEffort!.toLowerCase())
        if (matchedDef !== undefined) resolvedEffort = matchedDef
      }
    }

    const nextSel: ModelSelection = {
      provider: cleanProvider,
      model: cleanModel,
      ...(resolvedEffort !== undefined ? { reasoningEffort: brandString<ReasoningEffortId>(resolvedEffort) } : {}),
    }
    clearInlineError('prompt')
    agent.model.select(nextSel)
    const defaultModelSvc = safeCtxGet<AgentDefaultModelConfig>(ctx, 'agentDefaultModel')
    if (defaultModelSvc !== undefined && typeof defaultModelSvc.saveSelection === 'function') {
      await defaultModelSvc.saveSelection(nextSel).catch(() => undefined)
    }

    activeModelContextWindow = caps.contextWindow
    setState({
      provider: cleanProvider,
      model: cleanModel,
      reasoningEffort: resolvedEffort ?? null,
      supportedEfforts: thawForStore([...caps.efforts]),
      statusMessage: `Model set to ${cleanProvider}/${cleanModel}`,
    })
    bumpMutationSeq()
    refreshRegisteredToolNames(agent)
    await refreshAvailableModels()
    if (activeHandle !== undefined) syncDerivedSessionViews(activeHandle.agent, state.projections)
  }

  const inspectSubagent = async (childSessionId: string | null): Promise<void> => {
    if (disposed || activeHandle === undefined) return
    const rootAgent = activeHandle.agent
    const cleanChildId = childSessionId?.trim() ?? ''
    if (cleanChildId.length === 0 || cleanChildId === rootAgent.session.id) {
      if (state.inspectingSubagentId === null) return
      inspectedChildLastSeq = -1
      lastAppliedSeq = -1
      seenSkillNotices.clear()
      seenCompactionIds.clear()
      setState({ inspectingSubagentId: null, transcript: [], selectedDiff: null, scrollTargetTurn: null })
      bumpMutationSeq()
      const rootEvents = await rootAgent.session.readEvents().catch(() => [])
      for (const ev of rootEvents) {
        if (ev.seq > lastAppliedSeq) {
          lastAppliedSeq = ev.seq
          applySessionEvent(rootAgent, ev, false)
        }
      }
      hydrateSessionFeedbackAsync(rootAgent.session.id)
      const nextProj = safeReadProjections(projectionsSvc, rootAgent.session)
      setState('projections', reconcile(nextProj))
      syncDerivedSessionViews(rootAgent, nextProj)
      pushToast(state.locale === 'en-US' ? 'Returned to parent session' : '已返回主会话视图')
      return
    }

    const liveChildAgent = safeTry(() => ctx.agents?.get?.(SessionId(cleanChildId)), undefined)
    const liveChildSess = safeTry(() => ctx.sessions?.get?.(SessionId(cleanChildId)), undefined) ?? liveChildAgent?.session
    let childEvents: readonly SessionEvent[] | undefined
    if (liveChildSess !== undefined && typeof liveChildSess.readEvents === 'function') {
      childEvents = await liveChildSess.readEvents().catch(() => undefined)
    }
    if (childEvents === undefined) {
      const sessionQuery = safeCtxGet<SessionQueryEngine>(ctx, 'sessionQuery')
      if (sessionQuery !== undefined && typeof sessionQuery.observeSession === 'function') {
        let observed: Awaited<ReturnType<SessionQueryEngine['observeSession']>> | undefined
        try {
          observed = await sessionQuery.observeSession(SessionId(cleanChildId))
          childEvents = [...observed.events]
        } catch {
          childEvents = undefined
        } finally {
          if (observed !== undefined) {
            safeTry(() => (observed as unknown as { [Symbol.dispose]?: () => void })[Symbol.dispose]?.(), undefined)
          }
        }
      }
    }
    if (childEvents === undefined) {
      const persistence = safeCtxGet<{
        open?: (id: SessionId, mode: 'read') => Promise<{ read: (start: number, count: number) => Promise<readonly SessionEvent[]>; close?: () => Promise<void> | void }>
        readEvents?: (id: SessionId) => Promise<readonly SessionEvent[]>
      }>(ctx, 'sessionPersistence')
      if (persistence !== undefined && typeof persistence.open === 'function') {
        let handle: { read: (start: number, count: number) => Promise<readonly SessionEvent[]>; close?: () => Promise<void> | void } | undefined
        try {
          handle = await persistence.open(SessionId(cleanChildId), 'read')
          const evs = await handle.read(0, Number.MAX_SAFE_INTEGER)
          if (Array.isArray(evs)) childEvents = [...evs]
        } catch {
          childEvents = undefined
        } finally {
          await Promise.resolve(handle?.close?.()).catch(() => undefined)
        }
      } else if (persistence !== undefined && typeof persistence.readEvents === 'function') {
        childEvents = await persistence.readEvents(SessionId(cleanChildId)).catch(() => undefined)
      }
    }
    if (childEvents === undefined) {
      setInlineError(
        'prompt',
        state.locale === 'en-US'
          ? `Unable to inspect subagent ${cleanChildId}: session events are unavailable.`
          : `无法读取子代理 ${cleanChildId} 的会话记录。`,
      )
      return
    }

    clearInlineError('prompt')
    inspectedChildLastSeq = -1
    seenSkillNotices.clear()
    seenCompactionIds.clear()
    setState({
      inspectingSubagentId: cleanChildId,
      transcript: [],
      selectedDiff: null,
      scrollTargetTurn: null,
    })
    bumpMutationSeq()
    const projectionAgent: Agent = liveChildAgent ?? ({
      ...rootAgent,
      session: liveChildSess ?? ({
        ...rootAgent.session,
        id: SessionId(cleanChildId),
        deriveEventMessage: undefined,
      } as unknown as Session),
    } as unknown as Agent)

    const savedTurn = state.activeTurn
    const savedStep = state.activeStep
    for (const ev of childEvents) {
      if (ev.seq > inspectedChildLastSeq) {
        inspectedChildLastSeq = ev.seq
        applySessionEvent(projectionAgent, ev, false)
      }
    }
    setState({ activeTurn: savedTurn, activeStep: savedStep })
    bumpMutationSeq()
    pushToast(
      state.locale === 'en-US'
        ? `Inspecting subagent ${cleanChildId.slice(0, 12)}`
        : `正在查看子代理 ${cleanChildId.slice(0, 12)}`,
    )
  }

  const switchSession = async (targetSessionId: string): Promise<void> => {
    const cleanTarget = targetSessionId.trim()
    if (disposed || cleanTarget.length === 0) return
    if (cleanTarget === activeHandle?.agent.session.id) {
      if (state.inspectingSubagentId !== null) {
        await inspectSubagent(null)
      }
      return
    }
    await runSessionTransition(() => replaceActiveHandle(() => resumeSessionAgent(cleanTarget), `Switched to session ${cleanTarget}`))
  }

  const createNewSession = async (): Promise<void> => {
    if (!disposed) await runSessionTransition(async () => {
      const freshId = mintFreshSessionId()
      await replaceActiveHandle(() => createSessionAgent(freshId, state.cwd || startup.cwd), `Created session ${freshId}`)
    })
  }

  const clearTranscriptView = (): void => {
    if (disposed) return
    seenSkillNotices.clear()
    seenCompactionIds.clear()
    clearInlineError('prompt')
    setState({ transcript: [], scrollTargetTurn: null })
    bumpMutationSeq()
    pushToast(state.locale === 'en-US' ? 'Cleared transcript view' : '已清空当前对话视图')
  }

  const registerQuitHandler = (handler: () => void): void => {
    if (typeof handler === 'function') quitHandlers.add(handler)
  }

  const requestQuit = (): void => {
    if (disposed) return
    setState('statusMessage', 'Quitting DSH TUI')
    for (const handler of [...quitHandlers]) {
      safeTry(() => handler(), undefined)
    }
  }

  const renameSession = async (sessionId: string, title: string): Promise<void> => {
    if (disposed) return
    const targetId = sessionId.trim() || state.sessionId
    const res = await renameSessionAction(ctx, targetId, title, state.locale ?? 'zh-CN')
    await applyFleetOutcome('prompt', res, async (acceptedTitle) => {
      if (targetId === activeHandle?.agent.session.id) {
        setState('sessionTitle', acceptedTitle)
        bumpMutationSeq()
      }
      await refreshSessions()
    })
  }

  const forkSession = async (sessionId?: string, atSeq?: number): Promise<string | null> => {
    if (disposed) return null
    const targetId = (sessionId?.trim() || activeHandle?.agent.session.id || state.sessionId).trim()
    if (targetId.length === 0) return null
    const res = await forkSessionAction(ctx, targetId, atSeq, state.locale ?? 'zh-CN')
    if (!res.ok) {
      setInlineError('prompt', res.error)
      return null
    }
    clearInlineError('prompt')
    if (res.toast !== undefined) pushToast(res.toast)
    const outcome: ForkedSessionOutcome = res.value
    if (outcome.handle !== undefined) {
      const forkedHandle = outcome.handle
      await runSessionTransition(() => replaceActiveHandle(async () => forkedHandle, `Forked session ${outcome.sessionId}`))
    } else if (typeof ctx.agents?.resume === 'function') {
      await switchSession(outcome.sessionId).catch(async () => { await refreshSessions() })
    } else {
      await refreshSessions()
    }
    return outcome.sessionId
  }

  const copyLastAssistantMessage = async (): Promise<boolean> => {
    if (disposed) return false
    for (let i = state.transcript.length - 1; i >= 0; i -= 1) {
      const item = state.transcript[i]
      if (!item) continue
      if (item.kind === 'assistant' && item.text.trim().length > 0) {
        return hostServices.copyToClipboard(
          item.text,
          state.locale === 'en-US' ? 'Copied last assistant reply' : '已复制最新助手回复',
        )
      }
    }
    pushToast(state.locale === 'en-US' ? 'No assistant message to copy' : '当前会话暂无可复制的助手回复')
    return false
  }

  const setAgentPreset = async (presetName: string): Promise<void> =>
    applyFleetOutcome('prompt', await selectAgentPresetAction(ctx, activeHandle?.agent, presetName, state.locale ?? 'zh-CN'), async (val) => {
      setState('activePreset', val)
      if (activeHandle !== undefined) {
        refreshRegisteredToolNames(activeHandle.agent)
        setState('commands', buildMergedCommands(ctx, activeHandle.agent, state.locale ?? 'zh-CN', state.fleet?.skills ?? []))
      }
      bumpMutationSeq()
      await refreshFleet()
    })

  const submitMessageFeedback = async (rating: 'up' | 'down', note?: string): Promise<void> =>
    applyFleetOutcome('prompt', await submitMessageFeedbackAction(ctx, activeHandle?.agent.session, rating, note, state.locale ?? 'zh-CN'), (msgId) => {
      feedbackByMessageId.set(msgId, rating)
      mutateTranscript(items => items.map(it => (it && it.kind === 'assistant' && it.messageId === msgId ? { ...it, feedbackRating: rating } : it)))
    })

  const exportSessionZipArchive = async (agent: Agent, cmdArgs: string): Promise<void> => {
    const outFile = path.resolve(
      state.cwd || startup.cwd,
      cmdArgs.toLowerCase() === 'zip' ? sessionLogZipFilename(agent.session.id) : cmdArgs,
    )
    try {
      if (typeof ctx.sessions?.flush === 'function') {
        await ctx.sessions.flush(agent.session).catch(() => false)
      }
      const deps = sessionLogExportDeps(ctx)
      const events = await agent.session.readEvents().catch(() => [])
      const persistedLog = deps.sessionPersistence !== undefined
        ? await readSessionLogText(deps.sessionPersistence, agent.session.id).catch(() => undefined)
        : undefined
      const rootContent = persistedLog ?? serializeSessionLog(agent.session.header, events)
      const includeDescendants = deps.sessionQuery !== undefined && deps.sessionPersistence !== undefined
      const readyDeps: SessionLogExportReady = {
        sessionQuery: deps.sessionQuery ?? ({
          traceSessionLineage: async () => ({
            target: { header: agent.session.header, live: true, persisted: false },
            ancestors: [],
            descendants: [],
            complete: true,
            root: { header: agent.session.header, live: true, persisted: false },
          }),
        } as unknown as SessionLogExportReady['sessionQuery']),
        sessionPersistence: deps.sessionPersistence ?? ({} as unknown as SessionLogExportReady['sessionPersistence']),
        attachments: deps.attachments ?? ({
          readImage: async () => ({ data: new Uint8Array(), attachment: {} }),
          readFileStream: async function* () { /* empty */ },
        } as unknown as SessionLogExportReady['attachments']),
        sessions: deps.sessions,
      }
      const stream = streamSessionLogZip(
        readyDeps, rootContent, agent.session.id, includeDescendants,
        DEFAULT_SESSION_LOG_COMPRESSION_LEVEL, new AbortController().signal,
      )
      const reader = stream.getReader()
      const chunks: Buffer[] = []
      while (true) {
        const next = await reader.read()
        if (next.done) break
        if (next.value !== undefined) chunks.push(Buffer.from(next.value))
      }
      await mkdir(path.dirname(outFile), { recursive: true })
      await writeFile(outFile, Buffer.concat(chunks), { mode: 0o600 })
      pushToast(state.locale === 'en-US' ? `Exported session archive to ${path.basename(outFile)}` : `已导出会话归档至 ${path.basename(outFile)}`)
    } catch (error) {
      setInlineError(
        'prompt',
        state.locale === 'en-US'
          ? `Failed to export ZIP archive: ${errorMessageText(error)}`
          : `导出 ZIP 会话归档失败：${errorMessageText(error)}`,
      )
    }
  }

  const submitPromptToAgent = async (
    agent: Agent,
    trimmed: string,
    mode?: 'followup' | 'steer',
  ): Promise<void> => {
    if (state.inspectingSubagentId !== null) {
      await inspectSubagent(null)
    }
    let imageBlocks: readonly ContentBlock[] = []
    let optimisticImages: readonly TranscriptImageItem[] = []
    if (extractImageMentionTokens(trimmed).length > 0) {
      try {
        const consumed = await hostServices.consumeAdmittedImagesForPrompt(trimmed)
        imageBlocks = consumed.imageBlocks
        optimisticImages = consumed.transcriptImages
      } catch (error) {
        setInlineError('prompt', errorMessageText(error))
        return
      }
    }
    hostServices.clearStagedAttachments()
    ensureReferencedSkillsUnlocked(agent, trimmed)
    const effectiveMode: PromptDeliveryMode = mode ?? (state.collaborationMode === 'steer' ? 'steer' : lastNonPlanMode)
    const hasSessionRefResolver = (
      safeCtxGet(ctx, 'sessionReferenceResolver') ?? safeCtxGet(ctx, 'sessionReferences')
    ) !== undefined
    const outboundText = hasSessionRefResolver ? rewriteShorthandSessionMentions(trimmed) : trimmed
    const displaySafeText = hostServices.redactText(trimmed)
    const clientTimeZone = resolveCanonicalClientTimeZone()
    const userMessage = createUserMessage({
      content: [...imageBlocks, { type: 'text', text: outboundText }],
      source: { kind: 'user', clientTimeZone } as unknown as UserMessage['source'],
    })
    submittedModes.set(userMessage.id, effectiveMode)
    // Native ReactLoopInbox semantics: while a turn is running, do not push a fake optimistic
    // user bubble into transcript before `agent/inbox/claimed` / `user/message` lands.
    if (agent.status !== 'running' && state.agentStatus !== 'running') {
      const optimisticId = `user-${userMessage.id}`
      mutateTranscript(items => (
        items.some(it => it !== undefined && it.kind === 'user' && it.id === optimisticId)
          ? items
          : [
            ...items,
            {
              kind: 'user',
              id: optimisticId,
              messageId: String(userMessage.id),
              text: displaySafeText,
              timestamp: Date.now(),
              mode: effectiveMode,
              ...(optimisticImages.length > 0 ? { images: optimisticImages } : {}),
            },
          ]
      ))
    }
    try {
      if (effectiveMode === 'steer') {
        await Promise.resolve(agent.steer(userMessage))
        setState('statusMessage', 'Sent steering message')
      } else if (typeof agent.followup === 'function') {
        await Promise.resolve(agent.followup(userMessage))
        setState('statusMessage', 'Sent prompt')
      } else if (typeof (agent as unknown as { run?: (m: unknown) => Promise<unknown> }).run === 'function') {
        await (agent as unknown as { run: (m: unknown) => Promise<unknown> }).run(userMessage)
        setState('statusMessage', 'Sent prompt')
      }
      bumpMutationSeq()
    } catch (error) {
      const errMeta = extractErrorMeta(error)
      recordTurnErrorNotice(errMeta.message, Date.now(), {
        ...(errMeta.code !== undefined ? { code: errMeta.code } : {}),
        ...(errMeta.status !== undefined ? { status: errMeta.status } : {}),
        ...(errMeta.retryAfterMs !== undefined ? { retryAfterMs: errMeta.retryAfterMs } : {}),
      })
    }
  }

  const findMatchingDiscoveredSkill = async (rawToken: string): Promise<SkillCatalogRow | undefined> => {
    const cleanLower = rawToken.trim().toLowerCase()
    if (cleanLower.length === 0) return undefined
    const fromFleet = (state.fleet?.skills ?? []).find(s => s.name.trim().toLowerCase() === cleanLower)
    if (fromFleet !== undefined) return fromFleet
    const skillsSvc = safeCtxGet<SkillRegistry>(ctx, 'skills')
    if (skillsSvc === undefined || typeof skillsSvc.list !== 'function') return undefined
    const listed = await skillsSvc.list({ cwd: state.cwd || startup.cwd }).catch(() => [])
    const hit = listed.find(s => s.name.trim().toLowerCase() === cleanLower)
    if (hit === undefined) return undefined
    const raw = hit as unknown as {
      readonly invocation?: { readonly userInvocable?: boolean; readonly modelInvocable?: boolean }
      readonly userInvocable?: boolean
      readonly modelInvocable?: boolean
    }
    const userInvocable = raw.invocation !== undefined ? raw.invocation.userInvocable !== false : raw.userInvocable !== false
    const modelInvocable = raw.invocation !== undefined ? raw.invocation.modelInvocable !== false : raw.modelInvocable !== false
    return {
      name: hit.name,
      description: hit.description,
      source: hit.source,
      userInvocable,
      modelInvocable,
    }
  }

  const handleSlashCommand = async (
    agent: Agent,
    rawTrimmed: string,
    explicitMode?: 'followup' | 'steer',
  ): Promise<void> => {
    const spaceIdx = rawTrimmed.search(/\s/u)
    const rawCmdToken = (spaceIdx === -1 ? rawTrimmed.slice(1) : rawTrimmed.slice(1, spaceIdx)).trim()
    const cmdArgs = spaceIdx === -1 ? '' : rawTrimmed.slice(spaceIdx + 1).trim()
    const cmdName = normalizeSlashCommandName(rawCmdToken, ctx, agent)
    let trimmed = cmdArgs.length > 0 ? `/${cmdName} ${cmdArgs}` : `/${cmdName}`
    const hostHasCommand = typeof ctx.commands?.find === 'function' && safeTry(() => ctx.commands.find(agent, cmdName), undefined) !== undefined

    if (cmdName === 'new') {
      clearInlineError('prompt')
      await createNewSession()
      return
    }
    if (cmdName === 'clear') {
      clearInlineError('prompt')
      clearTranscriptView()
      return
    }
    if (cmdName === 'exit' || cmdName === 'quit') {
      clearInlineError('prompt')
      requestQuit()
      return
    }

    if (cmdName === 'theme' && cmdArgs.length > 0) {
      const tokens = cmdArgs.toLowerCase().split(/\s+/u).filter(Boolean)
      const isEn = state.locale === 'en-US'
      if (tokens.length === 1) {
        const tok = tokens[0]!
        if (tok === 'dark' || tok === 'light') {
          clearInlineError('prompt')
          applyTheme(state.themeName, tok)
          pushToast(isEn ? `Theme mode switched to ${tok}` : `界面模式已切换为${tok === 'dark' ? '深色' : '浅色'} (${tok})`)
          return
        }
        if (tok === 'deepseek' || VALID_THEME_NAMES.has(tok as ThemeName)) {
          clearInlineError('prompt')
          applyTheme(toLegacyBridgeTheme(tok), state.themeMode)
          pushToast(isEn ? `Theme switched to ${tok}` : `主题已切换为 ${tok}`)
          return
        }
      } else if (tokens.length === 2) {
        const [first = '', second = ''] = tokens
        if ((first === 'deepseek' || VALID_THEME_NAMES.has(first as ThemeName)) && (second === 'dark' || second === 'light')) {
          clearInlineError('prompt')
          applyTheme(toLegacyBridgeTheme(first), second)
          pushToast(isEn ? `Theme switched to ${first} (${second})` : `主题已切换为 ${first} (${second})`)
          return
        }
      }
      setInlineError(
        'prompt',
        isEn
          ? `Unknown theme or mode "${cmdArgs}" (available: ${[...VALID_THEME_NAMES].join(', ')}, dark, light).`
          : `未知的主题或模式 "${cmdArgs}"（可选：${[...VALID_THEME_NAMES].join(', ')} 或 dark / light）。`,
      )
      return
    }

    if (cmdName === 'team') {
      const sub = cmdArgs.toLowerCase()
      if (sub === '' || sub === 'status') {
        openModalWithRoute({ surface: 'tasks', subview: 'team' })
        return
      }
      if (sub === 'on' || sub === 'enable' || sub === 'true') {
        await applyFleetOutcome('prompt', await setAgentTeamEnabledAction(ctx, activeHandle?.agent, true, state.locale ?? 'zh-CN'), async () => {
          refreshRegisteredToolNames()
          await refreshFleet()
        })
        return
      }
      if (sub === 'off' || sub === 'disable' || sub === 'false') {
        await applyFleetOutcome('prompt', await setAgentTeamEnabledAction(ctx, activeHandle?.agent, false, state.locale ?? 'zh-CN'), async () => {
          refreshRegisteredToolNames()
          await refreshFleet()
        })
        return
      }
      setInlineError(
        'prompt',
        state.locale === 'en-US'
          ? `Invalid /team argument "${cmdArgs}" (expected on, off, or status).`
          : `无效的 /team 参数 "${cmdArgs}"（可选：on、off、status）。`,
      )
      return
    }

    const modalRoute = resolveSlashModalRoute(trimmed, { onlyWhenModalInvocation: true })
    if (modalRoute !== undefined) {
      if (cmdName === 'model' || cmdName === 'models') setState('modelPickerQuery', '')
      openModalWithRoute(modalRoute)
      return
    }
    const directDialog = DIALOG_SLASH_ROUTES[cmdName]
    if (directDialog !== undefined) { setActiveDialog(directDialog); return }
    if (cmdName === 'images') {
      openImagePreview([], 0)
      return
    }
    if (cmdName === 'fork') {
      if (cmdArgs.length > 0) {
        const parsedSeq = Number(cmdArgs)
        if (!Number.isSafeInteger(parsedSeq) || parsedSeq < 0) {
          setInlineError('prompt', '用法：/fork [非负事件序号]，例如 /fork 或 /fork 12。')
          return
        }
        await forkSession(agent.session.id, parsedSeq)
      } else {
        await forkSession(agent.session.id)
      }
      return
    }
    if (cmdName === 'rename') {
      if (cmdArgs.length === 0) { setInlineError('prompt', '用法：/rename <新会话标题>'); return }
      await renameSession(agent.session.id, cmdArgs)
      return
    }
    if (cmdName === 'copy') {
      await copyLastAssistantMessage()
      return
    }
    if (cmdName === 'preset') {
      if (cmdArgs.length === 0) setActiveDialog('models', 'presets')
      else await setAgentPreset(cmdArgs)
      return
    }
    if (cmdName === 'apikey') {
      if (cmdArgs.length === 0) { setActiveDialog('account', 'apikey'); return }
      const argSpace = cmdArgs.indexOf(' ')
      if (argSpace === -1) {
        setInlineError(
          'apikey',
          state.locale === 'en-US'
            ? 'Usage: /apikey <ENV_REF> <API_KEY>, or configure in /account.'
            : '用法：/apikey <ENV_REF> <API_KEY>，或打开 /account 面板配置。',
        )
        setActiveDialog('account', 'apikey')
        return
      }
      clearInlineError('apikey')
      await hostServices.saveApiKey(cmdArgs.slice(0, argSpace), cmdArgs.slice(argSpace + 1))
      refreshRegisteredToolNames()
      return
    }
    if (cmdName === 'model') {
      const cleanModelArg = cmdArgs.trim()
      if (cleanModelArg.length === 0) {
        setState('modelPickerQuery', '')
        setActiveDialog('models', 'picker')
        return
      }
      const lowerModelArg = cleanModelArg.toLowerCase()
      const exactFull = state.availableModels.find(
        m => `${m.provider}/${m.model}`.toLowerCase() === lowerModelArg || (m.id?.toLowerCase() === lowerModelArg),
      )
      if (exactFull !== undefined) {
        await selectModel(exactFull.provider, exactFull.model)
        return
      }
      const slash = cleanModelArg.indexOf('/')
      if (slash > 0 && !/\s/u.test(cleanModelArg)) {
        await selectModel(cleanModelArg.slice(0, slash), cleanModelArg.slice(slash + 1))
        return
      }
      const exactModelId = state.availableModels.find(
        m => (m.modelId ?? m.model).toLowerCase() === lowerModelArg,
      )
      if (exactModelId !== undefined) {
        await selectModel(exactModelId.provider, exactModelId.model)
        return
      }
      setState('modelPickerQuery', cleanModelArg)
      setActiveDialog('models', 'picker')
      return
    }
    if (cmdName === 'effort') {
      if (cmdArgs.length === 0) await cycleReasoningEffort()
      else await setReasoningEffort(cmdArgs)
      return
    }
    if (cmdName === 'mcp') {
      if (cmdArgs.startsWith('restart ')) await applyFleetOutcome('prompt', await restartMcpServerAction(ctx, cmdArgs.slice('restart '.length), state.locale ?? 'zh-CN'), refreshFleet)
      else setActiveDialog('mcp')
      return
    }
    if (cmdName === 'import') {
      if (cmdArgs.length === 0) setActiveDialog('sessions', 'import')
      else await applyFleetOutcome('prompt', await importDeepseekChatArchiveAction(ctx, state.cwd || startup.cwd, cmdArgs, state.locale ?? 'zh-CN'), async () => { await refreshSessions() })
      return
    }

    let planFallbackTarget: CollaborationMode | undefined
    if (cmdName === 'plan') {
      const lowerPlanArg = cmdArgs.toLowerCase()
      if (!hostHasCommand) {
        if (lowerPlanArg === 'off') await setCollaborationMode(lastNonPlanMode)
        else if (lowerPlanArg === 'on') await setCollaborationMode('plan')
        else if (lowerPlanArg === 'toggle' || lowerPlanArg === '') await togglePlanMode()
        else {
          await setCollaborationMode('plan')
          await submitInput(cmdArgs)
        }
        return
      }
      if (lowerPlanArg === 'on') {
        trimmed = '/plan'
        planFallbackTarget = 'plan'
      } else if (lowerPlanArg === 'toggle') {
        const exitPlan = state.collaborationMode === 'plan'
        trimmed = exitPlan ? '/plan off' : '/plan'
        planFallbackTarget = exitPlan ? lastNonPlanMode : 'plan'
      } else if (lowerPlanArg === 'off') {
        trimmed = '/plan off'
        planFallbackTarget = lastNonPlanMode
      } else if (lowerPlanArg === '') {
        trimmed = '/plan'
        planFallbackTarget = 'plan'
      } else {
        trimmed = `/plan ${cmdArgs}`
        planFallbackTarget = 'plan'
      }
    } else if (cmdName === 'permission') {
      if (cmdArgs.length > 0 && safeCtxGet(ctx, 'permissionPresets') !== undefined) {
        await hostServices.setPermissionPreset(cmdArgs)
        return
      }
      if (!hostHasCommand) {
        clearInlineError('permission')
        pushToast(
          state.locale === 'en-US'
            ? `Current permission preset: ${state.permissionPreset ?? 'workspace-write'}`
            : `当前权限预设：${state.permissionPreset ?? 'workspace-write'}`,
        )
        return
      }
    } else if (cmdName === 'feedback') {
      if (cmdArgs.length === 0) {
        const usageMsg = state.locale === 'en-US'
          ? 'Usage: /feedback <up|down> [note] or /feedback <feedback text>'
          : '用法：/feedback <up|down> [备注] 或 /feedback <反馈内容>'
        setInlineError('prompt', usageMsg)
        pushToast(usageMsg)
        return
      }
      if (!hostHasCommand || /^up(?:\s|$)|^down(?:\s|$)/i.test(cmdArgs)) {
        const rating: 'up' | 'down' = /^down(?:\s|$)/i.test(cmdArgs) ? 'down' : 'up'
        const note = cmdArgs.replace(/^(?:up|down)\b/i, '').trim()
        await submitMessageFeedback(rating, note || undefined)
        return
      }
    } else if (cmdName === 'export') {
      if (cmdArgs.toLowerCase() === 'zip' || cmdArgs.toLowerCase().endsWith('.zip')) {
        await exportSessionZipArchive(agent, cmdArgs)
        return
      }
      const events = await agent.session.readEvents().catch(() => [])
      const rawMarkdown = safeTry(() => formatSessionMarkdown(events), '')
        || state.transcript.map(it => (!it ? '' : (it.kind === 'user' ? `## User\n\n${it.text}` : (it.kind === 'assistant' ? `## Assistant\n\n${it.text}` : '')))).filter(Boolean).join('\n\n')
      const outFile = path.resolve(state.cwd || startup.cwd, cmdArgs.length > 0 ? cmdArgs : `session-${agent.session.id}.md`)
      try {
        await mkdir(path.dirname(outFile), { recursive: true })
        await writeFile(outFile, hostServices.redactText(rawMarkdown), { encoding: 'utf8', mode: 0o600 })
        pushToast(
          state.locale === 'en-US'
            ? `Exported redacted transcript to ${path.basename(outFile)}`
            : `已导出脱敏会话记录至 ${path.basename(outFile)}`,
        )
      } catch (error) {
        setInlineError(
          'prompt',
          state.locale === 'en-US'
            ? `Failed to export session transcript: ${errorMessageText(error)}`
            : `导出会话记录失败：${errorMessageText(error)}`,
        )
      }
      return
    }

    if (!hostHasCommand) {
      const matchedSkill = await findMatchingDiscoveredSkill(rawCmdToken)
      if (matchedSkill !== undefined && matchedSkill.userInvocable !== false) {
        clearInlineError('prompt')
        await submitPromptToAgent(agent, rawTrimmed, explicitMode)
        return
      }
    }

    const cmdController = new AbortController()
    activeCommandController = cmdController
    try {
      const execution = await ctx.commands.execute(agent, trimmed, [], cmdController.signal)
      if (execution === undefined) {
        const redactedCmd = hostServices.redactText(rawTrimmed)
        const msg = state.locale === 'en-US' ? `Unknown command: ${redactedCmd}` : `未知命令：${redactedCmd}`
        setState('statusMessage', msg); setInlineError('prompt', msg); pushSystemNotice('warning', msg); return
      }
      if (execution.result.kind === 'error') {
        const errMsg = hostServices.redactText(execution.result.text)
        setState('statusMessage', errMsg); setInlineError('prompt', errMsg); pushSystemNotice('error', errMsg); return
      }
      clearInlineError('prompt')
      if (cmdName === 'permission') clearInlineError('permission')
      if (cmdName === 'plan') refreshRegisteredToolNames(agent)
      const okText = hostServices.redactText(execution.result.text?.trim() || `Completed ${cmdName}`)
      setState('statusMessage', okText); pushSystemNotice('info', okText)
      syncModelSelectionFromAgent(agent)
      const nextProj = safeReadProjections(projectionsSvc, agent.session)
      setState('projections', reconcile(nextProj))
      syncDerivedSessionViews(agent, nextProj, planFallbackTarget)
      await refreshFleet()
    } finally { if (activeCommandController === cmdController) activeCommandController = undefined }
  }

  const recordPromptHistory = (trimmed: string): void => {
    if (/^\/apikey(?:\s|$)/i.test(trimmed)) return
    if (/\bsk-[A-Za-z0-9_-]{12,}\b/.test(trimmed)) return
    if (/[?&](?:code|access_token|refresh_token)=/i.test(trimmed)) return
    if (hostServices.containsTrackedSecret(trimmed)) return
    const prev = state.promptHistory ?? []
    if (prev[prev.length - 1] === trimmed) return
    const next = [...prev, trimmed]
    setState('promptHistory', thawForStore(next.length > MAX_PROMPT_HISTORY ? next.slice(next.length - MAX_PROMPT_HISTORY) : next))
  }

  const submitInput = async (rawText: string, mode?: 'followup' | 'steer'): Promise<void> => {
    if (disposed) return
    const trimmed = rawText.trim()
    if (trimmed.length === 0) return
    if (startupPromptDedup !== undefined && startupPromptDedup === trimmed) { startupPromptDedup = undefined; return }
    startupPromptDedup = undefined; clearInlineError('prompt')
    if (looksLikeLoopbackOAuthCallback(trimmed)) {
      await hostServices.submitSshOAuthCallback(trimmed)
      if (state.activeDialog !== 'account' && state.inlineErrors?.account !== undefined) setInlineError('prompt', state.inlineErrors.account)
      return
    }
    recordPromptHistory(trimmed)
    if (trimmed.startsWith('!')) { await hostServices.runShellCommand(trimmed.slice(1)); return }
    const agent = requireActiveAgent()
    if (trimmed.startsWith('/')) { await handleSlashCommand(agent, trimmed, mode); return }
    await submitPromptToAgent(agent, trimmed, mode)
  }

  // Apply startup CLI overrides (--permission-mode, --model, --effort) before any initialPrompt
  if (typeof startup.permissionMode === 'string' && startup.permissionMode.trim().length > 0) {
    await hostServices.setPermissionPreset(startup.permissionMode.trim())
  }
  if (typeof startup.model === 'string' && startup.model.trim().length > 0) {
    const rawSpec = startup.model.trim()
    const lowerSpec = rawSpec.toLowerCase()
    const startupEffort = typeof startup.effort === 'string' && startup.effort.trim().length > 0 ? startup.effort.trim() : undefined
    const exactFull = state.availableModels.find(
      m => `${m.provider}/${m.model}`.toLowerCase() === lowerSpec || (m.id?.toLowerCase() === lowerSpec),
    )
    if (exactFull !== undefined) {
      await selectModel(exactFull.provider, exactFull.model, startupEffort)
    } else if (rawSpec.indexOf('/') > 0) {
      const slash = rawSpec.indexOf('/')
      await selectModel(rawSpec.slice(0, slash), rawSpec.slice(slash + 1), startupEffort)
    } else {
      const exactId = state.availableModels.find(
        m => (m.modelId ?? m.model).toLowerCase() === lowerSpec || (m.displayName ?? m.label).toLowerCase() === lowerSpec,
      ) ?? filterAndRankModels(state.availableModels, rawSpec)[0]
      if (exactId !== undefined) {
        await selectModel(exactId.provider, exactId.model, startupEffort)
      } else if (state.provider.length > 0) {
        await selectModel(state.provider, rawSpec, startupEffort)
      }
    }
  } else if (typeof startup.effort === 'string' && startup.effort.trim().length > 0) {
    await setReasoningEffort(startup.effort.trim())
  }

  if (startup.initialPrompt !== undefined && startup.initialPrompt.trim().length > 0) {
    const initialTrimmed = startup.initialPrompt.trim()
    await submitInput(initialTrimmed)
    startupPromptDedup = initialTrimmed
    setImmediate(() => { if (startupPromptDedup === initialTrimmed) startupPromptDedup = undefined })
  }

  const refreshPluginsAndFleet = async (): Promise<void> => { await Promise.all([refreshFleet(), refreshPluginConfigs()]) }

  const bridgeInstance: CordisTuiBridge & { setWorkingDirectory(nextCwd: string): Promise<void> | void; onLiveStreamUpdate(listener: () => void): () => void } = {
    state, submitInput, selectModel, refreshAvailableModels, refreshSessions, refreshPluginConfigs,
    setActiveDialog, openModalWithRoute, setCollaborationMode, togglePlanMode, cycleReasoningEffort, setReasoningEffort,
    refreshFleet, pushToast, dismissToast, setInlineError, clearInlineError, switchSession,
    openImagePreview, renameSession, forkSession, copyLastAssistantMessage, setAgentPreset, submitMessageFeedback,
    createNewSession,
    clearTranscriptView,
    registerQuitHandler,
    requestQuit,
    inspectSubagent,
    cancelActiveTurn(): void {
      if (disposed) return
      if (hostServices.isShellCommandRunning()) void hostServices.interruptShellCommand()
      if (activeHandle !== undefined) { activeCommandController?.abort(); activeHandle.agent.cancel({ kind: 'user' }); setState('statusMessage', 'Cancelled active turn'); bumpMutationSeq() }
    },
    async queryFileMentions(line: string, cursorCol: number): Promise<readonly FileMentionSuggestion[]> {
      if (disposed || activeHandle === undefined) return []
      fileQueryController?.abort(); fileQueryController = new AbortController()
      return queryWorkspaceFileMentions(ctx, activeHandle.agent, state.cwd || startup.cwd, line, cursorCol, fileQueryController.signal)
    },
    resolveApproval(id: string, outcome: ApprovalOutcome): void { approvalMap.get(id)?.resolve(outcome) },
    resolveUserQuestion(id: string, answer: AskUserQuestionAnswer): void { questionMap.get(id)?.resolve(answer) },
    dismissUserQuestion(id: string): void { questionMap.get(id)?.rejectCancel() },
    async savePluginConfigField(entryId: string, fieldPath: readonly string[], rawValue: unknown): Promise<void> {
      if (disposed) return
      let outcome: Awaited<ReturnType<typeof savePluginConfigFieldOnHost>>
      try { outcome = await savePluginConfigFieldOnHost(ctx, pluginEntryRefsById, entryId, fieldPath, rawValue) }
      catch (error) {
        const msg = `保存 ${fieldPath.join('.')} 失败：${errorMessageText(error)}`
        setInlineError('settings', msg); setState('statusMessage', msg); throw error
      }
      if (!outcome.ok) {
        setInlineError('settings', outcome.error)
        if (!outcome.missingService) throw new Error(outcome.error)
        return
      }
      clearInlineError('settings'); await refreshPluginConfigs()
      pushToast(`已保存配置 ${fieldPath.join('.')}`); setState('statusMessage', `Saved ${fieldPath.join('.')} on ${entryId}`)
    },
    setLeaderPending(pending: boolean): void { if (!disposed) setState('leaderPending', pending) },
    setTheme(themeName: ThemeName, mode?: ThemeModeName): void { applyTheme(themeName, mode) },
    toggleReasoning(): void { if (!disposed) { const next = !state.showReasoning; setState({ showReasoning: next, statusMessage: next ? 'Reasoning expanded' : 'Reasoning hidden' }); bumpMutationSeq() } },
    toggleSidebar(): void { if (!disposed) { const next = !state.sidebarPinnedOpen; setState({ sidebarPinnedOpen: next, statusMessage: next ? 'Sidebar shown' : 'Sidebar hidden' }); bumpMutationSeq() } },
    toggleThemeMode(): void {
      if (!disposed) {
        const nextMode: ThemeModeName = state.themeMode === 'dark' ? 'light' : 'dark'
        setState({ themeMode: nextMode, statusMessage: `Theme mode: ${nextMode}` })
        bumpMutationSeq()
        if (state.account?.attempt?.phase === 'waiting-browser') void hostServices.refreshAccountState()
      }
    },
    setLocale(locale: UiLocale): void {
      if (!disposed) {
        setState('locale', locale)
        if (activeHandle !== undefined) {
          setState('commands', buildMergedCommands(ctx, activeHandle.agent, locale, state.fleet?.skills ?? []))
        }
        bumpMutationSeq()
        void hostServices.refreshAccountState()
        void refreshAvailableModels()
        void refreshFleet()
      }
    },
    setPermissionPreset: preset => hostServices.setPermissionPreset(preset),
    runShellCommand: command => hostServices.runShellCommand(command),
    interruptShellCommand: () => hostServices.interruptShellCommand(),
    toggleShellOutputCollapsed: id => hostServices.toggleShellOutputCollapsed(id),
    startAccountSignIn: customOriginOrPort => hostServices.startAccountSignIn(customOriginOrPort),
    setCustomCallbackOrigin: originOrPort => hostServices.setCustomCallbackOrigin(originOrPort),
    copyToClipboard: (text, label) => hostServices.copyToClipboard(text, label),
    cancelAccountSignIn: () => hostServices.cancelAccountSignIn(),
    signOutAccount: () => hostServices.signOutAccount(),
    submitSshOAuthCallback: rawCallbackInput => hostServices.submitSshOAuthCallback(rawCallbackInput),
    async saveApiKey(ref: string, rawKey: string): Promise<void> {
      await hostServices.saveApiKey(ref, rawKey)
      refreshRegisteredToolNames()
    },
    async deleteApiKey(ref: string): Promise<void> {
      await hostServices.deleteApiKey(ref)
      refreshRegisteredToolNames()
    },
    runConnectorAccountOperation: (key, operation) => hostServices.runConnectorAccountOperation(key, operation),
    cancelConnectorAccountOperation: (key, operationId) => hostServices.cancelConnectorAccountOperation(key, operationId),
    startAuthorizationFlow: (key, methodId) => hostServices.startAuthorizationFlow(key, methodId),
    cancelAuthorizationFlow: key => hostServices.cancelAuthorizationFlow(key),
    submitAuthorizationPrompt: value => hostServices.submitAuthorizationPrompt(value),
    openChatHistoryExport: () => hostServices.openChatHistoryExport(),
    restartMcpServer: async name => applyFleetOutcome('prompt', await restartMcpServerAction(ctx, name, state.locale ?? 'zh-CN'), refreshFleet),
    async authorizeMcpServer(name: string, action: 'start' | 'cancel' | 'signout'): Promise<void> {
      if (disposed) return
      const res = await authorizeMcpServerAction(ctx, name, action, state.locale ?? 'zh-CN')
      await applyFleetOutcome('prompt', res, async (val) => {
        if (action === 'start' && val.authorizationUrl !== undefined && val.authorizationUrl.length > 0) {
          const opened = !state.isHeadlessDisplay
            ? await hostServices.openPathInApp(val.authorizationUrl).catch(() => false)
            : false
          if (!opened) {
            await hostServices.copyToClipboard(val.authorizationUrl).catch(() => false)
          }
        }
        await refreshFleet()
      })
    },
    setPluginBundleEnabled: async (name, enabled) => applyFleetOutcome('plugin', await setPluginBundleEnabledAction(ctx, name, enabled, state.fleet?.pluginBundles ?? [], state.locale ?? 'zh-CN'), refreshPluginsAndFleet),
    installPluginBundle: async spec => applyFleetOutcome('plugin', await installPluginBundleAction(ctx, spec, { locale: state.locale ?? 'zh-CN' }), refreshPluginsAndFleet),
    installMarketPlugin: async rowOrSpec => applyFleetOutcome('plugin', await installMarketPluginAction(ctx, rowOrSpec, state.locale ?? 'zh-CN'), refreshPluginsAndFleet),
    setPluginMarketIndexes: async urls => applyFleetOutcome('plugin', await setPluginMarketIndexesAction(ctx, urls, state.locale ?? 'zh-CN'), refreshFleet),
    removePluginBundle: async name => applyFleetOutcome('plugin', await removePluginBundleAction(ctx, name, state.fleet?.pluginBundles ?? [], state.locale ?? 'zh-CN'), refreshPluginsAndFleet),
    killBackgroundJob: async jobId => applyFleetOutcome('prompt', killBackgroundJobAction(ctx, activeHandle?.agent.session.id, jobId, state.locale ?? 'zh-CN'), refreshFleet),
    async cancelWorkflowRun(runId: string): Promise<void> {
      if (disposed) return
      const cleanRunId = runId.trim()
      if (cleanRunId.length === 0) return
      const wf = workflowRunsById.get(cleanRunId)
      const workflowsSvc = safeCtxGet<{ cancel?: (id: string) => Promise<void> | void }>(ctx, 'workflows')
        ?? safeCtxGet<{ cancel?: (id: string) => Promise<void> | void }>(ctx, 'workflowEngine')
      let handled = false
      if (workflowsSvc !== undefined && typeof workflowsSvc.cancel === 'function') {
        await Promise.resolve(workflowsSvc.cancel(cleanRunId)).catch(() => {})
        handled = true
      }
      const jobsSvcLocal = safeCtxGet<JobRegistry>(ctx, 'jobs')
      if (jobsSvcLocal !== undefined && typeof jobsSvcLocal.list === 'function' && typeof jobsSvcLocal.kill === 'function') {
        const activeSid = activeHandle?.agent.session.id
        const matchedJob = safeTry(() => jobsSvcLocal.list(activeSid), []).find(
          j => j.id === wf?.jobId || j.id === cleanRunId || (j.kind === 'workflow' && j.status === 'running' && wf !== undefined && j.label === wf.name),
        )
        if (matchedJob !== undefined) {
          safeTry(() => jobsSvcLocal.kill(JobId(matchedJob.id), activeSid, 'Cancelled workflow from TUI'), undefined)
          handled = true
        }
      }
      if (!handled && wf?.status === 'running' && activeHandle?.agent.status === 'running') {
        activeHandle.agent.cancel({ kind: 'user' })
      }
      if (wf !== undefined) {
        workflowRunsById.set(cleanRunId, { ...wf, status: 'cancelled', activeAgents: 0 })
        syncWorkflowRowsToFleet()
      }
      clearInlineError('prompt')
      pushToast(
        state.locale === 'en-US'
          ? `Cancelled workflow ${wf?.name ?? cleanRunId.slice(0, 12)}`
          : `已取消工作流 ${wf?.name ?? cleanRunId.slice(0, 12)}`,
      )
      await refreshFleet()
    },
    async loadWorkspaceFileDiff(file: WorkspaceChangedFileRow): Promise<WorkspaceFileDiffView | null> {
      const diff = await loadWorkspaceFileDiffAction(ctx, activeHandle?.agent.session.id, file)
      if (!disposed) {
        setState('selectedDiff', diff === null ? null : thawForStore(diff))
        bumpMutationSeq()
      }
      return diff
    },
    admitImageMentions: rawText => hostServices.admitImageMentions(rawText),
    removeStagedAttachment: targetPath => hostServices.removeStagedAttachment(targetPath),
    openPathInApp: targetPath => hostServices.openPathInApp(targetPath),
    importDeepseekChatArchive: async archivePath => applyFleetOutcome('prompt', await importDeepseekChatArchiveAction(ctx, state.cwd || startup.cwd, archivePath, state.locale ?? 'zh-CN'), async () => { await refreshSessions() }),
    pauseResumeGoal: async action => applyFleetOutcome('prompt', pauseResumeGoalAction(ctx, activeHandle?.agent, state.projections, action, state.locale ?? 'zh-CN'), refreshFleet),
    manageScheduleTask: async (action, id) => applyFleetOutcome('prompt', await manageScheduleTaskAction(ctx, activeHandle?.agent.session.id, action, id, state.locale ?? 'zh-CN'), refreshFleet),
    archiveSession: async (sessionId, archived) => applyFleetOutcome('prompt', await archiveSessionAction(ctx, sessionId, archived, state.locale ?? 'zh-CN'), async () => { await refreshSessions() }),
    pinSession: async (sessionId, pinned) => applyFleetOutcome('prompt', await pinSessionAction(ctx, sessionId, pinned, state.locale ?? 'zh-CN'), async () => { await refreshSessions() }),
    async searchSessions(query: string): Promise<readonly SessionSummaryItem[]> {
      if (disposed || activeHandle === undefined) return state.recentSessions
      return searchSessionsAction(ctx, projectionsSvc, activeHandle.agent.session, query)
    },
    steerSubagent: async (childSessionId, text) => applyFleetOutcome('prompt', await steerSubagentAction(ctx, activeHandle?.agent, childSessionId, text, state.locale ?? 'zh-CN'), refreshFleet),
    interruptSubagent: async childSessionId => applyFleetOutcome('prompt', interruptSubagentAction(ctx, childSessionId, state.locale ?? 'zh-CN'), refreshFleet),
    setAgentTeamEnabled: async enabled => applyFleetOutcome('prompt', await setAgentTeamEnabledAction(ctx, activeHandle?.agent, enabled, state.locale ?? 'zh-CN'), async () => {
      refreshRegisteredToolNames()
      await refreshFleet()
    }),
    async searchPluginMarket(query: string): Promise<readonly PluginMarketRow[]> {
      if (disposed) return []
      const setFleetField = setState as unknown as <K extends keyof NonNullable<typeof state.fleet>>(
        k1: 'fleet',
        k2: K,
        val: NonNullable<typeof state.fleet>[K],
      ) => void
      const res = await searchPluginMarketAction(ctx, query, state.locale ?? 'zh-CN')
      if (!res.ok) {
        setInlineError('plugin', res.error)
        if (state.fleet !== undefined && safeCtxGet(ctx, 'pluginMarket') !== undefined) {
          if (state.fleet.marketError !== res.error) {
            setFleetField('fleet', 'marketError', res.error)
          }
          if (res.indexes.length > 0 || (state.fleet.marketIndexes?.length ?? 0) > 0) {
            setFleetField('fleet', 'marketIndexes', thawForStore([...res.indexes]))
          }
          bumpMutationSeq()
        }
        return []
      }
      if (res.marketError !== null) {
        setInlineError('plugin', res.marketError)
      } else {
        clearInlineError('plugin')
      }
      if (state.fleet !== undefined) {
        if (res.value.length > 0 || (state.fleet.marketPlugins?.length ?? 0) > 0) {
          setFleetField('fleet', 'marketPlugins', thawForStore([...res.value]))
        }
        if (state.fleet.marketError !== res.marketError) {
          setFleetField('fleet', 'marketError', res.marketError)
        }
        if (res.indexes.length > 0 || (state.fleet.marketIndexes?.length ?? 0) > 0) {
          setFleetField('fleet', 'marketIndexes', thawForStore([...res.indexes]))
        }
        bumpMutationSeq()
      }
      return res.value
    },
    triggerActionCard: async (cardId, verb) => applyFleetOutcome('prompt', await triggerActionCardAction(ctx, activeHandle?.agent, cardId, verb, state.locale ?? 'zh-CN'), refreshFleet),
    jumpToTurn(turn: number): void {
      if (disposed || !Number.isFinite(turn)) return
      setState('scrollTargetTurn', thawForStore({ turn: Math.max(0, Math.floor(turn)), nonce: ++jumpTurnNonce }))
    },
    updateTerminalCapabilities(caps: Partial<TerminalAdaptationState>): void {
      if (disposed || !isPlainRecord(caps)) return
      setState('terminalCapabilities', thawForStore({ ...(state.terminalCapabilities ?? {}), ...caps }))
    },
    async setWorkingDirectory(nextCwd: string): Promise<void> {
      if (disposed) return
      const clean = typeof nextCwd === 'string' ? nextCwd.trim() : ''
      if (!clean) return
      const resolved = path.resolve(state.cwd || startup.cwd, clean)
      if (resolved !== state.cwd) {
        setState('cwd', resolved)
        bumpMutationSeq()
      }
      try {
        const ctxRec = ctx as unknown as Record<string, unknown>
        if ('baseDir' in ctxRec) {
          ctxRec.baseDir = resolved
        }
      } catch {
        // Ignore non-writable baseDir getter on frozen Context instances.
      }
      const agent = activeHandle?.agent
      if (agent !== undefined) {
        const wdSvc = safeCtxGet<{
          set?: (targetAgent: Agent, targetPath: string, signal?: AbortSignal) => Promise<string>
        }>(ctx, 'workingDirectory')
        if (wdSvc !== undefined && typeof wdSvc.set === 'function') {
          await wdSvc.set(agent, resolved).catch(() => resolved)
        }
        // Existing persistent PTY shells keep their spawn cwd; close idle shells so subsequent `bash` calls spawn in `resolved`.
        const termSvc = safeCtxGet<{
          list?: (owner: Agent) => ReadonlyArray<{ readonly id: unknown }>
          kill?: (owner: Agent, id: never, reason?: string) => Promise<boolean>
        }>(ctx, 'terminals')
        if (termSvc !== undefined && typeof termSvc.list === 'function' && typeof termSvc.kill === 'function') {
          const ownedSessions = safeTry(() => termSvc.list!(agent), [])
          for (const term of ownedSessions) {
            await termSvc.kill(agent, term.id as never, 'Working directory updated via /cd').catch(() => false)
          }
        }
      }
      invalidateFleetSnapshotCache()
      void refreshFleet()
    },
    onLiveStreamUpdate(listener: () => void): () => void {
      liveStreamListeners.add(listener)
      return () => {
        liveStreamListeners.delete(listener)
      }
    },
    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true
      clearProjectionSyncTimer()
      if (toastTimer !== undefined) { clearTimeout(toastTimer); toastTimer = undefined }
      fileQueryController?.abort(); activeCommandController?.abort()
      cancelAllPendingPrompts(); teardownPerAgentListeners()
      await hostServices.dispose()
      while (globalDisposers.length > 0) safeTry(() => globalDisposers.pop()?.(), undefined)
      const handleToClose = activeHandle
      activeHandle = undefined
      if (handleToClose !== undefined) {
        if (typeof ctx.sessions?.flush === 'function') {
          await ctx.sessions.flush(handleToClose.agent.session).catch(() => false)
        }
        await handleToClose.dispose().catch(() => {})
      }
      for (const [, schedHandle] of scheduledAgentHandles) {
        if (schedHandle !== handleToClose) {
          if (typeof ctx.sessions?.flush === 'function') {
            await ctx.sessions.flush(schedHandle.agent.session).catch(() => false)
          }
          await schedHandle.dispose().catch(() => {})
        }
      }
      scheduledAgentHandles.clear()
    },
    cancelQueuedPrompt(dshMessageId: string): boolean {
      const inbox = activeHandle?.agent.inbox
      if (inbox === undefined || dshMessageId.length === 0) return false
      const removed = safeTry(() => inbox.remove(dshMessageId as UserMessage['id']), false)
      if (removed) {
        submittedModes.delete(dshMessageId)
        const targetId = `user-${dshMessageId}`
        mutateTranscript(items => items.filter(it => !(it.kind === 'user' && it.id === targetId && it.seq === undefined)))
        bumpMutationSeq()
      }
      return removed
    },
    promoteQueuedPromptToSteer(dshMessageId: string): boolean {
      const inbox = activeHandle?.agent.inbox
      if (inbox === undefined || dshMessageId.length === 0) return false
      const match = inbox.nextTurn.find(m => String(m.id) === dshMessageId)
      if (match === undefined) return false
      const removed = safeTry(() => inbox.remove(match.id), false)
      if (!removed) return false
      safeTry(() => {
        inbox.prepend('next-step', match)
      }, undefined)
      submittedModes.set(match.id, 'steer')
      const targetId = `user-${match.id}`
      mutateTranscript(items => items.map(it => (it.kind === 'user' && it.id === targetId ? { ...it, mode: 'steer' } : it)))
      bumpMutationSeq()
      return true
    },
  }
  BRIDGE_TELEMETRY.set(bridgeInstance, {
    getSessionId: () => String(state.inspectingSubagentId ?? activeHandle?.agent.session.id ?? state.sessionId),
    getMutationSeq: () => mutationSeq,
    stepTelemetryByKey,
    getLastTurnError: () => lastTurnError ?? undefined,
    isMessageClaimed: (dshMessageId: string) => claimedMessageIds.has(dshMessageId),
    getClaimedMessageIds: () => claimedMessageIds,
  })
  return bridgeInstance
}
