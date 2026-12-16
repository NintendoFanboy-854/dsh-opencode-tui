import { Buffer } from 'node:buffer'
import { Context } from '@deepseek-ai/cordis'
import type {
  Agent,
  AgentCancelCause,
  AgentHandle,
  AgentStatus,
  CreateAgentOptions,
  ModelSelection,
  ResumeAgentOptions,
  TurnBoundaryProjection,
} from '@deepseek-ai/dsh-agent'
import {
  CommandId,
  type CommandDescriptor,
  type CommandExecution,
  type CommandSubmitAttachment,
} from '@deepseek-ai/dsh-commands'
import type { FileReferenceCandidate } from '@deepseek-ai/dsh-file-reference'
import {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
  LlmAttemptId,
  ToolCallId,
  type LlmModelInfo,
  type LlmProviderInfo,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import {
  SESSION_FORMAT_VERSION,
  SessionId,
  SessionLogOffset,
  SessionSeq,
  type Session,
  type SessionEvent,
  type SessionHeader,
} from '@deepseek-ai/dsh-session'
import type {
  SessionRecord,
  SessionTitleObservationResult,
} from '@deepseek-ai/dsh-session-query'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import { describe, expect, it, vi } from 'vitest'
import { extractContentBlocksText } from '../src/bridge/adaptive-schema.ts'
import { createCordisTuiBridge, looksLikeLoopbackOAuthCallback } from '../src/bridge/cordis-store.ts'

interface MockAgentRecord {
  readonly agent: Agent
  readonly handle: AgentHandle
  readonly followupMessages: UserMessage[]
  readonly steerMessages: UserMessage[]
  readonly cancelCauses: AgentCancelCause[]
  readonly selectSpy: ReturnType<typeof vi.fn>
}

function createTerminalBashTool(): ToolDefinition {
  return {
    name: 'bash',
    description: 'Execute shell command',
    parameters: {
      type: 'object',
      properties: { command: { type: 'string' } },
    },
    output: {
      schema: { type: 'object', properties: { output: { type: 'string' } } },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: async () => ({ output: 'ok' }),
    presentCall: (args: unknown) => {
      const cmd =
        args && typeof args === 'object' && 'command' in args && typeof args.command === 'string'
          ? args.command
          : 'bash'
      return {
        card: 'terminal',
        title: cmd,
        cwd: '/workspace/demo',
      }
    },
    presentResult: (_args, result) => ({
      card: 'terminal',
      title: 'pnpm test',
      output: extractContentBlocksText(result.content),
      exitCode: result.isError ? 1 : 0,
    }),
  }
}

function buildHistoricalSeedEvents(): SessionEvent[] {
  const userMsg = createUserMessage({
    content: [{ type: 'text', text: 'Run the test suite' }],
    source: { kind: 'user' },
  })
  const callId = ToolCallId('call-hist-1')
  const toolResultMsg = createToolResultMessage({
    callId,
    content: [{ type: 'text', text: 'All 8 checks passed' }],
    isError: false,
  })
  const assistantMsg = createAssistantMessage({
    content: [
      { type: 'reasoning', text: 'Inspecting test output...' },
      { type: 'text', text: 'The test suite passed cleanly.' },
    ],
    source: { provider: 'deepseek', model: 'deepseek-chat' },
  })

  return [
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
      data: userMsg,
    },
    {
      type: 'step/start',
      seq: SessionSeq(2),
      time: 1700000000200,
      data: { turn: 1, step: 1 },
    },
    {
      type: 'tool/call',
      seq: SessionSeq(3),
      time: 1700000000250,
      data: {
        turn: 1,
        step: 1,
        callId,
        name: 'bash',
        arguments: '{"command":"pnpm test"}',
      },
    },
    {
      type: 'tool/result',
      seq: SessionSeq(4),
      time: 1700000000300,
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        message: toolResultMsg,
      },
    },
    {
      type: 'assistant/message',
      seq: SessionSeq(5),
      time: 1700000000400,
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        message: assistantMsg,
        stream: [],
        usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
      },
    },
    {
      type: 'step/end',
      seq: SessionSeq(6),
      time: 1700000000450,
      data: { turn: 1, step: 1 },
    },
    {
      type: 'turn/end',
      seq: SessionSeq(7),
      time: 1700000000500,
      data: { turn: 1, reason: { kind: 'completed' } },
    },
    {
      type: 'turn/start',
      seq: SessionSeq(8),
      time: 1700000000600,
      data: { turn: 2 },
    },
    {
      type: 'turn/end',
      seq: SessionSeq(9),
      time: 1700000000650,
      data: { turn: 2, reason: { kind: 'completed' } },
    },
  ]
}

function createInMemoryCordisHarness(options?: {
  persistedLogs?: Record<string, SessionEvent[]>
  persistedTitles?: Record<string, string>
  webServerOrigin?: string
}) {
  const ctx = new Context()
  const persistedLogs = new Map<string, SessionEvent[]>(
    Object.entries(options?.persistedLogs ?? {}),
  )
  const persistedTitles = new Map<string, string>(
    Object.entries(options?.persistedTitles ?? {}),
  )

  let defaultSelection: ModelSelection = {
    provider: 'deepseek',
    model: 'deepseek-chat',
  }

  const liveSessions = new Map<SessionId, Session>()
  const liveAgents = new Map<SessionId, Agent>()
  const agentRecords = new Map<string, MockAgentRecord>()
  const turnCounters = new Map<SessionId, number>()

  const currentSelectionSpy = vi.fn((): ModelSelection => ({ ...defaultSelection }))
  const saveSelectionSpy = vi.fn(async (next: ModelSelection): Promise<void> => {
    defaultSelection = { ...next }
  })

  ctx.provide('agentDefaultModel', {
    currentSelection: currentSelectionSpy,
    saveSelection: saveSelectionSpy,
  })

  if (options?.webServerOrigin) {
    ctx.provide('webServer', {
      getOrigin: () => options.webServerOrigin!,
    })
  }

  ctx.provide('sessions', {
    messageProjections: [],
    registerMessageProjection: () => async () => {},
    enter: (session: Session) => {
      liveSessions.set(session.id, session)
      return () => {
        liveSessions.delete(session.id)
      }
    },
    announce: () => {},
    flush: async () => true,
    get: (id: SessionId) => liveSessions.get(id),
    list: () => [...liveSessions.values()],
  })

  async function instantiateAgent(params: {
    sessionId: SessionId
    cwd: string
    events: readonly SessionEvent[]
    agentOptions: CreateAgentOptions['agentOptions']
    setup: CreateAgentOptions['setup']
  }): Promise<AgentHandle> {
    const { sessionId, cwd, events, agentOptions, setup } = params
    const storedEvents = [...events]
    let maxTurn = 0
    for (const evt of storedEvents) {
      if (evt.type === 'turn/start' && evt.data.turn > maxTurn) {
        maxTurn = evt.data.turn
      }
    }
    turnCounters.set(sessionId, maxTurn)

    const header: SessionHeader = Object.freeze({
      version: SESSION_FORMAT_VERSION,
      id: sessionId,
      createdAt: 1700000000000,
      cwd,
      isSeeded: false,
    })

    const session = {
      id: sessionId,
      header,
      inheritedEventCount: SessionLogOffset(0),
      firstLiveSeq: SessionLogOffset(storedEvents.length),
      firstLifecycleSeq: SessionLogOffset(storedEvents.length),
      get seq() {
        return SessionLogOffset(storedEvents.length)
      },
      currentBatchPublication: undefined,
      readEvents: vi.fn(async (fromSeq = 0, toSeqExclusive = storedEvents.length) => {
        await Promise.resolve()
        return Object.freeze(storedEvents.slice(fromSeq, toSeqExclusive))
      }),
      snapshotEvents: (fromSeq = 0, toSeqExclusive = storedEvents.length) =>
        Object.freeze(storedEvents.slice(fromSeq, toSeqExclusive)),
      eventAt: (seq: number) => storedEvents[seq],
      ownEvents: () => [...storedEvents],
      isOwnSeq: () => true,
      requestHeader: () => undefined,
      requestContext: () => undefined,
      toolHistory: () => ({ tools: [], updates: [] }),
      deriveMessages: () => [],
      deriveEventMessage: () => null,
      surface: { nodes: [], contentGeneration: 0 },
    } as unknown as Session

    const agentFiber = await ctx.plugin({
      name: `mock-agent-${sessionId}`,
      apply() {},
    })

    let selectedModel: ModelSelection | undefined =
      agentOptions?.provider && agentOptions.model
        ? { provider: agentOptions.provider, model: agentOptions.model }
        : undefined

    const selectSpy = vi.fn((next: Readonly<ModelSelection>) => {
      selectedModel = { ...next }
    })

    const followupMessages: UserMessage[] = []
    const steerMessages: UserMessage[] = []
    const cancelCauses: AgentCancelCause[] = []
    let currentStatus: AgentStatus = 'idle'

    const agent = {
      id: sessionId,
      options: agentOptions ?? {},
      session,
      model: {
        current: () => (selectedModel ? { ...selectedModel } : undefined),
        select: selectSpy,
      },
      inbox: {
        nextTurn: [],
        nextStep: [],
        clear: vi.fn(),
        append: vi.fn(),
        prepend: vi.fn(),
        replace: vi.fn(() => false),
        remove: vi.fn(() => false),
        splice: vi.fn(() => []),
      },
      get status() {
        return currentStatus
      },
      set status(next: AgentStatus) {
        currentStatus = next
      },
      ctx: agentFiber.ctx,
      cancel: vi.fn((cause: AgentCancelCause) => {
        cancelCauses.push(cause)
      }),
      whenIdle: vi.fn(async () => {}),
      runMaintenance: vi.fn(async <T>(task: (signal: AbortSignal) => Promise<T>) =>
        task(new AbortController().signal),
      ),
      send: vi.fn(),
      followup: vi.fn((msg: UserMessage) => {
        followupMessages.push(msg)
      }),
      steer: vi.fn((msg: UserMessage) => {
        steerMessages.push(msg)
      }),
      inject: vi.fn(),
    } as unknown as Agent

    const setupResult = await setup?.(agent.ctx, agent)
    if (setupResult && typeof setupResult === 'object' && 'commit' in setupResult) {
      setupResult.commit()
    }

    liveSessions.set(sessionId, session)
    liveAgents.set(sessionId, agent)
    persistedLogs.set(sessionId, storedEvents)

    let disposed = false
    const handle: AgentHandle = {
      agent,
      dispose: vi.fn(async () => {
        if (disposed) return
        disposed = true
        liveAgents.delete(sessionId)
        liveSessions.delete(sessionId)
        await agentFiber.dispose()
      }),
    }

    agentRecords.set(sessionId, {
      agent,
      handle,
      followupMessages,
      steerMessages,
      cancelCauses,
      selectSpy,
    })

    return handle
  }

  const createSpy = vi.fn(async (opts: CreateAgentOptions): Promise<AgentHandle> => {
    return instantiateAgent({
      sessionId: opts.sessionId,
      cwd: opts.meta?.cwd ?? '/workspace/demo',
      events: opts.seed ?? [],
      agentOptions: opts.agentOptions,
      setup: opts.setup,
    })
  })

  const resumeSpy = vi.fn(async (opts: ResumeAgentOptions): Promise<AgentHandle> => {
    const existingLog = persistedLogs.get(opts.resumeSessionId) ?? []
    return instantiateAgent({
      sessionId: opts.resumeSessionId,
      cwd: '/workspace/demo',
      events: existingLog,
      agentOptions: opts.agentOptions,
      setup: opts.setup,
    })
  })

  ctx.provide('agents', {
    create: createSpy,
    resume: resumeSpy,
    get: (id: SessionId) => liveAgents.get(id),
    list: () => [...liveAgents.values()],
    turnBoundaryOf: (session: Session): TurnBoundaryProjection => ({
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: turnCounters.get(session.id) ?? 0,
    }),
    withInitiator: <T>(_agent: Agent, operation: () => T): T => operation(),
    withoutInitiator: <T>(operation: () => T): T => operation(),
    currentInitiator: () => undefined,
  })

  const commandDescriptors: readonly CommandDescriptor[] = [
    { name: 'compact', description: 'Compact conversation history' },
    { name: 'clear', description: 'Clear current conversation' },
  ]

  const executeCommandSpy = vi.fn(
    async (
      _agent: Agent,
      line: string,
      _attachments: readonly CommandSubmitAttachment[],
      signal: AbortSignal,
    ): Promise<CommandExecution | undefined> => {
      expect(signal).toBeInstanceOf(AbortSignal)
      if (line.trim() === '/compact') {
        return {
          commandId: CommandId('cmd-compact-1'),
          result: { kind: 'success', text: 'Compacted active conversation' },
        }
      }
      return undefined
    },
  )

  ctx.provide('commands', {
    list: vi.fn((_agent: Agent) => commandDescriptors),
    find: vi.fn((_agent: Agent, name: string) =>
      commandDescriptors.find((item) => item.name === name),
    ),
    execute: executeCommandSpy,
  })

  const bashTool = createTerminalBashTool()
  ctx.provide('tools', {
    get: vi.fn((name: string) => (name === 'bash' ? bashTool : undefined)),
    getAll: vi.fn(() => [bashTool]),
  })

  ctx.provide('sessionProjections', {
    getProjections: vi.fn(() => ({
      asOfSeq: -1 as const,
      values: { title: 'Active workspace session' },
      meta: {},
    })),
    summaryKeys: vi.fn(() => new Set<string>()),
    onChanged: vi.fn(() => () => {}),
    onEventChanged: vi.fn(() => () => {}),
  })

  const providers: LlmProviderInfo[] = [
    { id: 'deepseek', name: 'DeepSeek' },
    { id: 'anthropic', name: 'Anthropic' },
  ]
  const modelsByProvider: Record<string, LlmModelInfo[]> = {
    deepseek: [
      { provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' },
      { provider: 'deepseek', id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
    ],
    anthropic: [{ provider: 'anthropic', id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
  }

  ctx.provide('llm', {
    listProviders: vi.fn(() => providers),
    listModels: vi.fn(async (provider: string) => modelsByProvider[provider] ?? []),
  })

  const listSessionsSpy = vi.fn(async (_signal?: AbortSignal): Promise<SessionRecord[]> => {
    const records: SessionRecord[] = []
    let index = 0
    for (const sessionKey of persistedLogs.keys()) {
      const sid = SessionId(sessionKey)
      records.push({
        header: {
          version: SESSION_FORMAT_VERSION,
          id: sid,
          createdAt: 1700000000000 + index * 1000,
          cwd: '/workspace/demo',
          isSeeded: false,
        },
        live: liveSessions.has(sid),
        persisted: true,
      })
      index += 1
    }
    return records
  })

  const readTitleSnapshotsSpy = vi.fn(
    async (
      ids: readonly SessionId[],
      _signal?: AbortSignal,
    ): Promise<SessionTitleObservationResult[]> => {
      return ids.map((sid) => {
        const header: SessionHeader = {
          version: SESSION_FORMAT_VERSION,
          id: sid,
          createdAt: 1700000000000,
          cwd: '/workspace/demo',
          isSeeded: false,
        }
        const titleText = persistedTitles.get(sid)
        return {
          sessionId: sid,
          status: 'fulfilled',
          value: titleText
            ? {
                session: header,
                title: {
                  title: titleText,
                  messageSeqs: [SessionSeq(1)],
                  source: { kind: 'user' },
                  eventSeq: SessionSeq(2),
                  updatedAt: 1700000000500,
                },
              }
            : { session: header },
        }
      })
    },
  )

  ctx.provide('sessionQuery', {
    listSessions: listSessionsSpy,
    readTitleSnapshots: readTitleSnapshotsSpy,
  })

  const fileListSpy = vi.fn(
    async (
      _agent: Agent,
      query: string,
      signal: AbortSignal,
    ): Promise<FileReferenceCandidate[]> => {
      expect(signal).toBeInstanceOf(AbortSignal)
      const candidates: FileReferenceCandidate[] = [
        { path: 'src/bridge/cordis-store.ts', kind: 'file' },
        { path: 'src/bridge/adaptive-schema.ts', kind: 'file' },
        { path: 'src/components', kind: 'directory' },
      ]
      return candidates.filter((item) => item.path.startsWith(query))
    },
  )

  ctx.provide('fileReferences', {
    list: fileListSpy,
  })

  return {
    ctx,
    agentRecords,
    createSpy,
    resumeSpy,
    executeCommandSpy,
    currentSelectionSpy,
    saveSelectionSpy,
    listSessionsSpy,
    readTitleSnapshotsSpy,
    fileListSpy,
  }
}

describe('createCordisTuiBridge lifecycle and event store', () => {
  it('replays async session.readEvents() history on resume and forwards default agentOptions', async () => {
    const harness = createInMemoryCordisHarness({
      persistedLogs: {
        'sess-resume-1': buildHistoricalSeedEvents(),
      },
      persistedTitles: {
        'sess-resume-1': 'Historical test run',
      },
    })

    const bridge = await createCordisTuiBridge({
      ctx: harness.ctx,
      startup: {
        cwd: '/workspace/demo',
        resumeSessionId: 'sess-resume-1',
      },
    })

    expect(harness.currentSelectionSpy).toHaveBeenCalled()
    expect(harness.resumeSpy).toHaveBeenCalledTimes(1)
    const resumeArg = harness.resumeSpy.mock.calls[0]?.[0]
    expect(resumeArg?.resumeSessionId).toBe('sess-resume-1')
    expect(resumeArg?.agentOptions).toEqual({
      provider: 'deepseek',
      model: 'deepseek-chat',
    })

    expect(bridge.state.sessionId).toBe('sess-resume-1')
    expect(bridge.state.provider).toBe('deepseek')
    expect(bridge.state.model).toBe('deepseek-chat')
    expect(bridge.state.activeTurn).toBe(2)

    const userItems = bridge.state.transcript.filter((item) => item.kind === 'user')
    const toolItems = bridge.state.transcript.filter((item) => item.kind === 'tool')
    const assistantItems = bridge.state.transcript.filter((item) => item.kind === 'assistant')

    expect(userItems.length).toBe(1)
    expect(userItems[0]?.text).toContain('Run the test suite')

    expect(toolItems.length).toBe(1)
    expect(toolItems[0]?.card.status).toBe('completed')
    expect(toolItems[0]?.card.callView.card).toBe('terminal')
    expect(toolItems[0]?.card.resultView?.card).toBe('terminal')

    expect(assistantItems.length).toBe(1)
    expect(assistantItems[0]?.streaming).toBe(false)
    expect(assistantItems[0]?.text).toContain('The test suite passed cleanly.')
    expect(assistantItems[0]?.reasoning).toContain('Inspecting test output...')

    await bridge.dispose()
  })

  it('reconciles live agent/assistant-stream chunks with committed session/event records', async () => {
    const harness = createInMemoryCordisHarness()
    const bridge = await createCordisTuiBridge({
      ctx: harness.ctx,
      startup: { cwd: '/workspace/demo' },
    })

    expect(harness.createSpy).toHaveBeenCalledTimes(1)
    expect(harness.createSpy.mock.calls[0]?.[0]?.agentOptions).toEqual({
      provider: 'deepseek',
      model: 'deepseek-chat',
    })

    const record = harness.agentRecords.get(bridge.state.sessionId)
    expect(record).toBeDefined()
    if (!record) throw new Error('missing active agent record')
    const { agent } = record

    agent.ctx.emit('agent/status', { agent, status: 'running' })
    expect(bridge.state.agentStatus).toBe('running')

    const attemptId = LlmAttemptId('attempt-live-1')
    agent.ctx.emit('agent/assistant-stream', {
      agent,
      frame: {
        type: 'start',
        attemptId,
        revision: 1,
        turn: 1,
        step: 1,
      },
    })
    agent.ctx.emit('agent/assistant-stream', {
      agent,
      frame: {
        type: 'chunk',
        attemptId,
        revision: 1,
        index: 0,
        time: 1700000001000,
        chunk: {
          type: 'reasoning-delta',
          index: 0,
          text: 'Checking schema fields...',
        },
      },
    })
    agent.ctx.emit('agent/assistant-stream', {
      agent,
      frame: {
        type: 'chunk',
        attemptId,
        revision: 1,
        index: 1,
        time: 1700000001020,
        chunk: {
          type: 'text-delta',
          index: 1,
          text: 'Projected 4 ',
        },
      },
    })
    agent.ctx.emit('agent/assistant-stream', {
      agent,
      frame: {
        type: 'chunk',
        attemptId,
        revision: 1,
        index: 2,
        time: 1700000001040,
        chunk: {
          type: 'text-delta',
          index: 1,
          text: 'controls.',
        },
      },
    })

    const midStreamAssistants = bridge.state.transcript.filter((item) => item.kind === 'assistant')
    expect(midStreamAssistants.length).toBe(1)
    expect(midStreamAssistants[0]?.streaming).toBe(true)
    expect(midStreamAssistants[0]?.reasoning).toBe('Checking schema fields...')
    expect(midStreamAssistants[0]?.text).toBe('Projected 4 controls.')

    const committedMessage = createAssistantMessage({
      content: [
        { type: 'reasoning', text: 'Checking schema fields...' },
        { type: 'text', text: 'Projected 4 controls.' },
      ],
      source: { provider: 'deepseek', model: 'deepseek-chat' },
    })
    const committedEvent: SessionEvent<'assistant/message'> = {
      type: 'assistant/message',
      seq: SessionSeq(2),
      time: 1700000001100,
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        message: committedMessage,
        stream: [],
        usage: { inputTokens: 60, outputTokens: 15, totalTokens: 75 },
      },
    }

    agent.ctx.emit('session/event', agent.session, committedEvent)
    agent.ctx.emit('agent/assistant-stream', {
      agent,
      frame: {
        type: 'end',
        attemptId,
        revision: 1,
        index: 3,
        outcome: {
          kind: 'committed',
          eventType: 'assistant/message',
          seq: SessionSeq(2),
        },
      },
    })
    agent.ctx.emit('agent/status', { agent, status: 'idle' })

    const finalAssistants = bridge.state.transcript.filter((item) => item.kind === 'assistant')
    expect(finalAssistants.length).toBe(1)
    expect(finalAssistants[0]?.streaming).toBe(false)
    expect(finalAssistants[0]?.text).toBe('Projected 4 controls.')
    expect(finalAssistants[0]?.reasoning).toBe('Checking schema fields...')
    expect(bridge.state.agentStatus).toBe('idle')

    await bridge.dispose()
  })

  it('executes slash commands with an AbortSignal and routes followup versus steer prompts', async () => {
    const harness = createInMemoryCordisHarness()
    const bridge = await createCordisTuiBridge({
      ctx: harness.ctx,
      startup: { cwd: '/workspace/demo' },
    })

    const record = harness.agentRecords.get(bridge.state.sessionId)
    expect(record).toBeDefined()
    if (!record) throw new Error('missing active agent record')

    await bridge.submitInput('/compact')
    expect(harness.executeCommandSpy).toHaveBeenCalledTimes(1)
    expect(record.followupMessages.length).toBe(0)
    expect(record.steerMessages.length).toBe(0)

    await bridge.submitInput('Explain adaptive schema', 'followup')
    expect(record.followupMessages.length).toBe(1)
    expect(extractContentBlocksText(record.followupMessages[0]?.content ?? [])).toBe(
      'Explain adaptive schema',
    )
    expect(record.steerMessages.length).toBe(0)

    await bridge.submitInput('Use concise examples', 'steer')
    expect(record.steerMessages.length).toBe(1)
    expect(extractContentBlocksText(record.steerMessages[0]?.content ?? [])).toBe(
      'Use concise examples',
    )

    bridge.cancelActiveTurn()
    expect(record.cancelCauses).toEqual([{ kind: 'user' }])

    await bridge.selectModel('deepseek', 'deepseek-reasoner')
    expect(record.selectSpy).toHaveBeenCalledWith({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
    })
    expect(bridge.state.provider).toBe('deepseek')
    expect(bridge.state.model).toBe('deepseek-reasoner')

    await bridge.dispose()
  })

  it('switches historical sessions, creates new sessions, and resolves @file mention lines', async () => {
    const harness = createInMemoryCordisHarness({
      persistedLogs: {
        'sess-archived-2': buildHistoricalSeedEvents(),
      },
      persistedTitles: {
        'sess-archived-2': 'Archived schema work',
      },
    })

    const bridge = await createCordisTuiBridge({
      ctx: harness.ctx,
      startup: { cwd: '/workspace/demo' },
    })

    const initialSessionId = bridge.state.sessionId
    const initialRecord = harness.agentRecords.get(initialSessionId)

    const sessions = await bridge.refreshSessions()
    const archivedRow = sessions.find((row) => row.sessionId === 'sess-archived-2')
    expect(archivedRow).toBeDefined()
    expect(archivedRow?.title).toBe('Archived schema work')

    const prefixBeforeCursor = 'inspect @src/br'
    const inputLine = `${prefixBeforeCursor} please`
    const suggestions = await bridge.queryFileMentions(inputLine, prefixBeforeCursor.length)
    expect(harness.fileListSpy).toHaveBeenCalledTimes(1)
    expect(suggestions.length).toBe(2)
    expect(suggestions[0]?.formattedMention).toBe('@src/bridge/cordis-store.ts')
    expect(suggestions[0]?.replacementLine).toBe('inspect @src/bridge/cordis-store.ts please')

    const nonMention = await bridge.queryFileMentions('email user@example.com', 22)
    expect(nonMention).toEqual([])

    await bridge.switchSession('sess-archived-2')
    expect(bridge.state.sessionId).toBe('sess-archived-2')
    expect(initialRecord?.handle.dispose).toHaveBeenCalledTimes(1)
    expect(
      bridge.state.transcript.some(
        (item) => item.kind === 'assistant' && item.text.includes('passed cleanly'),
      ),
    ).toBe(true)

    await bridge.createNewSession()
    expect(bridge.state.sessionId).not.toBe('sess-archived-2')
    expect(bridge.state.transcript.filter((item) => item.kind === 'assistant')).toEqual([])

    await bridge.dispose()
  })

  it('handles approval/request, user-questions/request, AbortSignal cancellation, and idempotent dispose', async () => {
    const harness = createInMemoryCordisHarness()
    const bridge = await createCordisTuiBridge({
      ctx: harness.ctx,
      startup: { cwd: '/workspace/demo' },
    })

    const record = harness.agentRecords.get(bridge.state.sessionId)
    expect(record).toBeDefined()
    if (!record) throw new Error('missing active agent record')
    const { agent } = record

    const approvalController1 = new AbortController()
    const approvalPromise1 = agent.ctx.waterfall(
      'approval/request',
      {
        agent,
        toolName: 'bash',
        callId: ToolCallId('call-ap-1'),
        reason: 'Run build script',
        signal: approvalController1.signal,
      },
      async () => 'unavailable',
    )

    expect(bridge.state.pendingApprovals.length).toBe(1)
    const pendingApproval1 = bridge.state.pendingApprovals[0]
    expect(pendingApproval1?.toolName).toBe('bash')
    if (!pendingApproval1) throw new Error('missing pending approval')
    bridge.resolveApproval(pendingApproval1.id, 'allowed-once')
    expect(await approvalPromise1).toBe('allowed-once')
    expect(bridge.state.pendingApprovals.length).toBe(0)

    const approvalController2 = new AbortController()
    const approvalPromise2 = agent.ctx.waterfall(
      'approval/request',
      {
        agent,
        toolName: 'write',
        reason: 'Write config file',
        signal: approvalController2.signal,
      },
      async () => 'unavailable',
    )
    expect(bridge.state.pendingApprovals.length).toBe(1)
    approvalController2.abort()
    expect(await approvalPromise2).toBe('cancelled')
    expect(bridge.state.pendingApprovals.length).toBe(0)

    const questionController1 = new AbortController()
    const questionPromise1 = agent.ctx.waterfall(
      'user-questions/request',
      {
        agent,
        questions: [
          {
            id: 'theme-choice',
            question: 'Choose a color theme',
            options: [{ label: 'opencode' }, { label: 'tokyonight' }],
          },
        ],
        signal: questionController1.signal,
      },
      async () => ({ answers: [] }),
    )

    expect(bridge.state.pendingQuestions.length).toBe(1)
    const pendingQuestion1 = bridge.state.pendingQuestions[0]
    if (!pendingQuestion1) throw new Error('missing pending question')
    bridge.resolveUserQuestion(pendingQuestion1.id, {
      answers: [{ id: 'theme-choice', selected: ['tokyonight'] }],
    })
    expect(await questionPromise1).toEqual({
      answers: [{ id: 'theme-choice', selected: ['tokyonight'] }],
    })
    expect(bridge.state.pendingQuestions.length).toBe(0)

    const questionController2 = new AbortController()
    const dismissedPromise = agent.ctx.waterfall(
      'user-questions/request',
      {
        agent,
        questions: [{ id: 'confirm-edit', question: 'Proceed with edit?' }],
        signal: questionController2.signal,
      },
      async () => ({ answers: [] }),
    )

    const pendingQuestion2 = bridge.state.pendingQuestions[0]
    if (!pendingQuestion2) throw new Error('missing second pending question')
    bridge.dismissUserQuestion(pendingQuestion2.id)

    let caughtDismissError: unknown
    try {
      await dismissedPromise
    } catch (err) {
      caughtDismissError = err
    }
    expect(caughtDismissError).toBeInstanceOf(UserQuestionError)
    expect((caughtDismissError as UserQuestionError).code).toBe('ASK_CANCELLED')
    expect(bridge.state.pendingQuestions.length).toBe(0)

    const questionController3 = new AbortController()
    const abortedQuestionPromise = agent.ctx.waterfall(
      'user-questions/request',
      {
        agent,
        questions: [{ id: 'abort-check', question: 'Select target' }],
        signal: questionController3.signal,
      },
      async () => ({ answers: [] }),
    )
    expect(bridge.state.pendingQuestions.length).toBe(1)
    questionController3.abort()

    let caughtAbortError: unknown
    try {
      await abortedQuestionPromise
    } catch (err) {
      caughtAbortError = err
    }
    expect(caughtAbortError).toBeInstanceOf(UserQuestionError)
    expect((caughtAbortError as UserQuestionError).code).toBe('ASK_CANCELLED')
    expect(bridge.state.pendingQuestions.length).toBe(0)

    await bridge.dispose()
    await bridge.dispose()
    expect(record.handle.dispose).toHaveBeenCalledTimes(1)
  })
})

describe('L1 FIFO queue, Transient toast timer, inlineErrors, slash routes, and callback prompt interception', () => {
  it('enqueues approval, question, and exit_plan_mode in FIFO l1Queue order and settles plan review', async () => {
    const harness = createInMemoryCordisHarness()
    const bridge = await createCordisTuiBridge({
      ctx: harness.ctx,
      startup: { cwd: '/workspace/demo' },
    })
    const record = harness.agentRecords.get(bridge.state.sessionId)
    if (!record) throw new Error('missing active agent record')
    const { agent } = record

    const approvalP = agent.ctx.waterfall(
      'approval/request',
      { agent, toolName: 'bash', callId: 'call-fifo-1' as never, reason: 'Run migrations' },
      async () => 'rejected' as const,
    )
    const planP = agent.ctx.waterfall(
      'user-questions/request',
      {
        agent,
        questions: [
          {
            id: 'plan-review',
            header: 'Migration Plan',
            question: 'Review migration plan',
            detail: '# Migration Plan\n\n1. Backup\n2. Migrate',
            options: [{ label: 'Approve' }, { label: 'Keep planning' }],
            intent: { kind: 'plan-review', approve: 'Approve' },
          },
        ],
      },
      async () => ({ answers: [] }),
    )

    expect(bridge.state.l1Queue?.length).toBe(2)
    expect(bridge.state.l1Queue?.[0]?.kind).toBe('approval')
    expect(bridge.state.l1Queue?.[1]?.kind).toBe('plan-review')

    const first = bridge.state.l1Queue?.[0]
    if (!first || first.kind !== 'approval') throw new Error('expected approval head')
    bridge.resolveApproval(first.id, 'allowed-once')
    expect(await approvalP).toBe('allowed-once')

    expect(bridge.state.l1Queue?.length).toBe(1)
    const second = bridge.state.l1Queue?.[0]
    if (!second || second.kind !== 'plan-review') throw new Error('expected plan-review head')
    expect(second.item.title).toBe('Migration Plan')
    second.item.keepPlanning('Add rollback verification step')
    expect(await planP).toEqual({
      answers: [
        {
          id: 'plan-review',
          selected: ['Keep planning'],
          custom: 'Add rollback verification step',
        },
      ],
    })
    expect(bridge.state.l1Queue?.length).toBe(0)

    const approvePlanP = agent.ctx.waterfall(
      'user-questions/request',
      {
        agent,
        questions: [
          {
            id: 'plan-review',
            header: 'Final Plan',
            question: '# Final Plan\n\nShip release',
            options: [{ label: 'Approve' }, { label: 'Keep planning' }],
          },
        ],
      },
      async () => ({ answers: [] }),
    )
    const planHead = bridge.state.l1Queue?.[0]
    if (!planHead || planHead.kind !== 'plan-review') throw new Error('expected second plan-review')
    planHead.item.approve()
    expect(await approvePlanP).toEqual({
      answers: [{ id: 'plan-review', selected: ['Approve'] }],
    })

    await bridge.dispose()
  })

  it('auto-dismisses Transient toast after 3000 ms while persisting inlineErrors past 5000 ms', async () => {
    vi.useFakeTimers()
    try {
      const harness = createInMemoryCordisHarness()
      const bridge = await createCordisTuiBridge({
        ctx: harness.ctx,
        startup: { cwd: '/workspace/demo' },
      })

      bridge.pushToast?.('已保存配置')
      bridge.setInlineError?.('account', '回调端口不匹配')
      expect(bridge.state.activeToast?.message).toBe('已保存配置')
      expect(bridge.state.inlineErrors?.account).toBe('回调端口不匹配')

      vi.advanceTimersByTime(2999)
      expect(bridge.state.activeToast?.message).toBe('已保存配置')

      vi.advanceTimersByTime(1)
      expect(bridge.state.activeToast).toBeNull()
      expect(bridge.state.inlineErrors?.account).toBe('回调端口不匹配')

      vi.advanceTimersByTime(5000)
      expect(bridge.state.inlineErrors?.account).toBe('回调端口不匹配')

      bridge.clearInlineError?.('account')
      expect(bridge.state.inlineErrors?.account).toBeUndefined()

      await bridge.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('routes all v0.5.0 slash commands (/context, /stats, /timeline, /market, /team, /images, /copy) and toggles plan mode cleanly', async () => {
    const oscSequences: string[] = []
    const harness = createInMemoryCordisHarness({
      persistedLogs: {
        'sess-slash-1': buildHistoricalSeedEvents(),
      },
    })
    const bridge = await createCordisTuiBridge({
      ctx: harness.ctx,
      startup: { cwd: '/workspace/demo', resumeSessionId: 'sess-slash-1' },
      writeOsc52: (seq) => oscSequences.push(seq),
    })

    const slashToDialog: ReadonlyArray<readonly [string, string]> = [
      ['/login', 'account'],
      ['/account', 'account'],
      ['/mcp', 'mcp'],
      ['/plugins', 'plugins'],
      ['/market', 'plugins'],
      ['/skills', 'skills'],
      ['/jobs', 'tasks'],
      ['/team', 'tasks'],
      ['/schedule', 'tasks'],
      ['/changes', 'changes'],
      ['/sessions', 'sessions'],
      ['/timeline', 'sessions'],
      ['/status', 'status'],
      ['/context', 'status'],
      ['/stats', 'status'],
      ['/help', 'help'],
    ]
    for (const [cmd, expectedDialog] of slashToDialog) {
      await bridge.submitInput(cmd)
      expect(bridge.state.activeDialog).toBe(expectedDialog)
    }

    // /images with 0 images pushes toast without opening an empty modal
    bridge.setActiveDialog('none')
    await bridge.submitInput('/images')
    expect(bridge.state.activeDialog).toBe('none')
    expect(bridge.state.activeToast?.message).toContain('暂无可预览的图像')

    // Once an image deliverable is presented, /images opens image-preview modal with the image item
    const record = harness.agentRecords.get(bridge.state.sessionId)
    if (!record) throw new Error('missing active agent record')
    record.agent.ctx.emit('session/event', record.agent.session, {
      type: 'deliverables/presented',
      seq: SessionSeq(20),
      time: 1700000020000,
      data: {
        turn: 1,
        callId: 'call-img-deliv',
        files: [{ path: '/workspace/demo/chart.png', displayPath: 'chart.png', mediaType: 'image/png' }],
      },
    } as unknown as SessionEvent)
    await bridge.submitInput('/images')
    expect(bridge.state.activeDialog).toBe('image-preview')
    expect(bridge.state.imagePreview?.items.length).toBe(1)
    expect(bridge.state.imagePreview?.items[0]?.title).toContain('chart.png')

    await bridge.submitInput('/copy')
    expect(oscSequences.length).toBe(1)
    const expectedB64 = Buffer.from('The test suite passed cleanly.', 'utf8').toString('base64')
    expect(oscSequences[0]).toContain(`\x1b]52;c;${expectedB64}\x07`)

    await bridge.submitInput('/plan on')
    expect(bridge.state.collaborationMode).toBe('plan')
    await bridge.submitInput('/plan off')
    expect(bridge.state.collaborationMode).toBe('followup')

    await bridge.dispose()
  })

  it('projects deliverables/presented and workflow/* lifecycle events, tracks secret-safe promptHistory, and updates jumpToTurn', async () => {
    const harness = createInMemoryCordisHarness()
    const bridge = await createCordisTuiBridge({
      ctx: harness.ctx,
      startup: { cwd: '/workspace/demo' },
    })

    const record = harness.agentRecords.get(bridge.state.sessionId)
    if (!record) throw new Error('missing active agent record')
    const { agent } = record

    // Emit deliverables/presented session event -> appends DeliverablesBlock item in transcript
    agent.ctx.emit('session/event', agent.session, {
      type: 'deliverables/presented',
      seq: SessionSeq(10),
      time: 1700000010000,
      data: {
        turn: 1,
        callId: 'call-present-1',
        files: [
          {
            path: '/workspace/demo/artifacts/report.pdf',
            displayPath: 'artifacts/report.pdf',
            description: 'Architecture synthesis PDF',
          },
          {
            path: '/workspace/demo/artifacts/chart.png',
            displayPath: 'artifacts/chart.png',
            description: 'Latency breakdown chart',
            mediaType: 'image/png',
          },
        ],
      },
    } as unknown as SessionEvent)

    const delivItems = bridge.state.transcript.filter((it) => it.kind === 'deliverables')
    expect(delivItems.length).toBe(1)
    expect(delivItems[0]?.files.length).toBe(2)
    expect(delivItems[0]?.files[0]?.displayPath).toBe('artifacts/report.pdf')
    expect(delivItems[0]?.files[1]?.isImage).toBe(true)

    // Emit workflow/* lifecycle events on Cordis ctx -> updates bridge.state.fleet.workflows
    const emitDyn = harness.ctx.emit.bind(harness.ctx) as unknown as (event: string, ...args: unknown[]) => void
    const wfInfo = { runId: 'wf-ptc-1', name: 'parallel-audit', description: 'Verify modules' }
    emitDyn('workflow/start', wfInfo)
    emitDyn('workflow/phase', wfInfo, 'scanning')
    emitDyn('workflow/agent-start', wfInfo, { phase: 'analyzing' })
    emitDyn('workflow/log', wfInfo, 'Inspected 14 TypeScript modules')

    const runningWf = bridge.state.fleet?.workflows?.find((w) => w.runId === 'wf-ptc-1')
    expect(runningWf).toMatchObject({
      runId: 'wf-ptc-1',
      name: 'parallel-audit',
      status: 'running',
      currentPhase: 'analyzing',
      activeAgents: 1,
      totalAgents: 1,
      logs: ['Inspected 14 TypeScript modules'],
    })

    emitDyn('workflow/agent-end', wfInfo)
    emitDyn('workflow/end', wfInfo, { stopReason: 'completed', agentsStarted: 2 })
    const completedWf = bridge.state.fleet?.workflows?.find((w) => w.runId === 'wf-ptc-1')
    expect(completedWf).toMatchObject({
      status: 'completed',
      activeAgents: 0,
      totalAgents: 2,
    })

    // Prompt history records normal prompts/commands, deduplicates consecutive identical entries, and excludes sk- secrets
    await bridge.submitInput('First user prompt')
    await bridge.submitInput('First user prompt')
    await bridge.submitInput('Second user prompt')
    await bridge.submitInput('Use key ' + 'sk-' + 'secretToken1234567890abcd')
    expect(bridge.state.promptHistory).toEqual(['First user prompt', 'Second user prompt'])

    // jumpToTurn increments nonce and clamps turn index
    bridge.jumpToTurn?.(3)
    expect(bridge.state.scrollTargetTurn).toEqual({ turn: 3, nonce: 1 })
    bridge.jumpToTurn?.(1)
    expect(bridge.state.scrollTargetTurn).toEqual({ turn: 1, nonce: 2 })

    await bridge.dispose()
  })

  it('initializes custom callback port, emits OSC-52 clipboard sequences, and intercepts loopback /oauth/callback URLs in submitInput', async () => {
    const harness = createInMemoryCordisHarness({
      webServerOrigin: 'http://127.0.0.1:43123',
    })
    const oscSequences: string[] = []
    const bridge = await createCordisTuiBridge({
      ctx: harness.ctx,
      startup: { cwd: '/workspace/demo', port: 18923 },
      isSshSession: true,
      writeOsc52: (seq) => oscSequences.push(seq),
    })

    const record = harness.agentRecords.get(bridge.state.sessionId)
    if (!record) throw new Error('missing active agent record')

    expect(bridge.state.account?.webServerOrigin).toBe('http://127.0.0.1:43123')
    expect(bridge.state.account?.customCallbackOrigin).toBe('http://127.0.0.1:18923')
    expect(bridge.state.account?.callbackOrigin).toBe('http://127.0.0.1:18923')
    expect(bridge.state.account?.sshTunnelCommand).toContain('ssh -L 18923:127.0.0.1:43123 ')

    const sampleAuthUrl = 'https://platform.deepseek.com/dsh/authorize?authorize_id=att-osc-1&theme=dark'
    const copied = await bridge.copyToClipboard?.(sampleAuthUrl, '已复制登录授权链接')
    expect(copied).toBe(true)
    expect(oscSequences.length).toBe(1)
    const expectedB64 = Buffer.from(sampleAuthUrl, 'utf8').toString('base64')
    expect(oscSequences[0]).toContain(`\x1b]52;c;${expectedB64}\x07`)
    expect(bridge.state.activeToast?.message).toBe('已复制登录授权链接')

    expect(looksLikeLoopbackOAuthCallback('http://localhost:18923/oauth/callback?code=sec-99&state=st-1')).toBe(true)
    expect(looksLikeLoopbackOAuthCallback('https://platform.deepseek.com/dsh/authorize')).toBe(false)

    // Wrong port callback submitted directly into submitInput is intercepted: 0 transcript entries, 0 LLM followups
    await bridge.submitInput('http://127.0.0.1:9999/oauth/callback?code=never-leak-code&state=st-bad')
    expect(record.followupMessages.length).toBe(0)
    expect(record.steerMessages.length).toBe(0)
    expect(bridge.state.transcript.length).toBe(0)
    expect(bridge.state.inlineErrors?.prompt).toContain('18923')

    await bridge.dispose()
  })
})
