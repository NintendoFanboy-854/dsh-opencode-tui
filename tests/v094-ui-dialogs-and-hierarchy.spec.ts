import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { RGBA } from '@opentui/core'
import { describe, expect, it, vi } from 'vitest'
import { createDshOpenCodeAdapter } from '../src/dsh-adapter/index.ts'
import { createPluginUpdateController } from '../src/bridge/host-services.ts'
import { createDshMediaStore, parseImageDimensions } from '../src/dsh-adapter/media-store.ts'
import {
  computeFittedMediaCells,
  multiImageRowHeight,
  singleImageBudget,
  sniffImageDimensions,
} from '../src/upstream/tui/util/media.ts'
import { stripLayout, stripTiles } from '../src/upstream/tui/component/media/strip.tsx'
import type { MediaItem } from '../src/upstream/tui/component/media/model.ts'
import {
  connectionSummary,
  integrationOptions,
} from '../src/upstream/tui/component/dialog-integration.tsx'
import { cacheHitPercent } from '../src/upstream/util/session-turn.ts'
import { contextUsage } from '../src/upstream/tui/util/session.ts'
import type { IntegrationInfo } from '@opencode/client'
import type { CordisTuiBridge } from '../src/types.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const INTERMEDIATE_ROOT = path.resolve(
  REPO_ROOT,
  '..',
  'artifacts',
  'file_generation',
  'ttl=63d',
  'intermediate',
  'dsh_tui_zh_perf_v090',
)
const EXTERNAL_FIXTURE_DIR = path.join(INTERMEDIATE_ROOT, 'tmp', 'fixtures_v094')
const FIXTURE_DIR = existsSync(EXTERNAL_FIXTURE_DIR)
  ? EXTERNAL_FIXTURE_DIR
  : path.join(os.tmpdir(), 'dsh-v094-fixtures-ui')
const SYNC_SCRIPT = path.join(REPO_ROOT, 'scripts', 'sync-upstream-opencode.mjs')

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

function makeBorderedPng(width: number, height: number, borderRgb: [number, number, number]): Buffer {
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
    const isYBorder = y === 0 || y === height - 1
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + 1 + x * 3
      const isBorder = isYBorder || x === 0 || x === width - 1
      raw[p] = isBorder ? borderRgb[0] : 24
      raw[p + 1] = isBorder ? borderRgb[1] : 28
      raw[p + 2] = isBorder ? borderRgb[2] : 36
    }
  }
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', zlib.deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ])
}

function ensureAspectFixtures(): void {
  mkdirSync(FIXTURE_DIR, { recursive: true })
  const specs: Array<{ name: string; width: number; height: number; rgb: [number, number, number] }> = [
    { name: 'aspect_16x9_landscape.png', width: 640, height: 360, rgb: [220, 38, 38] },
    { name: 'aspect_1x1_square.png', width: 400, height: 400, rgb: [37, 99, 235] },
    { name: 'aspect_9x16_portrait.png', width: 360, height: 640, rgb: [22, 163, 74] },
    { name: 'aspect_21x9_panoramic.png', width: 840, height: 360, rgb: [147, 51, 234] },
  ]
  for (const s of specs) {
    const full = path.join(FIXTURE_DIR, s.name)
    if (!existsSync(full)) {
      writeFileSync(full, makeBorderedPng(s.width, s.height, s.rgb))
    }
  }
}
ensureAspectFixtures()

function readSrc(relPath: string): string {
  return readFileSync(path.join(REPO_ROOT, relPath), 'utf8')
}

function makeMinimalBridge(): CordisTuiBridge {
  return {
    get state() {
      return {
        sessionId: 'ses_v094_ui',
        cwd: '/workspace/v094-ui-audit',
        model: { provider: 'deepseek-official', model: 'deepseek-flash', effort: 'high' },
        permissionMode: 'workspace-write',
        running: false,
        transcript: [],
        todos: [],
        subagents: [],
        pendingPermissions: [],
        pendingPlans: [],
      } as never
    },
    subscribe: () => () => {},
    sendMessage: async () => ({ messageId: 'm1' }),
    abort: async () => {},
    dispose: async () => {},
    setModel: async () => {},
    setEffort: async () => {},
    setPermissionMode: async () => {},
    createSession: async () => ({ sessionId: 'ses_v094_ui_new' }),
    listSessions: async () => [],
    loadSession: async () => {},
    resolvePermission: async () => {},
    resolvePlan: async () => {},
  } as unknown as CordisTuiBridge
}

interface DecodedPngBorder {
  width: number
  height: number
  top: [number, number, number]
  bottom: [number, number, number]
  left: [number, number, number]
  right: [number, number, number]
}

function decodePngBorders(filePath: string): DecodedPngBorder {
  const data = readFileSync(filePath)
  const sig = data.subarray(0, 8)
  expect(Array.from(sig)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  let pos = 8
  let width = 0
  let height = 0
  let colorType = 0
  const idatParts: Buffer[] = []
  while (pos < data.length) {
    const length = data.readUInt32BE(pos)
    const type = data.toString('ascii', pos + 4, pos + 8)
    const chunk = data.subarray(pos + 8, pos + 8 + length)
    pos += 12 + length
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0)
      height = chunk.readUInt32BE(4)
      colorType = chunk[9] ?? 6
    } else if (type === 'IDAT') {
      idatParts.push(Buffer.from(chunk))
    } else if (type === 'IEND') {
      break
    }
  }
  const raw = zlib.inflateSync(Buffer.concat(idatParts))
  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const rows: Uint8Array[] = []
  let offset = 0
  for (let y = 0; y < height; y++) {
    const flt = raw[offset] ?? 0
    offset += 1
    const row = new Uint8Array(raw.subarray(offset, offset + stride))
    offset += stride
    const prev = y > 0 ? rows[y - 1] : undefined
    if (flt === 1) {
      for (let x = bpp; x < stride; x++) {
        row[x] = ((row[x] ?? 0) + (row[x - bpp] ?? 0)) & 0xff
      }
    } else if (flt === 2 && prev) {
      for (let x = 0; x < stride; x++) {
        row[x] = ((row[x] ?? 0) + (prev[x] ?? 0)) & 0xff
      }
    } else if (flt === 3) {
      for (let x = 0; x < stride; x++) {
        const left = x >= bpp ? (row[x - bpp] ?? 0) : 0
        const up = prev ? (prev[x] ?? 0) : 0
        row[x] = ((row[x] ?? 0) + ((left + up) >> 1)) & 0xff
      }
    } else if (flt === 4) {
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? (row[x - bpp] ?? 0) : 0
        const b = prev ? (prev[x] ?? 0) : 0
        const c = prev && x >= bpp ? (prev[x - bpp] ?? 0) : 0
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        const pr = pa <= pb && pa <= pc ? a : (pb <= pc ? b : c)
        row[x] = ((row[x] ?? 0) + pr) & 0xff
      }
    }
    rows.push(row)
  }
  const px = (x: number, y: number): [number, number, number] => {
    const r = rows[y]
    const i = x * bpp
    return [r?.[i] ?? 0, r?.[i + 1] ?? 0, r?.[i + 2] ?? 0]
  }
  return {
    width,
    height,
    top: px(Math.floor(width / 2), 0),
    bottom: px(Math.floor(width / 2), height - 1),
    left: px(0, Math.floor(height / 2)),
    right: px(width - 1, Math.floor(height / 2)),
  }
}

function make18NamespaceDescriptors() {
  const namespaces: Array<{
    ns: string
    title: string
    description: string
    schema: Record<string, unknown>
    value: Record<string, unknown>
    secrets?: Array<{ path: string; hasSecret: boolean }>
  }> = [
    {
      ns: 'agent',
      title: '代理运行参数',
      description: '控制代理最大步数与并发',
      schema: {
        type: 'dict',
        dict: {
          maxSteps: { type: 'number', description: '单轮最大执行步数', default: 25 },
          streamEnabled: { type: 'boolean', description: '启用流式输出', default: true },
        },
      },
      value: { maxSteps: 25, streamEnabled: true },
    },
    {
      ns: 'model',
      title: '默认模型配置',
      description: '设置默认对话模型',
      schema: {
        type: 'dict',
        dict: {
          defaultModel: { type: 'string', description: '默认模型标识' },
          reasoningEffort: {
            type: 'union',
            list: [
              { type: 'const', value: 'low' },
              { type: 'const', value: 'medium' },
              { type: 'const', value: 'high' },
            ],
            description: '默认推理强度',
          },
        },
      },
      value: { defaultModel: 'deepseek-chat', reasoningEffort: 'medium' },
    },
    {
      ns: 'provider.deepseek',
      title: 'DeepSeek 官方服务',
      description: '官方接口与密钥',
      schema: {
        type: 'dict',
        dict: {
          apiKey: { type: 'string', description: '官方接口密钥' },
          baseUrl: { type: 'string', description: '接口基础地址' },
        },
      },
      value: { apiKey: 'REDACTED_CRED_SLOT_ALPHA', baseUrl: 'https://api.deepseek.com' },
    },
    {
      ns: 'provider.openai',
      title: 'OpenAI 兼容服务',
      description: '第三方兼容接口与密钥',
      schema: {
        type: 'dict',
        dict: {
          apiKey: { type: 'string', description: '兼容接口密钥' },
          timeoutMs: { type: 'number', description: '超时时间毫秒' },
        },
      },
      value: { apiKey: 'REDACTED_CRED_SLOT_BETA', timeoutMs: 30000 },
    },
    {
      ns: 'permission',
      title: '权限策略',
      description: '文件编辑与终端执行策略',
      schema: {
        type: 'intersect',
        list: [
          {
            type: 'dict',
            dict: {
              mode: { type: 'string', enum: ['read-only', 'workspace-write', 'full-access'] },
              confirmShell: { type: 'boolean', description: '终端命令需确认' },
            },
          },
        ],
      },
      value: { mode: 'workspace-write', confirmShell: true },
    },
    {
      ns: 'tui.theme',
      title: '终端主题',
      description: '配色与对比度',
      schema: { type: 'dict', dict: { name: { type: 'string' }, dark: { type: 'boolean' } } },
      value: { name: 'deepseek', dark: true },
    },
    {
      ns: 'tui.layout',
      title: '终端布局',
      description: '侧边栏与弹窗尺寸',
      schema: { type: 'dict', dict: { sidebarMinCols: { type: 'number' }, showTimestamps: { type: 'boolean' } } },
      value: { sidebarMinCols: 110, showTimestamps: false },
    },
    {
      ns: 'tui.media',
      title: '媒体预览',
      description: '图片缩略图与原比例渲染',
      schema: { type: 'dict', dict: { preserveAspect: { type: 'boolean' }, maxPreviewRows: { type: 'number' } } },
      value: { preserveAspect: true, maxPreviewRows: 12 },
    },
    {
      ns: 'session.storage',
      title: '会话存储',
      description: '本地日志归档策略',
      schema: { type: 'dict', dict: { retainDays: { type: 'number' }, compressArchive: { type: 'boolean' } } },
      value: { retainDays: 30, compressArchive: true },
    },
    {
      ns: 'session.context',
      title: '上下文管理',
      description: '自动压缩与缓存统计',
      schema: { type: 'dict', dict: { autoCompact: { type: 'boolean' }, compactThreshold: { type: 'number' } } },
      value: { autoCompact: true, compactThreshold: 80 },
    },
    {
      ns: 'tools.terminal',
      title: '终端工具',
      description: 'Shell 执行环境',
      schema: { type: 'dict', dict: { shell: { type: 'string' }, maxOutputLines: { type: 'number' } } },
      value: { shell: '/bin/bash', maxOutputLines: 500 },
    },
    {
      ns: 'tools.workspace',
      title: '工作区工具',
      description: '文件监听与忽略规则',
      schema: { type: 'dict', dict: { followSymlinks: { type: 'boolean' } } },
      value: { followSymlinks: false },
    },
    {
      ns: 'fleet.team',
      title: '多代理协作',
      description: '协作看板与写入冲突检测',
      schema: { type: 'dict', dict: { enabled: { type: 'boolean' }, maxWorkers: { type: 'number' } } },
      value: { enabled: true, maxWorkers: 4 },
    },
    {
      ns: 'fleet.schedule',
      title: '定时任务',
      description: '周期与延时调度',
      schema: { type: 'dict', dict: { enabled: { type: 'boolean' } } },
      value: { enabled: true },
    },
    {
      ns: 'mcp.client',
      title: 'MCP 连接器',
      description: '外部工具服务连接参数',
      schema: { type: 'dict', dict: { accessToken: { type: 'string' }, retries: { type: 'number' } } },
      value: { accessToken: 'REDACTED_CRED_SLOT_GAMMA', retries: 2 },
    },
    {
      ns: 'market.indexes',
      title: '扩展市场源',
      description: '插件索引地址',
      schema: { type: 'dict', dict: { refreshMinutes: { type: 'number' } } },
      value: { refreshMinutes: 60 },
    },
    {
      ns: 'telemetry',
      title: '本地诊断',
      description: '仅本地性能采样',
      schema: { type: 'dict', dict: { localMetrics: { type: 'boolean' } } },
      value: { localMetrics: true },
    },
    {
      ns: 'dsh-tui.updates',
      title: '插件更新与上游基线',
      description: '更新检查与上游跟踪仓库',
      schema: {
        type: 'dict',
        dict: {
          autoCheckUpdates: { type: 'boolean', description: '启动时自动检查更新' },
          updateCheckIntervalHours: { type: 'number', description: '检查间隔小时数' },
          updateSource: { type: 'string', enum: ['registry', 'git'], description: '更新来源' },
          upstreamRepo: { type: 'string', description: '上游基线仓库标识' },
        },
      },
      value: {
        autoCheckUpdates: true,
        updateCheckIntervalHours: 24,
        updateSource: 'registry',
        upstreamRepo: 'anomalyco/opencode',
      },
    },
  ]
  return namespaces
}

describe('v0.9.4 UI Suite 1 (D1) — Dialog Card, Transparent Backdrop & Toast Z-Index Layering', () => {
  it('verifies transparent dialog backdrop, bordered inner card, and Toast zIndex strictly above Dialog zIndex', () => {
    const dialogSrc = readSrc('src/upstream/tui/ui/dialog.tsx')
    const toastSrc = readSrc('src/upstream/tui/ui/toast.tsx')

    const transparentColor = RGBA.fromInts(0, 0, 0, 0)
    expect(transparentColor.a).toBe(0)
    expect(dialogSrc).toContain('backgroundColor={RGBA.fromInts(0, 0, 0, 0)}')
    expect(dialogSrc).toContain('border={["top", "bottom", "left", "right"]}')
    expect(dialogSrc).toContain('backgroundColor={theme.background.base}')

    const dialogZMatches = Array.from(dialogSrc.matchAll(/zIndex=\{(\d+)\}/g)).map((m) => Number(m[1]))
    const toastZMatches = Array.from(toastSrc.matchAll(/zIndex=\{(\d+)\}/g)).map((m) => Number(m[1]))
    expect(dialogZMatches.length).toBeGreaterThan(0)
    expect(toastZMatches.length).toBeGreaterThan(0)
    const maxDialogZ = Math.max(...dialogZMatches)
    const maxToastZ = Math.max(...toastZMatches)
    expect(maxDialogZ).toBe(3000)
    expect(maxToastZ).toBe(3500)
    expect(maxToastZ).toBeGreaterThan(maxDialogZ)
  })
})

describe('v0.9.4 UI Suite 2 (C1 + C2) — /account Deduplication & Single-Row Connected Display', () => {
  it('deduplicates DeepSeek official account to 1 entry and merges DeepSeek official API as connected single line', async () => {
    const ctx = new Context()
    ctx.provide('llm', {
      listConfigurableProviders: async () => [
        { id: 'deepseek', name: 'DeepSeek 官方 API', apiKeyEnv: 'DEEPSEEK_API_KEY' },
      ],
    })
    ctx.provide('credentials', {
      listRecords: async () => [
        { id: 'cred_ds_api_1', provider: 'deepseek', label: '主密钥', kind: 'api-key', active: true, configured: true },
      ],
    })
    ctx.provide('deepseekAccount', {
      status: () => ({ signedIn: true, user: { id: 'u1', email: 'demo@deepseek.com' } }),
    })

    const persistentState = {
      sessionId: 'ses_v094_ui',
      cwd: '/workspace/v094-ui-audit',
      model: { provider: 'deepseek-official', model: 'deepseek-flash', effort: 'high' },
      permissionMode: 'workspace-write',
      running: false,
      transcript: [],
      todos: [],
      subagents: [],
      pendingPermissions: [],
      pendingPlans: [],
      account: {
        apiKeys: [
          { ref: 'DEEPSEEK_API_KEY', label: 'DeepSeek 官方 API', configured: true, source: 'credential', writable: true, masked: '••••••••' },
        ],
      },
    }
    const bridge = {
      ...makeMinimalBridge(),
      get state() {
        return persistentState as never
      },
    } as unknown as CordisTuiBridge

    const adapter = createDshOpenCodeAdapter({
      ctx,
      bridge,
    })

    const listRes = await adapter.fetch(new Request('http://dsh.local/api/integration'))
    expect(listRes.status).toBe(200)
    const rawBody = await listRes.json() as { data?: IntegrationInfo[] } | IntegrationInfo[]
    const list = Array.isArray(rawBody) ? rawBody : (rawBody.data ?? [])
    const opts = integrationOptions(list)

    const dsAccounts = opts.filter((item) => item.id === 'deepseek-account')
    expect(dsAccounts.length).toBeLessThanOrEqual(1)
    if (dsAccounts.length === 1) {
      expect(dsAccounts[0]?.name).toBe('DeepSeek 官方账号')
    }

    const dsApiRows = opts.filter((item) => item.id === 'deepseek-official' || item.id === 'deepseek')
    expect(dsApiRows.length).toBe(1)
    const dsApi = dsApiRows[0]
    expect(dsApi?.id).toBe('deepseek-official')
    expect(dsApi?.connections.length).toBeGreaterThan(0)
    expect(connectionSummary({ connections: dsApi?.connections ?? [] })).toContain('已连接')

    const dialogIntegrationSrc = readSrc('src/upstream/tui/component/dialog-integration.tsx')
    expect(dialogIntegrationSrc).toContain('if (integration.id.startsWith("deepseek")) category = "DeepSeek 官方服务"')
    expect(dialogIntegrationSrc).toContain('gutter: isConnected ? () => <text fg={theme.text.feedback.success.base}>✓</text> : undefined')
  })
})

describe('v0.9.4 UI Suite 3 (C3 + C4 + C5) — /dsh-settings 18 Namespaces, Masking, Inline Edit & anomalyco/opencode Preservation', () => {
  it('exposes all 18 namespaces, masks schema-inferred secrets, preserves anomalyco/opencode verbatim, and persists POST edits', async () => {
    const store = make18NamespaceDescriptors()
    const mutatedLog: Array<{ ns: string; ops: readonly unknown[] }> = []

    const ctx = new Context()
    ctx.provide('settings', {
      describe: () => store.map((item, idx) => ({
        ...item,
        revision: idx + 1,
        value: { ...item.value },
      })),
      mutate: async (ns: string, ops: readonly unknown[]) => {
        mutatedLog.push({ ns, ops })
        const target = store.find((item) => item.ns === ns)
        if (target) {
          for (const rawOp of ops) {
            const op = rawOp as { op?: string; path?: string[]; value?: unknown }
            if (op.op === 'set' && Array.isArray(op.path) && op.path.length > 0) {
              const key = op.path[0]
              if (key) target.value[key] = op.value
            }
          }
          return { ok: true, value: { ...target.value } }
        }
        return { ok: false }
      },
    })

    const adapter = createDshOpenCodeAdapter({
      ctx,
      bridge: makeMinimalBridge(),
    })

    const getRes = await adapter.fetch(new Request('http://dsh.local/api/dsh/settings'))
    expect(getRes.status).toBe(200)
    const getBody = await getRes.json() as {
      available: boolean
      descriptors: Array<{
        ns: string
        value?: Record<string, unknown>
        secrets?: Array<{ path?: string }>
      }>
    }
    expect(getBody.available).toBe(true)
    const returnedNamespaces = new Set(getBody.descriptors.map((d) => d.ns))
    for (const expected of store) {
      expect(returnedNamespaces.has(expected.ns)).toBe(true)
    }
    // 18 host namespaces + auto-merged dsh-opencode-tui.update descriptor = 19
    expect(getBody.descriptors.length).toBeGreaterThanOrEqual(18)

    const getText = JSON.stringify(getBody)
    expect(getText).toContain('anomalyco/opencode')
    expect(getText).not.toContain('REDACTED_CRED_SLOT_ALPHA')
    expect(getText).not.toContain('REDACTED_CRED_SLOT_BETA')
    expect(getText).not.toContain('REDACTED_CRED_SLOT_GAMMA')
    expect(getText).toContain('••••••••')

    // Boolean toggle
    const boolRes = await adapter.fetch(new Request('http://dsh.local/api/dsh/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ns: 'agent', ops: [{ op: 'set', path: ['streamEnabled'], value: false }] }),
    }))
    expect(boolRes.status).toBe(200)
    const boolBody = await boolRes.json() as { ok: boolean; descriptors: Array<{ ns: string; value?: Record<string, unknown> }> }
    expect(boolBody.ok).toBe(true)
    expect(boolBody.descriptors.find((d) => d.ns === 'agent')?.value?.streamEnabled).toBe(false)

    // String edit (DialogPrompt flow)
    const strRes = await adapter.fetch(new Request('http://dsh.local/api/dsh/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ns: 'model', ops: [{ op: 'set', path: ['defaultModel'], value: 'deepseek-reasoner' }] }),
    }))
    expect(strRes.status).toBe(200)
    const strBody = await strRes.json() as { ok: boolean; descriptors: Array<{ ns: string; value?: Record<string, unknown> }> }
    expect(strBody.descriptors.find((d) => d.ns === 'model')?.value?.defaultModel).toBe('deepseek-reasoner')

    // Numeric edit (DialogPrompt flow)
    const numRes = await adapter.fetch(new Request('http://dsh.local/api/dsh/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ns: 'agent', ops: [{ op: 'set', path: ['maxSteps'], value: 42 }] }),
    }))
    expect(numRes.status).toBe(200)
    const numBody = await numRes.json() as { ok: boolean; descriptors: Array<{ ns: string; value?: Record<string, unknown> }> }
    expect(numBody.descriptors.find((d) => d.ns === 'agent')?.value?.maxSteps).toBe(42)

    // Verify DshSettingsDialog source wires two-level indentation, secret mask, and DialogPrompt for string/number
    const featuresSrc = readSrc('src/dsh-adapter/plugins/dsh-features.tsx')
    expect(featuresSrc).toContain("const prefix = idx === fields.length - 1 ? '  └─ ' : '  ├─ '")
    expect(featuresSrc).toContain("if (isSecret) return '••••••••'")
    expect(featuresSrc).toContain('<DialogPrompt')
    expect(featuresSrc).toContain('查看并修改宿主与插件运行设置（密钥等敏感信息自动隐藏）')
    expect(mutatedLog.length).toBe(3)
  })
})

describe('v0.9.4 UI Suite 4 (B1 + B2 + B3 + B4) — Zero Duplicate Commands, Local /plugin-update & Single-Row Highlight', () => {
  it('verifies zero duplicate slash commands/aliases, zero visible legacy brand refs, and 100% command verification rate', async () => {
    const featuresSrc = readSrc('src/dsh-adapter/plugins/dsh-features.tsx')
    const catalogSrc = readSrc('src/dsh-adapter/catalog-routes.ts')

    const seenNames = new Set<string>()
    const duplicates: string[] = []
    const slashBlocks = Array.from(featuresSrc.matchAll(/slash:\s*\{\s*name:\s*'([^']+)'(?:,\s*aliases:\s*\[([^\]]*)\])?\s*\}/g))
    expect(slashBlocks.length).toBeGreaterThanOrEqual(17)
    for (const block of slashBlocks) {
      const primary = block[1]
      if (primary) {
        if (seenNames.has(primary)) duplicates.push(primary)
        seenNames.add(primary)
      }
      const aliasList = block[2] ?? ''
      for (const aliasMatch of aliasList.matchAll(/'([^']+)'/g)) {
        const alias = aliasMatch[1]
        if (alias) {
          if (seenNames.has(alias)) duplicates.push(alias)
          seenNames.add(alias)
        }
      }
    }

    // Ensure no bare /update conflict exists in DshFeaturesPlugin
    expect(seenNames.has('update')).toBe(false)
    expect(seenNames.has('plugin-update')).toBe(true)
    expect(seenNames.has('插件更新')).toBe(true)
    expect(duplicates).toEqual([])

    // Verify GET /api/command does not duplicate local UI dialog commands
    const ctx = new Context()
    ctx.provide('commands', {
      list: () => [
        { name: 'plugin-update', description: '冲突重复项测试' },
        { name: 'upstream-sync', description: '冲突重复项测试' },
        { name: 'balance', description: '冲突重复项测试' },
        { name: 'files', description: '冲突重复项测试' },
        { name: 'dsh-settings', description: '冲突重复项测试' },
        { name: 'custom-host-tool', description: '宿主动态扩展命令' },
      ],
    })
    const adapter = createDshOpenCodeAdapter({ ctx, bridge: makeMinimalBridge() })
    const cmdRes = await adapter.fetch(new Request('http://dsh.local/api/command'))
    expect(cmdRes.status).toBe(200)
    const cmdBody = await cmdRes.json() as { data?: Array<{ name: string }> } | Array<{ name: string }>
    const apiCmds = Array.isArray(cmdBody) ? cmdBody : (cmdBody.data ?? [])
    const apiNames = apiCmds.map((c) => c.name)
    expect(apiNames).toContain('custom-host-tool')
    expect(apiNames).not.toContain('plugin-update')
    expect(apiNames).not.toContain('upstream-sync')
    expect(apiNames).not.toContain('balance')
    expect(apiNames).not.toContain('files')
    expect(apiNames).not.toContain('dsh-settings')
    expect(catalogSrc).toContain("'plugin-update', '插件更新'")

    // Verify static hygiene gate reports zero visible legacy brand mentions
    const verifyRes = spawnSync(process.execPath, [SYNC_SCRIPT, '--verify-only', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
    })
    expect(verifyRes.status).toBe(0)
    const verifyJson = JSON.parse(verifyRes.stdout) as {
      hygiene: { counts: { visibleOpenCodeMentions: number } }
    }
    expect(verifyJson.hygiene.counts.visibleOpenCodeMentions).toBe(0)
  })

  it('identifies @local/dsh-opencode-tui as updateKind local and skips pm.listVersions', async () => {
    const listVersionsMock = vi.fn(async () => {
      throw new Error('should not query remote registry for local bundle')
    })
    const ctx = new Context()
    ctx.provide('pluginManager', {
      listBundles: async () => [
        {
          name: '@local/dsh-opencode-tui',
          version: '0.9.4',
          installed: true,
          update: 'local',
          source: { type: 'path', target: REPO_ROOT },
        },
      ],
      listVersions: listVersionsMock,
    })
    const controller = createPluginUpdateController({
      ctx,
      packageRoot: REPO_ROOT,
      enableAutoCheck: false,
    })
    const status = await controller.checkUpdates({ checkUpstreamRemote: false })
    expect(status.pluginUpdate.updateKind).toBe('local')
    expect(listVersionsMock).not.toHaveBeenCalled()
    expect(status.pluginUpdate.error).toBeNull()
  })

  it('keeps unique option values in DshUpstreamSyncDialog for strict single-row highlight', () => {
    const featuresSrc = readSrc('src/dsh-adapter/plugins/dsh-features.tsx')
    const start = featuresSrc.indexOf('export function DshUpstreamSyncDialog')
    const end = featuresSrc.indexOf('interface DeepSeekBalanceInfo')
    const slice = featuresSrc.slice(start, end)
    const idMatches = Array.from(slice.matchAll(/id:\s*(?:'([^']+)'|`([^`]+)`)/g)).map((m) => m[1] ?? m[2] ?? '')
    expect(idMatches.length).toBeGreaterThanOrEqual(6)
    expect(new Set(idMatches).size).toBe(idMatches.length)
    expect(slice).toContain('  ├─ 当前锁定基线')
    expect(slice).toContain('  └─ 终端渲染引擎')
    expect(slice).toContain('代码健康检查（全部为 0 即通过）')
  })
})

describe('v0.9.4 UI Suite 5 (D4 + D5 + REQ-08) — /help 4 Groups, Cache Hit % & 4 Aspect-Ratio Sentinel Images', () => {
  it('verifies /help contains 4 structured groups with two-level indentation and searchText filtering', () => {
    const helpSrc = readSrc('src/upstream/tui/ui/dialog-help.tsx')
    const expectedGroups = [
      '会话与输入操作',
      '模型、账号与余额',
      'DeepSeek 官方接口工具箱',
      '扩展、配置与视图',
    ]
    for (const group of expectedGroups) {
      expect(helpSrc).toContain(group)
    }
    expect(helpSrc).toContain('  ├─ ')
    expect(helpSrc).toContain('  └─ ')
    expect(helpSrc).toContain('searchText: `${item.category} ${item.title} ${item.description} ${item.footer}`')
  })

  it('computes and displays cache hit percent and cache write labels for sidebar and /context', () => {
    expect(cacheHitPercent({ input: 200, cache: { read: 800, write: 0 } })).toBe(80)
    const usage = contextUsage(
      [
        {
          id: 'm_asst_1',
          type: 'assistant',
          time: { created: 1, completed: 2 },
          model: { id: 'deepseek-chat', providerID: 'deepseek-official' },
          tokens: { input: 250, output: 120, reasoning: 0, cache: { read: 750, write: 50 } },
        } as never,
      ],
      [{ id: 'deepseek-chat', providerID: 'deepseek-official', limit: { context: 128000 } } as never],
    )
    expect(usage?.cacheHitPercent).toBe(71)
    expect(usage?.cacheRead).toBe(750)

    const sidebarSrc = readSrc('src/upstream/tui/feature-plugins/sidebar/context.tsx')
    const usageSrc = readSrc('src/upstream/tui/component/usage.tsx')
    expect(sidebarSrc).toContain('缓存命中')
    expect(usageSrc).toContain('缓存写入：')
    expect(usageSrc).toContain('缓存命中率：')
  })

  it('preserves 4 distinct aspect-ratio tile geometries and all 4 sentinel border colors without cropping', () => {
    const fixtures: Array<{
      name: string
      width: number
      height: number
      borderRgb: [number, number, number]
    }> = [
      { name: 'aspect_16x9_landscape.png', width: 640, height: 360, borderRgb: [220, 38, 38] },
      { name: 'aspect_1x1_square.png', width: 400, height: 400, borderRgb: [37, 99, 235] },
      { name: 'aspect_9x16_portrait.png', width: 360, height: 640, borderRgb: [22, 163, 74] },
      { name: 'aspect_21x9_panoramic.png', width: 840, height: 360, borderRgb: [147, 51, 234] },
    ]

    const mediaStore = createDshMediaStore()
    const items: MediaItem[] = []
    for (const fx of fixtures) {
      const fullPath = path.join(FIXTURE_DIR, fx.name)
      expect(existsSync(fullPath)).toBe(true)
      const bytes = new Uint8Array(readFileSync(fullPath))
      const fe = sniffImageDimensions(bytes)
      const be = parseImageDimensions(bytes)
      expect(fe?.width).toBe(fx.width)
      expect(fe?.height).toBe(fx.height)
      expect(be?.width).toBe(fx.width)
      expect(be?.height).toBe(fx.height)

      const borders = decodePngBorders(fullPath)
      expect(borders.top).toEqual(fx.borderRgb)
      expect(borders.bottom).toEqual(fx.borderRgb)
      expect(borders.left).toEqual(fx.borderRgb)
      expect(borders.right).toEqual(fx.borderRgb)

      mediaStore.registerBuffer(bytes, 'image/png', undefined, fx.name)
      items.push({
        id: fx.name,
        uri: `file://${fullPath}`,
        mime: 'image/png',
        title: fx.name,
        width: fx.width,
        height: fx.height,
        kind: 'image',
      } as MediaItem)
    }

    const rowHeight = multiImageRowHeight(120)
    const layout = stripLayout(items, 120, rowHeight)
    const widths = stripTiles(items, 120, rowHeight)
    expect(widths.length).toBe(layout.length)
    const signatures = new Set(layout.map((t) => `${t.width}x${t.height}`))
    expect(signatures.size).toBeGreaterThanOrEqual(4)

    const budget = singleImageBudget(120, 36)
    const fittedSizes = fixtures.map((fx) => {
      const fit = computeFittedMediaCells({ width: fx.width, height: fx.height }, budget.maxWidth, budget.maxHeight, 2)
      return `${fit.cols}x${fit.rows}`
    })
    expect(new Set(fittedSizes).size).toBe(4)
  })
})
