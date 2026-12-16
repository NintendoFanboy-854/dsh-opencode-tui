import { Context } from '@deepseek-ai/cordis'
import { internals as cmdlineInternals, provideCmdline } from '@deepseek-ai/dsh-cmdline'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import { createTestRenderer } from '@opentui/core/testing'
import { render } from '@opentui/solid'
import { createStore } from 'solid-js/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DshOpenCodeApp } from '../src/app.tsx'
import { DEFAULT_SIDEBAR_MIN_COLUMNS } from '../src/bridge/adaptive-schema.ts'
import { formatCompactTokenCount, formatGraphicsProtocolLabel } from '../src/components/dialogs.tsx'
import {
  buildContextGaugeBar,
  formatContextMeterSummary,
  formatContextRemainingSummary,
} from '../src/components/prompt-bar.tsx'
import {
  apply,
  Config,
  destroyCliRendererSafely,
  inject,
  name,
} from '../src/index.tsx'
import {
  createLeaderChordTracker,
  DEFAULT_KEYBINDS,
  DEFAULT_LEADER_TIMEOUT_MS,
  DSH_LOGO_LEFT_LINES,
  DSH_LOGO_RIGHT_LINES,
  fitSingleLineRow,
  formatModelBadgePreservingName,
  getThemePalette,
  measureTerminalColumns,
  middleEllipsizePath,
  middleEllipsizeText,
  OPENCODE_DARK_PALETTE,
  OPENCODE_LIGHT_PALETTE,
  THEME_CATALOG,
  THEME_NAMES,
  wrapFixedWidthLines,
} from '../src/theme/opencode-theme.ts'
import type {
  ActiveDialogKind,
  CordisTuiBridge,
  KeybindActionId,
  SemanticThemePalette,
  TerminalAdaptationState,
  ThemeModeName,
  ThemeName,
  TuiStoreState,
} from '../src/types.ts'

type MutableTuiStoreState = {
  -readonly [K in keyof TuiStoreState]: TuiStoreState[K]
}

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/

const PALETTE_COLOR_KEYS: readonly (keyof Omit<SemanticThemePalette, 'themeName' | 'mode'>)[] = [
  'bgBase',
  'bgPanel',
  'bgElevated',
  'bgSelected',
  'bgInput',
  'fgBase',
  'fgMuted',
  'fgSubtle',
  'fgAccent',
  'fgOnAccent',
  'fgSuccess',
  'fgWarning',
  'fgDanger',
  'borderBase',
  'borderFocused',
  'borderAccent',
]

function createReactiveTestBridge(initialOverrides?: Partial<TuiStoreState>) {
  const [state, setState] = createStore<MutableTuiStoreState>({
    sessionId: 'sess-headless-1',
    cwd: '/workspace/demo',
    agentStatus: 'idle',
    provider: 'deepseek',
    model: 'deepseek-chat',
    activeTurn: 1,
    activeStep: 1,
    transcript: [
      {
        kind: 'user',
        id: 'msg-user-1',
        text: 'Inspect layout behavior',
        timestamp: 1700000000000,
        mode: 'followup',
      },
    ],
    projections: { branch: 'main' },
    commands: [
      { name: 'compact', description: 'Compact conversation history' },
      { name: 'clear', description: 'Clear active transcript' },
    ],
    registeredToolNames: ['bash', 'read', 'edit'],
    pendingApprovals: [],
    pendingQuestions: [],
    pluginConfigs: [],
    recentSessions: [],
    availableModels: [
      {
        provider: 'deepseek',
        model: 'deepseek-chat',
        label: 'deepseek/deepseek-chat',
        isCurrent: true,
      },
    ],
    lspAvailable: true,
    lspLabel: 'tsserver-online',
    activeDialog: 'none',
    leaderPending: false,
    showReasoning: true,
    sidebarPinnedOpen: true,
    themeName: 'opencode',
    themeMode: 'dark',
    statusMessage: 'Ready',
    ...initialOverrides,
  })

  const submitInputSpy = vi.fn(async (_rawText: string, _mode?: 'followup' | 'steer') => {})
  const cancelActiveTurnSpy = vi.fn(() => {})
  const resolveApprovalSpy = vi.fn((id: string, outcome: ApprovalOutcome) => {
    const target = state.pendingApprovals.find((item) => item.id === id)
    setState(
      'pendingApprovals',
      state.pendingApprovals.filter((item) => item.id !== id),
    )
    target?.resolve(outcome)
  })
  const resolveUserQuestionSpy = vi.fn((id: string, answer: AskUserQuestionAnswer) => {
    const target = state.pendingQuestions.find((item) => item.id === id)
    setState(
      'pendingQuestions',
      state.pendingQuestions.filter((item) => item.id !== id),
    )
    target?.resolve(answer)
  })
  const dismissUserQuestionSpy = vi.fn((id: string) => {
    const target = state.pendingQuestions.find((item) => item.id === id)
    setState(
      'pendingQuestions',
      state.pendingQuestions.filter((item) => item.id !== id),
    )
    target?.rejectCancel()
  })

  const bridge: CordisTuiBridge = {
    state,
    submitInput: submitInputSpy,
    cancelActiveTurn: cancelActiveTurnSpy,
    selectModel: vi.fn(async (provider: string, model: string) => {
      setState({ provider, model })
    }),
    refreshAvailableModels: vi.fn(async () => state.availableModels),
    refreshSessions: vi.fn(async () => state.recentSessions),
    switchSession: vi.fn(async (targetSessionId: string) => {
      setState('sessionId', targetSessionId)
    }),
    createNewSession: vi.fn(async () => {
      setState('sessionId', 'sess-headless-2')
    }),
    queryFileMentions: vi.fn(async () => []),
    resolveApproval: resolveApprovalSpy,
    resolveUserQuestion: resolveUserQuestionSpy,
    dismissUserQuestion: dismissUserQuestionSpy,
    refreshPluginConfigs: vi.fn(async () => {}),
    savePluginConfigField: vi.fn(async () => {}),
    setActiveDialog: vi.fn((dialog: ActiveDialogKind) => {
      setState('activeDialog', dialog)
    }),
    setLeaderPending: vi.fn((pending: boolean) => {
      setState('leaderPending', pending)
    }),
    setTheme: vi.fn((themeName: ThemeName, mode?: ThemeModeName) => {
      setState('themeName', themeName)
      if (mode) {
        setState('themeMode', mode)
      }
    }),
    toggleReasoning: vi.fn(() => {
      setState('showReasoning', (prev) => !prev)
    }),
    toggleSidebar: vi.fn(() => {
      setState('sidebarPinnedOpen', (prev) => !prev)
    }),
    toggleThemeMode: vi.fn(() => {
      setState('themeMode', (prev) => (prev === 'dark' ? 'light' : 'dark'))
    }),
    dispose: vi.fn(async () => {}),
  }

  return {
    bridge,
    setState,
    submitInputSpy,
    cancelActiveTurnSpy,
    resolveApprovalSpy,
    resolveUserQuestionSpy,
    dismissUserQuestionSpy,
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('OpenCode theme catalog, calibrated tokens, and Home logo wordmark', () => {
  it('exposes all 6 OpenCode themes across dark and light modes with calibrated opencode dark hex tokens and 4-row wordmark', () => {
    const expectedThemes: readonly ThemeName[] = [
      'opencode',
      'tokyonight',
      'catppuccin',
      'dracula',
      'gruvbox',
      'nord',
    ]
    expect(THEME_NAMES).toEqual(expectedThemes)

    const modes: readonly ThemeModeName[] = ['dark', 'light']

    for (const themeName of expectedThemes) {
      const entry = THEME_CATALOG[themeName]
      expect(entry).toBeDefined()
      expect(entry.id).toBe(themeName)
      expect(entry.label.length).toBeGreaterThan(0)

      for (const mode of modes) {
        const palette = getThemePalette(themeName, mode)
        expect(palette.themeName).toBe(themeName)
        expect(palette.mode).toBe(mode)
        for (const colorKey of PALETTE_COLOR_KEYS) {
          expect(palette[colorKey]).toMatch(HEX_COLOR_PATTERN)
        }
      }

      const darkPalette = getThemePalette(themeName, 'dark')
      const lightPalette = getThemePalette(themeName, 'light')
      expect(darkPalette.bgBase).not.toBe(lightPalette.bgBase)
    }

    expect(OPENCODE_DARK_PALETTE).toEqual(getThemePalette('opencode', 'dark'))
    expect(OPENCODE_DARK_PALETTE).toMatchObject({
      bgBase: '#0a0a0a',
      bgPanel: '#141414',
      bgElevated: '#1e1e1e',
      bgSelected: '#262626',
      bgInput: '#141414',
      fgBase: '#eeeeee',
      fgMuted: '#8e8e8e',
      fgSubtle: '#717171',
      fgAccent: '#fab283',
      fgOnAccent: '#0a0a0a',
      borderBase: '#2a2a2a',
      borderFocused: '#484848',
      borderAccent: '#fab283',
    })
    expect(OPENCODE_LIGHT_PALETTE).toEqual(getThemePalette('opencode', 'light'))

    expect(DSH_LOGO_LEFT_LINES.length).toBe(4)
    expect(DSH_LOGO_RIGHT_LINES.length).toBe(4)
    for (let i = 0; i < 4; i += 1) {
      const combined = `${DSH_LOGO_LEFT_LINES[i]} ${DSH_LOGO_RIGHT_LINES[i]}`
      expect(measureTerminalColumns(combined)).toBeLessThanOrEqual(44)
    }
  })
})

describe('createLeaderChordTracker state machine', () => {
  it('enters leaderPending on Ctrl+X and dispatches all 20 v0.5.0 leader actions including Ctrl+X i, u, v, d', () => {
    vi.useFakeTimers()
    expect(DEFAULT_LEADER_TIMEOUT_MS).toBe(1500)
    expect(DEFAULT_KEYBINDS.length).toBeGreaterThanOrEqual(20)

    const expectedChords: ReadonlyArray<readonly [string, KeybindActionId]> = [
      ['m', 'open_models'],
      ['l', 'open_sessions'],
      ['n', 'new_session'],
      ['t', 'open_themes'],
      ['d', 'toggle_theme_mode'],
      ['s', 'open_settings'],
      ['a', 'open_account'],
      ['p', 'toggle_plan_mode'],
      ['e', 'cycle_effort'],
      ['b', 'toggle_sidebar'],
      ['c', 'compact_session'],
      ['r', 'toggle_reasoning'],
      ['k', 'open_skills'],
      ['j', 'open_tasks'],
      ['g', 'open_changes'],
      ['h', 'open_help'],
      ['i', 'open_images'],
      ['u', 'open_context'],
      ['v', 'open_mcp'],
      ['q', 'quit'],
    ]

    const tracker = createLeaderChordTracker({ timeoutMs: 1500 })

    for (const [keyName, expectedAction] of expectedChords) {
      expect(tracker.isPending()).toBe(false)
      const armed = tracker.step({ name: 'x', ctrl: true })
      expect(armed.leaderPending).toBe(true)
      expect(armed.consumed).toBe(true)
      expect(armed.action).toBeUndefined()
      expect(tracker.isPending()).toBe(true)

      const dispatched = tracker.step({ name: keyName })
      expect(dispatched.action).toBe(expectedAction)
      expect(dispatched.leaderPending).toBe(false)
      expect(dispatched.consumed).toBe(true)
      expect(tracker.isPending()).toBe(false)
    }

    tracker.dispose()
  })

  it('cancels pending leader state on Escape and clears timer callbacks', () => {
    vi.useFakeTimers()
    const onTimeout = vi.fn()
    const tracker = createLeaderChordTracker({ timeoutMs: 500, onTimeout })

    const armed = tracker.step({ name: 'x', ctrl: true })
    expect(armed.leaderPending).toBe(true)
    expect(tracker.isPending()).toBe(true)

    const cancelled = tracker.step({ name: 'escape' })
    expect(cancelled.leaderPending).toBe(false)
    expect(cancelled.action).toBeUndefined()
    expect(cancelled.consumed).toBe(true)
    expect(tracker.isPending()).toBe(false)

    vi.advanceTimersByTime(1000)
    expect(onTimeout).not.toHaveBeenCalled()
    tracker.dispose()
  })

  it('cancels leaderPending and invokes onTimeout when timeoutMs elapses', () => {
    vi.useFakeTimers()
    const onTimeout = vi.fn()
    const tracker = createLeaderChordTracker({ timeoutMs: 600, onTimeout })

    tracker.step({ name: 'x', ctrl: true })
    expect(tracker.isPending()).toBe(true)

    vi.advanceTimersByTime(599)
    expect(tracker.isPending()).toBe(true)
    expect(onTimeout).not.toHaveBeenCalled()

    vi.advanceTimersByTime(2)
    expect(tracker.isPending()).toBe(false)
    expect(onTimeout).toHaveBeenCalledTimes(1)

    tracker.dispose()
  })

  it('dispatches direct Ctrl+P, Ctrl+O, Ctrl+C, Escape, and Alt+Return shortcuts without leader prefix', () => {
    const tracker = createLeaderChordTracker()

    const paletteStep = tracker.step({ name: 'p', ctrl: true })
    expect(paletteStep).toEqual({
      leaderPending: false,
      action: 'open_palette',
      consumed: true,
    })

    const sessionsStep = tracker.step({ name: 'o', ctrl: true })
    expect(sessionsStep).toEqual({
      leaderPending: false,
      action: 'open_sessions',
      consumed: true,
    })

    const quitStep = tracker.step({ name: 'c', ctrl: true })
    expect(quitStep).toEqual({
      leaderPending: false,
      action: 'quit',
      consumed: true,
    })

    const cancelStep = tracker.step({ name: 'escape' })
    expect(cancelStep).toEqual({
      leaderPending: false,
      action: 'cancel_turn',
      consumed: false,
    })

    const steerStep = tracker.step({ name: 'return', meta: true })
    expect(steerStep).toEqual({
      leaderPending: false,
      action: 'steer',
      consumed: false,
    })

    const plainCharStep = tracker.step({ name: 'a' })
    expect(plainCharStep.leaderPending).toBe(false)
    expect(plainCharStep.action).toBeUndefined()
    expect(plainCharStep.consumed).toBe(false)

    tracker.dispose()
  })
})

describe('headless OpenTUI rendering and keyboard propagation', () => {
  it('renders 2-column layout at >= 120 cols, collapses sidebar at 100x30 and 80x24 by default, honors explicit sidebarMinColumns=100 override, toggles themeMode on Ctrl+X d, dispatches Ctrl+X u/i/v, and orders Escape popup dismissal before cancelActiveTurn', async () => {
    expect(DEFAULT_SIDEBAR_MIN_COLUMNS).toBe(120)
    const { bridge, setState, cancelActiveTurnSpy } = createReactiveTestBridge()
    const onRequestQuit = vi.fn()
    const initialAdaptation: TerminalAdaptationState = {
      isInteractiveTty: true,
      isSshSession: false,
      columns: 120,
      rows: 36,
      layoutMode: 'two-column',
      sidebarMinColumns: DEFAULT_SIDEBAR_MIN_COLUMNS,
    }

    const setup = await createTestRenderer({ width: 120, height: 36, kittyKeyboard: true })
    try {
      await render(
        () =>
          DshOpenCodeApp({
            bridge,
            initialAdaptation,
            onRequestQuit,
          }),
        setup.renderer,
      )
      await setup.flush()
      await setup.renderOnce()

      const wideFrame = setup.captureCharFrame()
      expect(wideFrame).toContain('Inspect layout behavior')
      expect(wideFrame).toContain('新会话')
      expect(wideFrame).toContain('0 令牌 · 0%')
      expect(wideFrame).not.toContain('Projections (')

      // Under default sidebarMinColumns=120, 100x30 collapses the sidebar
      setup.resize(100, 30)
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).not.toContain('新会话')

      // Ctrl+X u opens status (Context & Telemetry Inspector), Esc closes
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush()
      setup.mockInput.pressKey('u')
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('status')
      expect(setup.captureCharFrame()).toContain('工作区与会话状态概览')
      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('none')

      // Ctrl+X i opens image-preview, Esc closes
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush()
      setup.mockInput.pressKey('i')
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('image-preview')
      expect(setup.captureCharFrame()).toContain('终端图像预览')
      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('none')

      // Ctrl+X v opens mcp, Esc closes
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush()
      setup.mockInput.pressKey('v')
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('mcp')
      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('none')

      setup.resize(80, 24)
      await setup.flush()
      await setup.renderOnce()

      const narrowFrame = setup.captureCharFrame()
      expect(narrowFrame).toContain('Inspect layout behavior')
      expect(narrowFrame).not.toContain('新会话')
      expect(narrowFrame).not.toContain('Projections (')

      expect(bridge.state.themeMode).toBe('dark')
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush()
      setup.mockInput.pressKey('d')
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.themeMode).toBe('light')

      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush()
      setup.mockInput.pressKey('d')
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.themeMode).toBe('dark')

      setState('agentStatus', 'running')
      await setup.flush()
      await setup.renderOnce()

      await setup.mockInput.typeText('/co')
      await setup.flush()
      await setup.renderOnce()

      const popupOpenFrame = setup.captureCharFrame()
      expect(popupOpenFrame).not.toContain('斜杠 /命令匹配')
      expect(popupOpenFrame).toContain('/compact')
      expect(popupOpenFrame).toContain('压缩当前会话上下文')

      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()

      const popupClosedFrame = setup.captureCharFrame()
      expect(popupClosedFrame).not.toContain('/compact')
      expect(popupClosedFrame).not.toContain('压缩当前会话上下文')
      expect(popupClosedFrame).toContain('/co')
      expect(cancelActiveTurnSpy).not.toHaveBeenCalled()

      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      expect(cancelActiveTurnSpy).toHaveBeenCalledTimes(1)
    } finally {
      await setup.dispose()
    }

    // Verify explicit sidebarMinColumns: 100 override renders sidebar at 100x30
    const overrideBridge = createReactiveTestBridge().bridge
    const overrideSetup = await createTestRenderer({ width: 100, height: 30, kittyKeyboard: true })
    try {
      await render(
        () =>
          DshOpenCodeApp({
            bridge: overrideBridge,
            initialAdaptation: {
              isInteractiveTty: true,
              isSshSession: false,
              columns: 100,
              rows: 30,
              layoutMode: 'two-column',
              sidebarMinColumns: 100,
            },
            config: { sidebarMinColumns: 100 },
            onRequestQuit: vi.fn(),
          }),
        overrideSetup.renderer,
      )
      await overrideSetup.flush()
      await overrideSetup.renderOnce()
      expect(overrideSetup.captureCharFrame()).toContain('新会话')
    } finally {
      await overrideSetup.dispose()
    }
  })

  it('submits non-empty prompt input directly in steer mode on Alt+Enter without outer listener interception', async () => {
    const { bridge, submitInputSpy } = createReactiveTestBridge({
      agentStatus: 'running',
    })
    const onRequestQuit = vi.fn()
    const initialAdaptation: TerminalAdaptationState = {
      isInteractiveTty: true,
      isSshSession: false,
      columns: 120,
      rows: 32,
      layoutMode: 'two-column',
      sidebarMinColumns: 120,
    }

    const setup = await createTestRenderer({ width: 120, height: 32, kittyKeyboard: true })
    try {
      await render(
        () =>
          DshOpenCodeApp({
            bridge,
            initialAdaptation,
            config: { defaultSubmitMode: 'followup', sidebarMinColumns: 120 },
            onRequestQuit,
          }),
        setup.renderer,
      )
      await setup.flush()
      await setup.renderOnce()

      await setup.mockInput.typeText('Check edge cases before writing files')
      await setup.flush()
      await setup.renderOnce()

      expect(setup.captureCharFrame()).toContain('Check edge cases before writing files')

      setup.mockInput.pressEnter({ meta: true })
      await setup.flush()
      await setup.renderOnce()

      expect(submitInputSpy).toHaveBeenCalledTimes(1)
      expect(submitInputSpy).toHaveBeenCalledWith('Check edge cases before writing files', 'steer')
      expect(setup.captureCharFrame()).not.toContain('Check edge cases before writing files')
    } finally {
      await setup.dispose()
    }
  })

  it('renders all 7 modal dialogs in headless frame buffer and completes keyboard responses in ApprovalDialog and UserQuestionDialog', async () => {
    const approvalResolveCallback = vi.fn()
    const questionResolveCallback = vi.fn()
    const questionDismissCallback = vi.fn()

    const {
      bridge,
      setState,
      resolveApprovalSpy,
      resolveUserQuestionSpy,
      dismissUserQuestionSpy,
    } = createReactiveTestBridge({
      pluginConfigs: [
        {
          id: 'entry-tui',
          patchId: 'dsh-opencode-tui',
          pluginName: '@local/dsh-opencode-tui',
          status: 'schema',
          currentValues: { sidebarMinColumns: 120 },
          inheritedValues: {},
          fields: [
            {
              path: ['sidebarMinColumns'],
              key: 'sidebarMinColumns',
              label: 'sidebarMinColumns',
              kind: 'integer',
              required: false,
              defaultValue: 120,
            },
          ],
          limitations: [],
        },
      ],
      recentSessions: [
        {
          sessionId: 'sess-headless-1',
          title: 'Inspect layout behavior',
          cwd: '/workspace/demo',
          createdAt: 1700000000000,
          live: true,
          isCurrent: true,
        },
      ],
      availableModels: [
        {
          provider: 'deepseek',
          model: 'deepseek-chat',
          label: 'deepseek/deepseek-chat',
          isCurrent: true,
        },
        {
          provider: 'deepseek',
          model: 'deepseek-reasoner',
          label: 'deepseek/deepseek-reasoner',
          isCurrent: false,
        },
      ],
    })

    const initialAdaptation: TerminalAdaptationState = {
      isInteractiveTty: true,
      isSshSession: false,
      columns: 120,
      rows: 36,
      layoutMode: 'two-column',
      sidebarMinColumns: 120,
    }

    const setup = await createTestRenderer({ width: 120, height: 36, kittyKeyboard: true })
    try {
      await render(
        () =>
          DshOpenCodeApp({
            bridge,
            initialAdaptation,
            config: { sidebarMinColumns: 120 },
            onRequestQuit: vi.fn(),
          }),
        setup.renderer,
      )
      await setup.flush()
      await setup.renderOnce()

      // 1. ApprovalDialog render and keyboard response
      setState('pendingApprovals', [
        {
          id: 'apr-modal-1',
          toolName: 'bash',
          callId: 'call-bash-1',
          reason: 'Execute database schema check',
          resolve: approvalResolveCallback,
        },
      ])
      await setup.flush()
      await setup.renderOnce()

      const approvalFrame = setup.captureCharFrame()
      expect(approvalFrame).toContain('工具权限审批 · bash')
      expect(approvalFrame).toContain('Execute database schema check')
      expect(approvalFrame).toContain('允许本次')
      expect(approvalFrame).toContain('拒绝')

      setup.mockInput.pressKey('y')
      await setup.flush()
      await setup.renderOnce()

      expect(resolveApprovalSpy).toHaveBeenCalledWith('apr-modal-1', 'allowed-once')
      expect(approvalResolveCallback).toHaveBeenCalledWith('allowed-once')
      expect(setup.captureCharFrame()).not.toContain('工具权限审批 · bash')

      // 2. Inline UserQuestion drawer render and keyboard response (select + submit, then dismiss)
      setState('pendingQuestions', [
        {
          id: 'uq-modal-1',
          items: [
            {
              id: 'q-target',
              question: 'Choose deployment target cluster',
              options: [
                { label: 'staging', description: 'Staging cluster' },
                { label: 'production', description: 'Production cluster' },
              ],
              multiSelect: false,
            },
          ],
          resolve: questionResolveCallback,
          rejectCancel: vi.fn(),
        },
      ])
      await setup.flush()
      await setup.renderOnce()

      const questionFrame = setup.captureCharFrame()
      expect(questionFrame).toContain('补充提问 (1/1)')
      expect(questionFrame).toContain('Choose deployment target cluster')
      expect(questionFrame).toContain('staging')
      expect(questionFrame).toContain('production')

      setup.mockInput.pressArrow('down')
      await setup.flush()
      setup.mockInput.pressKey(' ')
      await setup.flush()
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()

      expect(resolveUserQuestionSpy).toHaveBeenCalledWith('uq-modal-1', {
        answers: [{ id: 'q-target', selected: ['production'] }],
      })
      expect(questionResolveCallback).toHaveBeenCalledWith({
        answers: [{ id: 'q-target', selected: ['production'] }],
      })

      setState('pendingQuestions', [
        {
          id: 'uq-modal-2',
          items: [
            {
              id: 'q-confirm',
              question: 'Confirm rollback plan',
              options: [{ label: 'yes' }, { label: 'no' }],
              multiSelect: false,
            },
          ],
          resolve: vi.fn(),
          rejectCancel: questionDismissCallback,
        },
      ])
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('Confirm rollback plan')

      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()

      expect(dismissUserQuestionSpy).toHaveBeenCalledWith('uq-modal-2')
      expect(questionDismissCallback).toHaveBeenCalledTimes(1)

      // 3. Plugins & Adaptive Settings modal
      setState('activeDialog', 'settings')
      await setup.flush()
      await setup.renderOnce()

      const settingsFrame = setup.captureCharFrame()
      expect(settingsFrame).toContain('@local/dsh-opencode-tui')
      expect(settingsFrame).toContain('sidebarMinColumns')

      // 4. CommandPaletteDialog
      setState('activeDialog', 'palette')
      await setup.flush()
      await setup.renderOnce()

      const paletteFrame = setup.captureCharFrame()
      expect(paletteFrame).toContain('命令面板')
      expect(paletteFrame).toContain('账号与凭证中心')
      await setup.mockInput.typeText('compact')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('/compact')

      // 5. SessionListDialog
      setState('activeDialog', 'sessions')
      await setup.flush()
      await setup.renderOnce()

      const sessionsFrame = setup.captureCharFrame()
      expect(sessionsFrame).toContain('会话列表')
      expect(sessionsFrame).toContain('Inspect layout behavior')

      // 6. ModelPickerDialog
      setState('activeDialog', 'models')
      await setup.flush()
      await setup.renderOnce()

      const modelsFrame = setup.captureCharFrame()
      expect(modelsFrame).toContain('deepseek/deepseek-chat')
      expect(modelsFrame).toContain('deepseek/deepseek-reasoner')

      // 7. ThemePickerDialog
      setState('activeDialog', 'themes')
      await setup.flush()
      await setup.renderOnce()

      const themesFrame = setup.captureCharFrame()
      expect(themesFrame).toContain('OpenCode')
      expect(themesFrame).toContain('Tokyo Night')

      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('none')
    } finally {
      await setup.dispose()
    }
  })
})

describe('Cordis plugin entrypoint, --port CLI flag, and non-TTY guard', () => {
  it('declares expected Cordis metadata, Schemastery Config defaults (sidebarMinColumns=120, callbackPort=0), and idempotent renderer teardown', async () => {
    expect(name).toBe('dsh-opencode-tui')
    expect([...inject].sort()).toEqual(
      [
        'agentDefaultModel',
        'agents',
        'cmdlineArgs',
        'commands',
        'sessionProjections',
        'sessions',
        'tools',
      ].sort(),
    )
    expect(Config).toBeDefined()
    const resolvedDefaults = Config({})
    expect(resolvedDefaults.sidebarMinColumns).toBe(120)
    expect(resolvedDefaults.callbackPort).toBe(0)

    let destroyCount = 0
    const mockRenderer = {
      isDestroyed: false,
      closed: Promise.resolve(),
      stop: vi.fn(),
      destroy() {
        destroyCount += 1
        this.isDestroyed = true
      },
    }

    const runDestroy = destroyCliRendererSafely as (renderer: unknown) => unknown
    await runDestroy(undefined)
    await runDestroy(mockRenderer)
    await runDestroy(mockRenderer)
    expect(destroyCount).toBe(1)
  })

  it('accepts --port <port> CLI flag and invokes appExit(1) cleanly without throwing when process.stdin.isTTY is false', async () => {
    const originalStdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    const originalStdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
    const originalCmdlineStderrWrite = cmdlineInternals.stderr.write

    Object.defineProperty(process.stdin, 'isTTY', {
      value: false,
      configurable: true,
    })
    Object.defineProperty(process.stdout, 'isTTY', {
      value: false,
      configurable: true,
    })
    cmdlineInternals.stderr.write = () => true
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

    try {
      const ctx = new Context()
      const appExitSpy = vi.fn()

      provideCmdline(ctx, {
        args: ['--port', '18923'],
        exit: appExitSpy,
        ready: {
          onReady: (listener) => {
            listener()
            return () => {}
          },
        },
      })

      ctx.provide('agents', {
        create: vi.fn(),
        resume: vi.fn(),
        get: () => undefined,
        list: () => [],
        turnBoundaryOf: () => ({
          openTurnStartSeq: null,
          lastStepStartSeq: null,
          lastStepBoundary: null,
          lastTurn: 0,
        }),
      })
      ctx.provide('sessions', {
        get: () => undefined,
        list: () => [],
      })
      ctx.provide('commands', {
        list: () => [],
        execute: vi.fn(),
      })
      ctx.provide('tools', {
        get: () => undefined,
        getAll: () => [],
      })
      ctx.provide('sessionProjections', {
        getProjections: () => ({ asOfSeq: -1, values: {}, meta: {} }),
        summaryKeys: () => new Set(),
        onChanged: () => () => {},
        onEventChanged: () => () => {},
      })
      ctx.provide('agentDefaultModel', {
        currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
        saveSelection: async () => {},
      })

      expect(() => apply(ctx, { themeName: 'opencode' })).not.toThrow()
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(appExitSpy).toHaveBeenCalledWith(1)
    } finally {
      cmdlineInternals.stderr.write = originalCmdlineStderrWrite
      if (originalStdinDescriptor) {
        Object.defineProperty(process.stdin, 'isTTY', originalStdinDescriptor)
      } else {
        delete (process.stdin as { isTTY?: boolean }).isTTY
      }
      if (originalStdoutDescriptor) {
        Object.defineProperty(process.stdout, 'isTTY', originalStdoutDescriptor)
      } else {
        delete (process.stdout as { isTTY?: boolean }).isTTY
      }
    }
  })
})

describe('width-safe terminal formatters, remaining context summaries, gauge bar, and graphics protocol labels', () => {
  it('measures ASCII, CJK double-width, combining marks, and strips ANSI escapes', () => {
    expect(measureTerminalColumns('abc')).toBe(3)
    expect(measureTerminalColumns('你好世界')).toBe(8)
    expect(measureTerminalColumns('\x1b[31m模型\x1b[0m')).toBe(4)
    expect(measureTerminalColumns('e\u0301')).toBe(1)
    expect(middleEllipsizeText('中文路径测试字符串', 10)).toSatisfy(
      (s: string) => measureTerminalColumns(s) <= 10,
    )
  })

  it('formats context meter summaries, remaining context window strings, 16-cell gauge bars, and graphics protocol labels', () => {
    expect(formatCompactTokenCount(950)).toBe('950')
    expect(formatCompactTokenCount(12_000)).toBe('12k')
    expect(formatCompactTokenCount(109_600)).toBe('109.6k')
    expect(formatCompactTokenCount(1_039_363)).toBe('1.04M')
    expect(formatCompactTokenCount(1_048_576)).toBe('1.05M')
    expect(formatCompactTokenCount(1_250_000)).toBe('1.25M')

    const meter = {
      totalTokens: 18_400,
      contextWindow: 128_000,
      remainingTokens: 109_600,
      percentUsed: 14.4,
      percentRemaining: 85.6,
    }
    expect(formatContextMeterSummary(meter, false)).toBe('18.4k 令牌 · 14%')
    expect(formatContextMeterSummary(meter, true)).toBe('18.4k tokens · 14%')
    expect(formatContextRemainingSummary(meter, false)).toBe('剩余 109.6k / 128k (86%)')
    expect(formatContextRemainingSummary(meter, true)).toBe('109.6k / 128k left (86%)')
    expect(formatContextRemainingSummary({ totalTokens: 2400, percentUsed: 0 }, false)).toBe('')

    expect(buildContextGaugeBar(0, 16)).toBe('░░░░░░░░░░░░░░░░')
    expect(buildContextGaugeBar(50, 16)).toBe('████████░░░░░░░░')
    expect(buildContextGaugeBar(100, 16)).toBe('████████████████')

    expect(formatGraphicsProtocolLabel({ graphicsProtocol: 'kitty' }, false)).toBe('Kitty Graphics')
    expect(formatGraphicsProtocolLabel({ graphicsProtocol: 'kitty' }, true)).toBe('Kitty')
    expect(formatGraphicsProtocolLabel({ graphicsProtocol: 'sixel' }, false)).toBe('Sixel')
    expect(formatGraphicsProtocolLabel({ graphicsProtocol: 'blocks' }, false)).toBe('Half-block 24-bit')
    expect(formatGraphicsProtocolLabel({ graphicsProtocol: 'blocks' }, true)).toBe('Half-block')
    expect(formatGraphicsProtocolLabel({ multiplexer: 'tmux', kittyGraphics: true }, false)).toBe('Half-block 24-bit')
  })

  it('splits long OAuth URLs via wrapFixedWidthLines without losing a single character or overflowing maxCols', () => {
    const longUrl =
      'https://platform.deepseek.com/dsh/authorize?authorize_id=att_2026_pkce_01&client_id=dsh-cli&redirect_uri=http%3A%2F%2F127.0.0.1%3A18923%2Foauth%2Fcallback&code_challenge_method=S256&state=st_9876543210abcdef_pkce_99&theme=dark'
    expect(longUrl.length).toBeGreaterThanOrEqual(220)

    for (const budget of [54, 68, 76]) {
      const lines = wrapFixedWidthLines(longUrl, budget)
      expect(lines.length).toBeGreaterThan(2)
      for (const line of lines) {
        expect(measureTerminalColumns(line)).toBeLessThanOrEqual(budget)
      }
      expect(lines.join('')).toBe(longUrl)
    }
  })

  it('preserves <model> right of / under narrow budgets, POSITIVE_INFINITY, and CJK widths', () => {
    expect(
      formatModelBadgePreservingName(
        'deepseek-official',
        'deepseek-flash',
        Number.POSITIVE_INFINITY,
      ),
    ).toBe('deepseek-official/deepseek-flash')

    // Budget fits model alone (14 cols) but not provider/model (32 cols): drops provider/ first
    const narrowBadge = formatModelBadgePreservingName(
      'deepseek-official',
      'deepseek-flash',
      20,
    )
    expect(narrowBadge).toBe('deepseek-flash')
    expect(narrowBadge).not.toContain('deepseek-official/')

    // Budget smaller than model itself: middle-ellipsizes model to <= budget
    const tinyBadge = formatModelBadgePreservingName(
      'deepseek-official',
      'deepseek-reasoner-v3.2-preview',
      14,
    )
    expect(measureTerminalColumns(tinyBadge)).toBeLessThanOrEqual(14)
    expect(tinyBadge).toContain('...')

    // CJK model label respects 2-column width
    const cjkBadge = formatModelBadgePreservingName('提供商', '深度推理模型', 12)
    expect(cjkBadge).toBe('深度推理模型')
    expect(measureTerminalColumns(cjkBadge)).toBeLessThanOrEqual(12)
  })

  it('normalizes $HOME to ~, strips trailing slashes, and prevents home prefix collisions', () => {
    expect(middleEllipsizePath('/home/alice/projects/dsh-tui/', 40, '/home/alice')).toBe(
      '~/projects/dsh-tui',
    )
    expect(middleEllipsizePath('/home/alice/', 20, '/home/alice')).toBe('~')
    // Prefix collision: /home/alice2 must NOT become ~2
    expect(middleEllipsizePath('/home/alice2/work', 40, '/home/alice')).toBe('/home/alice2/work')
    expect(middleEllipsizePath('/', 10, '/home/alice')).toBe('/')

    const squeezed = middleEllipsizePath(
      '/home/alice/very/long/nested/workspace/directory/project-alpha',
      28,
      '/home/alice',
    )
    expect(squeezed.startsWith('~/...')).toBe(true)
    expect(squeezed).toContain('project-alpha')
    expect(measureTerminalColumns(squeezed)).toBeLessThanOrEqual(28)
  })

  it('maintains measureTerminalColumns(fitSingleLineRow(...)) <= totalColumns across ASCII and CJK budgets', () => {
    const samples: ReadonlyArray<readonly [string, string, number]> = [
      ['对话 · deepseek-flash', 'workspace-write', 78],
      ['终端命令模式 · deepseek-provider-enterprise/deepseek-reasoner-v3.2-preview · high', '命令运行中 · Esc 中断', 78],
      ['/very/long/nested/workspace/directory/project-alpha', '12.5k 令牌 · 19% · Ctrl+P 命令', 78],
      ['中文左侧超长标签测试', '中文右侧状态栏', 24],
      ['left', 'right', 6],
      ['only-left', '', 8],
      ['', 'only-right', 8],
    ]
    for (const [left, right, budget] of samples) {
      const row = fitSingleLineRow(left, right, budget)
      expect(measureTerminalColumns(row)).toBeLessThanOrEqual(budget)
      expect(row).not.toContain('\n')
    }
    expect(fitSingleLineRow('a', 'b', Number.POSITIVE_INFINITY, 2)).toBe('a  b')
    expect(fitSingleLineRow('a', 'b', 0)).toBe('')
  })
})
