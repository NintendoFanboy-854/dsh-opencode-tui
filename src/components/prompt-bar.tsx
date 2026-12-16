/**
 * Layer 3 (`components`): OpenCode SplitBorder surface-shaded prompt input bar with left `┃` / `╹`
 * directional mode accent bar, floating `position="absolute"` `/` & `@` autocomplete popup with
 * 0 header bar and 1-cell `┃` selection rail, conditional 1-row `GoalBar`, interactive `@image` / `@file`
 * attachment rail, `Up`/`Down` history recall, `!command` shell mode, persistent in-place error line,
 * quiet internal 1-row metadata strip, and external 1-row Home/Session hint & status bar.
 */

import { activeAtToken } from '@deepseek-ai/dsh-file-reference'
import {
  TextAttributes,
  type InputRenderable,
  type KeyEvent,
  type MouseEvent,
} from '@opentui/core'
import { useKeyboard, type JSX } from '@opentui/solid'
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import {
  fitSingleLineRow,
  formatModelBadgePreservingName,
  measureTerminalColumns,
  middleEllipsizePath,
  middleEllipsizeText,
  truncateTerminalText,
  wrapFixedWidthLines,
} from '../theme/opencode-theme.ts'
import { completeSlashCommandArgs, resolveSlashModalRoute } from '../bridge/fleet-bridge.ts'
import type {
  ActiveDialogKind,
  CollaborationMode,
  ContextMeterView,
  CordisTuiBridge,
  FileMentionSuggestion,
  GoalSummaryView,
  ImagePreviewEntry,
  SemanticThemePalette,
  SlashCommandDescriptor,
  UiLocale,
} from '../types.ts'
import { SPLIT_BORDER_CHARS } from './markdown.tsx'

export { SPLIT_BORDER_CHARS as PROMPT_SPLIT_BORDER_CHARS } from './markdown.tsx'

interface PromptCompletionRow {
  readonly id: string
  readonly kind: 'command' | 'file' | 'image'
  readonly label: string
  readonly detail: string
  readonly replacementLine: string
  readonly exactMatch: boolean
  readonly keepsEditing: boolean
  readonly isDirectory?: boolean
}

interface BuiltinSlashSpec {
  readonly name: string
  readonly zhDesc: string
  readonly enDesc: string
  readonly takesArgs?: boolean
  readonly opensModal?: ActiveDialogKind
  readonly hostOnly?: boolean
}

const IMAGE_EXTENSION_RE = /\.(?:png|jpe?g|webp|gif)$/i
const TRAILING_USAGE_HINT_RE = /\s*\((?:\[|<)[^)]*\)\s*$/

/**
 * Built-in slash command catalog ordered in human workflow priority.
 * Localized descriptions always take precedence over raw upstream English host strings.
 */
const BUILTIN_TUI_COMMANDS: readonly BuiltinSlashSpec[] = [
  { name: 'login', zhDesc: '登录官方 DeepSeek 账号（支持 SSH 回调）', enDesc: 'Sign in to official DeepSeek account', opensModal: 'account' },
  { name: 'model', zhDesc: '切换模型提供商与模型', enDesc: 'Select provider and model', takesArgs: true, opensModal: 'models' },
  { name: 'plan', zhDesc: '开启或关闭计划协作模式', enDesc: 'Enter or leave plan collaboration mode', takesArgs: true },
  { name: 'compact', zhDesc: '压缩当前会话上下文', enDesc: 'Compact current session context' },
  { name: 'sessions', zhDesc: '搜索、切换、新建或导入会话', enDesc: 'Search, switch, create, or import sessions', opensModal: 'sessions' },
  { name: 'changes', zhDesc: '查看工作区变更文件与统一差异', enDesc: 'Inspect changed files and unified diffs', opensModal: 'changes' },
  { name: 'mcp', zhDesc: '管理与重启 MCP 服务', enDesc: 'Inspect and restart MCP servers', opensModal: 'mcp' },
  { name: 'plugins', zhDesc: '管理插件包与实时配置表单', enDesc: 'Manage plugin bundles and live config', opensModal: 'plugins' },
  { name: 'permission', zhDesc: '切换沙箱与审批权限预设', enDesc: 'Switch sandbox and permission preset', takesArgs: true },
  { name: 'skills', zhDesc: '浏览已发现技能目录', enDesc: 'Browse discovered skills catalog', opensModal: 'skills' },
  { name: 'jobs', zhDesc: '查看目标、待办、后台任务与子代理', enDesc: 'Inspect goals, todos, jobs, and subagents', opensModal: 'tasks' },
  { name: 'goal', zhDesc: '查看或设置当前会话目标', enDesc: 'View or update active session goal', takesArgs: true },
  { name: 'apikey', zhDesc: '配置或清除多提供商 API 密钥', enDesc: 'Configure or clear provider API keys', takesArgs: true, opensModal: 'account' },
  { name: 'account', zhDesc: '打开账号、凭证与授权中心', enDesc: 'Open account and credentials center', opensModal: 'account' },
  { name: 'effort', zhDesc: '切换当前模型推理强度', enDesc: 'Switch model reasoning effort', takesArgs: true },
  { name: 'schedule', zhDesc: '查看与管理定时提醒任务', enDesc: 'Inspect and manage scheduled tasks', opensModal: 'tasks' },
  { name: 'import', zhDesc: '导入 DeepSeek 导出对话归档', enDesc: 'Import DeepSeek chat archive', takesArgs: true, opensModal: 'sessions' },
  { name: 'theme', zhDesc: '切换主题配色与明暗模式', enDesc: 'Switch theme and color mode', opensModal: 'themes' },
  { name: 'status', zhDesc: '打开工作区与运行状态概览', enDesc: 'Open workspace and runtime status summary', opensModal: 'status' },
  { name: 'export', zhDesc: '导出当前会话日志', enDesc: 'Export current session log', takesArgs: true },
  { name: 'feedback', zhDesc: '提交回复质量反馈', enDesc: 'Submit message feedback', takesArgs: true },
  { name: 'help', zhDesc: '查看快捷键与命令帮助', enDesc: 'Open keyboard and command reference', opensModal: 'help' },
  { name: 'context', zhDesc: '查看剩余上下文容量、令牌构成与速率统计', enDesc: 'Inspect remaining context window, token breakdown, and stats', opensModal: 'status' },
  { name: 'images', zhDesc: '预览当前会话图像与终端图形协议', enDesc: 'Preview session images in terminal', opensModal: 'image-preview' },
  { name: 'timeline', zhDesc: '按轮次大纲跳转或创建分支会话', enDesc: 'Jump to turn or fork from turn outline', opensModal: 'sessions' },
  { name: 'fork', zhDesc: '从当前会话或指定轮次创建分支', enDesc: 'Fork current session or turn', takesArgs: true },
  { name: 'rename', zhDesc: '重命名当前会话标题', enDesc: 'Rename current session title', takesArgs: true },
  { name: 'copy', zhDesc: '复制最新助手回复到剪贴板', enDesc: 'Copy latest assistant reply to clipboard' },
  { name: 'team', zhDesc: '查看子代理与协作团队任务看板', enDesc: 'Inspect subagents and agent team task board', opensModal: 'tasks' },
  { name: 'market', zhDesc: '检索并安装插件市场扩展包', enDesc: 'Search and install bundles from plugin market', opensModal: 'plugins' },
  { name: 'preset', zhDesc: '查看或切换 Agent 预设配置', enDesc: 'View or switch agent preset', takesArgs: true, opensModal: 'models' },
  { name: 'settings', zhDesc: '打开插件与界面实时配置', enDesc: 'Open live plugin and UI settings', opensModal: 'settings', hostOnly: true },
  { name: 'tasks', zhDesc: '查看目标、待办、后台任务与子代理', enDesc: 'Inspect goals, todos, jobs, and subagents', opensModal: 'tasks', hostOnly: true },
  { name: 'new', zhDesc: '新建空白对话会话', enDesc: 'Start a new conversation session', hostOnly: true },
  { name: 'clear', zhDesc: '清空当前会话屏幕记录', enDesc: 'Clear active session transcript', hostOnly: true },
]

const BUILTIN_COMMAND_LOOKUP = new Map<string, { readonly spec: BuiltinSlashSpec; readonly priority: number }>(
  BUILTIN_TUI_COMMANDS.map((spec, index) => [spec.name.toLowerCase(), { spec, priority: index }]),
)

export function formatCompactTokenCount(rawTokens: number): string {
  const tokens = Math.max(0, Math.floor(Number.isFinite(rawTokens) ? rawTokens : 0))
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')}M`
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  }
  return `${tokens}`
}

/**
 * Resolve a clean single-line slash command description:
 * - Always prefers localized `BUILTIN_TUI_COMMANDS` (`enDesc` / `zhDesc`) for known commands.
 * - Strips trailing parenthesized CLI usage grammar like `([<objective>|clear|...])` for custom commands.
 */
export function resolveSlashCommandDescription(
  name: string,
  rawHostDescription: string | undefined,
  isEn: boolean,
): string {
  const normalized = name.trim().replace(/^\/+/, '').toLowerCase()
  const builtin = BUILTIN_COMMAND_LOOKUP.get(normalized)?.spec
  if (builtin !== undefined) {
    return isEn ? builtin.enDesc : builtin.zhDesc
  }
  return (rawHostDescription ?? '')
    .replace(TRAILING_USAGE_HINT_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Format token count and context window percentage without fabricating dollar spend. */
export function formatContextMeterSummary(
  meter: ContextMeterView | undefined,
  isEn: boolean,
): string {
  const tokens = Math.max(0, Math.floor(meter?.totalTokens ?? 0))
  const pct = Math.max(0, Math.round(meter?.percentUsed ?? 0))
  const compact = formatCompactTokenCount(tokens)
  return isEn ? `${compact} tokens · ${pct}%` : `${compact} 令牌 · ${pct}%`
}

/**
 * Format orthogonal single-metric context budget (`18.4k / 128k (14%)`) when
 * `contextWindow` is known, falling back to `formatContextMeterSummary`.
 */
export function formatOrthogonalContextBudget(
  meter: ContextMeterView | undefined,
  isEn: boolean,
): string {
  const tokens = Math.max(0, Math.floor(meter?.totalTokens ?? 0))
  const pct = Math.max(0, Math.min(100, Math.round(meter?.percentUsed ?? 0)))
  const win = meter?.contextWindow
  if (typeof win === 'number' && Number.isFinite(win) && win > 0) {
    return `${formatCompactTokenCount(tokens)} / ${formatCompactTokenCount(win)} (${pct}%)`
  }
  return formatContextMeterSummary(meter, isEn)
}

/** Format remaining context window capacity when `contextWindow` is known (`> 0`). */
export function formatContextRemainingSummary(
  meter: ContextMeterView | undefined,
  isEn: boolean,
): string {
  if (
    meter?.contextWindow === undefined ||
    !Number.isFinite(meter.contextWindow) ||
    meter.contextWindow <= 0
  ) {
    return ''
  }
  const rem =
    meter.remainingTokens !== undefined && Number.isFinite(meter.remainingTokens)
      ? Math.max(0, Math.floor(meter.remainingTokens))
      : Math.max(0, Math.floor(meter.contextWindow - meter.totalTokens))
  const remPct =
    meter.percentRemaining !== undefined && Number.isFinite(meter.percentRemaining)
      ? Math.max(0, Math.min(100, Math.round(meter.percentRemaining)))
      : Math.max(0, Math.min(100, Math.round(100 - meter.percentUsed)))
  const remCompact = formatCompactTokenCount(rem)
  const winCompact = formatCompactTokenCount(meter.contextWindow)
  return isEn
    ? `${remCompact} / ${winCompact} left (${remPct}%)`
    : `剩余 ${remCompact} / ${winCompact} (${remPct}%)`
}

/** Render a fixed-width block progress gauge bar (`█` filled + `░` remaining). */
export function buildContextGaugeBar(percentUsed: number, widthCols = 16): string {
  const cols = Math.max(0, Math.floor(widthCols))
  if (cols === 0) return ''
  const safePct = Number.isFinite(percentUsed) ? percentUsed : 0
  const clamped = Math.max(0, Math.min(100, safePct))
  const filled = Math.round((clamped / 100) * cols)
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, cols - filled))}`
}

function formatGoalPhaseLabel(phase: GoalSummaryView['phase'], isEn: boolean): string {
  switch (phase) {
    case 'active':
      return isEn ? 'active' : '进行中'
    case 'paused':
      return isEn ? 'paused' : '已暂停'
    case 'blocked':
      return isEn ? 'blocked' : '受阻'
    case 'complete':
      return isEn ? 'complete' : '已完成'
  }
}

function nextCollaborationMode(mode: CollaborationMode): CollaborationMode {
  if (mode === 'followup') return 'steer'
  if (mode === 'steer') return 'plan'
  return 'followup'
}

function padCommandColumn(rawLabel: string, targetCols: number): string {
  const width = measureTerminalColumns(rawLabel)
  if (width < targetCols) {
    return `${rawLabel}${' '.repeat(targetCols - width)}`
  }
  const maxLabelCols = Math.max(4, targetCols - 1)
  const fitted = middleEllipsizeText(rawLabel, maxLabelCols)
  const fittedWidth = measureTerminalColumns(fitted)
  return `${fitted}${' '.repeat(Math.max(1, targetCols - fittedWidth))}`
}

export function PromptBar(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  variant?: 'home' | 'session'
  sidebarVisible?: boolean
  columns?: number
  viewportColumns?: number
  terminalRows?: number
  hasActiveInlineItem?: boolean
  defaultSubmitMode?: 'followup' | 'steer'
  defaultCollaborationMode?: CollaborationMode
  disabled: boolean
  locale?: UiLocale
  onPopupVisibilityChange?: (visible: boolean) => void
  onHasDraftChange?: (hasDraft: boolean) => void
  onRegisterClearDraft?: (clearFn: () => boolean) => void
  onRegisterInsertDraft?: (insertFn: (text: string) => void) => void
  onAdmitImageMentions?: (rawText: string) => Promise<unknown> | void
}): JSX.Element {
  const isEn = createMemo(() => (props.locale ?? props.bridge.state.locale ?? 'zh-CN') === 'en-US')
  const variant = createMemo<'home' | 'session'>(() => props.variant ?? 'session')
  const sidebarVisible = createMemo(() => Boolean(props.sidebarVisible))
  const effectiveColumns = createMemo(() => Math.max(40, Math.floor(props.columns ?? 80)))
  const isTinyRows = createMemo(() => (props.terminalRows ?? 24) < 20)
  const maxPopupRows = createMemo(() =>
    variant() === 'home'
      ? Math.min(8, Math.max(4, Math.floor(((props.terminalRows ?? 24) - 13) / 2)))
      : Math.min(8, Math.max(3, (props.terminalRows ?? 24) - 10)),
  )

  const [draft, setDraft] = createSignal('')
  const [undoDraft, setUndoDraft] = createSignal('')
  const [localMode, setLocalMode] = createSignal<CollaborationMode>(
    props.defaultCollaborationMode ?? props.defaultSubmitMode ?? 'followup',
  )
  const [localError, setLocalError] = createSignal('')
  const [fileSuggestions, setFileSuggestions] = createSignal<readonly FileMentionSuggestion[]>([])
  const [selectedIndex, setSelectedIndex] = createSignal(0)
  const [popupDismissed, setPopupDismissed] = createSignal(false)
  const [historyCursor, setHistoryCursor] = createSignal<number>(-1)
  const [stashedDraft, setStashedDraft] = createSignal('')
  const [focusedAttachmentIdx, setFocusedAttachmentIdx] = createSignal<number | null>(null)

  let inputRef: InputRenderable | undefined
  let mentionQuerySeq = 0
  let suppressHistoryCursorReset = false

  createEffect(() => {
    const remoteMode = props.bridge.state.collaborationMode
    if (remoteMode !== undefined) {
      setLocalMode(remoteMode)
    }
  })

  createEffect(() => {
    if (!props.disabled && !props.bridge.state.leaderPending && inputRef && !inputRef.isDestroyed) {
      inputRef.focus()
    }
  })

  const collaborationMode = createMemo<CollaborationMode>(
    () => props.bridge.state.collaborationMode ?? localMode(),
  )

  const cycleMode = (): void => {
    const next = nextCollaborationMode(collaborationMode())
    setLocalMode(next)
    void props.bridge.setCollaborationMode?.(next)
  }

  const syncInputValue = (
    nextValue: string,
    options?: { readonly preserveHistoryCursor?: boolean },
  ): void => {
    const preserve = Boolean(options?.preserveHistoryCursor)
    if (preserve) {
      suppressHistoryCursorReset = true
    }
    try {
      setDraft(nextValue)
      if (inputRef && !inputRef.isDestroyed && inputRef.value !== nextValue) {
        inputRef.value = nextValue
      }
    } finally {
      if (preserve) {
        suppressHistoryCursorReset = false
      }
    }
  }

  const refreshFileMentions = (line: string): void => {
    const token = activeAtToken(line, line.length)
    const seq = ++mentionQuerySeq
    if (!token) {
      setFileSuggestions([])
      return
    }
    void props.bridge
      .queryFileMentions(line, line.length)
      .then((items) => {
        if (seq !== mentionQuerySeq) return
        setFileSuggestions(items)
        setSelectedIndex(0)
      })
      .catch(() => {
        if (seq !== mentionQuerySeq) return
        setFileSuggestions([])
      })
  }

  createEffect(() => {
    props.onHasDraftChange?.(draft().length > 0)
  })

  const clearDraftWithUndo = (): boolean => {
    const currentText = inputRef && !inputRef.isDestroyed ? inputRef.value : draft()
    if (currentText.length === 0) return false
    setUndoDraft(currentText)
    mentionQuerySeq += 1
    setHistoryCursor(-1)
    setStashedDraft('')
    setFileSuggestions([])
    setSelectedIndex(0)
    setPopupDismissed(true)
    syncInputValue('')
    return true
  }

  props.onRegisterClearDraft?.(clearDraftWithUndo)

  const admitMentions = (rawText: string): void => {
    if (props.onAdmitImageMentions) {
      void props.onAdmitImageMentions(rawText)
    } else {
      void props.bridge.admitImageMentions?.(rawText)
    }
  }

  let mentionAdmitTimer: ReturnType<typeof setTimeout> | undefined
  let lastAdmittedTokenSignature = ''
  onCleanup(() => {
    if (mentionAdmitTimer !== undefined) {
      clearTimeout(mentionAdmitTimer)
      mentionAdmitTimer = undefined
    }
  })

  const scheduleManualMentionAdmit = (nextDraft: string): void => {
    if (mentionAdmitTimer !== undefined) {
      clearTimeout(mentionAdmitTimer)
      mentionAdmitTimer = undefined
    }
    const completedTokens = Array.from(
      nextDraft.matchAll(/(?:^|\s)(@[^\s@]+)(?=\s)/g),
      (m) => m[1] ?? '',
    ).filter((tok) => tok.length > 1 && !tok.startsWith('@session:'))
    const nextSig = completedTokens.join('\0')
    if (completedTokens.length === 0) {
      lastAdmittedTokenSignature = ''
      return
    }
    if (nextSig === lastAdmittedTokenSignature) return
    mentionAdmitTimer = setTimeout(() => {
      mentionAdmitTimer = undefined
      lastAdmittedTokenSignature = nextSig
      admitMentions(nextDraft)
    }, 120)
  }

  const insertDraftFromExternal = (nextText: string): void => {
    mentionQuerySeq += 1
    setHistoryCursor(-1)
    setStashedDraft('')
    setFileSuggestions([])
    setSelectedIndex(0)
    setPopupDismissed(true)
    syncInputValue(nextText)
    queueMicrotask(() => {
      if (inputRef && !inputRef.isDestroyed) {
        inputRef.focus()
      }
    })
  }
  props.onRegisterInsertDraft?.(insertDraftFromExternal)

  const handleDraftChange = (nextValue: string): void => {
    setDraft(nextValue)
    setFocusedAttachmentIdx(null)
    if (localError()) setLocalError('')
    if (suppressHistoryCursorReset) {
      return
    }
    setHistoryCursor(-1)
    setStashedDraft('')
    setPopupDismissed(false)
    setSelectedIndex(0)
    refreshFileMentions(nextValue)
    scheduleManualMentionAdmit(nextValue)
  }

  const commandSuggestions = createMemo<readonly PromptCompletionRow[]>(() => {
    const text = draft()
    if (activeAtToken(text, text.length)) return []
    const match = /^\/([^\s]*)$/.exec(text)
    if (!match) return []
    const query = (match[1] ?? '').toLowerCase()
    const en = isEn()
    const seen = new Set<string>()
    const candidates: Array<{
      readonly row: PromptCompletionRow
      readonly lowerName: string
      readonly priority: number
      readonly matchRank: number
    }> = []

    const pushCommand = (
      id: string,
      rawName: string,
      rawDesc: string | undefined,
      hasArgs: boolean,
      opensModal: ActiveDialogKind | undefined,
      isSkill = false,
    ): void => {
      const lowerName = rawName.toLowerCase()
      const starts = lowerName.startsWith(query)
      const includes = query.length > 0 && lowerName.includes(query)
      if (query.length > 0 && !starts && !includes) return
      const matchRank = query.length === 0 ? 0 : lowerName === query ? 0 : starts ? 1 : 2
      const priority = BUILTIN_COMMAND_LOOKUP.get(lowerName)?.priority ?? Number.POSITIVE_INFINITY
      const baseDesc = resolveSlashCommandDescription(rawName, rawDesc, en)
      const skillBadge = en ? '[skill]' : '[技能]'
      const detail = isSkill
        ? baseDesc.length > 0
          ? `${skillBadge} ${baseDesc}`
          : skillBadge
        : baseDesc
      const effectiveHasArgs = hasArgs || isSkill
      candidates.push({
        lowerName,
        priority,
        matchRank,
        row: {
          id,
          kind: 'command',
          label: `/${rawName}`,
          detail,
          replacementLine: effectiveHasArgs ? `/${rawName} ` : `/${rawName}`,
          exactMatch: lowerName === query,
          keepsEditing: effectiveHasArgs && opensModal === undefined,
        },
      })
    }

    for (const cmd of props.bridge.state.commands) {
      const lowerName = cmd.name.toLowerCase()
      if (seen.has(lowerName)) continue
      seen.add(lowerName)
      const builtin = BUILTIN_COMMAND_LOOKUP.get(lowerName)?.spec
      const hasArgs = Boolean(cmd.input) || Boolean(builtin?.takesArgs)
      pushCommand(
        `cmd:${cmd.name}`,
        cmd.name,
        cmd.description,
        hasArgs,
        builtin?.opensModal,
        Boolean(cmd.isSkill),
      )
    }

    for (const builtin of BUILTIN_TUI_COMMANDS) {
      if (builtin.hostOnly) continue
      const lowerName = builtin.name.toLowerCase()
      if (seen.has(lowerName)) continue
      seen.add(lowerName)
      pushCommand(
        `builtin:${builtin.name}`,
        builtin.name,
        undefined,
        Boolean(builtin.takesArgs),
        builtin.opensModal,
      )
    }

    candidates.sort((a, b) => {
      if (a.matchRank !== b.matchRank) return a.matchRank - b.matchRank
      if (a.priority !== b.priority) return a.priority - b.priority
      return a.lowerName.localeCompare(b.lowerName)
    })

    return candidates.map((entry) => entry.row)
  })

  const argSuggestions = createMemo<readonly PromptCompletionRow[]>(() => {
    const text = draft()
    if (activeAtToken(text, text.length)) return []
    const match = /^\/([^\s]+)\s+(.*)$/.exec(text)
    if (!match) return []
    const cmdName = (match[1] ?? '').toLowerCase()
    const argPrefix = match[2] ?? ''
    const cmdDesc: SlashCommandDescriptor | undefined = props.bridge.state.commands.find(
      (c) => c.name.toLowerCase() === cmdName,
    )
    const builtin = BUILTIN_COMMAND_LOOKUP.get(cmdName)?.spec
    const rawItems =
      typeof cmdDesc?.completeArgs === 'function'
        ? cmdDesc.completeArgs(argPrefix, props.bridge.state)
        : builtin?.takesArgs
          ? completeSlashCommandArgs(
              cmdName,
              argPrefix,
              props.bridge.state,
              undefined,
              undefined,
              isEn() ? 'en-US' : 'zh-CN',
            )
          : []
    if (rawItems.length > 0) {
      return rawItems.map((item, idx) => {
        const replacementLine = `/${cmdName} ${item.value}`
        return {
          id: `arg:${cmdName}:${idx}:${item.value}`,
          kind: 'command',
          label: item.label,
          detail: item.description ?? '',
          replacementLine,
          exactMatch: text === replacementLine,
          keepsEditing: item.value.endsWith(' '),
        }
      })
    }
    if (argPrefix.length === 0 && cmdDesc?.argHint) {
      return [
        {
          id: `arghint:${cmdName}`,
          kind: 'command',
          label: cmdDesc.argHint,
          detail: resolveSlashCommandDescription(cmdName, cmdDesc.description, isEn()),
          replacementLine: text,
          exactMatch: true,
          keepsEditing: true,
        },
      ]
    }
    return []
  })

  const suggestions = createMemo<readonly PromptCompletionRow[]>(() => {
    const files = fileSuggestions()
    if (files.length > 0) {
      const en = isEn()
      return files.map((item, idx) => {
        const isSessionMention =
          item.formattedMention.startsWith('@session:') ||
          item.candidate.path.startsWith('session:')
        const isImg =
          !isSessionMention &&
          item.candidate.kind === 'file' &&
          IMAGE_EXTENSION_RE.test(item.candidate.path)
        const detail = isSessionMention
          ? en
            ? 'session'
            : '会话'
          : item.candidate.kind === 'directory'
            ? en
              ? 'dir'
              : '目录'
            : isImg
              ? en
                ? 'image'
                : '图像'
              : en
                ? 'file'
                : '文件'
        return {
          id: `file:${idx}:${item.candidate.path}`,
          kind: isImg ? 'image' : 'file',
          label: item.formattedMention,
          detail,
          replacementLine: item.replacementLine,
          exactMatch: draft() === item.replacementLine,
          keepsEditing: true,
          isDirectory: item.candidate.kind === 'directory' || isSessionMention,
        }
      })
    }
    const args = argSuggestions()
    if (args.length > 0) return args
    return commandSuggestions()
  })

  const popupVisible = createMemo(
    () => !props.disabled && !popupDismissed() && suggestions().length > 0,
  )

  createEffect(() => {
    props.onPopupVisibilityChange?.(popupVisible())
  })

  onCleanup(() => {
    props.onPopupVisibilityChange?.(false)
  })

  const clampedIndex = createMemo(() => {
    const list = suggestions()
    if (list.length === 0) return 0
    return Math.max(0, Math.min(selectedIndex(), list.length - 1))
  })

  const visibleSuggestions = createMemo(() => {
    const list = suggestions()
    const limit = maxPopupRows()
    const idx = clampedIndex()
    if (list.length <= limit) {
      return list.map((row, offset) => ({ row, absoluteIndex: offset }))
    }
    const half = Math.floor(limit / 2)
    const start = Math.max(0, Math.min(idx - half, list.length - limit))
    return list
      .slice(start, start + limit)
      .map((row, offset) => ({ row, absoluteIndex: start + offset }))
  })

  const commandColumnPad = createMemo(() => {
    let maxLabelCols = 0
    let maxDetailCols = 0
    for (const entry of visibleSuggestions()) {
      if (entry.row.kind === 'command') {
        const w = measureTerminalColumns(entry.row.label)
        if (w > maxLabelCols) maxLabelCols = w
        const dw = measureTerminalColumns(entry.row.detail)
        if (dw > maxDetailCols) maxDetailCols = dw
      }
    }
    const isStage2 = fileSuggestions().length === 0 && argSuggestions().length > 0
    const ceiling = isStage2
      ? Math.max(
          18,
          Math.min(
            Math.floor(effectiveColumns() * 0.52),
            effectiveColumns() - Math.min(maxDetailCols, 51) - 4,
          ),
        )
      : 16
    return Math.min(ceiling, Math.max(11, maxLabelCols + 2))
  })

  const commandDescBudget = createMemo(() =>
    Math.max(6, effectiveColumns() - commandColumnPad() - 4),
  )

  const applySuggestion = (row: PromptCompletionRow): void => {
    const nextLine = row.replacementLine
    setHistoryCursor(-1)
    syncInputValue(nextLine)
    setPopupDismissed(false)
    setSelectedIndex(0)
    refreshFileMentions(nextLine)
    if ((row.kind === 'image' || row.kind === 'file') && !row.isDirectory) {
      admitMentions(nextLine)
    }
  }

  const submitPromptText = (rawText: string, modeOverride?: 'followup' | 'steer'): void => {
    if (props.disabled) return
    const trimmed = rawText.trim()
    if (!trimmed) return

    if (trimmed.startsWith('!')) {
      const shellCommand = trimmed.slice(1).trim()
      if (shellCommand.length === 0) {
        const msg = isEn()
          ? 'Enter a shell command after !'
          : '请在 ! 后输入要执行的终端命令'
        setLocalError(msg)
        props.bridge.setInlineError?.('shell', msg)
        return
      }
      setLocalError('')
      props.bridge.clearInlineError?.('shell')
      props.bridge.clearInlineError?.('permission')
      mentionQuerySeq += 1
      setHistoryCursor(-1)
      setStashedDraft('')
      syncInputValue('')
      setFileSuggestions([])
      setSelectedIndex(0)
      setPopupDismissed(false)
      if (typeof props.bridge.runShellCommand === 'function') {
        void props.bridge.runShellCommand(shellCommand)
      } else {
        void props.bridge.submitInput(trimmed, modeOverride ?? 'followup')
      }
      return
    }

    setLocalError('')
    props.bridge.clearInlineError?.('prompt')
    props.bridge.clearInlineError?.('permission')
    mentionQuerySeq += 1
    setHistoryCursor(-1)
    setStashedDraft('')
    syncInputValue('')
    setFileSuggestions([])
    setSelectedIndex(0)
    setPopupDismissed(false)

    if (trimmed.startsWith('/')) {
      const spaceIdx = trimmed.slice(1).search(/\s/u)
      const bareName = (spaceIdx >= 0 ? trimmed.slice(1, 1 + spaceIdx) : trimmed.slice(1)).toLowerCase()
      const cmdDesc = props.bridge.state.commands.find(
        (cmd) => cmd.name.toLowerCase() === bareName,
      )
      const route =
        (spaceIdx < 0 ? cmdDesc?.modalRoute : undefined) ??
        resolveSlashModalRoute(trimmed, { onlyWhenModalInvocation: true })
      const builtinMatch = BUILTIN_COMMAND_LOOKUP.get(bareName)?.spec
      if (route !== undefined) {
        if (!cmdDesc) {
          if (typeof props.bridge.openModalWithRoute === 'function') {
            props.bridge.openModalWithRoute(route)
          } else {
            props.bridge.setActiveDialog(route.surface, route.subview, route.itemId)
          }
        }
      } else if (builtinMatch?.opensModal !== undefined && !cmdDesc) {
        props.bridge.setActiveDialog(builtinMatch.opensModal)
      }
      void props.bridge.submitInput(trimmed)
      return
    }

    const deliveryMode: 'followup' | 'steer' =
      modeOverride ?? (collaborationMode() === 'steer' ? 'steer' : 'followup')
    void props.bridge.submitInput(trimmed, deliveryMode)
  }

  const activateSuggestionRow = (row: PromptCompletionRow): void => {
    if (row.kind === 'file' || row.kind === 'image' || row.keepsEditing) {
      applySuggestion(row)
      return
    }
    submitPromptText(row.replacementLine)
  }

  useKeyboard((evt: KeyEvent) => {
    if ((evt as { readonly eventType?: string }).eventType === 'release') return
    if (props.disabled || props.bridge.state.leaderPending) return
    if (evt.ctrl && evt.name === 'x') return

    const isShiftTab = evt.shift && evt.name === 'tab'
    const isAltEnter =
      (evt.meta || evt.option) &&
      !evt.ctrl &&
      (evt.name === 'return' ||
        evt.name === 'enter' ||
        evt.name === 'kpenter' ||
        evt.name === 'linefeed')

    if (isShiftTab) {
      cycleMode()
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    if (isAltEnter) {
      const currentText = inputRef && !inputRef.isDestroyed ? inputRef.value : draft()
      if (currentText.trim().length > 0) {
        submitPromptText(currentText, 'steer')
      } else {
        setLocalMode('steer')
        void props.bridge.setCollaborationMode?.('steer')
      }
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    if (!popupVisible()) {
      const noModifiers = !evt.ctrl && !evt.meta && !evt.option && !evt.shift
      const history = props.bridge.state.promptHistory ?? []
      const attachments = stagedAttachments()

      if (evt.ctrl && !evt.meta && !evt.option && evt.name === 'z' && draft().length === 0 && undoDraft().length > 0) {
        const restored = undoDraft()
        setUndoDraft('')
        syncInputValue(restored)
        evt.preventDefault()
        evt.stopPropagation()
        return
      }

      if (attachments.length > 0) {
        const curAttach = focusedAttachmentIdx()
        if (noModifiers && evt.name === 'tab') {
          const nextIdx = curAttach === null ? 0 : curAttach + 1 >= attachments.length ? null : curAttach + 1
          setFocusedAttachmentIdx(nextIdx)
          evt.preventDefault()
          evt.stopPropagation()
          return
        }
        if ((evt.meta || evt.option) && !evt.ctrl && (evt.name === 'left' || evt.name === 'right')) {
          const dir = evt.name === 'left' ? -1 : 1
          const base = curAttach === null ? (dir > 0 ? -1 : 0) : curAttach
          const nextIdx = (base + dir + attachments.length) % attachments.length
          setFocusedAttachmentIdx(nextIdx)
          evt.preventDefault()
          evt.stopPropagation()
          return
        }
        if (curAttach !== null && curAttach >= 0 && curAttach < attachments.length) {
          const focusedItem = attachments[curAttach]!
          if (noModifiers && evt.name === 'left') {
            setFocusedAttachmentIdx((curAttach - 1 + attachments.length) % attachments.length)
            evt.preventDefault()
            evt.stopPropagation()
            return
          }
          if (noModifiers && evt.name === 'right') {
            setFocusedAttachmentIdx((curAttach + 1) % attachments.length)
            evt.preventDefault()
            evt.stopPropagation()
            return
          }
          if (noModifiers && evt.name === 'escape') {
            setFocusedAttachmentIdx(null)
            evt.preventDefault()
            evt.stopPropagation()
            return
          }
          if (
            (noModifiers && (evt.name === 'delete' || evt.name === 'backspace' || evt.name === 'x')) ||
            ((evt.meta || evt.option) && evt.name === 'backspace')
          ) {
            props.bridge.removeStagedAttachment?.(focusedItem.path)
            const remaining = attachments.length - 1
            setFocusedAttachmentIdx(remaining <= 0 ? null : Math.min(curAttach, remaining - 1))
            evt.preventDefault()
            evt.stopPropagation()
            return
          }
          if (
            noModifiers &&
            (evt.name === 'return' || evt.name === 'enter' || evt.name === 'kpenter') &&
            focusedItem.kind === 'image' &&
            focusedItem.imageIndex !== undefined
          ) {
            openStagedImagePreview(focusedItem.imageIndex)
            evt.preventDefault()
            evt.stopPropagation()
            return
          }
        }
      }

      if (noModifiers && evt.name === 'up' && history.length > 0) {
        const currentText = inputRef && !inputRef.isDestroyed ? inputRef.value : draft()
        mentionQuerySeq += 1
        setPopupDismissed(true)
        setFileSuggestions([])
        if (historyCursor() === -1) {
          setStashedDraft(currentText)
          const nextIdx = history.length - 1
          setHistoryCursor(nextIdx)
          syncInputValue(history[nextIdx] ?? '', { preserveHistoryCursor: true })
        } else {
          const nextIdx = Math.max(0, Math.min(history.length - 1, historyCursor() - 1))
          setHistoryCursor(nextIdx)
          syncInputValue(history[nextIdx] ?? '', { preserveHistoryCursor: true })
        }
        evt.preventDefault()
        evt.stopPropagation()
        return
      }

      if (noModifiers && evt.name === 'down' && historyCursor() >= 0) {
        const nextIdx = historyCursor() + 1
        mentionQuerySeq += 1
        setPopupDismissed(true)
        setFileSuggestions([])
        if (nextIdx >= history.length) {
          const restored = stashedDraft()
          setHistoryCursor(-1)
          syncInputValue(restored, { preserveHistoryCursor: true })
        } else {
          setHistoryCursor(nextIdx)
          syncInputValue(history[nextIdx] ?? '', { preserveHistoryCursor: true })
        }
        evt.preventDefault()
        evt.stopPropagation()
        return
      }

      return
    }

    const list = suggestions()
    const lastIdx = Math.max(0, list.length - 1)
    const currentIdx = clampedIndex()
    const activeRow = list[currentIdx]
    const pageStep = maxPopupRows()
    const popupPlainNav = !evt.ctrl && !evt.meta && !evt.option && !evt.shift

    if (popupPlainNav && evt.name === 'up') {
      setSelectedIndex(Math.max(0, currentIdx - 1))
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    if (popupPlainNav && evt.name === 'down') {
      setSelectedIndex(Math.min(lastIdx, currentIdx + 1))
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    if (!evt.ctrl && evt.name === 'pageup') {
      setSelectedIndex(Math.max(0, currentIdx - pageStep))
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    if (!evt.ctrl && evt.name === 'pagedown') {
      setSelectedIndex(Math.min(lastIdx, currentIdx + pageStep))
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    if (popupPlainNav && evt.name === 'home') {
      setSelectedIndex(0)
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    if (popupPlainNav && evt.name === 'end') {
      setSelectedIndex(lastIdx)
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    if (evt.name === 'escape') {
      setPopupDismissed(true)
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    if (evt.name === 'tab' && !evt.shift && activeRow) {
      applySuggestion(activeRow)
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    const isPlainEnter =
      (evt.name === 'return' ||
        evt.name === 'enter' ||
        evt.name === 'kpenter' ||
        evt.name === 'linefeed') &&
      !evt.ctrl &&
      !evt.meta &&
      !evt.option &&
      !evt.shift

    if (isPlainEnter && activeRow) {
      if ((activeRow.kind === 'file' || activeRow.kind === 'image') && !activeRow.exactMatch) {
        applySuggestion(activeRow)
        evt.preventDefault()
        evt.stopPropagation()
        return
      }
      if (activeRow.kind === 'command' && !activeRow.exactMatch) {
        activateSuggestionRow(activeRow)
        evt.preventDefault()
        evt.stopPropagation()
      }
    }
  })

  const isShellDraft = createMemo(() => draft().trimStart().startsWith('!'))
  const isSlashDraft = createMemo(() => !isShellDraft() && draft().trimStart().startsWith('/'))
  const hasRunningShell = createMemo(
    () => props.bridge.state.shellExecutions?.some((item) => item.status === 'running') ?? false,
  )

  const accentBarColor = createMemo(() => {
    if (isShellDraft()) return props.palette.fgMuted
    if (isSlashDraft()) return props.palette.borderAccent
    const mode = collaborationMode()
    if (mode === 'plan') return props.palette.fgSuccess
    if (mode === 'steer') return props.palette.fgWarning
    return props.palette.fgAccent
  })

  const activeGoal = createMemo<GoalSummaryView | null>(() => {
    if (variant() !== 'session') return null
    const goal = props.bridge.state.fleet?.activeGoal ?? null
    if (!goal || goal.phase === 'complete') return null
    return goal
  })

  const goalBarRows = createMemo(() => (activeGoal() !== null ? 1 : 0))

  const shouldResumeActiveGoal = (goal: GoalSummaryView): boolean =>
    goal.phase === 'paused' || goal.phase === 'blocked' || goal.activation === 'disarmed'

  const goalBarSummary = createMemo(() => {
    const goal = activeGoal()
    if (!goal) return ''
    const en = isEn()
    const phaseLabel = formatGoalPhaseLabel(goal.phase, en)
    const disarmedBadge =
      goal.phase === 'active' && goal.activation === 'disarmed'
        ? en
          ? ' (disarmed)'
          : ' (待唤醒)'
        : ''
    const shouldResume = shouldResumeActiveGoal(goal)
    const actionLabel = shouldResume
      ? en
        ? '[Resume]'
        : '[继续]'
      : en
        ? '[Pause]'
        : '[暂停]'
    const prefix = en
      ? `Goal (${phaseLabel})${disarmedBadge}: `
      : `目标 (${phaseLabel})${disarmedBadge}: `
    const suffix = ` · ${goal.roundsStarted}/${goal.maxGoalRounds} ${actionLabel}`
    const availCols = Math.max(
      8,
      effectiveColumns() - 4 - measureTerminalColumns(prefix) - measureTerminalColumns(suffix),
    )
    const cleanObjective = goal.objective.replace(/[\r\n\t]+/g, ' ').trim()
    const truncatedObjective = truncateTerminalText(cleanObjective, availCols)
    return `${prefix}${truncatedObjective}${suffix}`
  })

  const showAccountErrorInPrompt = createMemo(
    () => (props.viewportColumns ?? effectiveColumns()) < 120 || !sidebarVisible(),
  )

  const persistentInlineError = createMemo(
    () =>
      props.bridge.state.inlineErrors?.prompt ||
      props.bridge.state.inlineErrors?.shell ||
      props.bridge.state.inlineErrors?.permission ||
      (showAccountErrorInPrompt() ? props.bridge.state.inlineErrors?.account : undefined) ||
      localError(),
  )

  const inlineErrorLines = createMemo(() => {
    const err = persistentInlineError()
    return err ? wrapFixedWidthLines(err, Math.max(16, effectiveColumns() - 4)) : []
  })

  const stagedImages = () => props.bridge.state.attachedImages ?? []
  const stagedFiles = () => props.bridge.state.attachedFiles ?? []
  const stagedAttachments = createMemo(() => {
    const items: Array<{
      readonly kind: 'image' | 'file'
      readonly path: string
      readonly label: string
      readonly imageIndex?: number
    }> = []
    stagedImages().forEach((img, idx) => {
      items.push({ kind: 'image', path: img.path, label: img.path, imageIndex: idx })
    })
    stagedFiles().forEach((file) => {
      items.push({ kind: 'file', path: file.path, label: file.name || file.path })
    })
    return items
  })

  const stagedAttachmentsRows = createMemo(() =>
    stagedAttachments().length > 0 ? 1 : 0,
  )

  const openStagedImagePreview = (initialIndex: number): void => {
    const imgs = stagedImages()
    if (imgs.length === 0) return
    const entries: ImagePreviewEntry[] = imgs.map((img, idx) => ({
      id: img.attachmentId ?? `staged-image:${idx}:${img.path}`,
      title: img.path,
      mediaType: img.mediaType,
      bytes: img.bytes,
      hostPath: img.hostPath ?? img.path,
    }))
    props.bridge.openImagePreview?.(entries, initialIndex)
  }

  const promptBoxTopHeight = createMemo(() => {
    const promptBoxRows = isTinyRows() ? 2 : 5
    return goalBarRows() + stagedAttachmentsRows() + inlineErrorLines().length + promptBoxRows
  })

  const promptAnchorRows = createMemo(() => {
    const promptBoxRows = isTinyRows() ? 2 : 5
    const footerRows = variant() === 'home' ? (isTinyRows() ? 1 : 2) : 1
    return (
      goalBarRows() +
      stagedAttachmentsRows() +
      inlineErrorLines().length +
      promptBoxRows +
      footerRows
    )
  })

  const metadataParts = createMemo(() => {
    const innerCols = Math.max(24, effectiveColumns() - 5)
    const mode = collaborationMode()
    const baseMode =
      mode === 'plan'
        ? isEn()
          ? 'Plan'
          : '计划'
        : mode === 'steer'
          ? isEn()
            ? 'Steer'
            : '引导'
          : ''

    const modeLabel = isShellDraft()
      ? isEn()
        ? 'Shell mode'
        : '终端命令模式'
      : baseMode

    const rawPreset = props.bridge.state.permissionPreset?.trim() ?? ''
    const elevatedPreset =
      rawPreset.length > 0 && rawPreset !== 'workspace-write' && rawPreset !== 'default'
        ? rawPreset
        : ''

    const effort = props.bridge.state.reasoningEffort?.trim() ?? ''
    const rightTail = props.bridge.state.leaderPending
      ? isEn()
        ? 'Ctrl+X ...'
        : 'Ctrl+X 等待按键'
      : hasRunningShell()
        ? isEn()
          ? 'Shell running · Esc interrupt'
          : '命令运行中 · Esc 中断'
        : effectiveColumns() >= 58
          ? elevatedPreset
          : ''

    const rightW = measureTerminalColumns(rightTail)
    const rightBudget =
      rightW === 0
        ? 0
        : rightW <= Math.ceil(innerCols * 0.45)
          ? rightW
          : Math.max(6, Math.floor(innerCols * 0.4))
    const fittedRight = rightBudget > 0 ? middleEllipsizeText(rightTail, rightBudget) : ''
    const rw = measureTerminalColumns(fittedRight)

    const leftAvail = rw > 0 ? Math.max(8, innerCols - rw - 2) : innerCols
    const fittedMode =
      modeLabel.length > 0
        ? middleEllipsizeText(
            modeLabel,
            Math.max(4, Math.min(measureTerminalColumns(modeLabel), Math.floor(leftAvail * 0.55))),
          )
        : ''
    const mw = measureTerminalColumns(fittedMode)

    const effortText =
      effort.length > 0 && leftAvail - mw >= 22 ? middleEllipsizeText(effort, 12) : ''
    const ew = effortText.length > 0 ? 3 + measureTerminalColumns(effortText) : 0

    const rawModelBudget = leftAvail - mw - ew - (mw > 0 ? 3 : 0)
    const sidebarGuard = !sidebarVisible() && (props.viewportColumns ?? effectiveColumns()) >= 80 ? 16 : 0
    const monotonicBudget = Math.max(12, rawModelBudget - sidebarGuard)
    const fittedModel =
      rawModelBudget >= 6
        ? formatModelBadgePreservingName(
            props.bridge.state.provider,
            props.bridge.state.model,
            monotonicBudget,
          )
        : ''
    const modelW =
      fittedModel.length > 0 ? (mw > 0 ? 3 : 0) + measureTerminalColumns(fittedModel) : 0

    const leftUsed = mw + modelW + ew
    const spacer = rw > 0 ? ' '.repeat(Math.max(2, innerCols - leftUsed - rw)) : ''
    const rightHighlighted = props.bridge.state.leaderPending || hasRunningShell()

    return {
      mode: fittedMode,
      model: fittedModel,
      effort: effortText,
      spacer,
      right: fittedRight,
      rightHighlighted,
    }
  })

  const sessionStatusLayout = createMemo(() => {
    const cols = Math.max(28, effectiveColumns() - 2)
    const en = isEn()
    const showMeter = !sidebarVisible()
    const baseMeterText = showMeter
      ? formatOrthogonalContextBudget(props.bridge.state.contextMeter, en)
      : ''
    const allowExtendedMeter = showMeter && (props.viewportColumns ?? effectiveColumns()) >= 88
    const remSummary = allowExtendedMeter
      ? formatContextRemainingSummary(props.bridge.state.contextMeter, en)
      : ''
    const extendedMeterText =
      remSummary.length > 0 ? `${baseMeterText} · ${remSummary}` : baseMeterText

    const cmdKey = 'Ctrl+P'
    const cmdAction = en ? ' Commands' : ' 命令'
    const baseRightPlain = showMeter
      ? `${baseMeterText} · ${cmdKey}${cmdAction}`
      : `${cmdKey}${cmdAction}`
    const baseRw = measureTerminalColumns(baseRightPlain)
    const extendedRightPlain = showMeter
      ? `${extendedMeterText} · ${cmdKey}${cmdAction}`
      : baseRightPlain
    const extendedRw = measureTerminalColumns(extendedRightPlain)

    const isRunning = props.bridge.state.agentStatus === 'running' || hasRunningShell()

    if (isRunning) {
      const leftPrefix = en ? '● Generating · ' : '● 生成中 · '
      const leftKey = 'Esc'
      const leftSuffix = en ? ' interrupt' : ' 中断'
      const leftPlain = `${leftPrefix}${leftKey}${leftSuffix}`
      const lw = measureTerminalColumns(leftPlain)
      const useExtended = remSummary.length > 0 && lw + 2 + extendedRw <= cols
      const meterText = useExtended ? extendedMeterText : baseMeterText
      const rightPlain = useExtended ? extendedRightPlain : baseRightPlain
      const rw = useExtended ? extendedRw : baseRw
      const fitsStyled = lw + 2 + rw <= cols
      return {
        kind: 'running' as const,
        leftPrefix,
        leftKey,
        leftSuffix,
        leftPlain,
        meterText,
        cmdKey,
        cmdAction,
        spacer: fitsStyled ? ' '.repeat(Math.max(2, cols - lw - rw)) : '',
        fitsStyled,
        fallbackLine: fitSingleLineRow(leftPlain, rightPlain, cols, 2),
      }
    }

    if (sidebarVisible()) {
      const leftKey = 'Shift+Tab'
      const leftSuffix = en ? ' switch mode' : ' 切换模式'
      const leftPlain = `${leftKey}${leftSuffix}`
      const lw = measureTerminalColumns(leftPlain)
      const fitsStyled = lw + 2 + baseRw <= cols
      return {
        kind: 'mode-hint' as const,
        leftPrefix: '',
        leftKey,
        leftSuffix,
        leftPlain,
        meterText: baseMeterText,
        cmdKey,
        cmdAction,
        spacer: fitsStyled ? ' '.repeat(Math.max(2, cols - lw - baseRw)) : '',
        fitsStyled,
        fallbackLine: fitSingleLineRow(leftPlain, baseRightPlain, cols, 2),
      }
    }

    const rawCwd = props.bridge.state.cwd || '.'
    const extLeftBudget = cols - extendedRw - 3
    if (remSummary.length > 0 && extLeftBudget >= 24) {
      const extLeftPath = middleEllipsizePath(rawCwd, extLeftBudget)
      const extLw = measureTerminalColumns(extLeftPath)
      if (extLw + 2 + extendedRw <= cols) {
        return {
          kind: 'cwd' as const,
          leftPrefix: '',
          leftKey: '',
          leftSuffix: '',
          leftPlain: extLeftPath,
          meterText: extendedMeterText,
          cmdKey,
          cmdAction,
          spacer: ' '.repeat(Math.max(2, cols - extLw - extendedRw)),
          fitsStyled: true,
          fallbackLine: fitSingleLineRow(extLeftPath, extendedRightPlain, cols, 2),
        }
      }
    }

    const leftBudget = Math.max(12, cols - baseRw - 3)
    const leftPath = middleEllipsizePath(rawCwd, leftBudget)
    const lw = measureTerminalColumns(leftPath)
    const fitsStyled = lw + 2 + baseRw <= cols
    return {
      kind: 'cwd' as const,
      leftPrefix: '',
      leftKey: '',
      leftSuffix: '',
      leftPlain: leftPath,
      meterText: baseMeterText,
      cmdKey,
      cmdAction,
      spacer: fitsStyled ? ' '.repeat(Math.max(2, cols - lw - baseRw)) : '',
      fitsStyled,
      fallbackLine: fitSingleLineRow(leftPath, baseRightPlain, cols, 2),
    }
  })

  const placeholderText = createMemo(() => {
    if (isShellDraft()) {
      return isEn() ? 'Run shell command...' : '输入终端命令...'
    }
    return isEn()
      ? 'Ask anything, or type / for commands...'
      : '输入问题，或输入 / 查看命令...'
  })

  const promptSplitBorder = {
    ...SPLIT_BORDER_CHARS,
    bottomLeft: '╹',
  }

  const isFoldedUnfocused = createMemo(() => {
    if (!props.disabled || variant() !== 'session') return false
    const rows = props.terminalRows ?? 24
    if (rows <= 24) return true
    if (props.hasActiveInlineItem) {
      const targetDrawer = rows < 24 ? 8 : Math.min(14, Math.floor(0.45 * rows))
      const outerAndPad = rows < 20 ? 0 : 3
      return rows - outerAndPad - targetDrawer - promptAnchorRows() < 6
    }
    return false
  })

  const visibleAttachmentRail = createMemo(() => {
    const list = stagedAttachments()
    if (list.length === 0) return { items: [], hasPrev: false, hasNext: false }
    const availCols = Math.max(20, effectiveColumns() - 6)
    const focusIdx = focusedAttachmentIdx() ?? 0
    const clampedFocus = Math.max(0, Math.min(focusIdx, list.length - 1))
    const measureChip = (item: (typeof list)[number]) =>
      measureTerminalColumns(
        `${item.kind === 'image' ? (isEn() ? '[Image]' : '[图像]') : (isEn() ? '[File]' : '[文件]')} ${middleEllipsizePath(item.label, 24)} [×]`,
      ) + 2
    let start = clampedFocus
    let end = clampedFocus + 1
    let used = measureChip(list[clampedFocus]!)
    while (start > 0 || end < list.length) {
      let added = false
      if (end < list.length) {
        const w = measureChip(list[end]!)
        if (used + w <= availCols) {
          used += w
          end += 1
          added = true
        }
      }
      if (start > 0) {
        const w = measureChip(list[start - 1]!)
        if (used + w <= availCols) {
          used += w
          start -= 1
          added = true
        }
      }
      if (!added) break
    }
    return {
      items: list.slice(start, end).map((item, offset) => ({ item, index: start + offset })),
      hasPrev: start > 0,
      hasNext: end < list.length,
    }
  })

  return (
    <Show
      when={!isFoldedUnfocused()}
      fallback={
        <box
          height={1}
          width="100%"
          backgroundColor={props.palette.bgPanel}
          border={['left']}
          borderColor={accentBarColor()}
          paddingLeft={1}
          paddingRight={1}
          flexShrink={0}
        >
          <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
            {fitSingleLineRow(
              [metadataParts().mode, metadataParts().model, metadataParts().effort]
                .filter((p) => p.length > 0)
                .join(' · ') || placeholderText(),
              sessionStatusLayout().meterText || (isEn() ? 'Waiting...' : '等待操作...'),
              Math.max(20, effectiveColumns() - 3),
              2,
            )}
          </text>
        </box>
      }
    >
    <box position="relative" zIndex={1000} flexDirection="column" flexShrink={0} width="100%">
      <Show when={popupVisible()}>
        <box
          position="absolute"
          left={0}
          top={variant() === 'home' ? promptBoxTopHeight() : undefined}
          bottom={variant() === 'home' ? undefined : promptAnchorRows()}
          width="100%"
          zIndex={1200}
          flexDirection="column"
        >
          <For each={visibleSuggestions()}>
            {(entry) => {
              const isSelected = () => entry.absoluteIndex === clampedIndex()
              const isCommandRow = () => entry.row.kind === 'command'
              const tagCols = () => measureTerminalColumns(entry.row.detail)
              return (
                <box
                  height={1}
                  width="100%"
                  overflow="hidden"
                  flexDirection="row"
                  flexShrink={0}
                  backgroundColor={props.palette.bgBase}
                  onMouseMove={() => setSelectedIndex(entry.absoluteIndex)}
                  onMouseDown={() => setSelectedIndex(entry.absoluteIndex)}
                  onMouseUp={() => activateSuggestionRow(entry.row)}
                >
                  <text
                    width={1}
                    flexShrink={0}
                    wrapMode="none"
                    fg={isSelected() ? props.palette.fgAccent : props.palette.borderBase}
                  >
                    ┃
                  </text>
                  <box
                    flexDirection="row"
                    flexGrow={1}
                    height={1}
                    overflow="hidden"
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={isSelected() ? props.palette.bgSelected : props.palette.bgElevated}
                  >
                    <Show
                      when={isCommandRow()}
                      fallback={
                        <>
                          <text
                            fg={isSelected() ? props.palette.fgAccent : props.palette.fgBase}
                            attributes={isSelected() ? TextAttributes.BOLD : undefined}
                            wrapMode="none"
                            flexShrink={0}
                          >
                            {middleEllipsizePath(
                              entry.row.label,
                              Math.max(10, effectiveColumns() - tagCols() - 6),
                            )}
                          </text>
                          <box flexGrow={1} minWidth={2} />
                          <text fg={props.palette.fgMuted} wrapMode="none" flexShrink={0}>
                            {entry.row.detail}
                          </text>
                        </>
                      }
                    >
                      <text
                        fg={isSelected() ? props.palette.fgAccent : props.palette.fgBase}
                        attributes={isSelected() ? TextAttributes.BOLD : undefined}
                        wrapMode="none"
                        flexShrink={0}
                      >
                        {padCommandColumn(entry.row.label, commandColumnPad())}
                      </text>
                      <text
                        fg={isSelected() ? props.palette.fgBase : props.palette.fgMuted}
                        wrapMode="none"
                        truncate={true}
                      >
                        {truncateTerminalText(entry.row.detail, commandDescBudget())}
                      </text>
                    </Show>
                  </box>
                </box>
              )
            }}
          </For>
        </box>
      </Show>

      <Show when={activeGoal() !== null}>
        <box
          height={1}
          width="100%"
          backgroundColor={props.palette.bgElevated}
          paddingLeft={2}
          paddingRight={2}
          flexShrink={0}
          onMouseUp={() => {
            const goal = activeGoal()
            if (!goal) return
            const shouldResume = shouldResumeActiveGoal(goal)
            void props.bridge.pauseResumeGoal?.(shouldResume ? 'resume' : 'pause')
          }}
        >
          <text
            fg={
              activeGoal()?.phase === 'blocked'
                ? props.palette.fgWarning
                : activeGoal()?.phase === 'paused'
                  ? props.palette.fgMuted
                  : props.palette.fgAccent
            }
            wrapMode="none"
            truncate={true}
          >
            {goalBarSummary()}
          </text>
        </box>
      </Show>

      <Show when={stagedAttachmentsRows() > 0}>
        <box
          height={1}
          width="100%"
          flexDirection="row"
          gap={2}
          overflow="hidden"
          backgroundColor={props.palette.bgPanel}
          paddingLeft={2}
          paddingRight={2}
          flexShrink={0}
        >
          <Show when={visibleAttachmentRail().hasPrev}>
            <text fg={props.palette.fgMuted} wrapMode="none" flexShrink={0}>
              ‹
            </text>
          </Show>
          <For each={visibleAttachmentRail().items}>
            {(entry) => {
              const isFocused = () => focusedAttachmentIdx() === entry.index
              return (
                <box
                  flexDirection="row"
                  flexShrink={0}
                  backgroundColor={isFocused() ? props.palette.bgSelected : undefined}
                >
                  <text
                    fg={
                      isFocused()
                        ? props.palette.fgAccent
                        : entry.item.kind === 'image'
                          ? props.palette.fgAccent
                          : props.palette.fgBase
                    }
                    attributes={isFocused() ? TextAttributes.BOLD : undefined}
                    wrapMode="none"
                    onMouseUp={() => {
                      setFocusedAttachmentIdx(entry.index)
                      if (entry.item.kind === 'image' && entry.item.imageIndex !== undefined) {
                        openStagedImagePreview(entry.item.imageIndex)
                      }
                    }}
                  >
                    {`${entry.item.kind === 'image' ? (isEn() ? '[Image]' : '[图像]') : (isEn() ? '[File]' : '[文件]')} ${middleEllipsizePath(entry.item.label, 24)}`}
                  </text>
                  <text
                    fg={isFocused() ? props.palette.fgDanger : props.palette.fgMuted}
                    wrapMode="none"
                    onMouseUp={(evt: MouseEvent) => {
                      evt.stopPropagation()
                      props.bridge.removeStagedAttachment?.(entry.item.path)
                      setFocusedAttachmentIdx(null)
                    }}
                  >
                    {' [×]'}
                  </text>
                </box>
              )
            }}
          </For>
          <Show when={visibleAttachmentRail().hasNext}>
            <text fg={props.palette.fgMuted} wrapMode="none" flexShrink={0}>
              ›
            </text>
          </Show>
        </box>
      </Show>

      <Show when={inlineErrorLines().length > 0}>
        <box
          flexDirection="column"
          width="100%"
          backgroundColor={props.palette.bgElevated}
          paddingLeft={2}
          paddingRight={2}
          flexShrink={0}
        >
          <For each={inlineErrorLines()}>
            {(line) => (
              <text height={1} fg={props.palette.fgDanger} wrapMode="none">
                {line}
              </text>
            )}
          </For>
        </box>
      </Show>

      <box
        flexDirection="column"
        width="100%"
        backgroundColor={props.palette.bgPanel}
        border={['left']}
        borderColor={accentBarColor()}
        customBorderChars={promptSplitBorder}
        paddingTop={isTinyRows() ? 0 : 1}
        paddingBottom={isTinyRows() ? 0 : 1}
        paddingLeft={2}
        paddingRight={2}
        gap={isTinyRows() ? 0 : 1}
        flexShrink={0}
      >
        <input
          ref={(el: InputRenderable) => {
            inputRef = el
          }}
          width="100%"
          value={draft()}
          maxLength={16000}
          focused={!props.disabled && !props.bridge.state.leaderPending}
          placeholder={placeholderText()}
          placeholderColor={props.palette.fgMuted}
          textColor={props.palette.fgBase}
          focusedTextColor={props.palette.fgBase}
          backgroundColor={props.palette.bgPanel}
          focusedBackgroundColor={props.palette.bgPanel}
          onInput={(nextValue: string) => handleDraftChange(nextValue)}
          onSubmit={(submittedValue: string) => submitPromptText(submittedValue)}
        />

        <box height={1} width="100%" flexShrink={0}>
          <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
            <Show when={metadataParts().mode.length > 0}>
              <span style={{ fg: accentBarColor(), attributes: TextAttributes.BOLD }}>
                {metadataParts().mode}
              </span>
            </Show>
            <Show when={metadataParts().model.length > 0}>
              <Show when={metadataParts().mode.length > 0}>
                <span style={{ fg: props.palette.fgMuted }}>{' · '}</span>
              </Show>
              <span style={{ fg: props.palette.fgBase }}>{metadataParts().model}</span>
            </Show>
            <Show when={metadataParts().effort.length > 0}>
              <span style={{ fg: props.palette.fgMuted }}>{' · '}</span>
              <span style={{ fg: props.palette.fgMuted }}>{metadataParts().effort}</span>
            </Show>
            <Show when={metadataParts().right.length > 0}>
              <span>{metadataParts().spacer}</span>
              <span
                style={{
                  fg: metadataParts().rightHighlighted
                    ? props.palette.fgWarning
                    : props.palette.fgSubtle,
                }}
              >
                {metadataParts().right}
              </span>
            </Show>
          </text>
        </box>
      </box>

      <Show
        when={variant() === 'session'}
        fallback={
          <box
            height={isTinyRows() ? 1 : 2}
            paddingTop={isTinyRows() ? 0 : 1}
            width="100%"
            flexDirection="row"
            justifyContent="flex-end"
            backgroundColor={props.palette.bgBase}
            flexShrink={0}
          >
            <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
              <span style={{ fg: props.palette.fgBase }}>Shift+Tab</span>
              <span style={{ fg: props.palette.fgMuted }}>{isEn() ? ' mode  ' : ' 模式  '}</span>
              <span style={{ fg: props.palette.fgBase }}>Ctrl+P</span>
              <span style={{ fg: props.palette.fgMuted }}>{isEn() ? ' commands' : ' 命令'}</span>
            </text>
          </box>
        }
      >
        <box
          height={1}
          width="100%"
          backgroundColor={props.palette.bgBase}
          paddingLeft={1}
          paddingRight={1}
          flexShrink={0}
        >
          <Show
            when={sessionStatusLayout().fitsStyled}
            fallback={
              <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
                {sessionStatusLayout().fallbackLine}
              </text>
            }
          >
            <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
              <Show
                when={sessionStatusLayout().kind !== 'cwd'}
                fallback={<span style={{ fg: props.palette.fgMuted }}>{sessionStatusLayout().leftPlain}</span>}
              >
                <Show when={sessionStatusLayout().leftPrefix.length > 0}>
                  <span style={{ fg: props.palette.fgWarning }}>{sessionStatusLayout().leftPrefix}</span>
                </Show>
                <span style={{ fg: props.palette.fgBase }}>{sessionStatusLayout().leftKey}</span>
                <span style={{ fg: props.palette.fgMuted }}>{sessionStatusLayout().leftSuffix}</span>
              </Show>
              <span>{sessionStatusLayout().spacer}</span>
              <Show when={sessionStatusLayout().meterText.length > 0}>
                <span style={{ fg: props.palette.fgMuted }}>{sessionStatusLayout().meterText}</span>
                <span style={{ fg: props.palette.fgSubtle }}>{' · '}</span>
              </Show>
              <span style={{ fg: props.palette.fgBase }}>{sessionStatusLayout().cmdKey}</span>
              <span style={{ fg: props.palette.fgMuted }}>{sessionStatusLayout().cmdAction}</span>
            </text>
          </Show>
        </box>
      </Show>
    </box>
    </Show>
  )
}
