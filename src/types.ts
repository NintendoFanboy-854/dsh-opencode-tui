/**
 * Layer 0 (`types`): Shared domain contracts for `@local/dsh-opencode-tui`.
 * All higher layers (`theme`, `bridge`, `components`, `app`, `index`) import from here.
 */

import type { Entry } from '@deepseek-ai/cordis-plugin-loader'
import type { CommandDescriptor } from '@deepseek-ai/dsh-commands'
import type { FileReferenceCandidate } from '@deepseek-ai/dsh-file-reference'
import type { ToolCallView, ToolResultView } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'

/** Hex color token (for example `#0a0a0a`) accepted directly by `@opentui/solid` JSX props. */
export type ThemeColor = string

/** Supported theme color modes matching OpenCode's theme definitions. */
export type ThemeModeName = 'dark' | 'light'

/** Supported UI locales (`zh-CN` default, `en-US` English). */
export type UiLocale = 'zh-CN' | 'en-US'

/** Prompt delivery modes supported directly on live `Agent` turns. */
export type PromptDeliveryMode = 'followup' | 'steer'

/** Three-state session collaboration & submission mode (`followup`, `steer`, `plan`). */
export type SubmitMode = 'followup' | 'steer' | 'plan'

/** Alias for the 3-way session collaboration mode (`followup` | `steer` | `plan`). */
export type CollaborationMode = SubmitMode

/** Built-in OpenCode theme identifiers extracted from `opencode-ref/packages/tui/src/theme/assets/`. */
export type ThemeName =
  | 'opencode'
  | 'tokyonight'
  | 'catppuccin'
  | 'dracula'
  | 'gruvbox'
  | 'nord'

export type ConfigThemeName = ThemeName | 'deepseek'

/** Cordis plugin configuration exposed to Schemastery and `AdaptiveSettingsDialog`. */
export interface DshTuiPluginConfig {
  readonly themeName?: ConfigThemeName
  readonly theme?: ThemeModeName
  readonly locale?: UiLocale
  readonly sidebarMinColumns?: number
  readonly callbackPort?: number
  readonly defaultSubmitMode?: 'followup' | 'steer'
  readonly defaultCollaborationMode?: CollaborationMode
  readonly maxTranscriptItems?: number
  readonly leaderTimeoutMs?: number
  readonly showReasoning?: boolean
}

/** Command-line invocation options parsed via `@deepseek-ai/dsh-cmdline`. */
export interface TuiStartupOptions {
  readonly resumeSessionId?: string
  readonly cwd: string
  readonly themeName?: ConfigThemeName
  readonly theme?: ThemeModeName
  readonly locale?: UiLocale
  readonly port?: number
  readonly model?: string
  readonly effort?: string
  readonly permissionMode?: string
  readonly initialPrompt?: string
}

/** Semantic color tokens derived from OpenCode's dark and light theme definitions. */
export interface SemanticThemePalette {
  readonly themeName: ThemeName
  readonly mode: ThemeModeName
  readonly bgBase: ThemeColor
  readonly bgPanel: ThemeColor
  readonly bgElevated: ThemeColor
  readonly bgSelected: ThemeColor
  readonly bgInput: ThemeColor
  readonly fgBase: ThemeColor
  readonly fgMuted: ThemeColor
  readonly fgSubtle: ThemeColor
  readonly fgAccent: ThemeColor
  readonly fgOnAccent: ThemeColor
  readonly fgSuccess: ThemeColor
  readonly fgWarning: ThemeColor
  readonly fgDanger: ThemeColor
  readonly borderBase: ThemeColor
  readonly borderModal?: ThemeColor
  readonly borderFocused: ThemeColor
  readonly borderAccent: ThemeColor
}

/** Dual-mode theme catalog entry pairing dark and light semantic palettes. */
export interface ThemeCatalogEntry {
  readonly id: ThemeName
  readonly label: string
  readonly dark: SemanticThemePalette
  readonly light: SemanticThemePalette
}

/** Global and `Ctrl+X` leader chord action identifiers. */
export type KeybindActionId =
  | 'submit'
  | 'steer'
  | 'cancel_turn'
  | 'open_palette'
  | 'open_settings'
  | 'open_sessions'
  | 'new_session'
  | 'open_models'
  | 'open_themes'
  | 'open_account'
  | 'open_mcp'
  | 'open_plugins'
  | 'open_skills'
  | 'open_tasks'
  | 'open_changes'
  | 'open_status'
  | 'open_images'
  | 'open_context'
  | 'open_help'
  | 'toggle_plan_mode'
  | 'cycle_effort'
  | 'compact_session'
  | 'toggle_sidebar'
  | 'toggle_reasoning'
  | 'toggle_theme_mode'
  | 'quit'

/** Display and documentation descriptor for one direct or `<leader>` keyboard shortcut. */
export interface KeybindDescriptor {
  readonly id: KeybindActionId
  readonly keyDisplay: string
  readonly description: string
  readonly isLeaderChord: boolean
}

/** Inline or offloaded image attachment rendered inside transcript messages and tool cards. */
export interface TranscriptImageItem {
  readonly id: string
  readonly name: string
  readonly mediaType: string
  readonly bytes?: number
  readonly hostPath?: string
  readonly pngBytes?: Uint8Array
  readonly offloaded?: boolean
  readonly width?: number
  readonly height?: number
}

/** Non-image durable file attachment rendered inside transcript messages. */
export interface TranscriptFileItem {
  readonly id: string
  readonly name: string
  readonly mediaType?: string
  readonly bytes?: number
  readonly hostPath?: string
}

/** File item emitted by the `present` tool (`deliverables/presented` session event). */
export interface PresentedDeliverableItem {
  readonly path: string
  readonly displayPath: string
  readonly description?: string
  readonly isImage: boolean
  readonly hostPath?: string
  readonly turn: number
  readonly callId: string
}

/** Action card proposal and decision row folded from `ctx.actionCards`. */
export interface ActionCardRow {
  readonly cardId: string
  readonly turn: number
  readonly action: string
  readonly title: string
  readonly brief: string
  readonly phase?: string
  readonly verbs: readonly string[]
}

/** Live or completed PTC workflow execution summary from `workflow/*` host events. */
export interface WorkflowRunRow {
  readonly runId: string
  readonly name: string
  readonly description: string
  readonly status: 'running' | 'completed' | 'cancelled' | 'error'
  readonly currentPhase?: string
  readonly logs: readonly string[]
  readonly activeAgents: number
  readonly totalAgents: number
  readonly sessionId?: string
  readonly jobId?: string
}

/** Shared task board entry from `ctx.agentTeams` / `agentTeam` projection. */
export interface TeamTaskRow {
  readonly id: string
  readonly revision: number
  readonly subject: string
  readonly description: string
  readonly status: 'pending' | 'in_progress' | 'completed' | 'deleted'
  readonly ownerId?: string
  readonly ownerName?: string
  readonly blockedBy: readonly string[]
  readonly writeScopes: readonly string[]
  readonly writeScopeWarnings?: readonly string[]
  readonly ready: boolean
}

/** Search listing entry from `ctx.pluginMarket`. */
export interface PluginMarketRow {
  readonly indexUrl: string
  readonly registry?: string
  readonly name: string
  readonly version: string
  readonly title: string
  readonly description: string
  readonly installSpec: string
  readonly installed: boolean
  readonly compatible: boolean
}

/** Configured plugin market index status row from `ctx.pluginMarket`. */
export interface PluginMarketIndexView {
  readonly url: string
  readonly status?: string
  readonly error?: string
  readonly updatedAt?: number
}

/** Inspectable image entry displayed in `ImagePreviewModal` (`Ctrl+X i` / `/images`). */
export interface ImagePreviewEntry {
  readonly id: string
  readonly title: string
  readonly mediaType?: string
  readonly bytes?: number
  readonly hostPath?: string
  readonly pngBytes?: Uint8Array
  readonly width?: number
  readonly height?: number
}

/** Normalized tool execution card state covering all 3 call views and 6 result views. */
export interface NormalizedToolCard {
  readonly callId: string
  readonly toolName: string
  readonly turn: number
  readonly step: number
  readonly resultSeq?: number
  readonly status: 'streaming-args' | 'running' | 'completed' | 'error'
  readonly rawArguments: string
  readonly parsedArguments?: unknown
  readonly callView: ToolCallView
  readonly resultView?: ToolResultView
  readonly fallbackText: string
  readonly errorReason?: string
  readonly images?: readonly TranscriptImageItem[]
}

/** Inline `!command` local shell PTY execution record rendered inside the transcript stream. */
export interface ShellExecutionItem {
  readonly id: string
  readonly command: string
  readonly stdout: string
  readonly stderr: string
  readonly status: 'running' | 'done' | 'error' | 'cancelled'
  readonly exitCode: number | null
  readonly startedAt: number
  readonly endedAt?: number
  readonly collapsed?: boolean
}

/** Alias matching `CONTRACTS.md` for `!command` shell execution blocks. */
export type ShellCommandBlock = ShellExecutionItem

/** Transcript wrapper variant for `!command` shell blocks once Layer 3 renders them inline. */
export interface ShellTranscriptItem {
  readonly kind: 'shell'
  readonly id: string
  readonly execution: ShellExecutionItem
}

/** Discriminated union of items rendered inside the conversation transcript pane. */
export type TranscriptItem =
  | {
    readonly kind: 'user'
    readonly id: string
    readonly messageId?: string
    readonly seq?: number
    readonly text: string
    readonly timestamp: number
    readonly mode: 'followup' | 'steer' | 'context'
    readonly images?: readonly TranscriptImageItem[]
    readonly files?: readonly TranscriptFileItem[]
    readonly feedbackRating?: 'up' | 'down'
  }
  | {
    readonly kind: 'assistant'
    readonly id: string
    readonly messageId?: string
    readonly attemptId?: string
    readonly seq?: number
    readonly turn: number
    readonly step: number
    readonly text: string
    readonly reasoning: string
    readonly streaming: boolean
    readonly interrupted?: boolean
    readonly tokenTotal?: number
    readonly images?: readonly TranscriptImageItem[]
    readonly files?: readonly TranscriptFileItem[]
    readonly feedbackRating?: 'up' | 'down'
  }
  | {
    readonly kind: 'tool'
    readonly id: string
    readonly callId: string
    readonly card: NormalizedToolCard
  }
  | {
    readonly kind: 'deliverables'
    readonly id: string
    readonly turn: number
    readonly callId: string
    readonly files: readonly PresentedDeliverableItem[]
    readonly timestamp: number
  }
  | {
    readonly kind: 'system-notice'
    readonly id: string
    readonly level: 'info' | 'warning' | 'error'
    readonly text: string
    readonly timestamp: number
  }

/** Auto-dismissing pure-text `Transient` layer toast notification (`~3000 ms`). */
export interface TransientToastItem {
  readonly id: string
  readonly message: string
  readonly createdAt: number
  readonly durationMs: number
  readonly expiresAt?: number
}

/** Domain scopes for persistent in-place validation and action error messages. */
export type InlineErrorScope =
  | 'prompt'
  | 'account'
  | 'apikey'
  | 'oauth'
  | 'settings'
  | 'shell'
  | 'permission'
  | 'plugin'

/** Persistent in-place error banner attached to its originating input or modal surface. */
export interface InlineErrorItem {
  readonly scope: InlineErrorScope
  readonly message: string
}

/** Alias matching `CONTRACTS.md` for persistent in-place error notices. */
export type InlineErrorNotice = InlineErrorItem

/** Active permission prompt intercepted from `approval/request`. */
export interface PendingApprovalItem {
  readonly id: string
  readonly toolName: string
  readonly callId?: string
  readonly reason?: string
  readonly sessionId?: string
  readonly resolve: (outcome: ApprovalOutcome) => void
}

/** Active structured question intercepted from `user-questions/request`. */
export interface PendingUserQuestionItem {
  readonly id: string
  readonly items: readonly AskUserQuestionItem[]
  readonly resolve: (answer: AskUserQuestionAnswer) => void
  readonly rejectCancel: () => void
}

/** Active `exit_plan_mode` plan review intercepted from `user-questions/request` (`id: 'plan-review'`). */
export interface PendingPlanReviewItem {
  readonly id: string
  readonly planMarkdown: string
  readonly title?: string
  readonly approve: () => void
  readonly keepPlanning: (feedback?: string) => void
  readonly cancel?: () => void
}

/** `L1` inline contextual action drawer FIFO queue item (`approval`, `question`, `plan-review`). */
export type L1InlineDrawerItem =
  | {
    readonly kind: 'approval'
    readonly id: string
    readonly item: PendingApprovalItem
  }
  | {
    readonly kind: 'question'
    readonly id: string
    readonly item: PendingUserQuestionItem
  }
  | {
    readonly kind: 'plan-review'
    readonly id: string
    readonly item: PendingPlanReviewItem
  }

/** Alias matching `CONTRACTS.md` for `L1` FIFO queue items. */
export type L1ActionItem = L1InlineDrawerItem

/** Supported JSON Schema Draft 2020-12 form control categories plus deterministic fallback. */
export type SchemaFieldKind =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'enum'
  | 'string-array'
  | 'object-group'
  | 'json-fallback'

/** Projected form field descriptor generated from a plugin's live Schemastery JSON Schema. */
export interface AdaptiveFormField {
  readonly path: readonly string[]
  readonly key: string
  readonly label: string
  readonly kind: SchemaFieldKind
  readonly description?: string
  readonly required: boolean
  readonly defaultValue?: unknown
  readonly enumValues?: readonly (string | number | boolean)[]
  readonly children?: readonly AdaptiveFormField[]
  readonly fallbackReason?: string
}

/** Live plugin configuration inspection row paired with `ctx.configEditor` state. */
export interface PluginConfigFormEntry {
  readonly id: string
  readonly patchId: string
  readonly pluginName: string
  readonly status: 'schema' | 'absent' | 'unsupported' | 'tree' | 'inactive'
  readonly entryRef?: Entry
  readonly currentValues: Record<string, unknown>
  readonly inheritedValues: Record<string, unknown>
  readonly fields: readonly AdaptiveFormField[]
  readonly limitations: readonly string[]
}

/** Runtime terminal capability and responsive layout descriptor. */
export interface TerminalAdaptationState {
  readonly isInteractiveTty: boolean
  readonly isSshSession: boolean
  readonly columns: number
  readonly rows: number
  readonly layoutMode: 'two-column' | 'single-column'
  readonly sidebarMinColumns: number
  readonly graphicsProtocol?: 'kitty' | 'sixel' | 'blocks'
  readonly kittyGraphics?: boolean
  readonly sixelGraphics?: boolean
  readonly truecolor?: boolean
  readonly osc8Hyperlinks?: boolean
  readonly osc52Clipboard?: boolean
  readonly multiplexer?: string
}

/** Historical or live session row displayed in `SessionListDialog` (`<leader>l` / `Ctrl+O`). */
export interface SessionSummaryItem {
  readonly sessionId: string
  readonly title: string
  readonly cwd?: string
  readonly createdAt: number
  readonly updatedAt?: number
  readonly live: boolean
  readonly isCurrent: boolean
  readonly archived?: boolean
  readonly pinned?: boolean
  readonly parentSessionId?: string
  readonly origin?: string
  readonly snippet?: string
}

/** UI badge metadata attached to a model catalog entry or active model selection. */
export interface ModelBadgeView {
  readonly text: string
  readonly tone?: 'info' | 'warning' | 'accent' | 'neutral' | string
}

/** Provider-scoped catalog fetch or discovery failure surfaced in `ModelPickerDialog`. */
export interface ModelCatalogFailureView {
  readonly providerId: string
  readonly providerName: string
  readonly message: string
}

/** Permission preset option exposed from `ctx.permission` catalog descriptors. */
export interface PermissionPresetCatalogOption {
  readonly name: string
  readonly label: string
  readonly description?: string
}

/** Structured provider and model catalog fields for tree pickers and cross-field tokenized search. */
export interface ModelEntry {
  readonly id: string
  readonly providerId: string
  readonly providerLabel?: string
  readonly modelId: string
  readonly displayName: string
  readonly variants?: readonly string[]
  readonly effortLevels?: readonly string[]
  readonly badge?: ModelBadgeView
  readonly description?: string
  readonly routable?: boolean
  readonly hasDefaultEffort?: boolean
}

/** Selectable provider and model entry displayed in `ModelPickerDialog` (`<leader>m`). */
export interface ModelOptionItem {
  readonly id?: string
  readonly provider: string
  readonly providerId?: string
  readonly providerLabel?: string
  readonly model: string
  readonly modelId?: string
  readonly displayName?: string
  readonly label: string
  readonly variants?: readonly string[]
  readonly effortLevels?: readonly string[]
  readonly isCurrent: boolean
  readonly reasoningEfforts?: readonly string[]
  readonly defaultEffort?: string
  readonly supportsVision?: boolean
  readonly requiresSignIn?: boolean
  readonly contextWindow?: number
  readonly badge?: ModelBadgeView
  readonly description?: string
  readonly routable?: boolean
  readonly hasDefaultEffort?: boolean
}

/** Full catalog model entry combining host dispatch compatibility with structured hierarchy fields. */
export type ModelOption = ModelOptionItem & ModelEntry

/** Minimal shape accepted by cross-field tokenized model search and provider grouping helpers. */
export interface ModelSearchableEntry {
  readonly id?: string
  readonly provider?: string
  readonly providerId?: string
  readonly providerLabel?: string
  readonly model?: string
  readonly modelId?: string
  readonly displayName?: string
  readonly label?: string
  readonly variants?: readonly string[]
  readonly effortLevels?: readonly string[]
  readonly reasoningEfforts?: readonly string[]
  readonly isCurrent?: boolean
  readonly badge?: ModelBadgeView
  readonly description?: string
}

/** Provider-grouped model catalog bucket for `<SplitTreePicker>`. */
export interface ModelProviderGroup<T = ModelOption> {
  readonly providerId: string
  readonly providerLabel: string
  readonly models: readonly T[]
  readonly items: readonly T[]
  readonly isRecent?: boolean
  readonly routable?: boolean
}

/** Workspace `@file` completion row resolved from `@deepseek-ai/dsh-file-reference`. */
export interface FileMentionSuggestion {
  readonly candidate: FileReferenceCandidate
  readonly formattedMention: string
  readonly replacementLine: string
}

/** Local image mention (`png` / `jpeg` / `webp` / `gif`) admitted through `ctx.attachments`. */
export interface AttachedImageMention {
  readonly path: string
  readonly mediaType: string
  readonly bytes: number
  readonly attachmentId?: string
  readonly hostPath?: string
}

/** Local non-image file mention staged above `PromptBar`. */
export interface AttachedFileMention {
  readonly path: string
  readonly name: string
  readonly bytes: number
  readonly attachmentId?: string
}

/** DeepSeek account wallet balance row (`CNY` or `USD`). */
export interface AccountWalletView {
  readonly currency: 'CNY' | 'USD'
  readonly balance: string
}

/** DeepSeek account notification entry. */
export interface AccountNotificationView {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly createdAt: string
  readonly displayUntil: string | null
  readonly actions?: ReadonlyArray<{
    readonly label: string
    readonly style: 'primary' | 'secondary'
  }>
}

/** Active DeepSeek OAuth browser sign-in attempt snapshot. */
export interface SignInAttemptSnapshot {
  readonly id: string
  readonly phase:
    | 'initializing'
    | 'waiting-browser'
    | 'exchanging'
    | 'committing'
    | 'succeeded'
    | 'cancelled'
    | 'expired'
    | 'failed'
  readonly authorizeUrl?: string
  readonly expiresAt?: number
  readonly errorCode?: 'no-response' | 'network' | 'protocol' | 'expired' | 'storage'
}

/** Third-party OAuth / device-code flow registered in `ctx.authorization`. */
export interface AuthorizationFlowView {
  readonly key: string
  readonly label: string
  readonly methods: ReadonlyArray<{
    readonly id: string
    readonly label: string
  }>
  readonly inFlight: boolean
}

/** Non-secret progress notice emitted by an active `ctx.authorization.begin` flow. */
export interface AuthorizationNoticeView {
  readonly message: string
  readonly url?: string
  readonly code?: string
}

/** Interactive prompt requested by an active `ctx.authorization.begin` flow. */
export interface AuthorizationPromptView {
  readonly kind: 'text' | 'secret' | 'select'
  readonly message: string
  readonly placeholder?: string
  readonly options?: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly description?: string
  }>
}

/** Managed API key credential reference status from `ctx.credentials`. */
export interface ApiKeyCredentialRow {
  readonly ref: string
  readonly label?: string
  readonly configured: boolean
  readonly writable: boolean
  readonly source?: string
  readonly masked?: string
}

/** Registered CLI or MCP connector account row from `ctx.connectorAccounts` / `ctx.cliAccounts`. */
export interface ConnectorAccountRow {
  readonly key: string
  readonly packageName?: string
  readonly title: string
  readonly phase: 'checking' | 'connecting' | 'connected' | 'disconnected' | 'unavailable'
  readonly statusText: string
  readonly detail?: string
  readonly authorizationUrl?: string
  readonly operations?: readonly string[]
  readonly cancellableOperationId?: string
}

/** Complete DeepSeek Account, OAuth, API Key, and Connector Account center snapshot. */
export interface AccountStateSnapshot {
  readonly status: 'signed-out' | 'credential-stored'
  readonly profile: {
    readonly id?: string | null
    readonly name: string | null
    readonly contact: string | null
    readonly avatarUrl?: string | null
  } | null
  readonly wallets: readonly AccountWalletView[]
  readonly bonusWallets: readonly AccountWalletView[]
  readonly links?: {
    readonly usageUrl: string
    readonly topUpUrl: string
  }
  readonly notifications: readonly AccountNotificationView[]
  readonly chatExportStatus: 'idle' | 'opening' | 'opened' | 'error'
  readonly attempt: SignInAttemptSnapshot | null
  readonly callbackOrigin: string | null
  readonly webServerOrigin?: string | null
  readonly customCallbackOrigin?: string | null
  readonly browserAutoOpened?: boolean
  readonly sshTunnelCommand?: string | null
  readonly authFlows: readonly AuthorizationFlowView[]
  readonly activeAuthNotice: AuthorizationNoticeView | null
  readonly activeAuthPrompt: AuthorizationPromptView | null
  readonly apiKeys: readonly ApiKeyCredentialRow[]
  readonly connectorAccounts: readonly ConnectorAccountRow[]
  readonly signInRequired: boolean
  readonly sessionExpired: boolean
}

/** Alias matching `CONTRACTS.md` for the unified account center state. */
export type AccountCenterState = AccountStateSnapshot

/** Managed MCP server status row from `ctx.mcpManager`. */
export interface McpServerRow {
  readonly name: string
  readonly configured: boolean
  readonly state:
    | 'connected'
    | 'connecting'
    | 'reconnecting'
    | 'disconnected'
    | 'disabled'
    | 'failed'
    | 'authorizing'
  readonly transport?: 'stdio' | 'streamable-http'
  readonly toolCount?: number
  readonly lastError?: string
  readonly authorizationUrl?: string
}

/** Profile bundle management row from `ctx.pluginManager` with core self-disable protection. */
export interface PluginBundleRow {
  readonly name: string
  readonly title?: string
  readonly version?: string
  readonly description?: string
  readonly official: boolean
  readonly enabled: boolean
  readonly installed: boolean
  readonly availability: 'installation' | 'profile' | 'missing'
  readonly protectedReason?: string
  readonly error?: string
}

/** Discovered skill entry from `ctx.skills`. */
export interface SkillCatalogRow {
  readonly name: string
  readonly description: string
  readonly source?: string
  readonly location?: string
  readonly userInvocable?: boolean
  readonly modelInvocable?: boolean
}

/** Session goal projection summary from `ctx.goals` / `goal` projection. */
export interface GoalSummaryView {
  readonly id: string
  readonly revision: number
  readonly objective: string
  readonly phase: 'active' | 'paused' | 'blocked' | 'complete'
  readonly activation?: 'armed' | 'disarmed'
  readonly roundsStarted: number
  readonly maxGoalRounds: number
  readonly blockedReason?: {
    readonly code: string
    readonly message: string
  }
}

/** Checklist item from the `todo` session projection (`todo_write`). */
export interface TodoRowView {
  readonly id: string
  readonly content: string
  readonly status: 'pending' | 'in_progress' | 'completed' | 'cancelled'
  readonly priority?: 'high' | 'medium' | 'low'
}

/** Session-scoped background job row from `ctx.jobs`. */
export interface BackgroundJobRow {
  readonly jobId: string
  readonly kind: string
  readonly label: string
  readonly status: 'running' | 'completed' | 'killed' | 'failed'
  readonly startedAt: number
  readonly finishedAt?: number
  readonly exitCode?: number
  readonly detail?: string
  readonly outputPreview?: string
}

/** Active or completed subagent / agent-team member row from `ctx.subagents` & `ctx.agentTeams`. */
export interface SubagentMemberRow {
  readonly sessionId: string
  readonly name: string
  readonly label?: string
  readonly role?: string
  readonly status: 'running' | 'idle' | 'completed' | 'failed' | 'cancelled'
  readonly stopReason?: string
  readonly continuable?: boolean
  readonly model?: string
  readonly parentSessionId?: string
  readonly teamName?: string
  readonly elapsedMs?: number
  readonly activeTurn?: boolean
  readonly mode?: string
}

/** Recurring or scheduled reminder row from `ctx.schedule`. */
export interface ScheduleTaskRow {
  readonly id: string
  readonly title: string
  readonly prompt: string
  readonly kind: string
  readonly status: 'active' | 'paused' | 'ended'
  readonly scheduledAt: string
  readonly scheduledAtLocal?: string
}

/** Per-turn changed workspace file summary row from `ctx.workspaceChanges`. */
export interface WorkspaceChangedFileRow {
  readonly path: string
  readonly display: string
  readonly added: number
  readonly deleted: number
  readonly turn?: number
  readonly seq?: number
  readonly index?: number
  readonly binary?: boolean
  readonly oversized?: boolean
}

/** Unified diff hunk for a workspace changed file. */
export interface WorkspaceDiffHunkView {
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly lines: readonly string[]
}

/** Unified diff inspection result for one changed file in `ctx.workspaceChanges`. */
export type WorkspaceFileDiffView =
  | {
    readonly kind: 'text'
    readonly path: string
    readonly display: string
    readonly before: boolean
    readonly after: boolean
    readonly hunks: readonly WorkspaceDiffHunkView[]
    readonly coarse: boolean
  }
  | {
    readonly kind: 'binary'
    readonly path: string
    readonly display: string
  }
  | {
    readonly kind: 'oversized'
    readonly path: string
    readonly display: string
  }

/** Whole-log turn rail entry from the `turnOutline` projection. */
export interface TurnOutlineRow {
  readonly turn: number
  readonly seq: number
  readonly prompt: string
  readonly response: string
}

/** Token usage, remaining window, breakdown, and session telemetry summary (`0` fake `$` cost). */
export interface ContextMeterView {
  readonly totalTokens: number
  readonly percentUsed: number
  readonly contextWindow?: number
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cachedTokens?: number
  readonly remainingTokens?: number
  readonly percentRemaining?: number
  readonly pressureSource?: 'projected' | 'measured' | 'usage'
  readonly breakdown?: {
    readonly systemTokens: number
    readonly toolsTokens: number
    readonly messageTokens: number
  }
  readonly usage?: {
    readonly uncachedInputTokens: number
    readonly cacheReadTokens: number
    readonly cacheWriteTokens: number
    readonly outputTokens: number
    readonly cacheHitPercent?: number
  }
  readonly sessionStats?: {
    readonly turns: number
    readonly steps: number
    readonly llmMs: number
    readonly toolMs: number
    readonly ttftMs: number
    readonly ttftSteps: number
    readonly decodeMs: number
    readonly decodeTokens: number
    readonly avgTtftMs?: number
    readonly decodeTokPerSec?: number
  }
}

/** Aggregated runtime fleet snapshot across MCP, plugins, market, skills, goals, todos, jobs, subagents, team, workflows, deliverables, action cards, schedules, and diffs. */
export interface FleetSnapshot {
  readonly mcpServers: readonly McpServerRow[]
  readonly pluginBundles: readonly PluginBundleRow[]
  readonly skills: readonly SkillCatalogRow[]
  readonly activeGoal: GoalSummaryView | null
  readonly todos: readonly TodoRowView[]
  readonly jobs: readonly BackgroundJobRow[]
  readonly subagents: readonly SubagentMemberRow[]
  readonly schedules: readonly ScheduleTaskRow[]
  readonly workspaceChanges: readonly WorkspaceChangedFileRow[]
  readonly turnOutline: readonly TurnOutlineRow[]
  readonly deliverables?: readonly PresentedDeliverableItem[]
  readonly actionCards?: readonly ActionCardRow[]
  readonly workflows?: readonly WorkflowRunRow[]
  readonly teamTasks?: readonly TeamTaskRow[]
  readonly teamEnabled?: boolean
  readonly subagentCapacity?: {
    readonly running: number
    readonly limit: number
  }
  readonly marketPlugins?: readonly PluginMarketRow[]
  readonly marketIndexes?: readonly PluginMarketIndexView[]
  readonly marketError?: string | null
}

/** Active `L2` single-slot modal discriminator (retaining legacy `approval`/`question`/`settings` compatibility). */
export type ActiveDialogKind =
  | 'none'
  | 'approval'
  | 'question'
  | 'settings'
  | 'palette'
  | 'sessions'
  | 'models'
  | 'themes'
  | 'account'
  | 'mcp'
  | 'plugins'
  | 'skills'
  | 'tasks'
  | 'changes'
  | 'status'
  | 'image-preview'
  | 'help'

/** Alias matching `CONTRACTS.md` for `L2` modal kinds. */
export type ActiveModalKind = ActiveDialogKind

/** Modal surface identifier targeted by deep-link modal routes. */
export type ActiveModalName = ActiveDialogKind

/** Deep-link target specifying a modal surface, optional subview, and optional focused item identifier. */
export interface ModalRouteTarget {
  readonly surface: ActiveModalName
  readonly subview?: string
  readonly itemId?: string
}

/** Stage-2 argument completion suggestion for slash commands. */
export interface SlashArgCompletionItem {
  readonly value: string
  readonly label: string
  readonly description?: string
}

/** Extended slash command descriptor with modal deep-link routing and stage-2 argument completion. */
export interface SlashCommandDescriptor extends CommandDescriptor {
  readonly isSkill?: boolean
  readonly modalRoute?: ModalRouteTarget
  readonly argHint?: string
  readonly completeArgs?: (
    prefix: string,
    state?: Partial<TuiStoreState>,
  ) => Array<{ value: string; label: string; description?: string }>
}

/** Reactive store state consumed by Solid TUI components. */
export interface TuiStoreState {
  readonly sessionId: string
  readonly cwd: string
  readonly agentStatus: 'idle' | 'running'
  readonly provider: string
  readonly model: string
  readonly activeTurn: number
  readonly activeStep: number
  readonly transcript: readonly TranscriptItem[]
  readonly projections: Readonly<Record<string, unknown>>
  readonly commands: readonly SlashCommandDescriptor[]
  readonly registeredToolNames: readonly string[]
  readonly pendingApprovals: readonly PendingApprovalItem[]
  readonly pendingQuestions: readonly PendingUserQuestionItem[]
  readonly pluginConfigs: readonly PluginConfigFormEntry[]
  readonly recentSessions: readonly SessionSummaryItem[]
  readonly availableModels: readonly ModelOptionItem[]
  readonly lspAvailable: boolean
  readonly lspLabel: string
  readonly activeDialog: ActiveDialogKind
  readonly activeModalSubview?: string
  readonly activeModalItemId?: string
  readonly activeModalRoute?: ModalRouteTarget | null
  readonly leaderPending: boolean
  readonly showReasoning: boolean
  readonly sidebarPinnedOpen: boolean
  readonly themeName: ThemeName
  readonly themeMode: ThemeModeName
  readonly statusMessage: string
  readonly locale?: UiLocale
  readonly sessionTitle?: string
  readonly collaborationMode?: CollaborationMode
  readonly reasoningEffort?: string | null
  readonly supportedEfforts?: readonly string[]
  readonly permissionPreset?: string
  readonly activePreset?: string
  readonly availablePresets?: readonly string[]
  readonly contextMeter?: ContextMeterView
  readonly account?: AccountStateSnapshot
  readonly fleet?: FleetSnapshot
  readonly l1Queue?: readonly L1InlineDrawerItem[]
  readonly activeToast?: TransientToastItem | null
  readonly inlineErrors?: Readonly<Partial<Record<InlineErrorScope, string>>>
  readonly shellExecutions?: readonly ShellExecutionItem[]
  readonly attachedImages?: readonly AttachedImageMention[]
  readonly attachedFiles?: readonly AttachedFileMention[]
  readonly selectedDiff?: WorkspaceFileDiffView | null
  readonly imagePreview?: {
    readonly items: readonly ImagePreviewEntry[]
    readonly index: number
  } | null
  readonly promptHistory?: readonly string[]
  readonly scrollTargetTurn?: {
    readonly turn: number
    readonly nonce: number
  } | null
  readonly terminalCapabilities?: Partial<TerminalAdaptationState>
  readonly modelCatalogFailures?: readonly ModelCatalogFailureView[]
  readonly currentModelRoutable?: boolean
  readonly modelBadge?: ModelBadgeView | null
  readonly permissionPresetOptions?: readonly PermissionPresetCatalogOption[]
  readonly isHeadlessDisplay?: boolean
  readonly modelPickerQuery?: string
  readonly presetLocked?: boolean
  readonly inspectingSubagentId?: string | null
}

/** Alias for `TuiStoreState` referenced by `M1` reactive bridge consumers. */
export type TuiReactiveState = TuiStoreState

/** Bidirectional controller bridging `deepseek-harness` Cordis services to `@opentui/solid`. */
export interface CordisTuiBridge {
  readonly state: TuiStoreState
  submitInput(rawText: string, mode?: 'followup' | 'steer'): Promise<void>
  cancelActiveTurn(): void
  selectModel(provider: string, model: string, reasoningEffort?: string | null): Promise<void>
  refreshAvailableModels(): Promise<readonly ModelOptionItem[]>
  refreshSessions(): Promise<readonly SessionSummaryItem[]>
  switchSession(targetSessionId: string): Promise<void>
  createNewSession(): Promise<void>
  queryFileMentions(line: string, cursorCol: number): Promise<readonly FileMentionSuggestion[]>
  resolveApproval(id: string, outcome: ApprovalOutcome): void
  resolveUserQuestion(id: string, answer: AskUserQuestionAnswer): void
  dismissUserQuestion(id: string): void
  refreshPluginConfigs(): Promise<void>
  savePluginConfigField(entryId: string, path: readonly string[], rawValue: unknown): Promise<void>
  setActiveDialog(dialog: ActiveDialogKind, subview?: string, itemId?: string): void
  openModalWithRoute?(target: ModalRouteTarget): void
  setLeaderPending(pending: boolean): void
  setTheme(themeName: ThemeName, mode?: ThemeModeName): void
  toggleReasoning(): void
  toggleSidebar(): void
  toggleThemeMode(): void
  dispose(): Promise<void>
  setLocale?(locale: UiLocale): void
  setCollaborationMode?(mode: CollaborationMode): Promise<void>
  togglePlanMode?(): Promise<void>
  cycleReasoningEffort?(): Promise<void>
  setReasoningEffort?(effort: string | null): Promise<void>
  setPermissionPreset?(preset: string): Promise<void>
  runShellCommand?(command: string): Promise<void>
  startAccountSignIn?(customOriginOrPort?: string): Promise<void>
  setCustomCallbackOrigin?(originOrPort: string): void
  copyToClipboard?(text: string, label?: string): Promise<boolean>
  cancelAccountSignIn?(): Promise<void>
  signOutAccount?(): Promise<void>
  submitSshOAuthCallback?(rawCallbackInput: string): Promise<void>
  saveApiKey?(ref: string, rawKey: string): Promise<void>
  deleteApiKey?(ref: string): Promise<void>
  startAuthorizationFlow?(key: string, methodId?: string): Promise<void>
  cancelAuthorizationFlow?(key: string): Promise<void>
  submitAuthorizationPrompt?(value: string): void
  openChatHistoryExport?(): Promise<void>
  refreshFleet?(): Promise<void>
  restartMcpServer?(name: string): Promise<void>
  setPluginBundleEnabled?(name: string, enabled: boolean): Promise<void>
  installPluginBundle?(spec: string): Promise<void>
  removePluginBundle?(name: string): Promise<void>
  killBackgroundJob?(jobId: string): Promise<void>
  loadWorkspaceFileDiff?(file: WorkspaceChangedFileRow): Promise<WorkspaceFileDiffView | null>
  admitImageMentions?(rawText: string): Promise<readonly AttachedImageMention[]>
  pushToast?(message: string, durationMs?: number): void
  dismissToast?(id?: string): void
  setAgentPreset?(presetName: string): Promise<void>
  importDeepseekChatArchive?(archivePath: string): Promise<void>
  interruptShellCommand?(): Promise<void> | void
  toggleShellOutputCollapsed?(id: string): void
  pauseResumeGoal?(action: 'pause' | 'resume'): Promise<void>
  manageScheduleTask?(action: 'pause' | 'resume' | 'delete', id: string): Promise<void>
  submitMessageFeedback?(rating: 'up' | 'down', note?: string): Promise<void>
  setInlineError?(scope: InlineErrorScope, message: string): void
  clearInlineError?(scope: InlineErrorScope): void
  openImagePreview?(items: readonly ImagePreviewEntry[], initialIndex?: number): void
  removeStagedAttachment?(targetPath: string): void
  renameSession?(sessionId: string, title: string): Promise<void>
  forkSession?(sessionId?: string, atSeq?: number): Promise<string | null>
  archiveSession?(sessionId: string, archived: boolean): Promise<void>
  pinSession?(sessionId: string, pinned: boolean): Promise<void>
  searchSessions?(query: string): Promise<readonly SessionSummaryItem[]>
  steerSubagent?(childSessionId: string, text: string): Promise<void>
  interruptSubagent?(childSessionId: string): Promise<void>
  setAgentTeamEnabled?(enabled: boolean): Promise<void>
  searchPluginMarket?(query: string): Promise<readonly PluginMarketRow[]>
  triggerActionCard?(cardId: string, verb: string): Promise<void>
  openPathInApp?(targetPath: string): Promise<boolean>
  copyLastAssistantMessage?(): Promise<boolean>
  jumpToTurn?(turn: number): void
  updateTerminalCapabilities?(caps: Partial<TerminalAdaptationState>): void
  registerQuitHandler?(handler: () => void): void
  requestQuit?(): void
  clearTranscriptView?(): void
  authorizeMcpServer?(name: string, action: 'start' | 'cancel' | 'signout'): Promise<void>
  runConnectorAccountOperation?(key: string, operation?: string): Promise<void>
  cancelConnectorAccountOperation?(key: string, operationId?: string): Promise<void>
  installMarketPlugin?(rowOrSpec: PluginMarketRow | string): Promise<void>
  setPluginMarketIndexes?(urls: readonly string[]): Promise<void>
  cancelWorkflowRun?(runId: string): Promise<void>
  inspectSubagent?(sessionId: string | null): Promise<void>
  cancelQueuedPrompt?(dshMessageId: string): boolean
  promoteQueuedPromptToSteer?(dshMessageId: string): boolean
}
