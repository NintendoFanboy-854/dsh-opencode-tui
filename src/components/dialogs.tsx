/**
 * Retired custom imitation dialog shells (replaced 1:1 by authentic upstream OpenCode TUI dialogs
 * in `src/upstream/tui/**` and `src/dsh-adapter/plugins/dsh-features.tsx`).
 * Retains pure non-JSX formatting helpers referenced by legacy unit specs prior to M4 migration.
 */
import type { TerminalAdaptationState } from '../types.ts'
import { formatCompactTokenCount } from './prompt-bar.tsx'

export { formatCompactTokenCount }

export function formatGraphicsProtocolLabel(
  caps: Partial<TerminalAdaptationState> | undefined,
  short = false,
): string {
  const resolved =
    caps?.graphicsProtocol
    ?? (caps?.multiplexer === 'tmux'
      ? 'blocks'
      : caps?.kittyGraphics
        ? 'kitty'
        : caps?.sixelGraphics
          ? 'sixel'
          : 'blocks')
  if (resolved === 'kitty') return short ? 'Kitty' : 'Kitty Graphics'
  if (resolved === 'sixel') return short ? 'Sixel' : 'Sixel'
  return short ? 'Half-block' : 'Half-block 24-bit'
}
