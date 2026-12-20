import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, MessageId } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { MarkdownRenderable, SyntaxStyle } from '@opentui/core'
import { createTestRenderer } from '@opentui/core/testing'
import { describe, expect, it, vi } from 'vitest'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import { createDeepSeekApiRoutes } from '../src/dsh-adapter/deepseek-api-routes.ts'
import { createDshOpenCodeAdapter } from '../src/dsh-adapter/index.ts'
import { createDshIdCodec } from '../src/dsh-adapter/id-codec.ts'
import { createDshMediaStore } from '../src/dsh-adapter/media-store.ts'
import { createSessionRoutes } from '../src/dsh-adapter/session-routes.ts'
import type { DshAdapterSharedContext } from '../src/dsh-adapter/shared-types.ts'
import type { CordisTuiBridge, DshTuiPluginConfig, TuiStartupOptions } from '../src/types.ts'
import { connectionSummary } from '../src/upstream/tui/component/dialog-integration.tsx'
import { reasoningTailPreview } from '../src/upstream/tui/routes/session/message-parts.tsx'
import { reduceSessionRows } from '../src/upstream/tui/routes/session/rows.ts'
import { multiImageRowHeight, precompositePngForTerminal } from '../src/upstream/tui/util/media.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i] ?? 0
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function makeRgbaPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = width * 4 + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride
    raw[rowStart] = 0
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + 1 + x * 4
      if (x < Math.floor(width / 3)) {
        // Fully transparent
        raw[p] = 255
        raw[p + 1] = 0
        raw[p + 2] = 0
        raw[p + 3] = 0
      } else if (x < Math.floor((width * 2) / 3)) {
        // Semi-transparent alpha=128
        raw[p] = 200
        raw[p + 1] = 100
        raw[p + 2] = 50
        raw[p + 3] = 128
      } else {
        // Pure black opaque foreground
        raw[p] = 0
        raw[p + 1] = 0
        raw[p + 2] = 0
        raw[p + 3] = 255
      }
    }
  }
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}

function makeGrayAlphaPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 4
  const stride = width * 2 + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride
    raw[rowStart] = 0
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + 1 + x * 2
      raw[p] = x < width / 2 ? 255 : 0
      raw[p + 1] = x < width / 2 ? 0 : 255
    }
  }
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}

function makeIndexedTrnsPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 3
  const plte = Buffer.from([
    0, 255, 0,
    0, 0, 0,
    120, 140, 220,
  ])
  const trns = Buffer.from([0, 255, 128])
  const stride = width + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride
    raw[rowStart] = 0
    for (let x = 0; x < width; x += 1) {
      raw[rowStart + 1 + x] = x % 3
    }
  }
  return Buffer.concat([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    pngChunk('PLTE', plte),
    pngChunk('tRNS', trns),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function decodePngHeaderAndPixels(bytes: Uint8Array): {
  width: number
  height: number
  colorType: number
  pixelAt: (x: number, y: number) => [number, number, number]
} {
  const buf = Buffer.from(bytes)
  expect(Array.from(buf.subarray(0, 8))).toEqual(Array.from(PNG_SIG))
  let pos = 8
  let width = 0
  let height = 0
  let colorType = 0
  const idat: Buffer[] = []
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    pos += 12 + len
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      colorType = data[9] ?? 0
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data))
    } else if (type === 'IEND') {
      break
    }
  }
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const bpp = colorType === 2 ? 3 : 4
  const stride = width * bpp + 1
  return {
    width,
    height,
    colorType,
    pixelAt: (x: number, y: number) => {
      const p = y * stride + 1 + x * bpp
      return [raw[p] ?? 0, raw[p + 1] ?? 0, raw[p + 2] ?? 0]
    },
  }
}

function makeFakeHostWithBridge(sessionId = 'dsh-v095-1') {
  const rootCtx = new Context()
  const sessionEvents: Array<Record<string, unknown>> = []
  let nextSeq = 1
  const sid = SessionId(sessionId)

  const session = {
    id: sid,
    cwd: '/workspace/v095',
    header: { id: sid, cwd: '/workspace/v095', createdAt: Date.now() },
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
    ctx: { on: () => () => undefined, get: () => undefined, emit: () => undefined },
    status: 'idle' as const,
    busy: false,
    model: {
      current: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      select: vi.fn(async () => undefined),
    },
    submit: vi.fn(async () => ({ messageId: MessageId(`m-${Date.now()}`) })),
    abort: vi.fn(() => undefined),
    selectModel: vi.fn(async () => undefined),
    state: { status: 'idle', model: { provider: 'deepseek-official', model: 'deepseek-chat' } },
    modelSelection: { provider: 'deepseek-official', model: 'deepseek-chat' },
  }

  const handle = { id: sid, agent: fakeAgent, dispose: vi.fn(async () => undefined) }
  ;(rootCtx as unknown as Record<string, unknown>).agents = {
    list: () => [fakeAgent],
    get: (id: string) => (String(id) === String(sid) ? fakeAgent : undefined),
    create: vi.fn(async () => handle),
    resume: vi.fn(async () => handle),
  }

  const emitSessionEvent = (ev: Record<string, unknown>) => {
    const withSeq = { seq: SessionSeq(nextSeq++), time: Date.now(), ...ev }
    sessionEvents.push(withSeq)
    ;(rootCtx as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit('session/event', session, withSeq)
    return withSeq
  }

  const emitAssistantStream = (frame: Record<string, unknown>) => {
    ;(rootCtx as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit('agent/assistant-stream', {
      agent: fakeAgent,
      frame,
    })
  }

  return { rootCtx, fakeAgent, session, emitSessionEvent, emitAssistantStream }
}

describe('v0.9.5 Real-Machine Fixes Full 7-Issue E2E Matrix', () => {
  it('1. 账号弹窗去重、无 API API 重复词与一级列表无超长圆点掩码', async () => {
    const host = makeFakeHostWithBridge('dsh-auth-dedup')
    ;(host.rootCtx as unknown as Record<string, unknown>).deepseekAccount = {
      status: vi.fn(async () => ({
        state: 'signed_in',
        email: 'dev@deepseek.local',
      })),
    }
    ;(host.rootCtx as unknown as Record<string, unknown>).llm = {
      listConfigurableProviders: vi.fn(() => [
        { id: 'deepseek-account', name: 'DeepSeek 账号', configured: true, method: 'oauth' },
        { id: 'deepseek-official', name: 'DeepSeek 官方 API', configured: true, method: 'api_key', maskedKey: '••••••••••••••abcd' },
      ]),
      listModels: vi.fn(() => []),
    }
    const bridge = await createCordisTuiBridge({
      ctx: host.rootCtx,
      startup: { resume: false } as unknown as TuiStartupOptions,
      config: { locale: 'zh-CN', maxTranscriptItems: 200 },
    })
    const adapter = createDshOpenCodeAdapter({
      ctx: host.rootCtx,
      bridge,
      startup: { resume: false } as unknown as TuiStartupOptions,
      config: { locale: 'zh-CN', maxTranscriptItems: 200 } as unknown as DshTuiPluginConfig,
    })

    try {
      const res = await adapter.fetch('http://dsh.local/api/integration')
      expect(res.status).toBe(200)
      const json = (await res.json()) as { data: Array<Record<string, unknown>> }
      const accounts = json.data.filter((item) => item.id === 'deepseek-account')
      expect(accounts.length).toBe(1)

      const authSrc = readFileSync(path.join(REPO_ROOT, 'src/dsh-adapter/auth-routes.ts'), 'utf8')
      expect(authSrc).not.toContain('API API')

      const summary = connectionSummary({
        id: 'deepseek-official',
        name: 'DeepSeek 官方',
        connected: true,
        connections: [
          {
            id: 'conn_1',
            type: 'api_key',
            label: '••••••••••••••••••••••••••••abcd',
            status: 'connected',
          },
        ],
      } as never)
      expect(summary).not.toContain('••••••••')
    } finally {
      await adapter.dispose()
      await bridge.dispose()
    }
  })

  it('2. 零延迟流式直通、reasoningTailPreview 尾行预览、Markdown 未闭合代码块即时渲染与规划模式汉化', async () => {
    const host = makeFakeHostWithBridge('dsh-stream-095')
    const bridge = await createCordisTuiBridge({
      ctx: host.rootCtx,
      startup: { resume: false } as unknown as TuiStartupOptions,
      config: { locale: 'zh-CN', showReasoning: true, maxTranscriptItems: 200 },
    })
    const events: Array<{ type: string; data: Record<string, unknown>; ts: number }> = []
    const shared: DshAdapterSharedContext = {
      ctx: host.rootCtx,
      bridge,
      cwd: '/workspace/v095',
      startup: { resume: false } as unknown as TuiStartupOptions,
      getConfig: () => ({ locale: 'zh-CN', showReasoning: true, maxTranscriptItems: 200 }) as unknown as DshTuiPluginConfig,
      updateConfig: async (mut) => {
        const d: Record<string, unknown> = {}
        mut(d)
        return d
      },
      location: () => ({
        directory: '/workspace/v095',
        project: { id: 'prj_095', directory: '/workspace/v095', canonical: '/workspace/v095' },
      }),
      sse: {
        emit(event: Record<string, unknown>) {
          events.push({
            type: String(event.type ?? ''),
            data: (event.data ?? {}) as Record<string, unknown>,
            ts: performance.now(),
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
      idCodec: createDshIdCodec(),
    }
    const sessionCtrl = createSessionRoutes(shared)
    const dispose = sessionCtrl.attachBridgeSync()

    try {
      await new Promise((resolve) => setTimeout(resolve, 100))
      const t0 = performance.now()
      host.emitSessionEvent({ type: 'turn/start', data: { turn: 1 } })
      host.emitSessionEvent({ type: 'step/start', data: { turn: 1, step: 1 } })
      host.emitAssistantStream({ type: 'start', attemptId: 'att-1', turn: 1, step: 1 })
      host.emitAssistantStream({ type: 'chunk', attemptId: 'att-1', chunk: { type: 'reasoning-delta', text: '正在分析流式性能\n定位到阻塞点' } })
      host.emitAssistantStream({ type: 'chunk', attemptId: 'att-1', chunk: { type: 'text-delta', text: '示例：\n```ts\nconst ok = true' } })
      await new Promise((resolve) => setTimeout(resolve, 25))

      const reasoningEvts = events.filter((e) => e.type === 'session.reasoning.delta' && String(e.data.delta ?? '').includes('定位到阻塞点'))
      const textEvts = events.filter((e) => e.type === 'session.text.delta' && String(e.data.delta ?? '').includes('const ok = true'))
      expect(reasoningEvts.length, `events=${JSON.stringify(events.map(e => ({ type: e.type, data: e.data })))}`).toBeGreaterThanOrEqual(1)
      expect(textEvts.length).toBeGreaterThanOrEqual(1)
      expect(textEvts[0]!.ts - t0).toBeLessThan(150)

      // reasoningTailPreview shows latest non-empty reasoning line
      const tail = reasoningTailPreview('第一行思考\n第二行思考\n正在定位延迟瓶颈', 48)
      expect(tail).toBeDefined()
      expect(tail).toContain('正在定位延迟瓶颈')

      // OpenTUI MarkdownRenderable with streaming: false renders unclosed code fence immediately
      const setup = await createTestRenderer({ width: 60, height: 10 })
      try {
        const md = new MarkdownRenderable(setup.renderer, {
          id: 'v095-md-stream',
          width: 60,
          height: 10,
          content: '前置文本\n```ts\nconst streamedLine = 42',
          syntaxStyle: SyntaxStyle.fromStyles({}, setup.renderer.nativeScene),
          streaming: false,
        })
        setup.renderer.root.add(md)
        await setup.renderOnce()
        const frame = setup.captureCharFrame()
        expect(frame).toContain('const streamedLine = 42')
      } finally {
        setup.renderer.destroy()
      }

      // Plan mode switch notice localized in both text and description
      const srSrc = readFileSync(path.join(REPO_ROOT, 'src/dsh-adapter/session-routes.ts'), 'utf8')
      expect(srSrc).toContain("已将当前会话切换至规划模式。")
      expect(srSrc).toContain('description: localizedNoticeText,')
      const syntheticEmitBlock = srSrc.slice(srSrc.indexOf("'session.synthetic',"), srSrc.indexOf("'session.synthetic',") + 220)
      expect(syntheticEmitBlock).toContain('description: localizedNoticeText')
      expect(syntheticEmitBlock).not.toContain('description: item.text')
    } finally {
      dispose()
      await bridge.dispose()
    }
  })

  it('3. 透明底 PNG Alpha 预合成（RGBA/Gray+Alpha/Indexed+tRNS）、LRU 缓存与 viewer 棋盘格路由', async () => {
    const rgba = makeRgbaPng(400, 300)
    const ga = makeGrayAlphaPng(64, 64)
    const indexed = makeIndexedTrnsPng(64, 64)

    const tile1 = precompositePngForTerminal(rgba, { variant: 'tile', cacheKeyHash: 'v095_rgba_1' })
    const tile2 = precompositePngForTerminal(rgba, { variant: 'tile', cacheKeyHash: 'v095_rgba_1' })
    // Cache hit returns identical Uint8Array instance
    expect(tile2).toBe(tile1)

    const decodedTile = decodePngHeaderAndPixels(tile1)
    expect(decodedTile.colorType).toBe(2)
    expect(decodedTile.width).toBeLessThanOrEqual(320)
    expect(decodedTile.height).toBeLessThanOrEqual(200)

    const viewer = precompositePngForTerminal(rgba, { variant: 'viewer', bgMode: 'checker', cacheKeyHash: 'v095_rgba_v' })
    const decodedViewer = decodePngHeaderAndPixels(viewer)
    expect(decodedViewer.colorType).toBe(2)
    const pTrans = decodedViewer.pixelAt(0, 0)
    const pBlack = decodedViewer.pixelAt(decodedViewer.width - 1, decodedViewer.height - 1)
    // Checkerboard dark tile (#14171f or #1e222d) is visually distinct from pure black (#000000)
    expect(pTrans[0] + pTrans[1] + pTrans[2]).toBeGreaterThan(0)
    expect(pBlack).toEqual([0, 0, 0])

    expect(decodePngHeaderAndPixels(precompositePngForTerminal(ga, { variant: 'tile' })).colorType).toBe(2)
    expect(decodePngHeaderAndPixels(precompositePngForTerminal(indexed, { variant: 'tile' })).colorType).toBe(2)

    const mediaStore = createDshMediaStore()
    const id = mediaStore.registerBuffer(rgba, 'image/png', 'alpha-test.png')
    const mediaUrl = new URL(`http://dsh.local/api/dsh/media/${id}?variant=viewer&bg=checker`)
    const viewerResp = await mediaStore.handleMediaRoute(mediaUrl, new Request(mediaUrl.toString()))
    expect(viewerResp).toBeDefined()
    expect(viewerResp!.status).toBe(200)
    const viewerBytes = new Uint8Array(await viewerResp!.arrayBuffer())
    expect(decodePngHeaderAndPixels(viewerBytes).colorType).toBe(2)

    const mediaStoreSrc = readFileSync(path.join(REPO_ROOT, 'src/dsh-adapter/media-store.ts'), 'utf8')
    expect(mediaStoreSrc).toContain('(?:experimental|dsh)\\/media\\/')
  })

  it('4. 多图卡顿治理（multiImageRowHeight/SCROLL_DEBOUNCE_MS）与紧凑折叠画廊条', () => {
    expect(multiImageRowHeight(36)).toBe(6)
    const mediaCtxSrc = readFileSync(path.join(REPO_ROOT, 'src/upstream/tui/context/media.tsx'), 'utf8')
    expect(mediaCtxSrc).toContain('SCROLL_DEBOUNCE_MS = 120')
    const stripSrc = readFileSync(path.join(REPO_ROOT, 'src/upstream/tui/component/media/strip.tsx'), 'utf8')
    expect(stripSrc).toContain('图片画廊')
  })

  it('5. KISS Token 用量规则：默认关闭、单步零显示、多步/缓存骤降按需显示与 ▲ 告警符', () => {
    const userMsg = {
      id: 'msg_u1',
      type: 'user',
      text: '你好',
      time: { created: 1000 },
    }
    const oneStepAssistant = {
      id: 'msg_a1',
      type: 'assistant',
      agent: 'build',
      model: { providerID: 'deepseek-official', id: 'deepseek-chat' },
      finish: 'stop',
      tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
      content: [{ type: 'text', text: '回答完毕' }],
      time: { created: 1100, completed: 1200 },
    }
    const multiStepMessages = [
      userMsg,
      { ...oneStepAssistant, id: 'msg_a1', finish: 'tool-calls', time: { created: 1100, completed: 1200 } },
      { ...oneStepAssistant, id: 'msg_a2', finish: 'tool-calls', time: { created: 1300, completed: 1400 } },
      { ...oneStepAssistant, id: 'msg_a3', finish: 'stop', time: { created: 1500, completed: 1600 } },
    ]
    const inputs = new Set(['msg_u1'])

    // Default turnTokens = false -> 0 turn-usage
    const rowsOff = reduceSessionRows([userMsg, oneStepAssistant] as never, inputs, false)
    expect(rowsOff.filter((r) => r.type === 'turn-usage')).toHaveLength(0)

    // turnTokens = true with 1 step and no cache drop -> strictly 0 turn-usage
    const rowsOneStep = reduceSessionRows([userMsg, oneStepAssistant] as never, inputs, true)
    expect(rowsOneStep.filter((r) => r.type === 'turn-usage')).toHaveLength(0)

    // turnTokens = true with 3 steps -> emits turn-usage
    const rowsMultiStep = reduceSessionRows(multiStepMessages as never, inputs, true)
    expect(rowsMultiStep.filter((r) => r.type === 'turn-usage').length).toBeGreaterThanOrEqual(1)

    const sessionIdxSrc = readFileSync(path.join(REPO_ROOT, 'src/upstream/tui/routes/session/index.tsx'), 'utf8')
    expect(sessionIdxSrc).toContain('工具调用')
    expect(sessionIdxSrc).toContain('完成回复')
    expect(sessionIdxSrc).toContain('▲')
  })

  it('6. Mode-C 余额 60s TTL 缓存、?refresh=1 穿透、低额告警、stale 兜底与 HTTP 402 中文提示', async () => {
    let calls = 0
    let mode: 'low' | 'fail' = 'low'
    const origFetch = globalThis.fetch
    const origDshFetch = (globalThis as Record<string, unknown>).__dshOriginalFetch
    const mockFetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/user/balance')) {
        calls += 1
        if (mode === 'fail') {
          return new Response(JSON.stringify({ error: { message: 'Insufficient Balance' } }), {
            status: 402,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(
          JSON.stringify({
            is_available: true,
            balance_infos: [{ currency: 'CNY', total_balance: '3.50', granted_balance: '0.00', topped_up_balance: '3.50' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    })
    globalThis.fetch = mockFetch
    ;(globalThis as Record<string, unknown>).__dshOriginalFetch = mockFetch

    const origEnvKey = process.env.DEEPSEEK_API_KEY
    process.env.DEEPSEEK_API_KEY = ['sk', 'v095', 'balance', 'test', '000000000000'].join('-')
    const host = makeFakeHostWithBridge('dsh-balance-095')
    ;(host.rootCtx as unknown as { provide: (name: string, val: unknown) => void }).provide('settings', {
      get: (ns: string) => (ns === 'llm-deepseek' ? { baseURL: 'https://api.deepseek.com', apiKeyEnv: 'DEEPSEEK_API_KEY' } : undefined),
      describe: () => [],
    })
    ;(host.rootCtx as unknown as { provide: (name: string, val: unknown) => void }).provide('deepseekAuth', {
      apiKey: ['sk', 'v095', 'balance', 'test', '000000000000'].join('-'),
    })
    ;(host.rootCtx as unknown as { provide: (name: string, val: unknown) => void }).provide('credentials', {
      listRecords: () => [{ key: { name: 'DEEPSEEK_API_KEY' }, ref: 'DEEPSEEK_API_KEY', configured: true }],
      resolve: async () => ['sk', 'v095', 'balance', 'test', '000000000000'].join('-'),
      get: async () => ['sk', 'v095', 'balance', 'test', '000000000000'].join('-'),
    })
    const bridge = await createCordisTuiBridge({
      ctx: host.rootCtx,
      startup: { resume: false } as unknown as TuiStartupOptions,
      config: { locale: 'zh-CN', maxTranscriptItems: 200 },
    })
    const dsRoutes = createDeepSeekApiRoutes({
      ctx: host.rootCtx,
      bridge,
      cwd: '/workspace/v095',
      startup: { resume: false } as unknown as TuiStartupOptions,
      getConfig: () => ({ locale: 'zh-CN', maxTranscriptItems: 200 }) as unknown as DshTuiPluginConfig,
      updateConfig: async (mut) => {
        const d: Record<string, unknown> = {}
        mut(d)
        return d
      },
      location: () => ({
        directory: '/workspace/v095',
        project: { id: 'prj_095', directory: '/workspace/v095', canonical: '/workspace/v095' },
      }),
      sse: {
        emit: () => undefined,
        openStream: () => new Response(null, { status: 200 }),
        closeAll: () => undefined,
      },
      media: {
        registerBuffer: () => 'hash-0',
        registerFilePath: async () => undefined,
        get: () => undefined,
      },
      idCodec: createDshIdCodec(),
      originalFetch: mockFetch,
    })
    const callBalance = async (urlStr: string) => {
      const url = new URL(urlStr)
      const res = await dsRoutes.handler(url, new Request(urlStr))
      if (!res) throw new Error(`Route not handled: ${urlStr}`)
      return res
    }

    try {
      const r1 = await callBalance('http://dsh.local/api/dsh/deepseek/balance')
      const b1 = (await r1.json()) as { ok: boolean; lowBalanceAlert?: boolean }
      expect(r1.status, `body=${JSON.stringify(b1)}`).toBe(200)
      expect(b1.ok).toBe(true)
      expect(b1.lowBalanceAlert).toBe(true)
      expect(calls).toBe(1)

      // Cached hit: still 1 call
      const r2 = await callBalance('http://dsh.local/api/dsh/deepseek/balance')
      expect(r2.status).toBe(200)
      expect(calls).toBe(1)

      // ?refresh=1 forces bypass and triggers stale fallback on 402 failure
      mode = 'fail'
      const r3 = await callBalance('http://dsh.local/api/dsh/deepseek/balance?refresh=1')
      const b3 = (await r3.json()) as { stale?: boolean }
      expect(calls).toBe(2)
      expect(b3.stale).toBe(true)

      const hostSvcSrc = readFileSync(path.join(REPO_ROOT, 'src/bridge/host-services.ts'), 'utf8')
      expect(hostSvcSrc).toContain('showBalanceInSidebar')
    } finally {
      if (origEnvKey === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = origEnvKey
      globalThis.fetch = origFetch
      ;(globalThis as Record<string, unknown>).__dshOriginalFetch = origDshFetch
      await bridge.dispose()
    }
  })

  it('7. 统一弹窗 FSM、无裸单字母 j/c 热键、无重复原始 JSON 标题、无硬编码 replace Hub', () => {
    const featSrc = readFileSync(path.join(REPO_ROOT, 'src/dsh-adapter/plugins/dsh-features.tsx'), 'utf8')
    expect(featSrc).not.toContain('dialog.replace(() => <DshDeepSeekHubDialog')
    expect(featSrc).not.toMatch(/key:\s*['"]j['"]/)
    expect(featSrc).not.toMatch(/key:\s*['"]c['"]/)
    expect(featSrc).toContain('ctrl+o')
    expect(featSrc).toContain('ctrl+y')
    expect(featSrc).toContain('AbortController')
    expect(featSrc).toContain('run(input?: string)')
  })
})
