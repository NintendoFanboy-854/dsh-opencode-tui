/**
 * Layer 5 (`index`): Cordis plugin entry point for `@local/dsh-opencode-tui`.
 * Keeps `apply(ctx, config)` synchronous, awaits `ctx.get('loader')?.await?.()`
 * inside managed async startup before creating or resuming an Agent, supports
 * keyless cold launch into `Home` view, `--locale`, `--port`, single-line non-TTY exit `1`,
 * and bounded idempotent `800 ms` teardown.
 */

import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { parseCmdline } from '@deepseek-ai/dsh-cmdline'
import z from '@deepseek-ai/schemastery'
import { createCliRenderer, type CliRenderer } from '@opentui/core'
import { render } from '@opentui/solid'
import { Command } from 'commander'
import { DshOpenCodeApp } from './app.tsx'
import {
  DEFAULT_SIDEBAR_MIN_COLUMNS,
  detectTerminalAdaptation,
} from './bridge/adaptive-schema.ts'
import { createCordisTuiBridge } from './bridge/cordis-store.ts'
import type {
  CollaborationMode,
  CordisTuiBridge,
  DshTuiPluginConfig,
  ThemeModeName,
  ThemeName,
  TuiStartupOptions,
  UiLocale,
} from './types.ts'

const CLI_VERSION = '0.7.0'

const VALID_THEMES: readonly ThemeName[] = [
  'opencode',
  'tokyonight',
  'catppuccin',
  'dracula',
  'gruvbox',
  'nord',
]

const VALID_MODES: readonly ThemeModeName[] = ['dark', 'light']
const VALID_LOCALES: readonly UiLocale[] = ['zh-CN', 'en-US']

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

export const Config: z<DshTuiPluginConfig> = z.object({
  themeName: z
    .union(['opencode', 'tokyonight', 'catppuccin', 'dracula', 'gruvbox', 'nord'])
    .default('opencode')
    .description('Built-in color theme identifier'),
  theme: z
    .union(['dark', 'light'])
    .default('dark')
    .description('Color mode for the selected theme'),
  locale: z
    .union(['zh-CN', 'en-US'])
    .default('zh-CN')
    .description('User interface language locale (zh-CN or en-US)'),
  sidebarMinColumns: z
    .natural()
    .min(60)
    .default(DEFAULT_SIDEBAR_MIN_COLUMNS)
    .description('Minimum terminal width in columns required to display the right sidebar'),
  callbackPort: z
    .natural()
    .max(65535)
    .default(0)
    .description('Loopback OAuth callback port (1-65535, or 0 for ephemeral)'),
  defaultSubmitMode: z
    .union(['followup', 'steer'])
    .default('followup')
    .description('Default prompt delivery mode'),
  defaultCollaborationMode: z
    .union(['followup', 'steer', 'plan'])
    .default('followup' as CollaborationMode)
    .description('Default 3-state session collaboration mode'),
  maxTranscriptItems: z
    .natural()
    .min(20)
    .default(500)
    .description('Maximum number of transcript rows retained in reactive state'),
  leaderTimeoutMs: z
    .natural()
    .min(200)
    .default(1500)
    .description('Timeout in milliseconds for Ctrl+X leader key chords'),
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
        timer = setTimeout(resolve, Math.max(50, timeoutMs))
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

function isValidThemeName(candidate: string): candidate is ThemeName {
  return (VALID_THEMES as readonly string[]).includes(candidate)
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
  if (options.isDisposed?.()) return undefined

  const loader =
    typeof options.ctx.get === 'function'
      ? (options.ctx.get('loader') as LoaderAwaitableLike | undefined)
      : undefined
  if (loader !== undefined && typeof loader.await === 'function') {
    await loader.await()
  }
  if (options.isDisposed?.()) return undefined

  const createBridgeFn = options.createBridge ?? createCordisTuiBridge
  const createdBridge = await createBridgeFn({
    ctx: options.ctx,
    startup: options.startup,
    config: options.config,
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
}

function parseTuiCliOptions(ctx: Context, config?: DshTuiPluginConfig): TuiStartupOptions | undefined {
  let parsedStartup: TuiStartupOptions | undefined

  const program = new Command('dsh-tui')
    .version(CLI_VERSION)
    .description('Interactive terminal user interface for deepseek-harness')
    .option('--resume <id>', 'Resume an existing session by session ID')
    .option('--cwd <dir>', 'Working directory for newly created sessions')
    .option(
      '--theme-name <name>',
      'Color theme name (opencode, tokyonight, catppuccin, dracula, gruvbox, nord)',
    )
    .option('--theme <mode>', 'Theme color mode (dark or light)')
    .option('--locale <locale>', 'UI display locale (zh-CN or en-US)')
    .option('--port <port>', 'Loopback OAuth callback port (1-65535, or 0 for ephemeral)')
    .argument('[prompt...]', 'Optional initial prompt words submitted after startup')
    .action((promptWords: string[], opts: RawCmdlineFlagValues) => {
      if (opts.themeName !== undefined && !isValidThemeName(opts.themeName)) {
        program.error(
          `Invalid --theme-name "${opts.themeName}". Expected one of: ${VALID_THEMES.join(', ')}`,
        )
      }
      if (opts.theme !== undefined && !isValidThemeMode(opts.theme)) {
        program.error(`Invalid --theme "${opts.theme}". Expected dark or light`)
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
        typeof config?.callbackPort === 'number' &&
        Number.isInteger(config.callbackPort) &&
        config.callbackPort >= 0 &&
        config.callbackPort <= 65535
      ) {
        resolvedPort = config.callbackPort
      }

      const resolvedCwd = opts.cwd ? path.resolve(opts.cwd) : process.cwd()
      const joinedPrompt = promptWords.join(' ').trim()
      const resolvedLocale: UiLocale =
        opts.locale && isValidLocale(opts.locale)
          ? opts.locale
          : (config?.locale ?? 'zh-CN')

      parsedStartup = {
        cwd: resolvedCwd,
        locale: resolvedLocale,
        ...(opts.resume?.trim() ? { resumeSessionId: opts.resume.trim() } : {}),
        ...(opts.themeName && isValidThemeName(opts.themeName)
          ? { themeName: opts.themeName }
          : config?.themeName
            ? { themeName: config.themeName }
            : {}),
        ...(opts.theme && isValidThemeMode(opts.theme)
          ? { theme: opts.theme }
          : config?.theme
            ? { theme: config.theme }
            : {}),
        ...(resolvedPort !== undefined ? { port: resolvedPort } : {}),
        ...(joinedPrompt ? { initialPrompt: joinedPrompt } : {}),
      }
    })

  parseCmdline(ctx, program)
  return parsedStartup
}

export function apply(ctx: Context, config?: DshTuiPluginConfig): void {
  const parsedStartup = parseTuiCliOptions(ctx, config)
  if (!parsedStartup) {
    return
  }

  const adaptation = detectTerminalAdaptation(
    ctx,
    undefined,
    config?.sidebarMinColumns ?? DEFAULT_SIDEBAR_MIN_COLUMNS,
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
    ...config,
    locale: startupOptions.locale ?? config?.locale ?? 'zh-CN',
    ...(startupOptions.port !== undefined ? { callbackPort: startupOptions.port } : {}),
  }
  let disposed = false
  let renderer: CliRenderer | undefined
  let bridge: CordisTuiBridge | undefined
  let teardownTask: Promise<void> | undefined

  const onSighup = (): void => {
    void teardown().finally(() => {
      ctx.get('appExit')?.(0)
    })
  }

  const teardown = (): Promise<void> => {
    if (teardownTask) return teardownTask
    disposed = true
    process.off('SIGHUP', onSighup)
    teardownTask = (async () => {
      await Promise.allSettled([
        destroyCliRendererSafely(renderer, 800),
        bridge ? bridge.dispose() : Promise.resolve(),
      ])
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
            await destroyCliRendererSafely(createdRenderer, 800)
            return undefined
          }

          createdRenderer.setMaxListeners(20)

          await render(
            () => (
              <DshOpenCodeApp
                bridge={createdBridge}
                initialAdaptation={adaptation}
                config={effectiveConfig}
                onRequestQuit={requestQuit}
              />
            ),
            createdRenderer,
          )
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
