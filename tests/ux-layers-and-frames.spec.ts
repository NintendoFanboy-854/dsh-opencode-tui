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

async function flushUntil(
  setup: Awaited<ReturnType<typeof mountHeadlessApp>>,
  predicate: (frame: string) => boolean,
  timeoutMs = 2500,
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  let frame = setup.captureCharFrame()
  if (predicate(frame)) return frame
  while (Date.now() < deadline) {
    await setup.flush(30)
    frame = setup.captureCharFrame()
    if (predicate(frame)) return frame
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for rendered frame:\n${frame}`)
}

describe('Authentic Upstream OpenCode TUI UX Layers, Frames & DSH Plugin Surfaces', () => {
  it('L0-01: boots on Home route with DeepSeek half-block pixel wordmark and Chinese prompt shortcuts when transcript is empty', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 110, 32, { locale: 'zh-CN' }, { route: 'home' })
    try {
      const frame = await flushUntil(
        setup,
        (f) => f.includes('█▀▀▄ █▀▀▀ █▀▀▀ █▀▀▄') && f.includes('ctrl+p 命令面板'),
      )
      expect(frame).toContain('█▀▀▄ █▀▀▀ █▀▀▀ █▀▀▄')
      expect(frame).toContain('▄▀▀▀ █▀▀▀ █▀▀▀ █ ▄▀')
      expect(frame).toContain('shift+tab 切换代理')
      expect(frame).toContain('ctrl+p 命令面板')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L0-02: renders user, assistant, and bash tool items inside Session ScrollBoxRenderable', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 110, 32, { locale: 'zh-CN' })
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
      const frame = await flushUntil(
        setup,
        (f) => f.includes('Inspect workspace git status') && f.includes('Working tree is clean on main.'),
      )
      expect(frame).toContain('Inspect workspace git status')
      expect(frame).toContain('Working tree is clean on main.')
      expect(findTranscriptScrollBox(setup.renderer.root).content.getChildren().length).toBeGreaterThanOrEqual(2)
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L0-03: shows right Sidebar automatically at 132x36 (> 120 cols) and collapses automatically at 120x36, 100x30, and 80x24', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        mcpServers: [{ name: 'filesystem-mcp', configured: true, state: 'connected' }],
      },
    })
    const setup = await mountHeadlessApp(bridge, 132, 36, { locale: 'zh-CN' })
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
      const wideFrame = await flushUntil(setup, (f) => f.includes('filesystem-mcp'))
      expect(wideFrame).toContain('filesystem-mcp')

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
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        mcpServers: [{ name: 'sqlite-mcp', configured: true, state: 'connected' }],
      },
    })
    const setup = await mountHeadlessApp(bridge, 100, 30, { locale: 'zh-CN' })
    try {
      expect(setup.captureCharFrame()).not.toContain('sqlite-mcp')
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush(25)
      setup.mockInput.pressKey('b')
      const openedFrame = await flushUntil(setup, (f) => f.includes('sqlite-mcp'))
      expect(openedFrame).toContain('sqlite-mcp')

      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush(25)
      setup.mockInput.pressKey('b')
      const closedFrame = await flushUntil(setup, (f) => !f.includes('sqlite-mcp'))
      expect(closedFrame).not.toContain('sqlite-mcp')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L0-05: renders DSH sidebar section with active Goal, Team tasks, and Schedules at 136x38', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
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
    const setup = await mountHeadlessApp(bridge, 136, 38, { locale: 'zh-CN' })
    try {
      const frame = await flushUntil(
        setup,
        (f) => f.includes('协作与任务') && f.includes('目标: Ship'),
      )
      expect(frame).toContain('协作与任务')
      expect(frame).toContain('目标: Ship')
      expect(frame).toContain('#7 Verify sidebar widgets')
      expect(frame).toContain('Check CI')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L1-06: approves PermissionPrompt on Enter (Allow once) and rejects second request on Escape (Denied)', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const decisions: string[] = []
    const origResolve = harness.bridge.resolveApproval.bind(harness.bridge)
    harness.bridge.resolveApproval = ((id: string, dec: 'allowed-once' | 'allowed-always' | 'denied', extra?: unknown) => {
      decisions.push(dec)
      return (origResolve as (a: string, b: string, c?: unknown) => void)(id, dec, extra)
    }) as typeof harness.bridge.resolveApproval

    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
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
      const f1 = await flushUntil(setup, (f) => f.includes('Apply migration 001'))
      expect(f1).toContain('Apply migration 001')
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
      const f2 = await flushUntil(setup, (f) => f.includes('Drop staging table'))
      expect(f2).toContain('Drop staging table')
      setup.mockInput.pressEscape()
      await setup.flush(60)
      a2.abort()

      expect(decisions).toEqual(['allowed-once', 'rejected'])
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L1-07: answers single-select FormPrompt via keyboard navigation and submits selected option', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    let captured: unknown
    const orig = harness.bridge.resolveUserQuestion.bind(harness.bridge)
    harness.bridge.resolveUserQuestion = ((id: string, ans: Parameters<typeof orig>[1]) => {
      captured = ans
      orig(id, ans)
    }) as typeof harness.bridge.resolveUserQuestion

    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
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
      const qFrame = await flushUntil(setup, (f) => f.includes('Choose report format'))
      expect(qFrame).toContain('Choose report format')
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

  it('L1-08: renders Plan Review FormPrompt with Chinese approve and revise actions', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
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
      const frame = await flushUntil(setup, (f) => f.includes('批准并执行'))
      expect(frame).toContain('计划审批')
      expect(frame).toContain('批准并执行')
      expect(frame).toContain('退回修改')
      abort.abort()
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-09: opens Ctrl+P Command Palette, filters commands, and dismisses cleanly on Escape', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
    try {
      setup.mockInput.pressKey('p', { ctrl: true })
      const opened = await flushUntil(setup, (f) => f.includes('输入命令或功能名称搜索'))
      expect(opened).toContain('输入命令或功能名称搜索')
      await setup.mockInput.typeText('theme')
      const filtered = await flushUntil(setup, (f) => f.includes('切换主题配色'))
      expect(filtered).toContain('切换主题配色')
      setup.mockInput.pressEscape()
      const closed = await flushUntil(setup, (f) => !f.includes('输入命令或功能名称搜索') && !f.includes('切换主题配色'))
      expect(closed).not.toContain('输入命令或功能名称搜索')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-10: opens DialogSessionList via Ctrl+X l (/sessions) and displays active session', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
    try {
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush(25)
      setup.mockInput.pressKey('l')
      const frame = await flushUntil(
        setup,
        (f) => f.includes('会话标题或对话内容') && f.includes('V071 Session'),
      )
      expect(frame).toContain('会话标题或对话内容')
      expect(frame).toContain('重命名')
      expect(frame).toContain('V071 Session')
      setup.mockInput.pressEscape()
      const closed = await flushUntil(setup, (f) => !f.includes('会话标题或对话内容'))
      expect(closed).not.toContain('会话标题或对话内容')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-11: opens DialogModel via Ctrl+X m (/models) and displays DeepSeek Reasoner', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
    try {
      await flushUntil(setup, (f) => f.includes('DeepSeek Reasoner'))
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush(25)
      setup.mockInput.pressKey('m')
      const frame = await flushUntil(
        setup,
        (f) => f.includes('搜索模型或提供商') && f.includes('DeepSeek Reasoner'),
      )
      expect(frame).toContain('搜索模型或提供商')
      expect(frame).toContain('配置密钥')
      expect(frame).toContain('DeepSeek Reasoner')
      setup.mockInput.pressEscape()
      const closed = await flushUntil(setup, (f) => !f.includes('搜索模型或提供商'))
      expect(closed).not.toContain('搜索模型或提供商')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-12: opens DialogThemeList via /themes and filters to tokyonight', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
    try {
      await flushUntil(setup, (f) => f.includes('工作区写入'))
      await setup.mockInput.typeText('/themes')
      await flushUntil(setup, (f) => f.includes('/themes') && f.includes('切换主题配色'))
      setup.mockInput.pressEnter()
      await flushUntil(setup, (f) => f.includes('搜索主题'))
      await setup.mockInput.typeText('tokyo')
      const frame = await flushUntil(setup, (f) => f.toLowerCase().includes('tokyonight'))
      expect(frame.toLowerCase()).toContain('tokyonight')
      setup.mockInput.pressEscape()
      const closed = await flushUntil(setup, (f) => !f.includes('搜索主题'))
      expect(closed).not.toContain('搜索主题')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-13: opens DialogStatus via Ctrl+X s (/status) and closes cleanly on Escape', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
    try {
      setup.mockInput.pressKey('x', { ctrl: true })
      await setup.flush(25)
      setup.mockInput.pressKey('s')
      const frame = await flushUntil(setup, (f) => f.includes('系统状态与运行诊断'))
      expect(frame).toContain('系统状态与运行诊断')
      setup.mockInput.pressEscape()
      const closed = await flushUntil(setup, (f) => !f.includes('系统状态与运行诊断'))
      expect(closed).not.toContain('系统状态与运行诊断')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-14: opens DshPermissionDialog via /permission and switches permission preset', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const permSpy = vi.fn(async () => {})
    harness.bridge.setPermissionPreset = permSpy as never
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
    try {
      await flushUntil(setup, (f) => f.includes('工作区写入'))
      await setup.mockInput.typeText('/permission')
      const acFrame = await flushUntil(
        setup,
        (f) => f.includes('/permission') && f.includes('切换文件编辑与终端命令执行审批策略'),
      )
      expect(acFrame).toContain('切换文件编辑与终端命令执行审批策略')
      setup.mockInput.pressEnter()
      const frame = await flushUntil(
        setup,
        (f) => f.includes('筛选权限审批模式') && f.includes('工作区写入') && f.includes('完全访问') && f.includes('只读'),
      )
      expect(frame).toContain('权限审批模式')
      expect(frame).toContain('只读')
      expect(frame).toContain('工作区写入')
      expect(frame).toContain('完全访问')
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
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      availablePresets: ['default', 'researcher'],
      presetLocked: true,
    })
    const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'zh-CN' })
    try {
      await flushUntil(setup, (f) => f.includes('工作区写入'))
      await setup.mockInput.typeText('/preset')
      const acFrame = await flushUntil(
        setup,
        (f) => f.includes('/preset') && f.includes('在会话首轮对话前选择代理角色预设'),
      )
      expect(acFrame).toContain('在会话首轮对话前选择代理角色预设')
      setup.mockInput.pressEnter()
      const frame = await flushUntil(
        setup,
        (f) => f.includes('代理预设') && f.includes('首轮对话后已锁定'),
      )
      expect(frame).toContain('代理预设')
      expect(frame).toContain('首轮对话后已锁定')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-16: opens DshFeedbackDialog via /rate and forwards helpful vote with optional note (<= 8192 UTF-8 byte cap)', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const feedbackSpy = vi.fn(async () => {})
    harness.bridge.submitMessageFeedback = feedbackSpy as never
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
    try {
      await flushUntil(setup, (f) => f.includes('工作区写入'))
      await setup.mockInput.typeText('/rate')
      const acFrame = await flushUntil(
        setup,
        (f) => f.includes('/rate') && f.includes('对最近一条助手回复提交评价与补充备注'),
      )
      expect(acFrame).toContain('对最近一条助手回复提交评价与补充备注')
      setup.mockInput.pressEnter()
      const frame = await flushUntil(
        setup,
        (f) => f.includes('评价最近一条回复') && f.includes('有帮助'),
      )
      expect(frame).toContain('评价最近一条回复')
      expect(frame).toContain('有帮助')
      expect(frame).toContain('需改进')

      setup.mockInput.pressEnter()
      const noteFrame = await flushUntil(setup, (f) => f.includes('8192'))
      expect(noteFrame).toContain('8192')
      await setup.mockInput.typeText('Accurate tool execution')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await flushUntil(setup, (f) => !f.includes('评价最近回复：有帮助'))
      expect(feedbackSpy).toHaveBeenCalledWith('up', 'Accurate tool execution')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-17: opens DialogSkill via /skills and lists configured skills from catalog', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        skills: [{ name: 'docx-report', description: 'Generate Word briefings', source: 'workspace' }],
      },
    })
    const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'zh-CN' })
    try {
      await flushUntil(setup, (f) => f.includes('工作区写入'))
      await setup.mockInput.typeText('/skills')
      const acFrame = await flushUntil(setup, (f) => f.includes('/skills') && f.includes('技能目录'))
      expect(acFrame).toContain('技能目录')
      setup.mockInput.pressEnter()
      const frame = await flushUntil(setup, (f) => f.includes('docx-report'))
      expect(frame).toContain('docx-report')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-18: triggers slash command autocomplete and dismisses popup on 1st Escape without interrupting running turn', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const cancelSpy = vi.spyOn(harness.bridge, 'cancelActiveTurn')
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
    try {
      await flushUntil(setup, (f) => f.includes('工作区写入'))
      harness.setAgentStatus('running')
      await setup.flush(40)
      await setup.mockInput.typeText('/co')
      const popupFrame = await flushUntil(setup, (f) => f.includes('/compact'))
      expect(popupFrame).toContain('/compact')

      setup.mockInput.pressEscape()
      await flushUntil(setup, (f) => !f.includes('/compact'))
      expect(cancelSpy).not.toHaveBeenCalled()
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-19: cycles primary agent between 工作区写入 and 计划模式 via Shift+Tab', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
    try {
      const initialFrame = await flushUntil(setup, (f) => f.includes('工作区写入'))
      expect(initialFrame).toContain('工作区写入')
      setup.mockInput.pressTab({ shift: true })
      const planFrame = await flushUntil(setup, (f) => f.includes('计划模式'))
      expect(planFrame).toContain('计划模式')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-20: opens DialogIntegration via /account and displays DeepSeek API key provider', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'zh-CN' })
    try {
      await flushUntil(setup, (f) => f.includes('工作区写入'))
      await setup.mockInput.typeText('/account')
      const acFrame = await flushUntil(setup, (f) => f.includes('/account') && f.includes('账号登录与 API 密钥'))
      expect(acFrame).toContain('账号登录与 API 密钥')
      setup.mockInput.pressEnter()
      const frame = await flushUntil(
        setup,
        (f) => f.includes('搜索账号或提供商') && f.includes('DeepSeek 官方 API'),
      )
      expect(frame).toContain('搜索账号或提供商')
      expect(frame).toContain('DeepSeek 官方 API')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-21: opens DialogMcp via /mcps and displays connected and failed MCP servers', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const { bridge } = withBridgeStateOverrides(harness.bridge, {
      fleet: {
        mcpServers: [
          { name: 'github-mcp', configured: true, state: 'connected' },
          { name: 'broken-mcp', configured: true, state: 'failed', lastError: 'Connection refused' },
        ],
      },
    })
    const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'zh-CN' })
    try {
      await flushUntil(setup, (f) => f.includes('工作区写入'))
      await setup.mockInput.typeText('/mcps')
      const acFrame = await flushUntil(setup, (f) => f.includes('/mcps') && f.includes('MCP 服务管理'))
      expect(acFrame).toContain('MCP 服务管理')
      setup.mockInput.pressEnter()
      const frame = await flushUntil(
        setup,
        (f) => f.includes('github-mcp') && f.includes('broken-mcp'),
      )
      expect(frame).toContain('github-mcp')
      expect(frame).toContain('broken-mcp')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('L2-22: maintains strict column bounds across 80x24, 100x30, and 132x36 viewports', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 80, 24, { locale: 'zh-CN' })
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
      if (/[A-Za-z\u4e00-\u9fff]!/u.test(stripped) || /\uff01/u.test(stripped)) {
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
            const relPath = path.relative(PACKAGE_ROOT, full)
            if (/\uff01/u.test(line)) {
              proseExclamationViolations.push(`${relPath}:${idx + 1}: ${line.trim()}`)
              return
            }
            const stringMatches = line.match(/(['"`])(?:(?!\1)[^\\]|\\.)*\1/gu) ?? []
            const jsxTextMatches = line.match(/>[^<{]+</gu) ?? []
            for (const lit of [...stringMatches, ...jsxTextMatches]) {
              if (
                /(?:[A-Za-z]{3,}|[\u4e00-\u9fff])!(?:\s|['"`<]|$)/u.test(lit)
                && !lit.includes('!important')
                && !lit.includes('!/')
              ) {
                proseExclamationViolations.push(`${relPath}:${idx + 1}: ${lit}`)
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
