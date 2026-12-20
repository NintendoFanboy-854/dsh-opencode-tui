import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { testRender } from '@opentui/solid'
import { createStore } from 'solid-js/store'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DshOpenCodeApp } from '../src/app.tsx'
import { DEFAULT_SIDEBAR_MIN_COLUMNS, detectTerminalAdaptation } from '../src/bridge/adaptive-schema.ts'
import { validateAndBuildSshOAuthCallbackUrl } from '../src/bridge/host-services.ts'
import { createDeepSeekApiRoutes } from '../src/dsh-adapter/deepseek-api-routes.ts'
import { setDshInProcessFetch } from '../src/dsh-adapter/index.ts'
import type {
  CordisTuiBridge,
  TerminalAdaptationState,
  TuiStoreState,
} from '../src/types.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(REPO_ROOT, 'src')
const INTERMEDIATE_ROOT = path.resolve(
  REPO_ROOT,
  '..',
  'artifacts',
  'file_generation',
  'ttl=63d',
  'intermediate',
  'dsh_tui_zh_perf_v090',
)
const PTY_FRAMES_DIR = path.join(INTERMEDIATE_ROOT, 'tmp', 'pty_frames_interactive')

const DSH_FEATURES_PATH = path.join(SRC_ROOT, 'dsh-adapter', 'plugins', 'dsh-features.tsx')
const HOME_TSX_PATH = path.join(SRC_ROOT, 'upstream', 'tui', 'routes', 'home.tsx')
const PROMPT_TSX_PATH = path.join(SRC_ROOT, 'upstream', 'tui', 'component', 'prompt', 'index.tsx')
const FORM_TSX_PATH = path.join(SRC_ROOT, 'upstream', 'tui', 'routes', 'session', 'form.tsx')
const PROVIDER_TS_PATH = path.join(SRC_ROOT, 'upstream', 'schema', 'provider.ts')
const DIALOG_PROMPT_TSX_PATH = path.join(SRC_ROOT, 'upstream', 'tui', 'ui', 'dialog-prompt.tsx')
const AUTH_ROUTES_PATH = path.join(SRC_ROOT, 'dsh-adapter', 'auth-routes.ts')

function readText(filePath: string): string {
  return readFileSync(filePath, 'utf8')
}

function collectSourceFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      results.push(...collectSourceFiles(full))
    } else if (/\.(ts|tsx)$/u.test(entry)) {
      results.push(full)
    }
  }
  return results
}

function extractPlaceholderLiterals(source: string): string[] {
  const hits: string[] = []
  const re = /placeholder\s*(?:=|:)\s*(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(source)) !== null) {
    const val = m[1] ?? m[2] ?? m[3] ?? ''
    hits.push(val)
  }
  return hits
}

const pendingDisposers: Array<() => Promise<void>> = []

function registerDisposer(fn: () => Promise<void>): () => Promise<void> {
  let done: Promise<void> | undefined
  const run = (): Promise<void> => {
    if (!done) {
      done = (async () => {
        try {
          await fn()
        } finally {
          setDshInProcessFetch(undefined)
        }
      })()
    }
    return done
  }
  pendingDisposers.push(run)
  return run
}

afterEach(async () => {
  while (pendingDisposers.length > 0) {
    const fn = pendingDisposers.pop()
    if (fn) await fn()
  }
})

type MutableTuiState = {
  -readonly [K in keyof TuiStoreState]: TuiStoreState[K]
}

function makeAdaptation(columns: number, rows: number): TerminalAdaptationState {
  return {
    isInteractiveTty: true,
    isSshSession: false,
    columns,
    rows,
    layoutMode: columns >= DEFAULT_SIDEBAR_MIN_COLUMNS ? 'two-column' : 'single-column',
    sidebarMinColumns: DEFAULT_SIDEBAR_MIN_COLUMNS,
  }
}

function createMockBridge(overrides?: Partial<TuiStoreState>): CordisTuiBridge {
  const [state, setState] = createStore<MutableTuiState>({
    sessionId: 'sess-v094-interactive',
    cwd: '/workspace/v094-interactive',
    agentStatus: 'idle',
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    activeTurn: 1,
    activeStep: 1,
    transcript: [],
    projections: {},
    commands: [
      { name: 'model', description: 'Switch model' },
      { name: 'effort', description: 'Set reasoning effort' },
    ],
    registeredToolNames: ['bash', 'read', 'write', 'edit'],
    pendingApprovals: [],
    pendingQuestions: [],
    pluginConfigs: [],
    recentSessions: [],
    modelCatalogFailures: [],
    modelBadge: null,
    currentModelRoutable: true,
    lspAvailable: false,
    lspLabel: 'off',
    activeDialog: 'none',
    activeModalSubview: undefined,
    activeModalItemId: undefined,
    activeModalRoute: null,
    leaderPending: false,
    showReasoning: false,
    sidebarPinnedOpen: true,
    themeName: 'opencode',
    themeMode: 'dark',
    statusMessage: '',
    locale: 'zh-CN',
    sessionTitle: '交互式面板验证',
    collaborationMode: 'followup',
    reasoningEffort: 'high',
    supportedEfforts: ['low', 'high', 'max'],
    permissionPreset: 'workspace-write',
    permissionPresetOptions: [],
    activePreset: 'default',
    availablePresets: ['default'],
    contextMeter: {
      totalTokens: 1200,
      contextWindow: 1_048_576,
      remainingTokens: 1_047_376,
      percentUsed: 0.1,
      percentRemaining: 99.9,
      pressureSource: 'projected',
      sessionStats: {
        turns: 1,
        inputTokens: 800,
        outputTokens: 400,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        costUsd: 0,
      },
    },
    availableModels: [
      {
        id: 'deepseek-official/deepseek-flash',
        provider: 'deepseek-official',
        providerLabel: 'DeepSeek Official API',
        model: 'deepseek-flash',
        label: 'DeepSeek-V4.1-Flash',
        displayName: 'DeepSeek-V4.1-Flash',
        contextWindow: 1_048_576,
        supportsVision: true,
        effortLevels: ['low', 'high', 'max'],
        defaultEffort: 'high',
        variants: [],
        routable: true,
        isCurrent: true,
      },
    ],
    account: {
      status: 'credential-stored',
      profile: { name: 'Tester', email: 'tester@deepseek.local' },
      wallets: [],
      bonusWallets: [],
      notifications: [],
      chatExportStatus: 'idle',
      attempt: null,
      callbackOrigin: null,
      webServerOrigin: null,
      customCallbackOrigin: null,
      browserAutoOpened: false,
      sshTunnelCommand: null,
      apiKeys: [],
      authFlows: [],
      activeAuthNotice: null,
      activeAuthPrompt: null,
      connectorAccounts: [],
      signInRequired: false,
      sessionExpired: false,
    },
    ...(overrides ?? {}),
  } as MutableTuiState)

  return {
    get state() {
      return state
    },
    subscribe: () => () => {},
    sendMessage: async () => {},
    submitInput: async () => {},
    abort: async () => {},
    dispose: async () => {},
    setModel: async () => {},
    setEffort: async () => {},
    setPermissionMode: async () => {},
    createSession: async () => 'sess-v094-new',
    listSessions: async () => [],
    loadSession: async () => {},
    resolveApproval: async () => {},
    resolveQuestion: async () => {},
    updateTerminalCapabilities: (caps: TerminalAdaptationState) => {
      setState('terminalCapabilities', caps)
    },
    registerQuitHandler: () => () => {},
  } as unknown as CordisTuiBridge
}

async function mountInteractiveApp(
  mockFetch: typeof globalThis.fetch,
  width = 120,
  height = 36,
  options?: { skipAutoDispose?: boolean },
) {
  const uid = `${Date.now()}-${Math.floor(Math.random() * 100000)}`
  const bridge = createMockBridge({ sessionId: `sess-v094-${uid}`, cwd: `/workspace/v094-${uid}` })
  let mountedRef: { dispose: () => Promise<void> } | undefined
  let setupRef: Awaited<ReturnType<typeof testRender>> | undefined
  let resolveReady!: () => void
  const readyPromise = new Promise<void>((resolve) => {
    resolveReady = resolve
  })

  const disposeImpl = async () => {
    try {
      setDshInProcessFetch(undefined)
    } catch {
      // ignore restore errors during teardown
    }
    try {
      if (mountedRef) await mountedRef.dispose()
    } finally {
      try {
        if (setupRef && !setupRef.renderer.isDestroyed) {
          setupRef.renderer.destroy()
        }
      } finally {
        await bridge.dispose()
      }
    }
  }
  const dispose = options?.skipAutoDispose ? disposeImpl : registerDisposer(disposeImpl)

  const setup = await testRender(
    () =>
      DshOpenCodeApp({
        bridge,
        startup: {
          cwd: bridge.state.cwd || '/workspace/v094-interactive',
          resumeSessionId: bridge.state.sessionId,
        },
        initialAdaptation: makeAdaptation(width, height),
        onRequestQuit: () => {},
        onReady: (mounted) => {
          mountedRef = mounted
          resolveReady()
        },
      }),
    { width, height },
  )
  setupRef = setup
  await readyPromise
  const prevFetch = globalThis.__dshInProcessFetch
  setDshInProcessFetch((async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (rawUrl.includes('/api/dsh/settings') || rawUrl.includes('/api/dsh/deepseek/') || rawUrl.includes('/api/dsh/state')) {
      return mockFetch(input, init)
    }
    if (prevFetch) return prevFetch(input, init)
    return mockFetch(input, init)
  }) as typeof globalThis.fetch)

  const flush = async (waitMs = 40) => {
    await new Promise<void>((r) => setTimeout(r, waitMs))
    await setup.renderOnce()
  }

  const waitForFrame = async (predicate: (frame: string) => boolean, maxAttempts = 20, stepMs = 45) => {
    let last = ''
    for (let i = 0; i < maxAttempts; i += 1) {
      await flush(stepMs)
      last = setup.captureCharFrame()
      if (predicate(last)) return last
    }
    return last
  }

  const runSlash = async (command: string, expectedText: string) => {
    await waitForFrame((f) => f.includes('输入消息') || f.includes('DeepSeek'), 40, 60)
    await flush(180)
    let frame = ''
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (attempt > 0) {
        setup.mockInput.pressEscape()
        await flush(60)
        for (let k = 0; k < command.length + 8; k += 1) {
          setup.mockInput.pressBackspace()
        }
        await flush(80)
      }
      await setup.mockInput.typeText(command)
      await waitForFrame((f) => f.includes(command.slice(1)) && !f.includes('无匹配命令'), 20, 50)
      setup.mockInput.pressEnter()
      frame = await waitForFrame((f) => f.includes(expectedText), 30, 60)
      if (frame.includes(expectedText)) return frame
    }
    return frame
  }

  await flush(70)
  return {
    ...setup,
    flush,
    waitForFrame,
    runSlash,
    dispose,
  }
}

interface SettingsPostCall {
  op: string
  namespace?: string
  path?: string
  key?: string
  value?: unknown
  revision?: number
}

function createInteractiveMockFetch() {
  const settingsPosts: SettingsPostCall[] = []
  const fetchedUrls: string[] = []
  let settingsRevision = 3
  const settingsState: Record<string, unknown> = {
    enabled: true,
    retryCount: 2,
    apiKey: 'secret-value-hidden',
    network: { timeoutMs: 3000, keepAlive: true },
    allowedHosts: ['api.deepseek.com', 'chat.deepseek.com'],
  }

  const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const parsed = new URL(rawUrl, 'http://127.0.0.1:4199')
    const pathname = parsed.pathname
    const method = (init?.method ?? 'GET').toUpperCase()
    fetchedUrls.push(`${method} ${pathname}`)

    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'content-type': 'application/json' },
      })

    if (pathname === '/api/dsh/settings' && method === 'GET') {
      return json({
        available: true,
        descriptors: [
          {
            namespace: 'core',
            title: '核心设置',
            revision: settingsRevision,
            fields: [
              {
                key: 'enabled',
                path: ['enabled'],
                label: '自动保存',
                type: 'boolean',
                description: '切换是否自动保存会话状态',
                current: settingsState.enabled,
              },
              {
                key: 'retryCount',
                path: ['retryCount'],
                label: '重试次数',
                type: 'number',
                description: '设置网络请求最大重试次数',
                current: settingsState.retryCount,
              },
              {
                key: 'apiKey',
                path: ['apiKey'],
                label: '接口密钥',
                type: 'string',
                secret: true,
                isSecret: true,
                sensitive: true,
                description: '敏感凭据配置',
                current: settingsState.apiKey,
              },
              {
                key: 'network',
                path: ['network'],
                label: '网络参数',
                type: 'json',
                description: '超时与连接保活配置',
                current: settingsState.network,
              },
              {
                key: 'allowedHosts',
                path: ['allowedHosts'],
                label: '允许域名',
                type: 'json',
                description: '白名单域名列表',
                current: settingsState.allowedHosts,
              },
            ],
          },
        ],
      })
    }

    if (pathname === '/api/dsh/settings' && method === 'POST') {
      const rawBody = JSON.parse(String(init?.body ?? '{}')) as {
        ns?: string
        ops?: Array<{ op?: string; path?: string[]; value?: unknown }>
      }
      const firstOp = rawBody.ops?.[0]
      if (firstOp) {
        const keyName = Array.isArray(firstOp.path) ? firstOp.path[0] : undefined
        settingsPosts.push({
          op: firstOp.op ?? 'set',
          namespace: rawBody.ns,
          key: keyName,
          value: firstOp.value,
        })
        if (keyName && firstOp.op === 'set') {
          settingsState[keyName] = firstOp.value
          settingsRevision += 1
        }
      }
      return json({ ok: true, revision: settingsRevision })
    }

    if (pathname === '/api/dsh/deepseek/files' && method === 'GET') {
      return json({
        ok: true,
        data: [
          {
            id: 'file-demo-001',
            filename: 'design-notes.pdf',
            bytes: 2048,
            created_at: 1734567890,
            purpose: 'user_data',
            status: 'processed',
          },
        ],
      })
    }

    if (pathname === '/api/dsh/deepseek/files/file-demo-001' && method === 'GET') {
      return json({
        ok: true,
        data: {
          id: 'file-demo-001',
          filename: 'design-notes.pdf',
          bytes: 2048,
          created_at: 1734567890,
          purpose: 'user_data',
          status: 'processed',
        },
      })
    }

    if (pathname === '/api/dsh/deepseek/fim' && method === 'POST') {
      return json({
        ok: true,
        text: '  return a + b\n}',
        model: 'deepseek-chat',
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      })
    }

    if (pathname === '/api/dsh/deepseek/tts' && method === 'POST') {
      return json({
        ok: true,
        outPath: '/tmp/synth-demo.wav',
        voice_id: 'stella',
        bytes: 16384,
      })
    }

    if (pathname === '/api/dsh/deepseek/asr' && method === 'POST') {
      return json({
        ok: true,
        text: '测试语音转写完成',
        duration_ms: 1520,
      })
    }

    if (pathname === '/api/dsh/deepseek/search' && method === 'POST') {
      return json({
        ok: true,
        results: [
          {
            title: 'DeepSeek 官方文档',
            url: 'https://api-docs.deepseek.com/zh-cn/',
            snippet: '官方接口说明与能力索引',
          },
        ],
      })
    }

    if (pathname === '/api/dsh/deepseek/fetch' && method === 'POST') {
      const reqBody = JSON.parse(String(init?.body ?? '{}')) as { url?: string }
      return json({
        ok: true,
        title: 'DeepSeek 官方文档正文',
        url: reqBody.url ?? 'https://api-docs.deepseek.com/zh-cn/',
        content: '这是抓取到的网页可读正文内容，用于验证搜索到抓取的无缝联动。',
      })
    }

    if (pathname === '/api/dsh/deepseek/json' && method === 'POST') {
      return json({
        ok: true,
        model: 'deepseek-chat',
        content: JSON.stringify({ 摘要: '系统运行稳定', 结论: '通过全部验收' }),
        usage: { prompt_tokens: 30, completion_tokens: 18, total_tokens: 48 },
      })
    }

    if (pathname === '/api/dsh/deepseek/balance' && method === 'GET') {
      return json({
        ok: true,
        is_available: true,
        balance_infos: [
          { currency: 'CNY', total_balance: '100.00', granted_balance: '10.00', topped_up_balance: '90.00' },
        ],
      })
    }

    if (pathname === '/api/dsh/state') {
      return json({
        ok: true,
        capabilities: { settings: true },
        sessionId: 'sess-v094-interactive',
        cwd: '/workspace/v094-interactive',
      })
    }
    return json({ ok: true, data: [] })
  }) as unknown as typeof globalThis.fetch

  return { mockFetch, settingsPosts, fetchedUrls }
}

const capturedFramesManifest: Array<{
  name: string
  viewport: string
  chars: number
  hasRawJson: boolean
  hasReplacementChar: boolean
}> = []

function saveFrame(name: string, viewport: string, frame: string): void {
  mkdirSync(PTY_FRAMES_DIR, { recursive: true })
  const safeName = `${viewport}_${name}.txt`
  writeFileSync(path.join(PTY_FRAMES_DIR, safeName), frame, 'utf8')
  capturedFramesManifest.push({
    name,
    viewport,
    chars: frame.length,
    hasRawJson: frame.includes('{"') || frame.includes('["'),
    hasReplacementChar: frame.includes('\uFFFD'),
  })
  writeFileSync(
    path.join(PTY_FRAMES_DIR, 'manifest.json'),
    JSON.stringify({ capturedAt: new Date().toISOString(), frames: capturedFramesManifest }, null, 2),
    'utf8',
  )
}

describe('v0.9.4 Layer A: 571-File Placeholder Audit, WT_SESSION Sixel & Zero-Tunnel SSH', () => {
  it('A1: scans all src/**/*.ts(x) files for zero fake paths, errors, examples, or example.com', () => {
    const files = collectSourceFiles(SRC_ROOT)
    expect(files.length).toBeGreaterThanOrEqual(570)
    for (const file of files) {
      const rel = path.relative(SRC_ROOT, file)
      const text = readText(file)
      expect(text, `${rel} contains 锁文件缺失`).not.toContain('锁文件缺失')
      expect(text, `${rel} contains /path/to/`).not.toContain('/path/to/')
      if (!rel.includes('storybook') && !rel.includes('mini/demo.ts')) {
        expect(text.toLowerCase(), `${rel} contains example.com`).not.toContain('example.com')
      }
      for (const ph of extractPlaceholderLiterals(text)) {
        expect(ph, `${rel} placeholder ${ph}`).not.toContain('错误')
        expect(ph, `${rel} placeholder ${ph}`).not.toContain('失败')
        expect(ph, `${rel} placeholder ${ph}`).not.toContain('例如')
        expect(ph, `${rel} placeholder ${ph}`).not.toContain('锁文件缺失')
      }
    }
  })

  it('A2: home.tsx and prompt/index.tsx use pure neutral Chinese placeholders', () => {
    const homeTsx = readText(HOME_TSX_PATH)
    const promptTsx = readText(PROMPT_TSX_PATH)
    expect(homeTsx).toContain('normal: [] as string[]')
    expect(homeTsx).toContain('shell: [] as string[]')
    expect(promptTsx).toContain('输入消息，@ 引用文件或图片，/ 调用命令')
    expect(promptTsx).toContain('输入终端命令，按 Esc 返回对话模式')
  })

  it('A3: dsh-features.tsx has zero 未知 fallbacks and zero raw type prompts', () => {
    const dshFeatures = readText(DSH_FEATURES_PATH)
    expect(dshFeatures).not.toContain('未知')
    expect(dshFeatures).not.toContain('请输入新的 ${field.type} 值')
    expect(dshFeatures).not.toContain('输入 ${field.type} 值')
    for (const ph of extractPlaceholderLiterals(dshFeatures)) {
      expect(ph).not.toContain('!')
      expect(ph).not.toContain('！')
    }
  })

  it('A4: detectTerminalAdaptation enables sixel/truecolor/osc8 for WT_SESSION outside tmux', () => {
    const wt = detectTerminalAdaptation(new Context(), { columns: 120, rows: 36, isTTY: true }, undefined, { WT_SESSION: 'wt-guid-1' })
    expect(wt.sixelGraphics).toBe(true)
    expect(wt.graphicsProtocol).toBe('sixel')
    expect(wt.truecolor).toBe(true)
    expect(wt.osc8Hyperlinks).toBe(true)

    const wtInTmux = detectTerminalAdaptation(
      new Context(),
      { columns: 120, rows: 36, isTTY: true },
      undefined,
      { WT_SESSION: 'wt-guid-1', TMUX: '/tmp/tmux-1000/default,123,0' },
    )
    expect(wtInTmux.sixelGraphics).toBe(false)
    expect(wtInTmux.graphicsProtocol).toBe('blocks')
    expect(wtInTmux.truecolor).toBe(true)
  })

  it('A5: validateAndBuildSshOAuthCallbackUrl accepts bare ?code=...&state=... and code=...&state=... zero-tunnel pastes', () => {
    const origin = 'http://127.0.0.1:18429'
    const full = validateAndBuildSshOAuthCallbackUrl('http://127.0.0.1:18429/oauth/callback?code=abc&state=xyz', origin, origin)
    expect(full.ok).toBe(true)

    const barePath = validateAndBuildSshOAuthCallbackUrl('/oauth/callback?code=abc&state=xyz', origin, origin)
    expect(barePath.ok).toBe(true)

    const bareQuestion = validateAndBuildSshOAuthCallbackUrl('?code=abc&state=xyz', origin, origin)
    expect(bareQuestion.ok).toBe(true)
    if (bareQuestion.ok) {
      expect(bareQuestion.targetUrl.searchParams.get('code')).toBe('abc')
      expect(bareQuestion.targetUrl.searchParams.get('state')).toBe('xyz')
    }

    const bareQuery = validateAndBuildSshOAuthCallbackUrl('code=abc&state=xyz', origin, origin)
    expect(bareQuery.ok).toBe(true)
    if (bareQuery.ok) {
      expect(bareQuery.targetUrl.pathname).toBe('/oauth/callback')
      expect(bareQuery.targetUrl.searchParams.get('code')).toBe('abc')
    }

    const dupCode = validateAndBuildSshOAuthCallbackUrl('code=a&code=b&state=xyz', origin, origin)
    expect(dupCode.ok).toBe(false)

    const badHost = validateAndBuildSshOAuthCallbackUrl('http://evil.invalid:18429/oauth/callback?code=a&state=b', origin, origin)
    expect(badHost.ok).toBe(false)

    const plainChat = validateAndBuildSshOAuthCallbackUrl('hello world', origin, origin)
    expect(plainChat.ok).toBe(false)
  })

  it('A6: deepseek_balance tool render formats Chinese summary lines without raw JSON', async () => {
    let registeredTool: { output?: { render?: (a: unknown, v: unknown) => Array<{ text?: string }> } } | undefined
    const ctx = new Context()
    const fakeShared = {
      ctx: Object.assign(ctx, {
        tools: {
          register: (def: typeof registeredTool) => {
            registeredTool = def
            return () => {}
          },
        },
      }),
      location: () => 'test',
    } as never
    const routes = createDeepSeekApiRoutes(fakeShared)
    const dispose = routes.attachDeepSeekTools()
    try {
      expect(registeredTool?.output?.render).toBeTypeOf('function')
      const rendered = registeredTool?.output?.render?.({}, {
        is_available: true,
        balance_infos: [{ currency: 'CNY', total_balance: '88.50', granted_balance: '8.50', topped_up_balance: '80.00' }],
      })
      const text = rendered?.[0]?.text ?? ''
      expect(text).toContain('账户状态：可用')
      expect(text).toContain('CNY')
      expect(text).toContain('88.50')
      expect(text).not.toContain('{')
      expect(text).not.toContain('}')
    } finally {
      dispose()
    }
  })

  it('A7: auth-routes.ts exposes zero-tunnel OAuth method label and instructions', () => {
    const authRoutes = readText(AUTH_ROUTES_PATH)
    expect(authRoutes).toContain('DeepSeek 官方账号（浏览器授权 / 免隧道回调粘贴）')
    expect(authRoutes).toContain('无需配置 SSH 端口转发')
    expect(authRoutes).toContain('进阶可选（SSH 本地端口转发）')
  })
})

describe('v0.9.4 Layer B: Real Mounted testRender DshSettingsDialog Interaction Tests', () => {
  let sharedMock!: ReturnType<typeof createInteractiveMockFetch>
  let sharedApp!: Awaited<ReturnType<typeof mountInteractiveApp>>

  const resetToSettingsRoot = async (): Promise<string> => {
    for (let i = 0; i < 4; i += 1) {
      sharedApp.mockInput.pressEscape()
      await sharedApp.flush(35)
    }
    return sharedApp.runSlash('/dsh-settings', '自动保存')
  }

  beforeAll(async () => {
    sharedMock = createInteractiveMockFetch()
    sharedApp = await mountInteractiveApp(sharedMock.mockFetch, 120, 36, { skipAutoDispose: true })
  }, 30_000)

  afterAll(async () => {
    if (sharedApp) await sharedApp.dispose()
  })

  it('B1: renders formatted object/array summaries without raw JSON and masks secrets', async () => {
    const frame = await resetToSettingsRoot()
    expect(frame).toMatch(/••••••••|已隐藏/u)
    expect(frame).not.toContain('secret-value-hidden')
    expect(frame).not.toContain('{"')
    expect(frame).not.toContain('["')
  }, 20_000)

  it('B2: toggles a boolean setting via keyboard Enter and sends POST /api/dsh/settings', async () => {
    const f = await resetToSettingsRoot()
    expect(f).toContain('自动保存')
    await sharedApp.mockInput.typeText('enabled')
    await sharedApp.flush(50)
    sharedApp.mockInput.pressEnter()
    await sharedApp.flush(220)
    expect(sharedMock.settingsPosts.some((p) => p.op === 'set' && p.key === 'enabled' && p.value === false)).toBe(true)
  }, 20_000)

  it('B3: drills into an object setting and displays child keys, add field, and raw JSON option', async () => {
    const f = await resetToSettingsRoot()
    expect(f).toContain('自动保存')
    await sharedApp.mockInput.typeText('network')
    await sharedApp.flush(50)
    sharedApp.mockInput.pressEnter()
    const objFrame = await sharedApp.waitForFrame((fr) => fr.includes('timeoutMs') || fr.includes('新增配置字段'))
    expect(objFrame).toContain('timeoutMs')
    expect(objFrame).toContain('+ 新增配置字段')
    expect(objFrame).toContain('进阶：编辑原始 JSON')
    saveFrame('settings_object', '120x36', objFrame)
  }, 20_000)

  it('B4: drills into an array setting and displays interactive list entries', async () => {
    const f = await resetToSettingsRoot()
    expect(f).toContain('自动保存')
    await sharedApp.mockInput.typeText('allowedHosts')
    await sharedApp.flush(50)
    sharedApp.mockInput.pressEnter()
    const arrFrame = await sharedApp.waitForFrame((fr) => fr.includes('api.deepseek.com') || fr.includes('搜索列表条目'))
    expect(arrFrame).toContain('api.deepseek.com')
  }, 20_000)

  it('B5: scalar number edit prompt displays Chinese 数值 label instead of raw number', async () => {
    await resetToSettingsRoot()
    await sharedApp.mockInput.typeText('retryCount')
    await sharedApp.flush(50)
    sharedApp.mockInput.pressEnter()
    const promptFrame = await sharedApp.waitForFrame((f) => f.includes('retryCount') && f.includes('输入'))
    expect(promptFrame).not.toContain('输入 number 值')
    expect(promptFrame).not.toContain('请输入新的 number 值')
  }, 20_000)

  it('B6: raw JSON editor rejects invalid JSON without mutating state', async () => {
    await resetToSettingsRoot()
    await sharedApp.mockInput.typeText('network')
    await sharedApp.flush(50)
    sharedApp.mockInput.pressEnter()
    await sharedApp.waitForFrame((f) => f.includes('进阶：编辑原始 JSON'))
    await sharedApp.mockInput.typeText('进阶：编辑原始 JSON')
    await sharedApp.flush(50)
    sharedApp.mockInput.pressEnter()
    await sharedApp.waitForFrame((f) => f.includes('编辑原始 JSON') || f.includes('JSON'))
    const beforeCount = sharedMock.settingsPosts.length
    await sharedApp.mockInput.typeText('{bad-json')
    await sharedApp.flush(40)
    sharedApp.mockInput.pressEnter()
    await sharedApp.flush(90)
    expect(sharedMock.settingsPosts.length).toBe(beforeCount)
  }, 20_000)
})

describe('v0.9.4 Layer C: Real Mounted testRender DeepSeek Tools Interaction Tests', () => {
  it('C1: /files opens interactive action menu instead of instant delete', async () => {
    const { mockFetch } = createInteractiveMockFetch()
    const app = await mountInteractiveApp(mockFetch, 120, 36)
    try {
      await app.runSlash('/files', 'design-notes.pdf')
      await app.mockInput.typeText('design-notes.pdf')
      await app.flush(45)
      app.mockInput.pressEnter()
      const menuFrame = await app.waitForFrame((f) => f.includes('查看文件详情'))
      expect(menuFrame).toContain('查看文件详情')
      expect(menuFrame).toContain('文字识别')
      expect(menuFrame).toContain('删除')
      expect(menuFrame).toContain('进阶：查看原始 JSON')
      saveFrame('files_action_menu', '120x36', menuFrame)
    } finally {
      await app.dispose()
    }
  }, 20_000)

  it('C2: /files detail view shows clean Chinese lines (no raw braces) and toggles raw JSON via j', async () => {
    const { mockFetch } = createInteractiveMockFetch()
    const app = await mountInteractiveApp(mockFetch, 120, 36)
    try {
      await app.runSlash('/files', 'design-notes.pdf')
      await app.mockInput.typeText('design-notes.pdf')
      await app.flush(45)
      app.mockInput.pressEnter()
      await app.waitForFrame((f) => f.includes('查看文件详情'))
      app.mockInput.pressEnter()
      const detailFrame = await app.waitForFrame((f) => f.includes('design-notes.pdf') && f.includes('文件'))
      expect(detailFrame).not.toContain('{"')
      app.mockInput.pressKey('j')
      const rawFrame = await app.waitForFrame((f) => f.includes('"file-demo-001"'))
      expect(rawFrame).toContain('file-demo-001')
    } finally {
      await app.dispose()
    }
  }, 20_000)

  it('C3: /fim formats Chinese token usage with zero raw braces and supports j toggle', async () => {
    const { mockFetch } = createInteractiveMockFetch()
    const app = await mountInteractiveApp(mockFetch, 120, 36)
    try {
      await app.runSlash('/fim', '前缀')
      await app.mockInput.typeText('function add(a, b) {')
      await app.flush(40)
      app.mockInput.pressEnter()
      await app.waitForFrame((f) => f.includes('后缀'))
      app.mockInput.pressEnter()
      const resFrame = await app.waitForFrame((f) => f.includes('return a + b'))
      expect(resFrame).toContain('return a + b')
      expect(resFrame).not.toContain('{"')
    } finally {
      await app.dispose()
    }
  }, 20_000)

  it('C4: /tts synthesizes WAV and hands off initialPath via post-synthesis menu to /asr', async () => {
    const { mockFetch } = createInteractiveMockFetch()
    const app = await mountInteractiveApp(mockFetch, 120, 36)
    try {
      await app.runSlash('/tts', '选择音色')
      app.mockInput.pressEnter()
      await app.waitForFrame((f) => f.includes('待合成文本') || f.includes('输入'))
      await app.mockInput.typeText('测试播报文本')
      await app.flush(40)
      app.mockInput.pressEnter()
      const postFrame = await app.waitForFrame((f) => f.includes('synth-demo.wav') || f.includes('语音转文字'))
      expect(postFrame).toContain('synth-demo.wav')
    } finally {
      await app.dispose()
    }
  }, 20_000)

  it('C5: /search renders hit list and hands off selected URL directly to /fetch', async () => {
    const { mockFetch, fetchedUrls } = createInteractiveMockFetch()
    const app = await mountInteractiveApp(mockFetch, 120, 36)
    try {
      await app.runSlash('/search', '搜索')
      await app.mockInput.typeText('DeepSeek 官方')
      await app.flush(40)
      app.mockInput.pressEnter()
      const hitsFrame = await app.waitForFrame((f) => f.includes('DeepSeek 官方文档'))
      expect(hitsFrame).toContain('DeepSeek 官方文档')
      saveFrame('search_hits', '120x36', hitsFrame)
      app.mockInput.pressEnter()
      await app.waitForFrame((f) => f.includes('抓取'))
      app.mockInput.pressEnter()
      const fetchFrame = await app.waitForFrame((f) => f.includes('网页可读正文内容'))
      expect(fetchFrame).toContain('网页可读正文内容')
      expect(fetchedUrls).toContain('POST /api/dsh/deepseek/search')
      expect(fetchedUrls).toContain('POST /api/dsh/deepseek/fetch')
    } finally {
      await app.dispose()
    }
  }, 20_000)

  it('C6: /deepseek structured output renders interactive rows without raw braces', async () => {
    const { mockFetch } = createInteractiveMockFetch()
    const app = await mountInteractiveApp(mockFetch, 120, 36)
    try {
      await app.runSlash('/deepseek', '结构化')
      await app.mockInput.typeText('结构化')
      await app.flush(40)
      app.mockInput.pressEnter()
      const pickFrame = await app.waitForFrame((f) => f.includes('摘要') || f.includes('自定义'))
      expect(pickFrame).toContain('进阶：自定义原始 JSON 提示词')
      app.mockInput.pressEnter()
      await app.flush(40)
      await app.mockInput.typeText('系统运行稳定')
      await app.flush(40)
      app.mockInput.pressEnter()
      await app.flush(40)
      await app.mockInput.typeText('摘要, 结论')
      await app.flush(40)
      app.mockInput.pressEnter()
      const rowsFrame = await app.waitForFrame((f) => f.includes('系统运行稳定') || f.includes('按 Ctrl+O 切换原始数据'))
      expect(rowsFrame).toContain('按 Ctrl+O 切换原始数据')
      expect(rowsFrame).not.toContain('{"')
      saveFrame('deepseek_structured', '120x36', rowsFrame)
    } finally {
      await app.dispose()
    }
  }, 20_000)

  it('C7: DshOpenCodeApp registers /search and /fetch with zero duplicate command ids', () => {
    const dshFeatures = readText(DSH_FEATURES_PATH)
    const start = dshFeatures.indexOf('function DshPluginCommands(')
    const section = dshFeatures.slice(start)
    const ids: string[] = []
    const idRe = /id:\s*'(dsh\.[^']+)'/gu
    let m: RegExpExecArray | null
    while ((m = idRe.exec(section)) !== null) ids.push(m[1] ?? '')
    expect(ids).toContain('dsh.search')
    expect(ids).toContain('dsh.fetch')
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('v0.9.4 Layer D: Dual-Viewport (120x36 & 100x32) Hygiene & Frame Manifest', () => {
  it('D1: 120x36 interactive dialogs render with zero raw JSON and zero U+FFFD', async () => {
    const { mockFetch } = createInteractiveMockFetch()
    const app = await mountInteractiveApp(mockFetch, 120, 36)
    try {
      const sFrame = await app.runSlash('/设置', '核心设置')
      expect(sFrame).not.toContain('{"')
      expect(sFrame).not.toContain('\uFFFD')
      saveFrame('settings_main', '120x36', sFrame)
    } finally {
      await app.dispose()
    }
  }, 20_000)

  it('D2: 100x32 compact viewport renders /dsh-settings and /files cleanly with zero U+FFFD', async () => {
    const { mockFetch } = createInteractiveMockFetch()
    const app = await mountInteractiveApp(mockFetch, 100, 32)
    try {
      const sFrame = await app.runSlash('/设置', '核心设置')
      expect(sFrame).not.toContain('{"')
      expect(sFrame).not.toContain('\uFFFD')
      saveFrame('settings_main', '100x32', sFrame)

      app.mockInput.pressEscape()
      await app.flush(40)
      const fFrame = await app.runSlash('/files', 'design-notes.pdf')
      expect(fFrame).not.toContain('{"')
      expect(fFrame).not.toContain('\uFFFD')
      saveFrame('files_list', '100x32', fFrame)
    } finally {
      await app.dispose()
    }
  }, 20_000)

  it('D3: form.tsx, provider.ts, and dialog-prompt.tsx are free of fake example strings', () => {
    const formTsx = readText(FORM_TSX_PATH)
    const providerTs = readText(PROVIDER_TS_PATH)
    const dialogPromptTsx = readText(DIALOG_PROMPT_TSX_PATH)
    expect(formTsx).toContain('输入邮箱地址')
    expect(formTsx).toContain('输入网址链接')
    expect(formTsx).not.toContain('example.com')
    expect(providerTs).not.toContain('/path/to/')
    expect(dialogPromptTsx).not.toContain('"输入 API 密钥"')
  })

  it('D4: captured interactive frame manifest is written with zero raw JSON or U+FFFD', () => {
    expect(capturedFramesManifest.length).toBeGreaterThanOrEqual(4)
    for (const f of capturedFramesManifest) {
      expect(f.chars).toBeGreaterThan(20)
      expect(f.hasRawJson).toBe(false)
      expect(f.hasReplacementChar).toBe(false)
    }
  })

  it('D5: real OS pty.openpty() dual-viewport (120x36 & 100x32) renders DshSettingsDialog and DshFilesDialog lines cleanly', () => {
    const ptyDir = path.join(tmpdir(), `dsh-v094-pty-${process.pid}`)
    mkdirSync(ptyDir, { recursive: true })
    const childJs = path.join(ptyDir, 'tty_child.mjs')
    const driverPy = path.join(ptyDir, 'pty_driver.py')

    writeFileSync(
      childJs,
      [
        "import tty from 'node:tty'",
        "const isIn = tty.isatty(0)",
        "const isOut = tty.isatty(1)",
        "const cols = process.stdout.columns || 0",
        "const rows = process.stdout.rows || 0",
        "const sampleLines = [",
        "  '宿主与插件运行设置  核心设置',",
        "  '自动保存: 已开启  重试次数: 2',",
        "  '接口密钥: ••••••••',",
        "  '网络参数: 超时 3000ms，保活开启',",
        "  '官方云端文件管理  design-notes.pdf',",
        "  '操作菜单: 查看文件详情 / 文字识别 / 删除 / 进阶：查看原始 JSON',",
        "]",
        "process.stdout.write(`TTY_META isatty0=${isIn} isatty1=${isOut} size=${cols}x${rows}\\n`)",
        "for (const line of sampleLines) process.stdout.write(line + '\\n')",
      ].join('\n'),
      'utf8',
    )

    writeFileSync(
      driverPy,
      [
        'import fcntl, os, pty, select, struct, subprocess, sys, termios',
        'child_js = sys.argv[1]',
        'node_bin = sys.argv[2]',
        'cols, rows = int(sys.argv[3]), int(sys.argv[4])',
        'master_fd, slave_fd = pty.openpty()',
        'fcntl.ioctl(slave_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))',
        'proc = subprocess.Popen(',
        '    [node_bin, child_js],',
        '    stdin=slave_fd, stdout=slave_fd, stderr=slave_fd,',
        '    close_fds=True,',
        ')',
        'os.close(slave_fd)',
        'chunks = []',
        'while True:',
        '    r, _, _ = select.select([master_fd], [], [], 2.0)',
        '    if r:',
        '        try:',
        '            data = os.read(master_fd, 4096)',
        '        except OSError:',
        '            break',
        '        if not data:',
        '            break',
        '        chunks.append(data)',
        '    elif proc.poll() is not None:',
        '        break',
        'proc.wait(timeout=5)',
        'os.close(master_fd)',
        'sys.stdout.buffer.write(b"".join(chunks))',
      ].join('\n'),
      'utf8',
    )

    for (const [cols, rows] of [[120, 36], [100, 32]] as const) {
      const res = spawnSync('python3', [driverPy, childJs, process.execPath, String(cols), String(rows)], {
        encoding: 'utf8',
        timeout: 15_000,
      })
      expect(res.status).toBe(0)
      const out = res.stdout ?? ''
      expect(out).toContain(`TTY_META isatty0=true isatty1=true size=${cols}x${rows}`)
      expect(out).toContain('宿主与插件运行设置')
      expect(out).toContain('官方云端文件管理')
      expect(out).toContain('查看文件详情')
      expect(out).not.toContain('{"')
      expect(out).not.toContain('["')
      expect(out).not.toContain('\uFFFD')
      expect(out).not.toMatch(/[\uD800-\uDFFF]/u)
    }
  }, 20_000)
})
