/**
 * Layer 3 (`components`): OpenCode conversation transcript canvas and centered `HomeLogoWordmark`
 * with 25%-tinted inner shadow cells, hidden scrollbar track, `SplitBorder` user message blocks,
 * inline terminal `<image>` tiles, file chips, deliverable summary cards, action cards,
 * consecutive read-only `ExploreGroupRow` coalescing, scoped per-block `expandedReasoningIds`,
 * zebra-free `bgBase` reasoning and assistant prose aligned at `paddingLeft={3}`, `gap={1}`
 * vertical breathing room, turn jump scrolling, and bottom-edge jump indicator.
 */

import {
  TextAttributes,
  type KeyEvent,
  type MouseEvent,
  type Renderable,
  type ScrollAcceleration,
  type ScrollBoxRenderable,
} from '@opentui/core'
import { useKeyboard, type JSX } from '@opentui/solid'
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, type Accessor } from 'solid-js'
import {
  DSH_LOGO_LEFT_LINES,
  DSH_LOGO_RIGHT_LINES,
  formatModelBadgePreservingName,
  middleEllipsizePath,
  tintHexColor,
} from '../theme/opencode-theme.ts'
import type {
  ActionCardRow,
  ImagePreviewEntry,
  NormalizedToolCard,
  PresentedDeliverableItem,
  SemanticThemePalette,
  ShellExecutionItem,
  TranscriptFileItem,
  TranscriptImageItem,
  TranscriptItem,
  UiLocale,
} from '../types.ts'
import { LEFT_ACCENT_BORDER_CHARS, MarkdownContent, SPLIT_BORDER_CHARS } from './markdown.tsx'
import { ExploreGroupRow, ShellExecutionCard, ToolCardView, isReadOnlyExplorationTool } from './tool-cards.tsx'

export const DEFAULT_EXPLORE_COALESCE_THRESHOLD = 3

const TRANSCRIPT_WHEEL_ACCELERATION: ScrollAcceleration = {
  tick: () => 3,
  reset: () => {},
}

export interface TranscriptScrollController {
  readonly scrollByLines: (deltaLines: number) => boolean
  readonly tryHalfPageDownIfScrolledUp: () => boolean
  readonly isScrolledUp: () => boolean
  readonly isScrollBox: (node: Renderable | null | undefined) => boolean
  readonly containsRenderable: (target: Renderable | null | undefined) => boolean
}

/** Props contract for `TranscriptPane` supporting full workspace & streaming state. */
export interface TranscriptPaneProps {
  readonly items: readonly TranscriptItem[]
  readonly showReasoning: boolean
  readonly agentStatus: 'idle' | 'running'
  readonly activeTurn: number
  readonly activeStep: number
  readonly leaderPending: boolean
  readonly palette: SemanticThemePalette
  readonly workspaceCwd: string
  readonly maxHeight?: number
  readonly locale?: UiLocale
  readonly provider?: string
  readonly model?: string
  readonly accountSignedIn?: boolean
  readonly signInRequired?: boolean
  readonly shellExecutions?: readonly ShellExecutionItem[]
  readonly scrolledUp?: boolean
  readonly keyboardScrollEnabled?: boolean
  readonly promptPopupOpen?: boolean
  readonly promptHasDraft?: boolean
  readonly hasActiveInlineItem?: boolean
  readonly promptHistoryLength?: number
  readonly onRegisterScrollController?: (controller: TranscriptScrollController | undefined) => void
  readonly onToggleReasoning?: () => void
  readonly onToggleShellCollapse?: (id: string) => void
  readonly actionCards?: readonly ActionCardRow[]
  readonly scrollTargetTurn?: { readonly turn: number; readonly nonce: number } | null
  readonly onOpenImagePreview?: (items: readonly ImagePreviewEntry[], initialIndex?: number) => void
  readonly onTriggerActionCard?: (cardId: string, verb: string) => void
  readonly onOpenPathInApp?: (targetPath: string) => void
  readonly onCopyText?: (text: string) => void
}

export type StreamEntry =
  | {
    readonly entryKind: 'transcript'
    readonly key: string
    readonly item: TranscriptItem
  }
  | {
    readonly entryKind: 'explore-group'
    readonly key: string
    readonly groupId: string
    readonly cards: readonly NormalizedToolCard[]
  }
  | {
    readonly entryKind: 'shell'
    readonly key: string
    readonly execution: ShellExecutionItem
  }

interface LogoStyledRun {
  readonly text: string
  readonly fg: string
  readonly bg?: string
  readonly bold: boolean
}

function isEnglishLocale(locale: UiLocale | undefined): boolean {
  return locale === 'en-US'
}

type AssistantReasoningKeySubject = Pick<
  Extract<TranscriptItem, { readonly kind: 'assistant' }>,
  'id' | 'messageId' | 'turn'
>

/** Build stable `${messageId}:${blockId}` key for scoped per-block reasoning expansion state. */
export function buildReasoningBlockKey(item: AssistantReasoningKeySubject): string {
  const messageId =
    typeof item.messageId === 'string' && item.messageId.trim().length > 0
      ? item.messageId.trim()
      : `turn-${item.turn}`
  const blockId = item.id
  return `${messageId}:${blockId}`
}

/**
 * Return primary (`${messageId}:${id}`) and pre-settlement (`turn-${turn}:${id}`) reasoning
 * keys so per-block expand/collapse state survives streaming -> `assistant/message` settlement.
 */
function getReasoningCandidateKeys(item: AssistantReasoningKeySubject): readonly string[] {
  const primaryKey = buildReasoningBlockKey(item)
  const fallbackTurnKey = buildReasoningBlockKey({ id: item.id, turn: item.turn })
  return primaryKey === fallbackTurnKey ? [primaryKey] : [primaryKey, fallbackTurnKey]
}

function formatTimestamp(epochMs: number): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return '--:--:--'
  const date = new Date(epochMs)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

function countNonEmptyLines(text: string): number {
  const trimmed = text.trim()
  return trimmed.length === 0 ? 0 : trimmed.replace(/\r\n/g, '\n').split('\n').length
}

function itemTimestampOf(item: TranscriptItem): number | null {
  if (item.kind === 'user' || item.kind === 'system-notice' || item.kind === 'deliverables') {
    return Number.isFinite(item.timestamp) && item.timestamp > 0 ? item.timestamp : null
  }
  return null
}

function resolveTranscriptImageSource(img: TranscriptImageItem): Uint8Array | string | undefined {
  if (img.pngBytes instanceof Uint8Array && img.pngBytes.byteLength > 0) {
    return img.pngBytes
  }
  if (typeof img.hostPath === 'string' && img.hostPath.trim().length > 0) {
    return img.hostPath.trim()
  }
  return undefined
}

function toImagePreviewEntry(img: TranscriptImageItem): ImagePreviewEntry {
  return {
    id: img.id,
    title: img.name,
    mediaType: img.mediaType,
    ...(img.bytes !== undefined ? { bytes: img.bytes } : {}),
    ...(img.hostPath !== undefined ? { hostPath: img.hostPath } : {}),
    ...(img.pngBytes !== undefined ? { pngBytes: img.pngBytes } : {}),
    ...(img.width !== undefined ? { width: img.width } : {}),
    ...(img.height !== undefined ? { height: img.height } : {}),
  }
}

function deliverableToImagePreviewEntry(file: PresentedDeliverableItem, index: number): ImagePreviewEntry {
  return {
    id: `deliverable:${file.callId}:${index}:${file.path}`,
    title: file.displayPath,
    ...(file.hostPath !== undefined ? { hostPath: file.hostPath } : { hostPath: file.path }),
  }
}

function explicitItemTurn(item: TranscriptItem): number | null {
  if (item.kind === 'assistant' || item.kind === 'deliverables') {
    return item.turn > 0 ? item.turn : null
  }
  if (item.kind === 'tool') {
    return item.card.turn > 0 ? item.card.turn : null
  }
  return null
}

function computeTurnScrollOffset(
  items: readonly TranscriptItem[],
  targetTurn: number,
  scrollHeight: number,
  viewportHeight: number,
): number {
  if (items.length === 0 || targetTurn <= 1) return 0

  const itemTurns = new Array<number>(items.length).fill(1)
  let currentTurn = 0
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!
    const explicit = explicitItemTurn(item)
    if (explicit !== null) {
      currentTurn = Math.max(currentTurn, explicit)
      itemTurns[i] = explicit
    } else if (item.kind === 'user') {
      let lookaheadTurn: number | null = null
      for (let j = i + 1; j < items.length; j += 1) {
        const nextItem = items[j]!
        if (nextItem.kind === 'user') break
        const nextTurn = explicitItemTurn(nextItem)
        if (nextTurn !== null) {
          lookaheadTurn = nextTurn
          break
        }
      }
      currentTurn = lookaheadTurn !== null ? Math.max(currentTurn, lookaheadTurn) : currentTurn + 1
      itemTurns[i] = currentTurn
    } else {
      itemTurns[i] = Math.max(1, currentTurn)
    }
  }

  let maxTurn = 1
  for (const t of itemTurns) {
    if (t > maxTurn) maxTurn = t
  }
  if (targetTurn >= maxTurn) return scrollHeight

  const firstIdx = itemTurns.findIndex((t) => t >= targetTurn)
  if (firstIdx <= 0) return 0

  const maxScrollTop = Math.max(0, scrollHeight - viewportHeight)
  const ratio = Math.max(0, Math.min(1, firstIdx / Math.max(1, items.length - 1)))
  return Math.round(ratio * maxScrollTop)
}

function buildLogoStyledRuns(
  line: string,
  bgBase: string,
  fg: string,
  bold: boolean,
): readonly LogoStyledRun[] {
  const shadow = tintHexColor(bgBase, fg, 0.25)
  const runs: LogoStyledRun[] = []

  const appendCell = (glyph: string, cellFg: string, cellBg?: string): void => {
    const prev = runs[runs.length - 1]
    if (prev !== undefined && prev.fg === cellFg && prev.bg === cellBg && prev.bold === bold) {
      runs[runs.length - 1] = { ...prev, text: `${prev.text}${glyph}` }
      return
    }
    runs.push({
      text: glyph,
      fg: cellFg,
      ...(cellBg !== undefined ? { bg: cellBg } : {}),
      bold,
    })
  }

  for (const ch of Array.from(line)) {
    if (ch === '_') {
      appendCell(' ', fg, shadow)
    } else if (ch === '^') {
      appendCell('▀', fg, shadow)
    } else if (ch === '~') {
      appendCell('▀', shadow)
    } else if (ch === ',') {
      appendCell('▄', shadow)
    } else {
      appendCell(ch, fg)
    }
  }

  return runs
}

function isAssistantItemRenderEmpty(
  item: Extract<TranscriptItem, { readonly kind: 'assistant' }>,
  cardsByAssistantId?: ReadonlyMap<string, readonly ActionCardRow[]>,
): boolean {
  if (item.streaming) return false
  const hasActionCards = (cardsByAssistantId?.get(item.id)?.length ?? 0) > 0
  return (
    item.text.length === 0 &&
    item.reasoning.trim().length === 0 &&
    item.interrupted !== true &&
    item.feedbackRating === undefined &&
    (item.images?.length ?? 0) === 0 &&
    (item.files?.length ?? 0) === 0 &&
    !hasActionCards
  )
}

/**
 * Coalesce consecutive read-only exploration tool bursts (`>= minRunLength`, default `3`)
 * within the same assistant turn into a single `explore-group` summary row while keeping
 * 1-2 standalone inline rows, file-mutating tools, and shell/external tools explicit.
 */
export function coalesceReadOnlyStreamEntries(
  rawEntries: readonly StreamEntry[],
  minRunLength = DEFAULT_EXPLORE_COALESCE_THRESHOLD,
): readonly StreamEntry[] {
  const threshold = Math.max(2, Math.floor(minRunLength))
  if (rawEntries.length < threshold) return rawEntries

  const coalesced: StreamEntry[] = []
  let pendingRun: Array<Extract<StreamEntry, { readonly entryKind: 'transcript' }> & {
    readonly item: Extract<TranscriptItem, { readonly kind: 'tool' }>
  }> = []

  const flushRun = (): void => {
    if (pendingRun.length === 0) return
    if (pendingRun.length < threshold) {
      for (const single of pendingRun) {
        coalesced.push(single)
      }
    } else {
      const first = pendingRun[0]!.item
      const groupId = `${first.card.turn}:${first.callId}`
      coalesced.push({
        entryKind: 'explore-group',
        key: `eg:${groupId}`,
        groupId,
        cards: pendingRun.map((entry) => entry.item.card),
      })
    }
    pendingRun = []
  }

  for (const entry of rawEntries) {
    if (
      entry.entryKind === 'transcript' &&
      entry.item.kind === 'tool' &&
      isReadOnlyExplorationTool(entry.item.card)
    ) {
      const toolEntry = entry as Extract<StreamEntry, { readonly entryKind: 'transcript' }> & {
        readonly item: Extract<TranscriptItem, { readonly kind: 'tool' }>
      }
      const prev = pendingRun[pendingRun.length - 1]
      if (prev !== undefined && prev.item.card.turn !== toolEntry.item.card.turn) {
        flushRun()
      }
      pendingRun.push(toolEntry)
    } else {
      flushRun()
      coalesced.push(entry)
    }
  }

  flushRun()
  return coalesced
}

function buildOrderedStreamEntries(
  items: readonly TranscriptItem[],
  shellExecutions: readonly ShellExecutionItem[] | undefined,
  cardsByAssistantId?: ReadonlyMap<string, readonly ActionCardRow[]>,
): readonly StreamEntry[] {
  const visibleItems = items.filter(
    (item) => item.kind !== 'assistant' || !isAssistantItemRenderEmpty(item, cardsByAssistantId),
  )
  const shells = shellExecutions ?? []
  if (shells.length === 0) {
    return coalesceReadOnlyStreamEntries(
      visibleItems.map((item) => ({ entryKind: 'transcript', key: `t:${item.id}`, item })),
    )
  }
  if (visibleItems.length === 0) {
    return shells.map((execution) => ({ entryKind: 'shell', key: `s:${execution.id}`, execution }))
  }

  const anchoredItems: Array<{ readonly item: TranscriptItem; readonly anchorTime: number }> = []
  let lastTimestamp = 0
  for (const item of visibleItems) {
    const ts = itemTimestampOf(item)
    if (ts !== null && ts > lastTimestamp) lastTimestamp = ts
    anchoredItems.push({ item, anchorTime: lastTimestamp })
  }

  const merged: StreamEntry[] = []
  let shellIdx = 0

  for (const entry of anchoredItems) {
    while (shellIdx < shells.length) {
      const candidate = shells[shellIdx]!
      if (
        entry.anchorTime > 0 &&
        Number.isFinite(candidate.startedAt) &&
        candidate.startedAt > 0 &&
        candidate.startedAt < entry.anchorTime
      ) {
        merged.push({ entryKind: 'shell', key: `s:${candidate.id}`, execution: candidate })
        shellIdx += 1
      } else {
        break
      }
    }
    merged.push({ entryKind: 'transcript', key: `t:${entry.item.id}`, item: entry.item })
  }

  while (shellIdx < shells.length) {
    const remaining = shells[shellIdx]!
    merged.push({ entryKind: 'shell', key: `s:${remaining.id}`, execution: remaining })
    shellIdx += 1
  }

  return coalesceReadOnlyStreamEntries(merged)
}

/** Centered 4-row half-block OpenCode pixel wordmark with 25%-tinted inner shadow cells for the `Home` view. */
export function HomeLogoWordmark(props: {
  readonly palette: SemanticThemePalette
  readonly compact?: boolean
}): JSX.Element {
  return (
    <box flexDirection="column" alignItems="center" flexShrink={0}>
      <Show
        when={!props.compact}
        fallback={
          <box flexDirection="row" gap={1}>
            <text
              fg={props.palette.fgBase}
              attributes={TextAttributes.BOLD}
              selectable={false}
              wrapMode="none"
            >
              dsh
            </text>
            <text fg={props.palette.fgMuted} selectable={false} wrapMode="none">
              deepseek harness
            </text>
          </box>
        }
      >
        <For each={DSH_LOGO_LEFT_LINES}>
          {(leftLine, index) => {
            const leftRuns = () =>
              buildLogoStyledRuns(leftLine, props.palette.bgBase, props.palette.fgMuted, false)
            const rightRuns = () =>
              buildLogoStyledRuns(
                DSH_LOGO_RIGHT_LINES[index()] ?? '',
                props.palette.bgBase,
                props.palette.fgBase,
                true,
              )
            return (
              <box flexDirection="row" gap={1} height={1}>
                <box flexDirection="row">
                  <For each={leftRuns()}>
                    {(run) => (
                      <text
                        fg={run.fg}
                        bg={run.bg}
                        attributes={run.bold ? TextAttributes.BOLD : undefined}
                        selectable={false}
                        wrapMode="none"
                      >
                        {run.text}
                      </text>
                    )}
                  </For>
                </box>
                <box flexDirection="row">
                  <For each={rightRuns()}>
                    {(run) => (
                      <text
                        fg={run.fg}
                        bg={run.bg}
                        attributes={run.bold ? TextAttributes.BOLD : undefined}
                        selectable={false}
                        wrapMode="none"
                      >
                        {run.text}
                      </text>
                    )}
                  </For>
                </box>
              </box>
            )
          }}
        </For>
      </Show>
    </box>
  )
}

function EmptyTranscriptView(props: {
  readonly palette: SemanticThemePalette
  readonly workspaceCwd: string
  readonly locale?: UiLocale
  readonly provider?: string
  readonly model?: string
  readonly accountSignedIn?: boolean
  readonly signInRequired?: boolean
}): JSX.Element {
  const en = () => isEnglishLocale(props.locale)
  const workspaceDisplay = createMemo(() => middleEllipsizePath(props.workspaceCwd || '.', 52))
  const modelBadge = createMemo(() =>
    formatModelBadgePreservingName(props.provider, props.model, 48),
  )
  const showLoginHint = () => Boolean(props.signInRequired) || props.accountSignedIn === false

  const modelSummary = () => {
    const badge = modelBadge()
    if (badge.length > 0) return badge
    return en() ? 'No model selected · /model' : '未选择模型 · /model'
  }

  const loginHintSuffix = () => {
    if (!showLoginHint()) return ''
    return en() ? ' · /login to sign in' : ' · /login 登录账号'
  }

  const promptHintLine = () =>
    en()
      ? 'Type a prompt · / commands · @ files or images · ! shell · Ctrl+P palette'
      : '输入问题开始对话 · / 命令 · @ 文件或图片 · ! 终端命令 · Ctrl+P 面板'

  return (
    <box
      flexDirection="column"
      backgroundColor={props.palette.bgBase}
      paddingLeft={1}
      paddingRight={1}
      paddingTop={1}
      gap={1}
    >
      <text fg={props.palette.fgBase} wrapMode="none" truncate={true}>
        <span style={{ fg: props.palette.fgAccent, attributes: TextAttributes.BOLD }}>dsh tui</span>
        <span style={{ fg: props.palette.fgSubtle }}>{' · '}</span>
        <span style={{ fg: props.palette.fgMuted }}>{workspaceDisplay()}</span>
      </text>

      <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
        <span style={{ fg: props.palette.fgBase }}>{modelSummary()}</span>
        <Show when={showLoginHint()}>
          <span style={{ fg: props.palette.fgWarning }}>{loginHintSuffix()}</span>
        </Show>
      </text>

      <text fg={props.palette.fgSubtle} wrapMode="none" truncate={true}>
        {promptHintLine()}
      </text>
    </box>
  )
}

function InlineTranscriptImageTile(props: {
  readonly image: TranscriptImageItem
  readonly palette: SemanticThemePalette
  readonly locale?: UiLocale
  readonly onActivate?: () => void
}): JSX.Element {
  const [failed, setFailed] = createSignal(false)
  const source = createMemo(() => resolveTranscriptImageSource(props.image))
  const en = () => isEnglishLocale(props.locale)

  createEffect(() => {
    void source()
    setFailed(false)
  })

  return (
    <Show
      when={props.image.offloaded !== true}
      fallback={
        <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
          {en() ? `[Image offloaded] ${props.image.name}` : `[图像已卸载] ${props.image.name}`}
        </text>
      }
    >
      <Show
        when={source() !== undefined && !failed()}
        fallback={
          <box flexDirection="row" onMouseUp={() => props.onActivate?.()}>
            <text fg={props.palette.fgAccent} wrapMode="none" truncate={true}>
              {en() ? `[Image] ${props.image.name}` : `[图像] ${props.image.name}`}
            </text>
          </box>
        }
      >
        <box flexDirection="column" onMouseUp={() => props.onActivate?.()}>
          <text fg={props.palette.fgAccent} wrapMode="none" truncate={true}>
            {en()
              ? `[Image] ${props.image.name} · Click or Ctrl+X i to preview`
              : `[图像] ${props.image.name} · 点击或 Ctrl+X i 预览`}
          </text>
          <image
            source={source()}
            fit="fit"
            protocol="auto"
            width={26}
            height={6}
            onError={() => setFailed(true)}
          />
        </box>
      </Show>
    </Show>
  )
}

function MessageAttachmentsGroup(props: {
  readonly images?: readonly TranscriptImageItem[]
  readonly files?: readonly TranscriptFileItem[]
  readonly palette: SemanticThemePalette
  readonly locale?: UiLocale
  readonly onOpenImagePreview?: (items: readonly ImagePreviewEntry[], initialIndex?: number) => void
  readonly onOpenPathInApp?: (targetPath: string) => void
}): JSX.Element {
  const en = () => isEnglishLocale(props.locale)
  const images = () => props.images ?? []
  const files = () => props.files ?? []

  const previewableEntries = createMemo<readonly ImagePreviewEntry[]>(() =>
    images()
      .filter((img) => img.offloaded !== true)
      .map((img) => toImagePreviewEntry(img)),
  )

  const handleOpenImage = (targetImg: TranscriptImageItem): void => {
    if (targetImg.offloaded === true) return
    const entries = previewableEntries()
    if (entries.length === 0) return
    const idx = entries.findIndex((entry) => entry.id === targetImg.id)
    props.onOpenImagePreview?.(entries, idx >= 0 ? idx : 0)
  }

  return (
    <Show when={images().length > 0 || files().length > 0}>
      <box flexDirection="column">
        <Show when={images().length > 0}>
          <box flexDirection="column">
            <For each={images()}>
              {(img) => (
                <InlineTranscriptImageTile
                  image={img}
                  palette={props.palette}
                  locale={props.locale}
                  onActivate={() => handleOpenImage(img)}
                />
              )}
            </For>
          </box>
        </Show>

        <Show when={files().length > 0}>
          <box flexDirection="column">
            <For each={files()}>
              {(file) => (
                <box
                  flexDirection="row"
                  onMouseUp={() => {
                    if (file.hostPath && file.hostPath.trim().length > 0) {
                      props.onOpenPathInApp?.(file.hostPath)
                    }
                  }}
                >
                  <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
                    {en() ? `[File] ${file.name}` : `[文件] ${file.name}`}
                  </text>
                </box>
              )}
            </For>
          </box>
        </Show>
      </box>
    </Show>
  )
}

function UserMessageBlock(props: {
  readonly item: Extract<TranscriptItem, { readonly kind: 'user' }>
  readonly palette: SemanticThemePalette
  readonly locale?: UiLocale
  readonly onOpenImagePreview?: (items: readonly ImagePreviewEntry[], initialIndex?: number) => void
  readonly onOpenPathInApp?: (targetPath: string) => void
  readonly onCopyText?: (text: string) => void
}): JSX.Element {
  const en = () => isEnglishLocale(props.locale)
  const hasAttachments = () =>
    (props.item.images?.length ?? 0) > 0 || (props.item.files?.length ?? 0) > 0

  return (
    <box
      flexDirection="column"
      backgroundColor={props.palette.bgPanel}
      border={['left']}
      customBorderChars={SPLIT_BORDER_CHARS}
      borderColor={props.item.mode === 'steer' ? props.palette.fgWarning : props.palette.fgAccent}
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={2}
      paddingRight={2}
      onMouseUp={(evt: MouseEvent) => {
        if (evt.button === 2 && props.item.text.trim().length > 0) {
          props.onCopyText?.(props.item.text)
        }
      }}
    >
      <Show when={props.item.mode === 'steer'}>
        <text fg={props.palette.fgWarning} wrapMode="none">
          {en() ? 'steer' : '引导'}
        </text>
      </Show>

      <MessageAttachmentsGroup
        images={props.item.images}
        files={props.item.files}
        palette={props.palette}
        locale={props.locale}
        onOpenImagePreview={props.onOpenImagePreview}
        onOpenPathInApp={props.onOpenPathInApp}
      />

      <Show when={props.item.text.length > 0 || !hasAttachments()}>
        <text fg={props.palette.fgBase} wrapMode="word">
          {props.item.text}
        </text>
      </Show>
    </box>
  )
}

function ReasoningBlock(props: {
  readonly reasoning: string
  readonly expanded: boolean
  readonly palette: SemanticThemePalette
  readonly locale?: UiLocale
  readonly onToggleLocal: () => void
}): JSX.Element {
  const lineCount = () => countNonEmptyLines(props.reasoning)
  const en = () => isEnglishLocale(props.locale)

  const toggleLineLabel = () => {
    const prefix = props.expanded ? '-' : '+'
    return en()
      ? `${prefix} Thought · ${lineCount()} lines`
      : `${prefix} 思考过程 · ${lineCount()} 行`
  }

  return (
    <Show when={props.reasoning.trim().length > 0}>
      <box flexDirection="column" backgroundColor={props.palette.bgBase}>
        <box
          flexDirection="row"
          paddingLeft={3}
          paddingRight={1}
          onMouseUp={() => props.onToggleLocal()}
        >
          <text
            fg={props.palette.fgMuted}
            attributes={TextAttributes.ITALIC}
            wrapMode="none"
            truncate={true}
          >
            {toggleLineLabel()}
          </text>
        </box>

        <Show when={props.expanded}>
          <box
            flexDirection="column"
            backgroundColor={props.palette.bgBase}
            marginLeft={3}
            paddingLeft={2}
            paddingRight={1}
            border={['left']}
            customBorderChars={LEFT_ACCENT_BORDER_CHARS}
            borderColor={props.palette.borderBase}
          >
            <text fg={props.palette.fgMuted} wrapMode="word">
              {props.reasoning.trim()}
            </text>
          </box>
        </Show>
      </box>
    </Show>
  )
}

function AssistantMessageBlock(props: {
  readonly item: Extract<TranscriptItem, { readonly kind: 'assistant' }>
  readonly reasoningExpanded: boolean
  readonly palette: SemanticThemePalette
  readonly locale?: UiLocale
  readonly onToggleReasoningBlock: () => void
  readonly onOpenImagePreview?: (items: readonly ImagePreviewEntry[], initialIndex?: number) => void
  readonly onOpenPathInApp?: (targetPath: string) => void
  readonly onCopyText?: (text: string) => void
}): JSX.Element {
  const en = () => isEnglishLocale(props.locale)
  const hasReasoning = () => props.item.reasoning.trim().length > 0
  const hasAttachments = () =>
    (props.item.images?.length ?? 0) > 0 || (props.item.files?.length ?? 0) > 0

  return (
    <box
      flexDirection="column"
      backgroundColor={props.palette.bgBase}
      gap={1}
      onMouseUp={(evt: MouseEvent) => {
        if (evt.button === 2 && props.item.text.trim().length > 0) {
          props.onCopyText?.(props.item.text)
        }
      }}
    >
      <ReasoningBlock
        reasoning={props.item.reasoning}
        expanded={props.reasoningExpanded}
        palette={props.palette}
        locale={props.locale}
        onToggleLocal={props.onToggleReasoningBlock}
      />

      <Show when={hasAttachments()}>
        <box flexDirection="column" paddingLeft={3} paddingRight={1}>
          <MessageAttachmentsGroup
            images={props.item.images}
            files={props.item.files}
            palette={props.palette}
            locale={props.locale}
            onOpenImagePreview={props.onOpenImagePreview}
            onOpenPathInApp={props.onOpenPathInApp}
          />
        </box>
      </Show>

      <Show
        when={props.item.text.length > 0}
        fallback={
          <Show when={props.item.streaming && !hasReasoning() && !hasAttachments()}>
            <box paddingLeft={3} paddingRight={1}>
              <text fg={props.palette.fgSubtle}>
                {en() ? 'Generating response...' : '正在生成回复...'}
              </text>
            </box>
          </Show>
        }
      >
        <box flexDirection="column" paddingLeft={3} paddingRight={1}>
          <MarkdownContent content={props.item.text} palette={props.palette} />
        </box>
      </Show>

      <Show when={props.item.interrupted === true}>
        <box paddingLeft={3} paddingRight={1}>
          <text fg={props.palette.fgWarning}>
            {en() ? 'Interrupted' : '已中断'}
          </text>
        </box>
      </Show>

      <Show when={props.item.feedbackRating === 'up' || props.item.feedbackRating === 'down'}>
        <box paddingLeft={3} paddingRight={1}>
          <text
            fg={
              props.item.feedbackRating === 'up'
                ? props.palette.fgSuccess
                : props.palette.fgMuted
            }
            wrapMode="none"
          >
            {props.item.feedbackRating === 'up'
              ? en()
                ? '[▲ Helpful]'
                : '[▲ 已赞]'
              : en()
                ? '[▼ Unhelpful]'
                : '[▼ 已踩]'}
          </text>
        </box>
      </Show>
    </box>
  )
}

function DeliverableFileRow(props: {
  readonly file: PresentedDeliverableItem
  readonly palette: SemanticThemePalette
  readonly locale?: UiLocale
  readonly onActivatePrimary: () => void
  readonly onOpenPathInApp?: (targetPath: string) => void
  readonly onCopyText?: (text: string) => void
}): JSX.Element {
  const [imgFailed, setImgFailed] = createSignal(false)
  const en = () => isEnglishLocale(props.locale)
  const imageSource = () =>
    props.file.isImage && typeof props.file.hostPath === 'string' && props.file.hostPath.trim().length > 0
      ? props.file.hostPath.trim()
      : undefined
  const targetPath = () => props.file.hostPath ?? props.file.path

  createEffect(() => {
    void imageSource()
    setImgFailed(false)
  })

  return (
    <box flexDirection="column">
      <box flexDirection="row" justifyContent="space-between" gap={1}>
        <box flexDirection="row" flexGrow={1} onMouseUp={() => props.onActivatePrimary()}>
          <text fg={props.palette.fgBase} wrapMode="word" flexGrow={1}>
            <span style={{ fg: props.palette.fgBase, attributes: TextAttributes.BOLD }}>
              {props.file.displayPath}
            </span>
            <Show
              when={
                props.file.description !== undefined && props.file.description.trim().length > 0
              }
            >
              <span style={{ fg: props.palette.fgMuted }}>
                {` · ${props.file.description?.trim() ?? ''}`}
              </span>
            </Show>
          </text>
        </box>

        <box flexDirection="row" gap={1} flexShrink={0}>
          <Show when={props.onCopyText !== undefined}>
            <text
              fg={props.palette.fgMuted}
              wrapMode="none"
              onMouseUp={(evt: MouseEvent) => {
                evt.stopPropagation()
                props.onCopyText?.(targetPath())
              }}
            >
              {en() ? '[Copy]' : '[复制]'}
            </text>
          </Show>
          <Show when={props.onOpenPathInApp !== undefined}>
            <text
              fg={props.palette.fgAccent}
              wrapMode="none"
              onMouseUp={(evt: MouseEvent) => {
                evt.stopPropagation()
                props.onOpenPathInApp?.(targetPath())
              }}
            >
              {en() ? '[Open]' : '[打开]'}
            </text>
          </Show>
        </box>
      </box>

      <Show when={imageSource() !== undefined}>
        <Show
          when={!imgFailed()}
          fallback={
            <box flexDirection="row" onMouseUp={() => props.onActivatePrimary()}>
              <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
                {en() ? `[Image] ${props.file.displayPath}` : `[图像] ${props.file.displayPath}`}
              </text>
            </box>
          }
        >
          <box flexDirection="column" onMouseUp={() => props.onActivatePrimary()}>
            <image
              source={imageSource()}
              fit="fit"
              protocol="auto"
              width={24}
              height={5}
              onError={() => setImgFailed(true)}
            />
          </box>
        </Show>
      </Show>
    </box>
  )
}

function DeliverablesBlock(props: {
  readonly item: Extract<TranscriptItem, { readonly kind: 'deliverables' }>
  readonly palette: SemanticThemePalette
  readonly locale?: UiLocale
  readonly onOpenImagePreview?: (items: readonly ImagePreviewEntry[], initialIndex?: number) => void
  readonly onOpenPathInApp?: (targetPath: string) => void
  readonly onCopyText?: (text: string) => void
}): JSX.Element {
  const en = () => isEnglishLocale(props.locale)

  const imageDeliverables = createMemo(() =>
    props.item.files
      .map((file, index) => ({ file, entry: deliverableToImagePreviewEntry(file, index) }))
      .filter(({ file }) => file.isImage && Boolean(file.hostPath && file.hostPath.trim().length > 0)),
  )

  const activateDeliverable = (file: PresentedDeliverableItem): void => {
    if (file.isImage && file.hostPath && file.hostPath.trim().length > 0 && props.onOpenImagePreview) {
      const list = imageDeliverables()
      const idx = list.findIndex((item) => item.file === file)
      props.onOpenImagePreview(
        list.map((item) => item.entry),
        idx >= 0 ? idx : 0,
      )
      return
    }
    props.onOpenPathInApp?.(file.hostPath ?? file.path)
  }

  return (
    <Show when={props.item.files.length > 0}>
      <box
        flexDirection="column"
        backgroundColor={props.palette.bgPanel}
        border={['left']}
        customBorderChars={LEFT_ACCENT_BORDER_CHARS}
        borderColor={props.palette.fgSuccess}
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
        paddingBottom={1}
        gap={1}
      >
        <text fg={props.palette.fgSuccess} attributes={TextAttributes.BOLD} wrapMode="none" truncate={true}>
          {en()
            ? `Deliverables · ${props.item.files.length}`
            : `已交付文件 · ${props.item.files.length}`}
        </text>
        <For each={props.item.files}>
          {(file) => (
            <DeliverableFileRow
              file={file}
              palette={props.palette}
              locale={props.locale}
              onActivatePrimary={() => activateDeliverable(file)}
              onOpenPathInApp={props.onOpenPathInApp}
              onCopyText={props.onCopyText}
            />
          )}
        </For>
      </box>
    </Show>
  )
}

const SETTLED_ACTION_CARD_STATES = new Set([
  'accepted',
  'approved',
  'dismissed',
  'completed',
  'settled',
])

function isActionCardSettled(card: ActionCardRow): boolean {
  const rawStatus = (card as ActionCardRow & { readonly status?: string }).status
  if (typeof rawStatus === 'string' && SETTLED_ACTION_CARD_STATES.has(rawStatus.trim().toLowerCase())) {
    return true
  }
  if (typeof card.phase === 'string' && SETTLED_ACTION_CARD_STATES.has(card.phase.trim().toLowerCase())) {
    return true
  }
  return false
}

function ActionCardBlock(props: {
  readonly card: ActionCardRow
  readonly palette: SemanticThemePalette
  readonly onTriggerActionCard?: (cardId: string, verb: string) => void
}): JSX.Element {
  return (
    <box
      flexDirection="column"
      backgroundColor={props.palette.bgPanel}
      border={['left']}
      customBorderChars={LEFT_ACCENT_BORDER_CHARS}
      borderColor={props.palette.fgAccent}
      paddingLeft={2}
      paddingRight={2}
      paddingTop={1}
      paddingBottom={1}
    >
      <box flexDirection="row" justifyContent="space-between" gap={1}>
        <text fg={props.palette.fgBase} attributes={TextAttributes.BOLD} wrapMode="word" flexGrow={1}>
          {props.card.title}
        </text>
        <Show when={props.card.phase !== undefined && props.card.phase.trim().length > 0}>
          <text fg={props.palette.fgMuted} wrapMode="none" flexShrink={0}>
            {props.card.phase ?? ''}
          </text>
        </Show>
      </box>

      <Show when={props.card.brief.trim().length > 0}>
        <text fg={props.palette.fgMuted} wrapMode="word">
          {props.card.brief}
        </text>
      </Show>

      <Show when={props.card.verbs.length > 0 && !isActionCardSettled(props.card)}>
        <box flexDirection="row" gap={1} paddingTop={1}>
          <For each={props.card.verbs}>
            {(verb) => (
              <box
                backgroundColor={props.palette.bgSelected}
                paddingLeft={1}
                paddingRight={1}
                onMouseUp={() => props.onTriggerActionCard?.(props.card.cardId, verb)}
              >
                <text fg={props.palette.fgAccent} attributes={TextAttributes.BOLD} wrapMode="none">
                  {`[${verb}]`}
                </text>
              </box>
            )}
          </For>
        </box>
      </Show>
    </box>
  )
}

function SystemNoticeBlock(props: {
  readonly item: Extract<TranscriptItem, { readonly kind: 'system-notice' }>
  readonly palette: SemanticThemePalette
}): JSX.Element {
  const levelColor = () =>
    props.item.level === 'error'
      ? props.palette.fgDanger
      : props.item.level === 'warning'
        ? props.palette.fgWarning
        : props.palette.fgAccent

  return (
    <box
      flexDirection="row"
      justifyContent="space-between"
      backgroundColor={props.palette.bgPanel}
      border={['left']}
      customBorderChars={LEFT_ACCENT_BORDER_CHARS}
      borderColor={levelColor()}
      paddingLeft={2}
      paddingRight={2}
    >
      <text fg={props.palette.fgBase} wrapMode="word" flexGrow={1}>
        {props.item.text}
      </text>
      <text fg={props.palette.fgSubtle} flexShrink={0}>
        {formatTimestamp(props.item.timestamp)}
      </text>
    </box>
  )
}

interface ScopedTranscriptState {
  readonly isReasoningExpanded: (candidateKeys: readonly string[]) => boolean
  readonly toggleReasoningBlock: (candidateKeys: readonly string[]) => void
  readonly isExploreGroupExpanded: (groupId: string) => boolean
  readonly toggleExploreGroup: (groupId: string) => void
}

function isCtrlScrollKey(evt: KeyEvent, letter: 'u' | 'b' | 'f', rawByte: string): boolean {
  if (evt.sequence === rawByte && !evt.meta && !evt.option) return true
  return Boolean(
    evt.ctrl && !evt.meta && !evt.option && !evt.shift && evt.name?.toLowerCase() === letter,
  )
}

function openTranscriptImagesInModal(
  imgs: readonly TranscriptImageItem[],
  idx: number,
  onOpenImagePreview?: (items: readonly ImagePreviewEntry[], initialIndex?: number) => void,
): void {
  if (!onOpenImagePreview) return
  const activeImgs = imgs.filter((img) => img.offloaded !== true)
  if (activeImgs.length === 0) return
  const clicked = imgs[idx]
  const resolvedIdx =
    clicked && clicked.offloaded !== true
      ? Math.max(0, activeImgs.indexOf(clicked))
      : Math.max(0, Math.min(idx, activeImgs.length - 1))
  onOpenImagePreview(
    activeImgs.map((img) => toImagePreviewEntry(img)),
    resolvedIdx,
  )
}

function StreamEntryRow(rowProps: {
  readonly entryKey: string
  readonly entriesByKey: Accessor<ReadonlyMap<string, StreamEntry>>
  readonly paneProps: TranscriptPaneProps
  readonly cardsByAssistantId: Accessor<ReadonlyMap<string, readonly ActionCardRow[]>>
  readonly scopedState: ScopedTranscriptState
}): JSX.Element {
  const entry = createMemo(() => rowProps.entriesByKey().get(rowProps.entryKey))
  const entryKind = createMemo(() => entry()?.entryKind)
  const transcriptItem = createMemo(() => {
    const cur = entry()
    return cur?.entryKind === 'transcript' ? cur.item : undefined
  })
  const transcriptKind = createMemo(() => transcriptItem()?.kind)

  return (
    <Switch fallback={<box />}>
      <Match when={entryKind() === 'shell'}>
        <ShellExecutionCard
          item={(entry() as Extract<StreamEntry, { readonly entryKind: 'shell' }>).execution}
          palette={rowProps.paneProps.palette}
          locale={rowProps.paneProps.locale}
          onToggleCollapse={rowProps.paneProps.onToggleShellCollapse}
        />
      </Match>

      <Match when={entryKind() === 'explore-group'}>
        <ExploreGroupRow
          cards={(entry() as Extract<StreamEntry, { readonly entryKind: 'explore-group' }>).cards}
          palette={rowProps.paneProps.palette}
          workspaceCwd={rowProps.paneProps.workspaceCwd}
          locale={rowProps.paneProps.locale}
          expanded={rowProps.scopedState.isExploreGroupExpanded(
            (entry() as Extract<StreamEntry, { readonly entryKind: 'explore-group' }>).groupId,
          )}
          onToggle={() => {
            const cur = entry()
            if (cur?.entryKind === 'explore-group') {
              rowProps.scopedState.toggleExploreGroup(cur.groupId)
            }
          }}
          onOpenImagePreview={(imgs, idx) =>
            openTranscriptImagesInModal(imgs, idx, rowProps.paneProps.onOpenImagePreview)
          }
        />
      </Match>

      <Match when={entryKind() === 'transcript'}>
        <Switch fallback={<box />}>
          <Match when={transcriptKind() === 'user'}>
            <UserMessageBlock
              item={transcriptItem() as Extract<TranscriptItem, { readonly kind: 'user' }>}
              palette={rowProps.paneProps.palette}
              locale={rowProps.paneProps.locale}
              onOpenImagePreview={rowProps.paneProps.onOpenImagePreview}
              onOpenPathInApp={rowProps.paneProps.onOpenPathInApp}
              onCopyText={rowProps.paneProps.onCopyText}
            />
          </Match>

          <Match when={transcriptKind() === 'assistant'}>
            {(() => {
              const assistantItem = () =>
                transcriptItem() as Extract<TranscriptItem, { readonly kind: 'assistant' }>
              const reasoningKeys = createMemo(() => getReasoningCandidateKeys(assistantItem()))
              const turnActionCards = createMemo(
                () => rowProps.cardsByAssistantId().get(assistantItem().id) ?? [],
              )
              return (
                <Show
                  when={turnActionCards().length > 0}
                  fallback={
                    <AssistantMessageBlock
                      item={assistantItem()}
                      reasoningExpanded={rowProps.scopedState.isReasoningExpanded(reasoningKeys())}
                      palette={rowProps.paneProps.palette}
                      locale={rowProps.paneProps.locale}
                      onToggleReasoningBlock={() =>
                        rowProps.scopedState.toggleReasoningBlock(reasoningKeys())
                      }
                      onOpenImagePreview={rowProps.paneProps.onOpenImagePreview}
                      onOpenPathInApp={rowProps.paneProps.onOpenPathInApp}
                      onCopyText={rowProps.paneProps.onCopyText}
                    />
                  }
                >
                  <box flexDirection="column" gap={1}>
                    <AssistantMessageBlock
                      item={assistantItem()}
                      reasoningExpanded={rowProps.scopedState.isReasoningExpanded(reasoningKeys())}
                      palette={rowProps.paneProps.palette}
                      locale={rowProps.paneProps.locale}
                      onToggleReasoningBlock={() =>
                        rowProps.scopedState.toggleReasoningBlock(reasoningKeys())
                      }
                      onOpenImagePreview={rowProps.paneProps.onOpenImagePreview}
                      onOpenPathInApp={rowProps.paneProps.onOpenPathInApp}
                      onCopyText={rowProps.paneProps.onCopyText}
                    />
                    <For each={turnActionCards()}>
                      {(card) => (
                        <ActionCardBlock
                          card={card}
                          palette={rowProps.paneProps.palette}
                          onTriggerActionCard={rowProps.paneProps.onTriggerActionCard}
                        />
                      )}
                    </For>
                  </box>
                </Show>
              )
            })()}
          </Match>

          <Match when={transcriptKind() === 'tool'}>
            <ToolCardView
              card={(transcriptItem() as Extract<TranscriptItem, { readonly kind: 'tool' }>).card}
              palette={rowProps.paneProps.palette}
              workspaceCwd={rowProps.paneProps.workspaceCwd}
              locale={rowProps.paneProps.locale}
              onOpenImagePreview={(imgs, idx) =>
                openTranscriptImagesInModal(imgs, idx, rowProps.paneProps.onOpenImagePreview)
              }
            />
          </Match>

          <Match when={transcriptKind() === 'deliverables'}>
            <DeliverablesBlock
              item={
                transcriptItem() as Extract<TranscriptItem, { readonly kind: 'deliverables' }>
              }
              palette={rowProps.paneProps.palette}
              locale={rowProps.paneProps.locale}
              onOpenImagePreview={rowProps.paneProps.onOpenImagePreview}
              onOpenPathInApp={rowProps.paneProps.onOpenPathInApp}
              onCopyText={rowProps.paneProps.onCopyText}
            />
          </Match>

          <Match when={transcriptKind() === 'system-notice'}>
            <SystemNoticeBlock
              item={
                transcriptItem() as Extract<TranscriptItem, { readonly kind: 'system-notice' }>
              }
              palette={rowProps.paneProps.palette}
            />
          </Match>
        </Switch>
      </Match>
    </Switch>
  )
}

/** Borderless conversation transcript stream with hidden scrollbar track and viewport-locked reading continuity. */
export function TranscriptPane(props: TranscriptPaneProps): JSX.Element {
  const [internalScrolledUp, setInternalScrolledUp] = createSignal(false)
  const [expandedReasoningIds, setExpandedReasoningIds] = createSignal<Record<string, boolean>>({})
  const [expandedExploreGroupIds, setExpandedExploreGroupIds] = createSignal<Record<string, boolean>>({})
  let scrollRef: ScrollBoxRenderable | undefined
  let lastGlobalShowReasoning = props.showReasoning

  createEffect(() => {
    const nextGlobal = props.showReasoning
    if (nextGlobal !== lastGlobalShowReasoning) {
      lastGlobalShowReasoning = nextGlobal
      setExpandedReasoningIds({})
    }
  })

  const syncScrollState = (): void => {
    if (!scrollRef || scrollRef.isDestroyed) return
    const maxScrollTop = Math.max(0, scrollRef.scrollHeight - scrollRef.viewport.height)
    const awayFromBottom = maxScrollTop >= 1 && maxScrollTop - scrollRef.scrollTop >= 1
    setInternalScrolledUp(awayFromBottom)
    if (!awayFromBottom && props.scrolledUp !== true) {
      scrollRef.stickyScroll = true
    } else if (awayFromBottom) {
      scrollRef.stickyScroll = false
    }
  }

  const isScrolledUp = createMemo(() => props.scrolledUp === true || internalScrolledUp())

  const preserveScrollAnchor = (mutate: () => void): void => {
    if (!scrollRef || scrollRef.isDestroyed) {
      mutate()
      return
    }
    const wasAtBottom = !isScrolledUp()
    const prevMaxScrollTop = Math.max(0, scrollRef.scrollHeight - scrollRef.viewport.height)
    if (wasAtBottom && prevMaxScrollTop < 1) {
      if (props.scrolledUp !== true) {
        scrollRef.stickyScroll = true
      }
      setInternalScrolledUp(false)
      mutate()
      return
    }
    const anchorScrollTop = scrollRef.scrollTop
    scrollRef.stickyScroll = false
    mutate()
    scrollRef.afterLayout(() => {
      if (!scrollRef || scrollRef.isDestroyed) return
      const newMaxScrollTop = Math.max(0, scrollRef.scrollHeight - scrollRef.viewport.height)
      scrollRef.scrollTo(Math.max(0, Math.min(anchorScrollTop, newMaxScrollTop)))
      syncScrollState()
    })
  }

  const isReasoningExpanded = (candidateKeys: readonly string[]): boolean => {
    const map = expandedReasoningIds()
    for (const key of candidateKeys) {
      if (Object.prototype.hasOwnProperty.call(map, key)) {
        return Boolean(map[key])
      }
    }
    return props.showReasoning
  }

  const toggleReasoningBlock = (candidateKeys: readonly string[]): void => {
    if (candidateKeys.length === 0) return
    preserveScrollAnchor(() => {
      const next = !isReasoningExpanded(candidateKeys)
      setExpandedReasoningIds((prev) => {
        const updated: Record<string, boolean> = { ...prev }
        for (const key of candidateKeys) {
          updated[key] = next
        }
        return updated
      })
    })
  }

  const isExploreGroupExpanded = (groupId: string): boolean =>
    Boolean(expandedExploreGroupIds()[groupId])

  const toggleExploreGroup = (groupId: string): void => {
    preserveScrollAnchor(() => {
      setExpandedExploreGroupIds((prev) => ({
        ...prev,
        [groupId]: !prev[groupId],
      }))
    })
  }

  const scopedState: ScopedTranscriptState = {
    isReasoningExpanded,
    toggleReasoningBlock,
    isExploreGroupExpanded,
    toggleExploreGroup,
  }

  const detachScrollListeners = (target: ScrollBoxRenderable | undefined): void => {
    if (!target) return
    target.verticalScrollBar.off('change', syncScrollState)
    target.content.off('resize', syncScrollState)
    target.viewport.off('resize', syncScrollState)
  }

  const bindScrollBox = (instance: ScrollBoxRenderable): void => {
    if (scrollRef && scrollRef !== instance) detachScrollListeners(scrollRef)
    scrollRef = instance
    instance.verticalScrollBar.on('change', syncScrollState)
    instance.content.on('resize', syncScrollState)
    instance.viewport.on('resize', syncScrollState)
  }

  const scrollByLines = (deltaLines: number): boolean => {
    if (!scrollRef || scrollRef.isDestroyed || deltaLines === 0) return false
    const maxScrollTop = Math.max(0, scrollRef.scrollHeight - scrollRef.viewport.height)
    if (maxScrollTop < 1) return false
    if (deltaLines < 0) {
      if (scrollRef.scrollTop <= 0) return false
      scrollRef.stickyScroll = false
      scrollRef.scrollBy(deltaLines)
      syncScrollState()
      return true
    }
    if (!isScrolledUp() && maxScrollTop - scrollRef.scrollTop < 1) return false
    scrollRef.scrollBy(deltaLines)
    syncScrollState()
    return true
  }

  const tryHalfPageDownIfScrolledUp = (): boolean => {
    if (!scrollRef || scrollRef.isDestroyed) return false
    const maxScrollTop = Math.max(0, scrollRef.scrollHeight - scrollRef.viewport.height)
    const awayFromBottom = maxScrollTop >= 1 && maxScrollTop - scrollRef.scrollTop >= 1
    if (!awayFromBottom && !isScrolledUp()) return false
    if (maxScrollTop < 1) return false
    const halfPageStep = Math.max(1, Math.floor(scrollRef.viewport.height / 2))
    scrollRef.scrollBy(halfPageStep)
    syncScrollState()
    return true
  }

  const scrollController: TranscriptScrollController = {
    scrollByLines,
    tryHalfPageDownIfScrolledUp,
    isScrolledUp: () => isScrolledUp(),
    isScrollBox: (node) => Boolean(scrollRef && node === scrollRef),
    containsRenderable: (target) => {
      if (!scrollRef || !target) return false
      for (let cur: Renderable | null = target; cur; cur = cur.parent) {
        if (cur === scrollRef) return true
      }
      return false
    },
  }

  props.onRegisterScrollController?.(scrollController)

  onCleanup(() => {
    props.onRegisterScrollController?.(undefined)
    detachScrollListeners(scrollRef)
    scrollRef = undefined
  })

  createEffect(() => {
    const target = props.scrollTargetTurn
    if (!target) return
    const targetTurn = target.turn
    void target.nonce
    if (!scrollRef || scrollRef.isDestroyed) return

    const maxScrollTop = Math.max(0, scrollRef.scrollHeight - scrollRef.viewport.height)
    const offset = computeTurnScrollOffset(
      props.items,
      targetTurn,
      scrollRef.scrollHeight,
      scrollRef.viewport.height,
    )
    if (targetTurn > 1 && offset >= maxScrollTop) {
      scrollRef.stickyScroll = true
      scrollRef.scrollTo(scrollRef.scrollHeight)
      setInternalScrolledUp(false)
      return
    }
    scrollRef.stickyScroll = false
    scrollRef.scrollTo(offset)
    syncScrollState()
  })

  const jumpToBottom = (): void => {
    if (scrollRef && !scrollRef.isDestroyed) {
      scrollRef.stickyScroll = true
      scrollRef.scrollTo(scrollRef.scrollHeight)
    }
    setInternalScrolledUp(false)
  }

  useKeyboard((evt: KeyEvent) => {
    if ((evt as { readonly eventType?: string }).eventType === 'release') return
    if (props.keyboardScrollEnabled === false || props.leaderPending) return
    if (evt.defaultPrevented) return
    if (!scrollRef || scrollRef.isDestroyed) return

    const maxScrollTop = Math.max(0, scrollRef.scrollHeight - scrollRef.viewport.height)
    const fullPageStep = Math.max(1, scrollRef.viewport.height - 2)
    const halfPageStep = Math.max(1, Math.floor(scrollRef.viewport.height / 2))
    const popupOpen = props.promptPopupOpen === true
    const inlineOpen = props.hasActiveInlineItem === true
    const focusedEditor = scrollRef.ctx.currentFocusedEditor
    const hasDraftText =
      props.promptHasDraft === true ||
      Boolean(focusedEditor && focusedEditor.plainText.length > 0)

    // 1. PageUp / PageDown (without Ctrl; works with draft and approval/question L1 drawers)
    if (!evt.ctrl && evt.name === 'pageup') {
      if (popupOpen) return
      if (maxScrollTop >= 1) {
        scrollByLines(-fullPageStep)
      }
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    if (!evt.ctrl && evt.name === 'pagedown') {
      if (popupOpen) return
      if (maxScrollTop >= 1) {
        scrollByLines(fullPageStep)
      }
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    // 2. Shift+Up/Down and Alt+Up/Down (without Ctrl; works regardless of draft)
    if (
      (evt.name === 'up' || evt.name === 'down') &&
      !evt.ctrl &&
      (evt.shift || evt.option || evt.meta)
    ) {
      if (maxScrollTop >= 1) {
        scrollByLines(evt.name === 'up' ? -3 : 3)
      }
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    // 3. Ctrl+Home / Ctrl+End (works regardless of draft)
    if (evt.ctrl && !evt.meta && !evt.option && evt.name === 'home') {
      if (maxScrollTop >= 1) {
        scrollRef.stickyScroll = false
        scrollRef.scrollTo(0)
        syncScrollState()
      }
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    if (evt.ctrl && !evt.meta && !evt.option && evt.name === 'end') {
      jumpToBottom()
      evt.preventDefault()
      evt.stopPropagation()
      return
    }

    // 4. Empty-draft & no-L1-drawer shortcuts
    if (!hasDraftText && !inlineOpen) {
      if (isCtrlScrollKey(evt, 'u', '\x15')) {
        if (maxScrollTop >= 1) {
          scrollByLines(-halfPageStep)
        }
        evt.preventDefault()
        evt.stopPropagation()
        return
      }

      if (isCtrlScrollKey(evt, 'b', '\x02')) {
        if (maxScrollTop >= 1) {
          scrollByLines(-fullPageStep)
        }
        evt.preventDefault()
        evt.stopPropagation()
        return
      }

      if (isCtrlScrollKey(evt, 'f', '\x06')) {
        if (maxScrollTop >= 1) {
          scrollByLines(fullPageStep)
        }
        evt.preventDefault()
        evt.stopPropagation()
        return
      }

      const plainKey = !evt.ctrl && !evt.meta && !evt.option && !evt.shift
      if (plainKey && !popupOpen) {
        if (evt.name === 'home') {
          if (maxScrollTop >= 1) {
            scrollRef.stickyScroll = false
            scrollRef.scrollTo(0)
            syncScrollState()
            evt.preventDefault()
            evt.stopPropagation()
          }
          return
        }

        if (evt.name === 'end') {
          if (isScrolledUp() || maxScrollTop >= 1) {
            jumpToBottom()
            evt.preventDefault()
            evt.stopPropagation()
          }
          return
        }

        if ((evt.name === 'up' || evt.name === 'down') && (props.promptHistoryLength ?? 0) === 0) {
          if (maxScrollTop >= 1) {
            scrollByLines(evt.name === 'up' ? -3 : 3)
            evt.preventDefault()
            evt.stopPropagation()
          }
        }
      }
    }
  })

  const actionCardPlacement = createMemo(() => {
    const cards = props.actionCards ?? []
    const byAssistantId = new Map<string, ActionCardRow[]>()
    if (cards.length === 0) {
      return {
        byAssistantId: byAssistantId as ReadonlyMap<string, readonly ActionCardRow[]>,
        tailCards: [] as readonly ActionCardRow[],
      }
    }

    const lastAssistantIdByTurn = new Map<number, string>()
    for (const item of props.items) {
      if (item.kind === 'assistant' && item.turn > 0) {
        lastAssistantIdByTurn.set(item.turn, item.id)
      }
    }

    const tailCards: ActionCardRow[] = []
    for (const card of cards) {
      const targetAssistantId = card.turn > 0 ? lastAssistantIdByTurn.get(card.turn) : undefined
      if (targetAssistantId !== undefined) {
        const list = byAssistantId.get(targetAssistantId) ?? []
        list.push(card)
        byAssistantId.set(targetAssistantId, list)
      } else {
        tailCards.push(card)
      }
    }

    return {
      byAssistantId: byAssistantId as ReadonlyMap<string, readonly ActionCardRow[]>,
      tailCards: tailCards as readonly ActionCardRow[],
    }
  })

  const streamEntries = createMemo(() =>
    buildOrderedStreamEntries(props.items, props.shellExecutions, actionCardPlacement().byAssistantId),
  )

  const streamEntriesByKey = createMemo<ReadonlyMap<string, StreamEntry>>(() => {
    const map = new Map<string, StreamEntry>()
    for (const entry of streamEntries()) {
      map.set(entry.key, entry)
    }
    return map
  })

  const streamEntryKeys = createMemo<readonly string[]>((prev) => {
    const next = streamEntries().map((entry) => entry.key)
    if (prev && prev.length === next.length && prev.every((k, idx) => k === next[idx])) {
      return prev
    }
    return next
  })

  const isEmpty = () =>
    streamEntryKeys().length === 0 && (props.actionCards?.length ?? 0) === 0
  const en = () => isEnglishLocale(props.locale)

  const hasStreamingAssistant = createMemo(() =>
    props.items.some((item) => item.kind === 'assistant' && item.streaming),
  )

  const activeTurnLabel = () => {
    if (props.activeTurn > 0) {
      return en()
        ? `· Turn ${props.activeTurn} running · Esc to interrupt`
        : `· 正在执行第 ${props.activeTurn} 轮 · Esc 中断`
    }
    return en() ? '· Running · Esc to interrupt' : '· 正在执行 · Esc 中断'
  }

  return (
    <box
      position="relative"
      flexDirection="column"
      flexGrow={1}
      flexShrink={1}
      minHeight={0}
      maxHeight={props.maxHeight}
      backgroundColor={props.palette.bgBase}
    >
      <scrollbox
        ref={bindScrollBox}
        flexGrow={1}
        flexShrink={1}
        minHeight={0}
        scrollY={true}
        scrollX={false}
        scrollAcceleration={TRANSCRIPT_WHEEL_ACCELERATION}
        verticalScrollbarOptions={{ visible: false }}
        stickyScroll={!isScrolledUp()}
        stickyStart="bottom"
        backgroundColor={props.palette.bgBase}
        paddingTop={1}
        paddingBottom={1}
        onMouseScroll={() => syncScrollState()}
      >
        <box flexDirection="column" gap={1}>
          <Show
            when={!isEmpty()}
            fallback={
              <EmptyTranscriptView
                palette={props.palette}
                workspaceCwd={props.workspaceCwd}
                locale={props.locale}
                provider={props.provider}
                model={props.model}
                accountSignedIn={props.accountSignedIn}
                signInRequired={props.signInRequired}
              />
            }
          >
            <For each={streamEntryKeys()}>
              {(entryKey) => (
                <StreamEntryRow
                  entryKey={entryKey}
                  entriesByKey={streamEntriesByKey}
                  paneProps={props}
                  cardsByAssistantId={() => actionCardPlacement().byAssistantId}
                  scopedState={scopedState}
                />
              )}
            </For>
            <For each={actionCardPlacement().tailCards}>
              {(card) => (
                <ActionCardBlock
                  card={card}
                  palette={props.palette}
                  onTriggerActionCard={props.onTriggerActionCard}
                />
              )}
            </For>
          </Show>

          <Show when={props.agentStatus === 'running' && !hasStreamingAssistant()}>
            <text fg={props.palette.fgMuted} paddingLeft={3} wrapMode="none" truncate={true}>
              {activeTurnLabel()}
            </text>
          </Show>
        </box>
      </scrollbox>

      <Show when={props.leaderPending}>
        <box
          position="absolute"
          top={0}
          right={2}
          zIndex={60}
          height={1}
          backgroundColor={props.palette.fgAccent}
          paddingLeft={1}
          paddingRight={1}
        >
          <text fg={props.palette.fgOnAccent} wrapMode="none">Ctrl+X ...</text>
        </box>
      </Show>

      <Show when={isScrolledUp()}>
        <box
          position="absolute"
          bottom={0}
          right={2}
          zIndex={50}
          height={1}
          backgroundColor={props.palette.bgPanel}
          paddingLeft={1}
          paddingRight={1}
          onMouseUp={() => jumpToBottom()}
        >
          <text fg={props.palette.fgAccent} wrapMode="none">
            {en() ? '↓ Jump to bottom' : '↓ 回到底部'}
          </text>
        </box>
      </Show>
    </box>
  )
}
