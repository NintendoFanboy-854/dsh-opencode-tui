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
import { BoxRenderable, type Renderable } from '@opentui/core'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { sanitizeChildShellEnvironment } from '../src/index.tsx'
import {
  bootIsolatedCordisRuntime,
  clickRenderable,
  createRealBridgeHarness,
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
        await setup.flush()

        expect(harness.bridge.state.transcript.length).toBe(3)
        const sb = findTranscriptScrollBox(setup.renderer.root)
        const streamColumn = sb.getChildren()[0] as BoxRenderable
        expect(streamColumn).toBeInstanceOf(BoxRenderable)

        const seedProxy0 = harness.bridge.state.transcript[0]!
        const seedProxy1 = harness.bridge.state.transcript[1]!
        const seedProxy2 = harness.bridge.state.transcript[2]!
        const seedRender0 = streamColumn.getChildren()[0]!
        const seedRender1 = streamColumn.getChildren()[1]!
        const seedRender2 = streamColumn.getChildren()[2]!

        const maxBeforeStream = Math.max(0, sb.scrollHeight - sb.viewport.height)
        expect(maxBeforeStream).toBeGreaterThan(10)
        setup.mockInput.pressKey('\x1b[5~')
        await setup.flush()
        const heldScrollTop = sb.scrollTop
        expect(heldScrollTop).toBeLessThan(maxBeforeStream)
        expect(sb.stickyScroll).toBe(false)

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
        await setup.flush()

        const streamingAsstProxy = harness.bridge.state.transcript[3]!
        const streamingAsstRender = streamColumn.getChildren()[3]!
        expect(streamingAsstProxy.kind).toBe('assistant')

        let streamingToolProxy: unknown
        let streamingToolRender: Renderable | undefined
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
              await setup.flush()
              streamingToolProxy = harness.bridge.state.transcript[4]
              streamingToolRender = streamColumn.getChildren()[4]
            }
          }

          if (i % 7 === 0) {
            await setup.flush()
            expect(Object.is(harness.bridge.state.transcript[0], seedProxy0)).toBe(true)
            expect(Object.is(harness.bridge.state.transcript[1], seedProxy1)).toBe(true)
            expect(Object.is(harness.bridge.state.transcript[2], seedProxy2)).toBe(true)
            expect(Object.is(harness.bridge.state.transcript[3], streamingAsstProxy)).toBe(true)
            expect(Object.is(harness.bridge.state.transcript[4], streamingToolProxy)).toBe(true)
            expect(streamColumn.getChildren()[0]).toBe(seedRender0)
            expect(streamColumn.getChildren()[1]).toBe(seedRender1)
            expect(streamColumn.getChildren()[2]).toBe(seedRender2)
            expect(streamColumn.getChildren()[3]).toBe(streamingAsstRender)
            expect(streamColumn.getChildren()[4]).toBe(streamingToolRender)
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
        await setup.flush()

        expect(mutationCount).toBeGreaterThanOrEqual(85)
        expect(Object.is(harness.bridge.state.transcript[0], seedProxy0)).toBe(true)
        expect(Object.is(harness.bridge.state.transcript[1], seedProxy1)).toBe(true)
        expect(Object.is(harness.bridge.state.transcript[2], seedProxy2)).toBe(true)
        expect(Object.is(harness.bridge.state.transcript[3], streamingAsstProxy)).toBe(true)
        expect(Object.is(harness.bridge.state.transcript[4], streamingToolProxy)).toBe(true)
        expect(streamColumn.getChildren()[0]).toBe(seedRender0)
        expect(streamColumn.getChildren()[1]).toBe(seedRender1)
        expect(streamColumn.getChildren()[2]).toBe(seedRender2)
        expect(streamColumn.getChildren()[3]).toBe(streamingAsstRender)
        expect(streamColumn.getChildren()[4]).toBe(streamingToolRender)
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
        await setup.flush()
        expect(harness.bridge.state.transcript.length).toBe(MAX_ITEMS)

        const sb = findTranscriptScrollBox(setup.renderer.root)
        const streamColumn = sb.getChildren()[0] as BoxRenderable
        expect(streamColumn).toBeInstanceOf(BoxRenderable)

        const evicted0Id = harness.bridge.state.transcript[0]!.id
        const survivingProxies1 = harness.bridge.state.transcript.slice(1)
        const survivingRenders1 = streamColumn.getChildren().slice(1, MAX_ITEMS)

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
        await setup.flush()

        expect(harness.bridge.state.transcript.length).toBe(MAX_ITEMS)
        expect(harness.bridge.state.transcript.some((item) => item.id === evicted0Id)).toBe(false)
        expect(harness.bridge.state.transcript[MAX_ITEMS - 1]?.id).toBe(`tool-${overflowCallId}`)
        for (let k = 0; k < MAX_ITEMS - 1; k += 1) {
          expect(Object.is(harness.bridge.state.transcript[k], survivingProxies1[k])).toBe(true)
          expect(streamColumn.getChildren()[k]).toBe(survivingRenders1[k])
        }

        const evicted1Id = harness.bridge.state.transcript[0]!.id
        const survivingProxies2 = harness.bridge.state.transcript.slice(1)
        const survivingRenders2 = streamColumn.getChildren().slice(1, MAX_ITEMS)

        harness.emitSessionEvent({
          type: 'user/message',
          time: 1700000002010,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: 'Overflow user message 24' }],
            source: { kind: 'user' },
          }),
        })
        await setup.flush()

        expect(harness.bridge.state.transcript.length).toBe(MAX_ITEMS)
        expect(harness.bridge.state.transcript.some((item) => item.id === evicted1Id)).toBe(false)
        for (let k = 0; k < MAX_ITEMS - 1; k += 1) {
          expect(Object.is(harness.bridge.state.transcript[k], survivingProxies2[k])).toBe(true)
          expect(streamColumn.getChildren()[k]).toBe(survivingRenders2[k])
        }
      } finally {
        await setup.dispose()
      }
    },
    15000,
  )

  it(
    'V071-03: expanding ReasoningBlock on un-overflowed Turn 1 (maxScrollTop === 0) and streaming >= 60 lines keeps stickyScroll === true without first-screen lock, and collapsing clamps maxScrollTop and re-engages stickyScroll',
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
        await setup.flush()

        const sb = findTranscriptScrollBox(setup.renderer.root)
        expect(Math.max(0, sb.scrollHeight - sb.viewport.height)).toBe(0)
        expect(sb.stickyScroll).toBe(true)

        clickRenderable(findClickableRenderableByText(setup.renderer.root, '+ Thought ·'))
        await setup.flush()
        expect(setup.captureCharFrame()).toContain('- Thought ·')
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
        await setup.flush()

        const expandedMax = Math.max(0, sb.scrollHeight - sb.viewport.height)
        expect(expandedMax).toBeGreaterThan(20)
        expect(sb.stickyScroll).toBe(true)
        expect(sb.scrollTop).toBe(expandedMax)

        // Position scrollTop near expandedMax with stickyScroll=false so collapse shrinks maxScrollTop <= scrollTop
        sb.stickyScroll = false
        sb.scrollTo(expandedMax - 2)
        await setup.flush()
        expect(sb.stickyScroll).toBe(false)

        clickRenderable(findClickableRenderableByText(setup.renderer.root, '- Thought ·'))
        await setup.flush()
        await setup.flush()

        const collapsedMax = Math.max(0, sb.scrollHeight - sb.viewport.height)
        expect(collapsedMax).toBeLessThan(expandedMax - 20)
        expect(findClickableRenderableByText(setup.renderer.root, '+ Thought ·')).toBeDefined()
        expect(sb.scrollTop).toBe(collapsedMax)
        expect(sb.stickyScroll).toBe(true)
      } finally {
        await setup.dispose()
      }
    },
    15000,
  )

  it(
    'V071-04: [T02-F1] showReasoning=false mid-stream ReasoningBlock expand + scroll-up hold survives durable assistant/message settlement with 0-row jump and remains toggleable post-settlement',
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
        await setup.flush()

        clickRenderable(findClickableRenderableByText(setup.renderer.root, '+ Thought ·'))
        await setup.flush()
        expect(findClickableRenderableByText(setup.renderer.root, '- Thought ·')).toBeDefined()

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
        await setup.flush()

        const sb = findTranscriptScrollBox(setup.renderer.root)
        const overflowMax = Math.max(0, sb.scrollHeight - sb.viewport.height)
        expect(overflowMax).toBeGreaterThan(20)

        setup.mockInput.pressKey('\x1b[5~')
        await setup.flush()
        const heldMidStreamTop = sb.scrollTop
        expect(heldMidStreamTop).toBeLessThan(overflowMax)
        expect(sb.stickyScroll).toBe(false)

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
        await setup.flush()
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
        await setup.flush()

        expect(findClickableRenderableByText(setup.renderer.root, '- Thought ·')).toBeDefined()
        expect(sb.scrollTop).toBe(heldMidStreamTop)
        expect(sb.stickyScroll).toBe(false)

        // Verify post-settlement collapse and re-expand remain functional
        clickRenderable(findClickableRenderableByText(setup.renderer.root, '- Thought ·'))
        await setup.flush()
        await setup.flush()
        expect(findClickableRenderableByText(setup.renderer.root, '+ Thought ·')).toBeDefined()

        clickRenderable(findClickableRenderableByText(setup.renderer.root, '+ Thought ·'))
        await setup.flush()
        await setup.flush()
        expect(findClickableRenderableByText(setup.renderer.root, '- Thought ·')).toBeDefined()
      } finally {
        await setup.dispose()
      }
    },
    15000,
  )

  it(
    'V071-05: [T02-F1] showReasoning=true mid-stream ReasoningBlock collapse + scroll-up hold survives durable assistant/message settlement without popping open and remains toggleable post-settlement',
    async () => {
      const harness = await createRealBridgeHarness({ locale: 'en-US' })
      harness.bridge.toggleReasoning()
      expect(harness.bridge.state.showReasoning).toBe(true)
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
        const textBody = Array.from({ length: 40 }, (_, i) => `Assistant body line ${i + 1}`).join(
          '\n',
        )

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
        await setup.flush()

        const sb = findTranscriptScrollBox(setup.renderer.root)
        expect(findClickableRenderableByText(setup.renderer.root, '- Thought ·')).toBeDefined()

        setup.mockInput.pressKey('\x1b[H')
        await setup.flush()
        expect(sb.scrollTop).toBe(0)

        clickRenderable(findClickableRenderableByText(setup.renderer.root, '- Thought ·'))
        await setup.flush()
        await setup.flush()
        expect(findClickableRenderableByText(setup.renderer.root, '+ Thought ·')).toBeDefined()

        sb.stickyScroll = false
        sb.scrollTo(6)
        await setup.flush()
        expect(sb.scrollTop).toBe(6)
        const collapsedHeightBeforeSettle = sb.scrollHeight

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
        await setup.flush()

        expect(findClickableRenderableByText(setup.renderer.root, '+ Thought ·')).toBeDefined()
        expect(findClickableRenderableByText(setup.renderer.root, '- Thought ·')).toBeUndefined()
        expect(sb.scrollHeight).toBe(collapsedHeightBeforeSettle)
        expect(sb.scrollTop).toBe(6)

        clickRenderable(findClickableRenderableByText(setup.renderer.root, '+ Thought ·'))
        await setup.flush()
        await setup.flush()
        expect(findClickableRenderableByText(setup.renderer.root, '- Thought ·')).toBeDefined()
        expect(sb.scrollHeight).toBeGreaterThan(collapsedHeightBeforeSettle + 30)
      } finally {
        await setup.dispose()
      }
    },
    15000,
  )

  it(
    'V071-06: real Linux PTY CliRenderer handles Kitty CSI-u PageUp/PageDown, ignores key-release (:3u) without double-scrolling, tolerates CapsLock/NumLock modifiers, and jumps via Ctrl+Home/Ctrl+End',
    async () => {
      const pty = await getSharedPtySession()
      const s0: PtyInspectSnapshot = await pty.reset()
      expect(s0.isTTY).toBe(true)
      expect([s0.rendererWidth, s0.rendererHeight]).toEqual([120, 36])
      expect(s0.sawKittyProtocol).toBe(true)
      expect(s0.sawSgrMouseProtocol).toBe(true)

      const max0 = s0.maxScrollTop
      const fullStep = Math.max(1, s0.viewportHeight - 2)
      expect(max0).toBeGreaterThanOrEqual(60)
      expect([s0.scrollTop, s0.stickyScroll]).toEqual([max0, true])

      // Kitty CSI-u PageUp (\x1b[57354u)
      const sPgUp = await pty.sendBytes('\x1b[57354u')
      const afterPgUp1 = Math.max(0, max0 - fullStep)
      expect(sPgUp.scrollTop).toBe(afterPgUp1)
      expect(sPgUp.stickyScroll).toBe(false)

      // Kitty CSI-u PageUp key-release (\x1b[57354;1:3u) -> 0 double-scroll
      const sRelease = await pty.sendBytes('\x1b[57354;1:3u')
      expect(sRelease.scrollTop).toBe(afterPgUp1)

      // Kitty CSI-u PageUp with CapsLock (65) and NumLock (129)
      const sCaps = await pty.sendBytes('\x1b[57354;65u')
      const afterCaps = Math.max(0, afterPgUp1 - fullStep)
      expect(sCaps.scrollTop).toBe(afterCaps)

      const sNum = await pty.sendBytes('\x1b[57354;129u')
      const afterNum = Math.max(0, afterCaps - fullStep)
      expect(sNum.scrollTop).toBe(afterNum)

      // Kitty CSI-u PageDown + release (\x1b[57355u\x1b[57355;1:3u)
      const sPgDn = await pty.sendBytes('\x1b[57355u\x1b[57355;1:3u')
      expect(sPgDn.scrollTop).toBe(Math.min(max0, afterNum + fullStep))

      // Ctrl+Home (\x1b[1;5H) jumps to 0; Ctrl+End (\x1b[1;5F) jumps to bottom & re-engages stickyScroll
      const sCtrlHome = await pty.sendBytes('\x1b[1;5H')
      expect([sCtrlHome.scrollTop, sCtrlHome.stickyScroll]).toEqual([0, false])

      const sCtrlEnd = await pty.sendBytes('\x1b[1;5F')
      expect([sCtrlEnd.scrollTop, sCtrlEnd.stickyScroll]).toEqual([max0, true])
    },
    30000,
  )

  it(
    'V071-07: real Linux PTY CliRenderer supports legacy ANSI PageUp/PageDown, Shift/Alt/empty-history Up/Down (±3 rows), Ctrl+B/Ctrl+F, Home/End, and non-empty draft preservation',
    async () => {
      const pty = await getSharedPtySession()
      const s0 = await pty.reset()
      const max0 = s0.maxScrollTop
      const fullStep = Math.max(1, s0.viewportHeight - 2)

      // Legacy ANSI PageUp (\x1b[5~) and PageDown (\x1b[6~)
      const sLegUp = await pty.sendBytes('\x1b[5~')
      expect(sLegUp.scrollTop).toBe(max0 - fullStep)
      const sLegDn = await pty.sendBytes('\x1b[6~')
      expect([sLegDn.scrollTop, sLegDn.stickyScroll]).toEqual([max0, true])

      // Shift+Up (\x1b[1;2A), Alt+Up (\x1b[1;3A), empty-history Up (\x1b[A): -3 rows each
      const sShiftUp = await pty.sendBytes('\x1b[1;2A')
      expect(sShiftUp.scrollTop).toBe(max0 - 3)
      const sAltUp = await pty.sendBytes('\x1b[1;3A')
      expect(sAltUp.scrollTop).toBe(max0 - 6)
      const sPlainUp = await pty.sendBytes('\x1b[A')
      expect(sPlainUp.scrollTop).toBe(max0 - 9)

      // Empty-history Down + Shift+Down + Alt+Down: +3 rows each back to bottom
      const sPlainDn = await pty.sendBytes('\x1b[B')
      expect(sPlainDn.scrollTop).toBe(max0 - 6)
      const sShiftDn = await pty.sendBytes('\x1b[1;2B')
      expect(sShiftDn.scrollTop).toBe(max0 - 3)
      const sAltDn = await pty.sendBytes('\x1b[1;3B')
      expect([sAltDn.scrollTop, sAltDn.stickyScroll]).toEqual([max0, true])

      // Empty-draft Ctrl+B (\x02), Ctrl+F (\x06), Home (\x1b[H), End (\x1b[F)
      const sCtrlB = await pty.sendBytes('\x02')
      expect(sCtrlB.scrollTop).toBe(max0 - fullStep)
      const sCtrlF = await pty.sendBytes('\x06')
      expect([sCtrlF.scrollTop, sCtrlF.stickyScroll]).toEqual([max0, true])
      const sHome = await pty.sendBytes('\x1b[H')
      expect(sHome.scrollTop).toBe(0)
      const sEnd = await pty.sendBytes('\x1b[F')
      expect([sEnd.scrollTop, sEnd.stickyScroll]).toEqual([max0, true])

      // Non-empty draft: PageUp & Shift+Up scroll TranscriptPane while preserving draft; Ctrl+U edits draft without scrolling
      const sTyped = await pty.sendBytes('hello draft')
      expect(sTyped.draftText).toBe('hello draft')

      const sDraftPgUp = await pty.sendBytes('\x1b[57354u')
      expect(sDraftPgUp.scrollTop).toBe(max0 - fullStep)
      expect(sDraftPgUp.draftText).toBe('hello draft')

      const sDraftShiftUp = await pty.sendBytes('\x1b[1;2A')
      expect(sDraftShiftUp.scrollTop).toBe(max0 - fullStep - 3)
      expect(sDraftShiftUp.draftText).toBe('hello draft')

      const heldWithDraft = sDraftShiftUp.scrollTop
      const sDraftCtrlU = await pty.sendBytes('\x15')
      expect(sDraftCtrlU.draftText).toBe('')
      expect(sDraftCtrlU.scrollTop).toBe(heldWithDraft)
    },
    30000,
  )

  it(
    'V071-08: real Linux PTY CliRenderer empty-draft Ctrl+U scrolls half-page up and staged Ctrl+D scrolls half-page down before firing onRequestQuit only at bottom',
    async () => {
      const pty = await getSharedPtySession()
      const s0 = await pty.reset()
      const max0 = s0.maxScrollTop
      const halfStep = Math.max(1, Math.floor(s0.viewportHeight / 2))

      // Empty-draft Ctrl+U (\x15) scrolls half-page up without quitting
      const sCtrlU = await pty.sendBytes('\x15')
      expect(sCtrlU.scrollTop).toBe(max0 - halfStep)
      expect(sCtrlU.stickyScroll).toBe(false)
      expect(sCtrlU.quitCount).toBe(0)

      // Scroll up one full page from bottom, then step down via staged Ctrl+D (\x04)
      await pty.sendBytes('\x1b[1;5F')
      const sUp = await pty.sendBytes('\x1b[57354u')
      const topBeforeD = sUp.scrollTop
      expect(topBeforeD).toBeLessThan(max0)

      const sD1 = await pty.sendBytes('\x04')
      expect(sD1.scrollTop).toBe(Math.min(max0, topBeforeD + halfStep))
      expect(sD1.quitCount).toBe(0)

      let curSnap = sD1
      while (curSnap.scrollTop < max0) {
        curSnap = await pty.sendBytes('\x04')
        expect(curSnap.quitCount).toBe(0)
      }
      expect([curSnap.scrollTop, curSnap.stickyScroll]).toEqual([max0, true])

      // Already at bottom -> next Ctrl+D triggers onRequestQuit once
      const sQuit = await pty.sendBytes('\x04')
      expect(sQuit.quitCount).toBe(1)
    },
    30000,
  )

  it(
    'V071-09: real Linux PTY L1InlineActionDrawer passes PageUp/PageDown through on approval and question drawers while multi-page plan-review captures PageUp/PageDown/Ctrl+U/Ctrl+D',
    async () => {
      const pty = await getSharedPtySession()
      await pty.reset()

      // 1. Approval L1 drawer allows PageUp / PageDown to scroll TranscriptPane
      const sAppOpen = await pty.rpc('openApproval')
      expect(sAppOpen.activeL1Kind).toBe('approval')
      const appStep = Math.max(1, sAppOpen.viewportHeight - 2)
      const sAppPgUp = await pty.sendBytes('\x1b[57354u')
      expect(sAppPgUp.scrollTop).toBe(Math.max(0, sAppOpen.maxScrollTop - appStep))
      const sAppPgDn = await pty.sendBytes('\x1b[57355u')
      expect([sAppPgDn.scrollTop, sAppPgDn.stickyScroll]).toEqual([sAppOpen.maxScrollTop, true])
      await pty.rpc('closeApproval')

      // 2. Question L1 drawer allows PageUp / PageDown to scroll TranscriptPane
      const sQOpen = await pty.rpc('openQuestion')
      expect(sQOpen.activeL1Kind).toBe('question')
      const qStep = Math.max(1, sQOpen.viewportHeight - 2)
      const sQPgUp = await pty.sendBytes('\x1b[57354u')
      expect(sQPgUp.scrollTop).toBe(Math.max(0, sQOpen.maxScrollTop - qStep))
      const sQPgDn = await pty.sendBytes('\x1b[57355u')
      expect([sQPgDn.scrollTop, sQPgDn.stickyScroll]).toEqual([sQOpen.maxScrollTop, true])
      await pty.rpc('closeQuestion')

      // 3. Multi-page plan-review drawer captures PageDown, PageUp, Ctrl+D, Ctrl+U without displacing TranscriptPane
      const sPlanOpen = await pty.rpc('openLongPlan')
      expect(sPlanOpen.activeL1Kind).toBe('plan-review')
      expect((sPlanOpen.l1ScrollHeight ?? 0) > (sPlanOpen.l1ViewportHeight ?? 0)).toBe(true)
      const heldTranscriptTop = sPlanOpen.scrollTop
      const planTop0 = sPlanOpen.l1ScrollTop ?? 0

      const sPlanPgDn = await pty.sendBytes('\x1b[57355u')
      expect(sPlanPgDn.l1ScrollTop ?? 0).toBeGreaterThan(planTop0)
      expect(sPlanPgDn.scrollTop).toBe(heldTranscriptTop)

      const sPlanPgUp = await pty.sendBytes('\x1b[57354u')
      expect(sPlanPgUp.l1ScrollTop ?? 0).toBe(planTop0)
      expect(sPlanPgUp.scrollTop).toBe(heldTranscriptTop)

      const sPlanCtrlD = await pty.sendBytes('\x04')
      expect(sPlanCtrlD.l1ScrollTop ?? 0).toBeGreaterThan(planTop0)
      expect(sPlanCtrlD.scrollTop).toBe(heldTranscriptTop)
      expect(sPlanCtrlD.quitCount).toBe(0)

      const sPlanCtrlU = await pty.sendBytes('\x15')
      expect(sPlanCtrlU.l1ScrollTop ?? 0).toBe(planTop0)
      expect(sPlanCtrlU.scrollTop).toBe(heldTranscriptTop)

      await pty.rpc('closePlan')
    },
    30000,
  )

  it(
    'V071-10: real Linux PTY SGR mouse wheel scrolls 3 rows over TranscriptPane (0 double-scroll) and forwards 3 rows over PromptBar chrome while open / popup blocks wheel and PageUp',
    async () => {
      const pty = await getSharedPtySession()
      const s0 = await pty.reset()
      const max0 = s0.maxScrollTop
      const trRect: PtyRect | null = s0.transcriptRect
      const pbRect = s0.promptBarRect

      expect(trRect).not.toBeNull()
      expect(pbRect).not.toBeNull()
      expect(trRect!.y <= 9 && 9 < trRect!.y + trRect!.height).toBe(true)
      expect(pbRect!.y <= 34 && 34 < pbRect!.bottom).toBe(true)

      // SGR wheel up over TranscriptPane (\x1b[<64;20;10M) -> exact -3 rows (0 -6 double-scroll)
      const sWheelTr = await pty.sendBytes('\x1b[<64;20;10M')
      expect(sWheelTr.scrollTop).toBe(max0 - 3)
      expect(sWheelTr.stickyScroll).toBe(false)

      // SGR wheel up over PromptBar chrome (\x1b[<64;20;35M) -> forwards exact -3 rows
      const sWheelPb = await pty.sendBytes('\x1b[<64;20;35M')
      expect(sWheelPb.scrollTop).toBe(max0 - 6)

      // SGR wheel down over TranscriptPane + PromptBar returns to bottom & re-engages stickyScroll
      const sWheelDn = await pty.sendBytes('\x1b[<65;20;10M\x1b[<65;20;35M')
      expect([sWheelDn.scrollTop, sWheelDn.stickyScroll]).toEqual([max0, true])

      // Open '/' slash command popup -> wheel over PromptBar & PageUp must NOT leak into TranscriptPane
      const sSlash = await pty.sendBytes('/')
      expect(sSlash.draftText).toBe('/')
      const heldAtSlash = sSlash.scrollTop
      const sBlocked = await pty.sendBytes('\x1b[<64;20;35M\x1b[57354u')
      expect(sBlocked.scrollTop).toBe(heldAtSlash)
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
        expect(res.stderr.trim()).toBe('')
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
    45000,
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
