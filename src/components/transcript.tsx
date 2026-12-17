/**
 * Retired custom imitation TranscriptPane and HomeLogoWordmark JSX shells (replaced 1:1 by authentic
 * upstream OpenCode TUI `Home`, `Logo`, and `SessionFrame` in `src/upstream/tui/`).
 * Retains pure non-JSX helpers referenced by legacy unit specs prior to M4 migration.
 */
import type { NormalizedToolCard, ShellExecutionItem, TranscriptItem } from '../types.ts'
import { isReadOnlyExplorationTool } from './tool-cards.tsx'

export const DEFAULT_EXPLORE_COALESCE_THRESHOLD = 3

export type StreamEntry =
  | {
    readonly entryKind: 'transcript'
    readonly key: string
    readonly item: TranscriptItem
  }
  | {
    readonly entryKind: 'explore-group'
    readonly key: string
    readonly groupId: string
    readonly cards: readonly NormalizedToolCard[]
  }
  | {
    readonly entryKind: 'shell'
    readonly key: string
    readonly execution: ShellExecutionItem
  }

type AssistantReasoningKeySubject = Pick<
  Extract<TranscriptItem, { readonly kind: 'assistant' }>,
  'id' | 'messageId' | 'turn'
>

export function buildReasoningBlockKey(item: AssistantReasoningKeySubject): string {
  const messageId =
    typeof item.messageId === 'string' && item.messageId.trim().length > 0
      ? item.messageId.trim()
      : `turn-${item.turn}`
  const blockId = item.id
  return `${messageId}:${blockId}`
}

export function coalesceReadOnlyStreamEntries(
  rawEntries: readonly StreamEntry[],
  minRunLength = DEFAULT_EXPLORE_COALESCE_THRESHOLD,
): readonly StreamEntry[] {
  const threshold = Math.max(2, Math.floor(minRunLength))
  if (rawEntries.length < threshold) return rawEntries

  const coalesced: StreamEntry[] = []
  let pendingRun: Array<Extract<StreamEntry, { readonly entryKind: 'transcript' }> & {
    readonly item: Extract<TranscriptItem, { readonly kind: 'tool' }>
  }> = []

  const flushRun = (): void => {
    if (pendingRun.length === 0) return
    if (pendingRun.length < threshold) {
      for (const single of pendingRun) {
        coalesced.push(single)
      }
    } else {
      const first = pendingRun[0]!.item
      const groupId = `${first.card.turn}:${first.callId}`
      coalesced.push({
        entryKind: 'explore-group',
        key: `eg:${groupId}`,
        groupId,
        cards: pendingRun.map((entry) => entry.item.card),
      })
    }
    pendingRun = []
  }

  for (const entry of rawEntries) {
    if (
      entry.entryKind === 'transcript' &&
      entry.item.kind === 'tool' &&
      isReadOnlyExplorationTool(entry.item.card)
    ) {
      const toolEntry = entry as Extract<StreamEntry, { readonly entryKind: 'transcript' }> & {
        readonly item: Extract<TranscriptItem, { readonly kind: 'tool' }>
      }
      const prev = pendingRun[pendingRun.length - 1]
      if (prev !== undefined && prev.item.card.turn !== toolEntry.item.card.turn) {
        flushRun()
      }
      pendingRun.push(toolEntry)
    } else {
      flushRun()
      coalesced.push(entry)
    }
  }

  flushRun()
  return coalesced
}
