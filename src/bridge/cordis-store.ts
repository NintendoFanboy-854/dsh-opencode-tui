/**
 * Layer 2 (`bridge`): Unified reactive Solid store bridging `deepseek-harness` Cordis services,
 * multi-session lifecycle (switch/new/fork/rename/archive/pin/search), `L1` FIFO drawer queue,
 * single-slot `L2` modal arbiter, `3000 ms` `Transient` pure-text toast, persistent `inlineErrors`,
 * terminal image/file attachment hydration, `workflow/*` tracking, and slash/`!shell` routing.
 */
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Entry } from '@deepseek-ai/cordis-plugin-loader'
import { installModelSelection, type Agent, type AgentHandle, type AssistantStreamFrame, type ModelSelection } from '@deepseek-ai/dsh-agent'
import type { AgentDefaultModelConfig } from '@deepseek-ai/dsh-agent-default-model'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobRegistry } from '@deepseek-ai/dsh-jobs'
import { createUserMessage, type ContentBlock, type LlmRuntime, type ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { MessageFeedbackService } from '@deepseek-ai/dsh-message-feedback'
import { SessionId, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import {
  DEFAULT_SESSION_LOG_COMPRESSION_LEVEL, formatSessionMarkdown, readSessionLogText,
  serializeSessionLog, sessionLogExportDeps, sessionLogZipFilename, streamSessionLogZip,
  type SessionLogExportReady,
} from '@deepseek-ai/dsh-session-log-export'
import type { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import type { ToolDefinition, ToolResult } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import { UserQuestionError, type AskUserQuestionAnswer, type AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { createStore, reconcile } from 'solid-js/store'
import type {
  ActiveDialogKind, CollaborationMode, CordisTuiBridge, DshTuiPluginConfig, FileMentionSuggestion,
  ImagePreviewEntry, InlineErrorScope, L1InlineDrawerItem, ModalRouteTarget, ModelOptionItem, NormalizedToolCard,
  PendingApprovalItem, PendingPlanReviewItem, PendingUserQuestionItem, PluginConfigFormEntry,
  PluginMarketRow, PromptDeliveryMode, SessionSummaryItem, TerminalAdaptationState, ThemeModeName,
  ThemeName, TranscriptImageItem, TranscriptItem, TransientToastItem, TuiStartupOptions,
  TuiStoreState, UiLocale, WorkflowRunRow, WorkspaceChangedFileRow, WorkspaceFileDiffView,
} from '../types.ts'
import {
  computeTokenTotal, detectLspAvailability, detectTerminalAdaptation, errorMessageText,
  extractContentBlocksText, extractFileBlocks, extractImageBlocks, extractReasoningText,
  firstHeadingOf, hasGuiDisplay, inspectLivePluginConfigs, isPlainRecord, normalizeToolCallView,
  normalizeToolResultView, safeCtxGet, safeTry, thawForStore, tryParseRawArgs,
} from './adaptive-schema.ts'
import {
  applyCollaborationModeToHost, archiveSessionAction, buildLiveDefaultAgentOptions, buildMergedCommands,
  collectFleetSnapshot, collectModelCatalogResult, collectPermissionPresetOptions, collectRecentSessions,
  computeContextMeterView, createEmptyFleetSnapshot, cycleModelReasoningEffort, discoverAgentPresets,
  forkSessionAction, formatCanonicalSessionMention, importDeepseekChatArchiveAction, inspectModelCapabilities,
  installPluginBundleAction, interruptSubagentAction, killBackgroundJobAction, loadWorkspaceFileDiffAction,
  manageScheduleTaskAction, normalizeSlashCommandName, OFF_HIDDEN_PROVIDERS, parsePresentedDeliverableFiles,
  pauseResumeGoalAction, pinSessionAction, queryWorkspaceFileMentions, removePluginBundleAction,
  renameSessionAction, resolveEffectiveCollaborationMode, restartMcpServerAction, savePluginConfigFieldOnHost,
  searchPluginMarketAction, searchSessionsAction, selectAgentPresetAction, setAgentTeamEnabledAction,
  setModelReasoningEffort, setPluginBundleEnabledAction, steerSubagentAction, submitMessageFeedbackAction,
  triggerActionCardAction, type FleetActionOutcome, type ForkedSessionOutcome,
} from './fleet-bridge.ts'
import {
  createHostServicesController, createInitialAccountSnapshot, extractImageMentionTokens,
  type HostServicesController, looksLikeLoopbackOAuthCallback, resolveSlashModalRoute, resolveWebServerOrigin,
} from './host-services.ts'

export { looksLikeLoopbackOAuthCallback } from './host-services.ts'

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
const VALID_THEME_NAMES: ReadonlySet<ThemeName> = new Set<ThemeName>([
  'opencode', 'tokyonight', 'catppuccin', 'dracula', 'gruvbox', 'nord',
])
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
const safeListToolNames = (ctx: Context, agent: Agent): string[] => safeTry(() => ctx.tools.getAll(agent).map(def => def.name), [])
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
  const { ctx, startup, config } = options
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
    showReasoning: false, sidebarPinnedOpen: true, themeName: startup.themeName ?? config?.themeName ?? 'opencode',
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
  })

  let [disposed, lastAppliedSeq, hasOpenSessionTurn] = [false, -1, false]
  let syncingModalRoute = false
  let applyModalDialogState: ((dialog: ActiveDialogKind, subview?: string, itemId?: string) => void) | undefined
  let [noticeCounter, approvalCounter, questionCounter, toastCounter, jumpTurnNonce] = [0, 0, 0, 0, 0]
  let activeHandle: AgentHandle | undefined
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  let activeModelContextWindow: number | undefined
  let lastTurnErrorNotice: { readonly turn: number; readonly message: string; readonly timestamp: number } | null = null
  let [activeCommandController, fileQueryController]: Array<AbortController | undefined> = [undefined, undefined]
  let transitionChain: Promise<void> = Promise.resolve()
  let startupPromptDedup: string | undefined
  const [globalDisposers, perAgentDisposers] = [[] as Array<() => unknown>, [] as Array<() => unknown>]
  const scheduledAgentHandles = new Map<string, AgentHandle>()
  const activeStreams = new Map<string, LiveStreamAccumulator>()
  const submittedModes = new Map<string, 'followup' | 'steer'>()
  const approvalMap = new Map<string, PendingApprovalItem>()
  const questionMap = new Map<string, PendingUserQuestionItem>()
  const pluginEntryRefsById = new Map<string, Entry>()
  const workflowRunsById = new Map<string, WorkflowRunRow>()
  const workflowDedupByRunId = new Map<string, WorkflowDedupState>()
  const feedbackByMessageId = new Map<string, 'up' | 'down'>()
  let l1QueueOrder: L1InlineDrawerItem[] = []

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
    if (workflowRunsById.has(runId)) return true
    if (isPlainRecord(info) && typeof info.sessionId === 'string' && activeHandle !== undefined) {
      return info.sessionId === activeHandle.agent.session.id
    }
    const activeSessionRunning = (
      state.agentStatus === 'running'
      || hasOpenSessionTurn
      || activeHandle?.agent.status === 'running'
      || safeReadOpenTurn(ctx, activeHandle?.agent.session)
    )
    if (activeSessionRunning) return true
    return !hasOtherRunningBackgroundAgent()
  }

  const setInlineError = (scope: InlineErrorScope, message: string): void => {
    if (disposed) return
    const clean = hostServices.redactText(message.trim())
    if (clean.length > 0) setState('inlineErrors', reconcile(thawForStore({ ...(state.inlineErrors ?? {}), [scope]: clean })))
  }
  const clearInlineError = (scope: InlineErrorScope): void => {
    if (disposed || state.inlineErrors?.[scope] === undefined) return
    const next = { ...state.inlineErrors }
    Reflect.deleteProperty(next, scope)
    setState('inlineErrors', reconcile(thawForStore(next)))
  }
  const dismissToast = (id?: string): void => {
    if (id !== undefined && state.activeToast?.id !== id) return
    if (toastTimer !== undefined) { clearTimeout(toastTimer); toastTimer = undefined }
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
    const visibleEffort = rawEffort !== undefined && !(rawEffort === 'off' && OFF_HIDDEN_PROVIDERS.has(sel.provider))
      ? rawEffort
      : undefined
    return {
      provider: sel.provider,
      model: sel.model,
      ...(visibleEffort !== undefined ? { reasoningEffort: visibleEffort } : {}),
    }
  }
  const syncWorkflowRowsToFleet = (): void => {
    if (disposed || state.fleet === undefined) return
    setState('fleet', thawForStore({ ...state.fleet, workflows: [...workflowRunsById.values()] }))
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
    setState({
      sessionTitle: titleText,
      permissionPreset: effectivePreset,
      permissionPresetOptions: thawForStore(presetOptions),
      collaborationMode: collabMode,
      contextMeter: thawForStore(meter),
    })
  }
  const syncModelCapabilities = async (provider: string, model: string, agent?: Agent): Promise<void> => {
    if (disposed) return
    if (provider.length === 0 || model.length === 0) {
      activeModelContextWindow = undefined
      setState({ supportedEfforts: [], reasoningEffort: null })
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
    }
    return catalogResult.models
  }
  const refreshFleet = async (): Promise<void> => {
    if (disposed) return
    const agent = activeHandle?.agent
    const [snapshot, presetsInfo] = await Promise.all([
      collectFleetSnapshot(ctx, agent, state.projections, state.cwd || startup.cwd, state.locale ?? 'zh-CN', [...workflowRunsById.values()]),
      discoverAgentPresets(ctx, agent),
    ])
    if (disposed) return
    setState({ fleet: thawForStore(snapshot), activePreset: presetsInfo.activePreset, availablePresets: thawForStore([...presetsInfo.availablePresets]) })
    if (agent !== undefined) syncDerivedSessionViews(agent, state.projections)
  }

  const initialCallbackPort = startup.port ?? config?.callbackPort
  const hostServices: HostServicesController = createHostServicesController({
    ctx, getActiveAgent: () => activeHandle?.agent, getLocale: () => state.locale ?? 'zh-CN',
    getThemeMode: () => state.themeMode, getCwd: () => state.cwd || startup.cwd,
    isAgentTurnRunning: () => state.agentStatus === 'running',
    cancelActiveTurn: () => { activeCommandController?.abort(); activeHandle?.agent.cancel({ kind: 'user' }) },
    onAccountSnapshot: (snapshot) => { if (!disposed) setState('account', thawForStore(snapshot)) },
    onShellExecutions: (items) => { if (!disposed) setState('shellExecutions', thawForStore([...items])) },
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
      if (activeHandle !== undefined) {
        const proj = safeReadProjections(projectionsSvc, activeHandle.agent.session)
        setState('projections', reconcile(proj)); syncDerivedSessionViews(activeHandle.agent, proj)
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
  const createSessionAgent = (sessionId: SessionId, cwd: string, agentPreset?: string): Promise<AgentHandle> =>
    ctx.agents.create({
      sessionId,
      meta: { cwd, ...(agentPreset !== undefined ? { agentPreset } : {}) },
      ...defaultModelAgentOpts(),
      setup(agentCtx) { installModelSelection(agentCtx) },
    })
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

  const mutateTranscript = (updater: (current: TranscriptItem[]) => TranscriptItem[]): void => {
    const updated = updater(thawForStore([...state.transcript]))
    setState('transcript', thawForStore(updated.length <= maxTranscriptItems ? updated : updated.slice(updated.length - maxTranscriptItems)))
  }
  const pushSystemNotice = (level: 'info' | 'warning' | 'error', text: string, timestamp = Date.now()): void => {
    const sanitized = hostServices.redactText(text.trim())
    if (sanitized.length > 0) mutateTranscript(items => [...items, { kind: 'system-notice', id: `notice-${String(++noticeCounter)}`, level, text: sanitized, timestamp }])
  }
  const recordTurnErrorNotice = (rawMessage: string, timestamp = Date.now()): void => {
    const sanitized = hostServices.redactText(rawMessage.trim())
    if (sanitized.length === 0) return
    setState('statusMessage', sanitized)
    const curTurn = state.activeTurn
    if (
      lastTurnErrorNotice !== null
      && lastTurnErrorNotice.message === sanitized
      && (lastTurnErrorNotice.turn === curTurn || Math.abs(timestamp - lastTurnErrorNotice.timestamp) < 2000)
    ) {
      return
    }
    lastTurnErrorNotice = { turn: curTurn, message: sanitized, timestamp }
    pushSystemNotice('error', sanitized, timestamp)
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
    const nextEffort = rawEffort === 'off' && OFF_HIDDEN_PROVIDERS.has(nextProvider) ? null : rawEffort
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
    void syncModelCapabilities(nextProvider, nextModel, agent)
  }
  const syncL1QueueState = (): void => setState({
    pendingApprovals: thawForStore([...approvalMap.values()]),
    pendingQuestions: thawForStore([...questionMap.values()]),
    l1Queue: thawForStore([...l1QueueOrder]),
  })
  const cancelAllPendingPrompts = (): void => {
    for (const item of [...approvalMap.values()]) item.resolve('cancelled')
    for (const item of [...questionMap.values()]) item.rejectCancel()
  }
  const upsertToolCardItem = (items: TranscriptItem[], nextCard: NormalizedToolCard): TranscriptItem[] => {
    const idx = items.findIndex(item => item.kind === 'tool' && item.callId === nextCard.callId)
    const entry: TranscriptItem = { kind: 'tool', id: `tool-${nextCard.callId}`, callId: nextCard.callId, card: nextCard }
    if (idx === -1) return [...items, entry]
    const copy = [...items]; copy[idx] = entry; return copy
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
        const boundaryTurn = safeReadLastTurn(ctx, agent.session)
        setState({ activeTurn: boundaryTurn > 0 ? boundaryTurn : event.data.turn, activeStep: 0 }); break
      }
      case 'step/start':
      case 'step/end':
        setState({ activeTurn: event.data.turn, activeStep: event.data.step }); break
      case 'turn/end': {
        hasOpenSessionTurn = false
        const boundaryTurn = safeReadLastTurn(ctx, agent.session)
        if (boundaryTurn > 0) setState('activeTurn', boundaryTurn)
        if (event.data.reason.kind === 'error') {
          recordTurnErrorNotice(event.data.reason.error.message, event.time)
        } else if (event.data.reason.kind === 'aborted') {
          mutateTranscript(items => items.map(it => (it.kind === 'assistant' && it.streaming ? { ...it, streaming: false, interrupted: true } : it)))
        }
        break
      }
      case 'user/message': {
        const msg = event.data
        if (msg.source.kind === 'user') {
          const projectedContent = deriveProjectedContent(agent, event, msg.content)
          const [text, targetId, recordedMode] = [hostServices.redactText(extractContentBlocksText(projectedContent)), `user-${msg.id}`, submittedModes.get(msg.id) ?? 'followup']
          const [rawImages, rawFiles] = [
            extractImageBlocks(projectedContent).map(img => (img.offloaded === true ? toOffloadedTranscriptImage(img) : img)),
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
        } else if ('form' in msg.source && msg.source.form === 'notice') pushSystemNotice('info', msg.source.summary, event.time)
        break
      }
      case 'assistant/message': {
        const { turn, step, message, usage, interrupted } = event.data
        const projectedContent = deriveProjectedContent(agent, event, message.content)
        const [text, reasoning, tokenTotal] = [extractContentBlocksText(projectedContent), extractReasoningText(projectedContent), computeTokenTotal(usage)]
        const [images, files] = [
          extractImageBlocks(projectedContent).map(img => (img.offloaded === true ? toOffloadedTranscriptImage(img) : img)),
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
        mutateTranscript(items => upsertToolCardItem(items, buildPendingToolCard(agent, callId, name, turn, step, 'running', rawArgs)))
        break
      }
      case 'tool/result': {
        const { turn, step, message, error: errMeta, meta } = event.data
        const projectedContent = deriveProjectedContent(agent, event, message.content)
        const [callId, isError] = [message.toolCallId, Boolean(message.isError)]
        const toolResult: ToolResult = { content: [...projectedContent], isError, ...(meta !== undefined ? { meta } : {}) }
        const images = extractImageBlocks(projectedContent).map(img => (img.offloaded === true ? toOffloadedTranscriptImage(img) : img))
        mutateTranscript((items) => {
          const existing = items.find((it): it is Extract<TranscriptItem, { kind: 'tool' }> => it.kind === 'tool' && it.callId === callId)
          const [toolName, rawArguments] = [existing?.card.toolName ?? 'tool', existing?.card.rawArguments ?? '']
          const parsedArguments = existing?.card.parsedArguments ?? tryParseRawArgs(rawArguments)
          const toolDef = safeResolveTool(ctx, agent, toolName)
          const callView = existing?.card.callView ?? normalizeToolCallView(toolDef, toolName, parsedArguments, rawArguments)
          const { view: resultView, fallbackText } = normalizeToolResultView(toolDef, parsedArguments, toolResult)
          const errorReason = isError ? (errMeta?.reason ?? (fallbackText.length > 0 ? fallbackText : (errMeta?.code ?? 'Tool execution failed'))) : undefined
          return upsertToolCardItem(items, {
            callId, toolName, turn: existing?.card.turn ?? turn, step: existing?.card.step ?? step,
            resultSeq: event.seq,
            status: isError ? 'error' : 'completed', rawArguments, callView, resultView, fallbackText,
            ...(parsedArguments !== undefined ? { parsedArguments } : {}),
            ...(errorReason !== undefined ? { errorReason } : {}),
            ...(images.length > 0 ? { images } : {}),
          })
        })
        hydrateToolImagesAsync(agent.session.id, callId, projectedContent, images)
        break
      }
      case 'model/selection':
      case 'request/header':
        syncModelSelectionFromAgent(agent); break
      case 'workspace/changes':
      case 'goal/change':
      case 'plan/mode':
      case 'permission/preset':
        void refreshFleet(); break
      default: {
        const dyn = event as unknown as { readonly type: string; readonly seq: number; readonly time: number; readonly data?: unknown }
        if (dyn.type === 'turn/error' && isPlainRecord(dyn.data)) {
          const errMsg = typeof dyn.data.message === 'string'
            ? dyn.data.message
            : (isPlainRecord(dyn.data.error) && typeof dyn.data.error.message === 'string' ? dyn.data.error.message : '')
          if (errMsg.length > 0) recordTurnErrorNotice(errMsg, dyn.time)
        } else if (dyn.type === 'image/offload' && isPlainRecord(dyn.data) && Array.isArray(dyn.data.targets)) {
          for (const rawTarget of dyn.data.targets) {
            if (!isPlainRecord(rawTarget) || typeof rawTarget.seq !== 'number' || !Array.isArray(rawTarget.imageIndexes)) continue
            const seq = rawTarget.seq
            const indexSet = new Set<number>(
              rawTarget.imageIndexes.filter((idx): idx is number => typeof idx === 'number' && Number.isInteger(idx) && idx >= 0),
            )
            if (indexSet.size === 0) continue
            mutateTranscript(items => items.map((item) => {
              if ((item.kind === 'user' || item.kind === 'assistant') && item.seq === seq && item.images !== undefined) {
                let changed = false
                const nextImages = item.images.map((img, idx) => {
                  if (!indexSet.has(idx)) return img
                  changed = true
                  return toOffloadedTranscriptImage(img)
                })
                return changed ? { ...item, images: nextImages } : item
              }
              if (item.kind === 'tool' && item.card.resultSeq === seq && item.card.images !== undefined) {
                let changed = false
                const nextImages = item.card.images.map((img, idx) => {
                  if (!indexSet.has(idx)) return img
                  changed = true
                  return toOffloadedTranscriptImage(img)
                })
                return changed ? { ...item, card: { ...item.card, images: nextImages } } : item
              }
              return item
            }))
          }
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
          void refreshFleet()
        } else if ((dyn.type === 'tool-workflow/run-start' || dyn.type === 'tool-workflow/run-started') && isPlainRecord(dyn.data) && typeof dyn.data.runId === 'string') {
          const runId = dyn.data.runId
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
        } else if (
          dyn.type === 'todo/write'
          || dyn.type === 'sandbox/mode'
          || dyn.type === 'team/mode'
          || dyn.type === 'team/task'
          || dyn.type === 'action-cards/decision'
          || dyn.type === 'session/title'
        ) {
          void refreshFleet()
        }
        break
      }
    }
  }

  const handleStreamFrame = (agent: Agent, frame: AssistantStreamFrame): void => {
    if (frame.type === 'start') {
      activeStreams.set(frame.attemptId, { attemptId: frame.attemptId, turn: frame.turn, step: frame.step, text: '', reasoning: '', toolCallsByIndex: new Map() })
      setState({ activeTurn: frame.turn, activeStep: frame.step })
      const id = `assistant-attempt-${frame.attemptId}`
      mutateTranscript(items => (items.some(it => it.id === id) ? items : [
        ...items, { kind: 'assistant', id, attemptId: frame.attemptId, turn: frame.turn, step: frame.step, text: '', reasoning: '', streaming: true },
      ]))
      return
    }
    if (frame.type === 'chunk') {
      let acc = activeStreams.get(frame.attemptId)
      if (acc === undefined) {
        acc = { attemptId: frame.attemptId, turn: state.activeTurn, step: state.activeStep, text: '', reasoning: '', toolCallsByIndex: new Map() }
        activeStreams.set(frame.attemptId, acc)
      }
      const chunk = frame.chunk
      if (chunk.type === 'text-delta') acc.text += chunk.text
      else if (chunk.type === 'reasoning-delta') acc.reasoning += chunk.text
      else if (chunk.type === 'usage') acc.tokenTotal = computeTokenTotal(chunk.usage)
      else if (chunk.type === 'tool-call-delta') {
        const existingCall = acc.toolCallsByIndex.get(chunk.index)
        const [nextName, nextRaw] = [chunk.name ?? existingCall?.name ?? 'tool', (existingCall?.rawArgs ?? '') + chunk.argumentsDelta]
        acc.toolCallsByIndex.set(chunk.index, { callId: chunk.id, name: nextName, rawArgs: nextRaw })
        mutateTranscript(items => upsertToolCardItem(items, buildPendingToolCard(agent, chunk.id, nextName, acc.turn, acc.step, 'streaming-args', nextRaw)))
        return
      } else if (chunk.type === 'block-end') {
        if (chunk.block.type === 'text' && acc.text.length === 0) acc.text = chunk.block.text
        else if (chunk.block.type === 'reasoning' && acc.reasoning.length === 0) acc.reasoning = chunk.block.text
        else if (chunk.block.type === 'tool-call') {
          const card = buildPendingToolCard(agent, chunk.block.id, chunk.block.name, acc.turn, acc.step, 'streaming-args', chunk.block.arguments)
          mutateTranscript(items => upsertToolCardItem(items, card))
          return
        }
      }
      const targetAttemptId = acc.attemptId
      const updatedItem: TranscriptItem = {
        kind: 'assistant', id: `assistant-attempt-${targetAttemptId}`, attemptId: targetAttemptId,
        turn: acc.turn, step: acc.step, text: acc.text, reasoning: acc.reasoning, streaming: true,
        ...(acc.tokenTotal !== undefined ? { tokenTotal: acc.tokenTotal } : {}),
      }
      mutateTranscript((items) => {
        const idx = items.findIndex(it => it.kind === 'assistant' && it.attemptId === targetAttemptId)
        if (idx === -1) return [...items, updatedItem]
        const copy = [...items]; copy[idx] = updatedItem; return copy
      })
      return
    }
    if (frame.type === 'end') {
      activeStreams.delete(frame.attemptId)
      const dropTransient = frame.outcome.kind === 'abandoned' || frame.outcome.eventType === 'assistant/attempt'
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
      const item: PendingApprovalItem = {
        id, toolName: req.toolName, resolve: settle,
        ...(req.callId !== undefined ? { callId: req.callId } : {}), ...(reason !== undefined ? { reason } : {}),
      }
      approvalMap.set(id, item)
      l1QueueOrder = [...l1QueueOrder, { kind: 'approval', id, item }]
      syncL1QueueState()
    })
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
          approve() { settleResolve({ answers: [{ id: 'plan-review', selected: ['Approve'] }] }); setState('collaborationMode', lastNonPlanMode) },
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
    while (perAgentDisposers.length > 0) safeTry(() => perAgentDisposers.pop()?.(), undefined)
    activeStreams.clear()
  }
  const bindHandle = async (handle: AgentHandle): Promise<void> => {
    activeHandle = handle; lastAppliedSeq = -1; hasOpenSessionTurn = false; lastTurnErrorNotice = null
    activeStreams.clear(); submittedModes.clear(); workflowRunsById.clear(); workflowDedupByRunId.clear(); feedbackByMessageId.clear()
    hostServices.clearStagedAttachments()
    const agent = handle.agent
    setState({
      sessionId: agent.session.id, cwd: agent.session.header.cwd ?? startup.cwd, agentStatus: agent.status,
      activeTurn: 0, activeStep: 0, transcript: [], selectedDiff: null,
      attachedImages: [], attachedFiles: [], imagePreview: null, scrollTargetTurn: null,
      commands: buildMergedCommands(ctx, agent, state.locale ?? 'zh-CN'), registeredToolNames: safeListToolNames(ctx, agent),
    })
    for (const ev of await agent.session.readEvents()) {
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
      perAgentDisposers.push(ctx.on('session/event', (session, ev) => {
        if (session.id !== agent.session.id || ev.seq <= lastAppliedSeq) return
        lastAppliedSeq = ev.seq; applySessionEvent(agent, ev, true)
        const nextProj = safeReadProjections(projectionsSvc, agent.session)
        if (projectionsSvc !== undefined && typeof projectionsSvc.onEventChanged !== 'function') setState('projections', reconcile(nextProj))
        syncDerivedSessionViews(agent, nextProj)
      }))
    }
    if (agent.ctx !== undefined && typeof agent.ctx.on === 'function') {
      const onDynamicAgentEvent = agent.ctx.on.bind(agent.ctx) as unknown as (
        event: string,
        listener: (...args: unknown[]) => void,
      ) => () => void
      perAgentDisposers.push(
        agent.ctx.on('agent/status', ({ status }) => { setState('agentStatus', status); if (status === 'idle') void refreshFleet() }),
        agent.ctx.on('agent/assistant-stream', ({ frame }) => handleStreamFrame(agent, frame)),
        agent.ctx.on('agent/error', ({ error }) => {
          recordTurnErrorNotice(errorMessageText(error))
        }),
        onDynamicAgentEvent('turn/error', (payload) => {
          const errObj = isPlainRecord(payload) && 'error' in payload ? payload.error : payload
          recordTurnErrorNotice(errorMessageText(errObj))
        }),
        agent.ctx.on('agent/inbox/discarded', ({ message }) => {
          const targetId = `user-${message.id}`
          mutateTranscript(items => items.filter(it => !(it.kind === 'user' && it.id === targetId && it.seq === undefined)))
        }),
        agent.ctx.on('approval/request', req => handleApprovalRequest(req)),
        agent.ctx.on('user-questions/request', req => handleUserQuestionRequest(req)),
      )
    }
  }

  const refreshSessions = async (): Promise<readonly SessionSummaryItem[]> => {
    if (disposed || activeHandle === undefined) return state.recentSessions
    const summaries = await collectRecentSessions(ctx, projectionsSvc, activeHandle.agent.session)
    if (!disposed) setState('recentSessions', thawForStore(summaries))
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
  }
  const runSessionTransition = (task: () => Promise<void>): Promise<void> => {
    const next = transitionChain.then(task, task)
    transitionChain = next.catch(() => {})
    return next
  }
  const replaceActiveHandle = async (acquireNext: () => Promise<AgentHandle>, statusText: string): Promise<void> => {
    const previousHandle = activeHandle
    cancelAllPendingPrompts()
    activeCommandController?.abort(); activeCommandController = undefined
    if (hostServices.isShellCommandRunning()) await hostServices.interruptShellCommand()
    teardownPerAgentListeners()
    if (previousHandle !== undefined) {
      await hostServices.closeIdleTerminalsForAgent(previousHandle.agent, 'switching session')
      if (typeof ctx.sessions?.flush === 'function') {
        await ctx.sessions.flush(previousHandle.agent.session).catch(() => false)
      }
      await previousHandle.dispose()
    }
    await bindHandle(await acquireNext())
    await Promise.all([refreshSessions(), refreshAvailableModels(), refreshFleet()])
    setState('statusMessage', statusText)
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
    if (state.account?.attempt?.phase === 'waiting-browser') void hostServices.refreshAccountState()
  }
  const setCollaborationMode = async (mode: CollaborationMode): Promise<void> => {
    if (disposed) return
    if (mode === 'followup' || mode === 'steer') lastNonPlanMode = mode
    applyCollaborationModeToHost(ctx, activeHandle?.agent, mode)
    setState('collaborationMode', mode)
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
      ctx.on('commands/change', () => { if (!disposed && activeHandle !== undefined) setState('commands', buildMergedCommands(ctx, activeHandle.agent, state.locale ?? 'zh-CN')) }),
      ctx.on('tools/change', () => { if (!disposed && activeHandle !== undefined) setState('registeredToolNames', safeListToolNames(ctx, activeHandle.agent)) }),
      ctx.on('app-boot/config-reload', onConfigReload), ctx.on('loader/config-update', onConfigReload),
      onDynamicEvent('settings/document-updated', () => {
        if (!disposed) {
          void refreshPluginConfigs()
          void refreshAvailableModels()
        }
      }),
      ctx.on('llm/adapters-updated', onModelsReload), ctx.on('llm/models-updated', onModelsReload),
      ctx.on('mcp-manager/status', onFleetReload), ctx.on('skills/change', onFleetReload), ctx.on('schedule/changed', onFleetReload),
      ctx.on('goal/activation-changed', onFleetReload), ctx.on('subagent/start', onFleetReload), ctx.on('subagent/end', onFleetReload),
      ctx.on('plugin-manager/changed', () => { if (!disposed) { void refreshFleet(); void refreshPluginConfigs() } }),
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
        const nextProj = safeReadProjections(projectionsSvc, session)
        setState('projections', reconcile(nextProj)); syncDerivedSessionViews(activeHandle.agent, nextProj)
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
          `模型 ${cleanProvider}/${cleanModel} 不在当前可用模型目录中，请先配置对应凭证或选择已启用模型。`,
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
    await refreshAvailableModels()
    if (activeHandle !== undefined) syncDerivedSessionViews(activeHandle.agent, state.projections)
  }

  const switchSession = async (targetSessionId: string): Promise<void> => {
    const cleanTarget = targetSessionId.trim()
    if (!disposed && cleanTarget.length > 0 && cleanTarget !== activeHandle?.agent.session.id) {
      await runSessionTransition(() => replaceActiveHandle(() => resumeSessionAgent(cleanTarget), `Switched to session ${cleanTarget}`))
    }
  }

  const renameSession = async (sessionId: string, title: string): Promise<void> => {
    if (disposed) return
    const targetId = sessionId.trim() || state.sessionId
    const res = await renameSessionAction(ctx, targetId, title)
    await applyFleetOutcome('prompt', res, async (acceptedTitle) => {
      if (targetId === activeHandle?.agent.session.id) setState('sessionTitle', acceptedTitle)
      await refreshSessions()
    })
  }

  const forkSession = async (sessionId?: string, atSeq?: number): Promise<string | null> => {
    if (disposed) return null
    const targetId = (sessionId?.trim() || activeHandle?.agent.session.id || state.sessionId).trim()
    if (targetId.length === 0) return null
    const res = await forkSessionAction(ctx, targetId, atSeq)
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
      if (item?.kind === 'assistant' && item.text.trim().length > 0) {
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
    applyFleetOutcome('prompt', await selectAgentPresetAction(ctx, activeHandle?.agent, presetName), async (val) => {
      setState('activePreset', val)
      if (activeHandle !== undefined) {
        setState({ commands: buildMergedCommands(ctx, activeHandle.agent, state.locale ?? 'zh-CN'), registeredToolNames: safeListToolNames(ctx, activeHandle.agent) })
      }
      await refreshFleet()
    })

  const submitMessageFeedback = async (rating: 'up' | 'down', note?: string): Promise<void> =>
    applyFleetOutcome('prompt', await submitMessageFeedbackAction(ctx, activeHandle?.agent.session, rating, note), (msgId) => {
      feedbackByMessageId.set(msgId, rating)
      mutateTranscript(items => items.map(it => (it.kind === 'assistant' && it.messageId === msgId ? { ...it, feedbackRating: rating } : it)))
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
      await writeFile(outFile, Buffer.concat(chunks), { mode: 0o600 })
      pushToast(`已导出会话归档至 ${path.basename(outFile)}`)
    } catch (error) {
      setInlineError('prompt', `导出 ZIP 会话归档失败：${errorMessageText(error)}`)
    }
  }

  const handleSlashCommand = async (agent: Agent, rawTrimmed: string): Promise<void> => {
    const spaceIdx = rawTrimmed.search(/\s/u)
    const rawCmdToken = (spaceIdx === -1 ? rawTrimmed.slice(1) : rawTrimmed.slice(1, spaceIdx)).trim()
    const cmdArgs = spaceIdx === -1 ? '' : rawTrimmed.slice(spaceIdx + 1).trim()
    const cmdName = normalizeSlashCommandName(rawCmdToken, ctx, agent)
    let trimmed = cmdArgs.length > 0 ? `/${cmdName} ${cmdArgs}` : `/${cmdName}`
    const hostHasCommand = typeof ctx.commands?.find === 'function' && safeTry(() => ctx.commands.find(agent, cmdName), undefined) !== undefined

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
        if (VALID_THEME_NAMES.has(tok as ThemeName)) {
          clearInlineError('prompt')
          applyTheme(tok as ThemeName, state.themeMode)
          pushToast(isEn ? `Theme switched to ${tok}` : `主题已切换为 ${tok}`)
          return
        }
      } else if (tokens.length === 2) {
        const [first = '', second = ''] = tokens
        if (VALID_THEME_NAMES.has(first as ThemeName) && (second === 'dark' || second === 'light')) {
          clearInlineError('prompt')
          applyTheme(first as ThemeName, second)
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
        await applyFleetOutcome('prompt', await setAgentTeamEnabledAction(ctx, activeHandle?.agent, true), refreshFleet)
        return
      }
      if (sub === 'off' || sub === 'disable' || sub === 'false') {
        await applyFleetOutcome('prompt', await setAgentTeamEnabledAction(ctx, activeHandle?.agent, false), refreshFleet)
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
    if (modalRoute !== undefined) { openModalWithRoute(modalRoute); return }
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
      if (argSpace === -1) { setInlineError('apikey', '用法：/apikey <ENV_REF> <API_KEY>，或打开 /account 面板配置。'); setActiveDialog('account', 'apikey'); return }
      await hostServices.saveApiKey(cmdArgs.slice(0, argSpace), cmdArgs.slice(argSpace + 1)); return
    }
    if (cmdName === 'model') {
      const slash = cmdArgs.indexOf('/')
      if (slash > 0) await selectModel(cmdArgs.slice(0, slash), cmdArgs.slice(slash + 1))
      else setActiveDialog('models')
      return
    }
    if (cmdName === 'effort') {
      if (cmdArgs.length === 0) await cycleReasoningEffort()
      else await setReasoningEffort(cmdArgs)
      return
    }
    if (cmdName === 'mcp') {
      if (cmdArgs.startsWith('restart ')) await applyFleetOutcome('prompt', await restartMcpServerAction(ctx, cmdArgs.slice('restart '.length)), refreshFleet)
      else setActiveDialog('mcp')
      return
    }
    if (cmdName === 'import') {
      if (cmdArgs.length === 0) setActiveDialog('sessions', 'import')
      else await applyFleetOutcome('prompt', await importDeepseekChatArchiveAction(ctx, state.cwd || startup.cwd, cmdArgs), async () => { await refreshSessions() })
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
      if (cmdArgs.length > 0 && safeCtxGet(ctx, 'permissionPresets') !== undefined) { await hostServices.setPermissionPreset(cmdArgs); return }
      if (!hostHasCommand) { pushToast(`当前权限预设：${state.permissionPreset ?? 'workspace-write'}`); return }
    } else if (cmdName === 'feedback' && (!hostHasCommand || /^up(?:\s|$)|^down(?:\s|$)/i.test(cmdArgs))) {
      const rating: 'up' | 'down' = /^down(?:\s|$)/i.test(cmdArgs) ? 'down' : 'up'
      const note = cmdArgs.replace(/^(?:up|down)\b/i, '').trim()
      await submitMessageFeedback(rating, note || undefined); return
    } else if (cmdName === 'export') {
      if (cmdArgs.toLowerCase() === 'zip' || cmdArgs.toLowerCase().endsWith('.zip')) {
        await exportSessionZipArchive(agent, cmdArgs)
        return
      }
      const events = await agent.session.readEvents().catch(() => [])
      const rawMarkdown = safeTry(() => formatSessionMarkdown(events), '')
        || state.transcript.map(it => (it.kind === 'user' ? `## User\n\n${it.text}` : (it.kind === 'assistant' ? `## Assistant\n\n${it.text}` : ''))).filter(Boolean).join('\n\n')
      const outFile = path.resolve(state.cwd || startup.cwd, cmdArgs.length > 0 ? cmdArgs : `session-${agent.session.id}.md`)
      try {
        await writeFile(outFile, hostServices.redactText(rawMarkdown), { encoding: 'utf8', mode: 0o600 })
        if (hostHasCommand && cmdArgs.length === 0) await ctx.commands.execute(agent, '/export', [], new AbortController().signal).catch(() => undefined)
        pushToast(`已导出脱敏会话记录至 ${path.basename(outFile)}`)
      } catch (error) { setInlineError('prompt', `导出会话记录失败：${errorMessageText(error)}`) }
      return
    }

    const cmdController = new AbortController()
    activeCommandController = cmdController
    try {
      const execution = await ctx.commands.execute(agent, trimmed, [], cmdController.signal)
      if (execution === undefined) {
        const msg = `未知命令：${hostServices.redactText(rawTrimmed)}`
        setState('statusMessage', msg); setInlineError('prompt', msg); pushSystemNotice('warning', msg); return
      }
      if (execution.result.kind === 'error') {
        const errMsg = hostServices.redactText(execution.result.text)
        setState('statusMessage', errMsg); setInlineError('prompt', errMsg); pushSystemNotice('error', errMsg); return
      }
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
    if (trimmed.startsWith('/')) { await handleSlashCommand(agent, trimmed); return }

    let imageBlocks: readonly ContentBlock[] = []
    let optimisticImages: readonly TranscriptImageItem[] = []
    if (extractImageMentionTokens(trimmed).length > 0) {
      try {
        const consumed = await hostServices.consumeAdmittedImagesForPrompt(trimmed)
        imageBlocks = consumed.imageBlocks
        optimisticImages = consumed.transcriptImages
      } catch (error) { setInlineError('prompt', errorMessageText(error)); return }
    }
    hostServices.clearStagedAttachments()
    const effectiveMode: PromptDeliveryMode = mode ?? (state.collaborationMode === 'steer' ? 'steer' : lastNonPlanMode)
    const hasSessionRefResolver = (
      safeCtxGet(ctx, 'sessionReferenceResolver') ?? safeCtxGet(ctx, 'sessionReferences')
    ) !== undefined
    const outboundText = hasSessionRefResolver ? rewriteShorthandSessionMentions(trimmed) : trimmed
    const displaySafeText = hostServices.redactText(trimmed)
    const userMessage = createUserMessage({ content: [...imageBlocks, { type: 'text', text: outboundText }], source: { kind: 'user' } })
    submittedModes.set(userMessage.id, effectiveMode)
    const optimisticId = `user-${userMessage.id}`
    mutateTranscript(items => (
      items.some(it => it.kind === 'user' && it.id === optimisticId)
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
    } catch (error) {
      recordTurnErrorNotice(errorMessageText(error))
    }
  }

  if (startup.initialPrompt !== undefined && startup.initialPrompt.trim().length > 0) {
    const initialTrimmed = startup.initialPrompt.trim()
    await submitInput(initialTrimmed)
    startupPromptDedup = initialTrimmed
    setImmediate(() => { if (startupPromptDedup === initialTrimmed) startupPromptDedup = undefined })
  }

  const refreshPluginsAndFleet = async (): Promise<void> => { await Promise.all([refreshFleet(), refreshPluginConfigs()]) }

  return {
    state, submitInput, selectModel, refreshAvailableModels, refreshSessions, refreshPluginConfigs,
    setActiveDialog, openModalWithRoute, setCollaborationMode, togglePlanMode, cycleReasoningEffort, setReasoningEffort,
    refreshFleet, pushToast, dismissToast, setInlineError, clearInlineError, switchSession,
    openImagePreview, renameSession, forkSession, copyLastAssistantMessage, setAgentPreset, submitMessageFeedback,
    cancelActiveTurn(): void {
      if (disposed) return
      if (hostServices.isShellCommandRunning()) void hostServices.interruptShellCommand()
      if (activeHandle !== undefined) { activeCommandController?.abort(); activeHandle.agent.cancel({ kind: 'user' }); setState('statusMessage', 'Cancelled active turn') }
    },
    async createNewSession(): Promise<void> {
      if (!disposed) await runSessionTransition(async () => {
        const freshId = mintFreshSessionId()
        await replaceActiveHandle(() => createSessionAgent(freshId, state.cwd || startup.cwd), `Created session ${freshId}`)
      })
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
    toggleReasoning(): void { if (!disposed) { const next = !state.showReasoning; setState({ showReasoning: next, statusMessage: next ? 'Reasoning expanded' : 'Reasoning hidden' }) } },
    toggleSidebar(): void { if (!disposed) { const next = !state.sidebarPinnedOpen; setState({ sidebarPinnedOpen: next, statusMessage: next ? 'Sidebar shown' : 'Sidebar hidden' }) } },
    toggleThemeMode(): void {
      if (!disposed) {
        const nextMode: ThemeModeName = state.themeMode === 'dark' ? 'light' : 'dark'
        setState({ themeMode: nextMode, statusMessage: `Theme mode: ${nextMode}` })
        if (state.account?.attempt?.phase === 'waiting-browser') void hostServices.refreshAccountState()
      }
    },
    setLocale(locale: UiLocale): void {
      if (!disposed) {
        setState('locale', locale)
        if (activeHandle !== undefined) {
          setState('commands', buildMergedCommands(ctx, activeHandle.agent, locale))
        }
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
    saveApiKey: (ref, rawKey) => hostServices.saveApiKey(ref, rawKey),
    deleteApiKey: ref => hostServices.deleteApiKey(ref),
    startAuthorizationFlow: (key, methodId) => hostServices.startAuthorizationFlow(key, methodId),
    cancelAuthorizationFlow: key => hostServices.cancelAuthorizationFlow(key),
    submitAuthorizationPrompt: value => hostServices.submitAuthorizationPrompt(value),
    openChatHistoryExport: () => hostServices.openChatHistoryExport(),
    restartMcpServer: async name => applyFleetOutcome('prompt', await restartMcpServerAction(ctx, name), refreshFleet),
    setPluginBundleEnabled: async (name, enabled) => applyFleetOutcome('plugin', await setPluginBundleEnabledAction(ctx, name, enabled, state.fleet?.pluginBundles ?? []), refreshPluginsAndFleet),
    installPluginBundle: async spec => applyFleetOutcome('plugin', await installPluginBundleAction(ctx, spec), refreshPluginsAndFleet),
    removePluginBundle: async name => applyFleetOutcome('plugin', await removePluginBundleAction(ctx, name, state.fleet?.pluginBundles ?? []), refreshPluginsAndFleet),
    killBackgroundJob: async jobId => applyFleetOutcome('prompt', killBackgroundJobAction(ctx, activeHandle?.agent.session.id, jobId), refreshFleet),
    async loadWorkspaceFileDiff(file: WorkspaceChangedFileRow): Promise<WorkspaceFileDiffView | null> {
      const diff = await loadWorkspaceFileDiffAction(ctx, activeHandle?.agent.session.id, file)
      if (!disposed) setState('selectedDiff', diff === null ? null : thawForStore(diff))
      return diff
    },
    admitImageMentions: rawText => hostServices.admitImageMentions(rawText),
    removeStagedAttachment: targetPath => hostServices.removeStagedAttachment(targetPath),
    openPathInApp: targetPath => hostServices.openPathInApp(targetPath),
    importDeepseekChatArchive: async archivePath => applyFleetOutcome('prompt', await importDeepseekChatArchiveAction(ctx, state.cwd || startup.cwd, archivePath), async () => { await refreshSessions() }),
    pauseResumeGoal: async action => applyFleetOutcome('prompt', pauseResumeGoalAction(ctx, activeHandle?.agent, state.projections, action), refreshFleet),
    manageScheduleTask: async (action, id) => applyFleetOutcome('prompt', await manageScheduleTaskAction(ctx, activeHandle?.agent.session.id, action, id), refreshFleet),
    archiveSession: async (sessionId, archived) => applyFleetOutcome('prompt', await archiveSessionAction(ctx, sessionId, archived), async () => { await refreshSessions() }),
    pinSession: async (sessionId, pinned) => applyFleetOutcome('prompt', await pinSessionAction(ctx, sessionId, pinned), async () => { await refreshSessions() }),
    async searchSessions(query: string): Promise<readonly SessionSummaryItem[]> {
      if (disposed || activeHandle === undefined) return state.recentSessions
      return searchSessionsAction(ctx, projectionsSvc, activeHandle.agent.session, query)
    },
    steerSubagent: async (childSessionId, text) => applyFleetOutcome('prompt', await steerSubagentAction(ctx, activeHandle?.agent, childSessionId, text), refreshFleet),
    interruptSubagent: async childSessionId => applyFleetOutcome('prompt', interruptSubagentAction(ctx, childSessionId), refreshFleet),
    setAgentTeamEnabled: async enabled => applyFleetOutcome('prompt', await setAgentTeamEnabledAction(ctx, activeHandle?.agent, enabled), refreshFleet),
    async searchPluginMarket(query: string): Promise<readonly PluginMarketRow[]> {
      if (disposed) return []
      const res = await searchPluginMarketAction(ctx, query, state.locale ?? 'zh-CN')
      if (!res.ok) {
        setInlineError('plugin', res.error)
        return []
      }
      clearInlineError('plugin')
      if (state.fleet !== undefined) {
        setState('fleet', thawForStore({ ...state.fleet, marketPlugins: [...res.value] }))
      }
      return res.value
    },
    triggerActionCard: async (cardId, verb) => applyFleetOutcome('prompt', await triggerActionCardAction(ctx, activeHandle?.agent, cardId, verb), refreshFleet),
    jumpToTurn(turn: number): void {
      if (disposed || !Number.isFinite(turn)) return
      setState('scrollTargetTurn', thawForStore({ turn: Math.max(0, Math.floor(turn)), nonce: ++jumpTurnNonce }))
    },
    updateTerminalCapabilities(caps: Partial<TerminalAdaptationState>): void {
      if (disposed || !isPlainRecord(caps)) return
      setState('terminalCapabilities', thawForStore({ ...(state.terminalCapabilities ?? {}), ...caps }))
    },
    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true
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
  }
}
