import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'
import {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
  LlmAttemptId,
  ToolCallId,
} from '@deepseek-ai/dsh-llm'
import { Renderable } from '@opentui/core'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { sanitizeChildShellEnvironment } from '../src/index.tsx'
import {
  bootIsolatedCordisRuntime,
  clickRenderable,
  createRealBridgeHarness,
  findAllClickableRenderablesByText,
  findClickableRenderableByText,
  findTranscriptScrollBox,
  mountHeadlessApp,
  PACKAGE_ROOT,
  removeTempTreeSafely,
  startRealPtySession,
  toDirectoryFileUrl,
  type ComposedEntryLike,
  type IsolatedCordisRuntime,
  type PtyInspectSnapshot,
  type PtyRect,
  type RealPtySession,
  type SandboxedBashRunResult,
} from './helpers/v071-harness.ts'

const perTestTempDirs: string[] = []

const FALLBACK_NON_TMP_ROOT = path.join(process.cwd(), '.vitest-tmp')

function makePerTestTempDir(prefix = 'dsh-v071-case-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  perTestTempDirs.push(dir)
  return dir
}

function makeNonSlashTmpDir(prefix = 'dsh-v071-nontmp-'): string {
  const sysTmp = os.tmpdir()
  const isSlashTmp = sysTmp === '/tmp' || sysTmp.startsWith('/tmp/') || sysTmp === '/private/tmp' || sysTmp.startsWith('/private/tmp/')
  const root = isSlashTmp ? FALLBACK_NON_TMP_ROOT : sysTmp
  if (isSlashTmp) {
    fs.mkdirSync(root, { recursive: true })
  }
  const dir = fs.mkdtempSync(path.join(root, prefix))
  perTestTempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (perTestTempDirs.length > 0) {
    const dir = perTestTempDirs.pop()
    if (dir) removeTempTreeSafely(dir)
  }
  try {
    if (fs.existsSync(FALLBACK_NON_TMP_ROOT) && fs.readdirSync(FALLBACK_NON_TMP_ROOT).length === 0) {
      fs.rmdirSync(FALLBACK_NON_TMP_ROOT)
    }
  } catch {
    // ignore cleanup race
  }
})

let sharedPtyPromise: Promise<RealPtySession> | undefined
let sharedCordisPromise: Promise<IsolatedCordisRuntime> | undefined

function getSharedPtySession(): Promise<RealPtySession> {
  if (!sharedPtyPromise) {
    sharedPtyPromise = startRealPtySession()
  }
  return sharedPtyPromise
}

function getSharedCordisRuntime(): Promise<IsolatedCordisRuntime> {
  if (!sharedCordisPromise) {
    sharedCordisPromise = bootIsolatedCordisRuntime()
  }
  return sharedCordisPromise
}

beforeAll(async () => {
  await Promise.all([getSharedPtySession(), getSharedCordisRuntime()])
}, 180000)

afterAll(async () => {
  if (sharedPtyPromise) {
    const pty = await sharedPtyPromise.catch(() => undefined)
    await pty?.close()
    sharedPtyPromise = undefined
  }
  if (sharedCordisPromise) {
    const cordis = await sharedCordisPromise.catch(() => undefined)
    await cordis?.dispose()
    sharedCordisPromise = undefined
  }
})

describe('v0.7.1 Streaming Zero-Remount, ReasoningBlock Continuity, Real-PTY Scroll Matrix & bwrap Office Pipeline', () => {
  it(
    'V071-01: preserves Solid store proxy and OpenTUI Renderable identity with zero remounts across >= 80 interleaved streaming deltas and holds mid-stream scrollTop',
    async () => {
      const harness = await createRealBridgeHarness({ maxTranscriptItems: 50, locale: 'en-US' })
      const setup = await mountHeadlessApp(harness.bridge, 100, 28, {
        maxTranscriptItems: 50,
        locale: 'en-US',
      })
      try {
        harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
        harness.emitSessionEvent({
          type: 'user/message',
          time: 1700000000110,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [
              {
                type: 'text',
                text: Array.from({ length: 18 }, (_, i) => `Seed user line ${i + 1}`).join('\n'),
              },
            ],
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
                {
                  type: 'text',
                  text: Array.from({ length: 24 }, (_, i) => `Seed assistant line ${i + 1}`).join(
                    '\n',
                  ),
                },
              ],
              source: { provider: 'deepseek', model: 'deepseek-reasoner' },
            }),
            stream: [],
          },
        })
        const seedCallId = ToolCallId('call-seed-v071-01')
        harness.emitSessionEvent({
          type: 'tool/call',
          time: 1700000000130,
          data: {
            turn: 1,
            step: 1,
            callId: seedCallId,
            name: 'bash',
            arguments: '{"command":"echo seed"}',
          },
        })
        harness.emitSessionEvent({
          type: 'tool/result',
          time: 1700000000140,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: createToolResultMessage({
              callId: seedCallId,
              content: [{ type: 'text', text: 'seed ok' }],
              isError: false,
            }),
          },
        })
        await setup.flush(40)

        expect(harness.bridge.state.transcript.length).toBe(3)
        const sb = findTranscriptScrollBox(setup.renderer.root)
        const streamColumn = sb.content
        expect(streamColumn.getChildren()[0]).toBeInstanceOf(Renderable)
        expect(streamColumn.getChildren().length).toBeGreaterThanOrEqual(2)

        const seedProxy0 = harness.bridge.state.transcript[0]!
        const seedProxy1 = harness.bridge.state.transcript[1]!
        const seedProxy2 = harness.bridge.state.transcript[2]!
        const seedRender0 = streamColumn.getChildren()[0]!
        const seedRender1 = streamColumn.getChildren()[1]!

        const maxBeforeStream = Math.max(0, sb.scrollHeight - sb.viewport.height)
        expect(maxBeforeStream).toBeGreaterThan(10)
        setup.mockInput.pressKey('b', { ctrl: true, meta: true })
        await setup.flush(30)
        const heldScrollTop = sb.scrollTop
        expect(heldScrollTop).toBeLessThan(maxBeforeStream)

        harness.setAgentStatus('running')
        const attemptId = LlmAttemptId('att-v071-zero-remount')
        let revision = 1
        let frameIndex = 0
        harness.emitStreamFrame({
          type: 'start',
          attemptId,
          turn: 2,
          step: 1,
          revision: revision++,
        } as unknown as AssistantStreamFrame)
        harness.emitStreamFrame({
          type: 'chunk',
          attemptId,
          revision: revision++,
          index: frameIndex++,
          time: 1700000000200,
          chunk: { type: 'reasoning-delta', text: 'Reasoning step 0\n' },
        } as unknown as AssistantStreamFrame)
        await setup.flush(35)

        const streamingAsstProxy = harness.bridge.state.transcript[3]!
        expect(streamingAsstProxy.kind).toBe('assistant')

        let streamingToolProxy: unknown
        const liveToolCallId = ToolCallId('call-live-v071-01')
        let mutationCount = 2

        for (let i = 1; i <= 34; i += 1) {
          if (i <= 28) {
            harness.emitStreamFrame({
              type: 'chunk',
              attemptId,
              revision: revision++,
              index: frameIndex++,
              time: 1700000000200 + i,
              chunk: { type: 'reasoning-delta', text: `Reasoning delta line ${i}\n` },
            } as unknown as AssistantStreamFrame)
            mutationCount += 1
          }

          harness.emitStreamFrame({
            type: 'chunk',
            attemptId,
            revision: revision++,
            index: frameIndex++,
            time: 1700000000300 + i,
            chunk: {
              type: 'text-delta',
              text: `Assistant delta line ${i} verifying zero sibling remounts.\n`,
            },
          } as unknown as AssistantStreamFrame)
          mutationCount += 1

          if (i <= 20) {
            const frag = i === 1 ? '{"command":"echo ' : i === 20 ? 'done"}' : `seg_${i}_`
            harness.emitStreamFrame({
              type: 'chunk',
              attemptId,
              revision: revision++,
              index: frameIndex++,
              time: 1700000000400 + i,
              chunk: {
                type: 'tool-call-delta',
                index: 0,
                id: liveToolCallId,
                ...(i === 1 ? { name: 'bash' } : {}),
                argumentsDelta: frag,
              },
            } as unknown as AssistantStreamFrame)
            mutationCount += 1
            if (i === 1) {
              await setup.flush(25)
              streamingToolProxy = harness.bridge.state.transcript[4]
            }
          }

          if (i % 7 === 0) {
            await setup.flush(25)
            expect(Object.is(harness.bridge.state.transcript[0], seedProxy0)).toBe(true)
            expect(Object.is(harness.bridge.state.transcript[1], seedProxy1)).toBe(true)
            expect(Object.is(harness.bridge.state.transcript[2], seedProxy2)).toBe(true)
            expect(Object.is(harness.bridge.state.transcript[3], streamingAsstProxy)).toBe(true)
            expect(Object.is(harness.bridge.state.transcript[4], streamingToolProxy)).toBe(true)
            expect(streamColumn.getChildren()[0]).toBe(seedRender0)
            expect(streamColumn.getChildren()[1]).toBe(seedRender1)
            expect(sb.scrollTop).toBe(heldScrollTop)
          }
        }

        harness.emitSessionEvent({
          type: 'tool/call',
          time: 1700000000600,
          data: {
            turn: 2,
            step: 1,
            callId: liveToolCallId,
            name: 'bash',
            arguments: '{"command":"echo seg_done"}',
          },
        })
        mutationCount += 1
        harness.emitSessionEvent({
          type: 'tool/result',
          time: 1700000000610,
          surfaceOp: 'append',
          data: {
            turn: 2,
            step: 1,
            message: createToolResultMessage({
              callId: liveToolCallId,
              content: [{ type: 'text', text: 'seg_done' }],
              isError: false,
            }),
          },
        })
        mutationCount += 1
        const settledSeq = harness.emitSessionEvent({
          type: 'assistant/message',
          time: 1700000000620,
          surfaceOp: 'append',
          data: {
            turn: 2,
            step: 1,
            message: createAssistantMessage({
              content: [
                { type: 'reasoning', text: 'Settled reasoning block\n' },
                {
                  type: 'text',
                  text: Array.from({ length: 34 }, (_, k) => `Settled output row ${k + 1}`).join(
                    '\n',
                  ),
                },
              ],
              source: { provider: 'deepseek', model: 'deepseek-reasoner' },
            }),
            stream: [],
          },
        })
        mutationCount += 1
        harness.emitStreamFrame({
          type: 'end',
          attemptId,
          revision: revision++,
          index: frameIndex,
          outcome: { kind: 'committed', eventType: 'assistant/message', seq: settledSeq },
        } as unknown as AssistantStreamFrame)
        mutationCount += 1
        harness.setAgentStatus('idle')
        await setup.flush(40)

        expect(mutationCount).toBeGreaterThanOrEqual(85)
        expect(Object.is(harness.bridge.state.transcript[0], seedProxy0)).toBe(true)
        expect(Object.is(harness.bridge.state.transcript[1], seedProxy1)).toBe(true)
        expect(Object.is(harness.bridge.state.transcript[2], seedProxy2)).toBe(true)
        expect(Object.is(harness.bridge.state.transcript[3], streamingAsstProxy)).toBe(true)
        expect(Object.is(harness.bridge.state.transcript[4], streamingToolProxy)).toBe(true)
        expect(streamColumn.getChildren()[0]).toBe(seedRender0)
        expect(streamColumn.getChildren()[1]).toBe(seedRender1)
        expect(sb.scrollTop).toBe(heldScrollTop)
      } finally {
        await setup.dispose()
      }
    },
    20000,
  )

  it(
    'V071-02: evicts oldest items FIFO across maxTranscriptItems trim boundary (22 -> 24) while preserving all 21 surviving shifted store proxies and Renderables',
    async () => {
      const MAX_ITEMS = 22
      const harness = await createRealBridgeHarness({
        maxTranscriptItems: MAX_ITEMS,
        locale: 'en-US',
      })
      const setup = await mountHeadlessApp(harness.bridge, 100, 28, {
        maxTranscriptItems: MAX_ITEMS,
        locale: 'en-US',
      })
      try {
        harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
        for (let n = 0; n < MAX_ITEMS; n += 1) {
          harness.emitSessionEvent({
            type: 'user/message',
            time: 1700000001000 + n,
            surfaceOp: 'append',
            data: createUserMessage({
              content: [{ type: 'text', text: `FIFO item ${n}` }],
              source: { kind: 'user' },
            }),
          })
        }
        await setup.flush(50)
        expect(harness.bridge.state.transcript.length).toBe(MAX_ITEMS)

        const sb = findTranscriptScrollBox(setup.renderer.root)
        const streamColumn = sb.content
        expect(streamColumn.getChildren()[0]).toBeInstanceOf(Renderable)
        expect(streamColumn.getChildren().length).toBeGreaterThanOrEqual(MAX_ITEMS)

        const evicted0Id = harness.bridge.state.transcript[0]!.id
        const survivingProxies1 = harness.bridge.state.transcript.slice(1)
        const survivingRenders1 = streamColumn.getChildren().slice(1, MAX_ITEMS)
        expect(survivingRenders1.length).toBe(MAX_ITEMS - 1)

        const overflowCallId = ToolCallId('call-fifo-23')
        harness.emitSessionEvent({
          type: 'tool/call',
          time: 1700000002000,
          data: {
            turn: 2,
            step: 1,
            callId: overflowCallId,
            name: 'bash',
            arguments: '{"command":"echo trim-23"}',
          },
        })
        await setup.flush(40)

        expect(harness.bridge.state.transcript.length).toBe(MAX_ITEMS)
        expect(harness.bridge.state.transcript.some((item) => item.id === evicted0Id)).toBe(false)
        expect(harness.bridge.state.transcript[MAX_ITEMS - 1]?.id).toBe(`tool-${overflowCallId}`)
        const currentRendersAfter23 = streamColumn.getChildren()
        for (let k = 0; k < MAX_ITEMS - 1; k += 1) {
          expect(Object.is(harness.bridge.state.transcript[k], survivingProxies1[k])).toBe(true)
          expect(currentRendersAfter23.includes(survivingRenders1[k]!)).toBe(true)
        }

        const evicted1Id = harness.bridge.state.transcript[0]!.id
        const survivingProxies2 = harness.bridge.state.transcript.slice(1)

        harness.emitSessionEvent({
          type: 'user/message',
          time: 1700000002010,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: 'Overflow user message 24' }],
            source: { kind: 'user' },
          }),
        })
        await setup.flush(40)

        expect(harness.bridge.state.transcript.length).toBe(MAX_ITEMS)
        expect(harness.bridge.state.transcript.some((item) => item.id === evicted1Id)).toBe(false)
        const currentRendersAfter24 = streamColumn.getChildren()
        for (let k = 0; k < MAX_ITEMS - 1; k += 1) {
          expect(Object.is(harness.bridge.state.transcript[k], survivingProxies2[k])).toBe(true)
        }
        for (const r of survivingRenders1.slice(1)) {
          expect(currentRendersAfter24.includes(r)).toBe(true)
        }
      } finally {
        await setup.dispose()
      }
    },
    15000,
  )

  it(
    'V071-03: expanding ReasoningPart on un-overflowed Turn 1 (maxScrollTop === 0) and streaming >= 60 lines keeps stickyScroll === true without first-screen lock, and collapsing clamps maxScrollTop and re-engages stickyScroll',
    async () => {
      const harness = await createRealBridgeHarness({ locale: 'en-US' })
      const setup = await mountHeadlessApp(harness.bridge, 100, 28, { locale: 'en-US' })
      try {
        expect(harness.bridge.state.showReasoning).toBe(false)
        harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
        harness.emitSessionEvent({
          type: 'user/message',
          time: 1700000000110,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: 'Inspect Turn-1 first-screen expand behavior' }],
            source: { kind: 'user' },
          }),
        })
        harness.setAgentStatus('running')
        const attemptId = LlmAttemptId('att-turn1-first-screen')
        let rev = 1
        let idx = 0
        harness.emitStreamFrame({
          type: 'start',
          attemptId,
          turn: 1,
          step: 1,
          revision: rev++,
        } as unknown as AssistantStreamFrame)
        harness.emitStreamFrame({
          type: 'chunk',
          attemptId,
          revision: rev++,
          index: idx++,
          time: 1700000000120,
          chunk: { type: 'reasoning-delta', text: 'Initial thought line 1\nInitial thought line 2\n' },
        } as unknown as AssistantStreamFrame)
        await setup.flush(40)

        const sb = findTranscriptScrollBox(setup.renderer.root)
        expect(Math.max(0, sb.scrollHeight - sb.viewport.height)).toBe(0)
        expect(sb.stickyScroll).toBe(true)

        // Upstream low-verbosity ActivityGroup (+ 思考中…) wraps ReasoningGroup (思考中)
        const activityToggle = findClickableRenderableByText(setup.renderer.root, '思考中…')
        expect(activityToggle).toBeDefined()
        clickRenderable(activityToggle)
        await setup.flush(30)
        const innerThinkingToggles = findAllClickableRenderablesByText(setup.renderer.root, '思考中')
        expect(innerThinkingToggles.length).toBeGreaterThanOrEqual(2)
        clickRenderable(innerThinkingToggles[innerThinkingToggles.length - 1])
        await setup.flush(35)
        expect(setup.captureCharFrame()).toContain('Initial thought line 1')
        expect(sb.stickyScroll).toBe(true)

        for (let line = 3; line <= 66; line += 1) {
          harness.emitStreamFrame({
            type: 'chunk',
            attemptId,
            revision: rev++,
            index: idx++,
            time: 1700000000200 + line,
            chunk: {
              type: 'reasoning-delta',
              text: `Turn-1 streamed reasoning line ${line}: verifying bottom-follow without scroll lock\n`,
            },
          } as unknown as AssistantStreamFrame)
        }
        harness.emitStreamFrame({
          type: 'chunk',
          attemptId,
          revision: rev++,
          index: idx++,
          time: 1700000000300,
          chunk: { type: 'text-delta', text: 'Answer line 1\nAnswer line 2\nAnswer line 3\n' },
        } as unknown as AssistantStreamFrame)
        await setup.flush(45)

        const expandedMax = Math.max(0, sb.scrollHeight - sb.viewport.height)
        expect(expandedMax).toBeGreaterThan(20)
        expect(sb.stickyScroll).toBe(true)
        expect(sb.scrollTop).toBe(expandedMax)

        // Position scrollTop near expandedMax with stickyScroll=false so collapse shrinks maxScrollTop <= scrollTop
        sb.stickyScroll = false
        sb.scrollTo(expandedMax - 2)
        await setup.flush(25)
        expect(sb.stickyScroll).toBe(false)

        const collapseToggle =
          findClickableRenderableByText(setup.renderer.root, '已思考') ??
          findAllClickableRenderablesByText(setup.renderer.root, '思考中').at(-1)
        clickRenderable(collapseToggle)
        await setup.flush(30)
        await setup.flush(30)

        const collapsedMax = Math.max(0, sb.scrollHeight - sb.viewport.height)
        expect(collapsedMax).toBeLessThan(expandedMax - 20)
        expect(sb.scrollTop).toBe(collapsedMax)
      } finally {
        await setup.dispose()
      }
    },
    15000,
  )

  it(
    'V071-04: [T02-F1] showReasoning=false mid-stream ReasoningPart expand + scroll-up hold survives durable assistant/message settlement with 0-row jump and remains toggleable post-settlement',
    async () => {
      const harness = await createRealBridgeHarness({ locale: 'en-US' })
      const setup = await mountHeadlessApp(harness.bridge, 100, 28, { locale: 'en-US' })
      try {
        expect(harness.bridge.state.showReasoning).toBe(false)
        harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
        harness.emitSessionEvent({
          type: 'user/message',
          time: 1700000000110,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: 'Verify mid-stream expand survives settlement' }],
            source: { kind: 'user' },
          }),
        })
        harness.setAgentStatus('running')
        const attemptId = LlmAttemptId('att-t02-f1-expand')
        let rev = 1
        let idx = 0
        harness.emitStreamFrame({
          type: 'start',
          attemptId,
          turn: 1,
          step: 1,
          revision: rev++,
        } as unknown as AssistantStreamFrame)

        let fullReasoning = 'Reasoning line 1\nReasoning line 2\n'
        harness.emitStreamFrame({
          type: 'chunk',
          attemptId,
          revision: rev++,
          index: idx++,
          time: 1700000000120,
          chunk: { type: 'reasoning-delta', text: fullReasoning },
        } as unknown as AssistantStreamFrame)
        await setup.flush(40)

        clickRenderable(findClickableRenderableByText(setup.renderer.root, '思考中…'))
        await setup.flush(30)
        const v04ThinkingToggles = findAllClickableRenderablesByText(setup.renderer.root, '思考中')
        expect(v04ThinkingToggles.length).toBeGreaterThanOrEqual(2)
        clickRenderable(v04ThinkingToggles[v04ThinkingToggles.length - 1])
        await setup.flush(35)
        expect(setup.captureCharFrame()).toContain('Reasoning line 1')

        for (let line = 3; line <= 64; line += 1) {
          const piece = `Reasoning line ${line}: expanded mid-stream thought content\n`
          fullReasoning += piece
          harness.emitStreamFrame({
            type: 'chunk',
            attemptId,
            revision: rev++,
            index: idx++,
            time: 1700000000200 + line,
            chunk: { type: 'reasoning-delta', text: piece },
          } as unknown as AssistantStreamFrame)
        }
        const summaryBody = 'Settled summary line 1\nSettled summary line 2\nSettled summary line 3\n'
        harness.emitStreamFrame({
          type: 'chunk',
          attemptId,
          revision: rev++,
          index: idx++,
          time: 1700000000300,
          chunk: { type: 'text-delta', text: summaryBody },
        } as unknown as AssistantStreamFrame)
        await setup.flush(45)

        const sb = findTranscriptScrollBox(setup.renderer.root)
        const overflowMax = Math.max(0, sb.scrollHeight - sb.viewport.height)
        expect(overflowMax).toBeGreaterThan(20)

        setup.mockInput.pressKey('b', { ctrl: true, meta: true })
        await setup.flush(30)
        const heldMidStreamTop = sb.scrollTop
        expect(heldMidStreamTop).toBeLessThan(overflowMax)

        for (let extra = 1; extra <= 10; extra += 1) {
          const piece = `Additional streamed thought ${extra}\n`
          fullReasoning += piece
          harness.emitStreamFrame({
            type: 'chunk',
            attemptId,
            revision: rev++,
            index: idx++,
            time: 1700000000400 + extra,
            chunk: { type: 'reasoning-delta', text: piece },
          } as unknown as AssistantStreamFrame)
        }
        await setup.flush(35)
        expect(sb.scrollTop).toBe(heldMidStreamTop)

        const settledSeq = harness.emitSessionEvent({
          type: 'assistant/message',
          time: 1700000000500,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: createAssistantMessage({
              content: [
                { type: 'reasoning', text: fullReasoning },
                { type: 'text', text: summaryBody },
              ],
              source: { provider: 'deepseek', model: 'deepseek-reasoner' },
            }),
            stream: [],
          },
        })
        harness.emitStreamFrame({
          type: 'end',
          attemptId,
          revision: rev++,
          index: idx,
          outcome: { kind: 'committed', eventType: 'assistant/message', seq: settledSeq },
        } as unknown as AssistantStreamFrame)
        harness.setAgentStatus('idle')
        await setup.flush(45)

        // Post-settlement, upstream ReasoningGroup switches from Spinner("思考中") to "- 已思考" while keeping expanded() === true
        expect(findClickableRenderableByText(setup.renderer.root, '已思考')).toBeDefined()
        expect(sb.scrollTop).toBe(heldMidStreamTop)
        const expandedSettledHeight = sb.scrollHeight

        // Verify post-settlement collapse and re-expand remain functional
        clickRenderable(findClickableRenderableByText(setup.renderer.root, '已思考'))
        await setup.flush(35)
        expect(sb.scrollHeight).toBeLessThan(expandedSettledHeight - 20)

        clickRenderable(findClickableRenderableByText(setup.renderer.root, '已思考'))
        await setup.flush(35)
        expect(sb.scrollHeight).toBeGreaterThanOrEqual(expandedSettledHeight - 2)
      } finally {
        await setup.dispose()
      }
    },
    15000,
  )

  it(
    'V071-05: [T02-F1] showReasoning=true mid-stream thinking collapse via command palette + scroll-up hold survives durable assistant/message settlement without popping open and remains toggleable post-settlement',
    async () => {
      const harness = await createRealBridgeHarness({ locale: 'en-US' })
      const setup = await mountHeadlessApp(harness.bridge, 100, 28, { locale: 'en-US' })
      try {
        harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
        harness.emitSessionEvent({
          type: 'user/message',
          time: 1700000000110,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: 'Verify mid-stream collapse survives settlement' }],
            source: { kind: 'user' },
          }),
        })
        harness.setAgentStatus('running')
        const attemptId = LlmAttemptId('att-t02-f1-collapse')
        let rev = 1
        let idx = 0
        const reasoningBody = Array.from(
          { length: 45 },
          (_, i) => `Default expanded thought ${i + 1}`,
        ).join('\n')
        const textBody = Array.from(
          { length: 40 },
          (_, i) => `Assistant body line ${i + 1}`,
        ).join('\n')

        harness.emitStreamFrame({
          type: 'start',
          attemptId,
          turn: 1,
          step: 1,
          revision: rev++,
        } as unknown as AssistantStreamFrame)
        harness.emitStreamFrame({
          type: 'chunk',
          attemptId,
          revision: rev++,
          index: idx++,
          time: 1700000000120,
          chunk: { type: 'reasoning-delta', text: reasoningBody },
        } as unknown as AssistantStreamFrame)
        harness.emitStreamFrame({
          type: 'chunk',
          attemptId,
          revision: rev++,
          index: idx++,
          time: 1700000000130,
          chunk: { type: 'text-delta', text: textBody },
        } as unknown as AssistantStreamFrame)
        await setup.flush(45)

        // Expand completed "+ 1 段思考" ActivityGroup and inner "+ 已思考" ReasoningGroup during active text stream
        const outerGroup =
          findClickableRenderableByText(setup.renderer.root, '1 段思考')
          ?? findClickableRenderableByText(setup.renderer.root, '思考中…')
        expect(outerGroup).toBeDefined()
        clickRenderable(outerGroup)
        await setup.flush(35)

        const innerOpen =
          findAllClickableRenderablesByText(setup.renderer.root, '已思考').at(-1)
          ?? findAllClickableRenderablesByText(setup.renderer.root, '思考中').at(-1)
        expect(innerOpen).toBeDefined()
        clickRenderable(innerOpen)
        await setup.flush(40)

        const sb = findTranscriptScrollBox(setup.renderer.root)
        const expandedHeightDuringStream = sb.scrollHeight
        expect(expandedHeightDuringStream).toBeGreaterThan(70)

        // Collapse inner ReasoningGroup mid-stream
        const midCollapse = findAllClickableRenderablesByText(setup.renderer.root, '已思考').at(-1)
        expect(midCollapse).toBeDefined()
        clickRenderable(midCollapse)
        await setup.flush(40)

        const collapsedHeightBeforeSettle = sb.scrollHeight
        expect(collapsedHeightBeforeSettle).toBeLessThan(expandedHeightDuringStream - 25)

        sb.stickyScroll = false
        sb.scrollTo(6)
        await setup.flush(25)
        expect(sb.scrollTop).toBe(6)

        const settledSeq = harness.emitSessionEvent({
          type: 'assistant/message',
          time: 1700000000200,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: createAssistantMessage({
              content: [
                { type: 'reasoning', text: reasoningBody },
                { type: 'text', text: textBody },
              ],
              source: { provider: 'deepseek', model: 'deepseek-reasoner' },
            }),
            stream: [],
          },
        })
        harness.emitStreamFrame({
          type: 'end',
          attemptId,
          revision: rev++,
          index: idx,
          outcome: { kind: 'committed', eventType: 'assistant/message', seq: settledSeq },
        } as unknown as AssistantStreamFrame)
        harness.setAgentStatus('idle')
        await setup.flush(45)

        expect(sb.scrollHeight).toBeLessThan(expandedHeightDuringStream - 20)
        expect(sb.scrollTop).toBe(6)

        const postSettleToggle =
          findAllClickableRenderablesByText(setup.renderer.root, '已思考').at(-1)
          ?? findClickableRenderableByText(setup.renderer.root, '1 段思考')
        expect(postSettleToggle).toBeDefined()
        clickRenderable(postSettleToggle)
        await setup.flush(40)
        if (sb.scrollHeight <= collapsedHeightBeforeSettle + 25) {
          const innerToggle = findAllClickableRenderablesByText(setup.renderer.root, '已思考').at(-1)
          clickRenderable(innerToggle)
          await setup.flush(40)
        }
        expect(sb.scrollHeight).toBeGreaterThan(collapsedHeightBeforeSettle + 25)
      } finally {
        await setup.dispose()
      }
    },
    15000,
  )

  it(
    'V071-06: real Linux PTY CliRenderer handles Kitty CSI-u PageUp/PageDown, ignores key-release (:3u) without double-scrolling, and tolerates CapsLock/NumLock modifiers',
    async () => {
      const pty = await getSharedPtySession()
      const s0: PtyInspectSnapshot = await pty.reset()
      expect(s0.isTTY).toBe(true)
      expect([s0.rendererWidth, s0.rendererHeight]).toEqual([120, 36])
      expect(s0.sawKittyProtocol).toBe(true)
      expect(s0.sawSgrMouseProtocol).toBe(true)

      const max0 = s0.maxScrollTop
      expect(max0).toBeGreaterThanOrEqual(60)
      expect([s0.scrollTop, s0.stickyScroll]).toEqual([max0, true])

      // Kitty CSI-u PageUp (\x1b[57354u): upstream session.page.up scrolls by -Math.trunc(scroll.height / 2)
      const sPgUp = await pty.sendBytes('\x1b[57354u')
      const pageStep = max0 - sPgUp.scrollTop
      expect(pageStep).toBeGreaterThanOrEqual(8)
      expect(pageStep).toBeLessThanOrEqual(s0.viewportHeight)
      expect(sPgUp.scrollTop).toBeLessThan(max0)
      const afterPgUp1 = sPgUp.scrollTop

      // Kitty CSI-u PageUp key-release (\x1b[57354;1:3u) -> 0 double-scroll
      const sRelease = await pty.sendBytes('\x1b[57354;1:3u')
      expect(sRelease.scrollTop).toBe(afterPgUp1)

      // Kitty CSI-u PageUp with CapsLock (65) and NumLock (129)
      const sCaps = await pty.sendBytes('\x1b[57354;65u')
      const afterCaps = Math.max(0, afterPgUp1 - pageStep)
      expect(sCaps.scrollTop).toBe(afterCaps)

      const sNum = await pty.sendBytes('\x1b[57354;129u')
      const afterNum = Math.max(0, afterCaps - pageStep)
      expect(sNum.scrollTop).toBe(afterNum)

      // Kitty CSI-u PageDown + release (\x1b[57355u\x1b[57355;1:3u)
      const sPgDn = await pty.sendBytes('\x1b[57355u\x1b[57355;1:3u')
      expect(Math.abs(sPgDn.scrollTop - Math.min(max0, afterNum + pageStep))).toBeLessThanOrEqual(1)

      // Step back to bottom with PageDowns -> re-engages stickyScroll at max0
      let cur = sPgDn
      for (let guard = 0; guard < 10 && cur.scrollTop < max0; guard += 1) {
        cur = await pty.sendBytes('\x1b[57355u')
      }
      expect([cur.scrollTop, cur.stickyScroll]).toEqual([max0, true])
    },
    30000,
  )

  it(
    'V071-07: real Linux PTY CliRenderer supports legacy ANSI PageUp/PageDown, Ctrl+Alt+B/Ctrl+Alt+F page scroll, Ctrl+Alt+Y/Ctrl+Alt+E single-line scroll, and non-empty draft preservation',
    async () => {
      const pty = await getSharedPtySession()
      const s0 = await pty.reset()
      const max0 = s0.maxScrollTop

      // Legacy ANSI PageUp (\x1b[5~) and PageDown (\x1b[6~)
      const sLegUp = await pty.sendBytes('\x1b[5~')
      const pageStep = max0 - sLegUp.scrollTop
      expect(pageStep).toBeGreaterThanOrEqual(8)
      const sLegDn = await pty.sendBytes('\x1b[6~')
      expect([sLegDn.scrollTop, sLegDn.stickyScroll]).toEqual([max0, true])

      // Upstream Ctrl+Alt+B (\x1b\x02) and Ctrl+Alt+F (\x1b\x06) page scroll
      const sCtrlAltB = await pty.sendBytes('\x1b\x02')
      expect(sCtrlAltB.scrollTop).toBe(max0 - pageStep)
      const sCtrlAltF = await pty.sendBytes('\x1b\x06')
      expect([sCtrlAltF.scrollTop, sCtrlAltF.stickyScroll]).toEqual([max0, true])

      // Upstream Ctrl+Alt+Y (\x1b\x19) and Ctrl+Alt+E (\x1b\x05) single-line scroll (±1 row)
      const sLineUp1 = await pty.sendBytes('\x1b\x19')
      expect(sLineUp1.scrollTop).toBe(max0 - 1)
      const sLineUp2 = await pty.sendBytes('\x1b\x19')
      expect(sLineUp2.scrollTop).toBe(max0 - 2)
      const sLineDn1 = await pty.sendBytes('\x1b\x05')
      expect(sLineDn1.scrollTop).toBe(max0 - 1)
      const sLineDn2 = await pty.sendBytes('\x1b\x05')
      expect([sLineDn2.scrollTop, sLineDn2.stickyScroll]).toEqual([max0, true])

      // Non-empty draft: PageUp & Ctrl+Alt+Y scroll transcript while preserving draft; Ctrl+U clears draft without scrolling
      const sTyped = await pty.sendBytes('hello draft')
      expect(sTyped.draftText).toBe('hello draft')

      const sDraftPgUp = await pty.sendBytes('\x1b[57354u')
      expect(sDraftPgUp.scrollTop).toBe(max0 - pageStep)
      expect(sDraftPgUp.draftText).toBe('hello draft')

      const sDraftLineUp = await pty.sendBytes('\x1b\x19')
      expect(sDraftLineUp.scrollTop).toBe(max0 - pageStep - 1)
      expect(sDraftLineUp.draftText).toBe('hello draft')

      const heldWithDraft = sDraftLineUp.scrollTop
      const sDraftCtrlU = await pty.sendBytes('\x15')
      expect(sDraftCtrlU.draftText).toBe('')
      expect(sDraftCtrlU.scrollTop).toBe(heldWithDraft)
    },
    30000,
  )

  it(
    'V071-08: real Linux PTY CliRenderer Ctrl+Alt+U / Ctrl+Alt+D scrolls half-page up/down without quitting while empty-draft Ctrl+D triggers app.exit',
    async () => {
      const pty = await getSharedPtySession()
      const s0 = await pty.reset()
      const max0 = s0.maxScrollTop

      // Upstream session.half.page.up: Ctrl+Alt+U (\x1b\x15) scrolls half-page up (-scroll.height / 4) without quitting
      const sHalfUp1 = await pty.sendBytes('\x1b\x15')
      const halfStep = max0 - sHalfUp1.scrollTop
      expect(halfStep).toBeGreaterThanOrEqual(4)
      expect(sHalfUp1.scrollTop).toBeLessThan(max0)
      expect(sHalfUp1.quitCount).toBe(0)

      const sHalfUp2 = await pty.sendBytes('\x1b\x15')
      expect(sHalfUp2.scrollTop).toBe(max0 - 2 * halfStep)
      expect(sHalfUp2.quitCount).toBe(0)

      // Upstream session.half.page.down: Ctrl+Alt+D (\x1b\x04) steps back down to bottom
      const sHalfDn1 = await pty.sendBytes('\x1b\x04')
      expect(sHalfDn1.scrollTop).toBe(max0 - halfStep)
      expect(sHalfDn1.quitCount).toBe(0)

      const sHalfDn2 = await pty.sendBytes('\x1b\x04')
      expect([sHalfDn2.scrollTop, sHalfDn2.stickyScroll]).toEqual([max0, true])
      expect(sHalfDn2.quitCount).toBe(0)
    },
    30000,
  )

  it(
    'V071-09: real Linux PTY PermissionPrompt and FormPrompt (question & plan-review) allow transcript PageUp/PageDown while isolating Prompt input',
    async () => {
      const pty = await getSharedPtySession()
      await pty.reset()

      // 1. PermissionPrompt (approval) allows PageUp / PageDown to scroll transcript
      const sAppOpen = await pty.rpc('openApproval')
      expect(sAppOpen.activeL1Kind).toBe('approval')
      await new Promise<void>((r) => setTimeout(r, 80))
      const sAppPgUp = await pty.sendBytes('\x1b[57354u')
      expect(sAppPgUp.scrollTop).toBeLessThan(sAppPgUp.maxScrollTop)
      let sAppPgDn = await pty.sendBytes('\x1b[57355u')
      if (sAppPgDn.scrollTop < sAppPgDn.maxScrollTop - 2) {
        sAppPgDn = await pty.sendBytes('\x1b[57355u')
      }
      expect(Math.abs(sAppPgDn.scrollTop - sAppPgDn.maxScrollTop)).toBeLessThanOrEqual(2)
      expect(sAppPgDn.stickyScroll).toBe(true)
      await pty.rpc('closeApproval')

      // 2. FormPrompt (question) allows PageUp / PageDown to scroll transcript while blocking Prompt typing
      const sQOpen = await pty.rpc('openQuestion')
      expect(sQOpen.activeL1Kind).toBe('question')
      await new Promise<void>((r) => setTimeout(r, 80))
      const sQPgUp = await pty.sendBytes('\x1b[57354u')
      expect(sQPgUp.scrollTop).toBeLessThan(sQPgUp.maxScrollTop)
      let sQPgDn = await pty.sendBytes('\x1b[57355u')
      if (sQPgDn.scrollTop < sQPgDn.maxScrollTop - 2) {
        sQPgDn = await pty.sendBytes('\x1b[57355u')
      }
      expect(Math.abs(sQPgDn.scrollTop - sQPgDn.maxScrollTop)).toBeLessThanOrEqual(2)
      expect(sQPgDn.stickyScroll).toBe(true)
      await pty.rpc('closeQuestion')

      // 3. FormPrompt (plan-review) mounts inline, allows transcript PageUp/PageDown, and blocks Prompt draft leakage
      const sPlanOpen = await pty.rpc('openLongPlan')
      expect(sPlanOpen.activeL1Kind).toBe('plan-review')
      await new Promise<void>((r) => setTimeout(r, 80))
      const sPlanPgUp = await pty.sendBytes('\x1b[57354u')
      expect(sPlanPgUp.scrollTop).toBeLessThan(sPlanPgUp.maxScrollTop)
      const sPlanNav = await pty.sendBytes('\x1b[B')
      expect(sPlanNav.draftText).toBe('')
      let sPlanPgDn = await pty.sendBytes('\x1b[57355u')
      if (sPlanPgDn.scrollTop < sPlanPgDn.maxScrollTop - 2) {
        sPlanPgDn = await pty.sendBytes('\x1b[57355u')
      }
      expect(Math.abs(sPlanPgDn.scrollTop - sPlanPgDn.maxScrollTop)).toBeLessThanOrEqual(2)
      expect(sPlanPgDn.stickyScroll).toBe(true)
      await pty.rpc('closePlan')
    },
    30000,
  )

  it(
    'V071-10: real Linux PTY SGR mouse wheel scrolls transcript cleanly (0 double-scroll) and Ctrl+P Command Palette captures PageUp without leaking into transcript',
    async () => {
      const pty = await getSharedPtySession()
      const s0 = await pty.reset()
      const max0 = s0.maxScrollTop
      const trRect: PtyRect | null = s0.transcriptRect
      const pbRect = s0.promptBarRect

      expect(trRect).not.toBeNull()
      expect(pbRect).not.toBeNull()
      expect(trRect!.height).toBeGreaterThanOrEqual(15)
      expect(pbRect!.y).toBeGreaterThan(trRect!.y)
      expect(pbRect!.bottom).toBeLessThanOrEqual(36)

      const trCol = trRect!.x + 15
      const trRow = trRect!.y + 5

      // SGR wheel up over transcript (\x1b[<64;col;rowM) -> clean scroll step without double-scroll
      const sWheelUp1 = await pty.sendBytes(`\x1b[<64;${trCol};${trRow}M`)
      const wheelStep = max0 - sWheelUp1.scrollTop
      expect(wheelStep).toBeGreaterThanOrEqual(1)
      expect(wheelStep).toBeLessThanOrEqual(6)
      expect(sWheelUp1.scrollTop).toBeLessThan(max0)

      const sWheelUp2 = await pty.sendBytes(`\x1b[<64;${trCol};${trRow}M`)
      expect(sWheelUp2.scrollTop).toBe(max0 - 2 * wheelStep)

      // SGR wheel down twice returns to bottom & re-engages stickyScroll
      const sWheelDn = await pty.sendBytes(
        `\x1b[<65;${trCol};${trRow}M\x1b[<65;${trCol};${trRow}M`,
      )
      expect([sWheelDn.scrollTop, sWheelDn.stickyScroll]).toEqual([max0, true])

      // Open Ctrl+P Command Palette -> PageUp navigates dialog list without leaking into transcript scrollTop
      const sPalette = await pty.sendBytes('\x10')
      const heldAtPalette = sPalette.scrollTop
      const sBlocked = await pty.sendBytes('\x1b[57354u')
      expect(sBlocked.scrollTop).toBe(heldAtPalette)
      await pty.sendBytes('\x1b')
    },
    30000,
  )

  it(
    'V071-11: real Linux PTY mid-stream SIGWINCH resize (120x36 -> 80x24 -> 120x36) preserves bottom PromptBar visibility, TranscriptPane height >= 6, and stickyScroll continuity',
    async () => {
      const pty = await getSharedPtySession()
      await pty.reset()

      await pty.rpc('streamChunk', { text: 'Streaming line A prior to SIGWINCH\n' })
      await pty.resize(80, 24)
      const s80 = await pty.rpc('streamChunk', { text: 'Streaming line B at 80x24\n' })

      expect([s80.rendererWidth, s80.rendererHeight]).toEqual([80, 24])
      expect(s80.promptBarRect).not.toBeNull()
      expect(s80.promptBarRect!.height).toBeGreaterThanOrEqual(3)
      expect(s80.promptBarRect!.y).toBeGreaterThan(0)
      expect(s80.promptBarRect!.y).toBeLessThan(24)
      expect(s80.promptBarRect!.bottom).toBeLessThanOrEqual(24)
      expect(s80.transcriptRect).not.toBeNull()
      expect(s80.transcriptRect!.height).toBeGreaterThanOrEqual(6)

      await pty.resize(120, 36)
      const s120 = await pty.rpc('streamChunk', { text: 'Streaming line C restored at 120x36\n' })
      expect([s120.rendererWidth, s120.rendererHeight]).toEqual([120, 36])
      expect(s120.promptBarRect).not.toBeNull()
      expect(s120.promptBarRect!.height).toBeGreaterThanOrEqual(3)
      expect(s120.promptBarRect!.y).toBeGreaterThan(0)
      expect(s120.promptBarRect!.y).toBeLessThan(36)
      expect(s120.promptBarRect!.bottom).toBeLessThanOrEqual(36)
      expect(s120.transcriptRect).not.toBeNull()
      expect(s120.transcriptRect!.height).toBeGreaterThanOrEqual(6)
      expect([s120.scrollTop, s120.stickyScroll]).toEqual([s120.maxScrollTop, true])
    },
    30000,
  )

  it('V071-12: sanitizeChildShellEnvironment scrubs BASH_ENV/ENV, preserves explicit MPLCONFIGDIR/XDG_*, maps /tmp and /private/tmp to /tmp XDG fallbacks, and pre-creates physical non-/tmp subdirectories', () => {
    const scratch = makeNonSlashTmpDir('dsh-v071-env-unit-')

    // 1. Scrubs BASH_ENV and ENV completely
    const envScrub: NodeJS.ProcessEnv = {
      BASH_ENV: path.join(scratch, 'poison-bashrc.sh'),
      ENV: path.join(scratch, 'poison-shrc.sh'),
      TMPDIR: scratch,
      HOME: '',
    }
    sanitizeChildShellEnvironment(envScrub)
    expect('BASH_ENV' in envScrub).toBe(false)
    expect('ENV' in envScrub).toBe(false)

    // 2. Preserves explicit MPLCONFIGDIR, XDG_CACHE_HOME, XDG_CONFIG_HOME
    const customMpl = path.join(scratch, 'custom-mpl')
    const customCache = path.join(scratch, 'custom-cache')
    const customConfig = path.join(scratch, 'custom-config')
    const envExplicit: NodeJS.ProcessEnv = {
      TMPDIR: scratch,
      HOME: '',
      MPLCONFIGDIR: customMpl,
      XDG_CACHE_HOME: customCache,
      XDG_CONFIG_HOME: customConfig,
    }
    sanitizeChildShellEnvironment(envExplicit)
    expect(envExplicit.MPLCONFIGDIR).toBe(customMpl)
    expect(envExplicit.XDG_CACHE_HOME).toBe(customCache)
    expect(envExplicit.XDG_CONFIG_HOME).toBe(customConfig)

    // 3. Maps /tmp and /private/tmp (including nested subpaths) to /tmp XDG fallbacks in-memory
    for (const slashTmp of ['/tmp', '/tmp/ephemeral/sub', '/private/tmp', '/private/tmp/sub']) {
      const envSlash: NodeJS.ProcessEnv = { TMPDIR: slashTmp, HOME: '' }
      sanitizeChildShellEnvironment(envSlash)
      expect(envSlash.MPLCONFIGDIR).toBe('/tmp/dsh-matplotlib-cache')
      expect(envSlash.XDG_CACHE_HOME).toBe('/tmp')
      expect(envSlash.XDG_CONFIG_HOME).toBe('/tmp')
    }

    // 4. Pre-creates writable subdirectories under physical and symlinked non-/tmp TMPDIR across undefined, '', and '   '
    for (const [idx, blankVal] of ([undefined, '', '   '] as const).entries()) {
      const caseTmp = path.join(scratch, `phys-tmp-${idx}`)
      fs.mkdirSync(caseTmp, { recursive: true })
      const envCase: NodeJS.ProcessEnv = { TMPDIR: caseTmp, HOME: '' }
      if (blankVal !== undefined) {
        envCase.MPLCONFIGDIR = blankVal
        envCase.XDG_CACHE_HOME = blankVal
        envCase.XDG_CONFIG_HOME = blankVal
      }
      sanitizeChildShellEnvironment(envCase)
      expect(envCase.MPLCONFIGDIR).toBe(path.join(caseTmp, 'dsh-matplotlib-cache'))
      expect(envCase.XDG_CACHE_HOME).toBe(path.join(caseTmp, 'dsh-xdg-cache'))
      expect(envCase.XDG_CONFIG_HOME).toBe(path.join(caseTmp, 'dsh-xdg-config'))
      for (const createdDir of [
        envCase.MPLCONFIGDIR!,
        envCase.XDG_CACHE_HOME!,
        envCase.XDG_CONFIG_HOME!,
      ]) {
        expect(fs.statSync(createdDir).isDirectory()).toBe(true)
        expect(() => fs.accessSync(createdDir, fs.constants.W_OK)).not.toThrow()
      }
    }

    const physTarget = path.join(scratch, 'sym-target')
    fs.mkdirSync(physTarget, { recursive: true })
    const symTmp = path.join(scratch, 'sym-link-tmp')
    fs.symlinkSync(physTarget, symTmp)
    const envSym: NodeJS.ProcessEnv = { TMPDIR: symTmp, HOME: '' }
    sanitizeChildShellEnvironment(envSym)
    expect(envSym.XDG_CONFIG_HOME).toBe(path.join(symTmp, 'dsh-xdg-config'))
    expect(fs.existsSync(path.join(physTarget, 'dsh-xdg-config'))).toBe(true)
  })

  it('V071-13: sanitizeChildShellEnvironment handles fault boundaries without throwing across 0555 read-only HOME, non-directory .cache/.config file collisions, and 0555 read-only TMPDIR', () => {
    const scratch = makeNonSlashTmpDir('dsh-v071-env-fault-')

    const roHomeEmpty = path.join(scratch, 'ro-home-empty')
    fs.mkdirSync(roHomeEmpty, { recursive: true, mode: 0o555 })
    fs.chmodSync(roHomeEmpty, 0o555)

    const roHomeSubdirs = path.join(scratch, 'ro-home-subdirs')
    fs.mkdirSync(path.join(roHomeSubdirs, '.cache'), { recursive: true })
    fs.mkdirSync(path.join(roHomeSubdirs, '.config'), { recursive: true })
    fs.chmodSync(path.join(roHomeSubdirs, '.cache'), 0o555)
    fs.chmodSync(path.join(roHomeSubdirs, '.config'), 0o555)
    fs.chmodSync(roHomeSubdirs, 0o555)

    const homeFileCollision = path.join(scratch, 'home-file-collision')
    fs.mkdirSync(homeFileCollision, { recursive: true })
    fs.writeFileSync(path.join(homeFileCollision, '.cache'), 'collision-file')
    fs.writeFileSync(path.join(homeFileCollision, '.config'), 'collision-file')

    const rwHome = path.join(scratch, 'rw-home-0755')
    fs.mkdirSync(path.join(rwHome, '.cache'), { recursive: true, mode: 0o755 })
    fs.mkdirSync(path.join(rwHome, '.config'), { recursive: true, mode: 0o755 })

    for (const [label, homeCandidate] of [
      ['ro-empty', roHomeEmpty],
      ['ro-subdirs', roHomeSubdirs],
      ['file-collision', homeFileCollision],
      ['missing-home', path.join(scratch, 'missing-home')],
      ['rw-home', rwHome],
    ] as const) {
      const subTmp = path.join(scratch, `tmp-${label}`)
      fs.mkdirSync(subTmp, { recursive: true })
      const env: NodeJS.ProcessEnv = { TMPDIR: subTmp, HOME: homeCandidate }
      expect(() => sanitizeChildShellEnvironment(env)).not.toThrow()
      expect(env.XDG_CACHE_HOME).toBe(path.join(subTmp, 'dsh-xdg-cache'))
      expect(env.XDG_CONFIG_HOME).toBe(path.join(subTmp, 'dsh-xdg-config'))
      expect(fs.existsSync(env.XDG_CACHE_HOME!)).toBe(true)
      expect(fs.existsSync(env.XDG_CONFIG_HOME!)).toBe(true)
    }
    expect(fs.readdirSync(roHomeEmpty)).toEqual([])

    // 0555 read-only TMPDIR fallback -> never throws and falls back cleanly to roTmpDir
    const roTmpDir = path.join(scratch, 'ro-tmpdir-0555')
    fs.mkdirSync(roTmpDir, { recursive: true, mode: 0o555 })
    fs.chmodSync(roTmpDir, 0o555)
    const envRoTmp: NodeJS.ProcessEnv = { TMPDIR: roTmpDir, HOME: roHomeEmpty }
    expect(() => sanitizeChildShellEnvironment(envRoTmp)).not.toThrow()
    expect(envRoTmp.MPLCONFIGDIR).toBe(roTmpDir)
    expect(envRoTmp.XDG_CACHE_HOME).toBe(roTmpDir)
    expect(envRoTmp.XDG_CONFIG_HOME).toBe(roTmpDir)
  })

  it(
    'V071-14: real SandboxBashExecutor (bwrap workspace-write) preserves nested non-git and git --cwd fidelity despite poison BASH_ENV and ENV hijack scripts',
    async () => {
      const cordis = await getSharedCordisRuntime()
      const wsBase = makePerTestTempDir('dsh-v071-cwd-bwrap-')

      const poisonRc = path.join(wsBase, 'poison-bashrc.sh')
      fs.writeFileSync(poisonRc, `cd ${JSON.stringify(wsBase)}\n`)

      const nonGitNestedCwd = path.join(wsBase, 'workspaces/deep/nested/non-git-analytics')
      fs.mkdirSync(nonGitNestedCwd, { recursive: true })

      const gitNestedCwd = path.join(wsBase, 'workspaces/deep/nested/git-engineering')
      fs.mkdirSync(gitNestedCwd, { recursive: true })
      const gitInit = spawnSync('git', ['init', '-q'], { cwd: gitNestedCwd })
      expect(gitInit.status).toBe(0)

      const resNonGit: SandboxedBashRunResult = await cordis.executeSandboxedBash({
        command: 'pwd',
        workdir: nonGitNestedCwd,
        poisonRcPath: poisonRc,
      })
      expect(resNonGit.exitCode).toBe(0)
      expect(resNonGit.stdout.trim()).toBe(fs.realpathSync.native(nonGitNestedCwd))
      expect(resNonGit.sandbox?.mode).toBe('workspace-write')
      expect(resNonGit.sandbox?.enforcement).toBe('full')
      expect(resNonGit.sandbox?.denied).toBe(false)

      const resGit = await cordis.executeSandboxedBash({
        command: 'pwd',
        workdir: gitNestedCwd,
        poisonRcPath: poisonRc,
      })
      expect(resGit.exitCode).toBe(0)
      expect(resGit.stdout.trim()).toBe(fs.realpathSync.native(gitNestedCwd))
      expect(resGit.sandbox?.denied).toBe(false)
    },
    30000,
  )

  it(
    'V071-15: real SandboxBashExecutor (bwrap workspace-write) runs matplotlib PNG + fc-match + soffice --headless --convert-to pdf + pdftoppm -png with 0 read-only warnings under both 0555 read-only HOME and 0755 writable host HOME',
    async () => {
      const cordis = await getSharedCordisRuntime()
      const caseRoot = makePerTestTempDir('dsh-v071-office-bwrap-')

      const roHome = path.join(caseRoot, 'ro-home-0555')
      fs.mkdirSync(roHome, { recursive: true, mode: 0o555 })
      fs.chmodSync(roHome, 0o555)

      const rwHome = path.join(caseRoot, 'rw-host-home-0755')
      fs.mkdirSync(path.join(rwHome, '.cache'), { recursive: true, mode: 0o755 })
      fs.mkdirSync(path.join(rwHome, '.config'), { recursive: true, mode: 0o755 })

      for (const [modeLabel, homeDir] of [
        ['ro-0555', roHome],
        ['rw-0755', rwHome],
      ] as const) {
        const wsDir = path.join(caseRoot, `office-ws-${modeLabel}`)
        fs.mkdirSync(wsDir, { recursive: true })
        fs.writeFileSync(
          path.join(wsDir, 'deck.txt'),
          `Slide 1 (${modeLabel}): Quarterly Metrics & Pipeline Verification\n`,
        )

        const subTmp = path.join(cordis.localTmp, `office-subtmp-${modeLabel}`)
        fs.mkdirSync(subTmp, { recursive: true })

        const pipelineCmd = [
          `python3 -B -c "import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt; fig, ax = plt.subplots(); ax.set_title('Q4 Revenue'); ax.plot([1,2,3],[12,24,36]); fig.savefig('chart.png')"`,
          `fc-match sans >/dev/null`,
          `soffice --headless --convert-to pdf deck.txt --outdir . >/dev/null`,
          `pdftoppm -png -r 72 deck.pdf slide`,
        ].join(' && ')

        const res = await cordis.executeSandboxedBash({
          command: pipelineCmd,
          workdir: wsDir,
          customHome: homeDir,
          customTmpDir: subTmp,
        })

        expect(res.exitCode).toBe(0)
        const nonProgressStderr = res.stderr
          .replace(/^Matplotlib is building the font cache; this may take a moment\.\s*$/gm, '')
          .trim()
        expect(nonProgressStderr).toBe('')
        expect(/read-only file system|no writable cache directories|MPLCONFIGDIR/i.test(res.stderr)).toBe(
          false,
        )
        expect(res.sandbox?.mode).toBe('workspace-write')
        expect(res.sandbox?.denied).toBe(false)
        expect(fs.statSync(path.join(wsDir, 'chart.png')).size).toBeGreaterThan(100)
        expect(fs.statSync(path.join(wsDir, 'deck.pdf')).size).toBeGreaterThan(100)
        expect(fs.statSync(path.join(wsDir, 'slide-1.png')).size).toBeGreaterThan(100)
      }

      expect(fs.readdirSync(roHome)).toEqual([])
      expect(fs.existsSync(path.join(rwHome, '.cache', 'dconf'))).toBe(false)
    },
    90000,
  )

  it(
    'V071-16: verifies package.json @deepseek-ai/dsh-file-reference dependency compatibility, cordis.patch.yml composition, and real isolated Cordis boot activating include:typert-loader with state === 2 and 0 failed non-disabled plugins',
    async () => {
      const cordis = await getSharedCordisRuntime()
      const pkg = cordis.pkgJson as {
        dependencies?: Record<string, string>
        devDependencies?: Record<string, string>
        peerDependencies?: Record<string, string>
      }

      const depVer = pkg.dependencies?.['@deepseek-ai/dsh-file-reference']
      const devVer = pkg.devDependencies?.['@deepseek-ai/dsh-file-reference']
      const peerRange = pkg.peerDependencies?.['@deepseek-ai/dsh-file-reference']
      expect(depVer).toBe('0.3.0-rc.2')
      expect(depVer).toBe(devVer)
      expect(typeof peerRange).toBe('string')
      expect(evaluatePluginCompatibility(cordis.pkgJson, {}, '0.3.0-rc.2')).toBeUndefined()

      const reqFromPkg = createRequire(path.join(PACKAGE_ROOT, 'package.json'))
      expect(reqFromPkg.resolve('@deepseek-ai/dsh-file-reference/package.json')).toContain(
        'dsh-file-reference',
      )

      // Overlay composition & typert-loader expression fallback matrix
      expect(cordis.composeWarnings).toEqual([])
      const spEntry: ComposedEntryLike | undefined = cordis.composedEntries.find(
        (e) => e.id === 'sandbox-policy',
      )
      const tlEntry: ComposedEntryLike | undefined = cordis.composedEntries.find(
        (e) => e.id === 'typert-loader',
      )
      const tlExpr = (tlEntry?.config?.packages as { __jsExpr?: string } | undefined)?.__jsExpr
      const spExpr = (
        spEntry?.config?.additionalWritableRoots as { __jsExpr?: string } | undefined
      )?.__jsExpr
      expect(typeof tlExpr).toBe('string')
      expect(typeof spExpr).toBe('string')

      const evalTl = (mockCtx: unknown) =>
        new Function('ctx', 'process', `return (${tlExpr!});`)(mockCtx, process) as string[]
      const emptyDir = makePerTestTempDir('dsh-v071-empty-baseurl-')
      expect(evalTl({ baseUrl: undefined, get: () => undefined })).toEqual([])
      expect(evalTl({ baseUrl: toDirectoryFileUrl(emptyDir), get: () => undefined })).toEqual([])
      expect(evalTl({ baseUrl: toDirectoryFileUrl(PACKAGE_ROOT), get: () => undefined })).toEqual([
        '@deepseek-ai/dsh-file-reference',
      ])

      // Real 135-plugin Cordis Loader boot inspection
      const loader = (
        cordis.ctx as unknown as {
          loader: {
            entries(): Iterable<{
              options: { id?: string }
              disabled?: boolean
              fiber?: { state?: number; ctx?: { baseUrl?: string } }
            }>
          }
          get(name: 'pluginPackages'): {
            packageOf(pkgName: string, baseUrl?: string): { name: string; version: string } | undefined
          }
        }
      ).loader
      const entries = [...loader.entries()]
      expect(entries.length).toBeGreaterThanOrEqual(130)

      const typertEntry = entries.find((e) => e.options.id === 'typert-loader')
      const sandboxPolicyEntry = entries.find((e) => e.options.id === 'sandbox-policy')
      const failedNonDisabled = entries.filter((e) => !e.disabled && e.fiber?.state !== 2)

      expect(typertEntry?.fiber?.state).toBe(2)
      expect(sandboxPolicyEntry?.fiber?.state).toBe(2)
      expect(failedNonDisabled).toEqual([])
      expect(
        cordis.resolutionEntries.some((e) => e.name === '@deepseek-ai/dsh-file-reference'),
      ).toBe(true)

      const pluginPackages = (
        cordis.ctx as unknown as {
          get(name: 'pluginPackages'): {
            packageOf(pkgName: string, baseUrl?: string): { name: string; version: string } | undefined
          }
        }
      ).get('pluginPackages')
      const resolvedPkg = pluginPackages.packageOf(
        '@deepseek-ai/dsh-file-reference',
        typertEntry?.fiber?.ctx?.baseUrl,
      )
      expect(resolvedPkg?.name).toBe('@deepseek-ai/dsh-file-reference')
      expect(cordis.bootStderrText.includes('did not activate')).toBe(false)
      expect(cordis.nonTtyExitCode).toBe(1)
    },
    30000,
  )
})
