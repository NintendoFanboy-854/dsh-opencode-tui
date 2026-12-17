/**
 * Thin SolidJS mount adapter (`<DshOpenCodeApp>`) booting authentic upstream OpenCode TUI
 * (`src/upstream/tui/app.tsx`) on the active OpenTUI renderer (`CliRenderer` or `TestRenderer`).
 */
import type { Context } from '@deepseek-ai/cordis'
import { useRenderer, type JSX } from '@opentui/solid'
import { onCleanup, onMount } from 'solid-js'
import {
  createDshOpenCodeAdapter,
  mountUpstreamOpenCodeTui,
  type MountedUpstreamOpenCodeTui,
} from './dsh-adapter/index.ts'
import type {
  CordisTuiBridge,
  DshTuiPluginConfig,
  TerminalAdaptationState,
  TuiStartupOptions,
} from './types.ts'

export interface DshOpenCodeAppProps {
  readonly bridge: CordisTuiBridge
  readonly initialAdaptation?: TerminalAdaptationState
  readonly config?: DshTuiPluginConfig
  readonly onRequestQuit?: () => void
  readonly ctx?: Context
  readonly startup?: TuiStartupOptions
  readonly onReady?: (mounted: MountedUpstreamOpenCodeTui) => void
}

export function DshOpenCodeApp(props: DshOpenCodeAppProps): JSX.Element {
  const renderer = useRenderer()

  if (props.initialAdaptation && !props.bridge.state.terminalCapabilities) {
    props.bridge.updateTerminalCapabilities?.(props.initialAdaptation)
  }
  if (props.onRequestQuit) {
    props.bridge.registerQuitHandler?.(props.onRequestQuit)
  }

  const adapter = createDshOpenCodeAdapter({
    bridge: props.bridge,
    ctx: props.ctx,
    startup: props.startup,
  })

  let cleanedUp = false
  let mountedInstance: MountedUpstreamOpenCodeTui | undefined

  onMount(() => {
    void mountUpstreamOpenCodeTui({
      renderer,
      bridge: props.bridge,
      ctx: props.ctx,
      startup: props.startup,
      config: props.config,
      onRequestQuit: props.onRequestQuit,
      adapter,
    }).then((mounted) => {
      if (cleanedUp) {
        void mounted.dispose()
        return
      }
      mountedInstance = mounted
      props.onReady?.(mounted)
    })
  })

  onCleanup(() => {
    cleanedUp = true
    if (mountedInstance) {
      void mountedInstance.dispose()
    } else {
      void adapter.dispose()
    }
  })

  return null as unknown as JSX.Element
}
