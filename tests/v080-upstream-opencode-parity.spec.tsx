import { Buffer } from 'node:buffer'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import {
  createAfterScheduleRecord,
  createAtScheduleRecord,
  createCronScheduleRecord,
  createEveryScheduleRecord,
  ScheduleId,
  type CronInput,
} from '@deepseek-ai/dsh-schedule'
import { OpenCode } from '@opencode/client'
import { createClientConnection, createData } from '@opencode/client/solid/index.ts'
import { Agent as AgentSchema } from '@opencode/schema/agent.ts'
import { Command as CommandSchema } from '@opencode/schema/command.ts'
import { Form as FormSchema } from '@opencode/schema/form.ts'
import { Goal as GoalSchema } from '@opencode/schema/goal.ts'
import { Integration as IntegrationSchema } from '@opencode/schema/integration.ts'
import { Mcp as McpSchema } from '@opencode/schema/mcp.ts'
import { Model as ModelSchema } from '@opencode/schema/model.ts'
import { PermissionSaved as PermissionSavedSchema } from '@opencode/schema/permission-saved.ts'
import { Permission as PermissionSchema } from '@opencode/schema/permission.ts'
import { Provider as ProviderSchema } from '@opencode/schema/provider.ts'
import { SessionContextUsage as SessionContextUsageSchema } from '@opencode/schema/session-context-usage.ts'
import { SessionMessage as SessionMessageSchema } from '@opencode/schema/session-message.ts'
import { Session as SessionSchema } from '@opencode/schema/session.ts'
import { Shell as ShellSchema } from '@opencode/schema/shell.ts'
import { Skill as SkillSchema } from '@opencode/schema/skill.ts'
import { Vcs as VcsSchema } from '@opencode/schema/vcs.ts'
import { CommandPaletteDialog } from '@opencode/tui/component/command-palette'
import { takeDraft } from '@opencode/tui/component/prompt/draft-stash'
import { Config, ConfigProvider } from '@opencode/tui/config'
import { ClipboardProvider } from '@opencode/tui/context/clipboard'
import { Keymap } from '@opencode/tui/context/keymap'
import { LogProvider } from '@opencode/tui/context/log'
import { MediaHost, MediaProvider, useMedia } from '@opencode/tui/context/media'
import {
  TuiAppProvider,
  TuiPathsProvider,
  TuiStartupProvider,
  TuiTerminalEnvironmentProvider,
} from '@opencode/tui/context/runtime'
import { ThemeProvider } from '@opencode/tui/context/theme'
import { dialogWidth, DialogProvider, useDialog } from '@opencode/tui/ui/dialog'
import { DialogPrompt } from '@opencode/tui/ui/dialog-prompt'
import {
  dialogSelectContentWidth,
  DialogSelect,
  type DialogSelectOption,
} from '@opencode/tui/ui/dialog-select'
import { truncateFilePath } from '@opencode/tui/ui/file-path'
import { Toast, ToastProvider, useToast, type ToastContext } from '@opencode/tui/ui/toast'
import { stringWidth } from '@opencode/tui/util/string-width'
import { sessionTodos } from '@opencode/tui/util/todo'
import {
  EmbeddedTerminalRenderable,
  InputRenderable,
  TextareaRenderable,
  TextBufferRenderable,
  type Renderable,
} from '@opentui/core'
import { createTestRenderer } from '@opentui/core/testing'
import { extend, testRender, type JSX } from '@opentui/solid'
import { Schema } from 'effect'
import { createRoot, createSignal, onCleanup, onMount, type ParentProps } from 'solid-js'
import { createStore } from 'solid-js/store'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DshOpenCodeApp } from '../src/app.tsx'
import { createAuthRoutes } from '../src/dsh-adapter/auth-routes.ts'
import { createCatalogRoutes } from '../src/dsh-adapter/catalog-routes.ts'
import { createDshSseBus } from '../src/dsh-adapter/event-bus.ts'
import { createFleetRoutes } from '../src/dsh-adapter/fleet-routes.ts'
import {
  createDshIdCodec,
  fromFormId,
  fromPermissionId,
  fromSessionId,
  makePrefixBijection,
  messageIdFromEventId,
  mintAttemptId,
  mintEventId,
  mintMessageId,
  mintPartId,
  mintSessionId,
  mintShellId,
  toFormId,
  toPermissionId,
  toSessionId,
} from '../src/dsh-adapter/id-codec.ts'
import {
  createDshOpenCodeAdapter,
  getDshInProcessFetch,
  mountUpstreamOpenCodeTui,
  setDshInProcessFetch,
  type MountedUpstreamOpenCodeTui,
} from '../src/dsh-adapter/index.ts'
import { createInteractionRoutes } from '../src/dsh-adapter/interaction-routes.ts'
import { computeSha256Hex, createDshMediaStore, inferMimeFromPath } from '../src/dsh-adapter/media-store.ts'
import DshFeaturesPlugin, {
  DSH_PLUGIN_ID,
  DshFeedbackDialog,
  DshFeedbackNotePrompt,
  DshImagesDialog,
  DshImportDialog,
  DshMarketDialog,
  DshPermissionDialog,
  DshPresetDialog,
  DshScheduleDialog,
  DshSidebarSection,
  DshTeamDialog,
  formatRenderedImageLabel,
  normalizeDshState,
} from '../src/dsh-adapter/plugins/dsh-features.tsx'
import { createInProcessFetch } from '../src/dsh-adapter/router.ts'
import { createSessionRoutes } from '../src/dsh-adapter/session-routes.ts'
import type { DshAdapterSharedContext, DshLocationEnvelope } from '../src/dsh-adapter/shared-types.ts'
import {
  apply as applyTuiPlugin,
  bindLiveVolatileTuiSettings,
  bootstrapTuiRuntime,
  destroyCliRendererSafely,
  isVolatile,
  name as PLUGIN_NAME,
  parseTuiCliOptions,
} from '../src/index.tsx'
import type {
  CordisTuiBridge,
  DshTuiPluginConfig,
  PluginMarketRow,
  ThemeModeName,
  ThemeName,
  TuiStoreState,
  UiLocale,
} from '../src/types.ts'

process.setMaxListeners(120)
extend({ embeddedTerminal: EmbeddedTerminalRenderable })

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SANDBOX_SCRATCH_ROOT = path.join(
  REPO_ROOT,
  'node_modules',
  '.cache',
  `v080-upstream-parity-${process.pid}`,
)
mkdirSync(SANDBOX_SCRATCH_ROOT, { recursive: true })
const PREV_TMPDIR = process.env.TMPDIR
const PREV_OPENCODE_TEST_HOME = process.env.OPENCODE_TEST_HOME
process.env.TMPDIR = SANDBOX_SCRATCH_ROOT
process.env.OPENCODE_TEST_HOME = SANDBOX_SCRATCH_ROOT

let scratchSeq = 1
function allocateScratchDir(prefix = 'case'): string {
  const dir = path.join(SANDBOX_SCRATCH_ROOT, `${prefix}-${scratchSeq++}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

const VALID_1X1_PNG_BYTES = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
)

const VALID_1X1_PNG_BYTES_ALT = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC',
    'base64',
  ),
)

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await sleep(15)
  }
  throw new Error('Timed out waiting for test condition')
}

async function createStartedTestRenderer(options: {
  width: number
  height: number
  kittyKeyboard?: boolean
}) {
  const setup = await createTestRenderer({
    kittyKeyboard: true,
    ...options,
  })
  await setup.renderer.setupTerminal()
  setup.renderer.start()
  return setup
}

async function waitForRenderedFrame(
  setup: { renderOnce(): Promise<void>; captureCharFrame(): string },
  predicate: (frame: string) => boolean,
  timeoutMs = 3_800,
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  let last = ''
  while (Date.now() < deadline) {
    await sleep(25)
    await setup.renderOnce()
    last = setup.captureCharFrame()
    if (predicate(last)) return last
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for rendered frame:\n${last}`)
}

function countMountedTextBuffers(node: Renderable, needle: string): number {
  const selfHit = node instanceof TextBufferRenderable && node.plainText.includes(needle) ? 1 : 0
  return selfHit + node.getChildren().reduce((acc, child) => acc + countMountedTextBuffers(child, needle), 0)
}

function TestTuiEnvironment(props: ParentProps<{ rootDir?: string }>) {
  const rootDir = props.rootDir ?? allocateScratchDir('tui-env')
  const homeDir = path.join(rootDir, 'home')
  const stateDir = path.join(rootDir, 'state')
  mkdirSync(homeDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })

  return (
    <LogProvider log={() => {}}>
      <TuiPathsProvider
        value={{
          cwd: REPO_ROOT,
          home: homeDir,
          state: stateDir,
          worktree: REPO_ROOT,
        }}
      >
        <TuiAppProvider value={{ name: 'dsh', version: '0.9.7', channel: 'stable' }}>
          <TuiTerminalEnvironmentProvider value={{ platform: 'linux' }}>
            <TuiStartupProvider value={{ skipInitialLoading: false }}>
              <ClipboardProvider value={{ read: async () => undefined, write: async () => {} }}>
                {props.children}
              </ClipboardProvider>
            </TuiStartupProvider>
          </TuiTerminalEnvironmentProvider>
        </TuiAppProvider>
      </TuiPathsProvider>
    </LogProvider>
  )
}

interface FullHarnessOptions {
  readonly sessionId?: string
  readonly activeTurn?: number
  readonly presetLocked?: boolean
  readonly availablePresets?: readonly string[]
  readonly permissionPresetOptions?: ReadonlyArray<{ readonly name: string; readonly label: string }>
  readonly teamEnabled?: boolean
  readonly preseedHistoryEntries?: readonly string[]
}

function createFullAdapterHarness(opts: FullHarnessOptions = {}) {
  const homeRoot = allocateScratchDir('dsh-home')
  if (opts.preseedHistoryEntries && opts.preseedHistoryEntries.length > 0) {
    // mountUpstreamOpenCodeTui creates inst-<pid>-<seq>/state under homeRoot/dsh-opencode-tui-state
    // We also expose homeRoot so custom config/state dirs can be preseeded directly when needed.
  }

  const cordisPresetNames = opts.permissionPresetOptions
    ? opts.permissionPresetOptions.map((o) => o.name)
    : ['workspace-write', 'auto', 'read-only', 'danger-full-access']

  const sampleMarketRows: PluginMarketRow[] = [
    {
      name: '@deepseek-ai/plugin-alpha',
      title: 'Plugin Alpha',
      version: '1.2.0',
      description: 'Official alpha analysis bundle',
      registry: 'https://registry.npmjs.org',
      indexUrl: 'https://market.local/index.json',
      installSpec: '@deepseek-ai/plugin-alpha@1.2.0',
      installed: false,
      compatible: true,
    },
    {
      name: '@community/plugin-beta',
      title: 'Plugin Beta',
      version: '0.4.1',
      description: 'Community plugin without custom registry',
      indexUrl: 'https://market.local/index.json',
      installSpec: '@community/plugin-beta@0.4.1',
      installed: false,
      compatible: true,
    },
  ]

  const initialState: TuiStoreState = {
    sessionId: opts.sessionId ?? 'dsh-root-session-01',
    cwd: REPO_ROOT,
    agentStatus: 'idle',
    provider: 'deepseek-official',
    model: 'deepseek-reasoner',
    activeTurn: opts.activeTurn ?? 0,
    activeStep: 0,
    transcript: [],
    projections: {},
    commands: [
      { name: 'compact', description: 'Compact conversation history' },
      { name: 'plan', description: 'Toggle plan collaboration mode' },
      { name: 'goal', description: 'Manage autonomous session goal' },
    ],
    registeredToolNames: ['bash', 'read_file', 'edit_file', 'todo_write', 'document_render'],
    pendingApprovals: [],
    pendingQuestions: [],
    pluginConfigs: [],
    recentSessions: [
      {
        sessionId: opts.sessionId ?? 'dsh-root-session-01',
        title: 'Root engineering session',
        cwd: REPO_ROOT,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_001_000,
        live: true,
        isCurrent: true,
      },
      {
        sessionId: 'dsh-cjk-session-02',
        title: '中文季度财报审计会话',
        cwd: REPO_ROOT,
        createdAt: 1_700_000_002_000,
        updatedAt: 1_700_000_003_000,
        live: false,
        isCurrent: false,
      },
    ],
    availableModels: [
      {
        id: 'deepseek-official/deepseek-reasoner',
        provider: 'deepseek-official',
        providerId: 'deepseek-official',
        providerLabel: 'DeepSeek Official',
        model: 'deepseek-reasoner',
        modelId: 'deepseek-reasoner',
        displayName: 'DeepSeek Reasoner',
        label: 'DeepSeek Reasoner',
        isCurrent: true,
        reasoningEfforts: ['low', 'medium', 'high'],
        supportsVision: true,
        contextWindow: 128_000,
        routable: true,
      },
      {
        id: 'openai/gpt-5',
        provider: 'openai',
        providerId: 'openai',
        providerLabel: 'OpenAI',
        model: 'gpt-5',
        modelId: 'gpt-5',
        displayName: 'GPT-5',
        label: 'GPT-5',
        isCurrent: false,
        reasoningEfforts: ['off', 'low', 'high'],
        supportsVision: true,
        contextWindow: 200_000,
        routable: true,
      },
    ],
    lspAvailable: false,
    lspLabel: 'inactive',
    activeDialog: 'none',
    leaderPending: false,
    showReasoning: true,
    sidebarPinnedOpen: true,
    themeName: 'opencode',
    themeMode: 'dark',
    statusMessage: 'Ready',
    locale: 'en-US',
    collaborationMode: 'followup',
    reasoningEffort: 'high',
    supportedEfforts: ['low', 'medium', 'high'],
    availablePresets: opts.availablePresets ? [...opts.availablePresets] : ['default', 'architect', 'reviewer'],
    activePreset: 'default',
    presetLocked: opts.presetLocked ?? false,
    permissionPreset: 'workspace-write',
    permissionPresetOptions:
      opts.permissionPresetOptions ?? cordisPresetNames.map((name) => ({ name, label: name })),
    inspectingSubagentId: null,
    isHeadlessDisplay: true,
    terminalCapabilities: {
      isInteractiveTty: true,
      isSshSession: true,
      columns: 140,
      rows: 42,
      layoutMode: 'two-column',
      sidebarMinColumns: 120,
    },
    inlineErrors: {},
    shellExecutions: [],
    contextMeter: {
      totalTokens: 4_800,
      percentUsed: 3.75,
      contextWindow: 128_000,
      inputTokens: 3_600,
      outputTokens: 1_200,
      cachedTokens: 1_000,
    },
    account: {
      status: 'signed-out',
      profile: null,
      wallets: [],
      bonusWallets: [],
      notifications: [],
      chatExportStatus: 'idle',
      attempt: null,
      callbackOrigin: 'http://127.0.0.1:18492',
      webServerOrigin: 'http://127.0.0.1:18492',
      customCallbackOrigin: null,
      sshTunnelCommand: 'ssh -L 18492:127.0.0.1:18492 dev@remote-box',
      authFlows: [],
      activeAuthNotice: null,
      activeAuthPrompt: null,
      apiKeys: [
        { ref: 'DEEPSEEK_API_KEY', label: 'DeepSeek API Key', configured: false, writable: true },
        { ref: 'OPENAI_API_KEY', label: 'OpenAI API Key', configured: false, writable: true },
      ],
      connectorAccounts: [
        {
          key: 'github-cli',
          title: 'GitHub CLI',
          phase: 'disconnected',
          statusText: 'Not signed in',
          operations: ['login'],
        },
      ],
      signInRequired: false,
      sessionExpired: false,
    },
    fleet: {
      mcpServers: [
        {
          name: 'filesystem',
          configured: true,
          state: 'connected',
          toolCount: 5,
        },
        {
          name: 'notion-remote',
          configured: true,
          state: 'connected',
          toolCount: 3,
        },
      ],
      pluginBundles: [
        {
          name: '@deepseek-ai/dsh-office',
          version: '0.3.0',
          official: true,
          enabled: true,
          installed: true,
          availability: 'installation',
        },
      ],
      skills: [
        {
          name: 'pdf',
          description: 'Render and inspect PDF files',
          location: path.join(REPO_ROOT, 'package.json'),
          userInvocable: true,
          modelInvocable: true,
        },
        {
          name: 'office',
          description: 'Inspect Office workbooks and decks',
          location: path.join(REPO_ROOT, 'package.json'),
          userInvocable: true,
          modelInvocable: true,
        },
      ],
      activeGoal: {
        id: 'goal-main-1',
        revision: 1,
        objective: 'Maintain green test suite',
        phase: 'active',
        activation: 'armed',
        roundsStarted: 2,
        maxGoalRounds: 10,
      },
      todos: [],
      jobs: [
        {
          jobId: 'bg-job-1',
          kind: 'shell',
          label: 'npm run watch',
          status: 'running',
          startedAt: Date.now() - 2_000,
        },
      ],
      subagents: [
        {
          sessionId: 'dsh-child-sub-01',
          parentSessionId: opts.sessionId ?? 'dsh-root-session-01',
          name: 'explorer-1',
          label: 'Audit adapter routes',
          role: 'explore',
          status: 'running',
          activeTurn: true,
          elapsedMs: 1_500,
        },
      ],
      workflows: [
        {
          runId: 'wf-ptc-01',
          name: 'batch-index',
          description: 'Batch index workspace symbols',
          status: 'running',
          logs: ['Indexed 12 files'],
          activeAgents: 2,
          totalAgents: 4,
        },
      ],
      teamTasks: [
        {
          id: '101',
          revision: 1,
          subject: 'Implement core routes',
          description: 'Core session and catalog handlers',
          status: 'in_progress',
          ownerName: 'worker-core',
          blockedBy: [],
          writeScopes: ['src/dsh-adapter/**'],
          ready: true,
        },
        {
          id: '102',
          revision: 1,
          subject: 'Implement builtin plugin',
          description: 'Plugin dialogs and sidebar',
          status: 'pending',
          ownerName: 'worker-plugin',
          blockedBy: [],
          writeScopes: ['src/dsh-adapter/plugins/**'],
          ready: true,
        },
      ],
      teamEnabled: opts.teamEnabled ?? true,
      schedules: [
        {
          id: 'sched-seed-1',
          title: 'Nightly lint',
          prompt: 'Run lint check',
          kind: 'cron',
          cron: '0 2 * * *',
          status: 'active',
          scheduledAt: '2027-01-01T02:00:00Z',
        } as never,
      ],
      workspaceChanges: [
        {
          path: 'src/index.tsx',
          display: 'src/index.tsx',
          added: 8,
          deleted: 2,
        },
      ],
      turnOutline: [],
      marketPlugins: [],
      marketIndexes: [{ url: 'https://market.local/index.json', status: 'ok' }],
      marketError: null,
    },
    imagePreview: {
      open: false,
      selectedIndex: 0,
      items: [
        {
          id: 'img-office-sheet',
          title: '工作表 "Summary" A1:C5',
          mediaType: 'image/png',
          pngBytes: VALID_1X1_PNG_BYTES,
          width: 1200,
          height: 800,
        },
        {
          id: 'img-office-slide',
          title: '幻灯片 1',
          mediaType: 'image/png',
          pngBytes: VALID_1X1_PNG_BYTES_ALT,
          width: 1920,
          height: 1080,
        },
      ],
    } as never,
    l1Queue: [],
  }

  let disposeStoreRoot = () => {}
  let state!: TuiStoreState
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let setState!: (...args: any[]) => void
  createRoot((dispose) => {
    disposeStoreRoot = dispose
    const pair = createStore<TuiStoreState>(initialState)
    state = pair[0]
    setState = pair[1] as (...args: any[]) => void
  })

  const spies = {
    submitInput: vi.fn(async (rawText: string, _mode?: 'followup' | 'steer') => {
      if (rawText === '/plan') {
        setState('collaborationMode', state.collaborationMode === 'plan' ? 'followup' : 'plan')
        return
      }
      if (rawText === '/compact') {
        setState('contextMeter', (prev: any) => ({
          ...prev,
          totalTokens: 1_250,
          percentUsed: 0.98,
        }))
        return
      }
    }),
    cancelActiveTurn: vi.fn(() => {
      setState('agentStatus', 'idle')
    }),
    selectModel: vi.fn(async (provider: string, model: string, effort?: string) => {
      setState('provider', provider)
      setState('model', model)
      if (effort !== undefined) setState('reasoningEffort', effort)
    }),
    refreshAvailableModels: vi.fn(async () => state.availableModels),
    refreshSessions: vi.fn(async () => state.recentSessions),
    searchSessions: vi.fn(async (query: string) => {
      const q = query.trim().toLowerCase()
      return state.recentSessions.filter((s) => (s.title ?? '').toLowerCase().includes(q))
    }),
    switchSession: vi.fn(async (targetId: string) => {
      setState('sessionId', targetId)
    }),
    createNewSession: vi.fn(async () => {
      setState('transcript', [])
    }),
    forkSession: vi.fn(async (_sessionId: string, atSeq?: number) => `forked-at-${String(atSeq ?? 'head')}`),
    queryFileMentions: vi.fn(async () => ['package.json', 'src/index.tsx']),
    admitImageMentions: vi.fn(async () => []),
    resolveApproval: vi.fn((id: string, _outcome: string, _meta?: unknown) => {
      setState('pendingApprovals', (prev: any) => prev.filter((item: any) => item.id !== id))
      setState('l1Queue', (prev: any) => (prev ?? []).filter((item: any) => item.id !== id))
    }),
    resolveUserQuestion: vi.fn((id: string, _answers: unknown) => {
      setState('pendingQuestions', (prev: any) => prev.filter((item: any) => item.id !== id))
      setState('l1Queue', (prev: any) => (prev ?? []).filter((item: any) => item.id !== id))
    }),
    dismissUserQuestion: vi.fn((id: string) => {
      setState('pendingQuestions', (prev: any) => prev.filter((item: any) => item.id !== id))
      setState('l1Queue', (prev: any) => (prev ?? []).filter((item: any) => item.id !== id))
    }),
    pauseResumeGoal: vi.fn(async (action: 'pause' | 'resume') => {
      setState('fleet', 'activeGoal', (prev: any) =>
        prev
          ? {
              ...prev,
              revision: (prev.revision ?? 1) + 1,
              phase: action === 'pause' ? 'paused' : 'active',
              activation: action === 'pause' ? 'disarmed' : 'armed',
            }
          : null,
      )
    }),
    restartMcpServer: vi.fn(async (name: string) => {
      setState('fleet', 'mcpServers', (prev: any) =>
        prev.map((s: any) => (s.name === name ? { ...s, state: 'connected', authorizationUrl: undefined } : s)),
      )
    }),
    authorizeMcpServer: vi.fn(async (_name: string, _op?: string) => {}),
    runShellCommand: vi.fn(async (cmd: string) => {
      setState('shellExecutions', (prev: any) => [
        ...(prev ?? []),
        {
          id: `dsh-sh-${(prev ?? []).length + 1}`,
          command: cmd,
          stdout: `out:${cmd}:你好世界`,
          stderr: '',
          status: 'done',
          exitCode: 0,
          startedAt: Date.now() - 20,
          endedAt: Date.now(),
        },
      ])
    }),
    interruptShellCommand: vi.fn(async () => {}),
    interruptSubagent: vi.fn(async () => {}),
    steerSubagent: vi.fn(async () => {}),
    inspectSubagent: vi.fn(async (sid: string | null) => {
      setState('inspectingSubagentId', sid)
    }),
    cancelWorkflowRun: vi.fn(async (runId: string) => {
      setState('fleet', 'workflows', (prev: any) =>
        (prev ?? []).map((w: any) => (w.runId === runId ? { ...w, status: 'cancelled', activeAgents: 0 } : w)),
      )
    }),
    killBackgroundJob: vi.fn(async () => {}),
    saveApiKey: vi.fn(async (ref: string, _key: string) => {
      setState('account', 'apiKeys', (prev: any) =>
        prev.map((k: any) => (k.ref === ref ? { ...k, configured: true, masked: '****8888' } : k)),
      )
    }),
    deleteApiKey: vi.fn(async (ref: string) => {
      setState('account', 'apiKeys', (prev: any) =>
        prev.map((k: any) => (k.ref === ref ? { ...k, configured: false, masked: undefined } : k)),
      )
    }),
    startAccountSignIn: vi.fn(async () => {
      setState('account', 'attempt', {
        id: 'dsh-oauth-att-1',
        phase: 'waiting-browser',
        authorizeUrl:
          'https://chat.deepseek.com/oauth/authorize?client_id=cli&redirect_uri=http%3A%2F%2F127.0.0.1%3A18492%2Foauth%2Fcallback&state=st_parity_1',
        expiresAt: Date.now() + 300_000,
      })
    }),
    submitSshOAuthCallback: vi.fn(async (_url: string) => {
      setState('account', 'status', 'credential-stored')
      setState('account', 'profile', { id: 'usr-1', name: 'Dev User', contact: 'dev@example.com' })
      setState('account', 'attempt', (prev: any) => (prev ? { ...prev, phase: 'succeeded' } : null))
    }),
    cancelAccountSignIn: vi.fn(async () => {}),
    signOutAccount: vi.fn(async () => {
      setState('account', 'status', 'signed-out')
      setState('account', 'profile', null)
    }),
    setPermissionPreset: vi.fn(async (preset: string) => {
      const allowed = (state.permissionPresetOptions ?? []).map((o) => o.name)
      if (allowed.length > 0 && !allowed.includes(preset)) {
        setState('inlineErrors', 'permission', `Unsupported permission preset: ${preset}`)
        return
      }
      setState('permissionPreset', preset)
    }),
    setAgentPreset: vi.fn(async (preset: string) => {
      if (state.presetLocked) {
        setState('inlineErrors', 'prompt', 'Agent preset is locked after Turn 1')
        return
      }
      setState('activePreset', preset)
    }),
    searchPluginMarket: vi.fn(async (query: string) => {
      const q = query.trim().toLowerCase()
      return q ? sampleMarketRows.filter((r) => r.name.toLowerCase().includes(q)) : sampleMarketRows
    }),
    installMarketPlugin: vi.fn(async (target: PluginMarketRow | string) => {
      const name = typeof target === 'string' ? target.split('@')[0] : target.name
      setState('fleet', 'marketPlugins', (prev: any) =>
        (prev.length > 0 ? prev : sampleMarketRows).map((r: any) =>
          r.name === name ? { ...r, installed: true } : r,
        ),
      )
    }),
    setPluginMarketIndexes: vi.fn(async (urls: readonly string[]) => {
      setState(
        'fleet',
        'marketIndexes',
        urls.map((url) =>
          url.includes('broken')
            ? { url, status: 'error', error: 'HTTP 503 Bad Gateway' }
            : { url, status: 'ok' },
        ),
      )
    }),
    manageScheduleTask: vi.fn(async (action: 'pause' | 'resume' | 'delete', id: string) => {
      if (action === 'delete') {
        setState('fleet', 'schedules', (prev: any) => prev.filter((s: any) => s.id !== id))
      } else {
        setState('fleet', 'schedules', (prev: any) =>
          prev.map((s: any) =>
            s.id === id ? { ...s, status: action === 'pause' ? 'paused' : 'active' } : s,
          ),
        )
      }
    }),
    importDeepseekChatArchive: vi.fn(async (archivePath: string) => {
      if (archivePath.endsWith('.json') || archivePath.includes('corrupt')) {
        setState('inlineErrors', 'prompt', 'Invalid archive format: expected valid DeepSeek .zip export')
      }
    }),
    submitMessageFeedback: vi.fn(async (_rating: 'up' | 'down', _note?: string) => {}),
    setAgentTeamEnabled: vi.fn(async (enabled: boolean) => {
      setState('fleet', 'teamEnabled', enabled)
    }),
    runConnectorAccountOperation: vi.fn(async () => {}),
    cancelConnectorAccountOperation: vi.fn(async () => {}),
    clearInlineError: vi.fn((scope: string) => {
      setState('inlineErrors', scope as never, undefined)
    }),
    refreshFleet: vi.fn(async () => {}),
    refreshPluginConfigs: vi.fn(async () => {}),
    savePluginConfigField: vi.fn(async () => {}),
    setActiveDialog: vi.fn(),
    setLeaderPending: vi.fn(),
    setTheme: vi.fn((themeName: ThemeName, mode?: ThemeModeName) => {
      setState('themeName', themeName)
      if (mode) setState('themeMode', mode)
    }),
    setLocale: vi.fn((locale: UiLocale) => {
      setState('locale', locale)
    }),
    toggleReasoning: vi.fn(() => {
      setState('showReasoning', (prev: boolean) => !prev)
    }),
    toggleSidebar: vi.fn(() => {
      setState('sidebarPinnedOpen', (prev: boolean) => !prev)
    }),
    toggleThemeMode: vi.fn(() => {
      setState('themeMode', (prev: string) => (prev === 'dark' ? 'light' : 'dark'))
    }),
    registerQuitHandler: vi.fn(),
    updateTerminalCapabilities: vi.fn(),
    dispose: vi.fn(async () => {
      disposeStoreRoot()
    }),
  }

  const remoteCreateSchedule = vi.fn(async (req: Record<string, unknown>) => {
    const id = ScheduleId(`sched-created-${Date.now()}`)
    const title = String(req.title ?? '')
    const prompt = String(req.prompt ?? '')
    const timing = (req.timing ?? {}) as Record<string, unknown>
    const now = Date.now()
    let record: unknown
    if (timing.kind === 'after') {
      record = createAfterScheduleRecord(id, prompt, timing.after_seconds as number, now, title)
    } else if (timing.kind === 'every') {
      record = createEveryScheduleRecord(id, prompt, timing.every_seconds as number, now, title)
    } else if (timing.kind === 'at') {
      record = createAtScheduleRecord(id, prompt, timing.at as string, now, title)
    } else if (timing.kind === 'cron') {
      record = createCronScheduleRecord(id, prompt, timing.cron as CronInput, now, title)
    } else {
      throw new Error(`Unsupported timing kind: ${String(timing.kind)}`)
    }
    setState('fleet', 'schedules', (prev: any) => [
      ...prev,
      {
        id: String(id),
        title,
        prompt,
        kind: String(timing.kind),
        ...(timing.kind === 'cron'
          ? { cron: String((timing.cron as { expression?: string })?.expression ?? '') }
          : {}),
        ...(timing.kind === 'after' ? { delay: `${String(timing.after_seconds)}s` } : {}),
        status: 'active',
        scheduledAt: (record as { scheduledAt?: string })?.scheduledAt ?? new Date(now + 60_000).toISOString(),
      },
    ])
    return record
  })

  const clearGoalSpy = vi.fn(() => {
    setState('fleet', 'activeGoal', null)
  })

  const emittedCtxEvents: Array<{ event: string; payload: unknown }> = []
  const ctxListeners = new Map<string, Set<(...args: unknown[]) => void>>()

  const ctx = {
    get: (key: string) => {
      if (key === 'homePaths') return { root: homeRoot }
      if (key === 'schedule') return { remoteCreate: remoteCreateSchedule }
      if (key === 'goals') return { clear: clearGoalSpy }
      if (key === 'agents') return { get: () => ({ id: 'live-agent' }) }
      if (key === 'mcpResources') {
        return {
          catalog: () => ({
            resources: [
              {
                server: 'filesystem',
                name: 'package.json',
                uri: 'file:///repo/package.json',
                mimeType: 'application/json',
              },
            ],
            templates: [
              {
                server: 'filesystem',
                name: 'SourceFile',
                uriTemplate: 'file:///repo/src/{path}',
              },
            ],
          }),
        }
      }
      return undefined
    },
    emit: (event: string, payload?: unknown) => {
      emittedCtxEvents.push({ event, payload })
      for (const listener of ctxListeners.get(event) ?? []) {
        listener(payload)
      }
    },
    on: (event: string, fn: (...args: unknown[]) => void) => {
      let set = ctxListeners.get(event)
      if (!set) {
        set = new Set()
        ctxListeners.set(event, set)
      }
      set.add(fn)
      return () => set?.delete(fn)
    },
    effect: () => () => {},
  } as unknown as Context

  const bridge: CordisTuiBridge = {
    get state() {
      return state
    },
    ...(spies as unknown as Omit<CordisTuiBridge, 'state'>),
  }

  return {
    homeRoot,
    bridge,
    ctx,
    state,
    setState,
    spies,
    remoteCreateSchedule,
    clearGoalSpy,
    emittedCtxEvents,
    sampleMarketRows,
  }
}

async function mountDialogHost(
  renderDialog?: () => JSX.Element,
  options?: {
    width?: number
    height?: number
    withMedia?: boolean
    extra?: () => JSX.Element
    onMediaReady?: (media: ReturnType<typeof useMedia>) => void
  },
) {
  let rawConfig: Config.Info = { animations: false, experimental: { 'new-designs': false } }
  const [resolvedCfg, setResolvedCfg] = createSignal(
    Config.resolve(rawConfig, { terminalSuspend: true }),
  )
  let dialogRef!: ReturnType<typeof useDialog>
  const envDir = allocateScratchDir('dialog-host')

  function MediaProbe() {
    const media = useMedia()
    onMount(() => options?.onMediaReady?.(media))
    return <MediaHost />
  }

  function Opener() {
    const dialog = useDialog()
    dialogRef = dialog
    onMount(() => {
      if (renderDialog) dialog.replace(renderDialog)
    })
    void onCleanup
    return (
      <box width="100%" height="100%">
        {options?.extra?.()}
      </box>
    )
  }

  const setup = await testRender(
    () => (
      <TestTuiEnvironment rootDir={envDir}>
        <ConfigProvider
          config={resolvedCfg()}
          service={{
            get: async () => rawConfig,
            update: async (fn) => {
              const next = structuredClone(rawConfig)
              fn(next)
              rawConfig = next
              setResolvedCfg(Config.resolve(rawConfig, { terminalSuspend: true }))
              return next
            },
          }}
          options={{ terminalSuspend: true }}
        >
          <Keymap.Provider>
            <ThemeProvider mode="dark" source={{ discover: async () => ({}) }}>
              <ToastProvider>
                {options?.withMedia ? (
                  <MediaProvider directory={envDir}>
                    <DialogProvider>
                      <Opener />
                      <MediaProbe />
                    </DialogProvider>
                    <Toast />
                  </MediaProvider>
                ) : (
                  <>
                    <DialogProvider>
                      <Opener />
                    </DialogProvider>
                    <Toast />
                  </>
                )}
              </ToastProvider>
            </ThemeProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiEnvironment>
    ),
    {
      width: options?.width ?? 104,
      height: options?.height ?? 32,
      kittyKeyboard: true,
    },
  )
  setup.renderer.start()

  return {
    setup,
    getDialog: () => dialogRef,
    getConfig: () => rawConfig,
    cleanup: () => {
      if (!setup.renderer.isDestroyed) setup.renderer.destroy()
    },
  }
}

afterAll(() => {
  try {
    rmSync(SANDBOX_SCRATCH_ROOT, { recursive: true, force: true })
  } catch {
    // Best-effort cleanup of isolated test cache directory.
  } finally {
    if (PREV_TMPDIR === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = PREV_TMPDIR
    if (PREV_OPENCODE_TEST_HOME === undefined) delete process.env.OPENCODE_TEST_HOME
    else process.env.OPENCODE_TEST_HOME = PREV_OPENCODE_TEST_HOME
  }
})

// =============================================================================
// 1. Upstream OpenCode Core UI & Dialog Mechanics (>= 20 tests, 22 total)
// =============================================================================
describe('1. Upstream OpenCode Core UI & Dialog Mechanics', () => {
  afterEach(() => {
    setDshInProcessFetch(undefined)
  })

  describe('Mounted <Home /> Responsive Layout & Composer Mechanics', () => {
    let h!: ReturnType<typeof createFullAdapterHarness>
    let testSetup!: Awaited<ReturnType<typeof createStartedTestRenderer>>
    let mounted!: MountedUpstreamOpenCodeTui

    beforeAll(async () => {
      takeDraft(undefined)
      h = createFullAdapterHarness()
      testSetup = await createStartedTestRenderer({ width: 100, height: 30 })
      mounted = await mountUpstreamOpenCodeTui({
        renderer: testSetup.renderer,
        bridge: h.bridge,
        ctx: h.ctx,
      })
      await waitForRenderedFrame(
        testSetup,
        (f) => f.includes('0.9.7') && f.includes('工作区写入') && f.includes('DeepSeek Reasoner'),
        12_000,
      )
    }, 20_000)

    afterAll(async () => {
      if (mounted) await mounted.dispose()
      if (h) await h.bridge.dispose()
      setDshInProcessFetch(undefined)
    })

    const resetHomeComposer = async () => {
      testSetup.resize(100, 30)
      await sleep(25)
      await testSetup.renderOnce()
      // Dismiss any open dialog, autocomplete popup, or shell mode without pressing Ctrl+C on empty prompt
      testSetup.mockInput.pressEscape()
      await sleep(25)
      await testSetup.renderOnce()
      if ((testSetup.renderer.currentFocusedEditor?.plainText ?? '').length > 0) {
        testSetup.mockInput.pressKey('a', { ctrl: true })
        testSetup.mockInput.pressKey('k', { ctrl: true })
        await sleep(25)
        await testSetup.renderOnce()
      }
      if (!testSetup.captureCharFrame().includes('DeepSeek Reasoner')) {
        testSetup.mockInput.pressEscape()
        await waitForRenderedFrame(testSetup, (f) => f.includes('DeepSeek Reasoner'))
      }
    }

    it('1.01 renders compact DeepSeek glyph on <Home /> when terminal width < 22', async () => {
      testSetup.resize(20, 28)
      const frame = await waitForRenderedFrame(
        testSetup,
        (f) => f.includes('█▀▀▄ ▄▀▀▀') && f.includes('▀▀▀') && !f.includes('█▀▀▄ █▀▀▀'),
      )
      expect(frame).toContain('█▀▀▄ ▄▀▀▀')
      expect(frame).toContain('█  █ ▀▀▀█')
      expect(frame).not.toContain('█▀▀▄ █▀▀▀')
    })

    it('1.02 renders stacked two-tier DeepSeek wordmark on <Home /> when 22 <= width < 44', async () => {
      testSetup.resize(36, 32)
      const frame = await waitForRenderedFrame(
        testSetup,
        (f) => f.includes('█▀▀▄ █▀▀▀ █▀▀▀ █▀▀▄') && f.includes('▄▀▀▀ █▀▀▀ █▀▀▀ █ ▄▀'),
      )
      const lines = frame.split('\n')
      const leftRow = lines.findIndex((l) => l.includes('█▀▀▄ █▀▀▀ █▀▀▀ █▀▀▄'))
      const rightRow = lines.findIndex((l) => l.includes('▄▀▀▀ █▀▀▀ █▀▀▀ █ ▄▀'))
      expect(leftRow).toBeGreaterThanOrEqual(0)
      expect(rightRow).toBeGreaterThan(leftRow)
    })

    it('1.03 renders full side-by-side DeepSeek wordmark and version footer on <Home /> when width >= 80', async () => {
      testSetup.resize(100, 30)
      const frame = await waitForRenderedFrame(
        testSetup,
        (f) => f.includes('█▀▀▄ █▀▀▀ █▀▀▀ █▀▀▄') && f.includes('0.9.7'),
      )
      const sameLine = frame
        .split('\n')
        .some((line) => line.includes('█▀▀▄ █▀▀▀ █▀▀▀ █▀▀▄') && line.includes('▄▀▀▀ █▀▀▀ █▀▀▀ █ ▄▀'))
      expect(sameLine).toBe(true)
      expect(frame).toContain('0.9.7')
    })

    it('1.04 renders <Home /> Prompt placeholder and swaps to Shell mode on leading ! prefix', async () => {
      await resetHomeComposer()
      const initialFrame = await waitForRenderedFrame(
        testSetup,
        (f) =>
          f.includes('命令面板')
          && f.includes('输入消息，@ 引用文件或图片，/ 调用命令'),
      )
      expect(initialFrame).not.toContain('输入终端命令')
      expect(initialFrame).toContain('DeepSeek Reasoner')

      await testSetup.mockInput.typeText('!')
      const shellFrame = await waitForRenderedFrame(
        testSetup,
        (f) => f.includes('输入终端命令') && !f.includes('DeepSeek Reasoner'),
      )
      expect(shellFrame).toContain('输入终端命令')
      expect(shellFrame).toContain('终端')

      testSetup.mockInput.pressBackspace()
      const restoredFrame = await waitForRenderedFrame(
        testSetup,
        (f) => f.includes('DeepSeek Reasoner') && !f.includes('输入终端命令'),
      )
      expect(restoredFrame).not.toContain('输入终端命令')
    })

    it('1.05 cycles primary agent mode (workspace-write -> plan -> presets -> workspace-write) on Shift+Tab', async () => {
      await resetHomeComposer()
      await waitForRenderedFrame(testSetup, (f) => f.includes('工作区写入') && f.includes('DeepSeek Reasoner'))

      testSetup.mockInput.pressKey('TAB', { shift: true })
      const planFrame = await waitForRenderedFrame(testSetup, (f) => f.includes('计划模式'))
      expect(planFrame).toContain('计划模式')

      // Cycle across orthogonal modes ('danger-full-access', 'read-only') and presets back to 'workspace-write' ('工作区写入')
      let reachedBuild = false
      for (let step = 0; step < 8; step++) {
        testSetup.mockInput.pressKey('TAB', { shift: true })
        await sleep(35)
        await testSetup.renderOnce()
        if (testSetup.captureCharFrame().includes('工作区写入')) {
          reachedBuild = true
          break
        }
      }
      expect(reachedBuild).toBe(true)
      const buildFrame = await waitForRenderedFrame(testSetup, (f) => f.includes('工作区写入'))
      expect(buildFrame).toContain('工作区写入')
    })

    it('1.06 cycles model reasoning effort variant on Ctrl+T', async () => {
      await resetHomeComposer()
      await waitForRenderedFrame(
        testSetup,
        (f) => f.includes('DeepSeek Reasoner') && f.includes('high'),
      )
      // high -> undefined (default, hidden)
      testSetup.mockInput.pressKey('t', { ctrl: true })
      await waitForRenderedFrame(testSetup, (f) => f.includes('DeepSeek Reasoner') && !f.includes('high'))

      // undefined -> low
      testSetup.mockInput.pressKey('t', { ctrl: true })
      const lowFrame = await waitForRenderedFrame(testSetup, (f) => f.includes('low'))
      expect(lowFrame).toContain('low')

      // low -> medium
      testSetup.mockInput.pressKey('t', { ctrl: true })
      const mediumFrame = await waitForRenderedFrame(testSetup, (f) => f.includes('medium'))
      expect(mediumFrame).toContain('medium')

      // medium -> high (restore initial variant)
      testSetup.mockInput.pressKey('t', { ctrl: true })
      await waitForRenderedFrame(testSetup, (f) => f.includes('high'))
    })

    it('1.07 recalls PromptHistory entries on Up and preserves unsent shell draft on Down', async () => {
      await resetHomeComposer()
      await waitUntil(() => testSetup.renderer.currentFocusedEditor !== null)

      // Seed live PromptHistory via >=20-char draft retention on Ctrl+C clearPrompt()
      await testSetup.mockInput.typeText('first recalled history entry')
      await waitUntil(() => testSetup.renderer.currentFocusedEditor?.plainText === 'first recalled history entry')
      testSetup.mockInput.pressKey('c', { ctrl: true })
      await waitUntil(() => testSetup.renderer.currentFocusedEditor?.plainText === '')

      // Type an unsent shell draft, press Up to recall normal history entry, then Down to restore shell draft
      await testSetup.mockInput.typeText('!echo draft_cmd')
      await waitForRenderedFrame(
        testSetup,
        (f) => f.includes('echo draft_cmd') && !f.includes('DeepSeek Reasoner'),
      )

      testSetup.mockInput.pressKey('HOME')
      testSetup.mockInput.pressArrow('up')
      await waitUntil(() => testSetup.renderer.currentFocusedEditor?.plainText === 'first recalled history entry')
      expect(testSetup.renderer.currentFocusedEditor?.plainText).toBe('first recalled history entry')
      await waitForRenderedFrame(testSetup, (f) => f.includes('DeepSeek Reasoner'))

      testSetup.mockInput.pressKey('END')
      testSetup.mockInput.pressArrow('down')
      await waitUntil(() => testSetup.renderer.currentFocusedEditor?.plainText === 'echo draft_cmd')
      expect(testSetup.renderer.currentFocusedEditor?.plainText).toBe('echo draft_cmd')
      const restoredShell = await waitForRenderedFrame(
        testSetup,
        (f) => f.includes('echo draft_cmd') && !f.includes('DeepSeek Reasoner'),
      )
      expect(restoredShell).toContain('终端')

      await resetHomeComposer()
    })

    it('1.08 clears recalled PromptHistory entry on Ctrl+C and keeps Down empty', async () => {
      await resetHomeComposer()
      await waitUntil(() => testSetup.renderer.currentFocusedEditor !== null)

      await testSetup.mockInput.typeText('saved recalled history entry')
      await waitUntil(() => testSetup.renderer.currentFocusedEditor?.plainText === 'saved recalled history entry')
      testSetup.mockInput.pressKey('c', { ctrl: true })
      await waitUntil(() => testSetup.renderer.currentFocusedEditor?.plainText === '')

      await testSetup.mockInput.typeText('unsent scratch')
      testSetup.mockInput.pressKey('HOME')
      testSetup.mockInput.pressArrow('up')
      await waitUntil(() => testSetup.renderer.currentFocusedEditor?.plainText === 'saved recalled history entry')

      testSetup.mockInput.pressKey('c', { ctrl: true })
      await waitUntil(() => testSetup.renderer.currentFocusedEditor?.plainText === '')
      testSetup.mockInput.pressArrow('down')
      await sleep(40)
      expect(testSetup.renderer.currentFocusedEditor?.plainText).toBe('')
    })

    it('1.09 mounts zero option rows when Autocomplete popup is hidden and unmounts on Escape', async () => {
      await resetHomeComposer()
      expect(countMountedTextBuffers(testSetup.renderer.root, '切换主题配色')).toBe(0)

      await testSetup.mockInput.typeText('/theme')
      await waitForRenderedFrame(testSetup, (f) => f.includes('切换主题配色'))
      expect(countMountedTextBuffers(testSetup.renderer.root, '切换主题配色')).toBe(1)

      testSetup.mockInput.pressEscape()
      await waitForRenderedFrame(testSetup, (f) => !f.includes('切换主题配色'))
      expect(countMountedTextBuffers(testSetup.renderer.root, '切换主题配色')).toBe(0)
      await resetHomeComposer()
    })

    it('1.10 filters slash /command Autocomplete by alias (/resu -> /resume) and opens session picker on Enter', async () => {
      await resetHomeComposer()
      await testSetup.mockInput.typeText('/resu')
      const popupFrame = await waitForRenderedFrame(
        testSetup,
        (f) => f.includes('/resume') && f.includes('历史会话列表'),
      )
      expect(popupFrame).not.toContain('切换主题配色')

      testSetup.mockInput.pressEnter()
      const sessionsFrame = await waitForRenderedFrame(
        testSetup,
        (f) => f.includes('Root engineering session') || f.includes('中文季度财报审计会话'),
      )
      expect(sessionsFrame).toContain('Root engineering session')
      testSetup.mockInput.pressEscape()
      await waitForRenderedFrame(testSetup, (f) => f.includes('0.9.7'))
    })

    it('1.11 opens @file mention Autocomplete popup from live filesystem catalog and inserts mention on Enter', async () => {
      await resetHomeComposer()
      await testSetup.mockInput.typeText('@package.json')
      const mentionFrame = await waitForRenderedFrame(testSetup, (f) => f.includes('package.json'))
      expect(mentionFrame).toContain('package.json')

      testSetup.mockInput.pressEnter()
      await sleep(50)
      await testSetup.renderOnce()
      expect(testSetup.renderer.currentFocusedEditor?.plainText).toContain('@package.json')
      await resetHomeComposer()
    })
  })

  it('1.12 filters DialogSelect options with fuzzysort and selects matched entry on Enter', async () => {
    const selected: string[] = []
    const queries: string[] = []
    const host = await mountDialogHost(() => (
      <DialogSelect
        title="Fuzzy Catalog"
        options={[
          { title: 'Alpha Engine', value: 'alpha' },
          { title: 'Quantum Scheduler', value: 'quantum' },
          { title: 'Zeta Profiler', value: 'zeta' },
        ]}
        onFilter={(q) => queries.push(q)}
        onSelect={(opt) => selected.push(opt.value)}
      />
    ))
    try {
      await waitForRenderedFrame(host.setup, (f) => f.includes('Fuzzy Catalog') && f.includes('Alpha Engine'))
      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof InputRenderable)

      await host.setup.mockInput.typeText('qntm')
      await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('Quantum Scheduler') && !f.includes('Alpha Engine'),
      )
      expect(queries.at(-1)).toBe('qntm')

      host.setup.mockInput.pressEnter()
      await waitUntil(() => selected.length === 1)
      expect(selected).toEqual(['quantum'])
    } finally {
      host.cleanup()
    }
  })

  it('1.13 renders DialogSelect category sections and navigates across categories with arrow keys', async () => {
    const moved: string[] = []
    const selected: string[] = []
    const host = await mountDialogHost(() => (
      <DialogSelect
        title="Grouped Options"
        options={[
          { title: 'Read File', value: 'read', category: 'Inspection' },
          { title: 'Grep Code', value: 'grep', category: 'Inspection' },
          { title: 'Run Shell', value: 'shell', category: 'Execution' },
        ]}
        onMove={(opt) => moved.push(opt.value)}
        onSelect={(opt) => selected.push(opt.value)}
      />
    ))
    try {
      const frame = await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('Inspection') && f.includes('Execution'),
      )
      expect(frame).toContain('Inspection')
      expect(frame).toContain('Execution')

      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof InputRenderable)
      host.setup.mockInput.pressArrow('down')
      host.setup.mockInput.pressArrow('down')
      host.setup.mockInput.pressEnter()
      await waitUntil(() => selected.length === 1)
      expect(moved).toContain('grep')
      expect(selected).toEqual(['shell'])
    } finally {
      host.cleanup()
    }
  })

  it('1.14 renders DialogSelect emptyView and no-match filter state safely on Enter', async () => {
    const selected: string[] = []
    const [opts, setOpts] = createSignal<DialogSelectOption<string>[]>([])
    const host = await mountDialogHost(() => (
      <DialogSelect
        title="Dynamic Empty Select"
        options={opts()}
        emptyView={<text>No items configured yet</text>}
        onSelect={(opt) => selected.push(opt.value)}
      />
    ))
    try {
      const emptyFrame = await waitForRenderedFrame(host.setup, (f) => f.includes('No items configured yet'))
      expect(emptyFrame).toContain('No items configured yet')
      host.setup.mockInput.pressEnter()
      expect(selected).toEqual([])

      setOpts([{ title: 'Only Item', value: 'only' }])
      await waitForRenderedFrame(host.setup, (f) => f.includes('Only Item'))
      await host.setup.mockInput.typeText('zzzzzz_nomatch')
      await waitForRenderedFrame(host.setup, (f) => !f.includes('Only Item'))
      host.setup.mockInput.pressEnter()
      expect(selected).toEqual([])
    } finally {
      host.cleanup()
    }
  })

  it('1.15 clears DialogSelect filter input on first Ctrl+C before closing dialog on second Ctrl+C', async () => {
    const host = await mountDialogHost(() => (
      <DialogSelect title="Clearable Filter" options={[{ title: 'Alpha', value: 'alpha' }]} />
    ))
    try {
      await waitForRenderedFrame(host.setup, (f) => f.includes('Clearable Filter'))
      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof InputRenderable)

      await host.setup.mockInput.typeText('alpha')
      await waitUntil(() => host.setup.renderer.currentFocusedEditor?.plainText === 'alpha')

      host.setup.mockInput.pressKey('c', { ctrl: true })
      await waitUntil(() => host.setup.renderer.currentFocusedEditor?.plainText === '')
      expect(host.setup.captureCharFrame()).toContain('Clearable Filter')

      host.setup.mockInput.pressKey('c', { ctrl: true })
      await waitForRenderedFrame(host.setup, (f) => !f.includes('Clearable Filter'))
    } finally {
      host.cleanup()
    }
  })

  it('1.16 scrolls DialogSelect viewport automatically to reveal an offscreen focusTarget', async () => {
    const selected: string[] = []
    const [opts, setOpts] = createSignal<DialogSelectOption<string>[]>([{ title: 'Root', value: 'root' }])
    const host = await mountDialogHost(() => (
      <DialogSelect
        title="Viewport Reveal"
        options={opts()}
        focusCurrent={true}
        focusTarget="item-28"
        onSelect={(opt) => selected.push(opt.value)}
      />
    ))
    try {
      await waitForRenderedFrame(host.setup, (f) => f.includes('Viewport Reveal'))
      setOpts([
        { title: 'Root', value: 'root' },
        ...Array.from({ length: 30 }, (_, i) => ({ title: `Row Item ${i}`, value: `item-${i}` })),
      ])
      await waitForRenderedFrame(host.setup, (f) => f.includes('Row Item 28'))
      host.setup.mockInput.pressEnter()
      await waitUntil(() => selected.length === 1)
      expect(selected).toEqual(['item-28'])
    } finally {
      host.cleanup()
    }
  })

  it('1.17 computes dialogSelectContentWidth budgets and renders truncateFilePath footers intact', async () => {
    expect(dialogSelectContentWidth(Math.min(dialogWidth('large'), 62 - 2)) - 7).toBe(41)
    expect(dialogSelectContentWidth(Math.min(dialogWidth('large'), 100 - 2)) - 7).toBe(69)

    const title = 'Workspace'
    const footer = truncateFilePath(
      '/projects/deeply-nested-monorepo-workspace/packages/core/distinctive-tail.tsx',
      dialogSelectContentWidth(dialogWidth('medium')) - stringWidth(title),
    )
    const host = await mountDialogHost(() => (
      <DialogSelect title="Footer Budget" options={[{ title, footer, value: 'ws' }]} />
    ))
    try {
      const frame = await waitForRenderedFrame(host.setup, (f) => f.includes(footer))
      expect(frame).toContain(footer)
    } finally {
      host.cleanup()
    }
  })

  it('1.18 submits DialogPrompt on Enter and inserts multiline newline on Shift+Enter', async () => {
    const confirmed: string[] = []
    const host = await mountDialogHost(() => (
      <DialogPrompt title="Edit Note" value="line1" onConfirm={(val) => confirmed.push(val)} />
    ))
    try {
      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
      const editor = host.setup.renderer.currentFocusedEditor as TextareaRenderable
      editor.gotoBufferEnd()
      host.setup.mockInput.pressEnter({ shift: true })
      await host.setup.mockInput.typeText('line2')
      await waitUntil(() => editor.plainText === 'line1\nline2')

      host.setup.mockInput.pressEnter()
      await waitUntil(() => confirmed.length === 1)
      expect(confirmed).toEqual(['line1\nline2'])
    } finally {
      host.cleanup()
    }
  })

  it('1.19 invokes DialogPrompt onCancel on Escape without firing onConfirm', async () => {
    let cancelCount = 0
    const confirmed: string[] = []
    const host = await mountDialogHost(() => (
      <DialogPrompt
        title="Cancelable Prompt"
        value="initial"
        onCancel={() => {
          cancelCount += 1
        }}
        onConfirm={(val) => confirmed.push(val)}
      />
    ))
    try {
      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
      host.setup.mockInput.pressEscape()
      await waitUntil(() => cancelCount === 1)
      expect(confirmed).toEqual([])
    } finally {
      host.cleanup()
    }
  })

  it('1.20 searches global settings in CommandPaletteDialog and toggles matched setting on Enter', async () => {
    function PaletteCommandsFixture() {
      Keymap.createLayer(() => ({
        mode: 'global',
        commands: [
          { id: 'session.new', title: 'New session', group: 'Session', palette: true, run() {} },
          { id: 'model.list', title: 'Switch model', group: 'Agent', palette: true, run() {} },
        ],
      }))
      return null
    }

    const host = await mountDialogHost(() => <CommandPaletteDialog />, {
      extra: () => <PaletteCommandsFixture />,
    })
    try {
      const initialFrame = await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('New session'),
      )
      expect(initialFrame).not.toContain('输入框图片预览')
      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof InputRenderable)

      for (const ch of 'image preview') host.setup.mockInput.pressKey(ch)
      await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('命令面板') && f.includes('输入框图片预览') && f.includes('设置 · 输入与交互'),
      )
      host.setup.mockInput.pressEnter()
      await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('界面与运行设置') && f.includes('输入框图片预览'),
      )
      // richMediaDefault starts at true ("开启"), so 1st Enter toggles to false and 2nd Enter toggles back to true
      host.setup.mockInput.pressEnter()
      await waitUntil(() => host.getConfig().prompt?.image_preview === false)
      expect(host.getConfig().prompt?.image_preview).toBe(false)

      host.setup.mockInput.pressEnter()
      await waitUntil(() => host.getConfig().prompt?.image_preview === true)
      expect(host.getConfig().prompt?.image_preview).toBe(true)
    } finally {
      host.cleanup()
    }
  })

  it('1.21 runs Toast action on activate() while keeping queued toasts paused until resume()', async () => {
    let toastCtx: ToastContext | undefined
    function CaptureToast() {
      const t = useToast()
      onMount(() => {
        toastCtx = t
      })
      return null
    }

    const app = await testRender(() => (
      <ToastProvider>
        <CaptureToast />
      </ToastProvider>
    ))
    try {
      await waitUntil(() => toastCtx !== undefined)
      let actionRan = false
      toastCtx!.show({
        message: 'Plugin load failed',
        variant: 'error',
        action: {
          label: 'Inspect',
          run: () => {
            actionRan = true
          },
        },
      })
      toastCtx!.pause()
      toastCtx!.show({ message: 'Copied ID', variant: 'success', duration: 15 })

      expect(toastCtx!.currentToast?.message).toBe('Plugin load failed')
      expect(toastCtx!.pending).toBe(1)

      toastCtx!.activate()
      expect(actionRan).toBe(true)
      expect(toastCtx!.currentToast?.message).toBe('Copied ID')
      expect(toastCtx!.pending).toBe(0)

      await sleep(25)
      expect(toastCtx!.currentToast?.message).toBe('Copied ID')

      toastCtx!.resume()
      await waitUntil(() => toastCtx!.currentToast === null)
      expect(toastCtx!.currentToast).toBeNull()
    } finally {
      app.renderer.destroy()
    }
  })

  it('1.22 hides EmbeddedTerminalRenderable cursor only when covered by Toast and restores on dismiss()', async () => {
    let toastCtx!: ToastContext
    let term!: EmbeddedTerminalRenderable
    const envDir = allocateScratchDir('toast-cursor')
    const resolved = Config.resolve({ animations: false }, { terminalSuspend: false })

    function Capture() {
      const t = useToast()
      onMount(() => {
        toastCtx = t
      })
      return null
    }

    const app = await testRender(
      () => (
        <TestTuiEnvironment rootDir={envDir}>
          <ConfigProvider config={resolved}>
            <ThemeProvider mode="dark" source={{ discover: async () => ({}) }}>
              <ToastProvider>
                <Capture />
                <embeddedTerminal
                  ref={(el: EmbeddedTerminalRenderable) => {
                    term = el
                  }}
                  width="100%"
                  height="100%"
                />
                <Toast />
              </ToastProvider>
            </ThemeProvider>
          </ConfigProvider>
        </TestTuiEnvironment>
      ),
      { width: 60, height: 12 },
    )
    try {
      await app.renderOnce()
      term.focus()
      term.write('\x1b[?25h\x1b[2;1H')
      toastCtx.show({ message: 'Copied to clipboard', variant: 'info', duration: 60_000 })
      await app.renderOnce()
      expect(app.renderer.getCursorState().visible).toBe(true)

      term.write('\x1b[2;52H')
      await app.renderOnce()
      expect(app.renderer.getCursorState().visible).toBe(false)

      toastCtx.dismiss()
      await app.renderOnce()
      expect(app.renderer.getCursorState()).toMatchObject({ x: 52, y: 2, visible: true })
    } finally {
      app.renderer.destroy()
    }
  })
})

// =============================================================================
// 2. In-Process src/dsh-adapter/* v2 Wire & Schema Fidelity (>= 25 tests, 28 total)
// =============================================================================
describe('2. In-Process src/dsh-adapter/* v2 Wire & Schema Fidelity', () => {
  afterEach(() => {
    setDshInProcessFetch(undefined)
  })

  it('2.01 verifies id-codec stateless bijections, collision resistance, and ascending/descending minters', () => {
    for (const raw of [
      'ses_native001',
      'uuid-4f8a-99b1',
      'ses_b64_adversarial_literal',
      '会话-中文-01',
    ]) {
      const wire = toSessionId(raw)
      expect(wire.startsWith('ses_')).toBe(true)
      expect(fromSessionId(wire)).toBe(raw)
    }

    for (const raw of ['per_native', 'approval-77', 'per_b64_collision']) {
      const wire = toPermissionId(raw)
      expect(wire.startsWith('per_')).toBe(true)
      expect(fromPermissionId(wire)).toBe(raw)
    }

    for (const raw of ['frm_native', 'question-88', 'frm_b64_collision']) {
      const wire = toFormId(raw)
      expect(wire.startsWith('frm_')).toBe(true)
      expect(fromFormId(wire)).toBe(raw)
    }

    expect(() => makePrefixBijection('ses_', 'bad_tag_')).toThrow()

    const evt1 = mintEventId()
    const evt2 = mintEventId()
    expect(evt1.startsWith('evt_')).toBe(true)
    expect(evt1 < evt2).toBe(true)
    expect(messageIdFromEventId(evt1)).toBe(`msg_${evt1.slice(4)}`)
    expect(mintMessageId().startsWith('msg_')).toBe(true)
    expect(mintPartId().startsWith('prt_')).toBe(true)
    expect(mintShellId().startsWith('sh_')).toBe(true)
    expect(mintAttemptId().startsWith('con_')).toBe(true)
    expect(mintSessionId().startsWith('ses_')).toBe(true)
  })

  it('2.02 propagates optimistic bindSessionAlias across catalog, session, interaction, fleet, and auth routes', async () => {
    const h = createFullAdapterHarness({ sessionId: 'dsh-underlying-77' })
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const created = await client.session.create({
        id: 'ses_optimistic_home_99' as never,
        title: 'Optimistic Home Session',
      })
      expect(created.id).toBe('ses_optimistic_home_99')
      expect(adapter.idCodec.toSessionId('dsh-underlying-77')).toBe('ses_optimistic_home_99')
      expect(adapter.idCodec.fromSessionId('ses_optimistic_home_99')).toBe('dsh-underlying-77')

      h.setState('pendingApprovals', [
        { id: 'appr-alias-1', toolName: 'edit_file', reason: 'Edit src/app.tsx', resolve: vi.fn() },
      ])
      const perms = await client.permission.list({ sessionID: 'ses_optimistic_home_99' as never })
      expect(perms).toHaveLength(1)
      expect(perms[0]?.sessionID).toBe('ses_optimistic_home_99')

      const goalRpc = client.rpc(GoalSchema.Definition)
      const goal = await goalRpc.get({ sessionID: 'ses_optimistic_home_99' as never })
      expect(goal?.objective).toBe('Maintain green test suite')

      const jobs = await client.experimental.job.list({ sessionID: 'ses_optimistic_home_99' as never })
      expect(jobs.some((j) => j.kind === 'subagent' && j.sessionID === 'ses_optimistic_home_99')).toBe(true)
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.03 enqueues server.connected synchronously in < 10ms with location envelope on event-bus.ts', async () => {
    const loc: DshLocationEnvelope = {
      directory: REPO_ROOT,
      project: { id: 'prj_test', directory: REPO_ROOT, canonical: REPO_ROOT },
    }
    const bus = createDshSseBus(() => loc)
    const t0 = performance.now()
    const res = bus.openStream()
    const reader = res.body!.getReader()
    const first = await reader.read()
    const elapsedMs = performance.now() - t0

    expect(elapsedMs).toBeLessThan(10)
    expect(first.done).toBe(false)
    const frameText = new TextDecoder().decode(first.value)
    expect(frameText.startsWith('data: ')).toBe(true)
    const parsed = JSON.parse(frameText.slice('data: '.length).trim()) as Record<string, unknown>
    expect(parsed.type).toBe('server.connected')
    expect(String(parsed.id).startsWith('evt_')).toBe(true)
    expect(parsed.location).toEqual(loc)

    await reader.cancel()
    expect(bus.subscriberCount()).toBe(0)
  })

  it('2.04 filters SSE frames by ?types=, emits keepalive comments, and tears down cleanly on abort/closeAll', async () => {
    const loc: DshLocationEnvelope = {
      directory: REPO_ROOT,
      project: { id: 'prj_filter', directory: REPO_ROOT, canonical: REPO_ROOT },
    }
    const bus = createDshSseBus(() => loc, { keepaliveIntervalMs: 25 })
    const abortCtrl = new AbortController()
    const req = new Request('http://dsh.local/api/event?types=permission.asked,mcp.status.changed', {
      signal: abortCtrl.signal,
    })
    const res = bus.openStream(req)
    expect(bus.subscriberCount()).toBe(1)

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    // Drain server.connected
    await reader.read()

    bus.emit({ type: 'session.updated', data: { ignored: true } })
    bus.emit({ type: 'mcp.status.changed', data: { matched: true } })

    const second = await reader.read()
    const secondPayload = JSON.parse(decoder.decode(second.value).replace(/^data:\s*/, '').trim())
    expect(secondPayload.type).toBe('mcp.status.changed')
    expect(secondPayload.location).toEqual(loc)

    // Wait for keepalive frame
    const keepaliveChunk = await reader.read()
    expect(decoder.decode(keepaliveChunk.value)).toBe(':keepalive\n\n')

    abortCtrl.abort()
    expect(bus.subscriberCount()).toBe(0)
    bus.closeAll()
  })

  it('2.05 addresses binary blobs by SHA-256 and serves raw Uint8Array Envelope E6 on GET /api/experimental/media/:hash', async () => {
    const store = createDshMediaStore()
    const expectedHash = computeSha256Hex(VALID_1X1_PNG_BYTES)
    const hash = store.registerBuffer(VALID_1X1_PNG_BYTES, 'image/png', '/virtual/chart.png')
    expect(hash).toBe(expectedHash)
    expect(inferMimeFromPath('report.pdf')).toBe('application/pdf')

    const okReq = new Request(`http://dsh.local/api/experimental/media/${hash}`)
    const okRes = await store.handleMediaRoute(new URL(okReq.url), okReq)
    expect(okRes?.status).toBe(200)
    expect(okRes?.headers.get('content-type')).toBe('image/png')
    expect(okRes?.headers.get('content-length')).toBe(String(VALID_1X1_PNG_BYTES.byteLength))
    const rawBytes = new Uint8Array(await okRes!.arrayBuffer())
    expect([...rawBytes]).toEqual([...VALID_1X1_PNG_BYTES])

    const missReq = new Request('http://dsh.local/api/experimental/media/deadbeef')
    const missRes = await store.handleMediaRoute(new URL(missReq.url), missReq)
    expect(missRes?.status).toBe(404)
  })

  it('2.06 registers media files from disk and evicts blobs on image/offload by hostPath or hash', async () => {
    const dir = allocateScratchDir('media-evict')
    const imgFile = path.join(dir, 'slide-render.png')
    writeFileSync(imgFile, VALID_1X1_PNG_BYTES)

    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    try {
      const fileHash = await adapter.media.registerFilePath(imgFile)
      expect(fileHash).toBe(computeSha256Hex(VALID_1X1_PNG_BYTES))
      expect(adapter.media.get(`media:${fileHash!}`)?.mime).toBe('image/png')

      // Trigger transcript image offload -> session-routes evicts hostPath automatically
      h.setState('transcript', [
        {
          kind: 'assistant',
          id: 'asst-offload-1',
          turn: 1,
          step: 1,
          text: 'Offloaded image',
          reasoning: '',
          streaming: false,
          images: [
            {
              id: 'img-off-1',
              name: 'slide-render.png',
              mediaType: 'image/png',
              hostPath: imgFile,
              offloaded: true,
            },
          ],
        },
      ])
      await sleep(50)

      expect(adapter.media.get(fileHash!)).toBeUndefined()
      const afterEvictRes = await adapter.fetch(`http://dsh.local/api/experimental/media/${fileHash!}`)
      expect(afterEvictRes.status).toBe(404)
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.07 validates Model.Info and Provider.Info schemas and hides "off" effort only on DeepSeek providers', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const modelsRes = await client.model.list()
      expect(modelsRes.data.length).toBeGreaterThanOrEqual(2)
      for (const m of modelsRes.data) {
        Schema.decodeUnknownSync(ModelSchema.Info)(m)
      }
      const dsModel = modelsRes.data.find((m) => m.providerID === 'deepseek-official')
      const oaModel = modelsRes.data.find((m) => m.providerID === 'openai')
      expect((dsModel?.variants ?? []).map((v) => v.id)).not.toContain('off')
      expect((oaModel?.variants ?? []).map((v) => v.id)).toContain('off')

      const providersRes = await client.provider.list()
      expect(providersRes.data.length).toBeGreaterThanOrEqual(2)
      for (const p of providersRes.data) {
        Schema.decodeUnknownSync(ProviderSchema.Info)(p)
      }
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.08 validates Agent.Info, Skill.Info, deduplicated template Command.Info, and Vcs.Info against Effect Schemas', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const agents = await client.agent.list()
      for (const a of agents.data) Schema.decodeUnknownSync(AgentSchema.Info)(a)
      expect(agents.data.map((a) => a.name)).toEqual(expect.arrayContaining(['workspace-write', 'plan', 'architect']))

      const skills = await client.skill.list()
      for (const s of skills.data) Schema.decodeUnknownSync(SkillSchema.Info)(s)
      expect(skills.data.map((s) => s.name)).toEqual(expect.arrayContaining(['pdf', 'office']))

      const commands = await client.command.list()
      for (const c of commands.data) Schema.decodeUnknownSync(CommandSchema.Info)(c)
      const commandNames = commands.data.map((c) => c.name)
      expect(new Set(commandNames).size).toBe(commandNames.length)
      expect(commandNames).toEqual(expect.arrayContaining(['goal', 'office', 'pdf']))

      const vcs = await client.vcs.get()
      Schema.decodeUnknownSync(VcsSchema.Info)(vcs.data)
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.09 validates Session.Info and serves order=desc newest-first message pagination for solid/data.ts .toReversed()', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const session = await client.session.create({ title: 'Pagination Order Check' })
      Schema.decodeUnknownSync(SessionSchema.Info)(session)

      const m1 = await client.session.prompt({ sessionID: session.id, text: 'First turn prompt' })
      const m2 = await client.session.prompt({ sessionID: session.id, text: 'Second turn prompt' })
      const m3 = await client.session.prompt({ sessionID: session.id, text: 'Third turn prompt' })

      const asc = await client.message.list({ sessionID: session.id, order: 'asc', limit: 10 })
      const desc = await client.message.list({ sessionID: session.id, order: 'desc', limit: 10 })
      expect(asc.data.map((x) => x.id)).toEqual([m1.id, m2.id, m3.id])
      expect(desc.data.map((x) => x.id)).toEqual([m3.id, m2.id, m1.id])
      expect(desc.data.toReversed().map((x) => x.id)).toEqual(asc.data.map((x) => x.id))
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.10 supports CJK session search and projects child subagent parentID tree + active status map', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const cjkHits = await client.session.list({ search: '财报审计' })
      expect(cjkHits.data).toHaveLength(1)
      expect(cjkHits.data[0]?.title).toBe('中文季度财报审计会话')

      const rootWireId = adapter.idCodec.toSessionId('dsh-root-session-01')
      const children = await client.session.list({ parentID: rootWireId as never })
      expect(children.data).toHaveLength(1)
      expect(children.data[0]?.parentID).toBe(rootWireId)
      expect(children.data[0]?.id).toBe(toSessionId('dsh-child-sub-01'))

      const activeMap = await client.session.active()
      expect(activeMap[toSessionId('dsh-child-sub-01')]?.type).toBe('running')
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.11 streams reasoning -> todowrite -> document_render media:<hash> -> text on a single stable assistant msg_ ID', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })

    let disposeDataRoot = () => {}
    try {
      let connection!: ReturnType<typeof createClientConnection>
      let data!: ReturnType<typeof createData>
      const listeners = new Set<(ev: { name: any; details: any }) => void>()
      const byType = new Map<string, Set<(ev: any) => void>>()

      createRoot((dispose) => {
        disposeDataRoot = dispose
        connection = createClientConnection(client, {
          pageLifecycle: false,
          flushInterval: 1,
          onEvent: (ev) => {
            for (const fn of listeners) fn({ name: ev.type, details: ev })
            for (const fn of byType.get(ev.type) ?? []) fn(ev)
          },
        })
        data = createData({
          api: () => client,
          directory: REPO_ROOT,
          connection,
          event: {
            on(type, fn) {
              let set = byType.get(type)
              if (!set) {
                set = new Set()
                byType.set(type, set)
              }
              set.add(fn as (ev: any) => void)
              return () => set?.delete(fn as (ev: any) => void)
            },
            listen(fn) {
              listeners.add(fn as (ev: { name: any; details: any }) => void)
              return () => listeners.delete(fn as (ev: { name: any; details: any }) => void)
            },
          },
        })
      })

      await waitUntil(() => connection.status() === 'connected')
      const created = data.session.create({ title: 'Zero Remount Stream' })
      await created.request
      const sessionID = created.id

      h.setState('agentStatus', 'running')
      h.setState('activeTurn', 1)
      h.setState('activeStep', 1)
      h.setState('transcript', [
        { kind: 'user', id: 'u1', seq: 1, text: 'Render deck', timestamp: Date.now(), mode: 'followup' },
        {
          kind: 'assistant',
          id: 'a1',
          seq: 2,
          turn: 1,
          step: 1,
          reasoning: 'Planning slide layout...',
          text: '',
          streaming: true,
        },
      ])

      await waitUntil(() =>
        data.session.message
          .list(sessionID)
          .some((m) => m.type === 'assistant' && m.content.some((p) => p.type === 'reasoning')),
      )
      const initialAsstId = data.session.message.list(sessionID).find((m) => m.type === 'assistant')?.id
      expect(initialAsstId?.startsWith('msg_')).toBe(true)

      h.setState('transcript', [
        h.state.transcript[0],
        {
          kind: 'assistant',
          id: 'a1',
          seq: 2,
          turn: 1,
          step: 1,
          reasoning: 'Planning slide layout... complete.',
          text: 'Slide 1 rendered cleanly.',
          streaming: false,
        },
        {
          kind: 'tool',
          id: 't-todo',
          callId: 'call_todo_stream',
          card: {
            callId: 'call_todo_stream',
            toolName: 'todo_write',
            turn: 1,
            step: 1,
            status: 'completed',
            rawArguments: JSON.stringify({
              todos: [{ content: 'Render Slide 1', status: 'completed' }],
            }),
            callView: { kind: 'generic', summary: 'todo_write' } as never,
            fallbackText: 'Updated todos',
          },
        },
        {
          kind: 'tool',
          id: 't-doc',
          callId: 'call_doc_stream',
          card: {
            callId: 'call_doc_stream',
            toolName: 'document_render',
            turn: 1,
            step: 1,
            status: 'completed',
            rawArguments: '{"path":"deck.pptx","slide":1}',
            callView: { kind: 'generic', summary: 'document_render' } as never,
            fallbackText: 'Rendered deck.pptx slide 1',
            images: [
              {
                id: 'img-s1',
                name: 'deck-slide-1.png',
                mediaType: 'image/png',
                pngBytes: VALID_1X1_PNG_BYTES,
              },
            ],
          },
        },
      ])
      h.setState('agentStatus', 'idle')

      await waitUntil(() =>
        data.session.message.list(sessionID).some((m) => m.type === 'idle' && m.outcome === 'succeeded'),
      )

      const msgs = data.session.message.list(sessionID)
      const assistants = msgs.filter((m) => m.type === 'assistant')
      expect(assistants).toHaveLength(1)
      expect(assistants[0]?.id).toBe(initialAsstId)
      for (const m of msgs) {
        Schema.decodeUnknownSync(SessionMessageSchema.Info)(JSON.parse(JSON.stringify(m)))
      }
      expect(sessionTodos(msgs)).toEqual([{ content: 'Render Slide 1', status: 'completed' }])

      const docPart =
        assistants[0]?.type === 'assistant'
          ? assistants[0].content.find((p) => p.type === 'tool' && p.name === 'document_render')
          : undefined
      const fileEntry =
        docPart && docPart.type === 'tool' && docPart.state.status === 'completed'
          ? docPart.state.content.find((c) => c.type === 'file')
          : undefined
      expect(fileEntry?.type === 'file' ? fileEntry.uri : '').toBe(
        `media:${computeSha256Hex(VALID_1X1_PNG_BYTES)}`,
      )
    } finally {
      disposeDataRoot()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.12 returns HTTP 204 immediately on POST /api/session/:id/command (/office + base64 file) without blocking on LLM turn', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    let releaseTurn!: () => void
    h.spies.submitInput.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseTurn = resolve
        }),
    )

    try {
      const session = await client.session.create({ title: 'Non-blocking /office' })
      const t0 = performance.now()
      const res = await adapter.fetch(`http://dsh.local/api/session/${session.id}/command`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'office',
          text: 'inspect workbook',
          files: [
            {
              data: Buffer.from(VALID_1X1_PNG_BYTES).toString('base64'),
              mime: 'image/png',
              name: 'sheet1.png',
              source: { type: 'inline' },
            },
          ],
        }),
      })
      expect(res.status).toBe(204)
      expect(performance.now() - t0).toBeLessThan(300)
      expect(h.spies.admitImageMentions).toHaveBeenCalledTimes(1)
    } finally {
      releaseTurn?.()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.13 pre-unlocks skill via tools/result before Step 1 on prompt_async with body.skills and body.files', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const session = await client.session.create({ title: 'Skill Pre-Unlock' })
      const res = await adapter.fetch(`http://dsh.local/api/session/${session.id}/prompt_async`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'Build executive presentation',
          skills: [{ id: 'office', name: 'office' }],
          files: [
            {
              data: Buffer.from(VALID_1X1_PNG_BYTES).toString('base64'),
              mime: 'image/png',
              name: 'logo.png',
              source: { type: 'inline' },
            },
          ],
        }),
      })
      expect(res.status).toBe(200)
      await new Promise((resolve) => setImmediate(resolve))
      const submittedArg = h.spies.submitInput.mock.calls[0]?.[0] ?? ''
      expect(submittedArg.startsWith('/office ')).toBe(true)
      expect(submittedArg).toContain('logo.png')
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.14 preserves SessionContextUsage.Info token accounting across /compact compaction', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const session = await client.session.create({ title: 'Compaction Token Check' })
      const before = await client.experimental.session.contextUsage({ sessionID: session.id })
      Schema.decodeUnknownSync(SessionContextUsageSchema.Info)(before)
      expect(before.window.measured).toBe(4_800)

      await client.session.compact({ sessionID: session.id })
      const after = await client.experimental.session.contextUsage({ sessionID: session.id })
      Schema.decodeUnknownSync(SessionContextUsageSchema.Info)(after)
      expect(after.compacted).toBe(true)
      expect(after.window.measured).toBe(1_250)
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.15 computes exact fork turn-end seq boundaries (before vs messageID) and supports revert stage/clear/commit', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const session = await client.session.create({ title: 'Fork & Revert Session' })
      h.setState('transcript', [
        { kind: 'user', id: 'u-f1', seq: 10, text: 'Turn 1', timestamp: Date.now(), mode: 'followup' },
        { kind: 'assistant', id: 'a-f1', seq: 11, turn: 1, step: 1, text: 'Reply 1', reasoning: '', streaming: false },
        { kind: 'user', id: 'u-f2', seq: 20, text: 'Turn 2', timestamp: Date.now(), mode: 'followup' },
      ])
      await sleep(50)

      const page = await client.message.list({ sessionID: session.id, order: 'asc' })
      const secondUser = page.data.find((m) => m.type === 'user' && m.text === 'Turn 2')!
      expect(secondUser).toBeDefined()

      const forkedBefore = await client.session.fork({ sessionID: session.id, before: secondUser.id })
      expect(forkedBefore.id.startsWith('ses_')).toBe(true)
      expect(h.spies.forkSession).toHaveBeenCalledWith(expect.any(String), 19)

      // Stage, clear, and commit revert on newly prompted messages
      const pA = await client.session.prompt({ sessionID: session.id, text: 'Ephemeral A' })
      const pB = await client.session.prompt({ sessionID: session.id, text: 'Ephemeral B' })
      await client.session.revert.stage({ sessionID: session.id, messageID: pB.id })
      await client.session.revert.clear({ sessionID: session.id })
      expect((await client.session.get({ sessionID: session.id })).revert).toBeUndefined()

      await client.session.revert.stage({ sessionID: session.id, messageID: pB.id })
      await client.session.revert.commit({ sessionID: session.id })
      const afterCommit = await client.message.list({ sessionID: session.id, order: 'asc' })
      expect(afterCommit.data.some((m) => m.id === pA.id)).toBe(true)
      expect(afterCommit.data.some((m) => m.id === pB.id)).toBe(false)
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.16 projects Permission.Request with unified diff metadata and steers reject feedback while agent is running', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const rootSesId = adapter.idCodec.toSessionId('dsh-root-session-01')
      h.setState('agentStatus', 'running')
      h.setState('transcript', [
        {
          kind: 'tool',
          id: 'tool-edit-diff',
          callId: 'call-edit-diff',
          card: {
            callId: 'call-edit-diff',
            toolName: 'edit_file',
            turn: 1,
            step: 1,
            status: 'running',
            rawArguments: JSON.stringify({
              file_path: 'src/config.ts',
              old_string: 'const port = 3000',
              new_string: 'const port = 8080',
            }),
            parsedArguments: {
              file_path: 'src/config.ts',
              old_string: 'const port = 3000',
              new_string: 'const port = 8080',
            },
            callView: { kind: 'generic', title: 'edit_file' } as never,
            fallbackText: 'edit_file',
          },
        },
      ])
      h.setState('pendingApprovals', [
        {
          id: 'appr-diff-1',
          callId: 'call-edit-diff',
          toolName: 'edit_file',
          reason: 'Update port constant',
          resolve: vi.fn(),
        },
      ])

      const perms = await client.permission.list({ sessionID: rootSesId as never })
      expect(perms).toHaveLength(1)
      const decoded = Schema.decodeUnknownSync(PermissionSchema.Request)(perms[0])
      expect(decoded.action).toBe('edit')
      expect(decoded.resources).toEqual(['src/config.ts'])
      expect(String(decoded.metadata?.diff ?? '')).toContain('-const port = 3000')
      expect(String(decoded.metadata?.diff ?? '')).toContain('+const port = 8080')

      await client.permission.reply({
        sessionID: rootSesId as never,
        requestID: decoded.id,
        decision: 'reject',
        message: 'Keep port 3000 for backwards compatibility',
      })
      expect(h.spies.resolveApproval).toHaveBeenCalledWith('appr-diff-1', 'rejected', {
        decision: 'reject',
        message: 'Keep port 3000 for backwards compatibility',
      })
      expect(h.spies.submitInput).toHaveBeenCalledWith(
        'Keep port 3000 for backwards compatibility',
        'steer',
      )
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.17 persists PermissionSaved.Info (time.created + time.updated) on decision="always" and auto-approves subsequent matching calls', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const rootSesId = adapter.idCodec.toSessionId('dsh-root-session-01')
      h.setState('pendingApprovals', [
        { id: 'appr-save-1', toolName: 'bash', reason: 'npm run check', resolve: vi.fn() },
      ])
      const initial = await client.permission.list({ sessionID: rootSesId as never })
      expect(initial).toHaveLength(1)

      await client.permission.reply({
        sessionID: rootSesId as never,
        requestID: initial[0]!.id,
        decision: 'always',
      })

      const saved = await client.permission.saved.list()
      expect(saved).toHaveLength(1)
      const validSaved = Schema.decodeUnknownSync(PermissionSavedSchema.Info)(saved[0])
      expect(validSaved.action).toBe('shell')

      // Widen pattern via PATCH and verify updated timestamp schema validity
      const patchRes = await adapter.fetch(`http://dsh.local/api/permission/saved/${saved[0]!.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ resource: 'npm run *' }),
      })
      expect(patchRes.status).toBe(200)
      Schema.decodeUnknownSync(PermissionSavedSchema.Info)(((await patchRes.json()) as { data: unknown }).data)

      // Matching tool call auto-resolves; non-matching tool call stays pending
      h.spies.resolveApproval.mockClear()
      h.setState('pendingApprovals', [
        { id: 'appr-auto-ok', toolName: 'bash', reason: 'npm run lint', resolve: vi.fn() },
        { id: 'appr-manual-ask', toolName: 'bash', reason: 'curl https://example.com', resolve: vi.fn() },
      ])

      const remaining = await client.permission.list({ sessionID: rootSesId as never })
      expect(h.spies.resolveApproval).toHaveBeenCalledWith('appr-auto-ok', 'allowed-once', {
        decision: 'always',
      })
      expect(remaining).toHaveLength(1)
      expect(remaining[0]?.resources).toEqual(['curl https://example.com'])
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.18 projects multi-question AskUserQuestion items into valid Form.Info and routes predefined + custom answers', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const rootSesId = adapter.idCodec.toSessionId('dsh-root-session-01')
      h.setState('l1Queue', [
        {
          kind: 'question',
          id: 'q-multi-1',
          item: {
            id: 'q-multi-1',
            items: [
              {
                id: 'region',
                header: 'Region',
                question: 'Choose deployment region',
                options: [{ label: 'us-east' }, { label: 'eu-west' }],
              },
              {
                id: 'addons',
                question: 'Select addons',
                multiSelect: true,
                options: [{ label: 'redis' }, { label: 'otel' }],
              },
            ],
            resolve: vi.fn(),
            rejectCancel: vi.fn(),
          },
        },
      ])

      const forms = await client.session.form.list({ sessionID: rootSesId as never })
      expect(forms).toHaveLength(1)
      const decoded = Schema.decodeUnknownSync(FormSchema.Info)(forms[0])
      expect(decoded.fields).toHaveLength(2)

      await client.session.form.reply({
        sessionID: rootSesId as never,
        formID: decoded.id,
        answer: {
          region: 'eu-west',
          addons: ['otel', 'custom-waf'],
        },
      })
      expect(h.spies.resolveUserQuestion).toHaveBeenCalledWith('q-multi-1', {
        answers: [
          { id: 'region', selected: ['eu-west'] },
          { id: 'addons', selected: ['otel'], custom: 'custom-waf' },
        ],
      })
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.19 projects exit_plan_mode PendingPlanReviewItem as 2-field conditional Form.Info and routes approve/revise/cancel', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const rootSesId = adapter.idCodec.toSessionId('dsh-root-session-01')
      const approveSpy = vi.fn()
      const reviseSpy = vi.fn()
      const cancelSpy = vi.fn()

      const makePlanEntry = (id: string) => ({
        kind: 'plan-review' as const,
        id,
        item: {
          id,
          title: 'Migration Plan',
          planMarkdown: '# Migration Plan\n\n- Step 1: Adapter\n- Step 2: Tests',
          approve: approveSpy,
          keepPlanning: reviseSpy,
          cancel: cancelSpy,
        },
      })

      h.setState('l1Queue', [makePlanEntry('plan-1')])
      const forms1 = await client.session.form.list({ sessionID: rootSesId as never })
      const decoded1 = Schema.decodeUnknownSync(FormSchema.Info)(forms1[0])
      expect(decoded1.metadata?.message).toContain('# Migration Plan')
      const fbField = decoded1.fields[1]!
      expect(fbField.type !== 'external' ? fbField.when : undefined).toEqual([
        { key: 'decision', op: 'neq', value: 'approve' },
      ])

      await client.session.form.reply({
        sessionID: rootSesId as never,
        formID: decoded1.id,
        answer: { decision: 'approve' },
      })
      expect(approveSpy).toHaveBeenCalledTimes(1)

      h.setState('l1Queue', [makePlanEntry('plan-2')])
      const forms2 = await client.session.form.list({ sessionID: rootSesId as never })
      await client.session.form.reply({
        sessionID: rootSesId as never,
        formID: forms2[0]!.id,
        answer: { decision: 'revise', feedback: 'Add rollback step' },
      })
      expect(reviseSpy).toHaveBeenCalledWith('Add rollback step')

      h.setState('l1Queue', [makePlanEntry('plan-3')])
      const forms3 = await client.session.form.list({ sessionID: rootSesId as never })
      const delRes = await adapter.fetch(
        `http://dsh.local/api/session/${rootSesId}/form/${forms3[0]!.id}`,
        { method: 'DELETE' },
      )
      expect(delRes.status).toBe(204)
      expect(cancelSpy).toHaveBeenCalledTimes(1)
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.20 serves opencode.goal Standard Schema RPC, returns null for child subagents, and emits rpc.opencode.goal.changed', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    const sseFrames: Array<Record<string, unknown>> = []
    const streamRes = adapter.sse.openStream()
    const reader = streamRes.body!.getReader()
    const decoder = new TextDecoder()

    try {
      // Drain server.connected
      await reader.read()

      const rootSesId = adapter.idCodec.toSessionId('dsh-root-session-01')
      const childSesId = adapter.idCodec.toSessionId('dsh-child-sub-01')
      const goalRpc = client.rpc(GoalSchema.Definition)

      const rootGoal = await goalRpc.get({ sessionID: rootSesId as never })
      expect(Schema.decodeUnknownSync(GoalSchema.State)(rootGoal)).toMatchObject({
        id: 'goal-main-1',
        status: 'active',
        rounds: 2,
        maxRounds: 10,
      })

      expect(await goalRpc.get({ sessionID: childSesId as never })).toBeNull()

      await adapter.fetch('http://dsh.local/api/rpc/opencode.goal/pause', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ input: { sessionID: rootSesId } }),
      })
      expect(h.spies.pauseResumeGoal).toHaveBeenCalledWith('pause')

      const nextChunk = await reader.read()
      const rawLines = decoder
        .decode(nextChunk.value)
        .split('\n\n')
        .filter((s) => s.startsWith('data: '))
      for (const line of rawLines) {
        sseFrames.push(JSON.parse(line.slice(6)))
      }
      expect(sseFrames.some((f) => f.type === 'rpc.opencode.goal.changed')).toBe(true)
    } finally {
      await reader.cancel()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.21 projects Mcp.Server catalog, needs_auth integrationID, resource catalog, and connect/disconnect mutations', async () => {
    const h = createFullAdapterHarness()
    h.setState('fleet', 'mcpServers', [
      { name: 'filesystem', configured: true, state: 'connected', toolCount: 5 },
      {
        name: 'notion-remote',
        configured: true,
        state: 'authorizing',
        authorizationUrl:
          'https://notion.example/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A18492%2Foauth%2Fcallback',
      },
    ])
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const list = await client.mcp.list()
      expect(list.data).toHaveLength(2)
      for (const srv of list.data) Schema.decodeUnknownSync(McpSchema.Server)(srv)

      const authSrv = list.data.find((s) => s.name === 'notion-remote')
      expect(authSrv?.status.status).toBe('needs_auth')
      expect(authSrv?.integrationID).toBe('mcp:notion-remote')

      const catalog = await client.mcp.resource.catalog()
      expect(catalog.data.resources).toHaveLength(1)
      expect(catalog.data.templates).toHaveLength(1)

      await client.experimental.mcp.disconnect({ server: 'filesystem' })
      const afterDisc = await client.mcp.list()
      expect(afterDisc.data.find((s) => s.name === 'filesystem')?.status.status).toBe('disabled')

      await client.experimental.mcp.connect({ server: 'notion-remote' })
      expect(h.spies.restartMcpServer).toHaveBeenCalledWith('notion-remote')
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.22 executes !shell commands and serves UTF-8 byte-cursor paging with Number.MAX_SAFE_INTEGER size probes', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const rootSesId = adapter.idCodec.toSessionId('dsh-root-session-01')
      await client.session.shell({ sessionID: rootSesId as never, command: 'echo check' })
      expect(h.spies.runShellCommand).toHaveBeenCalledWith('echo check')

      const shells = await client.shell.list()
      expect(shells.data.length).toBeGreaterThanOrEqual(1)
      const sh = shells.data[0]!
      Schema.decodeUnknownSync(ShellSchema.Info)(sh)

      const expectedBytes = Buffer.byteLength('out:echo check:你好世界', 'utf8')
      const headProbe = await client.shell.output({ id: sh.id, cursor: Number.MAX_SAFE_INTEGER })
      Schema.decodeUnknownSync(ShellSchema.Output)(headProbe.data)
      expect(headProbe.data.size).toBe(expectedBytes)
      expect(headProbe.data.output).toBe('')

      const slice1 = await client.shell.output({ id: sh.id, cursor: 0, limit: 15 })
      expect(slice1.data.output).toBe('out:echo check:')
      const slice2 = await client.shell.output({ id: sh.id, cursor: 15, limit: 64 })
      expect(slice2.data.output).toBe('你好世界')
      expect(slice2.data.cursor).toBe(expectedBytes)
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.23 projects subagent, [PTC] codemode, and background shell JobInfo entries and routes cancellation', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const jobs = await client.experimental.job.list()
      expect(jobs).toHaveLength(3)

      const subJob = jobs.find((j) => j.kind === 'subagent')
      expect(subJob?.kind === 'subagent' ? subJob.childSessionID : '').toBe(
        toSessionId('dsh-child-sub-01'),
      )
      expect(subJob?.kind === 'subagent' ? subJob.description : '').toBe('Audit adapter routes')

      const ptcJob = jobs.find((j) => j.kind === 'codemode')
      expect(ptcJob?.title).toBe('[PTC] batch-index')

      const bgJob = jobs.find((j) => j.kind === 'shell')
      expect(bgJob?.id).toBe('bg-job-1')

      await client.experimental.job.cancel({ id: 'wf-ptc-01' })
      expect(h.spies.cancelWorkflowRun).toHaveBeenCalledWith('wf-ptc-01')

      await client.experimental.job.cancel({ id: 'job_sub_dsh-child-sub-01' })
      expect(h.spies.interruptSubagent).toHaveBeenCalledWith('dsh-child-sub-01')

      await client.experimental.job.cancel({ id: 'bg-job-1' })
      expect(h.spies.killBackgroundJob).toHaveBeenCalledWith('bg-job-1')
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.24 projects honest LSP availability across /lsp and /api/lsp', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    try {
      const offRes = await adapter.fetch('http://dsh.local/lsp')
      expect(await offRes.json()).toEqual([])

      h.setState('lspAvailable', true)
      h.setState('lspLabel', 'typescript-language-server')
      const onRes = await adapter.fetch('http://dsh.local/api/lsp')
      const body = (await onRes.json()) as { data: Array<{ name: string; status: string }> }
      expect(body.data).toHaveLength(1)
      expect(body.data[0]).toMatchObject({
        name: 'typescript-language-server',
        status: 'connected',
      })
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.25 handles DeepSeek API key auth and redacts raw secret values across /api/credential and /api/connection', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const integrations = await client.integration.list()
      for (const item of integrations.data) {
        Schema.decodeUnknownSync(IntegrationSchema.Info)(item)
      }

      const syntheticToken = ['secret', 'api', 'credential', 'probe', '774411'].join('_')
      await client.integration.connect.key({
        integrationID: 'deepseek-official',
        key: syntheticToken,
      })
      expect(h.spies.saveApiKey).toHaveBeenCalledWith('DEEPSEEK_API_KEY', syntheticToken)

      const credRaw = await (await adapter.fetch('http://dsh.local/api/credential')).text()
      const connRaw = await (await adapter.fetch('http://dsh.local/api/connection')).text()
      expect(credRaw).not.toContain(syntheticToken)
      expect(connRaw).not.toContain(syntheticToken)
      expect(credRaw).toContain('[REDACTED]')

      await client.credential.remove({ credentialID: 'cred_key_DEEPSEEK_API_KEY' })
      expect(h.spies.deleteApiKey).toHaveBeenCalledWith('DEEPSEEK_API_KEY')
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.26 completes Remote SSH OAuth handshake (mode: "auto", paste: true, ssh -L instructions) via callback paste', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const start = await client.integration.oauth.connect({
        integrationID: 'deepseek-account',
        methodID: 'deepseek-oauth',
      })
      const attempt = Schema.decodeUnknownSync(IntegrationSchema.Attempt)(start.data)
      expect(attempt.mode).toBe('auto')
      expect(attempt.paste).toBe(true)
      expect(attempt.instructions).toContain('ssh -L 18492:127.0.0.1:18492')

      const validCallback =
        'http://127.0.0.1:18492/oauth/callback?code=pkce_code_abc&state=st_parity_1'
      const completeRes = await adapter.fetch(
        `http://dsh.local/api/integration/deepseek-account/connect/oauth/${attempt.attemptID}/complete`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: validCallback }),
        },
      )
      expect(completeRes.status).toBe(204)
      expect(h.spies.submitSshOAuthCallback).toHaveBeenCalledWith(validCallback)

      const status = await client.integration.oauth.status({
        integrationID: 'deepseek-account',
        attemptID: attempt.attemptID,
      })
      expect(status.data.status).toBe('complete')
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.27 blocks all 9 SSRF, scheme, port-mismatch, traversal, and duplicate-param OAuth callback paste vectors', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const start = await client.integration.oauth.connect({
        integrationID: 'deepseek-account',
        methodID: 'deepseek-oauth',
      })
      const attempt = Schema.decodeUnknownSync(IntegrationSchema.Attempt)(start.data)

      const attackVectors = [
        'https://127.0.0.1:18492/oauth/callback?code=a&state=st_parity_1',
        'http://169.254.169.254:18492/oauth/callback?code=a&state=st_parity_1',
        'http://attacker.invalid:18492/oauth/callback?code=a&state=st_parity_1',
        'http://user:pass@127.0.0.1:18492/oauth/callback?code=a&state=st_parity_1',
        'http://127.0.0.1:18492/../admin?code=a&state=st_parity_1',
        'http://127.0.0.1:9999/oauth/callback?code=a&state=st_parity_1',
        'http://127.0.0.1:0/oauth/callback?code=a&state=st_parity_1',
        'http://127.0.0.1:18492/oauth/callback?code=a&code=b&state=st_parity_1',
        'http://127.0.0.1:18492/oauth/callback?code=&state=',
      ]

      for (const badUrl of attackVectors) {
        const res = await adapter.fetch(
          `http://dsh.local/api/integration/deepseek-account/connect/oauth/${attempt.attemptID}/complete`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code: badUrl }),
          },
        )
        expect(res.status).toBe(400)
      }
      expect(h.spies.submitSshOAuthCallback).not.toHaveBeenCalled()
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('2.28 exposes mcp:<server> OAuth integration with metadata.source="mcp" and routes authorizeMcpServer', async () => {
    const h = createFullAdapterHarness()
    h.setState('fleet', 'mcpServers', [
      { name: 'filesystem', configured: true, state: 'connected', toolCount: 5 },
      {
        name: 'notion-remote',
        configured: true,
        state: 'authorizing',
        authorizationUrl:
          'https://notion.example/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A18492%2Foauth%2Fcallback',
      },
    ])
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const client = OpenCode.make({ baseUrl: 'http://dsh.local', fetch: adapter.fetch })
    try {
      const list = await client.integration.list()
      const mcpInt = list.data.find((i) => i.id === 'mcp:notion-remote')
      expect(mcpInt).toBeDefined()
      expect(mcpInt?.metadata?.source).toBe('mcp')

      const oauthRes = await client.integration.oauth.connect({
        integrationID: 'mcp:notion-remote',
        methodID: 'mcp-oauth',
      })
      const attempt = Schema.decodeUnknownSync(IntegrationSchema.Attempt)(oauthRes.data)
      expect(attempt.url).toContain('notion.example/oauth/authorize')
      expect(h.spies.authorizeMcpServer).toHaveBeenCalledWith('notion-remote', 'start')
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })
})

// =============================================================================
// 3. DshFeaturesPlugin & Full <DshOpenCodeApp> Runtime Lifecycle (>= 20 tests, 22 total)
// =============================================================================
describe('3. DshFeaturesPlugin & Full <DshOpenCodeApp> Runtime Lifecycle', () => {
  const unhandledRejections: unknown[] = []
  const onUnhandled = (reason: unknown) => {
    unhandledRejections.push(reason)
  }

  beforeEach(() => {
    unhandledRejections.length = 0
    process.on('unhandledRejection', onUnhandled)
  })

  afterEach(() => {
    process.off('unhandledRejection', onUnhandled)
    setDshInProcessFetch(undefined)
    expect(unhandledRejections).toEqual([])
  })

  describe('Mounted <DshOpenCodeApp> End-to-End Plugin Integration', () => {
    let h!: ReturnType<typeof createFullAdapterHarness>
    let mounted: MountedUpstreamOpenCodeTui | undefined
    let setup!: Awaited<ReturnType<typeof testRender>>

    beforeAll(async () => {
      h = createFullAdapterHarness({ activeTurn: 0, presetLocked: false })
      setup = await testRender(
        () => (
          <DshOpenCodeApp
            bridge={h.bridge}
            ctx={h.ctx}
            onReady={(m) => {
              mounted = m
            }}
          />
        ),
        { width: 140, height: 40, kittyKeyboard: true },
      )
      setup.renderer.start()
      await waitForRenderedFrame(setup, (f) => Boolean(mounted) && f.includes('ctrl+p 命令面板'), 12_000)
    }, 20_000)

    beforeEach(async () => {
      if (mounted) setDshInProcessFetch(mounted.adapter.fetch)
      setup.mockInput.pressEscape()
      await sleep(25)
      await setup.renderOnce()
      if ((setup.renderer.currentFocusedEditor?.plainText ?? '').length > 0) {
        setup.mockInput.pressKey('a', { ctrl: true })
        setup.mockInput.pressKey('k', { ctrl: true })
        await sleep(25)
        await setup.renderOnce()
      }
    })

    afterAll(async () => {
      if (mounted) await mounted.dispose()
      else if (setup && !setup.renderer.isDestroyed) setup.renderer.destroy()
      if (h) await h.bridge.dispose()
      setDshInProcessFetch(undefined)
    })

    it('3.01 mounts full <DshOpenCodeApp> and surfaces DshFeaturesPlugin in Ctrl+P palette and DshSidebarSection', async () => {
      expect(DshFeaturesPlugin.id).toBe(DSH_PLUGIN_ID)

      setup.mockInput.pressKey('p', { ctrl: true })
      await waitForRenderedFrame(
        setup,
        (f) => f.includes('输入命令或功能名称搜索') && f.includes('扩展与协作'),
      )
      await waitUntil(() => setup.renderer.currentFocusedEditor instanceof InputRenderable)
      await setup.mockInput.typeText('dsh.')
      const paletteFrame = await waitForRenderedFrame(
        setup,
        (f) => f.includes('权限审批模式') && f.includes('图片与文档画廊'),
      )
      expect(paletteFrame).toContain('权限审批模式')
      expect(paletteFrame).toContain('切换代理角色预设')
      expect(paletteFrame).toContain('多代理协作看板')
      expect(paletteFrame).toContain('定时与延时任务')
      expect(paletteFrame).toContain('插件与扩展市场')
      expect(paletteFrame).toContain('导入 DeepSeek 对话归档')
      expect(paletteFrame).toContain('评价最近回复')
      expect(paletteFrame).toContain('图片与文档画廊')

      setup.mockInput.pressEscape()
      await waitForRenderedFrame(
        setup,
        (f) => !f.includes('输入命令或功能名称搜索') && !f.includes('权限审批模式'),
      )

      // Also mount DshSidebarSection against live adapter fetch and verify Goal, Subagents, Team, Schedules
      const sideHost = await mountDialogHost(undefined, {
        width: 120,
        extra: () => <DshSidebarSection customFetch={mounted!.adapter.fetch} />,
      })
      try {
        const sideFrame = await waitForRenderedFrame(
          sideHost.setup,
          (f) => f.includes('协作与任务') && f.includes('目标: Maintain green test suite'),
        )
        expect(sideFrame).toContain('协作与任务')
        expect(sideFrame).toContain('目标: Maintain green test suite')
        expect(sideFrame).toContain('#101 Implement core routes')
        expect(sideFrame).toContain('范围冲突')
        expect(sideFrame).toContain('0 2 * * * Run lint check')
        expect(sideFrame).toContain('Audit adapter routes (explore)')
      } finally {
        sideHost.cleanup()
      }
    })

    it('3.02 drives /permission inside mounted <DshOpenCodeApp> and maps "default" -> "workspace-write"', async () => {
      h.setState('permissionPreset', 'read-only')
      await setup.mockInput.typeText('/permission')
      await waitForRenderedFrame(setup, (f) => f.includes('/permission'))
      setup.mockInput.pressEnter()

      const dlgFrame = await waitForRenderedFrame(
        setup,
        (f) => f.includes('权限审批模式（已加载 5 个工具）') && f.includes('工作区写入'),
      )
      expect(dlgFrame).toContain('已加载 5 个工具')

      await setup.mockInput.typeText('default')
      await waitForRenderedFrame(setup, (f) => f.includes('工作区写入') && !f.includes('只读'))
      setup.mockInput.pressEnter()

      await waitUntil(() => h.state.permissionPreset === 'workspace-write')
      expect(h.state.permissionPreset).toBe('workspace-write')
    })

    it('3.05 selects an unlocked agent preset on Turn 0 via /preset inside mounted <DshOpenCodeApp>', async () => {
      await setup.mockInput.typeText('/preset')
      await waitForRenderedFrame(setup, (f) => f.includes('/preset'))
      setup.mockInput.pressEnter()

      await waitForRenderedFrame(setup, (f) => f.includes('代理预设') && f.includes('architect'))
      await setup.mockInput.typeText('architect')
      await waitForRenderedFrame(setup, (f) => f.includes('architect') && !f.includes('reviewer'))
      setup.mockInput.pressEnter()

      await waitUntil(() => h.state.activePreset === 'architect')
      expect(h.spies.setAgentPreset).toHaveBeenCalledWith('architect')
    })
  })

  it('3.03 maps accept-edits -> auto, plan-only -> read-only, and bypass -> danger-full-access via DshPermissionDialog', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    try {
      for (const [filterQuery, expectedTitle, excludedTitle, expectedCordisPreset] of [
        ['read-only', '只读', '完全访问', 'read-only'],
        ['workspace-write', '工作区写入', '只读', 'workspace-write'],
        ['bypass', '完全访问', '只读', 'danger-full-access'],
      ] as const) {
        const host = await mountDialogHost(() => <DshPermissionDialog customFetch={adapter.fetch} />)
        try {
          await waitForRenderedFrame(
            host.setup,
            (f) => f.includes('权限审批模式') && f.includes(expectedTitle),
          )
          await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof InputRenderable)
          await host.setup.mockInput.typeText(filterQuery)
          await waitForRenderedFrame(
            host.setup,
            (f) => f.includes(expectedTitle) && !f.includes(excludedTitle),
          )
          host.setup.mockInput.pressEnter()
          await waitUntil(() => h.state.permissionPreset === expectedCordisPreset)
          expect(h.state.permissionPreset).toBe(expectedCordisPreset)
        } finally {
          host.cleanup()
        }
      }
    } finally {
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.04 renders clean empty state in /preset when no agent presets are registered', async () => {
    const h = createFullAdapterHarness({ availablePresets: [] })
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const host = await mountDialogHost(() => <DshPresetDialog customFetch={adapter.fetch} />)
    try {
      const frame = await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('代理预设') && f.includes('暂无已配置的代理预设'),
      )
      expect(frame).toContain('暂无已配置的代理预设')
      host.setup.mockInput.pressEnter()
      expect(h.spies.setAgentPreset).not.toHaveBeenCalled()
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.06 enforces [Locked after Turn 1] in /preset and blocks mutation on Enter', async () => {
    const h = createFullAdapterHarness({ activeTurn: 1, presetLocked: true })
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const host = await mountDialogHost(() => <DshPresetDialog customFetch={adapter.fetch} />)
    try {
      const frame = await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('代理预设') && f.includes('[首轮对话后已锁定]'),
      )
      expect(frame).toContain('[首轮对话后已锁定]')

      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof InputRenderable)
      await host.setup.mockInput.typeText('architect')
      await sleep(30)
      host.setup.mockInput.pressEnter()
      await sleep(50)
      expect(h.spies.setAgentPreset).not.toHaveBeenCalled()
      expect(h.state.activePreset).toBe('default')
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.07 renders multi-agent /team board tasks with #<id>, [ready] badges, owners, and writeScopes', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const host = await mountDialogHost(() => <DshTeamDialog customFetch={adapter.fetch} />, { width: 136 })
    try {
      const frame = await waitForRenderedFrame(
        host.setup,
        (f) =>
          f.includes('多代理协作看板')
          && f.includes('#101')
          && f.includes('Implement core routes')
          && f.includes('[可就绪]'),
      )
      expect(frame).toContain('#101')
      expect(frame).toContain('#102')
      expect(frame).toContain('进行中 [可就绪]')
      expect(frame).toContain('负责人: worker-')
      expect(frame).toContain('src/dsh-adapter/**')
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.08 detects overlapping writeScopes in /team and surfaces Write-scope overlap warnings', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const host = await mountDialogHost(() => <DshTeamDialog customFetch={adapter.fetch} />)
    try {
      const frame = await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('多代理协作看板') && f.includes('写入范围冲突告警'),
      )
      expect(frame).toContain('写入范围冲突告警')

      const stateSnap = normalizeDshState(await (await adapter.fetch('http://dsh.local/api/dsh/state')).json())
      expect(stateSnap.writeScopeWarnings.length).toBeGreaterThan(0)
      expect(stateSnap.writeScopeWarnings.join(' ')).toContain('#101')
      expect(stateSnap.writeScopeWarnings.join(' ')).toContain('#102')
      expect(stateSnap.writeScopeWarnings.join(' ')).toContain('冲突')
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.09 creates delayed schedule ("10m | Check deployment" -> after_seconds: 600) interactively via /schedule', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const host = await mountDialogHost(() => <DshScheduleDialog customFetch={adapter.fetch} />)
    try {
      await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('定时与延时任务') && f.includes('0 2 * * * — Run lint check'),
      )
      host.setup.mockInput.pressKey('a', { ctrl: true })

      await waitForRenderedFrame(host.setup, (f) => f.includes('新建定时任务'))
      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
      await host.setup.mockInput.typeText('10m | Check deployment')
      host.setup.mockInput.pressEnter()

      await waitUntil(() => h.remoteCreateSchedule.mock.calls.length === 1)
      expect(h.remoteCreateSchedule).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: 'Check deployment',
          timing: { kind: 'after', after_seconds: 600 },
        }),
      )
      await waitForRenderedFrame(host.setup, (f) => f.includes('Check deployment'))
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.10 creates cron schedule, toggles pause/resume, and deletes schedule via DialogConfirm in /schedule', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const host = await mountDialogHost(() => <DshScheduleDialog customFetch={adapter.fetch} />)
    try {
      await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('定时与延时任务') && f.includes('0 2 * * * — Run lint check'),
      )

      // Toggle existing schedule ('sched-seed-1') via Enter
      host.setup.mockInput.pressEnter()
      await waitUntil(() => h.spies.manageScheduleTask.mock.calls.length === 1)
      expect(h.spies.manageScheduleTask).toHaveBeenLastCalledWith('pause', 'sched-seed-1')

      // Delete schedule via Ctrl+D -> DialogConfirm Enter
      await waitForRenderedFrame(host.setup, (f) => f.includes('已暂停'))
      host.setup.mockInput.pressKey('d', { ctrl: true })
      await waitForRenderedFrame(host.setup, (f) => f.includes('删除定时任务'))
      host.setup.mockInput.pressEnter()

      await waitUntil(() =>
        h.spies.manageScheduleTask.mock.calls.some((c) => c[0] === 'delete' && c[1] === 'sched-seed-1'),
      )
      expect(h.state.fleet?.schedules).toHaveLength(0)
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.11 queries searchPluginMarket strictly once on /market mount with zero reactive infinite loops', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const host = await mountDialogHost(() => <DshMarketDialog customFetch={adapter.fetch} />)
    try {
      await waitForRenderedFrame(host.setup, (f) => f.includes('@deepseek-ai/plugin-alpha'))
      for (let tick = 0; tick < 8; tick++) {
        await sleep(25)
        await host.setup.renderOnce()
      }
      expect(h.spies.searchPluginMarket).toHaveBeenCalledTimes(1)
      expect(h.spies.searchPluginMarket).toHaveBeenCalledWith('')
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.12 installs market plugins via /market preserving custom registry when defined and omitting registry when absent', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const host = await mountDialogHost(() => <DshMarketDialog customFetch={adapter.fetch} />)
    try {
      await waitForRenderedFrame(
        host.setup,
        (f) =>
          f.includes('插件与扩展市场')
          && f.includes('@deepseek-ai/plugin-alpha')
          && f.includes('@community/plugin-beta'),
      )
      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof InputRenderable)

      // Filter and select first plugin (has registry)
      await host.setup.mockInput.typeText('plugin-alpha')
      await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('@deepseek-ai/plugin-alpha') && !f.includes('@community/plugin-beta'),
      )
      host.setup.mockInput.pressEnter()
      await waitUntil(() => h.spies.installMarketPlugin.mock.calls.length === 1)
      const firstTarget = h.spies.installMarketPlugin.mock.calls[0]?.[0] as PluginMarketRow
      expect(firstTarget.name).toBe('@deepseek-ai/plugin-alpha')
      expect(firstTarget.registry).toBe('https://registry.npmjs.org')

      // Wait for first install completion, clear filter, then filter and install second plugin (no registry)
      await waitForRenderedFrame(host.setup, (f) => f.includes('已安装'))
      host.setup.mockInput.pressKey('c', { ctrl: true })
      await waitUntil(() => host.setup.renderer.currentFocusedEditor?.plainText === '')
      await host.setup.mockInput.typeText('plugin-beta')
      await waitForRenderedFrame(
        host.setup,
        (f) =>
          f.includes('@community/plugin-beta (0.4.1)')
          && !f.includes('@deepseek-ai/plugin-alpha (1.2.0)'),
      )
      host.setup.mockInput.pressEnter()
      await waitUntil(() => h.spies.installMarketPlugin.mock.calls.length === 2)
      const secondTarget = h.spies.installMarketPlugin.mock.calls[1]?.[0] as PluginMarketRow
      expect(secondTarget.name).toBe('@community/plugin-beta')
      expect(secondTarget.registry).toBeUndefined()
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.13 edits market index URLs via Ctrl+U in /market and surfaces per-index error diagnostics', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const host = await mountDialogHost(() => <DshMarketDialog customFetch={adapter.fetch} />)
    try {
      await waitForRenderedFrame(host.setup, (f) => f.includes('@deepseek-ai/plugin-alpha'))
      host.setup.mockInput.pressKey('u', { ctrl: true })

      await waitForRenderedFrame(host.setup, (f) => f.includes('配置插件市场索引地址'))
      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
      const editor = host.setup.renderer.currentFocusedEditor as TextareaRenderable
      editor.clear()
      await host.setup.mockInput.typeText('https://ok.local/index.json, https://broken.local/index.json')
      host.setup.mockInput.pressEnter()

      await waitUntil(() => h.spies.setPluginMarketIndexes.mock.calls.length === 1)
      expect(h.spies.setPluginMarketIndexes).toHaveBeenCalledWith([
        'https://ok.local/index.json',
        'https://broken.local/index.json',
      ])
      const errFrame = await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('https://broke') && f.includes('Bad Gateway'),
      )
      expect(errFrame).toContain('Bad Gateway')
      const stateSnap = normalizeDshState(await (await adapter.fetch('http://dsh.local/api/dsh/state')).json())
      expect(stateSnap.marketError).toContain('https://broken.local/index.json: HTTP 503 Bad Gateway')
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.14 retains open /import prompt with inline error on .json or corrupt .zip and closes on valid .zip', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const host = await mountDialogHost(() => <DshImportDialog customFetch={adapter.fetch} />)
    try {
      await waitForRenderedFrame(host.setup, (f) => f.includes('导入 DeepSeek 历史对话归档'))
      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
      const editor = host.setup.renderer.currentFocusedEditor as TextareaRenderable

      await host.setup.mockInput.typeText('/exports/conversations.json')
      host.setup.mockInput.pressEnter()
      const jsonErrFrame = await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('Invalid archive format') || f.includes('导入失败'),
      )
      expect(jsonErrFrame).toContain('导入 DeepSeek 历史对话归档')
      expect(host.getDialog().stack.length).toBe(1)

      editor.clear()
      await host.setup.mockInput.typeText('/exports/corrupt-archive.zip')
      host.setup.mockInput.pressEnter()
      await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('Invalid archive format') || f.includes('导入失败'),
      )
      expect(host.getDialog().stack.length).toBe(1)

      editor.clear()
      await host.setup.mockInput.typeText('/exports/valid-deepseek-export.zip')
      host.setup.mockInput.pressEnter()
      await waitUntil(() => host.getDialog().stack.length === 0)
      expect(h.spies.importDeepseekChatArchive).toHaveBeenLastCalledWith('/exports/valid-deepseek-export.zip')
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.15 submits helpful and unhelpful ratings with optional notes through /rate dialog flow', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    const host = await mountDialogHost(() => <DshFeedbackDialog customFetch={adapter.fetch} />)
    try {
      await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('评价最近一条回复') && f.includes('有帮助'),
      )
      // Move down to '需改进' and select
      host.setup.mockInput.pressArrow('down')
      host.setup.mockInput.pressEnter()

      await waitForRenderedFrame(host.setup, (f) => f.includes('评价最近回复：需改进'))
      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
      await host.setup.mockInput.typeText('Missed null check in parser')
      host.setup.mockInput.pressEnter()

      await waitUntil(() => h.spies.submitMessageFeedback.mock.calls.length === 1)
      expect(h.spies.submitMessageFeedback).toHaveBeenCalledWith('down', 'Missed null check in parser')
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.16 enforces exact 8192-byte vs 8193-byte UTF-8 CJK boundary in DshFeedbackNotePrompt', async () => {
    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })

    // 2731 * '好' = 8193 UTF-8 bytes (only 2731 UTF-16 code units) -> must reject with 0 network calls
    const overLimitNote = '好'.repeat(2731)
    expect(Buffer.byteLength(overLimitNote, 'utf8')).toBe(8193)

    // 2730 * '好' + 'ab' = 8192 UTF-8 bytes -> must succeed
    const exactLimitNote = `${'好'.repeat(2730)}ab`
    expect(Buffer.byteLength(exactLimitNote, 'utf8')).toBe(8192)

    const host = await mountDialogHost(() => (
      <DshFeedbackNotePrompt rating="helpful" customFetch={adapter.fetch} onBack={() => {}} />
    ))
    try {
      await waitForRenderedFrame(host.setup, (f) => f.includes('评价最近回复：有帮助'))
      await waitUntil(() => host.setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
      const editor = host.setup.renderer.currentFocusedEditor as TextareaRenderable

      editor.setText(overLimitNote)
      host.setup.mockInput.pressEnter()
      const errFrame = await waitForRenderedFrame(
        host.setup,
        (f) => f.includes('反馈备注超出 8192 字节上限') && f.includes('8193 字节'),
      )
      expect(errFrame).toContain('8193 字节')
      expect(h.spies.submitMessageFeedback).not.toHaveBeenCalled()
      expect(host.getDialog().stack.length).toBe(1)

      editor.setText(exactLimitNote)
      host.setup.mockInput.pressEnter()
      await waitUntil(() => h.spies.submitMessageFeedback.mock.calls.length === 1)
      expect(h.spies.submitMessageFeedback).toHaveBeenCalledWith('up', exactLimitNote)
      await waitUntil(() => host.getDialog().stack.length === 0)
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.17 formats Office labels (工作表 "Summary" A1:C5, 幻灯片 1, 第 2 页) and opens selected image in upstream MediaHost', async () => {
    expect(formatRenderedImageLabel({ sheet: 'Summary', range: 'A1:C5' }, 0)).toBe(
      '工作表 "Summary" A1:C5',
    )
    expect(formatRenderedImageLabel({ slide: 1 }, 1)).toBe('幻灯片 1')
    expect(formatRenderedImageLabel({ page: 2, title: 'Q4 Report' }, 2)).toBe('第 2 页 — Q4 Report')

    const h = createFullAdapterHarness()
    const adapter = createDshOpenCodeAdapter({ bridge: h.bridge, ctx: h.ctx })
    let mediaApi: ReturnType<typeof useMedia> | undefined
    const host = await mountDialogHost(() => <DshImagesDialog customFetch={adapter.fetch} />, {
      withMedia: true,
      onMediaReady: (m) => {
        mediaApi = m
      },
    })
    try {
      const frame = await waitForRenderedFrame(
        host.setup,
        (f) =>
          f.includes('图片与文档画廊')
          && f.includes('工作表 "Summary" A1:C5')
          && f.includes('幻灯片 1'),
      )
      expect(frame).toContain('工作表 "Summary" A1:C5')
      expect(frame).toContain('幻灯片 1')

      host.setup.mockInput.pressEnter()
      await waitUntil(() => mediaApi?.viewer() !== undefined)
      expect(mediaApi?.viewer()?.items).toHaveLength(2)
      expect(mediaApi?.viewer()?.items[0]?.name).toBe('工作表 "Summary" A1:C5')
      expect(mediaApi?.viewer()?.items[0]?.uri).toMatch(/^media:[0-9a-f]{64}$/u)
    } finally {
      host.cleanup()
      await adapter.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.18 applies live .volatile() theme, mode, locale, and showReasoning updates without destroying CliRenderer', async () => {
    const h = createFullAdapterHarness()
    const VOLATILE_SYM = Symbol.for('cosmokit.volatile.write')
    let themeVal: ThemeName = 'opencode'
    let modeVal: ThemeModeName = 'dark'
    let localeVal: UiLocale = 'en-US'
    let reasoningVal = true

    const makeVolatile = <T,>(getter: () => T) => {
      const ref = { get: getter, [VOLATILE_SYM]: true }
      return ref
    }

    const volatileConfig = {
      themeName: makeVolatile(() => themeVal),
      theme: makeVolatile(() => modeVal),
      locale: makeVolatile(() => localeVal),
      showReasoning: makeVolatile(() => reasoningVal),
    } as unknown as DshTuiPluginConfig

    expect(isVolatile((volatileConfig as Record<string, unknown>).themeName)).toBe(true)

    const testSetup = await createStartedTestRenderer({ width: 100, height: 30 })
    const mounted = await mountUpstreamOpenCodeTui({
      renderer: testSetup.renderer,
      bridge: h.bridge,
      ctx: h.ctx,
      config: volatileConfig,
    })
    const unbind = bindLiveVolatileTuiSettings(h.ctx, volatileConfig, () => h.bridge)

    try {
      await waitForRenderedFrame(testSetup, (f) => f.includes('命令面板'))

      themeVal = 'tokyonight'
      modeVal = 'light'
      localeVal = 'zh-CN'
      reasoningVal = false
      ;(h.ctx as unknown as { emit: (ev: string, arg?: unknown) => void }).emit('loader/volatile-update')

      await sleep(60)
      await testSetup.renderOnce()
      expect(h.spies.setTheme).toHaveBeenCalledWith('tokyonight', 'light')
      expect(h.spies.setLocale).toHaveBeenCalledWith('zh-CN')
      expect(h.spies.toggleReasoning).toHaveBeenCalledTimes(1)
      expect(testSetup.renderer.isDestroyed).toBe(false)

      themeVal = 'catppuccin'
      ;(h.ctx as unknown as { emit: (ev: string, arg?: unknown) => void }).emit('settings/document-updated', PLUGIN_NAME)
      expect(h.spies.setTheme).toHaveBeenCalledWith('catppuccin', 'light')
      expect(testSetup.renderer.isDestroyed).toBe(false)
    } finally {
      unbind()
      await mounted.dispose()
      await h.bridge.dispose()
    }
  })

  it('3.19 awaits loader.await() before creating Agent during keyless cold bootstrapTuiRuntime', async () => {
    const h = createFullAdapterHarness()
    const sequence: string[] = []

    const customCtx = {
      ...h.ctx,
      get: (key: string) => {
        if (key === 'loader') {
          return {
            await: async () => {
              await sleep(20)
              sequence.push('loader-ready')
            },
          }
        }
        return h.ctx.get(key)
      },
    } as unknown as Context

    const boot = await bootstrapTuiRuntime({
      ctx: customCtx,
      startup: { cwd: REPO_ROOT, locale: 'en-US' },
      createBridge: async () => {
        sequence.push('bridge-created')
        return h.bridge
      },
    })

    expect(sequence).toEqual(['loader-ready', 'bridge-created'])
    expect(boot?.bridge.state.activeDialog).toBe('none')
    await h.bridge.dispose()
  })

  it('3.20 writes single-line localized non-TTY diagnostic and exits with code 1 without mounting renderer', () => {
    const exitCodes: number[] = []
    const stderrChunks: string[] = []
    const writeSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: any) => {
      stderrChunks.push(String(chunk))
      return true
    })

    try {
      const nonTtyCtx = new Context()
      provideCmdline(nonTtyCtx, {
        args: ['--locale', 'en-US'],
        exit: (code) => exitCodes.push(code),
        ready: {
          onReady: (fn) => {
            fn()
            return () => {}
          },
        },
      })

      applyTuiPlugin(nonTtyCtx, { locale: 'en-US' })
      expect(exitCodes).toEqual([1])
      expect(stderrChunks.join('')).toContain(
        'dsh tui requires an interactive TTY terminal on stdin and stdout.',
      )
      expect(stderrChunks.join('').trim().split('\n')).toHaveLength(1)
    } finally {
      writeSpy.mockRestore()
    }
  })

  it('3.21 parses all CLI startup flags (--theme, --theme-name, --locale, --port, --model, --effort, --permission-mode, --resume, prompt)', () => {
    const cliCtx = new Context()
    provideCmdline(cliCtx, {
      args: [
        '--resume',
        'sess-42',
        '--theme-name',
        'dracula',
        '--theme',
        'light',
        '--locale',
        'en-US',
        '--port',
        '18492',
        '--model',
        'openai/gpt-5',
        '--effort',
        'medium',
        '--permission-mode',
        'read-only',
        'audit',
        'adapter',
      ],
      exit: () => {},
      ready: {
        onReady: (fn) => {
          fn()
          return () => {}
        },
      },
    })

    const parsed = parseTuiCliOptions(cliCtx, {})
    expect(parsed).toMatchObject({
      resumeSessionId: 'sess-42',
      themeName: 'dracula',
      theme: 'light',
      locale: 'en-US',
      port: 18492,
      model: 'openai/gpt-5',
      effort: 'medium',
      permissionMode: 'read-only',
      initialPrompt: 'audit adapter',
    })
  })

  it('3.22 completes idempotent teardown in < 800ms even with hanging renderer.closed and clears SSE, media, and global fetch hook', async () => {
    let destroyCalls = 0
    const hangingRenderer = {
      isDestroyed: false,
      closed: new Promise<void>(() => {}),
      destroy() {
        destroyCalls += 1
        this.isDestroyed = true
      },
    }
    const tHang = performance.now()
    await destroyCliRendererSafely(hangingRenderer, 120)
    await destroyCliRendererSafely(hangingRenderer, 120)
    expect(performance.now() - tHang).toBeLessThan(400)
    expect(destroyCalls).toBe(1)

    const h = createFullAdapterHarness()
    const testSetup = await createStartedTestRenderer({ width: 100, height: 30 })
    const mounted = await mountUpstreamOpenCodeTui({
      renderer: testSetup.renderer,
      bridge: h.bridge,
      ctx: h.ctx,
    })
    mounted.adapter.media.registerBuffer(VALID_1X1_PNG_BYTES, 'image/png')
    expect(mounted.adapter.media.size()).toBeGreaterThanOrEqual(1)
    expect(getDshInProcessFetch()).toBe(mounted.adapter.fetch)

    const t0 = performance.now()
    await mounted.dispose()
    await mounted.dispose()
    const teardownMs = performance.now() - t0

    expect(teardownMs).toBeLessThan(800)
    expect(testSetup.renderer.isDestroyed).toBe(true)
    expect(mounted.adapter.sse.subscriberCount()).toBe(0)
    expect(mounted.adapter.media.size()).toBe(0)
    expect((globalThis as Record<string, unknown>).__dshInProcessFetch).toBeUndefined()
    expect(getDshInProcessFetch()).toBe(globalThis.fetch)
    expect(existsSync(path.join(h.homeRoot, 'dsh-opencode-tui-state'))).toBe(true)
    await h.bridge.dispose()
  })
})
