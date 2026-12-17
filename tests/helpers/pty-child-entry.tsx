import net from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import type {
  Agent,
  AgentCancelCause,
  AgentHandle,
  AgentStatus,
  AssistantStreamFrame,
  CreateAgentOptions,
  ModelSelection,
  ResumeAgentOptions,
  TurnBoundaryProjection,
} from '@deepseek-ai/dsh-agent'
import {
  createAssistantMessage,
  createUserMessage,
  LlmAttemptId,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import {
  SESSION_FORMAT_VERSION,
  SessionLogOffset,
  SessionSeq,
  type Session,
  type SessionEvent,
  type SessionHeader,
} from '@deepseek-ai/dsh-session'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import {
  createCliRenderer,
  InputRenderable,
  ScrollBoxRenderable,
  TextareaRenderable,
  type Renderable,
} from '@opentui/core'
import { render } from '@opentui/solid'
import { DshOpenCodeApp } from '../../src/app.tsx'
import {
  DEFAULT_SIDEBAR_MIN_COLUMNS,
  detectTerminalAdaptation,
} from '../../src/bridge/adaptive-schema.ts'
import { createCordisTuiBridge } from '../../src/bridge/cordis-store.ts'
import { destroyCliRendererSafely } from '../../src/index.tsx'

const sockPath = process.env.DSH_V071_PTY_SOCK
if (!sockPath) {
  process.stderr.write('Missing DSH_V071_PTY_SOCK\n')
  process.exit(2)
}

async function main(): Promise<void> {
  const ctx = new Context()
  const storedEvents: SessionEvent[] = []
  let nextSeq = 0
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

  const instantiate = async (opts: CreateAgentOptions | ResumeAgentOptions): Promise<AgentHandle> => {
    const sessionId = 'sessionId' in opts ? opts.sessionId : opts.resumeSessionId
    const header: SessionHeader = Object.freeze({
      version: SESSION_FORMAT_VERSION,
      id: sessionId,
      createdAt: 1700000000000,
      cwd: '/workspace/pty-regression',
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
      currentBatchPublication: undefined,
      readEvents: async (fromSeq = 0, toSeq = storedEvents.length) =>
        Object.freeze(storedEvents.slice(fromSeq, toSeq)),
      snapshotEvents: (fromSeq = 0, toSeq = storedEvents.length) =>
        Object.freeze(storedEvents.slice(fromSeq, toSeq)),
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
      name: `pty-agent-${sessionId}`,
      apply() {},
    })

    let selectedModel: ModelSelection = { provider: 'deepseek', model: 'deepseek-chat' }
    let currentStatus: AgentStatus = 'idle'
    const cancelCauses: AgentCancelCause[] = []
    const followupMessages: UserMessage[] = []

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
        nextTurn: [],
        nextStep: [],
        clear: () => {},
        append: () => {},
        prepend: () => {},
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
      cancel: (cause: AgentCancelCause) => {
        cancelCauses.push(cause)
      },
      whenIdle: async () => {},
      runMaintenance: async <T,>(task: (signal: AbortSignal) => Promise<T>) =>
        task(new AbortController().signal),
      send: () => {},
      followup: (msg: UserMessage) => {
        followupMessages.push(msg)
      },
      steer: () => {},
      inject: () => {},
    } as unknown as Agent

    const setupRes = await opts.setup?.(agent.ctx, agent)
    if (setupRes && typeof setupRes === 'object' && 'commit' in setupRes) {
      setupRes.commit()
    }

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
    create: (opts: CreateAgentOptions) => instantiate(opts),
    resume: (opts: ResumeAgentOptions) => instantiate(opts),
    get: () => activeAgent,
    list: () => (activeAgent ? [activeAgent] : []),
    turnBoundaryOf: (): TurnBoundaryProjection => ({
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    }),
    withInitiator: <T,>(_agent: Agent, op: () => T): T => op(),
    withoutInitiator: <T,>(op: () => T): T => op(),
    currentInitiator: () => undefined,
  })

  ctx.provide('commands', {
    list: () => [
      { name: 'compact', description: 'Compact conversation history' },
      { name: 'clear', description: 'Clear transcript' },
    ],
    find: () => undefined,
    execute: async () => undefined,
  })

  ctx.provide('tools', {
    get: () => undefined,
    getAll: () => [],
  })

  ctx.provide('sessionProjections', {
    getProjections: () => ({ asOfSeq: -1 as const, values: { title: 'PTY Regression Suite' }, meta: {} }),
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
    startup: { cwd: '/workspace/pty-regression', locale: 'en-US' },
    config: { locale: 'en-US' },
  })

  const emitSessionEvent = (eventWithoutSeq: Omit<SessionEvent, 'seq'>): SessionSeq => {
    const seq = SessionSeq(nextSeq++)
    const ev = { ...eventWithoutSeq, seq } as SessionEvent
    storedEvents.push(ev)
    ;(ctx.emit as unknown as (name: string, s: Session, e: SessionEvent) => void)(
      'session/event',
      activeSession!,
      ev,
    )
    return seq
  }

  const emitStreamFrame = (frame: AssistantStreamFrame): void => {
    ;(activeAgent!.ctx.emit as unknown as (name: string, payload: { frame: AssistantStreamFrame }) => void)(
      'agent/assistant-stream',
      { frame },
    )
  }

  const setActiveAgentStatus = (nextStatus: AgentStatus): void => {
    ;(activeAgent as unknown as { status: AgentStatus }).status = nextStatus
    ;(activeAgent!.ctx.emit as unknown as (n: string, p: { status: AgentStatus }) => void)(
      'agent/status',
      { status: nextStatus },
    )
  }

  emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
  emitSessionEvent({
    type: 'user/message',
    time: 1700000000110,
    surfaceOp: 'append',
    data: createUserMessage({
      content: [{ type: 'text', text: 'Verify real PTY keyboard, mouse wheel, L1 drawer, and SIGWINCH matrix' }],
      source: { kind: 'user' },
    }),
  })
  emitSessionEvent({
    type: 'assistant/message',
    time: 1700000000120,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [
          {
            type: 'text',
            text: Array.from(
              { length: 108 },
              (_, i) => `PTY transcript row ${String(i + 1).padStart(3, '0')}: deterministic CliRenderer scroll line`,
            ).join('\n'),
          },
        ],
        source: { provider: 'deepseek', model: 'deepseek-chat' },
      }),
      stream: [],
    },
  })

  const adaptation = detectTerminalAdaptation(ctx, undefined, DEFAULT_SIDEBAR_MIN_COLUMNS)
  let quitCount = 0

  const renderer = await createCliRenderer({
    externalOutputMode: 'passthrough',
    targetFps: 60,
    gatherStats: false,
    exitOnCtrlC: false,
    useKittyKeyboard: {},
    autoFocus: false,
    openConsoleOnError: false,
    useMouse: true,
    environment: process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : undefined,
  })
  renderer.setMaxListeners(20)

  let resolveMountedReady!: () => void
  const mountedReadyPromise = new Promise<void>((resolve) => {
    resolveMountedReady = resolve
  })

  await render(
    () => (
      <DshOpenCodeApp
        bridge={bridge}
        ctx={ctx}
        startup={{ cwd: '/workspace/pty-regression', resumeSessionId: bridge.state.sessionId }}
        initialAdaptation={adaptation}
        config={{ locale: 'en-US' }}
        onRequestQuit={() => {
          quitCount += 1
        }}
        onReady={() => {
          resolveMountedReady()
        }}
      />
    ),
    renderer,
  )
  await mountedReadyPromise
  await new Promise<void>((r) => setTimeout(r, 80))

  function findAll<T extends Renderable>(pred: (n: Renderable) => n is T): T[] {
    const out: T[] = []
    const walk = (n: Renderable) => {
      if (pred(n)) out.push(n)
      for (const c of n.getChildren()) walk(c)
    }
    walk(renderer.root)
    return out
  }

  let activeApprovalAbort: AbortController | undefined
  let activeQuestionAbort: AbortController | undefined
  let activePlanAbort: AbortController | undefined
  let streamRev = 1
  let streamIdx = 0
  let streamStarted = false
  let activeAttemptSeq = 1
  let currentAttemptId = LlmAttemptId(`att-pty-stream-${activeAttemptSeq}`)

  const waitFrame = async (ms = 45): Promise<void> => {
    renderer.requestRender()
    await new Promise<void>((r) => setTimeout(r, ms))
  }

  const inspectState = async () => {
    await waitFrame(45)
    const allScrollBoxes = findAll((n): n is ScrollBoxRenderable => n instanceof ScrollBoxRenderable)
    const leftScrollBoxes = allScrollBoxes.filter((b) => b.screenX < 24)
    const sb = leftScrollBoxes[0] ?? allScrollBoxes[0]
    const l1Sb = leftScrollBoxes.length > 1 ? leftScrollBoxes[leftScrollBoxes.length - 1] : undefined
    const textareas = findAll((n): n is TextareaRenderable => n instanceof TextareaRenderable)
    const inputs = findAll((n): n is InputRenderable => n instanceof InputRenderable)
    const promptTextarea = textareas[textareas.length - 1]
    const promptInput: Renderable | undefined = promptTextarea ?? inputs[inputs.length - 1]
    const draftValue = promptTextarea
      ? promptTextarea.plainText
      : inputs[inputs.length - 1]?.value ?? ''
    let promptBarBox: Renderable | null = promptInput ?? null
    if (promptBarBox?.parent) promptBarBox = promptBarBox.parent
    if (promptBarBox?.parent && promptBarBox.parent.height <= 10) promptBarBox = promptBarBox.parent

    const maxScrollTop = sb ? Math.max(0, sb.scrollHeight - sb.viewport.height) : 0
    return {
      isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
      rendererWidth: renderer.width,
      rendererHeight: renderer.height,
      scrollTop: sb?.scrollTop ?? -1,
      scrollHeight: sb?.scrollHeight ?? 0,
      viewportHeight: sb?.viewport.height ?? 0,
      maxScrollTop,
      stickyScroll: sb?.stickyScroll ?? false,
      transcriptRect: sb
        ? { x: sb.screenX, y: sb.screenY, width: sb.width, height: sb.height }
        : null,
      promptInputRect: promptInput
        ? {
            x: promptInput.screenX,
            y: promptInput.screenY,
            width: promptInput.width,
            height: promptInput.height,
          }
        : null,
      promptBarRect: promptBarBox
        ? {
            x: promptBarBox.screenX,
            y: promptBarBox.screenY,
            width: promptBarBox.width,
            height: promptBarBox.height,
            bottom: promptBarBox.screenY + promptBarBox.height,
          }
        : null,
      draftText: draftValue,
      quitCount,
      activeL1Kind: bridge.state.l1Queue?.[0]?.kind ?? null,
      l1ScrollTop: l1Sb?.scrollTop ?? null,
      l1ScrollHeight: l1Sb?.scrollHeight ?? null,
      l1ViewportHeight: l1Sb?.viewport.height ?? null,
    }
  }

  const server = net.createServer((conn) => {
    let buf = ''
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        nl = buf.indexOf('\n')
        if (!line) continue
        void (async () => {
          try {
            const cmd = JSON.parse(line) as { op: string; text?: string }
            if (cmd.op === 'inspect') {
              const snap = await inspectState()
              conn.write(JSON.stringify({ ok: true, snap }) + '\n')
            } else if (cmd.op === 'reset') {
              activeApprovalAbort?.abort()
              activeApprovalAbort = undefined
              activeQuestionAbort?.abort()
              activeQuestionAbort = undefined
              activePlanAbort?.abort()
              activePlanAbort = undefined
              if (streamStarted) {
                emitStreamFrame({
                  type: 'end',
                  attemptId: currentAttemptId,
                  revision: streamRev++,
                  index: streamIdx,
                  outcome: { kind: 'cancelled', cause: 'user' },
                } as unknown as AssistantStreamFrame)
                setActiveAgentStatus('idle')
                streamStarted = false
              }
              quitCount = 0
              const textareas = findAll((n): n is TextareaRenderable => n instanceof TextareaRenderable)
              for (const ta of textareas) {
                if (!ta.isDestroyed) ta.clear()
              }
              const scrollBoxes = findAll((n): n is ScrollBoxRenderable => n instanceof ScrollBoxRenderable)
              const sb = scrollBoxes.find((b) => b.screenX < 24) ?? scrollBoxes[0]
              if (sb && !sb.isDestroyed) {
                sb.stickyScroll = true
                sb.scrollTo(sb.scrollHeight)
              }
              const snap = await inspectState()
              conn.write(JSON.stringify({ ok: true, snap }) + '\n')
            } else if (cmd.op === 'openApproval') {
              activeApprovalAbort?.abort()
              activeApprovalAbort = new AbortController()
              const req: ApprovalRequest = {
                agent: activeAgent!,
                toolName: 'bash',
                reason: 'Execute diagnostic script',
                signal: activeApprovalAbort.signal,
              }
              ;(activeAgent!.ctx.emit as unknown as (n: string, r: ApprovalRequest) => void)(
                'approval/request',
                req,
              )
              const snap = await inspectState()
              conn.write(JSON.stringify({ ok: true, snap }) + '\n')
            } else if (cmd.op === 'closeApproval') {
              activeApprovalAbort?.abort()
              activeApprovalAbort = undefined
              const snap = await inspectState()
              conn.write(JSON.stringify({ ok: true, snap }) + '\n')
            } else if (cmd.op === 'openQuestion') {
              activeQuestionAbort?.abort()
              activeQuestionAbort = new AbortController()
              const req: AskUserQuestionRequest = {
                questions: [
                  {
                    id: 'q-1',
                    header: 'Target',
                    question: 'Select deliverable output format',
                    options: [
                      { label: 'PPTX', description: '5-slide executive presentation' },
                      { label: 'PDF', description: 'Rendered briefing document' },
                    ],
                  },
                ],
                signal: activeQuestionAbort.signal,
              }
              ;(activeAgent!.ctx.emit as unknown as (n: string, r: AskUserQuestionRequest) => void)(
                'user-questions/request',
                req,
              )
              const snap = await inspectState()
              conn.write(JSON.stringify({ ok: true, snap }) + '\n')
            } else if (cmd.op === 'closeQuestion') {
              activeQuestionAbort?.abort()
              activeQuestionAbort = undefined
              const snap = await inspectState()
              conn.write(JSON.stringify({ ok: true, snap }) + '\n')
            } else if (cmd.op === 'openLongPlan') {
              activePlanAbort?.abort()
              activePlanAbort = new AbortController()
              const planLines = [
                '# Multi-Page Execution Plan',
                ...Array.from({ length: 10 }, (_, i) => `- Step ${i + 1}: validate module boundary and assertions`),
              ].join('\n')
              const req = {
                questions: [
                  {
                    id: 'plan-review',
                    header: 'Execution Plan',
                    question: planLines,
                    detail: planLines,
                    intent: { kind: 'plan-review' },
                  },
                ],
                signal: activePlanAbort.signal,
              } as unknown as AskUserQuestionRequest
              ;(activeAgent!.ctx.emit as unknown as (n: string, r: AskUserQuestionRequest) => void)(
                'user-questions/request',
                req,
              )
              const snap = await inspectState()
              conn.write(JSON.stringify({ ok: true, snap }) + '\n')
            } else if (cmd.op === 'closePlan') {
              activePlanAbort?.abort()
              activePlanAbort = undefined
              const snap = await inspectState()
              conn.write(JSON.stringify({ ok: true, snap }) + '\n')
            } else if (cmd.op === 'streamChunk') {
              if (!streamStarted) {
                streamStarted = true
                activeAttemptSeq += 1
                currentAttemptId = LlmAttemptId(`att-pty-stream-${activeAttemptSeq}`)
                streamRev = 1
                streamIdx = 0
                setActiveAgentStatus('running')
                emitStreamFrame({
                  type: 'start',
                  attemptId: currentAttemptId,
                  turn: 2,
                  step: 1,
                  revision: streamRev++,
                } as unknown as AssistantStreamFrame)
              }
              emitStreamFrame({
                type: 'chunk',
                attemptId: currentAttemptId,
                revision: streamRev++,
                index: streamIdx++,
                time: Date.now(),
                chunk: {
                  type: 'text-delta',
                  text: cmd.text ?? `Live stream chunk ${streamIdx} during SIGWINCH verification\n`,
                },
              } as unknown as AssistantStreamFrame)
              const snap = await inspectState()
              conn.write(JSON.stringify({ ok: true, snap }) + '\n')
            } else if (cmd.op === 'shutdown') {
              conn.write(JSON.stringify({ ok: true }) + '\n')
              server.close()
              await Promise.allSettled([
                destroyCliRendererSafely(renderer, 800),
                bridge.dispose(),
              ])
              process.exit(0)
            } else {
              conn.write(JSON.stringify({ ok: false, error: `Unknown op: ${cmd.op}` }) + '\n')
            }
          } catch (err) {
            conn.write(
              JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }) + '\n',
            )
          }
        })()
      }
    })
  })

  server.listen(sockPath)
}

void main().catch((err) => {
  process.stderr.write(`PTY child fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
  process.exit(1)
})
