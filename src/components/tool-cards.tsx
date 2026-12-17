/**
 * Retired custom imitation ToolCardView JSX shells (replaced 1:1 by authentic upstream OpenCode TUI
 * tool part renderers in `src/upstream/tui/routes/session/`).
 * Retains pure non-JSX classification and truncation helpers referenced by legacy unit specs prior to M4 migration.
 */
import type { NormalizedToolCard } from '../types.ts'

const [MAX_TEXT_PREVIEW_LINES, BLOCK_PREVIEW_HEAD_LINES, BLOCK_PREVIEW_TAIL_LINES] = [20, 3, 14]

const NEVER_COALESCE_TOOL_PATTERN =
  /^(?:write|write_file|write_to_file|edit|edit_file|multiedit|multi_edit|patch|apply_patch|delete|delete_file|rm|remove|move|mv|rename|notebook_edit|bash|execute_bash|shell|sh|terminal|exec|run_command|webfetch|web_fetch|websearch|web_search|fetch|curl|present|todo_write|todowrite|task|subagent|exit_plan_mode|ask_question|ask_user_question|skill|document_render|document_convert|document_recalculate|run_code)$/i

const READ_ONLY_EXPLORE_TOOL_PATTERN =
  /^(?:read|read_file|view_file|grep|glob|list|list_dir|list_files|ls|search|find|find_files|ast_grep|symbol_search)$/i

const DEDICATED_SKILL_OR_DOC_TOOL_PATTERN =
  /^(?:skill|document_render|document_convert|document_recalculate)$/i

export interface TailPreservingPreview {
  readonly headLines: readonly string[]
  readonly tailLines: readonly string[]
  readonly omittedCount: number
  readonly totalLines: number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function inspectViewTag(view: unknown): string | undefined {
  if (!isRecord(view)) return undefined
  if (typeof view.card === 'string' && view.card.length > 0) return view.card
  return typeof view.kind === 'string' && view.kind.length > 0 ? view.kind : undefined
}

const inspectCallKind = (callView: unknown): string | undefined =>
  isRecord(callView) && typeof callView.kind === 'string' && callView.kind.length > 0 ? callView.kind : undefined

export function splitTailPreservingLines(
  raw: string,
  maxLines = MAX_TEXT_PREVIEW_LINES,
  headCount = BLOCK_PREVIEW_HEAD_LINES,
  tailCount = BLOCK_PREVIEW_TAIL_LINES,
): TailPreservingPreview {
  const trimmed = raw.replace(/\r\n/g, '\n').replace(/\n$/, '')
  if (trimmed.length === 0) return { headLines: [], tailLines: [], omittedCount: 0, totalLines: 0 }
  const all = trimmed.split('\n')
  if (all.length <= maxLines || all.length <= headCount + tailCount) {
    return { headLines: all, tailLines: [], omittedCount: 0, totalLines: all.length }
  }
  const headLines = all.slice(0, headCount)
  const tailLines = all.slice(all.length - tailCount)
  const omittedCount = Math.max(0, all.length - headLines.length - tailLines.length)
  return { headLines, tailLines, omittedCount, totalLines: all.length }
}

export function isReadOnlyExplorationTool(card: NormalizedToolCard): boolean {
  if (card.status === 'error') return false
  if ((card.images?.length ?? 0) > 0) return false
  const name = card.toolName.trim()
  if (NEVER_COALESCE_TOOL_PATTERN.test(name) || DEDICATED_SKILL_OR_DOC_TOOL_PATTERN.test(name)) {
    return false
  }
  if (/^ptc[-_:/]/i.test(name) || /^tool\/ptc/i.test(name)) return false
  const [resultTag, callTag, callKind] = [
    inspectViewTag(card.resultView),
    inspectViewTag(card.callView),
    inspectCallKind(card.callView),
  ]
  for (const tag of [resultTag, callTag, callKind]) {
    if (
      tag === 'diff' ||
      tag === 'edit' ||
      tag === 'delete' ||
      tag === 'move' ||
      tag === 'terminal' ||
      tag === 'execute' ||
      tag === 'web' ||
      tag === 'fetch'
    ) {
      return false
    }
  }
  if (READ_ONLY_EXPLORE_TOOL_PATTERN.test(name)) return true
  return (
    resultTag === 'read' ||
    resultTag === 'search' ||
    callTag === 'read' ||
    callTag === 'search' ||
    callKind === 'read' ||
    callKind === 'search'
  )
}
