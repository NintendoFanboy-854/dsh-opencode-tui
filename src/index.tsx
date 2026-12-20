/**
 * Cordis plugin entry point for `@local/dsh-opencode-tui`.
 * Keeps `apply(ctx, config)` synchronous, awaits `ctx.get('loader')?.await?.()`
 * inside managed async startup before creating or resuming an Agent, mounts
 * authentic upstream OpenCode TUI via `mountUpstreamOpenCodeTui(...)`, supports
 * keyless cold launch into upstream `<Home />`, `--locale`, `--port`, single-line
 * non-TTY exit `1`, live `.volatile()` settings updates without fiber teardown,
 * and bounded idempotent `800 ms` teardown.
 */

import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { parseCmdline, provideCmdline } from '@deepseek-ai/dsh-cmdline'
import z from '@deepseek-ai/schemastery'
import { createCliRenderer, type CliRenderer } from '@opentui/core'
import { Command } from 'commander'
import {
  DEFAULT_SIDEBAR_MIN_COLUMNS,
  detectTerminalAdaptation,
  isPlainRecord,
  isVolatile,
  resolvePlainTuiConfig,
  safeCtxGet,
} from './bridge/adaptive-schema.ts'
import { createCordisTuiBridge } from './bridge/cordis-store.ts'
import { THEME_REGISTRY } from './bridge/fleet-bridge.ts'
import { sanitizeChildShellEnvironment } from './bridge/host-services.ts'
import {
  mountUpstreamOpenCodeTui,
  type MountedUpstreamOpenCodeTui,
} from './dsh-adapter/index.ts'
import type {
  CollaborationMode,
  CordisTuiBridge,
  DshTuiPluginConfig,
  ConfigThemeName,
  ThemeModeName,
  ThemeName,
  TuiStartupOptions,
  UiLocale,
} from './types.ts'

export { isVolatile, resolvePlainTuiConfig, sanitizeChildShellEnvironment }
export {
  createDshOpenCodeAdapter,
  mountUpstreamOpenCodeTui,
  type CreateDshOpenCodeAdapterOptions,
  type DshOpenCodeAdapter,
  type MountUpstreamOpenCodeTuiOptions,
  type MountedUpstreamOpenCodeTui,
} from './dsh-adapter/index.ts'

import { resolveDshTuiVersion } from './upstream/tui/editor.ts'

const CLI_VERSION = resolveDshTuiVersion()

const VALID_THEMES: readonly ConfigThemeName[] = THEME_REGISTRY.map(
  (entry) => entry.id as ConfigThemeName,
)

const VALID_MODES: readonly ThemeModeName[] = ['dark', 'light']
const VALID_LOCALES: readonly UiLocale[] = ['zh-CN', 'en-US']

export function normalizeCliPermissionPreset(rawMode: string | undefined): string | undefined {
  const clean = rawMode?.trim()
  if (!clean) return undefined
  const lower = clean.toLowerCase()
  if (
    lower === 'bypass'
    || lower === 'yolo'
    || lower === 'bypasspermissions'
    || lower === 'bypass-permissions'
    || lower === 'allow-all'
    || lower === 'unrestricted'
    || lower === 'full-access'
    || lower === 'danger-full-access'
  ) {
    return 'danger-full-access'
  }
  if (lower === 'plan-only' || lower === 'readonly' || lower === 'read-only') {
    return 'read-only'
  }
  if (lower === 'default' || lower === 'ask' || lower === 'workspace-write') {
    return 'workspace-write'
  }
  return clean
}

export const name = 'dsh-opencode-tui'

export const inject: string[] = [
  'cmdlineArgs',
  'agents',
  'sessions',
  'commands',
  'tools',
  'sessionProjections',
  'agentDefaultModel',
]

const rawConfigSchema = z.object({
  themeName: z
    .union(['deepseek', 'opencode', 'tokyonight', 'catppuccin', 'dracula', 'gruvbox', 'nord'])
    .default('deepseek')
    .description('内置配色主题标识')
    .volatile(),
  theme: z
    .union(['dark', 'light'])
    .default('dark')
    .description('Color mode for the selected theme')
    .volatile(),
  locale: z
    .union(['zh-CN', 'en-US'])
    .default('zh-CN')
    .description('User interface language locale (zh-CN or en-US)')
    .volatile(),
  sidebarMinColumns: z
    .natural()
    .min(60)
    .default(DEFAULT_SIDEBAR_MIN_COLUMNS)
    .description('Minimum terminal width in columns required to display the right sidebar')
    .volatile(),
  callbackPort: z
    .natural()
    .max(65535)
    .default(0)
    .description('Loopback OAuth callback port (1-65535, or 0 for ephemeral)'),
  defaultSubmitMode: z
    .union(['followup', 'steer'])
    .default('followup')
    .description('Default prompt delivery mode')
    .volatile(),
  defaultCollaborationMode: z
    .union(['followup', 'steer', 'plan'])
    .default('followup' as CollaborationMode)
    .description('Default 3-state session collaboration mode')
    .volatile(),
  maxTranscriptItems: z
    .natural()
    .min(20)
    .default(500)
    .description('Maximum number of transcript rows retained in reactive state')
    .volatile(),
  leaderTimeoutMs: z
    .natural()
    .min(200)
    .default(1500)
    .description('Timeout in milliseconds for Ctrl+X leader key chords')
    .volatile(),
  showReasoning: z
    .boolean()
    .default(true)
    .description('Show model reasoning blocks in transcript')
    .volatile(),
})

export const Config: z<DshTuiPluginConfig> = new Proxy(rawConfigSchema, {
  apply(target, thisArg, argArray) {
    return resolvePlainTuiConfig(
      Reflect.apply(target, thisArg, argArray) as DshTuiPluginConfig,
    )
  },
}) as unknown as z<DshTuiPluginConfig>

export interface DestroyableCliRenderer {
  readonly isDestroyed?: boolean
  readonly closed?: Promise<void>
  destroy(): void
}

/**
 * Destroy an OpenTUI `CliRenderer` idempotently and await `renderer.closed`
 * within a strict time ceiling well under `installFailLoud`'s 2000 ms budget.
 */
export async function destroyCliRendererSafely(
  renderer: DestroyableCliRenderer | null | undefined,
  timeoutMs = 800,
): Promise<void> {
  if (!renderer) return
  if (!renderer.isDestroyed) {
    try {
      renderer.destroy()
    } catch {
      // Renderer stream may already be closed during SIGHUP or terminal disconnect.
    }
  }
  const closed = renderer.closed
  if (!closed) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      closed.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(10, timeoutMs))
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

function isValidThemeName(candidate: string): candidate is ConfigThemeName {
  return (VALID_THEMES as readonly string[]).includes(candidate)
}

function toBridgeThemeName(candidate: ConfigThemeName): ThemeName {
  return candidate === 'deepseek' ? 'opencode' : candidate
}

function isValidThemeMode(candidate: string): candidate is ThemeModeName {
  return (VALID_MODES as readonly string[]).includes(candidate)
}

function isValidLocale(candidate: string): candidate is UiLocale {
  return (VALID_LOCALES as readonly string[]).includes(candidate)
}

function parseValidCallbackPort(rawPort: string): number | undefined {
  const trimmed = rawPort.trim()
  if (!/^\d+$/.test(trimmed)) return undefined
  const num = Number(trimmed)
  return Number.isInteger(num) && num >= 0 && num <= 65535 ? num : undefined
}

function hasAnyVolatileField(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false
  return Object.values(raw as Record<string, unknown>).some((val) => isVolatile(val))
}

function readLivePlainTuiConfig(ctx: Context, rawConfig?: DshTuiPluginConfig): DshTuiPluginConfig {
  if (hasAnyVolatileField(rawConfig)) {
    return resolvePlainTuiConfig(rawConfig)
  }
  const fiberCfg = (ctx as { fiber?: { effectiveConfig?: unknown } }).fiber?.effectiveConfig
  if (hasAnyVolatileField(fiberCfg)) {
    return resolvePlainTuiConfig(fiberCfg as DshTuiPluginConfig)
  }
  const settingsSvc = safeCtxGet<{
    describe?: (opts?: { redactSecrets?: boolean }) => ReadonlyArray<{ ns: string; value?: unknown }>
  }>(ctx, 'settings')
  if (typeof settingsSvc?.describe === 'function') {
    try {
      const hit = settingsSvc
        .describe({ redactSecrets: true })
        .find((row) => String(row.ns) === name)
      if (isPlainRecord(hit?.value)) {
        return {
          ...resolvePlainTuiConfig(rawConfig),
          ...resolvePlainTuiConfig(hit.value as DshTuiPluginConfig),
        }
      }
    } catch {
      // Fall back to direct config unwrapping when settings inspection throws.
    }
  }
  return resolvePlainTuiConfig(rawConfig)
}

/**
 * Subscribe to `settings/document-updated` (for `dsh-opencode-tui`) and `loader/volatile-update`
 * so live `.volatile()` edits to `themeName`, `theme`, `locale`, and `showReasoning` apply
 * directly to the active `CordisTuiBridge` without tearing down the TUI renderer fiber.
 */
export function bindLiveVolatileTuiSettings(
  ctx: Context,
  rawConfig: DshTuiPluginConfig | undefined,
  getBridge: () => CordisTuiBridge | undefined,
  isDisposed?: () => boolean,
): () => void {
  let lastLiveSnapshot: DshTuiPluginConfig = { ...resolvePlainTuiConfig(rawConfig) }

  const applyLiveVolatileSettings = (): void => {
    if (isDisposed?.()) return
    const activeBridge = getBridge()
    if (!activeBridge) return
    const liveCfg = readLivePlainTuiConfig(ctx, rawConfig)
    const themeChanged =
      liveCfg.themeName !== lastLiveSnapshot.themeName ||
      liveCfg.theme !== lastLiveSnapshot.theme
    if (themeChanged) {
      const targetThemeName: ThemeName =
        liveCfg.themeName && isValidThemeName(liveCfg.themeName)
          ? toBridgeThemeName(liveCfg.themeName)
          : activeBridge.state.themeName
      const targetThemeMode =
        liveCfg.theme && isValidThemeMode(liveCfg.theme)
          ? liveCfg.theme
          : activeBridge.state.themeMode
      if (
        targetThemeName !== activeBridge.state.themeName ||
        targetThemeMode !== activeBridge.state.themeMode
      ) {
        activeBridge.setTheme(targetThemeName, targetThemeMode)
      }
    }
    if (
      liveCfg.locale &&
      isValidLocale(liveCfg.locale) &&
      liveCfg.locale !== lastLiveSnapshot.locale &&
      liveCfg.locale !== activeBridge.state.locale
    ) {
      activeBridge.setLocale?.(liveCfg.locale)
    }
    if (
      typeof liveCfg.showReasoning === 'boolean' &&
      liveCfg.showReasoning !== lastLiveSnapshot.showReasoning &&
      liveCfg.showReasoning !== activeBridge.state.showReasoning
    ) {
      activeBridge.toggleReasoning()
    }
    lastLiveSnapshot = { ...liveCfg }
  }

  const offSettingsUpdated =
    typeof ctx.on === 'function'
      ? ctx.on('settings/document-updated', (ns) => {
          if (String(ns) === name) {
            applyLiveVolatileSettings()
          }
        })
      : undefined
  const offVolatileUpdated =
    typeof ctx.on === 'function'
      ? ctx.on('loader/volatile-update', () => {
          applyLiveVolatileSettings()
        })
      : undefined

  return () => {
    offSettingsUpdated?.()
    offVolatileUpdated?.()
  }
}

interface LoaderAwaitableLike {
  await?: () => Promise<void>
}

export interface BootstrapTuiRuntimeOptions {
  readonly ctx: Context
  readonly startup: TuiStartupOptions
  readonly config?: DshTuiPluginConfig
  readonly isDisposed?: () => boolean
  readonly onBridgeReady?: (bridge: CordisTuiBridge) => void
  readonly createBridge?: typeof createCordisTuiBridge
  readonly mountRenderer?: (bridge: CordisTuiBridge) => Promise<CliRenderer | undefined>
}

export interface BootstrapTuiRuntimeResult {
  readonly bridge: CordisTuiBridge
  readonly renderer?: CliRenderer
}

/**
 * Race-free async TUI runtime bootstrapper:
 * 1. Awaits `ctx.get('loader')?.await?.()` BEFORE creating or resuming an Agent,
 *    ensuring async services such as `@deepseek-ai/dsh-agent-loop` have completed
 *    `[Service.init]()` and registered `ctx.agents.setFactory(...)`.
 * 2. Initializes `CordisTuiBridge` cleanly into `activeDialog: 'none'` even
 *    when zero credentials or API keys exist.
 * 3. Cancels cleanly if the plugin fiber is disposed during startup.
 */
export async function bootstrapTuiRuntime(
  options: BootstrapTuiRuntimeOptions,
): Promise<BootstrapTuiRuntimeResult | undefined> {
  sanitizeChildShellEnvironment()
  if (options.isDisposed?.()) return undefined

  const loader =
    typeof options.ctx.get === 'function'
      ? (options.ctx.get('loader') as LoaderAwaitableLike | undefined)
      : undefined
  if (loader !== undefined && typeof loader.await === 'function') {
    await loader.await()
  }
  if (options.isDisposed?.()) return undefined

  const plainConfig =
    options.config !== undefined ? resolvePlainTuiConfig(options.config) : undefined
  const createBridgeFn = options.createBridge ?? createCordisTuiBridge
  const createdBridge = await createBridgeFn({
    ctx: options.ctx,
    startup: options.startup,
    config: plainConfig,
  })
  options.onBridgeReady?.(createdBridge)

  if (options.isDisposed?.()) {
    await createdBridge.dispose()
    return undefined
  }

  if (!options.mountRenderer) {
    return { bridge: createdBridge }
  }

  const createdRenderer = await options.mountRenderer(createdBridge)
  if (options.isDisposed?.()) {
    await Promise.allSettled([
      destroyCliRendererSafely(createdRenderer, 800),
      createdBridge.dispose(),
    ])
    return undefined
  }

  return {
    bridge: createdBridge,
    ...(createdRenderer !== undefined ? { renderer: createdRenderer } : {}),
  }
}

interface RawCmdlineFlagValues {
  resume?: string
  cwd?: string
  themeName?: string
  theme?: string
  locale?: string
  port?: string
  model?: string
  effort?: string
  permissionMode?: string
}

export function parseTuiCliOptions(
  ctx: Context,
  config?: DshTuiPluginConfig,
): TuiStartupOptions | undefined {
  const plainConfig = resolvePlainTuiConfig(config)
  let parsedStartup: TuiStartupOptions | undefined

  const program = new Command('dsh-tui')
    .version(CLI_VERSION, '-v, --version', '显示版本号')
    .description('DeepSeek Harness 交互式终端界面')
    .option('-r, --resume <id>', '按会话 ID 恢复已有会话')
    .option('--cwd <dir>', '新建会话的工作目录')
    .option(
      '--theme-name <name>',
      '配色主题名称 (deepseek, tokyonight, catppuccin, dracula, gruvbox, nord)',
    )
    .option(
      '--theme <modeOrName>',
      '配色亮暗模式 (dark / light) 或主题名称 (deepseek, tokyonight, catppuccin, dracula, gruvbox, nord)',
    )
    .option('--locale <locale>', '界面显示语言 (zh-CN 或 en-US)')
    .option('--port <port>', '本地回环 OAuth 回调端口 (1-65535，0 为临时端口)')
    .option('-m, --model <spec>', '初始模型或 provider/model 标识')
    .option('--effort <level>', '初始推理强度等级')
    .option(
      '--permission-mode <preset>',
      '初始沙盒权限预设 (read-only, workspace-write, danger-full-access, full-access, yolo)',
    )
    .argument('[prompt...]', '启动后自动提交的初始提示词')
    .action((promptWords: string[], opts: RawCmdlineFlagValues) => {
      if (opts.themeName !== undefined && !isValidThemeName(opts.themeName)) {
        program.error(
          `Invalid --theme-name "${opts.themeName}". Expected one of: ${VALID_THEMES.join(', ')}`,
        )
      }

      let cliThemeName: ConfigThemeName | undefined =
        opts.themeName !== undefined && isValidThemeName(opts.themeName)
          ? opts.themeName
          : undefined
      let cliThemeMode: ThemeModeName | undefined

      if (opts.theme !== undefined) {
        if (isValidThemeMode(opts.theme)) {
          cliThemeMode = opts.theme
        } else if (opts.themeName === undefined && isValidThemeName(opts.theme)) {
          cliThemeName = opts.theme
        } else {
          program.error(
            `Invalid --theme "${opts.theme}". Expected mode (${VALID_MODES.join(', ')}) or theme name (${VALID_THEMES.join(', ')})`,
          )
        }
      }

      if (opts.locale !== undefined && !isValidLocale(opts.locale)) {
        program.error(`Invalid --locale "${opts.locale}". Expected zh-CN or en-US`)
      }
      let resolvedPort: number | undefined
      if (opts.port !== undefined) {
        resolvedPort = parseValidCallbackPort(opts.port)
        if (resolvedPort === undefined) {
          program.error(`Invalid --port "${opts.port}". Expected an integer between 0 and 65535`)
        }
      } else if (
        typeof plainConfig.callbackPort === 'number' &&
        Number.isInteger(plainConfig.callbackPort) &&
        plainConfig.callbackPort >= 0 &&
        plainConfig.callbackPort <= 65535
      ) {
        resolvedPort = plainConfig.callbackPort
      }

      const resolvedCwd = opts.cwd ? path.resolve(opts.cwd) : process.cwd()
      const joinedPrompt = promptWords.join(' ').trim()
      const resolvedLocale: UiLocale =
        opts.locale && isValidLocale(opts.locale)
          ? opts.locale
          : (plainConfig.locale ?? 'zh-CN')
      const resolvedThemeName: ConfigThemeName | undefined = cliThemeName ?? plainConfig.themeName
      const resolvedThemeMode: ThemeModeName | undefined = cliThemeMode ?? plainConfig.theme
      const cleanModel = opts.model?.trim()
      const cleanEffort = opts.effort?.trim()
      const cleanPermissionMode = normalizeCliPermissionPreset(opts.permissionMode)

      parsedStartup = {
        cwd: resolvedCwd,
        locale: resolvedLocale,
        ...(opts.resume?.trim() ? { resumeSessionId: opts.resume.trim() } : {}),
        ...(resolvedThemeName !== undefined ? { themeName: resolvedThemeName } : {}),
        ...(resolvedThemeMode !== undefined ? { theme: resolvedThemeMode } : {}),
        ...(resolvedPort !== undefined ? { port: resolvedPort } : {}),
        ...(cleanModel ? { model: cleanModel } : {}),
        ...(cleanEffort ? { effort: cleanEffort } : {}),
        ...(cleanPermissionMode ? { permissionMode: cleanPermissionMode } : {}),
        ...(joinedPrompt ? { initialPrompt: joinedPrompt } : {}),
      }
    })

  parseCmdline(ctx, program)
  return parsedStartup
}

export function parseStartupCliArgs(
  ctxOrArgs: Context | readonly string[],
  config?: DshTuiPluginConfig,
): TuiStartupOptions | undefined {
  if (Array.isArray(ctxOrArgs)) {
    const cliCtx = new Context()
    provideCmdline(cliCtx, {
      args: [...ctxOrArgs],
      exit: () => {},
      ready: {
        onReady: (fn) => {
          fn()
          return () => {}
        },
      },
    })
    return parseTuiCliOptions(cliCtx, config)
  }
  return parseTuiCliOptions(ctxOrArgs as Context, config)
}

export function apply(ctx: Context, config?: DshTuiPluginConfig): void {
  sanitizeChildShellEnvironment()
  const plainConfig = resolvePlainTuiConfig(config)
  const parsedStartup = parseTuiCliOptions(ctx, plainConfig)
  if (!parsedStartup) {
    return
  }

  const adaptation = detectTerminalAdaptation(
    ctx,
    undefined,
    plainConfig.sidebarMinColumns ?? DEFAULT_SIDEBAR_MIN_COLUMNS,
  )

  if (!adaptation.isInteractiveTty) {
    const diagnostic =
      parsedStartup.locale === 'en-US'
        ? 'dsh tui requires an interactive TTY terminal on stdin and stdout.\n'
        : 'dsh tui 需要交互式 TTY 终端（stdin 与 stdout 均须连接终端）。\n'
    process.stderr.write(diagnostic)
    ctx.get('appExit')?.(1)
    return
  }

  const startupOptions = parsedStartup
  const effectiveConfig: DshTuiPluginConfig = {
    ...plainConfig,
    locale: startupOptions.locale ?? plainConfig.locale ?? 'zh-CN',
    ...(startupOptions.port !== undefined ? { callbackPort: startupOptions.port } : {}),
  }
  let disposed = false
  let renderer: CliRenderer | undefined
  let bridge: CordisTuiBridge | undefined
  let mountedUpstream: MountedUpstreamOpenCodeTui | undefined
  let teardownTask: Promise<void> | undefined

  const unbindLiveVolatile = bindLiveVolatileTuiSettings(
    ctx,
    config,
    () => bridge,
    () => disposed,
  )

  const onSighup = (): void => {
    void teardown().finally(() => {
      ctx.get('appExit')?.(0)
    })
  }

  const teardown = (): Promise<void> => {
    if (teardownTask) return teardownTask
    const teardownStartedAt = performance.now()
    disposed = true
    process.off('SIGHUP', onSighup)
    unbindLiveVolatile()
    teardownTask = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const disposalWork = Promise.allSettled([
          mountedUpstream ? mountedUpstream.dispose() : Promise.resolve(),
          destroyCliRendererSafely(
            renderer,
            Math.max(10, Math.floor(550 - (performance.now() - teardownStartedAt))),
          ),
          bridge ? bridge.dispose() : Promise.resolve(),
        ])
        const remainingMs = Math.max(
          10,
          Math.floor(620 - (performance.now() - teardownStartedAt)),
        )
        await Promise.race([
          disposalWork,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, remainingMs)
            timer.unref?.()
          }),
        ])
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer)
        }
      }
    })()
    return teardownTask
  }

  process.on('SIGHUP', onSighup)
  ctx.effect(() => () => teardown(), 'dsh-opencode-tui:teardown')

  const requestQuit = (): void => {
    if (disposed) return
    void teardown().finally(() => {
      ctx.get('appExit')?.(0)
    })
  }

  void (async () => {
    try {
      await bootstrapTuiRuntime({
        ctx,
        startup: startupOptions,
        config: effectiveConfig,
        isDisposed: () => disposed,
        onBridgeReady: (createdBridge) => {
          bridge = createdBridge
          createdBridge.registerQuitHandler?.(requestQuit)
          if (!createdBridge.state.terminalCapabilities) {
            createdBridge.updateTerminalCapabilities?.(adaptation)
          }
        },
        mountRenderer: async (createdBridge) => {
          const createdRenderer = await createCliRenderer({
            externalOutputMode: 'passthrough',
            targetFps: 60,
            gatherStats: false,
            exitOnCtrlC: false,
            useKittyKeyboard: {},
            autoFocus: false,
            openConsoleOnError: false,
            useMouse: true,
            environment: process.env.XDG_RUNTIME_DIR
              ? { TMPDIR: process.env.XDG_RUNTIME_DIR }
              : undefined,
          })
          renderer = createdRenderer
          if (disposed) {
            await destroyCliRendererSafely(createdRenderer, 600)
            return undefined
          }

          createdRenderer.setMaxListeners(20)

          mountedUpstream = await mountUpstreamOpenCodeTui({
            renderer: createdRenderer,
            bridge: createdBridge,
            ctx,
            startup: startupOptions,
            config,
            onRequestQuit: requestQuit,
          })

          if (disposed) {
            await mountedUpstream.dispose()
            return undefined
          }

          return createdRenderer
        },
      })
    } catch (err) {
      if (!disposed) {
        const msg = err instanceof Error ? err.message : String(err)
        const cleanMsg = msg.replace(/[\r\n]+/g, ' ').trim()
        process.stderr.write(`dsh tui startup error: ${cleanMsg}\n`)
        await teardown()
        ctx.get('appExit')?.(1)
      }
    }
  })()
}
