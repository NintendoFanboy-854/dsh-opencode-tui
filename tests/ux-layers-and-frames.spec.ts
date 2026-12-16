import { Buffer } from 'node:buffer'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import { createTestRenderer } from '@opentui/core/testing'
import { render } from '@opentui/solid'
import { createStore } from 'solid-js/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DshOpenCodeApp } from '../src/app.tsx'
import { DEFAULT_SIDEBAR_MIN_COLUMNS } from '../src/bridge/adaptive-schema.ts'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import { encodeCanonicalSessionUri, formatCanonicalSessionMention } from '../src/bridge/fleet-bridge.ts'
import type {
  ActiveDialogKind, CollaborationMode, CordisTuiBridge, DshTuiPluginConfig, InlineErrorScope,
  NormalizedToolCard, TerminalAdaptationState, ThemeModeName, ThemeName, TuiStoreState,
} from '../src/types.ts'

type MutableTuiState = {
  -readonly [K in keyof TuiStoreState]: TuiStoreState[K]
}

const CLOSED_BOX_CHARS_RE = /[┌┐└┘╭╮╰╯]/
const TRIPLE_BACKTICK_RE = /`{3}/
const RAW_ACCOUNT_ENUM_RE = /\b(?:waiting-browser|credential-stored|initializing|exchanging|committing)\b/
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC_ROOT = path.join(PACKAGE_ROOT, 'src')

const CANONICAL_VIEWPORTS = [[68, 20], [80, 24], [96, 28], [100, 30], [120, 36], [160, 44]] as const
const GUIDED_LOGIN_VIEWPORTS = [[80, 24], [96, 28], [100, 30], [120, 36]] as const

function buildAuthorizeUrl220(): string {
  const basePrefix =
    'https://platform.deepseek.com/dsh/authorize?authorize_id=att_2026_pkce_01&client_id=dsh-cli&redirect_uri=http%3A%2F%2F127.0.0.1%3A18923%2Foauth%2Fcallback&code_challenge_method=S256&state='
  const tailSuffix = '&theme=dark'
  const stateFillerLen = 220 - basePrefix.length - tailSuffix.length
  return `${basePrefix}${'s'.repeat(stateFillerLen)}${tailSuffix}`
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

function countSubstringOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0
  let count = 0
  let idx = 0
  while (true) {
    const found = haystack.indexOf(needle, idx)
    if (found === -1) break
    count += 1
    idx = found + needle.length
  }
  return count
}

function extractContiguousUrlLines(frame: string, stopBeforeRow: number): string[] {
  const lines = frame.split('\n')
  const firstUrlRow = lines.findIndex((line) =>
    line.includes('https://platform.deepseek.com/dsh/authorize'),
  )
  if (firstUrlRow < 0) return []
  const upperBound = stopBeforeRow > firstUrlRow ? stopBeforeRow : lines.length
  const chunks: string[] = []
  for (let r = firstUrlRow; r < upperBound; r += 1) {
    const trimmed = (lines[r] ?? '').trim()
    if (trimmed.length === 0 || trimmed.startsWith('第 2 步') || trimmed.startsWith('Step 2')) {
      break
    }
    chunks.push(trimmed)
  }
  return chunks
}

function createFrameTestBridge(overrides?: Partial<TuiStoreState>) {
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  let toastSeq = 0

  const [state, setState] = createStore<MutableTuiState>({
    sessionId: 'sess-frame-1',
    cwd: '/workspace/demo',
    agentStatus: 'idle',
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    activeTurn: 0,
    activeStep: 0,
    transcript: [],
    projections: {},
    commands: [
      { name: 'compact', description: 'Compact conversation history' },
      { name: 'model', description: 'Switch model' },
    ],
    registeredToolNames: ['bash', 'read', 'edit', 'grep'],
    pendingApprovals: [],
    pendingQuestions: [],
    pluginConfigs: [],
    recentSessions: [],
    availableModels: [
      {
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        label: 'deepseek-official/deepseek-flash',
        isCurrent: true,
      },
    ],
    lspAvailable: false,
    lspLabel: 'off',
    activeDialog: 'none',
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
  const cancelActiveTurnSpy = vi.fn(() => {})
  const copyToClipboardSpy = vi.fn(async (_text: string, _label?: string) => true)
  const interruptShellSpy = vi.fn(async () => {
    setState(
      'shellExecutions',
      (state.shellExecutions ?? []).map((item) =>
        item.status === 'running' ? { ...item, status: 'cancelled', exitCode: 130 } : item,
      ),
    )
  })
  const resolveApprovalSpy = vi.fn((id: string, outcome: ApprovalOutcome) => {
    const target = state.pendingApprovals.find((a) => a.id === id)
    setState(
      'pendingApprovals',
      state.pendingApprovals.filter((a) => a.id !== id),
    )
    setState(
      'l1Queue',
      (state.l1Queue ?? []).filter((entry) => entry.id !== id),
    )
    target?.resolve(outcome)
  })
  const resolveQuestionSpy = vi.fn((id: string, answer: AskUserQuestionAnswer) => {
    const target = state.pendingQuestions.find((q) => q.id === id)
    setState(
      'pendingQuestions',
      state.pendingQuestions.filter((q) => q.id !== id),
    )
    setState(
      'l1Queue',
      (state.l1Queue ?? []).filter((entry) => entry.id !== id),
    )
    target?.resolve(answer)
  })
  const dismissQuestionSpy = vi.fn((id: string) => {
    const target = state.pendingQuestions.find((q) => q.id === id)
    setState(
      'pendingQuestions',
      state.pendingQuestions.filter((q) => q.id !== id),
    )
    setState(
      'l1Queue',
      (state.l1Queue ?? []).filter((entry) => entry.id !== id),
    )
    target?.rejectCancel()
  })
  const submitSshCallbackSpy = vi.fn(async (rawUrl: string) => {
    if (!rawUrl.startsWith('http://127.0.0.1:43123/oauth/callback?')) {
      setState('inlineErrors', { ...(state.inlineErrors ?? {}), account: '回调地址不符合本地回环源策略。' })
    }
  })
  const saveApiKeySpy = vi.fn(async () => {})
  const removeStagedAttachmentSpy = vi.fn((targetPath: string) => {
    setState('attachedImages', (state.attachedImages ?? []).filter((m) => m.path !== targetPath))
    setState('attachedFiles', (state.attachedFiles ?? []).filter((m) => m.path !== targetPath))
  })
  const openPathInAppSpy = vi.fn(async (_targetPath: string) => true)
  const triggerActionCardSpy = vi.fn(async (_cardId: string, _verb: string) => {})
  const pauseResumeGoalSpy = vi.fn(async (action: 'pause' | 'resume') => {
    if (state.fleet?.activeGoal) {
      setState('fleet', {
        ...state.fleet,
        activeGoal: { ...state.fleet.activeGoal, phase: action === 'pause' ? 'paused' : 'active' },
      })
    }
  })
  const renameSessionSpy = vi.fn(async (sessionId: string, title: string) => {
    if (sessionId === state.sessionId) setState('sessionTitle', title)
    setState(
      'recentSessions',
      state.recentSessions.map((s) => (s.sessionId === sessionId ? { ...s, title } : s)),
    )
  })
  const forkSessionSpy = vi.fn(async (_sessionId?: string, _atSeq?: number) => 'sess-forked-1')
  const archiveSessionSpy = vi.fn(async (_sessionId: string, _archived: boolean) => {})
  const pinSessionSpy = vi.fn(async (_sessionId: string, _pinned: boolean) => {})
  const jumpToTurnSpy = vi.fn((turn: number) => {
    setState('scrollTargetTurn', { turn, nonce: (state.scrollTargetTurn?.nonce ?? 0) + 1 })
  })
  const steerSubagentSpy = vi.fn(async (_sid: string, _text: string) => {})
  const interruptSubagentSpy = vi.fn(async (_sid: string) => {})
  const setAgentTeamEnabledSpy = vi.fn(async (enabled: boolean) => {
    if (state.fleet) setState('fleet', { ...state.fleet, teamEnabled: enabled })
  })
  const searchPluginMarketSpy = vi.fn(async (query: string) => {
    const all = state.fleet?.marketPlugins ?? []
    return query.trim()
      ? all.filter((item) => item.name.includes(query) || item.title.includes(query))
      : all
  })
  const installPluginBundleSpy = vi.fn(async (_spec: string) => {})
  const setAgentPresetSpy = vi.fn(async (preset: string) => {
    setState('activePreset', preset)
  })
  const setPermissionPresetSpy = vi.fn(async (preset: string) => {
    if (state.shellExecutions?.some((s) => s.status === 'running')) {
      setState('inlineErrors', {
        ...(state.inlineErrors ?? {}),
        permission: '当前有正在运行的 !command 终端命令，请等待结束或中断后再切换权限预设。',
      })
      return
    }
    setState('permissionPreset', preset)
  })

  const bridge: CordisTuiBridge = {
    state,
    submitInput: submitInputSpy,
    cancelActiveTurn: cancelActiveTurnSpy,
    selectModel: vi.fn(async (provider: string, model: string) => setState({ provider, model })),
    refreshAvailableModels: vi.fn(async () => state.availableModels),
    refreshSessions: vi.fn(async () => state.recentSessions),
    switchSession: vi.fn(async (id: string) => setState('sessionId', id)),
    createNewSession: vi.fn(async () => setState('sessionId', 'sess-frame-2')),
    queryFileMentions: vi.fn(async (line: string) => {
      if (!line.includes('@')) return []
      return [
        {
          candidate: { path: 'README.md', kind: 'file' as const },
          formattedMention: '@README.md',
          replacementLine: '@README.md ',
        },
        {
          candidate: { path: 'arch.png', kind: 'file' as const },
          formattedMention: '@arch.png',
          replacementLine: '@arch.png ',
        },
      ]
    }),
    resolveApproval: resolveApprovalSpy,
    resolveUserQuestion: resolveQuestionSpy,
    dismissUserQuestion: dismissQuestionSpy,
    refreshPluginConfigs: vi.fn(async () => {}),
    savePluginConfigField: vi.fn(async () => {}),
    setActiveDialog: vi.fn((dialog: ActiveDialogKind) => setState('activeDialog', dialog)),
    setLeaderPending: vi.fn((pending: boolean) => setState('leaderPending', pending)),
    setTheme: vi.fn((themeName: ThemeName, mode?: ThemeModeName) => {
      setState('themeName', themeName)
      if (mode) setState('themeMode', mode)
    }),
    toggleReasoning: vi.fn(() => setState('showReasoning', (v) => !v)),
    toggleSidebar: vi.fn(() => setState('sidebarPinnedOpen', (v) => !v)),
    toggleThemeMode: vi.fn(() => setState('themeMode', (m) => (m === 'dark' ? 'light' : 'dark'))),
    setCollaborationMode: vi.fn(async (mode: CollaborationMode) => setState('collaborationMode', mode)),
    interruptShellCommand: interruptShellSpy,
    toggleShellOutputCollapsed: vi.fn((id: string) => {
      setState(
        'shellExecutions',
        (state.shellExecutions ?? []).map((item) =>
          item.id === id ? { ...item, collapsed: !item.collapsed } : item,
        ),
      )
    }),
    copyToClipboard: copyToClipboardSpy,
    submitSshOAuthCallback: submitSshCallbackSpy,
    saveApiKey: saveApiKeySpy,
    setPermissionPreset: setPermissionPresetSpy,
    pushToast: vi.fn((message: string, durationMs = 3000) => {
      if (toastTimer !== undefined) clearTimeout(toastTimer)
      const id = `toast-${String(++toastSeq)}`
      setState('activeToast', { id, message, createdAt: Date.now(), durationMs })
      toastTimer = setTimeout(() => {
        if (state.activeToast?.id === id) setState('activeToast', null)
      }, durationMs)
    }),
    dismissToast: vi.fn(() => {
      if (toastTimer !== undefined) clearTimeout(toastTimer)
      setState('activeToast', null)
    }),
    setInlineError: vi.fn((scope: InlineErrorScope, message: string) => {
      setState('inlineErrors', { ...(state.inlineErrors ?? {}), [scope]: message })
    }),
    clearInlineError: vi.fn((scope: InlineErrorScope) => {
      const next = { ...(state.inlineErrors ?? {}) }
      Reflect.deleteProperty(next, scope)
      setState('inlineErrors', next)
    }),
    removeStagedAttachment: removeStagedAttachmentSpy,
    openPathInApp: openPathInAppSpy,
    triggerActionCard: triggerActionCardSpy,
    pauseResumeGoal: pauseResumeGoalSpy,
    renameSession: renameSessionSpy,
    forkSession: forkSessionSpy,
    archiveSession: archiveSessionSpy,
    pinSession: pinSessionSpy,
    jumpToTurn: jumpToTurnSpy,
    steerSubagent: steerSubagentSpy,
    interruptSubagent: interruptSubagentSpy,
    setAgentTeamEnabled: setAgentTeamEnabledSpy,
    searchPluginMarket: searchPluginMarketSpy,
    installPluginBundle: installPluginBundleSpy,
    setAgentPreset: setAgentPresetSpy,
    updateTerminalCapabilities: vi.fn((caps: Partial<TerminalAdaptationState>) => {
      setState('terminalCapabilities', { ...(state.terminalCapabilities ?? {}), ...caps })
    }),
    dispose: vi.fn(async () => {
      if (toastTimer !== undefined) clearTimeout(toastTimer)
    }),
  }

  return {
    bridge,
    setState,
    submitInputSpy,
    cancelActiveTurnSpy,
    copyToClipboardSpy,
    interruptShellSpy,
    resolveApprovalSpy,
    submitSshCallbackSpy,
    saveApiKeySpy,
    setPermissionPresetSpy,
    removeStagedAttachmentSpy,
    openPathInAppSpy,
    triggerActionCardSpy,
    pauseResumeGoalSpy,
    renameSessionSpy,
    forkSessionSpy,
    archiveSessionSpy,
    pinSessionSpy,
    jumpToTurnSpy,
    steerSubagentSpy,
    interruptSubagentSpy,
    setAgentTeamEnabledSpy,
    searchPluginMarketSpy,
    installPluginBundleSpy,
    setAgentPresetSpy,
  }
}

async function mountApp(
  bridge: CordisTuiBridge,
  width: number,
  height: number,
  options?: {
    config?: DshTuiPluginConfig
    isSshSession?: boolean
  },
) {
  const sidebarMin = options?.config?.sidebarMinColumns ?? DEFAULT_SIDEBAR_MIN_COLUMNS
  const setup = await createTestRenderer({
    width,
    height,
    kittyKeyboard: true,
    useMouse: true,
  })
  await render(
    () =>
      DshOpenCodeApp({
        bridge,
        initialAdaptation: makeAdaptation(width, height, sidebarMin, Boolean(options?.isSshSession)),
        config: { locale: 'zh-CN', ...options?.config },
        onRequestQuit: vi.fn(),
      }),
    setup.renderer,
  )
  await setup.flush()
  await setup.renderOnce()
  return setup
}

function findLineIndex(frame: string, needle: string): number {
  return frame.split('\n').findIndex((line) => line.includes(needle))
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Centered OpenCode Home view vs 6-viewport Session view, InlineToolRow, and non-overlapping AccountCenterModal URLs', () => {
  it('FLUID-01: renders centered Home view on empty state (80x24, 120x36, 160x44) with 0 right sidebar, <= 1 cwd, immediate frame-1 focus, and smooth transition into Session view', async () => {
    for (const [w, h] of [[80, 24], [120, 36], [160, 44]] as const) {
      const { bridge, setState } = createFrameTestBridge({
        cwd: '/workspace/demo-home',
      })
      const setup = await mountApp(bridge, w, h)
      try {
        const frame = setup.captureCharFrame()
        // Centered 4-row half-block pixel wordmark & model badge
        expect(frame).toContain('█▀▀█')
        expect(frame).toContain('deepseek-flash')
        expect(frame).toContain('/login 登录账号')
        expect(frame).toContain('Ctrl+P 命令')
        expect(frame).toContain('v0.7.0')

        // Zero right sidebar on empty Home (even at 120x36 and 160x44)
        expect(frame).not.toContain('新会话')
        expect(frame).not.toContain('0 令牌 · 0%')
        expect(frame).not.toContain('opencode-tui')
        expect(frame).not.toContain('[IDLE]')
        expect(frame).not.toContain('$0.00')
        expect(frame).not.toMatch(CLOSED_BOX_CHARS_RE)

        // Workspace CWD appears at most once on empty Home (no triple duplication)
        expect(countSubstringOccurrences(frame, '/workspace/demo-home')).toBe(1)

        // Immediate typing on frame 1 without extra focus click
        await setup.mockInput.typeText('hello home')
        await setup.flush()
        await setup.renderOnce()
        expect(setup.captureCharFrame()).toContain('hello home')

        // Transition smoothly from Home view into Session view once a user message or !command exists
        if (w === 120) {
          setState('transcript', [
            {
              kind: 'user',
              id: 'u-first',
              text: 'Inspect repository structure',
              timestamp: 1700000000000,
              mode: 'followup',
            },
          ])
        } else {
          setState('shellExecutions', [
            {
              id: 'sh-first',
              command: 'pwd',
              stdout: '/workspace/demo-home',
              stderr: '',
              status: 'done',
              exitCode: 0,
              startedAt: 1700000000000,
              collapsed: false,
            },
          ])
        }
        await setup.flush()
        await setup.renderOnce()

        const sessionFrame = setup.captureCharFrame()
        expect(sessionFrame).not.toContain('█▀▀█')
        if (w >= 120) {
          expect(sessionFrame).toContain('新会话')
        } else {
          expect(sessionFrame).not.toContain('新会话')
        }
      } finally {
        await setup.dispose()
      }
    }
  })

  it('FLUID-02: verifies Session view across all 6 viewports (68x20, 80x24, 96x28, 100x30, 120x36, 160x44) with 1-line clickable InlineToolRows, BlockTools, 120-col sidebar threshold, and 0 CWD duplication', async () => {
    const sampleCards: NormalizedToolCard[] = [
      {
        callId: 'c-read',
        toolName: 'read',
        turn: 1,
        step: 1,
        status: 'completed',
        rawArguments: '{"path":"/workspace/unique-cwd-check/src/types.ts","nested":{"meta":true}}',
        parsedArguments: { path: '/workspace/unique-cwd-check/src/types.ts', nested: { meta: true } },
        callView: {
          card: 'generic',
          title: 'read',
          locations: [{ path: '/workspace/unique-cwd-check/src/types.ts', line: 1 }],
        },
        resultView: {
          card: 'read',
          path: '/workspace/unique-cwd-check/src/types.ts',
          offset: 1,
          totalLines: 120,
          lines: [
            { number: 1, text: 'HIDDEN_READ_BODY_LINE_ONE' },
            { number: 2, text: 'HIDDEN_READ_BODY_LINE_TWO' },
            { number: 3, text: 'HIDDEN_READ_BODY_LINE_THREE' },
          ],
        },
        fallbackText: '',
      },
      {
        callId: 'c-search',
        toolName: 'grep',
        turn: 1,
        step: 2,
        status: 'completed',
        rawArguments: '{"pattern":"createCordisTuiBridge"}',
        parsedArguments: { pattern: 'createCordisTuiBridge' },
        callView: { card: 'generic', title: 'grep' },
        resultView: {
          card: 'search',
          shape: 'matches',
          total: 2,
          truncated: false,
          files: [
            {
              path: '/workspace/unique-cwd-check/src/bridge/cordis-store.ts',
              matches: [
                { lineNumber: 98, line: 'HIDDEN_SEARCH_MATCH_BODY_98' },
                { lineNumber: 201, line: 'HIDDEN_SEARCH_MATCH_BODY_201' },
              ],
            },
          ],
        },
        fallbackText: '',
      },
      {
        callId: 'c-diff',
        toolName: 'edit',
        turn: 1,
        step: 3,
        status: 'completed',
        rawArguments: '{}',
        callView: {
          card: 'diff',
          title: 'Edit src/app.tsx',
          diffs: [{ path: 'src/app.tsx', oldText: 'const minCols = 100', newText: 'const minCols = 120' }],
        },
        resultView: {
          card: 'diff',
          title: 'Edit src/app.tsx',
          diffs: [{ path: 'src/app.tsx', oldText: 'const minCols = 100', newText: 'const minCols = 120' }],
        },
        fallbackText: '',
      },
    ]

    for (const [w, h] of CANONICAL_VIEWPORTS) {
      const { bridge, setState } = createFrameTestBridge({
        cwd: '/workspace/unique-cwd-check',
        transcript: [
          { kind: 'user', id: 'u1', text: 'Audit tools and markdown', timestamp: 1700000000000, mode: 'followup' },
          {
            kind: 'assistant',
            id: 'a1',
            turn: 1,
            step: 1,
            reasoning: 'step 1\nstep 2\nstep 3',
            text: '# Heading\n\n- Item A\n\n```ts\nconst answer = 42\n```',
            streaming: false,
          },
          { kind: 'tool', id: 't-read', callId: 'c-read', card: sampleCards[0]! },
          { kind: 'tool', id: 't-search', callId: 'c-search', card: sampleCards[1]! },
          { kind: 'tool', id: 't-diff', callId: 'c-diff', card: sampleCards[2]! },
        ],
        shellExecutions: [
          {
            id: 'sh-1',
            command: 'git status -s',
            stdout: 'M README.md',
            stderr: '',
            status: 'done',
            exitCode: 0,
            startedAt: 1700000001000,
            collapsed: false,
          },
        ],
        fleet: {
          mcpServers: [{ name: 'local-fs', configured: true, state: 'connected' }],
          pluginBundles: [],
          skills: [],
          activeGoal: null,
          todos: [{ id: 'td-1', content: 'Check 6 viewports', status: 'in_progress' }],
          jobs: [],
          subagents: [],
          schedules: [],
          workspaceChanges: [],
          turnOutline: [],
        },
      })

      const setup = await mountApp(bridge, w, h)
      try {
        const frame = setup.captureCharFrame()
        expect(frame).not.toContain('[object Object]')
        expect(frame).not.toContain('undefined')
        expect(frame).not.toMatch(CLOSED_BOX_CHARS_RE)
        expect(frame).not.toMatch(TRIPLE_BACKTICK_RE)

        // Sidebar hides at < 120 cols (68x20, 80x24, 96x28, 100x30) and shows at >= 120 cols (120x36, 160x44)
        if (w < 120) {
          expect(frame).not.toContain('新会话')
          expect(frame).not.toContain('Check 6 viewports')
          expect(countSubstringOccurrences(frame, 'unique-cwd-check')).toBe(1)
        } else {
          expect(frame).toContain('新会话')
          expect(frame).toContain('Check 6 viewports')
          // Workspace CWD appears ONLY in the sidebar footer, never duplicated side-by-side in prompt footer
          expect(countSubstringOccurrences(frame, 'unique-cwd-check')).toBe(1)
        }

        // At spacious viewport (120x36 & 160x44), verify 1-line InlineToolRows vs BlockTools and click-to-expand
        if (w >= 120) {
          // Routine read & search render as compact 1-line InlineToolRows (collapsed by default)
          expect(frame).toContain('→ 读取 src/types.ts · 3 行')
          expect(frame).toContain('✱ 搜索 "createCordisTuiBridge" · 2 处匹配')
          expect(frame).not.toContain('HIDDEN_READ_BODY_LINE_ONE')
          expect(frame).not.toContain('HIDDEN_SEARCH_MATCH_BODY_98')

          // Heavy diff & !command render as expanded BlockTools
          expect(frame).toContain('+ const minCols = 120')
          expect(frame).toContain('$ git status -s')
          expect(frame).toContain('M README.md')

          // Click InlineToolRow for read -> expands body; click again -> collapses back to 1 line
          const readRowY = findLineIndex(frame, '→ 读取 src/types.ts')
          expect(readRowY).toBeGreaterThanOrEqual(0)
          await setup.mockMouse.click(8, readRowY)
          await setup.flush()
          await setup.renderOnce()
          expect(setup.captureCharFrame()).toContain('HIDDEN_READ_BODY_LINE_ONE')

          await setup.mockMouse.click(8, findLineIndex(setup.captureCharFrame(), '→ 读取 src/types.ts'))
          await setup.flush()
          await setup.renderOnce()
          expect(setup.captureCharFrame()).not.toContain('HIDDEN_READ_BODY_LINE_ONE')
        }

        // Also check Toast, L1 drawer, and L2 modals at 120x36 for 0 closed boxes and 0 [object Object]
        if (w === 120) {
          bridge.pushToast?.('操作已完成')
          await setup.flush()
          await setup.renderOnce()
          expect(setup.captureCharFrame()).not.toMatch(CLOSED_BOX_CHARS_RE)

          setState('pendingApprovals', [
            { id: 'ap-1', toolName: 'bash', reason: 'Run check', resolve: vi.fn() },
          ])
          await setup.flush()
          await setup.renderOnce()
          expect(setup.captureCharFrame()).not.toMatch(CLOSED_BOX_CHARS_RE)

          for (const dialog of ['palette', 'account', 'mcp', 'plugins', 'status', 'help'] as const) {
            setState('activeDialog', dialog)
            await setup.flush()
            await setup.renderOnce()
            const modalFrame = setup.captureCharFrame()
            expect(modalFrame).not.toMatch(CLOSED_BOX_CHARS_RE)
            expect(modalFrame).not.toContain('[object Object]')
            expect(modalFrame).not.toContain('undefined')
          }
        }
      } finally {
        await setup.dispose()
      }
    }
  })

  it('preserves every character of a 220-char authorizeUrl in AccountCenterModal at 96x28 and 80x24 with 0 row collisions and copies full URL on [c]', async () => {
    const authorizeUrl220 = buildAuthorizeUrl220()
    expect(authorizeUrl220.length).toBe(220)

    for (const [w, h] of [[96, 28], [80, 24]] as const) {
      const { bridge, copyToClipboardSpy } = createFrameTestBridge({
        activeDialog: 'account',
        account: {
          status: 'signed-out',
          profile: null,
          wallets: [],
          bonusWallets: [],
          notifications: [],
          chatExportStatus: 'idle',
          attempt: {
            id: `att-${String(w)}x${String(h)}`,
            phase: 'waiting-browser',
            authorizeUrl: authorizeUrl220,
          },
          callbackOrigin: 'http://127.0.0.1:18923',
          webServerOrigin: 'http://127.0.0.1:43123',
          customCallbackOrigin: 'http://127.0.0.1:18923',
          browserAutoOpened: false,
          sshTunnelCommand: 'ssh -L 18923:127.0.0.1:43123 spark@remote-host',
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
      })

      const setup = await mountApp(bridge, w, h, { isSshSession: true })
      try {
        const frame = setup.captureCharFrame()
        const lines = frame.split('\n')

        const firstUrlRow = lines.findIndex((line) =>
          line.includes('https://platform.deepseek.com/dsh/authorize'),
        )
        const step2Row = lines.findIndex((line) => line.includes('第 2 步'))
        const step3Row = lines.findIndex((line) => line.includes('第 3 步'))
        const pasteActionRow = lines.findIndex((line) =>
          line.includes('粘贴回调链接并完成登录'),
        )
        const restartActionRow = lines.findIndex((line) =>
          line.includes('重新生成授权链接'),
        )
        const apiKeyActionRow = lines.findIndex((line) =>
          line.includes('改用 API 密钥'),
        )

        expect(firstUrlRow).toBeGreaterThan(0)
        expect(step2Row).toBeGreaterThan(firstUrlRow)
        expect(step3Row).toBeGreaterThan(step2Row)
        expect(pasteActionRow).toBeGreaterThan(step3Row)
        expect(restartActionRow).toBe(pasteActionRow + 1)
        expect(apiKeyActionRow).toBe(restartActionRow + 1)

        const urlChunks = extractContiguousUrlLines(frame, step2Row)
        expect(urlChunks.length).toBeGreaterThanOrEqual(3)
        expect(urlChunks.join('')).toBe(authorizeUrl220)

        // Pressing 'c' invokes copyToClipboard with the full unmodified 220-char authorizeUrl
        setup.mockInput.pressKey('c')
        await setup.flush()
        await setup.renderOnce()
        expect(copyToClipboardSpy).toHaveBeenCalledTimes(1)
        expect(copyToClipboardSpy.mock.calls[0]?.[0]).toBe(authorizeUrl220)
      } finally {
        await setup.dispose()
      }
    }
  })
})

describe('FLUID-03, FLUID-04 & FLUID-05: synchronous prefix hints, draft-while-streaming, and layered Esc', () => {
  it('FLUID-03: cycles Shift+Tab synchronously with 0 timers and switches / -> ! -> @ in 1 step', async () => {
    const { bridge } = createFrameTestBridge()
    const setup = await mountApp(bridge, 80, 24)
    try {
      const idleHomeFrame = setup.captureCharFrame()
      expect(bridge.state.collaborationMode).toBe('followup')
      expect(idleHomeFrame).toContain('/login 登录账号')
      expect(idleHomeFrame).not.toContain('对话')
      expect(idleHomeFrame).not.toContain('引导')
      expect(idleHomeFrame).not.toContain('计划')

      setup.mockInput.pressTab({ shift: true })
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.collaborationMode).toBe('steer')
      const steerHomeFrame = setup.captureCharFrame()
      expect(steerHomeFrame).toContain('/login 登录账号')
      expect(steerHomeFrame).toContain('引导')

      setup.mockInput.pressTab({ shift: true })
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.collaborationMode).toBe('plan')
      const planHomeFrame = setup.captureCharFrame()
      expect(planHomeFrame).toContain('/login 登录账号')
      expect(planHomeFrame).toContain('计划')

      setup.mockInput.pressTab({ shift: true })
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.collaborationMode).toBe('followup')
      const resetHomeFrame = setup.captureCharFrame()
      expect(resetHomeFrame).not.toContain('对话')
      expect(resetHomeFrame).not.toContain('引导')
      expect(resetHomeFrame).not.toContain('计划')

      await setup.mockInput.typeText('/')
      await setup.flush()
      await setup.renderOnce()
      const slashPopupFrame = setup.captureCharFrame()
      expect(slashPopupFrame).not.toContain('斜杠 /命令匹配')
      expect(slashPopupFrame).toContain('/login')
      expect(slashPopupFrame).toContain('/model')
      expect(slashPopupFrame).toContain('/compact')

      setup.mockInput.pressBackspace()
      await setup.mockInput.typeText('!')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('终端命令模式')

      setup.mockInput.pressBackspace()
      await setup.mockInput.typeText('@')
      await setup.flush()
      await new Promise((r) => setTimeout(r, 15))
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('@README.md')
      expect(setup.captureCharFrame()).toContain('@arch.png')
    } finally {
      await setup.dispose()
    }
  })

  it('FLUID-04: allows drafting while agentStatus is running and submits Alt+Enter steer then Enter followup', async () => {
    const { bridge, setState, submitInputSpy } = createFrameTestBridge({
      agentStatus: 'running',
      transcript: [
        {
          kind: 'assistant',
          id: 'stream-1',
          turn: 1,
          step: 1,
          text: 'Streaming chunk alpha',
          reasoning: '',
          streaming: true,
        },
      ],
    })
    const setup = await mountApp(bridge, 120, 36)
    try {
      await setup.mockInput.typeText('请补充边界检查')
      await setup.flush()
      await setup.renderOnce()
      const draftFrame = setup.captureCharFrame()
      expect(draftFrame).toContain('Streaming chunk alpha')
      expect(draftFrame).toContain('请补充边界检查')

      setup.mockInput.pressEnter({ meta: true })
      await setup.flush()
      await setup.renderOnce()
      expect(submitInputSpy).toHaveBeenCalledWith('请补充边界检查', 'steer')
      expect(setup.captureCharFrame()).toContain('Streaming chunk alpha')

      setState('transcript', [
        {
          kind: 'assistant',
          id: 'stream-1',
          turn: 1,
          step: 1,
          text: 'Streaming chunk alpha beta',
          reasoning: '',
          streaming: true,
        },
      ])
      await setup.mockInput.typeText('继续下一步')
      await setup.flush()
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(submitInputSpy).toHaveBeenCalledWith('继续下一步', 'followup')
      expect(setup.captureCharFrame()).toContain('Streaming chunk alpha beta')
    } finally {
      await setup.dispose()
    }
  })

  it('FLUID-05: peels Esc layers deterministically (1st Esc closes / popup keeping draft & running !shell, 2nd Esc interrupts !shell keeping draft)', async () => {
    const { bridge, interruptShellSpy } = createFrameTestBridge({
      shellExecutions: [
        {
          id: 'sh-run-1',
          command: 'sleep 10',
          stdout: '',
          stderr: '',
          status: 'running',
          exitCode: null,
          startedAt: Date.now(),
          collapsed: false,
        },
      ],
    })
    const setup = await mountApp(bridge, 120, 36)
    try {
      await setup.mockInput.typeText('/mo')
      await setup.flush()
      await setup.renderOnce()
      const popupOpenFrame = setup.captureCharFrame()
      expect(popupOpenFrame).not.toContain('斜杠 /命令匹配')
      expect(popupOpenFrame).toContain('/model')
      expect(popupOpenFrame).toContain('切换模型提供商与模型')

      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      const afterFirstEsc = setup.captureCharFrame()
      expect(afterFirstEsc).not.toContain('/model')
      expect(afterFirstEsc).not.toContain('切换模型提供商与模型')
      expect(afterFirstEsc).toContain('/mo')
      expect(interruptShellSpy).not.toHaveBeenCalled()
      expect(bridge.state.shellExecutions?.[0]?.status).toBe('running')

      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      const afterSecondEsc = setup.captureCharFrame()
      expect(interruptShellSpy).toHaveBeenCalledTimes(1)
      expect(bridge.state.shellExecutions?.[0]?.status).toBe('cancelled')
      expect(afterSecondEsc).toContain('/mo')
    } finally {
      await setup.dispose()
    }
  })
})

describe('Floating / autocomplete zero-shift & localization, guided local/SSH login walkthroughs, and grouped Command Palette', () => {
  it('locks 0-row Home wordmark shift, downward Home vs upward Session floating / popup, single-line localized /goal & /permission over upstream English hints, and Esc draft preservation', async () => {
    const upstreamHostCommands = [
      { name: 'compact', description: 'Compact conversation history' },
      { name: 'export', description: 'Export session log' },
      { name: 'feedback', description: 'Submit message feedback' },
      {
        name: 'goal',
        description: 'Manage session goal ([<objective>|clear|edit <objective>|pause|resume])',
        input: { hint: '[<objective>|clear|edit <objective>|pause|resume]' },
      },
      {
        name: 'permission',
        description: 'Set sandbox mode + approval preset (<preset>)',
        input: { hint: '<preset>' },
      },
      { name: 'plan', description: 'Toggle plan mode' },
    ]

    for (const [w, h] of [[80, 24], [120, 36]] as const) {
      const { bridge } = createFrameTestBridge({
        commands: upstreamHostCommands,
        locale: 'zh-CN',
      })
      const setup = await mountApp(bridge, w, h)
      try {
        const frameBefore = setup.captureCharFrame()
        const rowBefore = findLineIndex(frameBefore, '█▀▀█')
        expect(rowBefore).toBeGreaterThan(0)

        await setup.mockInput.typeText('/')
        await setup.flush()
        await setup.renderOnce()

        const frameAfter = setup.captureCharFrame()
        const rowAfter = findLineIndex(frameAfter, '█▀▀█')
        expect(rowAfter).toBe(rowBefore)
        expect(frameAfter).not.toContain('斜杠 /命令匹配')
        expect(frameAfter).toContain('/login')
        expect(frameAfter).toContain('/model')
        expect(frameAfter).toContain('/plan')
        expect(frameAfter).toContain('/compact')
        expect(findLineIndex(frameAfter, '/login')).toBeGreaterThan(findLineIndex(frameAfter, '对话'))

        // On 80x24, floating / popup clamps to 5 rows leaving 1 blank breathing row above Home footer
        if (w === 80 && h === 24) {
          const lines24 = frameAfter.split('\n')
          const footerIdx = lines24.findIndex((line) => line.includes('v0.7.0'))
          expect(footerIdx).toBeGreaterThan(0)
          expect((lines24[footerIdx - 1] ?? '').trim()).toBe('')
        }

        // Navigate down through the floating list so 5-row (80x24) and 8-row (120x36) windows show both /permission and /goal
        for (let step = 0; step < 10; step += 1) {
          setup.mockInput.pressArrow('down')
        }
        await setup.flush()
        await setup.renderOnce()
        const navFrame = setup.captureCharFrame()
        expect(findLineIndex(navFrame, '█▀▀█')).toBe(rowBefore)
        expect(
          navFrame.split('\n').some(
            (line) => line.includes('/goal') && line.includes('查看或设置当前会话目标'),
          ),
        ).toBe(true)
        expect(
          navFrame.split('\n').some(
            (line) => line.includes('/permission') && line.includes('切换沙箱与审批权限预设'),
          ),
        ).toBe(true)
        expect(navFrame).not.toContain('([<objective>|')
        expect(navFrame).not.toContain('sandbox mode + approval')

        // Filter /g -> single-line /goal with zero split across lines and zero raw English hint
        await setup.mockInput.typeText('g')
        await setup.flush()
        await setup.renderOnce()
        const goalFrame = setup.captureCharFrame()
        expect(findLineIndex(goalFrame, '█▀▀█')).toBe(rowBefore)
        expect(
          goalFrame.split('\n').some(
            (line) => line.includes('/goal') && line.includes('查看或设置当前会话目标'),
          ),
        ).toBe(true)
        expect(goalFrame).not.toContain('([<objective>|')
        expect(goalFrame).not.toContain('Manage session goal')

        // Filter /p -> single-line /plan & /permission with zero raw English sandbox mode + approval
        setup.mockInput.pressBackspace()
        await setup.mockInput.typeText('p')
        await setup.flush()
        await setup.renderOnce()
        const permFrame = setup.captureCharFrame()
        expect(findLineIndex(permFrame, '█▀▀█')).toBe(rowBefore)
        expect(
          permFrame.split('\n').some(
            (line) => line.includes('/permission') && line.includes('切换沙箱与审批权限预设'),
          ),
        ).toBe(true)
        expect(permFrame).not.toContain('sandbox mode + approval')
        expect(permFrame).not.toContain('<preset>')

        // Esc closes floating popup while keeping /p draft intact and Home wordmark stationary
        setup.mockInput.pressEscape()
        await setup.flush()
        await setup.renderOnce()
        const afterEsc = setup.captureCharFrame()
        expect(findLineIndex(afterEsc, '█▀▀█')).toBe(rowBefore)
        expect(afterEsc).not.toContain('/permission')
        expect(afterEsc).not.toContain('切换沙箱与审批权限预设')
        expect(afterEsc).toContain('/p')
      } finally {
        await setup.dispose()
      }
    }

    // Session 80x24: upward floating / popup above prompt bar with intact localized rows
    const { bridge: sessionBridge } = createFrameTestBridge({
      commands: upstreamHostCommands,
      locale: 'zh-CN',
      transcript: [
        {
          kind: 'user',
          id: 'u-sess-slash',
          text: 'Verify upward session autocomplete',
          timestamp: 1700000000000,
          mode: 'followup',
        },
      ],
    })
    const sessionSetup = await mountApp(sessionBridge, 80, 24)
    try {
      await sessionSetup.mockInput.typeText('/')
      await sessionSetup.flush()
      await sessionSetup.renderOnce()
      const sessionSlashFrame = sessionSetup.captureCharFrame()
      expect(sessionSlashFrame).toContain('/login')
      expect(sessionSlashFrame).toContain('/model')
      expect(sessionSlashFrame).toContain('/plan')
      expect(sessionSlashFrame).toContain('/compact')
      expect(findLineIndex(sessionSlashFrame, '/login')).toBeLessThan(
        findLineIndex(sessionSlashFrame, 'Ctrl+P 命令'),
      )

      await sessionSetup.mockInput.typeText('g')
      await sessionSetup.flush()
      await sessionSetup.renderOnce()
      const sessionGoalFrame = sessionSetup.captureCharFrame()
      expect(
        sessionGoalFrame.split('\n').some(
          (line) => line.includes('/goal') && line.includes('查看或设置当前会话目标'),
        ),
      ).toBe(true)
      expect(sessionGoalFrame).not.toContain('([<objective>|')

      sessionSetup.mockInput.pressBackspace()
      await sessionSetup.mockInput.typeText('p')
      await sessionSetup.flush()
      await sessionSetup.renderOnce()
      const sessionPermFrame = sessionSetup.captureCharFrame()
      expect(
        sessionPermFrame.split('\n').some(
          (line) => line.includes('/permission') && line.includes('切换沙箱与审批权限预设'),
        ),
      ).toBe(true)
      expect(sessionPermFrame).not.toContain('sandbox mode + approval')

      sessionSetup.mockInput.pressEscape()
      await sessionSetup.flush()
      await sessionSetup.renderOnce()
      const sessionAfterEsc = sessionSetup.captureCharFrame()
      expect(sessionAfterEsc).not.toContain('/permission')
      expect(sessionAfterEsc).toContain('/p')
    } finally {
      await sessionSetup.dispose()
    }
  })

  it('locks guided Local & Remote SSH Account Login states, API key label deduplication, and 0 raw phase/status enums across 80x24, 96x28, 100x30, and 120x36', async () => {
    const authorizeUrl220 = buildAuthorizeUrl220()
    expect(authorizeUrl220.length).toBe(220)

    for (const [w, h] of GUIDED_LOGIN_VIEWPORTS) {
      // 1. Local terminal flow: Not-Signed-In -> initializing / waiting-browser / exchanging / committing -> Signed-In -> API Keys tab
      const { bridge: localBridge, setState: setLocalState } = createFrameTestBridge({
        activeDialog: 'account',
        locale: 'zh-CN',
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
            {
              ref: 'DEEPSEEK_API_KEY',
              label: 'DeepSeek (DEEPSEEK_API_KEY)',
              configured: false,
              writable: true,
            },
          ],
          connectorAccounts: [],
          signInRequired: false,
          sessionExpired: false,
        },
      })

      const localSetup = await mountApp(localBridge, w, h, { isSshSession: false })
      try {
        // Initial Not-Signed-In Overview (Local)
        const localInitFrame = localSetup.captureCharFrame()
        expect(localInitFrame).toContain('当前未登录 DeepSeek 官方账号')
        expect(localInitFrame).toContain('当前为本地终端')
        expect(localInitFrame).not.toMatch(RAW_ACCOUNT_ENUM_RE)

        // Local Browser Waiting (2-step walkthrough + lossless wrapped URL)
        setLocalState('account', {
          ...localBridge.state.account!,
          attempt: {
            id: `local-att-${String(w)}`,
            phase: 'waiting-browser',
            authorizeUrl: authorizeUrl220,
          },
        })
        await localSetup.flush()
        await localSetup.renderOnce()
        const localWaitFrame = localSetup.captureCharFrame()
        expect(localWaitFrame).toContain('等待浏览器完成官方账号授权')
        expect(localWaitFrame).toContain('第 1 步')
        expect(localWaitFrame).toContain('第 2 步')
        expect(localWaitFrame).not.toMatch(RAW_ACCOUNT_ENUM_RE)
        const localStep2Row = findLineIndex(localWaitFrame, '第 2 步')
        expect(extractContiguousUrlLines(localWaitFrame, localStep2Row).join('')).toBe(authorizeUrl220)

        // Check initializing, exchanging, and committing phases emit 0 raw English phase enums
        for (const transientPhase of ['initializing', 'exchanging', 'committing'] as const) {
          setLocalState('account', {
            ...localBridge.state.account!,
            attempt: {
              id: `local-att-${transientPhase}`,
              phase: transientPhase,
              authorizeUrl: authorizeUrl220,
            },
          })
          await localSetup.flush()
          await localSetup.renderOnce()
          expect(localSetup.captureCharFrame()).not.toMatch(RAW_ACCOUNT_ENUM_RE)
        }

        // Signed-In State
        setLocalState('account', {
          ...localBridge.state.account!,
          status: 'credential-stored',
          profile: { name: 'Spark Engineer', contact: 'spark@example.com' },
          attempt: null,
        })
        await localSetup.flush()
        await localSetup.renderOnce()
        const signedInFrame = localSetup.captureCharFrame()
        expect(signedInFrame).toContain('● 已登录 DeepSeek 官方账号')
        expect(signedInFrame).toContain('Spark Engineer')
        expect(signedInFrame).not.toMatch(RAW_ACCOUNT_ENUM_RE)

        // Switch to API 密钥 tab via 'k' and assert 0 duplicated (DEEPSEEK_API_KEY) (DEEPSEEK_API_KEY)
        localSetup.mockInput.pressKey('k')
        await localSetup.flush()
        await localSetup.renderOnce()
        const apiKeyTabFrame = localSetup.captureCharFrame()
        expect(apiKeyTabFrame).toContain('DeepSeek (DEEPSEEK_API_KEY)')
        expect(apiKeyTabFrame).not.toContain('(DEEPSEEK_API_KEY) (DEEPSEEK_API_KEY)')
        expect(countSubstringOccurrences(apiKeyTabFrame, '(DEEPSEEK_API_KEY)')).toBe(1)
        expect(apiKeyTabFrame).not.toMatch(RAW_ACCOUNT_ENUM_RE)
      } finally {
        await localSetup.dispose()
      }

      // 2. Remote SSH terminal flow: Not-Signed-In SSH overview -> 3-Step Walkthrough + lossless 220-char URL + inline callback box
      const { bridge: sshBridge, setState: setSshState } = createFrameTestBridge({
        activeDialog: 'account',
        locale: 'zh-CN',
      })
      const sshSetup = await mountApp(sshBridge, w, h, { isSshSession: true })
      try {
        const sshInitFrame = sshSetup.captureCharFrame()
        expect(sshInitFrame).toContain('当前未登录 DeepSeek 官方账号')
        expect(sshInitFrame).toContain('当前为远程 SSH 终端')
        expect(sshInitFrame).not.toMatch(RAW_ACCOUNT_ENUM_RE)

        setSshState('account', {
          ...sshBridge.state.account!,
          attempt: {
            id: `ssh-att-${String(w)}`,
            phase: 'waiting-browser',
            authorizeUrl: authorizeUrl220,
          },
          callbackOrigin: 'http://127.0.0.1:18923',
          webServerOrigin: 'http://127.0.0.1:43123',
          customCallbackOrigin: 'http://127.0.0.1:18923',
          sshTunnelCommand: 'ssh -L 18923:127.0.0.1:43123 spark@remote-host',
        })
        await sshSetup.flush()
        await sshSetup.renderOnce()
        const sshWalkthroughFrame = sshSetup.captureCharFrame()
        expect(sshWalkthroughFrame).toContain('远程 SSH 官方账号登录')
        expect(sshWalkthroughFrame).toContain('等待浏览器完成官方账号授权')
        expect(sshWalkthroughFrame).toContain('第 1 步')
        expect(sshWalkthroughFrame).toContain('第 2 步')
        expect(sshWalkthroughFrame).toContain('第 3 步')
        expect(sshWalkthroughFrame).toContain('直接粘贴 http://127.0.0.1:')
        expect(sshWalkthroughFrame).not.toMatch(RAW_ACCOUNT_ENUM_RE)

        const sshStep2Row = findLineIndex(sshWalkthroughFrame, '第 2 步')
        const sshUrlLines = extractContiguousUrlLines(sshWalkthroughFrame, sshStep2Row)
        expect(sshUrlLines.length).toBeGreaterThanOrEqual(3)
        expect(sshUrlLines.join('')).toBe(authorizeUrl220)
      } finally {
        await sshSetup.dispose()
      }
    }
  })

  it('locks grouped CommandPaletteModal (Ctrl+P) category headers, selected-option detail caption, filtering, and execution', async () => {
    const { bridge, submitInputSpy } = createFrameTestBridge({
      locale: 'zh-CN',
      commands: [
        { name: 'compact', description: 'Compact conversation history' },
      ],
    })
    const setup = await mountApp(bridge, 100, 30)
    try {
      // Open via Ctrl+P shortcut
      setup.mockInput.pressKey('p', { ctrl: true })
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('palette')

      // Empty filter renders workflow category headers, <action> <key> footer, and selected item's detail caption below list
      const initialPaletteFrame = setup.captureCharFrame()
      expect(initialPaletteFrame).toContain('命令面板')
      expect(initialPaletteFrame).toContain('常用推荐')
      expect(initialPaletteFrame).toContain('会话与工作区')
      expect(initialPaletteFrame).toContain('账号与凭证中心')
      expect(initialPaletteFrame).toContain('导航 ↑/↓')
      expect(initialPaletteFrame).toContain('执行 enter  关闭 esc')
      expect(initialPaletteFrame).toContain('DeepSeek 官方账号登录、远程 SSH 回调粘贴')
      expect(initialPaletteFrame.replace(/\s+/g, '')).toContain(
        'DeepSeek官方账号登录、远程SSH回调粘贴与多提供商API密钥管理',
      )
      expect(
        findLineIndex(initialPaletteFrame, 'DeepSeek 官方账号登录、远程 SSH 回调粘贴'),
      ).toBeGreaterThan(findLineIndex(initialPaletteFrame, '目标、待办与后台任务'))

      // Navigating down updates the detail caption cleanly to the newly highlighted option
      setup.mockInput.pressArrow('down')
      await setup.flush()
      await setup.renderOnce()
      const secondItemFrame = setup.captureCharFrame()
      expect(secondItemFrame).toContain('切换模型与推理强度')
      expect(secondItemFrame).toContain('选择模型提供商、推理强度档位与沙箱权限预设')

      // Typing filter hides category headers, narrows to matching item, and executes cleanly on Enter
      await setup.mockInput.typeText('compact')
      await setup.flush()
      await setup.renderOnce()
      const filteredFrame = setup.captureCharFrame()
      expect(filteredFrame).not.toContain('常用推荐')
      expect(filteredFrame).not.toContain('会话与工作区')
      expect(filteredFrame).toContain('/compact')

      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('none')
      expect(submitInputSpy).toHaveBeenCalledWith('/compact')

      // Reopen via Ctrl+P, verify Ctrl+X u filters to context inspector, then clear/type Ctrl+X v -> MCP modal
      setup.mockInput.pressKey('p', { ctrl: true })
      await setup.flush()
      await setup.renderOnce()
      await setup.mockInput.typeText('Ctrl+X u')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('查看剩余上下文与统计拆解')

      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      setup.mockInput.pressKey('p', { ctrl: true })
      await setup.flush()
      await setup.renderOnce()
      await setup.mockInput.typeText('Ctrl+X v')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('MCP 服务管理')

      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('mcp')
    } finally {
      await setup.dispose()
    }
  })

  it('locks B-01 wide-CJK preservation in dimmed canvas behind open account and palette modals plus deduplicated wide token counter and 44-col sidebar at 160x44', async () => {
    const { bridge, setState } = createFrameTestBridge({
      locale: 'zh-CN',
      cwd: '/Users/dev/projects/deepseek-harness/packages/tui',
      contextMeter: { totalTokens: 14300, percentUsed: 22 },
      transcript: [
        {
          kind: 'user',
          id: 'u-cjk-backdrop',
          text: '帮我检查一下当前界面布局',
          timestamp: 1700000000000,
          mode: 'followup',
        },
      ],
      fleet: {
        mcpServers: [{ name: 'filesystem', configured: true, state: 'connected' }],
        pluginBundles: [],
        skills: [],
        activeGoal: null,
        todos: [{ id: 'td-cjk', content: '对齐视觉与留白规范', status: 'in_progress' }],
        jobs: [],
        subagents: [],
        schedules: [],
        workspaceChanges: [
          {
            path: 'src/bridge/host-services.ts',
            display: 'src/bridge/host-services.ts',
            added: 85,
            deleted: 12,
          },
        ],
        turnOutline: [],
      },
    })

    const setup = await mountApp(bridge, 120, 36)
    try {
      const baseFrame = setup.captureCharFrame()
      expect(baseFrame).toContain('帮我检查一下当前界面布局')
      expect(baseFrame).toContain('Shift+Tab 切换模式')
      // Token counter appears once in the right sidebar, omitted from main bottom-right footer when sidebar is open
      expect(countSubstringOccurrences(baseFrame, '14.3k 令牌 · 22%')).toBe(1)

      // Open AccountCenterModal over 120x36 -> underlying CJK transcript and footer glyphs remain intact
      setState('activeDialog', 'account')
      await setup.flush()
      await setup.renderOnce()
      const accountModalFrame = setup.captureCharFrame()
      expect(accountModalFrame).toContain('账号与凭证中心')
      expect(accountModalFrame).toContain('帮我检查')
      expect(accountModalFrame).toContain('切换模式')

      // Open CommandPaletteModal over 120x36 -> underlying CJK transcript and footer glyphs remain intact
      setState('activeDialog', 'palette')
      await setup.flush()
      await setup.renderOnce()
      const paletteModalFrame = setup.captureCharFrame()
      expect(paletteModalFrame).toContain('命令面板')
      expect(paletteModalFrame).toContain('帮我检查')
      expect(paletteModalFrame).toContain('切换模式')

      // Close modal and resize to 160x44 -> 44-col sidebar preserves repo segment and full changed file path
      setState('activeDialog', 'none')
      setup.resize(160, 44)
      await setup.flush()
      await setup.renderOnce()
      const wide160Frame = setup.captureCharFrame()
      expect(wide160Frame).toContain('deepseek-harness/packages/tui')
      expect(countSubstringOccurrences(wide160Frame, '14.3k 令牌 · 22%')).toBe(1)
      setup.mockInput.pressKey('4', { meta: true })
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('src/bridge/host-services.ts +85 -12')
    } finally {
      await setup.dispose()
    }
  })
})

describe('FLUID-06 & FLUID-07: L2 1-step modal redirection, dirty-draft guard, and L2 focus lock over L1', () => {
  it('FLUID-06: redirects cleanly between non-dirty L2 modals in 1 step and shows 2-action dirty-draft guard on Esc', async () => {
    const { bridge, setState } = createFrameTestBridge({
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
    })
    const setup = await mountApp(bridge, 120, 36)
    try {
      setState('activeDialog', 'palette')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('命令面板')

      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush()
      setup.mockInput.pressKey('v')
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('mcp')
      expect(setup.captureCharFrame()).toContain('MCP 服务管理')

      setState('activeDialog', 'settings')
      await setup.flush()
      await setup.renderOnce()

      setup.mockInput.pressEnter()
      await setup.flush()
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.mockInput.typeText('140')
      await setup.flush()
      await setup.renderOnce()

      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      const dirtyFrame = setup.captureCharFrame()
      expect(dirtyFrame).toContain('放弃未保存修改')
      expect(dirtyFrame).toContain('继续编辑')
      expect(bridge.state.activeDialog).toBe('settings')

      setup.mockInput.pressKey('2')
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('settings')
    } finally {
      await setup.dispose()
    }
  })

  it('FLUID-07: locks keyboard focus inside L2 so arriving L1 approvals cannot be accidentally approved until L2 closes', async () => {
    const firstResolve = vi.fn()
    const secondResolve = vi.fn()
    const { bridge, setState, resolveApprovalSpy } = createFrameTestBridge({
      activeDialog: 'account',
    })
    const setup = await mountApp(bridge, 120, 36)
    try {
      setState('pendingApprovals', [
        { id: 'ap-lock-1', toolName: 'bash', reason: 'First approval', resolve: firstResolve },
        { id: 'ap-lock-2', toolName: 'edit', reason: 'Second approval', resolve: secondResolve },
      ])
      await setup.flush()
      await setup.renderOnce()

      setup.mockInput.pressKey('1')
      setup.mockInput.pressKey('y')
      setup.mockInput.pressKey('a')
      await setup.flush()
      await setup.renderOnce()
      expect(resolveApprovalSpy).not.toHaveBeenCalled()
      expect(firstResolve).not.toHaveBeenCalled()

      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('none')
      const drawerFrame = setup.captureCharFrame()
      expect(drawerFrame).toContain('1 / 2')
      expect(drawerFrame).toContain('First approval')

      setup.mockInput.pressKey('y')
      await setup.flush()
      await setup.renderOnce()
      expect(resolveApprovalSpy).toHaveBeenCalledWith('ap-lock-1', 'allowed-once')
      expect(firstResolve).toHaveBeenCalledWith('allowed-once')
      expect(setup.captureCharFrame()).toContain('Second approval')
    } finally {
      await setup.dispose()
    }
  })
})

describe('FLUID-08, FLUID-09, FLUID-10, FLUID-11 & FLUID-12: responsive sidebar, zero-shift toast, scroll lock, momentum nav, and 1-frame fold', () => {
  it('FLUID-08: renders conditional sidebar at >= 120 cols in Session view, hides at < 120 cols (100x30, 80x24) with Ctrl+X b status overlay, and preserves <model> on 1-row chrome', async () => {
    const { bridge, setState } = createFrameTestBridge({
      cwd: '/very/long/nested/workspace/directory/project-alpha',
      provider: 'deepseek-provider-enterprise',
      model: 'deepseek-reasoner-v3.2-preview',
      transcript: [
        {
          kind: 'user',
          id: 'u-session-1',
          text: 'Check responsive sidebar sections',
          timestamp: 1700000000000,
          mode: 'followup',
        },
      ],
    })
    const setup = await mountApp(bridge, 120, 36)
    try {
      const cleanWide = setup.captureCharFrame()
      expect(cleanWide).toContain('新会话')
      expect(cleanWide).toContain('0 令牌 · 0%')
      expect(cleanWide).not.toContain('待办')
      expect(cleanWide).not.toContain('变更文件')
      expect(cleanWide).not.toContain('MCP')
      expect(cleanWide).not.toContain('$0.00')

      // Populate todos, failed MCP, and workspaceChanges -> reveals those exact sections
      setState('fleet', {
        mcpServers: [{ name: 'github', configured: true, state: 'failed', lastError: 'timeout' }],
        pluginBundles: [],
        skills: [],
        activeGoal: null,
        todos: [{ id: 'td-1', content: 'Verify frames', status: 'in_progress' }],
        jobs: [],
        subagents: [],
        schedules: [],
        workspaceChanges: [{ path: 'src/app.tsx', display: 'src/app.tsx', added: 10, deleted: 2 }],
        turnOutline: [],
      })
      await setup.flush()
      await setup.renderOnce()
      const populatedWide = setup.captureCharFrame()
      expect(populatedWide).toContain('1 概览')
      expect(populatedWide).toContain('2 Team')
      expect(populatedWide).toContain('3 环境')
      expect(populatedWide).toContain('4 变更')
      expect(populatedWide).toContain('待办')
      expect(populatedWide).toContain('Verify frames')

      setup.mockInput.pressKey('3', { meta: true })
      await setup.flush()
      await setup.renderOnce()
      const envTabFrame = setup.captureCharFrame()
      expect(envTabFrame).toContain('MCP')
      expect(envTabFrame).toContain('github')

      setup.mockInput.pressKey('4', { meta: true })
      await setup.flush()
      await setup.renderOnce()
      const changesTabFrame = setup.captureCharFrame()
      expect(changesTabFrame).toContain('变更文件')
      expect(changesTabFrame).toContain('+10 -2')

      setup.mockInput.pressKey('1', { meta: true })
      await setup.flush()
      await setup.renderOnce()

      // Resize to 100x30 (< 120 default): sidebar hidden
      setup.resize(100, 30)
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).not.toContain('Verify frames')

      // Resize to 80x24: sidebar hidden, <model> preserved, metadata & status bar single-line
      setup.resize(80, 24)
      await setup.flush()
      await setup.renderOnce()
      const narrowFrame = setup.captureCharFrame()
      expect(narrowFrame).not.toContain('Verify frames')
      expect(narrowFrame).toContain('deepseek-reasoner-v3.2-preview')
      const narrowLines = narrowFrame.split('\n')
      expect(narrowLines.length).toBeLessThanOrEqual(25)

      // Ctrl+X b opens L2 status summary on narrow viewport
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush()
      setup.mockInput.pressKey('b')
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('status')
      expect(setup.captureCharFrame()).toContain('工作区与会话状态概览')

      setup.mockInput.pressEscape()
      await setup.flush()
      await setup.renderOnce()
      expect(bridge.state.activeDialog).toBe('none')
    } finally {
      await setup.dispose()
    }
  })

  it('FLUID-09: mounts and auto-dismisses Transient toast in 3000 ms with 0 layout shift and 0 icons/exclamations', async () => {
    const { bridge } = createFrameTestBridge({
      transcript: [
        { kind: 'user', id: 'u-toast', text: 'Anchor transcript line', timestamp: 1700000000000, mode: 'followup' },
      ],
    })
    const setup = await mountApp(bridge, 80, 24)
    const realSetTimeout = globalThis.setTimeout
    const capturedToasts: Array<{ cb: () => void; delay: number }> = []
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (delay === 3000) {
        capturedToasts.push({ cb: () => fn(...args), delay })
        return 0 as unknown as ReturnType<typeof setTimeout>
      }
      return realSetTimeout(fn, delay, ...args)
    }) as typeof setTimeout)
    try {
      const f0 = setup.captureCharFrame()
      const anchor0 = findLineIndex(f0, 'Anchor transcript line')
      const meta0 = findLineIndex(f0, 'deepseek-flash')
      const status0 = findLineIndex(f0, 'Ctrl+P 命令')

      bridge.pushToast?.('✓ 已保存配置！')
      await setup.flush()
      await setup.renderOnce()
      const f1 = setup.captureCharFrame()
      expect(f1).toContain('已保存配置')
      expect(f1).not.toContain('✓ 已保存配置')
      expect(f1).not.toContain('已保存配置！')
      expect(findLineIndex(f1, 'Anchor transcript line')).toBe(anchor0)
      expect(findLineIndex(f1, 'deepseek-flash')).toBe(meta0)
      expect(findLineIndex(f1, 'Ctrl+P 命令')).toBe(status0)

      expect(capturedToasts.length).toBe(1)
      expect(capturedToasts[0]?.delay).toBe(3000)
      capturedToasts[0]?.cb()
      await setup.flush()
      await setup.renderOnce()
      const f2 = setup.captureCharFrame()
      expect(f2).not.toContain('已保存配置')
      expect(findLineIndex(f2, 'Anchor transcript line')).toBe(anchor0)
      expect(findLineIndex(f2, 'deepseek-flash')).toBe(meta0)
      expect(findLineIndex(f2, 'Ctrl+P 命令')).toBe(status0)
      expect(f2).toBe(f0)
    } finally {
      setTimeoutSpy.mockRestore()
      await setup.dispose()
    }
  })

  it('FLUID-10: locks viewport on PageUp during background streaming with ↓ 回到底部 and clears on End', async () => {
    const historyLines = Array.from({ length: 40 }, (_, i) => `History line ${String(i + 1).padStart(2, '0')}`).join('\n')
    const { bridge, setState } = createFrameTestBridge({
      agentStatus: 'running',
      transcript: [
        {
          kind: 'assistant',
          id: 'hist-1',
          turn: 1,
          step: 1,
          text: historyLines,
          reasoning: '',
          streaming: true,
        },
      ],
    })
    const setup = await mountApp(bridge, 80, 24)
    try {
      expect(setup.captureCharFrame()).not.toContain('↓ 回到底部')

      setup.mockInput.pressKey('\u001B[5~')
      await setup.flush()
      await setup.renderOnce()
      const scrolledFrame = setup.captureCharFrame()
      expect(scrolledFrame).toContain('↓ 回到底部')
      const topLine = scrolledFrame.split('\n').find((l) => l.includes('History line')) ?? ''
      expect(topLine.length).toBeGreaterThan(0)

      for (let k = 1; k <= 10; k += 1) {
        const cur = bridge.state.transcript[0]
        if (cur && cur.kind === 'assistant') {
          setState('transcript', [{ ...cur, text: `${cur.text}\nStreamed tail ${String(k)}` }])
        }
        await setup.flush()
        await setup.renderOnce()
      }
      const afterStreamFrame = setup.captureCharFrame()
      expect(afterStreamFrame).toContain('↓ 回到底部')
      expect(afterStreamFrame).toContain(topLine.trim())

      setup.mockInput.pressKey('END')
      await setup.flush()
      await setup.renderOnce()
      const atBottomFrame = setup.captureCharFrame()
      expect(atBottomFrame).not.toContain('↓ 回到底部')
      expect(atBottomFrame).toContain('Streamed tail 10')
    } finally {
      await setup.dispose()
    }
  })

  it('FLUID-11: supports 4-gear momentum navigation and soft boundary clamping in a 60-item L2 list', async () => {
    const sixtySkills = Array.from({ length: 60 }, (_, i) => ({
      name: `skill-${String(i + 1).padStart(2, '0')}`,
      description: `Skill description ${String(i + 1)}`,
    }))
    const { bridge } = createFrameTestBridge({
      activeDialog: 'skills',
      fleet: {
        mcpServers: [],
        pluginBundles: [],
        skills: sixtySkills,
        activeGoal: null,
        todos: [],
        jobs: [],
        subagents: [],
        schedules: [],
        workspaceChanges: [],
        turnOutline: [],
      },
    })
    const setup = await mountApp(bridge, 80, 24)
    try {
      expect(setup.captureCharFrame()).toContain('第 1 / 60 项')

      setup.mockInput.pressArrow('down')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('第 2 / 60 项')

      setup.mockInput.pressKey('\u001B[6~')
      await setup.flush()
      await setup.renderOnce()
      const afterPageDown = setup.captureCharFrame()
      const match = /第 (\d+) \/ 60 项/.exec(afterPageDown)
      expect(Number(match?.[1] ?? 0)).toBeGreaterThanOrEqual(7)

      setup.mockInput.pressKey('END')
      setup.mockInput.pressArrow('down')
      setup.mockInput.pressArrow('down')
      setup.mockInput.pressKey('\u001B[6~')
      await setup.flush()
      await setup.renderOnce()
      const atEndFrame = setup.captureCharFrame()
      expect(atEndFrame).toContain('第 60 / 60 项')
      expect(atEndFrame).not.toContain('\x07')

      setup.mockInput.pressKey('HOME')
      setup.mockInput.pressArrow('up')
      setup.mockInput.pressArrow('up')
      setup.mockInput.pressArrow('up')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('第 1 / 60 项')

      await setup.mockInput.typeText('zzzz-no-match')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('第 0 / 0 项')

      for (let i = 0; i < 'zzzz-no-match'.length; i += 1) {
        setup.mockInput.pressBackspace()
      }
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('第 1 / 60 项')
    } finally {
      await setup.dispose()
    }
  })

  it('FLUID-12: folds and expands 15-line reasoning and 30-line !command output in 1 frame with 0 timers', async () => {
    const reasoning15 = Array.from({ length: 15 }, (_, i) => `Thought step ${String(i + 1)}`).join('\n')
    const shell30 = Array.from({ length: 30 }, (_, i) => `out-line-${String(i + 1)}`).join('\n')
    const { bridge } = createFrameTestBridge({
      showReasoning: false,
      transcript: [
        {
          kind: 'assistant',
          id: 'a-fold',
          turn: 1,
          step: 1,
          reasoning: reasoning15,
          text: 'Final concise answer.',
          streaming: false,
        },
      ],
      shellExecutions: [
        {
          id: 'sh-fold',
          command: 'seq 1 30',
          stdout: shell30,
          stderr: '',
          status: 'done',
          exitCode: 0,
          startedAt: Date.now(),
          collapsed: true,
        },
      ],
    })
    const setup = await mountApp(bridge, 120, 36)
    try {
      const fCollapsed = setup.captureCharFrame()
      expect(fCollapsed).toContain('+ 思考过程 · 15 行')
      expect(fCollapsed).not.toContain('Thought step 1')
      expect(fCollapsed).toContain('30')

      bridge.toggleReasoning()
      await setup.flush()
      await setup.renderOnce()
      const fReasoningExpanded = setup.captureCharFrame()
      expect(fReasoningExpanded).toContain('- 思考过程 · 15 行')
      expect(fReasoningExpanded).toContain('Thought step 1')
      expect(fReasoningExpanded).toContain('Thought step 15')

      bridge.toggleReasoning()
      bridge.toggleShellOutputCollapsed?.('sh-fold')
      await setup.flush()
      await setup.renderOnce()
      const fShellExpanded = setup.captureCharFrame()
      expect(fShellExpanded).toContain('out-line-1')
      expect(fShellExpanded).toContain('共 30 行输出')

      bridge.toggleShellOutputCollapsed?.('sh-fold')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toBe(fCollapsed)
    } finally {
      await setup.dispose()
    }
  })
})

describe('FLUID-13 & FLUID-14: persistent inlineErrors, secret masking, and UI/README external reader hygiene audit', () => {
  it('FLUID-13: persists inlineErrors > 5000 ms on SSRF error, masks API keys with •, and blocks permission switch while !shell runs', async () => {
    const { bridge } = createFrameTestBridge({
      activeDialog: 'account',
      shellExecutions: [
        {
          id: 'sh-busy',
          command: 'sleep 10',
          stdout: '',
          stderr: '',
          status: 'running',
          exitCode: null,
          startedAt: Date.now(),
          collapsed: false,
        },
      ],
    })
    const setup = await mountApp(bridge, 120, 36)
    const realSetTimeout = globalThis.setTimeout
    const scheduledErrorTimers: number[] = []
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (typeof delay === 'number' && delay >= 1000) {
        scheduledErrorTimers.push(delay)
      }
      return realSetTimeout(fn, delay, ...args)
    }) as typeof setTimeout)
    try {
      await bridge.submitSshOAuthCallback?.('http://evil.example:43123/oauth/callback?code=a&state=b')
      await bridge.setPermissionPreset?.('read-only')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('回调地址不符合本地回环源策略')

      expect(scheduledErrorTimers).toEqual([])
      expect(setup.captureCharFrame()).toContain('回调地址不符合本地回环源策略')
      expect(bridge.state.inlineErrors?.permission).toBeTruthy()
      setTimeoutSpy.mockRestore()

      setup.mockInput.pressTab()
      await setup.flush()
      await setup.renderOnce()
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.mockInput.typeText('sk-' + 'plaintext-secret-999')
      await setup.flush()
      await setup.renderOnce()
      const maskedFrame = setup.captureCharFrame()
      expect(maskedFrame).toContain('•••')
      expect(maskedFrame).not.toContain('sk-' + 'plaintext-secret-999')
    } finally {
      setTimeoutSpy.mockRestore()
      await setup.dispose()
    }
  })

  it('FLUID-14: audits src/ UI copy and README.md for 0 internal swarm/layer jargon, 0 sandbox paths, and 0 prose exclamation marks', async () => {
    async function collectTsFiles(dir: string): Promise<string[]> {
      const entries = await readdir(dir, { withFileTypes: true })
      const out: string[] = []
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          out.push(...(await collectTsFiles(full)))
        } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
          out.push(full)
        }
      }
      return out
    }

    const files = await collectTsFiles(SRC_ROOT)
    const stringLiteralRe = /'([^'\\\n]*(?:\\.[^'\\\n]*)*)'|"([^"\\\n]*(?:\\.[^"\\\n]*)*)"/g
    const forbiddenJargonRe = /\b(?:L0|L1|L2|M3|M4|B-0\d|T-1\d|anti-pattern|non-defensive)\b/i

    const violations: string[] = []
    for (const file of files) {
      const content = await readFile(file, 'utf8')
      const stripped = content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|\s)\/\/.*$/gm, '')
      for (const match of stripped.matchAll(stringLiteralRe)) {
        const literal = match[1] ?? match[2] ?? ''
        if (forbiddenJargonRe.test(literal)) {
          violations.push(`${path.relative(SRC_ROOT, file)}: jargon "${literal}"`)
        }
        if (literal.includes('！')) {
          violations.push(`${path.relative(SRC_ROOT, file)}: fullwidth exclamation "${literal}"`)
        }
        if (
          literal.includes('!') &&
          literal !== '!' &&
          !literal.includes('!command') &&
          !literal.includes('!shell') &&
          !literal.includes('! shell') &&
          !literal.includes('!git') &&
          !literal.includes('!终端') &&
          !literal.includes('!命令') &&
          !literal.includes('! 终端') &&
          !literal.includes('after !') &&
          !literal.includes('! 后') &&
          !literal.startsWith('!') &&
          !literal.includes('[！!]')
        ) {
          violations.push(`${path.relative(SRC_ROOT, file)}: exclamation "${literal}"`)
        }
      }
    }

    const readmeText = await readFile(path.join(PACKAGE_ROOT, 'README.md'), 'utf8')
    expect(readmeText).toContain('v0.7.0')
    expect(readmeText).not.toContain('v0.6.0')
    expect(readmeText).not.toContain('v0.5.0')
    expect(readmeText).not.toContain('v0.4.0')
    expect(readmeText).not.toContain('v0.3.0')
    expect(readmeText).toContain('--port')
    expect(readmeText).toContain('DSH_TUI_PORT')
    expect(readmeText).toContain('120')
    expect(readmeText).toContain('ssh -L')
    expect(readmeText).toContain('OSC-52')
    expect(readmeText).toContain('Kitty')
    expect(readmeText).toContain('Sixel')
    expect(readmeText).toContain('Half-block')
    expect(readmeText).not.toMatch(
      /\b(?:REQ-[A-Z0-9]+|T-0\d|T-1\d|M0|M1|M2|M3|M4|B-0\d|FLUID-\d+|L0|L1|L2|anti-pattern|non-defensive)\b/i,
    )
    expect(readmeText).not.toContain('/working_dir/')
    expect(readmeText).not.toContain('artifacts/file_generation')
    expect(readmeText).not.toContain('！')

    const readmeWithoutInlineCode = readmeText
      .replace(/```[\s\S]*?```/g, '')
      .replace(/`[^`\n]+`/g, '')
    if (readmeWithoutInlineCode.includes('!')) {
      violations.push('README.md contains unescaped exclamation mark in prose or headings')
    }

    expect(violations).toEqual([])

    // Verify canonical dsh-session: URI + @[label](uri) encoding and live image/offload projection
    const uri99 = encodeCanonicalSessionUri('sess-ref-99')
    expect(uri99).toBe(`dsh-session:${Buffer.from(JSON.stringify('sess-ref-99'), 'utf8').toString('base64url')}`)
    expect(formatCanonicalSessionMention('sess-ref-99', 'Design [v2]\\draft')).toBe(`@[Design [v2\\]\\\\draft](${uri99})`)
    const [ctx, sid, followups] = [new Context(), SessionId('sess-offload-main'), [] as UserMessage[]]
    let delayedResolve: ((val: { data: Uint8Array }) => void) | undefined
    const readImageSpy = vi.fn((ref: { attachmentId: string }) => (
      ref.attachmentId === 'att-live-user' ? new Promise<{ data: Uint8Array }>((res) => { delayedResolve = res }) : Promise.resolve({ data: new Uint8Array([137, 80, 78, 71]) })
    ))
    const imageHostPathSpy = vi.fn((ref: { attachmentId: string }) => `/tmp/${ref.attachmentId}.png`)
    const imgBlock = (id: string, name: string) => ({ type: 'image' as const, attachment: { attachmentId: id, name, mediaType: 'image/png' as const, bytes: 64, width: 16, height: 16 } })
    const replayEvents: SessionEvent[] = [{ type: 'user/message', seq: SessionSeq(1), time: 1700000000100, data: { id: 'u-rep', source: { kind: 'user' }, content: [imgBlock('att-rep', 'rep.png'), { type: 'text', text: 'replayed' }] } } as unknown as SessionEvent]
    const session = {
      id: sid, header: { id: sid, version: 1, createdAt: 1700000000000, cwd: '/workspace/demo' },
      events: () => replayEvents, readEvents: async () => [...replayEvents], requestHeader: () => undefined,
      deriveEventMessage: (ev: SessionEvent) => (ev.seq === 1 ? { id: 'u-rep', role: 'user', source: { kind: 'user' }, content: [{ ...imgBlock('att-rep', 'rep.png'), offloaded: true }, { type: 'text', text: 'replayed' }] } : null),
    } as unknown as Session
    const agent = { id: sid, session, ctx: new Context(), status: 'idle' as const, model: { current: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), select: () => {} }, followup: (m: UserMessage) => { followups.push(m) }, steer: () => {}, cancel: () => {} }
    ctx.provide('sessions', { get: () => session, list: () => [session], flush: async () => true })
    ctx.provide('agents', { create: async () => ({ agent, dispose: async () => {} }), resume: async () => ({ agent, dispose: async () => {} }), get: () => agent, list: () => [agent] })
    ctx.provide('commands', { list: () => [], find: () => undefined, execute: async () => undefined })
    ctx.provide('tools', { get: () => undefined, getAll: () => [] })
    ctx.provide('attachments', { readImage: readImageSpy, imageHostPath: imageHostPathSpy })
    ctx.provide('sessionReferenceResolver', { listCandidates: vi.fn(async () => [{ sessionId: 'sess-ref-99', label: 'design-review', displayTitle: 'Design Review' }]) })
    const liveBridge = await createCordisTuiBridge({ ctx, startup: { cwd: '/workspace/demo', resumeSessionId: sid } })
    try {
      const replayedUser = liveBridge.state.transcript.find((it) => it.kind === 'user' && it.seq === 1)
      expect(replayedUser?.kind === 'user' && replayedUser.images?.[0]?.offloaded).toBe(true)
      expect(readImageSpy).not.toHaveBeenCalled()
      expect(imageHostPathSpy).not.toHaveBeenCalled()
      const mentions = await liveBridge.queryFileMentions('check @session:des', 18)
      expect(mentions[0]).toMatchObject({ candidate: { path: 'session:sess-ref-99', kind: 'file' }, formattedMention: '@session:Design Review', replacementLine: `check @[Design Review](${uri99}) ` })
      await liveBridge.submitInput('compare @session:sess-ref-99 and @session:"sess-q-2"')
      const sentText = followups[0]?.content.find((b) => b.type === 'text')
      expect(sentText?.type === 'text' ? sentText.text : '').toBe(`compare ${formatCanonicalSessionMention('sess-ref-99', 'sess-ref-99')} and ${formatCanonicalSessionMention('sess-q-2', 'sess-q-2')}`)
      ctx.emit('session/event', session, { type: 'user/message', seq: SessionSeq(2), time: 1700000000200, data: { id: 'u-live', source: { kind: 'user' }, content: [imgBlock('att-live-user', 'live.png'), imgBlock('att-keep', 'keep.png'), { type: 'text', text: 'two imgs' }] } } as unknown as SessionEvent)
      ctx.emit('session/event', session, { type: 'tool/call', seq: SessionSeq(3), time: 1700000000300, data: { turn: 1, step: 1, callId: 'call-img-1', name: 'screenshot', arguments: '{}' } } as unknown as SessionEvent)
      ctx.emit('session/event', session, { type: 'tool/result', seq: SessionSeq(4), time: 1700000000400, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'call-img-1', isError: false, content: [imgBlock('att-tool-1', 'shot.png')] } } } as unknown as SessionEvent)
      await new Promise((r) => setTimeout(r, 15))
      ctx.emit('session/event', session, { type: 'image/offload', seq: SessionSeq(5), time: 1700000000500, data: { targets: [{ seq: 2, imageIndexes: [0] }, { seq: 4, imageIndexes: [0] }] } } as unknown as SessionEvent)
      delayedResolve?.({ data: new Uint8Array([137, 80, 78, 71]) })
      await new Promise((r) => setTimeout(r, 15))
      const liveUser = liveBridge.state.transcript.find((it) => it.kind === 'user' && it.seq === 2)
      expect(liveUser?.kind === 'user' && liveUser.images?.[0]).toMatchObject({ id: 'att-live-user', offloaded: true })
      expect(liveUser?.kind === 'user' && liveUser.images?.[0]?.pngBytes).toBeUndefined()
      expect(liveUser?.kind === 'user' && liveUser.images?.[0]?.hostPath).toBeUndefined()
      expect(liveUser?.kind === 'user' && liveUser.images?.[1]?.pngBytes).toBeInstanceOf(Uint8Array)
      const toolItem = liveBridge.state.transcript.find((it) => it.kind === 'tool' && it.callId === 'call-img-1')
      expect(toolItem?.kind === 'tool' && toolItem.card.resultSeq).toBe(4)
      expect(toolItem?.kind === 'tool' && toolItem.card.images?.[0]).toMatchObject({ id: 'att-tool-1', offloaded: true })
      expect(toolItem?.kind === 'tool' && toolItem.card.images?.[0]?.pngBytes).toBeUndefined()
      expect(toolItem?.kind === 'tool' && toolItem.card.images?.[0]?.hostPath).toBeUndefined()
      const offloadSetup = await mountApp(liveBridge, 120, 36)
      try { expect(offloadSetup.captureCharFrame()).toContain('[图像已卸载] live.png') } finally { await offloadSetup.dispose() }
    } finally { await liveBridge.dispose() }
  })
})

function crc32Png(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(typeAscii: string, data: Uint8Array): Buffer {
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.byteLength, 0)
  const typeBuf = Buffer.from(typeAscii, 'ascii')
  const body = Buffer.concat([typeBuf, Buffer.from(data)])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32Png(body), 0)
  return Buffer.concat([lenBuf, body, crcBuf])
}

function buildContrastingRgbaPng(width = 32, height = 16): Uint8Array {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const stride = 1 + width * 4
  const raw = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * stride
    raw[rowOffset] = 0 // filter None
    const isEvenPairRow = y % 2 === 0
    for (let x = 0; x < width; x += 1) {
      const px = rowOffset + 1 + x * 4
      if (isEvenPairRow) {
        raw[px] = x < width / 2 ? 250 : 60
        raw[px + 1] = x < width / 2 ? 178 : 210
        raw[px + 2] = x < width / 2 ? 131 : 140
        raw[px + 3] = 255
      } else {
        raw[px] = 24
        raw[px + 1] = 48
        raw[px + 2] = 180
        raw[px + 3] = 255
      }
    }
  }
  const compressed = deflateSync(raw)
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const full = Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', new Uint8Array(0)),
  ])
  return new Uint8Array(full)
}

describe('v0.5.0 Terminal <image>, ImagePreviewModal, Remaining Context & Breakdown, Deliverables, GoalBar, History, and Fleet Modals', () => {
  it('renders half-block pixel glyphs for inline <image> across User, Assistant, Deliverables, and Tool cards (100x30 & 120x36), [图像已卸载] without pixel blocks, and ImagePreviewModal with protocol badges & CJK background preservation', async () => {
    const pngBytes = buildContrastingRgbaPng(32, 16)
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-tui-img-'))
    const samplePngPath = path.join(tmpDir, 'latency-chart.png')
    const secondPngPath = path.join(tmpDir, 'topology.png')
    await writeFile(samplePngPath, pngBytes)
    await writeFile(secondPngPath, pngBytes)

    try {
      for (const [w, h] of [[100, 30], [120, 36]] as const) {
        const { bridge, setState, copyToClipboardSpy, openPathInAppSpy } = createFrameTestBridge({
          locale: 'zh-CN',
          terminalCapabilities: {
            graphicsProtocol: 'blocks',
            truecolor: true,
          },
          transcript: [
            {
              kind: 'user',
              id: 'u-img-1',
              text: '帮我检查图像渲染细节',
              timestamp: 1700000000000,
              mode: 'followup',
              images: [
                {
                  id: 'att-u-1',
                  name: 'latency-chart.png',
                  mediaType: 'image/png',
                  bytes: pngBytes.byteLength,
                  width: 32,
                  height: 16,
                  hostPath: samplePngPath,
                  pngBytes,
                },
              ],
            },
            {
              kind: 'assistant',
              id: 'a-img-1',
              turn: 1,
              step: 1,
              text: '已完成架构拓扑渲染。',
              reasoning: '',
              streaming: false,
              images: [
                {
                  id: 'att-a-1',
                  name: 'topology.png',
                  mediaType: 'image/png',
                  bytes: pngBytes.byteLength,
                  width: 32,
                  height: 16,
                  hostPath: secondPngPath,
                  pngBytes,
                },
              ],
            },
            {
              kind: 'tool',
              id: 't-img-1',
              callId: 'call-shot-1',
              card: {
                callId: 'call-shot-1',
                toolName: 'render_plot',
                turn: 1,
                step: 1,
                status: 'completed',
                rawArguments: '{}',
                callView: { card: 'generic', title: 'render_plot' },
                resultView: { card: 'generic', title: 'render_plot', content: [{ type: 'text', text: 'plot ok' }] },
                fallbackText: 'plot ok',
                images: [
                  {
                    id: 'att-tool-plot',
                    name: 'tool-plot.png',
                    mediaType: 'image/png',
                    bytes: pngBytes.byteLength,
                    pngBytes,
                  },
                ],
              },
            },
            {
              kind: 'deliverables',
              id: 'deliv-img-1',
              turn: 1,
              callId: 'call-present-1',
              timestamp: 1700000001000,
              files: [
                {
                  path: samplePngPath,
                  displayPath: 'latency-chart.png',
                  description: '延迟分位对比图',
                  turn: 1,
                  callId: 'call-present-1',
                  hostPath: samplePngPath,
                  isImage: true,
                },
              ],
            },
          ],
        })

        const setup = await mountApp(bridge, w, h)
        try {
          await new Promise((r) => setTimeout(r, 95))
          await setup.flush()
          await setup.renderOnce()

          const liveImgFrame = setup.captureCharFrame()
          // Bottom of sticky-scrolled transcript shows ToolCardView <image> and DeliverablesBlock <image>
          expect(liveImgFrame).toContain('[图像] tool-plot.png')
          expect(liveImgFrame).toContain('已交付文件 · 1')
          expect(liveImgFrame).toContain('latency-chart.png · 延迟分位对比图')
          expect(/[▀▄]/.test(liveImgFrame)).toBe(true)

          // Scroll to top via Home / PageUp to verify UserMessageBlock & AssistantMessageBlock inline <image> half-blocks too
          setup.mockInput.pressKey('\u001B[5~')
          setup.mockInput.pressKey('\u001B[5~')
          await setup.flush()
          await setup.renderOnce()
          const topImgFrame = setup.captureCharFrame()
          expect(topImgFrame).toContain('latency-chart.png')
          expect(topImgFrame).toContain('topology.png')
          expect(/[▀▄]/.test(topImgFrame)).toBe(true)

          // Open ImagePreviewModal via Ctrl+X i -> gathers unique images, renders protocol badge, cycles Left/Right, copies path, opens externally, and preserves underlying CJK glyphs
          setup.mockInput.pressKey('x', { ctrl: true })
          await setup.flush()
          setup.mockInput.pressKey('i')
          await setup.flush()
          await new Promise((r) => setTimeout(r, 85))
          await setup.flush()
          await setup.renderOnce()

          expect(bridge.state.activeDialog).toBe('image-preview')
          const modalFrame1 = setup.captureCharFrame()
          expect(modalFrame1).toContain('终端图像预览 (1 / 3) · Half-block 24-bit')
          expect(/[▀▄]/.test(modalFrame1)).toBe(true)
          if (w === 120) {
            expect(modalFrame1).toContain('切换模式')
          }

          // Switch terminal capability to Kitty and Sixel -> header badge updates dynamically
          bridge.updateTerminalCapabilities?.({ graphicsProtocol: 'kitty', kittyGraphics: true })
          await setup.flush()
          await setup.renderOnce()
          expect(setup.captureCharFrame()).toContain('Kitty Graphics')

          bridge.updateTerminalCapabilities?.({ graphicsProtocol: 'sixel', kittyGraphics: false, sixelGraphics: true })
          await setup.flush()
          await setup.renderOnce()
          expect(setup.captureCharFrame()).toContain('· Sixel')

          // Right arrow cycles to 2 / 3, Left arrow cycles back to 1 / 3
          setup.mockInput.pressArrow('right')
          await setup.flush()
          await setup.renderOnce()
          expect(setup.captureCharFrame()).toContain('(2 / 3)')

          setup.mockInput.pressArrow('left')
          await setup.flush()
          await setup.renderOnce()
          expect(setup.captureCharFrame()).toContain('(1 / 3)')

          // [c] copies path and [o] opens in external app
          setup.mockInput.pressKey('c')
          await setup.flush()
          expect(copyToClipboardSpy).toHaveBeenCalledWith(samplePngPath, '已复制图像路径')

          setup.mockInput.pressKey('o')
          await setup.flush()
          expect(openPathInAppSpy).toHaveBeenCalledWith(samplePngPath)

          setup.mockInput.pressEscape()
          await setup.flush()
          await setup.renderOnce()
          expect(bridge.state.activeDialog).toBe('none')

          // Verify offloaded: true renders [图像已卸载] with 0 pixel half-blocks
          setState('transcript', [
            {
              kind: 'user',
              id: 'u-off-1',
              text: '历史轮次消息',
              timestamp: 1700000000000,
              mode: 'followup',
              images: [{ id: 'off-1', name: 'old-user.png', mediaType: 'image/png', offloaded: true }],
            },
            {
              kind: 'assistant',
              id: 'a-off-1',
              turn: 1,
              step: 1,
              text: '历史轮次回复',
              reasoning: '',
              streaming: false,
              images: [{ id: 'off-2', name: 'old-assistant.png', mediaType: 'image/png', offloaded: true }],
            },
            {
              kind: 'tool',
              id: 't-off-1',
              callId: 'call-off-1',
              card: {
                callId: 'call-off-1',
                toolName: 'render_plot',
                turn: 1,
                step: 1,
                status: 'completed',
                rawArguments: '{}',
                callView: { card: 'generic', title: 'render_plot' },
                resultView: { card: 'generic', title: 'render_plot', content: [{ type: 'text', text: 'done' }] },
                fallbackText: 'done',
                images: [{ id: 'off-3', name: 'old-tool.png', mediaType: 'image/png', offloaded: true }],
              },
            },
          ])
          await new Promise((r) => setTimeout(r, 40))
          await setup.flush()
          await setup.renderOnce()
          const offloadedFrame = setup.captureCharFrame()
          expect(offloadedFrame).toContain('[图像已卸载] old-user.png')
          expect(offloadedFrame).toContain('[图像已卸载] old-assistant.png')
          expect(offloadedFrame).toContain('[图像已卸载] old-tool.png')
          expect(/[▀▄]/.test(offloadedFrame)).toBe(false)
        } finally {
          await setup.dispose()
        }
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('renders remaining context window in single-column status bar (>= 88 cols), two-column right sidebar with Deliverables section, and StatusSummaryModal 16-cell gauge, breakdown, cache hit %, and TTFT/tok/s', async () => {
    const richContextMeter = {
      totalTokens: 18_400,
      contextWindow: 128_000,
      remainingTokens: 109_600,
      percentUsed: 14.4,
      percentRemaining: 85.6,
      pressureSource: 'projected' as const,
      breakdown: {
        systemTokens: 4_200,
        toolsTokens: 3_800,
        messageTokens: 10_400,
      },
      usage: {
        uncachedInputTokens: 2_800,
        cacheReadTokens: 12_000,
        cacheWriteTokens: 600,
        outputTokens: 3_000,
        cacheHitPercent: 77.9,
      },
      sessionStats: {
        turns: 4,
        steps: 9,
        llmMs: 6_200,
        toolMs: 1_800,
        ttftMs: 1_700,
        ttftSteps: 5,
        decodeMs: 4_000,
        decodeTokens: 184,
        avgTtftMs: 340,
        decodeTokPerSec: 46,
      },
    }

    const { bridge, setState } = createFrameTestBridge({
      locale: 'zh-CN',
      contextMeter: richContextMeter,
      transcript: [
        {
          kind: 'user',
          id: 'u-ctx-1',
          text: '检查上下文构成与遥测统计',
          timestamp: 1700000000000,
          mode: 'followup',
        },
      ],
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
        deliverables: [
          {
            path: '/workspace/demo/report.pdf',
            displayPath: 'report.pdf',
            description: '架构报告',
            turn: 1,
            callId: 'c-deliv-1',
            isImage: false,
          },
          {
            path: '/workspace/demo/chart.png',
            displayPath: 'chart.png',
            description: '吞吐图',
            turn: 1,
            callId: 'c-deliv-2',
            isImage: true,
          },
        ],
      },
    })

    // 1. Single-column viewport (96x28 >= 88 cols): status bar displays remaining context inline
    const singleSetup = await mountApp(bridge, 96, 28)
    try {
      const singleFrame = singleSetup.captureCharFrame()
      expect(singleFrame).toContain('18.4k / 128k (14%)')
      expect(singleFrame).toContain('剩余 109.6k / 128k (86%)')
      expect(singleFrame).not.toContain('$')

      // Compact single-column viewport (80x24 < 88 cols): status bar renders base meter on 1 single non-wrapping line
      singleSetup.resize(80, 24)
      await singleSetup.flush()
      await singleSetup.renderOnce()
      const compactFrame = singleSetup.captureCharFrame()
      const compactLines = compactFrame.replace(/\n$/, '').split('\n')
      expect(compactLines).toHaveLength(24)
      const compactMeterRows = compactLines.filter((line) => line.includes('18.4k / 128k (14%)'))
      expect(compactMeterRows).toHaveLength(1)
      expect(compactMeterRows[0]).toContain('Ctrl+P 命令')
      expect(compactFrame).not.toContain('剩余 109.6k')
      expect(compactFrame).not.toContain('$')

      // Resize to two-column (120x36): right sidebar displays remaining context + tok/s + 交付物 section
      singleSetup.resize(120, 36)
      await singleSetup.flush()
      await singleSetup.renderOnce()
      const wideFrame = singleSetup.captureCharFrame()
      expect(wideFrame).toContain('18.4k / 128k (14%)')
      expect(wideFrame).toContain('剩余 109.6k')
      expect(wideFrame).toContain('46 tok/s')

      // Switch to tab 4 (4 变更) to verify 交付物 section
      singleSetup.mockInput.pressKey('4', { meta: true })
      await singleSetup.flush()
      await singleSetup.renderOnce()
      const wideTab4Frame = singleSetup.captureCharFrame()
      expect(wideTab4Frame).toContain('交付物')
      expect(wideTab4Frame).toContain('◈ report.pdf')
      expect(wideTab4Frame).toContain('▣ chart.png')

      // Switch back to tab 1 and resize to 160x44 (44-col wide sidebar): full remaining context + tok/s line fits unellipsized
      singleSetup.mockInput.pressKey('1', { meta: true })
      await singleSetup.flush()
      await singleSetup.renderOnce()
      singleSetup.resize(160, 44)
      await singleSetup.flush()
      await singleSetup.renderOnce()
      const wide160Frame = singleSetup.captureCharFrame()
      expect(wide160Frame).toContain('剩余 109.6k / 128k (86%)')
      expect(wide160Frame).toContain('首字 340ms · 46 tok/s')
      singleSetup.resize(120, 36)
      await singleSetup.flush()
      await singleSetup.renderOnce()

      // Open StatusSummaryModal (Ctrl+X u) -> 16-cell gauge bar, 系统/工具/消息 breakdown, 缓存命中, 首字 & tok/s
      setState('activeDialog', 'status')
      await singleSetup.flush()
      await singleSetup.renderOnce()
      const statusModalFrame = singleSetup.captureCharFrame()
      expect(statusModalFrame).toContain('工作区与会话状态概览')
      expect(statusModalFrame).toContain('██░░░░░░░░░░░░░░')
      expect(statusModalFrame).toContain('剩余 109.6k / 128k (86%)')
      expect(statusModalFrame).toContain('构成: 系统 4.2k · 工具 3.8k · 消息 10.4k')
      expect(statusModalFrame).toContain('缓存命中 12k / 78%')
      expect(statusModalFrame).toContain('首字 340ms · 46 tok/s')
      expect(statusModalFrame).toContain('图像协议: Half-block')
    } finally {
      await singleSetup.dispose()
    }
  })

  it('renders DeliverablesBlock, clickable ActionCardBlock verbs, conditional 1-row GoalBar, Up/Down prompt history with stashedDraft, and staged @image/@file removal', async () => {
    const {
      bridge,
      setState,
      triggerActionCardSpy,
      pauseResumeGoalSpy,
      removeStagedAttachmentSpy,
    } = createFrameTestBridge({
      locale: 'zh-CN',
      promptHistory: ['第一条历史提示', '第二条历史提示'],
      attachedImages: [{ path: 'diagram.png', mediaType: 'image/png', bytes: 2048 }],
      attachedFiles: [{ path: 'docs/spec.pdf', name: 'spec.pdf', bytes: 4096 }],
      transcript: [
        {
          kind: 'user',
          id: 'u-flow-1',
          text: '生成交付报告',
          timestamp: 1700000000000,
          mode: 'followup',
        },
        {
          kind: 'deliverables',
          id: 'deliv-flow-1',
          turn: 1,
          callId: 'call-p-1',
          timestamp: 1700000001000,
          files: [
            {
              path: '/workspace/demo/arch.pdf',
              displayPath: 'arch.pdf',
              description: '系统设计稿',
              turn: 1,
              callId: 'call-p-1',
              isImage: false,
            },
          ],
        },
      ],
      fleet: {
        mcpServers: [],
        pluginBundles: [],
        skills: [],
        activeGoal: {
          id: 'g-1',
          revision: 1,
          objective: '完成终端多模态测试覆盖',
          phase: 'active',
          roundsStarted: 2,
          maxGoalRounds: 8,
        },
        todos: [],
        jobs: [],
        subagents: [],
        schedules: [],
        workspaceChanges: [],
        turnOutline: [],
        actionCards: [
          {
            cardId: 'card-1',
            turn: 1,
            action: 'enable_plugin',
            title: '启用图表工具扩展包',
            brief: '一键加载绘图扩展能力',
            verbs: ['enable', 'dismiss'],
            phase: 'proposed',
          },
        ],
      },
    })

    const setup = await mountApp(bridge, 100, 30)
    try {
      const f0 = setup.captureCharFrame()
      expect(f0).toContain('已交付文件 · 1')
      expect(f0).toContain('arch.pdf · 系统设计稿')
      expect(f0).toContain('启用图表工具扩展包')
      expect(f0).toContain('[enable]')
      expect(f0).toContain('目标 (进行中): 完成终端多模态测试覆盖 · 2/8')
      expect(f0).toContain('[图像] diagram.png [×]')
      expect(f0).toContain('[文件] spec.pdf [×]')

      // Click [enable] verb on ActionCardBlock -> invokes triggerActionCard('card-1', 'enable')
      const verbRow = findLineIndex(f0, '[enable]')
      const verbCol = (f0.split('\n')[verbRow] ?? '').indexOf('[enable]')
      expect(verbRow).toBeGreaterThan(0)
      expect(verbCol).toBeGreaterThanOrEqual(0)
      await setup.mockMouse.click(verbCol + 2, verbRow)
      await setup.flush()
      expect(triggerActionCardSpy).toHaveBeenCalledWith('card-1', 'enable')

      // Click GoalBar -> pauses active goal; paused and blocked states render; complete/null takes 0 rows
      const goalRow = findLineIndex(f0, '目标 (进行中)')
      expect(goalRow).toBeGreaterThan(0)
      await setup.mockMouse.click(10, goalRow)
      await setup.flush()
      await setup.renderOnce()
      expect(pauseResumeGoalSpy).toHaveBeenCalledWith('pause')
      expect(setup.captureCharFrame()).toContain('目标 (已暂停)')

      setState('fleet', {
        ...bridge.state.fleet!,
        activeGoal: { ...bridge.state.fleet!.activeGoal!, phase: 'blocked' },
      })
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('目标 (受阻)')

      const blockedFrame = setup.captureCharFrame()
      const goalLineBeforeComplete = findLineIndex(blockedFrame, '目标 (受阻)')
      const stagedLineBeforeComplete = findLineIndex(blockedFrame, '[图像] diagram.png [×]')
      expect(goalLineBeforeComplete).toBe(stagedLineBeforeComplete - 1)

      setState('fleet', {
        ...bridge.state.fleet!,
        activeGoal: { ...bridge.state.fleet!.activeGoal!, phase: 'complete' },
      })
      await setup.flush()
      await setup.renderOnce()
      const afterCompleteFrame = setup.captureCharFrame()
      expect(afterCompleteFrame).not.toContain('目标 (')
      // The row previously occupied by GoalBar is now reclaimed by the transcript canvas (blank/transcript, 0 GoalBar rows)
      expect((afterCompleteFrame.split('\n')[goalLineBeforeComplete] ?? '')).not.toContain('目标')

      setState('fleet', {
        ...bridge.state.fleet!,
        activeGoal: null,
      })
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).not.toContain('目标 (')

      // Click [×] on staged @image attachment -> calls removeStagedAttachment('diagram.png')
      const attRow = findLineIndex(afterCompleteFrame, '[图像] diagram.png [×]')
      const closeXCol = (afterCompleteFrame.split('\n')[attRow] ?? '').indexOf('[×]')
      expect(attRow).toBeGreaterThan(0)
      expect(closeXCol).toBeGreaterThan(0)
      await setup.mockMouse.click(closeXCol + 1, attRow)
      await setup.flush()
      await setup.renderOnce()
      expect(removeStagedAttachmentSpy).toHaveBeenCalledWith('diagram.png')
      expect(setup.captureCharFrame()).not.toContain('[图像] diagram.png')

      // Also click [×] on staged @file attachment -> calls removeStagedAttachment('docs/spec.pdf')
      const fileAttFrame = setup.captureCharFrame()
      const fileAttRow = findLineIndex(fileAttFrame, '[文件] spec.pdf [×]')
      const fileCloseXCol = (fileAttFrame.split('\n')[fileAttRow] ?? '').indexOf('[×]')
      expect(fileAttRow).toBeGreaterThan(0)
      expect(fileCloseXCol).toBeGreaterThan(0)
      await setup.mockMouse.click(fileCloseXCol + 1, fileAttRow)
      await setup.flush()
      await setup.renderOnce()
      expect(removeStagedAttachmentSpy).toHaveBeenCalledWith('docs/spec.pdf')
      expect(setup.captureCharFrame()).not.toContain('[文件] spec.pdf')

      // Refocus prompt input after mouse clicks, then verify multi-step Up/Down prompt history recall & stashedDraft restoration
      const promptInputRow = findLineIndex(setup.captureCharFrame(), '输入问题')
      expect(promptInputRow).toBeGreaterThan(0)
      await setup.mockMouse.click(10, promptInputRow)
      await setup.flush()
      await setup.mockInput.typeText('草稿未提交内容')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('草稿未提交内容')

      // 1st Up -> latest history item ('第二条历史提示')
      setup.mockInput.pressArrow('up')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('第二条历史提示')
      expect(setup.captureCharFrame()).not.toContain('第一条历史提示')
      expect(setup.captureCharFrame()).not.toContain('草稿未提交内容')

      // 2nd Up -> older history item ('第一条历史提示')
      setup.mockInput.pressArrow('up')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('第一条历史提示')
      expect(setup.captureCharFrame()).not.toContain('第二条历史提示')
      expect(setup.captureCharFrame()).not.toContain('草稿未提交内容')

      // 1st Down -> forward to latest history item ('第二条历史提示')
      setup.mockInput.pressArrow('down')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('第二条历史提示')
      expect(setup.captureCharFrame()).not.toContain('第一条历史提示')
      expect(setup.captureCharFrame()).not.toContain('草稿未提交内容')

      // 2nd Down -> restores original stashedDraft ('草稿未提交内容')
      setup.mockInput.pressArrow('down')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('草稿未提交内容')
      expect(setup.captureCharFrame()).not.toContain('第一条历史提示')
      expect(setup.captureCharFrame()).not.toContain('第二条历史提示')
    } finally {
      await setup.dispose()
    }
  })

  it('executes SessionsModal (rename/fork/archive/pin/outline jump & atSeq fork), TasksAndSchedulesModal (subagents steer/interrupt, team board toggle, PTC workflow), PluginsAndSettingsModal market, and ModelsAndEffortModal presets', async () => {
    const {
      bridge,
      setState,
      renameSessionSpy,
      forkSessionSpy,
      archiveSessionSpy,
      pinSessionSpy,
      jumpToTurnSpy,
      steerSubagentSpy,
      interruptSubagentSpy,
      setAgentTeamEnabledSpy,
      searchPluginMarketSpy,
      installPluginBundleSpy,
      setAgentPresetSpy,
    } = createFrameTestBridge({
      locale: 'zh-CN',
      sessionId: 'sess-cur-1',
      availablePresets: ['default', 'architect-review'],
      activePreset: 'default',
      availableModels: [
        {
          provider: 'deepseek-official',
          model: 'deepseek-reasoner',
          label: 'deepseek-official/deepseek-reasoner',
          isCurrent: true,
          contextWindow: 128_000,
          supportsVision: true,
        },
      ],
      recentSessions: [
        {
          sessionId: 'sess-cur-1',
          title: '原始会话标题',
          cwd: '/workspace/demo',
          createdAt: 1700000000000,
          live: true,
          isCurrent: true,
          pinned: false,
          archived: false,
        },
      ],
      fleet: {
        mcpServers: [],
        pluginBundles: [
          {
            name: '@local/dsh-opencode-tui',
            enabled: true,
            official: false,
            installed: true,
            availability: 'profile',
            protectedReason: 'core',
          },
        ],
        marketPlugins: [
          {
            indexUrl: 'https://market.deepseek.example/index.json',
            name: '@deepseek-ext/diagram-kit',
            title: '图表增强包',
            description: '终端架构图与流程图工具集',
            version: '1.2.0',
            installSpec: '@deepseek-ext/diagram-kit@1.2.0',
            installed: false,
            compatible: true,
          },
        ],
        skills: [],
        activeGoal: null,
        todos: [],
        jobs: [],
        workflows: [
          {
            runId: 'wf-1',
            name: 'parallel-audit',
            description: '多模块静态扫描',
            status: 'running',
            currentPhase: 'analyzing',
            logs: ['已扫描 18 个模块'],
            activeAgents: 2,
            totalAgents: 3,
          },
        ],
        subagentCapacity: { running: 2, limit: 4 },
        subagents: [
          {
            sessionId: 'sub-worker-1',
            name: 'impl-worker-1',
            status: 'running',
            mode: 'worker',
            elapsedMs: 12_400,
          },
        ],
        teamEnabled: true,
        teamTasks: [
          {
            id: 'tt-1',
            revision: 1,
            subject: '实现终端图像半块渲染',
            description: '覆盖 100x30 与 120x36 视口',
            status: 'in_progress',
            ownerName: 'impl-ui',
            blockedBy: [],
            writeScopes: ['src/components/'],
            ready: false,
          },
        ],
        schedules: [],
        workspaceChanges: [],
        turnOutline: [
          {
            turn: 1,
            seq: 5,
            prompt: '检查终端图像协议协商',
            response: '已支持 Kitty、Sixel 与半块回退',
          },
        ],
      },
    })

    const setup = await mountApp(bridge, 100, 30)
    try {
      // 1. SessionsModal: select session row (Down from '+ 新建会话'), pin (Ctrl+T), archive (Ctrl+A), inline rename (Ctrl+E), fork (Ctrl+F), and Turn Outline jump (Enter) & fork (f)
      setState('activeDialog', 'sessions')
      await setup.flush()
      await setup.renderOnce()
      setup.mockInput.pressArrow('down')
      await setup.flush()
      await setup.renderOnce()

      setup.mockInput.pressKey('t', { ctrl: true })
      await setup.flush()
      expect(pinSessionSpy).toHaveBeenCalledWith('sess-cur-1', true)

      setup.mockInput.pressKey('a', { ctrl: true })
      await setup.flush()
      expect(archiveSessionSpy).toHaveBeenCalledWith('sess-cur-1', true)

      setup.mockInput.pressKey('e', { ctrl: true })
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('重命名:')
      await setup.mockInput.typeText('-已更新')
      await setup.flush()
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(renameSessionSpy).toHaveBeenCalledWith('sess-cur-1', '原始会话标题-已更新')

      setup.mockInput.pressKey('f', { ctrl: true })
      await setup.flush()
      await setup.renderOnce()
      expect(forkSessionSpy).toHaveBeenCalledWith('sess-cur-1')

      // Reopen SessionsModal -> Tab to Turn Outline -> verify prompt/response, Enter jumps, f forks with exact seq=5
      setState('activeDialog', 'sessions')
      await setup.flush()
      await setup.renderOnce()
      setup.mockInput.pressTab()
      await setup.flush()
      await setup.renderOnce()
      const outlineFrame = setup.captureCharFrame()
      expect(outlineFrame).toContain('轮次大纲')
      expect(outlineFrame).toContain('#1 检查终端图像协议协商')
      expect(outlineFrame).toContain('seq 5')

      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(jumpToTurnSpy).toHaveBeenCalledWith(1)
      expect(bridge.state.activeDialog).toBe('none')

      setState('activeDialog', 'sessions')
      await setup.flush()
      await setup.renderOnce()
      setup.mockInput.pressTab()
      await setup.flush()
      await setup.renderOnce()
      setup.mockInput.pressKey('f')
      await setup.flush()
      await setup.renderOnce()
      expect(forkSessionSpy).toHaveBeenCalledWith('sess-cur-1', 5)

      // 2. TasksAndSchedulesModal: Subagents (capacity 2/4, 's' steer, 'x' interrupt), Team board ('e' toggle), Jobs ([PTC] workflow)
      setState('activeDialog', 'tasks')
      await setup.flush()
      await setup.renderOnce()

      // Tab 1 -> Subagents
      setup.mockInput.pressTab()
      await setup.flush()
      await setup.renderOnce()
      const subFrame = setup.captureCharFrame()
      expect(subFrame).toContain('并发槽位: 2/4')
      expect(subFrame).toContain('impl-worker-1')
      expect(subFrame).toContain('12.4s')

      setup.mockInput.pressKey('s')
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('引导子代理:')
      await setup.mockInput.typeText('补充异常分支测试')
      await setup.flush()
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(steerSubagentSpy).toHaveBeenCalledWith('sub-worker-1', '补充异常分支测试')

      setup.mockInput.pressKey('x')
      await setup.flush()
      expect(interruptSubagentSpy).toHaveBeenCalledWith('sub-worker-1')

      // Tab 2 -> Agent Team board
      setup.mockInput.pressTab()
      await setup.flush()
      await setup.renderOnce()
      const teamFrame = setup.captureCharFrame()
      expect(teamFrame).toContain('代理协作团队看板: 已启用')
      expect(teamFrame).toContain('实现终端图像半块渲染 · @impl-ui')
      expect(teamFrame).toContain('[src/components/]')
      setup.mockInput.pressKey('e')
      await setup.flush()
      await setup.renderOnce()
      expect(setAgentTeamEnabledSpy).toHaveBeenCalledWith(false)

      // Tab 3 -> Jobs & PTC Workflows
      setup.mockInput.pressTab()
      await setup.flush()
      await setup.renderOnce()
      const wfFrame = setup.captureCharFrame()
      expect(wfFrame).toContain('[PTC] parallel-audit · analyzing')
      expect(wfFrame).toContain('代理 2/3')
      expect(wfFrame).toContain('已扫描 18 个模块')

      // 3. PluginsAndSettingsModal: Tab to Plugin Market -> search & Enter install
      setState('activeDialog', 'plugins')
      await setup.flush()
      await setup.renderOnce()
      setup.mockInput.pressTab()
      await setup.flush()
      await setup.renderOnce()
      const marketFrame = setup.captureCharFrame()
      expect(marketFrame).toContain('插件市场')
      expect(marketFrame).toContain('图表增强包 (1.2.0)')
      await setup.mockInput.typeText('diagram')
      await setup.flush()
      await setup.renderOnce()
      expect(searchPluginMarketSpy).toHaveBeenCalledWith('diagram')
      setup.mockInput.pressEnter()
      await setup.flush()
      expect(installPluginBundleSpy).toHaveBeenCalledWith('@deepseek-ext/diagram-kit@1.2.0')

      // 4. ModelsAndEffortModal: verify 128k & 图像 badges, then Tab twice to Presets -> switch Agent Preset
      setState('activeDialog', 'models')
      await setup.flush()
      await setup.renderOnce()
      const modelFrame = setup.captureCharFrame()
      expect(modelFrame).toContain('128k · 图像')

      setup.mockInput.pressTab()
      await setup.flush()
      setup.mockInput.pressTab()
      await setup.flush()
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain('Agent 预设: architect-review')
      setup.mockInput.pressArrow('down')
      await setup.flush()
      setup.mockInput.pressEnter()
      await setup.flush()
      await setup.renderOnce()
      expect(setAgentPresetSpy).toHaveBeenCalledWith('architect-review')
    } finally {
      await setup.dispose()
    }
  })
})
