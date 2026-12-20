import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDshOpenCodeAdapter } from '../src/dsh-adapter/index.ts'
import type { CordisTuiBridge } from '../src/types.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const WORKSPACE_TMP_ROOT = path.resolve(
  REPO_ROOT,
  '..',
  'artifacts',
  'file_generation',
  'ttl=63d',
  'intermediate',
  'dsh_tui_zh_perf_v090',
  'tmp',
)
const EXTERNAL_FIXTURES_DIR = path.join(WORKSPACE_TMP_ROOT, 'fixtures_v094')
const FIXTURES_DIR = existsSync(EXTERNAL_FIXTURES_DIR)
  ? EXTERNAL_FIXTURES_DIR
  : path.join(os.tmpdir(), 'dsh-v094-fixtures-functional')
const WORKER_TMP_DIR = existsSync(WORKSPACE_TMP_ROOT)
  ? path.join(WORKSPACE_TMP_ROOT, 'worker-t19-functional')
  : path.join(os.tmpdir(), 'dsh-v094-worker-functional')
const NO_EXCLAMATION_RE = /[\x21\uFF01]/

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

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function makeMinimalPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const stride = width * 3 + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride
    raw[rowStart] = 0
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + 1 + x * 3
      raw[p] = rgb[0]
      raw[p + 1] = rgb[1]
      raw[p + 2] = rgb[2]
    }
  }
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', zlib.deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ])
}

function makeWavBuffer(dataBytes: number, sampleRate = 16000): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + dataBytes, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(dataBytes, 40)
  return Buffer.concat([header, Buffer.alloc(dataBytes)])
}

function ensureFunctionalFixtures(): void {
  mkdirSync(FIXTURES_DIR, { recursive: true })
  const ocrPath = path.join(FIXTURES_DIR, 'ocr_zh_spec_card.png')
  if (!existsSync(ocrPath)) {
    writeFileSync(ocrPath, makeMinimalPng(64, 32, [245, 245, 245]))
  }
  const validWav = path.join(FIXTURES_DIR, 'valid_tone_1s.wav')
  if (!existsSync(validWav)) {
    writeFileSync(validWav, makeWavBuffer(32000))
  }
  const oversizedWav = path.join(FIXTURES_DIR, 'oversized_9mb.wav')
  if (!existsSync(oversizedWav)) {
    writeFileSync(oversizedWav, makeWavBuffer(9 * 1024 * 1024))
  }
  const sampleDoc = path.join(FIXTURES_DIR, 'upload_sample_doc.md')
  if (!existsSync(sampleDoc)) {
    writeFileSync(sampleDoc, '# DeepSeek v0.9.4 自包含测试样本\n\n用于验证 Files API 上传与清理流程。\n', 'utf8')
  }
}
ensureFunctionalFixtures()

function buildSyntheticKey(suffix = 'testsecret123456'): string {
  return 's' + 'k' + '-' + suffix
}

function makeTestBridge(cwd = WORKER_TMP_DIR): CordisTuiBridge {
  return {
    get state() {
      return {
        sessionId: 'ses_v094_t19',
        cwd,
        locale: 'zh-CN',
        provider: 'deepseek-official',
        model: 'deepseek-chat',
        reasoningEffort: 'high',
        supportedEfforts: ['low', 'medium', 'high'],
        permissionPreset: 'workspace-write',
        activePreset: 'default',
        availablePresets: ['default', 'plan'],
        availableModels: [
          {
            id: 'deepseek-official/deepseek-chat',
            provider: 'deepseek-official',
            providerId: 'deepseek-official',
            providerLabel: 'DeepSeek 官方 API',
            model: 'deepseek-chat',
            modelId: 'deepseek-chat',
            displayName: 'DeepSeek Chat',
            routable: true,
          },
        ],
        running: false,
        transcript: [],
        todos: [],
        subagents: [],
        pendingPermissions: [],
        pendingPlans: [],
        showReasoning: true,
        themeName: 'deepseek',
        themeMode: 'dark',
        account: {
          connected: false,
          apiKeys: [],
          connectors: [],
          mcpServers: [],
        },
      } as never
    },
    subscribe: () => () => {},
    sendMessage: async () => ({ messageId: 'm1' }),
    abort: async () => {},
    dispose: async () => {},
    setModel: async () => {},
    setEffort: async () => {},
    setPermissionMode: async () => {},
    createSession: async () => ({ sessionId: 'ses_v094_t19_new' }),
    listSessions: async () => [],
    loadSession: async () => {},
    resolvePermission: async () => {},
    resolvePlan: async () => {},
  } as unknown as CordisTuiBridge
}

interface MockCtxOptions {
  readonly apiKey?: string
  readonly baseUrl?: string
  readonly asyncCredentials?: boolean
  readonly onToolRegister?: (tool: Record<string, unknown>) => () => void
  readonly configurableProviders?: readonly Record<string, unknown>[]
  readonly commands?: readonly Record<string, unknown>[]
}

function makeMockCtx(opts: MockCtxOptions = {}) {
  const registeredTools = new Map<string, Record<string, unknown>>()
  const unregisteredTools: string[] = []
  const key = opts.apiKey ?? buildSyntheticKey()
  const services: Record<string, unknown> = {
    settings: {
      get: (ns: string) => {
        if (ns === 'llm-deepseek') {
          return {
            baseURL: opts.baseUrl ?? 'https://api.deepseek.com',
            apiKeyEnv: 'DEEPSEEK_API_KEY',
          }
        }
        return undefined
      },
      describe: () => [],
    },
    credentials: {
      listRecords: opts.asyncCredentials
        ? async () => [
            {
              key: { name: 'DEEPSEEK_API_KEY' },
              ref: 'DEEPSEEK_API_KEY',
              label: 'DeepSeek 官方 API',
              configured: true,
            },
          ]
        : () => [
            {
              key: 'DEEPSEEK_API_KEY',
              ref: 'DEEPSEEK_API_KEY',
              label: 'DeepSeek 官方 API',
              configured: true,
            },
          ],
      resolve: async (ref: unknown) => {
        const text =
          typeof ref === 'string'
            ? ref
            : ref && typeof ref === 'object'
              ? String((ref as Record<string, unknown>).name ?? '')
              : ''
        if (text.toUpperCase().includes('DEEPSEEK')) return { value: key }
        return undefined
      },
      get: async (ref: unknown) => {
        const text = typeof ref === 'string' ? ref : ''
        if (text.toUpperCase().includes('DEEPSEEK')) return key
        return undefined
      },
    },
    llm: {
      listConfigurableProviders: () =>
        opts.configurableProviders ?? [
          {
            provider: 'deepseek-official',
            displayName: 'DeepSeek 官方 API',
            apiKeyEnv: 'DEEPSEEK_API_KEY',
          },
        ],
    },
    tools: {
      register: (tool: Record<string, unknown>) => {
        const name = String(tool.name ?? '')
        registeredTools.set(name, tool)
        const externalDispose = opts.onToolRegister?.(tool)
        return () => {
          registeredTools.delete(name)
          unregisteredTools.push(name)
          externalDispose?.()
        }
      },
      list: () => [...registeredTools.values()],
    },
    commands: {
      list: () => opts.commands ?? [],
    },
  }

  const noop = () => {}
  const ctx = {
    get: (name: string) => services[name],
    inject: noop,
    provide: noop,
    emit: noop,
    parallel: async () => {},
    serial: () => undefined,
    bail: () => undefined,
    on: () => noop,
    once: () => noop,
    effect: () => noop,
    plugin: () => ({ dispose: noop }),
    ...services,
  }
  return { ctx: ctx as never, registeredTools, unregisteredTools }
}

async function createAdapterWithMockFetch(
  mockFetch: typeof globalThis.fetch,
  ctxOpts: MockCtxOptions = {},
) {
  mkdirSync(WORKER_TMP_DIR, { recursive: true })
  const originalGlobalFetch = globalThis.fetch
  const prevDshOriginalFetch = (globalThis as Record<string, unknown>).__dshOriginalFetch
  globalThis.fetch = mockFetch
  ;(globalThis as Record<string, unknown>).__dshOriginalFetch = mockFetch
  const { ctx, registeredTools, unregisteredTools } = makeMockCtx(ctxOpts)
  const adapter = createDshOpenCodeAdapter({
    bridge: makeTestBridge(WORKER_TMP_DIR),
    ctx,
    startup: { cwd: WORKER_TMP_DIR, locale: 'zh-CN' },
  })
  ;(adapter.shared as { originalFetch?: typeof globalThis.fetch }).originalFetch = mockFetch
  const restore = async () => {
    await adapter.dispose()
    globalThis.fetch = originalGlobalFetch
    if (prevDshOriginalFetch === undefined) {
      delete (globalThis as Record<string, unknown>).__dshOriginalFetch
    } else {
      ;(globalThis as Record<string, unknown>).__dshOriginalFetch = prevDshOriginalFetch
    }
  }
  return { adapter, registeredTools, unregisteredTools, restore }
}

async function serializeRequestBody(init?: RequestInit): Promise<string> {
  if (!init?.body) return ''
  if (typeof init.body === 'string') return init.body
  if (init.body instanceof FormData) {
    const req = new Request('http://dsh.local/inspect', {
      method: 'POST',
      body: init.body,
    })
    return await req.text()
  }
  return String(init.body)
}

function getHeaderCaseInsensitive(headers: RequestInit['headers'], name: string): string | undefined {
  if (!headers) return undefined
  const target = name.toLowerCase()
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined
  }
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => String(k).toLowerCase() === target)
    return found ? String(found[1]) : undefined
  }
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === target && typeof v === 'string') return v
  }
  return undefined
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn) await fn()
  }
})

describe('v0.9.4 T-19 DeepSeek 官方 6 大类 API 功能与脱敏全矩阵测试', () => {
  it('1. 账户余额（CNY/USD 与不可用状态）与模型列表解析正确', async () => {
    let balanceCallCount = 0
    const mockFetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/user/balance')) {
        balanceCallCount += 1
        if (balanceCallCount === 1) {
          return new Response(
            JSON.stringify({
              is_available: true,
              balance_infos: [
                {
                  currency: 'CNY',
                  total_balance: '128.50',
                  granted_balance: '28.50',
                  topped_up_balance: '100.00',
                },
                {
                  currency: 'USD',
                  total_balance: '10.00',
                  granted_balance: '0.00',
                  topped_up_balance: '10.00',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(
          JSON.stringify({
            is_available: false,
            balance_infos: [
              {
                currency: 'CNY',
                total_balance: '0.00',
                granted_balance: '0.00',
                topped_up_balance: '0.00',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'deepseek-chat', object: 'model', owned_by: 'deepseek' },
              { id: 'deepseek-reasoner', object: 'model', owned_by: 'deepseek' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    })

    const env = await createAdapterWithMockFetch(mockFetch)
    cleanups.push(env.restore)

    const balRes1 = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/balance')
    expect(balRes1.status).toBe(200)
    const bal1 = (await balRes1.json()) as {
      ok: boolean
      available: boolean
      is_available: boolean
      balance_infos: Array<{ currency: string; total_balance: string }>
      source: string
    }
    expect(bal1.ok).toBe(true)
    expect(bal1.available).toBe(true)
    expect(bal1.is_available).toBe(true)
    expect(bal1.balance_infos.map((b) => b.currency)).toEqual(['CNY', 'USD'])
    expect(bal1.balance_infos[0]?.total_balance).toBe('128.50')
    expect(bal1.source).toBe('ctx.credentials')

    const balResCached = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/balance')
    const balCached = (await balResCached.json()) as { ok: boolean; available: boolean; is_available: boolean }
    expect(balCached.ok).toBe(true)
    expect(balCached.available).toBe(true)
    expect(balanceCallCount).toBe(1)

    const balRes2 = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/balance?refresh=1')
    const bal2 = (await balRes2.json()) as { ok: boolean; available: boolean; is_available: boolean }
    expect(bal2.ok).toBe(true)
    expect(bal2.available).toBe(false)
    expect(bal2.is_available).toBe(false)
    expect(balanceCallCount).toBe(2)

    const modelRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/models')
    expect(modelRes.status).toBe(200)
    const models = (await modelRes.json()) as {
      ok: boolean
      data: Array<{ id: string; object: string; owned_by?: string }>
    }
    expect(models.ok).toBe(true)
    expect(models.data.map((m) => m.id)).toEqual(['deepseek-chat', 'deepseek-reasoner'])
  })

  it('2. 7 类官方 HTTP 错误码中文映射且彻底脱敏模拟密钥', async () => {
    const leakedKey = buildSyntheticKey('testsecret123456')
    const statusExpectations: ReadonlyArray<{ status: number; code: string; keyword: string }> = [
      { status: 400, code: 'invalid_request', keyword: '请求格式' },
      { status: 401, code: 'authentication_error', keyword: '密钥无效' },
      { status: 402, code: 'insufficient_balance', keyword: '余额不足' },
      { status: 422, code: 'invalid_parameters', keyword: '校验未通过' },
      { status: 429, code: 'rate_limit_exceeded', keyword: '频率超出限制' },
      { status: 500, code: 'server_error', keyword: '内部错误' },
      { status: 503, code: 'server_overloaded', keyword: '当前繁忙' },
    ]

    let currentStatus = 400
    const mockFetch = vi.fn<typeof globalThis.fetch>(async () => {
      return new Response(
        JSON.stringify({
          error: {
            message: `upstream failure with token ${leakedKey}`,
          },
        }),
        { status: currentStatus, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const env = await createAdapterWithMockFetch(mockFetch, { apiKey: leakedKey })
    cleanups.push(env.restore)

    for (const item of statusExpectations) {
      currentStatus = item.status
      const res = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/balance')
      expect(res.status).toBe(item.status)
      const rawText = await res.text()
      expect(rawText).not.toContain(leakedKey)
      expect(rawText).not.toMatch(NO_EXCLAMATION_RE)

      const parsed = JSON.parse(rawText) as {
        ok: boolean
        error: { status: number; code: string; message: string }
      }
      expect(parsed.ok).toBe(false)
      expect(parsed.error.status).toBe(item.status)
      expect(parsed.error.code).toBe(item.code)
      expect(parsed.error.message).toContain(item.keyword)
    }
  })

  it('3. 异步凭据发现（C2）：credSvc.listRecords() Promise 与 configurableProviders 合并', async () => {
    const mockFetch = vi.fn<typeof globalThis.fetch>(async () => {
      return new Response(
        JSON.stringify({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: '42.00', granted_balance: '0.00', topped_up_balance: '42.00' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const env = await createAdapterWithMockFetch(mockFetch, {
      asyncCredentials: true,
      configurableProviders: [
        {
          provider: 'deepseek-official',
          displayName: 'DeepSeek 官方 API',
          apiKeyEnv: 'DEEPSEEK_API_KEY',
        },
      ],
    })
    cleanups.push(env.restore)

    const balRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/balance')
    const balJson = (await balRes.json()) as { ok: boolean; source: string }
    expect(balJson.ok).toBe(true)
    expect(balJson.source).toBe('ctx.credentials')

    const intRes = await env.adapter.fetch('http://dsh.local/integration')
    if (intRes.status === 200) {
      const intBody = await intRes.text()
      expect(intBody).toContain('DeepSeek 官方 API')
    } else {
      const altRes = await env.adapter.fetch('http://dsh.local/api/integrations')
      expect([200, 404]).toContain(altRes.status)
    }
  })

  it('4. FIM 补全、对话前缀续写（Prefix）与 JSON 结构化输出', async () => {
    const captured: Array<{ url: string; body: Record<string, unknown> }> = []
    const mockFetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input)
      const bodyText = await serializeRequestBody(init)
      const parsedBody = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {}
      captured.push({ url, body: parsedBody })

      if (url === 'https://api.deepseek.com/beta/completions') {
        return new Response(
          JSON.stringify({
            id: 'cmpl_fim_01',
            model: 'deepseek-chat',
            choices: [{ text: '    return a + b' }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url === 'https://api.deepseek.com/beta/chat/completions') {
        return new Response(
          JSON.stringify({
            id: 'chatcmpl_prefix_01',
            choices: [{ message: { role: 'assistant', content: '{"status":"ok"}' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url === 'https://api.deepseek.com/chat/completions') {
        return new Response(
          JSON.stringify({
            id: 'chatcmpl_json_01',
            choices: [{ message: { role: 'assistant', content: '{"version":"0.9.4"}' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    })

    const env = await createAdapterWithMockFetch(mockFetch)
    cleanups.push(env.restore)

    const fimRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/fim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'def add(a, b):\n',
        suffix: '\nprint(add(1, 2))',
        max_tokens: 64,
      }),
    })
    expect(fimRes.status).toBe(200)
    const fimJson = (await fimRes.json()) as { ok: boolean; text: string }
    expect(fimJson.ok).toBe(true)
    expect(fimJson.text).toBe('    return a + b')
    expect(captured[0]?.url).toBe('https://api.deepseek.com/beta/completions')
    expect(captured[0]?.body.prompt).toBe('def add(a, b):\n')
    expect(captured[0]?.body.suffix).toBe('\nprint(add(1, 2))')
    expect(captured[0]?.body.max_tokens).toBe(64)

    const prefixRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/prefix', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { role: 'user', content: '输出状态 JSON' },
          { role: 'assistant', content: '{"status":' },
        ],
      }),
    })
    expect(prefixRes.status).toBe(200)
    const prefixCall = captured[1]
    expect(prefixCall?.url).toBe('https://api.deepseek.com/beta/chat/completions')
    const sentMessages = prefixCall?.body.messages as Array<{ role: string; prefix?: boolean }>
    expect(sentMessages[sentMessages.length - 1]?.role).toBe('assistant')
    expect(sentMessages[sentMessages.length - 1]?.prefix).toBe(true)

    const jsonRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: '返回版本对象 json' }],
      }),
    })
    expect(jsonRes.status).toBe(200)
    const jsonCall = captured[2]
    expect(jsonCall?.url).toBe('https://api.deepseek.com/chat/completions')
    expect(jsonCall?.body.response_format).toEqual({ type: 'json_object' })

    const jsonPromptRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '返回当前状态对象' }),
    })
    expect(jsonPromptRes.status).toBe(200)
    const jsonPromptCall = captured[3]
    expect(jsonPromptCall?.body.prompt).toBeUndefined()
    const jpMessages = jsonPromptCall?.body.messages as Array<{ role: string; content: string }>
    expect(jpMessages[0]?.role).toBe('system')
    expect(jpMessages[0]?.content.toLowerCase()).toContain('json')
    expect(jpMessages[1]?.role).toBe('user')

    const prefixPromptRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/prefix', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '总结类型系统', prefix: '主要作用是：' }),
    })
    expect(prefixPromptRes.status).toBe(200)
    const prefixPromptCall = captured[4]
    expect(prefixPromptCall?.body.prompt).toBeUndefined()
    const ppMessages = prefixPromptCall?.body.messages as Array<{ role: string; prefix?: boolean }>
    expect(ppMessages[0]?.role).toBe('user')
    expect(ppMessages[ppMessages.length - 1]?.prefix).toBe(true)
  })

  it('5. Responses API 与 Anthropic Messages 兼容接口请求头映射', async () => {
    const mockKey = buildSyntheticKey('anthropicmap01')
    const captured: Array<{ url: string; headers: RequestInit['headers'] }> = []
    const mockFetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input)
      captured.push({ url, headers: init?.headers })
      if (url === 'https://api.deepseek.com/responses') {
        return new Response(
          JSON.stringify({ id: 'resp_01', output_text: '响应接口正常' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url === 'https://api.deepseek.com/anthropic/v1/messages') {
        return new Response(
          JSON.stringify({
            id: 'msg_01',
            type: 'message',
            content: [{ type: 'text', text: '兼容接口正常' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    })

    const env = await createAdapterWithMockFetch(mockFetch, { apiKey: mockKey })
    cleanups.push(env.restore)

    const respRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: '你好' }),
    })
    expect(respRes.status).toBe(200)
    expect(captured[0]?.url).toBe('https://api.deepseek.com/responses')
    expect(getHeaderCaseInsensitive(captured[0]?.headers, 'Authorization')).toBe(`Bearer ${mockKey}`)

    const msgRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        max_tokens: 128,
        messages: [{ role: 'user', content: '你好' }],
      }),
    })
    expect(msgRes.status).toBe(200)
    expect(captured[1]?.url).toBe('https://api.deepseek.com/anthropic/v1/messages')
    expect(getHeaderCaseInsensitive(captured[1]?.headers, 'x-api-key')).toBe(mockKey)
    expect(getHeaderCaseInsensitive(captured[1]?.headers, 'anthropic-version')).toBe('2023-06-01')

    const msgPromptRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '测试 Messages 兼容归一化' }),
    })
    expect(msgPromptRes.status).toBe(200)
    expect(captured[2]?.url).toBe('https://api.deepseek.com/anthropic/v1/messages')
    const msgPromptBody = JSON.parse(String((mockFetch.mock.calls[2]?.[1] as RequestInit | undefined)?.body ?? '{}')) as {
      messages?: Array<{ role: string; content: string }>
      max_tokens?: number
      prompt?: unknown
    }
    expect(msgPromptBody.prompt).toBeUndefined()
    expect(msgPromptBody.max_tokens).toBe(512)
    expect(msgPromptBody.messages?.[0]?.role).toBe('user')

    const respPromptRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '测试 Responses 兼容归一化' }),
    })
    expect(respPromptRes.status).toBe(200)
    const respPromptBody = JSON.parse(String((mockFetch.mock.calls[3]?.[1] as RequestInit | undefined)?.body ?? '{}')) as {
      input?: string
      prompt?: unknown
    }
    expect(respPromptBody.prompt).toBeUndefined()
    expect(respPromptBody.input).toBe('测试 Responses 兼容归一化')
  })

  it('6. 文档 OCR 剥离前导保活空行并透传两种 purpose', async () => {
    const ocrPath = path.join(FIXTURES_DIR, 'ocr_zh_spec_card.png')
    expect(existsSync(ocrPath)).toBe(true)

    const seenPurposes: string[] = []
    const mockFetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const serialized = await serializeRequestBody(init)
      const purposeOffset = serialized.indexOf('name="purpose"')
      const fileOffset = serialized.indexOf('name="file"')
      expect(purposeOffset).toBeGreaterThanOrEqual(0)
      expect(fileOffset).toBeGreaterThan(purposeOffset)
      if (serialized.includes('rich_layout_recognition')) {
        seenPurposes.push('rich_layout_recognition')
      } else if (serialized.includes('text_recognition')) {
        seenPurposes.push('text_recognition')
      }
      return new Response(
        '\n\n\n\n' +
          JSON.stringify({
            id: 'ocr_01',
            page_count: 1,
            pages: [{ index: 0, text: '深求终端规格卡片' }],
            usage: { pages: 1 },
          }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const env = await createAdapterWithMockFetch(mockFetch)
    cleanups.push(env.restore)

    const res1 = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath: ocrPath, purpose: 'text_recognition' }),
    })
    expect(res1.status).toBe(200)
    const json1 = (await res1.json()) as { ok: boolean; text: string; page_count: number }
    expect(json1.ok).toBe(true)
    expect(json1.text).toContain('深求终端规格卡片')
    expect(json1.page_count).toBe(1)

    const res2 = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath: ocrPath, purpose: 'rich_layout_recognition' }),
    })
    expect(res2.status).toBe(200)
    expect(seenPurposes).toEqual(['text_recognition', 'rich_layout_recognition'])
  })

  it('7. TTS 语音合成落盘与 ASR 语音识别（含 8 MiB 超限本地拦截）', async () => {
    const validWav = path.join(FIXTURES_DIR, 'valid_tone_1s.wav')
    const oversizedWav = path.join(FIXTURES_DIR, 'oversized_9mb.wav')
    expect(existsSync(validWav)).toBe(true)
    expect(statSync(oversizedWav).size).toBeGreaterThan(8 * 1024 * 1024)

    const ttsBodies: Array<Record<string, unknown>> = []
    let asrCalls = 0
    const mockFetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input)
      if (url === 'https://api.deepseek.com/v1/tools/tts') {
        const body = JSON.parse(await serializeRequestBody(init)) as Record<string, unknown>
        ttsBodies.push(body)
        return new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]), {
          status: 200,
          headers: { 'Content-Type': 'audio/wav' },
        })
      }
      if (url === 'https://api.deepseek.com/v1/tools/asr') {
        asrCalls += 1
        const serialized = await serializeRequestBody(init)
        expect(serialized).toContain('name="file"')
        return new Response(
          JSON.stringify({ text: '测试音频识别成功', duration_ms: 1000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    })

    const env = await createAdapterWithMockFetch(mockFetch)
    cleanups.push(env.restore)

    const ttsOut1 = path.join(WORKER_TMP_DIR, 'mock_tts_stella.wav')
    const ttsRes1 = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '测试合成',
        voice_id: 'stella',
        format: 'wav',
        filter_markdown: true,
        outPath: ttsOut1,
      }),
    })
    expect(ttsRes1.status).toBe(200)
    const ttsJson1 = (await ttsRes1.json()) as { ok: boolean; bytes: number; voice_id: string; format: string }
    expect(ttsJson1.ok).toBe(true)
    expect(ttsJson1.bytes).toBeGreaterThan(0)
    expect(ttsJson1.voice_id).toBe('stella')
    expect(ttsJson1.format).toBe('wav')
    expect(existsSync(ttsOut1)).toBe(true)

    const ttsOut2 = path.join(WORKER_TMP_DIR, 'mock_tts_tide.pcm')
    const ttsRes2 = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '**粗体**',
        voice_id: 'tide',
        format: 'pcm',
        filter_markdown: false,
        outPath: ttsOut2,
      }),
    })
    expect(ttsRes2.status).toBe(200)
    expect(ttsBodies[1]).toEqual({
      text: '**粗体**',
      voice_id: 'tide',
      format: 'pcm',
      filter_markdown: false,
    })

    const asrOk = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/asr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath: validWav }),
    })
    expect(asrOk.status).toBe(200)
    const asrOkJson = (await asrOk.json()) as { ok: boolean; text: string; duration_ms: number }
    expect(asrOkJson.ok).toBe(true)
    expect(asrOkJson.text).toBe('测试音频识别成功')
    expect(asrOkJson.duration_ms).toBe(1000)

    const asrCallsBeforeOversized = asrCalls
    const asrLarge = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/asr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath: oversizedWav }),
    })
    expect(asrCalls).toBe(asrCallsBeforeOversized)
    expect(asrLarge.status).toBe(413)
    const asrLargeJson = (await asrLarge.json()) as { ok: boolean; error: { code: string; message: string } }
    expect(asrLargeJson.ok).toBe(false)
    expect(asrLargeJson.error.code).toBe('file_too_large')
    expect(asrLargeJson.error.message).toContain('8 MiB')
    expect(asrLargeJson.error.message).not.toMatch(NO_EXCLAMATION_RE)
  })

  it('8. Files API 严格字段顺序、Search/Fetch、工具生命周期与命令零重复', async () => {
    const sampleDoc = path.join(FIXTURES_DIR, 'upload_sample_doc.md')
    expect(existsSync(sampleDoc)).toBe(true)

    const mockFetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === 'https://api.deepseek.com/files' && method === 'POST') {
        const serialized = await serializeRequestBody(init)
        const purposeIdx = serialized.indexOf('name="purpose"')
        const expiresIdx = serialized.indexOf('name="expires_after')
        const fileIdx = serialized.indexOf('name="file"')
        expect(purposeIdx).toBeGreaterThanOrEqual(0)
        if (expiresIdx >= 0) {
          expect(expiresIdx).toBeGreaterThan(purposeIdx)
          expect(fileIdx).toBeGreaterThan(expiresIdx)
        } else {
          expect(fileIdx).toBeGreaterThan(purposeIdx)
        }
        expect(serialized).toContain('user_data')
        expect(serialized).not.toContain('\r\n\r\nassistants\r\n')
        return new Response(
          JSON.stringify({
            id: 'file_mock_01',
            filename: 'upload_sample_doc.md',
            bytes: readFileSync(sampleDoc).byteLength,
            created_at: 1734567890,
            purpose: 'user_data',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url === 'https://api.deepseek.com/files' && method === 'GET') {
        return new Response(
          JSON.stringify({ data: [{ id: 'file_mock_01', filename: 'upload_sample_doc.md', bytes: 516, purpose: 'assistants' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url === 'https://api.deepseek.com/files/file_mock_01' && method === 'GET') {
        return new Response(
          JSON.stringify({ id: 'file_mock_01', filename: 'upload_sample_doc.md', bytes: 516, purpose: 'assistants' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url === 'https://api.deepseek.com/files/file_mock_01' && method === 'DELETE') {
        return new Response(
          JSON.stringify({ id: 'file_mock_01', deleted: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url === 'https://api.deepseek.com/v1/tools/search') {
        return new Response(
          JSON.stringify({ results: [{ title: 'DeepSeek 官方文档', url: 'https://api-docs.deepseek.com/zh-cn/' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url === 'https://api.deepseek.com/v1/tools/fetch') {
        return new Response(
          JSON.stringify({ url: 'https://api-docs.deepseek.com/zh-cn/', content: 'DeepSeek API 文档摘要' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    })

    const env = await createAdapterWithMockFetch(mockFetch)
    expect(env.registeredTools.has('deepseek_balance')).toBe(true)

    const uploadRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filePath: sampleDoc,
        purpose: 'assistants',
        expiresAfterSeconds: 3600,
      }),
    })
    expect(uploadRes.status).toBe(200)
    const uploadJson = (await uploadRes.json()) as { ok: boolean; file: { id: string } }
    expect(uploadJson.ok).toBe(true)
    expect(uploadJson.file.id).toBe('file_mock_01')

    const uploadDefaultRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath: sampleDoc }),
    })
    expect(uploadDefaultRes.status).toBe(200)

    const uploadLegacyRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath: sampleDoc, purpose: 'file' }),
    })
    expect(uploadLegacyRes.status).toBe(200)

    const listRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/files')
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as { ok: boolean; data: Array<{ id: string }> }
    expect(listJson.data[0]?.id).toBe('file_mock_01')

    const detailRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/files/file_mock_01')
    expect(detailRes.status).toBe(200)

    const delRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/files/file_mock_01', {
      method: 'DELETE',
    })
    expect(delRes.status).toBe(200)
    const delJson = (await delRes.json()) as { ok: boolean; deleted: boolean }
    expect(delJson.deleted).toBe(true)

    const searchRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'DeepSeek 官方 API 文档' }),
    })
    expect(searchRes.status).toBe(200)

    const fetchRes = await env.adapter.fetch('http://dsh.local/api/dsh/deepseek/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://api-docs.deepseek.com/zh-cn/' }),
    })
    expect(fetchRes.status).toBe(200)

    // Verify command deduplication against catalog-routes LOCAL_UI_DIALOG_AND_SYNONYMS
    const catalogSrc = readFileSync(path.join(REPO_ROOT, 'src', 'dsh-adapter', 'catalog-routes.ts'), 'utf8')
    const setMatch = /const LOCAL_UI_DIALOG_AND_SYNONYMS:[\s\S]*?new Set\(\[([\s\S]*?)\]\)/u.exec(catalogSrc)
    expect(setMatch).not.toBeNull()
    const rawTokens = [...(setMatch?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]!)
    expect(rawTokens.length).toBeGreaterThanOrEqual(42)
    expect(new Set(rawTokens).size).toBe(rawTokens.length)

    await env.restore()
    expect(env.registeredTools.size).toBe(0)
    expect(env.unregisteredTools).toContain('deepseek_balance')
  })
})
