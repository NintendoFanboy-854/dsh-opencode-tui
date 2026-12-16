/**
 * Layer 4 (`app`): OpenCode `Home` route (centered half-block wordmark with 25%-tinted inner
 * shadows, `2`-row breathing gap, `maxWidth={75}` relative `zIndex={1000}` prompt container,
 * quiet 1-line `HomeFooter` with `cwd` + `/login` + `v0.7.0`, zero right sidebar) vs spacious
 * `Session` route (padded main column + clean `bgPanel` right sidebar), fluid 1-step modal
 * redirection, layered `Esc` / `!shell` interruption, focus arbiter, and `Transient` toast overlay.
 */

import { ScrollBoxRenderable, TextAttributes, type CliRenderer, type KeyEvent, type MouseEvent, type Renderable } from '@opentui/core'
import { useKeyboard, useRenderer, type JSX } from '@opentui/solid'
import { For, Show, createEffect, createMemo, createSignal, onCleanup, type Accessor } from 'solid-js'
import { DEFAULT_SIDEBAR_MIN_COLUMNS } from './bridge/adaptive-schema.ts'
import { localizeStatusEnum } from './bridge/fleet-bridge.ts'
import { WhichKeyOverlay, formatCompactTokenCount } from './components/dialogs.tsx'
import { ModalOverlayHost } from './components/fleet-dialogs.tsx'
import { L1InlineActionDrawer, resolveEffectiveL1Queue } from './components/inline-sheets.tsx'
import { PromptBar, formatOrthogonalContextBudget } from './components/prompt-bar.tsx'
import { TransientToastOverlay } from './components/toast.tsx'
import { HomeLogoWordmark, TranscriptPane, type TranscriptScrollController } from './components/transcript.tsx'
import {
  DEFAULT_LEADER_TIMEOUT_MS,
  createLeaderChordTracker,
  dimThemePalette,
  fitSingleLineRow,
  getThemePalette,
  measureTerminalColumns,
  middleEllipsizePath,
  middleEllipsizeText,
} from './theme/opencode-theme.ts'
import type {
  ActiveDialogKind,
  CordisTuiBridge,
  DshTuiPluginConfig,
  KeybindActionId,
  TerminalAdaptationState,
  UiLocale,
} from './types.ts'

const APP_VERSION_LABEL = 'v0.7.0'

const MODAL_REDIRECT_ACTIONS = new Set<KeybindActionId>([
  'open_palette',
  'open_settings',
  'open_plugins',
  'open_sessions',
  'open_models',
  'open_themes',
  'open_account',
  'open_mcp',
  'open_skills',
  'open_tasks',
  'open_changes',
  'open_status',
  'open_images',
  'open_context',
  'open_help',
])

interface SharedResizeRecord {
  readonly subscribers: Set<(width: number, height: number) => void>
  readonly handler: (width: number, height: number) => void
}

const SHARED_RESIZE_MAP = new WeakMap<CliRenderer, SharedResizeRecord>()

function useSharedRendererDimensions(
  fallbackCols: number,
  fallbackRows: number,
): Accessor<{ readonly width: number; readonly height: number }> {
  const renderer = useRenderer()
  const [dims, setDims] = createSignal({
    width: renderer.width > 0 ? renderer.width : fallbackCols,
    height: renderer.height > 0 ? renderer.height : fallbackRows,
  })

  let record = SHARED_RESIZE_MAP.get(renderer)
  if (!record) {
    const subscribers = new Set<(width: number, height: number) => void>()
    const handler = (width: number, height: number): void => {
      for (const fn of subscribers) {
        fn(width, height)
      }
    }
    record = { subscribers, handler }
    SHARED_RESIZE_MAP.set(renderer, record)
    renderer.on('resize', handler)
  }

  const listener = (width: number, height: number): void => {
    setDims({
      width: width > 0 ? width : fallbackCols,
      height: height > 0 ? height : fallbackRows,
    })
  }
  record.subscribers.add(listener)

  onCleanup(() => {
    const active = SHARED_RESIZE_MAP.get(renderer)
    if (!active) return
    active.subscribers.delete(listener)
    if (active.subscribers.size === 0) {
      renderer.off('resize', active.handler)
      SHARED_RESIZE_MAP.delete(renderer)
    }
  })

  return dims
}

function normalizeModalKind(kind: ActiveDialogKind): ActiveDialogKind {
  if (kind === 'none' || kind === 'approval' || kind === 'question') {
    return 'none'
  }
  return kind
}

type DrawerMode = 'overview' | 'team' | 'env' | 'changes'

export function DshOpenCodeApp(props: {
  bridge: CordisTuiBridge
  initialAdaptation: TerminalAdaptationState
  config?: DshTuiPluginConfig
  onRequestQuit: () => void
}): JSX.Element {
  const renderer = useRenderer()
  const rawStdin = (
    renderer as unknown as {
      readonly stdin?: NodeJS.ReadStream & {
        on?: (event: 'data', cb: (chunk: Uint8Array | string) => void) => void
        off?: (event: 'data', cb: (chunk: Uint8Array | string) => void) => void
      }
      readonly stdinParser?: {
        readonly destroyed?: boolean
        readonly deadlineNs: bigint | null
        flushTimeout?: (nowMs?: number) => void
        onTimeoutFlush?: () => void
      }
    }
  )
  if (
    rawStdin.stdin &&
    !rawStdin.stdin.isTTY &&
    typeof rawStdin.stdin.on === 'function' &&
    rawStdin.stdinParser &&
    typeof rawStdin.stdinParser.flushTimeout === 'function'
  ) {
    let pendingEscTimer: ReturnType<typeof setTimeout> | undefined
    const clearPendingEsc = (): void => {
      if (pendingEscTimer !== undefined) {
        clearTimeout(pendingEscTimer)
        pendingEscTimer = undefined
      }
    }
    const onHeadlessData = (chunk: Uint8Array | string): void => {
      clearPendingEsc()
      const isLoneEsc =
        typeof chunk === 'string'
          ? chunk === '\x1b'
          : chunk.length === 1 && chunk[0] === 0x1b
      if (!isLoneEsc) return
      const parser = rawStdin.stdinParser
      if (!parser || parser.deadlineNs === null) return
      const targetDeadline = parser.deadlineNs
      pendingEscTimer = setTimeout(() => {
        pendingEscTimer = undefined
        if (renderer.isDestroyed || parser.destroyed || parser.deadlineNs !== targetDeadline) {
          return
        }
        parser.flushTimeout?.(Number(targetDeadline / 1_000_000n) + 1)
        parser.onTimeoutFlush?.()
      }, 4)
      pendingEscTimer.unref?.()
    }
    rawStdin.stdin.on('data', onHeadlessData)
    onCleanup(() => {
      clearPendingEsc()
      rawStdin.stdin?.off?.('data', onHeadlessData)
    })
  }
  const dims = useSharedRendererDimensions(
    props.initialAdaptation.columns,
    props.initialAdaptation.rows,
  )

  const syncRendererCapabilities = (rawCaps: CliRenderer['capabilities']): void => {
    if (!rawCaps || !props.bridge.updateTerminalCapabilities) return
    const hasDetectedSignal = Boolean(
      rawCaps.kitty_graphics
      || rawCaps.sixel
      || rawCaps.rgb
      || rawCaps.hyperlinks
      || rawCaps.osc52
      || rawCaps.terminal?.from_xtversion
      || (typeof rawCaps.multiplexer === 'string'
        && rawCaps.multiplexer !== 'none'
        && rawCaps.multiplexer.length > 0),
    )
    if (!hasDetectedSignal) return
    const prev = props.bridge.state.terminalCapabilities ?? props.initialAdaptation
    const mux =
      typeof rawCaps.multiplexer === 'string'
      && rawCaps.multiplexer !== 'none'
      && rawCaps.multiplexer.length > 0
        ? rawCaps.multiplexer
        : prev.multiplexer
    const kitty = Boolean(rawCaps.kitty_graphics || prev.kittyGraphics)
    const sixel = Boolean(rawCaps.sixel || prev.sixelGraphics)
    const graphicsProtocol: 'kitty' | 'sixel' | 'blocks' =
      mux === 'tmux'
        ? 'blocks'
        : kitty
          ? 'kitty'
          : sixel
            ? 'sixel'
            : (prev.graphicsProtocol ?? 'blocks')
    props.bridge.updateTerminalCapabilities({
      graphicsProtocol,
      kittyGraphics: kitty,
      sixelGraphics: sixel,
      truecolor: Boolean(rawCaps.rgb || prev.truecolor),
      osc8Hyperlinks: Boolean(rawCaps.hyperlinks || prev.osc8Hyperlinks),
      osc52Clipboard: Boolean(rawCaps.osc52 || prev.osc52Clipboard),
      ...(mux !== undefined ? { multiplexer: mux } : {}),
    })
  }

  syncRendererCapabilities(renderer.capabilities)
  if (typeof renderer.on === 'function') {
    const onCapsChanged = (nextCaps: CliRenderer['capabilities']): void => {
      syncRendererCapabilities(nextCaps)
    }
    renderer.on('capabilities', onCapsChanged)
    onCleanup(() => {
      if (typeof renderer.off === 'function') {
        renderer.off('capabilities', onCapsChanged)
      }
    })
  }

  const [promptPopupOpen, setPromptPopupOpen] = createSignal(false)
  const [modalDirty, setModalDirty] = createSignal(false)
  const [promptHasDraft, setPromptHasDraft] = createSignal(false)
  const [ctrlCQuitArmedUntil, setCtrlCQuitArmedUntil] = createSignal(0)
  const [drawerMode, setDrawerMode] = createSignal<DrawerMode>('overview')
  let clearPromptDraftFn: (() => boolean) | undefined
  let insertPromptDraftFn: ((text: string) => void) | undefined
  let transcriptScrollCtrl: TranscriptScrollController | undefined

  createEffect(() => {
    props.bridge.registerQuitHandler?.(() => {
      props.onRequestQuit?.()
    })
  })

  const inspectingSubagentId = createMemo<string | null>(
    () => props.bridge.state.inspectingSubagentId ?? null,
  )

  const locale = createMemo<UiLocale>(
    () => props.bridge.state.locale ?? props.config?.locale ?? 'zh-CN',
  )
  const isEn = createMemo(() => locale() === 'en-US')

  const palette = createMemo(() =>
    getThemePalette(props.bridge.state.themeName, props.bridge.state.themeMode),
  )

  const sidebarMinColumns = createMemo(
    () =>
      props.config?.sidebarMinColumns ??
      props.initialAdaptation.sidebarMinColumns ??
      DEFAULT_SIDEBAR_MIN_COLUMNS,
  )

  const activeOverlayModal = createMemo<ActiveDialogKind>(() =>
    normalizeModalKind(props.bridge.state.activeDialog),
  )

  const canvasPalette = createMemo(() =>
    activeOverlayModal() !== 'none' ? dimThemePalette(palette()) : palette(),
  )

  const sidebarWidth = createMemo(() => (dims().width >= 150 ? 44 : 36))
  const sidebarInnerCols = createMemo(() => Math.max(16, sidebarWidth() - 6))

  const inlineActionQueue = createMemo(() => resolveEffectiveL1Queue(props.bridge))
  const hasActiveInlineItem = createMemo(() => inlineActionQueue().length > 0)

  const isHomeEmpty = createMemo(
    () =>
      inspectingSubagentId() === null &&
      props.bridge.state.transcript.length === 0 &&
      (props.bridge.state.shellExecutions?.length ?? 0) === 0 &&
      !hasActiveInlineItem(),
  )

  const isWideViewport = createMemo(() => dims().width >= sidebarMinColumns())

  const showSidebar = createMemo(
    () => !isHomeEmpty() && isWideViewport() && props.bridge.state.sidebarPinnedOpen,
  )

  const mainHorizPad = createMemo(() => (dims().width >= 76 ? 2 : 1))

  const mainInnerColumns = createMemo(() =>
    Math.max(
      40,
      dims().width - (showSidebar() ? sidebarWidth() : 0) - mainHorizPad() * 2,
    ),
  )

  const homePromptColumns = createMemo(() =>
    Math.min(75, Math.max(40, dims().width - 4)),
  )

  const hasRunningShell = createMemo(
    () => props.bridge.state.shellExecutions?.some((s) => s.status === 'running') ?? false,
  )

  const openDialogWithRefresh = (
    dialog: ActiveDialogKind,
    subview?: string,
    itemId?: string,
  ): void => {
    if (dialog === 'sessions') {
      void props.bridge.refreshSessions()
      void props.bridge.refreshFleet?.()
    } else if (dialog === 'models') {
      void props.bridge.refreshAvailableModels()
    } else if (dialog === 'settings' || dialog === 'plugins') {
      void props.bridge.refreshPluginConfigs()
      void props.bridge.refreshFleet?.()
    } else if (
      dialog === 'mcp' ||
      dialog === 'skills' ||
      dialog === 'tasks' ||
      dialog === 'changes' ||
      dialog === 'status' ||
      dialog === 'image-preview'
    ) {
      void props.bridge.refreshFleet?.()
    }
    if ((subview !== undefined || itemId !== undefined) && typeof props.bridge.openModalWithRoute === 'function') {
      props.bridge.openModalWithRoute({
        surface: dialog,
        ...(subview !== undefined ? { subview } : {}),
        ...(itemId !== undefined ? { itemId } : {}),
      })
      return
    }
    props.bridge.setActiveDialog(dialog, subview, itemId)
  }

  const executeKeybindAction = (action: KeybindActionId): void => {
    switch (action) {
      case 'open_palette':
        openDialogWithRefresh('palette')
        return
      case 'open_settings':
        openDialogWithRefresh('settings')
        return
      case 'open_plugins':
        openDialogWithRefresh('plugins')
        return
      case 'open_sessions':
        openDialogWithRefresh('sessions')
        return
      case 'new_session':
        void props.bridge.createNewSession()
        return
      case 'open_models':
        openDialogWithRefresh('models')
        return
      case 'open_themes':
        openDialogWithRefresh('themes')
        return
      case 'open_account':
        openDialogWithRefresh('account')
        return
      case 'open_mcp':
        openDialogWithRefresh('mcp')
        return
      case 'open_skills':
        openDialogWithRefresh('skills')
        return
      case 'open_tasks':
        openDialogWithRefresh('tasks')
        return
      case 'open_changes':
        openDialogWithRefresh('changes')
        return
      case 'open_status':
        openDialogWithRefresh('status', 'overview')
        return
      case 'open_context':
        openDialogWithRefresh('status', 'context')
        return
      case 'open_images':
        openDialogWithRefresh('image-preview')
        return
      case 'open_help':
        openDialogWithRefresh('help')
        return
      case 'toggle_plan_mode':
        if (props.bridge.togglePlanMode) {
          void props.bridge.togglePlanMode()
        } else {
          const next = props.bridge.state.collaborationMode === 'plan' ? 'followup' : 'plan'
          void props.bridge.setCollaborationMode?.(next)
        }
        return
      case 'cycle_effort':
        void props.bridge.cycleReasoningEffort?.()
        return
      case 'compact_session':
        void props.bridge.submitInput('/compact')
        return
      case 'toggle_sidebar':
        if (!isWideViewport()) {
          openDialogWithRefresh('status')
        } else {
          props.bridge.toggleSidebar()
        }
        return
      case 'toggle_reasoning':
        props.bridge.toggleReasoning()
        return
      case 'toggle_theme_mode':
        props.bridge.toggleThemeMode()
        return
      case 'cancel_turn':
        if (hasRunningShell()) {
          void props.bridge.interruptShellCommand?.()
        } else {
          props.bridge.cancelActiveTurn()
        }
        return
      case 'quit':
        props.onRequestQuit()
        return
      case 'submit':
      case 'steer':
        return
    }
  }

  const tracker = createLeaderChordTracker({
    timeoutMs: props.config?.leaderTimeoutMs ?? DEFAULT_LEADER_TIMEOUT_MS,
    onTimeout: () => {
      props.bridge.setLeaderPending(false)
    },
  })

  onCleanup(() => {
    tracker.dispose()
  })

  const isCtrlLetter = (evt: KeyEvent, letter: 'c' | 'd'): boolean => {
    const ctrlByte = letter === 'c' ? '\x03' : '\x04'
    if (evt.sequence === ctrlByte) return true
    return Boolean(evt.ctrl && !evt.meta && !evt.option && evt.name?.toLowerCase() === letter)
  }

  const handleStagedCtrlC = (evt: KeyEvent): void => {
    tracker.reset()
    if (props.bridge.state.leaderPending) {
      props.bridge.setLeaderPending(false)
    }
    evt.preventDefault()
    evt.stopPropagation()

    if (hasRunningShell()) {
      setCtrlCQuitArmedUntil(0)
      void props.bridge.interruptShellCommand?.()
      return
    }

    if (props.bridge.state.agentStatus === 'running') {
      setCtrlCQuitArmedUntil(0)
      props.bridge.cancelActiveTurn()
      return
    }

    if (
      activeOverlayModal() === 'none' &&
      !hasActiveInlineItem() &&
      promptHasDraft() &&
      clearPromptDraftFn?.()
    ) {
      setCtrlCQuitArmedUntil(0)
      props.bridge.pushToast?.(
        isEn() ? 'Draft cleared (Ctrl+Z to undo)' : '已清空输入草稿（Ctrl+Z 可撤销）',
        2500,
      )
      return
    }

    const now = Date.now()
    if (ctrlCQuitArmedUntil() > now) {
      setCtrlCQuitArmedUntil(0)
      props.onRequestQuit()
      return
    }

    setCtrlCQuitArmedUntil(now + 2000)
    props.bridge.pushToast?.(
      isEn() ? 'Press Ctrl+C again to exit' : '再按一次 Ctrl+C 退出',
      2000,
    )
  }

  useKeyboard((evt: KeyEvent) => {
    if ((evt as { readonly eventType?: string }).eventType === 'release') return

    // Layer 2: Modal Stack
    if (activeOverlayModal() !== 'none') {
      if (isCtrlLetter(evt, 'c')) {
        handleStagedCtrlC(evt)
        return
      }
      if (isCtrlLetter(evt, 'd')) {
        // Never quit while a modal (especially a dirty modal) is open.
        return
      }
      if (!modalDirty()) {
        const isChordStarter =
          (evt.ctrl && (evt.name === 'x' || evt.name === 'p' || evt.name === 'o')) ||
          tracker.isPending()
        if (isChordStarter) {
          const modalStep = tracker.step(evt)
          if (modalStep.leaderPending !== props.bridge.state.leaderPending) {
            props.bridge.setLeaderPending(modalStep.leaderPending)
          }
          if (modalStep.consumed) {
            evt.preventDefault()
            evt.stopPropagation()
            if (modalStep.action) {
              if (modalStep.action === 'toggle_sidebar') {
                openDialogWithRefresh('status')
              } else if (MODAL_REDIRECT_ACTIONS.has(modalStep.action)) {
                executeKeybindAction(modalStep.action)
              } else if (modalStep.action === 'toggle_theme_mode') {
                props.bridge.toggleThemeMode()
              } else if (modalStep.action === 'quit') {
                props.onRequestQuit()
              }
            }
            return
          }
        }
      } else if (tracker.isPending()) {
        tracker.reset()
        props.bridge.setLeaderPending(false)
      }
      return
    }

    // Global staged Ctrl+C protection across all layers
    if (isCtrlLetter(evt, 'c')) {
      handleStagedCtrlC(evt)
      return
    }

    // Layer 4: L1 Inline Drawer (approval / question / plan-review)
    if (hasActiveInlineItem()) {
      if (isCtrlLetter(evt, 'd')) {
        // Ctrl+D scrolls inside L1 drawer (e.g. plan-review) and must never quit.
        return
      }
      const isChordStarter =
        (evt.ctrl && (evt.name === 'x' || evt.name === 'p' || evt.name === 'o')) ||
        tracker.isPending()
      if (isChordStarter) {
        const inlineStep = tracker.step(evt)
        if (inlineStep.leaderPending !== props.bridge.state.leaderPending) {
          props.bridge.setLeaderPending(inlineStep.leaderPending)
        }
        if (inlineStep.consumed) {
          evt.preventDefault()
          evt.stopPropagation()
          if (inlineStep.action && inlineStep.action !== 'quit') {
            executeKeybindAction(inlineStep.action)
          }
        }
      }
      return
    }

    // Staged Ctrl+D: scroll half-page down when scrolled up with empty draft; otherwise quit
    if (isCtrlLetter(evt, 'd')) {
      if (promptHasDraft()) {
        return
      }
      if (transcriptScrollCtrl?.tryHalfPageDownIfScrolledUp()) {
        evt.preventDefault()
        evt.stopPropagation()
        return
      }
      evt.preventDefault()
      evt.stopPropagation()
      executeKeybindAction('quit')
      return
    }

    // Drawer mode switching via Alt+1..4 when sidebar is visible
    if (showSidebar() && (evt.meta || evt.option) && !evt.ctrl) {
      const n = evt.name
      if (n === '1') {
        setDrawerMode('overview')
        evt.preventDefault()
        evt.stopPropagation()
        return
      }
      if (n === '2') {
        setDrawerMode('team')
        evt.preventDefault()
        evt.stopPropagation()
        return
      }
      if (n === '3') {
        setDrawerMode('env')
        evt.preventDefault()
        evt.stopPropagation()
        return
      }
      if (n === '4') {
        setDrawerMode('changes')
        evt.preventDefault()
        evt.stopPropagation()
        return
      }
    }

    if (
      evt.name === 'escape' &&
      inspectingSubagentId() !== null &&
      !promptPopupOpen() &&
      !hasActiveInlineItem() &&
      !hasRunningShell() &&
      props.bridge.state.agentStatus !== 'running'
    ) {
      evt.preventDefault()
      evt.stopPropagation()
      void props.bridge.inspectSubagent?.(null)
      return
    }

    // Layer 3 & 5: Prefix Overlay (Ctrl+X) & Base Canvas
    const step = tracker.step(evt)
    if (step.leaderPending !== props.bridge.state.leaderPending) {
      props.bridge.setLeaderPending(step.leaderPending)
    }

    if (step.consumed) {
      evt.preventDefault()
      evt.stopPropagation()
      if (step.action) {
        executeKeybindAction(step.action)
      }
      return
    }

    if (evt.ctrl && evt.name === 'q') {
      evt.preventDefault()
      evt.stopPropagation()
      executeKeybindAction('quit')
      return
    }

    if (
      step.action === 'cancel_turn' &&
      !promptPopupOpen() &&
      !hasActiveInlineItem() &&
      (hasRunningShell() || props.bridge.state.agentStatus === 'running')
    ) {
      evt.preventDefault()
      evt.stopPropagation()
      executeKeybindAction('cancel_turn')
    }
  })

  const isTinySessionRows = createMemo(() => dims().height < 20)

  const handleMainColumnMouseScroll = (evt: MouseEvent): void => {
    if (activeOverlayModal() !== 'none' || evt.defaultPrevented || promptPopupOpen()) return
    if (!transcriptScrollCtrl) return
    if (transcriptScrollCtrl.containsRenderable(evt.target)) return
    const activeInlineKind = inlineActionQueue()[0]?.kind
    for (let cur: Renderable | null = evt.target; cur; cur = cur.parent) {
      if (cur instanceof ScrollBoxRenderable) {
        if (transcriptScrollCtrl.isScrollBox(cur)) return
        if (activeInlineKind === 'plan-review' || cur.scrollHeight > cur.viewport.height) {
          return
        }
      }
    }
    const dir = evt.scroll?.direction
    if (dir !== 'up' && dir !== 'down') return
    const rawDelta = evt.scroll?.delta ?? 1
    const ticks = Number.isFinite(rawDelta) && rawDelta > 0 ? Math.max(1, Math.round(rawDelta)) : 1
    transcriptScrollCtrl.scrollByLines((dir === 'up' ? -3 : 3) * ticks)
  }

  const fleet = () => props.bridge.state.fleet
  const account = () => props.bridge.state.account

  const connectedMcpCount = createMemo(
    () =>
      (fleet()?.mcpServers ?? []).filter(
        (srv) =>
          (srv.state ?? (srv as unknown as { readonly status?: unknown }).status) === 'connected',
      ).length,
  )

  const needsHomeLoginHint = createMemo(
    () =>
      account()?.status !== 'credential-stored' &&
      !(account()?.apiKeys ?? []).some((k) => k.configured),
  )

  const homeFooterLayout = createMemo(() => {
    const cols = Math.max(20, dims().width - 4)
    const mcpLabel = connectedMcpCount() > 0 ? `⊙ ${connectedMcpCount()} MCP` : ''
    const loginLabel = needsHomeLoginHint()
      ? isEn()
        ? '/login Sign in'
        : '/login 登录账号'
      : ''
    const versionLabel = APP_VERSION_LABEL
    const rightParts = [mcpLabel, loginLabel, versionLabel].filter((p) => p.length > 0)
    const rightPlain = rightParts.join(' · ')
    const rw = measureTerminalColumns(rightPlain)
    const leftBudget = Math.max(10, cols - rw - 3)
    const leftPath = middleEllipsizePath(props.bridge.state.cwd || '.', leftBudget)
    const lw = measureTerminalColumns(leftPath)
    const fitsStyled = lw + 2 + rw <= cols
    return {
      cols,
      leftPath,
      mcpLabel,
      loginLabel,
      versionLabel,
      spacer: fitsStyled ? ' '.repeat(Math.max(2, cols - lw - rw)) : '',
      fitsStyled,
      fallbackLine: fitSingleLineRow(leftPath, rightPlain, cols, 2),
    }
  })

  const sessionTitleDisplay = createMemo(() => {
    const raw = props.bridge.state.sessionTitle?.trim() || (isEn() ? 'New Session' : '新会话')
    return middleEllipsizeText(raw, sidebarInnerCols())
  })

  const sidebarRemainingInfo = createMemo<{
    readonly text: string
    readonly color: string
  } | null>(() => {
    const meter = props.bridge.state.contextMeter
    const win = meter?.contextWindow
    if (typeof win !== 'number' || !Number.isFinite(win) || win <= 0) return null
    const remTokens =
      meter?.remainingTokens !== undefined
        ? Math.max(0, Math.floor(meter.remainingTokens))
        : Math.max(0, Math.floor(win - Math.max(0, Math.floor(meter?.totalTokens ?? 0))))
    const remPct =
      meter?.percentRemaining !== undefined
        ? Math.max(0, Math.min(100, Math.round(meter.percentRemaining)))
        : Math.max(0, Math.min(100, Math.round((remTokens / win) * 100)))
    const remCompact = formatCompactTokenCount(remTokens)
    const winCompact = formatCompactTokenCount(win)
    const baseText = isEn()
      ? `${remCompact} / ${winCompact} left (${remPct}%)`
      : `剩余 ${remCompact} / ${winCompact} (${remPct}%)`
    const color =
      remPct <= 10
        ? canvasPalette().fgDanger
        : remPct <= 25
          ? canvasPalette().fgWarning
          : canvasPalette().fgMuted
    return {
      text: middleEllipsizeText(baseText, sidebarInnerCols()),
      color,
    }
  })

  const sidebarThroughputLine = createMemo<string | null>(() => {
    const st = props.bridge.state.contextMeter?.sessionStats
    if (!st) return null
    const rawTtft =
      typeof st.avgTtftMs === 'number' && Number.isFinite(st.avgTtftMs) && st.avgTtftMs > 0
        ? Math.round(st.avgTtftMs)
        : st.ttftSteps > 0 && st.ttftMs > 0
          ? Math.round(st.ttftMs / st.ttftSteps)
          : undefined
    const rawRate =
      typeof st.decodeTokPerSec === 'number' && Number.isFinite(st.decodeTokPerSec) && st.decodeTokPerSec > 0
        ? Math.round(st.decodeTokPerSec * 10) / 10
        : st.decodeMs > 0 && st.decodeTokens > 0
          ? Math.round((st.decodeTokens / (st.decodeMs / 1000)) * 10) / 10
          : undefined
    const parts: string[] = []
    if (rawTtft !== undefined) {
      parts.push(isEn() ? `TTFT ${rawTtft}ms` : `首字 ${rawTtft}ms`)
    }
    if (rawRate !== undefined) {
      parts.push(`${rawRate} tok/s`)
    }
    if (parts.length === 0) return null
    return middleEllipsizeText(parts.join(' · '), sidebarInnerCols())
  })

  const hasGoalSection = createMemo(
    () => fleet()?.activeGoal !== null && fleet()?.activeGoal !== undefined,
  )
  const hasTodosSection = createMemo(() => (fleet()?.todos.length ?? 0) > 0)
  const hasTasksSection = createMemo(
    () => ((fleet()?.subagents.length ?? 0) + (fleet()?.jobs.length ?? 0)) > 0,
  )
  const hasMcpSection = createMemo(() => (fleet()?.mcpServers.length ?? 0) > 0)
  const hasDeliverablesSection = createMemo(() => (fleet()?.deliverables?.length ?? 0) > 0)
  const hasChangesSection = createMemo(() => (fleet()?.workspaceChanges.length ?? 0) > 0)
  const hasAccountNoticeSection = createMemo(
    () => account()?.signInRequired === true || account()?.sessionExpired === true,
  )

  return (
    <box
      width={dims().width}
      height={dims().height}
      flexDirection="column"
      backgroundColor={canvasPalette().bgBase}
    >
      <Show
        when={!isHomeEmpty()}
        fallback={
          <box flexDirection="column" flexGrow={1} width="100%" backgroundColor={canvasPalette().bgBase}>
            <box
              flexDirection="column"
              flexGrow={1}
              width="100%"
              alignItems="center"
              paddingLeft={dims().width < 48 ? 1 : 2}
              paddingRight={dims().width < 48 ? 1 : 2}
            >
              <box flexGrow={1} minHeight={0} />

              <HomeLogoWordmark
                palette={canvasPalette()}
                compact={dims().height < 18 || dims().width < 52}
              />

              <box height={dims().height >= 22 ? 2 : 1} flexShrink={0} />

              <box
                width="100%"
                maxWidth={homePromptColumns()}
                zIndex={1000}
                position="relative"
                alignSelf="center"
                flexShrink={0}
              >
                <PromptBar
                  variant="home"
                  bridge={props.bridge}
                  palette={canvasPalette()}
                  columns={homePromptColumns()}
                  viewportColumns={dims().width}
                  terminalRows={dims().height}
                  hasActiveInlineItem={hasActiveInlineItem()}
                  defaultSubmitMode={props.config?.defaultSubmitMode ?? 'followup'}
                  defaultCollaborationMode={
                    props.config?.defaultCollaborationMode ?? props.config?.defaultSubmitMode ?? 'followup'
                  }
                  disabled={activeOverlayModal() !== 'none' || hasActiveInlineItem()}
                  locale={locale()}
                  onPopupVisibilityChange={setPromptPopupOpen}
                  onHasDraftChange={setPromptHasDraft}
                  onRegisterClearDraft={(fn) => {
                    clearPromptDraftFn = fn
                  }}
                  onRegisterInsertDraft={(fn) => {
                    insertPromptDraftFn = fn
                  }}
                  onAdmitImageMentions={(raw) => props.bridge.admitImageMentions?.(raw)}
                />
              </box>

              <box flexGrow={1} minHeight={0} />
            </box>

            <box
              height={dims().height >= 22 ? 2 : 1}
              paddingBottom={dims().height >= 22 ? 1 : 0}
              width="100%"
              paddingLeft={2}
              paddingRight={2}
              flexShrink={0}
              backgroundColor={canvasPalette().bgBase}
            >
              <Show
                when={homeFooterLayout().fitsStyled}
                fallback={
                  <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                    {homeFooterLayout().fallbackLine}
                  </text>
                }
              >
                <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                  <span style={{ fg: canvasPalette().fgMuted }}>{homeFooterLayout().leftPath}</span>
                  <span>{homeFooterLayout().spacer}</span>
                  <Show when={homeFooterLayout().mcpLabel.length > 0}>
                    <span style={{ fg: canvasPalette().fgSuccess }}>{homeFooterLayout().mcpLabel}</span>
                    <span style={{ fg: canvasPalette().fgSubtle }}>{' · '}</span>
                  </Show>
                  <Show when={homeFooterLayout().loginLabel.length > 0}>
                    <span style={{ fg: canvasPalette().fgAccent }}>{homeFooterLayout().loginLabel}</span>
                    <span style={{ fg: canvasPalette().fgSubtle }}>{' · '}</span>
                  </Show>
                  <span style={{ fg: canvasPalette().fgSubtle }}>{homeFooterLayout().versionLabel}</span>
                </text>
              </Show>
            </box>
          </box>
        }
      >
        <Show when={inspectingSubagentId() !== null}>
          <box
            height={1}
            width="100%"
            flexShrink={0}
            flexDirection="row"
            justifyContent="space-between"
            backgroundColor={canvasPalette().bgElevated}
            paddingLeft={2}
            paddingRight={2}
            onMouseUp={() => {
              void props.bridge.inspectSubagent?.(null)
            }}
          >
            <text fg={canvasPalette().fgWarning} attributes={TextAttributes.BOLD} wrapMode="none" truncate={true}>
              {isEn()
                ? `Viewing Subagent ${inspectingSubagentId()} · Press Esc or [Return] to return to parent session`
                : `正在查看子代理会话 ${inspectingSubagentId()} · 按 Esc 返回主会话`}
            </text>
            <text fg={canvasPalette().fgAccent} attributes={TextAttributes.BOLD} wrapMode="none" flexShrink={0}>
              {isEn() ? '[Return]' : '[返回]'}
            </text>
          </box>
        </Show>
        <box flexDirection="row" flexGrow={1} minHeight={0} width="100%">
          <box
            flexDirection="column"
            flexGrow={1}
            minHeight={0}
            paddingTop={isTinySessionRows() ? 0 : 1}
            paddingLeft={mainHorizPad()}
            paddingRight={mainHorizPad()}
            gap={isTinySessionRows() ? 0 : 1}
            onMouseScroll={handleMainColumnMouseScroll}
          >
            <TranscriptPane
              items={props.bridge.state.transcript}
              showReasoning={props.bridge.state.showReasoning}
              agentStatus={props.bridge.state.agentStatus}
              activeTurn={props.bridge.state.activeTurn}
              activeStep={props.bridge.state.activeStep}
              leaderPending={props.bridge.state.leaderPending}
              palette={canvasPalette()}
              workspaceCwd={props.bridge.state.cwd}
              locale={locale()}
              provider={props.bridge.state.provider}
              model={props.bridge.state.model}
              accountSignedIn={account()?.status === 'credential-stored'}
              signInRequired={account()?.signInRequired}
              shellExecutions={props.bridge.state.shellExecutions}
              actionCards={fleet()?.actionCards}
              scrollTargetTurn={props.bridge.state.scrollTargetTurn}
              keyboardScrollEnabled={activeOverlayModal() === 'none'}
              promptPopupOpen={promptPopupOpen()}
              promptHasDraft={promptHasDraft()}
              hasActiveInlineItem={hasActiveInlineItem()}
              promptHistoryLength={props.bridge.state.promptHistory?.length ?? 0}
              onRegisterScrollController={(ctrl) => {
                transcriptScrollCtrl = ctrl
              }}
              onToggleReasoning={() => props.bridge.toggleReasoning()}
              onToggleShellCollapse={(id) => props.bridge.toggleShellOutputCollapsed?.(id)}
              onOpenImagePreview={(items, idx) => props.bridge.openImagePreview?.(items, idx)}
              onTriggerActionCard={(id, verb) => {
                void props.bridge.triggerActionCard?.(id, verb)
              }}
              onOpenPathInApp={(p) => {
                void props.bridge.openPathInApp?.(p)
              }}
              onCopyText={(t) => {
                void props.bridge.copyToClipboard?.(t)
              }}
            />

            <L1InlineActionDrawer
              bridge={props.bridge}
              palette={canvasPalette()}
              terminalRows={dims().height}
              activeDialog={activeOverlayModal()}
              locale={locale()}
              composerRows={hasActiveInlineItem() && dims().height <= 24 ? 1 : 5}
            />

            <PromptBar
              variant="session"
              sidebarVisible={showSidebar()}
              bridge={props.bridge}
              palette={canvasPalette()}
              columns={mainInnerColumns()}
              viewportColumns={dims().width}
              terminalRows={dims().height}
              hasActiveInlineItem={hasActiveInlineItem()}
              defaultSubmitMode={props.config?.defaultSubmitMode ?? 'followup'}
              defaultCollaborationMode={
                props.config?.defaultCollaborationMode ?? props.config?.defaultSubmitMode ?? 'followup'
              }
              disabled={activeOverlayModal() !== 'none' || hasActiveInlineItem()}
              locale={locale()}
              onPopupVisibilityChange={setPromptPopupOpen}
              onHasDraftChange={setPromptHasDraft}
              onRegisterClearDraft={(fn) => {
                clearPromptDraftFn = fn
              }}
              onRegisterInsertDraft={(fn) => {
                insertPromptDraftFn = fn
              }}
              onAdmitImageMentions={(raw) => props.bridge.admitImageMentions?.(raw)}
            />
          </box>

          <Show when={showSidebar()}>
            <box
              width={sidebarWidth()}
              height={dims().height}
              flexShrink={0}
              flexDirection="column"
              backgroundColor={canvasPalette().bgPanel}
              border={['left']}
              borderColor={canvasPalette().borderBase}
              paddingLeft={2}
              paddingRight={2}
              paddingTop={1}
              paddingBottom={1}
              gap={1}
            >
              {/* Fixed Top Anchor: 4-mode tab strip + session header */}
              <box flexDirection="column" flexShrink={0} gap={1}>
                <box flexDirection="row" height={1} overflow="hidden" gap={1} flexShrink={0}>
                  <For
                    each={[
                      { id: 'overview' as const, label: isEn() ? '1 Over' : '1 概览' },
                      { id: 'team' as const, label: '2 Team' },
                      { id: 'env' as const, label: isEn() ? '3 Env' : '3 环境' },
                      { id: 'changes' as const, label: isEn() ? '4 Diff' : '4 变更' },
                    ]}
                  >
                    {(tab) => {
                      const active = () => drawerMode() === tab.id
                      return (
                        <text
                          fg={active() ? canvasPalette().fgAccent : canvasPalette().fgMuted}
                          attributes={active() ? TextAttributes.BOLD : undefined}
                          wrapMode="none"
                          flexShrink={0}
                          onMouseUp={() => setDrawerMode(tab.id)}
                        >
                          {tab.label}
                        </text>
                      )
                    }}
                  </For>
                </box>

                <box flexDirection="column" flexShrink={0}>
                  <text fg={canvasPalette().fgBase} attributes={TextAttributes.BOLD} wrapMode="none" truncate={true}>
                    {sessionTitleDisplay()}
                  </text>
                  <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                    {formatOrthogonalContextBudget(props.bridge.state.contextMeter, isEn())}
                  </text>
                  <Show when={sidebarRemainingInfo() !== null}>
                    <text fg={sidebarRemainingInfo()!.color} wrapMode="none" truncate={true}>
                      {sidebarRemainingInfo()!.text}
                    </text>
                  </Show>
                  <Show when={sidebarThroughputLine() !== null}>
                    <text fg={canvasPalette().fgSubtle} wrapMode="none" truncate={true}>
                      {sidebarThroughputLine()!}
                    </text>
                  </Show>
                </box>
              </box>

              {/* Scrollable Middle Body */}
              <scrollbox flexGrow={1} minHeight={1} width="100%" flexDirection="column" gap={1}>
                <Show when={drawerMode() === 'overview'}>
                  <box flexDirection="column" gap={1}>
                    <Show when={hasAccountNoticeSection()}>
                      <box
                        flexDirection="column"
                        onMouseUp={() => openDialogWithRefresh('account', 'status')}
                      >
                        <text fg={canvasPalette().fgWarning} attributes={TextAttributes.BOLD} wrapMode="none">
                          {isEn() ? 'Account Notice' : '账号提示'}
                        </text>
                        <text fg={canvasPalette().fgWarning} wrapMode="none" truncate={true}>
                          {account()?.sessionExpired
                            ? isEn()
                              ? 'Session expired · Ctrl+X a'
                              : '会话已过期 · Ctrl+X a'
                            : isEn()
                              ? 'Sign-in required · Ctrl+X a'
                              : '需登录账号 · Ctrl+X a'}
                        </text>
                      </box>
                    </Show>

                    <Show when={hasGoalSection() && fleet()?.activeGoal?.phase === 'complete'}>
                      <box flexDirection="column">
                        <text fg={canvasPalette().fgBase} attributes={TextAttributes.BOLD} wrapMode="none">
                          {isEn() ? 'Goal' : '目标'}
                        </text>
                        <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                          {middleEllipsizeText(
                            `[${localizeStatusEnum(fleet()?.activeGoal?.phase ?? '', locale())}] ${fleet()?.activeGoal?.objective ?? ''}`,
                            sidebarInnerCols(),
                          )}
                        </text>
                      </box>
                    </Show>

                    <Show when={hasTodosSection()}>
                      <box flexDirection="column">
                        <text fg={canvasPalette().fgBase} attributes={TextAttributes.BOLD} wrapMode="none">
                          {isEn() ? 'Todos' : '待办'}
                        </text>
                        <For each={fleet()?.todos ?? []}>
                          {(todo) => {
                            const marker =
                              todo.status === 'completed'
                                ? '✓'
                                : todo.status === 'in_progress'
                                  ? '▶'
                                  : '·'
                            const markerColor =
                              todo.status === 'completed'
                                ? canvasPalette().fgSuccess
                                : todo.status === 'in_progress'
                                  ? canvasPalette().fgAccent
                                  : canvasPalette().fgMuted
                            return (
                              <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                                <span style={{ fg: markerColor }}>{`${marker} `}</span>
                                <span>{middleEllipsizeText(todo.content, sidebarInnerCols() - 2)}</span>
                              </text>
                            )
                          }}
                        </For>
                      </box>
                    </Show>

                    <text fg={canvasPalette().fgSubtle} wrapMode="none" truncate={true}>
                      {middleEllipsizePath(props.bridge.state.cwd || '.', sidebarInnerCols())}
                    </text>
                  </box>
                </Show>

                <Show when={drawerMode() === 'team'}>
                  <box flexDirection="column" gap={1}>
                    <Show when={(fleet()?.subagents.length ?? 0) > 0}>
                      <box flexDirection="column">
                        <text
                          fg={canvasPalette().fgBase}
                          attributes={TextAttributes.BOLD}
                          wrapMode="none"
                          onMouseUp={() => openDialogWithRefresh('tasks', 'subagents')}
                        >
                          {isEn() ? 'Subagents' : '子代理'}
                        </text>
                        <For each={fleet()?.subagents ?? []}>
                          {(sub) => (
                            <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                              {middleEllipsizeText(
                                `${sub.name} · ${localizeStatusEnum(sub.status, locale())}`,
                                sidebarInnerCols(),
                              )}
                            </text>
                          )}
                        </For>
                      </box>
                    </Show>

                    <Show when={(fleet()?.teamTasks?.length ?? 0) > 0}>
                      <box flexDirection="column">
                        <text
                          fg={canvasPalette().fgBase}
                          attributes={TextAttributes.BOLD}
                          wrapMode="none"
                          onMouseUp={() => openDialogWithRefresh('tasks', 'team')}
                        >
                          {isEn() ? 'Team Board' : '团队看板'}
                        </text>
                        <For each={fleet()?.teamTasks ?? []}>
                          {(task) => (
                            <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                              {middleEllipsizeText(
                                `${task.subject} · ${localizeStatusEnum(task.status, locale())}`,
                                sidebarInnerCols(),
                              )}
                            </text>
                          )}
                        </For>
                      </box>
                    </Show>

                    <Show when={(fleet()?.workflows?.length ?? 0) > 0}>
                      <box flexDirection="column">
                        <text
                          fg={canvasPalette().fgBase}
                          attributes={TextAttributes.BOLD}
                          wrapMode="none"
                          onMouseUp={() => openDialogWithRefresh('tasks', 'ptc')}
                        >
                          {isEn() ? 'PTC Workflows' : 'PTC 工作流'}
                        </text>
                        <For each={fleet()?.workflows ?? []}>
                          {(wf) => (
                            <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                              {middleEllipsizeText(
                                `${wf.name} · ${localizeStatusEnum(wf.status, locale())}`,
                                sidebarInnerCols(),
                              )}
                            </text>
                          )}
                        </For>
                      </box>
                    </Show>

                    <Show when={(fleet()?.jobs.length ?? 0) > 0}>
                      <box flexDirection="column">
                        <text
                          fg={canvasPalette().fgBase}
                          attributes={TextAttributes.BOLD}
                          wrapMode="none"
                          onMouseUp={() => openDialogWithRefresh('tasks', 'jobs')}
                        >
                          {isEn() ? 'Background Jobs' : '后台任务'}
                        </text>
                        <For each={fleet()?.jobs ?? []}>
                          {(job) => (
                            <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                              {middleEllipsizeText(
                                `${job.label} · ${localizeStatusEnum(job.status, locale())}`,
                                sidebarInnerCols(),
                              )}
                            </text>
                          )}
                        </For>
                      </box>
                    </Show>

                    <Show when={!hasTasksSection() && (fleet()?.teamTasks?.length ?? 0) === 0 && (fleet()?.workflows?.length ?? 0) === 0}>
                      <text fg={canvasPalette().fgSubtle} wrapMode="none" truncate={true}>
                        {isEn() ? 'No active team or PTC runs' : '暂无活跃团队或 PTC 任务'}
                      </text>
                    </Show>
                  </box>
                </Show>

                <Show when={drawerMode() === 'env'}>
                  <box flexDirection="column" gap={1}>
                    <Show when={hasMcpSection()}>
                      <box flexDirection="column">
                        <text
                          fg={canvasPalette().fgBase}
                          attributes={TextAttributes.BOLD}
                          wrapMode="none"
                          onMouseUp={() => openDialogWithRefresh('mcp')}
                        >
                          MCP
                        </text>
                        <For each={fleet()?.mcpServers ?? []}>
                          {(srv) => {
                            const srvState = String(
                              srv.state ?? (srv as unknown as { readonly status?: unknown }).status ?? 'disconnected',
                            )
                            const stateLabel = localizeStatusEnum(srvState, locale())
                            const dotColor =
                              srvState === 'connected'
                                ? canvasPalette().fgSuccess
                                : srvState === 'failed'
                                  ? canvasPalette().fgDanger
                                  : srvState === 'connecting' || srvState === 'reconnecting' || srvState === 'authorizing'
                                    ? canvasPalette().fgWarning
                                    : canvasPalette().fgMuted
                            return (
                              <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                                <span style={{ fg: dotColor }}>{'● '}</span>
                                <span>
                                  {fitSingleLineRow(
                                    srv.name,
                                    stateLabel,
                                    Math.max(12, sidebarInnerCols() - 2),
                                    1,
                                  )}
                                </span>
                              </text>
                            )
                          }}
                        </For>
                      </box>
                    </Show>

                    <Show when={(fleet()?.pluginBundles.length ?? 0) > 0}>
                      <box flexDirection="column">
                        <text
                          fg={canvasPalette().fgBase}
                          attributes={TextAttributes.BOLD}
                          wrapMode="none"
                          onMouseUp={() => openDialogWithRefresh('plugins', 'installed')}
                        >
                          {isEn() ? 'Plugins' : '扩展插件'}
                        </text>
                        <For each={(fleet()?.pluginBundles ?? []).slice(0, 6)}>
                          {(p) => (
                            <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                              {middleEllipsizeText(
                                `${p.title ?? p.name} · ${p.enabled ? (isEn() ? 'on' : '启用') : (isEn() ? 'off' : '停用')}`,
                                sidebarInnerCols(),
                              )}
                            </text>
                          )}
                        </For>
                      </box>
                    </Show>

                    <text
                      fg={canvasPalette().fgMuted}
                      wrapMode="none"
                      truncate={true}
                      onMouseUp={() => openDialogWithRefresh('skills')}
                    >
                      {isEn()
                        ? `Skills: ${fleet()?.skills.length ?? 0} · Tools: ${props.bridge.state.registeredToolNames.length}`
                        : `技能: ${fleet()?.skills.length ?? 0} · 工具: ${props.bridge.state.registeredToolNames.length}`}
                    </text>
                  </box>
                </Show>

                <Show when={drawerMode() === 'changes'}>
                  <box flexDirection="column" gap={1}>
                    <Show when={hasDeliverablesSection()}>
                      <box flexDirection="column">
                        <text fg={canvasPalette().fgBase} attributes={TextAttributes.BOLD} wrapMode="none">
                          {isEn() ? 'Deliverables' : '交付物'}
                        </text>
                        <For each={fleet()?.deliverables ?? []}>
                          {(deliv) => {
                            const label = deliv.displayPath || deliv.path
                            return (
                              <text
                                fg={canvasPalette().fgMuted}
                                wrapMode="none"
                                truncate={true}
                                onMouseUp={() => {
                                  if (deliv.isImage && props.bridge.openImagePreview) {
                                    props.bridge.openImagePreview(
                                      [
                                        {
                                          id: `${deliv.callId}:${deliv.path}`,
                                          title: label,
                                          hostPath: deliv.hostPath ?? deliv.path,
                                        },
                                      ],
                                      0,
                                    )
                                  } else {
                                    void props.bridge.openPathInApp?.(deliv.hostPath ?? deliv.path)
                                  }
                                }}
                              >
                                <span
                                  style={{
                                    fg: deliv.isImage ? canvasPalette().fgAccent : canvasPalette().fgSuccess,
                                  }}
                                >
                                  {deliv.isImage ? '▣ ' : '◈ '}
                                </span>
                                <span>{middleEllipsizePath(label, sidebarInnerCols() - 2)}</span>
                              </text>
                            )
                          }}
                        </For>
                      </box>
                    </Show>

                    <Show when={hasChangesSection()}>
                      <box flexDirection="column">
                        <text
                          fg={canvasPalette().fgBase}
                          attributes={TextAttributes.BOLD}
                          wrapMode="none"
                          onMouseUp={() => openDialogWithRefresh('changes')}
                        >
                          {isEn() ? 'Changed Files' : '变更文件'}
                        </text>
                        <For each={fleet()?.workspaceChanges ?? []}>
                          {(chg) => {
                            const fileLabel = chg.display || chg.path || ''
                            const addedCount =
                              chg.added ?? (chg as unknown as { readonly additions?: number }).additions ?? 0
                            const deletedCount =
                              chg.deleted ?? (chg as unknown as { readonly deletions?: number }).deletions ?? 0
                            return (
                              <text fg={canvasPalette().fgMuted} wrapMode="none" truncate={true}>
                                {middleEllipsizeText(
                                  `${fileLabel} +${addedCount} -${deletedCount}`,
                                  sidebarInnerCols(),
                                )}
                              </text>
                            )
                          }}
                        </For>
                      </box>
                    </Show>

                    <Show when={(fleet()?.turnOutline.length ?? 0) > 0}>
                      <box flexDirection="column">
                        <text
                          fg={canvasPalette().fgBase}
                          attributes={TextAttributes.BOLD}
                          wrapMode="none"
                          onMouseUp={() => openDialogWithRefresh('sessions', 'timeline')}
                        >
                          {isEn() ? 'Turn Timeline' : '轮次轨迹'}
                        </text>
                        <For each={(fleet()?.turnOutline ?? []).slice(-6)}>
                          {(row) => (
                            <text
                              fg={canvasPalette().fgMuted}
                              wrapMode="none"
                              truncate={true}
                              onMouseUp={() => props.bridge.jumpToTurn?.(row.turn)}
                            >
                              {middleEllipsizeText(`#${row.turn} ${row.prompt}`, sidebarInnerCols())}
                            </text>
                          )}
                        </For>
                      </box>
                    </Show>
                  </box>
                </Show>
              </scrollbox>

              {/* Fixed Bottom Anchor */}
              <box height={1} flexShrink={0} overflow="hidden">
                <text fg={canvasPalette().fgSubtle} wrapMode="none" truncate={true}>
                  {isEn() ? 'Alt+1..4 tabs · Ctrl+X b hide' : 'Alt+1..4 切换 · Ctrl+X b 隐藏'}
                </text>
              </box>
            </box>
          </Show>
        </box>
      </Show>

      <WhichKeyOverlay
        visible={props.bridge.state.leaderPending}
        palette={palette()}
        width={dims().width}
        height={dims().height}
        isEn={isEn()}
      />

      <TransientToastOverlay
        toast={props.bridge.state.activeToast}
        palette={palette()}
      />

      <Show when={activeOverlayModal() !== 'none'}>
        <ModalOverlayHost
          activeDialog={activeOverlayModal()}
          bridge={props.bridge}
          palette={palette()}
          width={dims().width}
          height={dims().height}
          locale={locale()}
          isSshSession={props.initialAdaptation.isSshSession || Boolean(props.bridge.state.isHeadlessDisplay)}
          onOpenDialog={openDialogWithRefresh}
          onStageSkill={(staged) => {
            insertPromptDraftFn?.(staged)
          }}
          onDirtyChange={setModalDirty}
          onClose={() => {
            setModalDirty(false)
            props.bridge.setActiveDialog('none')
          }}
        />
      </Show>
    </box>
  )
}
