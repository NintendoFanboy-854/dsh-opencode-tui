/**
 * End-to-end DSH <-> Upstream OpenCode TUI in-process adapter and runtime mount controller
 * (`src/dsh-adapter/index.ts`).
 *
 * Wires `CordisTuiBridge` + Cordis `Context` to authentic upstream OpenCode TUI (`src/upstream/tui/app.tsx`)
 * via in-process HTTP/SSE transport (`http://dsh.local`), isolated sandbox paths, and live `.volatile()` config sync.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { CliRenderer, ThemeMode } from '@opentui/core'
import { Global } from '@opencode/util/global'
import { Effect, FileSystem } from 'effect'
import { createEffect, createRoot } from 'solid-js'
import { isPlainRecord, resolvePlainTuiConfig, safeCtxGet } from '../bridge/adaptive-schema.ts'
import type {
  CordisTuiBridge,
  DshTuiPluginConfig,
  ThemeModeName,
  ThemeName,
  TuiStartupOptions,
} from '../types.ts'
import { run as runUpstreamTui } from '../upstream/tui/app.tsx'
import type * as UpstreamConfig from '../upstream/tui/config/index.tsx'
import { createAuthRoutes } from './auth-routes.ts'
import { createCatalogRoutes } from './catalog-routes.ts'
import { createDeepSeekApiRoutes } from './deepseek-api-routes.ts'
import { createDshSseBus, type ExtendedDshSseBus } from './event-bus.ts'
import { createFleetRoutes } from './fleet-routes.ts'
import { createDshIdCodec } from './id-codec.ts'
import { createInteractionRoutes } from './interaction-routes.ts'
import { createDshMediaStore, type ExtendedDshMediaStore } from './media-store.ts'
import {
  getDshInProcessFetch,
  notifyDshStateRefresh,
  setDshInProcessFetch,
} from './plugins/index.ts'
import { createInProcessFetch, type InProcessFetch } from './router.ts'
import { createSessionRoutes } from './session-routes.ts'
import type {
  DshAdapterSharedContext,
  DshLocationEnvelope,
  RouteHandler,
} from './shared-types.ts'

export * from './shared-types.ts'
export * from './id-codec.ts'
export * from './event-bus.ts'
export * from './media-store.ts'
export * from './router.ts'
export * from './deepseek-api-routes.ts'
export * from './plugins/index.ts'

export interface CreateDshOpenCodeAdapterOptions {
  readonly bridge: CordisTuiBridge
  readonly ctx?: Context
  readonly startup?: TuiStartupOptions
  readonly config?: DshTuiPluginConfig
}

export interface DshOpenCodeAdapter {
  readonly shared: DshAdapterSharedContext
  readonly idCodec: DshAdapterSharedContext['idCodec']
  readonly sse: ExtendedDshSseBus
  readonly media: ExtendedDshMediaStore
  readonly fetch: InProcessFetch
  getLocation(): DshLocationEnvelope
  dispose(): Promise<void>
}

export interface MountUpstreamOpenCodeTuiOptions {
  readonly renderer: CliRenderer
  readonly bridge: CordisTuiBridge
  readonly ctx?: Context
  readonly startup?: TuiStartupOptions
  readonly config?: DshTuiPluginConfig
  readonly onRequestQuit?: () => void
  readonly adapter?: DshOpenCodeAdapter
}

export interface MountedUpstreamOpenCodeTui {
  readonly adapter: DshOpenCodeAdapter
  readonly renderer: CliRenderer
  dispose(): Promise<void>
}

let nextInstanceSeq = 1
const patchedRenderers = new WeakSet<CliRenderer>()
const MODULE_ORIGINAL_FETCH: typeof globalThis.fetch | undefined =
  typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined
;(globalThis as Record<string, unknown>).__dshOriginalFetch = MODULE_ORIGINAL_FETCH

const PACKAGE_RUNTIME_VERSION: string = (() => {
  for (const relPath of ['../package.json', '../../package.json']) {
    try {
      const raw = readFileSync(new URL(relPath, import.meta.url), 'utf8')
      const parsed = JSON.parse(raw) as { name?: unknown; version?: unknown }
      if (
        parsed.name === '@local/dsh-opencode-tui' &&
        typeof parsed.version === 'string' &&
        parsed.version.trim().length > 0
      ) {
        return parsed.version.trim()
      }
    } catch {
      // Try next candidate path across bundled dist/index.js and source tree.
    }
  }
  return '0.9.4'
})()

function createFallbackCordisContext(): Context {
  const noopUnsub = () => {}
  return {
    get: () => undefined,
    inject: () => {},
    provide: () => {},
    emit: () => {},
    parallel: async () => {},
    serial: () => undefined,
    bail: () => undefined,
    on: () => noopUnsub,
    once: () => noopUnsub,
    effect: () => noopUnsub,
    plugin: () => ({ dispose: noopUnsub }),
  } as unknown as Context
}

function isForbiddenHomePath(candidate: string): boolean {
  const normalized = path.resolve(candidate)
  return normalized === '/home/spark' || normalized.startsWith('/home/spark/')
}

function resolveIsolatedOpenCodePaths(
  ctx: Context,
  launchCwd: string,
): { readonly paths: Global.Interface; readonly emptyPkgDir: string; readonly instanceDir: string } {
  const candidates: string[] = []

  const homePaths = safeCtxGet<unknown>(ctx, 'homePaths')
  if (typeof homePaths === 'string' && homePaths.trim().length > 0) {
    candidates.push(homePaths.trim())
  } else if (isPlainRecord(homePaths)) {
    for (const key of ['root', 'home', 'dir', 'stateDir', 'dataDir']) {
      const val = homePaths[key]
      if (typeof val === 'string' && val.trim().length > 0) {
        candidates.push(val.trim())
        break
      }
    }
  }

  if (process.env.DSH_HOME?.trim()) {
    candidates.push(process.env.DSH_HOME.trim())
  }
  if (process.env.TMPDIR?.trim()) {
    candidates.push(process.env.TMPDIR.trim())
  }
  const sysTmp = os.tmpdir()
  if (sysTmp?.trim()) {
    candidates.push(sysTmp.trim())
  }
  candidates.push(path.join(launchCwd, '.dsh-opencode-tui-runtime'))

  let baseRoot = path.join(launchCwd, '.dsh-opencode-tui-runtime')
  for (const raw of candidates) {
    const resolved = path.resolve(raw)
    if (!isForbiddenHomePath(resolved)) {
      baseRoot = resolved
      break
    }
  }

  const instanceDir = path.join(baseRoot, 'dsh-opencode-tui-state', `inst-${process.pid}-${nextInstanceSeq++}`)
  const envHome = process.env.HOME?.trim() || os.homedir()?.trim() || ''
  const resolvedUserHome =
    envHome.length > 0 && !isForbiddenHomePath(envHome) && existsSync(path.resolve(envHome))
      ? path.resolve(envHome)
      : path.join(instanceDir, 'home')
  const paths: Global.Interface = {
    home: resolvedUserHome,
    data: path.join(instanceDir, 'data'),
    bin: path.join(instanceDir, 'bin'),
    log: path.join(instanceDir, 'log'),
    cache: path.join(instanceDir, 'cache'),
    config: path.join(instanceDir, 'config'),
    state: path.join(instanceDir, 'state'),
    repos: path.join(instanceDir, 'repos'),
    tmp: path.join(instanceDir, 'tmp'),
  }

  const allDirs: readonly string[] = [
    path.join(instanceDir, 'home'),
    paths.data,
    paths.bin,
    paths.log,
    paths.cache,
    paths.config,
    paths.state,
    paths.repos,
    paths.tmp,
    path.join(paths.cache, 'media'),
  ]
  for (const dir of allDirs) {
    mkdirSync(dir, { recursive: true })
  }

  const emptyPkgDir = path.join(paths.cache, 'empty-pkg')
  mkdirSync(emptyPkgDir, { recursive: true })
  writeFileSync(
    path.join(emptyPkgDir, 'package.json'),
    JSON.stringify({ name: 'dsh-server-plugin-placeholder', version: '0.0.0' }),
    'utf8',
  )

  return { paths, emptyPkgDir, instanceDir }
}

function guardRendererTerminalTitle(renderer: CliRenderer): void {
  if (patchedRenderers.has(renderer)) return
  patchedRenderers.add(renderer)
  const original = renderer.setTerminalTitle.bind(renderer)
  renderer.setTerminalTitle = (title: string) => {
    try {
      original(title)
    } catch {
      // Headless TestRenderer without setupTerminal() throws InvalidPhase on ot_session_control.
    }
  }
}

function mapDshThemeMode(mode: ThemeModeName | undefined): 'dark' | 'light' | 'system' {
  if (mode === 'light') return 'light'
  if (mode === 'dark') return 'dark'
  if (mode === 'auto') return 'system'
  return 'dark'
}

function normalizeStartupModelArg(rawModel: string | undefined, bridge: CordisTuiBridge): string | undefined {
  const clean = rawModel?.trim()
  if (!clean) return undefined
  if (clean.includes('/')) return clean

  const matched = bridge.state.availableModels.find(
    (item) => item.model === clean || item.id === clean || Boolean(item.id?.endsWith(`/${clean}`)),
  )
  if (matched) {
    return `${matched.provider}/${matched.model}`
  }
  const provider = bridge.state.provider?.trim() || 'deepseek-official'
  return `${provider}/${clean}`
}

function safeWriteConfigJson(targetPath: string, info: UpstreamConfig.Info): void {
  try {
    mkdirSync(path.dirname(targetPath), { recursive: true })
    writeFileSync(targetPath, JSON.stringify(info, null, 2), 'utf8')
  } catch {
    // Non-fatal in read-only or torn-down sandboxes.
  }
}

function buildProjectId(directory: string): string {
  const digest = createHash('sha1').update(directory).digest('hex').slice(0, 16)
  return `prj_${digest}`
}

export function createDshOpenCodeAdapter(options: CreateDshOpenCodeAdapterOptions): DshOpenCodeAdapter {
  const { bridge } = options
  const resolvedCtx = options.ctx ?? createFallbackCordisContext()
  const initialCwd = path.resolve(bridge.state.cwd?.trim() || options.startup?.cwd?.trim() || process.cwd())
  const resolvedStartup: TuiStartupOptions = options.startup ?? {
    cwd: initialCwd,
    locale: bridge.state.locale ?? 'zh-CN',
  }

  let currentPlainConfig: DshTuiPluginConfig = resolvePlainTuiConfig(options.config)
  let currentDirectory = initialCwd
  let lastObservedBridgeCwd = bridge.state.cwd?.trim() ? path.resolve(bridge.state.cwd.trim()) : undefined

  const realNetworkFetch: typeof globalThis.fetch | undefined =
    typeof globalThis.fetch === 'function' && globalThis.fetch !== getDshInProcessFetch()
      ? globalThis.fetch.bind(globalThis)
      : (MODULE_ORIGINAL_FETCH !== getDshInProcessFetch() ? MODULE_ORIGINAL_FETCH : undefined)
  if (
    (globalThis as Record<string, unknown>).__dshOriginalFetch === undefined
    && realNetworkFetch !== undefined
  ) {
    ;(globalThis as Record<string, unknown>).__dshOriginalFetch = realNetworkFetch
  }

  const getLocation = (): DshLocationEnvelope => {
    const liveBridgeCwd = bridge.state.cwd?.trim() ? path.resolve(bridge.state.cwd.trim()) : undefined
    if (liveBridgeCwd && liveBridgeCwd !== lastObservedBridgeCwd) {
      lastObservedBridgeCwd = liveBridgeCwd
      currentDirectory = liveBridgeCwd
    }
    const directory = currentDirectory
    return {
      directory,
      project: {
        id: buildProjectId(directory),
        directory,
        canonical: directory,
      },
    }
  }

  const idCodec = createDshIdCodec()
  const resumeDshId = resolvedStartup.resumeSessionId?.trim()
  if (resumeDshId) {
    const resumeWireId = idCodec.toSessionId(resumeDshId)
    idCodec.bindSessionAlias?.(resumeWireId, resumeDshId)
  }
  const activeBridgeSessionId = bridge.state.sessionId?.trim()
  if (activeBridgeSessionId) {
    const activeWireId = idCodec.toSessionId(activeBridgeSessionId)
    idCodec.bindSessionAlias?.(activeWireId, activeBridgeSessionId)
  }

  const sse = createDshSseBus(getLocation)
  const media = createDshMediaStore()

  const setDirectory = async (nextDirectory: string): Promise<DshLocationEnvelope> => {
    const resolved = path.resolve(currentDirectory, nextDirectory.trim())
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      throw new Error(`目标目录不存在或不是有效文件夹：${nextDirectory}`)
    }
    currentDirectory = resolved
    lastObservedBridgeCwd = resolved
    try {
      process.chdir(resolved)
    } catch {
      // Ignore chdir restrictions in read-only or shared worker contexts.
    }
    await (bridge as unknown as { setWorkingDirectory?: (dir: string) => Promise<void> | void }).setWorkingDirectory?.(resolved)
    const nextLoc = getLocation()
    const now = Date.now()
    sse.emit({
      created: now,
      type: 'project.updated',
      location: nextLoc,
      data: {
        id: nextLoc.project.id,
        directory: nextLoc.project.directory,
        canonical: nextLoc.project.canonical,
        name: path.basename(nextLoc.project.canonical) || 'workspace',
        sandboxes: [nextLoc.project.directory],
        time: { created: now, updated: now, active: now },
      },
    })
    return nextLoc
  }

  const shared: DshAdapterSharedContext = {
    ctx: resolvedCtx,
    bridge,
    cwd: initialCwd,
    startup: resolvedStartup,
    getConfig: () => currentPlainConfig,
    updateConfig: async (mutator) => {
      const draft: Record<string, unknown> = { ...currentPlainConfig }
      mutator(draft)
      currentPlainConfig = {
        ...currentPlainConfig,
        ...(draft as Partial<DshTuiPluginConfig>),
      }
      return { ...currentPlainConfig } as Record<string, unknown>
    },
    location: getLocation,
    setDirectory,
    originalFetch: realNetworkFetch,
    sse,
    media,
    idCodec,
  }

  const catalog = createCatalogRoutes(shared)
  const session = createSessionRoutes(shared)
  const interaction = createInteractionRoutes(shared)
  const fleet = createFleetRoutes(shared)
  const deepseek = createDeepSeekApiRoutes(shared)
  const auth = createAuthRoutes(shared)

  const handlers: readonly RouteHandler[] = [
    interaction.handler,
    fleet.handler,
    deepseek.handler,
    auth.handler,
    catalog,
    session.handler,
  ]

  const inProcessFetch = createInProcessFetch(shared, handlers)
  setDshInProcessFetch(inProcessFetch)

  const unsubSession = session.attachBridgeSync()
  const unsubInteraction = interaction.attachInteractionSync()
  const unsubFleet = fleet.attachFleetSync()
  const unsubDeepSeekTools = deepseek.attachDeepSeekTools()
  const unsubAuth = auth.attachAuthSync()

  // Keep DshFeaturesPlugin (`DshSidebarSection` + live dialogs) reactively synchronized whenever DSH fleet/state updates.
  const unsubPluginRefresh = createRoot((disposePluginRoot) => {
    let initialized = false
    createEffect(() => {
      const st = bridge.state
      const fleetState = st.fleet
      void st.sessionId
      void st.permissionPreset
      void st.activePreset
      void st.transcript.length
      void fleetState?.activeGoal?.objective
      void fleetState?.activeGoal?.phase
      void fleetState?.schedules?.length
      void fleetState?.subagents?.length
      void fleetState?.teamTasks?.length
      void fleetState?.workflows?.length
      void fleetState?.actionCards?.length
      if (!initialized) {
        initialized = true
        return
      }
      notifyDshStateRefresh()
    })
    return disposePluginRoot
  })

  let disposePromise: Promise<void> | undefined

  const dispose = (): Promise<void> => {
    if (disposePromise) return disposePromise
    disposePromise = (async () => {
      for (const unsub of [unsubPluginRefresh, unsubInteraction, unsubFleet, unsubDeepSeekTools, unsubAuth, unsubSession]) {
        try {
          unsub()
        } catch {
          // Ignore teardown errors on already-disposed reactive scopes.
        }
      }
      if (getDshInProcessFetch() === inProcessFetch) {
        setDshInProcessFetch(undefined)
      }
      try {
        sse.closeAll()
      } catch {
        // Ignore stream close errors during shutdown.
      }
      try {
        media.clear()
      } catch {
        // Ignore media cleanup errors during shutdown.
      }
    })()
    return disposePromise
  }

  return {
    shared,
    idCodec,
    sse,
    media,
    fetch: inProcessFetch,
    getLocation,
    dispose,
  }
}

export async function mountUpstreamOpenCodeTui(
  options: MountUpstreamOpenCodeTuiOptions,
): Promise<MountedUpstreamOpenCodeTui> {
  const { renderer, bridge, ctx, startup, config, onRequestQuit } = options
  const adapter = options.adapter ?? createDshOpenCodeAdapter({ bridge, ctx, startup, config })
  const plainConfig = resolvePlainTuiConfig(config)

  if (!process.env.OPENCODE_FAST_BOOT) {
    process.env.OPENCODE_FAST_BOOT = '1'
  }

  guardRendererTerminalTitle(renderer)

  const launchCwd = adapter.getLocation().directory
  const { paths: isolatedPaths, emptyPkgDir, instanceDir } = resolveIsolatedOpenCodePaths(adapter.shared.ctx, launchCwd)
  let instanceDirCleaned = false
  const cleanupInstanceDir = (): void => {
    if (instanceDirCleaned) return
    instanceDirCleaned = true
    try {
      rmSync(instanceDir, { recursive: true, force: true })
    } catch {
      // Ignore cleanup errors on already-removed or read-only directories.
    }
  }
  process.once('exit', cleanupInstanceDir)
  const tuiConfigPath = path.join(isolatedPaths.config, 'tui.json')

  const rawConfiguredTheme: string | undefined =
    startup?.themeName
    ?? plainConfig.themeName
    ?? (bridge.state.themeName && bridge.state.themeName !== 'opencode' ? bridge.state.themeName : undefined)
  const initialThemeName: string =
    !rawConfiguredTheme || rawConfiguredTheme === 'opencode'
      ? 'deepseek'
      : rawConfiguredTheme

  const rawThemeMode: ThemeModeName | undefined =
    startup?.theme
    ?? plainConfig.theme
    ?? bridge.state.themeMode
    ?? 'dark'

  const initialThemeMode = mapDshThemeMode(rawThemeMode)
  const initialShowReasoning =
    plainConfig.showReasoning
    ?? bridge.state.showReasoning
    ?? true

  const rawPlainConfigRecord = plainConfig as Record<string, unknown>
  const rawPlainDebug = isPlainRecord(rawPlainConfigRecord.debug) ? rawPlainConfigRecord.debug : undefined
  const initialTurnTokens: boolean | 'verbose' =
    rawPlainDebug?.turn_tokens === false || rawPlainConfigRecord.turn_tokens === false
      ? false
      : (rawPlainDebug?.turn_tokens === 'verbose' ? 'verbose' : true)

  let currentConfigInfo: UpstreamConfig.Info = {
    highlights: false,
    experimental: {
      rich_media: true,
    },
    debug: {
      turn_tokens: initialTurnTokens,
    },
    theme: {
      name: initialThemeName,
      mode: initialThemeMode,
    },
    prompt: {
      image_preview: true,
    },
    session: {
      thinking: initialShowReasoning ? 'show' : 'hide',
      sidebar: 'auto',
      image_preview: true,
    },
  } as unknown as UpstreamConfig.Info
  safeWriteConfigJson(tuiConfigPath, currentConfigInfo)

  let applyingBridgeSync = false
  let lastSyncedThemeName = initialThemeName
  let lastSyncedThemeMode = initialThemeMode
  let lastSyncedShowReasoning = initialShowReasoning

  const configService: UpstreamConfig.Interface = {
    path: tuiConfigPath,
    get: async () => structuredClone(currentConfigInfo),
    update: async (updater) => {
      const next = structuredClone(currentConfigInfo)
      updater(next)
      currentConfigInfo = next
      safeWriteConfigJson(tuiConfigPath, currentConfigInfo)

      if (!applyingBridgeSync) {
        const updatedName = next.theme?.name
        const updatedMode = next.theme?.mode
        if (updatedName && updatedName !== lastSyncedThemeName) {
          lastSyncedThemeName = updatedName
          try {
            bridge.setTheme?.(
              (updatedName === 'deepseek' ? 'opencode' : updatedName) as ThemeName,
              updatedMode === 'light' ? 'light' : updatedMode === 'dark' ? 'dark' : undefined,
            )
          } catch {
            // Non-custom or upstream-only theme names may not map 1:1 to legacy 6-theme enum.
          }
        } else if (updatedMode && updatedMode !== lastSyncedThemeMode) {
          lastSyncedThemeMode = updatedMode
          if (updatedMode === 'dark' || updatedMode === 'light') {
            try {
              bridge.setTheme?.(bridge.state.themeName, updatedMode)
            } catch {
              // Ignore legacy bridge enum mismatch.
            }
          }
        }
      }

      return structuredClone(currentConfigInfo)
    },
  }

  const unsubBridgeConfig = createRoot((disposeRoot) => {
    createEffect(() => {
      const rawBridgeTheme = bridge.state.themeName
      const nextName =
        !rawBridgeTheme || rawBridgeTheme === 'opencode'
          ? (lastSyncedThemeName === 'deepseek' ? 'deepseek' : (rawBridgeTheme || 'deepseek'))
          : rawBridgeTheme
      const nextMode = mapDshThemeMode(bridge.state.themeMode)
      const nextThinking = bridge.state.showReasoning

      if (
        nextName === lastSyncedThemeName
        && nextMode === lastSyncedThemeMode
        && nextThinking === lastSyncedShowReasoning
      ) {
        return
      }

      lastSyncedThemeName = nextName
      lastSyncedThemeMode = nextMode
      lastSyncedShowReasoning = nextThinking
      applyingBridgeSync = true
      try {
        currentConfigInfo = {
          ...currentConfigInfo,
          theme: {
            ...currentConfigInfo.theme,
            name: nextName,
            mode: nextMode,
          },
          session: {
            ...currentConfigInfo.session,
            thinking: nextThinking ? 'show' : 'hide',
            image_preview: true,
          },
        } as unknown as UpstreamConfig.Info
        safeWriteConfigJson(tuiConfigPath, currentConfigInfo)
      } finally {
        applyingBridgeSync = false
      }
    })
    return disposeRoot
  })

  const resumeDshId = startup?.resumeSessionId?.trim()
  const prePopulatedDshId =
    !resumeDshId && bridge.state.transcript.length > 0
      ? (bridge.state.sessionId?.trim() || 'default')
      : undefined
  const initialTargetDshSessionId = resumeDshId ?? prePopulatedDshId
  let initialWireSessionId: string | undefined
  if (initialTargetDshSessionId) {
    initialWireSessionId = adapter.idCodec.toSessionId(initialTargetDshSessionId)
    adapter.idCodec.bindSessionAlias?.(initialWireSessionId, initialTargetDshSessionId)
  }

  const normalizedModelArg = normalizeStartupModelArg(startup?.model, bridge)
  const initialAgentArg =
    bridge.state.collaborationMode === 'plan'
      ? 'plan'
      : bridge.state.activePreset && bridge.state.activePreset !== 'default' && bridge.state.activePreset !== 'build'
        ? bridge.state.activePreset
        : undefined

  const resolvedHandoffMode: ThemeMode =
    initialThemeMode === 'light'
      ? 'light'
      : initialThemeMode === 'dark'
        ? 'dark'
        : (renderer.themeMode ?? 'dark')

  let resolveMounted!: () => void
  const mountedReady = new Promise<void>((resolve) => {
    resolveMounted = resolve
  })
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  const markMountedAfterSettle = (delayMs: number) => {
    if (settleTimer !== undefined) return
    settleTimer = setTimeout(() => {
      resolveMounted()
    }, delayMs)
    settleTimer.unref?.()
  }

  let handoffIssued = false
  const origRequestRender = renderer.requestRender.bind(renderer)
  renderer.requestRender = () => {
    origRequestRender()
    if (handoffIssued) {
      markMountedAfterSettle(25)
    }
  }

  const endpoint = {
    url: 'http://dsh.local',
  }

  const effectProgram = runUpstreamTui({
    app: {
      name: 'deepseek',
      version: PACKAGE_RUNTIME_VERSION,
      channel: 'stable',
      highlights: [],
    },
    server: {
      endpoint,
      storageKey: 'dsh-local',
      local: true,
      fetch: adapter.fetch,
      cwd: launchCwd,
    },
    cwd: launchCwd,
    args: {
      ...(normalizedModelArg ? { model: normalizedModelArg } : {}),
      ...(initialAgentArg ? { agent: initialAgentArg } : {}),
      ...(startup?.initialPrompt ? { prompt: startup.initialPrompt } : {}),
      ...(initialWireSessionId ? { sessionID: initialWireSessionId } : {}),
    },
    config: configService,
    packages: {
      prepare: async () => ({ directory: emptyPkgDir }),
    },
    terminalHandoff: async () => {
      handoffIssued = true
      return {
        renderer,
        mode: resolvedHandoffMode,
        complete: () => {
          markMountedAfterSettle(15)
        },
      }
    },
  }).pipe(
    Effect.provide(Global.layerWith(isolatedPaths)),
    Effect.provide(FileSystem.layerNoop({})),
  )

  let disposeTask: Promise<void> | undefined
  let quitNotified = false

  const onRendererDestroy = (): void => {
    if (settleTimer !== undefined) {
      clearTimeout(settleTimer)
      settleTimer = undefined
    }
    resolveMounted()
    try {
      unsubBridgeConfig()
    } catch {
      // Ignore already-unsubscribed callback.
    }
    void adapter.dispose().finally(() => {
      process.off('exit', cleanupInstanceDir)
      cleanupInstanceDir()
    })
    if (!quitNotified) {
      quitNotified = true
      onRequestQuit?.()
    }
  }
  renderer.once('destroy', onRendererDestroy)

  const runPromise = Effect.runPromise(effectProgram).catch((err) => {
    resolveMounted()
    if (!renderer.isDestroyed && !disposeTask) {
      throw err
    }
    return undefined
  })

  await Promise.race([
    mountedReady,
    runPromise.then(() => undefined),
  ])

  renderer.requestRender = origRequestRender

  const dispose = (): Promise<void> => {
    if (disposeTask) return disposeTask
    disposeTask = (async () => {
      if (settleTimer !== undefined) {
        clearTimeout(settleTimer)
        settleTimer = undefined
      }
      renderer.off('destroy', onRendererDestroy)
      try {
        unsubBridgeConfig()
      } catch {
        // Ignore already-unsubscribed listener.
      }
      if (!renderer.isDestroyed) {
        try {
          renderer.destroy()
        } catch {
          // Ignore terminal teardown errors on closed streams.
        }
      }
      await Promise.allSettled([
        adapter.dispose(),
        Promise.race([
          runPromise.catch(() => undefined),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 500)
            timer.unref?.()
          }),
        ]),
      ])
      process.off('exit', cleanupInstanceDir)
      cleanupInstanceDir()
    })()
    return disposeTask
  }

  return {
    adapter,
    renderer,
    dispose,
  }
}
