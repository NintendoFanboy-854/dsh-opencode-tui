/**
 * Layer 3 (`components`): OpenCode `InlineToolRow`, coalesced `ExploreGroupRow`, and
 * tail-preserving `BlockTool` tool execution renderer covering all 3 pending `ToolCallView`
 * variants, all 6 completed `ToolResultView` variants, inline `<image>` previews,
 * and persistent `!command` shell blocks without zebra stripes.
 */
import type {
  DiffCallView, DiffResultView, FileDiff, FileLocation, GenericCallView, GenericResultView,
  ReadFileLine, ReadResultView, SearchFileMatches, SearchResultView, TerminalCallView,
  TerminalResultView, ToolCallView, ToolResultView, WebResultView, WebSource,
} from '@deepseek-ai/dsh-tools'
import type { JSX } from '@opentui/solid'
import { For, Show, createEffect, createMemo, createSignal } from 'solid-js'
import { extractContentBlocksText, tryParseRawArgs } from '../bridge/adaptive-schema.ts'
import type {
  NormalizedToolCard,
  SemanticThemePalette,
  ShellExecutionItem,
  ThemeColor,
  TranscriptImageItem,
  UiLocale,
} from '../types.ts'
import { LEFT_ACCENT_BORDER_CHARS } from './markdown.tsx'

const [MAX_TEXT_PREVIEW_LINES, MAX_DIFF_PREVIEW_LINES, MAX_READ_PREVIEW_LINES] = [20, 24, 30]
const [BLOCK_PREVIEW_HEAD_LINES, BLOCK_PREVIEW_TAIL_LINES] = [3, 14]
const [MAX_SEARCH_FILES, MAX_SEARCH_LINES_PER_FILE, MAX_SEARCH_PATHS, MAX_WEB_SOURCES, SHELL_OUTPUT_PREVIEW_LINES] = [12, 8, 20, 8, 16]

const NEVER_COALESCE_TOOL_PATTERN =
  /^(?:write|write_file|write_to_file|edit|edit_file|multiedit|multi_edit|patch|apply_patch|delete|delete_file|rm|remove|move|mv|rename|notebook_edit|bash|execute_bash|shell|sh|terminal|exec|run_command|webfetch|web_fetch|websearch|web_search|fetch|curl|present|todo_write|todowrite|task|subagent|exit_plan_mode|ask_question|ask_user_question|skill|document_render|document_convert|document_recalculate|run_code)$/i

const READ_ONLY_EXPLORE_TOOL_PATTERN =
  /^(?:read|read_file|view_file|grep|glob|list|list_dir|list_files|ls|search|find|find_files|ast_grep|symbol_search)$/i

const DEDICATED_SKILL_OR_DOC_TOOL_PATTERN =
  /^(?:skill|document_render|document_convert|document_recalculate)$/i

type InlineToolCategory = 'read' | 'search' | 'web' | 'generic'
interface InlineSummarySegments { readonly prefix: string; readonly target: string; readonly suffix: string }
interface DiffPreviewRow { readonly prefix: '+' | '-' | ' '; readonly text: string }
interface DiffPreviewSummary {
  readonly rows: readonly DiffPreviewRow[]; readonly addedCount: number; readonly removedCount: number
  readonly hiddenLineCount: number; readonly isCreateOrOverwrite: boolean
}
interface ShellOutputLine { readonly stream: 'stdout' | 'stderr'; readonly text: string }

export interface TailPreservingPreview {
  readonly headLines: readonly string[]
  readonly tailLines: readonly string[]
  readonly omittedCount: number
  readonly totalLines: number
}

const isEn = (locale: UiLocale | undefined): boolean => locale === 'en-US'
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const singleLineClean = (value: string): string => value.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()

function resolveToolImageSource(img: TranscriptImageItem): Uint8Array | string | undefined {
  if (img.pngBytes instanceof Uint8Array && img.pngBytes.byteLength > 0) return img.pngBytes
  if (typeof img.hostPath === 'string' && img.hostPath.trim().length > 0) return img.hostPath.trim()
  return undefined
}

function formatDisplayPath(targetPath: string, workspaceCwd: string): string {
  const trimmedCwd = workspaceCwd.trim().replace(/\/+$/, '')
  if (trimmedCwd.length === 0) return targetPath
  if (targetPath === trimmedCwd) return '.'
  const prefix = `${trimmedCwd}/`
  return targetPath.startsWith(prefix) ? targetPath.slice(prefix.length) : targetPath
}

function resolveTerminalCwd(cwd: string | undefined, workspaceCwd: string): string {
  const base = workspaceCwd.trim().length > 0 ? workspaceCwd.trim() : '.'
  if (cwd === undefined || cwd.trim().length === 0) return base
  const trimmed = cwd.trim()
  return (trimmed.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(trimmed)) ? trimmed : `${base.replace(/\/+$/, '')}/${trimmed}`
}

function formatLocationLabel(loc: FileLocation, workspaceCwd: string): string {
  const display = formatDisplayPath(loc.path, workspaceCwd)
  return loc.line !== undefined ? `${display}:${loc.line}` : display
}

/**
 * Tail-preserving preview truncation for `BlockTool` outputs:
 * keeps all lines up to `maxLines` (`20`), otherwise shows first `3` lines + omitted marker + last `14` lines.
 */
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

function splitPreviewLines(raw: string, maxLines: number): { readonly lines: readonly string[]; readonly totalLines: number; readonly hiddenCount: number } {
  const trimmed = raw.replace(/\r\n/g, '\n').replace(/\n$/, '')
  if (trimmed.length === 0) return { lines: [], totalLines: 0, hiddenCount: 0 }
  const all = trimmed.split('\n')
  const visible = all.slice(0, maxLines)
  return { lines: visible, totalLines: all.length, hiddenCount: Math.max(0, all.length - visible.length) }
}

function splitShellStreamLines(raw: string): readonly string[] {
  if (raw.length === 0) return []
  const normalized = raw.replace(/\r\n/g, '\n')
  const withoutTrailing = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  return withoutTrailing.length === 0 ? [''] : withoutTrailing.split('\n')
}

function formatRawInput(rawInput: unknown): string {
  if (typeof rawInput === 'string') return rawInput
  try { return JSON.stringify(rawInput, null, 2) ?? String(rawInput) }
  catch { return String(rawInput) }
}

function buildDiffPreview(diff: FileDiff, maxLines: number): DiffPreviewSummary {
  const newLines = diff.newText.length === 0 ? [] : diff.newText.replace(/\r\n/g, '\n').split('\n')
  if (diff.oldText === null) {
    const allRows: DiffPreviewRow[] = newLines.map((line) => ({ prefix: '+', text: line }))
    const visible = allRows.slice(0, maxLines)
    return { rows: visible, addedCount: allRows.length, removedCount: 0, hiddenLineCount: Math.max(0, allRows.length - visible.length), isCreateOrOverwrite: true }
  }
  const oldLines = diff.oldText.length === 0 ? [] : diff.oldText.replace(/\r\n/g, '\n').split('\n')
  let [prefixLen, suffixLen] = [0, 0]
  const minLen = Math.min(oldLines.length, newLines.length)
  while (prefixLen < minLen && oldLines[prefixLen] === newLines[prefixLen]) prefixLen += 1
  while (suffixLen < minLen - prefixLen && oldLines[oldLines.length - 1 - suffixLen] === newLines[newLines.length - 1 - suffixLen]) suffixLen += 1

  const rows: DiffPreviewRow[] = []
  for (let i = Math.max(0, prefixLen - 2); i < prefixLen; i += 1) rows.push({ prefix: ' ', text: oldLines[i] ?? '' })
  const [oldEnd, newEnd] = [oldLines.length - suffixLen, newLines.length - suffixLen]
  let [removedCount, addedCount] = [0, 0]
  for (let i = prefixLen; i < oldEnd; i += 1) { rows.push({ prefix: '-', text: oldLines[i] ?? '' }); removedCount += 1 }
  for (let i = prefixLen; i < newEnd; i += 1) { rows.push({ prefix: '+', text: newLines[i] ?? '' }); addedCount += 1 }
  for (let i = oldEnd; i < Math.min(oldLines.length, oldEnd + 2); i += 1) rows.push({ prefix: ' ', text: oldLines[i] ?? '' })
  const visible = rows.slice(0, maxLines)
  return { rows: visible, addedCount, removedCount, hiddenLineCount: Math.max(0, rows.length - visible.length), isCreateOrOverwrite: false }
}

function inspectViewTag(view: unknown): string | undefined {
  if (!isRecord(view)) return undefined
  if (typeof view.card === 'string' && view.card.length > 0) return view.card
  return typeof view.kind === 'string' && view.kind.length > 0 ? view.kind : undefined
}

const inspectCallKind = (callView: unknown): string | undefined =>
  isRecord(callView) && typeof callView.kind === 'string' && callView.kind.length > 0 ? callView.kind : undefined

const TAG_SYMBOLS: Readonly<Record<string, string>> = {
  terminal: '$', execute: '$', diff: '~', edit: '~', read: '→', move: '→',
  search: '✱', web: '◈', fetch: '◈', delete: '-', other: '⚙',
}

function resolveCardSymbol(
  toolName: string,
  callView: ToolCallView | undefined,
  resultView: ToolResultView | undefined,
): string {
  const lower = toolName.trim().toLowerCase()
  if (lower === 'skill') return '⚙'
  if (lower === 'document_render' || lower === 'document_convert' || lower === 'document_recalculate') {
    return '◈'
  }
  const [resultTag, callTag, callKind] = [inspectViewTag(resultView), inspectViewTag(callView), inspectCallKind(callView)]
  if (resultTag !== undefined && resultTag !== 'generic' && TAG_SYMBOLS[resultTag]) return TAG_SYMBOLS[resultTag]!
  if (callTag !== undefined && callTag !== 'generic' && TAG_SYMBOLS[callTag]) return TAG_SYMBOLS[callTag]!
  if (callKind !== undefined && TAG_SYMBOLS[callKind]) return TAG_SYMBOLS[callKind]!
  return resultTag === 'generic' || callTag === 'generic' ? '⚙' : '·'
}

function isHeavyBlockTool(card: NormalizedToolCard): boolean {
  if (card.status === 'error') return true
  const [resultTag, callTag] = [inspectViewTag(card.resultView), inspectViewTag(card.callView)]
  return resultTag === 'diff' || resultTag === 'terminal' || callTag === 'diff' || callTag === 'terminal'
}

/**
 * Determine whether a tool card is a pure read-only workspace exploration call eligible
 * for consecutive same-turn coalescing. Never coalesces file-mutating (`write`, `edit`,
 * `patch`, `delete`), `skill`, `document_render`/`document_convert`/`document_recalculate`,
 * or shell/external side-effect tools (`bash`, `execute_bash`, `webfetch`, `web_search`).
 */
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

function classifyInlineCategory(card: NormalizedToolCard): InlineToolCategory {
  if (DEDICATED_SKILL_OR_DOC_TOOL_PATTERN.test(card.toolName.trim())) return 'generic'
  const resultTag = inspectViewTag(card.resultView)
  if (resultTag === 'read') return 'read'
  if (resultTag === 'search') return 'search'
  if (resultTag === 'web' || resultTag === 'fetch') return 'web'
  const [callKind, callTag] = [inspectCallKind(card.callView), inspectViewTag(card.callView)]
  if (callKind === 'read' || callTag === 'read') return 'read'
  if (callKind === 'fetch' || callTag === 'web' || callTag === 'fetch') return 'web'
  if (callKind === 'search' || callTag === 'search') return /^(?:web_search|websearch|web_fetch|webfetch)$/i.test(card.toolName) ? 'web' : 'search'
  if (/^(?:read|read_file|view_file)$/i.test(card.toolName)) return 'read'
  if (/^(?:web_search|web_fetch|websearch|webfetch)$/i.test(card.toolName)) return 'web'
  if (/^(?:grep|glob|search)$/i.test(card.toolName)) return 'search'
  return 'generic'
}

function resolveInlineIcon(card: NormalizedToolCard, category: InlineToolCategory): string {
  if (card.status === 'running' || card.status === 'streaming-args') return '⋯'
  const lower = card.toolName.trim().toLowerCase()
  if (lower === 'skill') return '⚙'
  if (lower === 'document_render' || lower === 'document_convert' || lower === 'document_recalculate') {
    return '◈'
  }
  if (lower === 'present') return '→'
  return category === 'read' ? '→' : category === 'search' ? '✱' : category === 'web' ? '◈' : '⚙'
}

function resolveParsedArgsRecord(card: NormalizedToolCard): Record<string, unknown> | undefined {
  if (isRecord(card.parsedArguments)) return card.parsedArguments
  const parsed = tryParseRawArgs(card.rawArguments)
  return isRecord(parsed) ? parsed : undefined
}

function pickFirstStringField(record: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!record) return undefined
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string' && val.trim().length > 0) return singleLineClean(val)
    if (Array.isArray(val) && typeof val[0] === 'string' && val[0].trim().length > 0) return singleLineClean(val[0])
  }
  return undefined
}

function extractCallLocations(callView: unknown): readonly FileLocation[] | undefined {
  if (!isRecord(callView) || !Array.isArray(callView.locations)) return undefined
  const valid = callView.locations.filter((item): item is FileLocation => isRecord(item) && typeof item.path === 'string')
  return valid.length > 0 ? valid : undefined
}

function extractCleanViewTitle(card: NormalizedToolCard): string | undefined {
  const rawResultTitle = isRecord(card.resultView) && typeof card.resultView.title === 'string' ? singleLineClean(card.resultView.title) : ''
  if (rawResultTitle.length > 0 && rawResultTitle.toLowerCase() !== card.toolName.toLowerCase()) return rawResultTitle
  const rawCallTitle = isRecord(card.callView) && typeof card.callView.title === 'string' ? singleLineClean(card.callView.title) : ''
  return rawCallTitle.length > 0 && rawCallTitle.toLowerCase() !== card.toolName.toLowerCase() ? rawCallTitle : undefined
}

function quoteQueryTarget(raw: string): string {
  const trimmed = singleLineClean(raw)
  if (trimmed.length === 0) return ''
  return ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) ? trimmed : `"${trimmed}"`
}

function buildDedicatedSkillOrDocSummary(
  card: NormalizedToolCard,
  workspaceCwd: string,
  locale: UiLocale | undefined,
): InlineSummarySegments | undefined {
  const lower = card.toolName.trim().toLowerCase()
  if (!DEDICATED_SKILL_OR_DOC_TOOL_PATTERN.test(lower)) return undefined
  const [en, args, locations, viewTitle] = [
    isEn(locale),
    resolveParsedArgsRecord(card),
    extractCallLocations(card.callView),
    extractCleanViewTitle(card),
  ]

  if (lower === 'skill') {
    const rawSkill =
      pickFirstStringField(args, ['name', 'skill', 'id'])
      ?? viewTitle
      ?? ''
    const cleanSkill =
      rawSkill
        .replace(/^(?:load\s+skill|skill|加载技能)\s*[:·-]?\s*/i, '')
        .trim() || 'skill'
    return {
      prefix: en ? 'Skill · ' : '技能 · ',
      target: cleanSkill,
      suffix: '',
    }
  }

  if (lower === 'document_render') {
    const rawInput =
      pickFirstStringField(args, ['input', 'path', 'file'])
      ?? locations?.[0]?.path
      ?? viewTitle?.replace(/^render\s+/i, '').trim()
      ?? 'document'
    const displayFile = formatDisplayPath(rawInput, workspaceCwd)
    const activeImages = (card.images ?? []).filter((img) => img.offloaded !== true)
    const countSuffix =
      activeImages.length > 0
        ? en
          ? ` · ${activeImages.length} ${activeImages.length === 1 ? 'image' : 'images'}`
          : ` · ${activeImages.length} 张预览`
        : ''
    return {
      prefix: en ? 'Render · ' : '渲染文档 · ',
      target: displayFile,
      suffix: countSuffix,
    }
  }

  if (lower === 'document_convert') {
    const rawInput =
      pickFirstStringField(args, ['input', 'path', 'file'])
      ?? locations?.[0]?.path
      ?? viewTitle?.replace(/^convert\s+/i, '').replace(/\s+to\s+\S+$/i, '').trim()
      ?? 'document'
    const displayFile = formatDisplayPath(rawInput, workspaceCwd)
    const fmt = pickFirstStringField(args, ['format', 'to'])
    return {
      prefix: en ? 'Convert · ' : '转换文档 · ',
      target: displayFile,
      suffix: fmt ? ` → ${fmt}` : '',
    }
  }

  const rawInput =
    pickFirstStringField(args, ['input', 'path', 'file'])
    ?? locations?.[0]?.path
    ?? viewTitle?.replace(/^recalculate\s+/i, '').trim()
    ?? 'workbook'
  const displayFile = formatDisplayPath(rawInput, workspaceCwd)
  const fmt = pickFirstStringField(args, ['format'])
  return {
    prefix: en ? 'Recalculate · ' : '重算公式 · ',
    target: displayFile,
    suffix: fmt ? ` → ${fmt}` : '',
  }
}

function buildInlineSummary(card: NormalizedToolCard, category: InlineToolCategory, workspaceCwd: string, locale: UiLocale | undefined): InlineSummarySegments {
  const dedicated = buildDedicatedSkillOrDocSummary(card, workspaceCwd, locale)
  if (dedicated !== undefined) return dedicated

  const [en, args, locations, viewTitle] = [isEn(locale), resolveParsedArgsRecord(card), extractCallLocations(card.callView), extractCleanViewTitle(card)]
  if (card.toolName === 'present') {
    const fileList = Array.isArray(args?.files) ? args.files : undefined
    const countSuffix =
      fileList !== undefined && fileList.length > 0
        ? en
          ? ` · ${fileList.length} ${fileList.length === 1 ? 'file' : 'files'}`
          : ` · ${fileList.length} 个文件`
        : ''
    return {
      prefix: '',
      target: en ? 'Present deliverables' : '交付文件',
      suffix: countSuffix,
    }
  }
  switch (category) {
    case 'read': {
      const readRes = isRecord(card.resultView) && typeof card.resultView.path === 'string' ? (card.resultView as ReadResultView) : undefined
      const rawPath = readRes?.path ?? locations?.[0]?.path ?? pickFirstStringField(args, ['path', 'file_path', 'filePath', 'AbsolutePath', 'file'])
        ?? viewTitle?.replace(/^(?:read|reading|读取)\s+/i, '') ?? card.toolName
      const lineCount = readRes && Array.isArray(readRes.lines) ? readRes.lines.length : undefined
      return { prefix: en ? 'Read ' : '读取 ', target: formatDisplayPath(rawPath, workspaceCwd), suffix: lineCount !== undefined ? (en ? ` · ${lineCount} lines` : ` · ${lineCount} 行`) : '' }
    }
    case 'search': {
      const searchRes = isRecord(card.resultView) && (card.resultView.shape === 'matches' || card.resultView.shape === 'paths') ? (card.resultView as SearchResultView) : undefined
      const rawPattern = pickFirstStringField(args, ['pattern', 'query', 'glob', 'include', 'regex', 'path']) ?? viewTitle?.replace(/^(?:search|grep|glob|搜索)\s+/i, '')
      let suffix = ''
      if (searchRes !== undefined) {
        const total = typeof searchRes.total === 'number' ? searchRes.total : 0
        suffix = searchRes.shape === 'paths' ? (en ? ` · ${total} paths` : ` · ${total} 个路径`) : (en ? ` · ${total} matches` : ` · ${total} 处匹配`)
        if (searchRes.truncated) suffix += en ? ' (capped)' : ' · 已截断'
      }
      return { prefix: en ? 'Search ' : '搜索 ', target: rawPattern !== undefined ? quoteQueryTarget(rawPattern) : card.toolName, suffix }
    }
    case 'web': {
      const webRes = isRecord(card.resultView) && (card.resultView.kind === 'search' || card.resultView.kind === 'fetch') ? (card.resultView as WebResultView) : undefined
      if (webRes?.kind === 'fetch' && typeof webRes.url === 'string') {
        return { prefix: en ? 'Fetch ' : '抓取网页 ', target: singleLineClean(webRes.url), suffix: typeof webRes.statusCode === 'number' ? ` · HTTP ${webRes.statusCode}` : '' }
      }
      const queryOrUrl = pickFirstStringField(args, ['query', 'q', 'queries', 'url']) ?? viewTitle
      const sourceCount = webRes?.kind === 'search' && Array.isArray(webRes.sources) ? webRes.sources.length : undefined
      const countSuffix = sourceCount !== undefined ? (en ? ` · ${sourceCount} sources` : ` · ${sourceCount} 条来源`) : ''
      if (queryOrUrl !== undefined && queryOrUrl.length > 0) {
        const isUrl = /^https?:\/\//i.test(queryOrUrl)
        return { prefix: isUrl ? (en ? 'Fetch ' : '抓取网页 ') : (en ? 'Web search ' : '检索网页 '), target: isUrl ? queryOrUrl : quoteQueryTarget(queryOrUrl), suffix: countSuffix }
      }
      return { prefix: '', target: en ? 'Web search' : '检索网页', suffix: countSuffix }
    }
    case 'generic': {
      const firstLoc = locations?.[0] ? formatLocationLabel(locations[0], workspaceCwd) : undefined
      const argHint = pickFirstStringField(args, ['path', 'file', 'target', 'name', 'query', 'id'])
      const summaryTitle = viewTitle ?? card.toolName
      if (firstLoc !== undefined && !summaryTitle.includes(firstLoc)) return { prefix: `${summaryTitle} `, target: firstLoc, suffix: '' }
      if (viewTitle === undefined && argHint !== undefined) return { prefix: `${card.toolName} `, target: formatDisplayPath(argHint, workspaceCwd), suffix: '' }
      return { prefix: viewTitle !== undefined ? `${card.toolName} · ` : '', target: summaryTitle, suffix: '' }
    }
  }
}

function TailPreservingLinesView(props: {
  readonly preview: TailPreservingPreview
  readonly palette: SemanticThemePalette
  readonly locale?: UiLocale
}): JSX.Element {
  return (
    <box flexDirection="column">
      <For each={props.preview.headLines}>
        {(line) => <text fg={props.palette.fgMuted} wrapMode="word">{line.length > 0 ? line : ' '}</text>}
      </For>
      <Show when={props.preview.omittedCount > 0}>
        <text fg={props.palette.fgSubtle} wrapMode="none" truncate={true}>
          {isEn(props.locale)
            ? `... (${props.preview.omittedCount} lines omitted) ...`
            : `... (省略 ${props.preview.omittedCount} 行) ...`}
        </text>
        <For each={props.preview.tailLines}>
          {(line) => <text fg={props.palette.fgMuted} wrapMode="word">{line.length > 0 ? line : ' '}</text>}
        </For>
      </Show>
    </box>
  )
}

function ToolImagePreviewRow(props: {
  readonly image: TranscriptImageItem
  readonly visibleImages?: readonly TranscriptImageItem[]
  readonly visibleIndex?: number
  readonly palette: SemanticThemePalette
  readonly locale?: UiLocale
  readonly onOpenImagePreview?: (images: readonly TranscriptImageItem[], index: number) => void
}): JSX.Element {
  const [failed, setFailed] = createSignal(false)
  const source = createMemo(() => resolveToolImageSource(props.image))
  const en = () => isEn(props.locale)
  const clickable = () => props.image.offloaded !== true && props.onOpenImagePreview !== undefined
  const previewHint = () => (clickable() ? (en() ? ' · [Preview]' : ' · [预览]') : '')

  const handleOpenPreview = (): void => {
    if (props.image.offloaded === true || !props.onOpenImagePreview) return
    const list =
      props.visibleImages && props.visibleImages.length > 0
        ? props.visibleImages
        : [props.image]
    const idx =
      props.visibleIndex !== undefined && props.visibleIndex >= 0
        ? props.visibleIndex
        : Math.max(0, list.indexOf(props.image))
    props.onOpenImagePreview(list, idx)
  }

  createEffect(() => {
    void source()
    setFailed(false)
  })

  return (
    <Show
      when={props.image.offloaded !== true}
      fallback={
        <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
          {en() ? `[Image offloaded] ${props.image.name}` : `[图像已卸载] ${props.image.name}`}
        </text>
      }
    >
      <Show
        when={source() !== undefined && !failed()}
        fallback={
          <box flexDirection="row" onMouseUp={() => handleOpenPreview()}>
            <text
              fg={clickable() ? props.palette.fgAccent : props.palette.fgMuted}
              wrapMode="none"
              truncate={true}
            >
              {en()
                ? `[Image] ${props.image.name}${previewHint()}`
                : `[图像] ${props.image.name}${previewHint()}`}
            </text>
          </box>
        }
      >
        <box flexDirection="column" onMouseUp={() => handleOpenPreview()}>
          <text
            fg={clickable() ? props.palette.fgAccent : props.palette.fgMuted}
            wrapMode="none"
            truncate={true}
          >
            {en()
              ? `[Image] ${props.image.name}${previewHint()}`
              : `[图像] ${props.image.name}${previewHint()}`}
          </text>
          <image
            source={source()}
            fit="fit"
            protocol="auto"
            width={24}
            height={6}
            onError={() => setFailed(true)}
          />
        </box>
      </Show>
    </Show>
  )
}

function LocationsRow(props: {
  readonly locations: readonly FileLocation[] | undefined; readonly workspaceCwd: string
  readonly palette: SemanticThemePalette; readonly locale?: UiLocale
}): JSX.Element {
  return (
    <Show when={props.locations !== undefined && props.locations.length > 0}>
      <text fg={props.palette.fgMuted} wrapMode="word">
        {`${isEn(props.locale) ? 'Files: ' : '文件: '}${(props.locations ?? []).map((loc) => formatLocationLabel(loc, props.workspaceCwd)).join(', ')}`}
      </text>
    </Show>
  )
}

function DiffListBlock(props: {
  readonly diffs: readonly FileDiff[]; readonly workspaceCwd: string
  readonly palette: SemanticThemePalette; readonly locale?: UiLocale
}): JSX.Element {
  const en = () => isEn(props.locale)
  return (
    <box flexDirection="column" gap={1}>
      <For each={props.diffs}>
        {(diff) => {
          const summary = buildDiffPreview(diff, MAX_DIFF_PREVIEW_LINES)
          const badge = () => summary.isCreateOrOverwrite ? (en() ? `new/overwrite +${summary.addedCount}` : `新建/覆盖 +${summary.addedCount}`) : `+${summary.addedCount} -${summary.removedCount}`
          return (
            <box flexDirection="column">
              <box flexDirection="row" justifyContent="space-between">
                <text fg={props.palette.fgBase}>{formatDisplayPath(diff.path, props.workspaceCwd)}</text>
                <text fg={props.palette.fgMuted}>{badge()}</text>
              </box>
              <For each={summary.rows}>
                {(row) => (
                  <text fg={row.prefix === '+' ? props.palette.fgSuccess : row.prefix === '-' ? props.palette.fgDanger : props.palette.fgMuted} wrapMode="none" truncate={true}>
                    {`${row.prefix} ${row.text}`}
                  </text>
                )}
              </For>
              <Show when={summary.hiddenLineCount > 0}>
                <text fg={props.palette.fgSubtle}>{en() ? `... (${summary.hiddenLineCount} more diff lines)` : `... 另有 ${summary.hiddenLineCount} 行差异`}</text>
              </Show>
            </box>
          )
        }}
      </For>
    </box>
  )
}

function renderPendingGenericCall(
  view: Partial<GenericCallView> | undefined, card: NormalizedToolCard, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined,
): JSX.Element {
  const contentText = extractContentBlocksText(view?.content)
  const rawInputText = view?.rawInput !== undefined ? formatRawInput(view.rawInput) : ''
  const preview = splitTailPreservingLines(rawInputText.length > 0 ? rawInputText : contentText.length > 0 ? contentText : card.rawArguments, MAX_TEXT_PREVIEW_LINES)
  return (
    <box flexDirection="column">
      <LocationsRow locations={extractCallLocations(view)} workspaceCwd={workspaceCwd} palette={palette} locale={locale} />
      <TailPreservingLinesView preview={preview} palette={palette} locale={locale} />
    </box>
  )
}

function renderPendingTerminalCall(
  view: Partial<TerminalCallView> | undefined, card: NormalizedToolCard, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined,
): JSX.Element {
  const en = isEn(locale)
  const resolvedCwd = resolveTerminalCwd(view?.cwd, workspaceCwd)
  const showCwd = resolvedCwd !== workspaceCwd.trim().replace(/\/+$/, '') && view?.cwd !== undefined
  const statusLine = card.status === 'streaming-args' ? (en ? 'Receiving command arguments...' : '正在接收命令参数...') : (en ? 'Running command...' : '正在执行命令...')
  return (
    <box flexDirection="column">
      <Show when={typeof view?.description === 'string' && view.description.trim().length > 0}>
        <text fg={palette.fgMuted} wrapMode="word">{view?.description ?? ''}</text>
      </Show>
      <Show when={showCwd}><text fg={palette.fgSubtle}>{`cwd: ${resolvedCwd}`}</text></Show>
      <text fg={palette.fgMuted}>{statusLine}</text>
    </box>
  )
}

function renderPendingDiffCall(
  view: Partial<DiffCallView> | undefined, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined,
): JSX.Element {
  const diffs = Array.isArray(view?.diffs) ? view.diffs : []
  return (
    <box flexDirection="column">
      <LocationsRow locations={extractCallLocations(view)} workspaceCwd={workspaceCwd} palette={palette} locale={locale} />
      <Show when={diffs.length > 0} fallback={<text fg={palette.fgSubtle}>{isEn(locale) ? 'Preparing file changes...' : '正在准备文件变更...'}</text>}>
        <DiffListBlock diffs={diffs} workspaceCwd={workspaceCwd} palette={palette} locale={locale} />
      </Show>
    </box>
  )
}

function renderPendingCallBody(
  callView: ToolCallView | undefined, card: NormalizedToolCard, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined,
): JSX.Element {
  const tag = inspectViewTag(callView)
  if (tag === 'terminal') return renderPendingTerminalCall(callView as Partial<TerminalCallView>, card, palette, workspaceCwd, locale)
  if (tag === 'diff') return renderPendingDiffCall(callView as Partial<DiffCallView>, palette, workspaceCwd, locale)
  return renderPendingGenericCall(callView as Partial<GenericCallView> | undefined, card, palette, workspaceCwd, locale)
}

function renderCompletedGenericResult(
  view: Partial<GenericResultView> | undefined, card: NormalizedToolCard, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined,
): JSX.Element {
  const en = isEn(locale)
  const blockText = view?.content !== undefined ? extractContentBlocksText(view.content) : ''
  const preview = splitTailPreservingLines(blockText.length > 0 ? blockText : card.fallbackText, MAX_TEXT_PREVIEW_LINES)
  return (
    <box flexDirection="column">
      <LocationsRow locations={extractCallLocations(card.callView)} workspaceCwd={workspaceCwd} palette={palette} locale={locale} />
      <Show when={preview.totalLines > 0} fallback={<text fg={palette.fgSubtle}>{en ? '(completed with no output)' : '无输出'}</text>}>
        <TailPreservingLinesView preview={preview} palette={palette} locale={locale} />
      </Show>
    </box>
  )
}

function renderCompletedTerminalResult(
  view: Partial<TerminalResultView> | undefined, card: NormalizedToolCard, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined,
): JSX.Element {
  const termCall = inspectViewTag(card.callView) === 'terminal' ? (card.callView as Partial<TerminalCallView>) : undefined
  const resolvedCwd = resolveTerminalCwd(termCall?.cwd, workspaceCwd)
  const showCwd = resolvedCwd !== workspaceCwd.trim().replace(/\/+$/, '') && termCall?.cwd !== undefined
  const preview = splitTailPreservingLines(view?.output ?? card.fallbackText, MAX_TEXT_PREVIEW_LINES)
  return (
    <box flexDirection="column">
      <Show when={typeof termCall?.description === 'string' && termCall.description.trim().length > 0}>
        <text fg={palette.fgMuted} wrapMode="word">{termCall?.description ?? ''}</text>
      </Show>
      <Show when={showCwd}><text fg={palette.fgSubtle}>{`cwd: ${resolvedCwd}`}</text></Show>
      <Show when={preview.totalLines > 0}>
        <TailPreservingLinesView preview={preview} palette={palette} locale={locale} />
      </Show>
    </box>
  )
}

function renderCompletedDiffResult(
  view: Partial<DiffResultView> | undefined, card: NormalizedToolCard, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined,
): JSX.Element {
  const diffs = Array.isArray(view?.diffs) ? view.diffs : []
  return (
    <Show when={diffs.length > 0} fallback={<text fg={palette.fgMuted} wrapMode="word">{card.fallbackText.length > 0 ? card.fallbackText : (isEn(locale) ? '(no diff hunks returned)' : '未返回差异片段')}</text>}>
      <DiffListBlock diffs={diffs} workspaceCwd={workspaceCwd} palette={palette} locale={locale} />
    </Show>
  )
}

function renderSearchMatchesGroup(group: SearchFileMatches, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined): JSX.Element {
  const visibleMatches = group.matches.slice(0, MAX_SEARCH_LINES_PER_FILE)
  const hiddenMatches = Math.max(0, group.matches.length - visibleMatches.length)
  return (
    <box flexDirection="column">
      <text fg={palette.fgBase}>{`${formatDisplayPath(group.path, workspaceCwd)} (${group.matches.length})`}</text>
      <For each={visibleMatches}>
        {(m) => (
          <box flexDirection="row" gap={1} paddingLeft={1}>
            <text fg={palette.fgSubtle} flexShrink={0}>{`${m.lineNumber}:`}</text>
            <text fg={palette.fgMuted} wrapMode="none" truncate={true}>{m.line}</text>
          </box>
        )}
      </For>
      <Show when={hiddenMatches > 0}>
        <text fg={palette.fgSubtle} paddingLeft={1}>{isEn(locale) ? `... (${hiddenMatches} more matches in file)` : `... 该文件另有 ${hiddenMatches} 处匹配`}</text>
      </Show>
    </box>
  )
}

function renderCompletedSearchResult(
  view: Partial<SearchResultView> | undefined, card: NormalizedToolCard, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined,
): JSX.Element {
  const en = isEn(locale)
  if (view?.shape === 'matches' && Array.isArray(view.files)) {
    const visibleFiles = view.files.slice(0, MAX_SEARCH_FILES)
    const hiddenFiles = Math.max(0, view.files.length - visibleFiles.length)
    return (
      <box flexDirection="column">
        <Show when={visibleFiles.length > 0} fallback={<text fg={palette.fgSubtle}>{en ? '(no matching lines found)' : '未找到匹配行'}</text>}>
          <For each={visibleFiles}>{(group) => renderSearchMatchesGroup(group, palette, workspaceCwd, locale)}</For>
        </Show>
        <Show when={hiddenFiles > 0}>
          <text fg={palette.fgSubtle}>{en ? `... (${hiddenFiles} more matched files)` : `... 另有 ${hiddenFiles} 个匹配文件`}</text>
        </Show>
      </box>
    )
  }
  if (view?.shape === 'paths' && Array.isArray(view.paths)) {
    const visiblePaths = view.paths.slice(0, MAX_SEARCH_PATHS)
    const hiddenPaths = Math.max(0, view.paths.length - visiblePaths.length)
    return (
      <box flexDirection="column">
        <Show when={visiblePaths.length > 0} fallback={<text fg={palette.fgSubtle}>{en ? '(no matching paths found)' : '未找到匹配路径'}</text>}>
          <For each={visiblePaths}>{(filePath) => <text fg={palette.fgMuted}>{formatDisplayPath(filePath, workspaceCwd)}</text>}</For>
        </Show>
        <Show when={hiddenPaths > 0}><text fg={palette.fgSubtle}>{en ? `... (${hiddenPaths} more paths)` : `... 另有 ${hiddenPaths} 个路径`}</text></Show>
      </box>
    )
  }
  return renderCompletedGenericResult(undefined, card, palette, workspaceCwd, locale)
}

function renderReadLineRow(line: ReadFileLine, gutterWidth: number, palette: SemanticThemePalette): JSX.Element {
  return (
    <box flexDirection="row" gap={1}>
      <text fg={palette.fgSubtle} flexShrink={0}>{`${String(line.number).padStart(gutterWidth, ' ')} ·`}</text>
      <text fg={palette.fgMuted} wrapMode="none" truncate={true}>{line.text}</text>
    </box>
  )
}

function renderCompletedReadResult(
  view: Partial<ReadResultView> | undefined, card: NormalizedToolCard, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined,
): JSX.Element {
  if (!view || typeof view.path !== 'string' || !Array.isArray(view.lines)) return renderCompletedGenericResult(undefined, card, palette, workspaceCwd, locale)
  const en = isEn(locale)
  const visibleLines = view.lines.slice(0, MAX_READ_PREVIEW_LINES)
  const hiddenLines = Math.max(0, view.lines.length - visibleLines.length)
  const offset = typeof view.offset === 'number' ? view.offset : 1
  const totalLines = typeof view.totalLines === 'number' ? view.totalLines : view.lines.length
  const lastLineNum = view.lines.length > 0 ? (view.lines[view.lines.length - 1]?.number ?? offset) : offset
  const gutterWidth = Math.max(3, String(lastLineNum).length)
  const fallbackContent = view.content !== undefined ? extractContentBlocksText(view.content) : card.fallbackText

  return (
    <box flexDirection="column">
      <text fg={palette.fgSubtle}>{en ? `showing ${view.lines.length} of ${totalLines} lines (offset ${offset})` : `第 ${offset} 行起 · 显示 ${view.lines.length} / ${totalLines} 行`}</text>
      <Show when={visibleLines.length > 0} fallback={<text fg={palette.fgSubtle} wrapMode="word">{fallbackContent.length > 0 ? fallbackContent : (en ? '(empty read window)' : '空读取区间')}</text>}>
        <For each={visibleLines}>{(line) => renderReadLineRow(line, gutterWidth, palette)}</For>
      </Show>
      <Show when={hiddenLines > 0}><text fg={palette.fgSubtle}>{en ? `... (${hiddenLines} more read lines in window)` : `... 区间内另有 ${hiddenLines} 行`}</text></Show>
    </box>
  )
}

function renderWebSourceRow(source: WebSource, index: number, palette: SemanticThemePalette): JSX.Element {
  const heading = source.title !== undefined && source.title.trim().length > 0 ? source.title : source.url
  const dateSuffix = source.publishedAt !== undefined ? ` (${source.publishedAt})` : ''
  return (
    <box flexDirection="column">
      <text fg={palette.fgBase} wrapMode="word">{`[${index + 1}] ${heading}${dateSuffix}`}</text>
      <Show when={source.title !== undefined && source.title.trim().length > 0}><text fg={palette.fgSubtle} truncate={true}>{source.url}</text></Show>
      <Show when={source.snippet !== undefined && source.snippet.trim().length > 0}><text fg={palette.fgMuted} wrapMode="word">{source.snippet ?? ''}</text></Show>
    </box>
  )
}

function renderCompletedWebResult(
  view: Partial<WebResultView> | undefined, card: NormalizedToolCard, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined,
): JSX.Element {
  const en = isEn(locale)
  if (view?.kind === 'search' && Array.isArray(view.sources)) {
    const visibleSources = view.sources.slice(0, MAX_WEB_SOURCES)
    const hiddenSources = Math.max(0, view.sources.length - visibleSources.length)
    return (
      <box flexDirection="column">
        <Show when={view.answer !== undefined && view.answer.trim().length > 0}><text fg={palette.fgBase} wrapMode="word">{view.answer ?? ''}</text></Show>
        <Show when={visibleSources.length > 0} fallback={<text fg={palette.fgSubtle} wrapMode="word">{card.fallbackText.length > 0 ? card.fallbackText : (en ? '(no web sources returned)' : '未返回网页来源')}</text>}>
          <For each={visibleSources}>{(src, idx) => renderWebSourceRow(src, idx(), palette)}</For>
        </Show>
        <Show when={hiddenSources > 0}><text fg={palette.fgSubtle}>{en ? `... (${hiddenSources} more sources)` : `... 另有 ${hiddenSources} 个来源`}</text></Show>
      </box>
    )
  }
  if (view?.kind === 'fetch' && typeof view.url === 'string') {
    const preview = splitPreviewLines(card.fallbackText, 10)
    return (
      <box flexDirection="column">
        <For each={preview.lines}>{(line) => <text fg={palette.fgMuted} wrapMode="word">{line}</text>}</For>
        <Show when={preview.hiddenCount > 0}><text fg={palette.fgSubtle}>{en ? `... (${preview.hiddenCount} more fetched lines)` : `... 另有 ${preview.hiddenCount} 行抓取内容`}</text></Show>
      </box>
    )
  }
  return renderCompletedGenericResult(undefined, card, palette, workspaceCwd, locale)
}

function renderCompletedResultBody(
  resultView: ToolResultView | undefined, card: NormalizedToolCard, palette: SemanticThemePalette, workspaceCwd: string, locale: UiLocale | undefined,
): JSX.Element {
  switch (inspectViewTag(resultView)) {
    case 'terminal': return renderCompletedTerminalResult(resultView as Partial<TerminalResultView>, card, palette, workspaceCwd, locale)
    case 'diff': return renderCompletedDiffResult(resultView as Partial<DiffResultView>, card, palette, workspaceCwd, locale)
    case 'search': return renderCompletedSearchResult(resultView as Partial<SearchResultView>, card, palette, workspaceCwd, locale)
    case 'read': return renderCompletedReadResult(resultView as Partial<ReadResultView>, card, palette, workspaceCwd, locale)
    case 'web':
    case 'fetch': return renderCompletedWebResult(resultView as Partial<WebResultView>, card, palette, workspaceCwd, locale)
    case 'generic':
    default: return renderCompletedGenericResult(resultView as Partial<GenericResultView> | undefined, card, palette, workspaceCwd, locale)
  }
}

function resolveBlockBorderColor(card: NormalizedToolCard, palette: SemanticThemePalette): ThemeColor {
  if (card.status === 'error') return palette.fgDanger
  return (card.status === 'running' || card.status === 'streaming-args') ? palette.fgAccent : palette.borderBase
}

function resolveBlockRightMeta(card: NormalizedToolCard, palette: SemanticThemePalette, locale: UiLocale | undefined): { readonly text: string; readonly color: ThemeColor } {
  const en = isEn(locale)
  if (card.status === 'error') return { text: en ? 'error' : '失败', color: palette.fgDanger }
  if (card.status === 'streaming-args') return { text: en ? 'args' : '准备中', color: palette.fgAccent }
  if (card.status === 'running') return { text: en ? 'running' : '运行中', color: palette.fgAccent }
  if (inspectViewTag(card.resultView) === 'terminal' && isRecord(card.resultView)) {
    const exitCode = typeof card.resultView.exitCode === 'number' ? card.resultView.exitCode : undefined
    const signal = typeof card.resultView.signal === 'string' ? card.resultView.signal : undefined
    if (exitCode !== undefined) return { text: en ? `exit ${exitCode}` : `退出码 ${exitCode}`, color: exitCode === 0 ? palette.fgMuted : palette.fgDanger }
    if (signal !== undefined) return { text: en ? `signal ${signal}` : `信号 ${signal}`, color: palette.fgWarning }
  }
  return { text: card.toolName, color: palette.fgMuted }
}

function estimateBlockHasMultiLineBody(card: NormalizedToolCard): boolean {
  if (card.status === 'error' && (card.errorReason ?? '').trim().length > 0) return true
  if (card.status === 'completed' && (card.images?.length ?? 0) > 0) return true
  const resTag = inspectViewTag(card.resultView)
  if (resTag === 'diff' && isRecord(card.resultView) && Array.isArray(card.resultView.diffs)) return card.resultView.diffs.length > 0
  if (resTag === 'terminal' && isRecord(card.resultView)) {
    const out = typeof card.resultView.output === 'string' ? card.resultView.output.trim() : card.fallbackText.trim()
    return out.length > 0
  }
  const callTag = inspectViewTag(card.callView)
  if (callTag === 'diff' && isRecord(card.callView) && Array.isArray(card.callView.diffs)) return card.callView.diffs.length > 0
  return callTag === 'terminal' || card.fallbackText.trim().length > 0
}

/** Single-line expandable summary row coalescing consecutive read-only exploration tool calls in the same turn. */
export function ExploreGroupRow(props: {
  readonly cards: readonly NormalizedToolCard[]
  readonly palette: SemanticThemePalette
  readonly workspaceCwd: string
  readonly locale?: UiLocale
  readonly expanded?: boolean
  readonly onToggle?: () => void
  readonly onOpenImagePreview?: (images: readonly TranscriptImageItem[], index: number) => void
}): JSX.Element {
  const [localExpanded, setLocalExpanded] = createSignal(false)
  const isExpanded = () => (props.expanded !== undefined ? props.expanded : localExpanded())
  const handleToggle = (): void => {
    if (props.onToggle) props.onToggle()
    else setLocalExpanded((prev) => !prev)
  }
  const anyRunning = () =>
    props.cards.some((card) => card.status === 'running' || card.status === 'streaming-args')
  const en = () => isEn(props.locale)
  const icon = () => (anyRunning() ? '⋯' : isExpanded() ? '-' : '+')
  const summaryLabel = () => {
    const count = props.cards.length
    if (en()) {
      return isExpanded()
        ? `Explore · ${count} read-only calls · Click to collapse`
        : `Explore · ${count} read-only calls · Click to expand`
    }
    return isExpanded()
      ? `只读探索 · ${count} 项工具调用 · 点击收起`
      : `只读探索 · ${count} 项工具调用 · 点击展开`
  }

  return (
    <box flexDirection="column">
      <box
        flexDirection="row"
        height={1}
        gap={1}
        paddingLeft={3}
        paddingRight={1}
        onMouseUp={() => handleToggle()}
      >
        <text fg={anyRunning() ? props.palette.fgAccent : props.palette.fgMuted} flexShrink={0}>
          {icon()}
        </text>
        <text fg={props.palette.fgMuted} wrapMode="none" truncate={true} flexGrow={1}>
          {summaryLabel()}
        </text>
      </box>
      <Show when={isExpanded()}>
        <box
          flexDirection="column"
          marginLeft={3}
          paddingLeft={1}
          border={['left']}
          customBorderChars={LEFT_ACCENT_BORDER_CHARS}
          borderColor={props.palette.borderBase}
        >
          <For each={props.cards}>
            {(card) => (
              <ToolCardView
                card={card}
                palette={props.palette}
                workspaceCwd={props.workspaceCwd}
                locale={props.locale}
                onOpenImagePreview={props.onOpenImagePreview}
              />
            )}
          </For>
        </box>
      </Show>
    </box>
  )
}

/** Render an OpenCode `InlineToolRow` for routine tools or a calm `bgPanel` `BlockTool` for heavy/error tools. */
export function ToolCardView(props: {
  card: NormalizedToolCard
  palette: SemanticThemePalette
  workspaceCwd: string
  locale?: UiLocale
  onOpenImagePreview?: (images: readonly TranscriptImageItem[], index: number) => void
}): JSX.Element {
  const [expanded, setExpanded] = createSignal(false)
  const [blockCollapsed, setBlockCollapsed] = createSignal(false)
  const isRunning = () => props.card.status === 'running' || props.card.status === 'streaming-args'
  const completedImages = () => (props.card.status === 'completed' && (props.card.images?.length ?? 0) > 0 ? props.card.images! : [])
  const visibleImages = createMemo(() => completedImages().filter((img) => img.offloaded !== true))
  const cardBody = (): JSX.Element => props.card.resultView !== undefined
    ? renderCompletedResultBody(props.card.resultView, props.card, props.palette, props.workspaceCwd, props.locale)
    : renderPendingCallBody(props.card.callView, props.card, props.palette, props.workspaceCwd, props.locale)

  const isBlock = createMemo(() => isHeavyBlockTool(props.card))
  const inlineCategory = createMemo(() => classifyInlineCategory(props.card))
  const inlineIcon = createMemo(() => resolveInlineIcon(props.card, inlineCategory()))
  const inlineSummary = createMemo(() => buildInlineSummary(props.card, inlineCategory(), props.workspaceCwd, props.locale))
  const blockSymbol = () => resolveCardSymbol(props.card.toolName, props.card.callView, props.card.resultView)
  const blockTitle = () => {
    const dedicated = buildDedicatedSkillOrDocSummary(props.card, props.workspaceCwd, props.locale)
    if (dedicated !== undefined) {
      return `${dedicated.prefix}${dedicated.target}${dedicated.suffix}`
    }
    const resTitle = isRecord(props.card.resultView) && typeof props.card.resultView.title === 'string' ? singleLineClean(props.card.resultView.title) : ''
    const callTitle = isRecord(props.card.callView) && typeof props.card.callView.title === 'string' ? singleLineClean(props.card.callView.title) : ''
    return resTitle || callTitle || props.card.toolName
  }
  const blockMeta = () => resolveBlockRightMeta(props.card, props.palette, props.locale)
  const blockMultiLine = () => !blockCollapsed() && estimateBlockHasMultiLineBody(props.card)

  return (
    <Show
      when={isBlock()}
      fallback={
        <box flexDirection="column">
          <box flexDirection="row" gap={1} paddingLeft={3} paddingRight={1} onMouseUp={() => setExpanded((prev) => !prev)}>
            <text fg={isRunning() ? props.palette.fgAccent : props.palette.fgMuted} flexShrink={0}>{inlineIcon()}</text>
            <text fg={props.palette.fgMuted} wrapMode="none" truncate={true} flexGrow={1}>
              <Show when={inlineSummary().prefix.length > 0}><span>{inlineSummary().prefix}</span></Show>
              <Show when={inlineSummary().target.length > 0}><span style={{ fg: props.palette.fgBase }}>{inlineSummary().target}</span></Show>
              <Show when={inlineSummary().suffix.length > 0}><span>{inlineSummary().suffix}</span></Show>
            </text>
          </box>
          <Show when={completedImages().length > 0}>
            <box flexDirection="column" paddingLeft={3} paddingRight={1}>
              <For each={completedImages()}>
                {(img) => (
                  <ToolImagePreviewRow
                    image={img}
                    visibleImages={visibleImages()}
                    visibleIndex={visibleImages().indexOf(img)}
                    palette={props.palette}
                    locale={props.locale}
                    onOpenImagePreview={props.onOpenImagePreview}
                  />
                )}
              </For>
            </box>
          </Show>
          <Show when={expanded()}>
            <box flexDirection="column" marginLeft={3} paddingLeft={2} paddingRight={1} border={['left']} customBorderChars={LEFT_ACCENT_BORDER_CHARS} borderColor={props.palette.borderBase}>
              {cardBody()}
            </box>
          </Show>
        </box>
      }
    >
      <box
        flexDirection="column" backgroundColor={props.palette.bgPanel} border={['left']} customBorderChars={LEFT_ACCENT_BORDER_CHARS}
        borderColor={resolveBlockBorderColor(props.card, props.palette)} paddingLeft={2} paddingRight={1}
        paddingTop={blockMultiLine() ? 1 : 0} paddingBottom={blockMultiLine() ? 1 : 0}
      >
        <box flexDirection="row" justifyContent="space-between" onMouseUp={() => setBlockCollapsed((prev) => !prev)}>
          <box flexDirection="row" gap={1} flexGrow={1}>
            <text fg={isRunning() ? props.palette.fgAccent : props.palette.fgMuted} flexShrink={0}>{blockSymbol()}</text>
            <text fg={props.palette.fgBase} wrapMode="none" truncate={true}>{blockTitle()}</text>
          </box>
          <text fg={blockMeta().color} flexShrink={0}>{blockMeta().text}</text>
        </box>
        <Show when={!blockCollapsed()}>
          {cardBody()}
          <Show when={completedImages().length > 0}>
            <box flexDirection="column">
              <For each={completedImages()}>
                {(img) => (
                  <ToolImagePreviewRow
                    image={img}
                    visibleImages={visibleImages()}
                    visibleIndex={visibleImages().indexOf(img)}
                    palette={props.palette}
                    locale={props.locale}
                    onOpenImagePreview={props.onOpenImagePreview}
                  />
                )}
              </For>
            </box>
          </Show>
        </Show>
        <Show when={props.card.status === 'error' && (props.card.errorReason ?? '').trim().length > 0}>
          <text fg={props.palette.fgDanger} wrapMode="word">{isEn(props.locale) ? `Error: ${props.card.errorReason ?? ''}` : `错误: ${props.card.errorReason ?? ''}`}</text>
        </Show>
      </box>
    </Show>
  )
}

function resolveShellStatusMeta(item: ShellExecutionItem, palette: SemanticThemePalette, locale: UiLocale | undefined): {
  readonly label: string; readonly labelColor: ThemeColor; readonly borderColor: ThemeColor
} {
  const en = isEn(locale)
  const hasExitCode = typeof item.exitCode === 'number' && Number.isFinite(item.exitCode)
  const exitText = hasExitCode ? (en ? ` · exit ${Math.trunc(item.exitCode!)}` : ` · 退出码 ${Math.trunc(item.exitCode!)}`) : ''
  switch (item.status) {
    case 'running': return { label: en ? 'Running' : '运行中', labelColor: palette.fgAccent, borderColor: palette.fgAccent }
    case 'done': return { label: `${en ? 'Completed' : '已完成'}${exitText}`, labelColor: palette.fgMuted, borderColor: palette.borderBase }
    case 'error': return { label: `${en ? 'Failed' : '失败'}${exitText}`, labelColor: palette.fgDanger, borderColor: palette.fgDanger }
    case 'cancelled': return { label: `${en ? 'Interrupted' : '已中断'}${exitText}`, labelColor: palette.fgWarning, borderColor: palette.fgWarning }
  }
}

/** Render an inline `bgPanel` `!command` shell execution block with collapsible line-counted output. */
export function ShellExecutionCard(props: {
  readonly item: ShellExecutionItem; readonly palette: SemanticThemePalette
  readonly locale?: UiLocale; readonly onToggleCollapse?: (id: string) => void
}): JSX.Element {
  const [localCollapsed, setLocalCollapsed] = createSignal<boolean | undefined>(undefined)
  createEffect(() => { void props.item.collapsed; setLocalCollapsed(undefined) })
  const collapsed = () => { const local = localCollapsed(); return local !== undefined ? local : Boolean(props.item.collapsed) }
  const handleToggle = (): void => { setLocalCollapsed(!collapsed()); props.onToggleCollapse?.(props.item.id) }

  const combinedLines = createMemo<readonly ShellOutputLine[]>(() => [
    ...splitShellStreamLines(props.item.stdout).map((text): ShellOutputLine => ({ stream: 'stdout', text })),
    ...splitShellStreamLines(props.item.stderr).map((text): ShellOutputLine => ({ stream: 'stderr', text })),
  ])
  const totalLineCount = () => combinedLines().length
  const visibleLines = () => combinedLines().slice(0, SHELL_OUTPUT_PREVIEW_LINES)
  const exceedsPreview = () => totalLineCount() > SHELL_OUTPUT_PREVIEW_LINES
  const statusMeta = () => resolveShellStatusMeta(props.item, props.palette, props.locale)
  const en = () => isEn(props.locale)
  const isExpandedMultiLine = () => !collapsed() && totalLineCount() > 1
  const summaryLabel = () => {
    const count = totalLineCount()
    if (collapsed()) return en() ? `+ ${count} lines` : `+ 共 ${count} 行输出`
    const hidden = Math.max(0, count - SHELL_OUTPUT_PREVIEW_LINES)
    return en() ? `... ${count} lines (${hidden} hidden)` : `… 共 ${count} 行输出 (另有 ${hidden} 行)`
  }

  return (
    <box
      flexDirection="column" backgroundColor={props.palette.bgPanel} border={['left']} customBorderChars={LEFT_ACCENT_BORDER_CHARS}
      borderColor={statusMeta().borderColor} paddingLeft={2} paddingRight={1}
      paddingTop={isExpandedMultiLine() ? 1 : 0} paddingBottom={isExpandedMultiLine() ? 1 : 0}
    >
      <box flexDirection="row" justifyContent="space-between" onMouseUp={() => handleToggle()}>
        <text fg={props.palette.fgBase} wrapMode="word" flexGrow={1}>{`$ ${props.item.command}`}</text>
        <text fg={statusMeta().labelColor} flexShrink={0}>{statusMeta().label}</text>
      </box>
      <Show
        when={!collapsed()}
        fallback={
          <box flexDirection="row" onMouseUp={() => handleToggle()}>
            <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>{summaryLabel()}</text>
          </box>
        }
      >
        <Show when={totalLineCount() > 0} fallback={<Show when={props.item.status !== 'running'}><text fg={props.palette.fgSubtle}>{en() ? '(no output)' : '无输出'}</text></Show>}>
          <For each={visibleLines()}>
            {(row) => <text fg={row.stream === 'stderr' ? props.palette.fgDanger : props.palette.fgMuted} wrapMode="word">{row.text.length > 0 ? row.text : ' '}</text>}
          </For>
          <Show when={exceedsPreview()}>
            <box flexDirection="row" onMouseUp={() => handleToggle()}>
              <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>{summaryLabel()}</text>
            </box>
          </Show>
        </Show>
      </Show>
    </box>
  )
}
