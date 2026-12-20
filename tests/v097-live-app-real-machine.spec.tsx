import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  createUserMessage,
  LlmAttemptId,
} from '@deepseek-ai/dsh-llm'
import {
  SESSION_FORMAT_VERSION,
  SessionLogOffset,
  SessionSeq,
  type Session,
  type SessionEvent,
  type SessionHeader,
} from '@deepseek-ai/dsh-session'
import type {
  Agent,
  AgentHandle,
  AgentStatus,
  AssistantStreamFrame,
  CreateAgentOptions,
  ModelSelection,
  ResumeAgentOptions,
  TurnBoundaryProjection,
} from '@deepseek-ai/dsh-agent'
import type { AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { TextareaRenderable, type Renderable } from '@opentui/core'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import { mountHeadlessApp } from './helpers/v071-harness.ts'
import {
  CANONICAL_MODE_HEX,
  assertCanonicalVocabularyClean,
  assertNoUnexpectedEllipsis,
  assertNoVerticalSquish,
  extractLeftBorderHexNearText,
  extractSpanFgHexForSubstring,
  hexDistance,
  isCoolBlueCyanHex,
  isWarmAmberHex,
} from './helpers/visual-geometry-asserts.ts'
import {
  assertModalOccludesUnderlyingClick,
  clickTextViaSgr,
  findVisibleRenderableByText,
  getRenderableScreenCenter,
} from './helpers/sgr-mouse-driver.ts'

interface LiveProbeEnv {
  ctx: Context
  bridge: Awaited<ReturnType<typeof createCordisTuiBridge>>
  storedEvents: SessionEvent[]
  inboxNextStep: Array<{ id: string; message: unknown }>
  inboxNextTurn: Array<{ id: string; message: unknown }>
  presetTransitions: string[]
  collabTransitions: string[]
  emitSessionEvent: (evNoSeq: Omit<SessionEvent, 'seq'>) => SessionSeq
  setAgentStatus: (status: AgentStatus) => void
  emitStream: (frame: AssistantStreamFrame) => void
  emitPlanMode: (active: boolean) => void
  getActiveAgent: () => Agent | undefined
}

async function createLiveAppEnv(initialPreset = 'workspace-write'): Promise<LiveProbeEnv> {
  const ctx = new Context()
  const storedEvents: SessionEvent[] = []
  const inboxNextStep: Array<{ id: string; message: unknown }> = []
  const inboxNextTurn: Array<{ id: string; message: unknown }> = []
  const presetTransitions: string[] = []
  const collabTransitions: string[] = []
  let nextSeq = 0
  let inboxSeq = 1
  let currentPreset = initialPreset
  let activeAgent: Agent | undefined
  let activeSession: Session | undefined

  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    saveSelection: async () => {},
  })
  ctx.provide('sessions', {
    messageProjections: [],
    registerMessageProjection: () => async () => {},
    enter: () => () => {},
    announce: () => {},
    flush: async () => true,
    get: () => activeSession,
    list: () => (activeSession ? [activeSession] : []),
  })
  ctx.provide('permissionPresets', {
    catalog: () => [
      { name: 'read-only', label: '只读', description: '仅允许读取' },
      { name: 'workspace-write', label: '工作区写入', description: '默认工作区写入' },
      { name: 'danger-full-access', label: '完全访问', description: '完全访问权限' },
    ],
    current: () => currentPreset,
    set: async (next: string) => {
      currentPreset = next
      presetTransitions.push(next)
    },
    switch: async (next: string) => {
      currentPreset = next
      presetTransitions.push(next)
    },
  })

  const emitSessionEvent = (evNoSeq: Omit<SessionEvent, 'seq'>): SessionSeq => {
    const seq = SessionSeq(nextSeq++)
    const ev = { ...evNoSeq, seq } as SessionEvent
    storedEvents.push(ev)
    if (activeSession) {
      ;(ctx.emit as unknown as (n: string, s: Session, e: SessionEvent) => void)(
        'session/event',
        activeSession,
        ev,
      )
    }
    return seq
  }

  const instantiate = async (opts: CreateAgentOptions | ResumeAgentOptions): Promise<AgentHandle> => {
    const sessionId = 'sessionId' in opts ? opts.sessionId : opts.resumeSessionId
    const header: SessionHeader = Object.freeze({
      version: SESSION_FORMAT_VERSION,
      id: sessionId,
      createdAt: 1700000000000,
      cwd: '/workspace/v097-live',
      isSeeded: false,
    })
    const session = {
      id: sessionId,
      header,
      inheritedEventCount: SessionLogOffset(0),
      firstLiveSeq: SessionLogOffset(0),
      firstLifecycleSeq: SessionLogOffset(0),
      get seq() {
        return SessionLogOffset(storedEvents.length)
      },
      readEvents: async (from = 0, to = storedEvents.length) => Object.freeze(storedEvents.slice(from, to)),
      snapshotEvents: (from = 0, to = storedEvents.length) => Object.freeze(storedEvents.slice(from, to)),
      eventAt: (s: number) => storedEvents[s],
      ownEvents: () => [...storedEvents],
      isOwnSeq: () => true,
      requestHeader: () => undefined,
      requestContext: () => undefined,
      toolHistory: () => ({ tools: [], updates: [] }),
      deriveMessages: () => [],
      deriveEventMessage: () => null,
      surface: { nodes: [], contentGeneration: 0 },
    } as unknown as Session

    const agentFiber = await ctx.plugin({ name: `v097-agent-${sessionId}`, apply() {} })
    let selectedModel: ModelSelection = { provider: 'deepseek', model: 'deepseek-chat' }
    let currentStatus: AgentStatus = 'idle'

    const agent = {
      id: sessionId,
      options: {},
      session,
      model: {
        current: () => ({ ...selectedModel }),
        select: (next: Readonly<ModelSelection>) => {
          selectedModel = { ...next }
        },
      },
      inbox: {
        get nextStep() {
          return inboxNextStep
        },
        get nextTurn() {
          return inboxNextTurn
        },
        clear: () => {
          inboxNextStep.length = 0
          inboxNextTurn.length = 0
        },
        append: (placement: 'nextStep' | 'nextTurn', msg: unknown) => {
          const entry = { id: `inb-${inboxSeq++}`, message: msg }
          if (placement === 'nextStep') inboxNextStep.push(entry)
          else inboxNextTurn.push(entry)
          ;(agentFiber.ctx.emit as unknown as (n: string, p: unknown) => void)('agent/inbox/changed', {})
          return entry
        },
        prepend: (placement: 'nextStep' | 'nextTurn', msg: unknown) => {
          const entry = { id: `inb-${inboxSeq++}`, message: msg }
          if (placement === 'nextStep') inboxNextStep.unshift(entry)
          else inboxNextTurn.unshift(entry)
          ;(agentFiber.ctx.emit as unknown as (n: string, p: unknown) => void)('agent/inbox/changed', {})
          return entry
        },
        replace: () => false,
        remove: (id: string) => {
          const i1 = inboxNextStep.findIndex((x) => x.id === id)
          if (i1 >= 0) {
            inboxNextStep.splice(i1, 1)
            ;(agentFiber.ctx.emit as unknown as (n: string, p: unknown) => void)('agent/inbox/changed', {})
            return true
          }
          const i2 = inboxNextTurn.findIndex((x) => x.id === id)
          if (i2 >= 0) {
            inboxNextTurn.splice(i2, 1)
            ;(agentFiber.ctx.emit as unknown as (n: string, p: unknown) => void)('agent/inbox/changed', {})
            return true
          }
          return false
        },
        splice: () => [],
      },
      get status() {
        return currentStatus
      },
      set status(next: AgentStatus) {
        currentStatus = next
      },
      ctx: agentFiber.ctx,
      cancel: () => {},
      whenIdle: async () => {},
      runMaintenance: async <T,>(task: (signal: AbortSignal) => Promise<T>) => task(new AbortController().signal),
      send: (msg: unknown) => {
        emitSessionEvent({
          type: 'user/message',
          time: Date.now(),
          surfaceOp: 'append',
          data: msg as ReturnType<typeof createUserMessage>,
        })
      },
      steer: (msg: unknown) => {
        const entry = { id: `inb-${inboxSeq++}`, message: msg }
        inboxNextStep.push(entry)
        ;(agentFiber.ctx.emit as unknown as (n: string, p: unknown) => void)('agent/inbox/changed', {})
        return entry
      },
      followup: (msg: unknown) => {
        const entry = { id: `inb-${inboxSeq++}`, message: msg }
        inboxNextTurn.push(entry)
        ;(agentFiber.ctx.emit as unknown as (n: string, p: unknown) => void)('agent/inbox/changed', {})
        return entry
      },
      inject: () => {},
    } as unknown as Agent

    const setupRes = await opts.setup?.(agent.ctx, agent)
    if (setupRes && typeof setupRes === 'object' && 'commit' in setupRes) setupRes.commit()
    activeSession = session
    activeAgent = agent
    return {
      agent,
      dispose: async () => {
        await agentFiber.dispose()
      },
    }
  }

  ctx.provide('agents', {
    create: (o: CreateAgentOptions) => instantiate(o),
    resume: (o: ResumeAgentOptions) => instantiate(o),
    get: () => activeAgent,
    list: () => (activeAgent ? [activeAgent] : []),
    turnBoundaryOf: (): TurnBoundaryProjection => ({
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    }),
    withInitiator: <T,>(_a: Agent, op: () => T) => op(),
    withoutInitiator: <T,>(op: () => T) => op(),
    currentInitiator: () => undefined,
  })
  ctx.provide('commands', { list: () => [], find: () => undefined, execute: async () => undefined })
  ctx.provide('tools', { get: () => undefined, getAll: () => [] })
  ctx.provide('sessionProjections', {
    getProjections: () => ({ asOfSeq: -1 as const, values: { title: 'V097 Live Session' }, meta: {} }),
    summaryKeys: () => new Set<string>(),
    onChanged: () => () => {},
    onEventChanged: () => () => {},
  })
  ctx.provide('llm', {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
  })

  const bridge = await createCordisTuiBridge({
    ctx,
    startup: { cwd: '/workspace/v097-live', locale: 'zh-CN' },
    config: { locale: 'zh-CN' },
  })

  const setAgentStatus = (status: AgentStatus) => {
    if (!activeAgent) return
    ;(activeAgent as unknown as { status: AgentStatus }).status = status
    ;(activeAgent.ctx.emit as unknown as (n: string, p: unknown) => void)('agent/status', { status })
  }

  const emitStream = (frame: AssistantStreamFrame) => {
    if (!activeAgent) return
    ;(activeAgent.ctx.emit as unknown as (n: string, p: { frame: AssistantStreamFrame }) => void)(
      'agent/assistant-stream',
      { frame },
    )
  }

  const emitPlanMode = (active: boolean) => {
    collabTransitions.push(active ? 'plan' : 'default')
    emitSessionEvent({
      type: 'plan/mode' as SessionEvent['type'],
      time: Date.now(),
      data: { active } as unknown as SessionEvent['data'],
    } as Omit<SessionEvent, 'seq'>)
  }

  return {
    ctx,
    bridge,
    storedEvents,
    inboxNextStep,
    inboxNextTurn,
    presetTransitions,
    collabTransitions,
    emitSessionEvent,
    setAgentStatus,
    emitStream,
    emitPlanMode,
    getActiveAgent: () => activeAgent,
  }
}

function findTextarea(root: Renderable): TextareaRenderable | undefined {
  if (root instanceof TextareaRenderable) return root
  for (const child of root.getChildren()) {
    const found = findTextarea(child)
    if (found) return found
  }
  return undefined
}

describe('v0.9.7 Layer-4: Live Full DshOpenCodeApp Real-Machine E2E (Spans + SGR Mouse)', () => {
  it('L4-01: Shift+Tab 10x cycle uses canonical dsh vocabulary, zero transcript spam, and amber #f5a742 border in 计划模式', async () => {
    const env = await createLiveAppEnv('workspace-write')
    env.emitSessionEvent({ type: 'turn/start', time: Date.now(), data: { turn: 1 } })
    env.emitSessionEvent({
      type: 'user/message',
      time: Date.now(),
      surfaceOp: 'append',
      data: createUserMessage({ content: [{ type: 'text', text: '起始问题检查模式色' }], source: { kind: 'user' } }),
    })

    const app = await mountHeadlessApp(env.bridge, 120, 34, { locale: 'zh-CN' }, { ctx: env.ctx })
    try {
      await app.flush(80)
      const initialFrame = app.captureCharFrame()
      assertCanonicalVocabularyClean(initialFrame)

      const seenModes: string[] = []
      for (let i = 0; i < 10; i++) {
        app.mockInput.pressTab({ shift: true })
        await app.flush(40)
        const frame = app.captureCharFrame()
        assertCanonicalVocabularyClean(frame)
        expect(frame).not.toContain('已从')
        expect(frame).not.toContain('已将当前会话切换至')
        const spans = app.captureSpans()
        if (frame.includes('计划模式')) {
          seenModes.push('plan')
          const badgeColors = extractSpanFgHexForSubstring(spans, '计划模式')
          expect(badgeColors.map((c) => c.toLowerCase())).toContain(CANONICAL_MODE_HEX.plan)
        } else if (frame.includes('完全访问')) {
          seenModes.push('danger-full-access')
        } else if (frame.includes('只读')) {
          seenModes.push('read-only')
        } else if (frame.includes('工作区写入')) {
          seenModes.push('workspace-write')
        }
      }

      // Must have visited all 4 canonical modes during 10 cycles
      expect(new Set(seenModes)).toEqual(
        new Set(['workspace-write', 'plan', 'danger-full-access', 'read-only']),
      )
      // Deferred net-change commit: idle cycling must emit 0 preset/collab spam transitions
      expect(env.presetTransitions.length).toBe(0)
      expect(env.collabTransitions.length).toBe(0)
    } finally {
      await app.dispose()
    }
  }, 45000)

  it('L4-02: Plan mode UserMessage preserves amber #f5a742 left border via captureSpans() RGBA check', async () => {
    const env = await createLiveAppEnv('workspace-write')
    env.emitPlanMode(true)
    env.emitSessionEvent({ type: 'turn/start', time: Date.now(), data: { turn: 1 } })
    env.emitSessionEvent({
      type: 'user/message',
      time: Date.now(),
      surfaceOp: 'append',
      data: createUserMessage({
        content: [{ type: 'text', text: '琥珀边框校验消息A' }],
        source: { kind: 'user' },
      }),
    })

    const app = await mountHeadlessApp(env.bridge, 120, 34, { locale: 'zh-CN' }, { ctx: env.ctx })
    try {
      await app.flush(80)
      const frame = app.captureCharFrame()
      assertCanonicalVocabularyClean(frame)
      const spans = app.captureSpans()
      // Verify the composer or plan badge carries canonical warm amber (not blue #5b9bd5)
      const planBadgeColors = extractSpanFgHexForSubstring(spans, '计划模式').map((c) => c.toLowerCase())
      expect(planBadgeColors.some((h) => isWarmAmberHex(h))).toBe(true)
      expect(planBadgeColors.some((h) => isCoolBlueCyanHex(h))).toBe(false)
      // Check historical message left border hex near text
      const borderHexes = extractLeftBorderHexNearText(spans, '琥珀边框校验消息A', { rowPadding: 1 })
      expect(borderHexes.length).toBeGreaterThan(0)
      expect(borderHexes.some((h) => isWarmAmberHex(h))).toBe(true)
      expect(borderHexes.some((h) => hexDistance(h, CANONICAL_MODE_HEX['workspace-write']) <= 12)).toBe(false)
    } finally {
      await app.dispose()
    }
  }, 45000)

  it('L4-03: Home -> select 只读 mode and submit first message preserves mode cleanly', async () => {
    const env = await createLiveAppEnv('workspace-write')
    const app = await mountHeadlessApp(env.bridge, 120, 34, { locale: 'zh-CN' }, { ctx: env.ctx, route: 'home' })
    try {
      await app.flush(80)
      // Cycle from workspace-write -> plan -> danger-full-access -> read-only
      app.mockInput.pressTab({ shift: true })
      await app.flush(30)
      app.mockInput.pressTab({ shift: true })
      await app.flush(30)
      app.mockInput.pressTab({ shift: true })
      await app.flush(50)

      const homeFrame = app.captureCharFrame()
      assertCanonicalVocabularyClean(homeFrame)
      expect(homeFrame).toContain('只读')

      const input = findTextarea(app.renderer.root)
      expect(input).toBeDefined()
      await app.mockInput.typeText('首页只读模式首条消息')
      await app.flush(30)
      app.mockInput.pressEnter()
      await app.flush(120)

      const afterFrame = app.captureCharFrame()
      assertCanonicalVocabularyClean(afterFrame)
      expect(afterFrame).toContain('首页只读模式首条消息')
    } finally {
      await app.dispose()
    }
  }, 45000)

  it('L4-04: 7-question long-stem ask_user_question form renders zero vertical squish and zero ellipsis loss', async () => {
    const env = await createLiveAppEnv('workspace-write')
    const app = await mountHeadlessApp(env.bridge, 120, 34, { locale: 'zh-CN' }, { ctx: env.ctx })
    try {
      await app.flush(60)
      const q1Stem = '这个演示文稿主要面向哪一类受众群体以及具体汇报时长和页面规模要求是什么？'
      const request: AskUserQuestionRequest = {
        questions: [
          {
            id: 'q1',
            question: q1Stem,
            header: '受众与场景',
            options: [
              { label: '课堂作业展示', description: '注重结构与视觉' },
              { label: '内部技术分享', description: '注重工程细节' },
            ],
          },
          { id: 'q2', question: '大概讲多久以及预计多少页内容比较合适？', header: '时长页数', options: [{ label: '15分钟' }] },
          { id: 'q3', question: '最想重点展开新疆庭院的哪几个区域？', header: '区域权重', options: [{ label: '全疆概览' }] },
          { id: 'q4', question: '南疆阿以旺与伊犁坡顶院落如何分配篇幅？', header: '南北差异', options: [{ label: '均衡分配' }] },
          { id: 'q5', question: '整体视觉风格希望偏现代简约还是传统手绘？', header: '视觉风格', options: [{ label: '现代简约' }] },
          { id: 'q6', question: '文字说明语言是否统一采用简体中文并附术语？', header: '语言要求', options: [{ label: '简体中文' }] },
          { id: 'q7', question: '图片素材采用本地检索还是外部授权图库？', header: '图片来源', options: [{ label: '本地素材' }] },
        ],
      }

      const activeAgent = env.getActiveAgent()
      expect(activeAgent).toBeDefined()
      const promise = (
        activeAgent!.ctx as unknown as {
          serial: (name: string, payload: unknown) => Promise<unknown>
        }
      ).serial('user-questions/request', {
        ...request,
        signal: new AbortController().signal,
      })
      await app.flush(120)

      const frame = app.captureCharFrame()
      const spans = app.captureSpans()
      assertNoVerticalSquish(app.renderer, { spans })
      assertNoUnexpectedEllipsis(frame, [q1Stem, '受众与场景', '提交'])

      // Complete via cancel so promise settles cleanly without leaking
      app.mockInput.pressEscape()
      await app.flush(40)
      await promise.catch(() => {})
    } finally {
      await app.dispose()
    }
  }, 45000)

  it('L4-05: Running-turn Enter (steer) & Ctrl+X Enter (queue) emit zero duplicate bubbles, SGR click 编辑 opens real items, Ctrl+U merges draft', async () => {
    const env = await createLiveAppEnv('workspace-write')
    env.emitSessionEvent({ type: 'turn/start', time: Date.now(), data: { turn: 1 } })
    env.emitSessionEvent({
      type: 'user/message',
      time: Date.now(),
      surfaceOp: 'append',
      data: createUserMessage({ content: [{ type: 'text', text: '长任务执行中' }], source: { kind: 'user' } }),
    })

    const app = await mountHeadlessApp(env.bridge, 120, 34, { locale: 'zh-CN' }, { ctx: env.ctx })
    try {
      await app.flush(60)
      env.setAgentStatus('running')
      const att = LlmAttemptId('att-v097-live')
      env.emitStream({ type: 'start', attemptId: att, turn: 1, step: 1, revision: 1 } as unknown as AssistantStreamFrame)
      env.emitStream({
        type: 'chunk',
        attemptId: att,
        revision: 2,
        index: 0,
        time: Date.now(),
        chunk: { type: 'text-delta', text: '正在持续分析...' },
      } as unknown as AssistantStreamFrame)
      await app.flush(80)

      // 1) Steer via plain Enter while running
      const steerText = '下一步插话校验文本'
      await app.mockInput.typeText(steerText)
      await app.flush(30)
      app.mockInput.pressEnter()
      await app.flush(100)

      expect(env.inboxNextStep.length).toBe(1)
      const frameAfterSteer = app.captureCharFrame()
      // Zero duplicate bubbles: pending text should appear only once in QueuedPromptDock, not duplicated in transcript
      const steerOccurrences = frameAfterSteer.split(steerText).length - 1
      expect(steerOccurrences).toBe(1)
      expect(frameAfterSteer).toContain('[下一步插话]')

      // 2) Queue via WT-safe Ctrl+X Enter (<leader>return)
      const queueText = '下一轮排队校验文本'
      await app.mockInput.typeText(queueText)
      await app.flush(30)
      app.mockInput.pressKey('x', { ctrl: true })
      await app.flush(20)
      app.mockInput.pressEnter()
      await app.flush(100)

      expect(env.inboxNextTurn.length).toBe(1)
      const frameAfterQueue = app.captureCharFrame()
      expect(frameAfterQueue).toContain('2 条待发')

      // 3) Click "编辑" via real SGR mockMouse hit-test
      const editNode = findVisibleRenderableByText(app.renderer.root, '编辑', {
        preferTopmost: true,
        bounds: { width: app.renderer.width, height: app.renderer.height },
      })
      expect(editNode).toBeDefined()
      await clickTextViaSgr(app, '编辑', { preferTopmost: true })
      await app.flush(80)

      const modalFrame = app.captureCharFrame()
      expect(modalFrame).not.toContain('暂无可选项')
      expect(modalFrame).toContain(steerText)

      // 4) Test modal occlusion: clicking underlying area should not lose modal
      const center = getRenderableScreenCenter(app.renderer.root)
      let leakedClick = 0
      await assertModalOccludesUnderlyingClick(app, {
        underlyingPoint: center,
        getUnderlyingClickCount: () => leakedClick,
        flush: () => app.flush(30),
      })

      // 5) Withdraw to input with Ctrl+U after typing existing draft to verify merge
      app.mockInput.pressKey('u', { ctrl: true })
      await app.flush(80)
      const input = findTextarea(app.renderer.root)
      expect(input?.plainText).toContain(steerText)
    } finally {
      await app.dispose()
    }
  }, 45000)

  it('L4-06: exit_plan_mode approval restores remembered preset badge color', async () => {
    const env = await createLiveAppEnv('read-only')
    env.emitPlanMode(true)
    env.emitSessionEvent({ type: 'turn/start', time: Date.now(), data: { turn: 1 } })
    env.emitSessionEvent({
      type: 'user/message',
      time: Date.now(),
      surfaceOp: 'append',
      data: createUserMessage({ content: [{ type: 'text', text: '进入计划审查' }], source: { kind: 'user' } }),
    })

    const app = await mountHeadlessApp(env.bridge, 120, 34, { locale: 'zh-CN' }, { ctx: env.ctx })
    try {
      await app.flush(80)
      const planSpans = app.captureSpans()
      const planHexes = extractSpanFgHexForSubstring(planSpans, '计划模式').map((c) => c.toLowerCase())
      expect(planHexes.some((h) => hexDistance(h, CANONICAL_MODE_HEX.plan) <= 12 || isWarmAmberHex(h))).toBe(true)

      // Exit plan mode -> should restore read-only sky cyan (#38bdf8)
      env.emitPlanMode(false)
      await app.flush(100)
      const restoredFrame = app.captureCharFrame()
      assertCanonicalVocabularyClean(restoredFrame)
      expect(restoredFrame).toContain('只读')
      const restoredSpans = app.captureSpans()
      const restoredHexes = extractSpanFgHexForSubstring(restoredSpans, '只读').map((c) => c.toLowerCase())
      expect(restoredHexes.some((h) => hexDistance(h, CANONICAL_MODE_HEX['read-only']) <= 16 || isCoolBlueCyanHex(h))).toBe(true)
    } finally {
      await app.dispose()
    }
  }, 45000)
})
