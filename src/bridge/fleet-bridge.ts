/**
 * Layer 2 (`bridge`): Runtime Fleet inspector, action dispatcher, model/session/file
 * discovery helpers, session lifecycle (search/rename/fork/archive/pin),
 * subagent/team/market/action-card controls, deep-link modal routing, stage-2 slash
 * argument completion, localized status enums, and Context Meter (`0` fake `$` cost).
 */

import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Entry, Loader } from '@deepseek-ai/cordis-plugin-loader'
import { installModelSelection, type Agent, type AgentHandle, type AgentOptions, type ModelSelection } from '@deepseek-ai/dsh-agent'
import type { AgentDefaultModelConfig } from '@deepseek-ai/dsh-agent-default-model'
import type { AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import type { TeamService } from '@deepseek-ai/dsh-agent-team'
import type { ModelController } from '@deepseek-ai/dsh-api-settings-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import type { CommandDescriptor } from '@deepseek-ai/dsh-commands'
import { resolveCommand } from '@deepseek-ai/dsh-commands/builtin'
import type { ConfigEditor } from '@deepseek-ai/dsh-config-editor'
import type DeepseekChatImportService from '@deepseek-ai/dsh-deepseek-chat-import'
import { activeAtToken, formatFileMention, type FileReferenceCandidate, type FileReferenceService } from '@deepseek-ai/dsh-file-reference'
import type { GoalService } from '@deepseek-ai/dsh-goal'
import { JobId, type JobRegistry } from '@deepseek-ai/dsh-jobs'
import type { LlmRuntime, MessageId, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type McpServerManager from '@deepseek-ai/dsh-mcp-manager'
import type { McpManagedServerStatus, McpManagedServerView } from '@deepseek-ai/dsh-mcp-manager'
import type { MessageFeedbackRating, MessageFeedbackService } from '@deepseek-ai/dsh-message-feedback'
import { PROTECTED_PLUGINS } from '@deepseek-ai/dsh-official-bundles'
import type { PermissionPresetService } from '@deepseek-ai/dsh-permission-presets'
import type { PlanModeController } from '@deepseek-ai/dsh-plan-mode'
import type PluginManager from '@deepseek-ai/dsh-plugin-manager'
import type { BundleInfo } from '@deepseek-ai/dsh-plugin-manager'
import type PluginMarket from '@deepseek-ai/dsh-plugin-market'
import { formatScheduleLocalTime, ScheduleId, type ScheduleService } from '@deepseek-ai/dsh-schedule'
import { SessionId, SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { SettingsForms, SettingsPathOp } from '@deepseek-ai/dsh-settings'
import type SkillRegistry from '@deepseek-ai/dsh-skill'
import type { SubagentPromptRequestId, SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import type { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import type { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import type { WorkspaceChanges } from '@deepseek-ai/dsh-workspace-changes'
import type {
  ActionCardRow, ActiveDialogKind, ActiveModalName, BackgroundJobRow, CollaborationMode, ContextMeterView,
  FileMentionSuggestion, FleetSnapshot, GoalSummaryView, McpServerRow, ModalRouteTarget, ModelBadgeView,
  ModelCatalogFailureView, ModelOption, ModelProviderGroup, ModelSearchableEntry,
  PermissionPresetCatalogOption, PluginBundleRow, PluginMarketIndexView, PluginMarketRow, PresentedDeliverableItem,
  PromptDeliveryMode, ScheduleTaskRow, SessionSummaryItem, SkillCatalogRow, SlashArgCompletionItem,
  SlashCommandDescriptor, SubagentMemberRow, TeamTaskRow, ThemeName, TodoRowView, TuiStoreState,
  TurnOutlineRow, UiLocale, WorkflowRunRow, WorkspaceChangedFileRow, WorkspaceFileDiffView,
} from '../types.ts'
import { errorMessageText, extractContentBlocksText, isPlainRecord, safeCtxGet, safeTry, setNestedConfigValue, thawForStore, tryParseRawArgs } from './adaptive-schema.ts'

/** Outcome returned by mutating Fleet actions so callers map failures to persistent `InlineError`. */
export type FleetActionOutcome<T = void> =
  | { readonly ok: true; readonly value: T; readonly toast?: string }
  | { readonly ok: false; readonly error: string }

type ForkableSessionData = Parameters<Context['agents']['createFromData']>[0]

export interface ForkedSessionOutcome {
  readonly sessionId: string
  readonly handle?: AgentHandle
}

export interface SubagentSettlementRecord {
  readonly stopReason?: string
  readonly model?: string
  readonly elapsedMs?: number
}

export type MarketSearchOutcome =
  | {
    readonly ok: true
    readonly value: readonly PluginMarketRow[]
    readonly indexes: readonly PluginMarketIndexView[]
    readonly marketError: string | null
  }
  | {
    readonly ok: false
    readonly error: string
    readonly indexes: readonly PluginMarketIndexView[]
  }

export interface CollectedModelCatalogResult {
  readonly models: ModelOption[]
  readonly failures: ModelCatalogFailureView[]
  readonly currentModelRoutable: boolean
  readonly modelBadge: ModelBadgeView | null
}

/** @deprecated T-09 removed hardcoded provider filtering; reasoning efforts come strictly from `ctx.llm.resolveModel()`. Retained empty for cross-branch compile compatibility with parallel `T-11`. */
export const OFF_HIDDEN_PROVIDERS: ReadonlySet<string> = new Set<string>()

export interface ThemeRegistryEntry {
  readonly id: ThemeName | 'deepseek'
  readonly zhDesc: string
  readonly enDesc: string
}

/** Unified theme registry including `'deepseek'`. */
export const THEME_REGISTRY: ReadonlyArray<ThemeRegistryEntry> = [
  { id: 'opencode', zhDesc: 'DeepSeek 默认配色', enDesc: 'DeepSeek default palette' },
  { id: 'deepseek', zhDesc: 'DeepSeek 官方主题配色', enDesc: 'DeepSeek official palette' },
  { id: 'tokyonight', zhDesc: 'Tokyo Night 蓝紫夜景配色', enDesc: 'Tokyo Night indigo dark/light palette' },
  { id: 'catppuccin', zhDesc: 'Catppuccin 柔和暖调配色', enDesc: 'Catppuccin pastel dark/light palette' },
  { id: 'dracula', zhDesc: 'Dracula 高对比暗紫配色', enDesc: 'Dracula high-contrast purple palette' },
  { id: 'gruvbox', zhDesc: 'Gruvbox 暖棕复古配色', enDesc: 'Gruvbox warm retro palette' },
  { id: 'nord', zhDesc: 'Nord 极地冷蓝配色', enDesc: 'Nord arctic blue palette' },
]

const MAX_FALLBACK_FILE_SUGGESTIONS = 30
const IGNORED_FALLBACK_DIRS = new Set(['.git', 'node_modules'])
const DELIVERABLE_IMAGE_RE = /\.(?:png|jpe?g|webp|gif)$/i

const KNOWN_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  'deepseek-account': 'DeepSeek 官方账号', 'deepseek-official': 'DeepSeek 官方 API', deepseek: 'DeepSeek',
  openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini', google: 'Google Gemini', openrouter: 'OpenRouter',
  xai: 'xAI', groq: 'Groq', together: 'Together AI', fireworks: 'Fireworks AI', ollama: 'Ollama',
  bedrock: 'Amazon Bedrock', azure: 'Azure OpenAI', vertex: 'Google Vertex AI',
}

const ZH_BUILTIN_COMMAND_ALIASES: Readonly<Record<string, string>> = {
  '权限': 'permission',
  '计划': 'plan',
  '目标': 'goal',
  '压缩': 'compact',
  '反馈': 'feedback',
  '导出': 'export',
}

const THEME_COMPLETION_ITEMS: ReadonlyArray<{ readonly id: ThemeName; readonly zhDesc: string; readonly enDesc: string }> =
  THEME_REGISTRY.filter(
    (entry): entry is { readonly id: ThemeName; readonly zhDesc: string; readonly enDesc: string } => entry.id !== 'deepseek',
  )

const ZH_CN_STATUS_ENUM_MAP: Readonly<Record<string, string>> = {
  connected: '已连接', connecting: '连接中', reconnecting: '重连中', disconnected: '已断开',
  disabled: '已禁用', authorizing: '授权中', checking: '检测中', unavailable: '不可用',
  'waiting-authorization': '等待授权', 'waiting-credentials': '等待凭证', closed: '已关闭',
  idle: '空闲', running: '运行中', 'streaming-args': '生成参数中', in_progress: '进行中', 'in-progress': '进行中',
  pending: '待处理', completed: '已完成', complete: '已完成', done: '已完成', succeeded: '已成功',
  active: '活动中', paused: '已暂停', blocked: '已受阻', ended: '已结束', cancelled: '已取消', canceled: '已取消',
  failed: '失败', error: '错误', killed: '已终止', stopping: '停止中', deleted: '已删除',
  armed: '已启用', disarmed: '未启用', allow: '允许', always: '始终允许', 'allow-always': '始终允许',
  'allow-once': '仅允许一次', ask: '询问', deny: '拒绝', never: '免审批',
  high: '高', medium: '中', low: '低', minimal: '极低', xhigh: '极高', max: '最高', none: '无', off: '关闭',
  seq: '序号', atseq: '事件序号', 'read-only': '只读', readonly: '只读',
  'workspace-write': '工作区写入', 'danger-full-access': '完全访问', auto: '自动', custom: '自定义', default: '默认',
  followup: '跟进', steer: '引导', plan: '计划模式', context: '上下文',
  'signed-out': '未登录', 'credential-stored': '已登录', initializing: '初始化中',
  'waiting-browser': '等待浏览器授权', exchanging: '交换凭证中', committing: '保存凭证中',
  expired: '已过期', opening: '正在打开', opened: '已打开',
  'no-response': '无响应', network: '网络错误', protocol: '协议错误', storage: '存储错误',
  installation: '已安装', profile: '当前配置', missing: '缺失',
  projected: '预估', measured: '实测', usage: '用量',
  live: '活动', archived: '已归档', pinned: '已置顶', subagent: '子代理',
  accept: '接受', dismiss: '忽略', enable: '启用', create: '创建',
  continuable: '可持续', 'one-shot': '单次', external: '外部', unknown: '未知',
  removing: '正在卸载旧版', installing: '正在安装新版', restoring: '正在自动回滚',
  applied: '已热更新生效', 'restart-required': '需重启宿主进程生效', overridden: '被高优先级配置覆盖',
  'no-hmr': '当前运行模式未启用热更新', 'package-moved': '包安装路径已变更',
  'host-module': '涉及宿主进程已导入模块', 'unmanaged-plugin': '涉及非 Loader 托管插件',
  'module-comparison': '无法比对已加载模块与磁盘文件',
}

/** Localize machine status, phase, permission, effort, and sequence enums into `zh-CN` when active. */
export function localizeStatusEnum(value: string, locale: string = 'zh-CN'): string {
  if (typeof value !== 'string' || value.length === 0) return value
  const isZh = locale.trim().length === 0 || locale.toLowerCase().startsWith('zh')
  if (!isZh) return value
  const trimmed = value.trim()
  if (trimmed.length === 0) return value
  const direct = ZH_CN_STATUS_ENUM_MAP[trimmed.toLowerCase()]
  if (direct !== undefined) return direct
  const seqMatch = /^seq(?:\s+|([:#=])\s*)(\d+)$/i.exec(trimmed)
  if (seqMatch !== null) {
    const sep = seqMatch[1]
    const digits = seqMatch[2] ?? ''
    return sep !== undefined ? `序号${sep}${digits}` : `序号 ${digits}`
  }
  return value
}

/** Normalize a slash command token (including Chinese built-in aliases) to its canonical registered name. */
export function normalizeSlashCommandName(
  rawToken: string,
  ctx?: Context,
  agent?: Agent,
): string {
  const clean = rawToken.trim().replace(/^\//u, '').toLowerCase()
  if (clean.length === 0) return clean
  if (ctx !== undefined && agent !== undefined && typeof ctx.commands?.list === 'function') {
    const descriptors = safeTry(() => [...ctx.commands.list(agent)], [])
    if (descriptors.length > 0) {
      const resolved = safeTry(() => resolveCommand(clean, descriptors), undefined)
      if (resolved !== undefined) return resolved.name.toLowerCase()
    }
  }
  return ZH_BUILTIN_COMMAND_ALIASES[clean] ?? clean
}

const VALID_MODAL_SURFACES: ReadonlySet<ActiveDialogKind> = new Set<ActiveDialogKind>([
  'none', 'approval', 'question', 'settings', 'palette', 'sessions', 'models',
  'themes', 'account', 'mcp', 'plugins', 'skills', 'tasks', 'changes', 'status',
  'image-preview', 'help',
])

/** Canonical deep-link modal routing table for slash commands (fixing all 7 multi-view subview links). */
export const SLASH_COMMAND_MODAL_ROUTES: Readonly<Record<string, ModalRouteTarget>> = {
  schedule: { surface: 'tasks', subview: 'schedules' },
  schedules: { surface: 'tasks', subview: 'schedules' },
  team: { surface: 'tasks', subview: 'team' },
  apikey: { surface: 'account', subview: 'apikey' },
  market: { surface: 'plugins', subview: 'market' },
  timeline: { surface: 'sessions', subview: 'timeline' },
  import: { surface: 'sessions', subview: 'import' },
  preset: { surface: 'models', subview: 'presets' },
  presets: { surface: 'models', subview: 'presets' },
  login: { surface: 'account', subview: 'login' },
  account: { surface: 'account', subview: 'status' },
  model: { surface: 'models', subview: 'picker' },
  models: { surface: 'models', subview: 'picker' },
  theme: { surface: 'themes' },
  themes: { surface: 'themes' },
  mcp: { surface: 'mcp' },
  plugins: { surface: 'plugins', subview: 'installed' },
  settings: { surface: 'plugins', subview: 'settings' },
  skills: { surface: 'skills' },
  tasks: { surface: 'tasks', subview: 'tasks' },
  jobs: { surface: 'tasks', subview: 'jobs' },
  ptc: { surface: 'tasks', subview: 'ptc' },
  changes: { surface: 'changes' },
  images: { surface: 'image-preview' },
  sessions: { surface: 'sessions', subview: 'list' },
  outline: { surface: 'sessions', subview: 'outline' },
  context: { surface: 'status', subview: 'context' },
  stats: { surface: 'status', subview: 'stats' },
  status: { surface: 'status', subview: 'overview' },
  help: { surface: 'help' },
}

const HYBRID_ACTION_WITH_ARGS_COMMANDS = new Set(['model', 'theme', 'preset', 'import', 'team'])

/** Resolve a slash command name or full `/command [args]` line to its `ModalRouteTarget` deep-link. */
export function resolveSlashModalRoute(
  rawCommandOrLine: string,
  options?: { readonly onlyWhenModalInvocation?: boolean },
): ModalRouteTarget | undefined {
  const trimmed = rawCommandOrLine.trim()
  if (trimmed.length === 0) return undefined
  const withoutSlash = trimmed.startsWith('/') ? trimmed.slice(1).trim() : trimmed
  if (withoutSlash.length === 0) return undefined
  const spaceIdx = withoutSlash.search(/\s/u)
  const rawName = (spaceIdx >= 0 ? withoutSlash.slice(0, spaceIdx) : withoutSlash).toLowerCase()
  const cmdName = normalizeSlashCommandName(rawName)
  const argTail = spaceIdx >= 0 ? withoutSlash.slice(spaceIdx + 1).trim() : ''
  const baseRoute = SLASH_COMMAND_MODAL_ROUTES[cmdName]
  if (baseRoute === undefined) return undefined

  if (options?.onlyWhenModalInvocation === true && argTail.length > 0) {
    if (HYBRID_ACTION_WITH_ARGS_COMMANDS.has(cmdName)) return undefined
    if (cmdName === 'apikey' && /\s/u.test(argTail)) return undefined
  }

  if (argTail.length > 0 && (cmdName === 'apikey' || cmdName === 'market' || cmdName === 'schedule' || cmdName === 'plugins')) {
    const firstToken = cmdName === 'apikey' ? argTail.split(/\s+/u)[0] : argTail
    if (firstToken !== undefined && firstToken.length > 0) {
      return { ...baseRoute, itemId: firstToken }
    }
  }
  return { ...baseRoute }
}

/** Parse a `ModalRouteTarget` object, `"surface:subview[:itemId]"` shorthand, or `"/command"` string. */
export function parseModalRouteTarget(target: string | ModalRouteTarget): ModalRouteTarget | undefined {
  if (typeof target !== 'string') {
    if (!VALID_MODAL_SURFACES.has(target.surface)) return undefined
    return {
      surface: target.surface,
      ...(typeof target.subview === 'string' && target.subview.trim().length > 0 ? { subview: target.subview.trim() } : {}),
      ...(typeof target.itemId === 'string' && target.itemId.trim().length > 0 ? { itemId: target.itemId.trim() } : {}),
    }
  }
  const trimmed = target.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.includes(':') && !trimmed.startsWith('/')) {
    const [rawSurface = '', rawSubview = '', ...restItem] = trimmed.split(':')
    const surface = rawSurface.trim() as ActiveModalName
    if (!VALID_MODAL_SURFACES.has(surface)) return undefined
    const subview = rawSubview.trim()
    const itemId = restItem.join(':').trim()
    return {
      surface,
      ...(subview.length > 0 ? { subview } : {}),
      ...(itemId.length > 0 ? { itemId } : {}),
    }
  }
  const fromSlash = resolveSlashModalRoute(trimmed)
  if (fromSlash !== undefined) return fromSlash
  if (VALID_MODAL_SURFACES.has(trimmed as ActiveDialogKind)) {
    return { surface: trimmed as ActiveModalName }
  }
  return undefined
}

function providerOrderRank(providerId: string): number {
  if (providerId === 'deepseek-account') return 0
  if (providerId === 'deepseek-official') return 1
  return 2
}

/**
 * Put `deepseek-account` (rank `0`) and `deepseek-official` (rank `1`) first,
 * preserving relative catalog order for every other provider (rank `2`).
 */
export function orderModelProviders<T extends { readonly id?: string; readonly providerId?: string }>(
  groups: readonly T[],
): T[] {
  return [...groups].sort((left, right) => {
    const leftId = left.id ?? left.providerId ?? ''
    const rightId = right.id ?? right.providerId ?? ''
    return providerOrderRank(leftId) - providerOrderRank(rightId)
  })
}

function extractRawProviderLabel(prov: unknown): string | undefined {
  if (!isPlainRecord(prov)) return undefined
  if (typeof prov.label === 'string' && prov.label.trim().length > 0) return prov.label.trim()
  if (typeof prov.name === 'string' && prov.name.trim().length > 0) return prov.name.trim()
  return undefined
}

function resolveProviderLabel(providerId: string, rawName?: string, locale: UiLocale = 'zh-CN'): string {
  if (providerId === 'deepseek-account') {
    return locale === 'en-US' ? 'DeepSeek Account' : 'DeepSeek 账号'
  }
  const cleanRaw = typeof rawName === 'string' ? rawName.trim() : ''
  if (providerId === 'deepseek-official') {
    return cleanRaw.length > 0 && cleanRaw !== providerId
      ? cleanRaw
      : 'DeepSeek API'
  }
  if (cleanRaw.length > 0 && cleanRaw !== providerId) {
    return cleanRaw
  }
  return KNOWN_PROVIDER_LABELS[providerId] ?? (cleanRaw || providerId)
}

function extractModelVariants(modelId: string, rawEntry?: unknown): string[] {
  const variants: string[] = []
  const pushUnique = (val: string): void => {
    const clean = val.trim()
    if (clean.length > 0 && !variants.some(v => v.toLowerCase() === clean.toLowerCase())) {
      variants.push(clean)
    }
  }
  const colonIdx = modelId.indexOf(':')
  if (colonIdx >= 0 && colonIdx + 1 < modelId.length) {
    for (const part of modelId.slice(colonIdx + 1).split(':')) pushUnique(part)
  }
  if (isPlainRecord(rawEntry)) {
    if (Array.isArray(rawEntry.variants)) {
      for (const item of rawEntry.variants) {
        if (typeof item === 'string') pushUnique(item)
        else if (isPlainRecord(item) && typeof item.id === 'string') pushUnique(item.id)
        else if (isPlainRecord(item) && typeof item.name === 'string') pushUnique(item.name)
      }
    } else if (isPlainRecord(rawEntry.variants)) {
      for (const key of Object.keys(rawEntry.variants)) pushUnique(key)
    }
  }
  return variants
}

function buildModelDisplayName(modelId: string, rawName?: string): string {
  const cleanModelId = modelId.trim()
  const cleanRawName = typeof rawName === 'string' ? rawName.trim() : ''
  if (cleanRawName.length === 0 || cleanRawName === cleanModelId) return cleanModelId
  const colonIdx = cleanModelId.indexOf(':')
  if (colonIdx >= 0 && colonIdx + 1 < cleanModelId.length) {
    const colonTail = cleanModelId.slice(colonIdx)
    const variantTokens = colonTail.slice(1).split(':').filter(Boolean)
    const lowerName = cleanRawName.toLowerCase()
    const missingVariant = variantTokens.some(tok => !lowerName.includes(tok.toLowerCase()))
    if (missingVariant) return `${cleanRawName} (${colonTail})`
  }
  return cleanRawName
}

function splitWordSegments(text: string): string[] {
  return text.split(/[\s/\-_:.()[\]]+/u).filter(Boolean)
}

function scoreSingleTokenOnEntry(
  token: string,
  fields: {
    readonly id: string
    readonly providerId: string
    readonly providerLabel: string
    readonly modelId: string
    readonly displayName: string
    readonly variants: readonly string[]
    readonly efforts: readonly string[]
    readonly modelSegments: readonly string[]
    readonly displaySegments: readonly string[]
    readonly providerSegments: readonly string[]
  },
): number {
  const bareToken = token.startsWith(':') && token.length > 1 ? token.slice(1) : token
  let best = 0

  if (token.startsWith(':') && (fields.modelId.includes(token) || fields.displayName.includes(token))) {
    best = Math.max(best, 55)
  }
  for (const variant of fields.variants) {
    if (variant === bareToken) best = Math.max(best, 52)
    else if (variant.startsWith(bareToken)) best = Math.max(best, 40)
    else if (variant.includes(bareToken)) best = Math.max(best, 24)
  }
  if (fields.modelId === token || fields.displayName === token) best = Math.max(best, 60)
  if (fields.providerId === token || fields.providerLabel === token) best = Math.max(best, 48)

  if (fields.modelSegments.some(seg => seg === bareToken) || fields.displaySegments.some(seg => seg === bareToken)) {
    best = Math.max(best, 46)
  }
  if (fields.providerSegments.some(seg => seg === bareToken)) {
    best = Math.max(best, 42)
  }
  if (
    fields.modelId.startsWith(token)
    || fields.displayName.startsWith(token)
    || fields.modelSegments.some(seg => seg.startsWith(bareToken))
    || fields.displaySegments.some(seg => seg.startsWith(bareToken))
  ) {
    best = Math.max(best, 35)
  }
  if (
    fields.providerId.startsWith(bareToken)
    || fields.providerLabel.startsWith(bareToken)
    || fields.providerSegments.some(seg => seg.startsWith(bareToken))
  ) {
    best = Math.max(best, 32)
  }
  if (fields.displayName.includes(token) || fields.modelId.includes(token) || fields.id.includes(token)) {
    best = Math.max(best, 22)
  }
  if (fields.providerId.includes(bareToken) || fields.providerLabel.includes(bareToken)) {
    best = Math.max(best, 18)
  }
  for (const effort of fields.efforts) {
    if (effort === bareToken) best = Math.max(best, 25)
    else if (effort.startsWith(bareToken)) best = Math.max(best, 18)
  }
  return best
}

/**
 * Score a multi-token model search query across `providerId`, `providerLabel`, `modelId`,
 * `displayName`, `variants`, and `effortLevels` regardless of token order (`0` = no match).
 */
export function scoreTokenizedModelMatch(entry: ModelSearchableEntry, query: string): number {
  const normalizedQuery = query.trim().toLowerCase()
  if (normalizedQuery.length === 0) return 1

  const providerId = (entry.providerId ?? entry.provider ?? '').toLowerCase()
  const providerLabel = (entry.providerLabel ?? KNOWN_PROVIDER_LABELS[providerId] ?? '').toLowerCase()
  const modelId = (entry.modelId ?? entry.model ?? '').toLowerCase()
  const displayName = (entry.displayName ?? entry.label ?? modelId).toLowerCase()
  const id = (entry.id ?? (providerId.length > 0 && modelId.length > 0 ? `${providerId}/${modelId}` : modelId)).toLowerCase()
  const rawVariants = entry.variants !== undefined && entry.variants.length > 0
    ? entry.variants
    : extractModelVariants(modelId)
  const variants = rawVariants.map(v => v.toLowerCase())
  const efforts = (entry.effortLevels ?? entry.reasoningEfforts ?? []).map(e => e.toLowerCase())

  const fields = {
    id,
    providerId,
    providerLabel,
    modelId,
    displayName,
    variants,
    efforts,
    modelSegments: splitWordSegments(modelId),
    displaySegments: splitWordSegments(displayName),
    providerSegments: [...splitWordSegments(providerId), ...splitWordSegments(providerLabel)],
  }

  const rawTokens = normalizedQuery.split(/\s+/u).filter(Boolean)
  let totalScore = 10
  for (const token of rawTokens) {
    const directScore = scoreSingleTokenOnEntry(token, fields)
    if (directScore > 0) {
      totalScore += directScore
      continue
    }
    if (token.includes('/')) {
      const subParts = token.split('/').filter(Boolean)
      if (subParts.length > 1) {
        let subSum = 0
        let allMatched = true
        for (const sub of subParts) {
          const subScore = scoreSingleTokenOnEntry(sub, fields)
          if (subScore <= 0) { allMatched = false; break }
          subSum += subScore
        }
        if (allMatched) {
          totalScore += Math.round(subSum / subParts.length)
          continue
        }
      }
    }
    return 0
  }

  if (id === normalizedQuery || modelId === normalizedQuery || displayName === normalizedQuery) {
    totalScore += 200
  } else if (modelId.startsWith(normalizedQuery) || displayName.startsWith(normalizedQuery) || id.startsWith(normalizedQuery)) {
    totalScore += 80
  } else if (id.includes(normalizedQuery) || `${providerId} ${displayName}`.includes(normalizedQuery)) {
    totalScore += 35
  }
  return totalScore
}

/** Filter and rank model entries by `scoreTokenizedModelMatch` (`query === ''` preserves input order). */
export function filterAndRankModels<T extends ModelSearchableEntry>(entries: readonly T[], query: string): T[] {
  const clean = query.trim()
  if (clean.length === 0) return [...entries]
  const scored: Array<{ readonly entry: T; readonly score: number; readonly index: number }> = []
  for (const [index, entry] of entries.entries()) {
    const score = scoreTokenizedModelMatch(entry, clean)
    if (score > 0) scored.push({ entry, score, index })
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index))
  return scored.map(item => item.entry)
}

function canonicalEntryId(entry: ModelSearchableEntry): string {
  if (typeof entry.id === 'string' && entry.id.length > 0) return entry.id
  const prov = entry.providerId ?? entry.provider ?? ''
  const mod = entry.modelId ?? entry.model ?? ''
  return prov.length > 0 && mod.length > 0 ? `${prov}/${mod}` : mod
}

/** Group structured model entries by `providerId`, ordering providers via `orderModelProviders` after any `'recent'` bucket. */
export function groupModelsByProvider<T extends ModelSearchableEntry = ModelOption>(
  entries: readonly T[],
  recentIds?: readonly string[],
  locale: UiLocale = 'zh-CN',
): ModelProviderGroup<T>[] {
  const recentGroups: ModelProviderGroup<T>[] = []

  if (Array.isArray(recentIds) && recentIds.length > 0) {
    const recentItems: T[] = []
    const seenRecent = new Set<string>()
    for (const rawRecentId of recentIds) {
      const target = rawRecentId.trim()
      if (target.length === 0) continue
      const lowerTarget = target.toLowerCase()
      const matched = entries.find((item) => {
        const fullId = canonicalEntryId(item).toLowerCase()
        const modId = (item.modelId ?? item.model ?? '').toLowerCase()
        return fullId === lowerTarget || modId === lowerTarget
      })
      if (matched !== undefined) {
        const key = canonicalEntryId(matched)
        if (!seenRecent.has(key)) {
          seenRecent.add(key)
          recentItems.push(matched)
        }
      }
    }
    if (recentItems.length > 0) {
      recentGroups.push({
        providerId: 'recent',
        providerLabel: locale === 'en-US' ? 'Recent' : '最近使用',
        models: recentItems,
        items: recentItems,
        isRecent: true,
        routable: true,
      })
    }
  }

  const buckets = new Map<string, { rawLabel?: string; list: T[] }>()
  for (const entry of entries) {
    const providerId = (entry.providerId ?? entry.provider ?? 'default').trim() || 'default'
    let bucket = buckets.get(providerId)
    if (bucket === undefined) {
      bucket = {
        ...(entry.providerLabel !== undefined && entry.providerLabel.trim().length > 0
          ? { rawLabel: entry.providerLabel.trim() }
          : {}),
        list: [],
      }
      buckets.set(providerId, bucket)
    } else if (
      bucket.rawLabel === undefined
      && entry.providerLabel !== undefined
      && entry.providerLabel.trim().length > 0
    ) {
      bucket.rawLabel = entry.providerLabel.trim()
    }
    bucket.list.push(entry)
  }

  const providerGroups: ModelProviderGroup<T>[] = []
  for (const [providerId, bucket] of buckets) {
    const routable = bucket.list.every(
      it => !('routable' in it) || (it as { readonly routable?: boolean }).routable !== false,
    ) || bucket.list.some(it => (it as { readonly routable?: boolean }).routable === true)
    providerGroups.push({
      providerId,
      providerLabel: resolveProviderLabel(providerId, bucket.rawLabel, locale),
      models: bucket.list,
      items: bucket.list,
      routable,
    })
  }
  return [...recentGroups, ...orderModelProviders(providerGroups)]
}

const CORE_PROTECTED_REASONS: Readonly<Record<string, string>> = {
  '@local/dsh-opencode-tui': '当前正在运行的 TUI 终端界面核心插件，禁止禁用或卸载。',
  'dsh-opencode-tui': '当前正在运行的 TUI 终端界面核心插件，禁止禁用或卸载。',
  '@deepseek-ai/dsh-base': 'DeepSeek Harness 基础运行时核心组件，禁止禁用或卸载。',
  'dsh-base': 'DeepSeek Harness 基础运行时核心组件，禁止禁用或卸载。',
  '@deepseek-ai/dsh-agent-loop': 'Agent 循环核心驱动插件，禁止禁用或卸载。',
  'dsh-agent-loop': 'Agent 循环核心驱动插件，禁止禁用或卸载。',
}

function filterCompletionItems(
  items: ReadonlyArray<SlashArgCompletionItem>,
  prefix: string,
): Array<{ value: string; label: string; description?: string }> {
  const needle = prefix.trim().toLowerCase()
  const filtered = needle.length === 0
    ? items
    : items.filter(
      it => it.value.toLowerCase().includes(needle)
        || it.label.toLowerCase().includes(needle)
        || (it.description?.toLowerCase().includes(needle) ?? false),
    )
  return filtered.map(it => ({
    value: it.value,
    label: it.label,
    ...(it.description !== undefined ? { description: it.description } : {}),
  }))
}

export function collectQuickSyncModels(state?: Partial<TuiStoreState>): ModelSearchableEntry[] {
  return state?.availableModels !== undefined && state.availableModels.length > 0
    ? [...state.availableModels]
    : []
}

const PERMISSION_PRESET_DESCRIPTIONS: Readonly<Record<string, { readonly zh: string; readonly en: string }>> = {
  'workspace-write': {
    zh: '工作区读写沙箱，越界或高风险操作需审批',
    en: 'Write inside workspace; wider actions ask for approval',
  },
  'danger-full-access': {
    zh: '完全读写与命令访问权限，免除审批弹窗',
    en: 'Full filesystem and shell access without approval prompts',
  },
  'read-only': {
    zh: '只读沙箱模式，禁止修改工作区文件',
    en: 'Read-only sandbox policy',
  },
  auto: {
    zh: '自动安全评审模式，仅在策略拦截时询问',
    en: 'Automated review policy; prompts only on blocked actions',
  },
}

/** Build `PermissionPresetCatalogOption[]` from `ctx.get('permissionPresets')?.catalog()?.options`, falling back to `PERMISSION_PRESET_DESCRIPTIONS`. */
export function collectPermissionPresetOptions(
  ctx?: Context,
  locale: UiLocale = 'zh-CN',
): PermissionPresetCatalogOption[] {
  const isZh = locale !== 'en-US'
  const presetsSvc = ctx !== undefined
    ? safeCtxGet<PermissionPresetService & { readonly catalog?: () => { readonly options?: readonly unknown[] } }>(ctx, 'permissionPresets')
    : undefined

  if (presetsSvc !== undefined && typeof presetsSvc.catalog === 'function') {
    const cat = safeTry(() => presetsSvc.catalog!(), undefined)
    if (cat !== undefined && Array.isArray(cat.options) && cat.options.length > 0) {
      const mapped: PermissionPresetCatalogOption[] = []
      for (const rawOpt of cat.options) {
        if (!isPlainRecord(rawOpt)) continue
        const key = typeof rawOpt.value === 'string' && rawOpt.value.trim().length > 0
          ? rawOpt.value.trim()
          : (typeof rawOpt.name === 'string' && rawOpt.name.trim().length > 0 ? rawOpt.name.trim() : '')
        if (key.length === 0) continue
        const rawLabel = typeof rawOpt.label === 'string' && rawOpt.label.trim().length > 0
          ? rawOpt.label.trim()
          : (typeof rawOpt.name === 'string' && rawOpt.name.trim().length > 0 ? rawOpt.name.trim() : key)
        const fallbackDesc = PERMISSION_PRESET_DESCRIPTIONS[key]
        const description = typeof rawOpt.description === 'string' && rawOpt.description.trim().length > 0
          ? rawOpt.description.trim()
          : (fallbackDesc !== undefined ? (isZh ? fallbackDesc.zh : fallbackDesc.en) : undefined)
        mapped.push({
          name: key,
          label: rawLabel,
          ...(description !== undefined ? { description } : {}),
        })
      }
      if (mapped.length > 0) return mapped
    }
  }

  const fallbackNames = presetsSvc !== undefined && Array.isArray(presetsSvc.names) && presetsSvc.names.length > 0
    ? [...presetsSvc.names]
    : ['workspace-write', 'danger-full-access']

  return fallbackNames.map((name) => {
    const meta = PERMISSION_PRESET_DESCRIPTIONS[name]
    const localizedLabel = localizeStatusEnum(name, locale)
    return {
      name,
      label: isZh && localizedLabel !== name ? `${name} (${localizedLabel})` : name,
      ...(meta !== undefined ? { description: isZh ? meta.zh : meta.en } : {}),
    }
  })
}

/** Produce stage-2 argument completion candidates for a slash command (`completeArgs(prefix, state)`). */
export function completeSlashCommandArgs(
  commandName: string,
  prefix: string,
  state?: Partial<TuiStoreState>,
  ctx?: Context,
  agent?: Agent,
  locale: UiLocale = 'zh-CN',
): Array<{ value: string; label: string; description?: string }> {
  const cleanCmd = normalizeSlashCommandName(commandName, ctx, agent)
  const effectiveLocale: UiLocale = state?.locale ?? locale
  const isZh = effectiveLocale !== 'en-US'

  switch (cleanCmd) {
    case 'goal': {
      const activeGoal = state?.fleet?.activeGoal ?? (ctx !== undefined ? collectActiveGoal(ctx, agent, state?.projections ?? {}) : null)
      const phaseSuffix = activeGoal !== null
        ? (isZh ? `（当前：${localizeStatusEnum(activeGoal.phase, effectiveLocale)}）` : ` (current: ${activeGoal.phase})`)
        : ''
      const items: SlashArgCompletionItem[] = [
        {
          value: 'pause',
          label: 'pause',
          description: isZh ? `暂停当前会话目标自动推进${phaseSuffix}` : `Pause active session goal${phaseSuffix}`,
        },
        {
          value: 'resume',
          label: 'resume',
          description: isZh ? `恢复已暂停的会话目标${phaseSuffix}` : `Resume paused session goal${phaseSuffix}`,
        },
        {
          value: 'edit ',
          label: isZh ? 'edit <新目标>' : 'edit <objective>',
          description: isZh ? '修改当前活动目标的描述文本' : 'Edit the current goal objective',
        },
        {
          value: 'clear',
          label: 'clear',
          description: isZh ? '清除当前会话目标' : 'Clear the current session goal',
        },
      ]
      return filterCompletionItems(items, prefix)
    }
    case 'permission': {
      const presetsSvc = ctx !== undefined ? safeCtxGet<PermissionPresetService>(ctx, 'permissionPresets') : undefined
      const catalogOpts = state?.permissionPresetOptions !== undefined && state.permissionPresetOptions.length > 0
        ? [...state.permissionPresetOptions]
        : collectPermissionPresetOptions(ctx, effectiveLocale)
      const activePerm = state?.permissionPreset
        ?? (agent !== undefined && presetsSvc !== undefined && typeof presetsSvc.current === 'function'
          ? safeTry(() => presetsSvc.current(agent.session), undefined)
          : undefined)
      if (
        typeof activePerm === 'string'
        && activePerm.length > 0
        && activePerm !== 'custom'
        && !catalogOpts.some(opt => opt.name === activePerm)
      ) {
        const meta = PERMISSION_PRESET_DESCRIPTIONS[activePerm]
        catalogOpts.unshift({
          name: activePerm,
          label: isZh ? `${activePerm} (${localizeStatusEnum(activePerm, effectiveLocale)})` : activePerm,
          ...(meta !== undefined ? { description: isZh ? meta.zh : meta.en } : {}),
        })
      }
      const items: SlashArgCompletionItem[] = catalogOpts.map((opt) => {
        const currentTag = activePerm === opt.name ? (isZh ? ' · 当前使用' : ' · current') : ''
        const baseDesc = opt.description ?? localizeStatusEnum(opt.name, effectiveLocale)
        return {
          value: opt.name,
          label: opt.label,
          description: `${baseDesc}${currentTag}`,
        }
      })
      return filterCompletionItems(items, prefix)
    }
    case 'model': {
      const candidates = collectQuickSyncModels(state)
      const ranked = filterAndRankModels(candidates, prefix)
      return ranked.slice(0, 25).map((entry) => {
        const providerId = entry.providerId ?? entry.provider ?? ''
        const modelId = entry.modelId ?? entry.model ?? ''
        const id = entry.id ?? (providerId.length > 0 ? `${providerId}/${modelId}` : modelId)
        const displayName = entry.displayName ?? entry.label ?? modelId
        const providerLabel = entry.providerLabel ?? resolveProviderLabel(providerId, undefined, effectiveLocale)
        const currentTag = entry.isCurrent === true ? (isZh ? ' · 当前模型' : ' · current') : ''
        return {
          value: id,
          label: displayName,
          description: `${providerLabel} · ${modelId}${currentTag}`,
        }
      })
    }
    case 'theme':
    case 'themes': {
      const cleanPrefix = prefix.trim().toLowerCase()
      const matchedThemeForMode = THEME_COMPLETION_ITEMS.find(
        t => cleanPrefix === t.id || cleanPrefix.startsWith(`${t.id} `),
      )
      const items: SlashArgCompletionItem[] = []
      if (matchedThemeForMode !== undefined && cleanPrefix.includes(' ')) {
        for (const mode of ['dark', 'light'] as const) {
          items.push({
            value: `${matchedThemeForMode.id} ${mode}`,
            label: `${matchedThemeForMode.id} ${mode}`,
            description: isZh
              ? `${matchedThemeForMode.zhDesc}（${mode === 'dark' ? '深色' : '浅色'}模式）`
              : `${matchedThemeForMode.enDesc} (${mode} mode)`,
          })
        }
        return filterCompletionItems(items, prefix)
      }
      for (const themeItem of THEME_COMPLETION_ITEMS) {
        const activeTag = state?.themeName === themeItem.id ? (isZh ? ' · 当前主题' : ' · current') : ''
        items.push({
          value: themeItem.id,
          label: themeItem.id,
          description: `${isZh ? themeItem.zhDesc : themeItem.enDesc}${activeTag}`,
        })
      }
      items.push(
        {
          value: 'dark',
          label: 'dark',
          description: isZh ? '切换为深色界面模式' : 'Switch to dark theme mode',
        },
        {
          value: 'light',
          label: 'light',
          description: isZh ? '切换为浅色界面模式' : 'Switch to light theme mode',
        },
      )
      return filterCompletionItems(items, prefix)
    }
    case 'preset': {
      const names = state?.availablePresets !== undefined && state.availablePresets.length > 0
        ? [...state.availablePresets]
        : ['default']
      if (!names.includes('default')) names.unshift('default')
      const items: SlashArgCompletionItem[] = names.map((id) => {
        const currentTag = state?.activePreset === id ? (isZh ? ' · 当前预设' : ' · current') : ''
        return {
          value: id,
          label: id,
          description: isZh
            ? `${id === 'default' ? '宿主默认会话预设' : `切换至预设 ${id}`}${currentTag}`
            : `${id === 'default' ? 'Default host agent preset' : `Switch to preset ${id}`}${currentTag}`,
        }
      })
      return filterCompletionItems(items, prefix)
    }
    case 'effort': {
      const activeMod = (state?.availableModels ?? []).find(
        m => m.isCurrent || (Boolean(state?.provider) && m.provider === state?.provider && m.model === state?.model),
      )
      const modelEfforts = activeMod?.reasoningEfforts ?? activeMod?.effortLevels ?? []
      const levels = state?.supportedEfforts !== undefined && state.supportedEfforts.length > 0
        ? state.supportedEfforts
        : modelEfforts
      const items: SlashArgCompletionItem[] = levels.map((lvl) => {
        const localized = localizeStatusEnum(lvl, effectiveLocale)
        const currentTag = state?.reasoningEffort === lvl ? (isZh ? ' · 当前强度' : ' · current') : ''
        return {
          value: lvl,
          label: isZh ? `${lvl} (${localized})` : lvl,
          description: isZh ? `推理强度：${localized}${currentTag}` : `Reasoning effort: ${lvl}${currentTag}`,
        }
      })
      return filterCompletionItems(items, prefix)
    }
    case 'plan': {
      const items: SlashArgCompletionItem[] = [
        { value: 'off', label: 'off', description: isZh ? '退出计划模式并恢复执行' : 'Leave plan mode' },
      ]
      return filterCompletionItems(items, prefix)
    }
    case 'team': {
      const items: SlashArgCompletionItem[] = [
        { value: 'on', label: 'on', description: isZh ? '启用多代理协作任务看板' : 'Enable shared team task board' },
        { value: 'off', label: 'off', description: isZh ? '关闭多代理协作任务看板' : 'Disable shared team task board' },
      ]
      return filterCompletionItems(items, prefix)
    }
    case 'feedback': {
      const items: SlashArgCompletionItem[] = [
        { value: 'up', label: 'up', description: isZh ? '对最新一条助手回复提交好评' : 'Submit positive feedback on last reply' },
        { value: 'down', label: 'down', description: isZh ? '对最新一条助手回复提交问题反馈' : 'Submit negative feedback on last reply' },
      ]
      return filterCompletionItems(items, prefix)
    }
    case 'export': {
      const items: SlashArgCompletionItem[] = [
        { value: 'session.md', label: 'session.md', description: isZh ? '导出脱敏 Markdown 会话文本记录' : 'Export redacted Markdown transcript' },
        { value: 'session.zip', label: 'session.zip', description: isZh ? '导出完整会话事件 ZIP 归档' : 'Export full session log ZIP archive' },
      ]
      return filterCompletionItems(items, prefix)
    }
    case 'apikey': {
      const seen = new Set<string>()
      const items: SlashArgCompletionItem[] = []
      for (const row of state?.account?.apiKeys ?? []) {
        seen.add(row.ref)
        items.push({
          value: row.ref,
          label: row.ref,
          description: isZh
            ? `${row.label ?? row.ref}（${row.configured ? '已配置' : '未配置'}）`
            : `${row.label ?? row.ref} (${row.configured ? 'configured' : 'not configured'})`,
        })
      }
      const llmSvc = ctx !== undefined ? safeCtxGet<{ listConfigurableProviders?: () => unknown }>(ctx, 'llm') : undefined
      const cfgProviders = llmSvc !== undefined && typeof llmSvc.listConfigurableProviders === 'function'
        ? safeTry(() => llmSvc.listConfigurableProviders!(), undefined)
        : undefined
      if (Array.isArray(cfgProviders)) {
        for (const p of cfgProviders) {
          if (!isPlainRecord(p)) continue
          const ref = typeof p.credentialRef === 'string'
            ? p.credentialRef.trim()
            : (typeof p.apiKeyEnv === 'string' ? p.apiKeyEnv.trim() : '')
          if (ref.length > 0 && !seen.has(ref)) {
            seen.add(ref)
            const label = typeof p.displayName === 'string' && p.displayName.trim().length > 0
              ? p.displayName.trim()
              : (typeof p.id === 'string' ? p.id : ref)
            items.push({ value: ref, label: ref, description: label })
          }
        }
      }
      const settingsSvc = ctx !== undefined ? safeCtxGet<{ describe?: (opts?: unknown) => unknown }>(ctx, 'settings') : undefined
      const descriptors = settingsSvc !== undefined && typeof settingsSvc.describe === 'function'
        ? safeTry(() => settingsSvc.describe!({ redactSecrets: true }), undefined)
        : undefined
      if (Array.isArray(descriptors)) {
        for (const d of descriptors) {
          if (!isPlainRecord(d) || !Array.isArray(d.secrets)) continue
          const ns = typeof d.namespace === 'string' ? d.namespace : ''
          for (const sec of d.secrets) {
            if (!isPlainRecord(sec)) continue
            const ref = typeof sec.ref === 'string'
              ? sec.ref.trim()
              : (typeof sec.name === 'string' ? sec.name.trim() : '')
            if (ref.length > 0 && !seen.has(ref)) {
              seen.add(ref)
              items.push({ value: ref, label: ref, description: ns || ref })
            }
          }
        }
      }
      return filterCompletionItems(items, prefix)
    }
    case 'fork': {
      const outline = state?.fleet?.turnOutline ?? []
      const items: SlashArgCompletionItem[] = outline.map(row => ({
        value: String(row.seq),
        label: isZh ? `${String(row.seq)}（第 ${String(row.turn)} 轮 · ${localizeStatusEnum('seq', effectiveLocale)} ${String(row.seq)}）` : `${String(row.seq)} (turn ${String(row.turn)})`,
        description: row.prompt.replace(/\s+/gu, ' ').trim().slice(0, 48),
      }))
      return filterCompletionItems(items, prefix)
    }
    default:
      return []
  }
}

interface SlashCommandMetaSpec {
  readonly zhDescription: string
  readonly enDescription: string
  readonly zhArgHint?: string
  readonly enArgHint?: string
  readonly hasCompleter?: boolean
}

const SLASH_COMMAND_META_SPECS: Readonly<Record<string, SlashCommandMetaSpec>> = {
  goal: {
    zhDescription: '设定、暂停、恢复或清除当前多轮会话目标',
    enDescription: 'Set, pause, resume, or clear the multi-round session goal',
    zhArgHint: '[目标描述 | pause | resume | edit <新目标> | clear]',
    enArgHint: '[<objective> | pause | resume | edit <objective> | clear]',
    hasCompleter: true,
  },
  login: {
    zhDescription: '登录或管理 DeepSeek 官方账号与远程授权回调',
    enDescription: 'Sign in or manage DeepSeek account and SSH callback',
  },
  account: {
    zhDescription: '打开账号状态、余额与第三方授权中心',
    enDescription: 'Open account status, balance, and OAuth center',
  },
  apikey: {
    zhDescription: '配置或清除多提供商 API Key 凭证',
    enDescription: 'Configure or remove multi-provider API key credentials',
    zhArgHint: '[凭证名称]',
    enArgHint: '[CREDENTIAL_REF]',
    hasCompleter: true,
  },
  model: {
    zhDescription: '切换当前会话模型或按关键词跨提供商搜索模型',
    enDescription: 'Switch active session model or search across providers',
    zhArgHint: '[提供商/模型 或 搜索词]',
    enArgHint: '[provider/model or query]',
    hasCompleter: true,
  },
  theme: {
    zhDescription: '切换界面主题配色或深浅色模式',
    enDescription: 'Switch UI color theme or dark/light mode',
    zhArgHint: '[主题名称 | dark | light]',
    enArgHint: '[theme | dark | light]',
    hasCompleter: true,
  },
  effort: {
    zhDescription: '循环或指定当前模型的推理强度',
    enDescription: 'Cycle or select reasoning effort level for the active model',
    zhArgHint: '[强度等级]',
    enArgHint: '[effort]',
    hasCompleter: true,
  },
  plan: {
    zhDescription: '进入或退出只读计划模式',
    enDescription: 'Enter or leave read-only plan mode',
    zhArgHint: '[off | 计划说明]',
    enArgHint: '[off | message]',
    hasCompleter: true,
  },
  permission: {
    zhDescription: '切换沙箱与审批权限预设',
    enDescription: 'Switch sandbox and approval permission preset',
    zhArgHint: '<权限预设>',
    enArgHint: '<preset>',
    hasCompleter: true,
  },
  preset: {
    zhDescription: '打开预设面板或切换当前会话预设配置',
    enDescription: 'Open agent presets view or switch active session preset',
    zhArgHint: '[预设名称]',
    enArgHint: '[preset-id]',
    hasCompleter: true,
  },
  mcp: {
    zhDescription: '查看或重启 MCP 服务连接',
    enDescription: 'Inspect or restart MCP server connections',
  },
  plugins: {
    zhDescription: '管理已安装插件包与动态配置表单',
    enDescription: 'Manage installed plugin bundles and configuration forms',
  },
  market: {
    zhDescription: '打开插件市场并搜索安装扩展包',
    enDescription: 'Browse and search the plugin market',
    zhArgHint: '[搜索关键词]',
    enArgHint: '[query]',
  },
  skills: {
    zhDescription: '查看已发现的可用技能目录',
    enDescription: 'Browse discovered workspace and user skills',
  },
  jobs: {
    zhDescription: '查看或终止后台任务与子代理',
    enDescription: 'Inspect or terminate background jobs and subagents',
  },
  team: {
    zhDescription: '打开多代理协作任务看板或切换启用状态',
    enDescription: 'Open shared team task board or toggle team mode',
    zhArgHint: '[on | off]',
    enArgHint: '[on | off]',
    hasCompleter: true,
  },
  schedule: {
    zhDescription: '打开定时任务面板并管理提醒计划',
    enDescription: 'Open scheduled tasks and reminders view',
  },
  changes: {
    zhDescription: '查看当前会话变更文件与差异对比',
    enDescription: 'Inspect changed workspace files and unified diffs',
  },
  images: {
    zhDescription: '预览当前会话图像附件与交付物图片',
    enDescription: 'Preview session image attachments and deliverables',
  },
  sessions: {
    zhDescription: '浏览、切换或新建历史会话',
    enDescription: 'Browse, switch, or create sessions',
  },
  timeline: {
    zhDescription: '打开会话时间线与轮次大纲并跳转或分叉节点',
    enDescription: 'Open session turn timeline to jump or fork turns',
  },
  fork: {
    zhDescription: '从最新完成轮次或指定事件序号分叉新会话',
    enDescription: 'Fork a new session from latest turn or specific event seq',
    zhArgHint: '[事件序号]',
    enArgHint: '[seq]',
    hasCompleter: true,
  },
  rename: {
    zhDescription: '重命名当前会话标题',
    enDescription: 'Rename the active session title',
    zhArgHint: '<新标题>',
    enArgHint: '<title>',
  },
  copy: {
    zhDescription: '复制最新一条助手回复全文到剪贴板',
    enDescription: 'Copy latest assistant reply to clipboard',
  },
  import: {
    zhDescription: '打开历史导入视图或导入聊天导出归档文件',
    enDescription: 'Open session archive import view or import ZIP archive',
    zhArgHint: '[归档路径.zip]',
    enArgHint: '[archive.zip]',
  },
  export: {
    zhDescription: '导出当前会话记录（.md 脱敏文本或 .zip 完整日志归档）',
    enDescription: 'Export current session (.md transcript or .zip archive)',
    zhArgHint: '[session.md | session.zip]',
    enArgHint: '[session.md | session.zip]',
    hasCompleter: true,
  },
  feedback: {
    zhDescription: '对最新助手回复提交好评或问题反馈',
    enDescription: 'Submit thumbs-up or thumbs-down feedback on latest reply',
    zhArgHint: '<up | down> [备注]',
    enArgHint: '<up | down> [note]',
    hasCompleter: true,
  },
  compact: {
    zhDescription: '压缩早期对话历史以释放上下文窗口空间',
    enDescription: 'Compact older conversation history to free context window',
  },
  context: {
    zhDescription: '查看剩余上下文窗口、令牌构成与缓存命中率',
    enDescription: 'Inspect remaining context window and token breakdown',
  },
  stats: {
    zhDescription: '查看全会话轮次、首字延迟、解码速率与耗时统计',
    enDescription: 'Inspect session turns, TTFT, decode speed, and latency stats',
  },
  status: {
    zhDescription: '查看上下文令牌、账号与运行状态概览',
    enDescription: 'Inspect context usage, account, and runtime status overview',
  },
  new: {
    zhDescription: '创建并切换到全新空白会话',
    enDescription: 'Create and switch to a fresh session',
  },
  clear: {
    zhDescription: '清空当前终端对话视图（保留当前会话）',
    enDescription: 'Clear the current transcript view',
  },
  exit: {
    zhDescription: '安全退出 DSH TUI 终端界面',
    enDescription: 'Exit the DSH TUI terminal',
  },
  quit: {
    zhDescription: '安全退出 DSH TUI 终端界面',
    enDescription: 'Quit the DSH TUI terminal',
  },
  settings: {
    zhDescription: '打开插件与界面动态配置表单',
    enDescription: 'Open plugin and TUI configuration settings',
  },
  models: {
    zhDescription: '打开跨提供商模型与推理强度选择器',
    enDescription: 'Open provider model and reasoning effort picker',
  },
  tasks: {
    zhDescription: '打开子代理、协作看板、定时与工作流任务中心',
    enDescription: 'Open subagents, team board, schedules, and workflows',
  },
  outline: {
    zhDescription: '打开会话轮次大纲以快速跳转或分叉',
    enDescription: 'Open turn outline to jump or fork turns',
  },
  ptc: {
    zhDescription: '打开 PTC 编排工作流运行状态与日志视图',
    enDescription: 'Open PTC workflow runs and logs view',
  },
  help: {
    zhDescription: '查看快捷键与命令帮助',
    enDescription: 'View keyboard shortcuts and slash command reference',
  },
}

const BUILTIN_TUI_COMMAND_ORDER: readonly string[] = [
  'new', 'clear', 'login', 'account', 'apikey', 'model', 'models', 'theme', 'effort',
  'plan', 'permission', 'preset', 'goal', 'mcp', 'plugins', 'market', 'settings',
  'skills', 'tasks', 'jobs', 'ptc', 'team', 'schedule', 'changes', 'images',
  'sessions', 'timeline', 'outline', 'fork', 'rename', 'copy', 'import', 'export',
  'compact', 'feedback', 'context', 'stats', 'status', 'help', 'exit', 'quit',
]

function decorateCommandDescriptor(
  base: CommandDescriptor,
  ctx: Context,
  agent: Agent,
  locale: UiLocale,
): SlashCommandDescriptor {
  const cleanName = base.name.trim().toLowerCase()
  const spec = SLASH_COMMAND_META_SPECS[cleanName]
  const route = SLASH_COMMAND_MODAL_ROUTES[cleanName]
  const isZh = locale !== 'en-US'
  const description = spec !== undefined
    ? (isZh ? spec.zhDescription : spec.enDescription)
    : base.description
  const argHint = spec !== undefined
    ? (isZh ? spec.zhArgHint : spec.enArgHint)
    : base.input?.hint
  const completeArgs = spec?.hasCompleter === true
    ? (prefix: string, state?: Partial<TuiStoreState>) =>
      completeSlashCommandArgs(cleanName, prefix, state, ctx, agent, state?.locale ?? locale)
    : undefined

  return {
    ...base,
    description,
    ...(argHint !== undefined ? { argHint } : {}),
    ...(route !== undefined ? { modalRoute: { ...route } } : {}),
    ...(completeArgs !== undefined ? { completeArgs } : {}),
  }
}

/** Merge live host `/` commands with built-in TUI slash commands, user-invocable skills, modal deep-links, and stage-2 completers. */
export function buildMergedCommands(
  ctx: Context,
  agent: Agent,
  locale: UiLocale = 'zh-CN',
  skills: readonly SkillCatalogRow[] = [],
): SlashCommandDescriptor[] {
  const hostCmds = safeTry(() => [...ctx.commands.list(agent)], [])
  const seenLower = new Set<string>()
  const merged: SlashCommandDescriptor[] = []
  for (const hostCmd of hostCmds) {
    const clean = hostCmd.name.trim().toLowerCase()
    if (clean.length === 0 || seenLower.has(clean)) continue
    seenLower.add(clean)
    merged.push(decorateCommandDescriptor(hostCmd, ctx, agent, locale))
  }
  for (const name of BUILTIN_TUI_COMMAND_ORDER) {
    const clean = name.trim().toLowerCase()
    if (seenLower.has(clean)) continue
    const spec = SLASH_COMMAND_META_SPECS[name]
    if (spec === undefined) continue
    seenLower.add(clean)
    merged.push(
      decorateCommandDescriptor(
        { name, description: locale === 'en-US' ? spec.enDescription : spec.zhDescription },
        ctx,
        agent,
        locale,
      ),
    )
  }
  for (const skill of skills) {
    if (skill.userInvocable === false) continue
    const skillName = skill.name.trim()
    const lowerName = skillName.toLowerCase()
    if (skillName.length === 0 || seenLower.has(lowerName)) continue
    seenLower.add(lowerName)
    merged.push({
      name: skillName,
      description: skill.description?.trim() || (locale === 'en-US' ? 'Invoke skill' : '调用技能'),
      isSkill: true,
      argHint: '[prompt]',
    })
  }
  return thawForStore(merged)
}

/** Return an empty baseline `FleetSnapshot`. */
export function createEmptyFleetSnapshot(): FleetSnapshot {
  return {
    mcpServers: [], pluginBundles: [], skills: [], activeGoal: null, todos: [],
    jobs: [], subagents: [], schedules: [], workspaceChanges: [], turnOutline: [],
    deliverables: [], actionCards: [], workflows: [], teamTasks: [], teamEnabled: false,
    marketPlugins: [], marketIndexes: [], marketError: null,
  }
}

/** Determine whether a plugin bundle or entry is core-protected. */
export function resolveProtectedBundleReason(
  name: string, rowModuleNames: readonly string[] = [], readOnlyReason?: string,
): string | undefined {
  const clean = name.trim()
  if (CORE_PROTECTED_REASONS[clean] !== undefined) return CORE_PROTECTED_REASONS[clean]
  for (const modName of rowModuleNames) {
    if (CORE_PROTECTED_REASONS[modName] !== undefined) return CORE_PROTECTED_REASONS[modName]
    if (PROTECTED_PLUGINS.has(modName)) return '宿主管理链路必需的核心插件组件，禁止禁用或卸载。'
  }
  return PROTECTED_PLUGINS.has(clean) || readOnlyReason !== undefined
    ? '宿主管理链路必需的核心插件组件，禁止禁用或卸载。'
    : undefined
}

function localizeManifestField(raw: unknown, locale: UiLocale): string | undefined {
  if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim()
  if (!isPlainRecord(raw)) return undefined
  const prefKeys = locale === 'en-US'
    ? ['en-US', 'en_US', 'en', 'zh-CN', 'zh_CN', 'zh']
    : [locale, 'zh-CN', 'zh_CN', 'zh', 'en-US', 'en_US', 'en']
  for (const key of prefKeys) {
    const candidate = raw[key]
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim()
  }
  return Object.values(raw).find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.trim()
}

/** Normalize raw `files` array from a `deliverables/presented` session event into `PresentedDeliverableItem[]`. */
export function parsePresentedDeliverableFiles(
  rawFiles: unknown, turn: number, callId: string, cwd: string,
): PresentedDeliverableItem[] {
  if (!Array.isArray(rawFiles)) return []
  const out: PresentedDeliverableItem[] = []
  for (const raw of rawFiles) {
    if (!isPlainRecord(raw) || typeof raw.path !== 'string' || raw.path.trim().length === 0) continue
    const rawPath = raw.path.trim()
    const hostPath = path.resolve(cwd, rawPath)
    const rel = path.relative(cwd, hostPath)
    const displayPath = rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel)
      ? rel.split(path.sep).join('/')
      : rawPath
    const description = typeof raw.description === 'string' && raw.description.trim().length > 0
      ? raw.description.trim()
      : undefined
    out.push({
      path: rawPath,
      displayPath,
      ...(description !== undefined ? { description } : {}),
      isImage: DELIVERABLE_IMAGE_RE.test(rawPath),
      hostPath,
      turn,
      callId,
    })
  }
  return out
}

function mapMcpStatusToRowState(
  status: McpManagedServerStatus, hasActiveOAuth: boolean,
): { readonly state: McpServerRow['state']; readonly toolCount?: number; readonly lastError?: string } {
  if (hasActiveOAuth) {
    return { state: 'authorizing', ...('lastError' in status && typeof status.lastError === 'string' ? { lastError: status.lastError } : {}) }
  }
  switch (status.state) {
    case 'connected': return { state: 'connected', toolCount: status.toolCount }
    case 'connecting': return { state: 'connecting' }
    case 'reconnecting': return { state: 'reconnecting', lastError: status.lastError }
    case 'disabled': return { state: 'disabled' }
    case 'waiting-authorization': return { state: 'authorizing', lastError: status.lastError }
    case 'waiting-credentials': return { state: 'disconnected', lastError: status.lastError }
    case 'closed': return { state: 'disconnected', ...(status.result.cleanupError !== undefined ? { lastError: status.result.cleanupError } : {}) }
    case 'failed': {
      const errText = 'lastError' in status ? status.lastError : ('result' in status ? status.result.cleanupError : undefined)
      return { state: 'failed', ...(errText !== undefined ? { lastError: errText } : {}) }
    }
  }
}

function collectMcpServers(ctx: Context): McpServerRow[] {
  const manager = safeCtxGet<McpServerManager>(ctx, 'mcpManager')
  if (manager === undefined || typeof manager.list !== 'function') return []
  const configuredEntries = safeTry(() => manager.config?.servers?.get?.() ?? {}, {})
  const views: readonly McpManagedServerView[] = safeTry(() => manager.list(), [])
  return views.map((view) => {
    const authPhase = view.authorization?.phase
    const hasOAuth = authPhase === 'starting' || authPhase === 'waiting-browser' || authPhase === 'exchanging' || authPhase === 'committing'
    const mapped = mapMcpStatusToRowState(view.status, hasOAuth)
    const entryCfg = isPlainRecord(configuredEntries) ? configuredEntries[view.name] : undefined
    const transport = isPlainRecord(entryCfg) && (entryCfg.transport === 'stdio' || entryCfg.transport === 'streamable-http') ? entryCfg.transport : undefined
    return {
      name: view.name, configured: view.configured, state: mapped.state,
      ...(transport !== undefined ? { transport } : {}),
      ...(mapped.toolCount !== undefined ? { toolCount: mapped.toolCount } : {}),
      ...(mapped.lastError !== undefined ? { lastError: mapped.lastError } : {}),
      ...(view.authorization?.authorizationUrl !== undefined ? { authorizationUrl: view.authorization.authorizationUrl } : {}),
    }
  })
}

async function collectPluginBundles(ctx: Context, locale: UiLocale): Promise<PluginBundleRow[]> {
  const pluginManager = safeCtxGet<PluginManager>(ctx, 'pluginManager')
  const rows: PluginBundleRow[] = []
  const seen = new Set<string>()

  if (pluginManager !== undefined && typeof pluginManager.listBundles === 'function') {
    const bundles: readonly BundleInfo[] = await pluginManager.listBundles().catch(() => [])
    for (const bundle of bundles) {
      seen.add(bundle.name)
      const rowModules = Array.isArray(bundle.rows) ? bundle.rows.map(r => r.moduleName) : []
      const protectedReason = resolveProtectedBundleReason(bundle.name, rowModules, bundle.readOnlyReason)
      const title = localizeManifestField(bundle.meta?.title, locale)
      const description = localizeManifestField(bundle.meta?.description, locale) ?? bundle.description
      const errText = bundle.error?.diagnostic ?? bundle.error?.code
      rows.push({
        name: bundle.name, ...(title !== undefined ? { title } : {}),
        ...(bundle.version !== undefined ? { version: bundle.version } : {}),
        ...(description !== undefined ? { description } : {}),
        official: Boolean(bundle.official), enabled: Boolean(bundle.enabled), installed: Boolean(bundle.installed),
        availability: bundle.availability,
        ...(protectedReason !== undefined ? { protectedReason } : {}),
        ...(errText !== undefined ? { error: errText } : {}),
      })
    }
  }
  if (rows.length === 0) {
    const loader = safeCtxGet<Loader>(ctx, 'loader')
    if (loader !== undefined && typeof loader.entries === 'function') {
      for (const entry of safeTry(() => [...loader.entries()], [])) {
        const pkgName = entry.options.name
        if (typeof pkgName !== 'string' || pkgName.length === 0 || seen.has(pkgName)) continue
        seen.add(pkgName)
        const protectedReason = resolveProtectedBundleReason(pkgName, [entry.id])
        rows.push({
          name: pkgName, title: entry.options.id || pkgName, official: pkgName.startsWith('@deepseek-ai/'),
          enabled: !entry.disabled, installed: true, availability: 'installation',
          ...(protectedReason !== undefined ? { protectedReason } : {}),
        })
      }
    }
  }
  if (!seen.has('@local/dsh-opencode-tui')) {
    rows.unshift({
      name: '@local/dsh-opencode-tui', title: 'dsh tui', official: false, enabled: true, installed: true,
      availability: 'profile', protectedReason: CORE_PROTECTED_REASONS['@local/dsh-opencode-tui'],
    })
  }
  return rows
}

async function collectSkills(ctx: Context, cwd: string): Promise<SkillCatalogRow[]> {
  const skillsSvc = safeCtxGet<SkillRegistry>(ctx, 'skills')
  if (skillsSvc === undefined || typeof skillsSvc.list !== 'function') return []
  return (await skillsSvc.list({ cwd }).catch(() => [])).map((skill) => {
    const raw = skill as unknown as {
      readonly invocation?: { readonly userInvocable?: boolean; readonly modelInvocable?: boolean }
      readonly userInvocable?: boolean
      readonly modelInvocable?: boolean
    }
    const location = skill.path ?? (skill.resourceBase?.kind === 'directory' ? skill.resourceBase.path : undefined)
    const userInvocable = raw.invocation !== undefined
      ? raw.invocation.userInvocable !== false
      : raw.userInvocable !== false
    const modelInvocable = raw.invocation !== undefined
      ? raw.invocation.modelInvocable !== false
      : raw.modelInvocable !== false
    return {
      name: skill.name,
      description: skill.description,
      source: skill.source,
      ...(location !== undefined ? { location } : {}),
      userInvocable,
      modelInvocable,
    }
  })
}

function collectActiveGoal(ctx: Context, agent: Agent | undefined, projections: Readonly<Record<string, unknown>>): GoalSummaryView | null {
  if (agent !== undefined) {
    const goalsSvc = safeCtxGet<GoalService>(ctx, 'goals')
    const liveView = goalsSvc !== undefined && typeof goalsSvc.get === 'function' ? safeTry(() => goalsSvc.get(agent), undefined) : undefined
    if (liveView !== undefined) {
      return {
        id: liveView.id, revision: liveView.revision, objective: liveView.objective, phase: liveView.phase,
        activation: liveView.activation, roundsStarted: liveView.roundsStarted, maxGoalRounds: liveView.maxGoalRounds,
        ...(liveView.blockedReason !== undefined ? { blockedReason: liveView.blockedReason } : {}),
      }
    }
  }
  const rawGoal = projections.goal
  if (!isPlainRecord(rawGoal)) return null
  const inner = isPlainRecord(rawGoal.goal) ? rawGoal.goal : rawGoal
  if (
    typeof inner.id !== 'string' || typeof inner.objective !== 'string'
    || (inner.phase !== 'active' && inner.phase !== 'paused' && inner.phase !== 'blocked' && inner.phase !== 'complete')
  ) return null
  const blocked = isPlainRecord(inner.blockedReason) && typeof inner.blockedReason.code === 'string' && typeof inner.blockedReason.message === 'string'
    ? { code: inner.blockedReason.code, message: inner.blockedReason.message }
    : undefined
  return {
    id: inner.id, revision: typeof inner.revision === 'number' ? inner.revision : 1,
    objective: inner.objective, phase: inner.phase,
    ...(rawGoal.activation === 'armed' || rawGoal.activation === 'disarmed' ? { activation: rawGoal.activation } : {}),
    roundsStarted: typeof rawGoal.roundsStarted === 'number' ? rawGoal.roundsStarted : 0,
    maxGoalRounds: typeof inner.maxGoalRounds === 'number' ? inner.maxGoalRounds : 256,
    ...(blocked !== undefined ? { blockedReason: blocked } : {}),
  }
}

function collectTodos(projections: Readonly<Record<string, unknown>>): TodoRowView[] {
  const rawList = Array.isArray(projections.todos) ? projections.todos : (Array.isArray(projections.todo) ? projections.todo : [])
  const out: TodoRowView[] = []
  for (const [idx, item] of rawList.entries()) {
    if (!isPlainRecord(item) || typeof item.content !== 'string') continue
    const status = item.status === 'pending' || item.status === 'in_progress' || item.status === 'completed' || item.status === 'cancelled'
      ? item.status : 'pending'
    const priority = item.priority === 'high' || item.priority === 'medium' || item.priority === 'low' ? item.priority : undefined
    out.push({
      id: typeof item.id === 'string' && item.id.length > 0 ? item.id : `todo-${String(idx + 1)}`,
      content: item.content, status, ...(priority !== undefined ? { priority } : {}),
    })
  }
  return out
}

function collectJobs(ctx: Context, sessionId: SessionId | undefined): BackgroundJobRow[] {
  const jobsSvc = safeCtxGet<JobRegistry>(ctx, 'jobs')
  if (jobsSvc === undefined || typeof jobsSvc.list !== 'function') return []
  return safeTry(() => jobsSvc.list(sessionId), []).map((job) => {
    const status: BackgroundJobRow['status'] = job.status === 'stopping' ? 'running' : job.status
    let outputPreview: string | undefined
    if (typeof jobsSvc.readAt === 'function' && job.output.total > 0) {
      const from = Math.max(job.output.earliest, job.output.total - 512)
      const joined = safeTry(() => jobsSvc.readAt(job.id, from, sessionId), undefined)?.chunks.map(c => c.text).join('').trim()
      if (joined !== undefined && joined.length > 0) outputPreview = joined
    }
    const detail = job.detail ?? job.progress
    return {
      jobId: job.id, kind: job.kind, label: job.label, status, startedAt: job.startedAt,
      ...(job.finishedAt !== undefined ? { finishedAt: job.finishedAt } : {}),
      ...(job.exitCode !== undefined ? { exitCode: job.exitCode } : {}),
      ...(detail !== undefined ? { detail } : {}),
      ...(outputPreview !== undefined ? { outputPreview } : {}),
    }
  })
}

function mapStopReasonToSubagentStatus(stopReason: string | undefined): SubagentMemberRow['status'] | undefined {
  if (stopReason === undefined || stopReason.length === 0) return undefined
  if (stopReason === 'aborted' || stopReason === 'cancelled' || stopReason === 'canceled' || stopReason === 'interrupted') {
    return 'cancelled'
  }
  if (stopReason === 'error' || stopReason === 'failed') return 'failed'
  if (stopReason === 'completed' || stopReason === 'succeeded' || stopReason === 'done') return 'completed'
  return undefined
}

function normalizeSubagentStatus(
  raw: unknown,
  liveAgent: Agent | undefined,
  stopReason?: string,
  continuable?: boolean,
): SubagentMemberRow['status'] {
  if (liveAgent !== undefined) {
    if (liveAgent.status === 'running') return 'running'
    const fromStop = mapStopReasonToSubagentStatus(stopReason)
    if (fromStop === 'cancelled' || fromStop === 'failed') return fromStop
    if (continuable === false && fromStop === 'completed') return 'completed'
    return 'idle'
  }
  const fromStop = mapStopReasonToSubagentStatus(stopReason)
  if (fromStop !== undefined) return fromStop
  if (raw === 'running' || raw === 'idle' || raw === 'completed' || raw === 'failed' || raw === 'cancelled') return raw
  if (raw === 'succeeded' || raw === 'done') return 'completed'
  if (raw === 'aborted' || raw === 'interrupted') return 'cancelled'
  return 'completed'
}

function readSubagentTimingEnrichment(
  ctx: Context, sid: string, liveChild: Agent | undefined, parentProjections: Readonly<Record<string, unknown>>,
): { readonly elapsedMs?: number; readonly activeTurn?: boolean; readonly mode?: string } {
  const projectionsSvc = safeCtxGet<SessionProjectionRegistry>(ctx, 'sessionProjections')
  const childSess = safeTry(() => ctx.sessions?.get?.(SessionId(sid)), undefined) ?? liveChild?.session
  let childProj: Record<string, unknown> | undefined
  if (childSess !== undefined && projectionsSvc !== undefined && typeof projectionsSvc.getProjections === 'function') {
    childProj = safeTry(() => projectionsSvc.getProjections(childSess).values as Record<string, unknown>, undefined)
  }
  const rawTiming = isPlainRecord(childProj?.subagentTiming)
    ? childProj.subagentTiming
    : (isPlainRecord(parentProjections.subagentTiming) && isPlainRecord((parentProjections.subagentTiming as Record<string, unknown>)[sid])
        ? ((parentProjections.subagentTiming as Record<string, unknown>)[sid] as Record<string, unknown>)
        : undefined)
  const mode = isPlainRecord(childProj?.subagent) && typeof childProj.subagent.mode === 'string'
    ? childProj.subagent.mode
    : undefined
  if (rawTiming === undefined) return mode !== undefined ? { mode } : {}
  const settledMs = typeof rawTiming.settledMs === 'number' && Number.isFinite(rawTiming.settledMs) ? Math.max(0, rawTiming.settledMs) : 0
  const active = isPlainRecord(rawTiming.active) && typeof rawTiming.active.since === 'number' ? rawTiming.active : undefined
  const activeDelta = active !== undefined ? Math.max(0, Date.now() - (active.since as number)) : 0
  return {
    elapsedMs: settledMs + activeDelta,
    activeTurn: active !== undefined,
    ...(mode !== undefined ? { mode } : {}),
  }
}

async function collectSubagents(
  ctx: Context,
  agent: Agent | undefined,
  projections: Readonly<Record<string, unknown>>,
  locale: UiLocale = 'zh-CN',
  subagentSettlements?: ReadonlyMap<string, SubagentSettlementRecord>,
): Promise<SubagentMemberRow[]> {
  if (agent === undefined) return []
  const subagentsSvc = safeCtxGet<SubagentRuntime>(ctx, 'subagents')
  const teamSvc = safeCtxGet<TeamService>(ctx, 'agentTeams')
  const teamEnabled = teamSvc !== undefined && typeof teamSvc.isEnabled === 'function' ? safeTry(() => teamSvc.isEnabled(agent), false) : false
  const rowsById = new Map<string, SubagentMemberRow>()

  if (subagentsSvc !== undefined && typeof subagentsSvc.listDescendants === 'function') {
    for (const entry of await subagentsSvc.listDescendants(agent.session.id).catch(() => [])) {
      const sid = entry.id
      if (typeof sid !== 'string' || sid.length === 0) continue
      const liveChild = safeTry(() => ctx.agents?.get?.(entry.id), undefined)
      const settled = subagentSettlements?.get(sid)
      const modelSel = liveChild?.model?.current?.()
      const resolvedModel = modelSel !== undefined && modelSel.provider.length > 0 && modelSel.model.length > 0
        ? `${modelSel.provider}/${modelSel.model}`
        : settled?.model
      const rawLabel = 'label' in entry && typeof entry.label === 'string' && entry.label.trim().length > 0
        ? entry.label.trim()
        : undefined
      const rawName = ('name' in entry && typeof entry.name === 'string' && entry.name.length > 0 ? entry.name : undefined)
        ?? rawLabel
      const timing = readSubagentTimingEnrichment(ctx, sid, liveChild, projections)
      const entryMode = entry.kind === 'child' ? entry.mode : timing.mode
      const isContinuable = entryMode === 'continuable'
      const rawRole = entry.kind === 'child' ? entry.mode : entry.reason
      let status: SubagentMemberRow['status']
      if (entry.kind === 'diagnostic') {
        status = 'failed'
      } else if (liveChild !== undefined) {
        status = normalizeSubagentStatus(undefined, liveChild, settled?.stopReason, isContinuable)
      } else {
        const fromStop = mapStopReasonToSubagentStatus(settled?.stopReason)
        status = fromStop ?? (entry.activity === 'running' ? 'running' : 'completed')
      }
      const elapsedMs = timing.elapsedMs ?? settled?.elapsedMs
      rowsById.set(sid, {
        sessionId: sid,
        name: entry.path ?? rawName ?? sid.slice(0, 12),
        ...(rawLabel !== undefined ? { label: rawLabel } : {}),
        ...(typeof rawRole === 'string' && rawRole.length > 0 ? { role: localizeStatusEnum(rawRole, locale) } : {}),
        status,
        ...(settled?.stopReason !== undefined ? { stopReason: settled.stopReason } : {}),
        continuable: isContinuable,
        ...(resolvedModel !== undefined ? { model: resolvedModel } : {}),
        parentSessionId: entry.parentId,
        ...(teamEnabled ? { teamName: 'team' } : {}),
        ...(elapsedMs !== undefined ? { elapsedMs } : {}),
        ...(timing.activeTurn !== undefined ? { activeTurn: timing.activeTurn } : (liveChild !== undefined ? { activeTurn: liveChild.status === 'running' } : {})),
        ...(entryMode !== undefined ? { mode: localizeStatusEnum(entryMode, locale) } : {}),
      })
    }
  }
  for (const raw of Array.isArray(projections.subagentCatalog) ? projections.subagentCatalog : []) {
    const rawId = isPlainRecord(raw)
      ? (typeof raw.id === 'string' ? raw.id : (typeof raw.childId === 'string' ? raw.childId : ''))
      : ''
    if (!isPlainRecord(raw) || rawId.length === 0 || rowsById.has(rawId)) continue
    const liveChild = safeTry(() => ctx.agents?.get?.(rawId as SessionId), undefined)
    const settled = subagentSettlements?.get(rawId)
    const modelSel = liveChild?.model?.current?.()
    const resolvedModel = modelSel !== undefined && modelSel.provider.length > 0 && modelSel.model.length > 0
      ? `${modelSel.provider}/${modelSel.model}`
      : settled?.model
    const rawLabel = typeof raw.label === 'string' && raw.label.trim().length > 0 ? raw.label.trim() : undefined
    const displayName = (typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : undefined)
      ?? rawLabel ?? rawId.slice(0, 12)
    const timing = readSubagentTimingEnrichment(ctx, rawId, liveChild, projections)
    const rawMode = typeof raw.mode === 'string' ? raw.mode : timing.mode
    const isContinuable = rawMode === 'continuable'
    const elapsedMs = timing.elapsedMs ?? settled?.elapsedMs
    rowsById.set(rawId, {
      sessionId: rawId,
      name: displayName,
      ...(rawLabel !== undefined ? { label: rawLabel } : {}),
      ...(typeof raw.mode === 'string' ? { role: localizeStatusEnum(raw.mode, locale) } : {}),
      status: normalizeSubagentStatus(raw.status, liveChild, settled?.stopReason, isContinuable),
      ...(settled?.stopReason !== undefined ? { stopReason: settled.stopReason } : {}),
      continuable: isContinuable,
      ...(resolvedModel !== undefined ? { model: resolvedModel } : {}),
      parentSessionId: agent.session.id,
      ...(teamEnabled ? { teamName: 'team' } : {}),
      ...(elapsedMs !== undefined ? { elapsedMs } : {}),
      ...(timing.activeTurn !== undefined ? { activeTurn: timing.activeTurn } : {}),
      ...(rawMode !== undefined ? { mode: localizeStatusEnum(rawMode, locale) } : {}),
    })
  }
  for (const candidate of safeTry(() => ctx.agents?.list?.() ?? [], [])) {
    if (candidate.id === agent.id || rowsById.has(candidate.id)) continue
    const header = candidate.session.header as unknown as Record<string, unknown>
    const parentId = typeof header.parentSessionId === 'string'
      ? header.parentSessionId
      : (typeof header.parentSession === 'string' ? header.parentSession : undefined)
    if (parentId !== agent.session.id && candidate.session.header.origin !== 'subagent') continue
    const settled = subagentSettlements?.get(candidate.id)
    const modelSel = candidate.model?.current?.()
    const resolvedModel = modelSel !== undefined && modelSel.provider.length > 0 && modelSel.model.length > 0
      ? `${modelSel.provider}/${modelSel.model}`
      : settled?.model
    const timing = readSubagentTimingEnrichment(ctx, candidate.id, candidate, projections)
    const isContinuable = timing.mode === 'continuable'
    const elapsedMs = timing.elapsedMs ?? settled?.elapsedMs
    rowsById.set(candidate.id, {
      sessionId: candidate.id,
      name: candidate.id.slice(0, 12),
      status: normalizeSubagentStatus(undefined, candidate, settled?.stopReason, isContinuable),
      ...(settled?.stopReason !== undefined ? { stopReason: settled.stopReason } : {}),
      continuable: isContinuable,
      ...(resolvedModel !== undefined ? { model: resolvedModel } : {}),
      parentSessionId: parentId ?? agent.session.id,
      ...(teamEnabled ? { teamName: 'team' } : {}),
      ...(elapsedMs !== undefined ? { elapsedMs } : {}),
      activeTurn: candidate.status === 'running',
      ...(timing.mode !== undefined ? { mode: localizeStatusEnum(timing.mode, locale) } : {}),
    })
  }
  return [...rowsById.values()]
}

function collectSubagentCapacity(
  ctx: Context, agent: Agent | undefined,
): { readonly running: number; readonly limit: number } | undefined {
  if (agent === undefined) return undefined
  const subagentsSvc = safeCtxGet<SubagentRuntime>(ctx, 'subagents')
  if (subagentsSvc === undefined || typeof subagentsSvc.capacityOf !== 'function') return undefined
  const raw = safeTry(() => subagentsSvc.capacityOf(agent), undefined)
  return isPlainRecord(raw) && typeof raw.running === 'number' && typeof raw.limit === 'number'
    ? { running: raw.running, limit: raw.limit }
    : undefined
}

function collectTeamState(
  ctx: Context, agent: Agent | undefined, projections: Readonly<Record<string, unknown>>,
): { readonly teamEnabled: boolean; readonly teamTasks: TeamTaskRow[] } {
  const teamSvc = safeCtxGet<TeamService>(ctx, 'agentTeams')
  const projTeam = isPlainRecord(projections.agentTeam)
    ? projections.agentTeam
    : (isPlainRecord(projections.team) ? projections.team : undefined)
  const svcEnabled = agent !== undefined && teamSvc !== undefined && typeof teamSvc.isEnabled === 'function'
    ? safeTry(() => teamSvc.isEnabled(agent), undefined)
    : undefined
  const teamEnabled = svcEnabled ?? (typeof projTeam?.enabled === 'boolean' ? projTeam.enabled : false)

  const svcTasks = agent !== undefined && teamSvc !== undefined && typeof teamSvc.listTasks === 'function'
    ? safeTry(() => teamSvc.listTasks(agent), undefined)
    : undefined
  const rawTasks: readonly unknown[] = Array.isArray(svcTasks)
    ? svcTasks
    : (Array.isArray(projTeam?.tasks) ? projTeam.tasks : [])
  const teamTasks: TeamTaskRow[] = []
  for (const item of rawTasks) {
    if (!isPlainRecord(item) || typeof item.id !== 'string' || typeof item.subject !== 'string') continue
    const status: TeamTaskRow['status'] = (
      item.status === 'pending' || item.status === 'in_progress' || item.status === 'completed' || item.status === 'deleted'
    ) ? item.status : 'pending'
    teamTasks.push({
      id: item.id,
      revision: typeof item.revision === 'number' ? item.revision : 1,
      subject: item.subject,
      description: typeof item.description === 'string' ? item.description : '',
      status,
      ...(typeof item.ownerId === 'string' && item.ownerId.length > 0 ? { ownerId: item.ownerId } : {}),
      ...(typeof item.ownerName === 'string' && item.ownerName.length > 0 ? { ownerName: item.ownerName } : {}),
      blockedBy: Array.isArray(item.blockedBy) ? item.blockedBy.map(String) : [],
      writeScopes: Array.isArray(item.writeScopes) ? item.writeScopes.map(String) : [],
      ...(Array.isArray(item.writeScopeWarnings) ? { writeScopeWarnings: item.writeScopeWarnings.map(String) } : {}),
      ready: typeof item.ready === 'boolean' ? item.ready : status === 'pending',
    })
  }
  return { teamEnabled, teamTasks }
}

async function collectDeliverables(session: Session | undefined, cwd: string): Promise<PresentedDeliverableItem[]> {
  if (session === undefined) return []
  const events = await session.readEvents().catch(() => [])
  const out: PresentedDeliverableItem[] = []
  for (const ev of events) {
    const dyn = ev as unknown as { readonly type: string; readonly seq: number; readonly data?: unknown }
    if (dyn.type === 'deliverables/presented' && isPlainRecord(dyn.data)) {
      const turn = typeof dyn.data.turn === 'number' ? dyn.data.turn : 0
      const callId = typeof dyn.data.callId === 'string' ? dyn.data.callId : `call-${String(dyn.seq)}`
      out.push(...parsePresentedDeliverableFiles(dyn.data.files, turn, callId, cwd))
    }
  }
  return out
}

interface ActionCardsServiceLike {
  view?: (session: Session) => unknown
  act?: (agent: Agent, cardId: string, verb: string, payload?: Record<string, unknown>) => Promise<unknown>
}

function defaultActionCardVerbs(action: string, details: unknown): readonly string[] {
  if (isPlainRecord(details) && Array.isArray(details.verbs) && details.verbs.every(v => typeof v === 'string')) {
    const list = details.verbs as string[]
    return list.includes('dismiss') ? list : [...list, 'dismiss']
  }
  if (action.includes('plugin')) return ['enable', 'dismiss']
  if (action.includes('create') || action.includes('page')) return ['create', 'dismiss']
  return ['accept', 'dismiss']
}

function collectActionCards(
  ctx: Context, agent: Agent | undefined, projections: Readonly<Record<string, unknown>>,
): ActionCardRow[] {
  const svc = safeCtxGet<ActionCardsServiceLike>(ctx, 'actionCards')
  const rawView = (agent !== undefined && svc !== undefined && typeof svc.view === 'function'
    ? safeTry(() => svc.view!(agent.session), undefined)
    : undefined) ?? projections.actionCards
  if (rawView === undefined) return []
  if (Array.isArray(rawView)) {
    return rawView
      .filter((r): r is Record<string, unknown> => isPlainRecord(r) && typeof r.cardId === 'string' && typeof r.title === 'string')
      .map(r => ({
        cardId: r.cardId as string,
        turn: typeof r.turn === 'number' ? r.turn : 0,
        action: typeof r.action === 'string' ? r.action : 'card',
        title: r.title as string,
        brief: typeof r.brief === 'string' ? r.brief : '',
        ...(typeof r.phase === 'string' ? { phase: r.phase } : {}),
        verbs: Array.isArray(r.verbs) ? r.verbs.map(String) : defaultActionCardVerbs(String(r.action ?? ''), r.details),
      }))
  }
  if (!isPlainRecord(rawView)) return []
  const inner = isPlainRecord(rawView.view) ? rawView.view : rawView
  if (!isPlainRecord(inner.proposals)) return []
  const decisions = isPlainRecord(inner.decisions) ? inner.decisions : {}
  const rows: ActionCardRow[] = []
  for (const prop of Object.values(inner.proposals)) {
    if (!isPlainRecord(prop) || typeof prop.cardId !== 'string' || typeof prop.title !== 'string') continue
    const dec = isPlainRecord(decisions[prop.cardId]) ? (decisions[prop.cardId] as Record<string, unknown>) : undefined
    const phase = typeof dec?.phase === 'string' ? dec.phase : undefined
    const action = typeof prop.action === 'string' ? prop.action : 'card'
    const verbs = Array.isArray(prop.verbs)
      ? prop.verbs.map(String)
      : defaultActionCardVerbs(action, prop.details)
    rows.push({
      cardId: prop.cardId,
      turn: typeof prop.turn === 'number' ? prop.turn : 0,
      action,
      title: prop.title,
      brief: typeof prop.brief === 'string' ? prop.brief : '',
      ...(phase !== undefined ? { phase } : {}),
      verbs,
    })
  }
  rows.sort((a, b) => a.turn - b.turn)
  return rows
}

function mapMarketEntryToRow(indexUrl: string, rawEntry: unknown, locale: UiLocale): PluginMarketRow | undefined {
  if (!isPlainRecord(rawEntry) || typeof rawEntry.name !== 'string' || rawEntry.name.trim().length === 0) return undefined
  const name = rawEntry.name.trim()
  const versions = Array.isArray(rawEntry.versions) ? rawEntry.versions.filter(isPlainRecord) : []
  const defaultVerStr = typeof rawEntry.defaultVersion === 'string' ? rawEntry.defaultVersion : undefined
  const pickedVer = (defaultVerStr !== undefined ? versions.find(v => v.version === defaultVerStr) : undefined) ?? versions[0]
  const version = typeof rawEntry.version === 'string' && rawEntry.version.length > 0
    ? rawEntry.version
    : (defaultVerStr ?? (typeof pickedVer?.version === 'string' ? pickedVer.version : '0.0.0'))
  const title = localizeManifestField(rawEntry.title, locale) ?? name
  const description = localizeManifestField(rawEntry.description, locale) ?? ''
  const installObj = isPlainRecord(pickedVer?.install) ? pickedVer.install : undefined
  const installSpec = typeof rawEntry.installSpec === 'string' && rawEntry.installSpec.length > 0
    ? rawEntry.installSpec
    : (typeof installObj?.spec === 'string' && installObj.spec.length > 0 ? installObj.spec : name)
  const installation = isPlainRecord(rawEntry.installation) ? rawEntry.installation : undefined
  const instStatus = typeof installation?.status === 'string' ? installation.status : undefined
  const installed = typeof rawEntry.installed === 'boolean'
    ? rawEntry.installed
    : (instStatus === 'installed' || instStatus === 'provided' || instStatus === 'update-available' || instStatus === 'different-version')
  const compatObj = isPlainRecord(pickedVer?.compatibility) ? pickedVer.compatibility : undefined
  const compatible = typeof rawEntry.compatible === 'boolean'
    ? rawEntry.compatible
    : (typeof compatObj?.compatible === 'boolean' ? compatObj.compatible : defaultVerStr !== undefined || versions.length === 0)
  const registry = typeof rawEntry.registry === 'string' && rawEntry.registry.trim().length > 0
    ? rawEntry.registry.trim()
    : (typeof installObj?.registry === 'string' && installObj.registry.trim().length > 0 ? installObj.registry.trim() : undefined)
  return {
    indexUrl,
    ...(registry !== undefined ? { registry } : {}),
    name,
    version,
    title,
    description,
    installSpec,
    installed,
    compatible,
  }
}

interface PluginMarketLike extends Partial<PluginMarket> {
  readonly query?: (indexId: string, params: { readonly search?: string }) => Promise<unknown>
}

interface CollectedMarketState {
  readonly plugins: PluginMarketRow[]
  readonly indexes: PluginMarketIndexView[]
  readonly error: string | null
}

async function collectMarketStateSafe(ctx: Context, queryText: string, locale: UiLocale): Promise<CollectedMarketState> {
  const marketSvc = safeCtxGet<PluginMarketLike>(ctx, 'pluginMarket')
  if (marketSvc === undefined || typeof marketSvc.listIndexes !== 'function') {
    return { plugins: [], indexes: [], error: null }
  }
  let rawIndexes: unknown
  try {
    rawIndexes = await marketSvc.listIndexes()
  } catch (error) {
    return { plugins: [], indexes: [], error: errorMessageText(error) }
  }
  if (!Array.isArray(rawIndexes) || rawIndexes.length === 0) {
    return { plugins: [], indexes: [], error: null }
  }
  const cleanQuery = queryText.trim()
  const rows: PluginMarketRow[] = []
  const indexViews: PluginMarketIndexView[] = []
  const errors: string[] = []
  const canQuery = typeof marketSvc.query === 'function' || typeof marketSvc.search === 'function'

  for (const idx of rawIndexes) {
    if (!isPlainRecord(idx)) continue
    const idxId = typeof idx.id === 'string' && idx.id.trim().length > 0 ? idx.id.trim() : undefined
    const idxUrl = typeof idx.url === 'string' && idx.url.trim().length > 0 ? idx.url.trim() : undefined
    const indexLabel = idxUrl ?? idxId ?? ''
    if (indexLabel.length === 0) continue

    let idxError = typeof idx.error === 'string' && idx.error.trim().length > 0 ? idx.error.trim() : undefined
    const updatedAt = typeof idx.updatedAt === 'number' && Number.isFinite(idx.updatedAt) ? idx.updatedAt : undefined

    let res: unknown
    if (canQuery) {
      try {
        if (typeof marketSvc.query === 'function' && (idxId !== undefined || idxUrl !== undefined)) {
          const cleanReq = { ...(cleanQuery.length > 0 ? { search: cleanQuery } : {}) }
          res = await marketSvc.query(idxId ?? idxUrl!, cleanReq)
        } else if (typeof marketSvc.search === 'function' && idxUrl !== undefined) {
          const cleanReq = {
            ...(cleanQuery.length > 0 ? { text: cleanQuery } : {}),
            sort: cleanQuery.length > 0 ? ({ kind: 'relevance' } as const) : ({ kind: 'index' } as const),
            offset: 0,
            limit: 20,
          }
          res = await marketSvc.search(idxUrl, cleanReq)
        }
      } catch (error) {
        const thrownMsg = errorMessageText(error)
        idxError = idxError ?? thrownMsg
      }
    }

    if (idxError !== undefined) {
      errors.push(`${indexLabel}: ${idxError}`)
    }
    indexViews.push({
      url: indexLabel,
      status: idxError !== undefined ? 'error' : (typeof idx.status === 'string' ? idx.status : 'ok'),
      ...(idxError !== undefined ? { error: idxError } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    })

    const rawList = isPlainRecord(res)
      ? (Array.isArray(res.entries) ? res.entries : (Array.isArray(res.items) ? res.items : (Array.isArray(res.plugins) ? res.plugins : [])))
      : (Array.isArray(res) ? res : [])
    for (const entry of rawList) {
      const mapped = mapMarketEntryToRow(indexLabel, entry, locale)
      if (mapped !== undefined) rows.push(mapped)
    }
  }
  return {
    plugins: rows,
    indexes: indexViews,
    error: errors.length > 0 ? errors.join('; ') : null,
  }
}

async function collectSchedules(ctx: Context): Promise<ScheduleTaskRow[]> {
  const scheduleSvc = safeCtxGet<ScheduleService>(ctx, 'schedule')
  if (scheduleSvc === undefined) return []
  const items = typeof scheduleSvc.list === 'function'
    ? (await scheduleSvc.list({ limit: 100 }).catch(() => ({ items: [] }))).items
    : (typeof scheduleSvc.catalog === 'function' ? await scheduleSvc.catalog().catch(() => []) : [])
  return items.map((entry) => {
    const localStr = safeTry(() => formatScheduleLocalTime(entry, entry.scheduledAt), undefined)
    return {
      id: entry.id, title: entry.title, prompt: entry.prompt, kind: entry.kind,
      status: entry.status, scheduledAt: entry.scheduledAt,
      ...(localStr !== undefined ? { scheduledAtLocal: localStr } : {}),
    }
  })
}

export interface ToolSemantics {
  readonly kind?: string
  readonly card?: string
  readonly isInspection: boolean
  readonly mutatesFiles: boolean
}

const FALLBACK_INSPECTION_RE = /^(?:read|fs_read|read_file|view|view_file|file_read)$/i
const FALLBACK_MUTATING_RE = /^(?:write|edit|multi_edit|write_file|edit_file|write_to_file|create_file|delete_file|move_file|notebook_edit|apply_patch|patch|bash|shell|sh|exec_command|run_command|execute_command|document_create|document_edit|document_render|document_convert|document_recalculate|present)$/i

/**
 * Dynamically classify a tool invocation using `ctx.tools.get(toolName, agent)` presenter metadata
 * (`presentCall.kind` and `presentResult.card`), falling back to minimal name inference only when
 * metadata is absent or generic (`other`/`generic`).
 */
export function classifyToolSemantics(
  ctx: Context | undefined,
  agent: Agent | undefined,
  toolName: string,
  args?: unknown,
  result?: unknown,
  callViewKind?: string,
  resultViewCard?: string,
): ToolSemantics {
  let kind: string | undefined = typeof callViewKind === 'string' && callViewKind.length > 0 ? callViewKind : undefined
  let card: string | undefined = typeof resultViewCard === 'string' && resultViewCard.length > 0 ? resultViewCard : undefined

  const toolsSvc = ctx !== undefined ? safeCtxGet<{ get?: (name: string, a?: Agent) => unknown }>(ctx, 'tools') : undefined
  const toolDef = toolsSvc !== undefined && typeof toolsSvc.get === 'function'
    ? safeTry(() => toolsSvc.get!(toolName, agent), undefined)
    : undefined

  if (isPlainRecord(toolDef)) {
    if (kind === undefined && typeof toolDef.presentCall === 'function') {
      const presented = safeTry(() => (toolDef.presentCall as (a: unknown) => unknown)(args), undefined)
      if (isPlainRecord(presented) && typeof presented.kind === 'string' && presented.kind.length > 0) {
        kind = presented.kind
      }
    }
    if (card === undefined && result !== undefined && typeof toolDef.presentResult === 'function') {
      const presented = safeTry(() => (toolDef.presentResult as (a: unknown, r: unknown) => unknown)(args, result), undefined)
      if (isPlainRecord(presented) && typeof presented.card === 'string' && presented.card.length > 0) {
        card = presented.card
      }
    }
  }

  const hasSpecificKind = kind !== undefined && kind !== 'other'
  const hasSpecificCard = card !== undefined && card !== 'generic'

  if (hasSpecificKind || hasSpecificCard) {
    const isInspection = kind === 'read' || card === 'read'
    const mutatesFiles =
      kind === 'edit'
      || kind === 'delete'
      || kind === 'move'
      || kind === 'execute'
      || card === 'diff'
      || card === 'terminal'
    return {
      ...(kind !== undefined ? { kind } : {}),
      ...(card !== undefined ? { card } : {}),
      isInspection,
      mutatesFiles,
    }
  }

  const normalized = toolName.trim().toLowerCase()
  return {
    ...(kind !== undefined ? { kind } : {}),
    ...(card !== undefined ? { card } : {}),
    isInspection: FALLBACK_INSPECTION_RE.test(normalized),
    mutatesFiles: FALLBACK_MUTATING_RE.test(normalized),
  }
}

function formatChangedFileDisplay(rawPath: string, baseCwd: string): string {
  const cleanRaw = rawPath.trim()
  if (baseCwd.trim().length === 0) return cleanRaw.split(path.sep).join('/')
  const abs = path.resolve(baseCwd, cleanRaw)
  const rel = path.relative(baseCwd, abs)
  if (rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/')
  }
  return cleanRaw.split(path.sep).join('/')
}

function foldPersistedWorkspaceChangesFallback(
  events: readonly SessionEvent[],
  baseCwd: string,
  ctx?: Context,
): WorkspaceChangedFileRow[] {
  const byDisplay = new Map<string, WorkspaceChangedFileRow>()
  const pendingCalls = new Map<string, { readonly toolName: string; readonly args: unknown; readonly turn: number; readonly seq: number }>()

  const recordPath = (
    rawPath: unknown,
    turn: number | undefined,
    seq: number,
    added = 0,
    deleted = 0,
    binary?: boolean,
  ): void => {
    if (typeof rawPath !== 'string' || rawPath.trim().length === 0) return
    const cleanPath = rawPath.trim()
    const display = formatChangedFileDisplay(cleanPath, baseCwd)
    const prev = byDisplay.get(display)
    byDisplay.set(display, {
      path: cleanPath,
      display,
      added: (prev?.added ?? 0) + Math.max(0, added),
      deleted: (prev?.deleted ?? 0) + Math.max(0, deleted),
      ...(turn !== undefined ? { turn } : (prev?.turn !== undefined ? { turn: prev.turn } : {})),
      seq,
      index: prev?.index ?? byDisplay.size,
      ...(binary === true || prev?.binary === true ? { binary: true } : {}),
    })
  }

  const recordToolEditArgs = (toolName: string, args: unknown, meta: unknown, turn: number, seq: number): void => {
    const recArgs = isPlainRecord(args) ? args : undefined
    const recMeta = isPlainRecord(meta) ? meta : undefined
    if (recMeta !== undefined && Array.isArray(recMeta.files)) {
      for (const f of recMeta.files) {
        if (typeof f === 'string') recordPath(f, turn, seq)
        else if (isPlainRecord(f) && typeof f.path === 'string') {
          recordPath(
            f.path,
            turn,
            seq,
            typeof f.added === 'number' ? f.added : 0,
            typeof f.deleted === 'number' ? f.deleted : 0,
            f.binary === true,
          )
        }
      }
    }
    const sem = classifyToolSemantics(ctx, undefined, toolName, args)
    if (!sem.mutatesFiles) return
    const targetPath = recMeta?.file ?? recMeta?.path ?? recArgs?.file_path ?? recArgs?.path ?? recArgs?.target_file ?? recArgs?.notebook_path
    const added = typeof recMeta?.added === 'number'
      ? recMeta.added
      : (typeof recArgs?.content === 'string'
          ? recArgs.content.split('\n').length
          : (typeof recArgs?.new_string === 'string' ? recArgs.new_string.split('\n').length : 0))
    const deleted = typeof recMeta?.deleted === 'number'
      ? recMeta.deleted
      : (typeof recArgs?.old_string === 'string' ? recArgs.old_string.split('\n').length : 0)
    recordPath(targetPath, turn, seq, added, deleted)
  }

  let currentTurn = 0
  for (const ev of events) {
    if (ev.type === 'turn/start') {
      currentTurn = ev.data.turn
      continue
    }
    const dyn = ev as unknown as { readonly type: string; readonly seq: number; readonly data?: unknown }
    if (dyn.type === 'workspace/changes' && isPlainRecord(dyn.data)) {
      const t = typeof dyn.data.turn === 'number' ? dyn.data.turn : currentTurn
      if (Array.isArray(dyn.data.files)) {
        for (const f of dyn.data.files) {
          if (isPlainRecord(f) && typeof f.path === 'string') {
            recordPath(
              f.path,
              t,
              dyn.seq,
              typeof f.added === 'number' ? f.added : 0,
              typeof f.deleted === 'number' ? f.deleted : 0,
              f.binary === true,
            )
          }
        }
      }
      continue
    }
    if (ev.type === 'tool/call') {
      pendingCalls.set(String(ev.data.callId), {
        toolName: ev.data.name,
        args: tryParseRawArgs(ev.data.arguments),
        turn: ev.data.turn,
        seq: ev.seq,
      })
      continue
    }
    if (ev.type === 'assistant/message') {
      for (const block of ev.data.message.content) {
        if (block.type === 'tool-call' && !pendingCalls.has(String(block.id))) {
          pendingCalls.set(String(block.id), {
            toolName: block.name,
            args: tryParseRawArgs(block.arguments),
            turn: ev.data.turn,
            seq: ev.seq,
          })
        }
      }
      continue
    }
    if (ev.type === 'tool/result') {
      const callId = String(ev.data.message.toolCallId)
      const pending = pendingCalls.get(callId)
      if (!ev.data.message.isError && pending !== undefined) {
        recordToolEditArgs(pending.toolName, pending.args, ev.data.meta, ev.data.turn, ev.seq)
      }
      continue
    }
    if (dyn.type === 'tool/ptc-dispatch' && isPlainRecord(dyn.data) && dyn.data.isError !== true && typeof dyn.data.name === 'string') {
      recordToolEditArgs(dyn.data.name, dyn.data.arguments, dyn.data.meta, currentTurn, dyn.seq)
    }
  }
  return [...byDisplay.values()]
}

async function collectWorkspaceChanges(
  ctx: Context,
  session: Session | undefined,
  cwd: string = '',
): Promise<WorkspaceChangedFileRow[]> {
  if (session === undefined) return []
  const events = await session.readEvents().catch(() => [])
  const changesSvc = safeCtxGet<WorkspaceChanges>(ctx, 'workspaceChanges')
  const byDisplay = new Map<string, WorkspaceChangedFileRow>()

  if (changesSvc !== undefined && typeof changesSvc.summary === 'function') {
    const latestSeqByTurn = new Map<number, number>()
    for (const ev of events) {
      if (ev.type === 'workspace/changes' && isPlainRecord(ev.data) && typeof ev.data.turn === 'number') {
        latestSeqByTurn.set(ev.data.turn, ev.seq)
      }
    }
    const applySummary = (turn: number | undefined, seq: number): void => {
      const summary = safeTry(() => changesSvc.summary(session.id, seq), undefined)
      if (summary === undefined || !Array.isArray(summary.files)) return
      for (const [index, file] of summary.files.entries()) {
        byDisplay.set(file.display, {
          path: file.path, display: file.display, added: file.added, deleted: file.deleted,
          turn: turn ?? summary.turn, seq, index,
          ...(file.binary === true ? { binary: true } : {}),
          ...(file.oversized === true ? { oversized: true } : {}),
        })
      }
    }
    if (latestSeqByTurn.size > 0) {
      for (const [turn, seq] of [...latestSeqByTurn.entries()].sort((a, b) => a[0] - b[0])) applySummary(turn, seq)
    } else {
      applySummary(undefined, 0)
    }
  }

  if (byDisplay.size > 0) return [...byDisplay.values()]
  return foldPersistedWorkspaceChangesFallback(events, session.header?.cwd ?? cwd)
}

function collectTurnOutline(projections: Readonly<Record<string, unknown>>): TurnOutlineRow[] {
  if (!Array.isArray(projections.turnOutline)) return []
  return projections.turnOutline
    .filter((it): it is Record<string, unknown> => (
      isPlainRecord(it) && typeof it.turn === 'number' && typeof it.seq === 'number'
      && typeof it.prompt === 'string' && typeof it.response === 'string'
    ))
    .map(it => ({ turn: it.turn as number, seq: it.seq as number, prompt: it.prompt as string, response: it.response as string }))
}

const FLEET_IO_CACHE_TTL_MS = 2_500

interface TimedCacheEntry<T> {
  expiresAt: number
  value?: T
  inFlight?: Promise<T>
}

const skillsCacheByCwd = new Map<string, TimedCacheEntry<SkillCatalogRow[]>>()
const workspaceChangesCacheByKey = new Map<string, TimedCacheEntry<WorkspaceChangedFileRow[]>>()
const deliverablesCacheByKey = new Map<string, TimedCacheEntry<PresentedDeliverableItem[]>>()
const pluginBundlesCacheByLocale = new Map<string, TimedCacheEntry<PluginBundleRow[]>>()
const marketStateCacheByLocale = new Map<string, TimedCacheEntry<CollectedMarketState>>()

/**
 * Invalidates cached workspace git changes, deliverables, skills, and plugin bundle snapshots.
 * Invoked immediately upon file-mutating tool completion, workspace change events, or `turn/end`.
 */
export function invalidateFleetSnapshotCache(cwd?: string): void {
  if (cwd && cwd.trim().length > 0) {
    const clean = cwd.trim()
    skillsCacheByCwd.delete(clean)
    for (const key of [...workspaceChangesCacheByKey.keys()]) {
      if (key.endsWith(`::${clean}`)) workspaceChangesCacheByKey.delete(key)
    }
    for (const key of [...deliverablesCacheByKey.keys()]) {
      if (key.endsWith(`::${clean}`)) deliverablesCacheByKey.delete(key)
    }
    return
  }
  skillsCacheByCwd.clear()
  workspaceChangesCacheByKey.clear()
  deliverablesCacheByKey.clear()
  pluginBundlesCacheByLocale.clear()
  marketStateCacheByLocale.clear()
}

function readOrLoadCached<T>(
  map: Map<string, TimedCacheEntry<T>>,
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  const now = Date.now()
  const hit = map.get(key)
  if (hit !== undefined) {
    if (hit.value !== undefined && now < hit.expiresAt) {
      return Promise.resolve(hit.value)
    }
    if (hit.inFlight !== undefined) {
      return hit.inFlight
    }
  }
  const entry: TimedCacheEntry<T> = hit ?? { expiresAt: 0 }
  const task = loader()
    .then((val) => {
      entry.value = val
      entry.expiresAt = Date.now() + ttlMs
      entry.inFlight = undefined
      return val
    })
    .catch((err) => {
      entry.inFlight = undefined
      throw err
    })
  entry.inFlight = task
  map.set(key, entry)
  return task
}

/** Collect a complete `FleetSnapshot` from all mounted host services and session projections. */
export async function collectFleetSnapshot(
  ctx: Context,
  agent: Agent | undefined,
  projections: Readonly<Record<string, unknown>> = {},
  cwd: string = '',
  locale: UiLocale = 'zh-CN',
  activeWorkflows: readonly WorkflowRunRow[] = [],
  subagentSettlements?: ReadonlyMap<string, SubagentSettlementRecord>,
): Promise<FleetSnapshot> {
  const [mcpServers, activeGoal, todos, jobs, turnOutline, actionCards, subagentCapacity] = [
    collectMcpServers(ctx), collectActiveGoal(ctx, agent, projections),
    collectTodos(projections), collectJobs(ctx, agent?.session.id), collectTurnOutline(projections),
    collectActionCards(ctx, agent, projections), collectSubagentCapacity(ctx, agent),
  ]
  const { teamEnabled, teamTasks } = collectTeamState(ctx, agent, projections)
  const sessionKey = `${agent?.session?.id ?? 'none'}::${cwd}`
  const hasRealSkillsSvc = safeCtxGet(ctx, 'skills') !== undefined
  const hasRealSession = agent?.session !== undefined
  const [pluginBundles, skills, subagents, schedules, workspaceChanges, deliverables, marketState] = await Promise.all([
    readOrLoadCached(pluginBundlesCacheByLocale, locale, FLEET_IO_CACHE_TTL_MS, () => collectPluginBundles(ctx, locale)),
    hasRealSkillsSvc
      ? readOrLoadCached(skillsCacheByCwd, cwd || 'default', FLEET_IO_CACHE_TTL_MS, () => collectSkills(ctx, cwd))
      : collectSkills(ctx, cwd),
    collectSubagents(ctx, agent, projections, locale, subagentSettlements),
    collectSchedules(ctx),
    hasRealSession
      ? readOrLoadCached(workspaceChangesCacheByKey, sessionKey, FLEET_IO_CACHE_TTL_MS, () => collectWorkspaceChanges(ctx, agent?.session, cwd))
      : collectWorkspaceChanges(ctx, agent?.session, cwd),
    hasRealSession
      ? readOrLoadCached(deliverablesCacheByKey, sessionKey, FLEET_IO_CACHE_TTL_MS, () => collectDeliverables(agent?.session, cwd))
      : collectDeliverables(agent?.session, cwd),
    readOrLoadCached(marketStateCacheByLocale, locale, FLEET_IO_CACHE_TTL_MS * 2, () => collectMarketStateSafe(ctx, '', locale)),
  ])
  return {
    mcpServers, pluginBundles, skills, activeGoal, todos, jobs, subagents, schedules, workspaceChanges, turnOutline,
    deliverables, actionCards, workflows: [...activeWorkflows], teamTasks, teamEnabled,
    ...(subagentCapacity !== undefined ? { subagentCapacity } : {}),
    marketPlugins: marketState.plugins,
    marketIndexes: marketState.indexes,
    marketError: marketState.error,
  }
}

/** Compute `ContextMeterView` from `tokenUsage`/`contextPressure`/`contextBreakdown`/`sessionStats` (`0` fake `$` cost). */
export function computeContextMeterView(
  ctx: Context,
  session: Session | undefined,
  projections: Readonly<Record<string, unknown>>,
  knownContextWindow?: number,
  fallbackTranscriptTokens = 0,
  _activeRoute?: { readonly provider: string; readonly model: string },
): ContextMeterView {
  const rawUsage = isPlainRecord(projections.tokenUsage) ? projections.tokenUsage : undefined
  const rawPressure = isPlainRecord(projections.contextPressure) ? projections.contextPressure : undefined
  const rawBreakdownOuter = isPlainRecord(projections.contextBreakdown) ? projections.contextBreakdown : undefined
  const rawBreakdown = isPlainRecord(rawBreakdownOuter?.breakdown) ? rawBreakdownOuter.breakdown : rawBreakdownOuter
  const rawStats = isPlainRecord(projections.sessionStats) ? projections.sessionStats : undefined

  const tokenMeter = safeCtxGet<TokenMeter>(ctx, 'tokenMeter')
  const meterPressure = session !== undefined && tokenMeter !== undefined && typeof tokenMeter.contextPressure === 'function'
    ? safeTry(() => tokenMeter.contextPressure(session), undefined) : undefined
  const meterMeasurement = session !== undefined && tokenMeter !== undefined && typeof tokenMeter.measure === 'function'
    ? safeTry(() => tokenMeter.measure(session), undefined) : undefined

  const uncachedIn = typeof rawUsage?.uncachedInputTokens === 'number' ? rawUsage.uncachedInputTokens : undefined
  const cacheRead = typeof rawUsage?.cacheReadTokens === 'number' ? rawUsage.cacheReadTokens : 0
  const cacheWrite = typeof rawUsage?.cacheWriteTokens === 'number' ? rawUsage.cacheWriteTokens : 0
  const hasCache = rawUsage !== undefined && (typeof rawUsage.cacheReadTokens === 'number' || typeof rawUsage.cacheWriteTokens === 'number')
  const cachedTokens = hasCache ? cacheRead + cacheWrite : undefined
  const inputTokens = uncachedIn !== undefined ? uncachedIn + cacheRead + cacheWrite : undefined
  const outputTokens = typeof rawUsage?.outputTokens === 'number' ? rawUsage.outputTokens : undefined

  const hasProjected = typeof rawPressure?.projectedTokens === 'number'
  const hasMeasured = !hasProjected && (
    typeof rawPressure?.pressureTokens === 'number'
    || typeof meterPressure?.pressureTokens === 'number'
    || typeof meterMeasurement?.totalTokens === 'number'
  )
  const pressureSource: ContextMeterView['pressureSource'] = hasProjected
    ? 'projected'
    : (hasMeasured ? 'measured' : 'usage')

  const breakdown = (
    rawBreakdown !== undefined
    && typeof rawBreakdown.systemTokens === 'number'
    && typeof rawBreakdown.toolsTokens === 'number'
    && typeof rawBreakdown.messageTokens === 'number'
  )
    ? {
      systemTokens: rawBreakdown.systemTokens,
      toolsTokens: rawBreakdown.toolsTokens,
      messageTokens: rawBreakdown.messageTokens,
    }
    : undefined
  const breakdownSum = breakdown !== undefined
    ? Math.max(0, breakdown.systemTokens + breakdown.toolsTokens + breakdown.messageTokens)
    : 0

  const projectedPressure = hasProjected
    ? (rawPressure!.projectedTokens as number)
    : (typeof rawPressure?.pressureTokens === 'number' ? rawPressure.pressureTokens : meterPressure?.pressureTokens)
  const usageSum = (inputTokens ?? 0) + (outputTokens ?? 0)
  const rawTotalTokens = Math.max(
    0,
    projectedPressure ?? meterMeasurement?.totalTokens ?? (usageSum > 0 ? usageSum : fallbackTranscriptTokens),
  )
  const totalTokens = rawTotalTokens === 0 && breakdownSum > 0 ? breakdownSum : rawTotalTokens

  const contextWindow = (typeof rawPressure?.contextWindow === 'number' && rawPressure.contextWindow > 0 ? rawPressure.contextWindow : undefined)
    ?? (typeof meterPressure?.contextWindow === 'number' && meterPressure.contextWindow > 0 ? meterPressure.contextWindow : undefined)
    ?? (typeof knownContextWindow === 'number' && knownContextWindow > 0 ? knownContextWindow : undefined)

  const percentUsed = contextWindow !== undefined ? Math.min(100, Math.round((totalTokens / contextWindow) * 1000) / 10) : 0
  const remainingTokens = contextWindow !== undefined ? Math.max(0, contextWindow - totalTokens) : undefined
  const percentRemaining = contextWindow !== undefined ? Math.max(0, Math.round((100 - percentUsed) * 10) / 10) : undefined

  const hasUsageFields = rawUsage !== undefined && (
    typeof rawUsage.uncachedInputTokens === 'number'
    || typeof rawUsage.cacheReadTokens === 'number'
    || typeof rawUsage.cacheWriteTokens === 'number'
    || typeof rawUsage.outputTokens === 'number'
  )
  let usage: ContextMeterView['usage']
  if (hasUsageFields && rawUsage !== undefined) {
    const uIn = typeof rawUsage.uncachedInputTokens === 'number' ? rawUsage.uncachedInputTokens : 0
    const cRead = typeof rawUsage.cacheReadTokens === 'number' ? rawUsage.cacheReadTokens : 0
    const cWrite = typeof rawUsage.cacheWriteTokens === 'number' ? rawUsage.cacheWriteTokens : 0
    const outTok = typeof rawUsage.outputTokens === 'number' ? rawUsage.outputTokens : 0
    const totalPromptInput = uIn + cRead + cWrite
    const cacheHitPercent = totalPromptInput > 0
      ? Math.round((cRead / totalPromptInput) * 1000) / 10
      : undefined
    usage = {
      uncachedInputTokens: uIn,
      cacheReadTokens: cRead,
      cacheWriteTokens: cWrite,
      outputTokens: outTok,
      ...(cacheHitPercent !== undefined ? { cacheHitPercent } : {}),
    }
  }

  let sessionStats: ContextMeterView['sessionStats']
  if (rawStats !== undefined && typeof rawStats.turns === 'number' && typeof rawStats.steps === 'number') {
    const turns = rawStats.turns
    const steps = rawStats.steps
    const llmMs = typeof rawStats.llmMs === 'number' ? rawStats.llmMs : 0
    const toolMs = typeof rawStats.toolMs === 'number' ? rawStats.toolMs : 0
    const ttftMs = typeof rawStats.ttftMs === 'number' ? rawStats.ttftMs : 0
    const ttftSteps = typeof rawStats.ttftSteps === 'number' ? rawStats.ttftSteps : 0
    const decodeMs = typeof rawStats.decodeMs === 'number' ? rawStats.decodeMs : 0
    const decodeTokens = typeof rawStats.decodeTokens === 'number' ? rawStats.decodeTokens : 0
    const avgTtftMs = ttftSteps > 0 ? Math.round(ttftMs / ttftSteps) : undefined
    const decodeTokPerSec = decodeMs > 0 && decodeTokens > 0
      ? Math.round((decodeTokens / (decodeMs / 1000)) * 10) / 10
      : undefined
    sessionStats = {
      turns, steps, llmMs, toolMs, ttftMs, ttftSteps, decodeMs, decodeTokens,
      ...(avgTtftMs !== undefined ? { avgTtftMs } : {}),
      ...(decodeTokPerSec !== undefined ? { decodeTokPerSec } : {}),
    }
  }

  return {
    totalTokens,
    percentUsed,
    pressureSource,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(remainingTokens !== undefined ? { remainingTokens } : {}),
    ...(percentRemaining !== undefined ? { percentRemaining } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(breakdown !== undefined ? { breakdown } : {}),
    ...(usage !== undefined ? { usage } : {}),
    ...(sessionStats !== undefined ? { sessionStats } : {}),
  }
}

function enrichSessionHeaderMeta(
  header: unknown, archivedSet: ReadonlySet<string>, pinnedSet: ReadonlySet<string>, sid: string,
): Pick<SessionSummaryItem, 'archived' | 'pinned' | 'parentSessionId' | 'origin'> {
  const rec = isPlainRecord(header) ? header : {}
  const parentSessionId = typeof rec.parentSession === 'string'
    ? rec.parentSession
    : (typeof rec.parentSessionId === 'string' ? rec.parentSessionId : undefined)
  const origin = typeof rec.origin === 'string' ? rec.origin : undefined
  return {
    archived: archivedSet.has(sid),
    pinned: pinnedSet.has(sid),
    ...(parentSessionId !== undefined ? { parentSessionId } : {}),
    ...(origin !== undefined ? { origin } : {}),
  }
}

function isHiddenSessionOrigin(header: unknown): boolean {
  if (!isPlainRecord(header)) return false
  return header.origin === 'subagent' || header.origin === 'side'
}

function resolveSessionUpdatedAt(
  createdAt: number,
  recordLike: unknown,
  liveSess: Session | undefined,
  sessionQuery: SessionQueryEngine | undefined,
  projectionsSvc: SessionProjectionRegistry | undefined,
): number {
  let lastPromptAt: number | undefined
  if (isPlainRecord(recordLike)) {
    if (typeof recordLike.lastPromptAt === 'number' && Number.isFinite(recordLike.lastPromptAt)) {
      lastPromptAt = recordLike.lastPromptAt
    } else if (typeof recordLike.updatedAt === 'number' && Number.isFinite(recordLike.updatedAt)) {
      lastPromptAt = recordLike.updatedAt
    } else if (isPlainRecord(recordLike.header) && typeof recordLike.header.lastPromptAt === 'number' && Number.isFinite(recordLike.header.lastPromptAt)) {
      lastPromptAt = recordLike.header.lastPromptAt
    }
  }
  if (lastPromptAt === undefined && liveSess !== undefined && sessionQuery !== undefined && typeof sessionQuery.getListMetadata === 'function') {
    const meta = safeTry(() => sessionQuery.getListMetadata(liveSess), undefined)
    if (typeof meta?.lastPromptAt === 'number' && Number.isFinite(meta.lastPromptAt)) {
      lastPromptAt = meta.lastPromptAt
    }
  }
  if (lastPromptAt === undefined && liveSess !== undefined && projectionsSvc !== undefined && typeof projectionsSvc.getProjections === 'function') {
    const proj = safeTry(() => projectionsSvc.getProjections(liveSess).values as Record<string, unknown>, undefined)
    const listMeta = isPlainRecord(proj?.sessionListMetadata) ? proj.sessionListMetadata : undefined
    if (typeof listMeta?.lastPromptAt === 'number' && Number.isFinite(listMeta.lastPromptAt)) {
      lastPromptAt = listMeta.lastPromptAt
    }
  }
  if (
    lastPromptAt === undefined
    && isPlainRecord(recordLike)
    && isPlainRecord(recordLike.header)
    && projectionsSvc !== undefined
    && typeof (projectionsSvc as { getProjectionsFromCache?: unknown }).getProjectionsFromCache === 'function'
  ) {
    const cached = safeTry(
      () => (projectionsSvc as unknown as {
        getProjectionsFromCache: (header: unknown, keys: readonly string[]) => { values?: Record<string, unknown> } | undefined
      }).getProjectionsFromCache(recordLike.header, ['sessionListMetadata']),
      undefined,
    )
    const listMeta = isPlainRecord(cached?.values?.sessionListMetadata) ? cached.values.sessionListMetadata : undefined
    if (typeof listMeta?.lastPromptAt === 'number' && Number.isFinite(listMeta.lastPromptAt)) {
      lastPromptAt = listMeta.lastPromptAt
    }
  }
  if (lastPromptAt === undefined && liveSess !== undefined) {
    const inMemoryEvents = safeTry(
      () => (typeof (liveSess as unknown as { events?: () => readonly SessionEvent[] }).events === 'function'
        ? (liveSess as unknown as { events: () => readonly SessionEvent[] }).events()
        : []),
      [],
    )
    for (let i = inMemoryEvents.length - 1; i >= 0; i -= 1) {
      const ev = inMemoryEvents[i]
      if (ev?.type === 'user/message' && typeof ev.time === 'number' && Number.isFinite(ev.time)) {
        lastPromptAt = ev.time
        break
      }
    }
  }
  return Math.max(createdAt, lastPromptAt ?? createdAt)
}

/** Discover recent persisted and live sessions via `ctx.sessionQuery`, `ctx.sessions`, and `ctx.workspaceRegistry`. */
export async function collectRecentSessions(
  ctx: Context, projectionsSvc?: SessionProjectionRegistry, currentSession?: Session,
): Promise<SessionSummaryItem[]> {
  const currentId = currentSession?.id ?? ''
  const sessionQuery = safeCtxGet<SessionQueryEngine>(ctx, 'sessionQuery')
  const workspaceRegistry = safeCtxGet<WorkspaceRegistry>(ctx, 'workspaceRegistry')
  const archivedSet = new Set<string>(safeTry(() => [...(workspaceRegistry?.archivedSessionIds ?? [])], []))
  const pinnedSet = new Set<string>(safeTry(() => [...(workspaceRegistry?.pinnedSessionIds ?? [])], []))

  const signal = new AbortController().signal
  const summaries: SessionSummaryItem[] = []
  const seenIds = new Set<string>()
  const readLiveTitle = (sess: Session): string | undefined => {
    if (projectionsSvc === undefined || typeof projectionsSvc.getProjections !== 'function') return undefined
    const proj = safeTry(() => projectionsSvc.getProjections(sess).values as Record<string, unknown>, {})
    return typeof proj.title === 'string' && proj.title.trim().length > 0 ? proj.title.trim() : undefined
  }

  if (sessionQuery !== undefined && typeof sessionQuery.listSessions === 'function') {
    const records = await sessionQuery.listSessions(signal).catch(() => undefined)
    if (records !== undefined) {
      const visibleRecords = records.filter(rec => !isHiddenSessionOrigin(rec.header))
      const ids = visibleRecords.map(rec => rec.header.id)
      const titleById = new Map<string, string>()
      if (ids.length > 0 && typeof sessionQuery.readTitleSnapshots === 'function') {
        for (const res of await sessionQuery.readTitleSnapshots(ids, signal).catch(() => [])) {
          if (res.status === 'fulfilled' && res.value.title?.title) titleById.set(res.sessionId, res.value.title.title)
        }
      }
      for (const rec of visibleRecords) {
        const sid = rec.header.id
        seenIds.add(sid)
        const liveInstance = safeTry(() => ctx.sessions?.get?.(sid), undefined)
        const title = titleById.get(sid) ?? (liveInstance !== undefined ? readLiveTitle(liveInstance) : undefined) ?? `Session ${sid.slice(0, 12)}`
        const updatedAt = resolveSessionUpdatedAt(rec.header.createdAt, rec, liveInstance, sessionQuery, projectionsSvc)
        summaries.push({
          sessionId: sid, title, createdAt: rec.header.createdAt, updatedAt, live: rec.live, isCurrent: sid === currentId,
          ...(rec.header.cwd !== undefined ? { cwd: rec.header.cwd } : {}),
          ...enrichSessionHeaderMeta(rec.header, archivedSet, pinnedSet, sid),
        })
      }
    }
  }
  if (typeof ctx.sessions?.list === 'function') {
    for (const liveSess of [...ctx.sessions.list()]) {
      if (seenIds.has(liveSess.id) || isHiddenSessionOrigin(liveSess.header)) continue
      seenIds.add(liveSess.id)
      const updatedAt = resolveSessionUpdatedAt(liveSess.header.createdAt, liveSess, liveSess, sessionQuery, projectionsSvc)
      summaries.push({
        sessionId: liveSess.id, title: readLiveTitle(liveSess) ?? `Session ${liveSess.id.slice(0, 12)}`,
        createdAt: liveSess.header.createdAt, updatedAt, live: true, isCurrent: liveSess.id === currentId,
        ...(liveSess.header.cwd !== undefined ? { cwd: liveSess.header.cwd } : {}),
        ...enrichSessionHeaderMeta(liveSess.header, archivedSet, pinnedSet, liveSess.id),
      })
    }
  }
  if (currentSession !== undefined && !seenIds.has(currentId) && !isHiddenSessionOrigin(currentSession.header)) {
    const updatedAt = resolveSessionUpdatedAt(currentSession.header.createdAt, currentSession, currentSession, sessionQuery, projectionsSvc)
    summaries.unshift({
      sessionId: currentId, title: readLiveTitle(currentSession) ?? `Session ${currentId.slice(0, 12)}`,
      createdAt: currentSession.header.createdAt, updatedAt, live: true, isCurrent: true,
      ...(currentSession.header.cwd !== undefined ? { cwd: currentSession.header.cwd } : {}),
      ...enrichSessionHeaderMeta(currentSession.header, archivedSet, pinnedSet, currentId),
    })
  }
  summaries.sort((a, b) => {
    if (pinnedSet.size > 0 && Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1
    }
    return (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt)
  })
  return summaries
}

const CJK_QUERY_RE = /[\u3400-\u9fff\uf900-\ufaff]/u

function buildSubstringSnippet(fullText: string, lowerNeedle: string): string {
  const flat = fullText.replace(/\s+/gu, ' ').trim()
  const idx = flat.toLowerCase().indexOf(lowerNeedle)
  if (idx === -1) return flat.slice(0, 80)
  const start = Math.max(0, idx - 20)
  const end = Math.min(flat.length, idx + lowerNeedle.length + 48)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}

async function findSessionEventSubstringSnippet(
  ctx: Context,
  sessionQuery: SessionQueryEngine | undefined,
  sid: string,
  lowerNeedle: string,
): Promise<string | undefined> {
  const scanEvents = (events: readonly SessionEvent[]): string | undefined => {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i]
      if (ev === undefined) continue
      if (ev.type === 'user/message' && ev.data?.source?.kind === 'user') {
        const txt = extractContentBlocksText(ev.data.content)
        if (txt.toLowerCase().includes(lowerNeedle)) return buildSubstringSnippet(txt, lowerNeedle)
      } else if (ev.type === 'assistant/message') {
        const txt = extractContentBlocksText(ev.data.message.content)
        if (txt.toLowerCase().includes(lowerNeedle)) return buildSubstringSnippet(txt, lowerNeedle)
      }
    }
    return undefined
  }

  const liveSess = safeTry(() => ctx.sessions?.get?.(SessionId(sid)), undefined)
  if (liveSess !== undefined && typeof liveSess.readEvents === 'function') {
    const events = await liveSess.readEvents().catch(() => [])
    const hit = scanEvents(events)
    if (hit !== undefined) return hit
  }

  if (sessionQuery !== undefined && typeof sessionQuery.observeSession === 'function') {
    let observed: Awaited<ReturnType<SessionQueryEngine['observeSession']>> | undefined
    try {
      observed = await sessionQuery.observeSession(SessionId(sid))
      return scanEvents(observed.events)
    } catch {
      return undefined
    } finally {
      if (observed !== undefined) {
        safeTry(() => (observed as unknown as { [Symbol.dispose]?: () => void })[Symbol.dispose]?.(), undefined)
      }
    }
  }
  return undefined
}

/** Search sessions via `ctx.sessionQuery.searchSessions`/`searchEvents` plus CJK & message-text substring fallback. */
export async function searchSessionsAction(
  ctx: Context,
  projectionsSvc: SessionProjectionRegistry | undefined,
  currentSession: Session,
  query: string,
): Promise<readonly SessionSummaryItem[]> {
  const allSessions = await collectRecentSessions(ctx, projectionsSvc, currentSession)
  const cleanQuery = query.trim()
  if (cleanQuery.length === 0) return allSessions

  const byId = new Map(allSessions.map(item => [item.sessionId, item]))
  const lower = cleanQuery.toLowerCase()
  const hasCjk = CJK_QUERY_RE.test(cleanQuery)
  const substringMatches = allSessions.filter(
    s => s.title.toLowerCase().includes(lower)
      || s.sessionId.toLowerCase().includes(lower)
      || (s.cwd?.toLowerCase().includes(lower) ?? false)
      || (s.snippet?.toLowerCase().includes(lower) ?? false),
  )

  const sessionQuery = safeCtxGet<SessionQueryEngine>(ctx, 'sessionQuery')
  const results: SessionSummaryItem[] = []
  const seen = new Set<string>()
  const signal = new AbortController().signal

  if (sessionQuery !== undefined && typeof sessionQuery.searchSessions === 'function') {
    const runFtsQuery = async (q: string): Promise<void> => {
      const page = await sessionQuery.searchSessions!({ query: q, limit: 50 }, { signal })
      for (const hit of page.items ?? []) {
        if (isHiddenSessionOrigin(hit.header)) continue
        const sid = hit.header.id
        if (seen.has(sid)) continue
        seen.add(sid)
        const base = byId.get(sid)
        const snippet = typeof hit.bestMatch?.snippet === 'string' && hit.bestMatch.snippet.trim().length > 0
          ? hit.bestMatch.snippet.trim()
          : undefined
        if (base !== undefined) {
          results.push({ ...base, ...(snippet !== undefined ? { snippet } : {}) })
        } else {
          results.push({
            sessionId: sid,
            title: `Session ${sid.slice(0, 12)}`,
            createdAt: hit.header.createdAt,
            updatedAt: hit.header.createdAt,
            live: hit.live,
            isCurrent: sid === currentSession.id,
            ...(hit.header.cwd !== undefined ? { cwd: hit.header.cwd } : {}),
            ...(snippet !== undefined ? { snippet } : {}),
          })
        }
      }
    }

    try {
      await runFtsQuery(cleanQuery)
      if (hasCjk && results.length === 0 && !cleanQuery.endsWith('*') && !/["*]/u.test(cleanQuery)) {
        await runFtsQuery(`${cleanQuery}*`).catch(() => {})
      }
    } catch {
      // Fall through to searchEvents and substring event scan when FTS rejects or is disabled.
    }
  } else if (sessionQuery !== undefined && typeof sessionQuery.searchEvents === 'function') {
    try {
      const evPage = await sessionQuery.searchEvents({ sessionId: currentSession.id, query: cleanQuery, limit: 5 }, { signal })
      const firstHit = evPage.items?.[0]
      if (firstHit !== undefined && typeof firstHit.snippet === 'string') {
        const curBase = byId.get(currentSession.id)
        if (curBase !== undefined) {
          seen.add(currentSession.id)
          results.push({ ...curBase, snippet: firstHit.snippet.trim() })
        }
      }
    } catch {
      // Ignore searchEvents failure and fall through to substring scan.
    }
  }

  for (const sub of substringMatches) {
    if (!seen.has(sub.sessionId)) {
      seen.add(sub.sessionId)
      results.push(sub)
    }
  }

  if (hasCjk || results.length === 0) {
    for (const candidate of allSessions.slice(0, 50)) {
      if (seen.has(candidate.sessionId)) continue
      const matchedSnippet = await findSessionEventSubstringSnippet(ctx, sessionQuery, candidate.sessionId, lower)
      if (matchedSnippet !== undefined) {
        seen.add(candidate.sessionId)
        results.push({ ...candidate, snippet: matchedSnippet })
      }
    }
  }

  return results
}

interface SessionControllerLike {
  rename?: (req: { sessionId: SessionId; title: string }) => Promise<{ title?: string } | void>
  fork?: (req: { sessionId: SessionId; atSeq?: number }) => Promise<{ sessionId?: string } | string>
}

interface SessionTitleLike {
  rename?: (session: Session, title: string) => { readonly title: string; readonly eventSeq?: number }
}

/** Rename a session via `ctx.sessionController.rename` or `ctx.sessionTitle.rename`. */
export async function renameSessionAction(
  ctx: Context, sessionId: string, title: string, locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome<string>> {
  const isEn = locale === 'en-US'
  const cleanId = sessionId.trim()
  const cleanTitle = title.trim()
  if (cleanId.length === 0) return { ok: false, error: isEn ? 'Session ID cannot be empty.' : '会话 ID 不能为空。' }
  if (cleanTitle.length === 0) return { ok: false, error: isEn ? 'Session title cannot be empty.' : '会话标题不能为空。' }

  const sessionController = safeCtxGet<SessionControllerLike>(ctx, 'sessionController')
  if (sessionController !== undefined && typeof sessionController.rename === 'function') {
    try {
      const res = await sessionController.rename({ sessionId: SessionId(cleanId), title: cleanTitle })
      const accepted = isPlainRecord(res) && typeof res.title === 'string' ? res.title : cleanTitle
      return {
        ok: true,
        value: accepted,
        toast: isEn ? `Renamed session to ${accepted}` : `已重命名会话为 ${accepted}`,
      }
    } catch (error) {
      return { ok: false, error: isEn ? `Failed to rename session: ${errorMessageText(error)}` : `重命名会话失败：${errorMessageText(error)}` }
    }
  }

  const sessionTitle = safeCtxGet<SessionTitleLike>(ctx, 'sessionTitle')
  if (sessionTitle === undefined || typeof sessionTitle.rename !== 'function') {
    return {
      ok: false,
      error: isEn ? 'Session title service (ctx.sessionTitle) is not mounted.' : '当前宿主未挂载会话标题服务（ctx.sessionTitle）。',
    }
  }
  try {
    const liveSess = safeTry(() => ctx.sessions?.get?.(SessionId(cleanId)), undefined)
    if (liveSess !== undefined) {
      const accepted = sessionTitle.rename(liveSess, cleanTitle)
      if (typeof ctx.sessions?.flush === 'function') await ctx.sessions.flush(liveSess).catch(() => false)
      return {
        ok: true,
        value: accepted.title,
        toast: isEn ? `Renamed session to ${accepted.title}` : `已重命名会话为 ${accepted.title}`,
      }
    }
    if (typeof ctx.agents?.resume === 'function') {
      const tempHandle = await ctx.agents.resume({ resumeSessionId: SessionId(cleanId) })
      try {
        const accepted = sessionTitle.rename(tempHandle.agent.session, cleanTitle)
        if (typeof ctx.sessions?.flush === 'function') await ctx.sessions.flush(tempHandle.agent.session).catch(() => false)
        return {
          ok: true,
          value: accepted.title,
          toast: isEn ? `Renamed session to ${accepted.title}` : `已重命名会话为 ${accepted.title}`,
        }
      } finally {
        await tempHandle.dispose().catch(() => {})
      }
    }
    return { ok: false, error: isEn ? `Session ${cleanId} not found.` : `找不到活动会话 ${cleanId}。` }
  } catch (error) {
    return { ok: false, error: isEn ? `Failed to rename session: ${errorMessageText(error)}` : `重命名会话失败：${errorMessageText(error)}` }
  }
}

/**
 * Resolve the end-of-turn `atSeq` for a selected `TurnOutlineRow` (whose `row.seq` points at `turn/start`).
 * Returns `turnOutline[i + 1].seq - 1` for intermediate turns, or `undefined` (full fork) for the latest turn.
 */
export function resolveTurnEndForkSeq(
  turnOutline: readonly TurnOutlineRow[],
  selectedTurnOrSeq: number,
): number | undefined {
  if (turnOutline.length === 0) return selectedTurnOrSeq >= 0 ? selectedTurnOrSeq : undefined
  let idx = turnOutline.findIndex(row => row.seq === selectedTurnOrSeq)
  if (idx === -1) {
    idx = turnOutline.findIndex(row => row.turn === selectedTurnOrSeq)
  }
  if (idx === -1) return selectedTurnOrSeq >= 0 ? selectedTurnOrSeq : undefined
  if (idx + 1 < turnOutline.length) {
    const nextSeq = turnOutline[idx + 1]!.seq
    return Math.max(turnOutline[idx]!.seq, nextSeq - 1)
  }
  return undefined
}

function advanceTurnStartAtSeq(events: readonly SessionEvent[], atSeq: number | undefined): number | undefined {
  if (atSeq === undefined || events.length === 0) return atSeq
  const startIdx = events.findIndex(ev => ev.seq === atSeq)
  if (startIdx === -1 || events[startIdx]?.type !== 'turn/start') return atSeq
  for (let i = startIdx + 1; i < events.length; i += 1) {
    const ev = events[i]!
    if (ev.type === 'turn/start') {
      const prev = events[i - 1]!
      return prev.seq
    }
  }
  return events[events.length - 1]!.seq
}

function resolveForkBoundary(events: readonly SessionEvent[], atSeq: number | undefined): ReturnType<typeof SessionSeq> | undefined {
  if (atSeq !== undefined) {
    const effectiveSeq = advanceTurnStartAtSeq(events, atSeq)
    const matched = effectiveSeq !== undefined ? events.find(ev => ev.seq === effectiveSeq) : undefined
    return matched !== undefined ? SessionSeq(matched.seq) : undefined
  }
  let lastTurnEnd: SessionEvent | undefined
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i]?.type === 'turn/end') {
      lastTurnEnd = events[i]
      break
    }
  }
  if (lastTurnEnd !== undefined) {
    let boundary = lastTurnEnd.seq
    for (const next of events) {
      if (next.seq <= lastTurnEnd.seq) continue
      if (
        next.type === 'turn/start'
        || (next.type === 'user/message' && (next as unknown as { surfaceOp?: string }).surfaceOp === 'append')
        || (next as unknown as { type: string }).type === 'agent/inbox/spliced'
      ) break
      boundary = next.seq
    }
    return boundary
  }
  const lastAssistant = [...events].reverse().find(ev => ev.type === 'assistant/message')
  return lastAssistant !== undefined ? lastAssistant.seq : undefined
}

/**
 * Build live property getters `{ get provider(), get model(), get reasoningEffort() }`
 * backed by `ctx.agentDefaultModel.currentSelection()` without hardcoded provider filtering.
 */
export function buildLiveDefaultAgentOptions(ctx: Context): AgentOptions | undefined {
  const defaults = safeCtxGet<AgentDefaultModelConfig>(ctx, 'agentDefaultModel')
  if (defaults === undefined || typeof defaults.currentSelection !== 'function') return undefined
  const initialProbe = safeTry(() => defaults.currentSelection(), undefined)
  if (initialProbe === undefined || initialProbe.provider.length === 0 || initialProbe.model.length === 0) {
    return undefined
  }
  return {
    get provider(): string {
      return safeTry(() => defaults.currentSelection()?.provider ?? '', '')
    },
    get model(): string {
      return safeTry(() => defaults.currentSelection()?.model ?? '', '')
    },
    get reasoningEffort(): ReasoningEffortId | undefined {
      const sel = safeTry(() => defaults.currentSelection(), undefined)
      if (sel === undefined || sel.reasoningEffort === undefined) return undefined
      const effStr = String(sel.reasoningEffort)
      if (effStr.length === 0) return undefined
      return brandString<ReasoningEffortId>(effStr)
    },
  }
}

/** Fork a session from `atSeq` or latest completed turn via `sessionController` or `sessionQuery` + `data.fork`. */
export async function forkSessionAction(
  ctx: Context, sourceSessionId: string, atSeq?: number, locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome<ForkedSessionOutcome>> {
  const isEn = locale === 'en-US'
  const cleanSourceId = sourceSessionId.trim()
  if (cleanSourceId.length === 0) return { ok: false, error: isEn ? 'Source session ID cannot be empty.' : '源会话 ID 不能为空。' }
  if (atSeq !== undefined && (!Number.isSafeInteger(atSeq) || atSeq < 0)) {
    return {
      ok: false,
      error: isEn
        ? 'Fork event seq must be a non-negative integer.'
        : `分叉事件${localizeStatusEnum('seq', 'zh-CN')}必须为非负整数。`,
    }
  }

  const liveSessForCheck = safeTry(() => ctx.sessions?.get?.(SessionId(cleanSourceId)), undefined)
  let preResolvedAtSeq = atSeq
  if (atSeq !== undefined && liveSessForCheck !== undefined && typeof liveSessForCheck.readEvents === 'function') {
    const liveEvents = await liveSessForCheck.readEvents().catch(() => [])
    preResolvedAtSeq = advanceTurnStartAtSeq(liveEvents, atSeq)
  }

  const sessionController = safeCtxGet<SessionControllerLike>(ctx, 'sessionController')
  if (sessionController !== undefined && typeof sessionController.fork === 'function') {
    try {
      const res = await sessionController.fork({
        sessionId: SessionId(cleanSourceId),
        ...(preResolvedAtSeq !== undefined ? { atSeq: preResolvedAtSeq } : {}),
      })
      const childId = typeof res === 'string'
        ? res
        : (isPlainRecord(res) && typeof res.sessionId === 'string' ? res.sessionId : '')
      if (childId.length === 0) {
        return { ok: false, error: isEn ? 'Fork session did not return a valid session ID.' : '分叉会话未返回有效的新会话 ID。' }
      }
      return {
        ok: true,
        value: { sessionId: childId },
        toast: isEn ? `Forked new session ${childId.slice(0, 12)}` : `已分叉新会话 ${childId.slice(0, 12)}`,
      }
    } catch (error) {
      return { ok: false, error: isEn ? `Failed to fork session: ${errorMessageText(error)}` : `分叉会话失败：${errorMessageText(error)}` }
    }
  }

  const liveSess = safeTry(() => ctx.sessions?.get?.(SessionId(cleanSourceId)), undefined)
  if (liveSess !== undefined && typeof ctx.sessions?.flush === 'function') {
    await ctx.sessions.flush(liveSess).catch(() => false)
  }

  const sessionQuery = safeCtxGet<SessionQueryEngine>(ctx, 'sessionQuery')
  let observed: Awaited<ReturnType<SessionQueryEngine['observeSession']>> | undefined
  try {
    if (sessionQuery !== undefined && typeof sessionQuery.observeSession === 'function') {
      observed = await sessionQuery.observeSession(SessionId(cleanSourceId))
    }
    const events: readonly SessionEvent[] = observed !== undefined
      ? observed.events
      : (liveSess !== undefined ? await liveSess.readEvents() : [])
    const sourceHeader = observed?.header ?? liveSess?.header
    const forkableData = (observed?.data ?? (liveSess as unknown as { data?: ForkableSessionData } | undefined)?.data) as
      | (ForkableSessionData & { fork?: (id: SessionId, opts: { at: ReturnType<typeof SessionSeq>; meta: Record<string, unknown> }) => Promise<ForkableSessionData> })
      | undefined
    if (forkableData === undefined || typeof forkableData.fork !== 'function') {
      return { ok: false, error: '当前宿主会话存储不支持精确事件前缀分叉（data.fork）。' }
    }
    const boundary = resolveForkBoundary(events, atSeq)
    if (boundary === undefined) {
      return {
        ok: false,
        error: atSeq === undefined ? '当前会话尚无已完成轮次可分叉。' : `找不到指定的事件序号 #${String(atSeq)}。`,
      }
    }
    const childId = SessionId(`tui-fork-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`)
    const childData = await forkableData.fork(childId, { at: boundary, meta: {} })
    const liveAgentOpts = buildLiveDefaultAgentOptions(ctx)
    let handle: AgentHandle | undefined
    if (typeof ctx.agents?.createFromData === 'function') {
      handle = await ctx.agents.createFromData(childData, {
        mode: 'create',
        ...(liveAgentOpts !== undefined ? { agentOptions: liveAgentOpts } : {}),
        setup(agentCtx) { installModelSelection(agentCtx) },
      })
    }
    const workspaceRegistry = safeCtxGet<WorkspaceRegistry>(ctx, 'workspaceRegistry')
    if (workspaceRegistry !== undefined && sourceHeader?.cwd !== undefined && typeof workspaceRegistry.create === 'function') {
      const ws = await workspaceRegistry.create(sourceHeader.cwd).catch(() => undefined)
      if (ws !== undefined && typeof ws.attachSession === 'function') {
        await ws.attachSession(childId).catch(() => undefined)
      }
    }
    return {
      ok: true,
      value: { sessionId: childId, ...(handle !== undefined ? { handle } : {}) },
      toast: `已分叉新会话 ${childId.slice(0, 12)}`,
    }
  } catch (error) {
    return { ok: false, error: `分叉会话失败：${errorMessageText(error)}` }
  } finally {
    if (observed !== undefined) {
      safeTry(() => (observed as unknown as { [Symbol.dispose]?: () => void })[Symbol.dispose]?.(), undefined)
    }
  }
}

/**
 * Persistently rewind a session by creating a durable child session with `origin: 'rewind'`
 * seeded up to `cutSeq`, attaching it to the workspace, and archiving the source session.
 */
export async function rewindSessionAction(
  ctx: Context,
  sourceSessionId: string,
  cutSeq: number,
  locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome<ForkedSessionOutcome>> {
  const isEn = locale === 'en-US'
  const cleanSourceId = sourceSessionId.trim()
  if (cleanSourceId.length === 0) {
    return { ok: false, error: isEn ? 'Source session ID cannot be empty.' : '源会话 ID 不能为空。' }
  }
  if (!Number.isSafeInteger(cutSeq) || cutSeq < 0) {
    return { ok: false, error: isEn ? 'Rewind cutSeq must be a non-negative integer.' : '回退序号必须为非负整数。' }
  }

  const liveSess = safeTry(() => ctx.sessions?.get?.(SessionId(cleanSourceId)), undefined)
  if (liveSess !== undefined && typeof ctx.sessions?.flush === 'function') {
    await ctx.sessions.flush(liveSess).catch(() => false)
  }

  const sessionQuery = safeCtxGet<SessionQueryEngine>(ctx, 'sessionQuery')
  let observed: Awaited<ReturnType<SessionQueryEngine['observeSession']>> | undefined
  try {
    if (sessionQuery !== undefined && typeof sessionQuery.observeSession === 'function') {
      observed = await sessionQuery.observeSession(SessionId(cleanSourceId))
    }
    const sourceHeader = observed?.header ?? liveSess?.header
    const forkableData = (observed?.data ?? (liveSess as unknown as { data?: ForkableSessionData } | undefined)?.data) as
      | (ForkableSessionData & { fork?: (id: SessionId, opts: { at: ReturnType<typeof SessionSeq>; meta: Record<string, unknown> }) => Promise<ForkableSessionData> })
      | undefined
    if (forkableData === undefined || typeof forkableData.fork !== 'function') {
      return {
        ok: false,
        error: isEn
          ? 'Current host session storage does not support persistent rewind (data.fork).'
          : '当前宿主会话存储不支持持久化回退（data.fork）。',
      }
    }

    const childId = SessionId(`tui-rewind-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`)
    const childData = await forkableData.fork(childId, {
      at: SessionSeq(cutSeq),
      meta: {
        origin: 'rewind',
        parentSession: cleanSourceId,
        isSeeded: true,
      },
    })

    const liveAgentOpts = buildLiveDefaultAgentOptions(ctx)
    let handle: AgentHandle | undefined
    if (typeof ctx.agents?.createFromData === 'function') {
      handle = await ctx.agents.createFromData(childData, {
        mode: 'create',
        ...(liveAgentOpts !== undefined ? { agentOptions: liveAgentOpts } : {}),
        setup(agentCtx) { installModelSelection(agentCtx) },
      })
    }

    const workspaceRegistry = safeCtxGet<WorkspaceRegistry>(ctx, 'workspaceRegistry')
    if (workspaceRegistry !== undefined) {
      if (sourceHeader?.cwd !== undefined && typeof workspaceRegistry.create === 'function') {
        const ws = await workspaceRegistry.create(sourceHeader.cwd).catch(() => undefined)
        if (ws !== undefined && typeof ws.attachSession === 'function') {
          await ws.attachSession(childId).catch(() => undefined)
        }
      }
      if (typeof workspaceRegistry.archiveSession === 'function') {
        await workspaceRegistry.archiveSession(SessionId(cleanSourceId), { stopActivity: true })
      }
    }

    return {
      ok: true,
      value: { sessionId: childId, ...(handle !== undefined ? { handle } : {}) },
      toast: isEn ? `Rewound to new session ${childId.slice(0, 12)}` : `已持久化回退并生成会话 ${childId.slice(0, 12)}`,
    }
  } catch (error) {
    return {
      ok: false,
      error: isEn ? `Failed to rewind session: ${errorMessageText(error)}` : `持久化回退失败：${errorMessageText(error)}`,
    }
  } finally {
    if (observed !== undefined) {
      safeTry(() => (observed as unknown as { [Symbol.dispose]?: () => void })[Symbol.dispose]?.(), undefined)
    }
  }
}

/** Archive or unarchive a session via `ctx.workspaceRegistry`. */
export async function archiveSessionAction(
  ctx: Context, sessionId: string, archived: boolean, locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  const isEn = locale === 'en-US'
  const cleanId = sessionId.trim()
  if (cleanId.length === 0) return { ok: false, error: isEn ? 'Session ID cannot be empty.' : '会话 ID 不能为空。' }
  const workspaceRegistry = safeCtxGet<WorkspaceRegistry>(ctx, 'workspaceRegistry')
  if (workspaceRegistry === undefined) {
    return {
      ok: false,
      error: isEn ? 'Workspace registry service (ctx.workspaceRegistry) is not mounted.' : '当前宿主未挂载工作区注册表（ctx.workspaceRegistry）。',
    }
  }
  try {
    if (archived) {
      await workspaceRegistry.archiveSession(SessionId(cleanId), { stopActivity: true })
      return { ok: true, value: undefined, toast: isEn ? `Archived session ${cleanId.slice(0, 12)}` : `已归档会话 ${cleanId.slice(0, 12)}` }
    }
    await workspaceRegistry.unarchiveSession(SessionId(cleanId))
    return { ok: true, value: undefined, toast: isEn ? `Unarchived session ${cleanId.slice(0, 12)}` : `已取消归档会话 ${cleanId.slice(0, 12)}` }
  } catch (error) {
    return {
      ok: false,
      error: isEn
        ? `Failed to ${archived ? 'archive' : 'unarchive'} session: ${errorMessageText(error)}`
        : `${archived ? '归档' : '取消归档'}会话失败：${errorMessageText(error)}`,
    }
  }
}

/** Pin or unpin a session via `ctx.workspaceRegistry`. */
export async function pinSessionAction(
  ctx: Context, sessionId: string, pinned: boolean, locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  const isEn = locale === 'en-US'
  const cleanId = sessionId.trim()
  if (cleanId.length === 0) return { ok: false, error: isEn ? 'Session ID cannot be empty.' : '会话 ID 不能为空。' }
  const workspaceRegistry = safeCtxGet<WorkspaceRegistry>(ctx, 'workspaceRegistry')
  if (workspaceRegistry === undefined) {
    return {
      ok: false,
      error: isEn ? 'Workspace registry service (ctx.workspaceRegistry) is not mounted.' : '当前宿主未挂载工作区注册表（ctx.workspaceRegistry）。',
    }
  }
  try {
    if (pinned) {
      await workspaceRegistry.pinSession(SessionId(cleanId))
      return { ok: true, value: undefined, toast: isEn ? `Pinned session ${cleanId.slice(0, 12)}` : `已置顶会话 ${cleanId.slice(0, 12)}` }
    }
    await workspaceRegistry.unpinSession(SessionId(cleanId))
    return { ok: true, value: undefined, toast: isEn ? `Unpinned session ${cleanId.slice(0, 12)}` : `已取消置顶会话 ${cleanId.slice(0, 12)}` }
  } catch (error) {
    return {
      ok: false,
      error: isEn
        ? `Failed to ${pinned ? 'pin' : 'unpin'} session: ${errorMessageText(error)}`
        : `${pinned ? '置顶' : '取消置顶'}会话失败：${errorMessageText(error)}`,
    }
  }
}

/** Steer or continue a continuable child subagent via `ctx.subagents.prompt` or `ctx.subagents.sendMessage`. */
export async function steerSubagentAction(
  ctx: Context, agent: Agent | undefined, childSessionId: string, text: string, locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  const isEn = locale === 'en-US'
  const cleanChildId = childSessionId.trim()
  const cleanText = text.trim()
  if (cleanChildId.length === 0) return { ok: false, error: isEn ? 'Subagent session ID cannot be empty.' : '子代理会话 ID 不能为空。' }
  if (cleanText.length === 0) return { ok: false, error: isEn ? 'Steering message cannot be empty.' : '发送给子代理的引导消息不能为空。' }
  const subagentsSvc = safeCtxGet<SubagentRuntime>(ctx, 'subagents')
  if (subagentsSvc === undefined) {
    return {
      ok: false,
      error: isEn ? 'Subagent runtime (ctx.subagents) is not mounted.' : '当前宿主未挂载子代理运行时（ctx.subagents）。',
    }
  }
  const signal = new AbortController().signal
  try {
    if (typeof subagentsSvc.prompt === 'function') {
      await subagentsSvc.prompt({
        requestId: brandString<SubagentPromptRequestId>(`tui-sub-${randomUUID()}`),
        childSessionId: SessionId(cleanChildId),
        delivery: 'steer',
        content: [{ type: 'text', text: cleanText }],
      }, signal)
      return {
        ok: true,
        value: undefined,
        toast: isEn ? `Sent steering message to subagent ${cleanChildId.slice(0, 12)}` : `已向子代理 ${cleanChildId.slice(0, 12)} 发送引导指令`,
      }
    }
    if (agent !== undefined && typeof subagentsSvc.sendMessage === 'function') {
      await subagentsSvc.sendMessage(agent, SessionId(cleanChildId), [{ type: 'text', text: cleanText }], { signal })
      return {
        ok: true,
        value: undefined,
        toast: isEn ? `Sent message to subagent ${cleanChildId.slice(0, 12)}` : `已向子代理 ${cleanChildId.slice(0, 12)} 发送消息`,
      }
    }
    return { ok: false, error: isEn ? 'Subagent runtime does not support interactive steering.' : '当前子代理服务不支持交互式消息引导。' }
  } catch (error) {
    return { ok: false, error: isEn ? `Failed to steer subagent: ${errorMessageText(error)}` : `引导子代理失败：${errorMessageText(error)}` }
  }
}

/** Interrupt a running child subagent via `ctx.subagents.interruptByUser`. */
export function interruptSubagentAction(ctx: Context, childSessionId: string, locale: UiLocale = 'zh-CN'): FleetActionOutcome {
  const isEn = locale === 'en-US'
  const cleanChildId = childSessionId.trim()
  if (cleanChildId.length === 0) return { ok: false, error: isEn ? 'Subagent session ID cannot be empty.' : '子代理会话 ID 不能为空。' }
  const subagentsSvc = safeCtxGet<SubagentRuntime>(ctx, 'subagents')
  if (subagentsSvc === undefined || typeof subagentsSvc.interruptByUser !== 'function') {
    return {
      ok: false,
      error: isEn ? 'Subagent interrupt API (ctx.subagents.interruptByUser) is not mounted.' : '当前宿主未挂载子代理中断接口（ctx.subagents.interruptByUser）。',
    }
  }
  try {
    subagentsSvc.interruptByUser(SessionId(cleanChildId))
    return {
      ok: true,
      value: undefined,
      toast: isEn ? `Interrupted subagent ${cleanChildId.slice(0, 12)}` : `已中断子代理 ${cleanChildId.slice(0, 12)}`,
    }
  } catch (error) {
    return { ok: false, error: isEn ? `Failed to interrupt subagent: ${errorMessageText(error)}` : `中断子代理失败：${errorMessageText(error)}` }
  }
}

/** Enable or disable Agent Team mode on the active root session via `ctx.agentTeams.setEnabled`. */
export async function setAgentTeamEnabledAction(
  ctx: Context, agent: Agent | undefined, enabled: boolean, locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  const isEn = locale === 'en-US'
  if (agent === undefined) return { ok: false, error: isEn ? 'No active session.' : '当前无活动会话。' }
  const teamSvc = safeCtxGet<TeamService>(ctx, 'agentTeams')
  if (teamSvc === undefined || typeof teamSvc.setEnabled !== 'function') {
    return {
      ok: false,
      error: isEn ? 'Agent Team service (ctx.agentTeams) is not mounted.' : '当前宿主未挂载 Agent Team 服务（ctx.agentTeams）。',
    }
  }
  try {
    await teamSvc.setEnabled(agent, enabled)
    return {
      ok: true,
      value: undefined,
      toast: isEn
        ? (enabled ? 'Enabled Agent Team mode' : 'Disabled Agent Team mode')
        : (enabled ? '已启用 Agent Team 协作模式' : '已关闭 Agent Team 协作模式'),
    }
  } catch (error) {
    return {
      ok: false,
      error: isEn ? `Failed to toggle Agent Team mode: ${errorMessageText(error)}` : `切换 Agent Team 模式失败：${errorMessageText(error)}`,
    }
  }
}

/** Search configured `ctx.pluginMarket` indexes safely, surfacing index diagnostics. */
export async function searchPluginMarketAction(
  ctx: Context, query: string, locale: UiLocale = 'zh-CN',
): Promise<MarketSearchOutcome> {
  const isEn = locale === 'en-US'
  const marketSvc = safeCtxGet<PluginMarketLike>(ctx, 'pluginMarket')
  if (
    marketSvc === undefined
    || typeof marketSvc.listIndexes !== 'function'
    || (typeof marketSvc.query !== 'function' && typeof marketSvc.search !== 'function')
  ) {
    return {
      ok: false,
      indexes: [],
      error: isEn
        ? 'Plugin market service (ctx.pluginMarket) is not enabled in this profile.'
        : '当前运行配置未启用插件市场服务（ctx.pluginMarket）。',
    }
  }
  try {
    const state = await collectMarketStateSafe(ctx, query, locale)
    if (state.error !== null && state.plugins.length === 0) {
      return {
        ok: false,
        indexes: state.indexes,
        error: isEn ? `Plugin market error: ${state.error}` : `搜索插件市场失败：${state.error}`,
      }
    }
    return { ok: true, value: state.plugins, indexes: state.indexes, marketError: state.error }
  } catch (error) {
    return {
      ok: false,
      indexes: [],
      error: isEn ? `Failed to search plugin market: ${errorMessageText(error)}` : `搜索插件市场失败：${errorMessageText(error)}`,
    }
  }
}

/** Replace configured `ctx.pluginMarket` index URLs via `marketSvc.setIndexes(urls)`. */
export async function setPluginMarketIndexesAction(
  ctx: Context, urls: readonly string[], locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  const isEn = locale === 'en-US'
  const marketSvc = safeCtxGet<PluginMarketLike>(ctx, 'pluginMarket')
  if (marketSvc === undefined || typeof marketSvc.setIndexes !== 'function') {
    return {
      ok: false,
      error: isEn
        ? 'Plugin market service (ctx.pluginMarket.setIndexes) is not available.'
        : '当前运行配置未启用插件市场索引管理（ctx.pluginMarket.setIndexes）。',
    }
  }
  const cleanUrls = urls.map(u => u.trim()).filter(u => u.length > 0)
  try {
    await marketSvc.setIndexes(cleanUrls)
    return {
      ok: true,
      value: undefined,
      toast: isEn ? 'Updated plugin market indexes' : '已更新插件市场索引源',
    }
  } catch (error) {
    return {
      ok: false,
      error: isEn
        ? `Failed to update plugin market indexes: ${errorMessageText(error)}`
        : `更新插件市场索引源失败：${errorMessageText(error)}`,
    }
  }
}

/** Trigger a verb (`dismiss`, `enable`, `create`, etc.) on an `ActionCardRow` via `ctx.actionCards.act`. */
export async function triggerActionCardAction(
  ctx: Context, agent: Agent | undefined, cardId: string, verb: string, locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  if (agent === undefined) return { ok: false, error: '当前无活动会话。' }
  const cleanCardId = cardId.trim()
  const cleanVerb = verb.trim()
  if (cleanCardId.length === 0 || cleanVerb.length === 0) return { ok: false, error: '推荐卡片 ID 与操作动作不能为空。' }
  const svc = safeCtxGet<ActionCardsServiceLike>(ctx, 'actionCards')
  if (svc === undefined || typeof svc.act !== 'function') {
    return { ok: false, error: '当前宿主未挂载推荐卡片服务（ctx.actionCards）。' }
  }
  try {
    const res = await svc.act(agent, cleanCardId, cleanVerb)
    if (isPlainRecord(res) && (res.status === 'refused' || res.status === 'unconfirmed')) {
      const reasonText = typeof res.reason === 'string' ? res.reason : localizeStatusEnum(String(res.status), locale)
      return { ok: false, error: `执行卡片操作失败：${reasonText}` }
    }
    return {
      ok: true,
      value: undefined,
      toast: cleanVerb === 'dismiss' ? '已忽略推荐卡片' : `已执行卡片操作：${localizeStatusEnum(cleanVerb, locale)}`,
    }
  } catch (error) {
    return { ok: false, error: `执行卡片操作失败：${errorMessageText(error)}` }
  }
}

async function listWorkspaceCandidatesFallback(
  workspaceRoot: string, rawQuery: string, signal: AbortSignal,
): Promise<FileReferenceCandidate[]> {
  signal.throwIfAborted()
  const normalizedQuery = rawQuery.replace(/\\/g, '/')
  const cleanRoot = path.resolve(workspaceRoot)
  const lastSlash = normalizedQuery.lastIndexOf('/')
  const dirPrefix = lastSlash >= 0 ? normalizedQuery.slice(0, lastSlash) : ''
  const nameFilter = (lastSlash >= 0 ? normalizedQuery.slice(lastSlash + 1) : normalizedQuery).toLowerCase()
  const targetDir = path.resolve(cleanRoot, dirPrefix.length > 0 ? dirPrefix : '.')
  const relativeToRoot = path.relative(cleanRoot, targetDir)
  if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) return []

  const dirents = await readdir(targetDir, { withFileTypes: true }).catch(() => undefined)
  if (dirents === undefined) return []
  signal.throwIfAborted()

  const allowHidden = nameFilter.startsWith('.')
  const matched: Array<{ candidate: FileReferenceCandidate; startsWithQuery: boolean }> = []
  for (const dirent of dirents) {
    const entryName = dirent.name
    if (IGNORED_FALLBACK_DIRS.has(entryName) || (!allowHidden && entryName.startsWith('.'))) continue
    const lowerName = entryName.toLowerCase()
    if (nameFilter.length > 0 && !lowerName.includes(nameFilter)) continue
    const relPosix = relativeToRoot.length > 0 ? `${relativeToRoot.split(path.sep).join('/')}/${entryName}` : entryName
    const kind: FileReferenceCandidate['kind'] = dirent.isDirectory() ? 'directory' : 'file'
    matched.push({ candidate: { path: relPosix, kind }, startsWithQuery: nameFilter.length === 0 || lowerName.startsWith(nameFilter) })
  }
  matched.sort((a, b) => (
    a.startsWithQuery !== b.startsWithQuery
      ? (a.startsWithQuery ? -1 : 1)
      : (a.candidate.kind !== b.candidate.kind ? (a.candidate.kind === 'directory' ? -1 : 1) : a.candidate.path.localeCompare(b.candidate.path))
  ))
  return matched.slice(0, MAX_FALLBACK_FILE_SUGGESTIONS).map(item => item.candidate)
}

interface SessionReferencesLike {
  listCandidates?: (
    agent: Agent,
    query?: string,
    limit?: number,
    signal?: AbortSignal,
  ) => Promise<ReadonlyArray<{ readonly sessionId: string; readonly label?: string; readonly displayTitle?: string }>>
}

/** Encode a `sessionId` string into an upstream-canonical `dsh-session:<base64url(JSON.stringify(sessionId))>` URI. */
export function encodeCanonicalSessionUri(sessionId: string): string {
  const payload = Buffer.from(JSON.stringify(sessionId), 'utf8').toString('base64url')
  return `dsh-session:${payload}`
}

/** Format a cross-session reference into an upstream-canonical `@[label](dsh-session:...)` Markdown mention. */
export function formatCanonicalSessionMention(sessionId: string, label?: string): string {
  const cleanLabel = (label && label.trim().length > 0 ? label.trim() : sessionId).replace(/[\\\]]/gu, m => `\\${m}`)
  return `@[${cleanLabel}](${encodeCanonicalSessionUri(sessionId)})`
}

/** Query `@file`, `@image`, and `@session:<id>` completion suggestions. */
export async function queryWorkspaceFileMentions(
  ctx: Context, agent: Agent, fallbackCwd: string, line: string, cursorCol: number, signal: AbortSignal,
): Promise<readonly FileMentionSuggestion[]> {
  const clampedCol = Math.max(0, Math.min(line.length, cursorCol))
  const token = activeAtToken(line, clampedCol)
  if (token === undefined) return []

  const isSessionPrefix = token.query.toLowerCase().startsWith('session:')
  const beforeToken = line.slice(0, clampedCol - token.prefix.length)
  const afterCursor = line.slice(clampedCol)
  const suggestions: FileMentionSuggestion[] = []

  if (!isSessionPrefix) {
    const fileRefService = safeCtxGet<FileReferenceService>(ctx, 'fileReferences')
    const candidates = await (
      fileRefService !== undefined && typeof fileRefService.list === 'function'
        ? fileRefService.list(agent, token.query, signal)
        : listWorkspaceCandidatesFallback(agent.session.header.cwd ?? fallbackCwd, token.query, signal)
    ).catch(() => [] as FileReferenceCandidate[])
    if (signal.aborted) return []
    for (const candidate of candidates) {
      const formattedMention = formatFileMention(candidate, token.quoted)
      if (formattedMention === undefined) continue
      const needsSpace = candidate.kind === 'file' && (afterCursor.length === 0 || !/^\s/u.test(afterCursor))
      suggestions.push({ candidate, formattedMention, replacementLine: `${beforeToken}${formattedMention}${needsSpace ? ' ' : ''}${afterCursor}` })
    }
  }

  const sessionRefSvc = safeCtxGet<SessionReferencesLike>(ctx, 'sessionReferenceResolver')
    ?? safeCtxGet<SessionReferencesLike>(ctx, 'sessionReferences')
  if (isSessionPrefix || (sessionRefSvc !== undefined && typeof sessionRefSvc.listCandidates === 'function')) {
    const subQuery = isSessionPrefix ? token.query.slice('session:'.length).trim() : token.query.trim()
    let sessionCandidates: ReadonlyArray<{ readonly sessionId: string; readonly label?: string; readonly displayTitle?: string }> = []
    if (sessionRefSvc !== undefined && typeof sessionRefSvc.listCandidates === 'function') {
      sessionCandidates = await sessionRefSvc.listCandidates(agent, subQuery, 10, signal).catch(() => [])
    } else if (isSessionPrefix) {
      const lowerSub = subQuery.toLowerCase()
      const seenSessionIds = new Set<string>([agent.session.id])
      const fallbackList: Array<{ readonly sessionId: string }> = []
      const sessionQuery = safeCtxGet<SessionQueryEngine>(ctx, 'sessionQuery')
      if (sessionQuery !== undefined && typeof sessionQuery.listSessions === 'function') {
        const records = await sessionQuery.listSessions(signal).catch(() => [])
        for (const rec of records) {
          if (isHiddenSessionOrigin(rec.header)) continue
          const sid = rec.header.id
          if (seenSessionIds.has(sid)) continue
          if (lowerSub.length === 0 || sid.toLowerCase().includes(lowerSub) || (rec.header.cwd?.toLowerCase().includes(lowerSub) ?? false)) {
            seenSessionIds.add(sid)
            fallbackList.push({ sessionId: sid })
            if (fallbackList.length >= 10) break
          }
        }
      }
      if (fallbackList.length < 10 && typeof ctx.sessions?.list === 'function') {
        for (const s of ctx.sessions.list()) {
          if (seenSessionIds.has(s.id) || isHiddenSessionOrigin(s.header)) continue
          if (lowerSub.length === 0 || s.id.toLowerCase().includes(lowerSub)) {
            seenSessionIds.add(s.id)
            fallbackList.push({ sessionId: s.id })
            if (fallbackList.length >= 10) break
          }
        }
      }
      sessionCandidates = fallbackList
    }
    if (!signal.aborted) {
      const needsSpace = afterCursor.length === 0 || !/^\s/u.test(afterCursor)
      for (const cand of sessionCandidates) {
        if (typeof cand.sessionId !== 'string' || cand.sessionId.length === 0) continue
        const mentionPath = `session:${cand.sessionId}`
        const displayLabel = cand.displayTitle !== undefined && cand.displayTitle.trim().length > 0
          ? cand.displayTitle.trim()
          : (cand.label !== undefined && cand.label.trim().length > 0 ? cand.label.trim() : cand.sessionId)
        const formattedMention = `@session:${displayLabel}`
        const canonicalMention = formatCanonicalSessionMention(cand.sessionId, displayLabel)
        suggestions.push({
          candidate: { path: mentionPath, kind: 'file' },
          formattedMention,
          replacementLine: `${beforeToken}${canonicalMention}${needsSpace ? ' ' : ''}${afterCursor}`,
        })
      }
    }
  }

  return suggestions
}

/** Persist one Schemastery plugin config field through `ctx.settings.mutate` (falling back to `ctx.configEditor` for loader-only entries). */
export async function savePluginConfigFieldOnHost(
  ctx: Context, pluginEntryRefsById: ReadonlyMap<string, Entry>, entryId: string, fieldPath: readonly string[], rawValue: unknown,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly missingService?: boolean; readonly error: string }> {
  const configEditor = safeCtxGet<ConfigEditor>(ctx, 'configEditor')
  const settings = safeCtxGet<SettingsForms>(ctx, 'settings')

  let targetEntry = pluginEntryRefsById.get(entryId)
    ?? (configEditor !== undefined && typeof configEditor.entries === 'function'
      ? configEditor.entries().find(item => item.id === entryId || item.options.id === entryId)
      : undefined)
  if (targetEntry === undefined) {
    const loader = safeCtxGet<Loader>(ctx, 'loader')
    if (loader !== undefined && typeof loader.resolve === 'function') targetEntry = safeTry(() => loader.resolve(entryId), undefined)
  }

  if (settings !== undefined && typeof settings.describe === 'function' && typeof settings.mutate === 'function') {
    const candidateNamespaces = new Set<string>([entryId])
    if (targetEntry?.options?.id) candidateNamespaces.add(targetEntry.options.id)
    if (targetEntry?.id) candidateNamespaces.add(targetEntry.id)
    const descriptors = safeTry(() => settings.describe({ redactSecrets: true }), [])
    const matchedDoc = descriptors.find(doc => candidateNamespaces.has(doc.ns))
    if (matchedDoc !== undefined) {
      const op: SettingsPathOp = rawValue === undefined
        ? { op: 'unset', path: [...fieldPath] }
        : { op: 'set', path: [...fieldPath], value: rawValue }
      try {
        await settings.mutate(matchedDoc.ns, [op], matchedDoc.revision)
        return { ok: true }
      } catch (error) {
        const msg = errorMessageText(error)
        const nonVolatileFallback = (msg.includes('is not volatile') || msg.includes('has no volatile fields'))
          && configEditor !== undefined
          && targetEntry !== undefined
        if (!nonVolatileFallback) throw error
      }
    }
  }

  if (configEditor === undefined) {
    return { ok: false, missingService: true, error: '当前宿主未挂载配置编辑器服务（ctx.settings / ctx.configEditor）。' }
  }
  if (targetEntry === undefined) return { ok: false, error: `找不到插件配置项：${entryId}` }
  if (typeof configEditor.edit === 'function') await configEditor.edit(targetEntry, cur => setNestedConfigValue(cur, fieldPath, rawValue))
  else if (typeof configEditor.editRow === 'function') await configEditor.editRow(targetEntry, cur => setNestedConfigValue(cur, fieldPath, rawValue))
  return { ok: true }
}

/** Restart one configured or registered MCP server on `ctx.mcpManager`. */
export async function restartMcpServerAction(
  ctx: Context, name: string, locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  const isEn = locale === 'en-US'
  const clean = name.trim()
  if (clean.length === 0) return { ok: false, error: isEn ? 'MCP server name cannot be empty.' : 'MCP 服务名称不能为空。' }
  const manager = safeCtxGet<McpServerManager>(ctx, 'mcpManager')
  if (manager === undefined || typeof manager.restart !== 'function') {
    return {
      ok: false,
      error: isEn ? 'MCP manager service (ctx.mcpManager) is not mounted.' : '当前宿主未挂载 MCP 管理服务（ctx.mcpManager）。',
    }
  }
  try {
    await manager.restart(clean)
    return {
      ok: true,
      value: undefined,
      toast: isEn ? `Restarted MCP server ${clean}` : `已重启 MCP 服务 ${clean}`,
    }
  } catch (error) {
    return {
      ok: false,
      error: isEn ? `Failed to restart MCP server ${clean}: ${errorMessageText(error)}` : `重启 MCP 服务 ${clean} 失败：${errorMessageText(error)}`,
    }
  }
}

/** Start, cancel, or sign out OAuth authorization for an MCP server on `ctx.mcpManager`. */
export async function authorizeMcpServerAction(
  ctx: Context,
  name: string,
  action: 'start' | 'cancel' | 'signout',
  locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome<{ readonly authorizationUrl?: string }>> {
  const isEn = locale === 'en-US'
  const clean = name.trim()
  if (clean.length === 0) {
    return { ok: false, error: isEn ? 'MCP server name cannot be empty.' : 'MCP 服务名称不能为空。' }
  }
  const manager = safeCtxGet<McpServerManager>(ctx, 'mcpManager')
  if (manager === undefined) {
    return {
      ok: false,
      error: isEn ? 'MCP manager service (ctx.mcpManager) is not mounted.' : '当前宿主未挂载 MCP 管理服务（ctx.mcpManager）。',
    }
  }
  try {
    if (action === 'start') {
      if (typeof manager.startAuthorization !== 'function') {
        return {
          ok: false,
          error: isEn ? 'MCP OAuth authorization is not supported by ctx.mcpManager.' : '当前 MCP 管理服务不支持 OAuth 授权。',
        }
      }
      const attempt = await manager.startAuthorization(clean)
      const listedUrl = safeTry(() => manager.list?.().find(v => v.name === clean)?.authorization?.authorizationUrl, undefined)
      const authorizationUrl = typeof attempt?.authorizationUrl === 'string' && attempt.authorizationUrl.trim().length > 0
        ? attempt.authorizationUrl.trim()
        : listedUrl
      return {
        ok: true,
        value: { ...(authorizationUrl !== undefined ? { authorizationUrl } : {}) },
        toast: isEn ? `Started OAuth authorization for ${clean}` : `已发起 MCP 服务 ${clean} 的 OAuth 授权`,
      }
    }
    if (action === 'cancel') {
      if (typeof manager.cancelAuthorization !== 'function') {
        return {
          ok: false,
          error: isEn ? 'MCP OAuth cancellation is not supported by ctx.mcpManager.' : '当前 MCP 管理服务不支持取消 OAuth 授权。',
        }
      }
      const attemptId = safeTry(() => manager.list?.().find(v => v.name === clean)?.authorization?.id, undefined)
      await (manager.cancelAuthorization as unknown as (serverName: string, id?: unknown) => Promise<void>)(clean, attemptId)
      return {
        ok: true,
        value: {},
        toast: isEn ? `Cancelled OAuth authorization for ${clean}` : `已取消 MCP 服务 ${clean} 的授权流程`,
      }
    }
    if (typeof manager.signOut !== 'function') {
      return {
        ok: false,
        error: isEn ? 'MCP OAuth sign-out is not supported by ctx.mcpManager.' : '当前 MCP 管理服务不支持退出 OAuth 授权。',
      }
    }
    await manager.signOut(clean)
    return {
      ok: true,
      value: {},
      toast: isEn ? `Signed out MCP server ${clean}` : `已退出 MCP 服务 ${clean} 的 OAuth 登录`,
    }
  } catch (error) {
    return {
      ok: false,
      error: isEn
        ? `MCP OAuth operation (${action}) failed for ${clean}: ${errorMessageText(error)}`
        : `MCP 服务 ${clean} 授权操作失败：${errorMessageText(error)}`,
    }
  }
}

/** Enable or disable a plugin bundle with core self-disable protection. */
export async function setPluginBundleEnabledAction(
  ctx: Context, name: string, enabled: boolean, knownBundles: readonly PluginBundleRow[], locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  const isEn = locale === 'en-US'
  const clean = name.trim()
  if (clean.length === 0) return { ok: false, error: isEn ? 'Plugin bundle name cannot be empty.' : '插件包名称不能为空。' }
  if (!enabled) {
    const protectedReason = knownBundles.find(b => b.name === clean)?.protectedReason ?? resolveProtectedBundleReason(clean)
    if (protectedReason !== undefined) return { ok: false, error: protectedReason }
  }
  const pluginManager = safeCtxGet<PluginManager>(ctx, 'pluginManager')
  if (pluginManager === undefined || typeof pluginManager.setBundleEnabled !== 'function') {
    return {
      ok: false,
      error: isEn
        ? 'Plugin manager service (ctx.pluginManager) is not enabled in this profile.'
        : '当前运行配置未启用插件包管理器（ctx.pluginManager）。',
    }
  }
  try {
    const res = await pluginManager.setBundleEnabled(clean, enabled)
    if (res.application === 'failed' || res.error !== undefined) {
      const diag = res.error?.diagnostic ?? res.error?.code ?? (isEn ? 'unknown error' : '未知错误')
      return { ok: false, error: isEn ? `Failed to toggle plugin bundle ${clean}: ${diag}` : `切换插件包 ${clean} 失败：${diag}` }
    }
    const suffix = res.application === 'restart-required' ? (isEn ? ' (restart required)' : '（重启后生效）') : ''
    return {
      ok: true,
      value: undefined,
      toast: isEn
        ? `${enabled ? 'Enabled' : 'Disabled'} plugin bundle ${clean}${suffix}`
        : `${enabled ? '已启用' : '已禁用'}插件包 ${clean}${suffix}`,
    }
  } catch (error) {
    return { ok: false, error: isEn ? `Failed to toggle plugin bundle ${clean}: ${errorMessageText(error)}` : `切换插件包 ${clean} 失败：${errorMessageText(error)}` }
  }
}

/** Install a new plugin bundle into the active profile via `ctx.pluginManager`. */
export async function installPluginBundleAction(
  ctx: Context,
  spec: string,
  options?: { readonly registry?: string; readonly locale?: UiLocale },
): Promise<FleetActionOutcome> {
  const isEn = options?.locale === 'en-US'
  const clean = spec.trim()
  if (clean.length === 0) {
    return {
      ok: false,
      error: isEn
        ? 'Please enter a plugin bundle install spec (npm package, local path, or Git URL).'
        : '请输入要安装的插件包规范（npm 包名、本地路径或 Git 地址）。',
    }
  }
  const pluginManager = safeCtxGet<PluginManager>(ctx, 'pluginManager')
  if (pluginManager === undefined || typeof pluginManager.installBundle !== 'function') {
    return {
      ok: false,
      error: isEn
        ? 'Plugin manager service (ctx.pluginManager) is not enabled in this profile.'
        : '当前运行配置未启用插件包管理器（ctx.pluginManager）。',
    }
  }
  const cleanRegistry = typeof options?.registry === 'string' && options.registry.trim().length > 0
    ? options.registry.trim()
    : undefined
  try {
    const res = await pluginManager.installBundle(clean, {
      enabled: true,
      ...(cleanRegistry !== undefined ? { registry: cleanRegistry as never } : {}),
    })
    if (res.application === 'failed' || res.error !== undefined) {
      const diag = res.error?.diagnostic ?? res.error?.code ?? (isEn ? 'install incomplete' : '安装未完成')
      return {
        ok: false,
        error: isEn ? `Failed to install plugin bundle ${clean}: ${diag}` : `安装插件包 ${clean} 失败：${diag}`,
      }
    }
    return {
      ok: true,
      value: undefined,
      toast: isEn ? `Installed plugin bundle ${res.bundle ?? clean}` : `已安装插件包 ${res.bundle ?? clean}`,
    }
  } catch (error) {
    return {
      ok: false,
      error: isEn
        ? `Failed to install plugin bundle ${clean}: ${errorMessageText(error)}`
        : `安装插件包 ${clean} 失败：${errorMessageText(error)}`,
    }
  }
}

/** Install a plugin market listing row (preserving `row.registry`) or raw install spec string. */
export async function installMarketPluginAction(
  ctx: Context,
  rowOrSpec: PluginMarketRow | string,
  locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  if (typeof rowOrSpec === 'string') {
    return installPluginBundleAction(ctx, rowOrSpec, { locale })
  }
  const spec = rowOrSpec.installSpec.trim().length > 0 ? rowOrSpec.installSpec : rowOrSpec.name
  return installPluginBundleAction(ctx, spec, {
    ...(rowOrSpec.registry !== undefined ? { registry: rowOrSpec.registry } : {}),
    locale,
  })
}

/** Remove an installed plugin bundle with core self-remove protection. */
export async function removePluginBundleAction(
  ctx: Context, name: string, knownBundles: readonly PluginBundleRow[], locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  const isEn = locale === 'en-US'
  const clean = name.trim()
  if (clean.length === 0) return { ok: false, error: isEn ? 'Plugin bundle name cannot be empty.' : '插件包名称不能为空。' }
  const protectedReason = knownBundles.find(b => b.name === clean)?.protectedReason ?? resolveProtectedBundleReason(clean)
  if (protectedReason !== undefined) return { ok: false, error: protectedReason }
  const pluginManager = safeCtxGet<PluginManager>(ctx, 'pluginManager')
  if (pluginManager === undefined || typeof pluginManager.removeBundle !== 'function') {
    return {
      ok: false,
      error: isEn
        ? 'Plugin manager service (ctx.pluginManager) is not enabled in this profile.'
        : '当前运行配置未启用插件包管理器（ctx.pluginManager）。',
    }
  }
  try {
    const res = await pluginManager.removeBundle(clean)
    if (res.application === 'failed' || res.error !== undefined) {
      const diag = res.error?.diagnostic ?? res.error?.code ?? (isEn ? 'operation refused' : '操作被拒绝')
      return { ok: false, error: isEn ? `Failed to remove plugin bundle ${clean}: ${diag}` : `移除插件包 ${clean} 失败：${diag}` }
    }
    return { ok: true, value: undefined, toast: isEn ? `Removed plugin bundle ${clean}` : `已移除插件包 ${clean}` }
  } catch (error) {
    return { ok: false, error: isEn ? `Failed to remove plugin bundle ${clean}: ${errorMessageText(error)}` : `移除插件包 ${clean} 失败：${errorMessageText(error)}` }
  }
}

/** Request termination of a running background job via `ctx.jobs`. */
export function killBackgroundJobAction(
  ctx: Context, sessionId: SessionId | undefined, jobId: string, locale: UiLocale = 'zh-CN',
): FleetActionOutcome {
  const isEn = locale === 'en-US'
  const clean = jobId.trim()
  if (clean.length === 0) return { ok: false, error: isEn ? 'Job ID cannot be empty.' : '任务 ID 不能为空。' }
  const jobsSvc = safeCtxGet<JobRegistry>(ctx, 'jobs')
  if (jobsSvc === undefined || typeof jobsSvc.kill !== 'function') {
    return { ok: false, error: isEn ? 'Background job registry (ctx.jobs) is not mounted.' : '当前宿主未挂载后台任务注册表（ctx.jobs）。' }
  }
  try {
    const res = jobsSvc.kill(JobId(clean), sessionId, isEn ? 'Terminated by TUI user' : 'TUI 用户手动终止')
    return {
      ok: true,
      value: undefined,
      toast: res === 'requested'
        ? (isEn ? `Requested termination of job ${clean}` : `已请求终止后台任务 ${clean}`)
        : (isEn ? `Job ${clean} already settled` : `后台任务 ${clean} 已结束`),
    }
  } catch (error) {
    return { ok: false, error: isEn ? `Failed to terminate background job: ${errorMessageText(error)}` : `终止后台任务失败：${errorMessageText(error)}` }
  }
}

/** Load unified diff hunks for one workspace changed file via `ctx.workspaceChanges`. */
export async function loadWorkspaceFileDiffAction(
  ctx: Context, sessionId: SessionId | undefined, file: WorkspaceChangedFileRow,
): Promise<WorkspaceFileDiffView | null> {
  if (sessionId === undefined) return null
  const changesSvc = safeCtxGet<WorkspaceChanges>(ctx, 'workspaceChanges')
  if (changesSvc === undefined || typeof changesSvc.diff !== 'function') return null
  const rawDiff = await changesSvc.diff(sessionId, file.seq ?? 0, file.index ?? 0, new AbortController().signal).catch(() => undefined)
  if (rawDiff === undefined) return null
  if (rawDiff.kind === 'binary') return { kind: 'binary', path: rawDiff.path, display: rawDiff.display }
  if (rawDiff.kind === 'oversized') return { kind: 'oversized', path: rawDiff.path, display: rawDiff.display }
  return {
    kind: 'text', path: rawDiff.path, display: rawDiff.display, before: rawDiff.before, after: rawDiff.after, coarse: rawDiff.coarse,
    hunks: rawDiff.hunks.map(h => ({ oldStart: h.oldStart, oldLines: h.oldLines, newStart: h.newStart, newLines: h.newLines, lines: [...h.lines] })),
  }
}

/** Import a local DeepSeek chat export ZIP archive into the active workspace. */
export async function importDeepseekChatArchiveAction(
  ctx: Context,
  cwd: string,
  archivePath: string,
  locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  const isEn = locale === 'en-US'
  const cleanPath = archivePath.trim()
  if (cleanPath.length === 0) {
    return {
      ok: false,
      error: isEn
        ? 'Please enter the path to a DeepSeek chat export .zip archive.'
        : '请输入要导入的 DeepSeek 聊天导出 ZIP 文件路径。',
    }
  }
  if (cleanPath.toLowerCase().endsWith('.json')) {
    return {
      ok: false,
      error: isEn
        ? 'Raw .json files cannot be imported directly; DeepSeek v3 .zip export archives (deepseek_data-*.zip) are required.'
        : '不支持直接导入 .json 文件，请提供 DeepSeek v3 导出的 .zip 压缩归档文件（deepseek_data-*.zip）。',
    }
  }
  const absPath = path.resolve(cwd, cleanPath)

  const importSvc = safeCtxGet<DeepseekChatImportService & { importArchive?: (filePath: string) => Promise<{ imported?: number } | void> }>(ctx, 'deepseekChatImport')
  if (importSvc !== undefined && typeof importSvc.importArchive === 'function') {
    try {
      const res = await importSvc.importArchive(absPath)
      const count = isPlainRecord(res) && typeof res.imported === 'number' ? res.imported : undefined
      return {
        ok: true,
        value: undefined,
        toast: count !== undefined
          ? (isEn ? `Imported ${String(count)} historical session(s)` : `已导入 ${String(count)} 个历史会话`)
          : (isEn ? 'Completed chat archive import' : '已完成对话归档导入'),
      }
    } catch (error) {
      const errTxt = errorMessageText(error)
      const zhCatchMsg = /manifest\.json|conversations\.json/i.test(errTxt)
        ? '导入失败：归档中缺少 manifest.json 或 conversations.json 清单文件'
        : /not a zip|invalid zip|end of central directory|corrupt/i.test(errTxt)
          ? '导入失败：文件不是有效的 DeepSeek .zip 导出归档'
          : `导入对话归档失败：${errTxt}`
      return {
        ok: false,
        error: isEn ? `Failed to import chat archive: ${errTxt}` : zhCatchMsg,
      }
    }
  }
  const fileStat = await stat(absPath).catch(() => undefined)
  if (fileStat === undefined || !fileStat.isFile()) {
    return {
      ok: false,
      error: isEn ? `Archive file not found: ${cleanPath}` : `找不到归档文件：${cleanPath}`,
    }
  }

  const workspaceRegistry = safeCtxGet<WorkspaceRegistry>(ctx, 'workspaceRegistry')
  const connection = safeCtxGet<HostConnectionService>(ctx, 'connection')
  if (
    importSvc === undefined || workspaceRegistry === undefined || connection === undefined
    || typeof workspaceRegistry.create !== 'function' || typeof connection.createSharedFetchHandler !== 'function'
  ) {
    return {
      ok: false,
      error: isEn
        ? 'Chat archive import service (deepseekChatImport / workspaceRegistry) is not mounted.'
        : '当前宿主未挂载完整的会话归档导入服务（deepseekChatImport / workspaceRegistry）。',
    }
  }

  try {
    const workspace = await workspaceRegistry.create(cwd)
    const bytes = await readFile(absPath)
    const handler = connection.createSharedFetchHandler('/api')
    const url = `http://127.0.0.1/api/deepseek-chat-import/archive?workspaceId=${encodeURIComponent(workspace.id)}`
    const response = await handler.fetch(
      new Request(url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes }),
      connection.browserPeer,
    )
    const bodyText = await response.text()
    if (response.status >= 400) {
      const detail = bodyText.trim() || (isEn ? 'Request rejected' : '请求被拒绝')
      return {
        ok: false,
        error: isEn
          ? `Failed to import archive (HTTP ${String(response.status)}): ${detail}`
          : `导入归档失败（HTTP ${String(response.status)}）：${detail}`,
      }
    }
    const parsedLines = bodyText
      .split('\n')
      .map((l: string) => l.trim())
      .filter((l: string) => l.length > 0)
      .map((l: string) => safeTry(() => JSON.parse(l) as unknown, undefined))
      .filter((item): item is Record<string, unknown> => isPlainRecord(item))

    let outcomeRecord: Record<string, unknown> | undefined
    for (let i = parsedLines.length - 1; i >= 0; i -= 1) {
      if (parsedLines[i]?.type === 'outcome') {
        outcomeRecord = parsedLines[i]
        break
      }
    }
    const lastJson = outcomeRecord ?? parsedLines[parsedLines.length - 1]
    if (lastJson === undefined) {
      return {
        ok: false,
        error: isEn ? 'Archive import failed without an outcome payload.' : '导入归档失败：未收到有效的导入结果响应。',
      }
    }

    if (lastJson.type === 'outcome') {
      const outcome = isPlainRecord(lastJson.outcome) ? lastJson.outcome : undefined
      if (outcome?.ok !== true) {
        const errObj = isPlainRecord(outcome?.error) ? outcome.error : undefined
        const reason = typeof errObj?.reason === 'string' ? errObj.reason : undefined
        const rawMsg = typeof errObj?.message === 'string' && errObj.message.trim().length > 0
          ? errObj.message.trim()
          : (reason ?? (isEn ? 'Invalid DeepSeek .zip export archive' : '归档解析失败，请提供 DeepSeek v3 .zip 导出归档'))
        const zhMsg = /manifest\.json|conversations\.json/i.test(rawMsg)
          ? '导入失败：归档中缺少 manifest.json 或 conversations.json 清单文件'
          : /not a zip|invalid zip|end of central directory|corrupt/i.test(rawMsg)
            ? '导入失败：文件不是有效的 DeepSeek .zip 导出归档'
            : `导入归档失败：${rawMsg}`
        return {
          ok: false,
          error: isEn ? `Failed to import archive: ${rawMsg}` : zhMsg,
        }
      }
      const val = isPlainRecord(outcome.value) ? outcome.value : undefined
      const count = Array.isArray(val?.sessionIds)
        ? val.sessionIds.length
        : (typeof val?.imported === 'number' ? val.imported : undefined)
      return {
        ok: true,
        value: undefined,
        toast: count !== undefined
          ? (isEn ? `Imported ${String(count)} historical session(s)` : `已导入 ${String(count)} 个历史会话`)
          : (isEn ? 'Completed chat archive import' : '已完成对话归档导入'),
      }
    }

    if (lastJson.ok === false) {
      const msg = typeof lastJson.message === 'string'
        ? lastJson.message
        : String(lastJson.reason ?? (isEn ? 'Archive parse failed' : '归档解析失败'))
      return {
        ok: false,
        error: isEn ? `Failed to import archive: ${msg}` : `导入归档失败：${msg}`,
      }
    }
    const legacyCount = isPlainRecord(lastJson.result) && typeof lastJson.result.imported === 'number'
      ? lastJson.result.imported
      : undefined
    return {
      ok: true,
      value: undefined,
      toast: legacyCount !== undefined
        ? (isEn ? `Imported ${String(legacyCount)} historical session(s)` : `已导入 ${String(legacyCount)} 个历史会话`)
        : (isEn ? 'Completed chat archive import' : '已完成对话归档导入'),
    }
  } catch (error) {
    return {
      ok: false,
      error: isEn ? `Failed to import chat archive: ${errorMessageText(error)}` : `导入对话归档失败：${errorMessageText(error)}`,
    }
  }
}

/** Pause or resume (including `paused`, `blocked`, or `disarmed`) the current session Goal via `ctx.goals`. */
export function pauseResumeGoalAction(
  ctx: Context,
  agent: Agent | undefined,
  projections: Readonly<Record<string, unknown>>,
  action: 'pause' | 'resume',
  locale: UiLocale = 'zh-CN',
): FleetActionOutcome {
  const isEn = locale === 'en-US'
  if (agent === undefined) return { ok: false, error: isEn ? 'No active session.' : '当前无活动会话。' }
  const goalsSvc = safeCtxGet<GoalService>(ctx, 'goals')
  if (goalsSvc === undefined) {
    return { ok: false, error: isEn ? 'Goal service (ctx.goals) is not mounted.' : '当前宿主未挂载目标服务（ctx.goals）。' }
  }
  const active = collectActiveGoal(ctx, agent, projections)
  if (active === null) {
    return { ok: false, error: isEn ? 'No active goal in current session.' : '当前会话尚无活动目标。' }
  }
  const ref = { id: brandString<Parameters<GoalService['pause']>[1]['id']>(active.id), revision: active.revision }
  try {
    if (action === 'pause') {
      goalsSvc.pause(agent, ref)
      return { ok: true, value: undefined, toast: isEn ? 'Paused active goal' : '已暂停当前目标' }
    }
    if (active.phase === 'complete') {
      return { ok: false, error: isEn ? 'Completed goals cannot be resumed.' : '已完成的目标无法恢复，请创建新目标。' }
    }
    goalsSvc.resume(agent, ref)
    return { ok: true, value: undefined, toast: isEn ? 'Resumed session goal' : '已恢复当前目标' }
  } catch (error) {
    return {
      ok: false,
      error: isEn
        ? `Failed to ${action} goal: ${errorMessageText(error)}`
        : `${action === 'pause' ? '暂停' : '恢复'}目标失败：${errorMessageText(error)}`,
    }
  }
}

/** Pause, resume, or delete a scheduled task via `ctx.schedule`. */
export async function manageScheduleTaskAction(
  ctx: Context, actorSessionId: SessionId | undefined, action: 'pause' | 'resume' | 'delete', id: string, locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome> {
  const isEn = locale === 'en-US'
  const cleanId = id.trim()
  if (cleanId.length === 0) return { ok: false, error: isEn ? 'Schedule ID cannot be empty.' : '定时任务 ID 不能为空。' }
  const scheduleSvc = safeCtxGet<ScheduleService>(ctx, 'schedule')
  if (scheduleSvc === undefined || typeof scheduleSvc.edit !== 'function') {
    return { ok: false, error: isEn ? 'Schedule service (ctx.schedule) is not mounted.' : '当前宿主未挂载定时任务服务（ctx.schedule）。' }
  }
  try {
    const req = action === 'delete'
      ? ({ id: ScheduleId(cleanId), action: 'delete' } as const)
      : ({ id: ScheduleId(cleanId), action: 'update', patch: { active: action === 'resume' } } as const)
    const res = await scheduleSvc.edit(req, actorSessionId)
    if ('code' in res) {
      return { ok: false, error: isEn ? `Schedule operation failed: ${res.code}` : `操作定时任务失败：${res.code}` }
    }
    const verb = isEn
      ? (action === 'delete' ? 'Deleted' : (action === 'pause' ? 'Paused' : 'Resumed'))
      : (action === 'delete' ? '已删除' : (action === 'pause' ? '已暂停' : '已恢复'))
    return {
      ok: true,
      value: undefined,
      toast: isEn ? `${verb} schedule ${cleanId}` : `${verb}定时任务 ${cleanId}`,
    }
  } catch (error) {
    return { ok: false, error: isEn ? `Schedule operation failed: ${errorMessageText(error)}` : `操作定时任务失败：${errorMessageText(error)}` }
  }
}

/** Submit thumbs-up / thumbs-down feedback on the latest committed assistant message via `ctx.messageFeedback`. */
export async function submitMessageFeedbackAction(
  ctx: Context,
  session: Session | undefined,
  rating: 'up' | 'down',
  note?: string,
  locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome<string>> {
  const isEn = locale === 'en-US'
  if (session === undefined) return { ok: false, error: isEn ? 'No active session.' : '当前无活动会话。' }
  const cleanNote = note !== undefined && note.trim().length > 0 ? note.trim() : undefined
  if (cleanNote !== undefined && Buffer.byteLength(cleanNote, 'utf8') > 8192) {
    return {
      ok: false,
      error: isEn ? 'Feedback note exceeds 8192 bytes' : '反馈备注不能超过 8192 字节',
    }
  }
  const feedbackSvc = safeCtxGet<MessageFeedbackService>(ctx, 'messageFeedback')
  if (feedbackSvc === undefined || typeof feedbackSvc.put !== 'function') {
    return {
      ok: false,
      error: isEn
        ? 'Message feedback service (ctx.messageFeedback) is not mounted.'
        : '当前宿主未挂载消息反馈服务（ctx.messageFeedback）。',
    }
  }
  const events = await session.readEvents().catch(() => [])
  let targetMessageId: MessageId | undefined
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (ev?.type === 'assistant/message') { targetMessageId = ev.data.message.id; break }
  }
  if (targetMessageId === undefined) {
    return {
      ok: false,
      error: isEn ? 'No completed assistant reply available to rate.' : '当前会话尚无已完成的助手回复可评价。',
    }
  }
  try {
    const listed = typeof feedbackSvc.list === 'function' ? await feedbackSvc.list({ sessionId: session.id }).catch(() => undefined) : undefined
    const existing = listed?.ok === true ? listed.value.items.find(it => it.messageId === targetMessageId) : undefined
    const mappedRating: MessageFeedbackRating = rating === 'up' ? 'positive' : 'negative'
    const res = await feedbackSvc.put({
      sessionId: session.id, messageId: targetMessageId, rating: mappedRating,
      ...(cleanNote !== undefined ? { note: cleanNote } : {}), ifVersion: existing?.version ?? null,
    })
    if (res.ok) {
      return {
        ok: true,
        value: String(targetMessageId),
        toast: isEn ? 'Submitted message feedback' : '已提交消息反馈',
      }
    }
    const rawCode = String(res.error.code ?? '')
    if (rawCode === 'note-too-large' || rawCode.toLowerCase().includes('note-too-large') || rawCode.toLowerCase().includes('too_large')) {
      return {
        ok: false,
        error: isEn ? 'Feedback note exceeds 8192 bytes' : '反馈备注不能超过 8192 字节',
      }
    }
    return {
      ok: false,
      error: isEn ? `Failed to submit feedback: ${rawCode}` : `提交消息反馈失败：${rawCode}`,
    }
  } catch (error) {
    const msg = errorMessageText(error)
    if (msg.includes('note-too-large')) {
      return {
        ok: false,
        error: isEn ? 'Feedback note exceeds 8192 bytes' : '反馈备注不能超过 8192 字节',
      }
    }
    return {
      ok: false,
      error: isEn ? `Failed to submit feedback: ${msg}` : `提交消息反馈失败：${msg}`,
    }
  }
}

/** Read effective session collaboration mode from `ctx.planMode` or `projections.plan`. */
export function resolveEffectiveCollaborationMode(
  ctx: Context,
  agent: Agent | undefined,
  projections: Readonly<Record<string, unknown>>,
  nonPlanMode: PromptDeliveryMode,
  localFallbackMode?: CollaborationMode,
): CollaborationMode {
  if (agent !== undefined) {
    const planSvc = safeCtxGet<PlanModeController>(ctx, 'planMode')
    const planState = planSvc !== undefined && typeof planSvc.get === 'function' ? safeTry(() => planSvc.get(agent), undefined) : undefined
    if (planState !== undefined) return (planState.pending ?? planState.active) ? 'plan' : nonPlanMode
  }
  if (isPlainRecord(projections.plan) && (typeof projections.plan.active === 'boolean' || typeof projections.plan.pending === 'boolean')) {
    return (projections.plan.active === true || projections.plan.pending === true) ? 'plan' : nonPlanMode
  }
  return localFallbackMode ?? nonPlanMode
}

/** Synchronize `ctx.planMode` when switching `CollaborationMode` (`followup` | `steer` | `plan`). */
export function applyCollaborationModeToHost(ctx: Context, agent: Agent | undefined, mode: CollaborationMode): void {
  if (agent === undefined) return
  const planSvc = safeCtxGet<PlanModeController>(ctx, 'planMode')
  if (planSvc !== undefined && typeof planSvc.set === 'function') safeTry(() => planSvc.set(agent, mode === 'plan'), 'noop')
}

function filterVisibleReasoningEfforts(
  _providerId: string,
  rawReasoning: unknown,
): { readonly efforts: readonly string[]; readonly defaultEffort?: string; readonly hasDefaultEffort: boolean } {
  if (!isPlainRecord(rawReasoning)) {
    return { efforts: [], hasDefaultEffort: false }
  }
  const rawEffortsList = Array.isArray(rawReasoning.efforts)
    ? rawReasoning.efforts
    : (Array.isArray(rawReasoning.supportedEfforts) ? rawReasoning.supportedEfforts : undefined)
  if (rawEffortsList === undefined) {
    return { efforts: [], hasDefaultEffort: false }
  }
  const rawDefault = rawReasoning.defaultEffort !== undefined && rawReasoning.defaultEffort !== null
    ? String(rawReasoning.defaultEffort)
    : undefined
  const visible: string[] = []
  for (const item of rawEffortsList) {
    const effId = typeof item === 'string'
      ? item.trim()
      : (isPlainRecord(item) && item.id !== undefined ? String(item.id).trim() : '')
    if (effId.length === 0) continue
    if (!visible.includes(effId)) visible.push(effId)
  }
  const defaultEffort = rawDefault !== undefined && visible.includes(rawDefault) ? rawDefault : undefined
  return {
    efforts: visible,
    ...(defaultEffort !== undefined ? { defaultEffort } : {}),
    hasDefaultEffort: defaultEffort !== undefined,
  }
}

function normalizeModelBadge(rawBadge: unknown, locale: UiLocale): ModelBadgeView | undefined {
  if (typeof rawBadge === 'string') {
    const text = rawBadge.trim()
    return text.length > 0 ? { text } : undefined
  }
  if (!isPlainRecord(rawBadge)) return undefined
  const text = localizeManifestField(rawBadge.text ?? rawBadge.label, locale)
  if (text === undefined || text.length === 0) return undefined
  const tone = typeof rawBadge.tone === 'string' && rawBadge.tone.trim().length > 0
    ? rawBadge.tone.trim()
    : undefined
  return { text, ...(tone !== undefined ? { tone } : {}) }
}

/** Inspect resolved model capabilities (`efforts`, `defaultEffort`, `hasDefaultEffort`, `contextWindow`, `supportsVision`). */
export async function inspectModelCapabilities(
  ctx: Context, provider: string, model: string,
): Promise<{
  readonly efforts: readonly string[]
  readonly defaultEffort?: string
  readonly hasDefaultEffort?: boolean
  readonly contextWindow?: number
  readonly supportsVision?: boolean
}> {
  if (provider.length === 0 || model.length === 0) return { efforts: [], hasDefaultEffort: false }
  const llm = safeCtxGet<LlmRuntime>(ctx, 'llm')
  if (llm === undefined || typeof llm.resolveModelInfo !== 'function') return { efforts: [], hasDefaultEffort: false }
  let resolved: Awaited<ReturnType<LlmRuntime['resolveModelInfo']>> | undefined = undefined
  try {
    resolved = await llm.resolveModelInfo(provider, model)
  } catch {
    resolved = undefined
  }
  if (resolved === undefined) return { efforts: [], hasDefaultEffort: false }
  const reasoningInfo = filterVisibleReasoningEfforts(provider, resolved.reasoning)
  const contextWindow = resolved.context?.contextWindow
  const supportsVision = Array.isArray(resolved.inputModalities) ? resolved.inputModalities.includes('image') : undefined
  return {
    efforts: reasoningInfo.efforts,
    ...(reasoningInfo.defaultEffort !== undefined ? { defaultEffort: reasoningInfo.defaultEffort } : {}),
    hasDefaultEffort: reasoningInfo.hasDefaultEffort,
    ...(typeof contextWindow === 'number' && contextWindow > 0 ? { contextWindow } : {}),
    ...(supportsVision !== undefined ? { supportsVision } : {}),
  }
}

/**
 * Discover currently routable models, provider catalog load failures, active routability, and badge
 * directly from `ctx.modelController.catalog()` (falling back to `ctx.llm` only when unmounted),
 * with zero pre-seeded or fabricated models on keyless cold boot.
 */
export async function collectModelCatalogResult(
  ctx: Context,
  activeSelection: ModelSelection | undefined,
  fallbackProvider: string = '',
  fallbackModel: string = '',
  isAccountSignedIn: boolean = false,
  locale: UiLocale = 'zh-CN',
): Promise<CollectedModelCatalogResult> {
  const defaultSel = safeCtxGet<AgentDefaultModelConfig>(ctx, 'agentDefaultModel')?.currentSelection()
  const currentProvider = activeSelection?.provider || fallbackProvider || defaultSel?.provider || ''
  const currentModel = activeSelection?.model || fallbackModel || defaultSel?.model || ''
  const llm = safeCtxGet<LlmRuntime>(ctx, 'llm')
  const modelController = safeCtxGet<ModelController>(ctx, 'modelController')

  const ordered = new Map<string, ModelOption>()
  const failures: ModelCatalogFailureView[] = []

  const recordCatalogModel = async (
    providerId: string,
    rawProviderName: string | undefined,
    entry: Record<string, unknown>,
  ): Promise<void> => {
    const modelId = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (providerId.length === 0 || modelId.length === 0) return

    let resolved: Awaited<ReturnType<LlmRuntime['resolveModelInfo']>> | undefined = undefined
    if (llm !== undefined && typeof llm.resolveModelInfo === 'function') {
      try {
        resolved = await llm.resolveModelInfo(providerId, modelId)
      } catch {
        resolved = undefined
      }
    }
    const reasoningInfo = filterVisibleReasoningEfforts(providerId, resolved?.reasoning ?? entry.reasoning)
    const contextWindow = typeof resolved?.context?.contextWindow === 'number' && resolved.context.contextWindow > 0
      ? resolved.context.contextWindow
      : undefined
    const supportsVision = Array.isArray(resolved?.inputModalities)
      ? resolved.inputModalities.includes('image')
      : (Array.isArray(entry.inputModalities) ? entry.inputModalities.includes('image') : undefined)
    const badge = normalizeModelBadge(entry.badge ?? (isPlainRecord(resolved) ? resolved.badge : undefined), locale)
    const description = localizeManifestField(entry.description ?? (isPlainRecord(resolved) ? resolved.description : undefined), locale)
    const rawModelName = typeof entry.name === 'string' && entry.name.trim().length > 0 ? entry.name.trim() : undefined
    const providerLabel = resolveProviderLabel(providerId, rawProviderName, locale)
    const displayName = buildModelDisplayName(modelId, rawModelName)
    const variants = extractModelVariants(modelId, entry)
    const id = `${providerId}/${modelId}`
    const key = `${providerId}::${modelId}`

    ordered.set(key, {
      id,
      provider: providerId,
      providerId,
      providerLabel,
      model: modelId,
      modelId,
      displayName,
      label: displayName,
      variants,
      effortLevels: reasoningInfo.efforts,
      ...(reasoningInfo.efforts.length > 0 ? { reasoningEfforts: reasoningInfo.efforts } : {}),
      ...(reasoningInfo.defaultEffort !== undefined ? { defaultEffort: reasoningInfo.defaultEffort } : {}),
      hasDefaultEffort: reasoningInfo.hasDefaultEffort,
      ...(supportsVision !== undefined ? { supportsVision } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(badge !== undefined ? { badge } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(providerId === 'deepseek-account' && !isAccountSignedIn ? { requiresSignIn: true } : {}),
      routable: true,
      isCurrent: providerId === currentProvider && modelId === currentModel,
    })
  }

  if (modelController !== undefined && typeof modelController.catalog === 'function') {
    let catalog: Awaited<ReturnType<ModelController['catalog']>> | undefined
    try {
      catalog = await modelController.catalog()
    } catch (error) {
      failures.push({
        providerId: 'catalog',
        providerName: 'Model Catalog',
        message: errorMessageText(error),
      })
    }
    if (catalog !== undefined) {
      for (const fail of Array.isArray(catalog.failures) ? catalog.failures : []) {
        if (!isPlainRecord(fail)) continue
        const pid = typeof fail.id === 'string' ? fail.id : (typeof fail.providerId === 'string' ? fail.providerId : '')
        const rawPName = typeof fail.name === 'string' ? fail.name : (typeof fail.providerName === 'string' ? fail.providerName : undefined)
        const msg = typeof fail.message === 'string'
          ? fail.message
          : (typeof fail.error === 'string' ? fail.error : 'Failed to load provider catalog')
        if (pid.length > 0) {
          failures.push({
            providerId: pid,
            providerName: resolveProviderLabel(pid, rawPName, locale),
            message: msg,
          })
        }
      }
      const orderedGroups = orderModelProviders(Array.isArray(catalog.groups) ? catalog.groups : [])
      for (const group of orderedGroups) {
        if (!isPlainRecord(group) || typeof group.id !== 'string' || !Array.isArray(group.models) || group.models.length === 0) {
          continue
        }
        const rawGroupName = typeof group.name === 'string' && group.name.trim().length > 0 ? group.name.trim() : undefined
        for (const entry of group.models) {
          if (isPlainRecord(entry)) {
            await recordCatalogModel(group.id, rawGroupName, entry)
          }
        }
      }
    }
  } else if (llm !== undefined && typeof llm.listProviders === 'function' && typeof llm.listModels === 'function') {
    const orderedProviders = orderModelProviders(safeTry(() => llm.listProviders(), []))
    for (const prov of orderedProviders) {
      const rawProviderName = extractRawProviderLabel(prov)
      let listed: readonly unknown[]
      try {
        listed = await llm.listModels(prov.id)
      } catch (error) {
        failures.push({
          providerId: prov.id,
          providerName: resolveProviderLabel(prov.id, rawProviderName, locale),
          message: errorMessageText(error),
        })
        continue
      }
      if (!Array.isArray(listed) || listed.length === 0) continue
      for (const entry of listed) {
        if (!isPlainRecord(entry)) continue
        const routeProvider = typeof entry.provider === 'string' && entry.provider.trim().length > 0
          ? entry.provider.trim()
          : prov.id
        await recordCatalogModel(
          routeProvider,
          routeProvider === prov.id ? rawProviderName : undefined,
          entry,
        )
      }
    }
  }

  const models = [...ordered.values()].map(item => ({
    ...item,
    isCurrent: item.provider === currentProvider && item.model === currentModel,
  }))
  const activeMatch = currentProvider.length > 0 && currentModel.length > 0
    ? models.find(item => item.provider === currentProvider && item.model === currentModel)
    : undefined

  return {
    models,
    failures,
    currentModelRoutable: activeMatch !== undefined && activeMatch.routable !== false,
    modelBadge: activeMatch?.badge ?? null,
  }
}

/** Build the ordered selectable model catalog preserving structured hierarchy fields and unclipped variants. */
export async function collectAvailableModelOptions(
  ctx: Context,
  activeSelection: ModelSelection | undefined,
  fallbackProvider: string = '',
  fallbackModel: string = '',
  isAccountSignedIn: boolean = false,
  locale: UiLocale = 'zh-CN',
): Promise<ModelOption[]> {
  const result = await collectModelCatalogResult(
    ctx,
    activeSelection,
    fallbackProvider,
    fallbackModel,
    isAccountSignedIn,
    locale,
  )
  return result.models
}

/** Validate and explicitly set reasoning effort for the active model, persisting via `ctx.agentDefaultModel.saveSelection`. */
export async function setModelReasoningEffort(
  ctx: Context,
  agent: Agent | undefined,
  provider: string,
  model: string,
  targetEffort: string | null,
  locale: UiLocale = 'zh-CN',
): Promise<
  | { readonly ok: true; readonly efforts: readonly string[]; readonly nextEffort: string | null; readonly toast: string }
  | { readonly ok: false; readonly efforts: readonly string[]; readonly error: string }
> {
  const cleanProvider = provider.trim()
  const cleanModel = model.trim()
  if (agent === undefined || cleanProvider.length === 0 || cleanModel.length === 0) {
    return {
      ok: false,
      efforts: [],
      error: locale === 'en-US' ? 'No active model is selected.' : '当前尚未选择可用模型。',
    }
  }
  const caps = await inspectModelCapabilities(ctx, cleanProvider, cleanModel)
  if (caps.efforts.length === 0) {
    return {
      ok: false,
      efforts: [],
      error: locale === 'en-US'
        ? 'Current model does not provide reasoning effort levels.'
        : '当前模型不支持设置推理强度。',
    }
  }

  let nextEffort: string | null
  if (targetEffort === null || targetEffort.trim().length === 0) {
    nextEffort = caps.defaultEffort ?? null
  } else {
    const cleanTarget = targetEffort.trim()
    const matched = caps.efforts.find(e => e.toLowerCase() === cleanTarget.toLowerCase())
    if (matched !== undefined) {
      nextEffort = matched
    } else if (cleanTarget.toLowerCase() === 'default') {
      nextEffort = caps.defaultEffort ?? null
    } else {
      return {
        ok: false,
        efforts: caps.efforts,
        error: locale === 'en-US'
          ? `Unsupported reasoning effort "${cleanTarget}" (available: ${caps.efforts.join(', ')}).`
          : `不支持的推理强度 "${cleanTarget}"（当前模型可选：${caps.efforts.join(', ')}）。`,
      }
    }
  }

  const nextSelection: ModelSelection = {
    provider: cleanProvider,
    model: cleanModel,
    ...(nextEffort !== null ? { reasoningEffort: brandString<ReasoningEffortId>(nextEffort) } : {}),
  }
  agent.model.select(nextSelection)
  const defaultModelSvc = safeCtxGet<AgentDefaultModelConfig>(ctx, 'agentDefaultModel')
  if (defaultModelSvc !== undefined && typeof defaultModelSvc.saveSelection === 'function') {
    try { await defaultModelSvc.saveSelection(nextSelection) } catch { /* ignore */ }
  }
  const displayEffort = nextEffort ?? 'default'
  const localizedEffort = localizeStatusEnum(displayEffort, locale)
  return {
    ok: true,
    efforts: caps.efforts,
    nextEffort,
    toast: locale === 'en-US'
      ? `Reasoning effort switched to ${displayEffort}`
      : `推理强度已切换为${localizedEffort}`,
  }
}

/** Cycle reasoning effort for the active model via `ctx.llm.resolveModelInfo` and `agent.model.select`. */
export async function cycleModelReasoningEffort(
  ctx: Context,
  agent: Agent | undefined,
  provider: string,
  model: string,
  currentEffort: string | null | undefined,
  locale: UiLocale = 'zh-CN',
): Promise<{ readonly efforts: readonly string[]; readonly nextEffort: string | null; readonly toast: string }> {
  const cleanProvider = provider.trim()
  const cleanModel = model.trim()
  const caps = await inspectModelCapabilities(ctx, cleanProvider, cleanModel)
  if (caps.efforts.length === 0 || agent === undefined || cleanProvider.length === 0 || cleanModel.length === 0) {
    return {
      efforts: [],
      nextEffort: null,
      toast: locale === 'en-US' ? 'Current model does not support reasoning effort switching' : '当前模型不支持切换推理强度',
    }
  }
  const activeEffort = String(agent.model.current()?.reasoningEffort ?? currentEffort ?? caps.defaultEffort ?? '').toLowerCase()
  const curIdx = caps.efforts.findIndex(item => item.toLowerCase() === activeEffort)
  const nextEffort = caps.efforts[(curIdx + 1) % caps.efforts.length] ?? caps.efforts[0] ?? null
  if (nextEffort === null) {
    return {
      efforts: caps.efforts,
      nextEffort: null,
      toast: locale === 'en-US' ? 'Current model does not support reasoning effort switching' : '当前模型不支持切换推理强度',
    }
  }

  const nextSelection: ModelSelection = {
    provider: cleanProvider,
    model: cleanModel,
    reasoningEffort: brandString<ReasoningEffortId>(nextEffort),
  }
  agent.model.select(nextSelection)
  const defaultModelSvc = safeCtxGet<AgentDefaultModelConfig>(ctx, 'agentDefaultModel')
  if (defaultModelSvc !== undefined && typeof defaultModelSvc.saveSelection === 'function') {
    try { await defaultModelSvc.saveSelection(nextSelection) } catch { /* ignore */ }
  }
  const localizedEffort = localizeStatusEnum(nextEffort, locale)
  return {
    efforts: caps.efforts,
    nextEffort,
    toast: locale === 'en-US' ? `Reasoning effort switched to ${nextEffort}` : `推理强度已切换为${localizedEffort}`,
  }
}

/** Discover registered Agent Presets with graceful `'default'` fallback when `0` definitions exist. */
export async function discoverAgentPresets(
  ctx: Context, agent: Agent | undefined,
): Promise<{ readonly activePreset: string; readonly availablePresets: readonly string[] }> {
  const presetsSvc = safeCtxGet<AgentPresetRegistry>(ctx, 'agentPresets')
  if (presetsSvc === undefined || typeof presetsSvc.list !== 'function') return { activePreset: 'default', availablePresets: [] }
  const usable = (await presetsSvc.list().catch(() => [])).filter(p => p.broken === undefined).map(p => p.id)
  if (usable.length === 0) return { activePreset: 'default', availablePresets: [] }
  const composed = agent !== undefined && typeof presetsSvc.composedPreset === 'function' ? safeTry(() => presetsSvc.composedPreset(agent.ctx), undefined) : undefined
  const recorded = agent !== undefined && typeof presetsSvc.presetForSession === 'function' ? safeTry(() => presetsSvc.presetForSession(agent.session), null) : null
  return { activePreset: composed ?? recorded ?? presetsSvc.defaultId ?? usable[0] ?? 'default', availablePresets: usable }
}

/** Select an Agent Preset on `ctx.agentPresets`, rejecting unknown/non-default presets honestly. */
export async function selectAgentPresetAction(
  ctx: Context,
  agent: Agent | undefined,
  presetName: string,
  locale: UiLocale = 'zh-CN',
): Promise<FleetActionOutcome<string>> {
  const isEn = locale === 'en-US'
  const clean = presetName.trim()
  if (clean.length === 0) {
    return { ok: false, error: isEn ? 'Preset name cannot be empty.' : '预设名称不能为空。' }
  }
  if (agent === undefined) {
    return { ok: false, error: isEn ? 'No active session.' : '当前无活动会话。' }
  }
  const presetsSvc = safeCtxGet<AgentPresetRegistry>(ctx, 'agentPresets')
  if (presetsSvc === undefined || typeof presetsSvc.list !== 'function') {
    if (clean.toLowerCase() === 'default') {
      return {
        ok: true,
        value: 'default',
        toast: isEn ? 'Using default host preset' : `当前使用宿主${localizeStatusEnum('default', 'zh-CN')}预设`,
      }
    }
    return {
      ok: false,
      error: isEn
        ? 'Agent presets are not enabled or none are registered in this profile.'
        : '当前配置未启用或未注册任何 Agent 预设。',
    }
  }
  const declared = await presetsSvc.list().catch(() => [])
  if (declared.length === 0) {
    if (clean.toLowerCase() === 'default') {
      return {
        ok: true,
        value: 'default',
        toast: isEn ? 'Using default host preset' : '当前未定义额外 Agent 预设，已保持宿主默认配置',
      }
    }
    return {
      ok: false,
      error: isEn
        ? 'Agent presets are not enabled or none are registered in this profile.'
        : '当前配置未启用或未注册任何 Agent 预设。',
    }
  }
  const matched = declared.find(p => p.id === clean)
  if (matched === undefined) {
    const availableIds = declared.map(p => p.id).join(', ')
    return {
      ok: false,
      error: isEn
        ? `Unknown agent preset "${clean}" (available: ${availableIds}).`
        : `未知的 Agent 预设 "${clean}"（可选：${availableIds}）。`,
    }
  }
  if (matched.broken !== undefined) {
    return {
      ok: false,
      error: isEn
        ? `Agent preset "${clean}" is broken: ${matched.broken}`
        : `Agent 预设 "${clean}" 不可用：${matched.broken}`,
    }
  }
  if (typeof presetsSvc.select !== 'function') {
    return {
      ok: false,
      error: isEn ? 'Agent preset registry does not support dynamic switching.' : '当前 Agent 预设注册表不支持动态切换。',
    }
  }
  try {
    const selected = await presetsSvc.select(agent, clean)
    return {
      ok: true,
      value: selected,
      toast: isEn
        ? `Switched agent preset to ${selected}`
        : `已切换 Agent 预设为 ${localizeStatusEnum(selected, 'zh-CN')}`,
    }
  } catch (error) {
    return {
      ok: false,
      error: isEn
        ? `Failed to switch agent preset: ${errorMessageText(error)}`
        : `切换 Agent 预设失败：${errorMessageText(error)}`,
    }
  }
}
