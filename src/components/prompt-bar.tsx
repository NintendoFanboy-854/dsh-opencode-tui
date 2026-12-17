/**
 * Retired custom imitation PromptBar JSX shell (replaced 1:1 by authentic upstream OpenCode TUI
 * `Prompt` in `src/upstream/tui/component/prompt/`).
 * Retains pure non-JSX token/context meter formatters referenced by legacy unit specs prior to M4 migration.
 */
import type { ContextMeterView } from '../types.ts'
import { SPLIT_BORDER_CHARS as PROMPT_SPLIT_BORDER_CHARS } from './markdown.tsx'

export { PROMPT_SPLIT_BORDER_CHARS }

export function formatCompactTokenCount(rawTokens: number): string {
  const tokens = Math.max(0, Math.floor(Number.isFinite(rawTokens) ? rawTokens : 0))
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')}M`
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  }
  return `${tokens}`
}

export function formatContextMeterSummary(
  meter: ContextMeterView | undefined,
  isEn: boolean,
): string {
  const tokens = Math.max(0, Math.floor(meter?.totalTokens ?? 0))
  const pct = Math.max(0, Math.round(meter?.percentUsed ?? 0))
  const compact = formatCompactTokenCount(tokens)
  return isEn ? `${compact} tokens · ${pct}%` : `${compact} 令牌 · ${pct}%`
}

export function formatOrthogonalContextBudget(
  meter: ContextMeterView | undefined,
  isEn: boolean,
): string {
  const tokens = Math.max(0, Math.floor(meter?.totalTokens ?? 0))
  const pct = Math.max(0, Math.min(100, Math.round(meter?.percentUsed ?? 0)))
  const win = meter?.contextWindow
  if (typeof win === 'number' && Number.isFinite(win) && win > 0) {
    return `${formatCompactTokenCount(tokens)} / ${formatCompactTokenCount(win)} (${pct}%)`
  }
  return formatContextMeterSummary(meter, isEn)
}

export function formatContextRemainingSummary(
  meter: ContextMeterView | undefined,
  isEn: boolean,
): string {
  if (
    meter?.contextWindow === undefined ||
    !Number.isFinite(meter.contextWindow) ||
    meter.contextWindow <= 0
  ) {
    return ''
  }
  const rem =
    meter.remainingTokens !== undefined && Number.isFinite(meter.remainingTokens)
      ? Math.max(0, Math.floor(meter.remainingTokens))
      : Math.max(0, Math.floor(meter.contextWindow - meter.totalTokens))
  const remPct =
    meter.percentRemaining !== undefined && Number.isFinite(meter.percentRemaining)
      ? Math.max(0, Math.min(100, Math.round(meter.percentRemaining)))
      : Math.max(0, Math.min(100, Math.round(100 - meter.percentUsed)))
  const remCompact = formatCompactTokenCount(rem)
  const winCompact = formatCompactTokenCount(meter.contextWindow)
  return isEn
    ? `${remCompact} / ${winCompact} left (${remPct}%)`
    : `剩余 ${remCompact} / ${winCompact} (${remPct}%)`
}

export function buildContextGaugeBar(percentUsed: number, widthCols = 16): string {
  const cols = Math.max(0, Math.floor(widthCols))
  if (cols === 0) return ''
  const safePct = Number.isFinite(percentUsed) ? percentUsed : 0
  const clamped = Math.max(0, Math.min(100, safePct))
  const filled = Math.round((clamped / 100) * cols)
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, cols - filled))}`
}
