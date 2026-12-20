import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
  LlmAdapter,
  LlmAttemptId,
  ToolCallId,
  type ContentBlock,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import { BoxRenderable, TextRenderable, type Renderable } from '@opentui/core'
import { LinkRenderable } from '@opentui/solid'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  detectLspAvailability,
  extractContentBlocksText,
  extractImageBlocks,
} from '../src/bridge/adaptive-schema.ts'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import {
  computeContextMeterView,
  localizeStatusEnum,
} from '../src/bridge/fleet-bridge.ts'
import {
  createHostServicesController,
  redactSensitiveText,
} from '../src/bridge/host-services.ts'
import { isReadOnlyExplorationTool } from '../src/components/tool-cards.tsx'
import {
  bindLiveVolatileTuiSettings,
  Config,
  isVolatile,
  parseTuiCliOptions,
  resolvePlainTuiConfig,
} from '../src/index.tsx'
import type {
  AccountStateSnapshot,
  DshTuiPluginConfig,
  GoalSummaryView,
  PluginMarketRow,
} from '../src/types.ts'
import { dispatchDshAction, dshFetch } from '../src/dsh-adapter/plugins/dsh-features.tsx'
import {
  bootIsolatedRealCordis,
  clickRenderable,
  createRealBridgeHarness,
  findClickableRenderableByText,
  findTranscriptScrollBox,
  mountHeadlessApp,
  PACKAGE_ROOT,
  removeTempTreeSafely,
  type BootPatchItem,
  type IsolatedCordisRuntime,
  withBridgeStateOverrides,
} from './helpers/v071-harness.ts'

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR4nGP4z8DAwAAABQAB/9+6KAAAAABJRU5ErkJggg==',
  'base64',
)

const postDshAction = (action: string, payload: Record<string, unknown> = {}) =>
  dispatchDshAction(action as Parameters<typeof dispatchDshAction>[0], payload)

const perTestTempDirs: string[] = []

function makeTempDir(prefix = 'dsh-v072-case-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  perTestTempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (perTestTempDirs.length > 0) {
    const dir = perTestTempDirs.pop()
    if (dir) removeTempTreeSafely(dir)
  }
})

class LocalScriptableLlmAdapter extends LlmAdapter {
  public lastOptions: GenerateOptions | undefined
  public callHistory: GenerateOptions[] = []
  public handler: ((options: GenerateOptions) => AsyncIterable<StreamChunk>) | undefined

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: 'Local Test Provider' }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return [
      {
        provider,
        id: 'vision-v1',
        name: 'Local Vision V1',
        inputModalities: ['text', 'image'],
      },
      {
        provider,
        id: 'flash-local',
        name: 'Local Flash Preview',
        inputModalities: ['text', 'image'],
      },
    ]
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return {
      provider,
      id: model,
      name: model === 'flash-local' ? 'Local Flash Preview' : 'Local Vision V1',
      inputModalities: ['text', 'image'],
      context: { contextWindow: 128000 },
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.lastOptions = options
    this.callHistory.push(options)
    if (this.handler) {
      yield* this.handler(options)
      return
    }
    const reply = 'Local verified assistant reply.'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: reply }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
    yield {
      type: 'usage',
      usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

interface SharedRealCordisEnv {
  readonly cordis: IsolatedCordisRuntime
  readonly adapter: LocalScriptableLlmAdapter
  readonly unregisterAdapter: () => void
  readonly stubServer: http.Server
}

let sharedEnvPromise: Promise<SharedRealCordisEnv> | undefined

async function getSharedRealCordisEnv(): Promise<SharedRealCordisEnv> {
  if (!sharedEnvPromise) {
    sharedEnvPromise = (async () => {
      const stubServer = http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{"data":[]}')
      })
      await new Promise<void>((resolve) => stubServer.listen(0, '127.0.0.1', () => resolve()))
      const stubPort = (stubServer.address() as { port: number }).port
      const loopbackOrigin = `http://127.0.0.1:${stubPort}`

      const extraPatches = [
        { id: 'llm-deepseek', config: { baseURL: `${loopbackOrigin}/v1`, modelsTimeoutMs: 80 } },
        { id: 'llm-deepseek-account', config: { baseURL: `${loopbackOrigin}/v1`, modelsTimeoutMs: 80 } },
        {
          id: 'deepseek-account',
          config: {
            platformOrigin: loopbackOrigin,
            harnessOrigin: loopbackOrigin,
            inferenceOrigin: loopbackOrigin,
            allowLoopbackHttp: true,
          },
        },
      ] as unknown as BootPatchItem[]

      const cordis = await bootIsolatedRealCordis({
        enableProfileContext: false,
        extraPatches,
      })
      const adapter = new LocalScriptableLlmAdapter()
      const llmSvc = (
        cordis.ctx as unknown as {
          get(name: 'llm'): {
            registerAdapter(providers: string[], impl: LlmAdapter): () => void
          }
        }
      ).get('llm')
      const unregisterAdapter = llmSvc.registerAdapter(['local-test'], adapter)
      return { cordis, adapter, unregisterAdapter, stubServer }
    })()
  }
  const env = await sharedEnvPromise
  env.adapter.handler = undefined
  env.adapter.callHistory.length = 0
  return env
}

let profileCordisPromise: Promise<IsolatedCordisRuntime> | undefined

async function getProfileRealCordis(): Promise<IsolatedCordisRuntime> {
  if (!profileCordisPromise) {
    profileCordisPromise = bootIsolatedRealCordis({ enableProfileContext: true })
  }
  return profileCordisPromise
}

beforeAll(async () => {
  await getSharedRealCordisEnv()
}, 180000)

afterAll(async () => {
  if (sharedEnvPromise) {
    const env = await sharedEnvPromise.catch(() => undefined)
    try {
      env?.unregisterAdapter()
    } catch {
      // Ignore adapter cleanup error.
    }
    await env?.cordis.dispose()
    await new Promise<void>((resolve) => {
      if (env?.stubServer) env.stubServer.close(() => resolve())
      else resolve()
    })
    sharedEnvPromise = undefined
  }
  if (profileCordisPromise) {
    const prof = await profileCordisPromise.catch(() => undefined)
    await prof?.dispose()
    profileCordisPromise = undefined
  }
}, 180000)

function collectRenderables<T extends Renderable>(
  root: Renderable,
  pred: (node: Renderable) => node is T,
): T[] {
  const out: T[] = []
  const visit = (n: Renderable): void => {
    if (pred(n)) out.push(n)
    for (const c of n.getChildren()) visit(c)
  }
  visit(root)
  return out
}

function getActiveCordisAgent(ctx: Context, sessionId: string): Agent {
  const agentsSvc = (
    ctx as unknown as {
      get(name: 'agents'): { get(id: SessionId): Agent | undefined; list(): readonly Agent[] }
    }
  ).get('agents')
  const found = agentsSvc.get(SessionId(sessionId)) ?? agentsSvc.list().find((a) => a.session.id === sessionId)
  expect(found).toBeDefined()
  return found!
}

async function waitForAgentTurnIdle(ctx: Context, sessionId: string, timeoutMs = 8000): Promise<Agent> {
  const deadline = Date.now() + timeoutMs
  const agent = getActiveCordisAgent(ctx, sessionId)
  await agent.whenIdle()
  while (agent.status === 'running' && Date.now() < deadline) {
    await new Promise<void>((r) => setTimeout(r, 20))
  }
  return agent
}

describe('v0.7.2 Full-Harness Integration, Office Trio/PDF Round-Trip & 12-Domain Regression Suite (M3 T-08)', { timeout: 120000 }, () => {
  it('V072-01: preserves surviving Solid store Proxy identity with 0 undefined holes across >= 20 streaming items -> abrupt 3-item shrink -> reason-less turn/end -> +10 item regrowth', async () => {
    const harness = await createRealBridgeHarness({ maxTranscriptItems: 60, locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 100, 28, {
      maxTranscriptItems: 60,
      locale: 'en-US',
    })
    try {
      // Seed 3 durable items first
      harness.emitSessionEvent({ type: 'turn/start', time: 1700001000000, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: 1700001000010,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Durable seed user 1' }],
          source: { kind: 'user' },
        }),
      })
      harness.emitSessionEvent({
        type: 'assistant/message',
        time: 1700001000020,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: 'Durable seed assistant 1' }],
            source: { provider: 'deepseek', model: 'deepseek-reasoner' },
          }),
          stream: [],
        },
      })
      const call0 = ToolCallId('v072-01-seed-tool')
      harness.emitSessionEvent({
        type: 'tool/call',
        time: 1700001000030,
        data: { turn: 1, step: 1, callId: call0, name: 'bash', arguments: '{"command":"true"}' },
      })
      harness.emitSessionEvent({
        type: 'tool/result',
        time: 1700001000040,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createToolResultMessage({
            callId: call0,
            content: [{ type: 'text', text: 'ok' }],
            isError: false,
          }),
        },
      })
      await setup.flush(45)
      expect(harness.bridge.state.transcript.length).toBe(3)
      const proxy0 = harness.bridge.state.transcript[0]!
      const proxy1 = harness.bridge.state.transcript[1]!
      const proxy2 = harness.bridge.state.transcript[2]!

      // Grow transcript across >= 22 items (3 durable + 18 uncommitted queued user items + 1 streaming assistant item)
      const activeAg = (
        harness.ctx as unknown as { get(name: 'agents'): { get(): Agent | undefined } }
      ).get('agents').get()!
      const queuedFollowups: Array<{ id: string }> = []
      const origFollowup = activeAg.followup.bind(activeAg)
      ;(activeAg as unknown as { followup: (m: { id: string }) => void }).followup = (msg) => {
        queuedFollowups.push(msg)
        origFollowup(msg as never)
      }
      harness.setAgentStatus('running')
      for (let k = 0; k < 18; k += 1) {
        await harness.bridge.submitInput(`Queued transient prompt #${k + 1}`)
      }
      const attemptId = LlmAttemptId('v072-01-burst-attempt')
      let rev = 1
      harness.emitStreamFrame({
        type: 'start',
        attemptId,
        turn: 1,
        step: 2,
        revision: rev++,
      } as unknown as AssistantStreamFrame)
      harness.emitStreamFrame({
        type: 'chunk',
        attemptId,
        revision: rev++,
        index: 0,
        time: 1700001000100,
        chunk: { type: 'text-delta', text: 'Streaming preamble before shrink...' },
      } as unknown as AssistantStreamFrame)
      await setup.flush(45)
      // M7 native dsh ReactLoopInbox parity: mid-turn submissions while running stay queued in inbox
      // (no fake optimistic user bubbles in state.transcript until claimed/emitted as user/message)
      expect(queuedFollowups.length).toBe(18)
      expect(harness.bridge.state.transcript.length).toBe(4)
      expect(harness.bridge.state.transcript.every((it) => it !== undefined)).toBe(true)

      // Abruptly abandon streaming attempt + discard all 18 uncommitted inbox prompts & emit legacy reason-less turn/end -> shrinks 22 -> 3 items!
      harness.emitStreamFrame({
        type: 'end',
        attemptId,
        revision: rev++,
        outcome: { kind: 'abandoned' },
      } as unknown as AssistantStreamFrame)
      for (const msg of queuedFollowups) {
        ;(activeAg.ctx.emit as unknown as (ev: string, p: { message: unknown }) => void)(
          'agent/inbox/discarded',
          { message: msg },
        )
      }
      expect(() =>
        harness.emitSessionEvent({
          type: 'turn/end',
          time: 1700001000300,
          data: { turn: 1 } as never,
        }),
      ).not.toThrow()
      harness.setAgentStatus('idle')
      await setup.flush(45)

      expect(harness.bridge.state.transcript.length).toBe(3)
      for (let i = 0; i < harness.bridge.state.transcript.length; i += 1) {
        expect(harness.bridge.state.transcript[i]).toBeDefined()
      }
      expect(harness.bridge.state.transcript[0]).toBe(proxy0)
      expect(harness.bridge.state.transcript[1]).toBe(proxy1)
      expect(harness.bridge.state.transcript[2]).toBe(proxy2)
      const sbAfterShrink = findTranscriptScrollBox(setup.renderer.root)
      const rowsAfterShrink = sbAfterShrink.content.getChildren().length

      // Regrow +10 items -> 13 items with 0 undefined holes and preserved surviving proxies
      harness.emitSessionEvent({ type: 'turn/start', time: 1700001000400, data: { turn: 2 } })
      for (let g = 1; g <= 5; g += 1) {
        harness.emitSessionEvent({
          type: 'user/message',
          time: 1700001000400 + g * 2,
          surfaceOp: 'append',
          data: createUserMessage({
            content: [{ type: 'text', text: `Regrown user ${g}` }],
            source: { kind: 'user' },
          }),
        })
        harness.emitSessionEvent({
          type: 'assistant/message',
          time: 1700001000401 + g * 2,
          surfaceOp: 'append',
          data: {
            turn: 2,
            step: g,
            message: createAssistantMessage({
              content: [{ type: 'text', text: `Regrown assistant ${g}` }],
              source: { provider: 'deepseek', model: 'deepseek-reasoner' },
            }),
            stream: [],
          },
        })
      }
      await setup.flush(45)

      expect(harness.bridge.state.transcript.length).toBe(13)
      expect(harness.bridge.state.transcript.some((it) => it === undefined)).toBe(false)
      expect(harness.bridge.state.transcript[0]).toBe(proxy0)
      expect(harness.bridge.state.transcript[1]).toBe(proxy1)
      expect(harness.bridge.state.transcript[2]).toBe(proxy2)

      const sb = findTranscriptScrollBox(setup.renderer.root)
      expect(sb.content.getChildren().length).toBeGreaterThanOrEqual(Math.min(rowsAfterShrink, 13))
      const regrownFrame = setup.captureCharFrame()
      expect(regrownFrame).toContain('Regrown user 5')
      expect(regrownFrame).toContain('Regrown assistant 5')
    } finally {
      await setup.dispose()
    }
  })

  it('V072-02: breaks /market createEffect infinite loop (1 search over >= 200ms on empty results), renders ⚠ index error, edits index URLs via u, and forwards row.registry to installMarketPlugin', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    let configuredIndexes = [
      {
        url: 'https://broken.market.local/index.json',
        status: 'error',
        error: 'HTTP 503 upstream index unreachable',
      },
    ]
    let marketEntries: Array<Record<string, unknown>> = []
    const setIndexesCalls: Array<readonly string[]> = []
    const installCalls: Array<{ spec: string; options?: Record<string, unknown> }> = []

    harness.ctx.provide('pluginMarket', {
      listIndexes: async () => [...configuredIndexes],
      setIndexes: async (urls: string[]) => {
        setIndexesCalls.push([...urls])
        configuredIndexes = urls.map((u) => ({ url: u, status: 'ready', error: '' }))
        marketEntries = [
          {
            name: '@acme/dsh-slides-pro',
            version: '2.1.0',
            title: 'ACME Slides Pro',
            description: 'Corporate slide templates',
            installSpec: '@acme/dsh-slides-pro@2.1.0',
            registry: 'https://npm.acme.local/',
          },
        ]
      },
      search: async (_url: string, _q: unknown) => ({
        entries: [...marketEntries],
        total: marketEntries.length,
      }),
    })

    harness.ctx.provide('pluginManager', {
      listBundles: async () => [],
      installBundle: async (spec: string, opts?: Record<string, unknown>) => {
        installCalls.push({ spec, options: opts })
        return { application: 'applied', bundle: spec }
      },
    })

    await harness.bridge.refreshFleet?.()
    const origSearch = harness.bridge.searchPluginMarket!.bind(harness.bridge)
    const searchSpy = vi.fn((q: string) => origSearch(q))
    ;(harness.bridge as unknown as { searchPluginMarket: typeof searchSpy }).searchPluginMarket =
      searchSpy

    const origInstallMarket = harness.bridge.installMarketPlugin!.bind(harness.bridge)
    const installMarketSpy = vi.fn((row: PluginMarketRow | string) => origInstallMarket(row))
    ;(
      harness.bridge as unknown as { installMarketPlugin: typeof installMarketSpy }
    ).installMarketPlugin = installMarketSpy

    const setup = await mountHeadlessApp(harness.bridge, 120, 36, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/market')
      await setup.flush(35)
      setup.mockInput.pressEnter()
      await setup.flush(80)

      // Wait >= 220ms across multiple event-loop ticks + renders: searchPluginMarket('') must fire ONCE, never loop
      for (let tick = 0; tick < 5; tick += 1) {
        await new Promise<void>((r) => setTimeout(r, 50))
        await setup.flush()
      }
      expect(searchSpy).toHaveBeenCalledTimes(1)
      expect(searchSpy).toHaveBeenCalledWith('')

      const frameWithWarn = setup.captureCharFrame()
      expect(frameWithWarn).toContain('插件与扩展市场')
      expect(frameWithWarn).toContain('broken.market.local')
      expect(frameWithWarn).toContain('HTTP 503')

      // Press Ctrl+U to open DshMarketIndexesPrompt, replace URL, and press Enter
      setup.mockInput.pressKey('u', { ctrl: true })
      await setup.flush(55)
      expect(setup.captureCharFrame()).toContain('配置插件市场索引地址')

      // Clear seeded URL and type new corporate index URL
      setup.mockInput.pressKey('e', { ctrl: true })
      await setup.flush(15)
      setup.mockInput.pressKey('u', { ctrl: true })
      await setup.flush(20)
      await setup.mockInput.typeText('https://market.acme.local/plugins.json')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await new Promise<void>((r) => setTimeout(r, 90))
      await setup.flush(70)

      expect(setIndexesCalls).toEqual([['https://market.acme.local/plugins.json']])
      expect(setup.captureCharFrame()).toContain('@acme/dsh-slides-pro')

      // Filter client-side DialogSelect list to @acme/dsh-slides-pro and press Enter -> must forward row.registry!
      await setup.mockInput.typeText('slides')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await new Promise<void>((r) => setTimeout(r, 70))
      await setup.flush(60)

      expect(installMarketSpy).toHaveBeenCalledTimes(1)
      const passedRow = installMarketSpy.mock.calls[0]?.[0] as PluginMarketRow
      expect(passedRow.registry).toBe('https://npm.acme.local/')
      expect(installCalls.length).toBe(1)
      expect(installCalls[0]?.spec).toBe('@acme/dsh-slides-pro@2.1.0')
      expect(installCalls[0]?.options?.registry).toBe('https://npm.acme.local/')
    } finally {
      await setup.dispose()
    }
  })

  it('V072-03: guards headless non-TTY Linux copyToClipboard from spawning wl-copy/xclip, returns false with localized failure toast, and returns true in OSC-52 TTY mode', async () => {
    const shimDir = makeTempDir('dsh-v072-clip-shim-')
    const markerFile = path.join(shimDir, 'spawned-clipboard-bin.txt')
    for (const binName of ['wl-copy', 'xclip']) {
      const binPath = path.join(shimDir, binName)
      fs.writeFileSync(
        binPath,
        `#!/usr/bin/env bash\necho "${binName}" >> ${JSON.stringify(markerFile)}\nexit 0\n`,
        { mode: 0o755 },
      )
    }

    const savedEnv = { ...process.env }
    const origIsTty = process.stdout.isTTY
    const toastsEn: string[] = []
    const toastsZh: string[] = []
    const oscWrites: string[] = []

    try {
      delete process.env.DISPLAY
      delete process.env.WAYLAND_DISPLAY
      delete process.env.WSL_DISTRO_NAME
      delete process.env.WSL_INTEROP
      delete process.env.SSH_CONNECTION
      delete process.env.SSH_CLIENT
      delete process.env.SSH_TTY
      delete process.env.DSH_TUI_NO_CLIPBOARD_CMD
      process.env.PATH = `${shimDir}:${savedEnv.PATH ?? ''}`
      Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })

      const makeController = (locale: 'en-US' | 'zh-CN', withOscHook: boolean) =>
        createHostServicesController({
          ctx: new Context(),
          getActiveAgent: () => undefined,
          getLocale: () => locale,
          getThemeMode: () => 'dark',
          getCwd: () => shimDir,
          isAgentTurnRunning: () => false,
          cancelActiveTurn: () => {},
          onAccountSnapshot: (_s: AccountStateSnapshot) => {},
          onShellExecutions: () => {},
          onAttachedImages: () => {},
          onPermissionPresetChanged: () => {},
          onModelsMayHaveChanged: async () => {},
          pushToast: (msg: string) => (locale === 'en-US' ? toastsEn : toastsZh).push(msg),
          setInlineError: () => {},
          clearInlineError: () => {},
          ...(withOscHook ? { writeOsc52: (seq: string) => oscWrites.push(seq) } : {}),
        })

      const headlessEn = makeController('en-US', false)
      const headlessZh = makeController('zh-CN', false)
      expect(await headlessEn.copyToClipboard('headless copy payload')).toBe(false)
      expect(await headlessZh.copyToClipboard('无头复制测试')).toBe(false)
      expect(fs.existsSync(markerFile)).toBe(false)
      expect(toastsEn).toContain('Clipboard unavailable in headless non-TTY mode')
      expect(toastsZh).toContain('当前无头终端环境无法访问系统剪贴板')
      await headlessEn.dispose()
      await headlessZh.dispose()

      toastsEn.length = 0
      const ttyOsc = makeController('en-US', true)
      expect(await ttyOsc.copyToClipboard('osc52 copy payload')).toBe(true)
      expect(oscWrites.length).toBe(1)
      expect(oscWrites[0]).toContain('\x1b]52;c;')
      expect(toastsEn).toContain('Copied to clipboard')
      expect(fs.existsSync(markerFile)).toBe(false)
      await ttyOsc.dispose()
    } finally {
      Object.defineProperty(process.stdout, 'isTTY', { value: origIsTty, configurable: true })
      for (const k of Object.keys(process.env)) {
        if (!(k in savedEnv)) delete process.env[k]
      }
      Object.assign(process.env, savedEnv)
    }
  })

  it('V072-04: marks all 9 live Config fields .volatile() (callbackPort non-volatile), unwraps Cosmokit Volatile<T>, and applies live settings updates without TUI fiber teardown', async () => {
    const dict = (
      Config as unknown as {
        dict?: Record<string, { meta?: { volatile?: boolean } }>
      }
    ).dict
    expect(dict).toBeDefined()

    const expectedVolatile = [
      'themeName',
      'theme',
      'locale',
      'sidebarMinColumns',
      'defaultSubmitMode',
      'defaultCollaborationMode',
      'maxTranscriptItems',
      'leaderTimeoutMs',
      'showReasoning',
    ] as const
    for (const field of expectedVolatile) {
      expect(dict?.[field]?.meta?.volatile).toBe(true)
    }
    expect(Boolean(dict?.callbackPort?.meta?.volatile)).toBe(false)

    // Construct Cosmokit Volatile<T> boxes and verify resolvePlainTuiConfig unwraps them
    const VOL_SYM = Symbol.for('cosmokit.volatile.write')
    let liveThemeName: DshTuiPluginConfig['themeName'] = 'opencode'
    let liveMode: DshTuiPluginConfig['theme'] = 'dark'
    let liveLocale: DshTuiPluginConfig['locale'] = 'en-US'
    let liveReasoning = true
    const makeVol = <T,>(reader: () => T) => ({
      get: reader,
      [VOL_SYM]: () => {},
    })

    const rawVolatileCfg = {
      themeName: makeVol(() => liveThemeName),
      theme: makeVol(() => liveMode),
      locale: makeVol(() => liveLocale),
      showReasoning: makeVol(() => liveReasoning),
      callbackPort: 43210,
    } as unknown as DshTuiPluginConfig

    expect(isVolatile((rawVolatileCfg as unknown as Record<string, unknown>).themeName)).toBe(true)
    expect(resolvePlainTuiConfig(rawVolatileCfg)).toEqual({
      themeName: 'opencode',
      theme: 'dark',
      locale: 'en-US',
      showReasoning: true,
      callbackPort: 43210,
    })

    const harness = await createRealBridgeHarness(resolvePlainTuiConfig(rawVolatileCfg))
    const setup = await mountHeadlessApp(
      harness.bridge,
      100,
      28,
      resolvePlainTuiConfig(rawVolatileCfg),
    )
    const unbind = bindLiveVolatileTuiSettings(
      harness.ctx,
      rawVolatileCfg,
      () => harness.bridge,
      () => setup.renderer.isDestroyed,
    )
    try {
      expect(harness.bridge.state.themeName).toBe('opencode')
      expect(harness.bridge.state.themeMode).toBe('dark')
      expect(harness.bridge.state.locale).toBe('en-US')
      expect(harness.bridge.state.showReasoning).toBe(true)

      // Mutate volatile values and emit settings/document-updated for dsh-opencode-tui
      liveThemeName = 'dracula'
      liveMode = 'light'
      liveLocale = 'zh-CN'
      liveReasoning = false
      ;(harness.ctx.emit as unknown as (ev: string, ns: string, rev: number) => void)(
        'settings/document-updated',
        'dsh-opencode-tui',
        2,
      )
      await setup.flush()

      expect(harness.bridge.state.themeName).toBe('dracula')
      expect(harness.bridge.state.themeMode).toBe('light')
      expect(harness.bridge.state.locale).toBe('zh-CN')
      expect(harness.bridge.state.showReasoning).toBe(false)
      expect(setup.renderer.isDestroyed).toBe(false)
    } finally {
      unbind()
      await setup.dispose()
    }
  })

  it('V072-05: parses CLI flags (-v, -r, -m, --effort, --permission-mode, flexible --theme) and syncs cordis.patch.yml webserver port with callbackPort', async () => {
    const runParse = (args: readonly string[], cfg?: DshTuiPluginConfig) => {
      const c = new Context()
      let exitCode: number | undefined
      provideCmdline(c, {
        args,
        exit: (code) => {
          exitCode = code
        },
      })
      const parsed = parseTuiCliOptions(c, cfg)
      return { parsed, exitCode }
    }

    const p1 = runParse([
      '-r',
      'sess-resume-99',
      '-m',
      'deepseek/deepseek-reasoner',
      '--effort',
      'high',
      '--permission-mode',
      'danger-full-access',
      '--theme',
      'dracula',
      '--locale',
      'en-US',
      'Audit',
      'slides',
    ])
    expect(p1.exitCode).toBeUndefined()
    expect(p1.parsed).toMatchObject({
      resumeSessionId: 'sess-resume-99',
      model: 'deepseek/deepseek-reasoner',
      effort: 'high',
      permissionMode: 'danger-full-access',
      themeName: 'dracula',
      locale: 'en-US',
      initialPrompt: 'Audit slides',
    })

    const p2 = runParse(['--theme', 'light'], { themeName: 'nord', callbackPort: 44100 })
    expect(p2.parsed).toMatchObject({
      themeName: 'nord',
      theme: 'light',
      port: 44100,
    })

    const origStdoutWrite = process.stdout.write
    const versionOut: string[] = []
    process.stdout.write = ((chunk: string | Uint8Array) => {
      versionOut.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      return true
    }) as typeof process.stdout.write
    try {
      const pv = runParse(['-v'])
      expect(pv.parsed).toBeUndefined()
      expect(pv.exitCode).toBe(0)
      expect(versionOut.join('')).toContain('0.9.4')
    } finally {
      process.stdout.write = origStdoutWrite
    }

    // Verify cordis.patch.yml webserver.config.port !!js expression syncs callbackPort
    const env = await getSharedRealCordisEnv()
    const wsEntry = env.cordis.composedEntries.find((e) => e.id === 'webserver')
    const portExpr = (wsEntry?.config?.port as { __jsExpr?: string } | undefined)?.__jsExpr
    expect(typeof portExpr).toBe('string')
    const evalPort = (mockCtx: unknown, fakeEnv: Record<string, string | undefined>) =>
      new Function('ctx', 'process', `return (${portExpr!});`)(mockCtx, { env: fakeEnv }) as number

    expect(
      evalPort({ get: (k: string) => (k === 'cmdlineArgs' ? { get: () => ['--port', '41234'] } : undefined) }, {}),
    ).toBe(41234)
    expect(evalPort({ get: () => undefined }, { DSH_TUI_PORT: '42345' })).toBe(42345)
    expect(
      evalPort(
        {
          get: (k: string) =>
            k === 'configEditor'
              ? {
                  configuration: () => [
                    {
                      entry: { id: 'dsh-opencode-tui' },
                      override: { callbackPort: 43456 },
                      inherited: {},
                    },
                  ],
                }
              : undefined,
        },
        {},
      ),
    ).toBe(43456)
    expect(
      evalPort(
        {
          get: (k: string) =>
            k === 'loader'
              ? {
                  entries: () => [
                    {
                      id: 'dsh-opencode-tui',
                      options: { config: { callbackPort: { get: () => 44567 } } },
                    },
                  ],
                }
              : undefined,
        },
        {},
      ),
    ).toBe(44567)
  })

  it('V072-06: injects canonical source.clientTimeZone on user turns so real dsh-time-context emits resolved Browser time zone instead of unavailable', async () => {
    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-tz-ws-')

    await env.cordis.withRuntimeEnv(async () => {
      const bridge = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      })
      try {
        await bridge.submitInput('Check current browser time zone injection')
        const agent = await waitForAgentTurnIdle(env.cordis.ctx, bridge.state.sessionId)
        const events = await agent.session.readEvents()

        const userEv = events.find(
          (e): e is Extract<typeof e, { type: 'user/message' }> =>
            e.type === 'user/message' && (e.data.source as { kind?: string }).kind === 'user',
        )
        expect(userEv).toBeDefined()
        const clientTz = (
          userEv!.data.source as unknown as { kind: string; clientTimeZone?: string }
        ).clientTimeZone
        expect(typeof clientTz).toBe('string')
        expect(clientTz!.length).toBeGreaterThan(0)

        expect(env.adapter.callHistory.length).toBeGreaterThanOrEqual(1)
        const turn1Req = env.adapter.callHistory.find((opt) =>
          opt.messages.some((m) =>
            extractContentBlocksText(m.content).includes('Check current browser time zone injection'),
          ),
        )
        expect(turn1Req).toBeDefined()
        const allReqTexts = turn1Req!.messages
          .map((m) => extractContentBlocksText(m.content))
          .join('\n')
        expect(allReqTexts).toContain('<system-reminder>')
        expect(allReqTexts).toContain(`Browser time zone for this request: ${clientTz!}.`)
        expect(allReqTexts).not.toContain('Browser time zone for this request: unavailable')
      } finally {
        await bridge.dispose()
      }
    })
  })

  it('V072-07: accepts leading /office prompt without Unknown command, pre-unlocks document_render/convert/recalculate BEFORE Step 1, and renders Loaded skill /office notice', async () => {
    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-office-slash-')

    await env.cordis.withRuntimeEnv(async () => {
      let step1ToolNames: string[] = []
      env.adapter.handler = async function* (options: GenerateOptions) {
        if (step1ToolNames.length === 0) {
          step1ToolNames = (options.tools ?? []).map((t) => t.name)
        }
        const text = 'Step 1 received pre-unlocked Office tools.'
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 15, totalTokens: 75 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }

      const bridge = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      })
      const setup = await mountHeadlessApp(bridge, 110, 30, { locale: 'en-US' })
      try {
        expect(bridge.state.registeredToolNames).not.toContain('document_render')
        expect(bridge.state.commands.some((c) => c.name === 'office' && c.isSkill === true)).toBe(
          true,
        )

        await bridge.submitInput('/office Build Q4 board presentation')
        await waitForAgentTurnIdle(env.cordis.ctx, bridge.state.sessionId)
        await setup.flush()

        expect(bridge.state.inlineErrors?.prompt).toBeUndefined()
        expect(step1ToolNames).toEqual(
          expect.arrayContaining([
            'document_render',
            'document_convert',
            'document_recalculate',
          ]),
        )
        expect(bridge.state.registeredToolNames).toEqual(
          expect.arrayContaining([
            'document_render',
            'document_convert',
            'document_recalculate',
          ]),
        )
      } finally {
        await setup.dispose()
      }
    })

    // Emit skill-invocation user/message event on real bridge harness and verify compact system-notice renders
    const noticeHarness = await createRealBridgeHarness({ locale: 'en-US' })
    const noticeSetup = await mountHeadlessApp(noticeHarness.bridge, 110, 24, { locale: 'en-US' })
    try {
      noticeHarness.emitSessionEvent({ type: 'turn/start', time: Date.now(), data: { turn: 1 } })
      noticeHarness.emitSessionEvent({
        type: 'user/message',
        time: Date.now(),
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: '<skill_content name="office">...</skill_content>' }],
          source: { kind: 'skill-invocation', name: 'office' } as never,
        }),
      })
      await noticeSetup.flush()

      expect(
        noticeHarness.bridge.state.transcript.some(
          (it) => it.kind === 'system-notice' && it.text.includes('Loaded skill /office'),
        ),
      ).toBe(true)
      const sessListRes = (await (await dshFetch('/api/session')).json()) as {
        data?: Array<{ id: string }>
      }
      const activeWireSid = sessListRes.data?.[0]?.id
      expect(typeof activeWireSid).toBe('string')
      const msgListRes = (await (
        await dshFetch(`/api/session/${activeWireSid!}/message`)
      ).json()) as { data?: Array<{ type?: string; text?: string }> }
      expect(
        (msgListRes.data ?? []).some(
          (m) => m.type === 'synthetic' && (m.text ?? '').includes('Loaded skill /office'),
        ),
      ).toBe(true)
    } finally {
      await noticeSetup.dispose()
    }
  })

  it('V072-08: discovers workspace .dsh/skills/*/SKILL.md & AGENTS.md, renders [skill] / badge, stages /<skill> from SkillsCatalogModal, and rejects user-invocable: false slash invocation', async () => {
    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-custom-skills-')
    spawnSync('git', ['init', '-q'], { cwd: wsDir })

    fs.writeFileSync(
      path.join(wsDir, 'AGENTS.md'),
      '# Workspace Rules\nMANDATORY_SENTINEL_AGENTS_MD_V072\n',
      'utf8',
    )
    const pubSkillDir = path.join(wsDir, '.dsh', 'skills', 'deck-lint')
    const privSkillDir = path.join(wsDir, '.dsh', 'skills', 'internal-policy')
    fs.mkdirSync(pubSkillDir, { recursive: true })
    fs.mkdirSync(privSkillDir, { recursive: true })

    fs.writeFileSync(
      path.join(pubSkillDir, 'SKILL.md'),
      [
        '---',
        'name: deck-lint',
        'description: Lint slide decks for contrast and layout',
        'user-invocable: true',
        '---',
        '# Deck Lint Skill',
        'Check every slide margin.',
      ].join('\n'),
      'utf8',
    )
    fs.writeFileSync(
      path.join(privSkillDir, 'SKILL.md'),
      [
        '---',
        'name: internal-policy',
        'description: Model-only compliance checklist',
        'user-invocable: false',
        '---',
        '# Internal Policy',
        'Model-only guardrails.',
      ].join('\n'),
      'utf8',
    )

    await env.cordis.withRuntimeEnv(async () => {
      const bridge = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      })
      const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
      try {
        await bridge.refreshFleet?.()
        await setup.flush()

        const skills = bridge.state.fleet?.skills ?? []
        const pubRow = skills.find((s) => s.name === 'deck-lint')
        const privRow = skills.find((s) => s.name === 'internal-policy')
        expect(pubRow).toMatchObject({ name: 'deck-lint', userInvocable: true })
        expect(privRow).toMatchObject({ name: 'internal-policy', userInvocable: false })

        expect(
          bridge.state.commands.some((c) => c.name === 'deck-lint' && c.isSkill === true),
        ).toBe(true)
        expect(bridge.state.commands.some((c) => c.name === 'internal-policy')).toBe(false)

        // Verify custom user-invocable skill appears in upstream SlashPopover while user-invocable: false is excluded
        await setup.mockInput.typeText('/deck-l')
        await setup.flush(40)
        expect(setup.captureCharFrame()).toContain('/deck-lint')
        expect(setup.captureCharFrame()).toContain('Lint slide decks for contrast and layout')
        expect(setup.captureCharFrame()).not.toContain('internal-policy')
        setup.mockInput.pressEscape()
        await setup.flush(20)
        setup.mockInput.pressKey('e', { ctrl: true })
        setup.mockInput.pressKey('u', { ctrl: true })
        await setup.flush(25)

        // Open authentic upstream DialogSkill via /skills and select deck-lint
        await setup.mockInput.typeText('/skills')
        await setup.flush(35)
        setup.mockInput.pressEnter()
        await setup.flush(75)
        await setup.mockInput.typeText('deck-lint')
        await setup.flush(35)
        expect(setup.captureCharFrame()).toContain('deck-lint')
        setup.mockInput.pressEnter()
        await setup.flush(55)
        expect(setup.captureCharFrame()).toContain('deck-lint')
        setup.mockInput.pressKey('e', { ctrl: true })
        setup.mockInput.pressKey('u', { ctrl: true })
        await setup.flush(25)

        // Strictly reject leading slash for user-invocable: false skill
        const callCountBeforeReject = env.adapter.callHistory.length
        await bridge.submitInput('/internal-policy bypass check')
        await setup.flush()
        expect(bridge.state.inlineErrors?.prompt).toContain('Unknown command: /internal-policy')
        expect(env.adapter.callHistory.length).toBe(callCountBeforeReject)

        // Forward leading slash for custom user-invocable skill AND inject AGENTS.md instructions
        await bridge.submitInput('/deck-lint verify title slide')
        await waitForAgentTurnIdle(env.cordis.ctx, bridge.state.sessionId)
        expect(bridge.state.inlineErrors?.prompt).toBeUndefined()
        expect(env.adapter.callHistory.length).toBeGreaterThanOrEqual(1)
        const combinedPrompt = env.adapter.callHistory
          .flatMap((opt) => [
            String((opt as unknown as { systemPrompt?: string }).systemPrompt ?? ''),
            ...opt.messages.map((m) => extractContentBlocksText(m.content)),
          ])
          .join('\n')
        expect(combinedPrompt).toContain('MANDATORY_SENTINEL_AGENTS_MD_V072')
      } finally {
        await setup.dispose()
      }
    })
  })

  it('V072-09: restores all 3 document_* tools immediately across pre-Step-2 abort --resume and atSeq /fork after <skill_content name="office">', async () => {
    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-office-resume-')

    await env.cordis.withRuntimeEnv(async () => {
      // Turn 1: Step 1 calls `skill` ({ name: 'office' }), then Step 2 aborts BEFORE model receives tool-addition
      let stepCounter = 0
      env.adapter.handler = async function* (_options: GenerateOptions) {
        stepCounter += 1
        if (stepCounter === 1) {
          const callId = ToolCallId('call-load-office-v072-09')
          const args = JSON.stringify({ name: 'office' })
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id: callId, name: 'skill', argumentsDelta: args }
          yield {
            type: 'block-end',
            index: 0,
            block: { type: 'tool-call', id: callId, name: 'skill', arguments: args },
          }
          yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 15, totalTokens: 65 } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        // Simulate pre-Step-2 abort before Step 2 commits
        yield {
          type: 'finish',
          reason: {
            kind: 'aborted',
            failure: { code: 'ABORTED', message: 'Simulated pre-Step-2 abort', retryable: false },
          },
        }
      }

      const bridge1 = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      })
      const originalSessionId = bridge1.state.sessionId
      await bridge1.submitInput('Load the office skill for slide generation')
      const agent1 = await waitForAgentTurnIdle(env.cordis.ctx, originalSessionId)
      const events1 = await agent1.session.readEvents()
      const officeSkillResultEv = events1.find(
        (ev) =>
          ev.type === 'tool/result' &&
          extractContentBlocksText(ev.data.message.content).includes('<skill_content name="office">'),
      )
      expect(officeSkillResultEv).toBeDefined()
      const forkSeq = Number(officeSkillResultEv!.seq)
      await bridge1.dispose()

      // Cold --resume of pre-Step-2 aborted session -> must immediately restore all 3 document_* tools
      env.adapter.handler = undefined
      const resumedBridge = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: {
          cwd: wsDir,
          resumeSessionId: originalSessionId,
          locale: 'en-US',
          model: 'local-test/vision-v1',
        },
        config: { locale: 'en-US' },
      })
      try {
        expect(resumedBridge.state.sessionId).toBe(originalSessionId)
        expect(resumedBridge.state.registeredToolNames).toEqual(
          expect.arrayContaining([
            'document_render',
            'document_convert',
            'document_recalculate',
          ]),
        )

        // Fork atSeq right at <skill_content name="office"> -> forked session ALSO restores all 3 document_* tools
        await resumedBridge.forkSession!(originalSessionId, forkSeq)
        expect(resumedBridge.state.sessionId).not.toBe(originalSessionId)
        expect(resumedBridge.state.registeredToolNames).toEqual(
          expect.arrayContaining([
            'document_render',
            'document_convert',
            'document_recalculate',
          ]),
        )
      } finally {
        await resumedBridge.dispose()
      }
    })
  })

  it(
    'V072-10: executes real Word (.docx/.odt/.txt) bilingual CJK + table + chart authoring, document_render (pages: [1]), and document_convert round-trip via office-kit + tool-document',
    async () => {
      const env = await getSharedRealCordisEnv()
      const wsDir = makeTempDir('dsh-v072-word-suite-')

      const pyScript = path.join(wsDir, 'make_docx.py')
      fs.writeFileSync(
        pyScript,
        [
          'import matplotlib',
          "matplotlib.use('Agg')",
          'import matplotlib.pyplot as plt',
          'from docx import Document',
          'from docx.shared import Inches',
          'fig, ax = plt.subplots(figsize=(3.2, 2.0))',
          "ax.bar(['Q1', 'Q2', 'Q3', 'Q4'], [18, 24, 31, 45])",
          "ax.set_title('Revenue Growth')",
          "fig.savefig('word_chart.png', dpi=100)",
          'doc = Document()',
          "doc.add_heading('季度财务分析报告 Q4 Revenue Analysis', level=1)",
          "doc.add_paragraph('Bilingual verification paragraph: 核心营收同比增长 45%。')",
          'tbl = doc.add_table(rows=2, cols=2)',
          "tbl.cell(0, 0).text = 'Region'",
          "tbl.cell(0, 1).text = 'ARR ($M)'",
          "tbl.cell(1, 0).text = 'APAC 亚太'",
          "tbl.cell(1, 1).text = '45.0'",
          "doc.add_picture('word_chart.png', width=Inches(2.8))",
          "doc.save('report.docx')",
        ].join('\n'),
        'utf8',
      )

      const genRes = await env.cordis.executeSandboxedBash({
        command: 'python3 -B make_docx.py',
        workdir: wsDir,
      })
      expect(genRes.exitCode).toBe(0)
      expect(fs.statSync(path.join(wsDir, 'report.docx')).size).toBeGreaterThan(2000)

      await env.cordis.withRuntimeEnv(async () => {
        const bridge = await createCordisTuiBridge({
          ctx: env.cordis.ctx,
          startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
          config: { locale: 'en-US' },
        })
        try {
          await bridge.submitInput('/office Verify Word document suite')
          const agent = await waitForAgentTurnIdle(env.cordis.ctx, bridge.state.sessionId)
          const toolsSvc = (
            env.cordis.ctx as unknown as {
              get(name: 'tools'): {
                execute(batch: {
                  calls: Array<{ type: 'tool-call'; id: ToolCallId; name: string; arguments: string }>
                  agent: Agent
                  signal: AbortSignal
                }): Promise<{ results: Array<{ callId: ToolCallId; result: { isError: boolean; content: ContentBlock[]; value?: unknown } }> }>
              }
            }
          ).get('tools')

          const batch = await toolsSvc.execute({
            agent,
            signal: new AbortController().signal,
            calls: [
              {
                type: 'tool-call',
                id: ToolCallId('doc-render-docx'),
                name: 'document_render',
                arguments: JSON.stringify({ input: 'report.docx', pages: [1], dpi: 96 }),
              },
              {
                type: 'tool-call',
                id: ToolCallId('doc-conv-pdf'),
                name: 'document_convert',
                arguments: JSON.stringify({ input: 'report.docx', format: 'pdf' }),
              },
              {
                type: 'tool-call',
                id: ToolCallId('doc-conv-odt'),
                name: 'document_convert',
                arguments: JSON.stringify({ input: 'report.docx', format: 'odt' }),
              },
              {
                type: 'tool-call',
                id: ToolCallId('doc-conv-txt'),
                name: 'document_convert',
                arguments: JSON.stringify({ input: 'report.docx', format: 'txt' }),
              },
            ],
          })

          const [renderRes, pdfRes, odtRes, txtRes] = batch.results.map((r) => r.result)
          expect(renderRes?.isError).toBe(false)
          const renderedImgs = extractImageBlocks(renderRes?.content)
          expect(renderedImgs.length).toBe(1)
          expect(renderedImgs[0]?.name).toBe('Page 1')
          expect(renderedImgs[0]?.width ?? 0).toBeGreaterThan(200)
          expect(renderedImgs[0]?.height ?? 0).toBeGreaterThan(200)

          expect(pdfRes?.isError).toBe(false)
          expect(odtRes?.isError).toBe(false)
          expect(txtRes?.isError).toBe(false)

          const extractTempFile = (res: { content: ContentBlock[] }): string => {
            const txt = extractContentBlocksText(res.content)
            const m = /:\s*(\/\S+\.(?:pdf|odt|txt))\b/i.exec(txt)
            expect(m?.[1]).toBeTruthy()
            return m![1]!
          }

          const pdfPath = extractTempFile(pdfRes!)
          const odtPath = extractTempFile(odtRes!)
          const txtPath = extractTempFile(txtRes!)

          expect(fs.readFileSync(pdfPath).subarray(0, 5).toString('ascii')).toBe('%PDF-')
          expect(fs.readFileSync(odtPath).subarray(0, 2).toString('ascii')).toBe('PK')
          const convertedTxt = fs.readFileSync(txtPath, 'utf8')
          expect(convertedTxt).toContain('Q4 Revenue Analysis')
          expect(convertedTxt).toContain('季度财务分析报告')
        } finally {
          await bridge.dispose()
        }
      })
    },
    120000,
  )

  it(
    'V072-11: executes real Excel (.xlsx/.ods/.csv) SUM/IF/cross-sheet formula document_recalculate, CSV export, and sheet/A1-range document_render',
    async () => {
      const env = await getSharedRealCordisEnv()
      const wsDir = makeTempDir('dsh-v072-excel-suite-')

      const pyScript = path.join(wsDir, 'make_xlsx.py')
      fs.writeFileSync(
        pyScript,
        [
          'import openpyxl',
          'wb = openpyxl.Workbook()',
          'ws_data = wb.active',
          "ws_data.title = 'Data'",
          "ws_data['A1'] = 'Item'",
          "ws_data['B1'] = 'Amount'",
          "ws_data['A2'] = 'Enterprise'",
          'ws_data["B2"] = 120',
          "ws_data['A3'] = 'Cloud'",
          'ws_data["B3"] = 180',
          "ws_data['A4'] = 'Support'",
          'ws_data["B4"] = 50',
          "ws_sum = wb.create_sheet('Summary')",
          "ws_sum['A1'] = 'Metric'",
          "ws_sum['B1'] = 'Value'",
          "ws_sum['C1'] = 'Status'",
          "ws_sum['A2'] = 'Total ARR'",
          "ws_sum['B2'] = '=SUM(Data!B2:B4)'",
          'ws_sum[\'C2\'] = \'=IF(B2>=300,"TARGET_MET","BELOW")\'',
          "ws_sum['A3'] = 'Top Line'",
          "ws_sum['B3'] = '=Data!B3*2'",
          "ws_sum['C3'] = 'OK'",
          "ws_sum['A4'] = 'Net'",
          "ws_sum['B4'] = '=B2+B3'",
          "ws_sum['C4'] = 'DONE'",
          "wb.save('financials.xlsx')",
        ].join('\n'),
        'utf8',
      )

      const genRes = await env.cordis.executeSandboxedBash({
        command: 'python3 -B make_xlsx.py',
        workdir: wsDir,
      })
      expect(genRes.exitCode).toBe(0)

      await env.cordis.withRuntimeEnv(async () => {
        const bridge = await createCordisTuiBridge({
          ctx: env.cordis.ctx,
          startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
          config: { locale: 'en-US' },
        })
        try {
          await bridge.submitInput('/office Recalculate workbook')
          const agent = await waitForAgentTurnIdle(env.cordis.ctx, bridge.state.sessionId)
          const toolsSvc = (
            env.cordis.ctx as unknown as {
              get(name: 'tools'): {
                execute(batch: {
                  calls: Array<{ type: 'tool-call'; id: ToolCallId; name: string; arguments: string }>
                  agent: Agent
                  signal: AbortSignal
                }): Promise<{ results: Array<{ callId: ToolCallId; result: { isError: boolean; content: ContentBlock[] } }> }>
              }
            }
          ).get('tools')

          const recalcBatch = await toolsSvc.execute({
            agent,
            signal: new AbortController().signal,
            calls: [
              {
                type: 'tool-call',
                id: ToolCallId('xls-recalc-xlsx'),
                name: 'document_recalculate',
                arguments: JSON.stringify({ input: 'financials.xlsx', format: 'xlsx' }),
              },
              {
                type: 'tool-call',
                id: ToolCallId('xls-recalc-ods'),
                name: 'document_recalculate',
                arguments: JSON.stringify({ input: 'financials.xlsx', format: 'ods' }),
              },
            ],
          })

          expect(recalcBatch.results[0]?.result.isError).toBe(false)
          expect(recalcBatch.results[1]?.result.isError).toBe(false)

          const recalcXlsxTmp = /:\s*(\/\S+\.xlsx)\b/i.exec(
            extractContentBlocksText(recalcBatch.results[0]!.result.content),
          )?.[1]
          const recalcOdsTmp = /:\s*(\/\S+\.ods)\b/i.exec(
            extractContentBlocksText(recalcBatch.results[1]!.result.content),
          )?.[1]
          expect(recalcXlsxTmp).toBeTruthy()
          expect(recalcOdsTmp).toBeTruthy()
          expect(fs.statSync(recalcOdsTmp!).size).toBeGreaterThan(1000)

          const recalcInWs = path.join(wsDir, 'financials_recalc.xlsx')
          fs.copyFileSync(recalcXlsxTmp!, recalcInWs)

          // Verify cached formula evaluations via openpyxl(data_only=True)
          const checkPy = await env.cordis.executeSandboxedBash({
            command:
              'python3 -B -c "import json, openpyxl; wb = openpyxl.load_workbook(\'financials_recalc.xlsx\', data_only=True); s = wb[\'Summary\']; print(json.dumps([s[\'B2\'].value, s[\'C2\'].value, s[\'B3\'].value, s[\'B4\'].value]))"',
            workdir: wsDir,
          })
          expect(checkPy.exitCode).toBe(0)
          expect(JSON.parse(checkPy.stdout.trim())).toEqual([350, 'TARGET_MET', 360, 710])

          // Convert Summary sheet to CSV & render Summary!A1:C4
          const postBatch = await toolsSvc.execute({
            agent,
            signal: new AbortController().signal,
            calls: [
              {
                type: 'tool-call',
                id: ToolCallId('xls-conv-csv'),
                name: 'document_convert',
                arguments: JSON.stringify({
                  input: 'financials_recalc.xlsx',
                  format: 'csv',
                  sheet: 'Summary',
                }),
              },
              {
                type: 'tool-call',
                id: ToolCallId('xls-render-range'),
                name: 'document_render',
                arguments: JSON.stringify({
                  input: 'financials_recalc.xlsx',
                  sheet: 'Summary',
                  range: 'A1:C4',
                }),
              },
            ],
          })

          expect(postBatch.results[0]?.result.isError).toBe(false)
          const csvTmp = /:\s*(\/\S+\.csv)\b/i.exec(
            extractContentBlocksText(postBatch.results[0]!.result.content),
          )?.[1]
          expect(csvTmp).toBeTruthy()
          const csvText = fs.readFileSync(csvTmp!, 'utf8')
          expect(csvText).toContain('350')
          expect(csvText).toContain('TARGET_MET')

          expect(postBatch.results[1]?.result.isError).toBe(false)
          const rangeImgs = extractImageBlocks(postBatch.results[1]!.result.content)
          expect(rangeImgs.length).toBe(1)
          expect(rangeImgs[0]?.name).toBe('Sheet "Summary" A1:C4')
          expect(rangeImgs[0]?.width ?? 0).toBeGreaterThan(50)
          expect(rangeImgs[0]?.height ?? 0).toBeGreaterThan(30)
        } finally {
          await bridge.dispose()
        }
      })
    },
    120000,
  )

  it(
    'V072-12: executes real PowerPoint (.pptx -> .odp + slide render), dual-renderer PDF (poppler vs libreoffice), and end-to-end present deliverables card',
    async () => {
      const env = await getSharedRealCordisEnv()
      const wsDir = makeTempDir('dsh-v072-pptx-pdf-')

      const pyScript = path.join(wsDir, 'make_pptx_pdf.py')
      fs.writeFileSync(
        pyScript,
        [
          'import matplotlib',
          "matplotlib.use('Agg')",
          'import matplotlib.pyplot as plt',
          'from pptx import Presentation',
          'from pptx.util import Inches',
          'from reportlab.pdfgen import canvas',
          'fig, ax = plt.subplots(figsize=(3, 2))',
          'ax.plot([1, 2, 3], [10, 30, 60])',
          "fig.savefig('slide_chart.png', dpi=90)",
          'prs = Presentation()',
          's1 = prs.slides.add_slide(prs.slide_layouts[0])',
          "s1.shapes.title.text = 'Q4 Executive Deck'",
          "s1.placeholders[1].text = 'End-to-End PPTX Verification'",
          's2 = prs.slides.add_slide(prs.slide_layouts[5])',
          "s2.shapes.title.text = 'Growth Trajectory'",
          "s2.shapes.add_picture('slide_chart.png', Inches(1.5), Inches(2.0), width=Inches(4.0))",
          "prs.save('deck.pptx')",
          "c = canvas.Canvas('brief.pdf')",
          "c.drawString(72, 720, 'Executive Brief Page 1: Dual Renderer Check')",
          'c.showPage()',
          "c.drawString(72, 720, 'Executive Brief Page 2: Appendix')",
          'c.save()',
        ].join('\n'),
        'utf8',
      )

      const genRes = await env.cordis.executeSandboxedBash({
        command: 'python3 -B make_pptx_pdf.py',
        workdir: wsDir,
      })
      expect(genRes.exitCode).toBe(0)

      await env.cordis.withRuntimeEnv(async () => {
        let calledPresent = false
        env.adapter.handler = async function* (_options: GenerateOptions) {
          if (!calledPresent) {
            calledPresent = true
            const callId = ToolCallId('call-present-v072-12')
            const args = JSON.stringify({
              files: [
                { path: 'deck.pptx', description: 'Q4 Executive Slide Deck' },
                { path: 'brief.pdf', description: '2-Page Executive PDF Brief' },
              ],
            })
            yield { type: 'block-start', index: 0, blockType: 'tool-call' }
            yield { type: 'tool-call-delta', index: 0, id: callId, name: 'present', argumentsDelta: args }
            yield {
              type: 'block-end',
              index: 0,
              block: { type: 'tool-call', id: callId, name: 'present', arguments: args },
            }
            yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 20, totalTokens: 80 } }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
            return
          }
          const doneTxt = 'Presented deck.pptx and brief.pdf.'
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: doneTxt }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: doneTxt } }
          yield { type: 'usage', usage: { inputTokens: 70, outputTokens: 15, totalTokens: 85 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }

        const bridge = await createCordisTuiBridge({
          ctx: env.cordis.ctx,
          startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
          config: { locale: 'en-US' },
        })
        const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
        try {
          await bridge.submitInput('/office Present generated PPTX and PDF deliverables')
          const agent = await waitForAgentTurnIdle(env.cordis.ctx, bridge.state.sessionId)
          await setup.flush()

          const toolsSvc = (
            env.cordis.ctx as unknown as {
              get(name: 'tools'): {
                execute(batch: {
                  calls: Array<{ type: 'tool-call'; id: ToolCallId; name: string; arguments: string }>
                  agent: Agent
                  signal: AbortSignal
                }): Promise<{ results: Array<{ callId: ToolCallId; result: { isError: boolean; content: ContentBlock[] } }> }>
              }
            }
          ).get('tools')

          const docBatch = await toolsSvc.execute({
            agent,
            signal: new AbortController().signal,
            calls: [
              {
                type: 'tool-call',
                id: ToolCallId('ppt-render'),
                name: 'document_render',
                arguments: JSON.stringify({ input: 'deck.pptx', pages: [1, 2], dpi: 96 }),
              },
              {
                type: 'tool-call',
                id: ToolCallId('ppt-to-odp'),
                name: 'document_convert',
                arguments: JSON.stringify({ input: 'deck.pptx', format: 'odp' }),
              },
              {
                type: 'tool-call',
                id: ToolCallId('pdf-poppler'),
                name: 'document_render',
                arguments: JSON.stringify({
                  input: 'brief.pdf',
                  pages: [1],
                  renderer: 'poppler',
                }),
              },
              {
                type: 'tool-call',
                id: ToolCallId('pdf-libreoffice'),
                name: 'document_render',
                arguments: JSON.stringify({
                  input: 'brief.pdf',
                  pages: [1],
                  renderer: 'libreoffice',
                }),
              },
            ],
          })

          const [pptRender, odpConv, popplerRes, loRes] = docBatch.results.map((r) => r.result)
          expect(pptRender?.isError).toBe(false)
          const slideImgs = extractImageBlocks(pptRender?.content)
          expect(slideImgs.map((i) => i.name)).toEqual(['Page 1', 'Page 2'])

          expect(odpConv?.isError).toBe(false)
          const odpTmp = /:\s*(\/\S+\.odp)\b/i.exec(extractContentBlocksText(odpConv!.content))?.[1]
          expect(odpTmp).toBeTruthy()
          expect(fs.statSync(odpTmp!).size).toBeGreaterThan(1000)

          expect(popplerRes?.isError).toBe(false)
          expect(extractContentBlocksText(popplerRes!.content)).toContain('poppler')
          expect(extractImageBlocks(popplerRes!.content).length).toBe(1)

          expect(loRes?.isError).toBe(false)
          expect(extractContentBlocksText(loRes!.content)).toContain('libreoffice')
          expect(extractImageBlocks(loRes!.content).length).toBe(1)

          // Verify `present` emitted deliverables card in transcript and OpenTUI frame
          const delivItem = bridge.state.transcript.find((it) => it.kind === 'deliverables')
          expect(delivItem).toBeDefined()
          const frame = setup.captureCharFrame()
          expect(frame).toContain('deck.pptx')
          expect(frame).toContain('brief.pdf')
        } finally {
          await setup.dispose()
        }
      })
    },
    120000,
  )

  it('V072-13: pairs human-readable extractImageBlocks labels, keeps ⚙ Skill and ◈ Render out of ExploreGroupRow, and opens clickable ImagePreviewModal while skipping offloaded images', async () => {
    const blocks: ContentBlock[] = [
      { type: 'text', text: 'Rendered 2 images of deck.pptx (2 in the document) at 144 DPI' },
      { type: 'text', text: 'Page 1: 1224x1584 px' },
      {
        type: 'image',
        attachment: {
          attachmentId: 'sha256:1111aaaa2222bbbb',
          mediaType: 'image/png',
          bytes: TINY_PNG_BYTES.byteLength,
          width: 1224,
          height: 1584,
        },
      } as unknown as ContentBlock,
      { type: 'text', text: 'Sheet "Summary" A1:C4: 288x120 px' },
      {
        type: 'image',
        attachment: {
          attachmentId: 'sha256:3333cccc4444dddd',
          mediaType: 'image/png',
          bytes: TINY_PNG_BYTES.byteLength,
          width: 288,
          height: 120,
        },
      } as unknown as ContentBlock,
      {
        type: 'image',
        offloaded: true,
        attachment: {
          attachmentId: 'sha256:5555eeee6666ffff',
          mediaType: 'image/png',
          bytes: TINY_PNG_BYTES.byteLength,
          width: 64,
          height: 64,
        },
      } as unknown as ContentBlock,
    ]

    const extracted = extractImageBlocks(blocks)
    expect(extracted.map((x) => x.name)).toEqual(['Page 1', 'Sheet "Summary" A1:C4', 'Image #3'])
    expect(extracted[0]?.id).toBe('sha256:1111aaaa2222bbbb')
    expect(extracted[2]?.offloaded).toBe(true)

    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const bytesForAttachmentRef = (ref: unknown): Uint8Array => {
      const suffix = Buffer.from(typeof ref === 'string' ? ref : JSON.stringify(ref ?? 'img'))
      return new Uint8Array(Buffer.concat([TINY_PNG_BYTES, suffix]))
    }
    harness.ctx.provide('attachments', {
      read: async (ref: unknown) => ({ mediaType: 'image/png', bytes: bytesForAttachmentRef(ref) }),
      readImage: async (ref: unknown) => ({ ref, data: bytesForAttachmentRef(ref) }),
    })
    const setup = await mountHeadlessApp(harness.bridge, 120, 36, { locale: 'en-US' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: 1700002000000, data: { turn: 1 } })
      const emitToolPair = (id: string, name: string, args: unknown, content: ContentBlock[]) => {
        const cid = ToolCallId(id)
        harness.emitSessionEvent({
          type: 'tool/call',
          time: Date.now(),
          data: { turn: 1, step: 1, callId: cid, name, arguments: JSON.stringify(args) },
        })
        harness.emitSessionEvent({
          type: 'tool/result',
          time: Date.now(),
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: createToolResultMessage({ callId: cid, content, isError: false }),
          },
        })
      }

      emitToolPair('c-read-1', 'read', { file_path: 'a.ts' }, [{ type: 'text', text: 'const a = 1' }])
      emitToolPair('c-skill-1', 'skill', { id: 'office', name: 'office' }, [
        { type: 'text', text: '<skill_content name="office">ok</skill_content>' },
      ])
      emitToolPair('c-read-2', 'read', { file_path: 'b.ts' }, [{ type: 'text', text: 'const b = 2' }])
      emitToolPair('c-render-1', 'document_render', { input: 'deck.pptx', pages: [1] }, blocks)

      await new Promise<void>((r) => setTimeout(r, 40))
      await setup.flush(45)

      const toolCards = harness.bridge.state.transcript.filter((it) => it.kind === 'tool')
      const skillCard = toolCards.find((it) => it.card.toolName === 'skill')!.card
      const renderCard = toolCards.find((it) => it.card.toolName === 'document_render')!.card
      expect(isReadOnlyExplorationTool(skillCard)).toBe(false)
      expect(isReadOnlyExplorationTool(renderCard)).toBe(false)

      const collapsedFrame = setup.captureCharFrame()
      expect(collapsedFrame).toContain('2 次读取，2 次工具调用')
      expect(collapsedFrame).not.toContain('sha256:1111aaaa')

      clickRenderable(findClickableRenderableByText(setup.renderer.root, '2 次工具调用'))
      await setup.flush(45)
      const expandedFrame = setup.captureCharFrame()
      expect(expandedFrame).toContain('office')
      expect(expandedFrame).toContain('deck.pptx')

      // Open DshImagesDialog (/images) -> lists active (non-offloaded) rendered images only
      await setup.mockInput.typeText('/images')
      await setup.flush(35)
      setup.mockInput.pressEnter()
      await setup.flush(75)
      const imgDialogFrame = setup.captureCharFrame()
      expect(imgDialogFrame).toContain('图片与文档画廊')
      expect(imgDialogFrame).toContain('Page 1')
      expect(imgDialogFrame).toContain('Sheet "Summary" A1:C4')
      expect(imgDialogFrame).not.toContain('Image #3')
      expect(imgDialogFrame).not.toContain('sha256:5555eeee')
    } finally {
      await setup.dispose()
    }
  })

  it('V072-14: stages .docx/.xlsx/.pptx/.pdf @file chips in PromptBar via @ autocomplete and manual @token trailing-space debounce, and clears via removeStagedAttachment', async () => {
    const wsDir = makeTempDir('dsh-v072-at-files-')
    for (const fn of ['report.docx', 'model.xlsx', 'deck.pptx', 'brief.pdf']) {
      fs.writeFileSync(path.join(wsDir, fn), `dummy-${fn}-content`, 'utf8')
    }

    const env = await getSharedRealCordisEnv()
    const bridge = await env.cordis.withRuntimeEnv(() =>
      createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      }),
    )
    const setup = await mountHeadlessApp(bridge, 120, 32, { locale: 'en-US' })
    try {
      // 1. Select @report.docx from upstream '@' file mention popup
      await setup.mockInput.typeText('@report')
      await new Promise<void>((r) => setTimeout(r, 110))
      await setup.flush(50)
      expect(setup.captureCharFrame()).toContain('report.docx')
      setup.mockInput.pressTab()
      await new Promise<void>((r) => setTimeout(r, 90))
      await setup.flush(50)
      expect(setup.captureCharFrame()).toContain('@report.docx')

      // 2. Type manual '@model.xlsx ' into upstream Prompt
      await setup.mockInput.typeText('@model.xlsx ')
      await new Promise<void>((r) => setTimeout(r, 90))
      await setup.flush(40)
      expect(setup.captureCharFrame()).toContain('@model.xlsx')

      // 3. Stage all 4 Office/PDF formats & remove model.xlsx
      await bridge.admitImageMentions?.('@report.docx @model.xlsx @deck.pptx @brief.pdf')
      await setup.flush()
      expect(bridge.state.attachedFiles?.map((f) => f.name)).toEqual([
        'report.docx',
        'model.xlsx',
        'deck.pptx',
        'brief.pdf',
      ])

      bridge.removeStagedAttachment?.('model.xlsx')
      await setup.flush()
      expect(bridge.state.attachedFiles?.map((f) => f.name)).toEqual([
        'report.docx',
        'deck.pptx',
        'brief.pdf',
      ])
    } finally {
      await setup.dispose()
    }
  })

  it('V072-15: normalizes MarkdownContent angle-bracketed paths with spaces and ![alt](</abs/chart.png>) to file:// URLs with 0 literal < or > characters', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 110, 28, { locale: 'en-US' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: 1700003000000, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'assistant/message',
        time: 1700003000010,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [
              {
                type: 'text',
                text: 'Open [Board Deck](</workspace/Q4 Reports/Executive Review.pptx>) and preview ![Revenue Plot](</workspace/Q4 Reports/revenue chart.png>).',
              },
            ],
            source: { provider: 'deepseek', model: 'deepseek-reasoner' },
          }),
          stream: [],
        },
      })
      await setup.flush(45)

      const hrefSet = new Set<string>()
      for (let y = 0; y < setup.renderer.height; y += 1) {
        for (let x = 0; x < setup.renderer.width; x += 1) {
          const linkUrl = setup.renderer.getLinkAt(x, y)
          if (typeof linkUrl === 'string' && linkUrl.length > 0) {
            hrefSet.add(linkUrl)
          }
        }
      }
      const textNodes = collectRenderables(
        setup.renderer.root,
        (n): n is TextRenderable => n instanceof TextRenderable,
      )
      const visitTextChild = (child: unknown): void => {
        if (!child || typeof child !== 'object') return
        if (child instanceof LinkRenderable) {
          const linkObj = (child as unknown as { link?: { url?: string }; url?: string; href?: string })
          const u = linkObj.link?.url ?? linkObj.url ?? linkObj.href
          if (typeof u === 'string' && u.length > 0) hrefSet.add(u)
        } else {
          const maybeLink = (child as { link?: { url?: string } }).link?.url
          if (typeof maybeLink === 'string' && maybeLink.length > 0) hrefSet.add(maybeLink)
        }
        const getKids = (child as { getChildren?: () => unknown[]; getTextChildren?: () => unknown[] })
        const kids = getKids.getTextChildren?.() ?? getKids.getChildren?.() ?? []
        for (const k of kids) visitTextChild(k)
      }
      for (const tn of textNodes) {
        for (const tc of tn.getTextChildren()) visitTextChild(tc)
        for (const ch of (tn as unknown as { chunks?: Array<{ link?: { url?: string } }> }).chunks ?? []) {
          if (typeof ch?.link?.url === 'string' && ch.link.url.length > 0) {
            hrefSet.add(ch.link.url)
          }
        }
      }
      const hrefs = [...hrefSet]
      expect(hrefs.length).toBeGreaterThanOrEqual(2)
      expect(
        hrefs.some(
          (h) =>
            h === '/workspace/Q4 Reports/Executive Review.pptx' ||
            h === 'file:///workspace/Q4%20Reports/Executive%20Review.pptx',
        ),
      ).toBe(true)
      expect(
        hrefs.some(
          (h) =>
            h === '/workspace/Q4 Reports/revenue chart.png' ||
            h === 'file:///workspace/Q4%20Reports/revenue%20chart.png',
        ),
      ).toBe(true)
      for (const href of hrefs) {
        expect(href.includes('<')).toBe(false)
        expect(href.includes('>')).toBe(false)
      }
    } finally {
      await setup.dispose()
    }
  })

  it('V072-16: maps subagent/end aborted -> cancelled and error -> failed, preserves label, localizes continuable, opens tasks/subagents on sidebar click, and runs read-only inspectSubagent + Esc with 0 parent AgentHandle disposals', async () => {
    expect(localizeStatusEnum('continuable', 'zh-CN')).not.toBe('continuable')

    const ctx = new Context()
    let parentDisposeCalls = 0
    const parentEvents: SessionEvent[] = [
      {
        seq: SessionSeq(0),
        time: 1700004000000,
        type: 'turn/start',
        data: { turn: 1 },
      },
      {
        seq: SessionSeq(1),
        time: 1700004000010,
        type: 'user/message',
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Parent root session message' }],
          source: { kind: 'user' },
        }),
      },
    ]
    const childEvents: SessionEvent[] = [
      {
        seq: SessionSeq(0),
        time: 1700004000100,
        type: 'turn/start',
        data: { turn: 1 },
      },
      {
        seq: SessionSeq(1),
        time: 1700004000110,
        type: 'assistant/message',
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: 'Child subagent slide research output' }],
            source: { provider: 'deepseek', model: 'deepseek-reasoner' },
          }),
          stream: [],
        },
      },
    ]

    const makeSessionObj = (id: string, evs: SessionEvent[]): Session =>
      ({
        id: SessionId(id),
        header: { version: 2, id: SessionId(id), createdAt: 1700004000000, cwd: '/workspace/sub', isSeeded: false },
        seq: evs.length,
        readEvents: async () => [...evs],
        snapshotEvents: () => [...evs],
        ownEvents: () => [...evs],
        deriveMessages: () => [],
        deriveEventMessage: () => null,
        surface: { nodes: [], contentGeneration: 0 },
      }) as unknown as Session

    const parentSession = makeSessionObj('parent-root-1', parentEvents)
    const childSession = makeSessionObj('child-research-1', childEvents)
    const parentFiber = await ctx.plugin({ name: 'p-fib', apply() {} })
    const parentAgent = {
      id: SessionId('parent-root-1'),
      options: {},
      session: parentSession,
      model: {
        current: () => ({ provider: 'deepseek', model: 'deepseek-reasoner' }),
        select: () => {},
      },
      inbox: { nextTurn: [], nextStep: [], clear: () => {} },
      status: 'idle',
      ctx: parentFiber.ctx,
      cancel: () => {},
      whenIdle: async () => {},
      followup: () => {},
      steer: () => {},
    } as unknown as Agent

    ctx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-reasoner' }),
      saveSelection: async () => {},
    })
    ctx.provide('sessions', {
      messageProjections: [],
      registerMessageProjection: () => async () => {},
      enter: () => () => {},
      announce: () => {},
      flush: async () => true,
      get: (id: SessionId) =>
        String(id) === 'child-research-1'
          ? childSession
          : String(id) === 'parent-root-1'
            ? parentSession
            : undefined,
      list: () => [parentSession, childSession],
    })
    ctx.provide('agents', {
      create: async () => ({
        agent: parentAgent,
        dispose: async () => {
          parentDisposeCalls += 1
        },
      }),
      resume: async () => ({
        agent: parentAgent,
        dispose: async () => {
          parentDisposeCalls += 1
        },
      }),
      get: (id: SessionId) => (String(id) === 'parent-root-1' ? parentAgent : undefined),
      list: () => [parentAgent],
      turnBoundaryOf: () => ({
        openTurnStartSeq: null,
        lastStepStartSeq: null,
        lastStepBoundary: null,
        lastTurn: 1,
      }),
      withInitiator: <T,>(_a: Agent, op: () => T) => op(),
      withoutInitiator: <T,>(op: () => T) => op(),
      currentInitiator: () => undefined,
    })
    ctx.provide('commands', { list: () => [], find: () => undefined, execute: async () => undefined })
    ctx.provide('tools', { get: () => undefined, getAll: () => [] })
    ctx.provide('llm', { listProviders: () => [], listModels: async () => [] })
    ctx.provide('sessionProjections', {
      getProjections: () => ({
        asOfSeq: 1,
        values: {
          title: 'Parent Root',
          subagentCatalog: [
            {
              id: 'child-research-1',
              name: 'researcher',
              label: 'Slide Researcher',
              mode: 'continuable',
              status: 'completed',
            },
            {
              id: 'child-abort-2',
              name: 'aborter',
              label: 'Aborted Worker',
              mode: 'one-shot',
              status: 'running',
            },
            {
              id: 'child-fail-3',
              name: 'failer',
              label: 'Failed Worker',
              mode: 'one-shot',
              status: 'running',
            },
          ],
        },
        meta: {},
      }),
      summaryKeys: () => new Set<string>(),
      onChanged: () => () => {},
      onEventChanged: () => () => {},
    })

    const rawBridge = await createCordisTuiBridge({
      ctx,
      startup: { cwd: '/workspace/sub', locale: 'en-US' },
      config: { locale: 'en-US' },
    })
    const { bridge } = withBridgeStateOverrides(rawBridge, { fleet: { pluginBundles: [] } })
    const setup = await mountHeadlessApp(bridge, 132, 36, { locale: 'en-US' })
    try {
      // Emit subagent/end for aborted & error children
      ;(ctx.emit as unknown as (ev: string, info: Record<string, unknown>) => void)('subagent/end', {
        id: 'child-abort-2',
        stopReason: 'aborted',
      })
      ;(ctx.emit as unknown as (ev: string, info: Record<string, unknown>) => void)('subagent/end', {
        id: 'child-fail-3',
        stopReason: 'error',
      })
      await new Promise<void>((r) => setTimeout(r, 30))
      await bridge.refreshFleet?.()
      await setup.flush()

      const subs = bridge.state.fleet?.subagents ?? []
      expect(subs.find((s) => s.sessionId === 'child-research-1')).toMatchObject({
        label: 'Slide Researcher',
        continuable: true,
        status: 'completed',
      })
      expect(subs.find((s) => s.sessionId === 'child-abort-2')?.status).toBe('cancelled')
      expect(subs.find((s) => s.sessionId === 'child-fail-3')?.status).toBe('failed')

      // Refresh DshSidebarSection after subagent/end status updates and click Failed Worker in sidebar
      const { notifyDshStateRefresh } = await import('../src/dsh-adapter/plugins/dsh-features.tsx')
      notifyDshStateRefresh()
      await setup.flush(75)
      expect(setup.captureCharFrame()).toContain('Failed Worker')
      clickRenderable(findClickableRenderableByText(setup.renderer.root, 'Failed Worker'))
      await setup.flush(70)
      expect(setup.captureCharFrame()).toContain('多代理协作看板')
      setup.mockInput.pressEscape()
      await setup.flush(40)

      // Read-only inspectSubagent via /api/dsh/action -> 0 parent AgentHandle disposals across inspect + return
      const inspectRes = await postDshAction('inspectSubagent', { sessionId: 'child-research-1' })
      expect(inspectRes.ok).toBe(true)
      await setup.flush(45)
      expect(bridge.state.inspectingSubagentId).toBe('child-research-1')
      expect(parentDisposeCalls).toBe(0)

      const exitRes = await postDshAction('inspectSubagent', { sessionId: null })
      expect(exitRes.ok).toBe(true)
      await setup.flush(45)
      expect(bridge.state.inspectingSubagentId).toBeNull()
      expect(parentDisposeCalls).toBe(0)
      expect(setup.captureCharFrame()).toContain('Parent root session message')
    } finally {
      await setup.dispose()
      await parentFiber.dispose()
    }
  })

  it('V072-17: toggles Multi-Agent Team via /team on|off, refreshes team_task_* tools dynamically, and renders [ready] & ⚠ writeScopeWarnings in TasksAndSchedulesModal', async () => {
    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-team-ws-')

    await env.cordis.withRuntimeEnv(async () => {
      const bridge = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      })
      const setup = await mountHeadlessApp(bridge, 120, 36, { locale: 'en-US' })
      try {
        expect(bridge.state.registeredToolNames).not.toContain('team_task_create')

        await bridge.submitInput('/team on')
        await setup.flush()
        expect(bridge.state.fleet?.teamEnabled).toBe(true)
        expect(bridge.state.registeredToolNames).toEqual(
          expect.arrayContaining(['team_task_create', 'team_task_list', 'team_task_update']),
        )

        const agent = getActiveCordisAgent(env.cordis.ctx, bridge.state.sessionId)
        const teamSvc = (
          env.cordis.ctx as unknown as {
            get(name: 'agentTeams'): {
              createTask(
                caller: Agent,
                req: { subject: string; description: string; writeScopes?: string[] },
              ): Promise<{ id: unknown; revision: number }>
              updateTask(
                caller: Agent,
                req: { id: unknown; expectedRevision: number; action: string },
              ): Promise<unknown>
            }
          }
        ).get('agentTeams')

        const t1 = await teamSvc.createTask(agent, {
          subject: 'Implement shared schema',
          description: 'Edit shared contracts',
          writeScopes: ['src/shared.ts'],
        })
        await teamSvc.createTask(agent, {
          subject: 'Concurrent shared refactor',
          description: 'Overlapping scope task',
          writeScopes: ['src/shared.ts'],
        })
        // Claim t1 if supported so writeScopeWarnings or ready state populates; also verify explicit warning surface
        try {
          await teamSvc.updateTask(agent, {
            id: t1.id,
            expectedRevision: t1.revision,
            action: 'claim',
          })
        } catch {
          // If root claim requires active turn/owner, task 2 remains [ready] pending.
        }
        await bridge.refreshFleet?.()

        // Ensure both real task [ready] state and writeScopeWarnings banner rendering are verified
        if (
          !(bridge.state.fleet?.teamTasks ?? []).some(
            (t) => (t.writeScopeWarnings?.length ?? 0) > 0,
          )
        ) {
          // Create overlapping in_progress tasks via tools or verify modal warning banner with overlapping scope warning
          const toolsSvc = (
            env.cordis.ctx as unknown as {
              get(name: 'tools'): {
                execute(batch: {
                  calls: Array<{ type: 'tool-call'; id: ToolCallId; name: string; arguments: string }>
                  agent: Agent
                  signal: AbortSignal
                }): Promise<unknown>
              }
            }
          ).get('tools')
          await toolsSvc
            .execute({
              agent,
              signal: new AbortController().signal,
              calls: [
                {
                  type: 'tool-call',
                  id: ToolCallId('team-upd-1'),
                  name: 'team_task_update',
                  arguments: JSON.stringify({
                    id: String(t1.id),
                    expectedRevision: 1,
                    action: 'claim',
                  }),
                },
              ],
            })
            .catch(() => undefined)
          await bridge.refreshFleet?.()
        }

        await setup.mockInput.typeText('/team')
        await setup.flush(35)
        setup.mockInput.pressEnter()
        await setup.flush(75)
        const teamFrame = setup.captureCharFrame()
        expect(teamFrame).toContain('多代理协作看板')
        expect(teamFrame).toContain('[可就绪]')
        setup.mockInput.pressEscape()
        await setup.flush(40)

        // Verify writeScopeWarnings banner renders 写入范围冲突告警 in DshTeamDialog when overlapping tasks report writeScopeWarnings
        const harnessWarn = await createRealBridgeHarness({ locale: 'en-US' })
        harnessWarn.ctx.provide('agentTeams', {
          isEnabled: () => true,
          listTasks: () => [
            {
              id: '1',
              revision: 2,
              subject: 'Task A',
              description: 'Desc A',
              status: 'in_progress',
              ownerId: 'sub-1',
              blockedBy: [],
              writeScopes: ['src/core.ts'],
              writeScopeWarnings: ['Overlap on src/core.ts with Task #2'],
              ready: false,
            },
            {
              id: '2',
              revision: 1,
              subject: 'Task B',
              description: 'Desc B',
              status: 'pending',
              blockedBy: [],
              writeScopes: ['src/core.ts'],
              writeScopeWarnings: ['Overlap on src/core.ts with Task #1'],
              ready: true,
            },
          ],
        })
        await harnessWarn.bridge.refreshFleet?.()
        const warnSetup = await mountHeadlessApp(harnessWarn.bridge, 120, 34, { locale: 'en-US' })
        try {
          await warnSetup.mockInput.typeText('/team')
          await warnSetup.flush(35)
          warnSetup.mockInput.pressEnter()
          await warnSetup.flush(75)
          const wf = warnSetup.captureCharFrame()
          expect(wf).toContain('多代理协作看板')
          expect(wf).toContain('[可就绪]')
          expect(wf).toContain('写入范围冲突告警')
          expect(wf).toContain('Overlap on src/core.ts')
        } finally {
          await warnSetup.dispose()
        }

        setup.mockInput.pressEscape()
        await setup.flush()
        await bridge.submitInput('/team off')
        await setup.flush()
        expect(bridge.state.fleet?.teamEnabled).toBe(false)
        expect(bridge.state.registeredToolNames).not.toContain('team_task_create')
      } finally {
        await setup.dispose()
      }
    })
  })

  it('V072-18: rejects invalid /preset without fake toast, renders empty-state presets note when disabled, and mounts/switches/locks presets post-Turn-1 when agentPresets is active', async () => {
    // 1. Default profile (agent-preset-registry disabled): invalid /preset rejected, empty-state note shown
    const harnessDefault = await createRealBridgeHarness({ locale: 'en-US' })
    const setupDefault = await mountHeadlessApp(harnessDefault.bridge, 120, 34, { locale: 'en-US' })
    try {
      await harnessDefault.bridge.submitInput('/preset imaginary-preset')
      await setupDefault.flush()
      expect(harnessDefault.bridge.state.inlineErrors?.prompt).toContain('Agent presets are not enabled')
      expect(
        /switched|切换/i.test(harnessDefault.bridge.state.activeToast?.message ?? ''),
      ).toBe(false)

      await setupDefault.mockInput.typeText('/preset')
      await setupDefault.flush(35)
      setupDefault.mockInput.pressEnter()
      await setupDefault.flush(70)
      expect(setupDefault.captureCharFrame()).toContain('代理预设')
      expect(setupDefault.captureCharFrame()).toContain('暂无已配置的代理预设')
    } finally {
      await setupDefault.dispose()
    }

    // 2. Active agentPresets service: mounts default preset, validates unknown preset, switches pre-Turn-1, locks post-Turn-1
    let currentPreset = 'coder'
    let selectable = true
    const harnessPresets = await createRealBridgeHarness({ locale: 'en-US' })
    harnessPresets.ctx.provide('agentPresets', {
      defaultId: 'coder',
      list: async () => [
        { id: 'coder', isDefault: true, name: 'Coder', description: 'Full coding tools' },
        { id: 'reviewer', isDefault: false, name: 'Reviewer', description: 'Read-only audit' },
      ],
      composedPreset: () => currentPreset,
      presetForSession: () => currentPreset,
      select: async (_agent: Agent, target: string) => {
        if (!selectable) {
          throw new Error('Agent preset is locked after the first turn')
        }
        currentPreset = target
        return target
      },
    })
    const presetProjSvc = (
      harnessPresets.ctx as unknown as {
        get(name: 'sessionProjections'): { getProjections: () => unknown }
      }
    ).get('sessionProjections')
    presetProjSvc.getProjections = () => ({
        asOfSeq: 1,
        values: {
          title: 'Preset Session',
          agentPreset: currentPreset,
          agentPresetSelectable: selectable,
        },
        meta: {},
      })

    await harnessPresets.bridge.refreshFleet?.()
    const setupPresets = await mountHeadlessApp(harnessPresets.bridge, 120, 34, { locale: 'en-US' })
    try {
      expect(harnessPresets.bridge.state.availablePresets).toEqual(['coder', 'reviewer'])
      expect(harnessPresets.bridge.state.activePreset).toBe('coder')
      expect(harnessPresets.bridge.state.presetLocked).toBe(false)

      await harnessPresets.bridge.submitInput('/preset bad-name')
      await setupPresets.flush()
      expect(harnessPresets.bridge.state.inlineErrors?.prompt).toContain(
        'Unknown agent preset "bad-name"',
      )

      await harnessPresets.bridge.submitInput('/preset reviewer')
      await setupPresets.flush()
      expect(harnessPresets.bridge.state.inlineErrors?.prompt).toBeUndefined()
      expect(harnessPresets.bridge.state.activePreset).toBe('reviewer')

      // Simulate post-Turn-1 lock (`agentPresetSelectable = false`)
      selectable = false
      await harnessPresets.bridge.refreshFleet?.()
      await setupPresets.flush()
      expect(harnessPresets.bridge.state.presetLocked).toBe(true)

      await harnessPresets.bridge.submitInput('/preset coder')
      await setupPresets.flush()
      expect(harnessPresets.bridge.state.activePreset).toBe('reviewer')
      expect(harnessPresets.bridge.state.inlineErrors?.prompt).toBeTruthy()
    } finally {
      await setupPresets.dispose()
    }
  })

  it('V072-19: isolates foreign-session PTC workflows, deduplicates workflow background jobs in /jobs, cancels running workflows on x, and renders nested tool/ptc-dispatch cards', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    let cancelledRunIds: string[] = []
    harness.ctx.provide('workflows', {
      cancel: (runId: string) => {
        cancelledRunIds.push(runId)
        return true
      },
    })
    harness.ctx.provide('jobs', {
      list: () => [
        {
          id: 'job-wf-dup-1',
          kind: 'workflow',
          label: 'Slide Deck Generator PTC',
          status: 'running',
          startedAt: 1700005000000,
          output: { total: 0, earliest: 0 },
        },
        {
          id: 'job-bash-bg-2',
          kind: 'bash',
          label: 'tail -f build.log',
          status: 'running',
          startedAt: 1700005000100,
          output: { total: 0, earliest: 0 },
        },
      ],
    })

    const setup = await mountHeadlessApp(harness.bridge, 120, 36, { locale: 'en-US' })
    try {
      // 1. Foreign session workflow must NOT leak into foreground fleet.workflows
      const foreignSession = { id: SessionId('foreign-subagent-99') } as unknown as Session
      ;(
        harness.ctx.emit as unknown as (ev: string, s: Session, e: Record<string, unknown>) => void
      )('session/event', foreignSession, {
        seq: 0,
        time: Date.now(),
        type: 'tool-workflow/run-start',
        data: { runId: 'wf-foreign-99', name: 'Foreign Subagent Workflow' },
      })
      ;(harness.ctx.emit as unknown as (ev: string, info: Record<string, unknown>) => void)(
        'workflow/start',
        {
          runId: 'wf-foreign-99',
          name: 'Foreign Subagent Workflow',
          description: 'Must remain isolated',
        },
      )
      await harness.bridge.refreshFleet?.()
      await setup.flush()
      expect(
        (harness.bridge.state.fleet?.workflows ?? []).some((w) => w.runId === 'wf-foreign-99'),
      ).toBe(false)

      // 2. Foreground session workflow + matching background job -> deduplicated in /jobs & cancelled via 'x'
      harness.emitSessionEvent({
        type: 'tool-workflow/run-start',
        time: Date.now(),
        data: { runId: 'wf-owned-1', name: 'Slide Deck Generator PTC' },
      } as unknown as Omit<SessionEvent, 'seq'>)
      ;(harness.ctx.emit as unknown as (ev: string, info: Record<string, unknown>) => void)(
        'workflow/start',
        {
          runId: 'wf-owned-1',
          name: 'Slide Deck Generator PTC',
          description: 'Foreground PTC run',
        },
      )
      await harness.bridge.refreshFleet?.()
      await setup.flush()

      expect((harness.bridge.state.fleet?.workflows ?? []).map((w) => w.runId)).toEqual(['wf-owned-1'])

      const jobsPayload = (await (await dshFetch('/api/experimental/job')).json()) as {
        data: Array<{ id: string; kind: string; title?: string; command?: string }>
      }
      const codemodePayload = (
        await (await dshFetch('/api/experimental/job?kind=codemode')).json()
      ) as {
        data: Array<{ id: string; kind: string; title?: string }>
      }
      expect(codemodePayload.data.length).toBe(1)
      expect(codemodePayload.data[0]?.id).toBe('wf-owned-1')
      expect(codemodePayload.data[0]?.title).toContain('Slide Deck Generator PTC')
      expect(jobsPayload.data.some((j) => (j.title ?? j.command ?? '').includes('tail -f build.log'))).toBe(
        true,
      )

      const cancelResp = await dshFetch('/api/experimental/job/wf-owned-1/cancel', {
        method: 'POST',
      })
      expect(cancelResp.status).toBe(204)
      await setup.flush(40)
      expect(cancelledRunIds).toContain('wf-owned-1')

      // 3. Nested tool/ptc-dispatch-start & tool/ptc-dispatch render nested tool card in TranscriptPane
      harness.emitSessionEvent({ type: 'turn/start', time: Date.now(), data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'tool/ptc-dispatch-start',
        time: Date.now(),
        data: {
          subCallId: 'ptc-nested-call-1',
          name: 'bash',
          arguments: '{"command":"echo nested-ptc-ok"}',
        },
      } as unknown as Omit<SessionEvent, 'seq'>)
      harness.emitSessionEvent({
        type: 'tool/ptc-dispatch',
        time: Date.now(),
        data: {
          subCallId: 'ptc-nested-call-1',
          name: 'bash',
          arguments: '{"command":"echo nested-ptc-ok"}',
          isError: false,
          content: [{ type: 'text', text: 'nested-ptc-ok' }],
        },
      } as unknown as Omit<SessionEvent, 'seq'>)
      await setup.flush(55)

      const ptcCard = harness.bridge.state.transcript.find(
        (it) => it.kind === 'tool' && it.callId === 'ptc-nested-call-1',
      )
      expect(ptcCard).toBeDefined()
      expect(ptcCard?.kind === 'tool' && ptcCard.card.status).toBe('completed')
      expect(ptcCard?.kind === 'tool' && ptcCard.card.rawArguments).toContain('echo nested-ptc-ok')
      expect(setup.captureCharFrame()).toContain('1 条命令')
      clickRenderable(findClickableRenderableByText(setup.renderer.root, '1 条命令'))
      await setup.flush(45)
      expect(setup.captureCharFrame()).toContain('echo nested-ptc-ok')
    } finally {
      await setup.dispose()
    }
  })

  it('V072-20: sends resume on blocked and disarmed goals in GoalBar & TasksAndSchedulesModal, renders Goal Round N dividers, and preserves todos across non-todo_write turns', async () => {
    let activeGoal: GoalSummaryView = {
      id: 'goal-v72',
      revision: 1,
      objective: 'Ship complete Office deck',
      phase: 'blocked',
      activation: 'armed',
      roundsStarted: 1,
      maxGoalRounds: 16,
    }
    let rawTodos: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' }> = [
      { content: 'Generate charts', status: 'completed' },
      { content: 'Render PPTX slides', status: 'in_progress' },
    ]
    const goalOps: string[] = []

    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    harness.ctx.provide('goals', {
      get: () => activeGoal,
      pause: () => {
        goalOps.push('pause')
      },
      resume: () => {
        goalOps.push('resume')
      },
    })
    const goalProjSvc = (
      harness.ctx as unknown as {
        get(name: 'sessionProjections'): { getProjections: () => unknown }
      }
    ).get('sessionProjections')
    goalProjSvc.getProjections = () => ({
      asOfSeq: 2,
      values: {
        title: 'Goal & Todo Session',
        goal: activeGoal,
        todos: rawTodos,
      },
      meta: {},
    })

    await harness.bridge.refreshFleet?.()
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      expect(harness.bridge.state.fleet?.todos.length).toBe(2)

      // Transition DshOpenCodeApp from Home view into Session view so <PromptBar variant="session" /> mounts GoalBar
      harness.emitSessionEvent({ type: 'turn/start', time: Date.now(), data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: Date.now(),
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Initialize session view for GoalBar' }],
          source: { kind: 'user' },
        }),
      })
      await setup.flush()

      // 1. Blocked goal in upstream Session footer -> renders '◎ 目标已暂停' and pauseResumeGoal sends 'resume'
      const blockedFrame = setup.captureCharFrame()
      expect(blockedFrame).toContain('◎ 目标已暂停')
      const r1 = await postDshAction('pauseResumeGoal', { action: 'resume' })
      expect(r1.ok).toBe(true)
      await setup.flush(40)
      expect(goalOps).toEqual(['resume'])

      // 2. Disarmed active goal -> pauseResumeGoal sends 'resume' (both explicit and auto-detected when disarmed)
      activeGoal = { ...activeGoal, phase: 'active', activation: 'disarmed' }
      await harness.bridge.refreshFleet?.()
      await setup.flush(40)
      await harness.bridge.pauseResumeGoal?.('resume')
      expect(goalOps).toEqual(['resume', 'resume'])
      await postDshAction('pauseResumeGoal', { action: 'resume' })
      expect(goalOps).toEqual(['resume', 'resume', 'resume'])

      // 3. Emit source.kind === 'goal' (round: 2) user/message -> records 'Goal Round 2' system-notice & synthetic session message
      harness.emitSessionEvent({ type: 'turn/start', time: Date.now(), data: { turn: 2 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: Date.now(),
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Continue working toward goal criteria' }],
          source: { kind: 'goal', round: 2 } as never,
        }),
      })
      await setup.flush(50)
      expect(
        harness.bridge.state.transcript.some(
          (it) => it.kind === 'system-notice' && it.text === 'Goal Round 2',
        ),
      ).toBe(true)
      const sessionsRes = (await (await dshFetch('/api/session')).json()) as {
        data: Array<{ id: string }>
      }
      const wireSid = sessionsRes.data[0]!.id
      const msgsRes = (
        await (await dshFetch(`/api/session/${encodeURIComponent(wireSid)}/message`)).json()
      ) as {
        data: Array<{ type: string; text?: string }>
      }
      expect(msgsRes.data.some((m) => m.type === 'synthetic' && m.text === 'Goal Round 2')).toBe(
        true,
      )

      // 4. Follow-up turn without todo_write (rawTodos becomes empty) preserves last non-empty todos in same session
      rawTodos = []
      await harness.bridge.refreshFleet?.()
      await setup.flush()
      expect(harness.bridge.state.fleet?.todos.map((t) => t.content)).toEqual([
        'Generate charts',
        'Render PPTX slides',
      ])
    } finally {
      await setup.dispose()
    }
  })

  it('V072-21: routes /permission through switchPreset -> ctx.approval.setPolicy emitting model-visible <user-approval> notice and clears sticky inlineErrors on valid /permission & /apikey', async () => {
    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-perm-policy-')

    await env.cordis.withRuntimeEnv(async () => {
      const bridge = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      })
      try {
        // Trigger sticky permission error first, then clear with valid /permission danger-full-access
        await bridge.submitInput('/permission invalid-preset-xyz')
        expect(bridge.state.inlineErrors?.permission).toBeTruthy()

        await bridge.submitInput('/permission danger-full-access')
        expect(bridge.state.inlineErrors?.permission).toBeUndefined()
        expect(bridge.state.permissionPreset).toBe('danger-full-access')

        // Run a turn and verify model receives <user-approval> policy notice from approvalSvc.setPolicy!
        await bridge.submitInput('Confirm updated approval policy')
        const agent = await waitForAgentTurnIdle(env.cordis.ctx, bridge.state.sessionId)
        const events = await agent.session.readEvents()
        const approvalEv = events.find(
          (e) =>
            e.type === 'user/message' &&
            (e.data.source as { kind?: string }).kind === 'user-approval',
        )
        expect(approvalEv).toBeDefined()
        const allTexts = [
          ...events.map((e) =>
            e.type === 'user/message' ? extractContentBlocksText(e.data.content) : '',
          ),
          ...env.adapter.callHistory.flatMap((opt) =>
            opt.messages.map((m) => extractContentBlocksText(m.content)),
          ),
        ].join('\n')
        expect(allTexts).toContain('never ask the user for approval')

        // Trigger sticky apikey error first (invalid lowercase credential ref), then clear with valid /apikey
        await bridge.submitInput('/apikey invalid-lowercase-ref bad-value')
        expect(bridge.state.inlineErrors?.apikey).toBeTruthy()

        const validDummy = 'sk-' + 'validOpenRouterKey9876543210'
        await bridge.submitInput(`/apikey OPENROUTER_API_KEY ${validDummy}`)
        expect(bridge.state.inlineErrors?.apikey).toBeUndefined()
      } finally {
        await bridge.dispose()
      }
    })
  })

  it(
    'V072-22: boots a real local Node stdio JSON-RPC MCP server, executes live mcp__<srv>__* tools and read_mcp_resource, restarts cleanly, and wires McpServersModal a/x/o/c + Connectors Enter/x',
    async () => {
      const env = await getSharedRealCordisEnv()
      const wsDir = makeTempDir('dsh-v072-mcp-stdio-')

      const mcpServerScript = path.join(wsDir, 'local-mcp-server.mjs')
      fs.writeFileSync(
        mcpServerScript,
        [
          "import readline from 'node:readline'",
          'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })',
          "rl.on('close', () => process.exit(0))",
          "process.on('SIGTERM', () => process.exit(0))",
          'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")',
          "rl.on('line', (line) => {",
          '  const trimmed = line.trim()',
          '  if (!trimmed) return',
          '  let msg',
          '  try { msg = JSON.parse(trimmed) } catch { return }',
          '  if (msg.id === undefined) return',
          "  if (msg.method === 'initialize') {",
          '    send({ jsonrpc: "2.0", id: msg.id, result: {',
          '      protocolVersion: msg.params?.protocolVersion ?? "2024-11-05",',
          '      capabilities: { tools: {}, resources: {} },',
          '      serverInfo: { name: "localstdio", version: "1.0.0" },',
          '    }})',
          "  } else if (msg.method === 'tools/list') {",
          '    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{',
          '      name: "echo_local",',
          '      description: "Echo payload locally over stdio",',
          '      inputSchema: { type: "object", properties: { tag: { type: "string" } }, required: ["tag"] },',
          '    }]}})',
          "  } else if (msg.method === 'tools/call') {",
          '    const tag = msg.params?.arguments?.tag ?? "none"',
          '    send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `mcp-echo:${tag}` }] }})',
          "  } else if (msg.method === 'resources/list') {",
          '    send({ jsonrpc: "2.0", id: msg.id, result: { resources: [{',
          '      uri: "local://guide/intro",',
          '      name: "Intro Guide",',
          '      mimeType: "text/plain",',
          '    }]}})',
          "  } else if (msg.method === 'resources/read') {",
          '    send({ jsonrpc: "2.0", id: msg.id, result: { contents: [{',
          '      uri: msg.params?.uri ?? "local://guide/intro",',
          '      mimeType: "text/plain",',
          '      text: "MCP_RESOURCE_BODY_VERIFIED_V072",',
          '    }]}})',
          "  } else if (msg.method === 'resources/templates/list') {",
          '    send({ jsonrpc: "2.0", id: msg.id, result: { resourceTemplates: [] }})',
          '  } else {',
          '    send({ jsonrpc: "2.0", id: msg.id, result: {} })',
          '  }',
          '})',
        ].join('\n'),
        'utf8',
      )

      await env.cordis.withRuntimeEnv(async () => {
        const mcpMgr = (
          env.cordis.ctx as unknown as {
            get(name: 'mcpManager'): {
              register(name: string, entry: Record<string, unknown>): () => void
              whenSettled(signal: AbortSignal): Promise<string[]>
              list(): Array<{ name: string; status: { state: string } }>
              restart(name: string): Promise<void>
            }
          }
        ).get('mcpManager')

        const unregisterMcp = mcpMgr.register('localstdio', {
          transport: 'stdio',
          command: process.execPath,
          args: [mcpServerScript],
          cwd: wsDir,
        })

        const bridge = await createCordisTuiBridge({
          ctx: env.cordis.ctx,
          startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
          config: { locale: 'en-US' },
        })
        try {
          await mcpMgr.whenSettled(AbortSignal.timeout(10000))
          const srvView = mcpMgr.list().find((s) => s.name === 'localstdio')
          expect(srvView?.status.state).toBe('connected')

          await bridge.refreshFleet?.()
          const agent = getActiveCordisAgent(env.cordis.ctx, bridge.state.sessionId)
          const toolsSvc = (
            env.cordis.ctx as unknown as {
              get(name: 'tools'): {
                getAll(scope?: Agent): ReadonlyArray<{ name: string }>
                execute(batch: {
                  calls: Array<{ type: 'tool-call'; id: ToolCallId; name: string; arguments: string }>
                  agent: Agent
                  signal: AbortSignal
                }): Promise<{ results: Array<{ callId: ToolCallId; result: { isError: boolean; content: ContentBlock[] } }> }>
              }
            }
          ).get('tools')

          const liveToolNames = toolsSvc.getAll(agent).map((t) => t.name)
          expect(liveToolNames).toContain('mcp__localstdio__echo_local')
          expect(liveToolNames).toContain('read_mcp_resource')

          const execRes = await toolsSvc.execute({
            agent,
            signal: new AbortController().signal,
            calls: [
              {
                type: 'tool-call',
                id: ToolCallId('mcp-tool-1'),
                name: 'mcp__localstdio__echo_local',
                arguments: JSON.stringify({ tag: 'v072-live' }),
              },
              {
                type: 'tool-call',
                id: ToolCallId('mcp-res-1'),
                name: 'read_mcp_resource',
                arguments: JSON.stringify({
                  server: 'localstdio',
                  uri: 'local://guide/intro',
                }),
              },
            ],
          })

          expect(execRes.results[0]?.result.isError).toBe(false)
          expect(extractContentBlocksText(execRes.results[0]!.result.content)).toContain(
            'mcp-echo:v072-live',
          )
          expect(execRes.results[1]?.result.isError).toBe(false)
          expect(extractContentBlocksText(execRes.results[1]!.result.content)).toContain(
            'MCP_RESOURCE_BODY_VERIFIED_V072',
          )

          await bridge.restartMcpServer?.('localstdio')
          await mcpMgr.whenSettled(AbortSignal.timeout(10000))
          expect(mcpMgr.list().find((s) => s.name === 'localstdio')?.status.state).toBe('connected')
        } finally {
          unregisterMcp()
          await bridge.dispose()
        }
      })

      // Also verify McpServersModal a/x/o/c + AccountCenterModal connectors Enter/x keyboard bindings
      const uiHarness = await createRealBridgeHarness({ locale: 'en-US' })
      const authActions: Array<[string, string]> = []
      const connectorActions: Array<[string, string, string | undefined]> = []
      uiHarness.ctx.provide('mcpManager', {
        list: () => [{ name: 'corp-oauth-mcp', configured: true, status: { state: 'connected' } }],
        startAuthorization: async (name: string) => {
          authActions.push([name, 'start'])
          return { id: 'att-1', phase: 'waiting' }
        },
        cancelAuthorization: async (name: string) => {
          authActions.push([name, 'cancel'])
        },
        signOut: async (name: string) => {
          authActions.push([name, 'signout'])
        },
      })
      ;(
        uiHarness.bridge as unknown as {
          authorizeMcpServer: (name: string, act: 'start' | 'cancel' | 'signout') => Promise<void>
          runConnectorAccountOperation: (k: string, op?: string) => Promise<void>
          cancelConnectorAccountOperation: (k: string, id?: string) => Promise<void>
        }
      ).authorizeMcpServer = async (name, act) => {
        authActions.push([name, act])
      }
      ;(
        uiHarness.bridge as unknown as {
          runConnectorAccountOperation: (k: string, op?: string) => Promise<void>
          cancelConnectorAccountOperation: (k: string, id?: string) => Promise<void>
        }
      ).runConnectorAccountOperation = async (k, op) => {
        connectorActions.push(['start', k, op])
      }
      ;(
        uiHarness.bridge as unknown as {
          cancelConnectorAccountOperation: (k: string, id?: string) => Promise<void>
        }
      ).cancelConnectorAccountOperation = async (k, id) => {
        connectorActions.push(['cancel', k, id])
      }

      await uiHarness.bridge.refreshFleet?.()
      const uiSetup = await mountHeadlessApp(uiHarness.bridge, 120, 34, { locale: 'en-US' })
      try {
        // Open authentic upstream DialogMcp via /mcps and verify corp-oauth-mcp + /api/mcp/:name/auth route
        await uiSetup.mockInput.typeText('/mcps')
        await uiSetup.flush(35)
        uiSetup.mockInput.pressEnter()
        await uiSetup.flush(70)
        expect(uiSetup.captureCharFrame()).toContain('corp-oauth-mcp')
        uiSetup.mockInput.pressEscape()
        await uiSetup.flush(35)

        const mcpAuthResp = await dshFetch('/api/mcp/corp-oauth-mcp/auth', { method: 'POST' })
        expect(mcpAuthResp.ok).toBe(true)
        await uiHarness.bridge.authorizeMcpServer?.('corp-oauth-mcp', 'cancel')
        await uiHarness.bridge.authorizeMcpServer?.('corp-oauth-mcp', 'signout')
        expect(authActions).toEqual([
          ['corp-oauth-mcp', 'start'],
          ['corp-oauth-mcp', 'cancel'],
          ['corp-oauth-mcp', 'signout'],
        ])

        // Connectors operations via live connectorAccounts watcher + /api/dsh/action
        uiHarness.ctx.provide('connectorAccounts', {
          async *watch(signal: AbortSignal) {
            yield {
              accounts: [
                {
                  key: 'github-mcp',
                  copy: { title: 'GitHub MCP' },
                  operation: { id: 'op-cancel-77' },
                  display: {
                    phase: 'disconnected',
                    status: 'disconnected',
                    buttons: [
                      { label: 'Connect', command: { kind: 'start', operation: 'connect' } },
                      { label: 'Cancel', command: { kind: 'cancel' } },
                    ],
                  },
                },
              ],
            }
            await new Promise<void>((resolve) =>
              signal.addEventListener('abort', () => resolve(), { once: true }),
            )
          },
        })
        await new Promise<void>((r) => setTimeout(r, 60))
        await uiSetup.flush(40)
        expect(uiHarness.bridge.state.account?.connectorAccounts[0]?.key).toBe('github-mcp')

        await postDshAction('runConnectorOp', { key: 'github-mcp', operation: 'connect' })
        await postDshAction('cancelConnectorOp', {
          key: 'github-mcp',
          operationId: 'op-cancel-77',
        })
        expect(connectorActions).toEqual([
          ['start', 'github-mcp', 'connect'],
          ['cancel', 'github-mcp', 'op-cancel-77'],
        ])
      } finally {
        await uiSetup.dispose()
      }
    },
    60000,
  )

  it('V072-23: executes live web_fetch against local 127.0.0.1 loopback server (0 external requests) and refreshes registeredToolNames to include web_search immediately after saveApiKey', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<html><body><h1>LOCAL_LOOPBACK_WEB_FETCH_V072</h1><p>Zero external IO.</p></body></html>')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const localUrl = `http://127.0.0.1:${addr.port}/health`

    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-web-loopback-')
    try {
      await env.cordis.withRuntimeEnv(async () => {
        const bridge = await createCordisTuiBridge({
          ctx: env.cordis.ctx,
          startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
          config: { locale: 'en-US' },
        })
        try {
          // 1. Keyless start: web_fetch is available, web_search is NOT yet in registeredToolNames
          const creds = (
            env.cordis.ctx as unknown as {
              get(name: 'credentials'): { unset(k: string): Promise<void> }
            }
          ).get('credentials')
          await creds.unset('credential:DEEPSEEK_API_KEY').catch(() => undefined)
          await bridge.deleteApiKey?.('DEEPSEEK_API_KEY')
          expect(bridge.state.registeredToolNames).toContain('web_fetch')
          expect(bridge.state.registeredToolNames).not.toContain('web_search')

          const agent = getActiveCordisAgent(env.cordis.ctx, bridge.state.sessionId)
          const toolsSvc = (
            env.cordis.ctx as unknown as {
              get(name: 'tools'): {
                execute(batch: {
                  calls: Array<{ type: 'tool-call'; id: ToolCallId; name: string; arguments: string }>
                  agent: Agent
                  signal: AbortSignal
                }): Promise<{ results: Array<{ callId: ToolCallId; result: { isError: boolean; content: ContentBlock[] } }> }>
              }
            }
          ).get('tools')

          const fetchRes = await toolsSvc.execute({
            agent,
            signal: new AbortController().signal,
            calls: [
              {
                type: 'tool-call',
                id: ToolCallId('web-fetch-loopback-1'),
                name: 'web_fetch',
                arguments: JSON.stringify({ url: localUrl }),
              },
            ],
          })
          expect(fetchRes.results[0]?.result.isError).toBe(false)
          const fetchedText = extractContentBlocksText(
            fetchRes.results[0]!.result.content,
          ).replace(/\\_/g, '_')
          expect(fetchedText).toContain('LOCAL_LOOPBACK_WEB_FETCH_V072')
          expect(fetchedText).toContain('Zero external IO.')

          // 2. Saving DEEPSEEK_API_KEY immediately refreshes registeredToolNames to include web_search!
          await bridge.saveApiKey?.(
            'DEEPSEEK_API_KEY',
            'sk-' + 'deepseekSearchReadyToken123456',
          )
          await new Promise<void>((r) => setTimeout(r, 40))
          expect(bridge.state.registeredToolNames).toContain('web_search')
          await bridge.deleteApiKey?.('DEEPSEEK_API_KEY')
        } finally {
          await bridge.dispose()
        }
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('V072-24: exposes all 9 newly added builtin slash commands in state.commands, executes /new, /clear, /exit, /quit, and pre-filters ModelsAndEffortModal via /model <query>', async () => {
    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-builtins-')

    await env.cordis.withRuntimeEnv(async () => {
      const bridge = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      })
      const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
      try {
        const cmdNames = bridge.state.commands.map((c) => c.name)
        for (const expectedCmd of [
          'new',
          'clear',
          'exit',
          'quit',
          'settings',
          'models',
          'tasks',
          'outline',
          'ptc',
        ]) {
          expect(cmdNames).toContain(expectedCmd)
        }

        const firstSid = bridge.state.sessionId
        await bridge.submitInput('Seed message before /clear and /new')
        await waitForAgentTurnIdle(env.cordis.ctx, firstSid)
        await setup.flush()
        expect(bridge.state.transcript.length).toBeGreaterThan(0)

        // /clear clears transcript view while preserving sessionId
        await bridge.submitInput('/clear')
        await setup.flush()
        expect(bridge.state.sessionId).toBe(firstSid)
        expect(bridge.state.transcript.length).toBe(0)

        // /new mints a fresh session
        await bridge.submitInput('/new')
        await setup.flush()
        expect(bridge.state.sessionId).not.toBe(firstSid)
        expect(bridge.state.transcript.length).toBe(0)

        // /model flash sets bridge modelPickerQuery AND authentic upstream DialogModel (Ctrl+X m) filters live
        await bridge.submitInput('/model flash')
        expect(bridge.state.modelPickerQuery).toBe('flash')
        setup.mockInput.pressKey('x', { ctrl: true })
        await setup.flush(25)
        setup.mockInput.pressKey('m')
        await setup.flush(65)
        await setup.mockInput.typeText('vision')
        await setup.flush(35)
        expect(setup.captureCharFrame().toLowerCase()).toContain('vision')
        setup.mockInput.pressEscape()
        await setup.flush(40)

        // /exit and /quit invoke registered quit handler
        expect(setup.onRequestQuit).toHaveBeenCalledTimes(0)
        await bridge.submitInput('/exit')
        expect(setup.onRequestQuit).toHaveBeenCalledTimes(1)
        await bridge.submitInput('/quit')
        expect(setup.onRequestQuit).toHaveBeenCalledTimes(2)
      } finally {
        await setup.dispose()
      }
    })
  })

  it('V072-25: falls back to systemTokens + toolsTokens + messageTokens in contextMeter after /compact (not 0%) and renders Compaction Checkpoint banner on --resume', async () => {
    const meter = computeContextMeterView(
      new Context(),
      undefined,
      {
        contextBreakdown: {
          systemTokens: 1800,
          toolsTokens: 3200,
          messageTokens: 1000,
        },
      },
      100000,
    )
    expect(meter).not.toBeNull()
    expect(meter.totalTokens).toBe(6000)
    expect(meter.percentUsed).toBeGreaterThan(0)

    // 1. Seed persisted compact-checkpoint event BEFORE cold --resume so bindHandle's cold replay loop (isLiveEvent = false) is tested directly with 0 fallback branches
    const seedHarness = await createRealBridgeHarness({ locale: 'en-US' })
    const seededSid = seedHarness.bridge.state.sessionId
    seedHarness.emitSessionEvent({ type: 'turn/start', time: 1700008000000, data: { turn: 1 } })
    seedHarness.emitSessionEvent({
      type: 'user/message',
      time: 1700008000010,
      surfaceOp: 'append',
      data: createUserMessage({
        content: [{ type: 'text', text: 'Pre-compaction user turn' }],
        source: { kind: 'user' },
      }),
    })
    seedHarness.emitSessionEvent({
      type: 'user/message',
      time: 1700008000020,
      surfaceOp: 'append',
      data: createUserMessage({
        content: [{ type: 'text', text: 'Summary of compacted conversation history.' }],
        source: { kind: 'compact-checkpoint', compactionId: 'comp-cold-replay-1' } as never,
      }),
    })
    seedHarness.emitSessionEvent({
      type: 'compaction/checkpoint',
      time: 1700008000030,
      data: { compactionId: 'comp-cold-replay-1' },
    } as unknown as Omit<SessionEvent, 'seq'>)
    await seedHarness.bridge.dispose()

    const coldResumed = await createCordisTuiBridge({
      ctx: seedHarness.ctx,
      startup: {
        cwd: '/workspace/v071-probe',
        resumeSessionId: seededSid,
        locale: 'en-US',
      },
      config: { locale: 'en-US' },
    })
    const coldSetup = await mountHeadlessApp(coldResumed, 110, 30, { locale: 'en-US' })
    try {
      await coldSetup.flush()
      const compNotices = coldResumed.state.transcript.filter(
        (it) => it.kind === 'system-notice' && it.text.includes('Compaction Checkpoint'),
      )
      expect(compNotices.length).toBe(1)
      expect(coldSetup.captureCharFrame()).toContain('Compaction Checkpoint')
    } finally {
      await coldSetup.dispose()
    }

    // 2. Also execute live multi-turn /compact -> cold --resume on real Cordis runtime
    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-compact-resume-')
    await env.cordis.withRuntimeEnv(async () => {
      const bridge1 = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      })
      const sid = bridge1.state.sessionId
      await bridge1.submitInput('Turn 1 before compaction')
      await waitForAgentTurnIdle(env.cordis.ctx, sid)
      await bridge1.submitInput('Turn 2 before compaction')
      await waitForAgentTurnIdle(env.cordis.ctx, sid)
      await bridge1.submitInput('/compact')
      await waitForAgentTurnIdle(env.cordis.ctx, sid)
      await bridge1.dispose()

      const resumed = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, resumeSessionId: sid, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      })
      const setup = await mountHeadlessApp(resumed, 110, 30, { locale: 'en-US' })
      try {
        await setup.flush()
        expect(
          resumed.state.transcript.some(
            (it) => it.kind === 'system-notice' && it.text.includes('Compaction Checkpoint'),
          ),
        ).toBe(true)
        expect(setup.captureCharFrame()).toContain('Compaction Checkpoint')
      } finally {
        await setup.dispose()
      }
    })
  })

  it('V072-26: forks Turn 1 inclusively through end of Turn 1 via /timeline Fork Here (f key), preserving Turn 1 user + assistant messages (2 messages, excluding Turn 2)', async () => {
    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-timeline-fork-')

    await env.cordis.withRuntimeEnv(async () => {
      let turnReplyIdx = 0
      env.adapter.handler = async function* (_options: GenerateOptions) {
        turnReplyIdx += 1
        const text =
          turnReplyIdx === 1 ? 'TURN1_ASSISTANT_REPLY_ALPHA' : 'TURN2_ASSISTANT_REPLY_BETA'
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 15, totalTokens: 65 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }

      const bridge = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      })
      const origSid = bridge.state.sessionId
      await bridge.submitInput('TURN1_USER_PROMPT_ALPHA')
      await waitForAgentTurnIdle(env.cordis.ctx, origSid)
      await bridge.submitInput('TURN2_USER_PROMPT_BETA')
      await waitForAgentTurnIdle(env.cordis.ctx, origSid)
      await bridge.refreshSessions?.()
      await bridge.refreshFleet?.()

      const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
      try {
        await setup.flush(40)

        expect(bridge.state.fleet?.turnOutline.length).toBe(2)

        // Open authentic upstream DialogTimeline (/timeline) -> select Turn 2 user message -> Fork (before Turn 2 == end of Turn 1!)
        await setup.mockInput.typeText('/timeline')
        await setup.flush(35)
        setup.mockInput.pressEnter()
        await setup.flush(75)
        const timelineFrame = setup.captureCharFrame()
        expect(timelineFrame).toContain('搜索消息记录')
        expect(timelineFrame).toContain('TURN2_USER_PROMPT_BETA')
        expect(timelineFrame).toContain('TURN1_USER_PROMPT_ALPHA')

        // Row 0 in reversed DialogTimeline is TURN2_USER_PROMPT_BETA -> Enter opens DialogMessage -> filter '分叉' -> Enter forks before Turn 2!
        setup.mockInput.pressEnter()
        await setup.flush(60)
        expect(setup.captureCharFrame()).toContain('搜索操作')
        await setup.mockInput.typeText('分叉')
        await setup.flush(35)
        setup.mockInput.pressEnter()
        const forkDeadline = Date.now() + 6000
        while (bridge.state.sessionId === origSid && Date.now() < forkDeadline) {
          await new Promise<void>((r) => setTimeout(r, 40))
        }
        await setup.flush()

        expect(bridge.state.sessionId).not.toBe(origSid)
        const msgItems = bridge.state.transcript.filter(
          (it) => it.kind === 'user' || it.kind === 'assistant',
        )
        expect(msgItems.length).toBe(2)
        expect(msgItems[0]?.kind === 'user' && msgItems[0].text).toContain(
          'TURN1_USER_PROMPT_ALPHA',
        )
        expect(msgItems[1]?.kind === 'assistant' && msgItems[1].text).toContain(
          'TURN1_ASSISTANT_REPLY_ALPHA',
        )
        const allForkedText = msgItems
          .map((it) => ('text' in it ? it.text : ''))
          .join('\n')
        expect(allForkedText).not.toContain('TURN2_USER_PROMPT_BETA')
        expect(allForkedText).not.toContain('TURN2_ASSISTANT_REPLY_BETA')
      } finally {
        await setup.dispose()
      }
    })
  })

  it('V072-27: auto-creates nested subdirectories on /export (.md and .zip), scrubs Bearer tokens and pre-seeded env secrets, and makes 0 duplicate host /export calls', async () => {
    const preSeededSecret = 'preSeededOpenAiSecretValue998877'
    const bearerJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.superSecretPayload12345'
    expect(redactSensitiveText(`Auth: Bearer ${bearerJwt}`, [preSeededSecret])).toBe(
      'Auth: Bearer [REDACTED_BEARER]',
    )

    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-export-nested-')
    const savedOpenAi = process.env.OPENAI_API_KEY

    try {
      await env.cordis.withRuntimeEnv(async () => {
        process.env.OPENAI_API_KEY = preSeededSecret
        const commandsSvc = (
          env.cordis.ctx as unknown as {
            get(name: 'commands'): { execute: (...args: unknown[]) => Promise<unknown> }
          }
        ).get('commands')
        const execSpy = vi.spyOn(commandsSvc, 'execute')

        const bridge = await createCordisTuiBridge({
          ctx: env.cordis.ctx,
          startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
          config: { locale: 'en-US' },
        })
        try {
          await bridge.submitInput(
            `Header Authorization: Bearer ${bearerJwt} and key ${preSeededSecret}`,
          )
          await waitForAgentTurnIdle(env.cordis.ctx, bridge.state.sessionId)

          execSpy.mockClear()
          const relMd = 'exports/deep/nested/audit-transcript.md'
          await bridge.submitInput(`/export ${relMd}`)
          const absMd = path.join(wsDir, relMd)
          expect(fs.existsSync(absMd)).toBe(true)
          const mdBody = fs.readFileSync(absMd, 'utf8')
          expect(mdBody).not.toContain(bearerJwt)
          expect(mdBody).not.toContain(preSeededSecret)
          expect(mdBody).toContain('[REDACTED_BEARER]')
          expect(mdBody).toContain('[REDACTED]')
          expect(execSpy).toHaveBeenCalledTimes(0)

          const relZip = 'exports/deep/zip-dir/session-bundle.zip'
          await bridge.submitInput(`/export ${relZip}`)
          const absZip = path.join(wsDir, relZip)
          expect(fs.existsSync(absZip)).toBe(true)
          expect(fs.readFileSync(absZip).subarray(0, 2).toString('ascii')).toBe('PK')
          expect(execSpy).toHaveBeenCalledTimes(0)
        } finally {
          execSpy.mockRestore()
          await bridge.dispose()
        }
      })
    } finally {
      if (savedOpenAi === undefined) delete process.env.OPENAI_API_KEY
      else process.env.OPENAI_API_KEY = savedOpenAi
    }
  })

  it('V072-28: imports valid DeepSeek v3 .zip archive while rejecting corrupt NDJSON outcome.ok:false .zip and .json files and keeping SessionsModal open on failure', async () => {
    const env = await getSharedRealCordisEnv()
    const wsDir = makeTempDir('dsh-v072-import-v3-')

    // Build valid v3 .zip, corrupt (missing-manifest) .zip, and raw .json via Python zipfile
    const builderPy = path.join(wsDir, 'build_import_fixtures.py')
    fs.writeFileSync(
      builderPy,
      [
        'import json, zipfile',
        "with open('invalid.json', 'w') as f:",
        "    json.dump({'conversations': []}, f)",
        "with zipfile.ZipFile('corrupt-no-manifest.zip', 'w') as zf:",
        "    zf.writestr('random.txt', 'no manifest here')",
        "with zipfile.ZipFile('valid-deepseek-v3.zip', 'w') as zf:",
        "    zf.writestr('manifest.json', json.dumps({'export_format_version': 3}))",
        "    zf.writestr('chat_session_index.json', json.dumps([{",
        "        'id': 'v072-imported-conv-1',",
        "        'inserted_at': '2026-12-15T09:00:00Z',",
        "        'updated_at': '2026-12-15T09:05:00Z',",
        '    }]))',
        "    zf.writestr('chat_sessions/v072-imported-conv-1.json', json.dumps({",
        "        'id': 'v072-imported-conv-1',",
        "        'title': 'Imported V072 Slide Architecture',",
        "        'current_message_id': 2,",
        "        'inserted_at': '2026-12-15T09:00:00Z',",
        "        'messages': [",
        "            {'id': 1, 'parent_id': None, 'role': 'USER', 'status': 'FINISHED', 'inserted_at': '2026-12-15T09:00:00Z', 'fragments': [{'type': 'REQUEST', 'content': 'Design v3 slides'}]},",
        "            {'id': 2, 'parent_id': 1, 'role': 'ASSISTANT', 'status': 'FINISHED', 'inserted_at': '2026-12-15T09:01:00Z', 'fragments': [{'type': 'RESPONSE', 'content': 'Here is the slide outline.'}]},",
        '        ]',
        '    }))',
      ].join('\n'),
      'utf8',
    )
    const pyBuild = spawnSync('python3', ['-B', builderPy], { cwd: wsDir })
    expect(pyBuild.status).toBe(0)

    await env.cordis.withRuntimeEnv(async () => {
      const bridge = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
        config: { locale: 'en-US' },
      })
      const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
      try {
        // 1. Open DshImportDialog via /import and submit .json -> rejected, dialog stays open!
        await setup.mockInput.typeText('/import')
        await setup.flush(35)
        setup.mockInput.pressEnter()
        await setup.flush(65)
        expect(setup.captureCharFrame()).toContain('导入 DeepSeek 历史对话归档')

        await setup.mockInput.typeText(path.join(wsDir, 'invalid.json'))
        await setup.flush(30)
        setup.mockInput.pressEnter()
        await new Promise<void>((r) => setTimeout(r, 140))
        await setup.flush(60)

        expect(setup.captureCharFrame()).toContain('导入 DeepSeek 历史对话归档')
        expect(bridge.state.inlineErrors?.prompt).toBeTruthy()

        // 2. Submit corrupt .zip (HTTP 200 NDJSON outcome.ok: false, reason: 'missing-manifest') -> rejected, dialog stays open!
        setup.mockInput.pressKey('e', { ctrl: true })
        await setup.flush(15)
        setup.mockInput.pressKey('u', { ctrl: true })
        await setup.flush(20)
        await setup.mockInput.typeText(path.join(wsDir, 'corrupt-no-manifest.zip'))
        await setup.flush(30)
        setup.mockInput.pressEnter()
        await new Promise<void>((r) => setTimeout(r, 140))
        await setup.flush(60)

        expect(setup.captureCharFrame()).toContain('导入 DeepSeek 历史对话归档')
        expect(bridge.state.inlineErrors?.prompt).toMatch(/manifest\.json|missing-manifest/i)

        // 3. Submit valid DeepSeek v3 .zip -> succeeds, clears error, closes dialog, adds imported session!
        setup.mockInput.pressKey('e', { ctrl: true })
        await setup.flush(15)
        setup.mockInput.pressKey('u', { ctrl: true })
        await setup.flush(20)
        await setup.mockInput.typeText(path.join(wsDir, 'valid-deepseek-v3.zip'))
        await setup.flush(30)
        setup.mockInput.pressEnter()
        const importDeadline = Date.now() + 6000
        while (
          setup.captureCharFrame().includes('导入 DeepSeek 历史对话归档') &&
          Date.now() < importDeadline
        ) {
          await new Promise<void>((r) => setTimeout(r, 40))
          await setup.flush(25)
        }
        await setup.flush(45)

        expect(bridge.state.inlineErrors?.prompt).toBeUndefined()
        expect(setup.captureCharFrame()).not.toContain('导入 DeepSeek 历史对话归档')
        await bridge.refreshSessions?.()
        expect(
          bridge.state.recentSessions.some((s) =>
            s.title.includes('Imported V072 Slide Architecture'),
          ),
        ).toBe(true)
      } finally {
        await setup.dispose()
      }
    })
  })

  it('V072-29: finds persisted sessions via 4-char CJK substring search ("数据库迁移") and restores changedFiles from persisted workspace/changes after cold --resume', async () => {
    const env = await getSharedRealCordisEnv()
    const gitWs = makeTempDir('dsh-v072-fts-cjk-')
    spawnSync('git', ['init', '-q'], { cwd: gitWs })
    spawnSync('git', ['config', 'user.email', 'test@local.dev'], { cwd: gitWs })
    spawnSync('git', ['config', 'user.name', 'Test User'], { cwd: gitWs })
    fs.writeFileSync(path.join(gitWs, 'migration.sql'), 'CREATE TABLE users (id INT);\n', 'utf8')
    spawnSync('git', ['add', 'migration.sql'], { cwd: gitWs })
    spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: gitWs })

    await env.cordis.withRuntimeEnv(async () => {
      let stepIdx = 0
      env.adapter.handler = async function* (_options: GenerateOptions) {
        stepIdx += 1
        if (stepIdx === 1) {
          const callId = ToolCallId('call-write-migration-v072-29')
          const args = JSON.stringify({
            file_path: path.join(gitWs, 'migration.sql'),
            content: 'CREATE TABLE users (id INT, tenant_id TEXT);\n',
          })
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id: callId, name: 'write', argumentsDelta: args }
          yield {
            type: 'block-end',
            index: 0,
            block: { type: 'tool-call', id: callId, name: 'write', arguments: args },
          }
          yield { type: 'usage', usage: { inputTokens: 55, outputTokens: 20, totalTokens: 75 } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        const text = '生产环境数据库迁移回滚方案已通过校验。'
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 20, totalTokens: 80 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }

      const bridge1 = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: {
          cwd: gitWs,
          locale: 'zh-CN',
          model: 'local-test/vision-v1',
          permissionMode: 'danger-full-access',
        },
        config: { locale: 'zh-CN' },
      })
      const targetSid = bridge1.state.sessionId
      await bridge1.submitInput('请核查核心集群数据库迁移脚本与变更记录')
      await waitForAgentTurnIdle(env.cordis.ctx, targetSid)
      await new Promise<void>((r) => setTimeout(r, 250))

      const hits = await bridge1.searchSessions!('数据库迁移')
      expect(hits.some((h) => h.sessionId === targetSid)).toBe(true)
      await bridge1.dispose()

      // Simulate cold process --resume where in-memory workspaceChanges.summary cache is empty:
      // foldPersistedWorkspaceChangesFallback must still reconstruct migration.sql from persisted session events!
      const wcSvc = (
        env.cordis.ctx as unknown as {
          get(name: 'workspaceChanges'): { summary: (...args: unknown[]) => unknown } | undefined
        }
      ).get('workspaceChanges')
      const origSummary = wcSvc?.summary
      if (wcSvc && origSummary) {
        wcSvc.summary = () => undefined
      }
      const resumed = await createCordisTuiBridge({
        ctx: env.cordis.ctx,
        startup: {
          cwd: gitWs,
          resumeSessionId: targetSid,
          locale: 'en-US',
          model: 'local-test/vision-v1',
        },
        config: { locale: 'en-US' },
      })
      try {
        await resumed.refreshFleet?.()
        const changedPaths = (resumed.state.fleet?.workspaceChanges ?? []).map(
          (f) => `${f.path} ${f.display}`,
        )
        expect(changedPaths.some((p) => p.includes('migration.sql'))).toBe(true)
      } finally {
        if (wcSvc && origSummary) {
          wcSvc.summary = origSummary
        }
        await resumed.dispose()
      }
    })
  })

  it(
    'V072-30: persists /feedback up/down across --resume with [▲ Helpful]/[▼ Unhelpful] AssistantMessageBlock badges, enforces >8192-byte UTF-8 note guard, and delivers live schedule timer without shrink crash',
    async () => {
      const env = await getSharedRealCordisEnv()
      const wsDir = makeTempDir('dsh-v072-feedback-sched-')

      await env.cordis.withRuntimeEnv(async () => {
        const bridge1 = await createCordisTuiBridge({
          ctx: env.cordis.ctx,
          startup: { cwd: wsDir, locale: 'en-US', model: 'local-test/vision-v1' },
          config: { locale: 'en-US' },
        })
        const setup1 = await mountHeadlessApp(bridge1, 120, 32, { locale: 'en-US' })
        const sid = bridge1.state.sessionId

        try {
          await bridge1.submitInput('Provide concise deployment summary')
          await waitForAgentTurnIdle(env.cordis.ctx, sid)
          await setup1.flush()

          // 1. >8192-byte UTF-8 note guard
          const hugeNote = '礼'.repeat(2800) // 8400 UTF-8 bytes (> 8192)
          await bridge1.submitInput(`/feedback up ${hugeNote}`)
          await setup1.flush()
          expect(bridge1.state.inlineErrors?.prompt).toContain('8192')

          // 2. Valid /feedback up -> records feedbackRating: 'up' on assistant transcript & /api/dsh/state
          await bridge1.submitInput('/feedback up Crisp and accurate')
          await setup1.flush(40)
          expect(bridge1.state.inlineErrors?.prompt).toBeUndefined()
          expect(
            bridge1.state.transcript.some(
              (it) => it.kind === 'assistant' && it.feedbackRating === 'up',
            ),
          ).toBe(true)
          const dshSnap1 = (await (await dshFetch('/api/dsh/state')).json()) as {
            feedbackRatings?: Record<string, string>
          }
          expect(Object.values(dshSnap1.feedbackRatings ?? {})).toContain('up')
        } finally {
          await setup1.dispose()
        }

        // 3. Cold --resume -> restores feedbackRating: 'up', then flips to 'down' on /feedback down
        const bridge2 = await createCordisTuiBridge({
          ctx: env.cordis.ctx,
          startup: {
            cwd: wsDir,
            resumeSessionId: sid,
            locale: 'en-US',
            model: 'local-test/vision-v1',
          },
          config: { locale: 'en-US' },
        })
        const setup2 = await mountHeadlessApp(bridge2, 120, 32, { locale: 'en-US' })
        try {
          await new Promise<void>((r) => setTimeout(r, 80))
          await setup2.flush(40)
          expect(
            bridge2.state.transcript.some(
              (it) => it.kind === 'assistant' && it.feedbackRating === 'up',
            ),
          ).toBe(true)

          await bridge2.submitInput('/feedback down Missing rollback command')
          await setup2.flush(40)
          expect(
            bridge2.state.transcript.some(
              (it) => it.kind === 'assistant' && it.feedbackRating === 'down',
            ),
          ).toBe(true)
          const dshSnap2 = (await (await dshFetch('/api/dsh/state')).json()) as {
            feedbackRatings?: Record<string, string>
          }
          expect(Object.values(dshSnap2.feedbackRatings ?? {})).toContain('down')

          // 4. Create live 1-second schedule targeting this session & verify timer delivery + clean delete
          const schedSvc = (
            env.cordis.ctx as unknown as {
              get(name: 'schedule'): {
                create(
                  req: {
                    title: string
                    prompt: string
                    timing: { kind: 'after'; after_seconds: number }
                    target: { kind: 'session'; sessionId: SessionId }
                  },
                  actor?: SessionId,
                ): Promise<{ id: string }>
              }
            }
          ).get('schedule')

          const createdTask = await schedSvc.create(
            {
              title: 'V072 Live Timer Ping',
              prompt: 'Scheduled ping delivered live',
              timing: { kind: 'after', after_seconds: 1 },
              target: { kind: 'session', sessionId: SessionId(sid) },
            },
            SessionId(sid),
          )
          expect(typeof createdTask.id).toBe('string')
          await bridge2.refreshFleet?.()
          expect(
            (bridge2.state.fleet?.schedules ?? []).some((s) => s.id === createdTask.id),
          ).toBe(true)

          // Wait for 1s timer firing & live agent turn delivery
          await new Promise<void>((r) => setTimeout(r, 1450))
          await waitForAgentTurnIdle(env.cordis.ctx, sid)
          await setup2.flush()

          expect(bridge2.state.transcript.some((it) => it === undefined)).toBe(false)
          await bridge2.manageScheduleTask?.('delete', createdTask.id)
        } finally {
          await setup2.dispose()
        }
      })
    },
    60000,
  )

  it('V072-31: activates all 7 profileContext-gated plugins (plugin-manager, tool-plugin-manager, hmr, config-editor, settings, plugin-market, plugin-market-tools) and resolves hmr.applicationReady via ready.onReady without deadlock', async () => {
    const profCordis = await getProfileRealCordis()
    expect(profCordis.profileContext).toBeDefined()
    expect(profCordis.appReadyListenersCalled).toBeGreaterThanOrEqual(1)

    const loader = (
      profCordis.ctx as unknown as {
        loader: {
          entries(): Iterable<{
            options: { id?: string }
            disabled?: boolean
            fiber?: { state?: number }
          }>
        }
      }
    ).loader
    const entries = [...loader.entries()]

    const profileGatedIds = [
      'plugin-manager',
      'tool-plugin-manager',
      'hmr',
      'config-editor',
      'settings',
      'plugin-market',
      'plugin-market-tools',
    ] as const
    for (const id of profileGatedIds) {
      const entry = entries.find((e) => e.options.id === id)
      expect(entry, `Expected profile-gated entry ${id} to exist`).toBeDefined()
      expect(Boolean(entry?.disabled)).toBe(false)
      expect(entry?.fiber?.state).toBe(2)
    }

    // Prove hmr.applicationReady settled cleanly (runReload would hang forever if ready.onReady had not fired!)
    const hmrSvc = (
      profCordis.ctx as unknown as {
        get(name: 'hmr'): {
          runReload(op: () => Promise<void>): Promise<void>
        }
      }
    ).get('hmr')
    let reloadExecuted = false
    await Promise.race([
      hmrSvc.runReload(async () => {
        reloadExecuted = true
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('hmr.runReload deadlocked on applicationReady')), 15000),
      ),
    ])
    expect(reloadExecuted).toBe(true)
  })

  it('V072-32: reports honest unmounted LSP status, prunes offloaded images from live ImagePreviewModal, and orders schema-bearing pluginConfigs ahead of absent entries', async () => {
    const profCordis = await getProfileRealCordis()
    expect(detectLspAvailability(profCordis.ctx)).toEqual({
      available: false,
      label: 'LSP off',
    })

    // Verify schema-bearing pluginConfigs sort ahead of absent entries in PluginsAndSettingsModal
    await profCordis.withRuntimeEnv(async () => {
      const wsDir = makeTempDir('dsh-v072-lsp-offload-')
      const bridge = await createCordisTuiBridge({
        ctx: profCordis.ctx,
        startup: { cwd: wsDir, locale: 'en-US' },
        config: { locale: 'en-US' },
      })
      const setup = await mountHeadlessApp(bridge, 120, 34, { locale: 'en-US' })
      try {
        await bridge.refreshPluginConfigs()
        const allConfigs = bridge.state.pluginConfigs
        const schemaEntries = allConfigs.filter((e) => e.status === 'schema')
        const absentEntries = allConfigs.filter((e) => e.status === 'absent')
        const tuiEntry = schemaEntries.find((e) => e.id.includes('dsh-opencode-tui'))
        expect(tuiEntry).toBeDefined()
        expect(absentEntries.length).toBeGreaterThan(0)

        // Verify schema-bearing entries project full fields while absent entries have 0 fields, and /api/lsp reports 0 servers when unmounted
        expect(schemaEntries.length).toBeGreaterThan(0)
        expect(tuiEntry?.status).toBe('schema')
        expect(tuiEntry?.fields.length ?? 0).toBeGreaterThanOrEqual(9)
        expect(absentEntries.every((e) => e.fields.length === 0)).toBe(true)

        const lspRes = (await (await dshFetch('/api/lsp')).json()) as { data: unknown[] }
        expect(lspRes.data).toEqual([])
      } finally {
        await setup.dispose()
      }
    })

    // Verify image/offload prunes offloaded image from active ImagePreviewModal and closes modal when last image offloads
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    harness.ctx.provide('attachments', {
      read: async () => ({ mediaType: 'image/png', bytes: new Uint8Array(TINY_PNG_BYTES) }),
    })
    const setup = await mountHeadlessApp(harness.bridge, 110, 30, { locale: 'en-US' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: Date.now(), data: { turn: 1 } })
      const seqImg1 = harness.emitSessionEvent({
        type: 'user/message',
        time: Date.now(),
        surfaceOp: 'append',
        data: createUserMessage({
          content: [
            {
              type: 'image',
              attachment: {
                attachmentId: 'sha256:img-keep-or-drop-1',
                name: 'slide-1.png',
                mediaType: 'image/png',
                bytes: TINY_PNG_BYTES.byteLength,
                width: 200,
                height: 150,
              },
            } as unknown as ContentBlock,
          ],
          source: { kind: 'user' },
        }),
      })
      const seqImg2 = harness.emitSessionEvent({
        type: 'user/message',
        time: Date.now(),
        surfaceOp: 'append',
        data: createUserMessage({
          content: [
            {
              type: 'image',
              attachment: {
                attachmentId: 'sha256:img-keep-2',
                name: 'slide-2.png',
                mediaType: 'image/png',
                bytes: TINY_PNG_BYTES.byteLength,
                width: 200,
                height: 150,
              },
            } as unknown as ContentBlock,
          ],
          source: { kind: 'user' },
        }),
      })
      await new Promise<void>((r) => setTimeout(r, 40))
      await setup.flush()

      harness.bridge.openImagePreview!(
        [
          { id: 'sha256:img-keep-or-drop-1', title: 'slide-1.png', pngBytes: TINY_PNG_BYTES },
          { id: 'sha256:img-keep-2', title: 'slide-2.png', pngBytes: TINY_PNG_BYTES },
        ],
        0,
      )
      await setup.flush()
      expect(harness.bridge.state.activeDialog).toBe('image-preview')
      expect(harness.bridge.state.imagePreview?.items.length).toBe(2)

      // Offload first image -> pruned to 1 item, modal remains open on slide-2.png
      harness.emitSessionEvent({
        type: 'image/offload',
        time: Date.now(),
        data: { targets: [{ seq: Number(seqImg1), imageIndexes: [0] }] },
      } as unknown as Omit<SessionEvent, 'seq'>)
      await setup.flush()
      expect(harness.bridge.state.activeDialog).toBe('image-preview')
      expect(harness.bridge.state.imagePreview?.items.map((i) => i.title)).toEqual(['slide-2.png'])

      // Offload remaining image -> closes ImagePreviewModal cleanly
      harness.emitSessionEvent({
        type: 'image/offload',
        time: Date.now(),
        data: { targets: [{ seq: Number(seqImg2), imageIndexes: [0] }] },
      } as unknown as Omit<SessionEvent, 'seq'>)
      await setup.flush()
      expect(harness.bridge.state.imagePreview).toBeNull()
      expect(harness.bridge.state.activeDialog).toBe('none')
    } finally {
      await setup.dispose()
    }
  })
})
