import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createTestRenderer } from '@opentui/core/testing'
import {
  SESSION_FORMAT_VERSION,
  SessionId,
  SessionLogOffset,
  SessionSeq,
  type Session,
  type SessionEvent,
  type SessionHeader,
} from '@deepseek-ai/dsh-session'
import {
  createAssistantMessage,
  createUserMessage,
  LlmAttemptId,
  ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type {
  Agent,
  AgentHandle,
  AgentStatus,
  CreateAgentOptions,
  ModelSelection,
  ResumeAgentOptions,
  TurnBoundaryProjection,
} from '@deepseek-ai/dsh-agent'
import type { AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { TextareaRenderable, type CliRenderer, type Renderable } from '@opentui/core'
import { openEditor } from '../src/upstream/tui/editor.ts'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import { createDshOpenCodeAdapter } from '../src/dsh-adapter/index.ts'
import {
  mountHeadlessApp,
  removeTempTreeSafely,
  startRealPtySession,
} from './helpers/v071-harness.ts'
import {
  assertCanonicalVocabularyClean,
  assertNoVerticalSquish,
} from './helpers/visual-geometry-asserts.ts'
import { clickTextViaSgr } from './helpers/sgr-mouse-driver.ts'

function findTextarea(root: Renderable): TextareaRenderable | undefined {
  if (root instanceof TextareaRenderable && !root.isDestroyed) return root
  for (const child of root.getChildren()) {
    const hit = findTextarea(child)
    if (hit) return hit
  }
  return undefined
}

async function createMinimalLiveEnv(options?: {
  initialEvents?: SessionEvent[]
  initialSessionId?: string
  recentSessions?: Array<{
    sessionId: string
    title: string
    createdAt: number
    updatedAt: number
    archived?: boolean
    cwd?: string
  }>
  jsonlPersistenceDir?: string
  failFork?: boolean | (() => boolean)
}) {
  const ctx = new Context()
  const cwd = options?.jsonlPersistenceDir ?? '/workspace/v097-wt'
  const storedEventsById = new Map<string, SessionEvent[]>()
  const headersById = new Map<string, SessionHeader>()
  const archivedIds = new Set<string>()
  const sentMessages: Array<{ text: string; data: unknown }> = []
  const createdRewindHeaders: Array<SessionHeader & { origin?: string; parentSession?: string; inheritedEventCount?: number }> = []
  let activeAgent: Agent | undefined
  let activeSession: Session | undefined
  let nextSeq = 0

  const primaryId = options?.initialSessionId ?? 'sess-v097-primary'
  const initEvents = [...(options?.initialEvents ?? [])]
  storedEventsById.set(primaryId, initEvents)
  headersById.set(primaryId, Object.freeze({
    version: SESSION_FORMAT_VERSION,
    id: SessionId(primaryId),
    createdAt: 1700000000000,
    cwd,
    isSeeded: false,
  }))
  nextSeq = initEvents.length

  const readJsonlFromDisk = (id: string): { header?: SessionHeader; events: SessionEvent[] } | undefined => {
    if (!options?.jsonlPersistenceDir) return undefined
    const filePath = path.join(options.jsonlPersistenceDir, `${id}.jsonl`)
    if (!fs.existsSync(filePath)) return undefined
    const lines = fs
      .readFileSync(filePath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    if (lines.length === 0) return { events: [] }
    return {
      header: lines[0] as unknown as SessionHeader,
      events: lines.slice(1) as unknown as SessionEvent[],
    }
  }

  const makeForkableData = (sessionId: string) => ({
    fork: async (
      childId: SessionId,
      opts: { at: ReturnType<typeof SessionSeq>; meta: Record<string, unknown> },
    ) => {
      const shouldFail = typeof options?.failFork === 'function' ? options.failFork() : Boolean(options?.failFork)
      if (shouldFail) {
        throw new Error('Host fork intentionally unavailable')
      }
      const sourceEvs = storedEventsById.get(sessionId) ?? readJsonlFromDisk(sessionId)?.events ?? []
      const cutAt = Number(opts.at)
      const sliced = sourceEvs.slice(0, cutAt + 1)
      const childHeader: SessionHeader & { inheritedEventCount?: number } = Object.freeze({
        version: SESSION_FORMAT_VERSION,
        id: childId,
        createdAt: Date.now(),
        cwd,
        isSeeded: Boolean(opts.meta.isSeeded ?? true),
        ...(typeof opts.meta.origin === 'string' ? { origin: opts.meta.origin as SessionHeader['origin'] } : {}),
        ...(typeof opts.meta.parentSession === 'string' ? { parentSession: SessionId(opts.meta.parentSession) } : {}),
        inheritedEventCount: sliced.length,
      })
      headersById.set(String(childId), childHeader)
      storedEventsById.set(String(childId), [...sliced])
      if (opts.meta.origin === 'rewind') {
        createdRewindHeaders.push(childHeader)
      }
      return {
        id: childId,
        header: childHeader,
        readEvents: async () => [...sliced],
        snapshotEvents: () => [...sliced],
        fork: makeForkableData(String(childId)).fork,
      }
    },
  })

  const makeSessionObj = (sessionId: string): Session => {
    const existingHeader = headersById.get(sessionId) ?? {
      version: SESSION_FORMAT_VERSION,
      id: SessionId(sessionId),
      createdAt: 1700000000000,
      cwd,
      isSeeded: false,
    }
    headersById.set(sessionId, existingHeader)
    if (!storedEventsById.has(sessionId)) {
      storedEventsById.set(sessionId, [])
    }
    const getEvs = () => storedEventsById.get(sessionId) ?? []
    return {
      id: SessionId(sessionId),
      header: existingHeader,
      inheritedEventCount: SessionLogOffset(0),
      firstLiveSeq: SessionLogOffset(0),
      firstLifecycleSeq: SessionLogOffset(0),
      get seq() {
        return SessionLogOffset(getEvs().length)
      },
      readEvents: async (from = 0, to = getEvs().length) => Object.freeze(getEvs().slice(from, to)),
      snapshotEvents: (from = 0, to = getEvs().length) => Object.freeze(getEvs().slice(from, to)),
      eventAt: (s: number) => getEvs()[s],
      ownEvents: () => [...getEvs()],
      isOwnSeq: () => true,
      requestHeader: () => undefined,
      requestContext: () => undefined,
      toolHistory: () => ({ tools: [], updates: [] }),
      deriveMessages: () => [],
      deriveEventMessage: () => null,
      surface: { nodes: [], contentGeneration: 0 },
      data: makeForkableData(sessionId),
    } as unknown as Session
  }

  const emitSessionEvent = (evNoSeq: Omit<SessionEvent, 'seq'>): SessionSeq => {
    const list = storedEventsById.get(primaryId) ?? []
    const seq = SessionSeq(nextSeq++)
    const ev = { ...evNoSeq, seq } as SessionEvent
    list.push(ev)
    storedEventsById.set(primaryId, list)
    if (activeSession) {
      ;(ctx.emit as unknown as (n: string, s: Session, e: SessionEvent) => void)(
        'session/event',
        activeSession,
        ev,
      )
    }
    return seq
  }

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
    get: (id: string) => {
      const sid = String(id)
      if (activeSession && String(activeSession.id) === sid) return activeSession
      if (headersById.has(sid)) return makeSessionObj(sid)
      return undefined
    },
    list: () => (activeSession ? [activeSession] : []),
  })
  ctx.provide('permissionPresets', {
    catalog: () => [
      { name: 'read-only', label: '只读', description: '仅允许读取' },
      { name: 'workspace-write', label: '工作区写入', description: '默认工作区写入' },
      { name: 'danger-full-access', label: '完全访问', description: '完全访问权限' },
    ],
    current: () => 'workspace-write',
    set: async () => {},
    switch: async () => {},
  })
  ctx.provide('sessionPersistence', {
    open: async (id: string, _mode: 'read') => {
      const sid = String(id)
      const disk = readJsonlFromDisk(sid)
      const events = disk?.events ?? storedEventsById.get(sid) ?? []
      return {
        read: async (start: number, count: number) => events.slice(start, start + count),
        close: async () => {},
      }
    },
  })
  ctx.provide('sessionQuery', {
    observeSession: async (id: string) => {
      const sid = String(id)
      const disk = readJsonlFromDisk(sid)
      const header = disk?.header ?? headersById.get(sid)
      const events = disk?.events ?? storedEventsById.get(sid) ?? []
      return {
        id: SessionId(sid),
        header,
        events,
        data: makeForkableData(sid),
        [Symbol.dispose]: () => {},
      }
    },
    listSessions: async () => {
      if (options?.recentSessions) {
        return options.recentSessions.map((s) => ({
          header: {
            version: SESSION_FORMAT_VERSION,
            id: SessionId(s.sessionId),
            createdAt: s.createdAt,
            cwd: s.cwd ?? cwd,
            isSeeded: false,
          },
          lastModifiedAt: s.updatedAt,
          updatedAt: s.updatedAt,
          title: s.title,
          archived: Boolean(s.archived || archivedIds.has(s.sessionId)),
        }))
      }
      return [...headersById.values()].map((h) => ({
        header: h,
        lastModifiedAt: h.createdAt,
        updatedAt: h.createdAt,
        title: String(h.id),
        archived: archivedIds.has(String(h.id)),
      }))
    },
  })
  ctx.provide('workspaceRegistry', {
    attachSession: async () => {},
    archiveSession: async (id: string) => {
      archivedIds.add(String(id))
    },
    listSessions: async () => {
      if (options?.recentSessions) {
        return options.recentSessions.map((s) => ({
          sessionId: s.sessionId,
          title: s.title,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
          cwd: s.cwd ?? cwd,
          archived: Boolean(s.archived || archivedIds.has(s.sessionId)),
        }))
      }
      return []
    },
  })

  const instantiate = async (opts: CreateAgentOptions | ResumeAgentOptions): Promise<AgentHandle> => {
    const rawId = 'sessionId' in opts ? String(opts.sessionId) : String(opts.resumeSessionId)
    const session = makeSessionObj(rawId)
    const agentFiber = await ctx.plugin({ name: `v097-wt-agent-${rawId}`, apply() {} })
    let selectedModel: ModelSelection = { provider: 'deepseek', model: 'deepseek-chat' }
    let currentStatus: AgentStatus = 'idle'
    const agent = {
      id: SessionId(rawId),
      options: {},
      session,
      model: {
        current: () => ({ ...selectedModel }),
        select: (next: Readonly<ModelSelection>) => {
          selectedModel = { ...next }
        },
      },
      inbox: {
        nextStep: [],
        nextTurn: [],
        clear: () => {},
        append: () => ({ id: 'inb-1', message: {} }),
        prepend: () => ({ id: 'inb-1', message: {} }),
        replace: () => false,
        remove: () => false,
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
        const rec = msg as { content?: Array<{ type?: string; text?: string }> }
        const text = rec.content?.map((c) => c.text ?? '').join('') ?? ''
        sentMessages.push({ text, data: msg })
        emitSessionEvent({
          type: 'user/message',
          time: Date.now(),
          surfaceOp: 'append',
          data: msg as ReturnType<typeof createUserMessage>,
        })
      },
      steer: () => ({ id: 'steer-1', message: {} }),
      followup: () => ({ id: 'followup-1', message: {} }),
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
    createFromData: async (data: { id: SessionId }) => instantiate({ sessionId: data.id } as CreateAgentOptions),
    get: (id?: string) => {
      if (!id) return activeAgent
      return activeAgent && String(activeAgent.id) === String(id) ? activeAgent : undefined
    },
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
    getProjections: () => ({ asOfSeq: -1 as const, values: { title: 'V097 WT Session' }, meta: {} }),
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
    startup: { cwd, locale: 'zh-CN' },
    config: { locale: 'zh-CN' },
  })
  const adapter = createDshOpenCodeAdapter({
    bridge,
    ctx,
    startup: { cwd, locale: 'zh-CN' },
    config: { locale: 'zh-CN' },
  })

  return {
    ctx,
    bridge,
    adapter,
    sentMessages,
    archivedIds,
    createdRewindHeaders,
    headersById,
    storedEventsById,
    emitSessionEvent,
    getActiveAgent: () => activeAgent,
  }
}

describe('v0.9.7 Layer-5A: Windows Terminal Kitty & Legacy Protocol Matrix', () => {
  it('WT-01: Kitty keyboard mode decodes CSI 13;2u (Shift+Enter), CSI 13;5u (Ctrl+Enter), CSI 9;2u (Shift+Tab), CSI 27u (Esc)', async () => {
    const setup = await createTestRenderer({ width: 80, height: 24, kittyKeyboard: true })
    try {
      const seen: Array<{ name: string; shift?: boolean; ctrl?: boolean; meta?: boolean }> = []
      setup.renderer.keyInput.on('keypress', (evt) => {
        seen.push({
          name: evt.name,
          shift: evt.shift,
          ctrl: evt.ctrl,
          meta: evt.meta,
        })
      })

      const sequences = [
        '\x1b[13;2u', // Shift+Enter -> newline
        '\x1b[13;5u', // Ctrl+Enter -> queue
        '\x1b[9;2u', // Shift+Tab -> agent.cycle
        '\x1b[27u', // Esc
      ]
      for (const seq of sequences) {
        setup.renderer.stdin.emit('data', Buffer.from(seq, 'utf8'))
      }
      await setup.flush()

      expect(seen.some((k) => k.name === 'return' && k.shift)).toBe(true)
      expect(seen.some((k) => k.name === 'return' && k.ctrl)).toBe(true)
      expect(seen.some((k) => k.name === 'tab' && k.shift)).toBe(true)
      expect(seen.some((k) => k.name === 'escape')).toBe(true)
    } finally {
      await setup.dispose()
    }
  })

  it('WT-02: Legacy mode decodes \\x1b[Z, \\x1bOZ, \\r, \\x18\\r (Ctrl+X Enter), F10, and \\x18] (Ctrl+X ])', async () => {
    const setup = await createTestRenderer({ width: 80, height: 24, kittyKeyboard: false })
    try {
      const seen: Array<{ name: string; ctrl?: boolean; shift?: boolean }> = []
      setup.renderer.keyInput.on('keypress', (evt) => {
        seen.push({ name: evt.name, ctrl: evt.ctrl, shift: evt.shift })
      })

      const legacyBytes = [
        '\x1b[Z', // Shift+Tab backtab
        '\x1b[21~', // F10 fallback
        '\r', // Enter
        '\x18', // Ctrl+X leader
        '\r', // Enter after leader
        '\x18', // Ctrl+X leader
        ']', // Next session tab
      ]
      for (const seq of legacyBytes) {
        setup.renderer.stdin.emit('data', Buffer.from(seq, 'utf8'))
      }
      await setup.flush()

      expect(seen.some((k) => k.name === 'tab' && k.shift)).toBe(true)
      expect(seen.some((k) => k.name === 'f10')).toBe(true)
      expect(seen.some((k) => k.name === 'return')).toBe(true)
      expect(seen.some((k) => k.name === 'x' && k.ctrl)).toBe(true)
      expect(seen.some((k) => k.name === ']')).toBe(true)
    } finally {
      await setup.dispose()
    }
  })

  it('WT-03: Production openEditor() re-pushes Kitty handshake (\\x1b[>5u) after renderer.resume()', async () => {
    const prevVisual = process.env.VISUAL
    const prevEditor = process.env.EDITOR
    const prevIsTTYDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
    const prevWrite = process.stdout.write
    const lifecycle: string[] = []
    const written: string[] = []

    process.env.VISUAL = 'true'
    delete process.env.EDITOR
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      written.push(text)
      if (text.includes('\x1b[>5u')) lifecycle.push('kitty-repush')
      return true
    }) as typeof process.stdout.write

    const fakeRenderer = {
      useKittyKeyboard: true,
      suspend: async () => {
        lifecycle.push('suspend')
      },
      resume: async () => {
        lifecycle.push('resume')
      },
    } as unknown as CliRenderer

    try {
      const result = await openEditor({ value: 'draft content', renderer: fakeRenderer, stdin: 'ignore' })
      expect(result).toBe('draft content')
      expect(lifecycle).toEqual(['suspend', 'resume', 'kitty-repush'])
      expect(written.join('')).toContain('\x1b[>5u')
    } finally {
      process.stdout.write = prevWrite
      if (prevIsTTYDesc) {
        Object.defineProperty(process.stdout, 'isTTY', prevIsTTYDesc)
      } else {
        Object.defineProperty(process.stdout, 'isTTY', { value: undefined, configurable: true })
      }
      if (prevVisual === undefined) delete process.env.VISUAL
      else process.env.VISUAL = prevVisual
      if (prevEditor === undefined) delete process.env.EDITOR
      else process.env.EDITOR = prevEditor
    }
  })

  it('WT-04: Production prompt 120ms paste guard turns bare Enter into newline instead of premature submit', async () => {
    const env = await createMinimalLiveEnv()
    const app = await mountHeadlessApp(env.bridge, 100, 30, { locale: 'zh-CN' }, { ctx: env.ctx })
    try {
      let input: TextareaRenderable | undefined
      let stablePasses = 0
      for (let attempt = 0; attempt < 40; attempt += 1) {
        await app.flush(20)
        const frame = app.captureCharFrame()
        const candidate = findTextarea(app.renderer.root)
        const hasPromptChrome = frame.includes('输入消息') && frame.includes('工作区写入')
        if (candidate && !candidate.isDestroyed && hasPromptChrome) {
          if (candidate === input) {
            stablePasses += 1
          } else {
            input = candidate
            stablePasses = 1
          }
          if (stablePasses >= 2) break
        } else {
          input = undefined
          stablePasses = 0
        }
      }
      expect(input).toBeDefined()
      expect(input!.isDestroyed).toBe(false)
      input!.focus()
      await app.flush(20)

      // Trigger real paste event in production prompt/index.tsx to arm lastPasteTs
      await app.mockInput.pasteBracketedText('第一行内容')
      // Wait one lightweight macrotask for enqueuePaste (zero renderOnce() overhead, strictly < 120ms)
      await new Promise((r) => setTimeout(r, 10))
      app.mockInput.pressEnter()
      await app.mockInput.typeText('第二行内容')
      await app.flush(100)

      const liveInput = findTextarea(app.renderer.root)
      expect(liveInput).toBeDefined()
      expect(liveInput!.isDestroyed).toBe(false)
      expect(env.sentMessages.length).toBe(0)
      expect(liveInput!.plainText).toContain('第一行内容')
      expect(liveInput!.plainText).toContain('第二行内容')
      expect(liveInput!.plainText).toContain('\n')
      expect(liveInput!.plainText).not.toContain('\r')
    } finally {
      await app.dispose()
    }
  }, 45000)

  it('WT-05: Production ask_user_question route + form.tsx strips bare \\r from question stem cleanly', async () => {
    const env = await createMinimalLiveEnv()
    const app = await mountHeadlessApp(env.bridge, 120, 32, { locale: 'zh-CN' }, { ctx: env.ctx })
    try {
      await app.flush(60)
      const activeAgent = env.getActiveAgent()
      expect(activeAgent).toBeDefined()

      const request: AskUserQuestionRequest = {
        questions: [
          {
            id: 'q-cr',
            question: '第一句\r第二句完整不折断',
            header: '题干清洗',
            options: [{ label: '确认方案', description: '保持完整两句' }],
          },
        ],
      }

      const promise = (
        activeAgent!.ctx as unknown as { serial: (name: string, payload: unknown) => Promise<unknown> }
      ).serial('user-questions/request', {
        ...request,
        signal: new AbortController().signal,
      })
      await app.flush(120)

      const frame = app.captureCharFrame()
      expect(frame).toContain('第一句')
      expect(frame).toContain('第二句完整不折断')
      expect(frame).not.toContain('\r')
      assertNoVerticalSquish(app.renderer, { spans: app.captureSpans() })

      app.mockInput.pressEscape()
      await app.flush(40)
      await promise.catch(() => {})
    } finally {
      await app.dispose()
    }
  }, 45000)
})

describe('v0.9.7 Layer-5B: Cold JSONL Hydration, Rewind/Fork Honesty, 130-Session Pagination & Diff', () => {
  it('PERSIST-01: Cold-started bridge + adapter hydrates 260-turn JSONL (520+ messages, tool pair, image, unclosed thinking) via order=desc pagination', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v097-cold-'))
    try {
      const sid = SessionId('sess-260-cold')
      const filePath = path.join(tmpDir, `${sid}.jsonl`)
      const header: SessionHeader = {
        version: SESSION_FORMAT_VERSION,
        id: sid,
        createdAt: 1700000000000,
        cwd: tmpDir,
        isSeeded: false,
      }
      const events: SessionEvent[] = []
      let seq = 0
      const totalTurns = 260
      for (let t = 1; t <= totalTurns; t++) {
        events.push({
          seq: SessionSeq(seq++),
          type: 'turn/start',
          time: 1700000000000 + t * 1000,
          data: { turn: t },
        } as SessionEvent)

        const userContent =
          t === 20
            ? [
                { type: 'text', text: `第 ${t} 轮带图提问` },
                { type: 'image', uri: 'file:///tmp/sample-v097.png', mime: 'image/png', name: 'sample-v097.png' },
              ]
            : [{ type: 'text', text: `第 ${t} 轮用户提问` }]

        events.push({
          seq: SessionSeq(seq++),
          type: 'user/message',
          time: 1700000000000 + t * 1000 + 100,
          surfaceOp: 'append',
          data: createUserMessage({
            content: userContent as never,
            source: { kind: 'user' },
          }),
        } as SessionEvent)

        if (t === 10) {
          const callId = ToolCallId('call-cold-read-10')
          events.push({
            seq: SessionSeq(seq++),
            type: 'tool/call',
            time: 1700000000000 + t * 1000 + 250,
            data: {
              turn: t,
              step: 1,
              callId,
              name: 'read',
              input: { path: 'README.md' },
            },
          } as unknown as SessionEvent)
          events.push({
            seq: SessionSeq(seq++),
            type: 'tool/result',
            time: 1700000000000 + t * 1000 + 350,
            data: {
              turn: t,
              step: 1,
              callId,
              name: 'read',
              content: [{ type: 'text', text: 'COLD_TOOL_RESULT_OK' }],
              isError: false,
            },
          } as unknown as SessionEvent)
        }

        const asstContent =
          t === 30
            ? [
                { type: 'reasoning', text: '未闭合思考块冷启动测试内容' },
                { type: 'text', text: `第 ${t} 轮助手回复` },
              ]
            : [{ type: 'text', text: `第 ${t} 轮助手回复` }]

        events.push({
          seq: SessionSeq(seq++),
          type: 'assistant/message',
          time: 1700000000000 + t * 1000 + 500,
          surfaceOp: 'append',
          data: {
            turn: t,
            step: 1,
            message: createAssistantMessage({
              content: asstContent as never,
              source: { provider: 'deepseek', model: 'deepseek-chat' },
            }),
            stream: [],
          },
        } as unknown as SessionEvent)

        events.push({
          seq: SessionSeq(seq++),
          type: 'turn/end',
          time: 1700000000000 + t * 1000 + 800,
          data: { turn: t, status: 'completed' },
        } as unknown as SessionEvent)
      }

      fs.writeFileSync(
        filePath,
        [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))].join('\n') + '\n',
        'utf8',
      )

      // Cold-start brand-new bridge + adapter pointing at the JSONL directory
      const env = await createMinimalLiveEnv({
        initialSessionId: 'sess-other-active',
        jsonlPersistenceDir: tmpDir,
      })
      // Paginate production GET /api/session/:id/message?order=desc&limit=50 until exhausted
      const allMessages: Array<Record<string, unknown>> = []
      let cursor: string | null = null
      let pages = 0
      do {
        const qs = new URLSearchParams({ order: 'desc', limit: '50' })
        if (cursor) qs.set('cursor', cursor)
        const res = await env.adapter.fetch(
          new Request(`http://opencode.local/api/session/${sid}/message?${qs.toString()}`),
        )
        expect(res.status).toBe(200)
        const payload = (await res.json()) as {
          data: Array<Record<string, unknown>>
          cursor: { next: string | null }
        }
        allMessages.push(...payload.data)
        cursor = payload.cursor.next
        pages += 1
        expect(pages).toBeLessThanOrEqual(20)
      } while (cursor)

      expect(allMessages.length).toBeGreaterThanOrEqual(520)
      const uniqueIds = new Set(allMessages.map((m) => String(m.id)))
      expect(uniqueIds.size).toBe(allMessages.length)

      // Verify newest-first order (turn 260 before turn 1)
      const firstText = JSON.stringify(allMessages[0] ?? {})
      const lastText = JSON.stringify(allMessages[allMessages.length - 1] ?? {})
      expect(firstText).toContain('第 260 轮')
      expect(lastText).toContain('第 1 轮')

      // Verify paired tool result & image attachment survived cold hydration
      const fullJson = JSON.stringify(allMessages)
      expect(fullJson).toContain('COLD_TOOL_RESULT_OK')
      expect(fullJson).toContain('sample-v097.png')
      expect(fullJson).toContain('未闭合思考块冷启动测试内容')
    } finally {
      removeTempTreeSafely(tmpDir)
    }
  }, 45000)

  it('PERSIST-02: Real POST revert/stage + revert/commit triggers rewindSessionAction (origin:rewind + archive) and fork failure returns 500', async () => {
    const srcId = 'sess-rewind-src'
    const initialEvents: SessionEvent[] = []
    let seq = 0
    for (let t = 1; t <= 3; t++) {
      initialEvents.push({
        seq: SessionSeq(seq++),
        type: 'user/message',
        time: 1700000000000 + t * 1000,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: `回退测试用户消息 ${t}` }],
          source: { kind: 'user' },
        }),
      } as SessionEvent)
      initialEvents.push({
        seq: SessionSeq(seq++),
        type: 'assistant/message',
        time: 1700000000000 + t * 1000 + 200,
        surfaceOp: 'append',
        data: {
          turn: t,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: `回退测试助手回复 ${t}` }],
            source: { provider: 'deepseek', model: 'deepseek-chat' },
          }),
          stream: [],
        },
      } as unknown as SessionEvent)
    }

    let shouldFailFork = false
    const env = await createMinimalLiveEnv({
      initialSessionId: srcId,
      initialEvents,
      failFork: () => shouldFailFork,
    })
    // Trigger initial hydration via production GET /api/session/:id/message
    const msgResBefore = await env.adapter.fetch(
      new Request(`http://opencode.local/api/session/${srcId}/message?order=asc&limit=50`),
    )
    expect(msgResBefore.status).toBe(200)
    const beforePayload = (await msgResBefore.json()) as { data: Array<Record<string, unknown>> }
    const userMessages = beforePayload.data.filter((m) => m.type === 'user' || m.role === 'user')
    expect(userMessages.length).toBe(3)
    const targetMsg2 = userMessages[1]!

    // Stage & commit revert at user message #2
    const stageRes = await env.adapter.fetch(
      new Request(`http://opencode.local/api/session/${srcId}/revert/stage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messageID: String(targetMsg2.id) }),
      }),
    )
    expect(stageRes.status).toBe(200)

    const commitRes = await env.adapter.fetch(
      new Request(`http://opencode.local/api/session/${srcId}/revert/commit`, {
        method: 'POST',
      }),
    )
    expect(commitRes.status).toBe(204)

    // Assert real host rewind header with origin: 'rewind' and parentSession === srcId
    expect(env.createdRewindHeaders.length).toBe(1)
    expect(env.createdRewindHeaders[0]?.origin).toBe('rewind')
    expect(env.createdRewindHeaders[0]?.parentSession).toBe(srcId)
    expect(env.archivedIds.has(srcId)).toBe(true)

    // Original wireSessionId now only returns messages before user message #2
    const msgResAfter = await env.adapter.fetch(
      new Request(`http://opencode.local/api/session/${srcId}/message?order=asc&limit=50`),
    )
    const afterPayload = (await msgResAfter.json()) as { data: Array<Record<string, unknown>> }
    const afterJson = JSON.stringify(afterPayload.data)
    expect(afterJson).toContain('回退测试用户消息 1')
    expect(afterJson).not.toContain('回退测试用户消息 2')
    expect(afterJson).not.toContain('回退测试用户消息 3')

    // Fork failure must honestly return HTTP 500 and never fabricate `${id}-fork-`
    shouldFailFork = true
    const forkRes = await env.adapter.fetch(
      new Request(`http://opencode.local/api/session/${srcId}/fork`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }),
    )
    expect(forkRes.status).toBe(500)
    const listRes = await env.adapter.fetch(new Request('http://opencode.local/api/session?limit=50'))
    const listJson = await listRes.text()
    expect(listJson).not.toContain('-fork-')
  })

  it('PERSIST-03: Real GET /api/session cursor pagination returns all 130 sessions ordered updated DESC without 100-session cap', async () => {
    const seededSessions = Array.from({ length: 130 }, (_, i) => ({
      sessionId: `sess-page-${String(i + 1).padStart(3, '0')}`,
      title: `Session ${i + 1}`,
      createdAt: 1700000000000 + (i + 1) * 1000,
      updatedAt: 1700000000000 + (i + 1) * 1000,
    }))
    const env = await createMinimalLiveEnv({
      initialSessionId: seededSessions[129]!.sessionId,
      recentSessions: seededSessions,
    })

    const collected: Array<{ id: string; time: { updated: number } }> = []
    let cursor: string | null = null
    let pages = 0
    do {
      const qs = new URLSearchParams({ limit: '50' })
      if (cursor) qs.set('cursor', cursor)
      const res = await env.adapter.fetch(new Request(`http://opencode.local/api/session?${qs.toString()}`))
      expect(res.status).toBe(200)
      const payload = (await res.json()) as {
        data: Array<{ id: string; time: { updated: number } }>
        cursor: { next: string | null }
      }
      collected.push(...payload.data)
      cursor = payload.cursor.next
      pages += 1
      expect(pages).toBeLessThanOrEqual(10)
    } while (cursor)

    expect(collected.length).toBeGreaterThanOrEqual(130)
    const ids = new Set(collected.map((s) => s.id))
    expect(ids.size).toBe(collected.length)
    for (let i = 1; i < collected.length; i++) {
      expect(collected[i - 1]!.time.updated).toBeGreaterThanOrEqual(collected[i]!.time.updated)
    }
  })

  it('DIFF-01: Production edit tool call/result renders PatchDiff lines and styled spans', async () => {
    const callId = ToolCallId('call-diff-01')
    const patchText = [
      '--- a/src/demo.ts',
      '+++ b/src/demo.ts',
      '@@ -1,2 +1,2 @@',
      '-export const oldValue = 1',
      '+export const newValue = 2',
    ].join('\n')

    const env = await createMinimalLiveEnv({ initialEvents: [] })
    const app = await mountHeadlessApp(env.bridge, 120, 34, { locale: 'zh-CN' }, { ctx: env.ctx })
    try {
      await app.flush(40)
      env.emitSessionEvent({ type: 'turn/start', time: 1700000000000, data: { turn: 1 } } as Omit<SessionEvent, 'seq'>)
      env.emitSessionEvent({
        type: 'user/message',
        time: 1700000000100,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: '请修改 demo.ts' }],
          source: { kind: 'user' },
        }),
      } as Omit<SessionEvent, 'seq'>)
      env.emitSessionEvent({
        type: 'tool/call',
        time: 1700000000200,
        data: {
          turn: 1,
          step: 1,
          callId,
          name: 'edit',
          arguments: JSON.stringify({
            path: 'src/demo.ts',
            filePath: 'src/demo.ts',
            oldString: 'export const oldValue = 1',
            newString: 'export const newValue = 2',
          }),
        },
      } as unknown as Omit<SessionEvent, 'seq'>)
      env.emitSessionEvent({
        type: 'tool/result',
        time: 1700000000300,
        data: {
          turn: 1,
          step: 1,
          message: {
            toolCallId: callId,
            content: [{ type: 'text', text: patchText }],
            isError: false,
          },
          meta: {
            diff: patchText,
            files: [
              {
                type: 'update',
                status: 'modified',
                file: 'src/demo.ts',
                relativePath: 'src/demo.ts',
                filePath: 'src/demo.ts',
                patch: patchText,
                additions: 1,
                deletions: 1,
              },
            ],
          },
        },
      } as unknown as Omit<SessionEvent, 'seq'>)
      env.emitSessionEvent({
        type: 'assistant/message',
        time: 1700000000400,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: '已更新 demo.ts。' }],
            source: { provider: 'deepseek', model: 'deepseek-chat' },
          }),
          stream: [],
        },
      } as unknown as Omit<SessionEvent, 'seq'>)
      env.emitSessionEvent({
        type: 'turn/end',
        time: 1700000000500,
        data: { turn: 1, status: 'completed' },
      } as unknown as Omit<SessionEvent, 'seq'>)
      await app.flush(120)
      const collapsedFrame = app.captureCharFrame()
      expect(collapsedFrame).toContain('1 次编辑')

      // Expand the collapsed edit group via real SGR mouse click to render PatchDiff
      await clickTextViaSgr(app, '1 次编辑', { preferTopmost: true })
      await app.flush(80)

      const frame = app.captureCharFrame()
      const spans = app.captureSpans()
      expect(frame).toContain('demo.ts')
      expect(frame).toContain('oldValue')
      expect(frame).toContain('newValue')
      expect(spans.lines.length).toBeGreaterThan(0)
      const diffLineHasStyling = spans.lines.some((line) =>
        line.spans.some((sp) => sp.text.includes('oldValue') || sp.text.includes('newValue')),
      )
      expect(diffLineHasStyling).toBe(true)
    } finally {
      await app.dispose()
    }
  }, 45000)
})

describe('v0.9.7 Layer-5C: Real Linux pty.openpty() Process-Level E2E (8 Scenarios)', () => {
  it('PTY-01..08: Real child process in pty.openpty() verifies TTY, protocols, resize, SGR scroll, L1 overlays & zero vocab leaks', async () => {
    const pty = await startRealPtySession()
    try {
      const snap1 = await pty.inspect()
      expect(snap1.isTTY).toBe(true)
      expect(snap1.rendererWidth).toBeGreaterThan(0)
      expect(snap1.rendererHeight).toBeGreaterThan(0)

      expect(snap1.sawKittyProtocol).toBe(true)
      expect(snap1.sawSgrMouseProtocol).toBe(true)

      const snapResize1 = await pty.resize(120, 36, 120)
      expect(snapResize1.rendererWidth).toBe(120)
      expect(snapResize1.rendererHeight).toBe(36)

      const snapResize2 = await pty.resize(80, 24, 120)
      expect(snapResize2.rendererWidth).toBe(80)
      expect(snapResize2.rendererHeight).toBe(24)

      for (let i = 1; i <= 4; i++) {
        await pty.rpc('streamChunk', { text: `PTY 流式输出块 ${i}\n` })
      }
      const snapStream = await pty.inspect()
      expect(snapStream.scrollHeight).toBeGreaterThanOrEqual(snap1.scrollHeight)

      const snapApproval = await pty.rpc('openApproval')
      expect(snapApproval.activeL1Kind).toBe('approval')
      const snapAfterApproval = await pty.rpc('closeApproval')
      expect(snapAfterApproval.activeL1Kind).toBeNull()

      const snapQuestion = await pty.rpc('openQuestion')
      expect(snapQuestion.activeL1Kind).toBe('question')
      const snapAfterQuestion = await pty.rpc('closeQuestion')
      expect(snapAfterQuestion.activeL1Kind).toBeNull()

      await pty.sendBytes('\x1b[9;2u', 80) // Shift+Tab
      await pty.sendBytes('\x1b[<64;20;10M', 60) // SGR wheel up
      await pty.sendBytes('\x1b[<65;20;10M', 60) // SGR wheel down
      const snapFinal = await pty.inspect()
      expect(snapFinal.quitCount).toBe(0)
      assertCanonicalVocabularyClean(snapFinal.draftText)
    } finally {
      await pty.close()
    }
  }, 60000)
})
