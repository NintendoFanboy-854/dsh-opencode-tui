import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { createComponent, testRender } from '@opentui/solid'
import { afterEach, describe, expect, it } from 'vitest'
import { DshOpenCodeApp } from '../src/app.tsx'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import {
  completeSlashCommandArgs,
  filterAndRankModels,
  localizeStatusEnum,
  scoreTokenizedModelMatch,
} from '../src/bridge/fleet-bridge.ts'
import { computeL1DrawerBudget } from '../src/components/inline-sheets.tsx'
import {
  dimThemePalette,
  fitSingleLineRow,
  formatModelBadgePreservingName,
  getThemePalette,
  measureTerminalColumns,
  THEME_NAMES,
  wrapFixedWidthLines,
} from '../src/theme/opencode-theme.ts'
import type { ModelOption, TerminalAdaptationState } from '../src/types.ts'

const APP_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function createDefaultAdaptation(
  columns: number,
  rows: number,
  isSshSession = false,
): TerminalAdaptationState {
  return {
    isInteractiveTty: true,
    isSshSession,
    columns,
    rows,
    layoutMode: columns >= 120 ? 'two-column' : 'single-column',
    sidebarMinColumns: 120,
    graphicsProtocol: 'blocks',
    kittyGraphics: false,
    sixelGraphics: false,
    truecolor: true,
    osc8Hyperlinks: false,
    osc52Clipboard: isSshSession,
  }
}

interface HostHarnessOptions {
  readonly isSshSession?: boolean
  readonly sshWaitingAttempt?: boolean
  readonly clipboardCalls?: string[]
  readonly archiveCalls?: Array<{ sessionId: string; archived: boolean }>
  readonly renameCalls?: Array<{ sessionId: string; title: string }>
  readonly savedConfigCalls?: Array<{ id: string; path: readonly string[]; value: unknown }>
}

async function createRealCordisHarness(opts: HostHarnessOptions = {}) {
  const ctx = new Context()
  const recordCtx = ctx as unknown as {
    provide: (name: string) => void
    set: (name: string, service: unknown) => void
    emit: (event: string, ...args: unknown[]) => void
  }
  const agentEvents = new EventEmitter()
  let currentModel = { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'medium' }

  const sessionEvents = [
    {
      seq: 1,
      type: 'user/message',
      time: Date.now() - 5000,
      data: {
        id: 'u-1',
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'Inspect the repository status and run tests' }],
      },
    },
    {
      seq: 2,
      type: 'assistant/message',
      time: Date.now() - 4000,
      data: {
        turn: 1,
        step: 1,
        message: {
          id: 'a-1',
          role: 'assistant',
          content: [
            { type: 'text', text: 'Checking workspace files and running verification suite now.' },
          ],
        },
      },
    },
    {
      seq: 3,
      type: 'user/message',
      time: Date.now() - 3000,
      data: {
        id: 'u-2',
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'Run the hostile bash check' }],
      },
    },
    {
      seq: 4,
      type: 'assistant/message',
      time: Date.now() - 2000,
      data: {
        turn: 2,
        step: 1,
        message: {
          id: 'a-2',
          role: 'assistant',
          content: [
            { type: 'text', text: 'I will execute the shell verification command.' },
          ],
        },
      },
    },
  ]

  const session = {
    id: 'sess-e2e-main',
    header: {
      id: 'sess-e2e-main',
      cwd: APP_SRC,
      config: { provider: 'deepseek', model: 'deepseek-chat' },
    },
    requestHeader: () => ({ config: { provider: 'deepseek', model: 'deepseek-chat' } }),
    readEvents: async () => sessionEvents,
    deriveEventMessage: () => undefined,
  }

  const agent = {
    session,
    status: 'idle' as const,
    model: {
      current: () => currentModel,
      select: (sel: { provider: string; model: string; reasoningEffort?: string }) => {
        currentModel = {
          provider: sel.provider,
          model: sel.model,
          reasoningEffort: sel.reasoningEffort ?? currentModel.reasoningEffort,
        }
      },
    },
    ctx: {
      on: (event: string, listener: (...args: unknown[]) => void) => {
        agentEvents.on(event, listener)
        return () => agentEvents.off(event, listener)
      },
    },
    followup: () => {},
    steer: () => {},
    cancel: () => {},
  }

  const handle = {
    agent,
    dispose: async () => {},
  }

  const nestedPluginSchema = z.object({
    theme: z.object({
      accent: z.string().default('#7aa2f7').description('Accent hex'),
      compact: z.boolean().default(false).description('Compact layout'),
    }),
    retries: z.number().default(3).description('Max retries'),
  })

  const pluginEntryRef = {
    id: 'plugin-nested-1',
    disabled: false,
    options: {
      id: 'plugin-nested-1',
      name: 'nested-plugin',
      config: { theme: { accent: '#7aa2f7', compact: false }, retries: 3 },
    },
    fiber: {
      uid: 1,
      effectiveConfig: { theme: { accent: '#7aa2f7', compact: false }, retries: 3 },
      runtime: { Config: nestedPluginSchema },
    },
    update: (next: Record<string, unknown>) => {
      opts.savedConfigCalls?.push({ id: 'plugin-nested-1', path: [], value: next })
      pluginEntryRef.options.config = next as typeof pluginEntryRef.options.config
    },
  }

  recordCtx.provide('agents')
  recordCtx.set('agents', {
    create: async () => handle,
    resume: async () => handle,
    turnBoundaryOf: () => ({ lastTurn: 2 }),
  })
  recordCtx.provide('sessions')
  recordCtx.set('sessions', {
    list: () => [
      { ...session, header: { ...session.header, createdAt: Date.now() } },
      {
        id: 'sess-e2e-alt',
        header: {
          id: 'sess-e2e-alt',
          title: 'Secondary Debug Session',
          cwd: APP_SRC,
          createdAt: Date.now() - 10000,
        },
        readEvents: async () => [],
      },
    ],
    flush: async () => true,
  })
  recordCtx.provide('commands')
  recordCtx.set('commands', {
    list: () => [],
    get: () => undefined,
    execute: async () => undefined,
  })
  recordCtx.provide('tools')
  recordCtx.set('tools', {
    getAll: () => [],
    get: () => undefined,
  })
  recordCtx.provide('llm')
  recordCtx.set('llm', {
    listProviders: () => [{ id: 'deepseek', label: 'DeepSeek' }],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    resolveModelInfo: async () => ({
      contextWindow: 128000,
      reasoning: {
        efforts: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
        defaultEffort: 'medium',
      },
    }),
  })
  recordCtx.provide('sessionTitle')
  recordCtx.set('sessionTitle', {
    rename: async (sessionId: string, title: string) => {
      opts.renameCalls?.push({ sessionId, title })
      return title
    },
  })
  recordCtx.provide('workspaceRegistry')
  recordCtx.set('workspaceRegistry', {
    archive: async (sessionId: string, archived: boolean) => {
      opts.archiveCalls?.push({ sessionId, archived })
    },
    pin: async () => {},
  })
  recordCtx.provide('loader')
  recordCtx.set('loader', {
    entries: () => [pluginEntryRef],
  })
  recordCtx.provide('pluginManager')
  recordCtx.set('pluginManager', {
    list: () => [
      { name: 'nested-plugin', title: 'Nested Plugin', enabled: true, status: 'active' },
    ],
  })
  recordCtx.provide('attachments')
  recordCtx.set('attachments', {
    admitEncodedImages: async (inputs: readonly { path: string }[]) =>
      inputs.map((inp, idx) => ({
        id: `img-${String(idx + 1)}`,
        path: inp.path,
        mediaType: 'image/png',
        bytes: 128,
      })),
  })
  recordCtx.provide('mcpManager')
  recordCtx.set('mcpManager', {
    list: () =>
      Array.from({ length: 10 }, (_, i) => ({
        name: `mcp-srv-${String(i + 1)}`,
        configured: true,
        status: {
          state: i % 3 === 0 ? 'connected' : i % 3 === 1 ? 'connecting' : 'disabled',
          toolCount: i + 2,
        },
      })),
  })
  recordCtx.provide('subagents')
  recordCtx.set('subagents', {
    listDescendants: async () =>
      Array.from({ length: 8 }, (_, i) => ({
        id: `sub-${String(i + 1)}`,
        name: `worker-${String(i + 1)}`,
        status: i % 2 === 0 ? 'running' : 'idle',
      })),
  })
  recordCtx.provide('workspaceChanges')
  recordCtx.set('workspaceChanges', {
    summary: () => ({
      turn: 1,
      files: Array.from({ length: 20 }, (_, i) => ({
        path: `${APP_SRC}/src/file-${String(i + 1)}.ts`,
        display: `src/file-${String(i + 1)}.ts`,
        added: i + 1,
        deleted: i % 4,
      })),
    }),
  })
  recordCtx.provide('goals')
  recordCtx.set('goals', {
    get: () => ({
      objective: 'Verify extreme viewport height conservation and zero-clipping drawer',
      phase: 'active' as const,
      roundsStarted: 2,
      maxGoalRounds: 5,
    }),
  })
  recordCtx.provide('sessionTurnOutline')
  recordCtx.set('sessionTurnOutline', {
    list: async () => [
      { turn: 1, seq: 1, prompt: 'Inspect repository status', timestamp: Date.now() - 5000 },
      { turn: 2, seq: 3, prompt: 'Run hostile bash check', timestamp: Date.now() - 3000 },
    ],
  })
  recordCtx.provide('agentPresetRegistry')
  recordCtx.set('agentPresetRegistry', {
    list: () => [
      { name: 'default', description: 'Default host preset' },
      { name: 'reviewer', description: 'Code reviewer preset' },
    ],
    getActive: () => 'default',
  })

  if (opts.sshWaitingAttempt) {
    recordCtx.provide('deepseekAccount')
    recordCtx.set('deepseekAccount', {
      getState: async () => ({
        status: 'signed-out',
        links: {
          usageUrl: 'https://platform.deepseek.com/usage',
          topUpUrl: 'https://platform.deepseek.com/top_up',
        },
        attempt: {
          id: 'att-e2e-ssh',
          phase: 'waiting-browser',
          authorizeUrl: 'https://platform.deepseek.com/dsh/authorize?e2e=1',
        },
      }),
    })
  }

  const bridge = await createCordisTuiBridge({
    ctx,
    startup: { cwd: APP_SRC, locale: 'en-US', themeName: 'opencode', theme: 'dark' },
    config: { locale: 'en-US', themeName: 'opencode', theme: 'dark', sidebarMinColumns: 120 },
    isSshSession: opts.isSshSession ?? false,
    writeOsc52: (seq) => {
      opts.clipboardCalls?.push(`osc52:${seq}`)
    },
    runSystemClipboard: async (text) => {
      opts.clipboardCalls?.push(`sys:${text}`)
      return true
    },
  })

  return { ctx: recordCtx, bridge, agentEvents }
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise<void>((r) => setTimeout(r, 8))
  }
}

function getAllFrameLines(frame: string): string[] {
  return frame.replace(/\n$/, '').split('\n')
}

const activeCleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  while (activeCleanups.length > 0) {
    const fn = activeCleanups.pop()!
    try {
      await fn()
    } catch {
      // Ignore best-effort cleanup errors during teardown
    }
  }
})

describe('Adversarial Black-Box E2E Stress Suite (T-26)', () => {
  it('1a. Extreme Viewport & Drawer Collision Stress across 60x18..160x44', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-tui-adv-img-'))
    activeCleanups.push(async () => {
      await rm(tmpDir, { recursive: true, force: true })
    })
    const imgPaths: string[] = []
    for (let i = 1; i <= 4; i += 1) {
      const imgPath = path.join(tmpDir, `img${String(i)}.png`)
      await writeFile(imgPath, TINY_PNG_BYTES)
      imgPaths.push(imgPath)
    }
    const mentionLine = imgPaths.map((p) => `@${p}`).join(' ')

    const viewports: Array<readonly [number, number]> = [
      [60, 18],
      [80, 24],
      [96, 28],
      [100, 30],
      [120, 28],
      [120, 36],
      [160, 44],
    ]

    for (const [cols, rows] of viewports) {
      const { bridge, agentEvents } = await createRealCordisHarness()
      let quitCount = 0

      await bridge.admitImageMentions?.(mentionLine)
      bridge.setInlineError?.('account', 'DeepSeek account session expired; re-authenticate.')

      const literalBashCmd = 'git status --short && rm -rf /tmp/e2e-probe'
      agentEvents.emit('approval/request', {
        id: 'apr-bash-1',
        toolName: 'bash',
        callId: 'call-bash-1',
        reason: literalBashCmd,
        displayReason: { en: literalBashCmd },
        args: { command: literalBashCmd },
        resolve: () => {},
      })

      await flushMicrotasks()

      const setup = await testRender(
        () =>
          createComponent(DshOpenCodeApp, {
            bridge,
            initialAdaptation: createDefaultAdaptation(cols, rows),
            config: { locale: 'en-US', themeName: 'opencode', theme: 'dark', sidebarMinColumns: 120 },
            onRequestQuit: () => {
              quitCount += 1
            },
          }),
        { width: cols, height: rows },
      )
      activeCleanups.push(async () => {
        try {
          if (!setup.renderer.isDestroyed) setup.renderer.destroy()
        } catch {}
        await bridge.dispose()
      })

      await setup.renderOnce()
      const frame = setup.captureCharFrame()
      const lines = getAllFrameLines(frame)

      expect(quitCount).toBe(0)
      expect(lines.length).toBe(rows)
      expect(frame).toContain('git status --short')

      if (rows >= 20) {
        const drawerStartIdx = lines.findIndex(
          (l) => l.includes('Permission Approval') || l.includes('git status'),
        )
        expect(drawerStartIdx).toBeGreaterThanOrEqual(6)
      }

      expect(bridge.state.fleet?.activeGoal?.objective).toContain('Verify extreme viewport')
      expect(bridge.state.attachedImages?.length).toBe(4)

      setup.renderer.destroy()
      await bridge.dispose()
    }
  })

  it('1b. 120x28 4-mode right drawer with 10 MCP + 8 subagents + 5 PTC + 20 diffs: 0 clipped nected) & 0 0-height headers', async () => {
    const { ctx, bridge } = await createRealCordisHarness()

    for (let i = 1; i <= 5; i += 1) {
      ctx.emit('workflow/start', {
        id: `wf-ptc-${String(i)}`,
        name: `ptc-workflow-${String(i)}`,
        description: `PTC run ${String(i)}`,
      })
    }
    await flushMicrotasks()

    const setup = await testRender(
      () =>
        createComponent(DshOpenCodeApp, {
          bridge,
          initialAdaptation: createDefaultAdaptation(120, 28),
          config: { locale: 'en-US', themeName: 'opencode', theme: 'dark', sidebarMinColumns: 120 },
          onRequestQuit: () => {},
        }),
      { width: 120, height: 28 },
    )
    activeCleanups.push(async () => {
      try {
        if (!setup.renderer.isDestroyed) setup.renderer.destroy()
      } catch {}
      await bridge.dispose()
    })

    await setup.renderOnce()

    for (const key of ['1', '2', '3', '4'] as const) {
      setup.mockInput.pressKey(key, { meta: true })
      await flushMicrotasks(2)
      await setup.renderOnce()
      const frame = setup.captureCharFrame()
      expect(frame).not.toContain('nected)')
      expect(frame).toContain('1 Over')
      expect(frame).toContain('2 Team')
      expect(frame).toContain('3 Env')
      expect(frame).toContain('4 Diff')
      if (key === '2') {
        expect(frame).toContain('Subagents')
        expect(frame).toContain('PTC Workflows')
      }
      if (key === '3') {
        expect(frame).toContain('MCP')
        expect(frame).toContain('mcp-srv-1')
      }
      if (key === '4') {
        expect(frame).toContain('Changed Files')
        expect(frame).toContain('file-1.ts')
      }
    }

    await setup.mockMouse.click(94, 1)
    await flushMicrotasks(2)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain('Subagents')

    await setup.mockMouse.click(87, 1)
    await flushMicrotasks(2)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).not.toContain('PTC Workflows')

    setup.renderer.destroy()
    await bridge.dispose()
  })

  it('2a. Hostile Key-Chord Fuzzing: Ctrl+C draft clear, Ctrl+C idle arm, Ctrl+D in plan-review & dirty modal', async () => {
    const { bridge, agentEvents } = await createRealCordisHarness()
    let quitCount = 0

    const setup = await testRender(
      () =>
        createComponent(DshOpenCodeApp, {
          bridge,
          initialAdaptation: createDefaultAdaptation(100, 30),
          config: { locale: 'en-US', themeName: 'opencode', theme: 'dark', sidebarMinColumns: 120 },
          onRequestQuit: () => {
            quitCount += 1
          },
        }),
      { width: 100, height: 30, exitOnCtrlC: false },
    )
    activeCleanups.push(async () => {
      try {
        if (!setup.renderer.isDestroyed) setup.renderer.destroy()
      } catch {}
      await bridge.dispose()
    })

    await setup.renderOnce()

    await setup.mockInput.typeText('unsent hostile draft')
    await flushMicrotasks(2)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain('unsent hostile draft')

    setup.mockInput.pressKey('c', { ctrl: true })
    await flushMicrotasks(2)
    await setup.renderOnce()
    expect(quitCount).toBe(0)
    expect(setup.captureCharFrame()).not.toContain('unsent hostile draft')

    setup.mockInput.pressKey('c', { ctrl: true })
    await flushMicrotasks(2)
    await setup.renderOnce()
    expect(quitCount).toBe(0)
    expect(bridge.state.activeToast?.message).toContain('Ctrl+C')

    agentEvents.emit('user-questions/request', {
      questions: [
        {
          id: 'plan-review',
          header: 'Plan Review',
          question: 'Approve this implementation plan?',
          detail: '# Step 1\nVerify all invariants\n# Step 2\nShip safely',
          intent: { kind: 'plan-review', approve: 'Approve' },
          options: [{ label: 'Approve' }, { label: 'Keep planning' }],
        },
      ],
      resolve: () => {},
      rejectCancel: () => {},
    })
    await flushMicrotasks(3)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain('Plan Review')

    setup.mockInput.pressKey('d', { ctrl: true })
    await flushMicrotasks(2)
    await setup.renderOnce()
    expect(quitCount).toBe(0)

    if (bridge.state.pendingQuestions[0]) {
      bridge.resolveUserQuestion(bridge.state.pendingQuestions[0].id, {
        answers: [{ id: 'plan-review', selected: ['Keep planning'] }],
      })
    }
    await flushMicrotasks(2)
    bridge.setActiveDialog('sessions')
    await flushMicrotasks(2)
    await setup.renderOnce()

    setup.mockInput.pressArrow('down')
    await flushMicrotasks(2)
    setup.mockInput.pressKey('e', { ctrl: true })
    await flushMicrotasks(2)
    await setup.mockInput.typeText('-dirty-rename')
    await flushMicrotasks(2)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain('Rename:')

    setup.mockInput.pressKey('d', { ctrl: true })
    await flushMicrotasks(2)
    await setup.renderOnce()
    expect(quitCount).toBe(0)
    expect(bridge.state.activeDialog).toBe('sessions')

    setup.renderer.destroy()
    await bridge.dispose()
  })

  it('2b. WhichKeyOverlay frame check: Ctrl+X renders 4-column WhichKeyOverlay with zero truncated labels, Esc dismisses cleanly', async () => {
    const { bridge } = await createRealCordisHarness()

    const setup = await testRender(
      () =>
        createComponent(DshOpenCodeApp, {
          bridge,
          initialAdaptation: createDefaultAdaptation(100, 30),
          config: { locale: 'en-US', themeName: 'opencode', theme: 'dark', sidebarMinColumns: 120 },
          onRequestQuit: () => {},
        }),
      { width: 100, height: 30 },
    )
    activeCleanups.push(async () => {
      try {
        if (!setup.renderer.isDestroyed) setup.renderer.destroy()
      } catch {}
      await bridge.dispose()
    })

    await setup.renderOnce()
    setup.mockInput.pressKey('x', { ctrl: true })
    await flushMicrotasks(2)
    await setup.renderOnce()

    const overlayFrame = setup.captureCharFrame()
    expect(bridge.state.leaderPending).toBe(true)
    expect(overlayFrame).toContain('Ctrl+X Leader Chords')
    expect(overlayFrame).toContain('Session')
    expect(overlayFrame).toContain('Model & Mode')
    expect(overlayFrame).toContain('Workspace')
    expect(overlayFrame).toContain('View & App')

    setup.mockInput.pressEscape()
    await flushMicrotasks(6)
    await setup.renderOnce()

    const dismissedFrame = setup.captureCharFrame()
    expect(bridge.state.leaderPending).toBe(false)
    expect(dismissedFrame).not.toContain('Ctrl+X Leader Chords')

    setup.renderer.destroy()
    await bridge.dispose()
  })

  it('2c. SessionsModal ModalFilterInput Ctrl+A / Ctrl+E moves cursor instead of triggering archive/rename', async () => {
    const archiveCalls: Array<{ sessionId: string; archived: boolean }> = []
    const renameCalls: Array<{ sessionId: string; title: string }> = []
    const { bridge } = await createRealCordisHarness({ archiveCalls, renameCalls })

    const setup = await testRender(
      () =>
        createComponent(DshOpenCodeApp, {
          bridge,
          initialAdaptation: createDefaultAdaptation(100, 30),
          config: { locale: 'en-US', themeName: 'opencode', theme: 'dark', sidebarMinColumns: 120 },
          onRequestQuit: () => {},
        }),
      { width: 100, height: 30 },
    )
    activeCleanups.push(async () => {
      try {
        if (!setup.renderer.isDestroyed) setup.renderer.destroy()
      } catch {}
      await bridge.dispose()
    })

    bridge.setActiveDialog('sessions')
    await flushMicrotasks(3)
    await setup.renderOnce()

    await setup.mockInput.typeText('main')
    await flushMicrotasks(2)
    setup.mockInput.pressKey('a', { ctrl: true })
    setup.mockInput.pressKey('e', { ctrl: true })
    await flushMicrotasks(2)
    await setup.renderOnce()

    expect(archiveCalls.length).toBe(0)
    expect(renameCalls.length).toBe(0)
    expect(setup.captureCharFrame()).toContain('Sessions')

    setup.renderer.destroy()
    await bridge.dispose()
  })

  it('2d. PluginsAndSettingsModal nested JSON Schema {object} navigation & single-field discard keeps modal open', async () => {
    const { bridge } = await createRealCordisHarness()

    const setup = await testRender(
      () =>
        createComponent(DshOpenCodeApp, {
          bridge,
          initialAdaptation: createDefaultAdaptation(110, 34),
          config: { locale: 'en-US', themeName: 'opencode', theme: 'dark', sidebarMinColumns: 120 },
          onRequestQuit: () => {},
        }),
      { width: 110, height: 34 },
    )
    activeCleanups.push(async () => {
      try {
        if (!setup.renderer.isDestroyed) setup.renderer.destroy()
      } catch {}
      await bridge.dispose()
    })

    if (typeof bridge.openModalWithRoute === 'function') {
      bridge.openModalWithRoute({ surface: 'plugins', subview: 'settings' })
    } else {
      bridge.setActiveDialog('plugins', 'settings')
    }
    await flushMicrotasks(3)
    await setup.renderOnce()

    const initialFrame = setup.captureCharFrame()
    expect(initialFrame).toContain('nested-plugin')
    expect(initialFrame).toContain('▸ theme')

    setup.mockInput.pressArrow('down')
    await flushMicrotasks(2)
    await setup.renderOnce()
    setup.mockInput.pressEnter()
    await flushMicrotasks(2)
    await setup.renderOnce()

    setup.mockInput.pressEnter()
    await flushMicrotasks(2)
    await setup.renderOnce()

    await setup.mockInput.typeText('ff')
    await flushMicrotasks(2)
    setup.mockInput.pressEscape()
    await flushMicrotasks(6)
    await setup.renderOnce()

    setup.mockInput.pressKey('y')
    await flushMicrotasks(2)
    await setup.renderOnce()

    expect(bridge.state.activeDialog).toBe('plugins')
    expect(setup.captureCharFrame()).toContain('Plugins')

    setup.renderer.destroy()
    await bridge.dispose()
  })

  it('2e. AccountCenterModal SSH tab with verified empty callback-paste mode: pressing c does NOT overwrite local clipboard', async () => {
    const clipboardCalls: string[] = []
    const { bridge } = await createRealCordisHarness({
      isSshSession: true,
      sshWaitingAttempt: true,
      clipboardCalls,
    })

    const setup = await testRender(
      () =>
        createComponent(DshOpenCodeApp, {
          bridge,
          initialAdaptation: createDefaultAdaptation(100, 30, true),
          config: { locale: 'en-US', themeName: 'opencode', theme: 'dark', sidebarMinColumns: 120 },
          onRequestQuit: () => {},
        }),
      { width: 100, height: 30 },
    )
    activeCleanups.push(async () => {
      try {
        if (!setup.renderer.isDestroyed) setup.renderer.destroy()
      } catch {}
      await bridge.dispose()
    })

    bridge.setActiveDialog('account')
    await flushMicrotasks(4)
    await setup.renderOnce()

    const prePasteFrame = setup.captureCharFrame()
    expect(prePasteFrame).toContain('Paste callback URL and complete sign-in')
    expect(prePasteFrame).not.toContain('SSH Callback URL')

    // Enter SSH callback paste input ('v') and verify callback-paste mode is rendered before pressing 'c'
    setup.mockInput.pressKey('v')
    await flushMicrotasks(2)
    await setup.renderOnce()
    const inPasteFrame = setup.captureCharFrame()
    expect(inPasteFrame).toContain('SSH Callback URL')
    expect(inPasteFrame).not.toContain('Paste callback URL and complete sign-in')

    // Press 'c' while callback input is empty -> zero clipboard writes
    setup.mockInput.pressKey('c')
    await flushMicrotasks(2)
    await setup.renderOnce()
    expect(clipboardCalls.length).toBe(0)

    setup.renderer.destroy()
    await bridge.dispose()
  })

  it('2f. All 7 slash deep-links (/schedule, /team, /apikey, /market, /timeline, /import, /preset) via real createCordisTuiBridge keystrokes with tab-body-exclusive rendering', async () => {
    const cases: Array<{
      readonly cmd: string
      readonly expectedDialog: string
      readonly expectedSubview: string
      readonly bodyExclusiveMarker: string
      readonly absentDefaultMarker: string
    }> = [
      {
        cmd: '/schedule',
        expectedDialog: 'tasks',
        expectedSubview: 'schedules',
        bodyExclusiveMarker: 'No scheduled tasks configured',
        absentDefaultMarker: 'No todo items recorded',
      },
      {
        cmd: '/team',
        expectedDialog: 'tasks',
        expectedSubview: 'team',
        bodyExclusiveMarker: 'No shared team tasks on board',
        absentDefaultMarker: 'No todo items recorded',
      },
      {
        cmd: '/apikey',
        expectedDialog: 'account',
        expectedSubview: 'apikey',
        bodyExclusiveMarker: 'Select a model provider and press Enter to enter its key',
        absentDefaultMarker: 'Sign in with DeepSeek Account (Recommended)',
      },
      {
        cmd: '/market',
        expectedDialog: 'plugins',
        expectedSubview: 'market',
        bodyExclusiveMarker: 'Search plugin market by package name or keyword',
        absentDefaultMarker: 'Nested Plugin (nested-plugin)',
      },
      {
        cmd: '/timeline',
        expectedDialog: 'sessions',
        expectedSubview: 'timeline',
        bodyExclusiveMarker: 'No completed turns in current session',
        absentDefaultMarker: '+ Create New Session',
      },
      {
        cmd: '/import',
        expectedDialog: 'sessions',
        expectedSubview: 'import',
        bodyExclusiveMarker: '/path/to/deepseek-conversations.json',
        absentDefaultMarker: '+ Create New Session',
      },
      {
        cmd: '/preset',
        expectedDialog: 'models',
        expectedSubview: 'presets',
        bodyExclusiveMarker: 'Permission: danger-full-access',
        absentDefaultMarker: 'Variant & Effort',
      },
    ]

    const { bridge } = await createRealCordisHarness()
    const setup = await testRender(
      () =>
        createComponent(DshOpenCodeApp, {
          bridge,
          initialAdaptation: createDefaultAdaptation(110, 32),
          config: { locale: 'en-US', themeName: 'opencode', theme: 'dark', sidebarMinColumns: 120 },
          onRequestQuit: () => {},
        }),
      { width: 110, height: 32 },
    )
    activeCleanups.push(async () => {
      try {
        if (!setup.renderer.isDestroyed) setup.renderer.destroy()
      } catch {}
      await bridge.dispose()
    })

    await setup.renderOnce()

    for (const tc of cases) {
      await setup.mockInput.typeText(tc.cmd)
      await flushMicrotasks(2)
      setup.mockInput.pressEnter()
      await flushMicrotasks(3)
      await setup.renderOnce()

      expect(bridge.state.activeDialog, `dialog for ${tc.cmd}`).toBe(tc.expectedDialog)
      expect(bridge.state.activeModalSubview, `subview for ${tc.cmd}`).toBe(tc.expectedSubview)
      const frame = setup.captureCharFrame()
      expect(frame, `body marker for ${tc.cmd}`).toContain(tc.bodyExclusiveMarker)
      expect(frame, `default tab marker must be absent for ${tc.cmd}`).not.toContain(
        tc.absentDefaultMarker,
      )

      setup.mockInput.pressEscape()
      await flushMicrotasks(6)
      await setup.renderOnce()
      expect(bridge.state.activeDialog, `dismissed for ${tc.cmd}`).toBe('none')
    }

    setup.renderer.destroy()
    await bridge.dispose()
  })
})

// Deterministic Mulberry32 PRNG for reproducible fuzzing
function createRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1))
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]!
}

// Independent WCAG 2.1 luminance and contrast ratio (not imported from SUT)
function independentParseHex(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '')
  if (clean.length === 3 || clean.length === 4) {
    return [
      Number.parseInt(clean[0]! + clean[0]!, 16),
      Number.parseInt(clean[1]! + clean[1]!, 16),
      Number.parseInt(clean[2]! + clean[2]!, 16),
    ]
  }
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function independentRelativeLuminance(hex: string): number {
  const [r8, g8, b8] = independentParseHex(hex)
  const lin = (c8: number): number => {
    const s = c8 / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r8) + 0.7152 * lin(g8) + 0.0722 * lin(b8)
}

function independentWcagContrast(fgHex: string, bgHex: string): number {
  const l1 = independentRelativeLuminance(fgHex)
  const l2 = independentRelativeLuminance(bgHex)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

const ASCII_ATOMS = [
  'a', 'b', 'c', 'x', 'Z', '0', '9', '-', '_', '.', '/', ':', ' ', '!', '?', '~',
] as const
const CJK_ATOMS = [
  '中', '文', '测', '试', '模', '型', '会', '话', '设', '置', '权', '限', 'Ａ', 'Ｂ', '한', '글',
] as const
const EMOJI_ZWJ_ATOMS = [
  '😀', '🚀', '✨', '🔥', '👨‍👩‍👧‍👦', '👩‍💻', '🏳️‍🌈', '⚙️',
] as const
const COMBINING_ATOMS = [
  'e\u0301', 'a\u0300\u0323', 'n\u0303', 'o\u0308', 'u\u0302',
] as const
const ANSI_ATOMS = [
  '\x1b[31m', '\x1b[0m', '\x1b[1;38;5;208m', '\x1b[4m', '\x1b]8;;https://example.com\x07link\x1b]8;;\x07',
] as const

function genFuzzTerminalString(rng: () => number, minLen = 0, maxLen = 48): string {
  const count = randInt(rng, minLen, maxLen)
  let out = ''
  for (let i = 0; i < count; i += 1) {
    const r = rng()
    if (r < 0.45) out += pick(rng, ASCII_ATOMS)
    else if (r < 0.7) out += pick(rng, CJK_ATOMS)
    else if (r < 0.82) out += pick(rng, EMOJI_ZWJ_ATOMS)
    else if (r < 0.92) out += pick(rng, COMBINING_ATOMS)
    else out += pick(rng, ANSI_ATOMS)
  }
  return out
}

const FUZZ_CASES = 600

describe('Hostile Property-Based & Fuzzing Suite (T-27)', () => {
  describe('1. Terminal Width Bounds & formatModelBadgePreservingName Monotonicity (600+ cases)', () => {
    it('fitSingleLineRow never exceeds target column budget across 600 fuzzed Unicode/CJK/Emoji/ANSI inputs (cols 20..200)', () => {
      const rng = createRng(0x1a2b3c4d)
      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const left = genFuzzTerminalString(rng, 0, 60)
        const right = genFuzzTerminalString(rng, 0, 60)
        const cols = randInt(rng, 20, 200)
        const minGap = randInt(rng, 1, 4)

        const row = fitSingleLineRow(left, right, cols, minGap)
        const measured = measureTerminalColumns(row)
        expect(
          measured,
          `case=${String(i)} cols=${String(cols)} minGap=${String(minGap)} left=${JSON.stringify(left)} right=${JSON.stringify(right)} row=${JSON.stringify(row)}`,
        ).toBeLessThanOrEqual(cols)
        expect(row).not.toMatch(/[\r\n\x1b]/)
      }
    })

    it('wrapFixedWidthLines keeps every wrapped line within budget across 600 fuzzed inputs (cols 20..200)', () => {
      const rng = createRng(0x2b3c4d5e)
      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const raw =
          genFuzzTerminalString(rng, 0, 120) +
          (rng() < 0.3 ? '\n' + genFuzzTerminalString(rng, 0, 50) : '')
        const cols = randInt(rng, 20, 200)
        const lines = wrapFixedWidthLines(raw, cols)

        for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
          const line = lines[lineIdx]!
          const measured = measureTerminalColumns(line)
          expect(
            measured,
            `case=${String(i)} lineIdx=${String(lineIdx)} cols=${String(cols)} line=${JSON.stringify(line)}`,
          ).toBeLessThanOrEqual(cols)
          expect(line).not.toMatch(/[\r\n\x1b]/)
        }
      }
    })

    it('formatModelBadgePreservingName is width-safe and monotonically non-decreasing in column width across 20..200 (600 cases)', () => {
      const rng = createRng(0x3c4d5e6f)
      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const provider = rng() < 0.1 ? '' : genFuzzTerminalString(rng, 1, 24)
        const model = rng() < 0.05 ? '' : genFuzzTerminalString(rng, 1, 64)
        const cleanModel = model
          .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
          .replace(/[\r\n]+/g, ' ')
          .trim()

        let prevWidth = -1
        for (let cols = 20; cols <= 200; cols += 1) {
          const badge = formatModelBadgePreservingName(provider, model, cols)
          const width = measureTerminalColumns(badge)

          expect(
            width,
            `width bound failed case=${String(i)} cols=${String(cols)} provider=${JSON.stringify(provider)} model=${JSON.stringify(model)} badge=${JSON.stringify(badge)}`,
          ).toBeLessThanOrEqual(cols)

          expect(
            width,
            `monotonicity failed case=${String(i)} cols=${String(cols)} prevWidth=${String(prevWidth)} width=${String(width)} provider=${JSON.stringify(provider)} model=${JSON.stringify(model)}`,
          ).toBeGreaterThanOrEqual(prevWidth)

          if (cleanModel.length > 0 && measureTerminalColumns(cleanModel) <= cols) {
            expect(
              badge.endsWith(cleanModel),
              `model name lost when it fits: case=${String(i)} cols=${String(cols)} cleanModel=${JSON.stringify(cleanModel)} badge=${JSON.stringify(badge)}`,
            ).toBe(true)
          }

          prevWidth = width
        }
      }
    }, 20_000)
  })

  describe('2. Independent WCAG 2.1 Contrast & Bipolar Scrim Exhaustive Matrix (12 themes)', () => {
    const TEXT_FG_KEYS = [
      'fgPrimary',
      'fgSecondary',
      'fgMuted',
      'fgAccent',
      'fgSuccess',
      'fgWarning',
      'fgDanger',
    ] as const
    const SURFACE_KEYS = ['bgBase', 'bgPanel', 'bgElevated', 'bgSelected'] as const
    const MODES = ['dark', 'light'] as const

    it('checks all 12 themes x 7 foregrounds x 4 surfaces (336 pairs >= 4.5:1) and 48 fgSubtle pairs (>= 3.0:1)', () => {
      let textPairCount = 0
      let subtlePairCount = 0

      for (const themeName of THEME_NAMES) {
        for (const mode of MODES) {
          const palette = getThemePalette(themeName, mode)
          for (const bgKey of SURFACE_KEYS) {
            const bgHex = palette[bgKey]
            for (const fgKey of TEXT_FG_KEYS) {
              const fgHex = palette[fgKey]
              const ratio = independentWcagContrast(fgHex, bgHex)
              textPairCount += 1
              expect(
                ratio,
                `${themeName}/${mode} ${fgKey}(${fgHex}) on ${bgKey}(${bgHex}) ratio=${ratio.toFixed(2)} < 4.5`,
              ).toBeGreaterThanOrEqual(4.5)
            }

            const subtleRatio = independentWcagContrast(palette.fgSubtle, bgHex)
            subtlePairCount += 1
            expect(
              subtleRatio,
              `${themeName}/${mode} fgSubtle(${palette.fgSubtle}) on ${bgKey}(${bgHex}) ratio=${subtleRatio.toFixed(2)} < 3.0`,
            ).toBeGreaterThanOrEqual(3.0)
          }
        }
      }

      expect(textPairCount).toBe(336)
      expect(subtlePairCount).toBe(48)
    })

    it('verifies dimThemePalette polarity preservation and borderModal >= 3.0:1 against dimmed scrim across all 12 themes', () => {
      for (const themeName of THEME_NAMES) {
        for (const mode of MODES) {
          const palette = getThemePalette(themeName, mode)
          const dimmed = dimThemePalette(palette)
          const origL = independentRelativeLuminance(palette.bgBase)
          const dimL = independentRelativeLuminance(dimmed.bgBase)

          if (mode === 'light') {
            expect(
              dimL,
              `light theme ${themeName} inverted below L=0.5: origL=${origL.toFixed(3)} dimL=${dimL.toFixed(3)} (${dimmed.bgBase})`,
            ).toBeGreaterThanOrEqual(0.5)
          } else {
            expect(
              dimL,
              `dark theme ${themeName} brightened or >= 0.5: origL=${origL.toFixed(3)} dimL=${dimL.toFixed(3)}`,
            ).toBeLessThan(0.5)
            expect(dimL).toBeLessThanOrEqual(origL)
          }

          const modalBorderRatio = independentWcagContrast(palette.borderModal, dimmed.bgBase)
          expect(
            modalBorderRatio,
            `${themeName}/${mode} borderModal(${palette.borderModal}) on dimmed.bgBase(${dimmed.bgBase}) ratio=${modalBorderRatio.toFixed(2)} < 3.0`,
          ).toBeGreaterThanOrEqual(3.0)
        }
      }
    })
  })

  describe('3. L1 Drawer Height Conservation Fuzzing & Exhaustive Grid (H_transcript >= 6)', () => {
    it('enforces H_transcript >= 6 and exact row conservation across exhaustive [20..100] x [1..4] x [0..4] x [1..12] (19,440 states)', () => {
      let checked = 0
      for (let terminalRows = 20; terminalRows <= 100; terminalRows += 1) {
        for (let outerRows = 1; outerRows <= 4; outerRows += 1) {
          for (let padRows = 0; padRows <= 4; padRows += 1) {
            for (let composerRows = 1; composerRows <= 12; composerRows += 1) {
              const budget = computeL1DrawerBudget(terminalRows, outerRows, padRows, composerRows)
              checked += 1

              expect(
                budget.transcriptRows,
                `H_transcript < 6 at T=${String(terminalRows)}, outer=${String(outerRows)}, pad=${String(padRows)}, comp=${String(composerRows)}: ${JSON.stringify(budget)}`,
              ).toBeGreaterThanOrEqual(6)

              expect(budget.maxDrawerRows).toBeGreaterThanOrEqual(1)
              expect(budget.effectiveComposerRows).toBeGreaterThanOrEqual(1)
              expect(budget.effectivePadRows).toBeGreaterThanOrEqual(0)

              const total =
                outerRows +
                budget.effectivePadRows +
                budget.effectiveComposerRows +
                budget.maxDrawerRows +
                budget.transcriptRows
              expect(total).toBe(terminalRows)

              if (terminalRows < 24) {
                expect(budget.maxDrawerRows).toBeLessThanOrEqual(8)
              } else {
                expect(budget.maxDrawerRows).toBeLessThanOrEqual(
                  Math.min(14, Math.floor(0.45 * terminalRows)),
                )
              }
            }
          }
        }
      }
      expect(checked).toBe(19440)
    })
  })

  describe('4. Tokenized Model Search, Stage-2 Completion & Status Localization Fuzzing (600+ cases)', () => {
    const SAMPLE_MODELS: ModelOption[] = [
      {
        id: 'openrouter/anthropic/claude-3.7-sonnet:thinking',
        provider: 'openrouter',
        providerId: 'openrouter',
        providerLabel: 'OpenRouter',
        model: 'anthropic/claude-3.7-sonnet:thinking',
        modelId: 'anthropic/claude-3.7-sonnet:thinking',
        displayName: 'Claude 3.7 Sonnet (Thinking)',
        label: 'Claude 3.7 Sonnet (Thinking)',
        variants: ['thinking'],
        effortLevels: ['low', 'medium', 'high'],
        isCurrent: true,
      },
      {
        id: 'deepseek/deepseek-reasoner',
        provider: 'deepseek',
        providerId: 'deepseek',
        providerLabel: 'DeepSeek',
        model: 'deepseek-reasoner',
        modelId: 'deepseek-reasoner',
        displayName: 'DeepSeek R1 Reasoner',
        label: 'DeepSeek R1 Reasoner',
        effortLevels: ['medium', 'high'],
        isCurrent: false,
      },
      {
        id: 'openai/gpt-4o-mini',
        provider: 'openai',
        providerId: 'openai',
        providerLabel: 'OpenAI',
        model: 'gpt-4o-mini',
        modelId: 'gpt-4o-mini',
        displayName: 'GPT-4o Mini',
        label: 'GPT-4o Mini',
        isCurrent: false,
      },
    ]

    it('fuzzes scoreTokenizedModelMatch and filterAndRankModels for order-independence, case-insensitivity, and empty/punctuation safety (600 cases)', () => {
      const rng = createRng(0x4d5e6f70)
      const TOKENS = [
        'openrouter', 'claude', 'think', 'thinking', 'sonnet', 'deepseek', 'reasoner', 'r1',
        'openai', 'gpt', '4o', 'mini', 'high', 'medium', 'low', ':thinking', 'anthropic',
        '!!!', '///', '...', '   ', 'unknown-xyz', '中文',
      ] as const

      expect(filterAndRankModels(SAMPLE_MODELS, '')).toEqual(SAMPLE_MODELS)
      expect(filterAndRankModels(SAMPLE_MODELS, '   ')).toEqual(SAMPLE_MODELS)

      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const tokenCount = randInt(rng, 0, 4)
        const picked: string[] = []
        for (let t = 0; t < tokenCount; t += 1) {
          picked.push(pick(rng, TOKENS))
        }
        const query = picked.join(' ')
        const reversed = [...picked].reverse().join(' ')

        const ranked = filterAndRankModels(SAMPLE_MODELS, query)
        expect(Array.isArray(ranked)).toBe(true)
        expect(ranked.length).toBeLessThanOrEqual(SAMPLE_MODELS.length)

        for (const entry of SAMPLE_MODELS) {
          const s1 = scoreTokenizedModelMatch(entry, query)
          const s2 = scoreTokenizedModelMatch(entry, query.toUpperCase())
          const s3 = scoreTokenizedModelMatch(entry, reversed)

          expect(Number.isFinite(s1)).toBe(true)
          expect(s1).toBeGreaterThanOrEqual(0)
          expect(s2).toBe(s1)
          if (query.trim().length > 0) {
            expect(s1 > 0).toBe(s3 > 0)
          }
        }
      }
    })

    it('fuzzes completeSlashCommandArgs across all completable commands and random prefixes (600 cases)', () => {
      const rng = createRng(0x5e6f7081)
      const COMMANDS = [
        'goal', 'permission', 'model', 'theme', 'themes', 'preset', 'effort',
        'plan', 'team', 'feedback', 'export', 'apikey', 'fork', 'unknown-cmd', '',
      ] as const
      const PREFIXES = [
        '', ' ', 'p', 'PA', 'on', 'off', 'dark', 'opencode ', 'opencode d',
        'high', 'danger', 'claude', 'DEEP', '1', 'nonexistent!@#', '中文',
      ] as const

      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const cmd = pick(rng, COMMANDS)
        const prefix = rng() < 0.7 ? pick(rng, PREFIXES) : genFuzzTerminalString(rng, 0, 20)
        const locale = rng() < 0.5 ? 'zh-CN' : 'en-US'

        const result = completeSlashCommandArgs(cmd, prefix, { locale }, undefined, undefined, locale)
        expect(Array.isArray(result)).toBe(true)
        for (const item of result) {
          expect(typeof item.value).toBe('string')
          expect(typeof item.label).toBe('string')
          expect(item.value.length).toBeGreaterThan(0)
        }
      }
    })

    it('verifies all 11+ contract status enums localize to zh-CN and fuzzes localizeStatusEnum (600 cases)', () => {
      const CONTRACT_ENUMS = [
        'connected', 'idle', 'completed', 'pending', 'running', 'active',
        'allow', 'ask', 'deny', 'high', 'medium', 'low', 'seq',
      ] as const

      for (const en of CONTRACT_ENUMS) {
        const zh = localizeStatusEnum(en, 'zh-CN')
        expect(zh, `enum ${en} did not localize in zh-CN`).not.toBe(en)
        expect(zh.length).toBeGreaterThan(0)
        expect(localizeStatusEnum(en.toUpperCase(), 'zh-CN')).toBe(zh)
        expect(localizeStatusEnum(`  ${en}  `, 'zh-CN')).toBe(zh)
        expect(localizeStatusEnum(en, 'en-US')).toBe(en)
      }

      expect(localizeStatusEnum('seq 42', 'zh-CN')).toBe('序号 42')
      expect(localizeStatusEnum('seq:7', 'zh-CN')).toBe('序号:7')

      const rng = createRng(0x6f708192)
      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const raw = rng() < 0.2 ? '' : genFuzzTerminalString(rng, 0, 24)
        const locale = rng() < 0.5 ? 'zh-CN' : 'en-US'
        const out = localizeStatusEnum(raw, locale)
        expect(typeof out).toBe('string')
      }
    })
  })
})
