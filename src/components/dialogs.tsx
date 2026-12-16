/**
 * Single-surface unified OpenCode modal primitives (`bgPanel` surface over dimmed
 * backdrop, `DIALOG_INSET = 3` horizontal breathing room, `gap={1}` vertical rhythm,
 * `┃` 1-cell selection rail, category headers, single-row detail captions, and
 * `<action in fgBase> <key in fgMuted>` footer items), momentum list navigation,
 * and core workspace dialogs (Command Palette, Sessions/Outline/Import,
 * Models/Effort/Presets, Themes, Skills Catalog, MCP Servers, Workspace Changes/Diffs,
 * Context & Telemetry Status Inspector, Terminal Image Preview, and Help).
 */
import type { CommandDescriptor } from '@deepseek-ai/dsh-commands'
import { TextAttributes, type BorderCharacters, type KeyEvent, type MouseEvent } from '@opentui/core'
import { useKeyboard, type JSX } from '@opentui/solid'
import { For, Match, Show, Switch, createEffect, createMemo, createSignal } from 'solid-js'
import { groupModelsByProvider, scoreTokenizedModelMatch } from '../bridge/fleet-bridge.ts'
import {
  DEFAULT_KEYBINDS,
  THEME_CATALOG,
  THEME_NAMES,
  formatModelBadgePreservingName,
  measureTerminalColumns,
  middleEllipsizePath,
  resolveModalBorderColor,
} from '../theme/opencode-theme.ts'
import type {
  ActiveDialogKind,
  CordisTuiBridge,
  ImagePreviewEntry,
  KeybindActionId,
  ModelOptionItem,
  ModelProviderGroup,
  SemanticThemePalette,
  SessionSummaryItem,
  TerminalAdaptationState,
  ThemeModeName,
  ThemeName,
  TranscriptImageItem,
  UiLocale,
  WorkspaceChangedFileRow,
  WorkspaceFileDiffView,
} from '../types.ts'
import { formatCompactTokenCount, formatContextMeterSummary } from './prompt-bar.tsx'

export { formatCompactTokenCount }

export interface ModalFooterActionItem {
  readonly label: string
  readonly key: string
  readonly onPress?: () => void
}

export interface ModalFooterActionsConfig {
  readonly secondary?: ReadonlyArray<ModalFooterActionItem>
  readonly primary?: ReadonlyArray<ModalFooterActionItem>
}

export function formatGraphicsProtocolLabel(
  caps: Partial<TerminalAdaptationState> | undefined,
  short = false,
): string {
  const resolved =
    caps?.graphicsProtocol
    ?? (caps?.multiplexer === 'tmux'
      ? 'blocks'
      : caps?.kittyGraphics
        ? 'kitty'
        : caps?.sixelGraphics
          ? 'sixel'
          : 'blocks')
  if (resolved === 'kitty') return short ? 'Kitty' : 'Kitty Graphics'
  if (resolved === 'sixel') return short ? 'Sixel' : 'Sixel'
  return short ? 'Half-block' : 'Half-block 24-bit'
}

function formatByteSize(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`
  return `${Math.floor(bytes)} B`
}

export function localizeGoalPhase(phase: string | undefined, isEn: boolean): string {
  if (isEn) return phase ?? 'active'
  switch (phase) {
    case 'paused':
      return '已暂停'
    case 'blocked':
      return '受阻'
    case 'complete':
      return '已完成'
    default:
      return '进行中'
  }
}

export function isModalEnterKey(evt: KeyEvent): boolean {
  return (
    (evt.name === 'return' || evt.name === 'enter' || evt.name === 'kpenter' || evt.name === 'linefeed')
    && !evt.ctrl
    && !evt.meta
    && !evt.option
  )
}

export function clampModalIndex(idx: number, length: number): number {
  return length <= 0 ? 0 : Math.max(0, Math.min(idx, length - 1))
}

export function consumeModalKey(evt: KeyEvent): void {
  evt.preventDefault()
  evt.stopPropagation()
}

export function stepListIndexWithMomentum(
  evt: KeyEvent,
  currentIdx: number,
  totalCount: number,
  options?: { readonly pageSize?: number; readonly readOnlyKeys?: boolean },
): number | null {
  if (totalCount <= 0) return null
  const clamped = clampModalIndex(currentIdx, totalCount)
  const last = totalCount - 1
  const page = Math.max(3, options?.pageSize ?? 6)
  const ro = Boolean(options?.readOnlyKeys)
  if (evt.name === 'up' || (ro && !evt.ctrl && !evt.meta && evt.name === 'k')) return Math.max(0, clamped - 1)
  if (evt.name === 'down' || (ro && !evt.ctrl && !evt.meta && evt.name === 'j')) return Math.min(last, clamped + 1)
  if (evt.name === 'pageup' || (ro && evt.ctrl && evt.name === 'u')) return Math.max(0, clamped - page)
  if (evt.name === 'pagedown' || (ro && evt.ctrl && evt.name === 'd')) return Math.min(last, clamped + page)
  if (evt.name === 'home') return 0
  if (evt.name === 'end') return last
  return null
}

export function formatListPositionIndicator(activeIdx: number, totalCount: number, isEn: boolean): string {
  if (totalCount <= 0) return isEn ? '0 / 0' : '第 0 / 0 项'
  const oneBased = clampModalIndex(activeIdx, totalCount) + 1
  return isEn ? `${oneBased} / ${totalCount}` : `第 ${oneBased} / ${totalCount} 项`
}

export function sliceModalWindow<T>(
  list: readonly T[],
  activeIdx: number,
  maxRows: number,
): ReadonlyArray<{ readonly item: T; readonly index: number }> {
  if (list.length <= maxRows) return list.map((item, index) => ({ item, index }))
  const start = Math.max(0, Math.min(activeIdx - Math.floor(maxRows / 2), list.length - maxRows))
  return list.slice(start, start + maxRows).map((item, offset) => ({ item, index: start + offset }))
}

function takePrefixColumns(text: string, maxCols: number): string {
  let out = ''
  let used = 0
  for (const ch of text) {
    const w = measureTerminalColumns(ch)
    if (used + w > maxCols) break
    out += ch
    used += w
  }
  return out
}

function truncateEndColumns(rawText: string, maxCols: number): string {
  const clean = rawText.replace(/[\r\n\t]+/g, ' ').trimEnd()
  const budget = Math.floor(maxCols)
  if (budget <= 0 || clean.length === 0) return ''
  if (!Number.isFinite(maxCols) || measureTerminalColumns(clean) <= budget) return clean
  if (budget <= 3) {
    const prefix = takePrefixColumns(clean, budget)
    return prefix.length > 0 ? prefix : '.'.repeat(budget)
  }
  return `${takePrefixColumns(clean, budget - 3).trimEnd()}...`
}

export function computeModalRowInnerCols(terminalWidth: number, dialogWidth = 78): number {
  const boxWidth = Math.max(32, Math.min(dialogWidth, terminalWidth - 4))
  const inset = boxWidth >= 54 ? 3 : 2
  // Account for 1-cell left border + 1-cell left selection rail + 1-cell left/right row padding.
  return Math.max(16, boxWidth - inset * 2 - 4)
}

function measureFooterItemCols(item: ModalFooterActionItem): number {
  return measureTerminalColumns(item.label) + (item.key.length > 0 ? 1 + measureTerminalColumns(item.key) : 0)
}

function parseLegacyFooterActions(raw: string): ModalFooterActionsConfig {
  const parts = raw
    .split('·')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  const parsed: ModalFooterActionItem[] = parts.map((segment) => {
    const tokens = segment.split(/\s+/)
    if (tokens.length <= 1) return { label: segment, key: '' }
    const first = tokens[0] ?? ''
    const last = tokens[tokens.length - 1] ?? ''
    const firstLooksLikeKey = /^(?:esc|tab|enter|space|up\/down|↑\/↓|←\/→|ctrl\+|shift\+|alt\+|pgup|[a-z0-9]\/[a-z0-9]|[a-z])$/i.test(first)
    if (firstLooksLikeKey) {
      return { label: tokens.slice(1).join(' '), key: first.toLowerCase() === 'enter' ? 'enter' : first }
    }
    return { label: tokens.slice(0, -1).join(' '), key: last }
  })
  if (parsed.length <= 1) return { primary: parsed }
  const closeIdx = parsed.findIndex((p) => p.key.toLowerCase() === 'esc')
  if (closeIdx >= 0) {
    const primary = parsed.slice(Math.max(0, closeIdx - 1))
    const secondary = parsed.slice(0, Math.max(0, closeIdx - 1))
    return { secondary, primary }
  }
  return { secondary: parsed.slice(0, -1), primary: parsed.slice(-1) }
}

const MODAL_SURFACE_BORDER_CHARS: BorderCharacters = {
  topLeft: '',
  topRight: '',
  bottomLeft: '',
  bottomRight: '',
  horizontal: ' ',
  vertical: ' ',
  topT: '',
  bottomT: '',
  leftT: '',
  rightT: '',
  cross: '',
}

export function ModalSurfaceShell(props: {
  width: number
  height: number
  dialogWidth?: number
  palette: SemanticThemePalette
  title: string
  positionText?: string
  listLength?: number
  subtitle?: string
  errorText?: string
  footer?: string
  footerActions?: ModalFooterActionsConfig
  onDismiss?: () => void
  children: JSX.Element
}): JSX.Element {
  const boxWidth = () => Math.max(32, Math.min(props.dialogWidth ?? 72, props.width - 4))
  const compactV = () => props.height < 24
  const boxMaxHeight = () => Math.max(10, props.height >= 32 ? props.height - 2 : props.height)
  const inset = () => (boxWidth() >= 54 ? 3 : 2)
  const innerCols = () => Math.max(20, boxWidth() - inset() * 2 - 1)

  const showPosition = () =>
    Boolean(props.positionText) && props.listLength !== undefined

  const resolvedFooter = createMemo<{
    readonly secondary: ReadonlyArray<ModalFooterActionItem>
    readonly primary: ReadonlyArray<ModalFooterActionItem>
  } | null>(() => {
    const source =
      props.footerActions !== undefined
        ? props.footerActions
        : props.footer && props.footer.trim().length > 0
          ? parseLegacyFooterActions(props.footer)
          : null
    if (!source) return null

    const primary = source.primary ?? []
    const secondaryAll = source.secondary ?? []
    let primaryCols = 0
    for (let i = 0; i < primary.length; i += 1) {
      if (i > 0) primaryCols += 2
      primaryCols += measureFooterItemCols(primary[i]!)
    }

    const maxSecondaryItems = props.width < 68 ? Math.min(2, secondaryAll.length) : secondaryAll.length
    const budget = innerCols() - (primaryCols > 0 ? primaryCols + 2 : 0)
    const secondary: ModalFooterActionItem[] = []
    let used = 0
    for (let i = 0; i < maxSecondaryItems; i += 1) {
      const candidate = secondaryAll[i]!
      const cost = (secondary.length > 0 ? 2 : 0) + measureFooterItemCols(candidate)
      if (used + cost > budget) break
      secondary.push(candidate)
      used += cost
    }
    return { secondary, primary }
  })

  return (
    <box
      position="absolute"
      left={0}
      top={0}
      width={props.width}
      height={props.height}
      zIndex={3000}
      alignItems="center"
      justifyContent="center"
      backgroundColor={undefined}
      onMouseUp={() => props.onDismiss?.()}
    >
      <box
        width={boxWidth()}
        maxHeight={boxMaxHeight()}
        flexDirection="column"
        border={['left']}
        customBorderChars={MODAL_SURFACE_BORDER_CHARS}
        borderColor={resolveModalBorderColor(props.palette)}
        backgroundColor={props.palette.bgPanel}
        paddingTop={compactV() ? 0 : 1}
        paddingBottom={compactV() ? 0 : 1}
        paddingLeft={inset()}
        paddingRight={inset()}
        gap={compactV() ? 0 : 1}
        onMouseUp={(evt: MouseEvent) => evt.stopPropagation()}
      >
        <box
          flexDirection="row"
          justifyContent="space-between"
          height={1}
          overflow="hidden"
          width="100%"
          gap={2}
          flexShrink={0}
        >
          <text
            fg={props.palette.fgBase}
            attributes={TextAttributes.BOLD}
            wrapMode="none"
            truncate={true}
            flexShrink={1}
          >
            {props.title}
          </text>
          <box
            flexShrink={0}
            onMouseDown={(evt: MouseEvent) => {
              evt.stopPropagation()
              props.onDismiss?.()
            }}
          >
            <text fg={props.palette.fgMuted} wrapMode="none" flexShrink={0}>
              {showPosition() ? `${props.positionText} · esc` : 'esc'}
            </text>
          </box>
        </box>
        <Show when={Boolean(props.subtitle)}>
          <text fg={props.palette.fgMuted} wrapMode="word" flexShrink={0}>
            {props.subtitle}
          </text>
        </Show>
        <Show when={Boolean(props.errorText)}>
          <box backgroundColor={props.palette.bgElevated} paddingLeft={1} paddingRight={1} width="100%" flexShrink={0}>
            <text fg={props.palette.fgDanger} wrapMode="word">
              {props.errorText}
            </text>
          </box>
        </Show>
        <box flexDirection="column" gap={compactV() ? 0 : 1} width="100%">
          {props.children}
        </box>
        <Show when={resolvedFooter() !== null}>
          <box
            flexDirection="row"
            justifyContent="space-between"
            alignItems="center"
            height={1}
            overflow="hidden"
            width="100%"
            flexShrink={0}
          >
            <box flexDirection="row" gap={2} overflow="hidden" flexShrink={1}>
              <For each={resolvedFooter()?.secondary ?? []}>
                {(item) => (
                  <box
                    flexDirection="row"
                    flexShrink={0}
                    onMouseDown={(evt: MouseEvent) => {
                      evt.stopPropagation()
                      if (item.onPress) item.onPress()
                      else if (item.key.toLowerCase() === 'esc') props.onDismiss?.()
                    }}
                  >
                    <text wrapMode="none">
                      <span style={{ fg: props.palette.fgBase }}>{item.label}</span>
                      <Show when={item.key.length > 0}>
                        <span style={{ fg: props.palette.fgMuted }}>{` ${item.key}`}</span>
                      </Show>
                    </text>
                  </box>
                )}
              </For>
            </box>
            <Show when={(resolvedFooter()?.primary.length ?? 0) > 0}>
              <box flexDirection="row" gap={2} flexShrink={0}>
                <For each={resolvedFooter()?.primary ?? []}>
                  {(item) => (
                    <box
                      flexDirection="row"
                      flexShrink={0}
                      onMouseDown={(evt: MouseEvent) => {
                        evt.stopPropagation()
                        if (item.onPress) item.onPress()
                        else if (item.key.toLowerCase() === 'esc') props.onDismiss?.()
                      }}
                    >
                      <text wrapMode="none">
                        <span style={{ fg: props.palette.fgBase }}>{item.label}</span>
                        <Show when={item.key.length > 0}>
                          <span style={{ fg: props.palette.fgMuted }}>{` ${item.key}`}</span>
                        </Show>
                      </text>
                    </box>
                  )}
                </For>
              </box>
            </Show>
          </box>
        </Show>
      </box>
    </box>
  )
}

export function ModalCategoryHeader(props: {
  title: string
  first?: boolean
  palette: SemanticThemePalette
}): JSX.Element {
  return (
    <box paddingTop={props.first ? 0 : 1} paddingLeft={2} height={props.first ? 1 : 2} flexShrink={0}>
      <text fg={props.palette.fgMuted} attributes={TextAttributes.BOLD} wrapMode="none" truncate={true}>
        {props.title}
      </text>
    </box>
  )
}

export function ModalDetailCaption(props: {
  text: string
  palette: SemanticThemePalette
}): JSX.Element {
  return (
    <box width="100%" paddingLeft={2} paddingRight={1} flexShrink={0}>
      <text fg={props.palette.fgMuted} wrapMode="word">
        {props.text.trim().length > 0 ? props.text : ' '}
      </text>
    </box>
  )
}

export function ModalFilterInput(props: {
  value: string
  placeholder: string
  palette: SemanticThemePalette
  focused?: boolean
  prefix?: string
  onMouseDown?: (evt: MouseEvent) => void
  onInput: (val: string) => void
  onSubmit: () => void
}): JSX.Element {
  return (
    <box
      flexDirection="row"
      alignItems="center"
      gap={1}
      backgroundColor={props.palette.bgElevated}
      paddingLeft={1}
      paddingRight={1}
      width="100%"
      flexShrink={0}
      onMouseDown={(evt: MouseEvent) => {
        evt.stopPropagation()
        props.onMouseDown?.(evt)
      }}
    >
      <Show when={Boolean(props.prefix)}>
        <text fg={props.palette.fgAccent} wrapMode="none" flexShrink={0}>
          {props.prefix}
        </text>
      </Show>
      <input
        flexGrow={1}
        value={props.value}
        focused={props.focused ?? true}
        placeholder={props.placeholder}
        placeholderColor={props.palette.fgSubtle}
        textColor={props.palette.fgBase}
        focusedTextColor={props.palette.fgBase}
        backgroundColor={props.palette.bgElevated}
        focusedBackgroundColor={props.palette.bgElevated}
        onInput={props.onInput}
        onSubmit={() => props.onSubmit()}
      />
    </box>
  )
}

export function ModalSelectableRow(props: {
  active: boolean
  current?: boolean
  left: string
  right?: string
  palette: SemanticThemePalette
  leftColor?: string
  rightColor?: string
  maxCols?: number
  onSelect?: () => void
  onMouseDown?: (evt: MouseEvent) => void
}): JSX.Element {
  const markerCols = () => (props.current === undefined ? 0 : 2)
  const rowPair = createMemo(() => {
    const leftClean = props.left.replace(/[\r\n\t]+/g, ' ').trimEnd()
    const rightRaw = (props.right ?? '').replace(/[\r\n\t]+/g, ' ').trim()
    if (props.maxCols === undefined || !Number.isFinite(props.maxCols) || props.maxCols <= 0) {
      return { left: leftClean, right: rightRaw }
    }
    const avail = Math.max(4, Math.floor(props.maxCols) - markerCols())
    if (rightRaw.length === 0) return { left: truncateEndColumns(leftClean, avail), right: '' }
    const lw = measureTerminalColumns(leftClean)
    const rw = measureTerminalColumns(rightRaw)
    if (lw + 2 + rw <= avail) return { left: leftClean, right: rightRaw }
    const rightBudget =
      rw <= Math.ceil(avail * 0.55)
        ? rw
        : Math.max(4, avail - Math.min(lw, Math.max(4, Math.floor(avail * 0.45))) - 2)
    const fittedRight = rw <= rightBudget ? rightRaw : truncateEndColumns(rightRaw, rightBudget)
    return {
      left: truncateEndColumns(leftClean, Math.max(4, avail - measureTerminalColumns(fittedRight) - 2)),
      right: fittedRight,
    }
  })

  return (
    <box
      flexDirection="row"
      alignItems="center"
      height={1}
      width="100%"
      overflow="hidden"
      flexShrink={0}
      onMouseDown={(evt: MouseEvent) => {
        evt.stopPropagation()
        props.onMouseDown?.(evt)
        props.onSelect?.()
      }}
    >
      <text
        width={1}
        flexShrink={0}
        fg={props.active ? (props.leftColor ?? props.palette.fgAccent) : props.palette.bgPanel}
      >
        {props.active ? '┃' : ' '}
      </text>
      <box
        flexDirection="row"
        flexGrow={1}
        justifyContent="space-between"
        alignItems="center"
        gap={rowPair().right.length > 0 ? 2 : 0}
        height={1}
        overflow="hidden"
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={props.active ? props.palette.bgSelected : undefined}
      >
        <text
          fg={props.leftColor ?? props.palette.fgBase}
          attributes={props.active ? TextAttributes.BOLD : undefined}
          wrapMode="none"
          truncate={true}
          flexShrink={1}
        >
          <Show when={props.current !== undefined}>
            <span
              style={{
                fg: props.current
                  ? (props.active ? props.palette.fgAccent : props.palette.fgSuccess)
                  : props.palette.fgMuted,
              }}
            >
              {props.current ? '▪ ' : '  '}
            </span>
          </Show>
          {rowPair().left}
        </text>
        <Show when={rowPair().right.length > 0}>
          <text
            fg={props.rightColor ?? props.palette.fgMuted}
            wrapMode="none"
            truncate={true}
            flexShrink={0}
          >
            {rowPair().right}
          </text>
        </Show>
      </box>
    </box>
  )
}

export function ModalTabStrip<T extends string>(props: {
  tabs: ReadonlyArray<{ readonly id: T; readonly label: string }>
  active: T
  palette: SemanticThemePalette
  onSelect?: (id: T) => void
}): JSX.Element {
  return (
    <box flexDirection="row" gap={3} height={1} overflow="hidden" width="100%" flexShrink={0}>
      <For each={props.tabs}>
        {(tab) => {
          const current = () => tab.id === props.active
          return (
            <box
              flexShrink={0}
              onMouseDown={(evt: MouseEvent) => {
                evt.stopPropagation()
                props.onSelect?.(tab.id)
              }}
            >
              <text
                fg={current() ? props.palette.fgAccent : props.palette.fgMuted}
                attributes={current() ? TextAttributes.BOLD : undefined}
                wrapMode="none"
                flexShrink={0}
              >
                {current() ? `▪ ${tab.label}` : tab.label}
              </text>
            </box>
          )
        }}
      </For>
    </box>
  )
}

const ZH_HOST_COMMAND_META: Readonly<
  Record<string, { readonly title: string; readonly subtitle: string }>
> = {
  compact: { title: '压缩会话上下文', subtitle: '压缩当前对话历史并保留关键上下文记忆' },
  export: { title: '导出当前会话记录', subtitle: '将当前会话导出为归档文件或脱敏 Markdown 记录' },
  feedback: { title: '提交回复质量反馈', subtitle: '对最新一轮助手回复提交评价反馈' },
  goal: { title: '管理会话持续目标', subtitle: '设置、暂停、恢复或清除当前会话的推进目标' },
  permission: { title: '切换沙箱与审批预设', subtitle: '切换沙箱隔离策略与工具执行审批模式' },
  plan: { title: '切换计划协作模式', subtitle: '进入或退出先规划后执行的协作模式' },
  login: { title: '登录官方账号', subtitle: '启动 DeepSeek 官方账号授权或粘贴远程 SSH 回调' },
  account: { title: '打开账号与凭证中心', subtitle: '管理官方账号、API 密钥、OAuth 与外部连接器' },
  apikey: { title: '配置多提供商密钥', subtitle: '录入或清除 DeepSeek、OpenAI、Anthropic 等 API 密钥' },
  model: { title: '切换当前模型路由', subtitle: '选择模型提供商、模型名称与推理强度档位' },
  effort: { title: '循环切换推理强度', subtitle: '在当前模型支持的推理强度档位之间切换' },
  mcp: { title: '管理 MCP 服务', subtitle: '查看 MCP 服务连接状态或重启异常服务' },
  plugins: { title: '管理插件包与配置', subtitle: '启用或停用插件包、浏览插件市场并调整实时设置' },
  market: { title: '搜索安装扩展插件', subtitle: '从插件市场检索并安装扩展插件包' },
  settings: { title: '打开实时配置面板', subtitle: '查看与编辑已加载插件的实时配置项' },
  skills: { title: '浏览可用技能目录', subtitle: '查看当前工作区与扩展包已发现的技能列表' },
  jobs: { title: '管理后台运行任务', subtitle: '查看或终止当前会话后台进程、工作流与子代理' },
  tasks: { title: '打开任务与定时面板', subtitle: '查看目标、待办清单、协作看板、后台任务与定时提醒' },
  schedule: { title: '管理定时提醒任务', subtitle: '查看、暂停、恢复或删除定时执行的任务' },
  changes: { title: '查看工作区变更差异', subtitle: '浏览当前会话修改的文件列表与统一差异片段' },
  sessions: { title: '浏览与切换历史会话', subtitle: '搜索切换本地会话、重命名、分支、归档或导入对话' },
  timeline: { title: '查看轮次大纲与跳转', subtitle: '按轮次浏览当前会话提问与回复，支持跳转或创建分支' },
  import: { title: '导入对话归档文件', subtitle: '将导出的 DeepSeek 对话归档文件导入为本地会话' },
  status: { title: '查看运行状态概览', subtitle: '汇总查看剩余上下文、令牌拆解、账号状态、MCP 与工作区信息' },
  context: { title: '查看剩余上下文拆解', subtitle: '查看剩余上下文窗口、系统/工具/消息令牌构成与缓存命中统计' },
  stats: { title: '查看会话性能统计', subtitle: '查看轮次步数、首字延迟、解码速率与模型工具耗时' },
  images: { title: '预览会话图像', subtitle: '在终端内预览当前会话附件图像与交付物图像' },
  fork: { title: '从当前会话创建分支', subtitle: '复制当前会话历史并创建独立分支会话' },
  rename: { title: '重命名当前会话', subtitle: '修改当前对话会话的显示标题' },
  archive: { title: '归档当前会话', subtitle: '将当前会话移入已归档列表' },
  copy: { title: '复制最新助手回复', subtitle: '将最新一轮助手完整回复复制到系统剪贴板' },
  help: { title: '查看快捷键与语法帮助', subtitle: '查看全局快捷键组合与输入框前缀语法说明' },
  clear: { title: '清空并开始新会话', subtitle: '清空当前对话视图并创建新会话' },
  new: { title: '创建新会话', subtitle: '在当前工作区开启全新对话会话' },
  reset: { title: '重置当前会话', subtitle: '重置当前会话上下文状态' },
  undo: { title: '撤销上一轮变更', subtitle: '回退最近一轮会话操作' },
  redo: { title: '重做已撤销变更', subtitle: '恢复最近一次撤销的会话操作' },
  preset: { title: '切换代理预设', subtitle: '切换当前会话使用的代理角色预设' },
  team: { title: '管理协作代理团队', subtitle: '查看多代理团队共享看板与任务认领状态' },
  subagent: { title: '查看子代理会话', subtitle: '浏览、引导、中断或切换至子代理执行会话' },
  todo: { title: '查看会话待办清单', subtitle: '查看当前会话的待办事项与完成进度' },
  theme: { title: '切换主题配色', subtitle: '切换终端配色方案与深浅色模式' },
  logout: { title: '退出当前官方账号', subtitle: '清除本机保存的官方账号登录会话' },
}

const EN_HOST_COMMAND_META: Readonly<
  Record<string, { readonly title: string; readonly subtitle: string }>
> = {
  compact: { title: 'Compact Context', subtitle: 'Compact conversation history while retaining core context' },
  export: { title: 'Export Session Log', subtitle: 'Export current session archive or sanitized Markdown log' },
  feedback: { title: 'Send Reply Feedback', subtitle: 'Submit quality feedback on the latest assistant reply' },
  goal: { title: 'Manage Session Goal', subtitle: 'Set, pause, resume, or clear the active session goal' },
  permission: { title: 'Switch Permission Preset', subtitle: 'Change sandbox policy and tool approval preset' },
  plan: { title: 'Toggle Plan Mode', subtitle: 'Enter or leave structured plan collaboration mode' },
  context: { title: 'Inspect Context & Telemetry', subtitle: 'Inspect remaining context window, token breakdown, and session stats' },
  stats: { title: 'Session Performance Stats', subtitle: 'View turns, steps, TTFT, tok/s, and LLM vs tool latency' },
  images: { title: 'Preview Session Images', subtitle: 'Preview attached and presented images inline in terminal' },
  timeline: { title: 'Turn Outline & Jump', subtitle: 'Jump to a conversation turn or fork session from a turn' },
  market: { title: 'Plugin Market', subtitle: 'Search and install extension bundles from plugin market' },
  fork: { title: 'Fork Current Session', subtitle: 'Branch a new session from current conversation history' },
  rename: { title: 'Rename Current Session', subtitle: 'Update display title of the active session' },
  archive: { title: 'Archive Current Session', subtitle: 'Archive the active conversation session' },
  copy: { title: 'Copy Latest Reply', subtitle: 'Copy the latest assistant message to clipboard' },
}

function stripCliUsageSyntax(raw: string): string {
  return raw
    .replace(/\s*\(\s*\[[^\)]*\]\s*\)/g, '')
    .replace(/\s*\[<[^\]]+\][^\s]*/g, '')
    .replace(/\s*\[[a-z0-9_|-]+(?:\|[a-z0-9_|-]+)+\]/gi, '')
    .replace(/\s*<[a-z0-9_|-]+>/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function localizeDynamicSlashCommand(
  cmd: CommandDescriptor,
  isEn: boolean,
): { readonly title: string; readonly subtitle: string } {
  const key = cmd.name.trim().toLowerCase()
  if (!isEn) {
    const mapped = ZH_HOST_COMMAND_META[key]
    if (mapped) return mapped
    const cleaned = stripCliUsageSyntax(cmd.description ?? '')
    const hasCjk = /[\u4e00-\u9fff]/.test(cleaned)
    return {
      title: `/${cmd.name}`,
      subtitle: hasCjk && cleaned.length > 0 ? cleaned : `执行 /${cmd.name} 斜杠命令`,
    }
  }
  const enMapped = EN_HOST_COMMAND_META[key]
  if (enMapped) return enMapped
  const cleanedEn = stripCliUsageSyntax(cmd.description ?? '')
  const hasOnlyCjk = /[\u4e00-\u9fff]/.test(cleanedEn) && !/[a-zA-Z]{3,}/.test(cleanedEn)
  return {
    title: `/${cmd.name}`,
    subtitle: !hasOnlyCjk && cleanedEn.length > 0 ? cleanedEn : `Run /${cmd.name} command`,
  }
}

interface PaletteActionRow {
  readonly id: string
  readonly category: string
  readonly title: string
  readonly subtitle: string
  readonly shortcut: string
  readonly searchText: string
  readonly run: () => void
}

function CommandPaletteModal(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  onOpenDialog: (dialog: ActiveDialogKind) => void
  onClose: () => void
}): JSX.Element {
  const [query, setQuery] = createSignal('')
  const [selected, setSelected] = createSignal(0)
  const rowCols = createMemo(() => computeModalRowInnerCols(props.width, 68))

  const allRows = createMemo<readonly PaletteActionRow[]>(() => {
    const en = props.isEn
    const catRecommended = en ? 'Suggested' : '常用推荐'
    const catWorkspace = en ? 'Session & Workspace' : '会话与工作区'
    const catExtensions = en ? 'Extensions & UI' : '扩展与界面'
    const catCommands = en ? 'Slash Commands' : '斜杠命令'

    const builtins: PaletteActionRow[] = [
      {
        id: 'b:account',
        category: catRecommended,
        title: en ? 'Account & Credentials' : '账号与凭证中心',
        subtitle: en
          ? 'Sign in with DeepSeek Account, paste SSH callback, or configure API keys'
          : 'DeepSeek 官方账号登录、远程 SSH 回调粘贴与多提供商 API 密钥管理',
        shortcut: 'Ctrl+X a',
        searchText: 'account login ssh oauth apikey 账号 登录 凭证 密钥',
        run: () => props.onOpenDialog('account'),
      },
      {
        id: 'b:models',
        category: catRecommended,
        title: en ? 'Select Model & Effort' : '切换模型与推理强度',
        subtitle: en
          ? 'Choose model provider, model route, reasoning effort, and presets'
          : '选择模型提供商、推理强度档位与沙箱权限预设',
        shortcut: 'Ctrl+X m',
        searchText: 'model provider effort preset 模型 推理 预设',
        run: () => props.onOpenDialog('models'),
      },
      {
        id: 'b:new',
        category: catRecommended,
        title: en ? 'New Session' : '新建会话',
        subtitle: en ? 'Start a fresh conversation session in this workspace' : '在当前工作区开启全新对话会话',
        shortcut: 'Ctrl+X n',
        searchText: 'new session 新建 会话',
        run: () => {
          props.onClose()
          void props.bridge.createNewSession()
        },
      },
      {
        id: 'b:plan',
        category: catRecommended,
        title: en ? 'Toggle Plan Mode' : '切换计划模式',
        subtitle: en ? 'Enter or leave plan collaboration mode' : '开启或关闭先规划后执行的协作模式',
        shortcut: 'Ctrl+X p',
        searchText: 'plan mode 计划 规划',
        run: () => {
          props.onClose()
          if (props.bridge.togglePlanMode) void props.bridge.togglePlanMode()
          else void props.bridge.submitInput('/plan')
        },
      },
      {
        id: 'b:sessions',
        category: catWorkspace,
        title: en ? 'Sessions & Archive Import' : '会话管理与归档导入',
        subtitle: en
          ? 'Browse, rename, fork, or archive sessions, view turn outline, or import archives'
          : '搜索切换历史会话、重命名、分支、归档、查看轮次大纲或导入归档文件',
        shortcut: 'Ctrl+X l',
        searchText: 'sessions history outline fork rename archive import 会话 历史 大纲 分支 重命名 归档 导入',
        run: () => props.onOpenDialog('sessions'),
      },
      {
        id: 'b:changes',
        category: catWorkspace,
        title: en ? 'Workspace Changes & Diffs' : '工作区变更与差异',
        subtitle: en
          ? 'Inspect modified files and unified diff hunks in this session'
          : '查看当前会话修改的文件列表与统一差异片段',
        shortcut: 'Ctrl+X g',
        searchText: 'changes diff git 工作区 变更 差异',
        run: () => props.onOpenDialog('changes'),
      },
      {
        id: 'b:tasks',
        category: catWorkspace,
        title: en ? 'Goals, Todos & Background Jobs' : '目标、待办与后台任务',
        subtitle: en
          ? 'Inspect active goal, todo checklist, subagents, team board, workflows, and schedules'
          : '查看会话目标、待办清单、子代理、协作看板、后台进程、工作流与定时任务',
        shortcut: 'Ctrl+X j',
        searchText: 'goals todos jobs subagents team workflows schedules 目标 待办 任务 团队 工作流 定时',
        run: () => props.onOpenDialog('tasks'),
      },
      {
        id: 'b:context',
        category: catWorkspace,
        title: en ? 'Inspect remaining context & telemetry' : '查看剩余上下文与统计拆解',
        subtitle: en
          ? 'Inspect remaining context window, system/tools/messages breakdown, cache hits, and tok/s'
          : '查看剩余上下文窗口、系统/工具/消息令牌构成、缓存命中率与会话性能指标',
        shortcut: 'Ctrl+X u',
        searchText: 'context remaining tokens breakdown cache stats telemetry status 上下文 剩余 令牌 拆解 缓存 统计 状态 概览',
        run: () => props.onOpenDialog('status'),
      },
      {
        id: 'b:images',
        category: catWorkspace,
        title: en ? 'Preview session images' : '预览会话图像',
        subtitle: en
          ? 'Preview attached, tool-returned, and deliverable images inline in terminal'
          : '在终端内预览当前会话附加图像、工具输出图像与交付物图像',
        shortcut: 'Ctrl+X i',
        searchText: 'images preview kitty sixel deliverables 图像 图片 预览 交付物',
        run: () => props.onOpenDialog('image-preview'),
      },
      {
        id: 'b:effort',
        category: catWorkspace,
        title: en ? 'Cycle Reasoning Effort' : '切换推理强度',
        subtitle: en ? 'Cycle through low, medium, and high reasoning effort' : '在可用推理强度档位间循环切换',
        shortcut: 'Ctrl+X e',
        searchText: 'effort reasoning 推理 强度',
        run: () => {
          props.onClose()
          void props.bridge.cycleReasoningEffort?.()
        },
      },
      {
        id: 'b:mcp',
        category: catExtensions,
        title: en ? 'MCP Servers' : 'MCP 服务管理',
        subtitle: en ? 'Check MCP server connectivity and restart failed servers' : '查看 MCP 服务连接状态并重启异常服务',
        shortcut: 'Ctrl+X v',
        searchText: 'mcp servers tools 服务 工具',
        run: () => props.onOpenDialog('mcp'),
      },
      {
        id: 'b:plugins',
        category: catExtensions,
        title: en ? 'Plugins, Market & Live Settings' : '插件包、市场与实时设置',
        subtitle: en
          ? 'Manage plugin bundles, browse plugin market, and edit live Schemastery settings'
          : '管理已装插件包、检索插件市场并编辑 Schemastery 实时配置',
        shortcut: 'Ctrl+X s',
        searchText: 'plugins market bundles settings config 插件 市场 设置 配置',
        run: () => props.onOpenDialog('plugins'),
      },
      {
        id: 'b:skills',
        category: catExtensions,
        title: en ? 'Skills Catalog' : '技能目录',
        subtitle: en ? 'Browse discovered workspace and extension skills' : '浏览已发现的工作区与扩展包技能',
        shortcut: 'Ctrl+X k',
        searchText: 'skills catalog 技能 目录',
        run: () => props.onOpenDialog('skills'),
      },
      {
        id: 'b:themes',
        category: catExtensions,
        title: en ? 'Switch Theme' : '切换主题配色',
        subtitle: en ? 'Choose among 6 dual-mode OpenCode color themes' : '在 6 套双模式主题配色方案之间切换',
        shortcut: 'Ctrl+X t',
        searchText: 'theme color palette 主题 配色',
        run: () => props.onOpenDialog('themes'),
      },
      {
        id: 'b:mode',
        category: catExtensions,
        title: en ? 'Toggle Dark / Light Mode' : '切换明暗模式',
        subtitle: en ? 'Flip the active color theme between dark and light mode' : '在深色与浅色外观模式之间快速切换',
        shortcut: 'Ctrl+X d',
        searchText: 'dark light mode 深色 浅色 明暗',
        run: () => {
          props.bridge.toggleThemeMode()
          props.onClose()
        },
      },
      {
        id: 'b:help',
        category: catExtensions,
        title: en ? 'Keyboard & Syntax Help' : '快捷键与命令帮助',
        subtitle: en ? 'View keyboard shortcuts and prompt prefix reference' : '查看全局快捷键组合与输入语法说明',
        shortcut: 'Ctrl+X h',
        searchText: 'help shortcuts keybinds 帮助 快捷键',
        run: () => props.onOpenDialog('help'),
      },
    ]

    const dynamicRows: PaletteActionRow[] = props.bridge.state.commands.map((cmd) => {
      const localized = localizeDynamicSlashCommand(cmd, en)
      const isSkill = Boolean(cmd.isSkill)
      const skillBadge = isSkill ? (en ? ' [skill]' : ' [技能]') : ''
      return {
        id: `cmd:${cmd.name}`,
        category: catCommands,
        title: `${localized.title}${skillBadge}`,
        subtitle: localized.subtitle,
        shortcut: `/${cmd.name}`,
        searchText: `/${cmd.name} ${cmd.name} ${localized.title} ${localized.subtitle}${isSkill ? ' skill 技能' : ''}`,
        run: () => {
          const raw = query().trim()
          const line = raw.startsWith(`/${cmd.name} `) || raw === `/${cmd.name}` ? raw : `/${cmd.name}`
          props.onClose()
          void props.bridge.submitInput(line)
        },
      }
    })
    return [...builtins, ...dynamicRows]
  })

  const isFiltering = createMemo(() => query().trim().length > 0)
  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase()
    if (!q) return allRows()
    const headToken = q.split(/\s+/)[0] ?? ''
    return allRows().filter(
      (r) =>
        r.title.toLowerCase().includes(q)
        || r.subtitle.toLowerCase().includes(q)
        || r.shortcut.toLowerCase().includes(q)
        || r.searchText.toLowerCase().includes(q)
        || (headToken.startsWith('/') && r.shortcut.toLowerCase().startsWith(headToken)),
    )
  })
  const activeIdx = createMemo(() => clampModalIndex(selected(), filtered().length))
  const visibleWindow = createMemo(() => sliceModalWindow(filtered(), activeIdx(), isFiltering() ? 8 : 7))
  const activeRow = createMemo(() => filtered()[activeIdx()])

  useKeyboard((evt: KeyEvent) => {
    if (evt.name === 'escape') {
      props.onClose()
      consumeModalKey(evt)
      return
    }
    const stepped = stepListIndexWithMomentum(evt, activeIdx(), filtered().length, { pageSize: 7 })
    if (stepped !== null) {
      setSelected(stepped)
      consumeModalKey(evt)
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={68}
      palette={props.palette}
      title={props.isEn ? 'Commands' : '命令面板'}
      positionText={formatListPositionIndicator(activeIdx(), filtered().length, props.isEn)}
      listLength={filtered().length}
      onDismiss={props.onClose}
      footerActions={{
        secondary: [{ label: props.isEn ? 'navigate' : '导航', key: '↑/↓' }],
        primary: [
          { label: props.isEn ? 'run' : '执行', key: 'enter', onPress: () => filtered()[activeIdx()]?.run() },
          { label: props.isEn ? 'close' : '关闭', key: 'esc', onPress: props.onClose },
        ],
      }}
    >
      <ModalFilterInput
        value={query()}
        placeholder={props.isEn ? 'Search commands or type /command' : '搜索操作或输入 /命令'}
        palette={props.palette}
        onInput={(val) => {
          setQuery(val)
          setSelected(0)
        }}
        onSubmit={() => filtered()[activeIdx()]?.run()}
      />
      <Show
        when={filtered().length > 0}
        fallback={
          <box paddingLeft={2} flexShrink={0}>
            <text fg={props.palette.fgMuted}>
              {props.isEn ? 'No matching commands found' : '无匹配的操作或命令'}
            </text>
          </box>
        }
      >
        <box flexDirection="column" width="100%">
          <For each={visibleWindow()}>
            {(entry, winIdx) => {
              const showCat = () =>
                !isFiltering()
                && (winIdx() === 0 || visibleWindow()[winIdx() - 1]?.item.category !== entry.item.category)
              return (
                <>
                  <Show when={showCat()}>
                    <ModalCategoryHeader
                      title={entry.item.category}
                      first={winIdx() === 0}
                      palette={props.palette}
                    />
                  </Show>
                  <ModalSelectableRow
                    active={entry.index === activeIdx()}
                    left={entry.item.title}
                    right={entry.item.shortcut}
                    palette={props.palette}
                    maxCols={rowCols()}
                    onSelect={() => {
                      if (entry.index === activeIdx()) entry.item.run()
                      else setSelected(entry.index)
                    }}
                  />
                </>
              )
            }}
          </For>
        </box>
        <ModalDetailCaption text={activeRow()?.subtitle ?? ''} palette={props.palette} />
      </Show>
    </ModalSurfaceShell>
  )
}

type SessionDialogRow =
  | { readonly kind: 'create' }
  | { readonly kind: 'session'; readonly item: SessionSummaryItem }

function resolveSessionsTab(subview?: string): 'list' | 'outline' | 'import' {
  if (subview === 'outline' || subview === 'timeline') return 'outline'
  if (subview === 'import') return 'import'
  return 'list'
}

function SessionsModal(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  subview?: string
  itemId?: string
  onDirtyChange?: (dirty: boolean) => void
  onClose: () => void
}): JSX.Element {
  const [tab, setTab] = createSignal<'list' | 'outline' | 'import'>(resolveSessionsTab(props.subview))
  const [query, setQuery] = createSignal('')
  const [filterFocused, setFilterFocused] = createSignal(true)
  const [showArchived, setShowArchived] = createSignal(false)
  const [renamingSessionId, setRenamingSessionId] = createSignal<string | null>(null)
  const [renameSeed, setRenameSeed] = createSignal('')
  const [renameDraft, setRenameDraft] = createSignal('')
  const [searchedHits, setSearchedHits] = createSignal<readonly SessionSummaryItem[] | null>(null)
  const [archivePath, setArchivePath] = createSignal('')
  const [importError, setImportError] = createSignal('')
  const [confirmDiscard, setConfirmDiscard] = createSignal(false)
  const [discardCursor, setDiscardCursor] = createSignal(0)
  const [selected, setSelected] = createSignal(0)
  const rowCols = createMemo(() => computeModalRowInnerCols(props.width, 78))

  createEffect(() => {
    if (props.subview !== undefined) {
      setTab(resolveSessionsTab(props.subview))
      setSelected(0)
    }
  })

  let searchSeq = 0
  const runSessionQuery = (raw: string): void => {
    const trimmed = raw.trim()
    const mySeq = ++searchSeq
    if (!trimmed || !props.bridge.searchSessions) {
      setSearchedHits(null)
      return
    }
    void props.bridge
      .searchSessions(trimmed)
      .then((hits) => {
        if (mySeq === searchSeq) setSearchedHits(hits)
      })
      .catch(() => {
        if (mySeq === searchSeq) setSearchedHits(null)
      })
  }

  const sessionRows = createMemo<readonly SessionDialogRow[]>(() => {
    const q = query().trim().toLowerCase()
    const includeArch = showArchived()
    const curSid = props.bridge.state.sessionId
    const list: SessionDialogRow[] = []
    if (!q || 'new session 新建会话'.includes(q)) list.push({ kind: 'create' })

    const seen = new Set<string>()
    const hitMap = new Map<string, SessionSummaryItem>()
    for (const hit of searchedHits() ?? []) {
      hitMap.set(hit.sessionId, hit)
    }

    for (const item of props.bridge.state.recentSessions) {
      const hit = hitMap.get(item.sessionId)
      const merged: SessionSummaryItem = hit
        ? { ...item, ...hit, snippet: hit.snippet ?? item.snippet }
        : item
      const isCurrent = merged.isCurrent || merged.sessionId === curSid
      if (!includeArch && merged.archived && !isCurrent && !hit) continue
      if (
        !q
        || Boolean(hit)
        || merged.title.toLowerCase().includes(q)
        || merged.sessionId.toLowerCase().includes(q)
        || (merged.cwd?.toLowerCase().includes(q) ?? false)
        || (merged.snippet?.toLowerCase().includes(q) ?? false)
      ) {
        seen.add(merged.sessionId)
        list.push({ kind: 'session', item: merged })
      }
    }

    for (const hit of searchedHits() ?? []) {
      if (seen.has(hit.sessionId)) continue
      seen.add(hit.sessionId)
      list.push({ kind: 'session', item: hit })
    }
    return list
  })

  const outlineRows = createMemo(() => props.bridge.state.fleet?.turnOutline ?? [])
  const activeCount = createMemo(() =>
    tab() === 'list' ? sessionRows().length : tab() === 'outline' ? outlineRows().length : 0,
  )
  const totalBaseCount = createMemo(() =>
    tab() === 'list' ? props.bridge.state.recentSessions.length + 1 : tab() === 'outline' ? outlineRows().length : undefined,
  )
  const activeIdx = createMemo(() => clampModalIndex(selected(), activeCount()))
  const activeSessionEntry = createMemo(() => {
    const row = sessionRows()[activeIdx()]
    return row?.kind === 'session' ? row.item : undefined
  })

  const activateSessionRow = (): void => {
    const row = sessionRows()[activeIdx()]
    if (!row) return
    props.onClose()
    if (row.kind === 'create') void props.bridge.createNewSession()
    else void props.bridge.switchSession(row.item.sessionId)
  }

  const isDirty = createMemo(() =>
    (renamingSessionId() !== null && renameDraft() !== renameSeed())
    || (tab() === 'import' && archivePath().trim().length > 0),
  )
  createEffect(() => props.onDirtyChange?.(isDirty()))

  createEffect(() => {
    const targetItem = props.itemId?.trim()
    if (!targetItem) return
    if (tab() === 'list') {
      const idx = sessionRows().findIndex((r) => r.kind === 'session' && r.item.sessionId === targetItem)
      if (idx >= 0) setSelected(idx)
    } else if (tab() === 'outline') {
      const idx = outlineRows().findIndex((r) => String(r.turn) === targetItem || String(r.seq) === targetItem)
      if (idx >= 0) setSelected(idx)
    }
  })

  const requestClose = (): void => {
    if (isDirty()) {
      setDiscardCursor(0)
      setConfirmDiscard(true)
    } else {
      props.onClose()
    }
  }

  const commitInlineRename = (): void => {
    const targetId = renamingSessionId()
    const cleanTitle = renameDraft().trim()
    setRenamingSessionId(null)
    setRenameSeed('')
    setRenameDraft('')
    if (targetId && cleanTitle.length > 0) {
      void props.bridge.renameSession?.(targetId, cleanTitle)
    }
  }

  const submitArchiveImport = (): void => {
    const clean = archivePath().trim()
    if (!clean) {
      setImportError(props.isEn ? 'Enter a valid DeepSeek chat archive path' : '请输入有效的 DeepSeek 对话归档文件路径')
      return
    }
    if (!props.bridge.importDeepseekChatArchive) {
      setImportError(props.isEn ? 'Chat archive import service is unavailable' : '当前运行环境未挂载对话归档导入服务')
      return
    }
    setImportError('')
    props.bridge.clearInlineError?.('prompt')
    void props.bridge
      .importDeepseekChatArchive(clean)
      .then(() => {
        const inlineErr = props.bridge.state.inlineErrors?.prompt?.trim() ?? ''
        if (inlineErr.length > 0) {
          setImportError(inlineErr)
          return
        }
        setArchivePath('')
        props.onClose()
      })
      .catch((err: unknown) => {
        setImportError(err instanceof Error ? err.message : String(err))
      })
  }

  useKeyboard((evt: KeyEvent) => {
    if (confirmDiscard()) {
      if (evt.name === 'escape' || evt.name === 'n' || evt.name === '2') {
        setConfirmDiscard(false)
        consumeModalKey(evt)
      } else if (evt.name === 'up' || evt.name === 'left') {
        setDiscardCursor(0)
        consumeModalKey(evt)
      } else if (evt.name === 'down' || evt.name === 'right') {
        setDiscardCursor(1)
        consumeModalKey(evt)
      } else if (evt.name === 'y' || evt.name === '1' || isModalEnterKey(evt)) {
        const pick = evt.name === 'y' || evt.name === '1' ? 0 : discardCursor()
        setConfirmDiscard(false)
        if (pick === 0) {
          setRenamingSessionId(null)
          setRenameSeed('')
          setRenameDraft('')
          setArchivePath('')
          props.onDirtyChange?.(false)
          props.onClose()
        }
        consumeModalKey(evt)
      }
      return
    }
    if (renamingSessionId() !== null) {
      if (evt.name === 'escape') {
        if (renameDraft() !== renameSeed()) {
          setDiscardCursor(0)
          setConfirmDiscard(true)
        } else {
          setRenamingSessionId(null)
          setRenameSeed('')
          setRenameDraft('')
        }
        consumeModalKey(evt)
      }
      return
    }
    if (evt.name === 'escape') {
      requestClose()
      consumeModalKey(evt)
      return
    }
    if (evt.name === 'tab') {
      const order: readonly ('list' | 'outline' | 'import')[] = ['list', 'outline', 'import']
      const next = order[(order.indexOf(tab()) + (evt.shift ? -1 : 1) + order.length) % order.length]!
      setTab(next)
      setSelected(0)
      if (next === 'list') setFilterFocused(true)
      consumeModalKey(evt)
      return
    }
    if (evt.ctrl && evt.name === 'r') {
      void props.bridge.refreshSessions()
      void props.bridge.refreshFleet?.()
      if (query().trim().length > 0) runSessionQuery(query())
      consumeModalKey(evt)
      return
    }
    if (tab() === 'list') {
      if (!filterFocused() && !evt.ctrl && !evt.meta && evt.sequence === '/') {
        setFilterFocused(true)
        consumeModalKey(evt)
        return
      }
      if (!filterFocused() && evt.ctrl && evt.name === 'n') {
        props.onClose()
        void props.bridge.createNewSession()
        consumeModalKey(evt)
        return
      }
      if (!filterFocused() && evt.ctrl && evt.name === 'f') {
        const target = activeSessionEntry()?.sessionId ?? props.bridge.state.sessionId
        if (target) {
          props.onClose()
          void props.bridge.forkSession?.(target)
        }
        consumeModalKey(evt)
        return
      }
      if ((!filterFocused() && evt.ctrl && evt.name === 'e') || evt.name === 'f2') {
        const target = activeSessionEntry()
        if (target) {
          setRenamingSessionId(target.sessionId)
          setRenameSeed(target.title)
          setRenameDraft(target.title)
        }
        consumeModalKey(evt)
        return
      }
      if (!filterFocused() && evt.ctrl && evt.name === 'a') {
        const target = activeSessionEntry()
        if (target) {
          void props.bridge.archiveSession?.(target.sessionId, !Boolean(target.archived))
        }
        consumeModalKey(evt)
        return
      }
      if (evt.ctrl && evt.name === 't') {
        const target = activeSessionEntry()
        if (target) {
          void props.bridge.pinSession?.(target.sessionId, !Boolean(target.pinned))
        }
        consumeModalKey(evt)
        return
      }
      if (!filterFocused() && evt.ctrl && evt.name === 'h') {
        setShowArchived((prev) => !prev)
        setSelected(0)
        consumeModalKey(evt)
        return
      }
      if (!filterFocused() && isModalEnterKey(evt)) {
        activateSessionRow()
        consumeModalKey(evt)
        return
      }
    }
    const stepped = stepListIndexWithMomentum(evt, activeIdx(), activeCount(), {
      pageSize: 7,
      readOnlyKeys: tab() === 'outline',
    })
    if (stepped !== null) {
      setSelected(stepped)
      if (tab() === 'list') setFilterFocused(false)
      consumeModalKey(evt)
      return
    }
    if (tab() === 'outline') {
      if (isModalEnterKey(evt)) {
        const row = outlineRows()[activeIdx()]
        if (row) {
          props.bridge.jumpToTurn?.(row.turn)
          props.onClose()
        }
        consumeModalKey(evt)
        return
      }
      if (!evt.ctrl && !evt.meta && evt.name === 'f') {
        const idx = activeIdx()
        const rows = outlineRows()
        const row = rows[idx]
        if (row) {
          const nextRow = rows[idx + 1]
          const forkAtSeq = nextRow
            ? Math.max(row.seq, nextRow.seq - 1)
            : rows.length === 1 && props.bridge.state.transcript.length === 0 && row.seq > 0
              ? row.seq
              : undefined
          props.onClose()
          void props.bridge.forkSession?.(props.bridge.state.sessionId, forkAtSeq)
        }
        consumeModalKey(evt)
      }
    }
  })

  const footerActions = createMemo<ModalFooterActionsConfig>(() => {
    const en = props.isEn
    if (renamingSessionId() !== null) {
      return {
        secondary: [],
        primary: [
          { label: en ? 'save title' : '保存标题', key: 'enter' },
          { label: en ? 'cancel' : '取消重命名', key: 'esc' },
        ],
      }
    }
    if (tab() === 'outline') {
      return {
        secondary: [
          { label: en ? 'fork turn' : '从此轮分支', key: 'f' },
          { label: en ? 'section' : '切换视图', key: 'tab' },
        ],
        primary: [
          { label: en ? 'jump' : '跳转轮次', key: 'enter' },
          { label: en ? 'close' : '关闭', key: 'esc' },
        ],
      }
    }
    if (tab() === 'list') {
      return {
        secondary: [
          { label: en ? 'rename' : '重命名', key: 'ctrl+e' },
          { label: en ? 'fork' : '分支', key: 'ctrl+f' },
          { label: en ? 'pin' : '置顶', key: 'ctrl+t' },
          { label: en ? 'archive' : '归档', key: 'ctrl+a' },
          { label: showArchived() ? (en ? 'hide arch' : '隐藏归档') : (en ? 'archived' : '显示归档'), key: 'ctrl+h' },
        ],
        primary: [
          { label: en ? 'switch' : '切换', key: 'enter' },
          { label: en ? 'close' : '关闭', key: 'esc' },
        ],
      }
    }
    return {
      secondary: [
        { label: en ? 'section' : '切换视图', key: 'tab' },
        { label: en ? 'refresh' : '刷新', key: 'ctrl+r' },
      ],
      primary: [
        { label: en ? 'import' : '导入', key: 'enter' },
        { label: en ? 'close' : '关闭', key: 'esc' },
      ],
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={78}
      palette={props.palette}
      title={props.isEn ? 'Sessions & Outline' : '会话与轮次大纲'}
      positionText={tab() !== 'import' ? formatListPositionIndicator(activeIdx(), activeCount(), props.isEn) : undefined}
      listLength={totalBaseCount()}
      errorText={tab() === 'import' ? (importError() || props.bridge.state.inlineErrors?.prompt || undefined) : undefined}
      onDismiss={requestClose}
      footerActions={footerActions()}
    >
      <ModalTabStrip
        active={tab()}
        palette={props.palette}
        onSelect={(next) => {
          setTab(next)
          setSelected(0)
          if (next === 'list') setFilterFocused(true)
        }}
        tabs={[
          { id: 'list', label: props.isEn ? 'Sessions' : '会话列表' },
          { id: 'outline', label: props.isEn ? 'Turn Outline' : '轮次大纲' },
          { id: 'import', label: props.isEn ? 'Import Archive' : '导入归档' },
        ]}
      />
      <Show
        when={!confirmDiscard()}
        fallback={
          <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
            <text fg={props.palette.fgWarning}>
              {props.isEn ? 'Discard unsaved session changes?' : '存在未保存的修改，确认放弃并关闭吗？'}
            </text>
            <ModalSelectableRow
              active={discardCursor() === 0}
              left={props.isEn ? 'Discard unsaved changes' : '放弃未保存修改'}
              right="1 / y"
              palette={props.palette}
              leftColor={props.palette.fgDanger}
              maxCols={Math.max(12, rowCols() - 4)}
              onSelect={() => {
                setConfirmDiscard(false)
                setRenamingSessionId(null)
                setRenameSeed('')
                setRenameDraft('')
                setArchivePath('')
                props.onDirtyChange?.(false)
                props.onClose()
              }}
            />
            <ModalSelectableRow
              active={discardCursor() === 1}
              left={props.isEn ? 'Keep editing' : '继续编辑'}
              right="2 / n / Esc"
              palette={props.palette}
              maxCols={Math.max(12, rowCols() - 4)}
              onSelect={() => setConfirmDiscard(false)}
            />
          </box>
        }
      >
      <Switch>
        <Match when={tab() === 'list'}>
          <Show
            when={renamingSessionId() === null}
            fallback={
              <ModalFilterInput
                prefix={props.isEn ? 'Rename:' : '重命名:'}
                value={renameDraft()}
                placeholder={props.isEn ? 'Enter new session title' : '输入新的会话标题'}
                palette={props.palette}
                onInput={setRenameDraft}
                onSubmit={commitInlineRename}
              />
            }
          >
            <ModalFilterInput
              value={query()}
              focused={filterFocused()}
              placeholder={
                props.isEn
                  ? 'Filter or full-text search sessions (Ctrl+H toggle archived)'
                  : '按标题、ID、路径或正文全文搜索会话（Ctrl+H 切换显示已归档）'
              }
              palette={props.palette}
              onMouseDown={() => setFilterFocused(true)}
              onInput={(val) => {
                setQuery(val)
                setSelected(0)
                setFilterFocused(true)
                runSessionQuery(val)
              }}
              onSubmit={activateSessionRow}
            />
          </Show>
          <box flexDirection="column" width="100%">
            <For each={sliceModalWindow(sessionRows(), activeIdx(), 8)}>
              {(entry) => {
                if (entry.item.kind === 'create') {
                  return (
                    <ModalSelectableRow
                      active={entry.index === activeIdx()}
                      current={false}
                      left={props.isEn ? '+ Create New Session' : '+ 新建会话'}
                      palette={props.palette}
                      leftColor={props.palette.fgSuccess}
                      maxCols={rowCols()}
                      onSelect={() => {
                        setFilterFocused(false)
                        if (entry.index === activeIdx()) activateSessionRow()
                        else setSelected(entry.index)
                      }}
                    />
                  )
                }
                const s = entry.item.item
                const isCur = s.sessionId === props.bridge.state.sessionId || s.isCurrent
                const prefixBadges: string[] = []
                if (s.pinned) prefixBadges.push(props.isEn ? '[pinned]' : '[置顶]')
                if (s.archived) prefixBadges.push(props.isEn ? '[archived]' : '[已归档]')
                if (s.origin === 'side' || Boolean(s.parentSessionId)) {
                  prefixBadges.push(props.isEn ? '[fork]' : '[分支]')
                }
                const prefixText = prefixBadges.length > 0 ? `${prefixBadges.join(' ')} ` : ''
                const suffixBadge = `${isCur ? (props.isEn ? ' · current' : ' · 当前') : ''}${s.live ? (props.isEn ? ' · live' : ' · 活跃') : ''}`
                return (
                  <ModalSelectableRow
                    active={entry.index === activeIdx()}
                    current={isCur}
                    left={`${prefixText}${s.title} (${s.sessionId.slice(0, 8)})${suffixBadge}`}
                    right={s.cwd ? middleEllipsizePath(s.cwd, 24) : ''}
                    palette={props.palette}
                    leftColor={s.archived ? props.palette.fgMuted : undefined}
                    maxCols={rowCols()}
                    onSelect={() => {
                      setFilterFocused(false)
                      if (entry.index === activeIdx()) activateSessionRow()
                      else setSelected(entry.index)
                    }}
                  />
                )
              }}
            </For>
          </box>
          <Show when={Boolean(activeSessionEntry()?.snippet)}>
            <ModalDetailCaption text={activeSessionEntry()?.snippet ?? ''} palette={props.palette} />
          </Show>
        </Match>
        <Match when={tab() === 'outline'}>
          <box flexDirection="column" width="100%">
            <Show
              when={outlineRows().length > 0}
              fallback={
                <text fg={props.palette.fgMuted}>
                  {props.isEn ? 'No completed turns in current session' : '当前会话尚无已完成轮次记录'}
                </text>
              }
            >
              <For each={sliceModalWindow(outlineRows(), activeIdx(), 8)}>
                {(entry) => (
                  <ModalSelectableRow
                    active={entry.index === activeIdx()}
                    left={`#${entry.item.turn} ${entry.item.prompt}`}
                    right={entry.item.response.slice(0, 24)}
                    palette={props.palette}
                    maxCols={rowCols()}
                    onSelect={() => {
                      if (entry.index === activeIdx()) {
                        props.bridge.jumpToTurn?.(entry.item.turn)
                        props.onClose()
                      } else {
                        setSelected(entry.index)
                      }
                    }}
                  />
                )}
              </For>
              <ModalDetailCaption
                text={
                  outlineRows()[activeIdx()]
                    ? (props.isEn
                      ? `Turn #${outlineRows()[activeIdx()]!.turn} (seq ${outlineRows()[activeIdx()]!.seq}) · press Enter to jump or f to fork from this turn`
                      : `第 ${outlineRows()[activeIdx()]!.turn} 轮（seq ${outlineRows()[activeIdx()]!.seq}）· 按 Enter 跳转到该轮，按 f 从该轮创建新分支会话`)
                    : ''
                }
                palette={props.palette}
              />
            </Show>
          </box>
        </Match>
        <Match when={tab() === 'import'}>
          <text fg={props.palette.fgMuted} wrapMode="word">
            {props.isEn
              ? 'Import an exported DeepSeek v3 .zip chat archive (deepseek-chat-*.zip, or .json) into local sessions.'
              : '输入导出的 DeepSeek v3 .zip 对话归档文件（deepseek-chat-*.zip 或 .json）以导入为本地会话。'}
          </text>
          <ModalFilterInput
            value={archivePath()}
            placeholder="/path/to/deepseek-chat-*.zip (/path/to/deepseek-conversations.json)"
            palette={props.palette}
            onInput={(val) => {
              setArchivePath(val)
              if (importError()) setImportError('')
            }}
            onSubmit={submitArchiveImport}
          />
        </Match>
      </Switch>
      </Show>
    </ModalSurfaceShell>
  )
}

export interface SplitTreePickerDetailItem {
  readonly kind: 'variant' | 'effort'
  readonly id: string
  readonly label: string
  readonly active: boolean
}

function resolveModelDisplayLabel(m: ModelOptionItem): string {
  const base = (m.displayName ?? m.label ?? m.modelId ?? m.model ?? '').trim()
  const mod = (m.modelId ?? m.model ?? '').trim()
  const colonIdx = mod.indexOf(':')
  if (colonIdx >= 0 && colonIdx + 1 < mod.length) {
    const suffix = mod.slice(colonIdx)
    if (!base.includes(suffix)) return `${base}${suffix}`
  }
  return base || mod
}

function formatModelBadgesText(m: ModelOptionItem, isCurrent: boolean, isEn: boolean): string {
  const tags: string[] = []
  if (m.badge?.text) {
    tags.push(`[${m.badge.text}]`)
  }
  if (typeof m.contextWindow === 'number' && m.contextWindow > 0) {
    tags.push(formatCompactTokenCount(m.contextWindow))
  }
  if (m.supportsVision) tags.push(isEn ? 'vision' : '图像')
  if (m.requiresSignIn) tags.push(isEn ? 'account' : '需登录')
  if (isCurrent) tags.push(isEn ? 'active' : '当前')
  return tags.length > 0 ? tags.join(' · ') : `${m.provider}/${m.model}`
}

export function SplitTreePicker(props: {
  groups: readonly ModelProviderGroup<ModelOptionItem>[]
  providerIdx: number
  modelIdx: number
  detailIdx: number
  focusedPane: 'provider' | 'model' | 'variant'
  activeProvider: string
  activeModel: string
  detailItems: readonly SplitTreePickerDetailItem[]
  palette: SemanticThemePalette
  dialogWidth: number
  isEn: boolean
  onSelectProvider: (idx: number) => void
  onSelectModel: (idx: number, activate: boolean) => void
  onSelectDetail: (idx: number, activate: boolean) => void
}): JSX.Element {
  const inset = () => (props.dialogWidth >= 54 ? 3 : 2)
  const innerCols = () => Math.max(24, props.dialogWidth - inset() * 2 - 1)
  const panePad = () => (innerCols() < 76 ? 0 : 1)
  const maxProvLabelCols = () =>
    Math.max(12, ...props.groups.map((g) => measureTerminalColumns(g.providerLabel)))
  const provWidth = () =>
    Math.min(
      Math.floor(innerCols() * 0.34),
      Math.max(16, maxProvLabelCols() + 1 + panePad() * 2 + 5),
    )
  const detailWidth = () =>
    Math.max(panePad() === 0 ? 15 : 17, Math.min(24, Math.floor(innerCols() * 0.25)))
  const midWidth = () => Math.max(16, innerCols() - provWidth() - detailWidth() - 2)
  const provMaxCols = () => Math.max(8, provWidth() - 1 - panePad() * 2 - 3)
  const midMaxCols = () => Math.max(10, midWidth() - 1 - panePad() * 2 - 3)
  const detailMaxCols = () => Math.max(8, detailWidth() - panePad() * 2 - 3)
  const dividerColor = () =>
    (props.palette as SemanticThemePalette & { readonly borderSubtle?: string }).borderSubtle
    ?? resolveModalBorderColor(props.palette)

  const activeGroup = () => props.groups[clampModalIndex(props.providerIdx, props.groups.length)]
  const activeModels = () => activeGroup()?.models ?? []

  return (
    <box flexDirection="row" gap={1} width="100%">
      <box
        width={provWidth()}
        flexShrink={0}
        flexDirection="column"
        border={['right']}
        borderColor={dividerColor()}
        backgroundColor={props.palette.bgElevated}
        paddingLeft={panePad()}
        paddingRight={panePad()}
      >
        <text
          fg={props.focusedPane === 'provider' ? props.palette.fgAccent : props.palette.fgMuted}
          attributes={TextAttributes.BOLD}
          paddingLeft={panePad() === 0 ? 1 : 0}
          wrapMode="none"
          truncate={true}
        >
          {props.isEn ? 'Provider' : '提供商'}
        </text>
        <For each={sliceModalWindow(props.groups, clampModalIndex(props.providerIdx, props.groups.length), 7)}>
          {(entry) => {
            const isCurProv = () => entry.item.providerId === props.activeProvider
            return (
              <ModalSelectableRow
                active={props.focusedPane === 'provider' && entry.index === clampModalIndex(props.providerIdx, props.groups.length)}
                current={isCurProv()}
                left={entry.item.providerLabel}
                palette={props.palette}
                maxCols={provMaxCols()}
                onSelect={() => props.onSelectProvider(entry.index)}
              />
            )
          }}
        </For>
      </box>

      <box
        flexGrow={1}
        flexShrink={1}
        flexDirection="column"
        border={['right']}
        borderColor={dividerColor()}
        backgroundColor={props.palette.bgElevated}
        paddingLeft={panePad()}
        paddingRight={panePad()}
      >
        <text
          fg={props.focusedPane === 'model' ? props.palette.fgAccent : props.palette.fgMuted}
          attributes={TextAttributes.BOLD}
          paddingLeft={panePad() === 0 ? 1 : 0}
          wrapMode="none"
          truncate={true}
        >
          {props.isEn ? 'Model' : '模型'}
        </text>
        <Show
          when={activeModels().length > 0}
          fallback={
            <text fg={props.palette.fgMuted} paddingLeft={panePad() === 0 ? 1 : 0} wrapMode="none">
              {props.isEn ? 'No models' : '无可用模型'}
            </text>
          }
        >
          <For each={sliceModalWindow(activeModels(), clampModalIndex(props.modelIdx, activeModels().length), 7)}>
            {(entry) => {
              const m = entry.item
              const isCur = () => m.isCurrent || (m.provider === props.activeProvider && m.model === props.activeModel)
              const activeModelIdx = clampModalIndex(props.modelIdx, activeModels().length)
              return (
                <ModalSelectableRow
                  active={entry.index === activeModelIdx}
                  current={isCur()}
                  left={resolveModelDisplayLabel(m)}
                  right={m.badge?.text ? `[${m.badge.text}]` : undefined}
                  rightColor={props.palette.fgAccent}
                  palette={props.palette}
                  maxCols={midMaxCols()}
                  onSelect={() => props.onSelectModel(entry.index, entry.index === activeModelIdx && props.focusedPane === 'model')}
                />
              )
            }}
          </For>
        </Show>
      </box>

      <box
        width={detailWidth()}
        flexShrink={0}
        flexDirection="column"
        backgroundColor={props.palette.bgElevated}
        paddingLeft={panePad()}
        paddingRight={panePad()}
      >
        <text
          fg={props.focusedPane === 'variant' ? props.palette.fgAccent : props.palette.fgMuted}
          attributes={TextAttributes.BOLD}
          paddingLeft={panePad() === 0 ? 1 : 0}
          wrapMode="none"
          truncate={true}
        >
          {props.isEn ? 'Variant & Effort' : '变体与强度'}
        </text>
        <Show
          when={props.detailItems.length > 0}
          fallback={
            <text
              fg={props.palette.fgMuted}
              paddingLeft={panePad() === 0 ? 1 : 0}
              wrapMode="none"
              truncate={true}
            >
              {props.isEn ? 'Default' : '默认（无推理档位）'}
            </text>
          }
        >
          <For each={sliceModalWindow(props.detailItems, clampModalIndex(props.detailIdx, props.detailItems.length), 7)}>
            {(entry) => {
              const activeDetIdx = clampModalIndex(props.detailIdx, props.detailItems.length)
              return (
                <ModalSelectableRow
                  active={props.focusedPane === 'variant' && entry.index === activeDetIdx}
                  current={entry.item.active}
                  left={entry.item.label}
                  palette={props.palette}
                  maxCols={detailMaxCols()}
                  onSelect={() => props.onSelectDetail(entry.index, entry.index === activeDetIdx && props.focusedPane === 'variant')}
                />
              )
            }}
          </For>
        </Show>
      </box>
    </box>
  )
}

function resolveModelsTab(subview?: string): 'models' | 'effort' | 'presets' {
  if (subview === 'effort') return 'effort'
  if (subview === 'presets' || subview === 'preset') return 'presets'
  return 'models'
}

function ModelsAndEffortModal(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  subview?: string
  itemId?: string
  onDirtyChange?: (dirty: boolean) => void
  onClose: () => void
}): JSX.Element {
  const [tab, setTab] = createSignal<'models' | 'effort' | 'presets'>(resolveModelsTab(props.subview))
  const [query, setQuery] = createSignal(props.bridge.state.modelPickerQuery ?? '')
  let lastSyncedPickerQuery = props.bridge.state.modelPickerQuery ?? ''
  createEffect(() => {
    const nextPickerQuery = props.bridge.state.modelPickerQuery ?? ''
    if (nextPickerQuery !== lastSyncedPickerQuery) {
      lastSyncedPickerQuery = nextPickerQuery
      setQuery(nextPickerQuery)
      setProviderIdx(0)
      setModelIdx(0)
      setDetailIdx(0)
    }
  })
  const [filterFocused, setFilterFocused] = createSignal(true)
  const [focusedPane, setFocusedPane] = createSignal<'provider' | 'model' | 'variant'>('model')
  const [providerIdx, setProviderIdx] = createSignal(0)
  const [modelIdx, setModelIdx] = createSignal(0)
  const [detailIdx, setDetailIdx] = createSignal(0)
  const [pendingVariant, setPendingVariant] = createSignal<string | null>(null)
  const [pendingEffort, setPendingEffort] = createSignal<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = createSignal(false)
  const [discardCursor, setDiscardCursor] = createSignal(0)
  const [selected, setSelected] = createSignal(0)
  const dialogW = createMemo(() => Math.max(32, Math.min(props.width >= 100 ? 96 : 88, props.width - 4)))
  const rowCols = createMemo(() => computeModalRowInnerCols(props.width, dialogW()))

  createEffect(() => {
    if (props.subview !== undefined) {
      setTab(resolveModelsTab(props.subview))
      setSelected(0)
    }
  })

  const matchedModels = createMemo<readonly ModelOptionItem[]>(() => {
    const raw = query().trim()
    const base = props.bridge.state.availableModels
    if (!raw) {
      return [...base]
    }
    return base
      .map((m, idx) => ({ item: m, score: scoreTokenizedModelMatch(m, raw), idx }))
      .filter((s) => s.score > 0)
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .map((s) => s.item)
  })

  const catalogFailureSummary = createMemo(() => {
    const failures = props.bridge.state.modelCatalogFailures ?? []
    if (failures.length === 0) return ''
    const parts = failures.map((f) => `${f.providerName || f.providerId}: ${f.message}`).join(' · ')
    return props.isEn ? `Catalog notice: ${parts}` : `目录加载提示: ${parts}`
  })

  const providerGroups = createMemo(() => groupModelsByProvider(matchedModels(), undefined, props.isEn ? 'en-US' : 'zh-CN'))
  const activeProviderGroup = createMemo(() => providerGroups()[clampModalIndex(providerIdx(), providerGroups().length)])
  const activeGroupModels = createMemo(() => activeProviderGroup()?.models ?? [])
  const highlightedModel = createMemo(() => activeGroupModels()[clampModalIndex(modelIdx(), activeGroupModels().length)])

  const modelEffortOptions = createMemo<readonly string[]>(() => {
    const mod = highlightedModel()
    const re = mod?.reasoningEfforts
    if (re !== undefined && re.length > 0) return re
    const el = mod?.effortLevels
    if (el !== undefined && el.length > 0) return el
    return []
  })

  const effortOptions = createMemo<readonly string[]>(() =>
    tab() === 'models' ? modelEffortOptions() : (props.bridge.state.supportedEfforts ?? []),
  )

  const isHighlightedCurrentModel = createMemo(() => {
    const mod = highlightedModel()
    if (!mod) return false
    const prov = mod.provider ?? mod.providerId ?? ''
    const modelId = mod.model ?? mod.modelId ?? ''
    return Boolean(
      mod.isCurrent || (prov === props.bridge.state.provider && modelId === props.bridge.state.model),
    )
  })

  const activeHighlightedEffort = createMemo(() => {
    const pending = pendingEffort()
    if (pending !== null) return pending
    const mod = highlightedModel()
    if (!mod) return ''
    if (isHighlightedCurrentModel()) {
      return props.bridge.state.reasoningEffort ?? mod.defaultEffort ?? ''
    }
    return mod.defaultEffort ?? ''
  })

  const detailItems = createMemo<readonly SplitTreePickerDetailItem[]>(() => {
    const mod = highlightedModel()
    const out: SplitTreePickerDetailItem[] = []
    const variants = mod?.variants ?? []
    const curVariant = pendingVariant()
    for (const v of variants) {
      out.push({
        kind: 'variant',
        id: v,
        label: props.isEn ? `var: ${v}` : `变体: ${v}`,
        active: curVariant === v || (curVariant === null && Boolean((mod?.model ?? mod?.modelId)?.endsWith(`:${v}`))),
      })
    }
    const activeEff = activeHighlightedEffort()
    for (const eff of modelEffortOptions()) {
      out.push({
        kind: 'effort',
        id: eff,
        label: props.isEn ? `effort: ${eff}` : `强度: ${eff}`,
        active: activeEff === eff,
      })
    }
    return out
  })

  const effectiveFocusedPane = createMemo<'provider' | 'model' | 'variant'>(() => {
    const cur = focusedPane()
    if (cur === 'variant' && detailItems().length === 0) return 'model'
    return cur
  })

  const availableAgentPresets = createMemo(() => props.bridge.state.availablePresets ?? [])
  const hasAgentPresets = createMemo(() => availableAgentPresets().length > 0)
  const isPresetLocked = createMemo(() => props.bridge.state.presetLocked === true)
  const presetRows = createMemo(() => {
    const permCatalog = props.bridge.state.permissionPresetOptions
    const permRows =
      permCatalog && permCatalog.length > 0
        ? permCatalog.map((opt) => ({
            kind: 'permission' as const,
            id: opt.name,
            label: `${props.isEn ? 'Permission' : '权限预设'}: ${opt.label && opt.label !== opt.name ? `${opt.name} (${opt.label})` : opt.name}`,
            description: opt.description ?? '',
            active: props.bridge.state.permissionPreset === opt.name,
          }))
        : ['read-only', 'workspace-write', 'danger-full-access'].map((id) => ({
            kind: 'permission' as const,
            id,
            label: `${props.isEn ? 'Permission' : '权限预设'}: ${id}`,
            description: '',
            active: props.bridge.state.permissionPreset === id,
          }))
    return [
      ...(props.bridge.state.availablePresets ?? []).map((id) => ({
        kind: 'agent' as const,
        id,
        label: `${props.isEn ? 'Agent Preset' : 'Agent 预设'}: ${id}`,
        description: '',
        active: props.bridge.state.activePreset === id,
      })),
      ...permRows,
    ]
  })

  const isDirty = createMemo(() =>
    pendingVariant() !== null
    || (pendingEffort() !== null && pendingEffort() !== (props.bridge.state.reasoningEffort ?? null)),
  )
  createEffect(() => props.onDirtyChange?.(isDirty()))

  createEffect(() => {
    const targetItem = props.itemId?.trim()
    if (!targetItem) return
    if (tab() === 'presets') {
      const pIdx = presetRows().findIndex((p) => p.id === targetItem)
      if (pIdx >= 0) setSelected(pIdx)
    } else if (tab() === 'models') {
      const groups = providerGroups()
      for (let gi = 0; gi < groups.length; gi += 1) {
        const mi = groups[gi]!.models.findIndex((m) => m.id === targetItem || m.model === targetItem || `${m.provider}/${m.model}` === targetItem)
        if (mi >= 0) {
          setProviderIdx(gi)
          setModelIdx(mi)
          break
        }
      }
    }
  })

  const activeCount = createMemo(() => {
    if (tab() === 'effort') return effortOptions().length
    if (tab() === 'presets') return presetRows().length
    if (effectiveFocusedPane() === 'provider') return providerGroups().length
    if (effectiveFocusedPane() === 'variant') return detailItems().length
    return activeGroupModels().length
  })
  const baseListCount = createMemo(() => activeCount())
  const activeIdx = createMemo(() => {
    if (tab() !== 'models') return clampModalIndex(selected(), activeCount())
    if (effectiveFocusedPane() === 'provider') return clampModalIndex(providerIdx(), providerGroups().length)
    if (effectiveFocusedPane() === 'variant') return clampModalIndex(detailIdx(), detailItems().length)
    return clampModalIndex(modelIdx(), activeGroupModels().length)
  })

  const applyDetailChoice = (item: SplitTreePickerDetailItem): void => {
    if (item.kind === 'variant') {
      setPendingVariant(item.id)
    } else {
      setPendingEffort(item.id)
    }
  }

  const applySelection = (): void => {
    if (tab() === 'models') {
      const picked = highlightedModel()
      if (!picked) return
      let targetModel = picked.model ?? picked.modelId ?? ''
      const v = pendingVariant()
      if (v && v !== 'default' && !targetModel.endsWith(`:${v}`) && !targetModel.includes(':')) {
        targetModel = `${targetModel}:${v}`
      }
      const rawEff = pendingEffort()
      const eff =
        rawEff !== null && modelEffortOptions().includes(rawEff)
          ? rawEff
          : undefined
      setPendingVariant(null)
      setPendingEffort(null)
      props.onDirtyChange?.(false)
      props.onClose()
      void props.bridge.selectModel(picked.provider ?? picked.providerId ?? '', targetModel, eff)
      return
    }
    if (tab() === 'effort') {
      const effort = effortOptions()[activeIdx()]
      if (effort) {
        props.onClose()
        if (props.bridge.setReasoningEffort) void props.bridge.setReasoningEffort(effort)
        else void props.bridge.submitInput(`/effort ${effort}`)
      }
      return
    }
    const preset = presetRows()[activeIdx()]
    if (!preset) return
    if (preset.kind === 'permission') {
      if (props.bridge.setPermissionPreset) void props.bridge.setPermissionPreset(preset.id)
      else void props.bridge.submitInput(`/permission ${preset.id}`)
    } else if (isPresetLocked()) {
      props.bridge.pushToast?.(
        props.isEn
          ? 'Agent preset is locked after Turn 1'
          : '首轮对话后已锁定 Agent 预设，不可中途切换',
        2500,
      )
    } else if (props.bridge.setAgentPreset) {
      void props.bridge.setAgentPreset(preset.id)
    }
  }

  const requestClose = (): void => {
    if (isDirty()) {
      setDiscardCursor(0)
      setConfirmDiscard(true)
    } else {
      props.onClose()
    }
  }

  useKeyboard((evt: KeyEvent) => {
    if (confirmDiscard()) {
      if (evt.name === 'escape' || evt.name === 'n' || evt.name === '2') {
        setConfirmDiscard(false)
        consumeModalKey(evt)
      } else if (evt.name === 'up' || evt.name === 'left') {
        setDiscardCursor(0)
        consumeModalKey(evt)
      } else if (evt.name === 'down' || evt.name === 'right') {
        setDiscardCursor(1)
        consumeModalKey(evt)
      } else if (evt.name === 'y' || evt.name === '1' || isModalEnterKey(evt)) {
        const pick = evt.name === 'y' || evt.name === '1' ? 0 : discardCursor()
        setConfirmDiscard(false)
        if (pick === 0) {
          setPendingVariant(null)
          setPendingEffort(null)
          props.onDirtyChange?.(false)
          props.onClose()
        }
        consumeModalKey(evt)
      }
      return
    }
    if (evt.name === 'escape') {
      requestClose()
      consumeModalKey(evt)
      return
    }
    if (evt.name === 'tab') {
      const order: readonly ('models' | 'effort' | 'presets')[] = ['models', 'effort', 'presets']
      const next = order[(order.indexOf(tab()) + (evt.shift ? -1 : 1) + order.length) % order.length]!
      setTab(next)
      setSelected(0)
      if (next === 'models') setFilterFocused(true)
      consumeModalKey(evt)
      return
    }
    if (tab() === 'models') {
      if ((!filterFocused() || query().length === 0) && (evt.name === 'left' || evt.name === 'right')) {
        const panes: readonly ('provider' | 'model' | 'variant')[] =
          detailItems().length > 0 ? ['provider', 'model', 'variant'] : ['provider', 'model']
        const curPane = panes.includes(effectiveFocusedPane()) ? effectiveFocusedPane() : 'model'
        const nextPane = panes[(panes.indexOf(curPane) + (evt.name === 'left' ? -1 : 1) + panes.length) % panes.length]!
        setFocusedPane(nextPane)
        setFilterFocused(false)
        consumeModalKey(evt)
        return
      }
      const stepped = stepListIndexWithMomentum(evt, activeIdx(), activeCount(), { pageSize: 7, readOnlyKeys: false })
      if (stepped !== null) {
        setFilterFocused(false)
        if (effectiveFocusedPane() === 'provider') {
          setProviderIdx(stepped)
          setModelIdx(0)
          setDetailIdx(0)
        } else if (effectiveFocusedPane() === 'variant') {
          setDetailIdx(stepped)
        } else {
          setModelIdx(stepped)
          setDetailIdx(0)
        }
        consumeModalKey(evt)
        return
      }
      if (!filterFocused() && !evt.ctrl && !evt.meta && (evt.name === 'space' || evt.sequence === ' ') && effectiveFocusedPane() === 'variant') {
        const det = detailItems()[activeIdx()]
        if (det) applyDetailChoice(det)
        consumeModalKey(evt)
        return
      }
      if (!filterFocused() && isModalEnterKey(evt)) {
        if (effectiveFocusedPane() === 'provider') {
          setFocusedPane('model')
        } else if (effectiveFocusedPane() === 'variant') {
          const det = detailItems()[activeIdx()]
          if (det) applyDetailChoice(det)
          applySelection()
        } else {
          applySelection()
        }
        consumeModalKey(evt)
        return
      }
      return
    }
    if (!evt.ctrl && !evt.meta && evt.name === 'p' && hasAgentPresets()) {
      setTab('presets')
      setSelected(0)
      consumeModalKey(evt)
      return
    }
    const stepped = stepListIndexWithMomentum(evt, activeIdx(), activeCount(), {
      pageSize: 7,
      readOnlyKeys: true,
    })
    if (stepped !== null) {
      setSelected(stepped)
      consumeModalKey(evt)
      return
    }
    if (isModalEnterKey(evt)) {
      applySelection()
      consumeModalKey(evt)
    }
  })

  const headerPresetSuffix = createMemo(() => {
    const preset = props.bridge.state.activePreset?.trim()
    if (!hasAgentPresets() || !preset) return ''
    return props.isEn ? ` · preset: ${preset}` : ` · 预设: ${preset}`
  })

  const modelsHeaderTitle = createMemo(() => {
    const boxWidth = dialogW()
    const inset = boxWidth >= 54 ? 3 : 2
    const headerInnerCols = Math.max(20, boxWidth - inset * 2 - 2)
    const posText = formatListPositionIndicator(activeIdx(), activeCount(), props.isEn)
    const listLen = baseListCount()
    const showPos = listLen !== undefined && posText.length > 0
    const rightIndicatorCols = measureTerminalColumns(showPos ? `${posText} · esc` : 'esc')
    const titleAvailCols = Math.max(28, headerInnerCols - rightIndicatorCols - 2)

    const prefix = props.isEn ? 'Models & Presets (' : '模型与预设 ('
    const insideBudget = Math.max(24, titleAvailCols - measureTerminalColumns(prefix) - 1)
    const cleanModelCols = measureTerminalColumns((props.bridge.state.model ?? '').trim())
    const minReservedForModel = Math.min(insideBudget, Math.max(24, cleanModelCols))

    const rawSuffix = headerPresetSuffix()
    const maxSuffixCols = Math.max(0, insideBudget - minReservedForModel)
    const fittedSuffix =
      rawSuffix.length === 0
        ? ''
        : measureTerminalColumns(rawSuffix) <= maxSuffixCols
          ? rawSuffix
          : maxSuffixCols >= 10
            ? truncateEndColumns(rawSuffix, maxSuffixCols)
            : ''

    const modelBudget = Math.max(24, insideBudget - measureTerminalColumns(fittedSuffix))
    const modelBadge = formatModelBadgePreservingName(
      props.bridge.state.provider,
      props.bridge.state.model,
      modelBudget,
    )
    return `${prefix}${modelBadge}${fittedSuffix})`
  })

  const activeModelCaption = createMemo(() => {
    const m = highlightedModel()
    if (!m) {
      return hasAgentPresets()
        ? (props.isEn
          ? `Active Agent Preset: ${props.bridge.state.activePreset ?? 'default'} · press Tab to switch Agent Presets`
          : `当前 Agent 预设: ${props.bridge.state.activePreset ?? 'default'} · 按 Tab 可切换 Agent 预设`)
        : ''
    }
    const prov = m.provider ?? m.providerId ?? ''
    const mod = m.model ?? m.modelId ?? ''
    const fullId = `${prov}/${mod}`
    const isCur = m.isCurrent || (prov === props.bridge.state.provider && mod === props.bridge.state.model)
    const badges = formatModelBadgesText(m, isCur, props.isEn)
    const effPart = modelEffortOptions().length > 0 ? activeHighlightedEffort() : ''
    const effText = effPart ? (props.isEn ? ` · effort: ${effPart}` : ` · 强度: ${effPart}`) : ''
    const badgeSuffix =
      badges.length > 0 && badges !== fullId && badges !== `${m.provider}/${m.model}`
        ? ` · ${badges}`
        : ''
    const desc = m.description?.trim() ?? ''
    const descSuffix = desc.length > 0 && desc !== fullId && desc !== m.displayName ? ` · ${desc}` : ''
    return `${fullId}${badgeSuffix}${effText}${descSuffix}`
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={dialogW()}
      palette={props.palette}
      title={modelsHeaderTitle()}
      positionText={formatListPositionIndicator(activeIdx(), activeCount(), props.isEn)}
      listLength={baseListCount()}
      errorText={props.bridge.state.inlineErrors?.permission}
      onDismiss={requestClose}
      footerActions={{
        secondary: [
          { label: props.isEn ? 'pane' : '切换栏位', key: '←/→' },
          { label: props.isEn ? 'select' : '选择', key: '↑/↓' },
          { label: props.isEn ? 'section' : '切换分栏', key: 'tab' },
        ],
        primary: [
          { label: props.isEn ? 'apply' : '应用', key: 'enter', onPress: applySelection },
          { label: props.isEn ? 'close' : '关闭', key: 'esc', onPress: requestClose },
        ],
      }}
    >
      <ModalTabStrip
        active={tab()}
        palette={props.palette}
        onSelect={(next) => {
          setTab(next)
          setSelected(0)
          if (next === 'models') setFilterFocused(true)
        }}
        tabs={[
          { id: 'models', label: props.isEn ? 'Models' : '模型路由' },
          { id: 'effort', label: props.isEn ? 'Reasoning Effort' : '推理强度' },
          {
            id: 'presets',
            label: hasAgentPresets()
              ? (props.isEn ? 'Agent Presets' : 'Agent 预设')
              : (props.isEn ? 'Presets' : '权限与代理预设'),
          },
        ]}
      />
      <Show
        when={!confirmDiscard()}
        fallback={
          <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
            <text fg={props.palette.fgWarning}>
              {props.isEn ? 'Discard unapplied variant/effort adjustments?' : '存在未应用的变体/强度调整，确认放弃并关闭吗？'}
            </text>
            <ModalSelectableRow
              active={discardCursor() === 0}
              left={props.isEn ? 'Discard adjustments' : '放弃未应用调整'}
              right="1 / y"
              palette={props.palette}
              leftColor={props.palette.fgDanger}
              maxCols={Math.max(12, rowCols() - 4)}
              onSelect={() => {
                setConfirmDiscard(false)
                setPendingVariant(null)
                setPendingEffort(null)
                props.onDirtyChange?.(false)
                props.onClose()
              }}
            />
            <ModalSelectableRow
              active={discardCursor() === 1}
              left={props.isEn ? 'Keep editing' : '继续调整'}
              right="2 / n / Esc"
              palette={props.palette}
              maxCols={Math.max(12, rowCols() - 4)}
              onSelect={() => setConfirmDiscard(false)}
            />
          </box>
        }
      >
      <Switch>
        <Match when={tab() === 'models'}>
          <ModalFilterInput
            value={query()}
            focused={filterFocused()}
            placeholder={props.isEn ? 'Tokenized search (e.g. "openrouter claude think")' : '多词检索模型（如 "deepseek reasoner"）'}
            palette={props.palette}
            onMouseDown={() => setFilterFocused(true)}
            onInput={(val) => {
              setQuery(val)
              setProviderIdx(0)
              setModelIdx(0)
              setDetailIdx(0)
              setFilterFocused(true)
            }}
            onSubmit={applySelection}
          />
          <Show when={catalogFailureSummary().length > 0}>
            <box backgroundColor={props.palette.bgElevated} paddingLeft={1} paddingRight={1} width="100%" flexShrink={0}>
              <text fg={props.palette.fgWarning} wrapMode="none" truncate={true}>
                {catalogFailureSummary()}
              </text>
            </box>
          </Show>
          <Show
            when={props.bridge.state.availableModels.length > 0}
            fallback={
              <text fg={props.palette.fgMuted} wrapMode="word">
                {props.isEn
                  ? 'No model credentials configured yet. Press Ctrl+X a or type /login to sign in or add an API key.'
                  : '尚未配置可用模型凭证，请按 Ctrl+X a 或输入 /login 登录官方账号或录入 API 密钥'}
              </text>
            }
          >
            <Show
              when={providerGroups().length > 0}
              fallback={
                <text fg={props.palette.fgMuted}>
                  {props.isEn ? 'No matching models' : '无匹配模型'}
                </text>
              }
            >
              <SplitTreePicker
                groups={providerGroups()}
                providerIdx={providerIdx()}
                modelIdx={modelIdx()}
                detailIdx={detailIdx()}
                focusedPane={effectiveFocusedPane()}
              activeProvider={props.bridge.state.provider}
              activeModel={props.bridge.state.model}
              detailItems={detailItems()}
              palette={props.palette}
              dialogWidth={dialogW()}
              isEn={props.isEn}
              onSelectProvider={(idx) => {
                setFocusedPane('provider')
                setFilterFocused(false)
                setProviderIdx(idx)
                setModelIdx(0)
                setDetailIdx(0)
              }}
              onSelectModel={(idx, activate) => {
                setFocusedPane('model')
                setFilterFocused(false)
                setModelIdx(idx)
                setDetailIdx(0)
                if (activate) applySelection()
              }}
              onSelectDetail={(idx, activate) => {
                setFocusedPane('variant')
                setFilterFocused(false)
                setDetailIdx(idx)
                const det = detailItems()[idx]
                if (det) applyDetailChoice(det)
                if (activate) applySelection()
              }}
              />
            </Show>
          </Show>
          <Show when={activeModelCaption().length > 0}>
            <ModalDetailCaption text={activeModelCaption()} palette={props.palette} />
          </Show>
        </Match>
        <Match when={tab() === 'effort'}>
          <Show
            when={effortOptions().length > 0}
            fallback={
              <text fg={props.palette.fgMuted} wrapMode="word">
                {props.isEn
                  ? 'Current model uses default reasoning (no selectable effort levels)'
                  : '当前模型无可选推理强度档位（使用默认配置）'}
              </text>
            }
          >
          <box flexDirection="column" width="100%">
            <For each={effortOptions()}>
              {(level, idx) => {
                const isCur = () => props.bridge.state.reasoningEffort === level
                return (
                  <ModalSelectableRow
                    active={idx() === activeIdx()}
                    current={isCur()}
                    left={level}
                    right={isCur() ? (props.isEn ? 'active' : '当前') : ''}
                    palette={props.palette}
                    maxCols={rowCols()}
                    onSelect={() => {
                      if (idx() === activeIdx()) applySelection()
                      else setSelected(idx())
                    }}
                  />
                )
              }}
            </For>
          </box>
          </Show>
        </Match>
        <Match when={tab() === 'presets'}>
          <Show when={isPresetLocked()}>
            <box backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2} width="100%">
              <text fg={props.palette.fgWarning} wrapMode="word">
                {props.isEn
                  ? 'Agent Preset: [Locked after Turn 1] — preset switching is disabled after conversation begins'
                  : 'Agent 预设: [首轮对话后已锁定] — 首轮对话开始后不可切换 Agent 预设'}
              </text>
            </box>
          </Show>
          <Show when={availableAgentPresets().length === 0}>
            <box paddingLeft={2} paddingRight={2} width="100%">
              <text fg={props.palette.fgMuted} wrapMode="word">
                {props.isEn
                  ? 'No custom Agent presets registered in current profile'
                  : '当前配置未注册自定义 Agent 预设'}
              </text>
            </box>
          </Show>
          <box flexDirection="column" width="100%">
            <For each={presetRows()}>
              {(row, idx) => {
                const lockedAgent = () => row.kind === 'agent' && isPresetLocked()
                const rightBadge = () => {
                  if (lockedAgent()) {
                    const lockText = props.isEn ? '[Locked after Turn 1]' : '[首轮对话后已锁定]'
                    return row.active ? `${props.isEn ? 'active' : '当前'} · ${lockText}` : lockText
                  }
                  return row.active ? (props.isEn ? 'active' : '当前') : ''
                }
                return (
                  <ModalSelectableRow
                    active={idx() === activeIdx()}
                    current={row.active}
                    left={row.label}
                    right={rightBadge()}
                    leftColor={lockedAgent() ? props.palette.fgMuted : undefined}
                    rightColor={lockedAgent() ? props.palette.fgWarning : undefined}
                    palette={props.palette}
                    maxCols={rowCols()}
                    onSelect={() => {
                      if (idx() === activeIdx()) applySelection()
                      else setSelected(idx())
                    }}
                  />
                )
              }}
            </For>
          </box>
          <Show when={Boolean(presetRows()[activeIdx()]?.description)}>
            <ModalDetailCaption text={presetRows()[activeIdx()]?.description ?? ''} palette={props.palette} />
          </Show>
        </Match>
      </Switch>
      </Show>
    </ModalSurfaceShell>
  )
}

function ThemePickerModal(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  onClose: () => void
}): JSX.Element {
  const choices = createMemo(() => {
    const list: Array<{
      readonly theme: ThemeName
      readonly label: string
      readonly mode: ThemeModeName
      readonly preview: SemanticThemePalette
    }> = []
    for (const themeId of THEME_NAMES) {
      const entry = THEME_CATALOG[themeId]
      list.push(
        { theme: themeId, label: entry.label, mode: 'dark', preview: entry.dark },
        { theme: themeId, label: entry.label, mode: 'light', preview: entry.light },
      )
    }
    return list
  })
  const initialIdx = Math.max(
    0,
    choices().findIndex(
      (c) => c.theme === props.bridge.state.themeName && c.mode === props.bridge.state.themeMode,
    ),
  )
  const [selected, setSelected] = createSignal(initialIdx)
  const activeIdx = createMemo(() => clampModalIndex(selected(), choices().length))

  useKeyboard((evt: KeyEvent) => {
    if (evt.name === 'escape') {
      props.onClose()
      consumeModalKey(evt)
      return
    }
    const stepped = stepListIndexWithMomentum(evt, activeIdx(), choices().length, {
      pageSize: 6,
      readOnlyKeys: true,
    })
    if (stepped !== null) {
      setSelected(stepped)
      consumeModalKey(evt)
      return
    }
    if (isModalEnterKey(evt)) {
      const picked = choices()[activeIdx()]
      if (picked) {
        props.bridge.setTheme(picked.theme, picked.mode)
        props.onClose()
      }
      consumeModalKey(evt)
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={66}
      palette={props.palette}
      title={`${props.isEn ? 'Switch Theme' : '主题配色'} (${props.bridge.state.themeName} · ${props.bridge.state.themeMode === 'light' ? (props.isEn ? 'light' : '浅色') : (props.isEn ? 'dark' : '深色')})`}
      positionText={formatListPositionIndicator(activeIdx(), choices().length, props.isEn)}
      listLength={choices().length}
      onDismiss={props.onClose}
      footerActions={{
        secondary: [{ label: props.isEn ? 'choose' : '选择', key: '↑/↓' }],
        primary: [
          {
            label: props.isEn ? 'apply' : '应用',
            key: 'enter',
            onPress: () => {
              const picked = choices()[activeIdx()]
              if (picked) {
                props.bridge.setTheme(picked.theme, picked.mode)
                props.onClose()
              }
            },
          },
          { label: props.isEn ? 'close' : '关闭', key: 'esc', onPress: props.onClose },
        ],
      }}
    >
      <box flexDirection="column" width="100%">
        <For each={choices()}>
          {(row, idx) => {
            const isSelected = () => idx() === activeIdx()
            const isCurrent = () =>
              row.theme === props.bridge.state.themeName && row.mode === props.bridge.state.themeMode
            const modeLabel = () =>
              props.isEn ? row.mode : row.mode === 'light' ? '浅色' : '深色'
            return (
              <box
                flexDirection="row"
                alignItems="center"
                height={1}
                width="100%"
                overflow="hidden"
                flexShrink={0}
                onMouseDown={(evt: MouseEvent) => {
                  evt.stopPropagation()
                  if (idx() === activeIdx()) {
                    props.bridge.setTheme(row.theme, row.mode)
                    props.onClose()
                  } else {
                    setSelected(idx())
                  }
                }}
              >
                <text
                  width={1}
                  flexShrink={0}
                  fg={isSelected() ? props.palette.fgAccent : props.palette.bgPanel}
                >
                  {isSelected() ? '┃' : ' '}
                </text>
                <box
                  flexDirection="row"
                  flexGrow={1}
                  justifyContent="space-between"
                  alignItems="center"
                  gap={2}
                  height={1}
                  overflow="hidden"
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={isSelected() ? props.palette.bgSelected : undefined}
                >
                  <text
                    fg={props.palette.fgBase}
                    attributes={isSelected() ? TextAttributes.BOLD : undefined}
                    wrapMode="none"
                    truncate={true}
                    flexShrink={1}
                  >
                    <span
                      style={{
                        fg: isCurrent()
                          ? (isSelected() ? props.palette.fgAccent : props.palette.fgSuccess)
                          : props.palette.fgMuted,
                      }}
                    >
                      {isCurrent() ? '▪ ' : '  '}
                    </span>
                    {`${row.label} (${modeLabel()})`}
                  </text>
                  <text wrapMode="none" flexShrink={0}>
                    <span style={{ fg: row.preview.fgAccent }}>{'■ '}</span>
                    <span style={{ fg: row.preview.fgSuccess }}>{'■ '}</span>
                    <span style={{ fg: row.preview.fgWarning }}>{'■ '}</span>
                    <span style={{ fg: row.preview.fgDanger }}>{'■'}</span>
                  </text>
                </box>
              </box>
            )
          }}
        </For>
      </box>
    </ModalSurfaceShell>
  )
}

function SkillsCatalogModal(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  onStageSkill?: (stagedText: string) => void
  onClose: () => void
}): JSX.Element {
  const [query, setQuery] = createSignal('')
  const [selected, setSelected] = createSignal(0)
  const rowCols = createMemo(() => computeModalRowInnerCols(props.width, 76))
  const allSkills = createMemo(() => props.bridge.state.fleet?.skills ?? [])
  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase()
    const all = allSkills()
    return !q ? all : all.filter((s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
  })
  const activeIdx = createMemo(() => clampModalIndex(selected(), filtered().length))
  const currentSkill = createMemo(() => filtered()[activeIdx()])

  const stageSelectedSkill = (): void => {
    const skill = currentSkill()
    if (!skill) {
      props.onClose()
      return
    }
    if (skill.userInvocable === false) {
      return
    }
    const staged = `/${skill.name} `
    props.onClose()
    props.onStageSkill?.(staged)
  }

  useKeyboard((evt: KeyEvent) => {
    if (evt.name === 'escape') {
      props.onClose()
      consumeModalKey(evt)
      return
    }
    if (evt.ctrl && evt.name === 'r') {
      void props.bridge.refreshFleet?.()
      consumeModalKey(evt)
      return
    }
    const stepped = stepListIndexWithMomentum(evt, activeIdx(), filtered().length, { pageSize: 7 })
    if (stepped !== null) {
      setSelected(stepped)
      consumeModalKey(evt)
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={76}
      palette={props.palette}
      title={props.isEn ? 'Discovered Skills Catalog' : '已发现技能目录'}
      positionText={formatListPositionIndicator(activeIdx(), filtered().length, props.isEn)}
      listLength={allSkills().length}
      onDismiss={props.onClose}
      footerActions={{
        secondary: [
          { label: props.isEn ? 'browse' : '浏览', key: '↑/↓' },
          { label: props.isEn ? 'refresh' : '刷新', key: 'ctrl+r' },
        ],
        primary: [
          { label: props.isEn ? 'stage /skill' : '填入 /技能', key: 'enter', onPress: stageSelectedSkill },
          { label: props.isEn ? 'close' : '关闭', key: 'esc', onPress: props.onClose },
        ],
      }}
    >
      <ModalFilterInput
        value={query()}
        placeholder={props.isEn ? 'Search skills by name or description' : '按技能名称或描述筛选'}
        palette={props.palette}
        onInput={(val) => {
          setQuery(val)
          setSelected(0)
        }}
        onSubmit={stageSelectedSkill}
      />
      <Show
        when={filtered().length > 0}
        fallback={
          <text fg={props.palette.fgMuted}>
            {props.isEn ? 'No matching skills discovered' : '未发现匹配的技能条目'}
          </text>
        }
      >
        <box flexDirection="column" width="100%">
          <For each={sliceModalWindow(filtered(), activeIdx(), 8)}>
            {(entry) => {
              const invocable = () => entry.item.userInvocable !== false
              const sourceText = () => entry.item.source ?? ''
              const badgeText = () =>
                invocable()
                  ? `/${entry.item.name}${sourceText() ? ` · ${sourceText()}` : ''}`
                  : `${props.isEn ? 'model-only' : '仅模型调用'}${sourceText() ? ` · ${sourceText()}` : ''}`
              return (
                <ModalSelectableRow
                  active={entry.index === activeIdx()}
                  left={entry.item.name}
                  right={badgeText()}
                  palette={props.palette}
                  maxCols={rowCols()}
                  onSelect={() => {
                    if (entry.index === activeIdx()) stageSelectedSkill()
                    else setSelected(entry.index)
                  }}
                />
              )
            }}
          </For>
        </box>
        <ModalDetailCaption text={currentSkill()?.description ?? ''} palette={props.palette} />
      </Show>
    </ModalSurfaceShell>
  )
}

function localizeMcpServerState(rawState: string, isEn: boolean): string {
  if (isEn) return rawState
  switch (rawState) {
    case 'connected':
      return '已连接'
    case 'connecting':
      return '连接中'
    case 'reconnecting':
      return '重连中'
    case 'authorizing':
      return '等待授权'
    case 'failed':
      return '连接异常'
    case 'disabled':
      return '已停用'
    default:
      return '未连接'
  }
}

function McpServersModal(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  onClose: () => void
}): JSX.Element {
  const [selected, setSelected] = createSignal(0)
  const rowCols = createMemo(() => computeModalRowInnerCols(props.width, 76))
  const servers = createMemo(() => props.bridge.state.fleet?.mcpServers ?? [])
  const activeIdx = createMemo(() => clampModalIndex(selected(), servers().length))

  useKeyboard((evt: KeyEvent) => {
    if (evt.name === 'escape') {
      props.onClose()
      consumeModalKey(evt)
      return
    }
    if (evt.ctrl && evt.name === 'r') {
      void props.bridge.refreshFleet?.()
      consumeModalKey(evt)
      return
    }
    const openMcpConfigInSettings = (): void => {
      void props.bridge.refreshPluginConfigs()
      if (props.bridge.openModalWithRoute) {
        props.bridge.openModalWithRoute({
          surface: 'plugins',
          subview: 'settings',
          itemId: 'include:mcp-manager',
        })
      } else {
        props.bridge.setActiveDialog('plugins', 'settings', 'include:mcp-manager')
      }
    }
    if (!evt.ctrl && !evt.meta && evt.name === 'c') {
      openMcpConfigInSettings()
      consumeModalKey(evt)
      return
    }
    const stepped = stepListIndexWithMomentum(evt, activeIdx(), servers().length, {
      pageSize: 6,
      readOnlyKeys: true,
    })
    if (stepped !== null) {
      setSelected(stepped)
      consumeModalKey(evt)
      return
    }
    const target = servers()[activeIdx()]
    if (!evt.ctrl && !evt.meta && evt.name === 'a') {
      if (target) void props.bridge.authorizeMcpServer?.(target.name, 'start')
      consumeModalKey(evt)
      return
    }
    if (!evt.ctrl && !evt.meta && evt.name === 'x') {
      if (target) void props.bridge.authorizeMcpServer?.(target.name, 'cancel')
      consumeModalKey(evt)
      return
    }
    if (!evt.ctrl && !evt.meta && evt.name === 'o') {
      if (target) void props.bridge.authorizeMcpServer?.(target.name, 'signout')
      consumeModalKey(evt)
      return
    }
    if (isModalEnterKey(evt) || (!evt.ctrl && !evt.meta && evt.name === 'r')) {
      if (target) void props.bridge.restartMcpServer?.(target.name)
      consumeModalKey(evt)
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={76}
      palette={props.palette}
      title={props.isEn ? 'MCP Servers' : 'MCP 服务管理'}
      positionText={formatListPositionIndicator(activeIdx(), servers().length, props.isEn)}
      listLength={servers().length}
      onDismiss={props.onClose}
      footerActions={{
        secondary: [
          { label: props.isEn ? 'auth' : '授权', key: 'a' },
          { label: props.isEn ? 'cancel' : '取消授权', key: 'x' },
          { label: props.isEn ? 'signout' : '登出', key: 'o' },
          {
            label: props.isEn ? 'config' : '配置',
            key: 'c',
            onPress: () => {
              void props.bridge.refreshPluginConfigs()
              if (props.bridge.openModalWithRoute) {
                props.bridge.openModalWithRoute({
                  surface: 'plugins',
                  subview: 'settings',
                  itemId: 'include:mcp-manager',
                })
              } else {
                props.bridge.setActiveDialog('plugins', 'settings', 'include:mcp-manager')
              }
            },
          },
        ],
        primary: [
          { label: props.isEn ? 'restart' : '重启服务', key: 'enter' },
          { label: props.isEn ? 'close' : '关闭', key: 'esc' },
        ],
      }}
    >
      <Show
        when={servers().length > 0}
        fallback={
          <text fg={props.palette.fgMuted}>
            {props.isEn ? 'No MCP servers configured in current profile' : '当前工作区未配置 MCP 服务'}
          </text>
        }
      >
        <box flexDirection="column" width="100%">
          <For each={sliceModalWindow(servers(), activeIdx(), 8)}>
            {(entry) => {
              const s = entry.item
              const srvState = String(
                s.state ?? (s as unknown as { readonly status?: unknown }).status ?? 'disconnected',
              )
              const statusColor =
                srvState === 'connected'
                  ? props.palette.fgSuccess
                  : srvState === 'failed'
                    ? props.palette.fgDanger
                    : srvState === 'connecting' || srvState === 'reconnecting' || srvState === 'authorizing'
                      ? props.palette.fgWarning
                      : props.palette.fgMuted
              const toolSuffix =
                s.toolCount !== undefined
                  ? props.isEn
                    ? ` · ${s.toolCount} tools`
                    : ` · ${s.toolCount} 个工具`
                  : ''
              return (
                <ModalSelectableRow
                  active={entry.index === activeIdx()}
                  current={srvState === 'connected'}
                  left={`${s.name}${s.transport ? ` (${s.transport})` : ''}`}
                  right={`${localizeMcpServerState(srvState, props.isEn)}${toolSuffix}`}
                  palette={props.palette}
                  rightColor={statusColor}
                  maxCols={rowCols()}
                  onSelect={() => {
                    if (entry.index === activeIdx()) void props.bridge.restartMcpServer?.(s.name)
                    else setSelected(entry.index)
                  }}
                />
              )
            }}
          </For>
        </box>
        <ModalDetailCaption
          text={servers()[activeIdx()]?.lastError ?? ''}
          palette={props.palette}
        />
      </Show>
    </ModalSurfaceShell>
  )
}

interface DiffDisplayLine {
  readonly kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx'
  readonly text: string
}

function WorkspaceChangesModal(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  onClose: () => void
}): JSX.Element {
  const [selectedFileIdx, setSelectedFileIdx] = createSignal(0)
  const [viewingDiff, setViewingDiff] = createSignal(false)
  const [localDiff, setLocalDiff] = createSignal<WorkspaceFileDiffView | null>(null)
  const [diffLineIdx, setDiffLineIdx] = createSignal(0)
  const rowCols = createMemo(() => computeModalRowInnerCols(props.width, 86))
  const files = createMemo(() => props.bridge.state.fleet?.workspaceChanges ?? [])
  const activeFileIdx = createMemo(() => clampModalIndex(selectedFileIdx(), files().length))
  const effectiveDiff = createMemo<WorkspaceFileDiffView | null>(
    () => localDiff() ?? props.bridge.state.selectedDiff ?? null,
  )

  const diffLines = createMemo<readonly DiffDisplayLine[]>(() => {
    const d = effectiveDiff()
    if (!d) return []
    if (d.kind === 'binary') {
      return [{ kind: 'meta', text: props.isEn ? 'Binary file changed' : '二进制文件变更，不展示文本差异' }]
    }
    if (d.kind === 'oversized') {
      return [
        {
          kind: 'meta',
          text: props.isEn ? 'File diff exceeds inline size limit' : '文件差异体积超出内联预览上限',
        },
      ]
    }
    const out: DiffDisplayLine[] = []
    for (const hunk of d.hunks) {
      out.push({
        kind: 'hunk',
        text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      })
      for (const line of hunk.lines) {
        out.push({
          kind: line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : 'ctx',
          text: line,
        })
      }
    }
    return out
  })

  const openFileDiff = (file: WorkspaceChangedFileRow): void => {
    setDiffLineIdx(0)
    setViewingDiff(true)
    if (props.bridge.loadWorkspaceFileDiff) {
      void props.bridge.loadWorkspaceFileDiff(file).then((loaded) => {
        if (loaded) setLocalDiff(loaded)
      })
    }
  }

  useKeyboard((evt: KeyEvent) => {
    if (viewingDiff()) {
      if (evt.name === 'escape') {
        setViewingDiff(false)
        setLocalDiff(null)
        consumeModalKey(evt)
        return
      }
      const stepped = stepListIndexWithMomentum(evt, diffLineIdx(), diffLines().length, {
        pageSize: 10,
        readOnlyKeys: true,
      })
      if (stepped !== null) {
        setDiffLineIdx(stepped)
        consumeModalKey(evt)
      }
      return
    }
    if (evt.name === 'escape') {
      props.onClose()
      consumeModalKey(evt)
      return
    }
    const stepped = stepListIndexWithMomentum(evt, activeFileIdx(), files().length, {
      pageSize: 7,
      readOnlyKeys: true,
    })
    if (stepped !== null) {
      setSelectedFileIdx(stepped)
      consumeModalKey(evt)
      return
    }
    if (isModalEnterKey(evt)) {
      const target = files()[activeFileIdx()]
      if (target) openFileDiff(target)
      consumeModalKey(evt)
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={86}
      palette={props.palette}
      title={
        viewingDiff()
          ? `${props.isEn ? 'Unified Diff' : '统一差异'} · ${effectiveDiff()?.display || files()[activeFileIdx()]?.display || files()[activeFileIdx()]?.path || ''}`
          : props.isEn
            ? 'Workspace Changed Files'
            : '工作区变更文件'
      }
      positionText={
        viewingDiff()
          ? formatListPositionIndicator(diffLineIdx(), diffLines().length, props.isEn)
          : formatListPositionIndicator(activeFileIdx(), files().length, props.isEn)
      }
      listLength={viewingDiff() ? diffLines().length : files().length}
      onDismiss={() => {
        if (viewingDiff()) {
          setViewingDiff(false)
          setLocalDiff(null)
        } else {
          props.onClose()
        }
      }}
      footerActions={
        viewingDiff()
          ? {
              secondary: [{ label: props.isEn ? 'scroll' : '滚动差异', key: '↑/↓/pgdn' }],
              primary: [{ label: props.isEn ? 'back' : '返回列表', key: 'esc' }],
            }
          : {
              secondary: [{ label: props.isEn ? 'select' : '选择文件', key: '↑/↓' }],
              primary: [
                { label: props.isEn ? 'view diff' : '查看差异', key: 'enter' },
                { label: props.isEn ? 'close' : '关闭', key: 'esc' },
              ],
            }
      }
    >
      <Show
        when={!viewingDiff()}
        fallback={
          <box
            flexDirection="column"
            width="100%"
            backgroundColor={props.palette.bgElevated}
            paddingLeft={1}
            paddingRight={1}
          >
            <For each={sliceModalWindow(diffLines(), clampModalIndex(diffLineIdx(), diffLines().length), 12)}>
              {(entry) => {
                const color =
                  entry.item.kind === 'hunk'
                    ? props.palette.fgAccent
                    : entry.item.kind === 'add'
                      ? props.palette.fgSuccess
                      : entry.item.kind === 'del'
                        ? props.palette.fgDanger
                        : props.palette.fgBase
                return (
                  <box
                    height={1}
                    flexShrink={0}
                    overflow="hidden"
                    backgroundColor={entry.index === diffLineIdx() ? props.palette.bgSelected : undefined}
                    width="100%"
                  >
                    <text fg={color} wrapMode="none" truncate={true}>
                      {entry.item.text}
                    </text>
                  </box>
                )
              }}
            </For>
          </box>
        }
      >
        <Show
          when={files().length > 0}
          fallback={
            <text fg={props.palette.fgMuted}>
              {props.isEn ? 'No changed workspace files recorded' : '当前会话尚无工作区变更文件记录'}
            </text>
          }
        >
          <box flexDirection="column" width="100%">
            <For each={sliceModalWindow(files(), activeFileIdx(), 9)}>
              {(entry) => {
                const disp = entry.item.display || entry.item.path
                const added =
                  entry.item.added ?? (entry.item as unknown as { readonly additions?: number }).additions ?? 0
                const deleted =
                  entry.item.deleted ?? (entry.item as unknown as { readonly deletions?: number }).deletions ?? 0
                return (
                  <ModalSelectableRow
                    active={entry.index === activeFileIdx()}
                    left={disp}
                    right={`+${added} -${deleted}`}
                    palette={props.palette}
                    rightColor={props.palette.fgAccent}
                    maxCols={rowCols()}
                    onSelect={() => {
                      if (entry.index === activeFileIdx()) openFileDiff(entry.item)
                      else setSelectedFileIdx(entry.index)
                    }}
                  />
                )
              }}
            </For>
          </box>
        </Show>
      </Show>
    </ModalSurfaceShell>
  )
}

function StatusSummaryModal(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  onOpenDialog: (dialog: ActiveDialogKind) => void
  onClose: () => void
}): JSX.Element {
  const [selected, setSelected] = createSignal(0)
  const rowCols = createMemo(() => computeModalRowInnerCols(props.width, 76))
  const fleet = () => props.bridge.state.fleet
  const account = () => props.bridge.state.account
  const meter = () => props.bridge.state.contextMeter

  const pctUsed = createMemo(() =>
    Math.max(0, Math.min(100, Math.round(meter()?.percentUsed ?? 0))),
  )
  const gaugeBar = createMemo(() => {
    const filled = Math.max(0, Math.min(16, Math.round((pctUsed() / 100) * 16)))
    return `${'█'.repeat(filled)}${'░'.repeat(16 - filled)}`
  })
  const gaugeColor = createMemo(() =>
    pctUsed() >= 90
      ? props.palette.fgDanger
      : pctUsed() >= 75
        ? props.palette.fgWarning
        : props.palette.fgSuccess,
  )

  const remainingContextSuffix = createMemo(() => {
    const m = meter()
    const win = m?.contextWindow
    if (typeof win !== 'number' || !Number.isFinite(win) || win <= 0) return ''
    const remTokens =
      m?.remainingTokens !== undefined
        ? Math.max(0, Math.floor(m.remainingTokens))
        : Math.max(0, Math.floor(win - Math.max(0, Math.floor(m?.totalTokens ?? 0))))
    const remPct =
      m?.percentRemaining !== undefined
        ? Math.max(0, Math.min(100, Math.round(m.percentRemaining)))
        : Math.max(0, Math.min(100, Math.round((remTokens / win) * 100)))
    const remCompact = formatCompactTokenCount(remTokens)
    const winCompact = formatCompactTokenCount(win)
    return props.isEn
      ? ` · ${remCompact} / ${winCompact} left (${remPct}%)`
      : ` · 剩余 ${remCompact} / ${winCompact} (${remPct}%)`
  })

  const breakdownLine = createMemo(() => {
    const b = meter()?.breakdown
    if (!b) return ''
    const sys = formatCompactTokenCount(b.systemTokens)
    const tools = formatCompactTokenCount(b.toolsTokens)
    const msgs = formatCompactTokenCount(b.messageTokens)
    return props.isEn
      ? `Breakdown: sys ${sys} · tools ${tools} · msgs ${msgs}`
      : `构成: 系统 ${sys} · 工具 ${tools} · 消息 ${msgs}`
  })

  const usageLine = createMemo(() => {
    const u = meter()?.usage
    if (!u) return ''
    const totalIn = (u.uncachedInputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0)
    const inCompact = formatCompactTokenCount(totalIn)
    const cacheReadCompact = formatCompactTokenCount(u.cacheReadTokens ?? 0)
    const outCompact = formatCompactTokenCount(u.outputTokens ?? 0)
    const hitPct =
      u.cacheHitPercent !== undefined
        ? Math.round(u.cacheHitPercent)
        : totalIn > 0
          ? Math.round(((u.cacheReadTokens ?? 0) / totalIn) * 100)
          : undefined
    return props.isEn
      ? `Usage: in ${inCompact} (cache hit ${cacheReadCompact}${hitPct !== undefined ? ` / ${hitPct}%` : ''}) · out ${outCompact}`
      : `累计: 输入 ${inCompact} (缓存命中 ${cacheReadCompact}${hitPct !== undefined ? ` / ${hitPct}%` : ''}) · 输出 ${outCompact}`
  })

  const statsThroughputLine = createMemo(() => {
    const st = meter()?.sessionStats
    if (!st || (st.turns <= 0 && st.steps <= 0)) return ''
    const avgTtft =
      st.avgTtftMs !== undefined
        ? Math.round(st.avgTtftMs)
        : st.ttftSteps > 0
          ? Math.round(st.ttftMs / st.ttftSteps)
          : undefined
    const tokPerSec =
      st.decodeTokPerSec !== undefined
        ? Math.round(st.decodeTokPerSec * 10) / 10
        : st.decodeMs > 0 && st.decodeTokens > 0
          ? Math.round((st.decodeTokens / (st.decodeMs / 1000)) * 10) / 10
          : undefined
    return props.isEn
      ? `Stats: ${st.turns} turns / ${st.steps} steps${avgTtft !== undefined ? ` · TTFT ${avgTtft}ms` : ''}${tokPerSec !== undefined ? ` · ${tokPerSec} tok/s` : ''}`
      : `统计: ${st.turns} 轮 / ${st.steps} 步${avgTtft !== undefined ? ` · 首字 ${avgTtft}ms` : ''}${tokPerSec !== undefined ? ` · ${tokPerSec} tok/s` : ''}`
  })

  const statsLatencyLine = createMemo(() => {
    const st = meter()?.sessionStats
    if (!st || (st.turns <= 0 && st.steps <= 0)) return ''
    return props.isEn
      ? `Latency: LLM ${(st.llmMs / 1000).toFixed(1)}s / tools ${(st.toolMs / 1000).toFixed(1)}s`
      : `耗时: 模型 ${(st.llmMs / 1000).toFixed(1)}s / 工具 ${(st.toolMs / 1000).toFixed(1)}s`
  })

  const statusLine1Parts = createMemo(() => {
    const boxWidth = Math.max(32, Math.min(76, props.width - 4))
    const inset = boxWidth >= 54 ? 3 : 2
    const line1Cols = Math.max(28, boxWidth - inset * 2 - 4)

    const rawTitle =
      props.bridge.state.sessionTitle?.trim() || (props.isEn ? 'New Session' : '新会话')
    const rawTitleCols = measureTerminalColumns(rawTitle)
    const minTitleCols = Math.min(
      rawTitleCols,
      Math.max(8, Math.min(10, Math.floor(line1Cols * 0.22))),
    )

    const cleanModelCols = measureTerminalColumns((props.bridge.state.model ?? '').trim())
    const desiredModelCols = Math.max(24, cleanModelCols)
    const guaranteedModelCols = Math.min(
      desiredModelCols,
      Math.max(24, line1Cols - minTitleCols - 3),
    )

    const rawPreset = props.bridge.state.activePreset?.trim() ?? ''
    const rawPresetSeg =
      rawPreset.length > 0 ? ` · ${props.isEn ? 'preset' : '预设'} ${rawPreset}` : ''
    const maxPresetCols = Math.max(0, line1Cols - minTitleCols - 3 - guaranteedModelCols)
    const fittedPresetSeg =
      rawPresetSeg.length === 0
        ? ''
        : measureTerminalColumns(rawPresetSeg) <= maxPresetCols
          ? rawPresetSeg
          : maxPresetCols >= 10
            ? truncateEndColumns(rawPresetSeg, maxPresetCols)
            : ''
    const presetCols = measureTerminalColumns(fittedPresetSeg)

    const availForTitleAndModel = Math.max(24 + minTitleCols, line1Cols - 3 - presetCols)
    const reservedTitleCols = Math.min(
      rawTitleCols,
      Math.max(
        minTitleCols,
        Math.min(
          Math.floor(availForTitleAndModel * 0.38),
          availForTitleAndModel - guaranteedModelCols,
        ),
      ),
    )
    const modelBudget = Math.max(24, availForTitleAndModel - reservedTitleCols)
    const modelBadge = formatModelBadgePreservingName(
      props.bridge.state.provider,
      props.bridge.state.model,
      modelBudget,
    )
    const titleBudget = Math.max(4, availForTitleAndModel - measureTerminalColumns(modelBadge))
    const titleText = truncateEndColumns(rawTitle, titleBudget)

    return {
      titleText,
      modelBadge,
      presetSeg: fittedPresetSeg,
    }
  })

  const terminalLine = createMemo(() => {
    const proto = formatGraphicsProtocolLabel(props.bridge.state.terminalCapabilities, true)
    const cwdText = middleEllipsizePath(props.bridge.state.cwd || '.', Math.max(20, props.width - 28))
    return props.isEn ? `Graphics: ${proto} · ${cwdText}` : `图像协议: ${proto} · ${cwdText}`
  })

  const jumpRows = createMemo(() => {
    const en = props.isEn
    const mcpTotal = fleet()?.mcpServers.length ?? 0
    const mcpFailed =
      fleet()?.mcpServers.filter(
        (s) => (s.state ?? (s as unknown as { readonly status?: unknown }).status) === 'failed',
      ).length ?? 0
    const todoTotal = fleet()?.todos.length ?? 0
    const todoDone = fleet()?.todos.filter((t) => t.status === 'completed').length ?? 0
    const taskCount = (fleet()?.jobs.length ?? 0) + (fleet()?.subagents.length ?? 0)
    const changeCount = fleet()?.workspaceChanges.length ?? 0
    const acctState =
      account()?.status === 'credential-stored'
        ? en
          ? 'Signed in'
          : '已登录'
        : account()?.signInRequired
          ? en
            ? 'Sign-in required'
            : '需登录'
          : en
            ? 'Not signed in'
            : '未登录官方账号'
    return [
      {
        label: en ? 'Account & Credentials' : '账号与凭证中心',
        right: acctState,
        dialog: 'account' as ActiveDialogKind,
      },
      {
        label: en ? 'Tasks, Goals & Todos' : '目标、待办与任务',
        right: `${en ? 'todos' : '待办'} ${todoDone}/${todoTotal} · ${en ? 'active' : '任务'} ${taskCount}`,
        dialog: 'tasks' as ActiveDialogKind,
      },
      {
        label: en ? 'MCP Servers' : 'MCP 服务',
        right: mcpFailed > 0 ? `${mcpTotal} (${mcpFailed} ${en ? 'failed' : '异常'})` : `${mcpTotal}`,
        dialog: 'mcp' as ActiveDialogKind,
      },
      {
        label: en ? 'Workspace Changed Files' : '工作区变更文件',
        right: `${changeCount}`,
        dialog: 'changes' as ActiveDialogKind,
      },
      {
        label: en ? 'Sessions & Outline' : '会话与轮次大纲',
        right: props.bridge.state.sessionTitle || (en ? 'New Session' : '新会话'),
        dialog: 'sessions' as ActiveDialogKind,
      },
    ]
  })
  const activeIdx = createMemo(() => clampModalIndex(selected(), jumpRows().length))

  useKeyboard((evt: KeyEvent) => {
    if (evt.name === 'escape') {
      props.onClose()
      consumeModalKey(evt)
      return
    }
    const stepped = stepListIndexWithMomentum(evt, activeIdx(), jumpRows().length, {
      pageSize: 5,
      readOnlyKeys: true,
    })
    if (stepped !== null) {
      setSelected(stepped)
      consumeModalKey(evt)
      return
    }
    if (isModalEnterKey(evt)) {
      const target = jumpRows()[activeIdx()]
      if (target) props.onOpenDialog(target.dialog)
      consumeModalKey(evt)
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={76}
      palette={props.palette}
      title={props.isEn ? 'Workspace & Session Status' : '工作区与会话状态概览'}
      positionText={formatListPositionIndicator(activeIdx(), jumpRows().length, props.isEn)}
      listLength={jumpRows().length}
      onDismiss={props.onClose}
      footerActions={{
        secondary: [{ label: props.isEn ? 'select' : '选择', key: '↑/↓' }],
        primary: [
          {
            label: props.isEn ? 'open' : '打开面板',
            key: 'enter',
            onPress: () => {
              const target = jumpRows()[activeIdx()]
              if (target) props.onOpenDialog(target.dialog)
            },
          },
          { label: props.isEn ? 'close' : '关闭', key: 'esc', onPress: props.onClose },
        ],
      }}
    >
      <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
        <text wrapMode="none" truncate={true}>
          <span style={{ fg: props.palette.fgBase, attributes: TextAttributes.BOLD }}>
            {statusLine1Parts().titleText}
          </span>
          <span style={{ fg: props.palette.fgMuted }}>
            {` · ${statusLine1Parts().modelBadge}`}
          </span>
          <Show when={statusLine1Parts().presetSeg.length > 0}>
            <span style={{ fg: props.palette.fgAccent }}>
              {statusLine1Parts().presetSeg}
            </span>
          </Show>
        </text>
        <text wrapMode="none" truncate={true}>
          <span style={{ fg: gaugeColor() }}>{gaugeBar()}</span>
          <span style={{ fg: props.palette.fgBase }}>
            {` ${formatContextMeterSummary(meter(), props.isEn)}`}
          </span>
          <Show when={remainingContextSuffix().length > 0}>
            <span style={{ fg: props.palette.fgMuted }}>{remainingContextSuffix()}</span>
          </Show>
        </text>
        <Show when={breakdownLine().length > 0}>
          <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
            {breakdownLine()}
          </text>
        </Show>
        <Show when={usageLine().length > 0}>
          <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
            {usageLine()}
          </text>
        </Show>
        <Show when={statsThroughputLine().length > 0}>
          <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
            {statsThroughputLine()}
          </text>
        </Show>
        <Show when={statsLatencyLine().length > 0}>
          <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
            {statsLatencyLine()}
          </text>
        </Show>
        <text fg={props.palette.fgSubtle} wrapMode="none" truncate={true}>
          {terminalLine()}
        </text>
      </box>
      <Show when={Boolean(fleet()?.activeGoal)}>
        <text fg={props.palette.fgAccent} wrapMode="none" truncate={true}>
          {`${props.isEn ? 'Goal' : '目标'} (${localizeGoalPhase(fleet()?.activeGoal?.phase, props.isEn)}): ${fleet()?.activeGoal?.objective ?? ''}`}
        </text>
      </Show>
      <box flexDirection="column" width="100%">
        <For each={jumpRows()}>
          {(row, idx) => (
            <ModalSelectableRow
              active={idx() === activeIdx()}
              left={row.label}
              right={row.right}
              palette={props.palette}
              maxCols={rowCols()}
              onSelect={() => {
                if (idx() === activeIdx()) props.onOpenDialog(row.dialog)
                else setSelected(idx())
              }}
            />
          )}
        </For>
      </box>
    </ModalSurfaceShell>
  )
}

function toPreviewEntryFromTranscriptImage(img: TranscriptImageItem): ImagePreviewEntry {
  return {
    id: img.id,
    title: img.name || img.hostPath || img.id,
    mediaType: img.mediaType,
    bytes: img.bytes,
    hostPath: img.hostPath,
    pngBytes: img.pngBytes,
    width: img.width,
    height: img.height,
  }
}

function ImagePreviewModal(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  onClose: () => void
}): JSX.Element {
  const items = createMemo<readonly ImagePreviewEntry[]>(() => {
    const explicit = props.bridge.state.imagePreview?.items
    if (explicit && explicit.length > 0) return explicit

    const gathered: ImagePreviewEntry[] = []
    const seen = new Set<string>()
    const pushUnique = (entry: ImagePreviewEntry): void => {
      const dedupKey = entry.hostPath ? `path:${entry.hostPath}` : `id:${entry.id}`
      if (seen.has(dedupKey)) return
      seen.add(dedupKey)
      gathered.push(entry)
    }

    for (const item of props.bridge.state.transcript) {
      if (item.kind === 'user' || item.kind === 'assistant') {
        for (const img of item.images ?? []) {
          if (img.offloaded === true) continue
          pushUnique(toPreviewEntryFromTranscriptImage(img))
        }
      } else if (item.kind === 'tool') {
        for (const img of item.card.images ?? []) {
          if (img.offloaded === true) continue
          pushUnique(toPreviewEntryFromTranscriptImage(img))
        }
      } else if (item.kind === 'deliverables') {
        for (const f of item.files) {
          if (!f.isImage) continue
          pushUnique({
            id: `${f.callId}:${f.path}`,
            title: f.displayPath || f.path,
            hostPath: f.hostPath ?? f.path,
          })
        }
      }
    }

    for (const att of props.bridge.state.attachedImages ?? []) {
      pushUnique({
        id: att.attachmentId ?? `staged:${att.path}`,
        title: att.path,
        mediaType: att.mediaType,
        bytes: att.bytes,
        hostPath: att.hostPath ?? att.path,
      })
    }

    for (const deliv of props.bridge.state.fleet?.deliverables ?? []) {
      if (!deliv.isImage) continue
      pushUnique({
        id: `fleet:${deliv.callId}:${deliv.path}`,
        title: deliv.displayPath || deliv.path,
        hostPath: deliv.hostPath ?? deliv.path,
      })
    }

    return gathered
  })

  const [cursor, setCursor] = createSignal(props.bridge.state.imagePreview?.index ?? 0)
  const [loadFailed, setLoadFailed] = createSignal(false)

  createEffect(() => {
    const explicitIdx = props.bridge.state.imagePreview?.index
    if (typeof explicitIdx === 'number') {
      setCursor(explicitIdx)
      setLoadFailed(false)
    }
  })

  const activeIdx = createMemo(() => clampModalIndex(cursor(), items().length))
  const current = createMemo<ImagePreviewEntry | undefined>(() => items()[activeIdx()])
  const protoLabel = createMemo(() =>
    formatGraphicsProtocolLabel(props.bridge.state.terminalCapabilities, false),
  )
  const imageSource = createMemo(() => current()?.pngBytes ?? current()?.hostPath)
  const imageRows = createMemo(() => Math.max(4, Math.min(18, props.height - 12)))

  const move = (delta: number): void => {
    const len = items().length
    if (len < 2) return
    setLoadFailed(false)
    setCursor((prev) => (clampModalIndex(prev, len) + delta + len) % len)
  }

  useKeyboard((evt: KeyEvent) => {
    if (evt.name === 'escape') {
      props.onClose()
      consumeModalKey(evt)
      return
    }
    if (evt.name === 'left') {
      move(-1)
      consumeModalKey(evt)
      return
    }
    if (evt.name === 'right') {
      move(1)
      consumeModalKey(evt)
      return
    }
    if (!evt.ctrl && !evt.meta && evt.name === 'o') {
      const cur = current()
      if (cur) void props.bridge.openPathInApp?.(cur.hostPath ?? cur.title)
      consumeModalKey(evt)
      return
    }
    if (!evt.ctrl && !evt.meta && evt.name === 'c') {
      const cur = current()
      if (cur) {
        void props.bridge.copyToClipboard?.(
          cur.hostPath ?? cur.title,
          props.isEn ? 'Copied image path' : '已复制图像路径',
        )
      }
      consumeModalKey(evt)
    }
  })

  const headerTitle = createMemo(() => {
    const countLabel = items().length > 0 ? `${activeIdx() + 1} / ${items().length}` : '0 / 0'
    return props.isEn
      ? `Image Preview (${countLabel}) · ${protoLabel()}`
      : `终端图像预览 (${countLabel}) · ${protoLabel()}`
  })

  const captionLine = createMemo(() => {
    const cur = current()
    if (!cur) return ''
    const parts: string[] = [cur.title]
    if (cur.mediaType) parts.push(cur.mediaType)
    if (cur.width && cur.height) parts.push(`${cur.width}×${cur.height}`)
    const sizeLabel = formatByteSize(cur.bytes)
    if (sizeLabel) parts.push(sizeLabel)
    if (cur.hostPath && cur.hostPath !== cur.title) {
      parts.push(middleEllipsizePath(cur.hostPath, 36))
    }
    return parts.join(' · ')
  })

  const footerActions = createMemo<ModalFooterActionsConfig>(() => {
    const en = props.isEn
    if (items().length === 0) {
      return {
        secondary: [],
        primary: [{ label: en ? 'close' : '关闭', key: 'esc' }],
      }
    }
    const sec: ModalFooterActionItem[] = []
    if (items().length > 1) {
      sec.push({ label: en ? 'switch' : '切换图像', key: '←/→' })
    }
    sec.push(
      { label: en ? 'open' : '外部打开', key: 'o' },
      { label: en ? 'copy path' : '复制路径', key: 'c' },
    )
    return {
      secondary: sec,
      primary: [{ label: en ? 'close' : '关闭', key: 'esc' }],
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={84}
      palette={props.palette}
      title={headerTitle()}
      onDismiss={props.onClose}
      footerActions={footerActions()}
    >
      <Show
        when={items().length > 0}
        fallback={
          <box flexDirection="column" gap={1} width="100%">
            <text fg={props.palette.fgMuted} wrapMode="word">
              {props.isEn
                ? 'No previewable images in this session yet. Attach local images with @path/to/image.png in the prompt or inspect model-presented images.'
                : '当前会话暂无可预览的图像。可在输入框使用 @path/to/image.png 附加本地图像，或查看模型输出与交付物中的图像。'}
            </text>
            <text fg={props.palette.fgSubtle} wrapMode="none" truncate={true}>
              {props.isEn
                ? `Detected terminal graphics protocol: ${protoLabel()}`
                : `终端图像渲染协议: ${protoLabel()}`}
            </text>
          </box>
        }
      >
        <Show
          when={imageSource() !== undefined && !loadFailed()}
          fallback={
            <box
              flexDirection="column"
              backgroundColor={props.palette.bgElevated}
              paddingLeft={2}
              paddingRight={2}
              paddingTop={1}
              paddingBottom={1}
              width="100%"
            >
              <text fg={props.palette.fgWarning} wrapMode="word">
                {props.isEn
                  ? 'Inline image preview is unavailable for this source; press o to open in system viewer or c to copy path.'
                  : '当前图像源无法在终端内联解码预览，可按 o 调用系统程序打开或按 c 复制路径。'}
              </text>
            </box>
          }
        >
          <image
            source={imageSource()}
            fit="fit"
            protocol="auto"
            width="100%"
            height={imageRows()}
            onError={() => setLoadFailed(true)}
          />
        </Show>
        <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
          {captionLine()}
        </text>
      </Show>
    </ModalSurfaceShell>
  )
}

const ZH_KEYBIND_LABELS: Readonly<Partial<Record<KeybindActionId, string>>> = {
  submit: '提交当前输入',
  steer: '立即向运行中代理发送引导消息',
  cancel_turn: '中断当前轮次、终端命令或关闭补全',
  open_palette: '打开命令面板',
  open_sessions: '浏览、搜索、重命名、分支或导入会话',
  new_session: '新建会话',
  open_models: '选择提供商、模型、推理强度与 Agent 预设',
  open_account: '打开官方账号、SSH 回调与 API 密钥中心',
  toggle_plan_mode: '切换计划协作模式',
  cycle_effort: '切换当前模型推理强度',
  open_images: '预览会话图像',
  open_context: '查看剩余上下文与统计拆解',
  open_mcp: '打开 MCP 服务管理面板',
  open_plugins: '打开已装插件、插件市场与实时配置',
  open_skills: '浏览已发现技能目录',
  open_tasks: '查看目标、待办、子代理、协作看板与后台工作流',
  open_changes: '查看工作区变更文件与统一差异',
  open_status: '查看工作区与会话状态概览',
  open_themes: '切换主题配色与明暗模式',
  open_settings: '打开插件包、插件市场与 Schemastery 实时配置',
  toggle_sidebar: '切换右侧边栏（窄屏下打开状态概览）',
  compact_session: '压缩当前会话上下文',
  toggle_reasoning: '展开或折叠思考过程',
  toggle_theme_mode: '切换深色与浅色模式',
  open_help: '打开快捷键与命令帮助',
  quit: '退出 dsh tui',
}

function HelpReferenceModal(props: {
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  onClose: () => void
}): JSX.Element {
  const [selected, setSelected] = createSignal(0)
  const rowCols = createMemo(() => computeModalRowInnerCols(props.width, 74))
  const activeIdx = createMemo(() => clampModalIndex(selected(), DEFAULT_KEYBINDS.length))

  useKeyboard((evt: KeyEvent) => {
    if (evt.name === 'escape' || isModalEnterKey(evt)) {
      props.onClose()
      consumeModalKey(evt)
      return
    }
    const stepped = stepListIndexWithMomentum(evt, activeIdx(), DEFAULT_KEYBINDS.length, {
      pageSize: 8,
      readOnlyKeys: true,
    })
    if (stepped !== null) {
      setSelected(stepped)
      consumeModalKey(evt)
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={74}
      palette={props.palette}
      title={props.isEn ? 'Keyboard & Syntax Reference' : '快捷键与输入语法参考'}
      positionText={formatListPositionIndicator(activeIdx(), DEFAULT_KEYBINDS.length, props.isEn)}
      listLength={DEFAULT_KEYBINDS.length}
      subtitle={
        props.isEn
          ? 'Prefixes: /command · @file or @image.(png|jpg|webp|gif) · !shell · Shift+Tab cycle mode'
          : '输入前缀：/命令 · @文件或图像(.png|.jpg|.webp|.gif) · !终端命令 · Shift+Tab 切换对话/引导/计划'
      }
      onDismiss={props.onClose}
      footerActions={{
        secondary: [{ label: props.isEn ? 'scroll' : '滚动查看', key: '↑/↓/pgdn' }],
        primary: [{ label: props.isEn ? 'close' : '关闭', key: 'esc' }],
      }}
    >
      <box flexDirection="column" width="100%">
        <For each={sliceModalWindow(DEFAULT_KEYBINDS, activeIdx(), 9)}>
          {(entry) => (
            <ModalSelectableRow
              active={entry.index === activeIdx()}
              left={props.isEn ? entry.item.description : (ZH_KEYBIND_LABELS[entry.item.id] ?? entry.item.description)}
              right={entry.item.keyDisplay}
              palette={props.palette}
              maxCols={rowCols()}
              onSelect={() => setSelected(entry.index)}
            />
          )}
        </For>
      </box>
    </ModalSurfaceShell>
  )
}

const WHICH_KEY_SHORT_LABELS: Readonly<
  Partial<Record<KeybindActionId, { readonly zh: string; readonly en: string }>>
> = {
  open_sessions: { zh: '会话列表', en: 'Sessions' },
  new_session: { zh: '新建会话', en: 'New chat' },
  open_changes: { zh: '变更差异', en: 'Diffs' },
  compact_session: { zh: '压缩上下文', en: 'Compact' },
  open_models: { zh: '模型与预设', en: 'Models' },
  open_account: { zh: '账号与密钥', en: 'Account' },
  toggle_plan_mode: { zh: '计划模式', en: 'Plan mode' },
  cycle_effort: { zh: '推理强度', en: 'Effort' },
  open_images: { zh: '会话图像', en: 'Images' },
  open_context: { zh: '上下文统计', en: 'Context' },
  open_mcp: { zh: 'MCP 服务', en: 'MCP' },
  open_skills: { zh: '技能目录', en: 'Skills' },
  open_tasks: { zh: '任务与定时', en: 'Tasks' },
  open_settings: { zh: '插件与设置', en: 'Plugins' },
  open_plugins: { zh: '插件与市场', en: 'Market' },
  open_themes: { zh: '主题配色', en: 'Themes' },
  open_status: { zh: '状态概览', en: 'Status' },
  toggle_sidebar: { zh: '侧栏开关', en: 'Sidebar' },
  toggle_reasoning: { zh: '思考开关', en: 'Reasoning' },
  toggle_theme_mode: { zh: '明暗模式', en: 'Dark/Light' },
  open_help: { zh: '快捷帮助', en: 'Help' },
  quit: { zh: '退出应用', en: 'Quit' },
}

/** Non-focus-stealing grouped `Ctrl+X` leader chord helper overlay. */
export function WhichKeyOverlay(props: {
  visible: boolean
  palette: SemanticThemePalette
  width: number
  height: number
  isEn?: boolean
}): JSX.Element {
  const leaderChords = createMemo(() => DEFAULT_KEYBINDS.filter((k) => k.isLeaderChord))
  const boxWidth = createMemo(() => Math.max(44, Math.min(78, props.width - 4)))
  const groups = createMemo(() => {
    const en = Boolean(props.isEn)
    const sessionIds = new Set<KeybindActionId>(['open_sessions', 'new_session', 'compact_session', 'open_changes'])
    const modelIds = new Set<KeybindActionId>(['open_models', 'cycle_effort', 'toggle_plan_mode', 'open_account'])
    const workspaceIds = new Set<KeybindActionId>(['open_tasks', 'open_mcp', 'open_skills', 'open_settings', 'open_images', 'open_context'])
    const all = leaderChords()
    return [
      { title: en ? 'Session' : '会话', items: all.filter((k) => sessionIds.has(k.id)) },
      { title: en ? 'Model & Mode' : '模型与模式', items: all.filter((k) => modelIds.has(k.id)) },
      { title: en ? 'Workspace' : '工作区与扩展', items: all.filter((k) => workspaceIds.has(k.id)) },
      {
        title: en ? 'View & App' : '视图与系统',
        items: all.filter((k) => !sessionIds.has(k.id) && !modelIds.has(k.id) && !workspaceIds.has(k.id)),
      },
    ].filter((g) => g.items.length > 0)
  })

  return (
    <Show when={props.visible}>
      <box
        position="absolute"
        left={2}
        bottom={props.height >= 26 ? 7 : 3}
        width={boxWidth()}
        zIndex={2500}
        flexDirection="column"
        border={['left', 'right']}
        borderColor={resolveModalBorderColor(props.palette)}
        backgroundColor={props.palette.bgPanel}
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
        paddingBottom={1}
        gap={1}
      >
        <text fg={props.palette.fgAccent} attributes={TextAttributes.BOLD} wrapMode="none" truncate={true}>
          {props.isEn ? 'Ctrl+X Leader Chords' : 'Ctrl+X 组合快捷键'}
        </text>
        <box flexDirection="row" gap={2} width="100%">
          <For each={groups()}>
            {(grp) => (
              <box flexDirection="column" flexBasis={0} flexGrow={1} flexShrink={1}>
                <text fg={props.palette.fgMuted} attributes={TextAttributes.BOLD} wrapMode="none" truncate={true}>
                  {grp.title}
                </text>
                <For each={grp.items}>
                  {(item) => {
                    const keyToken = item.keyDisplay.replace(/.*Ctrl\+X\s*/i, '').trim()
                    const shortLabel = WHICH_KEY_SHORT_LABELS[item.id]
                    const label = props.isEn
                      ? (shortLabel?.en ?? item.description)
                      : (shortLabel?.zh ?? ZH_KEYBIND_LABELS[item.id] ?? item.description)
                    return (
                      <text wrapMode="none" truncate={true}>
                        <span style={{ fg: props.palette.fgAccent, attributes: TextAttributes.BOLD }}>{keyToken}</span>
                        <span style={{ fg: props.palette.fgBase }}>{` ${label}`}</span>
                      </text>
                    )
                  }}
                </For>
              </box>
            )}
          </For>
        </box>
      </box>
    </Show>
  )
}

export function CoreModalSwitch(props: {
  activeDialog: ActiveDialogKind
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  locale?: UiLocale
  subview?: string
  itemId?: string
  onDirtyChange?: (dirty: boolean) => void
  onOpenDialog: (dialog: ActiveDialogKind) => void
  onStageSkill?: (stagedText: string) => void
  onClose: () => void
}): JSX.Element {
  const isEn = createMemo(() => (props.locale ?? props.bridge.state.locale ?? 'zh-CN') === 'en-US')
  const effectiveSubview = () =>
    props.subview ?? props.bridge.state.activeModalSubview ?? props.bridge.state.activeModalRoute?.subview
  const effectiveItemId = () =>
    props.itemId ?? props.bridge.state.activeModalItemId ?? props.bridge.state.activeModalRoute?.itemId
  return (
    <Switch>
      <Match when={props.activeDialog === 'palette'}>
        <CommandPaletteModal
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          onOpenDialog={props.onOpenDialog}
          onClose={props.onClose}
        />
      </Match>
      <Match when={props.activeDialog === 'sessions'}>
        <SessionsModal
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          subview={effectiveSubview()}
          itemId={effectiveItemId()}
          onDirtyChange={props.onDirtyChange}
          onClose={props.onClose}
        />
      </Match>
      <Match when={props.activeDialog === 'models'}>
        <ModelsAndEffortModal
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          subview={effectiveSubview()}
          itemId={effectiveItemId()}
          onDirtyChange={props.onDirtyChange}
          onClose={props.onClose}
        />
      </Match>
      <Match when={props.activeDialog === 'themes'}>
        <ThemePickerModal
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          onClose={props.onClose}
        />
      </Match>
      <Match when={props.activeDialog === 'skills'}>
        <SkillsCatalogModal
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          onStageSkill={props.onStageSkill}
          onClose={props.onClose}
        />
      </Match>
      <Match when={props.activeDialog === 'mcp'}>
        <McpServersModal
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          onClose={props.onClose}
        />
      </Match>
      <Match when={props.activeDialog === 'changes'}>
        <WorkspaceChangesModal
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          onClose={props.onClose}
        />
      </Match>
      <Match when={props.activeDialog === 'status'}>
        <StatusSummaryModal
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          onOpenDialog={props.onOpenDialog}
          onClose={props.onClose}
        />
      </Match>
      <Match when={props.activeDialog === 'image-preview'}>
        <ImagePreviewModal
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          onClose={props.onClose}
        />
      </Match>
      <Match when={props.activeDialog === 'help'}>
        <HelpReferenceModal
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          onClose={props.onClose}
        />
      </Match>
    </Switch>
  )
}
