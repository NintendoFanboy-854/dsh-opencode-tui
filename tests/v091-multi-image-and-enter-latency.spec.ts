import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import {
  AssistantStreamAccumulator,
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
  ToolCallId,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import {
  SESSION_FORMAT_VERSION,
  SessionId,
  SessionSeq,
  type Session,
  type SessionEvent,
} from '@deepseek-ai/dsh-session'
import type {
  ModelInfo,
  OpenCodeClient,
  OpenCodeEvent,
  SessionMessageAssistantTool,
  SessionMessageInfo,
} from '@opencode/client'
import { createTestRenderer } from '@opentui/core/testing'
import { createRoot } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createCordisTuiBridge,
  readBridgeStepTelemetry,
} from '../src/bridge/cordis-store.ts'
import {
  computeSha256Hex,
  createDshOpenCodeAdapter,
  mountUpstreamOpenCodeTui,
  setDshInProcessFetch,
} from '../src/dsh-adapter/index.ts'
import { fetchDshState } from '../src/dsh-adapter/plugins/dsh-features.tsx'
import { createData } from '../src/upstream/client/solid/data.ts'
import {
  createMediaFiles,
  MEDIA_FILE_LIMITS,
  pruneMediaFiles,
  resolveImageSource,
  resolveRawImageSource,
  type MediaSources,
} from '../src/upstream/tui/component/media/file.ts'
import {
  collectSessionMedia,
  deduplicateTurnMedia,
  isReadInspectionToolPart,
  parseLineMarkdownImages,
  parseMarkdownMediaBlocks,
  READ_INSPECTION_TOOLS,
} from '../src/upstream/tui/component/media/model.ts'
import { inPart } from '../src/upstream/tui/routes/session/gallery.ts'
import {
  decodeUniversalImageUri,
  fetchExternalImageBytes,
  precompositePngForTerminal,
  sniffImageMagicMime,
} from '../src/upstream/tui/util/media.ts'
import { contextUsage } from '../src/upstream/tui/util/session.ts'
import * as SessionTurn from '../src/upstream/util/session-turn.ts'

function buildDistinctPng(seedByte: number): Uint8Array {
  const basePngHex =
    '89504e470d0a1a0a' +
    '0000000d49484452000000010000000108060000001f15c489' +
    '0000000a49444154789c63000100000500010d0a2db4'
  const endChunkHex = '0000000049454e44ae426082'
  const tagPayload = Buffer.from(`plant-id=${String(seedByte)}`, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(tagPayload.byteLength, 0)
  const typeBuf = Buffer.from('tEXt', 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE((0x6b000000 | (seedByte & 0xff)) >>> 0, 0)
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(basePngHex, 'hex'),
      lenBuf,
      typeBuf,
      tagPayload,
      crcBuf,
      Buffer.from(endChunkHex, 'hex'),
    ]),
  )
}

function buildMinimalJpeg(seedByte: number): Uint8Array {
  // Valid SOI (FF D8 FF E0) + JFIF APP0 header + comment marker with seedByte + EOI (FF D9)
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00,
    0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xfe, 0x00, 0x04, 0x58, seedByte & 0xff,
    0xff, 0xd9,
  ])
}

function buildMinimalWebp(seedByte: number): Uint8Array {
  // Valid RIFF....WEBP VP8L header
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
    0x08, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00,
    0x00, 0x07, 0x50, seedByte & 0xff,
  ])
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]!
}

const flushMacrotask = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve))

interface V091FixtureOptions {
  readonly cwd: string
  readonly sessionId?: string
  readonly initialEvents?: SessionEvent[]
  readonly getProjectionsValues?: () => Record<string, unknown>
}

function createV091BridgeFixture(options: V091FixtureOptions) {
  const ctx = new Context()
  const sid = SessionId(options.sessionId ?? 'sess-v091-main')
  const events: SessionEvent[] = [...(options.initialEvents ?? [])]
  let nextSeq = events.length
  let nextAttachmentSeq = 1
  const hostPathByAttachmentId = new Map<string, string>()

  let activeSelection: { provider: string; model: string; reasoningEffort?: string } = {
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    reasoningEffort: 'high',
  }

  const session = {
    id: sid,
    header: {
      version: SESSION_FORMAT_VERSION,
      id: sid,
      createdAt: 1_700_000_000_000,
      cwd: options.cwd,
      origin: 'user',
    },
    events: () => events,
    ownEvents: () => events,
    snapshotEvents: (from = 0, to = events.length) => events.slice(from, to),
    readEvents: async (from = 0, to = events.length) => events.slice(from, to),
    requestHeader: () => undefined,
  } as unknown as Session

  const followupSpy = vi.fn((_msg: UserMessage) => undefined)
  const steerSpy = vi.fn((_msg: UserMessage) => undefined)
  const modelSelectSpy = vi.fn((next: { provider: string; model: string; reasoningEffort?: string }) => {
    activeSelection = { ...next }
  })
  const saveSelectionSpy = vi.fn(async () => {})

  const agent = {
    id: sid,
    session,
    ctx: new Context(),
    status: 'idle' as 'idle' | 'running',
    model: {
      current: () => ({ ...activeSelection }),
      select: modelSelectSpy,
    },
    followup: followupSpy,
    steer: steerSpy,
    cancel: vi.fn(),
  }

  ctx.provide('sessions', {
    get: (id: string) => (id === sid ? session : undefined),
    list: () => [session],
    flush: async () => true,
  })
  ctx.provide('agents', {
    create: async () => ({ agent, dispose: async () => {} }),
    resume: async () => ({ agent, dispose: async () => {} }),
    get: () => agent,
    list: () => [agent],
    turnBoundaryOf: () => ({
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    }),
  })
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ ...activeSelection }),
    saveSelection: saveSelectionSpy,
  })
  ctx.provide('modelController', {
    catalog: async () => ({
      groups: [
        {
          id: 'deepseek-official',
          name: 'DeepSeek API',
          models: [
            {
              id: 'deepseek-flash',
              name: 'DeepSeek-V4.1-Flash',
              badge: { text: '1214', tone: 'info' },
            },
          ],
        },
      ],
      failures: [],
    }),
  })
  ctx.provide('llm', {
    isModelInCatalog: async (p: string, m: string) =>
      p === 'deepseek-official' && m === 'deepseek-flash',
    listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek API' }],
    listModels: async () => [
      { id: 'deepseek-flash', provider: 'deepseek-official', name: 'DeepSeek-V4.1-Flash' },
    ],
    resolveModelInfo: () => ({
      context: { contextWindow: 1_048_576 },
      inputModalities: ['text', 'image'],
      reasoning: {
        supportedEfforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }, { id: 'max' }],
        defaultEffort: 'high',
      },
    }),
  })
  ctx.provide('commands', {
    list: () => [],
    find: () => undefined,
    execute: async () => undefined,
  })
  ctx.provide('tools', {
    get: () => undefined,
    getAll: () => [],
  })
  ctx.provide('attachments', {
    admitEncodedImages: async (items: ReadonlyArray<{ mediaType: string; data: string; name?: string }>) =>
      items.map((it) => {
        const attachmentId = `att-v091-${String(nextAttachmentSeq++)}`
        return {
          attachmentId,
          mediaType: it.mediaType as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
          bytes: Buffer.from(it.data, 'base64').byteLength,
          width: 1,
          height: 1,
          name: it.name,
        }
      }),
    imageHostPath: (ref: unknown) => {
      if (ref && typeof ref === 'object' && 'attachmentId' in ref) {
        return hostPathByAttachmentId.get(String((ref as { attachmentId: unknown }).attachmentId))
      }
      return undefined
    },
  })
  ctx.provide('sessionProjections', {
    getProjections: () => ({
      asOfSeq: events.length - 1,
      values: options.getProjectionsValues ? options.getProjectionsValues() : {},
      meta: {},
    }),
    summaryKeys: () => new Set<string>(),
    onChanged: () => () => {},
    onEventChanged: () => () => {},
  })

  const emitSessionEvent = (eventWithoutSeq: Omit<SessionEvent, 'seq'>): SessionSeq => {
    const seq = SessionSeq(nextSeq++)
    const ev = { ...eventWithoutSeq, seq } as SessionEvent
    if (ev.type === 'turn/start') {
      agent.status = 'running'
      ;(agent.ctx.emit as unknown as (name: string, p: { status: string }) => void)('agent/status', { status: 'running' })
    } else if (ev.type === 'turn/end') {
      agent.status = 'idle'
      ;(agent.ctx.emit as unknown as (name: string, p: { status: string }) => void)('agent/status', { status: 'idle' })
    }
    events.push(ev)
    ;(ctx.emit as unknown as (name: string, s: Session, e: SessionEvent) => void)(
      'session/event',
      session,
      ev,
    )
    return seq
  }

  return {
    ctx,
    sid,
    session,
    agent,
    events,
    followupSpy,
    steerSpy,
    modelSelectSpy,
    saveSelectionSpy,
    hostPathByAttachmentId,
    emitSessionEvent,
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  setDshInProcessFetch(undefined)
})

describe('v0.9.1 Suite 1 — Multi-Image Markdown Positional Rendering & Internal read-Thumbnail Suppression (REQ-06)', () => {
  it('reproduces Xinjiang 3-plant scenario: suppresses internal read/view_file thumbnails across collectSessionMedia, buildToolSuccessContent, and collectRenderedImages while rendering all 3 positional Markdown images matching inPart()', async () => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v091-plants-work-'))
    const fakeHome = await mkdtemp(path.join(os.tmpdir(), 'dsh-v091-plants-home-'))
    try {
      vi.stubEnv('HOME', fakeHome)

      // 3 distinct image formats & colors downloaded in the same turn + 2 internal read candidate thumbnails
      const populusPng = buildDistinctPng(0x11)
      const tamarixPng = buildDistinctPng(0x22)
      const lavandulaPng = buildDistinctPng(0x33)
      const thumbJpeg = buildMinimalJpeg(0x44)
      const contactSheetWebp = buildMinimalWebp(0x55)

      expect(sniffImageMagicMime(populusPng)).toBe('image/png')
      expect(sniffImageMagicMime(thumbJpeg)).toBe('image/jpeg')
      expect(sniffImageMagicMime(contactSheetWebp)).toBe('image/webp')

      const p1Abs = path.join(workDir, 'local_path_1.png')
      const p2Abs = path.join(workDir, 'plant_2.png')
      const p3Abs = path.join(fakeHome, 'plant_3.png')
      const thumbJpegAbs = path.join(workDir, 'candidate_thumb.jpg')
      const sheetWebpAbs = path.join(workDir, 'wikimedia_contact.webp')

      await Promise.all([
        writeFile(p1Abs, populusPng),
        writeFile(p2Abs, tamarixPng),
        writeFile(p3Abs, lavandulaPng),
        writeFile(thumbJpegAbs, thumbJpeg),
        writeFile(sheetWebpAbs, contactSheetWebp),
      ])
      const p2FileUrl = pathToFileURL(p2Abs).href

      const fixture = createV091BridgeFixture({ cwd: workDir })
      fixture.hostPathByAttachmentId.set('att-read-thumb-1', thumbJpegAbs)
      fixture.hostPathByAttachmentId.set('att-read-sheet-2', sheetWebpAbs)

      const bridge = await createCordisTuiBridge({
        ctx: fixture.ctx,
        startup: { cwd: workDir, resumeSessionId: fixture.sid },
      })
      const adapter = createDshOpenCodeAdapter({
        bridge,
        ctx: fixture.ctx,
        startup: { cwd: workDir, resumeSessionId: fixture.sid },
      })

      try {
        const wireSessionId = adapter.idCodec.toSessionId(fixture.sid)
        const baseTs = 1_760_000_000_000

        fixture.emitSessionEvent({ type: 'turn/start', time: baseTs, data: { turn: 1 } })
        fixture.emitSessionEvent({
          type: 'user/message',
          time: baseTs + 10,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: '请展示新疆三种代表性植物（胡杨、红柳、薰衣草）并配图' }],
            source: { kind: 'user' },
          }),
        })

        // Step 1: curl downloads + 2 internal read / view_file inspections returning image blocks
        fixture.emitSessionEvent({ type: 'step/start', time: baseTs + 50, data: { turn: 1, step: 1 } })
        fixture.emitSessionEvent({
          type: 'tool/call',
          time: baseTs + 80,
          data: {
            turn: 1,
            step: 1,
            callId: ToolCallId('call-read-1'),
            name: 'read',
            arguments: JSON.stringify({ file_path: thumbJpegAbs }),
          },
        })
        fixture.emitSessionEvent({
          type: 'tool/result',
          time: baseTs + 120,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: createToolResultMessage({
              callId: ToolCallId('call-read-1'),
              isError: false,
              content: [
                { type: 'text', text: 'Inspected candidate JPEG thumbnail' },
                {
                  type: 'image',
                  attachment: {
                    attachmentId: 'att-read-thumb-1' as never,
                    mediaType: 'image/jpeg',
                    bytes: thumbJpeg.byteLength,
                    width: 120,
                    height: 90,
                    name: 'candidate_thumb.jpg',
                  },
                },
              ],
            }),
          },
        })

        fixture.emitSessionEvent({
          type: 'tool/call',
          time: baseTs + 140,
          data: {
            turn: 1,
            step: 1,
            callId: ToolCallId('call-view-2'),
            name: 'view_file',
            arguments: JSON.stringify({ path: sheetWebpAbs }),
          },
        })
        fixture.emitSessionEvent({
          type: 'tool/result',
          time: baseTs + 180,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: createToolResultMessage({
              callId: ToolCallId('call-view-2'),
              isError: false,
              content: [
                { type: 'text', text: 'Inspected Wikimedia WEBP contact sheet' },
                {
                  type: 'image',
                  attachment: {
                    attachmentId: 'att-read-sheet-2' as never,
                    mediaType: 'image/webp',
                    bytes: contactSheetWebp.byteLength,
                    width: 320,
                    height: 240,
                    name: 'wikimedia_contact.webp',
                  },
                },
              ],
            }),
          },
        })
        fixture.emitSessionEvent({ type: 'step/end', time: baseTs + 200, data: { turn: 1, step: 1 } })

        // Step 2: Assistant outputs numbered Markdown with 3 positional plant image embeds
        const replyMarkdown = [
          '1. 胡杨',
          '![胡杨](local_path_1.png)',
          '',
          '2. 红柳',
          `![红柳](${p2FileUrl})`,
          '',
          '3. 薰衣草',
          '![薰衣草](~/plant_3.png)',
        ].join('\n')

        fixture.emitSessionEvent({ type: 'step/start', time: baseTs + 220, data: { turn: 1, step: 2 } })
        fixture.emitSessionEvent({
          type: 'assistant/message',
          time: baseTs + 620,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 2,
            message: createAssistantMessage({
              content: [{ type: 'text', text: replyMarkdown }],
              source: { provider: 'deepseek-official', model: 'deepseek-flash' },
            }),
            stream: [],
          },
        })
        fixture.emitSessionEvent({ type: 'step/end', time: baseTs + 630, data: { turn: 1, step: 2 } })
        fixture.emitSessionEvent({
          type: 'turn/end',
          time: baseTs + 640,
          data: { turn: 1, reason: { kind: 'completed' } },
        })

        // 1. Verify buildToolSuccessContent via GET /api/session/:id/message emits 0 file blocks on read / view_file
        const msgRes = await adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/message?order=asc`)
        expect(msgRes.status).toBe(200)
        const msgJson = (await msgRes.json()) as { data: SessionMessageInfo[] }
        const wireMessages = msgJson.data

        const readToolParts = wireMessages
          .flatMap((m) => (m.type === 'assistant' ? m.content : []))
          .filter((p): p is SessionMessageAssistantTool => p.type === 'tool')
        expect(readToolParts.length).toBe(2)
        for (const tp of readToolParts) {
          expect(READ_INSPECTION_TOOLS.test(tp.name)).toBe(true)
          expect(isReadInspectionToolPart(tp)).toBe(true)
          const filesInTool =
            tp.state.status === 'completed'
              ? tp.state.content.filter((c) => c.type === 'file')
              : []
          expect(filesInTool).toHaveLength(0)
        }

        // Also test collectSessionMedia directly when a synthetic tool part carries file blocks with part.name='read' or metadata.dshToolName='read'
        const syntheticReadMsg: SessionMessageInfo = {
          id: 'msg_synth_read',
          type: 'assistant',
          agent: 'build',
          model: { providerID: 'deepseek-official', id: 'deepseek-flash' },
          time: { created: baseTs, completed: baseTs + 50 },
          content: [
            {
              type: 'tool',
              id: 't_direct_read',
              name: 'read',
              executed: true,
              time: { created: baseTs, completed: baseTs + 20 },
              state: {
                status: 'completed',
                input: { filePath: thumbJpegAbs },
                content: [
                  {
                    type: 'file',
                    mime: 'image/jpeg',
                    uri: `data:image/jpeg;base64,${Buffer.from(thumbJpeg).toString('base64')}`,
                    name: 'candidate_thumb.jpg',
                  },
                ],
              },
            },
            {
              type: 'tool',
              id: 't_meta_read',
              name: 'custom_tool_alias',
              executed: true,
              time: { created: baseTs + 25, completed: baseTs + 45 },
              state: {
                status: 'completed',
                input: { path: sheetWebpAbs },
                metadata: { dshToolName: 'read' },
                content: [
                  {
                    type: 'file',
                    mime: 'image/webp',
                    uri: `data:image/webp;base64,${Buffer.from(contactSheetWebp).toString('base64')}`,
                    name: 'wikimedia_contact.webp',
                  },
                ],
              },
            },
          ],
        }
        expect(
          collectSessionMedia([syntheticReadMsg], { directory: workDir }, { home: fakeHome, exists: () => true }, true),
        ).toEqual([])

        // 2. Verify collectRenderedImages (/api/dsh/state) excludes read thumbnails and collects all 3 Markdown images
        const dshSnapshot = await fetchDshState(adapter.fetch)
        expect(dshSnapshot.renderedImages.map((img) => img.label)).toEqual(['胡杨', '红柳', '薰衣草'])
        expect(
          dshSnapshot.renderedImages.some(
            (img) => img.label.includes('candidate_thumb') || img.label.includes('wikimedia_contact'),
          ),
        ).toBe(false)

        // 3. Verify collectSessionMedia extracts all 3 positional Markdown images and 100% matches gallery.ts inPart(message.id, 'text:0')
        const step2AssistantMsg = wireMessages.find(
          (m): m is Extract<SessionMessageInfo, { type: 'assistant' }> =>
            m.type === 'assistant' && m.content.some((p) => p.type === 'text' && p.text.includes('胡杨')),
        )
        expect(step2AssistantMsg).toBeDefined()

        const collected = collectSessionMedia(
          wireMessages,
          { directory: workDir },
          { home: fakeHome, exists: () => true },
          true,
        )
        expect(collected.length).toBe(3)
        expect(collected.map((item) => item.name)).toEqual(['胡杨', '红柳', '薰衣草'])
        expect(collected.map((item) => item.path)).toEqual([p1Abs, p2Abs, p3Abs])

        const matchTextPart0 = inPart(step2AssistantMsg!.id, 'text:0')
        for (let idx = 0; idx < collected.length; idx++) {
          const item = collected[idx]!
          expect(item.id).toBe(`${step2AssistantMsg!.id}:text:0:md:${String(idx)}`)
          expect(matchTextPart0(item)).toBe(true)
          const decodedBytes = await decodeUniversalImageUri(item.uri, {
            pathHint: item.path,
            baseDirHint: workDir,
            homeHint: fakeHome,
          })
          expect(decodedBytes.byteLength).toBeGreaterThan(20)
        }

        // 4. Verify parseMarkdownMediaBlocks creates 3 distinct positional image blocks directly beneath each numbered item without duplicates
        const blocks = parseMarkdownMediaBlocks(replyMarkdown)
        expect(blocks.map((b) => b.kind)).toEqual([
          'markdown',
          'images',
          'markdown',
          'images',
          'markdown',
          'images',
        ])
        const imageBlocks = blocks.filter(
          (b): b is Extract<(typeof blocks)[number], { kind: 'images' }> => b.kind === 'images',
        )
        expect(imageBlocks).toHaveLength(3)
        expect(imageBlocks.map((b) => b.occurrenceIndices)).toEqual([[0], [1], [2]])
        expect(imageBlocks.map((b) => b.uris)).toEqual([
          ['local_path_1.png'],
          [p2FileUrl],
          ['~/plant_3.png'],
        ])
      } finally {
        await adapter.dispose()
        await bridge.dispose()
      }
    } finally {
      await rm(workDir, { recursive: true, force: true })
      await rm(fakeHome, { recursive: true, force: true })
    }
  })

  it('emits all 3 file blocks for multi-file present({ files }) and deduplicates to 3 (not 6) when Markdown text embeds the same 3 images in the same turn', async () => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v091-present-'))
    try {
      const img1 = buildDistinctPng(0xa1)
      const img2 = buildDistinctPng(0xa2)
      const img3 = buildDistinctPng(0xa3)
      const p1 = path.join(workDir, 'populus.png')
      const p2 = path.join(workDir, 'tamarix.png')
      const p3 = path.join(workDir, 'lavandula.png')
      await Promise.all([writeFile(p1, img1), writeFile(p2, img2), writeFile(p3, img3)])

      const fixture = createV091BridgeFixture({ cwd: workDir })
      const bridge = await createCordisTuiBridge({
        ctx: fixture.ctx,
        startup: { cwd: workDir, resumeSessionId: fixture.sid },
      })
      const adapter = createDshOpenCodeAdapter({
        bridge,
        ctx: fixture.ctx,
        startup: { cwd: workDir, resumeSessionId: fixture.sid },
      })

      try {
        const wireSessionId = adapter.idCodec.toSessionId(fixture.sid)
        const baseTs = 1_760_100_000_000

        fixture.emitSessionEvent({ type: 'turn/start', time: baseTs, data: { turn: 1 } })
        fixture.emitSessionEvent({
          type: 'user/message',
          time: baseTs + 10,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: '调用 present 一次性交付三张图并在正文中展示' }],
            source: { kind: 'user' },
          }),
        })
        fixture.emitSessionEvent({ type: 'step/start', time: baseTs + 20, data: { turn: 1, step: 1 } })
        fixture.emitSessionEvent({
          type: 'tool/call',
          time: baseTs + 30,
          data: {
            turn: 1,
            step: 1,
            callId: ToolCallId('call-present-3'),
            name: 'present',
            arguments: JSON.stringify({
              files: [
                { path: p1, description: '胡杨' },
                { path: p2, description: '红柳' },
                { path: p3, description: '薰衣草' },
              ],
            }),
          },
        })
        fixture.emitSessionEvent({
          type: 'tool/result',
          time: baseTs + 60,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: createToolResultMessage({
              callId: ToolCallId('call-present-3'),
              isError: false,
              content: [{ type: 'text', text: 'Presented 3 files' }],
            }),
          },
        })
        fixture.emitSessionEvent({ type: 'step/end', time: baseTs + 70, data: { turn: 1, step: 1 } })

        // Before Markdown text arrives: present tool part alone yields all 3 file items
        const beforeTextRes = await adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/message?order=asc`)
        const beforeTextMsgs = ((await beforeTextRes.json()) as { data: SessionMessageInfo[] }).data
        const presentToolPart = beforeTextMsgs
          .flatMap((m) => (m.type === 'assistant' ? m.content : []))
          .find((p): p is SessionMessageAssistantTool => p.type === 'tool' && p.name === 'present')
        expect(presentToolPart).toBeDefined()
        const presentFileItems =
          presentToolPart?.state.status === 'completed'
            ? presentToolPart.state.content.filter((c) => c.type === 'file')
            : []
        expect(presentFileItems).toHaveLength(3)

        const toolOnlyMedia = collectSessionMedia(beforeTextMsgs, { directory: workDir }, undefined, true)
        expect(toolOnlyMedia).toHaveLength(3)

        // Now Step 2 in the SAME turn embeds the same 3 images in assistant Markdown text
        fixture.emitSessionEvent({ type: 'step/start', time: baseTs + 80, data: { turn: 1, step: 2 } })
        fixture.emitSessionEvent({
          type: 'assistant/message',
          time: baseTs + 150,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 2,
            message: createAssistantMessage({
              content: [
                {
                  type: 'text',
                  text: '![胡杨](populus.png)\n![红柳](tamarix.png)\n![薰衣草](lavandula.png)',
                },
              ],
              source: { provider: 'deepseek-official', model: 'deepseek-flash' },
            }),
            stream: [],
          },
        })
        fixture.emitSessionEvent({ type: 'step/end', time: baseTs + 160, data: { turn: 1, step: 2 } })
        fixture.emitSessionEvent({
          type: 'turn/end',
          time: baseTs + 170,
          data: { turn: 1, reason: { kind: 'completed' } },
        })

        const afterTextRes = await adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/message?order=asc`)
        const afterTextMsgs = ((await afterTextRes.json()) as { data: SessionMessageInfo[] }).data
        const dedupedMedia = collectSessionMedia(afterTextMsgs, { directory: workDir }, undefined, true)
        expect(dedupedMedia).toHaveLength(3)
        expect(dedupedMedia.every((m) => m.id.includes(':text:0:md:'))).toBe(true)

        // Direct unit check on deduplicateTurnMedia confirming 3 + 3 collapses to 3
        const perMsg = afterTextMsgs.map((m) => collectSessionMedia([m], { directory: workDir }, undefined, true))
        expect(perMsg.flat()).toHaveLength(6)
        expect(deduplicateTurnMedia(afterTextMsgs, perMsg, true)).toHaveLength(3)
      } finally {
        await adapter.dispose()
        await bridge.dispose()
      }
    } finally {
      await rm(workDir, { recursive: true, force: true })
    }
  })

  it('fetches external https:// Markdown images via __dshOriginalFetch with PNG/JPEG magic-byte validation, enforces 64 MB cache limit, and upgrades late-hydrated tool files in client/solid/data.ts', async () => {
    expect(MEDIA_FILE_LIMITS.bytes).toBe(64 * 1024 * 1024)

    const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v091-ext-cache-'))
    const globalWithOriginal = globalThis as typeof globalThis & { __dshOriginalFetch?: typeof fetch }
    const savedOriginalFetch = globalWithOriginal.__dshOriginalFetch

    try {
      const remotePng = buildDistinctPng(0x71)
      const remoteJpeg = buildMinimalJpeg(0x72)
      const fetchCalls: string[] = []

      globalWithOriginal.__dshOriginalFetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = String(input)
        fetchCalls.push(url)
        if (url.endsWith('/populus.png')) {
          return new Response(remotePng, {
            status: 200,
            headers: { 'content-type': 'image/png' },
          })
        }
        if (url.endsWith('/tamarix.jpg')) {
          return new Response(remoteJpeg, {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
          })
        }
        return new Response('not found', { status: 404 })
      }) as typeof fetch

      const extMsg: SessionMessageInfo = {
        id: 'msg_ext_1',
        type: 'assistant',
        agent: 'build',
        model: { providerID: 'deepseek-official', id: 'deepseek-flash' },
        time: { created: 1_000, completed: 2_000 },
        content: [
          {
            type: 'text',
            text: '![远程胡杨](https://cdn.example.test/populus.png)\n![远程红柳](https://cdn.example.test/tamarix.jpg)',
          },
        ],
      }

      const extItems = collectSessionMedia([extMsg], { directory: cacheDir }, undefined, true)
      expect(extItems).toHaveLength(2)

      const mediaFiles = createMediaFiles(cacheDir)
      const sources: MediaSources = { files: mediaFiles, localServer: true }
      const raw1 = await resolveRawImageSource(extItems[0]!, sources)
      const resolved1 = await resolveImageSource(extItems[0]!, sources)
      const resolved2 = await resolveImageSource(extItems[1]!, sources)

      expect(raw1).toBeInstanceOf(Uint8Array)
      expect(resolved1).toBeInstanceOf(Uint8Array)
      expect(resolved2).toBeInstanceOf(Uint8Array)
      expect(Buffer.from(raw1 as Uint8Array).equals(Buffer.from(remotePng))).toBe(true)
      const expectedPrecomp1 = precompositePngForTerminal(remotePng, { variant: 'tile' })
      expect(Buffer.from(resolved1 as Uint8Array).equals(Buffer.from(expectedPrecomp1))).toBe(true)
      expect(Buffer.from(resolved2 as Uint8Array).equals(Buffer.from(remoteJpeg))).toBe(true)
      expect(fetchCalls).toEqual([
        'https://cdn.example.test/populus.png',
        'https://cdn.example.test/tamarix.jpg',
      ])

      // Verify LRU byte-quota pruning on media cache directory
      const quotaDir = path.join(cacheDir, 'quota-sub')
      await mkdir(quotaDir, { recursive: true })
      const olderFile = path.join(quotaDir, 'older.png')
      const newerFile = path.join(quotaDir, 'newer.png')
      await writeFile(olderFile, Buffer.alloc(1_500, 1))
      await writeFile(newerFile, Buffer.alloc(1_500, 2))
      const nowSec = Date.now() / 1000
      await utimes(olderFile, nowSec - 120, nowSec - 120)
      await utimes(newerFile, nowSec, nowSec)
      await pruneMediaFiles(quotaDir, {
        unusedMs: MEDIA_FILE_LIMITS.unusedMs,
        bytes: 2_000,
        temporaryMs: MEDIA_FILE_LIMITS.temporaryMs,
      })
      const remaining = await readdir(quotaDir)
      expect(remaining).toEqual(['newer.png'])

      // Verify client/solid/data.ts upgrades completed tool part in-place when late-hydrated file blocks arrive
      let emitEvent!: (event: OpenCodeEvent) => void
      let disposeRoot = () => {}
      try {
        const data = createRoot((dispose) => {
          disposeRoot = dispose
          return createData({
            api: () => ({}) as OpenCodeClient,
            directory: cacheDir,
            event: {
              on: () => () => {},
              listen: (handler) => {
                emitEvent = (details) => handler({ name: details.type, details })
                return () => {}
              },
            },
          })
        })

        const sid = 'ses_late_hydrate_01'
        const assistantMsgID = 'msg_asst_late_01'
        const toolCallID = 'call_present_late'
        const location = { directory: cacheDir }

        emitEvent({
          id: 'evt_01',
          created: 1_000,
          type: 'session.step.started',
          location,
          data: {
            sessionID: sid,
            assistantMessageID: assistantMsgID,
            agent: 'build',
            model: { providerID: 'deepseek-official', id: 'deepseek-flash' },
            started: 1_000,
          },
        } as unknown as OpenCodeEvent)

        emitEvent({
          id: 'evt_02',
          created: 1_010,
          type: 'session.tool.input.started',
          location,
          data: {
            sessionID: sid,
            assistantMessageID: assistantMsgID,
            id: toolCallID,
            name: 'present',
          },
        } as unknown as OpenCodeEvent)

        emitEvent({
          id: 'evt_03',
          created: 1_020,
          type: 'session.tool.called',
          location,
          data: {
            sessionID: sid,
            assistantMessageID: assistantMsgID,
            id: toolCallID,
            input: { files: [{ path: 'a.png' }, { path: 'b.png' }, { path: 'c.png' }] },
            executed: true,
          },
        } as unknown as OpenCodeEvent)

        // First completion arrives before async image hydration (0 file blocks)
        emitEvent({
          id: 'evt_04',
          created: 1_030,
          type: 'session.tool.success',
          location,
          data: {
            sessionID: sid,
            assistantMessageID: assistantMsgID,
            id: toolCallID,
            executed: true,
            metadata: { dshToolName: 'present' },
            content: [{ type: 'text', text: 'Presented 3 images' }],
          },
        } as unknown as OpenCodeEvent)

        const getStoredTool = () => {
          const msg = data.session.message.get(sid, assistantMsgID)
          if (!msg || msg.type !== 'assistant') return undefined
          return msg.content.find(
            (p): p is SessionMessageAssistantTool => p.type === 'tool' && p.id === toolCallID,
          )
        }

        const initialTool = getStoredTool()
        expect(initialTool?.state.status).toBe('completed')
        if (initialTool?.state.status === 'completed') {
          expect(initialTool.state.content.filter((c) => c.type === 'file')).toHaveLength(0)
        }

        // Late-hydrated completion arrives with 3 file blocks
        const h1 = computeSha256Hex(remotePng)
        const h2 = computeSha256Hex(remoteJpeg)
        const h3 = computeSha256Hex(buildDistinctPng(0x73))
        emitEvent({
          id: 'evt_05',
          created: 1_060,
          type: 'session.tool.success',
          location,
          data: {
            sessionID: sid,
            assistantMessageID: assistantMsgID,
            id: toolCallID,
            executed: true,
            metadata: { dshToolName: 'present', hydrated: true },
            content: [
              { type: 'text', text: 'Presented 3 images' },
              { type: 'file', mime: 'image/png', uri: `media:${h1}`, name: 'a.png' },
              { type: 'file', mime: 'image/jpeg', uri: `media:${h2}`, name: 'b.jpg' },
              { type: 'file', mime: 'image/png', uri: `media:${h3}`, name: 'c.png' },
            ],
          },
        } as unknown as OpenCodeEvent)

        const upgradedTool = getStoredTool()
        expect(upgradedTool?.state.status).toBe('completed')
        if (upgradedTool?.state.status === 'completed') {
          expect(upgradedTool.state.content.filter((c) => c.type === 'file')).toHaveLength(3)
          expect((upgradedTool.state.metadata as { hydrated?: boolean })?.hydrated).toBe(true)
        }
      } finally {
        disposeRoot()
      }
    } finally {
      globalWithOriginal.__dshOriginalFetch = savedOriginalFetch
      await rm(cacheDir, { recursive: true, force: true })
    }
  })
})

describe('v0.9.1 Suite 2 — 250,000+ Token (500 SessionEvents) + 2,050-File $HOME Enter Zero-Stall Benchmark (REQ-07)', () => {
  it('sustains p95 <= 16.0 ms main-thread Enter admission across 25 prompts with 0 selectModel calls, setImmediate yield, fast dot-dir skip, excludeImages=1 zero disk scan, and automatic temp cleanup', async () => {
    const homeScaleDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v091-home2050-'))
    const isolatedTmpDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v091-runtime-tmp-'))
    try {
      vi.stubEnv('TMPDIR', isolatedTmpDir)

      // 1. Populate 2,050 files across heavy hidden $HOME directories (.local, .cargo, .cache, .npm) + visible project dirs
      const heavyDotDirs = ['.local', '.cargo', '.cache', '.npm'] as const
      const writeJobs: Promise<void>[] = []
      for (const dotDir of heavyDotDirs) {
        const sub = path.join(homeScaleDir, dotDir, 'pkg-bucket')
        await mkdir(sub, { recursive: true })
        for (let i = 0; i < 480; i++) {
          writeJobs.push(writeFile(path.join(sub, `blob_${String(i)}.dat`), 'x'))
        }
      }
      // 4 * 480 = 1,920 hidden files + 130 visible workspace files = 2,050 total files
      const visibleSrcDir = path.join(homeScaleDir, 'src')
      await mkdir(visibleSrcDir, { recursive: true })
      for (let i = 0; i < 130; i++) {
        writeJobs.push(writeFile(path.join(visibleSrcDir, `app_module_${String(i)}.ts`), `export const m${String(i)} = ${String(i)}\n`))
      }
      await Promise.all(writeJobs)

      // 2. Build 500 historical SessionEvents (125 turns * 4 events) accumulating > 250,000 Tokens (287,500 tokens)
      const initialEvents: SessionEvent[] = []
      let cumulativeTokens = 0
      const baseHistoryText = '长会话历史基准段落：验证在二十五万以上词元规模的会话上下文与主目录工作区下按回车键零主线程阻塞。'.repeat(6)
      for (let turn = 1; turn <= 125; turn++) {
        const t0 = 1_750_000_000_000 + turn * 1_000
        const stepIn = 1_800
        const stepOut = 500
        cumulativeTokens += stepIn + stepOut
        initialEvents.push(
          {
            type: 'turn/start',
            seq: SessionSeq(initialEvents.length),
            time: t0,
            data: { turn },
          } as SessionEvent,
          {
            type: 'user/message',
            seq: SessionSeq(initialEvents.length + 1),
            time: t0 + 10,
            surfaceOp: 'append',
            data: createUserMessage({
              content: [{ type: 'text', text: `第 ${String(turn)} 轮历史提问：${baseHistoryText}` }],
              source: { kind: 'user' },
            }),
          } as SessionEvent,
          {
            type: 'assistant/message',
            seq: SessionSeq(initialEvents.length + 2),
            time: t0 + 250,
            surfaceOp: 'append',
            data: {
              turn,
              step: 1,
              usage: {
                inputTokens: stepIn,
                outputTokens: stepOut,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
              },
              message: createAssistantMessage({
                content: [{ type: 'text', text: `第 ${String(turn)} 轮历史回复：${baseHistoryText}` }],
                source: { provider: 'deepseek-official', model: 'deepseek-flash' },
              }),
              stream: [],
            },
          } as unknown as SessionEvent,
          {
            type: 'turn/end',
            seq: SessionSeq(initialEvents.length + 3),
            time: t0 + 260,
            data: { turn, reason: { kind: 'completed' } },
          } as SessionEvent,
        )
      }

      expect(initialEvents).toHaveLength(500)
      expect(cumulativeTokens).toBeGreaterThan(250_000)

      const fixture = createV091BridgeFixture({
        cwd: homeScaleDir,
        initialEvents,
        getProjectionsValues: () => ({
          contextPressure: { projectedTokens: cumulativeTokens },
          tokenUsage: {
            uncachedInputTokens: 62_500,
            cacheReadTokens: 162_500,
            cacheWriteTokens: 0,
            outputTokens: 62_500,
          },
        }),
      })

      const bridge = await createCordisTuiBridge({
        ctx: fixture.ctx,
        startup: { cwd: homeScaleDir, resumeSessionId: fixture.sid },
      })
      const selectModelSpy = vi.spyOn(bridge, 'selectModel')
      const submitInputSpy = vi.spyOn(bridge, 'submitInput')

      const adapter = createDshOpenCodeAdapter({
        bridge,
        ctx: fixture.ctx,
        startup: { cwd: homeScaleDir, resumeSessionId: fixture.sid },
      })

      try {
        const wireSessionId = adapter.idCodec.toSessionId(fixture.sid)
        // Warm up route table once before timed 25-iteration Enter benchmark
        await adapter.fetch(`http://dsh.local/api/session/${wireSessionId}`)
        selectModelSpy.mockClear()
        submitInputSpy.mockClear()
        fixture.followupSpy.mockClear()

        const enterAdmissionStallsMs: number[] = []
        const endToEndSendLatenciesMs: number[] = []

        for (let i = 0; i < 25; i++) {
          const countBefore = submitInputSpy.mock.calls.length
          const promptBody = JSON.stringify({
            id: `msg_bench_${String(i + 1).padStart(4, '0')}`,
            text: `第 ${String(i + 1)} 次回车延迟基准测试消息`,
            delivery: 'queue',
            model: {
              providerID: 'deepseek-official',
              id: 'deepseek-flash',
              // Omitted variant on Enter key submission!
            },
          })

          const tStart = performance.now()
          const res = await adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/prompt`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: promptBody,
          })
          const tAdmitted = performance.now()
          expect(res.status).toBe(200)

          // Verify submitInput was yielded onto setImmediate rather than blocking main-thread admission synchronously
          expect(submitInputSpy.mock.calls.length).toBe(countBefore)
          await flushMacrotask()
          const tDelivered = performance.now()
          expect(submitInputSpy.mock.calls.length).toBe(countBefore + 1)

          enterAdmissionStallsMs.push(tAdmitted - tStart)
          endToEndSendLatenciesMs.push(tDelivered - tStart)
        }

        const enterP95 = Number(percentile(enterAdmissionStallsMs, 95).toFixed(3))
        const sendP95 = Number(percentile(endToEndSendLatenciesMs, 95).toFixed(3))
        process.stdout.write(
          `[v091-metrics] enter_key_main_thread_stall_ms=${String(enterP95)} send_p95_latency_ms=${String(sendP95)}\n`,
        )

        expect(enterP95).toBeLessThanOrEqual(16.0)
        expect(sendP95).toBeLessThanOrEqual(60.0)
        expect(selectModelSpy).toHaveBeenCalledTimes(0)
        expect(fixture.modelSelectSpy).toHaveBeenCalledTimes(0)
        expect(fixture.saveSelectionSpy).toHaveBeenCalledTimes(0)
        expect(fixture.followupSpy).toHaveBeenCalledTimes(25)

        // 3. Verify walkWorkspaceEntries fast dot-directory skip on 2,050-file $HOME-like directory
        const walkStart = performance.now()
        const fileRes = await adapter.fetch('http://dsh.local/api/fs/find?query=app_module_12')
        const walkElapsedMs = performance.now() - walkStart
        expect(fileRes.status).toBe(200)
        const fileJson = (await fileRes.json()) as {
          data: ReadonlyArray<{ path: string; type: string }>
        }
        expect(walkElapsedMs).toBeLessThan(250)
        expect(fileJson.data.some((entry) => entry.path === 'src/app_module_12.ts')).toBe(true)
        expect(
          fileJson.data.some(
            (entry) =>
              entry.path.startsWith('.local/') ||
              entry.path.startsWith('.cargo/') ||
              entry.path.startsWith('.cache/') ||
              entry.path.startsWith('.npm/'),
          ),
        ).toBe(false)

        // 4. Verify GET /api/dsh/state?excludeImages=1 performs zero disk image scanning
        const diskImagePath = path.join(homeScaleDir, 'src', 'sidebar_skip_probe.png')
        await writeFile(diskImagePath, buildDistinctPng(0x88))
        fixture.emitSessionEvent({
          type: 'assistant/message',
          time: Date.now(),
          surfaceOp: 'append',
          data: {
            turn: 126,
            step: 1,
            message: createAssistantMessage({
              content: [{ type: 'text', text: '![侧栏探测图](src/sidebar_skip_probe.png)' }],
              source: { provider: 'deepseek-official', model: 'deepseek-flash' },
            }),
            stream: [],
          },
        })

        const registerSyncSpy = vi.spyOn(adapter.media, 'registerFilePathSync')
        registerSyncSpy.mockClear()

        const excludedState = await fetchDshState(adapter.fetch, { includeImages: false })
        expect(excludedState.renderedImages).toEqual([])
        expect(registerSyncSpy).toHaveBeenCalledTimes(0)

        const rawExcludedRes = await adapter.fetch('http://dsh.local/api/dsh/state?excludeImages=1')
        const rawExcludedJson = (await rawExcludedRes.json()) as { renderedImages: unknown[] }
        expect(rawExcludedJson.renderedImages).toEqual([])
        expect(registerSyncSpy).toHaveBeenCalledTimes(0)

        // Default fetchDshState(adapter.fetch) remains 100% backward-compatible (includeImages: true)
        const fullState = await fetchDshState(adapter.fetch)
        expect(fullState.renderedImages.some((img) => img.label === '侧栏探测图')).toBe(true)

        // 5. Verify staged dsh-inline-attachments temp files are destroyed automatically on adapter.dispose()
        const inlinePng = buildDistinctPng(0x99)
        const attachPromptRes = await adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/prompt`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: '附带内联图片测试自动清理',
            files: [
              {
                uri: `data:image/png;base64,${Buffer.from(inlinePng).toString('base64')}`,
                mime: 'image/png',
                name: 'ephemeral-inline.png',
              },
            ],
          }),
        })
        expect(attachPromptRes.status).toBe(200)
        await flushMacrotask()

        const inlineAttachDir = path.join(isolatedTmpDir, 'dsh-inline-attachments')
        const stagedBeforeDispose = await readdir(inlineAttachDir)
        expect(stagedBeforeDispose.some((f) => f.includes('ephemeral-inline.png'))).toBe(true)

        await adapter.dispose()
        const stagedAfterDispose = existsSync(inlineAttachDir) ? await readdir(inlineAttachDir) : []
        expect(stagedAfterDispose).toEqual([])

        // 6. Verify mounted.dispose() automatically destroys dsh-opencode-tui-state/inst-*
        const testRenderer = await createTestRenderer({
          width: 100,
          height: 30,
          kittyKeyboard: true,
        })
        await testRenderer.renderer.setupTerminal()
        testRenderer.renderer.start()
        const mounted = await mountUpstreamOpenCodeTui({
          renderer: testRenderer.renderer,
          bridge,
          ctx: fixture.ctx,
          startup: { cwd: homeScaleDir },
        })
        const stateParentDir = path.join(isolatedTmpDir, 'dsh-opencode-tui-state')
        const instBefore = existsSync(stateParentDir)
          ? (await readdir(stateParentDir)).filter((name) => name.startsWith('inst-'))
          : []
        expect(instBefore.length).toBeGreaterThanOrEqual(1)

        await mounted.dispose()
        const instAfter = existsSync(stateParentDir)
          ? (await readdir(stateParentDir)).filter((name) => name.startsWith('inst-'))
          : []
        expect(instAfter).toEqual([])
      } finally {
        await adapter.dispose()
        await bridge.dispose()
      }
    } finally {
      vi.unstubAllEnvs()
      await rm(homeScaleDir, { recursive: true, force: true })
      await rm(isolatedTmpDir, { recursive: true, force: true })
    }
  }, 30_000)
})

describe('v0.9.1 Suite 3 — Single-Step Real tok/s & Context Occupancy Regression (Fixing 5381.9 tok/s & 1,726,865 Token / 165%)', () => {
  it('reproduces 27-step Turn 1 + 6-step Turn 2 session: reports exact 80.0 tok/s and 68,400 Token (7%) instead of cumulative 5381.9 tok/s & 165%, and falls back to output:0, reasoning:0 without telemetry', async () => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v091-toks-'))
    try {
      // Session-cumulative projections.tokenUsage has reached 1,726,865 input/cache tokens and 19,554 output tokens,
      // while actual latest single-step context pressure is 68,400 tokens on a 1,048,576 window.
      let currentProjectedContext = 68_400
      const fixture = createV091BridgeFixture({
        cwd: workDir,
        getProjectionsValues: () => ({
          contextPressure: { projectedTokens: currentProjectedContext },
          tokenUsage: {
            uncachedInputTokens: 226_865,
            cacheReadTokens: 1_500_000,
            cacheWriteTokens: 0,
            outputTokens: 19_554,
          },
        }),
      })

      const bridge = await createCordisTuiBridge({
        ctx: fixture.ctx,
        startup: { cwd: workDir, resumeSessionId: fixture.sid },
      })
      const adapter = createDshOpenCodeAdapter({
        bridge,
        ctx: fixture.ctx,
        startup: { cwd: workDir, resumeSessionId: fixture.sid },
      })

      try {
        const wireSessionId = adapter.idCodec.toSessionId(fixture.sid)
        let clock = 1_765_000_000_000

        // Turn 1: 27 steps (long tool + analysis loop)
        fixture.emitSessionEvent({ type: 'turn/start', time: clock, data: { turn: 1 } })
        clock += 10
        fixture.emitSessionEvent({
          type: 'user/message',
          time: clock,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: '执行 27 步深度代码库扫描与架构核验' }],
            source: { kind: 'user' },
          }),
        })

        for (let step = 1; step <= 27; step++) {
          const stepStart = clock + 20
          const firstTok = stepStart + 120
          const stepEnd = firstTok + 500
          clock = stepEnd + 10

          fixture.emitSessionEvent({ type: 'step/start', time: stepStart, data: { turn: 1, step } })
          const acc = new AssistantStreamAccumulator()
          acc.push({
            time: firstTok,
            chunk: { type: 'text-delta', index: 0, text: `Turn 1 step ${String(step)} finding.` },
          })
          acc.push({
            time: stepEnd,
            chunk: {
              type: 'usage',
              usage: {
                inputTokens: 4_000 + step * 100,
                cacheReadTokens: 55_000,
                cacheWriteTokens: 0,
                outputTokens: 700,
              },
            },
          })

          fixture.emitSessionEvent({
            type: 'assistant/message',
            time: stepEnd,
            surfaceOp: 'append',
            data: {
              turn: 1,
              step,
              usage: {
                inputTokens: 4_000 + step * 100,
                cacheReadTokens: 55_000,
                cacheWriteTokens: 0,
                outputTokens: 700,
              },
              message: createAssistantMessage({
                content: [{ type: 'text', text: `Turn 1 step ${String(step)} finding.` }],
                source: { provider: 'deepseek-official', model: 'deepseek-flash' },
              }),
              stream: [...acc.snapshot()],
            },
          })
          fixture.emitSessionEvent({ type: 'step/end', time: stepEnd + 2, data: { turn: 1, step } })
        }
        fixture.emitSessionEvent({
          type: 'turn/end',
          time: (clock += 20),
          data: { turn: 1, reason: { kind: 'completed' } },
        })

        // Flush Turn 1 -> idle marker emitted in adapter ledger before Turn 2 begins
        await adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/message`)

        // Turn 2: 6 steps whose single-step output tokens sum to 320 over exact 4,000 ms (4.0 s) decode duration -> 80.0 tok/s!
        // Latest step (Turn 2 Step 6) single-step tokens: input=8,340 + cacheRead=60,000 + output=40 + reasoning=20 = 68,400 (7% of 1,048,576)
        const turn2Plan = [
          { step: 1, input: 7_500, cacheRead: 58_000, totalOut: 50, reasoning: 0, decodeMs: 650 },
          { step: 2, input: 7_700, cacheRead: 58_500, totalOut: 50, reasoning: 0, decodeMs: 650 },
          { step: 3, input: 7_900, cacheRead: 59_000, totalOut: 55, reasoning: 0, decodeMs: 700 },
          { step: 4, input: 8_050, cacheRead: 59_200, totalOut: 55, reasoning: 0, decodeMs: 700 },
          { step: 5, input: 8_200, cacheRead: 59_600, totalOut: 50, reasoning: 0, decodeMs: 650 },
          { step: 6, input: 8_340, cacheRead: 60_000, totalOut: 60, reasoning: 20, decodeMs: 650 },
        ] as const

        expect(turn2Plan.reduce((acc, s) => acc + s.totalOut, 0)).toBe(320)
        expect(turn2Plan.reduce((acc, s) => acc + s.decodeMs, 0)).toBe(4_000)

        clock += 100
        fixture.emitSessionEvent({ type: 'turn/start', time: clock, data: { turn: 2 } })
        await adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/message`)
        clock += 10
        fixture.emitSessionEvent({
          type: 'user/message',
          time: clock,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: '汇总第二轮 6 步验证结论并核对实时吞吐率' }],
            source: { kind: 'user' },
          }),
        })

        for (const spec of turn2Plan) {
          const stepStart = clock + 30
          const firstTok = stepStart + 180 // TTFT excluded from decode rate
          const streamedAt = firstTok + spec.decodeMs
          clock = streamedAt + 20

          fixture.emitSessionEvent({
            type: 'step/start',
            time: stepStart,
            data: { turn: 2, step: spec.step },
          })

          const reasoningText =
            spec.reasoning > 0
              ? '逐步核验单步词元统计与流式解码窗口时间边界，确保推理解码可见文本长度充足。'.repeat(2)
              : ''
          const replyText = `Turn 2 step ${String(spec.step)} verified output payload.`

          const acc = new AssistantStreamAccumulator()
          if (spec.reasoning > 0) {
            acc.push({
              time: firstTok,
              chunk: { type: 'reasoning-delta', index: 0, text: reasoningText },
            })
            acc.push({
              time: firstTok + 40,
              chunk: { type: 'text-delta', index: 1, text: replyText },
            })
          } else {
            acc.push({
              time: firstTok,
              chunk: { type: 'text-delta', index: 0, text: replyText },
            })
          }
          acc.push({
            time: streamedAt,
            chunk: {
              type: 'usage',
              usage: {
                inputTokens: spec.input,
                cacheReadTokens: spec.cacheRead,
                cacheWriteTokens: 0,
                outputTokens: spec.totalOut,
                ...(spec.reasoning > 0 ? { reasoningTokens: spec.reasoning } : {}),
              },
            },
          })

          const contentBlocks =
            spec.reasoning > 0
              ? [
                  { type: 'reasoning' as const, text: reasoningText },
                  { type: 'text' as const, text: replyText },
                ]
              : [{ type: 'text' as const, text: replyText }]

          fixture.emitSessionEvent({
            type: 'assistant/message',
            time: streamedAt,
            surfaceOp: 'append',
            data: {
              turn: 2,
              step: spec.step,
              usage: {
                inputTokens: spec.input,
                cacheReadTokens: spec.cacheRead,
                cacheWriteTokens: 0,
                outputTokens: spec.totalOut,
                ...(spec.reasoning > 0 ? { reasoningTokens: spec.reasoning } : {}),
              },
              message: createAssistantMessage({
                content: contentBlocks,
                source: { provider: 'deepseek-official', model: 'deepseek-flash' },
              }),
              stream: [...acc.snapshot()],
            },
          })
          fixture.emitSessionEvent({
            type: 'step/end',
            time: streamedAt + 2,
            data: { turn: 2, step: spec.step },
          })

          const stepTelemetry = readBridgeStepTelemetry(bridge, 2, spec.step)
          expect(stepTelemetry?.firstTokenAt).toBe(firstTok)
          expect(stepTelemetry?.streamedAt).toBe(streamedAt)
          expect((stepTelemetry?.usage?.output ?? 0) + (stepTelemetry?.usage?.reasoning ?? 0)).toBe(
            spec.totalOut,
          )
        }

        fixture.emitSessionEvent({
          type: 'turn/end',
          time: (clock += 20),
          data: { turn: 2, reason: { kind: 'completed' } },
        })

        // Fetch projected wire messages & models from adapter
        const [msgRes, modelRes] = await Promise.all([
          adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/message?limit=500&order=asc`),
          adapter.fetch('http://dsh.local/api/model'),
        ])
        expect(msgRes.status).toBe(200)
        expect(modelRes.status).toBe(200)
        const wireMessages = ((await msgRes.json()) as { data: SessionMessageInfo[] }).data
        const wireModels = ((await modelRes.json()) as { data: ModelInfo[] }).data

        const assistantMsgs = wireMessages.filter(
          (m): m is Extract<SessionMessageInfo, { type: 'assistant' }> => m.type === 'assistant',
        )
        expect(assistantMsgs).toHaveLength(33) // 27 steps in Turn 1 + 6 steps in Turn 2
        const lastTurn2Assistant = assistantMsgs.at(-1)!

        // Assert SessionTurn.tokensPerSecond is exact 80.0 tok/s (never 5381.9 tok/s!)
        const measuredTokPerSec = SessionTurn.tokensPerSecond(wireMessages, lastTurn2Assistant)
        expect(measuredTokPerSec).toBeDefined()
        expect(measuredTokPerSec!).toBeCloseTo(80.0, 6)
        expect(measuredTokPerSec!).not.toBeCloseTo(5381.9, 1)

        // Assert upstream sidebar contextUsage is exact 68,400 Token (7%, never 1,726,865 / 165%!)
        const measuredContext = contextUsage(wireMessages, wireModels)
        expect(measuredContext).toMatchObject({
          tokens: 68_400,
          percent: 7,
        })
        expect(typeof measuredContext?.cacheHitPercent).toBe('number')

        // Verify fallback buildTokensFromBridge when a step has NO per-step telemetry usage:
        // emits output: 0, reasoning: 0 and single-step context (never cumulative 1,726,865 or 19,554!)
        currentProjectedContext = 68_400
        clock += 100
        fixture.emitSessionEvent({ type: 'turn/start', time: clock, data: { turn: 3 } })
        fixture.emitSessionEvent({
          type: 'user/message',
          time: clock + 10,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: '测试无单步 usage 时的安全回退' }],
            source: { kind: 'user' },
          }),
        })
        fixture.emitSessionEvent({ type: 'step/start', time: clock + 20, data: { turn: 3, step: 1 } })
        fixture.emitSessionEvent({
          type: 'assistant/message',
          time: clock + 320,
          surfaceOp: 'append',
          data: {
            turn: 3,
            step: 1,
            // Deliberately omit usage & stream usage chunks
            message: createAssistantMessage({
              content: [{ type: 'text', text: 'Fallback step without provider usage chunk.' }],
              source: { provider: 'deepseek-official', model: 'deepseek-flash' },
            }),
            stream: [],
          },
        })
        fixture.emitSessionEvent({ type: 'step/end', time: clock + 330, data: { turn: 3, step: 1 } })
        fixture.emitSessionEvent({
          type: 'turn/end',
          time: clock + 340,
          data: { turn: 3, reason: { kind: 'completed' } },
        })

        expect(readBridgeStepTelemetry(bridge, 3, 1)?.usage).toBeUndefined()

        const fallbackRes = await adapter.fetch(
          `http://dsh.local/api/session/${wireSessionId}/message?limit=500&order=asc`,
        )
        const fallbackMsgs = ((await fallbackRes.json()) as { data: SessionMessageInfo[] }).data
        const turn3Assistant = fallbackMsgs
          .filter((m): m is Extract<SessionMessageInfo, { type: 'assistant' }> => m.type === 'assistant')
          .at(-1)!
        expect(turn3Assistant.tokens).toBeDefined()
        expect(turn3Assistant.tokens?.output).toBe(0)
        expect(turn3Assistant.tokens?.reasoning).toBe(0)
        const fallbackPromptTotal =
          (turn3Assistant.tokens?.input ?? 0) + (turn3Assistant.tokens?.cache.read ?? 0)
        expect(fallbackPromptTotal).toBe(68_400)
        expect(SessionTurn.tokensPerSecond(fallbackMsgs, turn3Assistant)).toBeUndefined()
      } finally {
        await adapter.dispose()
        await bridge.dispose()
      }
    } finally {
      await rm(workDir, { recursive: true, force: true })
    }
  })
})

describe('v0.9.1 Suite 4 — Adversarial Boundary & Fault-Injection Probes (fault / boundary)', () => {
  it('ignores Markdown image syntax inside ```md / ~~~ fences and unclosed streaming parens until closing ) arrives', async () => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v091-adv-md-'))
    try {
      const realPng = buildDistinctPng(0xb1)
      const realPath = path.join(workDir, 'real_outside.png')
      const fakePath = path.join(workDir, 'inside_fence.png')
      await Promise.all([writeFile(realPath, realPng), writeFile(fakePath, realPng)])

      // 1. Fenced code block isolation (```md and ~~~)
      const fencedMarkdown = [
        '示例代码块不应触发图片提取：',
        '```md',
        '![伪造代码块图片](inside_fence.png)',
        '```',
        '~~~markdown',
        '[伪造波浪线链接](inside_fence.png)',
        '~~~',
        '行内反引号 `![行内代码](inside_fence.png)` 同样不应提取。',
        '',
        '真实正文嵌图：',
        '![真实植物图](real_outside.png)',
      ].join('\n')

      const blocks = parseMarkdownMediaBlocks(fencedMarkdown)
      const imageBlocks = blocks.filter((b) => b.kind === 'images')
      expect(imageBlocks).toHaveLength(1)
      if (imageBlocks[0]?.kind === 'images') {
        expect(imageBlocks[0].uris).toEqual(['real_outside.png'])
      }

      const fencedMsg: SessionMessageInfo = {
        id: 'msg_adv_fence',
        type: 'assistant',
        agent: 'build',
        model: { providerID: 'deepseek-official', id: 'deepseek-flash' },
        time: { created: 1_000, completed: 2_000 },
        content: [{ type: 'text', text: fencedMarkdown }],
      }
      const extracted = collectSessionMedia([fencedMsg], { directory: workDir }, undefined, true)
      expect(extracted).toHaveLength(1)
      expect(extracted[0]?.name).toBe('真实植物图')

      // 2. Unclosed streaming parenthesis does not emit prematurely, then emits immediately once ) arrives (even while streaming)
      expect(parseLineMarkdownImages('![流式半截图片](real_outside.png')).toEqual([])
      expect(parseLineMarkdownImages('![流式半截远程图](https://cdn.example.test/plant.png')).toEqual([])
      const partialStreamingMsg: SessionMessageInfo = {
        id: 'msg_adv_stream',
        type: 'assistant',
        agent: 'build',
        model: { providerID: 'deepseek-official', id: 'deepseek-flash' },
        time: { created: 1_000 }, // time.completed intentionally undefined (still streaming)
        content: [
          {
            type: 'text',
            text: '1. 胡杨\n![流式半截远程图](https://cdn.example.test/plant.png\n2. 本地流式未闭合\n![流式半截图片](real_out',
          },
        ],
      }
      expect(collectSessionMedia([partialStreamingMsg], { directory: workDir }, undefined, true)).toEqual([])

      const closedStreamingMsg: SessionMessageInfo = {
        ...partialStreamingMsg,
        content: [{ type: 'text', text: '1. 胡杨\n![流式完整图片](real_outside.png)\n2. 红柳流式生成中...' }],
      }
      const liveItems = collectSessionMedia([closedStreamingMsg], { directory: workDir }, undefined, true)
      expect(liveItems).toHaveLength(1)
      expect(liveItems[0]?.name).toBe('流式完整图片')
    } finally {
      await rm(workDir, { recursive: true, force: true })
    }
  })

  it('blocks spoofed image/png HTML error responses via magic-byte sniffing, blocks localServer=false directory traversal, prevents 0ms Infinity/NaN tok/s, and preserves FIFO order under concurrent Enter bursts', async () => {
    const outerDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v091-adv-outer-'))
    const workDir = path.join(outerDir, 'workspace')
    await mkdir(workDir, { recursive: true })
    const globalWithOriginal = globalThis as typeof globalThis & { __dshOriginalFetch?: typeof fetch }
    const savedOriginalFetch = globalWithOriginal.__dshOriginalFetch

    try {
      // 1. Remote server returns HTTP 200 with spoofed Content-Type: image/png containing HTML error markup
      globalWithOriginal.__dshOriginalFetch = (async () =>
        new Response('<!DOCTYPE html><html><body>502 Bad Gateway</body></html>', {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })) as typeof fetch

      await expect(
        fetchExternalImageBytes('https://cdn.example.test/spoofed-error.png'),
      ).rejects.toThrow(/不是有效图片/)

      // 2. Directory traversal blocked when localServer=false
      const outsideSecret = path.join(outerDir, 'outside_secret.png')
      const insideAllowed = path.join(workDir, 'inside_ok.png')
      await Promise.all([
        writeFile(outsideSecret, buildDistinctPng(0xc1)),
        writeFile(insideAllowed, buildDistinctPng(0xc2)),
      ])

      const traversalMsg: SessionMessageInfo = {
        id: 'msg_adv_traversal',
        type: 'assistant',
        agent: 'build',
        model: { providerID: 'deepseek-official', id: 'deepseek-flash' },
        time: { created: 1_000, completed: 2_000 },
        content: [
          {
            type: 'text',
            text: [
              '![越界相对路径](../outside_secret.png)',
              `![越界文件协议](${pathToFileURL(outsideSecret).href})`,
              '![工作区内合法图片](inside_ok.png)',
            ].join('\n'),
          },
        ],
      }

      const remoteCollected = collectSessionMedia(
        [traversalMsg],
        { directory: workDir },
        { exists: () => true },
        false, // localServer = false
      )
      expect(remoteCollected).toHaveLength(1)
      expect(remoteCollected[0]?.name).toBe('工作区内合法图片')
      expect(remoteCollected[0]?.path).toBeUndefined()

      // 3. 0ms decode duration never produces Infinity or NaN tok/s
      const zeroMsMessages: SessionTurn.Message[] = [
        { id: 'u_zero', type: 'user', time: { created: 5_000 } },
        {
          id: 'a_zero',
          type: 'assistant',
          time: { created: 5_000, firstToken: 5_000, streamed: 5_000, completed: 5_000 },
          tokens: { output: 64, reasoning: 0 },
          content: [{ type: 'text', text: 'instantaneous cached burst' }],
        },
      ]
      const zeroDurationRate = SessionTurn.tokensPerSecond(zeroMsMessages, zeroMsMessages[1]!)
      expect(zeroDurationRate).toBeUndefined()
      expect(Number.isNaN(zeroDurationRate)).toBe(false)

      // 4. Burst concurrent Enter submissions preserve exact FIFO order without dropping messages
      const fixture = createV091BridgeFixture({ cwd: workDir })
      const bridge = await createCordisTuiBridge({
        ctx: fixture.ctx,
        startup: { cwd: workDir, resumeSessionId: fixture.sid },
      })
      const submittedOrder: string[] = []
      const origSubmit = bridge.submitInput.bind(bridge)
      vi.spyOn(bridge, 'submitInput').mockImplementation(async (text, mode) => {
        submittedOrder.push(text)
        return origSubmit(text, mode)
      })
      const adapter = createDshOpenCodeAdapter({
        bridge,
        ctx: fixture.ctx,
        startup: { cwd: workDir, resumeSessionId: fixture.sid },
      })

      try {
        const wireSessionId = adapter.idCodec.toSessionId(fixture.sid)
        const expectedTexts = Array.from({ length: 12 }, (_, idx) => `burst-prompt-${String(idx + 1).padStart(2, '0')}`)

        const responses = await Promise.all(
          expectedTexts.map((text, idx) =>
            adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/prompt`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                id: `msg_burst_${String(idx + 1).padStart(4, '0')}`,
                text,
                delivery: 'queue',
              }),
            }),
          ),
        )
        expect(responses.every((r) => r.status === 200)).toBe(true)

        await flushMacrotask()
        await flushMacrotask()

        expect(submittedOrder).toEqual(expectedTexts)

        const msgRes = await adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/message?order=asc`)
        const ledgerUserTexts = ((await msgRes.json()) as { data: SessionMessageInfo[] }).data
          .filter((m): m is Extract<SessionMessageInfo, { type: 'user' }> => m.type === 'user')
          .map((m) => m.text)
        expect(ledgerUserTexts).toEqual(expectedTexts)
      } finally {
        await adapter.dispose()
        await bridge.dispose()
      }
    } finally {
      globalWithOriginal.__dshOriginalFetch = savedOriginalFetch
      await rm(outerDir, { recursive: true, force: true })
    }
  })
})
