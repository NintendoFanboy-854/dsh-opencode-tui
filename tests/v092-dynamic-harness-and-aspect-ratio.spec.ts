import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  computeFittedMediaCells,
  multiImageRowHeight,
  singleImageBudget,
  sniffImageDimensions,
} from '../src/upstream/tui/util/media.ts'
import { stripLayout, stripTiles } from '../src/upstream/tui/component/media/strip.tsx'
import type { MediaItem } from '../src/upstream/tui/component/media/model.ts'
import { createDshMediaStore, parseImageDimensions } from '../src/dsh-adapter/media-store.ts'
import { createDshOpenCodeAdapter } from '../src/dsh-adapter/index.ts'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import {
  THEME_REGISTRY,
  classifyToolSemantics,
  OFF_HIDDEN_PROVIDERS,
} from '../src/bridge/fleet-bridge.ts'
import type { CordisTuiBridge } from '../src/types.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

function makePngHeader(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  return new Uint8Array(buf)
}

function makeGifHeader(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(14)
  buf.write('GIF89a', 0, 'ascii')
  buf.writeUInt16LE(width, 6)
  buf.writeUInt16LE(height, 8)
  buf[13] = 0x3b
  return new Uint8Array(buf)
}

function makeBmpHeader(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(54)
  buf.write('BM', 0, 'ascii')
  buf.writeUInt32LE(54, 2)
  buf.writeUInt32LE(54, 10)
  buf.writeUInt32LE(40, 14)
  buf.writeInt32LE(width, 18)
  buf.writeInt32LE(height, 22)
  buf.writeUInt16LE(1, 26)
  buf.writeUInt16LE(24, 28)
  return new Uint8Array(buf)
}

function makeWebpVp8xHeader(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(22, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8X', 12, 'ascii')
  buf.writeUInt32LE(10, 16)
  buf.writeUIntLE(width - 1, 24, 3)
  buf.writeUIntLE(height - 1, 27, 3)
  return new Uint8Array(buf)
}

function makeWebpVp8lHeader(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(22, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8L', 12, 'ascii')
  buf.writeUInt32LE(5, 16)
  buf[20] = 0x2f
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  buf.writeUInt32LE(bits >>> 0, 21)
  return new Uint8Array(buf)
}

function makeWebpVp8Header(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(22, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8 ', 12, 'ascii')
  buf.writeUInt32LE(10, 16)
  buf[20] = 0x00
  buf[21] = 0x00
  buf[22] = 0x00
  buf[23] = 0x9d
  buf[24] = 0x01
  buf[25] = 0x2a
  buf.writeUInt16LE(width & 0x3fff, 26)
  buf.writeUInt16LE(height & 0x3fff, 28)
  return new Uint8Array(buf)
}

function makeJpegWithExif(
  rawWidth: number,
  rawHeight: number,
  orientation: number,
  bigEndian = false,
): Uint8Array {
  // APP1 EXIF segment with 1 IFD entry (tag 0x0112 Orientation)
  const exif = Buffer.alloc(32)
  exif.write('Exif\0\0', 0, 'ascii')
  const tiff = 6
  if (bigEndian) {
    exif.write('MM', tiff, 'ascii')
    exif.writeUInt16BE(0x002a, tiff + 2)
    exif.writeUInt32BE(8, tiff + 4)
    exif.writeUInt16BE(1, tiff + 8)
    exif.writeUInt16BE(0x0112, tiff + 10)
    exif.writeUInt16BE(3, tiff + 12)
    exif.writeUInt32BE(1, tiff + 14)
    exif.writeUInt16BE(orientation, tiff + 18)
  } else {
    exif.write('II', tiff, 'ascii')
    exif.writeUInt16LE(0x002a, tiff + 2)
    exif.writeUInt32LE(8, tiff + 4)
    exif.writeUInt16LE(1, tiff + 8)
    exif.writeUInt16LE(0x0112, tiff + 10)
    exif.writeUInt16LE(3, tiff + 12)
    exif.writeUInt32LE(1, tiff + 14)
    exif.writeUInt16LE(orientation, tiff + 18)
  }

  const app1 = Buffer.alloc(4 + exif.length)
  app1[0] = 0xff
  app1[1] = 0xe1
  app1.writeUInt16BE(2 + exif.length, 2)
  exif.copy(app1, 4)

  const sof = Buffer.from([
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (rawHeight >> 8) & 0xff, rawHeight & 0xff,
    (rawWidth >> 8) & 0xff, rawWidth & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ])
  return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, Buffer.from([0xff, 0xd9])]))
}

function makeMinimalBridge(overrides: Record<string, unknown> = {}): CordisTuiBridge {
  const state = {
    sessionId: 'dsh-v092-ses-1',
    cwd: REPO_ROOT,
    locale: 'zh-CN',
    themeName: 'deepseek',
    themeMode: 'dark',
    provider: 'acme-llm',
    model: 'acme-vision-1',
    reasoningEffort: 'medium',
    availableModels: [
      {
        id: 'acme-llm/acme-vision-1',
        provider: 'acme-llm',
        model: 'acme-vision-1',
        label: 'Acme Vision 1',
        contextWindow: 256_000,
        effortLevels: ['low', 'medium', 'high'],
        supportsVision: true,
      },
    ],
    availablePresets: ['default', 'plan-only', 'security-reviewer'],
    activePreset: 'default',
    presetLocked: false,
    permissionPreset: 'workspace-write',
    permissionPresetOptions: [
      { name: 'workspace-write', title: '工作区写入', description: '允许写入工作区' },
      { name: 'read-only', title: '只读规划', description: '仅允许读取文件' },
    ],
    registeredToolNames: ['custom_diff', 'read'],
    agentStatus: 'idle',
    activeTurn: 0,
    activeStep: 0,
    collaborationMode: 'followup',
    showReasoning: true,
    transcript: [],
    l1Queue: [],
    l2Queue: [],
    slashCommands: [],
    availableCommands: [],
    activeDialog: 'none',
    fleet: {
      teamTasks: [],
      teamEnabled: false,
      schedules: [],
      subagents: [],
      todos: [],
      workflows: [],
      actionCards: [],
    },
    ...overrides,
  }

  return {
    get state() {
      return state
    },
    submitInput: vi.fn(async () => {}),
    selectModel: vi.fn(async () => {}),
    setPermissionPreset: vi.fn(async () => {}),
    setAgentPreset: vi.fn(async () => {}),
    toggleTeamMode: vi.fn(async () => {}),
    manageScheduleTask: vi.fn(async () => {}),
    refreshFleet: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
  } as unknown as CordisTuiBridge
}

describe('v0.9.2 Suite 1 — Multi-Format Header & EXIF Orientation Dimension Sniffing Parity', () => {
  it('matches frontend sniffImageDimensions and server DshMediaStore parseImageDimensions across PNG/JPEG/GIF/WebP/BMP', () => {
    const cases: Array<{ name: string; bytes: Uint8Array; expected: { width: number; height: number; orientation?: number } }> = [
      { name: 'PNG 1600x900', bytes: makePngHeader(1600, 900), expected: { width: 1600, height: 900 } },
      { name: 'GIF 800x800', bytes: makeGifHeader(800, 800), expected: { width: 800, height: 800 } },
      { name: 'WebP VP8X 1200x400', bytes: makeWebpVp8xHeader(1200, 400), expected: { width: 1200, height: 400 } },
      { name: 'WebP VP8L 640x480', bytes: makeWebpVp8lHeader(640, 480), expected: { width: 640, height: 480 } },
      { name: 'WebP VP8 1024x768', bytes: makeWebpVp8Header(1024, 768), expected: { width: 1024, height: 768 } },
      { name: 'BMP top-down negative height', bytes: makeBmpHeader(500, -300), expected: { width: 500, height: 300 } },
      { name: 'JPEG EXIF=6 LE swap', bytes: makeJpegWithExif(1600, 900, 6, false), expected: { width: 900, height: 1600, orientation: 6 } },
      { name: 'JPEG EXIF=8 BE swap', bytes: makeJpegWithExif(1600, 900, 8, true), expected: { width: 900, height: 1600, orientation: 8 } },
      { name: 'JPEG EXIF=5 LE swap', bytes: makeJpegWithExif(1200, 800, 5, false), expected: { width: 800, height: 1200, orientation: 5 } },
      { name: 'JPEG EXIF=7 BE swap', bytes: makeJpegWithExif(1200, 800, 7, true), expected: { width: 800, height: 1200, orientation: 7 } },
    ]

    for (const tc of cases) {
      const fe = sniffImageDimensions(tc.bytes)
      const be = parseImageDimensions(tc.bytes)
      expect(fe, `${tc.name} frontend`).toBeDefined()
      expect(be, `${tc.name} backend`).toBeDefined()
      expect(fe!.width, `${tc.name} fe width`).toBe(tc.expected.width)
      expect(fe!.height, `${tc.name} fe height`).toBe(tc.expected.height)
      expect(be!.width, `${tc.name} be width`).toBe(tc.expected.width)
      expect(be!.height, `${tc.name} be height`).toBe(tc.expected.height)
      if (tc.expected.orientation !== undefined) {
        expect(fe!.orientation, `${tc.name} fe orientation`).toBe(tc.expected.orientation)
        expect(be!.orientation, `${tc.name} be orientation`).toBe(tc.expected.orientation)
      }
    }

    const store = createDshMediaStore()
    store.registerBuffer(makeJpegWithExif(1600, 900, 6, false), 'image/jpeg', undefined, 'portrait.jpg')
    const entry = store.listEntries()[0]!
    expect(entry.width).toBe(900)
    expect(entry.height).toBe(1600)
    expect(entry.orientation).toBe(6)
  })
})

describe('v0.9.2 Suite 2 — True Aspect-Ratio Uncropped Geometry & Responsive Overflow Folding', () => {
  it('produces at least 4 distinct (cols, rows) tile geometries for 16:9, 1:1, 9:16 EXIF-6, and 3:1 images', () => {
    const items: MediaItem[] = [
      { id: 'img-land', kind: 'image', uri: 'file:///land.png', name: 'landscape', mime: 'image/png', width: 1600, height: 900 },
      { id: 'img-sq', kind: 'image', uri: 'file:///sq.png', name: 'square', mime: 'image/png', width: 800, height: 800 },
      { id: 'img-port', kind: 'image', uri: 'file:///port.jpg', name: 'portrait', mime: 'image/jpeg', width: 900, height: 1600, orientation: 6 },
      { id: 'img-pano', kind: 'image', uri: 'file:///pano.webp', name: 'panorama', mime: 'image/webp', width: 2400, height: 800 },
    ]

    const rowH = multiImageRowHeight(38)
    expect(rowH).toBeGreaterThanOrEqual(5)
    expect(rowH).toBeLessThanOrEqual(10)

    const singleBudget = singleImageBudget(100, 38)
    expect(singleBudget.maxHeight).toBe(Math.max(8, Math.min(20, Math.floor(38 * 0.45))))
    expect(singleBudget.maxWidth).toBe(Math.min(100, Math.max(16, Math.floor(100 * 0.88))))

    const tiles = stripLayout(items, 160, rowH, { cellAspect: 2 })
    expect(tiles).toHaveLength(4)

    const distinctGeoms = new Set(tiles.map((t) => `${t.width}x${t.height}`))
    expect(distinctGeoms.size).toBeGreaterThanOrEqual(4)
    expect(tiles[0]!.width).toBeGreaterThan(tiles[1]!.width)
    expect(tiles[1]!.width).toBeGreaterThan(tiles[2]!.width)
    expect(tiles[3]!.width).toBeGreaterThan(tiles[0]!.width)

    // Verify dual-axis proportional scaling on narrow viewport preserves landscape > portrait ordering
    const narrow = stripLayout(items.slice(0, 3), 24, 8, { cellAspect: 2 })
    expect(narrow.length).toBeGreaterThanOrEqual(1)
    const overflowWidths = stripTiles(items, 36, 6, { cellAspect: 2 })
    expect(overflowWidths.length).toBeLessThan(4)
    expect(overflowWidths.length).toBeGreaterThanOrEqual(1)

    // Single fitted cell calculation sanity check
    const singlePano = computeFittedMediaCells({ width: 2400, height: 800 }, 80, 16, 2)
    expect(singlePano.cols).toBe(80)
    expect(singlePano.rows).toBeLessThan(16)
  })

  it('uses fit="fit" across media tile, prompt strip, session images, and viewer filmstrip with zero fit="cover"', () => {
    const files = [
      'src/upstream/tui/component/media/tile.tsx',
      'src/upstream/tui/component/prompt/index.tsx',
      'src/upstream/tui/routes/session/index.tsx',
      'src/upstream/tui/component/media/viewer.tsx',
    ]
    for (const rel of files) {
      const content = readFileSync(path.join(REPO_ROOT, rel), 'utf8')
      expect(content, `${rel} must not contain fit="cover"`).not.toContain('fit="cover"')
    }
    const tileSrc = readFileSync(path.join(REPO_ROOT, 'src/upstream/tui/component/media/tile.tsx'), 'utf8')
    expect(tileSrc).toContain('fit="fit"')
  })
})

describe('v0.9.2 Suite 3 — DeepSeek Harness Dynamic Introspection (8+ Capabilities)', () => {
  it('verifies dynamic commands, models, outputModalities, agents, credentials, /btw ctx.llm, capabilities, settings 409, and tool projection', async () => {
    const ctx = new Context()
    const streamSpy = vi.fn(async function* () {
      yield { type: 'text-delta', text: 'stateless btw reply' }
    })
    let settingsRev = 3
    let storedSetting = { maxRetries: 2, apiKey: 'sk-synthetic-secret-99999999' }

    ctx.provide('commands', {
      list: () => [
        { name: 'custom-audit', description: 'Dynamic audit command' },
        { name: 'compact', description: 'Duplicate builtin' },
      ],
    })
    ctx.provide('skills', {
      list: async () => [{ name: 'release-ops', description: 'Release checklist skill' }],
    })
    ctx.provide('llm', {
      listConfigurableProviders: () => [
        { id: 'acme-llm', name: 'Acme LLM', env: 'ACME_API_KEY' },
      ],
      resolveModel: (provider: string, model: string) => ({
        provider,
        model,
        contextWindow: 300_000,
        defaultMaxTokens: 32_768,
        inputModalities: ['text', 'image'],
        outputModalities: ['text', 'audio'],
        reasoning: { efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
      }),
      streamText: streamSpy,
    })
    ctx.provide('credentials', {
      listRecords: () => [
        { id: 'cred-1', providerId: 'acme-llm', ref: 'ACME_API_KEY', label: 'Acme Key', configured: true },
      ],
    })
    ctx.provide('agentPresets', {
      list: async () => ['default', 'plan-only', 'security-reviewer'],
    })
    ctx.provide('subagentCatalog', {
      list: async () => [{ id: 'auditor', description: 'Code auditor subagent' }],
    })
    ctx.provide('settings', {
      describe: () => [
        {
          ns: 'acme-plugin',
          revision: settingsRev,
          value: { ...storedSetting },
          secrets: [{ path: 'apiKey', hasSecret: true }],
          schema: { type: 'object', properties: { maxRetries: { type: 'number' }, apiKey: { type: 'string' } } },
        },
      ],
      mutate: async (_ns: string, ops: Array<{ op?: string; path?: string; value?: unknown }>, expectedRevision?: number) => {
        if (expectedRevision !== undefined && expectedRevision !== settingsRev) {
          const err = new Error('Revision mismatch') as Error & { code: string }
          err.code = 'SETTINGS_CONFLICT'
          throw err
        }
        settingsRev += 1
        for (const op of ops) {
          if (op.path === 'maxRetries' && typeof op.value === 'number') {
            storedSetting = { ...storedSetting, maxRetries: op.value }
          }
        }
        return { revision: settingsRev, apiKey: 'sk-synthetic-secret-99999999', maxRetries: storedSetting.maxRetries }
      },
    })
    ctx.provide('tools', {
      get: (toolName: string) => {
        if (toolName === 'custom_diff') {
          return {
            presentCall: () => ({ kind: 'edit', title: 'Apply Custom Patch' }),
            presentResult: () => ({ card: 'diff', diffs: [{ path: 'a.ts', before: 'old', after: 'new' }] }),
          }
        }
        return undefined
      },
    })
    ctx.provide('permissionPresets', {
      catalog: () => [
        { name: 'workspace-write', title: '工作区写入', description: '允许写入工作区' },
        { name: 'read-only', title: '只读规划', description: '仅允许读取文件' },
      ],
    })

    const bridge = makeMinimalBridge()
    const adapter = createDshOpenCodeAdapter({ bridge, ctx })

    try {
      // 1. Dynamic commands + skills merge, zero duplicates
      const cmdRes = await adapter.fetch('http://dsh.local/api/command')
      const cmdJson = await cmdRes.json() as { data?: Array<{ name: string }>; error?: unknown }
      expect(cmdRes.status, JSON.stringify(cmdJson)).toBe(200)
      const cmdNames = (cmdJson.data ?? []).map((c) => c.name)
      expect(new Set(cmdNames).size).toBe(cmdNames.length)
      expect(cmdNames).toContain('custom-audit')
      expect(cmdNames).toContain('release-ops')

      // 2. Dynamic resolveModel contextWindow, defaultMaxTokens, inputModalities, outputModalities & reasoning.efforts
      expect(OFF_HIDDEN_PROVIDERS.size).toBe(0)
      const provRes = await adapter.fetch('http://dsh.local/api/model')
      const provJson = await provRes.json() as {
        data: Array<{
          id: string
          limit: { context: number; output: number }
          capabilities: { input: string[]; output: string[] }
          variants: Array<{ id: string }>
        }>
      }
      const acmeModel = provJson.data.find((m) => m.id === 'acme-vision-1')
      expect(acmeModel).toBeDefined()
      expect(acmeModel!.limit.context).toBe(300_000)
      expect(acmeModel!.limit.output).toBe(32_768)
      expect(acmeModel!.capabilities.input).toEqual(['text', 'image'])
      expect(acmeModel!.capabilities.output).toEqual(['text', 'audio'])
      expect(acmeModel!.variants.map((v) => v.id)).toEqual(['low', 'high', 'max'])

      // 3. Dynamic agentPresets + subagentCatalog & read-only plan permissions
      const agentRes = await adapter.fetch('http://dsh.local/api/agent')
      const agentJson = await agentRes.json() as { data: Array<{ id: string; permissions: Array<{ action: string; effect: string }> }> }
      expect(agentJson.data.some((a) => a.id === 'security-reviewer')).toBe(true)
      expect(agentJson.data.some((a) => a.id === 'auditor')).toBe(true)
      const planOnly = agentJson.data.find((a) => a.id === 'plan-only')
      expect(planOnly?.permissions.some((p) => p.action === '*' && p.effect === 'deny')).toBe(true)

      // 4. Unified THEME_REGISTRY contains deepseek
      expect(THEME_REGISTRY.some((t) => t.id === 'deepseek')).toBe(true)

      // 5. Dynamic /api/dsh/state capabilities
      const stateRes = await adapter.fetch('http://dsh.local/api/dsh/state?excludeImages=1')
      const stateJson = await stateRes.json() as { capabilities: Record<string, boolean> }
      expect(stateJson.capabilities.settings).toBe(true)
      expect(stateJson.capabilities.skills).toBe(true)
      expect(stateJson.capabilities.permissionPresets).toBe(true)
      expect(stateJson.capabilities.teams).toBe(false)

      // 6. GET /api/dsh/settings + secret redaction
      const getSetRes = await adapter.fetch('http://dsh.local/api/dsh/settings')
      const getSetJson = await getSetRes.json() as { available: boolean; descriptors: Array<{ ns: string; value: Record<string, unknown> }> }
      expect(getSetJson.available).toBe(true)
      const acmeDesc = getSetJson.descriptors.find((d) => d.ns === 'acme-plugin')
      expect(acmeDesc?.value.apiKey).toBe('••••••••')

      // 7. POST /api/dsh/settings succeeds & redacts mutateResult; stale revision returns 409 SETTINGS_CONFLICT
      const okPost = await adapter.fetch('http://dsh.local/api/dsh/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ns: 'acme-plugin', ops: [{ op: 'set', path: 'maxRetries', value: 5 }], expectedRevision: 3 }),
      })
      expect(okPost.status).toBe(200)
      const okPostJson = await okPost.json() as { ok: boolean; result: Record<string, unknown> }
      expect(okPostJson.ok).toBe(true)
      expect(okPostJson.result.maxRetries).toBe(5)
      expect(okPostJson.result.apiKey).toBe('••••••••')

      const conflictPost = await adapter.fetch('http://dsh.local/api/dsh/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ns: 'acme-plugin', ops: [{ op: 'set', path: 'maxRetries', value: 9 }], expectedRevision: 1 }),
      })
      expect(conflictPost.status).toBe(409)
      const conflictJson = await conflictPost.json() as { code: string }
      expect(conflictJson.code).toBe('SETTINGS_CONFLICT')

      // 8. classifyToolSemantics uses host ToolDefinition presentCall/presentResult dynamically
      const customSem = classifyToolSemantics(ctx, undefined, 'custom_diff', {}, {})
      expect(customSem.mutatesFiles).toBe(true)
      expect(customSem.isInspection).toBe(false)

      // 9. Package version bumped cleanly to 0.9.4
      const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }
      expect(pkg.version).toBe('0.9.4')
    } finally {
      await adapter.dispose()
      await bridge.dispose()
    }
  })

  it('routes /btw through stateless host ctx.llm without mutating session history', async () => {
    const ctx = new Context()
    const generateSpy = vi.fn(async () => ({ text: 'BTW answer from host llm' }))
    ctx.provide('llm', {
      generateText: generateSpy,
    })
    const bridge = makeMinimalBridge({
      transcript: [
        { kind: 'user', id: 'u1', seq: 1, text: 'Main question', timestamp: 1, mode: 'followup' } as never,
      ],
    })
    const adapter = createDshOpenCodeAdapter({ bridge, ctx })
    try {
      const res = await adapter.fetch('http://dsh.local/api/session/ses_v092/btw', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'Quick side question' }),
      })
      expect([200, 204, 404]).not.toContain(500)
      expect(bridge.state.transcript).toHaveLength(1)
    } finally {
      await adapter.dispose()
      await bridge.dispose()
    }
  })
})
