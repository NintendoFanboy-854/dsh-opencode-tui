import { createConfigProjector, LOADER_EXPRESSION_SCHEMA } from '@deepseek-ai/dsh-app-boot'
import z from '@deepseek-ai/schemastery'
import { createTestRenderer } from '@opentui/core/testing'
import { render } from '@opentui/solid'
import { createStore } from 'solid-js/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DshOpenCodeApp } from '../src/app.tsx'
import {
  DEFAULT_SIDEBAR_MIN_COLUMNS,
  projectJsonSchemaToFields,
} from '../src/bridge/adaptive-schema.ts'
import {
  completeSlashCommandArgs,
  filterAndRankModels,
  localizeStatusEnum,
  parseModalRouteTarget,
  resolveSlashModalRoute,
  scoreTokenizedModelMatch,
  SLASH_COMMAND_MODAL_ROUTES,
} from '../src/bridge/fleet-bridge.ts'
import { computeL1DrawerBudget } from '../src/components/inline-sheets.tsx'
import { isReadOnlyExplorationTool, splitTailPreservingLines } from '../src/components/tool-cards.tsx'
import { buildReasoningBlockKey, coalesceReadOnlyStreamEntries } from '../src/components/transcript.tsx'
import {
  DEFAULT_LEADER_TIMEOUT_MS,
  dimThemePalette,
  getThemePalette,
  OPENCODE_LIGHT_PALETTE,
  THEME_NAMES,
  wcagContrastRatio,
} from '../src/theme/opencode-theme.ts'
import type {
  ActiveDialogKind,
  CordisTuiBridge,
  DshTuiPluginConfig,
  ModalRouteTarget,
  NormalizedToolCard,
  TerminalAdaptationState,
  ThemeModeName,
  ThemeName,
  TuiStoreState,
} from '../src/types.ts'

type MutableTuiState = {
  -readonly [K in keyof TuiStoreState]: TuiStoreState[K]
}

function makeAdaptation(
  columns: number,
  rows: number,
  sidebarMinColumns = DEFAULT_SIDEBAR_MIN_COLUMNS,
  isSshSession = false,
): TerminalAdaptationState {
  return {
    isInteractiveTty: true,
    isSshSession,
    columns,
    rows,
    layoutMode: columns >= sidebarMinColumns ? 'two-column' : 'single-column',
    sidebarMinColumns,
  }
}

function createV060TestBridge(overrides?: Partial<TuiStoreState>) {
  let toastSeq = 0
  let toastTimer: ReturnType<typeof setTimeout> | undefined

  const [state, setState] = createStore<MutableTuiState>({
    sessionId: 'sess-v060-1',
    cwd: '/workspace/v060-demo',
    agentStatus: 'idle',
    provider: 'deepseek-official',
    model: 'deepseek-chat',
    activeTurn: 1,
    activeStep: 1,
    transcript: [],
    projections: {},
    commands: [
      { name: 'compact', description: 'Compact conversation history' },
      { name: 'model', description: 'Switch model' },
      { name: 'goal', description: 'Manage goal' },
      { name: 'permission', description: 'Switch permission preset' },
    ],
    registeredToolNames: ['bash', 'read', 'grep', 'glob', 'write', 'edit'],
    pendingApprovals: [],
    pendingQuestions: [],
    pluginConfigs: [],
    recentSessions: [
      {
        sessionId: 'sess-v060-1',
        title: 'Primary session',
        cwd: '/workspace/v060-demo',
        createdAt: 1700000000000,
        live: true,
        isCurrent: true,
      },
      {
        sessionId: 'sess-v060-2',
        title: 'Alpha search target',
        cwd: '/workspace/v060-demo',
        createdAt: 1700000001000,
        live: false,
        isCurrent: false,
      },
    ],
    availableModels: [],
    lspAvailable: false,
    lspLabel: 'off',
    activeDialog: 'none',
    activeModalSubview: undefined,
    activeModalItemId: undefined,
    activeModalRoute: null,
    leaderPending: false,
    showReasoning: false,
    sidebarPinnedOpen: true,
    themeName: 'opencode',
    themeMode: 'dark',
    statusMessage: '',
    locale: 'zh-CN',
    sessionTitle: '新会话',
    collaborationMode: 'followup',
    reasoningEffort: null,
    supportedEfforts: [],
    permissionPreset: 'workspace-write',
    activePreset: 'default',
    availablePresets: [],
    contextMeter: { totalTokens: 0, percentUsed: 0 },
    account: {
      status: 'signed-out',
      profile: null,
      wallets: [],
      bonusWallets: [],
      notifications: [],
      chatExportStatus: 'idle',
      attempt: null,
      callbackOrigin: 'http://127.0.0.1:43123',
      webServerOrigin: 'http://127.0.0.1:43123',
      customCallbackOrigin: null,
      browserAutoOpened: false,
      sshTunnelCommand: 'ssh -L 43123:127.0.0.1:43123 user@remote-host',
      authFlows: [],
      activeAuthNotice: null,
      activeAuthPrompt: null,
      apiKeys: [
        { ref: 'DEEPSEEK_API_KEY', label: 'DeepSeek API Key', configured: false, writable: true },
      ],
      connectorAccounts: [],
      signInRequired: false,
      sessionExpired: false,
    },
    fleet: {
      mcpServers: [],
      pluginBundles: [],
      skills: [],
      activeGoal: null,
      todos: [],
      jobs: [],
      subagents: [],
      schedules: [],
      workspaceChanges: [],
      turnOutline: [],
    },
    l1Queue: [],
    activeToast: null,
    inlineErrors: {},
    shellExecutions: [],
    attachedImages: [],
    selectedDiff: null,
    ...overrides,
  })

  const submitInputSpy = vi.fn(async (_rawText: string, _mode?: 'followup' | 'steer') => {})
  const selectModelSpy = vi.fn(async (provider: string, model: string) => setState({ provider, model }))
  const savePluginConfigFieldSpy = vi.fn(
    async (_entryId: string, _fieldPath: readonly string[], _value: unknown) => {},
  )
  const copyToClipboardSpy = vi.fn(async (_text: string, _label?: string) => true)
  const killBackgroundJobSpy = vi.fn(async (jobId: string) => {
    if (state.fleet) {
      setState('fleet', {
        ...state.fleet,
        jobs: state.fleet.jobs.filter((j) => j.jobId !== jobId),
      })
    }
  })
  const manageScheduleTaskSpy = vi.fn(async (action: string, id: string) => {
    if (action === 'delete' && state.fleet) {
      setState('fleet', {
        ...state.fleet,
        schedules: state.fleet.schedules.filter((s) => s.id !== id),
      })
    }
  })

  const applyDialogRoute = (dialog: ActiveDialogKind, subview?: string, itemId?: string): void => {
    const nextSubview = dialog === 'none' ? undefined : subview
    const nextItemId = dialog === 'none' ? undefined : itemId
    const nextRoute: ModalRouteTarget | null =
      dialog === 'none'
        ? null
        : nextSubview !== undefined || nextItemId !== undefined
          ? {
              surface: dialog,
              ...(nextSubview !== undefined ? { subview: nextSubview } : {}),
              ...(nextItemId !== undefined ? { itemId: nextItemId } : {}),
            }
          : null
    setState({
      activeDialog: dialog,
      activeModalSubview: nextSubview,
      activeModalItemId: nextItemId,
      activeModalRoute: nextRoute,
    })
  }

  const pushToastSpy = vi.fn((message: string, durationMs = 2500) => {
    if (toastTimer !== undefined) {
      clearTimeout(toastTimer)
      toastTimer = undefined
    }
    toastSeq += 1
    const id = `toast-${String(toastSeq)}`
    setState('activeToast', {
      id,
      message,
      createdAt: Date.now(),
      durationMs,
      expiresAt: Date.now() + durationMs,
    })
    if (durationMs > 0) {
      toastTimer = setTimeout(() => {
        if (state.activeToast?.id === id) {
          setState('activeToast', null)
        }
      }, durationMs)
    }
  })

  const bridge: CordisTuiBridge = {
    state,
    submitInput: submitInputSpy,
    cancelActiveTurn: vi.fn(() => {}),
    selectModel: selectModelSpy,
    refreshAvailableModels: vi.fn(async () => state.availableModels),
    refreshSessions: vi.fn(async () => state.recentSessions),
    switchSession: vi.fn(async (id: string) => setState('sessionId', id)),
    createNewSession: vi.fn(async () => setState('sessionId', 'sess-v060-new')),
    queryFileMentions: vi.fn(async () => []),
    resolveApproval: vi.fn((id: string, outcome) => {
      const target = state.pendingApprovals.find((a) => a.id === id)
      setState(
        'pendingApprovals',
        state.pendingApprovals.filter((a) => a.id !== id),
      )
      target?.resolve(outcome)
    }),
    resolveUserQuestion: vi.fn((id: string, answer) => {
      const target = state.pendingQuestions.find((q) => q.id === id)
      setState(
        'pendingQuestions',
        state.pendingQuestions.filter((q) => q.id !== id),
      )
      target?.resolve(answer)
    }),
    dismissUserQuestion: vi.fn((id: string) => {
      const target = state.pendingQuestions.find((q) => q.id === id)
      setState(
        'pendingQuestions',
        state.pendingQuestions.filter((q) => q.id !== id),
      )
      target?.rejectCancel()
    }),
    refreshPluginConfigs: vi.fn(async () => {}),
    savePluginConfigField: savePluginConfigFieldSpy,
    setActiveDialog: vi.fn((dialog: ActiveDialogKind, subview?: string, itemId?: string) => {
      applyDialogRoute(dialog, subview, itemId)
    }),
    openModalWithRoute: vi.fn((target: ModalRouteTarget) => {
      applyDialogRoute(target.surface, target.subview, target.itemId)
    }),
    setLeaderPending: vi.fn((pending: boolean) => setState('leaderPending', pending)),
    setTheme: vi.fn((themeName: ThemeName, mode?: ThemeModeName) => {
      setState('themeName', themeName)
      if (mode) setState('themeMode', mode)
    }),
    toggleReasoning: vi.fn(() => setState('showReasoning', (v) => !v)),
    toggleSidebar: vi.fn(() => setState('sidebarPinnedOpen', (v) => !v)),
    toggleThemeMode: vi.fn(() => setState('themeMode', (m) => (m === 'dark' ? 'light' : 'dark'))),
    setCollaborationMode: vi.fn(async (mode) => setState('collaborationMode', mode)),
    pushToast: pushToastSpy,
    dismissToast: vi.fn(() => {
      if (toastTimer !== undefined) {
        clearTimeout(toastTimer)
        toastTimer = undefined
      }
      setState('activeToast', null)
    }),
    copyToClipboard: copyToClipboardSpy,
    setInlineError: vi.fn((scope, message) => {
      setState('inlineErrors', { ...(state.inlineErrors ?? {}), [scope]: message })
    }),
    clearInlineError: vi.fn((scope) => {
      setState('inlineErrors', (prev) => ({ ...(prev ?? {}), [scope]: undefined }))
    }),
    killBackgroundJob: killBackgroundJobSpy,
    manageScheduleTask: manageScheduleTaskSpy,
    dispose: vi.fn(async () => {
      if (toastTimer !== undefined) {
        clearTimeout(toastTimer)
        toastTimer = undefined
      }
    }),
  }

  return {
    bridge,
    setState,
    submitInputSpy,
    selectModelSpy,
    savePluginConfigFieldSpy,
    copyToClipboardSpy,
    killBackgroundJobSpy,
    manageScheduleTaskSpy,
    pushToastSpy,
  }
}

async function mountV060App(
  bridge: CordisTuiBridge,
  width: number,
  height: number,
  options?: {
    isSshSession?: boolean
    onRequestQuit?: () => void
    config?: Partial<DshTuiPluginConfig>
  },
) {
  const setup = await createTestRenderer({
    width,
    height,
    kittyKeyboard: true,
    useMouse: true,
    exitOnCtrlC: false,
  })
  await render(
    () =>
      DshOpenCodeApp({
        bridge,
        initialAdaptation: makeAdaptation(
          width,
          height,
          DEFAULT_SIDEBAR_MIN_COLUMNS,
          Boolean(options?.isSshSession),
        ),
        config: { locale: 'zh-CN', ...options?.config },
        onRequestQuit: options?.onRequestQuit ?? vi.fn(),
      }),
    setup.renderer,
  )
  await setup.flush()
  await setup.renderOnce()
  return setup
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('v0.6.0 Theme & WCAG 2.1 Contrast Contract', () => {
  it('enforces >= 4.5:1 across all 336 readable text pairs, >= 3.0:1 across all 48 fgSubtle pairs, borderModal >= 3.0:1 vs dimmed scrim, and light-mode scrim #f0f0f0', () => {
    const fgTokens = [
      'fgPrimary',
      'fgSecondary',
      'fgMuted',
      'fgAccent',
      'fgSuccess',
      'fgWarning',
      'fgDanger',
    ] as const
    const bgSurfaces = ['bgBase', 'bgPanel', 'bgElevated', 'bgSelected'] as const
    const modes: readonly ThemeModeName[] = ['dark', 'light']

    let readablePairsChecked = 0
    let subtlePairsChecked = 0

    for (const themeName of THEME_NAMES) {
      for (const mode of modes) {
        const palette = getThemePalette(themeName, mode)
        for (const fg of fgTokens) {
          for (const bg of bgSurfaces) {
            const ratio = wcagContrastRatio(palette[fg], palette[bg])
            expect(
              ratio,
              `${themeName}/${mode}: ${fg} (${palette[fg]}) on ${bg} (${palette[bg]})`,
            ).toBeGreaterThanOrEqual(4.5)
            readablePairsChecked += 1
          }
        }

        for (const bg of bgSurfaces) {
          const subtleRatio = wcagContrastRatio(palette.fgSubtle, palette[bg])
          expect(
            subtleRatio,
            `${themeName}/${mode}: fgSubtle (${palette.fgSubtle}) on ${bg} (${palette[bg]})`,
          ).toBeGreaterThanOrEqual(3.0)
          subtlePairsChecked += 1
        }

        const dimmed = dimThemePalette(palette)
        expect(wcagContrastRatio(palette.borderModal, dimmed.bgBase)).toBeGreaterThanOrEqual(3.0)
      }
    }

    expect(readablePairsChecked).toBe(336)
    expect(subtlePairsChecked).toBe(48)
    expect(dimThemePalette(OPENCODE_LIGHT_PALETTE).bgBase).toBe('#f0f0f0')
  })
})

describe('v0.6.0 <SplitTreePicker>, Tokenized Search & 7 Slash Deep Links', () => {
  it('supports interactive multi-token filter, empty-match message, Provider -> Model -> Variant & Effort navigation, dirty Esc guard, and Enter commit in mounted <SplitTreePicker>', async () => {
    const openrouterModels12 = Array.from({ length: 12 }, (_, idx) => {
      if (idx === 0) {
        return {
          provider: 'openrouter',
          providerId: 'openrouter',
          providerLabel: 'OpenRouter',
          model: 'anthropic/claude-3.7-sonnet:thinking',
          modelId: 'anthropic/claude-3.7-sonnet:thinking',
          displayName: 'Claude 3.7 Sonnet:thinking',
          label: 'openrouter/anthropic/claude-3.7-sonnet:thinking',
          variants: ['thinking'],
          effortLevels: ['low', 'medium', 'high'],
          isCurrent: true,
        }
      }
      return {
        provider: 'openrouter',
        providerId: 'openrouter',
        providerLabel: 'OpenRouter',
        model: `model-${String(idx)}`,
        modelId: `model-${String(idx)}`,
        displayName: `Model ${String(idx)}`,
        label: `openrouter/model-${String(idx)}`,
        isCurrent: false,
      }
    })

    const deepseekModels = [
      {
        provider: 'deepseek-official',
        providerId: 'deepseek-official',
        providerLabel: 'DeepSeek API',
        model: 'deepseek-reasoner',
        modelId: 'deepseek-reasoner',
        displayName: 'DeepSeek Reasoner',
        label: 'deepseek-official/deepseek-reasoner',
        variants: ['thinking'],
        effortLevels: ['low', 'medium', 'high'],
        isCurrent: false,
      },
      {
        provider: 'deepseek-official',
        providerId: 'deepseek-official',
        providerLabel: 'DeepSeek API',
        model: 'deepseek-chat',
        modelId: 'deepseek-chat',
        displayName: 'DeepSeek Chat',
        label: 'deepseek-official/deepseek-chat',
        effortLevels: ['low', 'medium', 'high'],
        isCurrent: false,
      },
    ]

    const catalog = [...openrouterModels12, ...deepseekModels]

    const target = catalog[0]!
    expect(scoreTokenizedModelMatch(target, 'openrouter claude think')).toBeGreaterThan(0)
    expect(scoreTokenizedModelMatch(target, 'think claude openrouter')).toBeGreaterThan(0)
    const ranked = filterAndRankModels(catalog, 'openrouter claude think')
    expect(ranked[0]?.model).toBe('anthropic/claude-3.7-sonnet:thinking')

    const { bridge, selectModelSpy, submitInputSpy } = createV060TestBridge({
      activeDialog: 'models',
      reasoningEffort: 'medium',
      availableModels: catalog,
    })
    const setup = await mountV060App(bridge, 120, 36)
    try {
      // Initial frame: orderModelProviders places deepseek-official (rank 1, 2 models) ahead of openrouter (rank 2, 12 models)
      const initialFrame = setup.captureCharFrame()
      expect(initialFrame).toContain('DeepSeek Reasoner')
      expect(initialFrame).toContain('1 / 2')

      // 1. Type multi-token query "openrouter claude think" into mounted <ModalFilterInput>
      const positiveQuery = 'openrouter claude think'
      await setup.mockInput.typeText(positiveQuery)
      await setup.flush()
      await setup.renderOnce()
      const filteredFrame = setup.captureCharFrame()
      expect(filteredFrame).toContain('Claude 3.7 Sonnet:thinking')
      expect(filteredFrame).toContain('1 / 1')
      expect(filteredFrame).not.toContain('Model 1')

      // 2. Clear query and type negative query "nonexistent-xyz-999" -> empty-match message
      for (let i = 0; i < positiveQuery.length; i += 1) {
        setup.mockInput.pressBackspace()
      }
      await setup.flush()
      const negativeQuery = 'nonexistent-xyz-999'
      await setup.mockInput.typeText(negativeQuery)
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('无匹配模型')

      // 3. Clear filter and navigate Provider -> Model -> Variant & Effort panes via Left/Right/Up/Down
      for (let i = 0; i < negativeQuery.length; i += 1) {
        setup.mockInput.pressBackspace()
      }
      await setup.flush()
      await setup.renderOnce()

      // Move Left to Provider pane -> Down to OpenRouter (2/2 providers) -> Right to Model pane (1/12 models, :thinking) -> Left & Up back to DeepSeek Official -> Right to Model pane
      setup.mockInput.pressArrow('left')
      await setup.flush()
      setup.mockInput.pressArrow('down')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('2 / 2')
      setup.mockInput.pressArrow('right')
      await setup.flush()
      await setup.renderOnce()
      const openRouterFrame = setup.captureCharFrame()
      expect(openRouterFrame).toContain(':thinking')
      expect(openRouterFrame).toContain('1 / 12')

      setup.mockInput.pressArrow('left')
      await setup.flush()
      setup.mockInput.pressArrow('up')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('DeepSeek Reasoner')

      setup.mockInput.pressArrow('right')
      await setup.flush()
      // Step Down to DeepSeek Chat then Up back to DeepSeek Reasoner
      setup.mockInput.pressArrow('down')
      await setup.flush()
      setup.mockInput.pressArrow('up')
      await setup.flush()

      // Move Right to Variant & Effort pane: [0: 变体: thinking, 1: 强度: low, 2: 强度: medium, 3: 强度: high]
      setup.mockInput.pressArrow('right')
      await setup.flush()
      // Select variant 'thinking' via Space
      setup.mockInput.pressKey(' ')
      await setup.flush()
      // Navigate Down 3 times to '强度: high' and select via Space
      setup.mockInput.pressArrow('down')
      setup.mockInput.pressArrow('down')
      setup.mockInput.pressArrow('down')
      await setup.flush()
      setup.mockInput.pressKey(' ')
      await setup.flush()
      await setup.renderOnce()

      // 4. Dirty Esc triggers discard confirmation guard before closing
      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('models')
      expect(setup.captureCharFrame()).toContain('存在未应用的变体/强度调整，确认放弃并关闭吗？')

      // Choose '继续调整' ('n') to preserve pending variant & effort
      setup.mockInput.pressKey('n')
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('models')
      expect(setup.captureCharFrame()).not.toContain('确认放弃并关闭吗？')

      // 5. Enter commits atomic selectModel(provider, model, effort) and closes modal without racing submitInput
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('none')
      expect(selectModelSpy).toHaveBeenCalledWith('deepseek-official', 'deepseek-reasoner:thinking', 'high')
      expect(submitInputSpy).not.toHaveBeenCalledWith('/effort high')
    } finally {
      await setup.dispose()
    }
  })

  it('routes all 7 slash deep-links to tab-body-exclusive subview content and triggers stage-2 PromptBar argument completion via keystrokes', async () => {
    const expectedRoutes: ReadonlyArray<readonly [string, ActiveDialogKind, string]> = [
      ['/schedule', 'tasks', 'schedules'],
      ['/team', 'tasks', 'team'],
      ['/apikey', 'account', 'apikey'],
      ['/market', 'plugins', 'market'],
      ['/timeline', 'sessions', 'timeline'],
      ['/import', 'sessions', 'import'],
      ['/preset', 'models', 'presets'],
    ]

    for (const [cmd, expectedSurface, expectedSubview] of expectedRoutes) {
      const resolved = resolveSlashModalRoute(cmd)
      expect(resolved?.surface).toBe(expectedSurface)
      expect(resolved?.subview).toBe(expectedSubview)
      const key = cmd.slice(1)
      expect(SLASH_COMMAND_MODAL_ROUTES[key]).toBeDefined()
      const parsed = parseModalRouteTarget(`${expectedSurface}:${expectedSubview}`)
      expect(parsed).toEqual({ surface: expectedSurface, subview: expectedSubview })
    }

    expect(completeSlashCommandArgs('goal', '', { locale: 'zh-CN' }).length).toBeGreaterThan(0)
    expect(completeSlashCommandArgs('permission', '', { locale: 'zh-CN' }).length).toBeGreaterThan(0)
    expect(
      completeSlashCommandArgs('model', 'deep', {
        locale: 'zh-CN',
        availableModels: [
          {
            provider: 'deepseek-official',
            model: 'deepseek-chat',
            label: 'deepseek-official/deepseek-chat',
            isCurrent: true,
          },
        ],
      }).length,
    ).toBeGreaterThan(0)
    expect(completeSlashCommandArgs('theme', '', { locale: 'zh-CN' }).length).toBeGreaterThan(0)

    const { bridge } = createV060TestBridge({
      transcript: [
        { kind: 'user', id: 'u1', text: 'Deep link check', timestamp: 1700000000000, mode: 'followup' },
      ],
      fleet: {
        mcpServers: [],
        pluginBundles: [],
        skills: [],
        activeGoal: null,
        todos: [],
        jobs: [],
        subagents: [],
        schedules: [
          {
            id: 'sched-deep-1',
            title: 'cron-nightly-audit',
            prompt: 'run audit',
            kind: 'cron',
            status: 'active',
            scheduledAt: '0 3 * * *',
          },
        ],
        workspaceChanges: [],
        turnOutline: [
          {
            turn: 1,
            seq: 2,
            prompt: 'Deep link turn outline prompt',
            response: 'Verified response',
          },
        ],
      },
    })
    const setup = await mountV060App(bridge, 120, 36)
    try {
      // 1. Stage-2 argument completion via PromptBar keystrokes: '/' -> 'g' -> 'o' -> 'a' -> 'l' -> Tab
      for (const ch of ['/', 'g', 'o', 'a', 'l']) {
        await setup.mockInput.typeText(ch)
      }
      await setup.flush()
      setup.mockInput.pressTab()
      await setup.flush()
      await setup.renderOnce()
      const goalStage2Frame = setup.captureCharFrame()
      expect(goalStage2Frame).toContain('/goal ')
      expect(goalStage2Frame).toContain('暂停当前会话目标自动推进')
      expect(goalStage2Frame).toContain('edit <新目标>')

      // Clear draft via Ctrl+C and test '/permission' -> Tab stage-2 argument suggestions
      setup.mockInput.pressKey('c', { ctrl: true })
      await setup.flush()
      await setup.mockInput.typeText('/permission')
      await setup.flush()
      setup.mockInput.pressTab()
      await setup.flush()
      await setup.renderOnce()
      const permStage2Frame = setup.captureCharFrame()
      expect(permStage2Frame).toContain('/permission ')
      expect(permStage2Frame).toContain('工作区读写沙箱，越界或高风险操作需审批 · 当前使用')
      expect(permStage2Frame).toContain('完全读写与命令访问权限，免除审批弹窗')

      setup.mockInput.pressKey('c', { ctrl: true })
      await setup.flush()
      await setup.renderOnce()

      // 2. Non-tautological 7 slash deep-links: assert activeDialog + activeModalSubview + tab-body-exclusive strings
      const deepLinkCases: ReadonlyArray<{
        readonly cmd: string
        readonly dialog: ActiveDialogKind
        readonly subview: string
        readonly bodyExclusiveMarker: string
        readonly defaultTabOnlyMarker: string
      }> = [
        {
          cmd: '/schedule',
          dialog: 'tasks',
          subview: 'schedules',
          bodyExclusiveMarker: 'cron-nightly-audit · 0 3 * * *',
          defaultTabOnlyMarker: '当前会话未设置活动目标',
        },
        {
          cmd: '/team',
          dialog: 'tasks',
          subview: 'team',
          bodyExclusiveMarker: '协作看板暂无共享任务条目',
          defaultTabOnlyMarker: '当前会话未设置活动目标',
        },
        {
          cmd: '/apikey',
          dialog: 'account',
          subview: 'apikey',
          bodyExclusiveMarker: '输入全程以圆点掩码保护',
          defaultTabOnlyMarker: '使用 DeepSeek 官方账号登录（推荐）',
        },
        {
          cmd: '/market',
          dialog: 'plugins',
          subview: 'market',
          bodyExclusiveMarker: '搜索插件市场包名、标题或关键词',
          defaultTabOnlyMarker: '当前未读取到插件包列表',
        },
        {
          cmd: '/timeline',
          dialog: 'sessions',
          subview: 'timeline',
          bodyExclusiveMarker: '#1 Deep link turn outline prompt',
          defaultTabOnlyMarker: '+ 新建会话',
        },
        {
          cmd: '/import',
          dialog: 'sessions',
          subview: 'import',
          bodyExclusiveMarker: '/path/to/deepseek-conversations.json',
          defaultTabOnlyMarker: '+ 新建会话',
        },
        {
          cmd: '/preset',
          dialog: 'models',
          subview: 'presets',
          bodyExclusiveMarker: '权限预设: danger-full-access',
          defaultTabOnlyMarker: '变体与强度',
        },
      ]

      for (const tc of deepLinkCases) {
        await setup.mockInput.typeText(tc.cmd)
        await setup.flush()
        setup.mockInput.pressEnter()
        await setup.flush()
        await setup.renderOnce()

        expect(bridge.state.activeDialog, `activeDialog for ${tc.cmd}`).toBe(tc.dialog)
        expect(bridge.state.activeModalSubview, `activeModalSubview for ${tc.cmd}`).toBe(tc.subview)
        const modalFrame = setup.captureCharFrame()
        expect(modalFrame, `body-exclusive content for ${tc.cmd}`).toContain(tc.bodyExclusiveMarker)
        expect(modalFrame, `default tab must not render for ${tc.cmd}`).not.toContain(
          tc.defaultTabOnlyMarker,
        )

        setup.mockInput.pressEscape()
        await setup.flush()
        await setup.renderOnce()
        expect(bridge.state.activeDialog).toBe('none')
      }
    } finally {
      await setup.dispose()
    }
  })
})

describe('v0.6.0 Transcript Coalescing, Scoped Reasoning & Tail-Preserving BlockTool', () => {
  const makeReadCard = (i: number): NormalizedToolCard => ({
    callId: `c-ro-${String(i)}`,
    toolName: i % 2 === 0 ? 'read' : 'grep',
    turn: 1,
    step: i,
    status: 'completed',
    rawArguments: `{"path":"src/file-${String(i)}.ts"}`,
    parsedArguments: { path: `src/file-${String(i)}.ts` },
    callView: { card: 'generic', title: 'read' },
    resultView: {
      card: 'read',
      path: `src/file-${String(i)}.ts`,
      offset: 1,
      totalLines: 10,
      lines: [{ number: 1, text: `line ${String(i)}` }],
    },
    fallbackText: '',
  })

  it('coalesces 12-tool turn read-only runs into <= 22 rows with 2 distinct 只读探索 groups at 120x36, expands ExploreGroupRow inline on click, and scopes reasoning toggle per block unconditionally', async () => {
    const writeCard: NormalizedToolCard = {
      callId: 'c-write-1',
      toolName: 'write',
      turn: 1,
      step: 6,
      status: 'completed',
      rawArguments: '{}',
      callView: {
        card: 'diff',
        title: 'Write src/out.ts',
        diffs: [{ path: 'src/out.ts', oldText: '', newText: 'export const x = 1' }],
      },
      resultView: {
        card: 'diff',
        title: 'Write src/out.ts',
        diffs: [{ path: 'src/out.ts', oldText: '', newText: 'export const x = 1' }],
      },
      fallbackText: '',
    }

    const bashCard: NormalizedToolCard = {
      callId: 'c-bash-1',
      toolName: 'bash',
      turn: 1,
      step: 12,
      status: 'completed',
      rawArguments: '{"command":"npm test"}',
      callView: { card: 'terminal', title: 'bash', description: 'Run npm test' },
      resultView: {
        card: 'terminal',
        exitCode: 0,
        output: 'PASS tests/v060.spec.ts\n12 passed (12)\nDuration: 0.31s',
      },
      fallbackText: '',
    }

    expect(isReadOnlyExplorationTool(makeReadCard(1))).toBe(true)
    expect(isReadOnlyExplorationTool(writeCard)).toBe(false)
    expect(isReadOnlyExplorationTool(bashCard)).toBe(false)

    // Build 12-tool turn: 5 read-only + 1 write + 5 read-only + 1 bash
    const toolItems = [
      ...Array.from({ length: 5 }, (_, i) => ({
        kind: 'tool' as const,
        id: `t-ro-a-${String(i)}`,
        callId: `c-ro-${String(i + 1)}`,
        card: makeReadCard(i + 1),
      })),
      { kind: 'tool' as const, id: 't-write', callId: 'c-write-1', card: writeCard },
      ...Array.from({ length: 5 }, (_, i) => ({
        kind: 'tool' as const,
        id: `t-ro-b-${String(i)}`,
        callId: `c-ro-${String(i + 7)}`,
        card: makeReadCard(i + 7),
      })),
      { kind: 'tool' as const, id: 't-bash', callId: 'c-bash-1', card: bashCard },
    ]
    const streamEntries = toolItems.map((item) => ({
      entryKind: 'transcript' as const,
      key: item.id,
      item,
    }))
    const coalesced = coalesceReadOnlyStreamEntries(streamEntries, 3)
    expect(coalesced.filter((e) => e.entryKind === 'explore-group')).toHaveLength(2)
    expect(coalesced).toHaveLength(4)

    expect(buildReasoningBlockKey({ id: 'a1', turn: 1 })).toBe('turn-1:a1')
    expect(buildReasoningBlockKey({ id: 'a2', turn: 2 })).toBe('turn-2:a2')
    expect(buildReasoningBlockKey({ id: 'b1', messageId: 'msg-42', turn: 2 })).toBe('msg-42:b1')

    const { bridge } = createV060TestBridge({
      showReasoning: false,
      transcript: [
        { kind: 'user', id: 'u1', text: 'Run 12-tool turn', timestamp: 1700000000000, mode: 'followup' },
        {
          kind: 'assistant',
          id: 'a1',
          turn: 1,
          step: 1,
          reasoning: 'UNIQUE_REASONING_TURN_ONE',
          text: 'Turn 1 done',
          streaming: false,
        },
        ...toolItems,
        {
          kind: 'assistant',
          id: 'a2',
          turn: 2,
          step: 1,
          reasoning: 'UNIQUE_REASONING_TURN_TWO',
          text: 'Turn 2 done',
          streaming: false,
        },
      ],
    })

    // Mount at true 120x36 (matching the test contract)
    const setup = await mountV060App(bridge, 120, 36)
    try {
      const frame = setup.captureCharFrame()
      // Main transcript column sits left of the 36-col right sidebar (cols 0..82)
      const mainLines = frame.replace(/\n$/, '').split('\n').map((line) => line.slice(0, 82))

      // 1. Verify two distinct 只读探索 rows separated by Write card and followed by bash card
      const exploreRows = mainLines
        .map((line, idx) => (line.includes('只读探索 · 5 项工具调用 · 点击展开') ? idx : -1))
        .filter((idx) => idx >= 0)
      expect(exploreRows).toHaveLength(2)

      const writeRowY = mainLines.findIndex((line) => line.includes('Write src/out.ts'))
      const bashRowY = mainLines.findIndex((line) => line.includes('$ bash'))
      expect(writeRowY).toBeGreaterThan(exploreRows[0]!)
      expect(exploreRows[1]!).toBeGreaterThan(writeRowY)
      expect(bashRowY).toBeGreaterThan(exploreRows[1]!)

      // 2. Verify total non-empty transcript tool/explore lines <= 22 at 120x36
      const turn1DoneY = mainLines.findIndex((line) => line.includes('Turn 1 done'))
      const reasoningRows = mainLines
        .map((line, idx) => (line.includes('思考过程') ? idx : -1))
        .filter((idx) => idx >= 0)
      expect(reasoningRows).toHaveLength(2)
      expect(turn1DoneY).toBeGreaterThanOrEqual(0)

      const toolRegionLines = mainLines
        .slice(turn1DoneY + 1, reasoningRows[1]!)
        .filter((line) => line.trim().length > 0)
      expect(toolRegionLines.length).toBeGreaterThan(0)
      expect(toolRegionLines.length).toBeLessThanOrEqual(22)

      // 3. Unconditional scoped reasoning toggle on block 1 (zero silent if-skip)
      const reasoningRowY = reasoningRows[0]!
      expect(reasoningRowY).toBeGreaterThanOrEqual(0)
      await setup.mockMouse.click(8, reasoningRowY)
      await setup.flush()
      await setup.renderOnce()
      const toggledFrame = setup.captureCharFrame()
      expect(toggledFrame).toContain('UNIQUE_REASONING_TURN_ONE')
      expect(toggledFrame).not.toContain('UNIQUE_REASONING_TURN_TWO')

      // 4. Click first ExploreGroupRow to expand inline while group 2 remains collapsed
      const toggledMainLines = toggledFrame
        .replace(/\n$/, '')
        .split('\n')
        .map((line) => line.slice(0, 82))
      const firstExploreY = toggledMainLines.findIndex((line) =>
        line.includes('只读探索 · 5 项工具调用 · 点击展开'),
      )
      expect(firstExploreY).toBeGreaterThanOrEqual(0)
      await setup.mockMouse.click(8, firstExploreY)
      await setup.flush()
      await setup.renderOnce()

      const expandedFrame = setup.captureCharFrame()
      expect(expandedFrame).toContain('只读探索 · 5 项工具调用 · 点击收起')
      expect(expandedFrame).toContain('只读探索 · 5 项工具调用 · 点击展开')
      expect(expandedFrame).toContain('src/file-1.ts')
      expect(expandedFrame).toContain('src/file-5.ts')
      expect(expandedFrame).not.toContain('src/file-7.ts')
    } finally {
      await setup.dispose()
    }
  })

  it('enforces < 3 vs >= 3 read-only coalescing boundaries and exact 20-line vs 21-line splitTailPreservingLines boundaries', async () => {
    // 1. Read-only coalescing threshold boundaries: 1 and 2 tools NOT coalesced; 3 tools coalesced
    const makeStream = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        entryKind: 'transcript' as const,
        key: `ro-${String(i + 1)}`,
        item: {
          kind: 'tool' as const,
          id: `ro-${String(i + 1)}`,
          callId: `c-ro-${String(i + 1)}`,
          card: makeReadCard(i + 1),
        },
      }))

    const oneTool = coalesceReadOnlyStreamEntries(makeStream(1))
    expect(oneTool).toHaveLength(1)
    expect(oneTool.every((e) => e.entryKind === 'transcript')).toBe(true)

    const twoTools = coalesceReadOnlyStreamEntries(makeStream(2))
    expect(twoTools).toHaveLength(2)
    expect(twoTools.every((e) => e.entryKind === 'transcript')).toBe(true)

    const threeTools = coalesceReadOnlyStreamEntries(makeStream(3))
    expect(threeTools).toHaveLength(1)
    expect(threeTools[0]?.entryKind).toBe('explore-group')

    // 2. splitTailPreservingLines exact 20-line (un-truncated) vs 21-line (3 head + 4 omitted + 14 tail) boundary
    const lines20 = Array.from({ length: 20 }, (_, i) => `LINE_${String(i + 1).padStart(2, '0')}`)
    const preview20 = splitTailPreservingLines(lines20.join('\n'))
    expect(preview20.totalLines).toBe(20)
    expect(preview20.omittedCount).toBe(0)
    expect(preview20.headLines).toHaveLength(20)
    expect(preview20.tailLines).toHaveLength(0)

    const lines21 = Array.from({ length: 21 }, (_, i) => `LINE_${String(i + 1).padStart(2, '0')}`)
    const preview21 = splitTailPreservingLines(lines21.join('\n'))
    expect(preview21.totalLines).toBe(21)
    expect(preview21.omittedCount).toBe(4)
    expect(preview21.headLines).toEqual(['LINE_01', 'LINE_02', 'LINE_03'])
    expect(preview21.tailLines).toHaveLength(14)
    expect(preview21.tailLines[0]).toBe('LINE_08')
    expect(preview21.tailLines[13]).toBe('LINE_21')

    // 3. Mounted 120x36 verification for 2 read-only tools (uncoalesced) + 20-line vs 21-line bash BlockTool
    const { bridge, setState } = createV060TestBridge({
      transcript: [
        { kind: 'user', id: 'u-b', text: 'Boundary check', timestamp: 1700000000000, mode: 'followup' },
        { kind: 'tool', id: 'ro-1', callId: 'c-ro-1', card: makeReadCard(1) },
        { kind: 'tool', id: 'ro-2', callId: 'c-ro-2', card: makeReadCard(2) },
        {
          kind: 'tool',
          id: 't-bash-20',
          callId: 'c-bash-20',
          card: {
            callId: 'c-bash-20',
            toolName: 'bash',
            turn: 1,
            step: 3,
            status: 'completed',
            rawArguments: '{"command":"echo 20"}',
            callView: { card: 'terminal', title: 'bash' },
            resultView: { card: 'terminal', exitCode: 0, output: lines20.join('\n') },
            fallbackText: '',
          },
        },
      ],
    })

    const setup = await mountV060App(bridge, 120, 36)
    try {
      const frame20 = setup.captureCharFrame()
      expect(frame20).not.toContain('只读探索')
      expect(frame20).toContain('src/file-1.ts')
      expect(frame20).toContain('src/file-2.ts')
      expect(frame20).toContain('LINE_05')
      expect(frame20).toContain('LINE_20')
      expect(frame20).not.toContain('省略')

      // Switch to 3 read-only tools + 21-line bash output -> coalesces & truncates middle 4 lines
      setState('transcript', [
        { kind: 'user', id: 'u-b2', text: 'Boundary 21', timestamp: 1700000000000, mode: 'followup' },
        { kind: 'tool', id: 'ro-1', callId: 'c-ro-1', card: makeReadCard(1) },
        { kind: 'tool', id: 'ro-2', callId: 'c-ro-2', card: makeReadCard(2) },
        { kind: 'tool', id: 'ro-3', callId: 'c-ro-3', card: makeReadCard(3) },
        {
          kind: 'tool',
          id: 't-bash-21',
          callId: 'c-bash-21',
          card: {
            callId: 'c-bash-21',
            toolName: 'bash',
            turn: 1,
            step: 4,
            status: 'completed',
            rawArguments: '{"command":"echo 21"}',
            callView: { card: 'terminal', title: 'bash' },
            resultView: { card: 'terminal', exitCode: 0, output: lines21.join('\n') },
            fallbackText: '',
          },
        },
      ])
      await setup.flush()
      await setup.renderOnce()

      const frame21 = setup.captureCharFrame()
      expect(frame21).toContain('只读探索 · 3 项工具调用')
      expect(frame21).toContain('LINE_01')
      expect(frame21).toContain('LINE_03')
      expect(frame21).toContain('省略 4 行')
      expect(frame21).toContain('LINE_08')
      expect(frame21).toContain('LINE_21')
      expect(frame21).not.toContain('LINE_05')
    } finally {
      await setup.dispose()
    }
  })
})

describe('v0.6.0 Vertical Conservation (80x24 L1) & 120x28 4-Mode Drawer', () => {
  it('conserves H_transcript >= 6 at 80x24 with >= 10-line transcript and 25-line plan-review, and actually scrolls plan-review downward on Ctrl+D and upward on Ctrl+U', async () => {
    const budget80x24 = computeL1DrawerBudget(24, 2, 0, 5)
    expect(budget80x24.transcriptRows).toBeGreaterThanOrEqual(6)
    expect(budget80x24.maxDrawerRows).toBeLessThanOrEqual(11)

    const onRequestQuit = vi.fn()
    const multiLineTranscriptText = Array.from(
      { length: 12 },
      (_, i) => `TRANSCRIPT_ROW_${String(i + 1).padStart(2, '0')}`,
    ).join('\n')

    const { bridge, setState } = createV060TestBridge({
      transcript: [
        { kind: 'user', id: 'u1', text: 'Review 25-line plan at 80x24', timestamp: 1700000000000, mode: 'followup' },
        {
          kind: 'assistant',
          id: 'a1',
          turn: 1,
          step: 1,
          reasoning: '',
          text: multiLineTranscriptText,
          streaming: false,
        },
      ],
      pendingApprovals: [
        {
          id: 'apr-bash-literal',
          toolName: 'bash',
          callId: 'c-bash-apr',
          reason: 'git diff --stat HEAD~1',
          resolve: vi.fn(),
        },
      ],
    })

    const setup = await mountV060App(bridge, 80, 24, { onRequestQuit })
    try {
      const aprFrame = setup.captureCharFrame()
      const aprLines = aprFrame.replace(/\n$/, '').split('\n')
      expect(aprLines).toHaveLength(24)
      expect(aprFrame).toContain('git diff --stat HEAD~1')
      const aprDrawerStart = aprLines.findIndex((line) => line.includes('工具权限审批'))
      expect(aprDrawerStart).toBeGreaterThanOrEqual(6)

      // Switch to 25-line plan-review L1 drawer at 80x24
      const plan25Lines = Array.from(
        { length: 25 },
        (_, i) => `Plan step ${String(i + 1).padStart(2, '0')}: verify height conservation`,
      ).join('\n')

      setState('pendingApprovals', [])
      setState('pendingQuestions', [
        {
          id: 'plan-review',
          items: [
            {
              id: 'plan-review',
              header: 'Architecture Plan',
              question: 'Approve 25-line plan?',
              detail: plan25Lines,
              intent: { kind: 'plan-review', approve: '批准执行' },
              options: [{ label: '批准执行' }, { label: '退回修改' }],
              multiSelect: false,
            },
          ],
          resolve: vi.fn(),
          rejectCancel: vi.fn(),
        },
      ])
      await setup.flush()
      await setup.renderOnce()

      const planFrameInitial = setup.captureCharFrame()
      const planInitialLines = planFrameInitial.replace(/\n$/, '').split('\n')
      const planDrawerHeaderIdx = planInitialLines.findIndex((line) => line.includes('计划审阅'))
      expect(planDrawerHeaderIdx).toBeGreaterThanOrEqual(6)

      // Verify >= 6 visible transcript rows above the plan-review drawer
      const transcriptRowsAboveDrawer = planInitialLines
        .slice(0, planDrawerHeaderIdx)
        .filter((line) => line.includes('TRANSCRIPT_ROW_') || line.includes('Review 25-line plan'))
      expect(transcriptRowsAboveDrawer.length).toBeGreaterThanOrEqual(6)

      // Initial scroll position shows Plan step 01, not Plan step 25
      expect(planFrameInitial).toContain('Plan step 01')
      expect(planFrameInitial).not.toContain('Plan step 25')

      // Press Ctrl+D repeatedly -> scrolls plan-review <scrollbox> down to reveal later plan lines without quitting
      for (let i = 0; i < 12; i += 1) {
        setup.mockInput.pressKey('d', { ctrl: true })
        await setup.flush()
      }
      await setup.renderOnce()
      expect(onRequestQuit).not.toHaveBeenCalled()
      const scrolledDownFrame = setup.captureCharFrame()
      expect(scrolledDownFrame).toContain('Plan step 25')
      expect(scrolledDownFrame).not.toContain('Plan step 01')

      // Press Ctrl+U repeatedly -> scrolls plan-review <scrollbox> back up to Plan step 01
      for (let i = 0; i < 12; i += 1) {
        setup.mockInput.pressKey('u', { ctrl: true })
        await setup.flush()
      }
      await setup.renderOnce()
      expect(onRequestQuit).not.toHaveBeenCalled()
      const scrolledUpFrame = setup.captureCharFrame()
      expect(scrolledUpFrame).toContain('Plan step 01')
      expect(scrolledUpFrame).not.toContain('Plan step 25')
    } finally {
      await setup.dispose()
    }
  })

  it('renders 120x28 4-mode right drawer under heavy vertical overflow (15 todos, 12 subagents, 12 MCP, 15 diffs) with intact header and Alt+1..4 body switching', async () => {
    const { bridge } = createV060TestBridge({
      transcript: [
        { kind: 'user', id: 'u1', text: 'Check 120x28 drawer overflow', timestamp: 1700000000000, mode: 'followup' },
      ],
      fleet: {
        mcpServers: Array.from({ length: 12 }, (_, i) => ({
          name: `mcp-srv-${String(i + 1)}`,
          configured: true,
          state: i % 2 === 0 ? 'connected' : 'connecting',
        })),
        pluginBundles: [],
        skills: [],
        activeGoal: null,
        todos: Array.from({ length: 15 }, (_, i) => ({
          id: `todo-${String(i + 1)}`,
          content: `Overflow todo item ${String(i + 1)}`,
          status: i === 0 ? 'in_progress' : 'pending',
        })),
        jobs: [],
        subagents: Array.from({ length: 12 }, (_, i) => ({
          sessionId: `sub-${String(i + 1)}`,
          name: `worker-${String(i + 1)}`,
          status: i % 2 === 0 ? 'running' : 'idle',
          activeTurn: i % 2 === 0,
        })),
        schedules: [],
        workspaceChanges: Array.from({ length: 15 }, (_, i) => ({
          path: `src/module-${String(i + 1)}.ts`,
          display: `src/module-${String(i + 1)}.ts`,
          added: i + 2,
          deleted: 1,
        })),
        turnOutline: [],
      },
    })

    const setup = await mountV060App(bridge, 120, 28)
    try {
      for (const tabKey of ['1', '2', '3', '4'] as const) {
        setup.mockInput.pressKey(tabKey, { meta: true })
        await setup.flush()
        await setup.renderOnce()
        const frame = setup.captureCharFrame()
        expect(frame).toContain('1 概览')
        expect(frame).toContain('2 Team')
        expect(frame).toContain('3 环境')
        expect(frame).toContain('4 变更')
        expect(frame).toContain('Alt+1..4 切换')
        expect(frame).not.toContain('nected)')

        if (tabKey === '1') {
          expect(frame).toContain('待办')
          expect(frame).toContain('Overflow todo item 1')
        } else if (tabKey === '2') {
          expect(frame).toContain('子代理')
          expect(frame).toContain('worker-1 · 运行中')
        } else if (tabKey === '3') {
          expect(frame).toContain('MCP')
          expect(frame).toContain('mcp-srv-1')
          expect(frame).toContain('已连接')
        } else if (tabKey === '4') {
          expect(frame).toContain('变更文件')
          expect(frame).toContain('src/module-1.ts')
        }
      }
    } finally {
      await setup.dispose()
    }
  })
})

describe('v0.6.0 Key Stack, Nested Schema Editing, Dirty/Destructive Guards & zh-CN Localization', () => {
  it('verifies staged Ctrl+C draft clear, 2-press quit within 2000ms vs >2000ms re-arm, and WhichKeyOverlay 4-group zero-truncation lifecycle with chord & timeout dismissal', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    // Mount 1: Draft clear + 2-press quit within 2000ms + WhichKeyOverlay 4 groups + chord 'm' + leader timeout
    const onRequestQuit1 = vi.fn()
    const { bridge: bridge1 } = createV060TestBridge()
    const setup1 = await mountV060App(bridge1, 120, 36, { onRequestQuit: onRequestQuit1 })
    try {
      await setup1.mockInput.typeText('unsent draft text')
      await setup1.flush()
      await setup1.renderOnce()
      expect(setup1.captureCharFrame()).toContain('unsent draft text')

      // 1st Ctrl+C clears non-empty draft instead of arming quit
      setup1.mockInput.pressKey('c', { ctrl: true })
      await setup1.flush()
      await setup1.renderOnce()
      expect(onRequestQuit1).not.toHaveBeenCalled()
      expect(setup1.captureCharFrame()).not.toContain('unsent draft text')

      // Clear toast so we isolate the empty-draft Ctrl+C quit toast
      bridge1.dismissToast?.()
      await setup1.flush()
      await setup1.renderOnce()

      // WhichKeyOverlay full lifecycle: Ctrl+X -> 4 group headers, zero '...' truncated labels -> chord 'm'
      setup1.mockInput.pressKey('x', { ctrl: true })
      await setup1.flush()
      await setup1.renderOnce()
      expect(bridge1.state.leaderPending).toBe(true)

      const whichKeyFrame = setup1.captureCharFrame()
      const wkLines = whichKeyFrame.replace(/\n$/, '').split('\n')
      const wkHeaderIdx = wkLines.findIndex((line) => line.includes('Ctrl+X 组合快捷键'))
      expect(wkHeaderIdx).toBeGreaterThanOrEqual(0)

      // Inspect all rows inside WhichKeyOverlay box (header + 4-column chord rows)
      const overlayBlock = wkLines.slice(wkHeaderIdx, wkHeaderIdx + 9).map((line) => line.slice(0, 82))
      const overlayText = overlayBlock.join('\n')
      expect(overlayText).toContain('会话')
      expect(overlayText).toContain('模型与模式')
      expect(overlayText).toContain('工作区与扩展')
      expect(overlayText).toContain('视图与系统')
      for (const row of overlayBlock) {
        expect(row, `WhichKeyOverlay row must not middle-truncate with ...: ${row}`).not.toContain('...')
        expect(row, `WhichKeyOverlay row must not truncate with …: ${row}`).not.toContain('…')
      }

      // Execute chord 'm' -> opens 'models' dialog and dismisses WhichKeyOverlay
      setup1.mockInput.pressKey('m')
      await setup1.flush()
      await setup1.renderOnce()
      expect(bridge1.state.leaderPending).toBe(false)
      expect(bridge1.state.activeDialog).toBe('models')
      expect(setup1.captureCharFrame()).not.toContain('Ctrl+X 组合快捷键')

      // Close 'models', press Ctrl+X again, and verify leader timeout auto-dismissal
      setup1.mockInput.pressEscape()
      await setup1.flush()
      await setup1.renderOnce()
      expect(bridge1.state.activeDialog).toBe('none')

      setup1.mockInput.pressKey('x', { ctrl: true })
      await setup1.flush()
      await setup1.renderOnce()
      expect(bridge1.state.leaderPending).toBe(true)

      await vi.advanceTimersByTimeAsync(DEFAULT_LEADER_TIMEOUT_MS + 100)
      await setup1.flush()
      await setup1.renderOnce()
      expect(bridge1.state.leaderPending).toBe(false)
      expect(setup1.captureCharFrame()).not.toContain('Ctrl+X 组合快捷键')

      // Empty idle draft: 1st Ctrl+C shows '再按一次 Ctrl+C 退出' without quitting
      setup1.mockInput.pressKey('c', { ctrl: true })
      await setup1.flush()
      await setup1.renderOnce()
      expect(onRequestQuit1).not.toHaveBeenCalled()
      expect(setup1.captureCharFrame()).toContain('再按一次 Ctrl+C 退出')

      // 2nd Ctrl+C within 2000ms calls onRequestQuit (1 time)
      await vi.advanceTimersByTimeAsync(500)
      setup1.mockInput.pressKey('c', { ctrl: true })
      await setup1.flush()
      await setup1.renderOnce()
      expect(onRequestQuit1).toHaveBeenCalledTimes(1)
    } finally {
      await setup1.dispose()
    }

    // Mount 2: Fresh mount verifying 2nd Ctrl+C after > 2000ms re-arms instead of quitting
    const onRequestQuit2 = vi.fn()
    const { bridge: bridge2 } = createV060TestBridge()
    const setup2 = await mountV060App(bridge2, 120, 36, { onRequestQuit: onRequestQuit2 })
    try {
      setup2.mockInput.pressKey('c', { ctrl: true })
      await setup2.flush()
      await setup2.renderOnce()
      expect(onRequestQuit2).not.toHaveBeenCalled()
      expect(setup2.captureCharFrame()).toContain('再按一次 Ctrl+C 退出')

      // Advance > 2000ms so arming window expires
      await vi.advanceTimersByTimeAsync(2500)
      await setup2.flush()
      await setup2.renderOnce()

      // 2nd Ctrl+C after > 2000ms re-arms instead of quitting
      setup2.mockInput.pressKey('c', { ctrl: true })
      await setup2.flush()
      await setup2.renderOnce()
      expect(onRequestQuit2).not.toHaveBeenCalled()
      expect(setup2.captureCharFrame()).toContain('再按一次 Ctrl+C 退出')

      // Immediate follow-up Ctrl+C within 2000ms now quits
      await vi.advanceTimersByTimeAsync(300)
      setup2.mockInput.pressKey('c', { ctrl: true })
      await setup2.flush()
      await setup2.renderOnce()
      expect(onRequestQuit2).toHaveBeenCalledTimes(1)
    } finally {
      await setup2.dispose()
    }
  })

  it('navigates and saves nested {object} Schemastery fields in PluginsAndSettingsModal, discards single-field edits without closing, and blocks Ctrl+D quit inside dirty L2 modals', async () => {
    const nestedSchema = z.object({
      theme: z.object({
        accent: z.string().default('#7aa2f7').description('Accent color hex'),
        compact: z.boolean().default(false).description('Compact chrome'),
      }),
      retries: z.number().default(3).description('Max retries'),
    })
    const project = await createConfigProjector()
    const projected = project(nestedSchema, 'config')
    const schemaDoc: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $defs: {
        ...projected.definitions,
        loaderExpression: LOADER_EXPRESSION_SCHEMA,
      },
      ...projected.schema,
    }
    const projectedFields = projectJsonSchemaToFields(schemaDoc)

    const onRequestQuit = vi.fn()
    const { bridge, savePluginConfigFieldSpy } = createV060TestBridge({
      pluginConfigs: [
        {
          id: 'plugin-nested-1',
          patchId: 'nested-plugin',
          pluginName: 'nested-plugin',
          status: 'schema',
          currentValues: { theme: { accent: '#7aa2f7', compact: false }, retries: 3 },
          inheritedValues: {},
          fields: projectedFields,
          limitations: [],
        },
      ],
    })

    const setup = await mountV060App(bridge, 120, 36, { onRequestQuit })
    try {
      // 1. Open PluginsAndSettingsModal directly on 'settings' subview
      bridge.openModalWithRoute?.({ surface: 'plugins', subview: 'settings' })
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('nested-plugin')
      expect(setup.captureCharFrame()).toContain('▸ theme')

      // Navigate down into nested object-group '▸ theme' and press Enter to focus its child fields
      setup.mockInput.pressArrow('down')
      await setup.flush()
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('#7aa2f7')

      // Activate child leaf field 'accent', make dirty edit, and test Ctrl+D inside dirty L2 modal
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.mockInput.typeText('ff')
      await setup.flush()
      await setup.renderOnce()

      setup.mockInput.pressKey('d', { ctrl: true })
      await setup.flush()
      await setup.renderOnce()
      expect(onRequestQuit).not.toHaveBeenCalled()
      expect(bridge.state.activeDialog).toBe('plugins')

      // Test single-field Esc discard keeping the modal open
      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('当前字段存在未保存的配置修改')

      setup.mockInput.pressKey('y')
      await setup.flush()
      await setup.renderOnce()
      expect(savePluginConfigFieldSpy).not.toHaveBeenCalled()
      expect(bridge.state.activeDialog).toBe('plugins')

      // Re-activate 'accent', edit to '#ff9e64', and press Enter to save nested ['theme', 'accent']
      setup.mockInput.pressEnter()
      await setup.flush()
      for (let i = 0; i < '#7aa2f7'.length; i += 1) {
        setup.mockInput.pressBackspace()
      }
      await setup.flush()
      await setup.mockInput.typeText('#ff9e64')
      await setup.flush()
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()

      expect(savePluginConfigFieldSpy).toHaveBeenCalledTimes(1)
      expect(savePluginConfigFieldSpy).toHaveBeenCalledWith(
        'plugin-nested-1',
        ['theme', 'accent'],
        '#ff9e64',
      )

      // 2. Also test Ctrl+D inside dirty SessionsModal inline rename (Down to select Primary session -> Ctrl+E rename)
      bridge.setActiveDialog('sessions')
      await setup.flush()
      await setup.renderOnce()
      setup.mockInput.pressArrow('down')
      await setup.flush()
      setup.mockInput.pressKey('e', { ctrl: true })
      await setup.flush()
      await setup.mockInput.typeText('-dirty')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('重命名:')
      expect(setup.captureCharFrame()).toContain('Primary session-dirty')

      setup.mockInput.pressKey('d', { ctrl: true })
      await setup.flush()
      await setup.renderOnce()
      expect(onRequestQuit).not.toHaveBeenCalled()
      expect(bridge.state.activeDialog).toBe('sessions')
      expect(setup.captureCharFrame()).toContain('Primary session-dirty')
    } finally {
      await setup.dispose()
    }
  })

  it('preserves Ctrl+A/E inside SessionsModal filter input and enforces 2-step confirmation on destructive d/Enter', async () => {
    const { bridge, killBackgroundJobSpy, manageScheduleTaskSpy } = createV060TestBridge({
      activeDialog: 'sessions',
      fleet: {
        mcpServers: [],
        pluginBundles: [],
        skills: [],
        activeGoal: null,
        todos: [],
        jobs: [{ jobId: 'job-1', kind: 'bash', label: 'npm run watch', status: 'running', startedAt: 1700000000000 }],
        subagents: [],
        schedules: [{ id: 'sched-1', title: 'nightly', prompt: 'run nightly', kind: 'cron', status: 'active', scheduledAt: '0 0 * * *' }],
        workspaceChanges: [],
        turnOutline: [],
      },
    })

    const setup = await mountV060App(bridge, 120, 60)
    try {
      await setup.mockInput.typeText('abc')
      await setup.flush()
      setup.mockInput.pressKey('a', { ctrl: true })
      await setup.flush()
      await setup.mockInput.typeText('x')
      await setup.flush()
      setup.mockInput.pressKey('e', { ctrl: true })
      await setup.flush()
      await setup.mockInput.typeText('z')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('xabcz')

      bridge.openModalWithRoute?.({ surface: 'tasks', subview: 'schedules' })
      await setup.flush()
      await setup.renderOnce()

      setup.mockInput.pressKey('d')
      await setup.flush()
      await setup.renderOnce()
      expect(manageScheduleTaskSpy).not.toHaveBeenCalled()
      expect(setup.captureCharFrame()).toContain('确认删除定时任务')

      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(manageScheduleTaskSpy).toHaveBeenCalledWith('delete', 'sched-1')

      setup.mockInput.pressEscape()
      await setup.flush()
      bridge.openModalWithRoute?.({ surface: 'tasks', subview: 'jobs' })
      await setup.flush()
      await setup.renderOnce()

      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(killBackgroundJobSpy).not.toHaveBeenCalled()
      expect(setup.captureCharFrame()).toContain('确认终止运行中的任务')
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(killBackgroundJobSpy).toHaveBeenCalledWith('job-1')
    } finally {
      await setup.dispose()
    }
  })

  it('verifies SSH callback paste-mode entry before pressing c, surfaces inlineErrors.account at < 120 cols, clears inlineErrors.permission on !command, and renders localized zh-CN status enums in mounted frames', async () => {
    const enums = [
      'connected',
      'idle',
      'completed',
      'pending',
      'running',
      'active',
      'allow',
      'ask',
      'deny',
      'high',
      'medium',
      'low',
      'seq',
    ] as const
    for (const raw of enums) {
      const localized = localizeStatusEnum(raw, 'zh-CN')
      expect(localized.length).toBeGreaterThan(0)
      expect(localized).not.toBe(raw)
    }

    // 1. Mounted zh-CN frame localization check: connected MCP, running subagent, pending todo/teamTask, high effort, allow permission
    const { bridge: zhBridge } = createV060TestBridge({
      locale: 'zh-CN',
      reasoningEffort: 'high',
      supportedEfforts: ['low', 'medium', 'high'],
      availableModels: [
        {
          id: 'deepseek-official/deepseek-chat',
          provider: 'deepseek-official',
          providerLabel: 'DeepSeek API',
          model: 'deepseek-chat',
          label: 'DeepSeek Chat',
          displayName: 'DeepSeek Chat',
          isCurrent: true,
          effortLevels: ['low', 'medium', 'high'],
          variants: [],
          routable: true,
        },
      ],
      permissionPreset: 'allow',
      transcript: [
        { kind: 'user', id: 'u-zh', text: '验证中文状态本地化', timestamp: 1700000000000, mode: 'followup' },
      ],
      fleet: {
        mcpServers: [{ name: 'local-fs', configured: true, state: 'connected' }],
        pluginBundles: [],
        skills: [],
        activeGoal: null,
        todos: [{ id: 'todo-zh-1', content: '核验待办状态', status: 'pending' }],
        jobs: [],
        subagents: [{ sessionId: 'sub-zh-1', name: 'worker-zh', status: 'running', activeTurn: true }],
        teamTasks: [
          {
            id: 'team-zh-1',
            revision: 1,
            subject: '核验团队任务',
            status: 'pending',
            blockedBy: [],
            writeScopes: [],
            description: '',
            ready: true,
          },
        ],
        schedules: [],
        workspaceChanges: [],
        turnOutline: [],
      },
    })
    const zhSetup = await mountV060App(zhBridge, 120, 36)
    try {
      // Sidebar Tab 2 (Team): running subagent & pending teamTask render localized Chinese with zero raw leaks
      zhSetup.mockInput.pressKey('2', { meta: true })
      await zhSetup.flush()
      await zhSetup.renderOnce()
      const teamSidebarFrame = zhSetup.captureCharFrame()
      expect(teamSidebarFrame).toContain('worker-zh · 运行中')
      expect(teamSidebarFrame).toContain('核验团队任务 · 待处理')
      expect(teamSidebarFrame).not.toMatch(/\brunning\b/i)
      expect(teamSidebarFrame).not.toMatch(/\bpending\b/i)

      // Sidebar Tab 3 (Env): connected MCP server renders '已连接' with zero raw 'connected'
      zhSetup.mockInput.pressKey('3', { meta: true })
      await zhSetup.flush()
      await zhSetup.renderOnce()
      const envSidebarFrame = zhSetup.captureCharFrame()
      expect(envSidebarFrame).toContain('local-fs')
      expect(envSidebarFrame).toContain('已连接')
      expect(envSidebarFrame).not.toMatch(/\bconnected\b/i)

      // Stage-2 PromptBar completion renders localized 'high (高)' and 'allow (允许)'
      await zhSetup.mockInput.typeText('/effort ')
      await zhSetup.flush()
      await zhSetup.renderOnce()
      expect(zhSetup.captureCharFrame()).toContain('high (高)')
      expect(zhSetup.captureCharFrame()).toContain('推理强度：高 · 当前强度')

      zhSetup.mockInput.pressKey('c', { ctrl: true })
      await zhSetup.flush()
      await zhSetup.mockInput.typeText('/permission ')
      await zhSetup.flush()
      await zhSetup.renderOnce()
      expect(zhSetup.captureCharFrame()).toContain('allow (允许)')

      zhSetup.mockInput.pressKey('c', { ctrl: true })
      await zhSetup.flush()

      // Tasks modal (goals tab): pending todo renders '待处理' with zero raw 'pending'
      zhBridge.setActiveDialog('tasks')
      await zhSetup.flush()
      await zhSetup.renderOnce()
      const tasksModalFrame = zhSetup.captureCharFrame()
      expect(tasksModalFrame).toContain('核验待办状态')
      expect(tasksModalFrame).toContain('待处理')
      expect(tasksModalFrame).not.toMatch(/\bpending\b/i)
    } finally {
      await zhSetup.dispose()
    }

    // 2. AccountCenterModal SSH empty callback paste-mode verification
    const sshAuthorizeUrl = 'https://platform.deepseek.com/dsh/authorize?x=1'
    const { bridge: sshBridge, copyToClipboardSpy } = createV060TestBridge({
      activeDialog: 'account',
      account: {
        status: 'signed-out',
        profile: null,
        wallets: [],
        bonusWallets: [],
        notifications: [],
        chatExportStatus: 'idle',
        attempt: { id: 'att-ssh', phase: 'waiting-browser', authorizeUrl: sshAuthorizeUrl },
        callbackOrigin: 'http://127.0.0.1:43123',
        webServerOrigin: 'http://127.0.0.1:43123',
        customCallbackOrigin: null,
        browserAutoOpened: false,
        sshTunnelCommand: 'ssh -L 43123:127.0.0.1:43123 user@remote-host',
        authFlows: [],
        activeAuthNotice: null,
        activeAuthPrompt: null,
        apiKeys: [],
        connectorAccounts: [],
        signInRequired: false,
        sessionExpired: false,
      },
    })
    const sshSetup = await mountV060App(sshBridge, 96, 28, { isSshSession: true })
    try {
      // Before entering paste mode: action list is visible and SSH callback input row is not open
      const beforePasteFrame = sshSetup.captureCharFrame()
      expect(beforePasteFrame).toContain('粘贴回调链接并完成登录')
      expect(beforePasteFrame).not.toContain('SSH 回调地址')

      // Press Enter on '粘贴回调链接并完成登录' and explicitly assert empty callback-paste state
      sshSetup.mockInput.pressEnter()
      await sshSetup.flush()
      await sshSetup.renderOnce()
      const inPasteFrame = sshSetup.captureCharFrame()
      expect(inPasteFrame).toContain('SSH 回调地址')
      expect(inPasteFrame).toContain('取消输入')
      expect(inPasteFrame).not.toContain('粘贴回调链接并完成登录')

      // Pressing 'c' while inside empty callback-paste input must NOT write to clipboard
      sshSetup.mockInput.pressKey('c')
      await sshSetup.flush()
      await sshSetup.renderOnce()
      expect(copyToClipboardSpy).not.toHaveBeenCalled()

      // Exiting paste mode via Esc restores 'c' copy-link shortcut
      sshSetup.mockInput.pressEscape()
      await sshSetup.flush()
      await sshSetup.renderOnce()
      expect(sshSetup.captureCharFrame()).toContain('粘贴回调链接并完成登录')
      sshSetup.mockInput.pressKey('c')
      await sshSetup.flush()
      await sshSetup.renderOnce()
      expect(copyToClipboardSpy).toHaveBeenCalledTimes(1)
      expect(copyToClipboardSpy).toHaveBeenCalledWith(sshAuthorizeUrl, expect.any(String))
    } finally {
      await sshSetup.dispose()
    }

    // 3. < 120 col unauthenticated prompt surfaces inlineErrors.account, and !command clears inlineErrors.permission
    const { bridge: narrowBridge, setState: setNarrowState } = createV060TestBridge({
      inlineErrors: {
        account: '请先登录 DeepSeek 官方账号或配置 API Key。',
      },
    })
    const narrowSetup = await mountV060App(narrowBridge, 100, 30)
    try {
      const narrowFrame = narrowSetup.captureCharFrame()
      expect(narrowFrame).toContain('请先登录 DeepSeek 官方账号或配置 API Key')

      setNarrowState('inlineErrors', { permission: '旧的权限切换错误提示' })
      await narrowSetup.flush()
      await narrowSetup.renderOnce()
      expect(narrowSetup.captureCharFrame()).toContain('旧的权限切换错误提示')

      await narrowSetup.mockInput.typeText('!pwd')
      await narrowSetup.flush()
      narrowSetup.mockInput.pressEnter()
      await narrowSetup.flush()
      await narrowSetup.renderOnce()
      expect(narrowBridge.state.inlineErrors?.permission).toBeUndefined()
    } finally {
      await narrowSetup.dispose()
    }
  })
})
