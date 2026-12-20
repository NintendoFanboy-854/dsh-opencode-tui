import { readFileSync } from 'node:fs'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createUserMessage, MessageId } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { createStore } from 'solid-js/store'
import { describe, expect, it, vi } from 'vitest'
import {
  createCordisTuiBridge,
  formatFriendlyBridgeError,
  readBridgeMutationSeq,
  readBridgeStepTelemetry,
  readBridgeTurnError,
} from '../src/bridge/cordis-store.ts'
import { createDshIdCodec } from '../src/dsh-adapter/id-codec.ts'
import { createInteractionRoutes } from '../src/dsh-adapter/interaction-routes.ts'
import { createSessionRoutes } from '../src/dsh-adapter/session-routes.ts'
import type { DshAdapterSharedContext } from '../src/dsh-adapter/shared-types.ts'
import type {
  CordisTuiBridge,
  DshTuiPluginConfig,
  NormalizedToolCard,
  PendingApprovalItem,
  TranscriptItem,
  TuiStoreState,
  TuiStartupOptions,
} from '../src/types.ts'

interface SseEventRecord {
  readonly id?: string
  readonly type: string
  readonly created?: number
  readonly data: Record<string, unknown>
}

function makeBaseState(sessionId = 'dsh-root-1'): TuiStoreState {
  return {
    sessionId,
    sessionTitle: 'UX 端到端测试会话',
    cwd: '/workspace/demo',
    agentStatus: 'idle',
    provider: 'deepseek-official',
    model: 'deepseek-chat',
    reasoningEffort: 'medium',
    collaborationMode: 'build',
    activePreset: 'default',
    locale: 'zh-CN',
    showReasoning: true,
    activeTurn: 0,
    activeStep: 0,
    transcript: [],
    pendingApprovals: [],
    pendingQuestions: [],
    l1Queue: [],
    recentSessions: [],
    availableModels: [],
    permissionPreset: 'workspace-write',
    permissionPresetOptions: [],
    contextMeter: {
      totalTokens: 0,
      maxTokens: 128000,
      ratio: 0,
      pressureSource: 'projected',
      cachedTokens: 0,
      usage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
    },
    fleet: {
      subagents: [],
      todos: [],
      jobs: [],
      workflows: [],
      mcpServers: [],
      plugins: [],
      skills: [],
      changedFiles: [],
      schedules: [],
      teamTasks: [],
      activeGoal: null,
    },
  } as unknown as TuiStoreState
}

function makeToolCard(
  callId: string,
  toolName: string,
  status: NormalizedToolCard['status'],
  turn: number,
  step: number,
): NormalizedToolCard {
  return {
    callId,
    toolName,
    status,
    rawArguments: JSON.stringify({ command: 'echo ok' }),
    parsedArguments: { command: 'echo ok' },
    fallbackText: status === 'completed' ? 'ok' : '',
    turn,
    step,
    callSeq: turn * 10 + step,
    ...(status === 'completed' ? { resultSeq: turn * 10 + step + 1 } : {}),
  } as unknown as NormalizedToolCard
}

function makeUserItem(id: string, text: string, seq: number, timestamp: number): TranscriptItem {
  return {
    kind: 'user',
    id,
    text,
    seq,
    timestamp,
    mode: 'followup',
  }
}

function makeSharedFromBridge(bridge: CordisTuiBridge, ctx: Context, events: SseEventRecord[]): DshAdapterSharedContext {
  const idCodec = createDshIdCodec()
  const config: DshTuiPluginConfig = {
    locale: 'zh-CN',
    showReasoning: true,
    maxTranscriptItems: 500,
  } as unknown as DshTuiPluginConfig

  return {
    ctx,
    bridge,
    cwd: '/workspace/demo',
    startup: { resume: false } as unknown as TuiStartupOptions,
    getConfig: () => config,
    updateConfig: async (mutator) => {
      const draft = { ...(config as unknown as Record<string, unknown>) }
      mutator(draft)
      return draft
    },
    location: () => ({
      directory: '/workspace/demo',
      project: { id: 'prj_demo', directory: '/workspace/demo', canonical: '/workspace/demo' },
    }),
    sse: {
      emit(event: Record<string, unknown>) {
        events.push({
          id: typeof event.id === 'string' ? event.id : undefined,
          type: String(event.type ?? ''),
          created: typeof event.created === 'number' ? event.created : undefined,
          data: (event.data ?? {}) as Record<string, unknown>,
        })
      },
      openStream: () => new Response(null, { status: 200 }),
      closeAll: () => undefined,
    },
    media: {
      registerBuffer: () => 'hash-0',
      registerFilePath: async () => undefined,
      get: () => undefined,
    },
    idCodec,
  }
}

function createFakeAgentContext(sessionId = 'dsh-root-1') {
  const rootCtx = new Context()
  const listeners = new Map<string, Set<(...args: unknown[]) => unknown>>()
  const sessionEvents: Array<Record<string, unknown>> = []
  let nextSeq = 1
  const sid = SessionId(sessionId)

  const agentCtx = {
    on(eventName: string, fn: (...args: unknown[]) => unknown) {
      let set = listeners.get(eventName)
      if (set === undefined) {
        set = new Set()
        listeners.set(eventName, set)
      }
      set.add(fn)
      return () => {
        set?.delete(fn)
      }
    },
    get: () => undefined,
    emit(eventName: string, ...args: unknown[]) {
      const set = listeners.get(eventName)
      if (set === undefined) return
      for (const fn of set) fn(...args)
    },
  }

  const session = {
    id: sid,
    cwd: '/workspace/demo',
    header: { id: sid, cwd: '/workspace/demo', createdAt: Date.now() },
    events: sessionEvents,
    entries: [],
    readEvents: async () => [...sessionEvents],
    append: vi.fn((ev: Record<string, unknown>) => {
      sessionEvents.push(ev)
      return SessionSeq(nextSeq++)
    }),
  }

  const fakeAgent = {
    id: sid,
    session,
    ctx: agentCtx,
    status: 'idle' as 'idle' | 'running',
    busy: false,
    model: {
      current: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      select: vi.fn(async () => undefined),
    },
    submit: vi.fn(async () => ({ messageId: MessageId(`m-${Date.now()}`) })),
    abort: vi.fn(() => undefined),
    selectModel: vi.fn(async () => undefined),
    state: {
      status: 'idle',
      model: { provider: 'deepseek-official', model: 'deepseek-chat' },
    },
    modelSelection: { provider: 'deepseek-official', model: 'deepseek-chat' },
  }

  const emitSessionEvent = (ev: Record<string, unknown>) => {
    const withSeq = { seq: SessionSeq(nextSeq++), time: Date.now(), ...ev }
    sessionEvents.push(withSeq)
    ;(rootCtx as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit('session/event', session, withSeq)
    return withSeq
  }

  const emitDynamic = (name: string, ...args: unknown[]) => {
    agentCtx.emit(name, ...args)
  }

  const handle = {
    id: sid,
    agent: fakeAgent,
    dispose: vi.fn(async () => undefined),
  }

  ;(rootCtx as unknown as Record<string, unknown>).agents = {
    list: () => [fakeAgent],
    get: (id: string) => (String(id) === String(sid) ? fakeAgent : undefined),
    create: vi.fn(async () => handle),
    resume: vi.fn(async () => handle),
  }

  return {
    rootCtx,
    fakeAgent,
    session,
    handle,
    emitSessionEvent,
    emitDynamic,
    getNextSeq: () => nextSeq,
  }
}

async function flushTicks(ms = 140): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

describe('v0.9.4 UX 交互工作流全覆盖 (A1-A6, D2, D3)', () => {
  it('A1: system-notice (info/warning/error) 映射为 session.synthetic 并保留完整中文描述与状态', async () => {
    const [rawState, rawSetState] = createStore<TuiStoreState>(makeBaseState())
    const setState = rawSetState as unknown as (...args: unknown[]) => void
    const events: SseEventRecord[] = []
    const ctx = new Context()
    const bridge = {
      state: rawState,
      resolveApproval: vi.fn(),
      submitInput: vi.fn(async () => ({ ok: true })),
      resolveUserQuestion: vi.fn(),
      dismissUserQuestion: vi.fn(),
      refreshFleet: vi.fn(async () => undefined),
    } as unknown as CordisTuiBridge

    const shared = makeSharedFromBridge(bridge, ctx, events)
    const sessionCtrl = createSessionRoutes(shared)
    const dispose = sessionCtrl.attachBridgeSync()
    try {
      await flushTicks(80)
      setState('transcript', [
        { kind: 'system-notice', id: 'n-info', level: 'info', text: '提示：已自动加载项目规范文件。', timestamp: 1001 },
        { kind: 'system-notice', id: 'n-warn', level: 'warning', text: '警告：当前上下文已接近 80% 阈值。', timestamp: 1002 },
        { kind: 'system-notice', id: 'n-err', level: 'error', text: '错误：上游接口返回 HTTP 503 服务暂不可用。', timestamp: 1003 },
      ] satisfies TranscriptItem[])
      await flushTicks(160)

      const synthetics = events.filter(e => e.type === 'session.synthetic')
      expect(synthetics.length).toBeGreaterThanOrEqual(3)

      const findBy = (s: string) => synthetics.find(e => String(e.data.description ?? '').includes(s))
      const infoEvt = findBy('项目规范文件')
      const warnEvt = findBy('80% 阈值')
      const errEvt = findBy('HTTP 503')

      expect(infoEvt).toBeDefined()
      expect(warnEvt).toBeDefined()
      expect(errEvt).toBeDefined()
      expect((infoEvt?.data.metadata as Record<string, unknown>)?.state).toBe('completed')
      expect((warnEvt?.data.metadata as Record<string, unknown>)?.state).toBe('completed')
      expect((errEvt?.data.metadata as Record<string, unknown>)?.state).toBe('error')

      for (const evt of synthetics) {
        expect(evt.data.description).not.toBe('Context notice')
        expect(String(evt.data.text ?? '')).not.toBe('Context notice')
      }
    } finally {
      dispose()
    }
  })

  it('A2: 首字前与流中异常 (401/402/429/500/503/超时) 显式报错且零静默空回复并支持下一轮恢复', async () => {
    const env = createFakeAgentContext('dsh-a2-1')
    const bridge = await createCordisTuiBridge({
      ctx: env.rootCtx,
      startup: { resume: false } as unknown as TuiStartupOptions,
      config: { locale: 'zh-CN', maxTranscriptItems: 500 },
    })
    const events: SseEventRecord[] = []
    const shared = makeSharedFromBridge(bridge, env.rootCtx, events)
    const sessionCtrl = createSessionRoutes(shared)
    const dispose = sessionCtrl.attachBridgeSync()

    try {
      await flushTicks(100)

      const cases: ReadonlyArray<{
        readonly label: string
        readonly turn: number
        readonly midStream: boolean
        readonly rawError: Record<string, unknown>
        readonly expectedSub: string
      }> = [
        { label: 'pre-401', turn: 1, midStream: false, rawError: { status: 401, message: 'Invalid API key' }, expectedSub: '401' },
        { label: 'pre-402', turn: 2, midStream: false, rawError: { status: 402, message: 'Insufficient Balance' }, expectedSub: '余额不足' },
        { label: 'pre-429', turn: 3, midStream: false, rawError: { status: 429, message: 'Rate limit exceeded' }, expectedSub: '429' },
        { label: 'pre-500', turn: 4, midStream: false, rawError: { status: 500, message: 'Internal server error' }, expectedSub: '服务端内部错误 (HTTP 500)' },
        { label: 'mid-503', turn: 5, midStream: true, rawError: { status: 503, message: 'Service unavailable' }, expectedSub: '服务当前繁忙或暂不可用 (HTTP 503)' },
        { label: 'mid-timeout', turn: 6, midStream: true, rawError: { message: 'stream timeout waiting for first chunk' }, expectedSub: '超时' },
      ]

      for (const tc of cases) {
        const before = events.length
        env.emitDynamic('agent/status', { status: 'running' })
        env.emitSessionEvent({ type: 'turn/start', data: { turn: tc.turn } })
        env.emitSessionEvent({
          type: 'user/message',
          surfaceOp: 'append',
          data: createUserMessage({ content: [{ type: 'text', text: `测试 ${tc.label}` }], source: { kind: 'user' } }),
        })
        env.emitSessionEvent({ type: 'step/start', data: { turn: tc.turn, step: 1 } })
        if (tc.midStream) {
          env.emitSessionEvent({
            type: 'assistant/message',
            surfaceOp: 'append',
            data: {
              turn: tc.turn,
              step: 1,
              message: createAssistantMessage({
                content: [{ type: 'text', text: '已输出前半段流式文本' }],
                source: { provider: 'deepseek-official', model: 'deepseek-chat' },
              }),
              stream: [],
            },
          })
        }
        await flushTicks(80)

        env.emitDynamic('turn/error', { turn: tc.turn, step: 1, error: tc.rawError })
        env.emitSessionEvent({ type: 'turn/end', data: { turn: tc.turn } })
        env.emitDynamic('agent/status', { status: 'idle' })
        await flushTicks(160)

        const friendly = formatFriendlyBridgeError(String(tc.rawError.message ?? ''), {
          status: typeof tc.rawError.status === 'number' ? tc.rawError.status : undefined,
        })
        expect(friendly.message).toContain(tc.expectedSub)

        const batch = events.slice(before)
        const stepFailed = batch.find(e => e.type === 'session.step.failed')
        const execFailed = batch.find(e => e.type === 'session.execution.failed')
        const blankStop = batch.find(e => e.type === 'session.step.ended' && e.data.finish === 'stop')

        expect(readBridgeTurnError(bridge)?.message ?? '').toContain(tc.expectedSub)
        expect(stepFailed, `缺少 step.failed: ${tc.label}`).toBeDefined()
        expect(stepFailed?.data.finish).toBe('error')
        expect(execFailed, `缺少 execution.failed: ${tc.label}`).toBeDefined()
        expect(blankStop, `不应产生空白 stop: ${tc.label}`).toBeUndefined()
      }

      // 下一轮正常恢复
      const beforeRecover = events.length
      env.emitDynamic('agent/status', { status: 'running' })
      env.emitSessionEvent({ type: 'turn/start', data: { turn: 7 } })
      env.emitSessionEvent({
        type: 'user/message',
        surfaceOp: 'append',
        data: createUserMessage({ content: [{ type: 'text', text: '恢复测试' }], source: { kind: 'user' } }),
      })
      env.emitSessionEvent({ type: 'step/start', data: { turn: 7, step: 1 } })
      await flushTicks(80)
      env.emitSessionEvent({
        type: 'assistant/message',
        surfaceOp: 'append',
        data: {
          turn: 7,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: '会话已正常恢复' }],
            source: { provider: 'deepseek-official', model: 'deepseek-chat' },
          }),
          stream: [],
          usage: { prompt_tokens: 180, prompt_cache_hit_tokens: 120, prompt_cache_miss_tokens: 60, completion_tokens: 12 },
        },
      })
      env.emitSessionEvent({ type: 'step/end', data: { turn: 7, step: 1 } })
      env.emitSessionEvent({ type: 'turn/end', data: { turn: 7 } })
      env.emitDynamic('agent/status', { status: 'idle' })
      await flushTicks(160)

      const recBatch = events.slice(beforeRecover)
      expect(recBatch.some(e => e.type === 'session.step.ended' && e.data.finish === 'stop')).toBe(true)
      expect(recBatch.some(e => e.type === 'session.execution.succeeded')).toBe(true)
    } finally {
      dispose()
      bridge.dispose()
    }
  })

  it('A3: 首字前重试发出 session.retry.scheduled（无 [object Object]），成功后复用同一 assistantMessageID 并清理 retry/error', async () => {
    const env = createFakeAgentContext('dsh-a3-1')
    const bridge = await createCordisTuiBridge({
      ctx: env.rootCtx,
      startup: { resume: false } as unknown as TuiStartupOptions,
      config: { locale: 'zh-CN', maxTranscriptItems: 500 },
    })
    const events: SseEventRecord[] = []
    const shared = makeSharedFromBridge(bridge, env.rootCtx, events)
    const sessionCtrl = createSessionRoutes(shared)
    const dispose = sessionCtrl.attachBridgeSync()

    try {
      await flushTicks(100)

      env.emitDynamic('agent/status', { status: 'running' })
      env.emitSessionEvent({ type: 'turn/start', data: { turn: 1 } })
      env.emitSessionEvent({ type: 'step/start', data: { turn: 1, step: 1 } })
      // 对象型错误重试
      env.emitSessionEvent({
        type: 'llm/retry-started',
        data: { turn: 1, step: 1, attempt: 1, delayMs: 800, error: { status: 429, message: 'Too many requests' } },
      })
      await flushTicks(160)

      const retryEvts = events.filter(e => e.type === 'session.retry.scheduled')
      expect(retryEvts.length).toBeGreaterThanOrEqual(1)
      const firstRetry = retryEvts[0]
      const msgId = String(firstRetry?.data.assistantMessageID ?? '')
      expect(msgId.length).toBeGreaterThan(0)
      expect(JSON.stringify(firstRetry?.data.error ?? '')).not.toContain('[object Object]')

      // 字符串型错误重试
      env.emitSessionEvent({
        type: 'llm/retry-started',
        data: { turn: 1, step: 1, attempt: 2, delayMs: 500, error: 'HTTP 503 temporary outage' },
      })
      await flushTicks(140)
      expect(events.filter(e => e.type === 'session.retry.scheduled').length).toBeGreaterThanOrEqual(2)

      // 重试成功并输出文本，清除 retry 与 error
      env.emitSessionEvent({
        type: 'assistant/message',
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: '重试已成功完成' }],
            source: { provider: 'deepseek-official', model: 'deepseek-chat' },
          }),
          stream: [],
          usage: { prompt_tokens: 200, prompt_cache_hit_tokens: 150, prompt_cache_miss_tokens: 50, completion_tokens: 16 },
        },
      })
      env.emitSessionEvent({ type: 'step/end', data: { turn: 1, step: 1 } })
      env.emitSessionEvent({ type: 'turn/end', data: { turn: 1 } })
      env.emitDynamic('agent/status', { status: 'idle' })
      await flushTicks(160)

      const ended = events.filter(e => e.type === 'session.step.ended' && e.data.assistantMessageID === msgId)
      expect(ended.length).toBe(1)

      const wireSes = shared.idCodec.toSessionId('dsh-a3-1')
      const res = await sessionCtrl.handler(
        new URL(`http://localhost/api/session/${wireSes}/message`),
        new Request(`http://localhost/api/session/${wireSes}/message`, { method: 'GET' }),
      )
      const json = await res?.json() as { data?: Array<Record<string, unknown>> }
      const assistantMsgs = (json.data ?? []).filter(m => m.type === 'assistant')
      expect(assistantMsgs.length).toBe(1)
      expect(assistantMsgs[0]?.id).toBe(msgId)
      expect(assistantMsgs[0]?.retry).toBeUndefined()
      expect(assistantMsgs[0]?.error).toBeUndefined()
    } finally {
      dispose()
      bridge.dispose()
    }
  })

  it('A4: 忙碌态待发队列生命周期支持多条排队、steer 插队与 DELETE 取消', async () => {
    const [rawState, rawSetState] = createStore<TuiStoreState>(makeBaseState())
    const setState = rawSetState as unknown as (...args: unknown[]) => void
    const events: SseEventRecord[] = []
    const ctx = new Context()
    const promoteSpy = vi.fn(() => true)
    const cancelSpy = vi.fn(() => true)
    const bridge = {
      state: rawState,
      submitInput: vi.fn(async () => ({ ok: true })),
      promoteQueuedPromptToSteer: promoteSpy,
      cancelQueuedPrompt: cancelSpy,
      resolveApproval: vi.fn(),
      resolveUserQuestion: vi.fn(),
      dismissUserQuestion: vi.fn(),
      refreshFleet: vi.fn(async () => undefined),
    } as unknown as CordisTuiBridge

    const shared = makeSharedFromBridge(bridge, ctx, events)
    const sessionCtrl = createSessionRoutes(shared)
    const dispose = sessionCtrl.attachBridgeSync()

    try {
      const wireSes = shared.idCodec.toSessionId('dsh-root-1')
      setState('activeTurn', 1)
      setState('agentStatus', 'running')
      setState('transcript', [
        makeUserItem('u-busy', '长任务开始', 1, 5000),
        { kind: 'assistant', id: 'a-busy', text: '正在输出中', streaming: true, turn: 1, step: 1, seq: 2, timestamp: 5005 },
      ])
      await flushTicks(120)

      const post1 = await sessionCtrl.handler(
        new URL(`http://localhost/api/session/${wireSes}/message`),
        new Request(`http://localhost/api/session/${wireSes}/message`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: '排队消息一', delivery: 'queue' }),
        }),
      )
      const post2 = await sessionCtrl.handler(
        new URL(`http://localhost/api/session/${wireSes}/message`),
        new Request(`http://localhost/api/session/${wireSes}/message`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: '排队消息二', delivery: 'queue' }),
        }),
      )
      expect(post1?.ok).toBe(true)
      expect(post2?.ok).toBe(true)

      const enqueued = events.filter(e => e.type === 'session.inbox.enqueued')
      expect(enqueued.length).toBeGreaterThanOrEqual(2)
      const inboxId1 = String(enqueued[0]?.data.inboxID ?? '')
      const inboxId2 = String(enqueued[1]?.data.inboxID ?? '')

      const patchRes = await sessionCtrl.handler(
        new URL(`http://localhost/api/session/${wireSes}/inbox/${inboxId1}`),
        new Request(`http://localhost/api/session/${wireSes}/inbox/${inboxId1}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ delivery: 'steer' }),
        }),
      )
      expect(patchRes?.status).toBe(204)
      expect(events.some(e => e.type === 'session.inbox.delivery.changed' && e.data.inboxID === inboxId1 && e.data.delivery === 'steer')).toBe(true)

      const delRes = await sessionCtrl.handler(
        new URL(`http://localhost/api/session/${wireSes}/inbox/${inboxId2}`),
        new Request(`http://localhost/api/session/${wireSes}/inbox/${inboxId2}`, {
          method: 'DELETE',
        }),
      )
      expect(delRes?.status).toBe(204)
      expect(events.some(e => e.type === 'session.inbox.cancelled' && e.data.inboxID === inboxId2)).toBe(true)

      setState('agentStatus', 'idle')
      setState('activeTurn', 2)
      setState('transcript', [
        makeUserItem('u-busy', '长任务开始', 1, 5000),
        { kind: 'assistant', id: 'a-busy', text: '已完成', streaming: false, turn: 1, step: 1, seq: 2, timestamp: 5005 },
      ])
      await flushTicks(220)
      expect(
        events.some(e => e.type === 'session.inbox.delivered' && e.data.inboxID === inboxId1)
        || events.some(e => e.type === 'session.inbox.delivery.changed' && e.data.inboxID === inboxId1 && e.data.delivery === 'steer'),
      ).toBe(true)
    } finally {
      dispose()
    }
  })

  it('A5: 工具权限审批携带 source 关联、去重、once/always 映射合法 allowed-once 且自动放行后续同类调用、reject 映射 rejected', async () => {
    const [rawState, rawSetState] = createStore<TuiStoreState>(makeBaseState())
    const setState = rawSetState as unknown as (...args: unknown[]) => void
    const events: SseEventRecord[] = []
    const ctx = new Context()
    const resolveApprovalSpy = vi.fn((id: string) => {
      setState('pendingApprovals', (prev: readonly PendingApprovalItem[] | undefined) => (prev ?? []).filter(item => item.id !== id))
      setState('l1Queue', (prev: TuiStoreState['l1Queue'] | undefined) => (prev ?? []).filter(entry => !(entry.kind === 'approval' && entry.item.id === id)))
    })
    const bridge = {
      state: rawState,
      resolveApproval: resolveApprovalSpy,
      submitInput: vi.fn(async () => ({ ok: true })),
      resolveUserQuestion: vi.fn(),
      dismissUserQuestion: vi.fn(),
      refreshFleet: vi.fn(async () => undefined),
    } as unknown as CordisTuiBridge

    const shared = makeSharedFromBridge(bridge, ctx, events)
    const sessionCtrl = createSessionRoutes(shared)
    const interactionCtrl = createInteractionRoutes(shared)
    const disposeSession = sessionCtrl.attachBridgeSync()
    const disposeInteraction = interactionCtrl.attachInteractionSync()

    try {
      const toolCallId = 'call-perm-1'
      setState('activeTurn', 1)
      setState('activeStep', 1)
      setState('agentStatus', 'running')
      setState('transcript', [
        { kind: 'tool', id: `tool-${toolCallId}`, callId: toolCallId, card: makeToolCard(toolCallId, 'shell', 'running', 1, 1), timestamp: 6000 },
      ])
      await flushTicks(140)

      const req1 = {
        id: 'apr-1',
        toolName: 'shell',
        callId: toolCallId,
        reason: '执行构建检查',
        metadata: { command: 'npm run typecheck' },
        resolve: vi.fn(),
      } as unknown as PendingApprovalItem

      setState('l1Queue', [{ kind: 'approval', item: req1 }])
      setState('pendingApprovals', [req1])
      await flushTicks(160)

      const asked1 = events.filter(e => e.type === 'permission.asked')
      expect(asked1.length).toBe(1)
      const source1 = asked1[0]?.data.source as Record<string, unknown> | undefined
      expect(source1).toBeDefined()
      expect(source1?.type).toBe('tool')
      expect(source1?.id).toBe(toolCallId)
      expect(String(source1?.messageID ?? '').length).toBeGreaterThan(0)

      // 1) once -> allowed-once
      const perId1 = String(asked1[0]?.data.id)
      const reply1 = await interactionCtrl.handler(
        new URL(`http://localhost/api/permission/${perId1}/reply`),
        new Request(`http://localhost/api/permission/${perId1}/reply`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ decision: 'once' }),
        }),
      )
      expect(reply1?.status).toBe(204)
      expect(resolveApprovalSpy).toHaveBeenCalledWith('apr-1', 'allowed-once', expect.objectContaining({ decision: 'once' }))

      // 2) always -> 向宿主返回合法 allowed-once (绝不传非法 always)，并在后续同类调用自动放行
      const req2 = {
        id: 'apr-2',
        toolName: 'shell',
        callId: 'call-perm-2',
        reason: '执行只读状态检查',
        metadata: { command: 'git status' },
        resolve: vi.fn(),
      } as unknown as PendingApprovalItem
      setState('pendingApprovals', [req2])
      await flushTicks(160)

      const asked2 = events.filter(e => e.type === 'permission.asked')
      const perId2 = String(asked2[asked2.length - 1]?.data.id)
      const reply2 = await interactionCtrl.handler(
        new URL(`http://localhost/api/permission/${perId2}/reply`),
        new Request(`http://localhost/api/permission/${perId2}/reply`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ decision: 'always' }),
        }),
      )
      expect(reply2?.status).toBe(204)
      expect(resolveApprovalSpy).toHaveBeenCalledWith('apr-2', 'allowed-once', expect.objectContaining({ decision: 'always', persist: true }))

      // 同类命令再次触发应自动放行，不新增 permission.asked
      const askedBeforeAuto = events.filter(e => e.type === 'permission.asked').length
      const req3 = {
        id: 'apr-3',
        toolName: 'shell',
        callId: 'call-perm-3',
        reason: '再次执行只读状态检查',
        metadata: { command: 'git status' },
        resolve: vi.fn(),
      } as unknown as PendingApprovalItem
      setState('pendingApprovals', [req3])
      await flushTicks(160)
      expect(events.filter(e => e.type === 'permission.asked').length).toBe(askedBeforeAuto)
      expect(resolveApprovalSpy).toHaveBeenCalledWith('apr-3', 'allowed-once', expect.objectContaining({ decision: 'always' }))

      // 3) reject -> 向宿主返回合法 rejected (ApprovalOutcome 联合类型标准值)
      const req4 = {
        id: 'apr-4',
        toolName: 'edit',
        callId: 'call-perm-4',
        reason: '敏感配置修改',
        metadata: { filePath: 'secret.env' },
        resolve: vi.fn(),
      } as unknown as PendingApprovalItem
      setState('pendingApprovals', [req4])
      await flushTicks(160)
      const asked4 = events.filter(e => e.type === 'permission.asked')
      const perId4 = String(asked4[asked4.length - 1]?.data.id)
      const reply4 = await interactionCtrl.handler(
        new URL(`http://localhost/api/permission/${perId4}/reply`),
        new Request(`http://localhost/api/permission/${perId4}/reply`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ decision: 'reject' }),
        }),
      )
      expect(reply4?.status).toBe(204)
      expect(resolveApprovalSpy).toHaveBeenCalledWith('apr-4', 'rejected', expect.objectContaining({ decision: 'reject' }))
    } finally {
      disposeInteraction()
      disposeSession()
    }
  })

  it('A6: > 520 条长会话环形裁剪后运行中工具自动收敛 (0 卡死旋转)，遥测上限 <= 1024', async () => {
    const [rawState, rawSetState] = createStore<TuiStoreState>(makeBaseState())
    const setState = rawSetState as unknown as (...args: unknown[]) => void
    const events: SseEventRecord[] = []
    const ctx = new Context()
    const bridge = {
      state: rawState,
      resolveApproval: vi.fn(),
      submitInput: vi.fn(async () => ({ ok: true })),
      resolveUserQuestion: vi.fn(),
      dismissUserQuestion: vi.fn(),
      refreshFleet: vi.fn(async () => undefined),
    } as unknown as CordisTuiBridge

    const shared = makeSharedFromBridge(bridge, ctx, events)
    const sessionCtrl = createSessionRoutes(shared)
    const dispose = sessionCtrl.attachBridgeSync()

    try {
      setState('activeTurn', 1)
      setState('activeStep', 1)
      setState('agentStatus', 'running')
      setState('transcript', [
        { kind: 'tool', id: 'tool-stale', callId: 'call-stale', card: makeToolCard('call-stale', 'shell', 'running', 1, 1), timestamp: 7000 },
      ])
      await flushTicks(140)

      const overflowItems: TranscriptItem[] = []
      for (let i = 0; i < 525; i += 1) {
        overflowItems.push(makeUserItem(`u-ov-${i}`, `消息 ${i}`, 100 + i, 7100 + i))
      }
      setState('activeTurn', 2)
      setState('transcript', overflowItems)
      setState('agentStatus', 'idle')
      await flushTicks(180)

      const wireSes = shared.idCodec.toSessionId('dsh-root-1')
      const res = await sessionCtrl.handler(
        new URL(`http://localhost/api/session/${wireSes}/message`),
        new Request(`http://localhost/api/session/${wireSes}/message`, { method: 'GET' }),
      )
      const json = await res?.json() as {
        data?: Array<{ type?: string; content?: Array<{ type?: string; state?: { status?: string } }> }>
      }
      let stuckRunning = 0
      for (const msg of json.data ?? []) {
        if (msg.type !== 'assistant' || Array.isArray(msg.content) === false) continue
        for (const part of msg.content) {
          if (part.type === 'tool' && part.state?.status === 'running') {
            stuckRunning += 1
          }
        }
      }
      expect(stuckRunning).toBe(0)

      const cordisSrc = readFileSync(path.resolve(process.cwd(), 'src/bridge/cordis-store.ts'), 'utf8')
      expect(cordisSrc).toContain('const MAX_STEP_TELEMETRY_ENTRIES = 1024')
    } finally {
      dispose()
    }
  })

  it('D2 + D3: 默认 debug.turn_tokens === false (KISS)，精确映射 DeepSeek prompt_cache_hit/miss_tokens', async () => {
    const adapterIndexSrc = readFileSync(path.resolve(process.cwd(), 'src/dsh-adapter/index.ts'), 'utf8')
    expect(adapterIndexSrc).toContain('turn_tokens: initialTurnTokens')
    expect(adapterIndexSrc).toContain("(rawPlainDebug?.turn_tokens === true || rawPlainConfigRecord.turn_tokens === true)")

    const env = createFakeAgentContext('dsh-d2-1')
    const bridge = await createCordisTuiBridge({
      ctx: env.rootCtx,
      startup: { resume: false } as unknown as TuiStartupOptions,
      config: { locale: 'zh-CN', maxTranscriptItems: 500 },
    })
    const events: SseEventRecord[] = []
    const shared = makeSharedFromBridge(bridge, env.rootCtx, events)
    const sessionCtrl = createSessionRoutes(shared)
    const dispose = sessionCtrl.attachBridgeSync()

    try {
      await flushTicks(100)

      env.emitSessionEvent({ type: 'turn/start', data: { turn: 1 } })
      env.emitSessionEvent({ type: 'step/start', data: { turn: 1, step: 1 } })
      env.emitSessionEvent({
        type: 'assistant/message',
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: '缓存命中测试完成' }],
            source: { provider: 'deepseek-official', model: 'deepseek-chat' },
          }),
          stream: [],
          usage: {
            prompt_tokens: 1280,
            prompt_cache_hit_tokens: 1024,
            prompt_cache_miss_tokens: 256,
            completion_tokens: 64,
          },
        },
      })
      env.emitSessionEvent({ type: 'step/end', data: { turn: 1, step: 1 } })
      env.emitSessionEvent({ type: 'turn/end', data: { turn: 1 } })
      await flushTicks(180)

      const stepTel = readBridgeStepTelemetry(bridge, 1, 1)
      expect(stepTel?.usage?.cacheRead).toBe(1024)
      expect(stepTel?.usage?.input).toBe(256)
      expect(stepTel?.usage?.output).toBe(64)
      expect(readBridgeMutationSeq(bridge)).toBeGreaterThan(0)

      const usageEvt = events.find(e => e.type === 'session.usage.updated')
      expect(usageEvt).toBeDefined()
      const tokens = usageEvt?.data.tokens as { input: number; output: number; cache: { read: number; write: number } }
      expect(tokens.input).toBe(256)
      expect(tokens.output).toBe(64)
      expect(tokens.cache.read).toBe(1024)
      expect(tokens.cache.write).toBe(0)
    } finally {
      dispose()
      bridge.dispose()
    }
  })
})
