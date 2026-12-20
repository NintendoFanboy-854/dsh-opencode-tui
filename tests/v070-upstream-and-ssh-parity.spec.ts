import { readFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { composeEntries, getDshRuntimeVersion, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import { testRender } from '@opentui/solid'
import { createStore } from 'solid-js/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DshOpenCodeApp } from '../src/app.tsx'
import { DEFAULT_SIDEBAR_MIN_COLUMNS, hasGuiDisplay } from '../src/bridge/adaptive-schema.ts'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import {
  OFF_HIDDEN_PROVIDERS,
  collectModelCatalogResult,
  groupModelsByProvider,
  orderModelProviders,
} from '../src/bridge/fleet-bridge.ts'
import {
  createHostServicesController,
  extractRedirectOriginFromAuthorizeUrl,
  looksLikeLoopbackOAuthCallback,
  relaySshOAuthCallback,
  validateAndBuildSshOAuthCallbackUrl,
} from '../src/bridge/host-services.ts'
import { formatCompactTokenCount } from '../src/components/dialogs.tsx'
import { parseMarkdownBlocks } from '../src/components/markdown.tsx'
import { setDshInProcessFetch } from '../src/dsh-adapter/index.ts'
import type {
  CordisTuiBridge,
  InlineErrorScope,
  ModelOptionItem,
  SubmitMode,
  TerminalAdaptationState,
  ThemeModeName,
  ThemeName,
  TuiStoreState,
} from '../src/types.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = path.resolve(THIS_DIR, '..')

const pendingDisposers: Array<() => Promise<void>> = []

function registerIdempotentDisposer(fn: () => Promise<void>): () => Promise<void> {
  let disposePromise: Promise<void> | undefined
  const idempotent = (): Promise<void> => {
    if (!disposePromise) {
      disposePromise = (async () => {
        try {
          await fn()
        } finally {
          setDshInProcessFetch(undefined)
        }
      })()
    }
    return disposePromise
  }
  pendingDisposers.push(idempotent)
  return idempotent
}

type MutableTuiState = {
  -readonly [K in keyof TuiStoreState]: TuiStoreState[K]
}

function makeAdaptation(columns: number, rows: number, isSshSession = false): TerminalAdaptationState {
  return {
    isInteractiveTty: true,
    isSshSession,
    columns,
    rows,
    layoutMode: columns >= DEFAULT_SIDEBAR_MIN_COLUMNS ? 'two-column' : 'single-column',
    sidebarMinColumns: DEFAULT_SIDEBAR_MIN_COLUMNS,
  }
}

async function mountTestApp(
  bridge: CordisTuiBridge,
  width: number,
  height: number,
  isSshSession = false,
  route: 'session' | 'home' = 'session',
) {
  let mountedDisposable: { dispose: () => Promise<void> } | undefined
  let setupRef: Awaited<ReturnType<typeof testRender>> | undefined
  let resolveReady!: () => void
  const readyPromise = new Promise<void>((resolve) => {
    resolveReady = resolve
  })

  const dispose = registerIdempotentDisposer(async () => {
    try {
      if (mountedDisposable) {
        await mountedDisposable.dispose()
      }
    } finally {
      try {
        if (setupRef && !setupRef.renderer.isDestroyed) {
          setupRef.renderer.destroy()
        }
      } finally {
        await bridge.dispose()
      }
    }
  })

  const setup = await testRender(
    () =>
      DshOpenCodeApp({
        bridge,
        startup:
          route === 'home'
            ? { cwd: bridge.state.cwd || '/workspace/v070-parity' }
            : {
                cwd: bridge.state.cwd || '/workspace/v070-parity',
                resumeSessionId: bridge.state.sessionId,
              },
        initialAdaptation: makeAdaptation(width, height, isSshSession),
        onRequestQuit: () => {},
        onReady: (mounted) => {
          mountedDisposable = mounted
          resolveReady()
        },
      }),
    { width, height },
  )
  setupRef = setup
  await readyPromise
  const flush = async (waitMs = 45) => {
    await new Promise<void>((r) => setTimeout(r, waitMs))
    await setup.renderOnce()
  }
  await flush(75)
  return {
    ...setup,
    flush,
    dispose,
  }
}

function createMountedMockBridge(overrides?: Partial<TuiStoreState>) {
  const [state, setState] = createStore<MutableTuiState>({
    sessionId: 'sess-v070-1',
    cwd: '/workspace/v070-parity',
    agentStatus: 'idle',
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    activeTurn: 1,
    activeStep: 1,
    transcript: [],
    projections: {},
    commands: [
      { name: 'model', description: 'Switch model' },
      { name: 'effort', description: 'Set reasoning effort' },
      { name: 'plan', description: 'Toggle plan mode' },
      { name: 'permission', description: 'Switch permission preset' },
    ],
    registeredToolNames: ['bash', 'read', 'write', 'edit'],
    pendingApprovals: [],
    pendingQuestions: [],
    pluginConfigs: [],
    recentSessions: [],
    availableModels: [],
    modelCatalogFailures: [],
    modelBadge: null,
    currentModelRoutable: true,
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
    sessionTitle: '上游对齐验证',
    collaborationMode: 'followup',
    reasoningEffort: 'high',
    supportedEfforts: ['low', 'high', 'max'],
    permissionPreset: 'workspace-write',
    permissionPresetOptions: [],
    activePreset: 'default',
    availablePresets: ['default'],
    contextMeter: {
      totalTokens: 9213,
      contextWindow: 1_048_576,
      remainingTokens: 1_039_363,
      percentUsed: 0.9,
      percentRemaining: 99.1,
      pressureSource: 'projected',
      sessionStats: {
        turns: 2,
        steps: 4,
        llmMs: 2400,
        toolMs: 320,
        ttftMs: 680,
        ttftSteps: 2,
        decodeMs: 2000,
        decodeTokens: 94,
        avgTtftMs: 340,
        decodeTokPerSec: 47,
      },
    },
    account: {
      status: 'signed-out',
      profile: null,
      wallets: [],
      bonusWallets: [],
      notifications: [],
      chatExportStatus: 'idle',
      attempt: null,
      callbackOrigin: 'http://127.0.0.1:18429',
      webServerOrigin: 'http://127.0.0.1:18429',
      customCallbackOrigin: null,
      browserAutoOpened: false,
      sshTunnelCommand: 'ssh -L 18429:127.0.0.1:18429 dev@remote-gpu',
      apiKeys: [],
      authFlows: [],
      activeAuthNotice: null,
      activeAuthPrompt: null,
      connectorAccounts: [],
      signInRequired: false,
      sessionExpired: false,
    },
    shellExecutions: [],
    attachedImages: [],
    inlineErrors: {},
    activeToast: null,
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
    promptHistory: [],
    isHeadlessDisplay: false,
    ...overrides,
  })

  const selectModelSpy = vi.fn(async (provider: string, model: string, effort?: string | null) => {
    setState('provider', provider)
    setState('model', model)
    if (effort !== undefined) setState('reasoningEffort', effort)
  })
  const submitSshCallbackSpy = vi.fn(async () => {})

  const bridge: CordisTuiBridge = {
    state,
    submitInput: vi.fn(async () => {}),
    cancelActiveTurn: vi.fn(),
    selectModel: selectModelSpy,
    setReasoningEffort: vi.fn(async (eff: string) => {
      setState('reasoningEffort', eff)
    }),
    refreshAvailableModels: vi.fn(async () => state.availableModels),
    refreshSessions: vi.fn(async () => state.recentSessions),
    switchSession: vi.fn(async () => {}),
    createNewSession: vi.fn(async () => {}),
    queryFileMentions: vi.fn(async () => []),
    resolveApproval: vi.fn(),
    resolveUserQuestion: vi.fn(),
    dismissUserQuestion: vi.fn(),
    refreshPluginConfigs: vi.fn(async () => {}),
    savePluginConfigField: vi.fn(async () => {}),
    setActiveDialog(dialog) {
      setState('activeDialog', dialog)
    },
    setLeaderPending(pending) {
      setState('leaderPending', pending)
    },
    setTheme(name: ThemeName, mode?: ThemeModeName) {
      setState('themeName', name)
      if (mode) setState('themeMode', mode)
    },
    toggleReasoning() {
      setState('showReasoning', (v) => !v)
    },
    toggleSidebar() {
      setState('sidebarPinnedOpen', (v) => !v)
    },
    toggleThemeMode() {
      setState('themeMode', (m) => (m === 'dark' ? 'light' : 'dark'))
    },
    async setCollaborationMode(mode: SubmitMode) {
      setState('collaborationMode', mode)
    },
    pushToast: vi.fn(),
    cycleReasoningEffort: vi.fn(async () => {}),
    setPermissionPreset: vi.fn(async () => {}),
    submitSshOAuthCallback: submitSshCallbackSpy,
    copyToClipboard: vi.fn(async () => true),
    clearInlineError(scope: InlineErrorScope) {
      setState('inlineErrors', (prev) => ({ ...(prev ?? {}), [scope]: undefined }))
    },
    dispose: vi.fn(async () => {}),
  }

  return { bridge, setState, selectModelSpy, submitSshCallbackSpy }
}

afterEach(async () => {
  vi.unstubAllEnvs()
  while (pendingDisposers.length > 0) {
    const disposeFn = pendingDisposers.pop()
    if (disposeFn) {
      await disposeFn().catch(() => undefined)
    }
  }
  setDshInProcessFetch(undefined)
})

describe('v0.7.0 Upstream Model Catalog, OFF_HIDDEN_PROVIDERS & Slash Command Parity', () => {
  it('enforces keyless [] cold boot, live DeepSeek API [1214] catalog parity without legacy chat/reasoner, provider ordering, and OFF_HIDDEN_PROVIDERS', async () => {
    const keylessCtx = new Context()
    keylessCtx.provide('modelController', {
      catalog: async () => ({ groups: [], failures: [] }),
    })
    keylessCtx.provide('llm', {
      resolveModelInfo: () => undefined,
    })

    const keylessCatalog = await collectModelCatalogResult(
      keylessCtx,
      { provider: 'deepseek-account', model: 'deepseek-chat' },
      '',
      '',
      false,
      'zh-CN',
    )
    expect(keylessCatalog.models).toEqual([])
    expect(keylessCatalog.currentModelRoutable).toBe(false)
    expect(keylessCatalog.modelBadge).toBeNull()

    // Mounted upstream DialogModel (/models) with live DeepSeek API catalog renders v4 models and zero legacy chat/reasoner entries
    const { bridge: liveBridge } = createMountedMockBridge({
      locale: 'zh-CN',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      availableModels: [
        {
          id: 'deepseek-official/deepseek-flash',
          provider: 'deepseek-official',
          providerId: 'deepseek-official',
          providerLabel: 'DeepSeek API',
          model: 'deepseek-flash',
          modelId: 'deepseek-flash',
          displayName: 'DeepSeek-V4.1-Flash',
          label: 'DeepSeek-V4.1-Flash',
          badge: { text: '1214', tone: 'info' },
          isCurrent: true,
        },
        {
          id: 'deepseek-official/deepseek-v4-pro',
          provider: 'deepseek-official',
          providerId: 'deepseek-official',
          providerLabel: 'DeepSeek API',
          model: 'deepseek-v4-pro',
          modelId: 'deepseek-v4-pro',
          displayName: 'DeepSeek-V4-Pro',
          label: 'DeepSeek-V4-Pro',
          isCurrent: false,
        },
      ],
    })
    const liveSetup = await mountTestApp(liveBridge, 100, 30)
    try {
      liveSetup.mockInput.pressKey('x', { ctrl: true })
      await liveSetup.flush(35)
      liveSetup.mockInput.pressKey('m')
      let liveFrame = ''
      for (let attempt = 0; attempt < 15; attempt += 1) {
        await liveSetup.flush(55)
        liveFrame = liveSetup.captureCharFrame()
        if (liveFrame.includes('DeepSeek-V4.1-Flash')) break
      }
      expect(liveFrame).toContain('DeepSeek-V4.1-Flash')
      expect(liveFrame).toContain('DeepSeek-V4-Pro')
      expect(liveFrame).not.toContain('deepseek-chat')
      expect(liveFrame).not.toContain('deepseek-reasoner')
    } finally {
      await liveSetup.dispose()
    }

    const liveApiCtx = new Context()
    liveApiCtx.provide('modelController', {
      catalog: async () => ({
        groups: [
          {
            id: 'deepseek-official',
            name: 'DeepSeek API',
            models: [
              { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', badge: { text: '1214', tone: 'info' } },
              { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
              { id: 'deepseek-lite-plain', name: 'DeepSeek-Lite-Plain' },
            ],
          },
        ],
        failures: [{ providerId: 'custom-gw', providerName: 'Custom Gateway', error: '401 Unauthorized' }],
      }),
    })
    liveApiCtx.provide('llm', {
      resolveModelInfo: (_prov: string, modId: string) =>
        modId === 'deepseek-lite-plain'
          ? {
              context: { contextWindow: 1_048_576 },
              inputModalities: ['text'],
            }
          : {
              context: { contextWindow: 1_048_576 },
              inputModalities: modId === 'deepseek-flash' ? ['text', 'image'] : ['text'],
              reasoning: {
                supportedEfforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }, { id: 'max' }],
                defaultEffort: 'high',
              },
            },
    })

    const liveCatalog = await collectModelCatalogResult(
      liveApiCtx,
      { provider: 'deepseek-official', model: 'deepseek-flash' },
      'high',
      'high',
      false,
      'zh-CN',
    )
    expect(liveCatalog.models.map((m) => `${m.provider}/${m.model}`)).toEqual([
      'deepseek-official/deepseek-flash',
      'deepseek-official/deepseek-v4-pro',
      'deepseek-official/deepseek-lite-plain',
    ])
    expect(liveCatalog.models.some((m) => m.model === 'deepseek-chat' || m.model === 'deepseek-reasoner')).toBe(false)
    expect(liveCatalog.models.some((m) => m.provider === 'deepseek-account')).toBe(false)
    expect(liveCatalog.models[0]?.badge).toEqual({ text: '1214', tone: 'info' })
    expect(liveCatalog.models[0]?.contextWindow).toBe(1_048_576)
    expect(liveCatalog.models[0]?.supportsVision).toBe(true)
    expect(OFF_HIDDEN_PROVIDERS.size).toBe(0)
    expect(liveCatalog.models[0]?.effortLevels).toEqual(['off', 'low', 'high', 'max'])
    expect(liveCatalog.models[2]?.effortLevels).toEqual([])
    expect(liveCatalog.failures).toEqual([
      { providerId: 'custom-gw', providerName: 'Custom Gateway', message: '401 Unauthorized' },
    ])

    // Two-provider catalog (deepseek-official + deepseek-account) also strips 'off' on deepseek-account and orders Account ahead of API
    const dualProviderCtx = new Context()
    dualProviderCtx.provide('modelController', {
      catalog: async () => ({
        groups: [
          {
            id: 'deepseek-official',
            name: 'DeepSeek API',
            models: [{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', badge: { text: '1214', tone: 'info' } }],
          },
          {
            id: 'deepseek-account',
            name: 'DeepSeek Account',
            models: [{ id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' }],
          },
        ],
        failures: [],
      }),
    })
    dualProviderCtx.provide('llm', {
      resolveModelInfo: () => ({
        context: { contextWindow: 1_048_576 },
        inputModalities: ['text'],
        reasoning: {
          supportedEfforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }, { id: 'max' }],
          defaultEffort: 'high',
        },
      }),
    })
    const dualCatalog = await collectModelCatalogResult(
      dualProviderCtx,
      { provider: 'deepseek-account', model: 'deepseek-v4-pro' },
      'high',
      'high',
      false,
      'zh-CN',
    )
    expect(dualCatalog.models.find((m) => m.provider === 'deepseek-account')?.effortLevels).toEqual(['off', 'low', 'high', 'max'])
    expect(groupModelsByProvider(dualCatalog.models, [], 'zh-CN').map((g) => [g.providerId, g.providerLabel])).toEqual([
      ['deepseek-account', 'DeepSeek 账号'],
      ['deepseek-official', 'DeepSeek API'],
    ])
    expect(groupModelsByProvider(dualCatalog.models, [], 'en-US').map((g) => [g.providerId, g.providerLabel])).toEqual([
      ['deepseek-account', 'DeepSeek Account'],
      ['deepseek-official', 'DeepSeek API'],
    ])

    const orderedIds = orderModelProviders([
      { id: 'openrouter' },
      { id: 'deepseek-official' },
      { id: 'deepseek-account' },
    ]).map((p) => p.id)
    expect(orderedIds).toEqual(['deepseek-account', 'deepseek-official', 'openrouter'])
  }, 25_000)

  it('guards selectModel via isModelInCatalog, persists saveSelection, handles /effort <arg>, prevents /plan on|toggle LLM leak, and executes /theme, /team, and Chinese aliases', async () => {
    const ctx = new Context()
    const sid = SessionId('sess-cmd-parity')
    const steeredTexts: string[] = []
    const savedSelections: unknown[] = []
    let planActive = false
    let activeSel: { provider: string; model: string; reasoningEffort?: string } = {
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
    }
    let teamEnabled = false
    let activePerm = 'workspace-write'

    const session = {
      id: sid,
      header: { id: sid, version: 1, createdAt: 1700000000000, cwd: '/workspace/cmd-test' },
      events: () => [],
      readEvents: async () => [],
      requestHeader: () => undefined,
    } as unknown as Session

    const agent = {
      id: sid,
      session,
      ctx: new Context(),
      status: 'idle' as const,
      model: {
        current: () => activeSel,
        select: (next: typeof activeSel) => {
          activeSel = { ...next }
        },
      },
      followup: vi.fn(),
      steer: vi.fn((msg: UserMessage) => {
        const txt = msg.content.find((b: { type: string }) => b.type === 'text') as { type: 'text'; text: string } | undefined
        if (txt) steeredTexts.push(txt.text)
      }),
      cancel: vi.fn(),
    }

    ctx.provide('sessions', { get: () => session, list: () => [session], flush: async () => true })
    ctx.provide('agents', {
      create: async () => ({ agent, dispose: async () => {} }),
      resume: async () => ({ agent, dispose: async () => {} }),
      get: () => agent,
      list: () => [agent],
    })
    ctx.provide('modelController', {
      catalog: async () => ({
        groups: [
          {
            id: 'deepseek-official',
            name: 'DeepSeek API',
            models: [
              { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', badge: { text: '1214', tone: 'info' } },
              { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
            ],
          },
        ],
        failures: [],
      }),
    })
    ctx.provide('llm', {
      isModelInCatalog: async (p: string, m: string) =>
        p === 'deepseek-official' && (m === 'deepseek-flash' || m === 'deepseek-v4-pro'),
      resolveModelInfo: () => ({
        context: { contextWindow: 1_048_576 },
        inputModalities: ['text', 'image'],
        reasoning: {
          supportedEfforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }, { id: 'max' }],
          defaultEffort: 'high',
        },
      }),
    })
    ctx.provide('agentDefaultModel', {
      currentSelection: () => activeSel,
      saveSelection: async (sel: unknown) => {
        savedSelections.push(sel)
      },
    })
    ctx.provide('planMode', {
      get: () => ({ active: planActive }),
    })
    ctx.provide('permissionPresets', {
      current: () => activePerm,
      set: (_sess: unknown, next: string) => {
        activePerm = next
      },
    })
    ctx.provide('agentTeams', {
      isEnabled: () => teamEnabled,
      setEnabled: async (_ag: unknown, next: boolean) => {
        teamEnabled = next
      },
      listTasks: () => [],
    })
    ctx.provide('commands', {
      list: () => [
        { name: 'plan', aliases: ['计划'], description: 'Plan mode' },
        { name: 'permission', aliases: ['权限'], description: 'Permission preset' },
      ],
      find: (_ag: unknown, name: string) => (name === 'plan' || name === 'permission' ? { name } : undefined),
      execute: async (_ag: unknown, rawLine: string) => {
        const trimmed = rawLine.trim()
        const spaceIdx = trimmed.indexOf(' ')
        const cmdToken = (spaceIdx >= 0 ? trimmed.slice(0, spaceIdx) : trimmed).replace(/^\//, '')
        const rest = spaceIdx >= 0 ? trimmed.slice(spaceIdx + 1).trim() : ''
        if (cmdToken === 'plan' || cmdToken === '计划') {
          if (rest.toLowerCase() === 'off') {
            planActive = false
            return { result: { kind: 'ok', text: 'Plan mode off' } }
          }
          planActive = true
          if (rest.length > 0) {
            agent.steer({ id: 'u1', role: 'user', content: [{ type: 'text', text: rest }] } as unknown as UserMessage)
          }
          return { result: { kind: 'ok', text: 'Plan mode on' } }
        }
        if (cmdToken === 'permission' || cmdToken === '权限') {
          activePerm = rest
          return { result: { kind: 'ok', text: `Permission ${rest}` } }
        }
        return undefined
      },
    })
    ctx.provide('tools', { get: () => undefined, getAll: () => [] })

    const bridge = await createCordisTuiBridge({
      ctx,
      startup: { cwd: '/workspace/cmd-test', resumeSessionId: sid },
    })
    const disposeBridge = registerIdempotentDisposer(() => bridge.dispose())

    try {
      await bridge.selectModel('deepseek-official', 'deepseek-chat', 'high')
      expect(bridge.state.model).toBe('deepseek-flash')
      expect(bridge.state.inlineErrors?.prompt).toBeTruthy()

      await bridge.selectModel('deepseek-official', 'deepseek-v4-pro', 'low')
      expect(bridge.state.model).toBe('deepseek-v4-pro')
      expect(bridge.state.reasoningEffort).toBe('low')
      expect(savedSelections.at(-1)).toEqual({
        provider: 'deepseek-official',
        model: 'deepseek-v4-pro',
        reasoningEffort: 'low',
      })

      await bridge.submitInput('/effort high')
      expect(bridge.state.reasoningEffort).toBe('high')

      await bridge.submitInput('/effort')
      expect(bridge.state.reasoningEffort).toBe('max')

      await bridge.submitInput('/effort')
      expect(bridge.state.reasoningEffort).toBe('off')

      await bridge.submitInput('/effort')
      expect(bridge.state.reasoningEffort).toBe('low')

      await bridge.submitInput('/effort max')
      expect(bridge.state.reasoningEffort).toBe('max')

      await bridge.submitInput('/effort bogus')
      expect(bridge.state.reasoningEffort).toBe('max')
      expect(bridge.state.inlineErrors?.prompt).toBeTruthy()

      await bridge.submitInput('/plan')
      expect(planActive).toBe(true)
      expect(bridge.state.collaborationMode).toBe('plan')
      expect(steeredTexts).toEqual([])

      await bridge.submitInput('/plan off')
      expect(planActive).toBe(false)
      expect(bridge.state.collaborationMode).toBe('followup')
      expect(steeredTexts).toEqual([])

      await bridge.submitInput('/plan on')
      expect(planActive).toBe(true)
      expect(bridge.state.collaborationMode).toBe('plan')
      expect(steeredTexts).toEqual([])

      await bridge.submitInput('/plan toggle')
      expect(planActive).toBe(false)
      expect(bridge.state.collaborationMode).toBe('followup')
      expect(steeredTexts).toEqual([])

      await bridge.submitInput('/plan Design migration DAG')
      expect(planActive).toBe(true)
      expect(steeredTexts).toEqual(['Design migration DAG'])

      await bridge.submitInput('/计划 off')
      expect(planActive).toBe(false)

      await bridge.submitInput('/权限 read-only')
      expect(activePerm).toBe('read-only')

      await bridge.submitInput('/theme tokyonight light')
      expect(bridge.state.themeName).toBe('tokyonight')
      expect(bridge.state.themeMode).toBe('light')

      await bridge.submitInput('/team on')
      expect(teamEnabled).toBe(true)
      await bridge.submitInput('/team off')
      expect(teamEnabled).toBe(false)
    } finally {
      await disposeBridge()
    }
  }, 25_000)
})

describe('v0.7.0 Remote SSH Sign-In, --port cmdlineArgs.get(), Schedule Activation & Workflow Dedup', () => {
  it('evaluates cordis.patch.yml webserver port via real provideCmdline().get(), cancels stale waiting-browser attempts, and relays protocol-less callbacks securely', async () => {
    const patchEntries = composeEntries([loadOverlayPatches('dsh', path.join(PACKAGE_ROOT, 'cordis.patch.yml'))])
    const webEntry = patchEntries.find((entry) => entry.name === '@deepseek-ai/dsh-host-webserver')
    const portExpr = (webEntry?.config as { port?: { __jsExpr?: string } } | undefined)?.port?.__jsExpr
    expect(typeof portExpr).toBe('string')

    const cmdCtx = new Context()
    provideCmdline(cmdCtx, { args: ['--port', '18429'], exit: () => {} })
    vi.stubEnv('DSH_TUI_PORT', '')
    const evaluatedPort = new Function('ctx', 'process', `return (${portExpr!});`)(cmdCtx, process)
    expect(evaluatedPort).toBe(18429)

    expect(hasGuiDisplay({}, 'linux')).toBe(false)
    expect(hasGuiDisplay({ DISPLAY: ':0' }, 'linux')).toBe(true)
    expect(hasGuiDisplay({ WSL_DISTRO_NAME: 'Ubuntu' }, 'linux')).toBe(true)
    expect(hasGuiDisplay({}, 'darwin')).toBe(true)

    expect(looksLikeLoopbackOAuthCallback('127.0.0.1:18429/oauth/callback?code=c1&state=s1')).toBe(true)
    expect(looksLikeLoopbackOAuthCallback('[::1]:18429/oauth/callback?code=c1&state=s1')).toBe(true)
    expect(looksLikeLoopbackOAuthCallback('/oauth/callback?code=c1&state=s1')).toBe(true)
    expect(looksLikeLoopbackOAuthCallback('http://evil.example/oauth/callback?code=c1&state=s1')).toBe(false)
    expect(looksLikeLoopbackOAuthCallback('https://localhost:18429/oauth/callback?code=c1&state=s1')).toBe(true)
    expect(
      validateAndBuildSshOAuthCallbackUrl(
        'https://localhost:18429/oauth/callback?code=c1&state=s1',
        'http://127.0.0.1:18429',
      ).ok,
    ).toBe(false)

    const cancelledAttemptIds: string[] = []
    const clientMetas: Array<{ version: string }> = []
    let activeAttempt: {
      id: string
      phase: 'waiting-browser'
      expiresAt: number
      authorizeUrl: string
    } | null = {
      id: 'att-ephemeral-42697',
      phase: 'waiting-browser',
      expiresAt: 999999,
      authorizeUrl: 'https://chat.deepseek.com/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A42697%2Foauth%2Fcallback',
    }

    const relayedRequests: Array<{ url?: string; host?: string }> = []
    const srv = http.createServer((req, res) => {
      relayedRequests.push({ url: req.url, host: req.headers.host })
      res.writeHead(200)
      res.end('ok')
    })
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
    const wsPort = (srv.address() as { port: number }).port

    try {
      const hostCtx = new Context()
      hostCtx.provide('webServer', { origin: () => `http://127.0.0.1:${String(wsPort)}` })
      hostCtx.provide('deepseekAccount', {
        getState: async () => ({ status: 'signed-out', attempt: activeAttempt }),
        cancelSignIn: async (id: string) => {
          cancelledAttemptIds.push(id)
          activeAttempt = null
        },
        startSignIn: async (client: { version: string }, cbOrigin: string) => {
          clientMetas.push(client)
          activeAttempt = {
            id: 'att-custom-18923',
            phase: 'waiting-browser',
            expiresAt: 999999,
            authorizeUrl: `https://chat.deepseek.com/oauth/authorize?redirect_uri=${encodeURIComponent(`${cbOrigin}/oauth/callback`)}`,
          }
          return { status: 'signed-out', attempt: activeAttempt }
        },
        subscribe: () => () => {},
      })

      expect(extractRedirectOriginFromAuthorizeUrl(activeAttempt?.authorizeUrl)).toBe('http://127.0.0.1:42697')

      const errors: Record<string, string> = {}
      const svc = createHostServicesController({
        ctx: hostCtx,
        getActiveAgent: () => undefined,
        getLocale: () => 'zh-CN',
        getThemeMode: () => 'dark',
        getCwd: () => '/workspace/ssh-parity',
        isAgentTurnRunning: () => false,
        cancelActiveTurn: () => {},
        onAccountSnapshot: () => {},
        onShellExecutions: () => {},
        onAttachedImages: () => {},
        onPermissionPresetChanged: () => {},
        onModelsMayHaveChanged: async () => {},
        pushToast: () => {},
        setInlineError: (s, m) => {
          errors[s] = m
        },
        clearInlineError: (s) => {
          delete errors[s]
        },
        isSshSession: () => true,
      })

      await svc.startAccountSignIn('18923')
      expect(cancelledAttemptIds).toEqual(['att-ephemeral-42697'])
      expect(clientMetas[0]?.version).toBe(getDshRuntimeVersion())

      await svc.submitSshOAuthCallback('127.0.0.1:29999/oauth/callback?code=bad&state=s1')
      expect(errors.account).toBeTruthy()
      expect(relayedRequests.length).toBe(0)

      await svc.submitSshOAuthCallback('127.0.0.1:18923/oauth/callback?code=good-code&state=good-state')
      expect(errors.account).toBeUndefined()
      expect(relayedRequests).toEqual([
        { url: '/oauth/callback?code=good-code&state=good-state', host: '127.0.0.1:18923' },
      ])

      const remapped = await relaySshOAuthCallback(
        'localhost:51234/oauth/callback?code=ide&state=st2',
        `http://127.0.0.1:${String(wsPort)}`,
        'http://127.0.0.1:42697',
        { allowPortMismatch: true },
      )
      expect(remapped.ok).toBe(true)
      expect(relayedRequests.at(-1)).toEqual({
        url: '/oauth/callback?code=ide&state=st2',
        host: '127.0.0.1:42697',
      })

      await svc.dispose()
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }, 25_000)

  it('activates sessions via schedule/resolve-agent and deduplicates paired workflow/* + tool-workflow/* events to 1x', async () => {
    const ctx = new Context()
    const emitUntyped = (event: string, ...args: unknown[]) => {
      ;(ctx as unknown as { emit: (ev: string, ...a: unknown[]) => void }).emit(event, ...args)
    }
    const mainSid = SessionId('sess-main-wf')
    const schedSid = SessionId('sess-scheduled-target')

    const makeSession = (id: SessionId) =>
      ({
        id,
        header: { id, version: 1, createdAt: 1700000000000, cwd: '/workspace/wf' },
        events: () => [],
        readEvents: async () => [],
        requestHeader: () => undefined,
      }) as unknown as Session

    const mainSession = makeSession(mainSid)
    const schedSession = makeSession(schedSid)
    const resumedIds: string[] = []

    const makeAgent = (session: Session) => ({
      id: session.id,
      session,
      ctx: new Context(),
      status: 'idle' as const,
      model: {
        current: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }),
        select: () => {},
      },
      followup: vi.fn(),
      steer: vi.fn(),
      cancel: vi.fn(),
    })

    const mainAgent = makeAgent(mainSession)
    const schedAgent = makeAgent(schedSession)

    ctx.provide('sessions', {
      get: (id: SessionId) => (id === schedSid ? schedSession : mainSession),
      list: () => [mainSession, schedSession],
      flush: async () => true,
    })
    ctx.provide('agents', {
      create: async () => ({ agent: mainAgent, dispose: async () => {} }),
      resume: async (opts: { resumeSessionId?: SessionId } | SessionId) => {
        const targetId = typeof opts === 'object' && opts !== null && 'resumeSessionId' in opts ? opts.resumeSessionId : opts
        resumedIds.push(String(targetId))
        return { agent: targetId === schedSid ? schedAgent : mainAgent, dispose: async () => {} }
      },
      get: (id: SessionId) => (id === mainSid ? mainAgent : undefined),
      list: () => [mainAgent],
    })
    ctx.provide('commands', { list: () => [], find: () => undefined, execute: async () => undefined })
    ctx.provide('tools', { get: () => undefined, getAll: () => [] })

    const bridge = await createCordisTuiBridge({
      ctx,
      startup: { cwd: '/workspace/wf', resumeSessionId: mainSid },
    })
    const disposeBridge = registerIdempotentDisposer(() => bridge.dispose())

    try {
      const resolved = await (
        ctx as unknown as { waterfall: (ev: string, arg: unknown, next: () => Promise<unknown>) => Promise<unknown> }
      ).waterfall('schedule/resolve-agent', schedSid, async () => undefined)
      expect(resolved).toBe(schedAgent)
      expect(resumedIds).toContain(String(schedSid))

      emitUntyped('workflow/start', { runId: 'run-dedup-1', sessionId: mainSid, workflowName: 'ptc-audit' })
      emitUntyped('workflow/agent-start', { runId: 'run-dedup-1', sessionId: mainSid }, { seq: 1, childId: 'sub-1' })
      ctx.emit('session/event', mainSession, {
        type: 'tool-workflow/agent-start',
        seq: SessionSeq(10),
        time: Date.now(),
        data: { runId: 'run-dedup-1', seq: 1, childId: 'sub-1' },
      } as unknown as SessionEvent)

      await new Promise((r) => setTimeout(r, 25))
      const wfRunning = bridge.state.fleet?.workflows?.find((w) => w.runId === 'run-dedup-1')
      expect(wfRunning?.activeAgents).toBe(1)
      expect(wfRunning?.totalAgents).toBe(1)

      emitUntyped('workflow/agent-end', { runId: 'run-dedup-1', sessionId: mainSid }, { seq: 1, childId: 'sub-1' })
      ctx.emit('session/event', mainSession, {
        type: 'tool-workflow/agent-end',
        seq: SessionSeq(11),
        time: Date.now(),
        data: { runId: 'run-dedup-1', seq: 1, childId: 'sub-1' },
      } as unknown as SessionEvent)

      await new Promise((r) => setTimeout(r, 25))
      const wfAfterEnd = bridge.state.fleet?.workflows?.find((w) => w.runId === 'run-dedup-1')
      expect(wfAfterEnd?.activeAgents).toBe(0)
      expect(wfAfterEnd?.totalAgents).toBe(1)
    } finally {
      await disposeBridge()
    }
  }, 25_000)
})

describe('v0.7.0 Multi-Viewport Zero-Truncation, 1M Precision, Top-Right Toast & Action-Card Hygiene', () => {
  it('renders upstream DialogModel across 80x24/100x30/132x36 without double-truncation, 1M context in wide Sidebar, DialogVariant for non-reasoning vs reasoning models, SSH OAuth callback paste in DialogIntegration, and stripped action-card fences', async () => {
    expect(formatCompactTokenCount(1_039_363)).toBe('1.04M')
    expect(formatCompactTokenCount(1_048_576)).toBe('1.05M')

    const mdBlocks = parseMarkdownBlocks(
      '已完成分析。\n```action-card\n{"id":"ac-1","title":"Create PR"}\n```\n```ts\nconst ok = true\n```',
    )
    expect(mdBlocks.some((b) => JSON.stringify(b).includes('ac-1'))).toBe(false)
    expect(mdBlocks.some((b) => b.kind === 'code' && b.lines.join('\n').includes('const ok = true'))).toBe(true)

    const liveModels: readonly ModelOptionItem[] = [
      {
        id: 'deepseek-account/deepseek-flash',
        provider: 'deepseek-account',
        providerLabel: 'DeepSeek Account',
        model: 'deepseek-flash',
        label: 'DeepSeek-V4.1-Flash',
        displayName: 'DeepSeek-V4.1-Flash',
        badge: { text: '1214', tone: 'info' },
        contextWindow: 1_048_576,
        supportsVision: true,
        effortLevels: ['low', 'high', 'max'],
        defaultEffort: 'high',
        variants: [],
        routable: true,
        isCurrent: true,
      },
      {
        id: 'deepseek-official/deepseek-v4-pro',
        provider: 'deepseek-official',
        providerLabel: 'DeepSeek Official API',
        model: 'deepseek-v4-pro',
        label: 'DeepSeek-V4-Pro',
        displayName: 'DeepSeek-V4-Pro',
        contextWindow: 1_048_576,
        supportsVision: false,
        effortLevels: ['low', 'high', 'max'],
        defaultEffort: 'high',
        variants: [],
        routable: true,
        isCurrent: false,
      },
    ]

    for (const [w, h] of [
      [80, 24],
      [100, 30],
      [132, 36],
    ] as const) {
      const { bridge } = createMountedMockBridge({
        provider: 'deepseek-account',
        model: 'deepseek-flash',
        availableModels: liveModels,
      })
      const setup = await mountTestApp(bridge, w, h)
      try {
        setup.mockInput.pressKey('x', { ctrl: true })
        await setup.flush(35)
        setup.mockInput.pressKey('m')
        let frame = ''
        for (let attempt = 0; attempt < 15; attempt += 1) {
          await setup.flush(55)
          frame = setup.captureCharFrame()
          if (frame.includes('DeepSeek-V4.1-Flash')) break
        }
        expect(frame).toContain('DeepSeek-V4.1-Flash')
        expect(frame).not.toContain('Dee...k A...')
        expect(frame).not.toContain('De...e...')
        if (!frame.includes('DeepSeek-V4-Pro')) {
          setup.mockInput.pressArrow('down')
          await setup.flush(35)
          setup.mockInput.pressArrow('down')
          await setup.flush(45)
          frame = setup.captureCharFrame()
        }
        expect(frame).toContain('DeepSeek-V4-Pro')
        expect(frame).not.toContain('Dee...k A...')
        expect(frame).not.toContain('De...e...')
      } finally {
        await setup.dispose()
      }
    }

    // Non-reasoning model has 0 fabricated medium variant in prompt footer
    const { bridge: plainBridge } = createMountedMockBridge({
      provider: 'deepseek-official',
      model: 'deepseek-lite-plain',
      reasoningEffort: null,
      supportedEfforts: [],
      availableModels: [
        {
          id: 'deepseek-official/deepseek-lite-plain',
          provider: 'deepseek-official',
          providerLabel: 'DeepSeek Official API',
          model: 'deepseek-lite-plain',
          label: 'DeepSeek-Lite-Plain',
          displayName: 'DeepSeek-Lite-Plain',
          contextWindow: 1_048_576,
          supportsVision: false,
          effortLevels: [],
          variants: [],
          routable: true,
          isCurrent: true,
        },
      ],
    })
    const plainSetup = await mountTestApp(plainBridge, 100, 30)
    try {
      let plainFrame = plainSetup.captureCharFrame()
      for (let attempt = 0; attempt < 25 && !plainFrame.includes('DeepSeek-Lite-Plain'); attempt += 1) {
        await plainSetup.flush(45)
        plainFrame = plainSetup.captureCharFrame()
      }
      expect(plainFrame).toContain('DeepSeek-Lite-Plain')
      expect(plainFrame).not.toContain('· medium')
    } finally {
      await plainSetup.dispose()
    }

    // Wide Session (132x36) renders Context sidebar, transcript, and SSH OAuth callback paste via /connect (DialogIntegration)
    const { bridge, submitSshCallbackSpy } = createMountedMockBridge({
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      availableModels: liveModels,
      transcript: [
        { kind: 'user', id: 'u1', text: 'Verify 1M context and SSH OAuth paste', timestamp: 1700000000000, mode: 'followup' },
        {
          kind: 'assistant',
          id: 'a1',
          turn: 1,
          step: 1,
          text: 'Context and auth routes ready.',
          reasoning: '',
          streaming: false,
          tokenTotal: 9213,
        },
      ],
      account: {
        status: 'signed-out',
        profile: null,
        wallets: [],
        bonusWallets: [],
        notifications: [],
        chatExportStatus: 'idle',
        attempt: {
          id: 'att-ssh-ui',
          phase: 'waiting-browser',
          authorizeUrl:
            'https://chat.deepseek.com/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A18429%2Foauth%2Fcallback',
          expiresAt: Date.now() + 300_000,
        },
        callbackOrigin: 'http://127.0.0.1:18429',
        webServerOrigin: 'http://127.0.0.1:18429',
        customCallbackOrigin: null,
        browserAutoOpened: false,
        sshTunnelCommand: 'ssh -L 18429:127.0.0.1:18429 dev@remote-gpu',
        apiKeys: [],
        authFlows: [],
        activeAuthNotice: null,
        activeAuthPrompt: null,
        connectorAccounts: [],
        signInRequired: false,
        sessionExpired: false,
      },
    })

    const sessionSetup = await mountTestApp(bridge, 132, 36, true)
    try {
      let frame = ''
      for (let attempt = 0; attempt < 15; attempt += 1) {
        await sessionSetup.flush(55)
        frame = sessionSetup.captureCharFrame()
        if (frame.includes('上下文') && frame.includes('9,213')) break
      }
      expect(frame).toContain('Verify 1M context and SSH OAuth paste')
      expect(frame).toContain('上下文')
      expect(frame).toContain('9,213 Token')

      // Open /connect -> select DeepSeek 官方账号 -> displays ssh -L tunnel instruction & accepts pasted callback URL
      await sessionSetup.mockInput.typeText('/connect')
      await sessionSetup.flush(35)
      sessionSetup.mockInput.pressEnter()
      let connectFrame = ''
      for (let attempt = 0; attempt < 15; attempt += 1) {
        await sessionSetup.flush(55)
        connectFrame = sessionSetup.captureCharFrame()
        if (connectFrame.includes('DeepSeek 官方账号')) break
      }
      expect(connectFrame).toContain('DeepSeek 官方账号')

      await sessionSetup.mockInput.typeText('DeepSeek 官方账号')
      await sessionSetup.flush(40)
      sessionSetup.mockInput.pressEnter()
      let sshModalFrame = ''
      for (let attempt = 0; attempt < 15; attempt += 1) {
        await sessionSetup.flush(55)
        sshModalFrame = sessionSetup.captureCharFrame()
        if (sshModalFrame.includes('账号授权登录')) break
      }
      expect(sshModalFrame).toContain('DeepSeek 官方账号 · 账号授权登录')
      expect(sshModalFrame).toContain('粘贴远程 SSH 授权回调链接')
      expect(sshModalFrame).toContain('ssh -L 18429:127.0.0.1:')
      expect(sshModalFrame).toContain('dev@remote-gpu')

      await sessionSetup.mockInput.typeText('http://127.0.0.1:18429/oauth/callback?code=c7&state=s7')
      await sessionSetup.flush(40)
      sessionSetup.mockInput.pressEnter()
      await sessionSetup.flush(75)
      expect(submitSshCallbackSpy).toHaveBeenCalledWith('http://127.0.0.1:18429/oauth/callback?code=c7&state=s7')
    } finally {
      await sessionSetup.dispose()
    }

    const readme = await readFile(path.join(PACKAGE_ROOT, 'README.md'), 'utf8')
    expect(readme).toMatch(/v0\.9\.[3-9]/)
  }, 25_000)
})
