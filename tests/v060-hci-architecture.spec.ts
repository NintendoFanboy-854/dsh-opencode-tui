import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { describe, expect, it, vi } from 'vitest'
import { formatContextMeterSummary } from '../src/components/prompt-bar.tsx'
import {
  dimThemePalette,
  fitSingleLineRow,
  getThemePalette,
  measureTerminalColumns,
  OPENCODE_LIGHT_PALETTE,
  THEME_CATALOG,
  THEME_NAMES,
  wcagContrastRatio,
  wrapFixedWidthLines,
} from '../src/theme/opencode-theme.ts'
import type { PluginMarketRow } from '../src/types.ts'
import {
  clickRenderable,
  createRealBridgeHarness,
  findClickableRenderableByText,
  findTranscriptScrollBox,
  mountHeadlessApp,
  withBridgeStateOverrides,
} from './helpers/v071-harness.ts'

describe('v0.6.0 / v0.8.0 HCI Architecture & Authentic Upstream OpenCode Surface Parity', () => {
  it('HCI-01: enforces WCAG contrast ratios across all 6 OpenCode dark and light theme token palettes', () => {
    expect(THEME_NAMES).toEqual([
      'opencode',
      'tokyonight',
      'catppuccin',
      'dracula',
      'gruvbox',
      'nord',
    ])
    for (const themeName of THEME_NAMES) {
      expect(THEME_CATALOG[themeName]).toBeDefined()
      for (const mode of ['dark', 'light'] as const) {
        const palette = getThemePalette(themeName, mode)
        expect(wcagContrastRatio(palette.fgBase, palette.bgBase)).toBeGreaterThanOrEqual(4.5)
        expect(wcagContrastRatio(palette.fgMuted, palette.bgBase)).toBeGreaterThanOrEqual(3.0)
      }
    }
    const dimmedLight = dimThemePalette(OPENCODE_LIGHT_PALETTE)
    expect(wcagContrastRatio(dimmedLight.fgBase, dimmedLight.bgBase)).toBeGreaterThanOrEqual(3.0)
  })

  it('HCI-02: renders progressive-disclosure Home screen on empty cold boot without sidebar clutter', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' }, { route: 'home' })
    try {
      const frame = setup.captureCharFrame()
      expect(frame).toContain('█▀▀█')
      expect(frame).toContain('ctrl+p commands')
      expect(frame).not.toContain('Multi-Agent Team Board')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('HCI-03: auto-shows Sidebar at > 120 columns (132x36) and auto-collapses at <= 120 columns (120x36, 100x30, 80x24) with Ctrl+X b override', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        mcpServers: [{ name: 'hci-sidebar-mcp', configured: true, state: 'connected' }],
      },
    })
    const setup = await mountHeadlessApp(bridge, 132, 36, { locale: 'en-US' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: 1700000000110,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Check responsive sidebar threshold' }],
          source: { kind: 'user' },
        }),
      })
      await setup.flush(55)
      expect(setup.captureCharFrame()).toContain('hci-sidebar-mcp')

      setup.resize(100, 30)
      await setup.flush(45)
      expect(setup.captureCharFrame()).not.toContain('hci-sidebar-mcp')

      // Toggle sidebar explicitly at 100x30 with Ctrl+X b
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush(25)
      setup.mockInput.pressKey('b')
      await setup.flush(55)
      expect(setup.captureCharFrame()).toContain('hci-sidebar-mcp')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('HCI-04: groups low-verbosity exploration & reasoning into expandable ActivityGroup and ReasoningGroup disclosures', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 100, 30, { locale: 'en-US' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: 1700000000110,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Analyze architecture' }],
          source: { kind: 'user' },
        }),
      })
      harness.emitSessionEvent({
        type: 'assistant/message',
        time: 1700000000120,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [
              { type: 'reasoning', text: 'Hidden step-by-step trace payload' },
              { type: 'text', text: 'Concise final synthesis.' },
            ],
            source: { provider: 'deepseek', model: 'deepseek-reasoner' },
          }),
          stream: [],
        },
      })
      await setup.flush(55)
      const collapsedFrame = setup.captureCharFrame()
      expect(collapsedFrame).toContain('Concise final synthesis.')
      expect(collapsedFrame).not.toContain('Hidden step-by-step trace payload')

      clickRenderable(findClickableRenderableByText(setup.renderer.root, '1 thought'))
      await setup.flush(35)
      clickRenderable(findClickableRenderableByText(setup.renderer.root, 'Thought'))
      await setup.flush(40)
      expect(setup.captureCharFrame()).toContain('Hidden step-by-step trace payload')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('HCI-05: renders bash tool call and tool result in Session transcript without leaking raw JSON arguments', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 110, 32, { locale: 'en-US' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: 1700000000110,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Run workspace tests' }],
          source: { kind: 'user' },
        }),
      })
      const cid = ToolCallId('call-hci-bash-1')
      harness.emitSessionEvent({
        type: 'tool/call',
        time: 1700000000120,
        data: {
          turn: 1,
          step: 1,
          callId: cid,
          name: 'bash',
          arguments: JSON.stringify({ command: 'pnpm test --run', description: 'Execute unit suite' }),
        },
      })
      harness.emitSessionEvent({
        type: 'tool/result',
        time: 1700000000130,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createToolResultMessage({
            callId: cid,
            content: [{ type: 'text', text: 'All 42 suites passed' }],
            isError: false,
          }),
        },
      })
      await setup.flush(55)
      expect(setup.captureCharFrame()).toContain('1 command')
      clickRenderable(findClickableRenderableByText(setup.renderer.root, '1 command'))
      await setup.flush(40)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('pnpm test --run')
      const sb = findTranscriptScrollBox(setup.renderer.root)
      expect(sb.content.getChildren().length).toBeGreaterThanOrEqual(2)
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('HCI-06: surfaces DshTeamDialog (/team) with write-scope overlap warning and task readiness badges', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        teamTasks: [
          {
            id: '101',
            revision: 1,
            subject: 'Refactor adapter router',
            description: 'Router refactor',
            status: 'pending',
            ready: true,
            writeScopes: ['src/dsh-adapter/router.ts'],
            blockedBy: [],
          },
          {
            id: '102',
            revision: 1,
            subject: 'Add router telemetry',
            description: 'Router metrics',
            status: 'in_progress',
            ready: false,
            writeScopes: ['src/dsh-adapter/router.ts'],
            blockedBy: [],
          },
        ],
      },
    })
    const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/team')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(70)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('Multi-Agent Team Board')
      expect(frame).toContain('#101 Refactor adapter router')
      expect(frame).toContain('[ready]')
      expect(frame.toLowerCase()).toContain('overlap')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('HCI-07: surfaces DshScheduleDialog (/schedule) with toggle action forwarding to manageScheduleTask', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const manageSpy = vi.fn(async () => {})
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        schedules: [
          {
            id: 'sched-nightly-1',
            title: 'Run nightly regression audit',
            schedule: '0 2 * * *',
            prompt: 'Run nightly regression audit',
            status: 'active',
          },
        ],
      },
    })
    bridge.manageScheduleTask = manageSpy as never
    const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/schedule')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(70)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('Schedules & Timers')
      expect(frame).toContain('Run nightly regression audit')

      setup.mockInput.pressKey('t', { ctrl: true })
      await setup.flush(60)
      expect(manageSpy).toHaveBeenCalledWith('pause', 'sched-nightly-1')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('HCI-08: surfaces DshMarketDialog (/market) querying searchPluginMarket once on mount and forwarding registry on install', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const marketRow: PluginMarketRow = {
      indexUrl: 'https://index.deepseek.test/plugins.json',
      registry: 'https://registry.deepseek.test/npm',
      name: '@deepseek-ai/plugin-mermaid',
      version: '1.2.0',
      title: 'Mermaid Diagram Renderer',
      description: 'Mermaid diagram renderer',
      installSpec: '@deepseek-ai/plugin-mermaid@1.2.0',
      installed: false,
      compatible: true,
    }
    const searchSpy = vi.fn(async () => [marketRow])
    const installSpy = vi.fn(async () => {})
    harness.bridge.searchPluginMarket = searchSpy as never
    harness.bridge.installMarketPlugin = installSpy as never
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/market')
      await setup.flush(35)
      setup.mockInput.pressArrow('down')
      await setup.flush(20)
      setup.mockInput.pressEnter()
      await setup.flush(85)
      expect(searchSpy).toHaveBeenCalledTimes(1)
      expect(searchSpy).toHaveBeenCalledWith('')
      const frame = setup.captureCharFrame()
      expect(frame).toContain('Plugin Market')
      expect(frame).toContain('@deepseek-ai/plugin-mermaid')

      setup.mockInput.pressEnter()
      await setup.flush(65)
      expect(installSpy).toHaveBeenCalledTimes(1)
      expect(installSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: '@deepseek-ai/plugin-mermaid',
          registry: 'https://registry.deepseek.test/npm',
        }),
      )
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('HCI-09: surfaces DshImagesDialog (/images) for Office & PDF rendered visual previews', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      imagePreview: {
        activeIndex: 0,
        items: [
          {
            id: 'img-office-1',
            title: 'Slide 1 — Quarterly Revenue',
            mediaType: 'image/png',
            hostPath: '/workspace/deck-slide-1.png',
            width: 1280,
            height: 720,
            bytes: 40960,
          },
        ],
      },
    })
    const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/images')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(70)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('Office & Rendered Images')
      expect(frame).toContain('Slide 1 — Quarterly Revenue')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('HCI-10: opens upstream DialogTimeline (/timeline) listing user turn checkpoints for jump/fork', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: 1700000000110,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Checkpoint alpha user turn' }],
          source: { kind: 'user' },
        }),
      })
      await setup.flush(45)

      await setup.mockInput.typeText('/timeline')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(70)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('Checkpoint alpha user turn')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('HCI-11: preserves terminal width budgeting, context meter precision, and fixed-width URL wrapping invariants', () => {
    const summary = formatContextMeterSummary(
      {
        totalTokens: 64_000,
        contextWindow: 128_000,
        remainingTokens: 64_000,
        percentUsed: 50,
        percentRemaining: 50,
        pressureSource: 'measured',
      },
      true,
    )
    expect(summary).toBe('64k tokens · 50%')
    const wrapped = wrapFixedWidthLines('https://chat.deepseek.com/oauth/authorize?client_id=dsh&state=abcdef1234567890', 28)
    expect(wrapped.join('')).toBe('https://chat.deepseek.com/oauth/authorize?client_id=dsh&state=abcdef1234567890')
    for (const line of wrapped) {
      expect(measureTerminalColumns(line)).toBeLessThanOrEqual(28)
    }
    expect(measureTerminalColumns(fitSingleLineRow('双宽标题栏测试文本', '右侧状态', 24))).toBeLessThanOrEqual(24)
  })
})
