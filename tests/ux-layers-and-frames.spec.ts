import fs from 'node:fs'
import path from 'node:path'
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { describe, expect, it, vi } from 'vitest'
import {
  createRealBridgeHarness,
  findTranscriptScrollBox,
  mountHeadlessApp,
  PACKAGE_ROOT,
  withBridgeStateOverrides,
} from './helpers/v071-harness.ts'

describe('Authentic Upstream OpenCode TUI UX Layers, Frames & DSH Plugin Surfaces', () => {
  it('L0-01: boots on Home route with 4-row OpenCode wordmark and prompt shortcuts when transcript is empty', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 110, 32, { locale: 'en-US' }, { route: 'home' })
    try {
      const frame = setup.captureCharFrame()
      expect(frame).toContain('█▀▀█')
      expect(frame).toContain('ctrl+p commands')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L0-02: renders user, assistant, and bash tool items inside Session ScrollBoxRenderable', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 110, 32, { locale: 'en-US' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: 1700000000110,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Inspect workspace git status' }],
          source: { kind: 'user' },
        }),
      })
      const callId = ToolCallId('call-ux-1')
      harness.emitSessionEvent({
        type: 'tool/call',
        time: 1700000000120,
        data: { turn: 1, step: 1, callId, name: 'bash', arguments: '{"command":"git status -sb"}' },
      })
      harness.emitSessionEvent({
        type: 'tool/result',
        time: 1700000000130,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createToolResultMessage({
            callId,
            content: [{ type: 'text', text: '## main' }],
            isError: false,
          }),
        },
      })
      harness.emitSessionEvent({
        type: 'assistant/message',
        time: 1700000000140,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 2,
          message: createAssistantMessage({
            content: [{ type: 'text', text: 'Working tree is clean on main.' }],
            source: { provider: 'deepseek', model: 'deepseek-reasoner' },
          }),
          stream: [],
        },
      })
      await setup.flush(60)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('Inspect workspace git status')
      expect(frame).toContain('Working tree is clean on main.')
      expect(findTranscriptScrollBox(setup.renderer.root).content.getChildren().length).toBeGreaterThanOrEqual(2)
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L0-03: shows right Sidebar automatically at 132x36 (> 120 cols) and collapses automatically at 120x36, 100x30, and 80x24', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        mcpServers: [{ name: 'filesystem-mcp', configured: true, state: 'connected' }],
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
          content: [{ type: 'text', text: 'Sidebar width boundary check' }],
          source: { kind: 'user' },
        }),
      })
      await setup.flush(55)
      expect(setup.captureCharFrame()).toContain('filesystem-mcp')

      for (const [w, h] of [
        [120, 36],
        [100, 30],
        [80, 24],
      ] as const) {
        setup.resize(w, h)
        await setup.flush(45)
        expect(setup.captureCharFrame()).not.toContain('filesystem-mcp')
      }
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L0-04: toggles right Sidebar on narrow 100x30 viewport via Ctrl+X b leader chord', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        mcpServers: [{ name: 'sqlite-mcp', configured: true, state: 'connected' }],
      },
    })
    const setup = await mountHeadlessApp(bridge, 100, 30, { locale: 'en-US' })
    try {
      expect(setup.captureCharFrame()).not.toContain('sqlite-mcp')
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush(25)
      setup.mockInput.pressKey('b')
      await setup.flush(55)
      expect(setup.captureCharFrame()).toContain('sqlite-mcp')

      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush(25)
      setup.mockInput.pressKey('b')
      await setup.flush(55)
      expect(setup.captureCharFrame()).not.toContain('sqlite-mcp')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L0-05: renders DSH sidebar section with active Goal, Team tasks, and Schedules at 136x38', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        activeGoal: {
          id: 'g-sidebar-1',
          revision: 1,
          objective: 'Ship 1:1 OpenCode TUI parity',
          phase: 'active',
          status: 'active',
        },
        teamTasks: [
          {
            id: '7',
            revision: 1,
            subject: 'Verify sidebar widgets',
            description: '',
            status: 'pending',
            ready: true,
            writeScopes: [],
            blockedBy: [],
          },
        ],
        schedules: [
          {
            id: 'sc-1',
            title: 'Check CI health',
            schedule: '*/15 * * * *',
            prompt: 'Check CI health',
            status: 'active',
          },
        ],
      },
    })
    const setup = await mountHeadlessApp(bridge, 136, 38, { locale: 'en-US' })
    try {
      await setup.flush(80)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('DSH')
      expect(frame).toContain('Goal: Ship')
      expect(frame).toContain('#7 Verify sidebar widgets')
      expect(frame).toContain('Check CI health')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L1-06: approves PermissionPrompt on Enter (Allow once) and rejects second request on Escape (Denied)', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const decisions: string[] = []
    const origResolve = harness.bridge.resolveApproval.bind(harness.bridge)
    harness.bridge.resolveApproval = ((id: string, dec: 'allowed-once' | 'allowed-always' | 'denied', extra?: unknown) => {
      decisions.push(dec)
      return (origResolve as (a: string, b: string, c?: unknown) => void)(id, dec, extra)
    }) as typeof harness.bridge.resolveApproval

    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      const agents = harness.ctx.get('agents' as never) as unknown as { get: () => { ctx: { emit: (n: string, r: unknown) => void } } }
      const activeAgent = agents.get()

      const a1 = new AbortController()
      activeAgent.ctx.emit('approval/request', {
        agent: activeAgent,
        toolName: 'bash',
        reason: 'Apply migration 001',
        signal: a1.signal,
      })
      await setup.flush(60)
      expect(setup.captureCharFrame()).toContain('Apply migration 001')
      setup.mockInput.pressEnter()
      await setup.flush(60)
      a1.abort()

      const a2 = new AbortController()
      activeAgent.ctx.emit('approval/request', {
        agent: activeAgent,
        toolName: 'bash',
        reason: 'Drop staging table',
        signal: a2.signal,
      })
      await setup.flush(60)
      expect(setup.captureCharFrame()).toContain('Drop staging table')
      setup.mockInput.pressEscape()
      await setup.flush(60)
      a2.abort()

      expect(decisions).toEqual(['allowed-once', 'rejected'])
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L1-07: answers single-select FormPrompt via keyboard navigation and submits selected option', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    let captured: unknown
    const orig = harness.bridge.resolveUserQuestion.bind(harness.bridge)
    harness.bridge.resolveUserQuestion = ((id: string, ans: Parameters<typeof orig>[1]) => {
      captured = ans
      orig(id, ans)
    }) as typeof harness.bridge.resolveUserQuestion

    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      const abort = new AbortController()
      const agents = harness.ctx.get('agents' as never) as unknown as { get: () => { ctx: { emit: (n: string, r: unknown) => void } } }
      agents.get().ctx.emit('user-questions/request', {
        questions: [
          {
            id: 'q-fmt',
            header: 'Format',
            question: 'Choose report format',
            detail: 'Choose report format',
            options: [
              { label: 'PDF', description: 'Portable document' },
              { label: 'XLSX', description: 'Spreadsheet workbook' },
            ],
          },
        ],
        signal: abort.signal,
      })
      await setup.flush(65)
      expect(setup.captureCharFrame()).toContain('Choose report format')
      setup.mockInput.pressArrow('down')
      await setup.flush(25)
      setup.mockInput.pressEnter()
      await setup.flush(65)
      expect(captured).toEqual({
        answers: [{ id: 'q-fmt', selected: ['XLSX'] }],
      })
      abort.abort()
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L1-08: renders Plan Review FormPrompt with Approve & Execute and Request Changes actions', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      const abort = new AbortController()
      const agents = harness.ctx.get('agents' as never) as unknown as { get: () => { ctx: { emit: (n: string, r: unknown) => void } } }
      agents.get().ctx.emit('user-questions/request', {
        questions: [
          {
            id: 'plan-review',
            header: 'Implementation Plan',
            question: '1. Update router\n2. Run typecheck',
            detail: '1. Update router\n2. Run typecheck',
            intent: { kind: 'plan-review', approve: 'Approve & Execute' },
          },
        ],
        signal: abort.signal,
      })
      await setup.flush(65)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('Approve & Execute')
      expect(frame).toContain('Request Changes')
      abort.abort()
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-09: opens Ctrl+P Command Palette, filters commands, and dismisses cleanly on Escape', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      setup.mockInput.pressKey('p', { ctrl: true })
      await setup.flush(50)
      expect(setup.captureCharFrame()).toContain('Search commands')
      await setup.mockInput.typeText('Switch theme')
      await setup.flush(35)
      expect(setup.captureCharFrame()).toContain('Switch theme')
      setup.mockInput.pressEscape()
      await setup.flush(40)
      expect(setup.captureCharFrame()).not.toContain('Search commands')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-10: opens DialogSessionList via Ctrl+X l (/sessions) and displays active session', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush(25)
      setup.mockInput.pressKey('l')
      await setup.flush(60)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('V071 Session')
      setup.mockInput.pressEscape()
      await setup.flush(40)
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-11: opens DialogModel via Ctrl+X m (/models) and displays DeepSeek Reasoner', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush(25)
      setup.mockInput.pressKey('m')
      await setup.flush(60)
      expect(setup.captureCharFrame()).toContain('DeepSeek Reasoner')
      setup.mockInput.pressEscape()
      await setup.flush(40)
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-12: opens DialogThemeList via Ctrl+X t (/themes) and filters to tokyonight', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/themes')
      await setup.flush(35)
      setup.mockInput.pressEnter()
      await setup.flush(60)
      await setup.mockInput.typeText('tokyo')
      await setup.flush(35)
      expect(setup.captureCharFrame().toLowerCase()).toContain('tokyonight')
      setup.mockInput.pressEscape()
      await setup.flush(40)
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-13: opens DialogStatus via Ctrl+X s (/status) and closes cleanly on Escape', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush(25)
      setup.mockInput.pressKey('s')
      await setup.flush(60)
      expect(setup.captureCharFrame()).toContain('Status')
      setup.mockInput.pressEscape()
      await setup.flush(40)
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-14: opens DshPermissionDialog via /permission and switches permission preset', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const permSpy = vi.fn(async () => {})
    harness.bridge.setPermissionPreset = permSpy as never
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/permission')
      await setup.flush(35)
      setup.mockInput.pressArrow('down')
      await setup.flush(20)
      setup.mockInput.pressEnter()
      await setup.flush(65)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('Permission Mode')
      expect(frame).toContain('Accept Edits')
      setup.mockInput.pressArrow('down')
      await setup.flush(25)
      setup.mockInput.pressEnter()
      await setup.flush(55)
      expect(permSpy).toHaveBeenCalledTimes(1)
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-15: opens DshPresetDialog via /preset and displays Turn-1 lock badge once conversation has started', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      availablePresets: ['default', 'researcher'],
      presetLocked: true,
    })
    const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/preset')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(65)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('Agent Presets')
      expect(frame).toContain('Locked after Turn 1')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-16: opens DshFeedbackDialog via /rate and forwards helpful vote with optional note (<= 8192 UTF-8 byte cap)', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const feedbackSpy = vi.fn(async () => {})
    harness.bridge.submitMessageFeedback = feedbackSpy as never
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/rate')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(60)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('Rate Latest Response')
      expect(frame).toContain('Helpful')
      expect(frame).toContain('Unhelpful')

      setup.mockInput.pressEnter()
      await setup.flush(55)
      expect(setup.captureCharFrame()).toContain('8192')
      await setup.mockInput.typeText('Accurate tool execution')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(60)
      expect(feedbackSpy).toHaveBeenCalledWith('up', 'Accurate tool execution')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-17: opens DialogSkill via /skills and lists configured skills from catalog', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        skills: [{ name: 'docx-report', description: 'Generate Word briefings', source: 'workspace' }],
      },
    })
    const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/skills')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(65)
      expect(setup.captureCharFrame()).toContain('docx-report')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-18: triggers slash command autocomplete and dismisses popup on 1st Escape without interrupting running turn', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const cancelSpy = vi.spyOn(harness.bridge, 'cancelActiveTurn')
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      harness.setAgentStatus('running')
      await setup.flush(40)
      await setup.mockInput.typeText('/co')
      await setup.flush(40)
      expect(setup.captureCharFrame()).toContain('/compact')

      setup.mockInput.pressEscape()
      await setup.flush(40)
      expect(cancelSpy).not.toHaveBeenCalled()
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-19: cycles primary agent between Build and Plan via Shift+Tab', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      expect(setup.captureCharFrame()).toContain('Build')
      setup.mockInput.pressTab({ shift: true })
      await setup.flush(50)
      expect(setup.captureCharFrame()).toContain('Plan')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-20: opens DialogIntegration via /account and displays DeepSeek API key provider', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/account')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(65)
      expect(setup.captureCharFrame()).toContain('DeepSeek API')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-21: opens DialogMcp via /mcps and displays connected and failed MCP servers', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        mcpServers: [
          { name: 'github-mcp', configured: true, state: 'connected' },
          { name: 'broken-mcp', configured: true, state: 'failed', lastError: 'Connection refused' },
        ],
      },
    })
    const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/mcps')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(65)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('github-mcp')
      expect(frame).toContain('broken-mcp')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-22: maintains strict column bounds across 80x24, 100x30, and 132x36 viewports', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 80, 24, { locale: 'en-US' })
    try {
      for (const [w, h] of [
        [80, 24],
        [100, 30],
        [132, 36],
      ] as const) {
        setup.resize(w, h)
        await setup.flush(40)
        for (const row of setup.captureCharFrame().split('\n')) {
          expect(row.length).toBeLessThanOrEqual(w)
        }
      }
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('FLUID-14: keeps DSH-owned source prose (excluding vendored src/upstream/) and README.md free of exclamation-mark hype', () => {
    const proseExclamationViolations: string[] = []
    const readmeLines = fs.readFileSync(path.join(PACKAGE_ROOT, 'README.md'), 'utf8').split('\n')
    let inFence = false
    readmeLines.forEach((line, idx) => {
      if (line.trimStart().startsWith('```')) {
        inFence = !inFence
        return
      }
      if (inFence) return
      const stripped = line.replace(/`[^`]*`/gu, '').replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
      if (/[A-Za-z\u4e00-\u9fff]!/u.test(stripped)) {
        proseExclamationViolations.push(`README.md:${idx + 1}: ${line.trim()}`)
      }
    })

    const walkDshOwnedSrc = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === 'upstream') continue
          walkDshOwnedSrc(full)
        } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
          const lines = fs.readFileSync(full, 'utf8').split('\n')
          lines.forEach((line, idx) => {
            const stringMatches = line.match(/(['"])(?:(?!\1)[^\\]|\\.)*\1/gu) ?? []
            for (const lit of stringMatches) {
              if (/[A-Za-z]{3,}!(?:\s|['"])/u.test(lit) && !lit.includes('!important') && !lit.includes('!/')) {
                proseExclamationViolations.push(`${path.relative(PACKAGE_ROOT, full)}:${idx + 1}: ${lit}`)
              }
            }
          })
        }
      }
    }
    walkDshOwnedSrc(path.join(PACKAGE_ROOT, 'src'))
    expect(proseExclamationViolations).toEqual([])
  })
})
