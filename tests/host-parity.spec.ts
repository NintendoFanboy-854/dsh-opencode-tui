import { Buffer } from 'node:buffer'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import {
  composeEntries,
  evaluatePluginCompatibility,
  loadOverlayPatches,
} from '@deepseek-ai/dsh-app-boot'
import { createAssistantMessage, createUserMessage, type ContentBlock, type UserMessage } from '@deepseek-ai/dsh-llm'
import {
  SESSION_FORMAT_VERSION,
  SessionId,
  SessionSeq,
  type Session,
  type SessionEvent,
} from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SIDEBAR_MIN_COLUMNS } from '../src/bridge/adaptive-schema.ts'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import { computeContextMeterView } from '../src/bridge/fleet-bridge.ts'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

afterEach(() => {
  vi.unstubAllEnvs()
})

function createHostParityFixture(cwd: string) {
  const ctx = new Context()
  const sid = SessionId('sess-parity-1')
  const events: SessionEvent[] = []
  const followups: UserMessage[] = []
  let currentModel = { provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'low' as string | undefined }
  let planActive = false
  let currentPreset = 'workspace-write'
  let activeAgentPreset = 'default'
  let activePtyIds: string[] = []
  const callOrder: string[] = []
  let resolveSend!: (val: { viewport: string; waitReason: string; sessionStatus: { kind: string; exitCode?: number } }) => void
  let pendingSendActive = false

  const session = {
    id: sid,
    header: {
      version: SESSION_FORMAT_VERSION,
      id: sid,
      createdAt: Date.now(),
      cwd,
      origin: 'user',
    },
    events: () => events,
    readEvents: async () => [...events],
    requestHeader: () => undefined,
  } as unknown as Session

  const agentCtx = new Context()
  const agent = {
    id: sid,
    session,
    ctx: agentCtx,
    status: 'idle' as 'idle' | 'running',
    model: {
      current: () => currentModel,
      select: (next: { provider: string; model: string; reasoningEffort?: string }) => {
        currentModel = { ...next, reasoningEffort: next.reasoningEffort }
      },
    },
    followup: (msg: UserMessage) => {
      followups.push(msg)
    },
    steer: () => {},
    cancel: () => {},
  }

  const terminalSpawnSpy = vi.fn(async () => {
    const newId = `pty-${String(terminalSpawnSpy.mock.calls.length)}`
    activePtyIds.push(newId)
    callOrder.push(`spawn:${newId}`)
    return { sessionId: newId }
  })
  const terminalKillSpy = vi.fn(async (_owner: unknown, id: string) => {
    callOrder.push(`kill:${id}`)
    activePtyIds = activePtyIds.filter((item) => item !== id)
    return true
  })
  const terminalSignalSpy = vi.fn(async () => {
    callOrder.push('signal:SIGINT')
  })

  let sendChunkReads = 0
  const terminalStartSendSpy = vi.fn(
    (_owner: unknown, _id: string, opts: { text: string }) => {
      sendChunkReads = 0
      const isLongCommand = opts.text.includes('sleep 10')
      const done = isLongCommand
        ? new Promise<{ viewport: string; waitReason: string; sessionStatus: { kind: string; exitCode?: number } }>((resolve) => {
            pendingSendActive = true
            resolveSend = resolve
          })
        : Promise.resolve({
            viewport: `${opts.text.split('\n')[0]}\nhello-from-pty\n__DSH_TUI_EC:0__\ndsh> `,
            waitReason: 'idle',
            sessionStatus: { kind: 'running' },
          })
      return {
        readOutput: () => {
          sendChunkReads += 1
          return sendChunkReads === 1
            ? { delta: isLongCommand ? 'sleeping...\n' : 'hello-from-pty\n', truncated: false }
            : { delta: '', truncated: false }
        },
        cancel: () => {
          if (pendingSendActive) {
            pendingSendActive = false
            resolveSend({
              viewport: '',
              waitReason: 'cancelled',
              sessionStatus: { kind: 'running' },
            })
          }
          return true
        },
        done,
      }
    },
  )

  const permissionSetSpy = vi.fn((_sess: Session, preset: string) => {
    callOrder.push(`permission.set:${preset}`)
    if (activePtyIds.length > 0) {
      throw new Error('terminal-bash hasOwnerActivity: cannot switch sandbox mode with open PTY')
    }
    currentPreset = preset
  })

  const planModeSetSpy = vi.fn((_ag: unknown, active: boolean) => {
    planActive = active
  })

  const admitEncodedImagesSpy = vi.fn(
    async (items: ReadonlyArray<{ mediaType: string; data: string; name?: string }>) =>
      items.map((it, idx) => ({
        attachmentId: `att-${String(idx + 1)}`,
        mediaType: it.mediaType,
        bytes: Buffer.from(it.data, 'base64').byteLength,
        name: it.name,
      })),
  )

  const mcpRestartSpy = vi.fn(async () => {})
  const pluginSetEnabledSpy = vi.fn(async () => ({ application: 'applied' as const }))
  const pluginRemoveSpy = vi.fn(async () => ({ application: 'applied' as const }))
  const pluginInstallSpy = vi.fn(async (spec: string) => ({ application: 'applied' as const, bundle: spec }))
  const jobKillSpy = vi.fn(() => 'requested' as const)
  const goalPauseSpy = vi.fn()
  const goalResumeSpy = vi.fn()
  const scheduleEditSpy = vi.fn(async () => ({ ok: true }))
  const importArchiveSpy = vi.fn(async () => ({ imported: 3 }))

  const sessionRenameSpy = vi.fn((_sess: Session, title: string) => ({ title, eventSeq: 5 }))
  const archiveSessionSpy = vi.fn(async () => {})
  const unarchiveSessionSpy = vi.fn(async () => {})
  const pinSessionSpy = vi.fn(async () => {})
  const unpinSessionSpy = vi.fn(async () => {})
  const subagentPromptSpy = vi.fn(async (_req: Record<string, unknown>) => {})
  const subagentInterruptSpy = vi.fn()
  const teamSetEnabledSpy = vi.fn(async () => {})
  const actionCardActSpy = vi.fn(async () => ({ status: 'applied' }))
  const presetSelectSpy = vi.fn(async (_ag: unknown, id: string) => {
    activeAgentPreset = id
    return id
  })
  const forkDataSpy = vi.fn(async (childId: SessionId, opts: { at: number }) => ({
    childId,
    forkedAt: opts.at,
  }))

  ctx.provide('sessions', {
    get: (id: string) => (id === sid ? session : undefined),
    list: () => [session],
    flush: async () => true,
  })
  ctx.provide('agents', {
    create: async () => ({ agent, dispose: async () => {} }),
    resume: async () => ({ agent, dispose: async () => {} }),
    createFromData: async (data: { childId: SessionId }) => ({
      agent: {
        ...agent,
        id: data.childId,
        session: {
          ...session,
          id: data.childId,
          header: { ...session.header, id: data.childId, parentSession: sid, origin: 'side' },
        },
      },
      dispose: async () => {},
    }),
    get: () => agent,
    list: () => [agent],
    turnBoundaryOf: () => ({
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    }),
  })
  ctx.provide('commands', { list: () => [], find: () => undefined, execute: async () => undefined })
  ctx.provide('tools', { get: () => undefined, getAll: () => [] })
  ctx.provide('sessionProjections', {
    getProjections: () => ({
      asOfSeq: 1,
      values: {
        goal: {
          id: 'goal-1',
          revision: 1,
          objective: 'Ship M1 parity',
          phase: 'active',
          roundsStarted: 1,
          maxGoalRounds: 10,
        },
      },
      meta: {},
    }),
    summaryKeys: () => new Set(['goal']),
    onChanged: () => () => {},
    onEventChanged: () => () => {},
  })
  ctx.provide('agentDefaultModel', {
    currentSelection: () => currentModel,
    saveSelection: async () => {},
  })
  ctx.provide('llm', {
    listProviders: () => [{ id: 'deepseek-official' }],
    listModels: async () => [{ id: 'deepseek-reasoner', provider: 'deepseek-official', name: 'DeepSeek R1' }],
    resolveModelInfo: async () => ({
      reasoning: {
        efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }],
        defaultEffort: 'medium',
      },
      context: { contextWindow: 64000 },
      inputModalities: ['text', 'image'],
    }),
  })
  ctx.provide('terminals', {
    listBackends: () => ['bash'],
    list: () => activePtyIds.map((id) => ({ sessionId: id, status: { kind: 'running' } })),
    hasOwnerActivity: () => activePtyIds.length > 0,
    spawn: terminalSpawnSpy,
    startSend: terminalStartSendSpy,
    kill: terminalKillSpy,
    signal: terminalSignalSpy,
  })
  ctx.provide('permissionPresets', {
    names: ['read-only', 'workspace-write', 'danger-full-access'],
    current: () => currentPreset,
    set: permissionSetSpy,
  })
  ctx.provide('planMode', {
    get: () => ({ active: planActive }),
    set: planModeSetSpy,
  })
  ctx.provide('attachments', {
    admitEncodedImages: admitEncodedImagesSpy,
  })
  ctx.provide('mcpManager', {
    list: () => [{ name: 'github', configured: true, status: { state: 'failed', lastError: 'timeout' } }],
    restart: mcpRestartSpy,
  })
  ctx.provide('pluginManager', {
    listBundles: async () => [
      {
        name: '@local/dsh-opencode-tui',
        official: false,
        enabled: true,
        installed: true,
        availability: 'profile',
      },
      {
        name: '@community/sample-ext',
        official: false,
        enabled: true,
        installed: true,
        availability: 'installation',
      },
    ],
    setBundleEnabled: pluginSetEnabledSpy,
    removeBundle: pluginRemoveSpy,
    installBundle: pluginInstallSpy,
  })
  ctx.provide('pluginMarket', {
    listIndexes: () => [{ url: 'https://market.deepseek.example/index.json' }],
    search: vi.fn(async (_url: string, req: { query?: string }) => ({
      entries: [
        {
          name: '@deepseek-ext/diagram-kit',
          defaultVersion: '1.2.0',
          title: { 'zh-CN': '图表增强包', 'en-US': 'Diagram Kit' },
          description: { 'zh-CN': '终端架构图与流程图工具集' },
          versions: [
            {
              version: '1.2.0',
              install: { spec: '@deepseek-ext/diagram-kit@1.2.0' },
              compatibility: { compatible: true },
            },
          ],
          installation: { status: req.query === 'installed' ? 'installed' : 'not-installed' },
        },
      ],
    })),
  })
  ctx.provide('jobs', {
    list: () => [
      {
        id: 'job-42',
        kind: 'shell',
        label: 'build-watch',
        status: 'running',
        startedAt: Date.now(),
        output: { earliest: 0, total: 0 },
      },
    ],
    kill: jobKillSpy,
  })
  ctx.provide('goals', {
    get: () => ({
      id: 'goal-1',
      revision: 1,
      objective: 'Ship M1 parity',
      phase: 'active',
      activation: 'armed',
      roundsStarted: 1,
      maxGoalRounds: 10,
    }),
    pause: goalPauseSpy,
    resume: goalResumeSpy,
  })
  ctx.provide('schedule', {
    list: async () => ({
      items: [
        {
          id: 'sched-1',
          title: 'Daily digest',
          prompt: 'Summarize changes',
          kind: 'cron',
          status: 'active',
          scheduledAt: '2026-12-16T09:00:00Z',
        },
      ],
    }),
    edit: scheduleEditSpy,
  })
  ctx.provide('workspaceChanges', {
    summary: () => ({
      turn: 1,
      files: [{ path: 'src/app.tsx', display: 'src/app.tsx', added: 12, deleted: 3 }],
    }),
    diff: async () => ({
      kind: 'text',
      path: 'src/app.tsx',
      display: 'src/app.tsx',
      before: true,
      after: true,
      coarse: false,
      hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: ['-old', '+new'] }],
    }),
  })
  ctx.provide('deepseekChatImport', {
    importArchive: importArchiveSpy,
  })
  ctx.provide('sessionTitle', {
    rename: sessionRenameSpy,
  })
  ctx.provide('workspaceRegistry', {
    archivedSessionIds: new Set<string>(),
    pinnedSessionIds: new Set<string>(),
    archiveSession: archiveSessionSpy,
    unarchiveSession: unarchiveSessionSpy,
    pinSession: pinSessionSpy,
    unpinSession: unpinSessionSpy,
    create: async () => ({ attachSession: async () => {} }),
  })
  ctx.provide('sessionQuery', {
    listSessions: async () => [{ header: session.header, live: true, persisted: true }],
    readTitleSnapshots: async () => [],
    observeSession: async () => ({
      header: session.header,
      events: [...events],
      data: { fork: forkDataSpy },
    }),
  })
  ctx.provide('subagents', {
    capacityOf: () => ({ running: 2, limit: 4 }),
    listDescendants: async () => [
      {
        id: SessionId('sub-child-1'),
        parentId: sid,
        kind: 'child',
        mode: 'worker',
        path: 'impl-worker-1',
        activity: 'running',
      },
    ],
    prompt: subagentPromptSpy,
    interruptByUser: subagentInterruptSpy,
  })
  ctx.provide('agentTeams', {
    isEnabled: () => true,
    setEnabled: teamSetEnabledSpy,
    listTasks: () => [
      {
        id: 'tt-1',
        revision: 2,
        subject: 'Verify terminal image half-block decode',
        description: 'Run headless 100x30 & 120x36 assertions',
        status: 'in_progress',
        ownerName: 'impl-tests',
        blockedBy: [],
        writeScopes: ['tests/'],
        ready: false,
      },
    ],
  })
  ctx.provide('actionCards', {
    view: () => ({
      proposals: {
        'card-1': {
          cardId: 'card-1',
          turn: 1,
          action: 'enable_plugin',
          title: '启用图表工具扩展包',
          brief: '检测到架构图绘制需求，可一键启用图表插件。',
          verbs: ['enable', 'dismiss'],
        },
      },
      decisions: {},
    }),
    act: actionCardActSpy,
  })
  ctx.provide('agentPresets', {
    defaultId: 'default',
    list: async () => [{ id: 'default' }, { id: 'architect-review' }],
    composedPreset: () => activeAgentPreset,
    presetForSession: () => activeAgentPreset,
    select: presetSelectSpy,
  })

  return {
    ctx,
    agent,
    events,
    followups,
    callOrder,
    terminalSpawnSpy,
    terminalKillSpy,
    terminalSignalSpy,
    permissionSetSpy,
    planModeSetSpy,
    admitEncodedImagesSpy,
    mcpRestartSpy,
    pluginSetEnabledSpy,
    pluginRemoveSpy,
    pluginInstallSpy,
    jobKillSpy,
    goalPauseSpy,
    goalResumeSpy,
    scheduleEditSpy,
    importArchiveSpy,
    sessionRenameSpy,
    archiveSessionSpy,
    unarchiveSessionSpy,
    pinSessionSpy,
    unpinSessionSpy,
    subagentPromptSpy,
    subagentInterruptSpy,
    teamSetEnabledSpy,
    actionCardActSpy,
    presetSelectSpy,
    forkDataSpy,
    finishLongShell: () => {
      if (pendingSendActive) {
        pendingSendActive = false
        resolveSend({
          viewport: 'done\n__DSH_TUI_EC:0__\ndsh> ',
          waitReason: 'idle',
          sessionStatus: { kind: 'running' },
        })
      }
    },
    seedWorkspaceChangeEvent: () => {
      events.push({
        type: 'workspace/changes',
        seq: SessionSeq(events.length),
        time: Date.now(),
        data: { turn: 1 },
      } as unknown as SessionEvent)
    },
    seedCompletedTurnEvents: () => {
      events.push(
        {
          type: 'turn/start',
          seq: SessionSeq(0),
          time: 1700000000100,
          data: { turn: 1 },
        },
        {
          type: 'user/message',
          seq: SessionSeq(1),
          time: 1700000000150,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: 'First turn prompt' }],
            source: { kind: 'user' },
          }),
        },
        {
          type: 'assistant/message',
          seq: SessionSeq(2),
          time: 1700000000250,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: createAssistantMessage({
              content: [{ type: 'text', text: 'First turn reply' }],
              source: { provider: 'deepseek-official', model: 'deepseek-reasoner' },
            }),
            stream: [],
          },
        },
        {
          type: 'turn/end',
          seq: SessionSeq(3),
          time: 1700000000300,
          data: { turn: 1, reason: { kind: 'completed' } },
        },
      )
    },
  }
}

describe('real profile patch composition over @deepseek-ai/dsh-base', () => {
  it('composes cordis.patch.yml cleanly with v0.5.0 manifest, session-query-sqlite openAt=first-search, plugin-market gating, --port / DSH_TUI_PORT, 0 warnings, and 0 browser/Electron packages', async () => {
    const basePatchPath = path.join(
      PACKAGE_ROOT,
      'node_modules',
      '@deepseek-ai',
      'dsh-base',
      'cordis.patch.yml',
    )
    const tuiPatchPath = path.join(PACKAGE_ROOT, 'cordis.patch.yml')
    const basePatches = loadOverlayPatches('dsh', basePatchPath)
    const tuiPatches = loadOverlayPatches('dsh', tuiPatchPath)

    const warnings: string[] = []
    const composed = composeEntries([basePatches, tuiPatches], (msg) => warnings.push(msg))
    expect(warnings).toEqual([])

    const names = new Set(composed.map((entry) => entry.name))
    const requiredHostPackages = [
      '@deepseek-ai/dsh-host-webserver',
      '@deepseek-ai/dsh-client-connection',
      '@deepseek-ai/dsh-workspace',
      '@deepseek-ai/dsh-plugin-market',
      '@deepseek-ai/dsh-api-settings-controller',
      '@deepseek-ai/dsh-mcp-manager',
      '@deepseek-ai/dsh-mcp-account',
      '@deepseek-ai/dsh-cordis-host-runner',
      '@deepseek-ai/dsh-file-reference-local',
      '@deepseek-ai/dsh-deliverable-file-references',
      '@deepseek-ai/dsh-tool-present',
      '@deepseek-ai/dsh-tool-ask-user',
      '@deepseek-ai/dsh-session-stats',
      '@deepseek-ai/dsh-session-turn-outline',
      '@deepseek-ai/dsh-session-log-export',
      '@deepseek-ai/dsh-workspace-changes',
      '@deepseek-ai/dsh-schedule',
      '@deepseek-ai/dsh-message-feedback',
      '@deepseek-ai/dsh-deepseek-chat-import',
      '@deepseek-ai/dsh-office-kit',
      '@deepseek-ai/dsh-tool-document',
      '@deepseek-ai/dsh-skill-office',
      '@deepseek-ai/dsh-terminal',
      '@deepseek-ai/dsh-terminal-bash',
      '@local/dsh-opencode-tui',
    ]
    for (const pkg of requiredHostPackages) {
      expect(names.has(pkg)).toBe(true)
    }

    // Zero browser-DOM or Electron packages
    for (const pkg of names) {
      expect(pkg).not.toMatch(/electron|cua-macos|cua-windows|shared-texture|web-frontend/i)
    }

    // Verify session-query-sqlite openAt: 'first-search' and durable dshHomePath cache path
    const sqliteEntry = composed.find((entry) => entry.id === 'session-query-sqlite')
    expect(sqliteEntry).toBeDefined()
    expect(sqliteEntry?.config).toMatchObject({
      path: { __jsExpr: "dshHomePath('cache', 'session-query.sqlite')" },
      openAt: 'first-search',
    })

    // Verify plugin-market entry gated on profileContext just like tool-plugin-manager
    const marketEntry = composed.find((entry) => entry.name === '@deepseek-ai/dsh-plugin-market')
    expect(marketEntry).toBeDefined()
    const marketDisabledExpr = (marketEntry?.disabled as { __jsExpr?: string } | undefined)?.__jsExpr
    expect(typeof marketDisabledExpr).toBe('string')
    const evalMarketDisabled = (hasProfileCtx: boolean): unknown => {
      const mockCtx = { get: (k: string) => (k === 'profileContext' && hasProfileCtx ? {} : undefined) }
      return new Function('ctx', `return (${marketDisabledExpr!});`)(mockCtx)
    }
    expect(evalMarketDisabled(false)).toBe(true)
    expect(evalMarketDisabled(true)).toBe(false)

    // Verify v0.5.0 dsh-opencode-tui default sidebarMinColumns=120 and webserver --port / DSH_TUI_PORT expression
    const tuiEntry = composed.find((entry) => entry.name === '@local/dsh-opencode-tui')
    expect((tuiEntry?.config as Record<string, unknown> | undefined)?.sidebarMinColumns).toBe(DEFAULT_SIDEBAR_MIN_COLUMNS)
    expect((tuiEntry?.config as Record<string, unknown> | undefined)?.sidebarMinColumns).toBe(120)

    const webEntry = composed.find((entry) => entry.name === '@deepseek-ai/dsh-host-webserver')
    const webCfg = webEntry?.config as { host?: string; port?: { __jsExpr?: string } } | undefined
    expect(webCfg?.host).toBe('127.0.0.1')
    const portExpr = webCfg?.port?.__jsExpr
    expect(typeof portExpr).toBe('string')

    const evalPortExpr = (args: string[], envPort?: string): unknown => {
      vi.stubEnv('DSH_TUI_PORT', envPort ?? '')
      const mockCtx = {
        get: (key: string) => (key === 'cmdlineArgs' ? { get: () => args } : undefined),
      }
      const fn = new Function('ctx', 'process', `return (${portExpr!});`) as (
        c: typeof mockCtx,
        p: NodeJS.Process,
      ) => unknown
      return fn(mockCtx, process)
    }

    expect(evalPortExpr([])).toBe(0)
    expect(evalPortExpr(['--port', '18923'])).toBe(18923)
    expect(evalPortExpr(['--port=19001'])).toBe(19001)
    expect(evalPortExpr([], '28080')).toBe(28080)
    expect(evalPortExpr(['--port', '99999'])).toBe(0)

    const pkgManifest = JSON.parse(
      await readFile(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'),
    ) as { version?: string; peerDependencies?: Record<string, string> }
    expect(pkgManifest.version).toBe('0.7.0')
    expect(pkgManifest.peerDependencies?.['@deepseek-ai/dsh-plugin-market']).toBeDefined()
    const compat = evaluatePluginCompatibility(pkgManifest as Record<string, unknown>, {}, '0.3.0-rc.2')
    expect(compat).toBeUndefined()
  })
})

describe('computeContextMeterView remaining context, composition breakdown, cache hit %, and sessionStats', () => {
  it('computes projected/measured/usage pressure, remainingTokens, breakdown, cacheHitPercent, sessionStats, DeepSeek 128k fallback vs unknown undefined, and 0 fake dollar cost', () => {
    const ctx = new Context()

    // 1. Projected pressure + nested contextBreakdown + tokenUsage + sessionStats + DeepSeek 128k route fallback
    const projectedMeter = computeContextMeterView(
      ctx,
      undefined,
      {
        contextPressure: { projectedTokens: 18400 },
        contextBreakdown: {
          breakdown: {
            systemTokens: 4200,
            toolsTokens: 3800,
            messageTokens: 10400,
          },
        },
        tokenUsage: {
          uncachedInputTokens: 2800,
          cacheReadTokens: 12000,
          cacheWriteTokens: 600,
          outputTokens: 3000,
        },
        sessionStats: {
          turns: 4,
          steps: 9,
          llmMs: 6200,
          toolMs: 1800,
          ttftMs: 1700,
          ttftSteps: 5,
          decodeMs: 4000,
          decodeTokens: 186,
        },
      },
      128_000,
      0,
      { provider: 'deepseek-official', model: 'deepseek-reasoner' },
    )

    // Without an explicit catalog/resolveModelInfo contextWindow, no fabricated 128k fallback is invented
    const unseededDeepSeek = computeContextMeterView(
      ctx,
      undefined,
      { contextPressure: { projectedTokens: 18400 } },
      undefined,
      0,
      { provider: 'deepseek-official', model: 'deepseek-reasoner' },
    )
    expect(unseededDeepSeek.contextWindow).toBeUndefined()

    expect(projectedMeter.totalTokens).toBe(18400)
    expect(projectedMeter.contextWindow).toBe(128_000)
    expect(projectedMeter.remainingTokens).toBe(109_600)
    expect(projectedMeter.percentUsed).toBe(14.4)
    expect(projectedMeter.percentRemaining).toBe(85.6)
    expect(projectedMeter.pressureSource).toBe('projected')
    expect(projectedMeter.breakdown).toEqual({
      systemTokens: 4200,
      toolsTokens: 3800,
      messageTokens: 10400,
    })
    // totalPromptInput = 2800 + 12000 + 600 = 15400 -> 12000 / 15400 = 77.922...% -> 77.9%
    expect(projectedMeter.usage).toEqual({
      uncachedInputTokens: 2800,
      cacheReadTokens: 12000,
      cacheWriteTokens: 600,
      outputTokens: 3000,
      cacheHitPercent: 77.9,
    })
    expect(projectedMeter.sessionStats).toEqual({
      turns: 4,
      steps: 9,
      llmMs: 6200,
      toolMs: 1800,
      ttftMs: 1700,
      ttftSteps: 5,
      decodeMs: 4000,
      decodeTokens: 186,
      avgTtftMs: 340,
      decodeTokPerSec: 46.5,
    })
    // Zero fake $ cost field
    expect('cost' in (projectedMeter as unknown as Record<string, unknown>)).toBe(false)
    expect('costUsd' in (projectedMeter as unknown as Record<string, unknown>)).toBe(false)

    // 2. Measured pressure via ctx.tokenMeter + explicit contextWindow
    const measuredCtx = new Context()
    measuredCtx.provide('tokenMeter', {
      contextPressure: () => ({ pressureTokens: 32000, contextWindow: 64000 }),
      measure: () => ({ totalTokens: 31500 }),
    })
    const dummySession = { id: SessionId('sess-meter-1') } as unknown as Session
    const measuredMeter = computeContextMeterView(measuredCtx, dummySession, {})
    expect(measuredMeter.pressureSource).toBe('measured')
    expect(measuredMeter.totalTokens).toBe(32000)
    expect(measuredMeter.contextWindow).toBe(64000)
    expect(measuredMeter.remainingTokens).toBe(32000)
    expect(measuredMeter.percentUsed).toBe(50)
    expect(measuredMeter.percentRemaining).toBe(50)

    // 3. Unknown third-party model with no explicit contextWindow -> contextWindow & remainingTokens remain undefined
    const unknownThirdParty = computeContextMeterView(
      ctx,
      undefined,
      {
        tokenUsage: {
          uncachedInputTokens: 1500,
          cacheReadTokens: 500,
          cacheWriteTokens: 0,
          outputTokens: 400,
        },
      },
      undefined,
      0,
      { provider: 'custom-gateway', model: 'private-coder-34b' },
    )
    expect(unknownThirdParty.pressureSource).toBe('usage')
    expect(unknownThirdParty.totalTokens).toBe(2400)
    expect(unknownThirdParty.contextWindow).toBeUndefined()
    expect(unknownThirdParty.remainingTokens).toBeUndefined()
    expect(unknownThirdParty.percentRemaining).toBeUndefined()
    expect(unknownThirdParty.percentUsed).toBe(0)
    expect(unknownThirdParty.usage?.cacheHitPercent).toBe(25)
  })
})

describe('persistent !command shell and sandbox-mode fence', () => {
  it('reuses session-scoped PTY across consecutive !commands, supports interrupt/collapse, and enforces sandbox fence', async () => {
    const fixture = createHostParityFixture('/workspace/shell')
    const bridge = await createCordisTuiBridge({
      ctx: fixture.ctx,
      startup: { cwd: '/workspace/shell' },
    })

    // First !command spawns PTY
    await bridge.submitInput('!echo first')
    expect(fixture.terminalSpawnSpy).toHaveBeenCalledTimes(1)
    expect(bridge.state.shellExecutions?.length).toBe(1)
    expect(bridge.state.shellExecutions?.[0]?.status).toBe('done')
    expect(bridge.state.shellExecutions?.[0]?.exitCode).toBe(0)
    expect(bridge.state.shellExecutions?.[0]?.stdout).toContain('hello-from-pty')

    // Second !command reuses same PTY (spawn count remains 1)
    await bridge.submitInput('!echo second')
    expect(fixture.terminalSpawnSpy).toHaveBeenCalledTimes(1)
    expect(bridge.state.shellExecutions?.length).toBe(2)

    // Toggle collapse
    const firstId = bridge.state.shellExecutions?.[0]?.id
    if (!firstId) throw new Error('missing shell execution id')
    expect(bridge.state.shellExecutions?.[0]?.collapsed).toBe(false)
    bridge.toggleShellOutputCollapsed?.(firstId)
    expect(bridge.state.shellExecutions?.[0]?.collapsed).toBe(true)

    // Start long-running !command -> switching permission preset while running MUST be blocked
    const longRun = bridge.runShellCommand?.('sleep 10')
    await new Promise((r) => setTimeout(r, 15))
    expect(bridge.state.shellExecutions?.some((s) => s.status === 'running')).toBe(true)

    await bridge.setPermissionPreset?.('read-only')
    expect(bridge.state.inlineErrors?.permission).toBeTruthy()
    expect(fixture.permissionSetSpy).not.toHaveBeenCalled()

    // Interrupt running !command
    await bridge.interruptShellCommand?.()
    await longRun
    const lastShell = bridge.state.shellExecutions?.[bridge.state.shellExecutions.length - 1]
    expect(lastShell?.status).toBe('cancelled')
    expect(lastShell?.exitCode).toBe(130)
    expect(fixture.terminalSignalSpy).toHaveBeenCalled()

    // Now idle: switching permission preset closes open PTY BEFORE permissionPresets.set
    fixture.callOrder.length = 0
    await bridge.setPermissionPreset?.('read-only')
    expect(bridge.state.inlineErrors?.permission).toBeUndefined()
    expect(bridge.state.permissionPreset).toBe('read-only')
    expect(fixture.permissionSetSpy).toHaveBeenCalledTimes(1)
    const killIdx = fixture.callOrder.findIndex((entry) => entry.startsWith('kill:'))
    const setIdx = fixture.callOrder.indexOf('permission.set:read-only')
    expect(killIdx).toBeGreaterThanOrEqual(0)
    expect(killIdx).toBeLessThan(setIdx)

    await bridge.dispose()
  })
})

describe('multimodal @image, collaboration modes, session lifecycle, subagents/team, plugin market, and .zip export', () => {
  it('admits binary @image bytes, executes session rename/fork/archive/pin, .zip export, subagent steer/interrupt, team toggle, market search/install, preset switch, and action cards', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-tui-parity-'))
    try {
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      await writeFile(path.join(tmpDir, 'diagram.png'), pngBytes)

      const fixture = createHostParityFixture(tmpDir)
      fixture.seedCompletedTurnEvents()
      fixture.seedWorkspaceChangeEvent()
      const bridge = await createCordisTuiBridge({
        ctx: fixture.ctx,
        startup: { cwd: tmpDir },
      })

      // Multimodal @image admission & forwarding
      await bridge.submitInput('Explain @diagram.png layout')
      expect(fixture.admitEncodedImagesSpy).toHaveBeenCalledTimes(1)
      expect(fixture.followups.length).toBe(1)
      const submittedBlocks: readonly ContentBlock[] = fixture.followups[0]?.content ?? []
      expect(submittedBlocks.some((b) => b.type === 'image')).toBe(true)

      // Collaboration mode switching (`followup` -> `plan` -> `steer`)
      await bridge.setCollaborationMode?.('plan')
      expect(bridge.state.collaborationMode).toBe('plan')
      expect(fixture.planModeSetSpy).toHaveBeenCalledWith(fixture.agent, true)
      await bridge.setCollaborationMode?.('steer')
      expect(bridge.state.collaborationMode).toBe('steer')
      expect(fixture.planModeSetSpy).toHaveBeenCalledWith(fixture.agent, false)

      // Reasoning effort cycling (`low` -> `medium` -> `high`)
      await bridge.cycleReasoningEffort?.()
      expect(bridge.state.reasoningEffort).toBe('medium')
      await bridge.cycleReasoningEffort?.()
      expect(bridge.state.reasoningEffort).toBe('high')

      // Agent preset switching (`default` -> `architect-review`)
      expect(bridge.state.availablePresets).toEqual(['default', 'architect-review'])
      await bridge.setAgentPreset?.('architect-review')
      expect(fixture.presetSelectSpy).toHaveBeenCalledWith(fixture.agent, 'architect-review')
      expect(bridge.state.activePreset).toBe('architect-review')

      // Core plugin self-disable & self-remove protection
      await bridge.setPluginBundleEnabled?.('@local/dsh-opencode-tui', false)
      expect(fixture.pluginSetEnabledSpy).not.toHaveBeenCalled()
      expect(bridge.state.inlineErrors?.plugin).toBeTruthy()

      await bridge.removePluginBundle?.('@local/dsh-opencode-tui')
      expect(fixture.pluginRemoveSpy).not.toHaveBeenCalled()
      expect(bridge.state.inlineErrors?.plugin).toBeTruthy()

      // Non-core plugin can be disabled
      await bridge.setPluginBundleEnabled?.('@community/sample-ext', false)
      expect(fixture.pluginSetEnabledSpy).toHaveBeenCalledWith('@community/sample-ext', false)

      // Plugin Market search & install
      const marketHits = await bridge.searchPluginMarket?.('diagram')
      expect(marketHits?.length).toBe(1)
      expect(marketHits?.[0]?.title).toBe('图表增强包')
      expect(marketHits?.[0]?.installSpec).toBe('@deepseek-ext/diagram-kit@1.2.0')
      await bridge.installPluginBundle?.(marketHits![0]!.installSpec)
      expect(fixture.pluginInstallSpy).toHaveBeenCalledWith('@deepseek-ext/diagram-kit@1.2.0', { enabled: true })

      // Action Cards snapshot & verb trigger
      expect(bridge.state.fleet?.actionCards?.length).toBe(1)
      expect(bridge.state.fleet?.actionCards?.[0]?.title).toBe('启用图表工具扩展包')
      await bridge.triggerActionCard?.('card-1', 'enable')
      expect(fixture.actionCardActSpy).toHaveBeenCalledWith(fixture.agent, 'card-1', 'enable')

      // Subagents capacity, steer, and interrupt + Agent Team tasks & toggle
      expect(bridge.state.fleet?.subagentCapacity).toEqual({ running: 2, limit: 4 })
      expect(bridge.state.fleet?.subagents.length).toBe(1)
      await bridge.steerSubagent?.('sub-child-1', 'Focus on PNG edge cases')
      expect(fixture.subagentPromptSpy).toHaveBeenCalledTimes(1)
      expect(fixture.subagentPromptSpy.mock.calls[0]?.[0]).toMatchObject({
        childSessionId: 'sub-child-1',
        delivery: 'steer',
        content: [{ type: 'text', text: 'Focus on PNG edge cases' }],
      })
      await bridge.interruptSubagent?.('sub-child-1')
      expect(fixture.subagentInterruptSpy).toHaveBeenCalledWith('sub-child-1')

      expect(bridge.state.fleet?.teamEnabled).toBe(true)
      expect(bridge.state.fleet?.teamTasks?.length).toBe(1)
      await bridge.setAgentTeamEnabled?.(false)
      expect(fixture.teamSetEnabledSpy).toHaveBeenCalledWith(fixture.agent, false)

      // Session rename, archive/unarchive, pin/unpin
      await bridge.renameSession?.('sess-parity-1', 'v0.5.0 全量对齐验证')
      expect(fixture.sessionRenameSpy).toHaveBeenCalled()
      expect(bridge.state.sessionTitle).toBe('v0.5.0 全量对齐验证')

      await bridge.archiveSession?.('sess-parity-1', true)
      expect(fixture.archiveSessionSpy).toHaveBeenCalledWith('sess-parity-1', { stopActivity: true })
      await bridge.archiveSession?.('sess-parity-1', false)
      expect(fixture.unarchiveSessionSpy).toHaveBeenCalledWith('sess-parity-1')

      await bridge.pinSession?.('sess-parity-1', true)
      expect(fixture.pinSessionSpy).toHaveBeenCalledWith('sess-parity-1')
      await bridge.pinSession?.('sess-parity-1', false)
      expect(fixture.unpinSessionSpy).toHaveBeenCalledWith('sess-parity-1')

      // .zip session log export via streamSessionLogZip
      await bridge.submitInput('/export session-archive.zip')
      const zipPath = path.join(tmpDir, 'session-archive.zip')
      const zipStat = await stat(zipPath)
      expect(zipStat.size).toBeGreaterThan(22)
      const zipBytes = await readFile(zipPath)
      // Standard PKZIP local file header magic bytes 0x50 0x4b 0x03 0x04
      expect(zipBytes[0]).toBe(0x50)
      expect(zipBytes[1]).toBe(0x4b)

      // Session fork (turn-exact atSeq = 2 and latest completed turn)
      const forkedExact = await bridge.forkSession?.('sess-parity-1', 2)
      expect(forkedExact).toMatch(/^tui-fork-/)
      expect(fixture.forkDataSpy).toHaveBeenCalledTimes(1)
      expect(fixture.forkDataSpy.mock.calls[0]?.[1]).toMatchObject({ at: 2 })

      // MCP restart, job kill, goal pause/resume, schedule manage, workspace diff, chat import
      await bridge.restartMcpServer?.('github')
      expect(fixture.mcpRestartSpy).toHaveBeenCalledWith('github')

      await bridge.killBackgroundJob?.('job-42')
      expect(fixture.jobKillSpy).toHaveBeenCalled()

      await bridge.pauseResumeGoal?.('pause')
      expect(fixture.goalPauseSpy).toHaveBeenCalledTimes(1)
      await bridge.pauseResumeGoal?.('resume')
      expect(fixture.goalResumeSpy).toHaveBeenCalledTimes(1)

      await bridge.manageScheduleTask?.('pause', 'sched-1')
      expect(fixture.scheduleEditSpy).toHaveBeenCalledTimes(1)

      const firstChange = bridge.state.fleet?.workspaceChanges[0]
      expect(firstChange?.display).toBe('src/app.tsx')
      if (!firstChange) throw new Error('missing workspace change')
      const diff = await bridge.loadWorkspaceFileDiff?.(firstChange)
      expect(diff?.kind).toBe('text')
      if (diff?.kind === 'text') {
        expect(diff.hunks.length).toBe(1)
      }

      await bridge.importDeepseekChatArchive?.('export.zip')
      expect(fixture.importArchiveSpy).toHaveBeenCalledTimes(1)

      await bridge.dispose()
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })
})
