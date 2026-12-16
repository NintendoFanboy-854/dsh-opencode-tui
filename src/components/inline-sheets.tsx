/**
 * Layer 3 (`components`): Single-slot FIFO inline contextual action drawer
 * docked directly above `PromptBar` in OpenCode's SplitBorder prompt surface
 * style with height-conserving `computeL1DrawerBudget` (`H_transcript >= 6`),
 * `<scrollbox>` body containment, literal `bash` command / file path approval headers,
 * left `1`-cell `┃` selection rails, and `<action> <key>` footer hints.
 */

import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import { TextAttributes, type KeyEvent, type ScrollBoxRenderable } from '@opentui/core'
import { useRenderer, type JSX } from '@opentui/solid'
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { tryParseRawArgs } from '../bridge/adaptive-schema.ts'
import type {
  ActiveDialogKind,
  CordisTuiBridge,
  L1InlineDrawerItem,
  NormalizedToolCard,
  PendingApprovalItem,
  PendingPlanReviewItem,
  PendingUserQuestionItem,
  SemanticThemePalette,
  TranscriptItem,
  UiLocale,
} from '../types.ts'
import { PROMPT_SPLIT_BORDER_CHARS } from './prompt-bar.tsx'

export interface L1DrawerBudget {
  readonly maxDrawerRows: number
  readonly transcriptRows: number
  readonly effectivePadRows: number
  readonly effectiveComposerRows: number
}

export interface ApprovalSubjectInfo {
  readonly command?: string
  readonly targetPath?: string
  readonly reason?: string
}

interface QuestionDraftRecord {
  readonly selected: readonly string[]
  readonly custom: string
}

interface RenderedQuestionOption {
  readonly label: string
  readonly value: string
  readonly description?: string
}

interface FormattedPlanLine {
  readonly kind: 'heading' | 'code' | 'body'
  readonly text: string
}

type ActionKeyPair = readonly [actionLabel: string, keyLabel: string]

const SHELL_TOOL_PATTERN = /^(?:bash|execute_bash|sh|shell|terminal|exec|run_command)$/i
const COMMAND_FIELD_KEYS = ['command', 'cmd', 'script'] as const
const PATH_FIELD_KEYS = ['path', 'file_path', 'filePath', 'AbsolutePath', 'TargetFile', 'file', 'target'] as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const singleLineClean = (value: string): string =>
  value.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()

function formatWorkspaceRelativePath(targetPath: string, workspaceCwd: string): string {
  const cleanTarget = targetPath.trim()
  const cleanCwd = workspaceCwd.trim().replace(/\/+$/, '')
  if (cleanCwd.length === 0) return cleanTarget
  if (cleanTarget === cleanCwd) return '.'
  const prefix = `${cleanCwd}/`
  return cleanTarget.startsWith(prefix) ? cleanTarget.slice(prefix.length) : cleanTarget
}

function pickNonEmptyString(record: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!record) return undefined
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string' && val.trim().length > 0) return val.trim()
  }
  return undefined
}

function extractCommandFromPartialJson(raw: string): string | undefined {
  const match = /"(?:command|cmd)"\s*:\s*"((?:\\.|[^"\\])*)"?/.exec(raw)
  if (!match || !match[1]) return undefined
  try {
    return JSON.parse(`"${match[1]}"`) as string
  } catch {
    return match[1].replace(/\\"/g, '"').replace(/\\n/g, '\n').trim()
  }
}

function extractArgsRecord(candidate: unknown): Record<string, unknown> | undefined {
  if (isRecord(candidate)) return candidate
  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    const parsed = tryParseRawArgs(candidate)
    if (isRecord(parsed)) return parsed
  }
  return undefined
}

function findMatchingApprovalToolCard(
  item: PendingApprovalItem,
  transcript: readonly TranscriptItem[],
): NormalizedToolCard | undefined {
  if (typeof item.callId === 'string' && item.callId.trim().length > 0) {
    const targetCallId = item.callId.trim()
    for (let i = transcript.length - 1; i >= 0; i -= 1) {
      const entry = transcript[i]!
      if (entry.kind === 'tool' && (entry.callId === targetCallId || entry.card.callId === targetCallId)) {
        return entry.card
      }
    }
  }

  const targetTool = item.toolName.trim().toLowerCase()
  let fallbackMatch: NormalizedToolCard | undefined
  for (let i = transcript.length - 1; i >= 0; i -= 1) {
    const entry = transcript[i]!
    if (entry.kind !== 'tool') continue
    if (entry.card.toolName.trim().toLowerCase() !== targetTool) continue
    if (entry.card.status === 'running' || entry.card.status === 'streaming-args') {
      return entry.card
    }
    if (!fallbackMatch) fallbackMatch = entry.card
  }
  return fallbackMatch
}

/**
 * Extract literal shell command string or target file path for an `L1` permission approval,
 * inspecting runtime approval fields and the active `NormalizedToolCard` in `state.transcript`.
 */
export function resolveApprovalSubject(
  item: PendingApprovalItem,
  transcript: readonly TranscriptItem[],
  workspaceCwd = '',
): ApprovalSubjectInfo {
  const rawItem = item as unknown as Record<string, unknown>
  const isShell = SHELL_TOOL_PATTERN.test(item.toolName.trim())

  const itemArgs =
    extractArgsRecord(rawItem.parsedArguments) ??
    extractArgsRecord(rawItem.args) ??
    extractArgsRecord(rawItem.input) ??
    extractArgsRecord(rawItem.arguments) ??
    extractArgsRecord(rawItem.rawArguments)

  let command =
    pickNonEmptyString(rawItem, COMMAND_FIELD_KEYS) ??
    pickNonEmptyString(itemArgs, COMMAND_FIELD_KEYS)

  let rawPath =
    pickNonEmptyString(rawItem, PATH_FIELD_KEYS) ??
    pickNonEmptyString(itemArgs, PATH_FIELD_KEYS)

  const matchedCard = findMatchingApprovalToolCard(item, transcript)
  if (matchedCard) {
    const cardArgs =
      extractArgsRecord(matchedCard.parsedArguments) ??
      extractArgsRecord(matchedCard.rawArguments)
    const callViewRec = isRecord(matchedCard.callView) ? matchedCard.callView : undefined
    const callRawInput = extractArgsRecord(callViewRec?.rawInput)

    if (!command) {
      command =
        pickNonEmptyString(cardArgs, COMMAND_FIELD_KEYS) ??
        pickNonEmptyString(callViewRec, COMMAND_FIELD_KEYS) ??
        pickNonEmptyString(callRawInput, COMMAND_FIELD_KEYS) ??
        (isShell && typeof callViewRec?.rawInput === 'string' && callViewRec.rawInput.trim().length > 0
          ? callViewRec.rawInput.trim()
          : undefined) ??
        extractCommandFromPartialJson(matchedCard.rawArguments)
    }

    if (!rawPath) {
      rawPath =
        pickNonEmptyString(cardArgs, PATH_FIELD_KEYS) ??
        pickNonEmptyString(callRawInput, PATH_FIELD_KEYS)
      if (!rawPath && Array.isArray(callViewRec?.locations) && isRecord(callViewRec.locations[0])) {
        const locPath = callViewRec.locations[0].path
        if (typeof locPath === 'string' && locPath.trim().length > 0) rawPath = locPath.trim()
      }
      if (!rawPath && Array.isArray(callViewRec?.diffs) && isRecord(callViewRec.diffs[0])) {
        const diffPath = callViewRec.diffs[0].path
        if (typeof diffPath === 'string' && diffPath.trim().length > 0) rawPath = diffPath.trim()
      }
    }
  }

  const rawReason = typeof item.reason === 'string' ? item.reason.trim() : ''
  if (!command && rawReason.length > 0) {
    const reasonArgs = extractArgsRecord(rawReason)
    command = pickNonEmptyString(reasonArgs, COMMAND_FIELD_KEYS)
    if (!command && isShell) {
      const backtickMatch = /`([^`\r\n]+)`/.exec(rawReason)
      if (backtickMatch?.[1]?.trim()) {
        command = backtickMatch[1].trim()
      } else if (rawReason.startsWith('$ ')) {
        command = rawReason.slice(2).trim()
      }
    }
  }

  const targetPath = rawPath ? formatWorkspaceRelativePath(rawPath, workspaceCwd) : undefined
  return {
    ...(command ? { command } : {}),
    ...(targetPath ? { targetPath } : {}),
    ...(rawReason.length > 0 ? { reason: rawReason } : {}),
  }
}

/**
 * Compute height-conserving `L1` inline drawer budget enforcing:
 * `maxDrawerRows = terminalRows < 24 ? 8 : Math.min(14, Math.floor(0.45 * terminalRows))`
 * capped by `Math.max(5, terminalRows - outerRows - effectivePadRows - effectiveComposerRows - 6)`
 * so `H_transcript >= 6` holds for all `terminalRows >= 20`.
 */
export function computeL1DrawerBudget(
  terminalRows: number,
  outerRows = 2,
  padRows = 1,
  composerRows = 4,
): L1DrawerBudget {
  const safeTerminal = Math.max(1, Math.floor(Number.isFinite(terminalRows) ? terminalRows : 24))
  const safeOuter = Math.max(0, Math.floor(Number.isFinite(outerRows) ? outerRows : 0))
  const rawPad = Math.max(0, Math.floor(Number.isFinite(padRows) ? padRows : 0))
  const rawComposer = Math.max(1, Math.floor(Number.isFinite(composerRows) ? composerRows : 4))

  let effectivePadRows = rawPad
  let effectiveComposerRows = rawComposer

  const minInnerForConservation = 11 // 6 min transcript rows + 5 min drawer rows
  let innerAvailable = safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows
  if (safeTerminal >= 20 && innerAvailable < minInnerForConservation) {
    const shedPad = Math.min(effectivePadRows, minInnerForConservation - innerAvailable)
    effectivePadRows -= shedPad
    innerAvailable += shedPad
  }
  if (safeTerminal >= 20 && innerAvailable < minInnerForConservation) {
    const minComposer = Math.min(
      effectiveComposerRows,
      Math.max(1, safeTerminal - safeOuter - minInnerForConservation),
    )
    effectiveComposerRows = Math.max(
      minComposer,
      effectiveComposerRows - (minInnerForConservation - innerAvailable),
    )
    innerAvailable = safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows
  }

  const targetDrawerRows = safeTerminal < 24 ? 8 : Math.min(14, Math.floor(0.45 * safeTerminal))
  const budgetCap = Math.max(5, safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows - 6)
  let maxDrawerRows = Math.min(targetDrawerRows, budgetCap)

  if (safeTerminal >= 20 && safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows - maxDrawerRows < 6) {
    maxDrawerRows = Math.max(1, safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows - 6)
  }

  const transcriptRows = Math.max(
    0,
    safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows - maxDrawerRows,
  )

  return {
    maxDrawerRows,
    transcriptRows,
    effectivePadRows,
    effectiveComposerRows,
  }
}

function isPlainEnter(evt: KeyEvent): boolean {
  return (
    (evt.name === 'return' || evt.name === 'enter' || evt.name === 'kpenter' || evt.name === 'linefeed') &&
    !evt.ctrl && !evt.meta && !evt.option
  )
}

function isCtrlKey(evt: KeyEvent, letter: 'd' | 'u'): boolean {
  const ctrlByte = letter === 'd' ? '\x04' : '\x15'
  if (evt.sequence === ctrlByte) return true
  return Boolean(evt.ctrl && !evt.meta && !evt.option && evt.name?.toLowerCase() === letter)
}

function stopKey(evt: KeyEvent): void {
  evt.preventDefault()
  evt.stopPropagation()
}

function formatPlanPreviewLines(markdown: string): readonly FormattedPlanLine[] {
  const rawLines = markdown.replace(/\r\n/g, '\n').split('\n')
  const result: FormattedPlanLine[] = []
  let inFence = false
  for (const raw of rawLines) {
    const trimmed = raw.trim()
    if (trimmed.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      result.push({ kind: 'code', text: `  ${raw}` })
      continue
    }
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      result.push({ kind: 'heading', text: headingMatch[2]! })
      continue
    }
    result.push({ kind: 'body', text: raw })
  }
  return result.length > 0 ? result : [{ kind: 'body', text: '' }]
}

function keepRowVisibleInScrollBox(
  box: ScrollBoxRenderable | undefined,
  rowIndex: number,
  viewportHeight: number,
): void {
  if (!box || box.isDestroyed || viewportHeight <= 0) return
  const currentTop = Math.max(0, Math.round(box.scrollTop))
  if (rowIndex < currentTop) {
    box.scrollTo(rowIndex)
  } else if (rowIndex >= currentTop + viewportHeight) {
    box.scrollTo(Math.max(0, rowIndex - viewportHeight + 1))
  }
}

function DrawerActionFooter(props: {
  readonly palette: SemanticThemePalette
  readonly pairs: readonly ActionKeyPair[]
}): JSX.Element {
  return (
    <box height={1} width="100%" flexShrink={0}>
      <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
        <For each={props.pairs}>
          {(pair, index) => (
            <>
              <Show when={index() > 0}>
                <span>{'  '}</span>
              </Show>
              <span style={{ fg: props.palette.fgBase }}>{pair[0]}</span>
              <span style={{ fg: props.palette.fgMuted }}>{` ${pair[1]}`}</span>
            </>
          )}
        </For>
      </text>
    </box>
  )
}

function DrawerChoiceRow(props: {
  readonly active: boolean
  readonly accentColor: string
  readonly palette: SemanticThemePalette
  readonly restingBackground?: string
  readonly onHover?: () => void
  readonly onSelect?: () => void
  readonly children: JSX.Element
}): JSX.Element {
  return (
    <box
      height={1}
      width="100%"
      overflow="hidden"
      flexDirection="row"
      flexShrink={0}
      onMouseMove={() => props.onHover?.()}
      onMouseDown={() => props.onHover?.()}
      onMouseUp={() => props.onSelect?.()}
    >
      <text
        width={1}
        flexShrink={0}
        wrapMode="none"
        fg={props.active ? props.accentColor : props.palette.borderBase}
      >
        ┃
      </text>
      <box
        flexDirection="row"
        flexGrow={1}
        height={1}
        overflow="hidden"
        justifyContent="space-between"
        alignItems="center"
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={props.active ? props.palette.bgSelected : props.restingBackground}
      >
        {props.children}
      </box>
    </box>
  )
}

/**
 * Resolve the effective FIFO inline action queue from `state.l1Queue`,
 * falling back deterministically to `pendingApprovals` and `pendingQuestions`
 * when `l1Queue` is absent or empty.
 */
export function resolveEffectiveL1Queue(bridge: CordisTuiBridge): readonly L1InlineDrawerItem[] {
  const direct = bridge.state.l1Queue
  if (direct !== undefined && direct.length > 0) return direct
  const synthesized: L1InlineDrawerItem[] = []
  for (const approval of bridge.state.pendingApprovals) {
    synthesized.push({ kind: 'approval', id: approval.id, item: approval })
  }
  for (const question of bridge.state.pendingQuestions) {
    const first = question.items.length === 1 ? question.items[0] : undefined
    if (first !== undefined && (first.intent?.kind === 'plan-review' || first.id === 'plan-review')) {
      const approveLabel = first.intent?.kind === 'plan-review' ? first.intent.approve : 'Approve'
      const keepLabel = first.options?.find((opt) => opt.label !== approveLabel)?.label ?? 'Keep planning'
      const planItem: PendingPlanReviewItem = {
        id: question.id,
        planMarkdown: first.detail ?? first.question,
        title: first.header ?? first.question,
        approve: () => bridge.resolveUserQuestion(question.id, { answers: [{ id: first.id, selected: [approveLabel] }] }),
        keepPlanning: (feedback?: string) => {
          const clean = feedback?.trim() ?? ''
          bridge.resolveUserQuestion(question.id, {
            answers: [{ id: first.id, selected: [keepLabel], ...(clean.length > 0 ? { custom: clean } : {}) }],
          })
        },
        cancel: () => bridge.dismissUserQuestion(question.id),
      }
      synthesized.push({ kind: 'plan-review', id: question.id, item: planItem })
    } else {
      synthesized.push({ kind: 'question', id: question.id, item: question })
    }
  }
  return synthesized
}

export function L1InlineActionDrawer(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  terminalRows: number
  activeDialog: ActiveDialogKind
  locale?: UiLocale
  outerRows?: number
  padRows?: number
  composerRows?: number
}): JSX.Element {
  const renderer = useRenderer()
  const isEn = createMemo(() => (props.locale ?? props.bridge.state.locale ?? 'zh-CN') === 'en-US')
  const isModalLocked = createMemo(() => props.activeDialog !== 'none')
  const queue = createMemo(() => resolveEffectiveL1Queue(props.bridge))
  const head = createMemo<L1InlineDrawerItem | undefined>(() => queue()[0])

  const drawerBudget = createMemo(() =>
    computeL1DrawerBudget(
      props.terminalRows,
      props.outerRows ?? 2,
      props.padRows ?? 1,
      props.composerRows ?? 5,
    ),
  )
  const maxDrawerHeight = createMemo(() => drawerBudget().maxDrawerRows)
  const useCompactDrawerChrome = createMemo(() => maxDrawerHeight() <= 10)
  const innerDrawerRows = createMemo(() =>
    Math.max(3, maxDrawerHeight() - (useCompactDrawerChrome() ? 0 : 2)),
  )
  // Reserve 1 row for sticky header and 1 row for sticky DrawerActionFooter.
  const bodyMaxRows = createMemo(() => Math.max(1, innerDrawerRows() - 2))

  const [approvalCursor, setApprovalCursor] = createSignal(0)
  const [questionIdx, setQuestionIdx] = createSignal(0)
  const [questionRow, setQuestionRow] = createSignal(0)
  const [questionDrafts, setQuestionDrafts] = createSignal<Readonly<Record<string, QuestionDraftRecord>>>({})
  const [planCursor, setPlanCursor] = createSignal(0)
  const [planFeedback, setPlanFeedback] = createSignal('')
  const [planScrollOffset, setPlanScrollOffset] = createSignal(0)

  let approvalScrollRef: ScrollBoxRenderable | undefined
  let questionScrollRef: ScrollBoxRenderable | undefined
  let planScrollRef: ScrollBoxRenderable | undefined

  const settleApproval = (item: PendingApprovalItem, outcome: ApprovalOutcome): void => {
    props.bridge.resolveApproval(item.id, outcome)
    const stillQueued =
      (props.bridge.state.l1Queue?.some((entry) => entry.id === item.id) ?? false) ||
      props.bridge.state.pendingApprovals.some((entry) => entry.id === item.id)
    if (stillQueued) item.resolve(outcome)
  }

  const settleQuestion = (item: PendingUserQuestionItem, answer: AskUserQuestionAnswer): void => {
    props.bridge.resolveUserQuestion(item.id, answer)
    const stillQueued =
      (props.bridge.state.l1Queue?.some((entry) => entry.id === item.id) ?? false) ||
      props.bridge.state.pendingQuestions.some((entry) => entry.id === item.id)
    if (stillQueued) item.resolve(answer)
  }

  const cancelQuestion = (item: PendingUserQuestionItem): void => {
    props.bridge.dismissUserQuestion(item.id)
    const stillQueued =
      (props.bridge.state.l1Queue?.some((entry) => entry.id === item.id) ?? false) ||
      props.bridge.state.pendingQuestions.some((entry) => entry.id === item.id)
    if (stillQueued) item.rejectCancel()
  }

  createEffect(() => {
    const current = head()
    if (!current?.id) return
    setApprovalCursor(0)
    setQuestionIdx(0)
    setQuestionRow(0)
    setQuestionDrafts({})
    setPlanCursor(0)
    setPlanFeedback('')
    setPlanScrollOffset(0)
    approvalScrollRef?.scrollTo(0)
    questionScrollRef?.scrollTo(0)
    planScrollRef?.scrollTo(0)
  })

  const approvalChoices = createMemo(() =>
    isEn()
      ? [
          { label: 'Allow once', hint: '1 / y', action: 'once' as const },
          { label: 'Deny', hint: '2 / n / esc', action: 'reject' as const },
        ]
      : [
          { label: '允许本次', hint: '1 / y', action: 'once' as const },
          { label: '拒绝', hint: '2 / n / esc', action: 'reject' as const },
        ],
  )

  const approvalFooterPairs = createMemo<readonly ActionKeyPair[]>(() =>
    isEn()
      ? [
          ['Confirm', 'enter'],
          ['Allow', 'y'],
          ['Reject', 'esc'],
        ]
      : [
          ['确认', 'enter'],
          ['允许', 'y'],
          ['拒绝', 'esc'],
        ],
  )

  const questionFooterPairs = createMemo<readonly ActionKeyPair[]>(() =>
    isEn()
      ? [
          ['Select', '↑/↓'],
          ['Toggle', 'space'],
          ['Confirm', 'enter'],
          ['Cancel', 'esc'],
        ]
      : [
          ['选择', '↑/↓'],
          ['勾选', 'space'],
          ['确认', 'enter'],
          ['取消', 'esc'],
        ],
  )

  const planFooterPairs = createMemo<readonly ActionKeyPair[]>(() =>
    isEn()
      ? [
          ['Confirm', 'enter'],
          ['Approve', 'y'],
          ['Scroll', 'ctrl+d/u'],
          ['Cancel', 'esc'],
        ]
      : [
          ['确认', 'enter'],
          ['批准', 'y'],
          ['滚动', 'ctrl+d/u'],
          ['取消', 'esc'],
        ],
  )

  const decideApproval = (item: PendingApprovalItem, action: 'once' | 'reject'): void => {
    settleApproval(item, action === 'reject' ? 'rejected' : 'allowed-once')
  }

  const headApproval = createMemo<PendingApprovalItem | undefined>(() => {
    const cur = head()
    return cur?.kind === 'approval' ? cur.item : undefined
  })

  const approvalSubject = createMemo<ApprovalSubjectInfo>(() => {
    const item = headApproval()
    if (!item) return {}
    return resolveApprovalSubject(item, props.bridge.state.transcript, props.bridge.state.cwd)
  })

  const approvalHeaderLabel = createMemo(() => {
    const item = headApproval()
    if (!item) return ''
    const prefix = isEn() ? 'Permission Approval' : '工具权限审批'
    const subject = approvalSubject()
    if (subject.command) {
      return `${prefix} · ${item.toolName} · $ ${singleLineClean(subject.command)}`
    }
    if (subject.targetPath) {
      return `${prefix} · ${item.toolName} · ${subject.targetPath}`
    }
    return `${prefix} · ${item.toolName}`
  })

  const approvalDistinctReason = createMemo(() => {
    const subject = approvalSubject()
    const reason = subject.reason?.trim() ?? ''
    if (reason.length === 0) return ''
    if (subject.command && singleLineClean(reason) === singleLineClean(subject.command)) return ''
    if (subject.command && singleLineClean(reason) === `$ ${singleLineClean(subject.command)}`) return ''
    if (subject.targetPath && reason === subject.targetPath) return ''
    return reason
  })

  const approvalDetailLines = createMemo(() => {
    const lines: Array<{ readonly kind: 'command' | 'path' | 'reason'; readonly text: string }> = []
    const subject = approvalSubject()
    if (subject.command) {
      const splitCmd = subject.command.replace(/\r\n/g, '\n').split('\n')
      splitCmd.forEach((cmdLine, idx) => {
        lines.push({ kind: 'command', text: idx === 0 ? `$ ${cmdLine}` : `  ${cmdLine}` })
      })
    } else if (subject.targetPath) {
      lines.push({ kind: 'path', text: subject.targetPath })
    }
    const reason = approvalDistinctReason()
    if (reason.length > 0) {
      for (const rLine of reason.replace(/\r\n/g, '\n').split('\n')) {
        lines.push({ kind: 'reason', text: rLine })
      }
    }
    return lines
  })

  const approvalScrollHeight = createMemo(() => {
    const totalRows = approvalDetailLines().length + approvalChoices().length
    return Math.max(1, Math.min(totalRows, bodyMaxRows()))
  })

  createEffect(() => {
    const choiceRowIndex = approvalDetailLines().length + approvalCursor()
    keepRowVisibleInScrollBox(approvalScrollRef, choiceRowIndex, approvalScrollHeight())
  })

  const headQuestion = createMemo<PendingUserQuestionItem | undefined>(() => {
    const cur = head()
    return cur?.kind === 'question' ? cur.item : undefined
  })

  const headPlan = createMemo<PendingPlanReviewItem | undefined>(() => {
    const cur = head()
    return cur?.kind === 'plan-review' ? cur.item : undefined
  })

  const activeQuestionBatch = createMemo<readonly AskUserQuestionItem[]>(() => headQuestion()?.items ?? [])

  const currentQuestion = createMemo<AskUserQuestionItem | undefined>(() => {
    const list = activeQuestionBatch()
    return list.length === 0 ? undefined : list[Math.max(0, Math.min(questionIdx(), list.length - 1))]
  })

  const isApprovalIntentQuestion = createMemo(() => currentQuestion()?.intent?.kind === 'approval')
  const hasCustomQuestionInput = createMemo(() => !isApprovalIntentQuestion())

  const currentQuestionTitle = createMemo(() => {
    const q = currentQuestion()
    if (!q) return ''
    if (q.intent?.kind === 'approval' && q.intent.display?.question) {
      const disp = q.intent.display.question
      return isEn() ? disp.en : (disp['zh-CN'] ?? disp.zh ?? (q.question || disp.en))
    }
    return q.question
  })

  const currentOptions = createMemo<readonly RenderedQuestionOption[]>(() => {
    const q = currentQuestion()
    if (!q) return []
    if (q.intent?.kind === 'approval') {
      const intent = q.intent
      const en = isEn()
      const approveLabel = intent.display?.approve
        ? (en ? intent.display.approve.en : (intent.display.approve['zh-CN'] ?? intent.display.approve.zh ?? intent.display.approve.en))
        : intent.approve
      const rows: RenderedQuestionOption[] = [
        { label: approveLabel, value: intent.approve, description: '1 / y' },
      ]
      if (intent.remember !== undefined) {
        rows.push({
          label: en ? 'Remember' : '记住此选择',
          value: intent.remember.approve,
          description: '2 / a',
        })
      }
      rows.push({
        label: intent.reject,
        value: intent.reject,
        description: intent.remember !== undefined ? '3 / n / esc' : '2 / n / esc',
      })
      return rows
    }
    return (q.options ?? []).map((opt) => ({
      label: opt.label,
      value: opt.label,
      ...(opt.description !== undefined ? { description: opt.description } : {}),
    }))
  })

  const isCustomQuestionInputFocused = createMemo(
    () => hasCustomQuestionInput() && questionRow() === currentOptions().length,
  )

  const questionDetailLines = createMemo(() => {
    const q = currentQuestion()
    if (!q) return [] as readonly string[]
    let detail = q.detail?.trim() ?? ''
    if (q.intent?.kind === 'approval' && q.intent.display?.detail) {
      const disp = q.intent.display.detail
      detail = (isEn() ? disp.en : (disp['zh-CN'] ?? disp.zh ?? disp.en))?.trim() ?? detail
    }
    if (detail.length === 0) return [] as readonly string[]
    return detail.replace(/\r\n/g, '\n').split('\n')
  })

  const questionScrollHeight = createMemo(() => {
    const totalRows =
      questionDetailLines().length + currentOptions().length + (hasCustomQuestionInput() ? 1 : 0)
    return Math.max(1, Math.min(totalRows, bodyMaxRows()))
  })

  createEffect(() => {
    const targetIdx = questionDetailLines().length + questionRow()
    keepRowVisibleInScrollBox(questionScrollRef, targetIdx, questionScrollHeight())
  })

  const readQuestionDraft = (id: string): QuestionDraftRecord =>
    questionDrafts()[id] ?? { selected: [], custom: '' }

  const patchQuestionDraft = (id: string, patch: Partial<QuestionDraftRecord>): void => {
    const prev = readQuestionDraft(id)
    setQuestionDrafts((map) => ({
      ...map,
      [id]: { selected: patch.selected ?? prev.selected, custom: patch.custom ?? prev.custom },
    }))
  }

  const toggleQuestionOption = (q: AskUserQuestionItem, label: string): void => {
    const cur = readQuestionDraft(q.id)
    const next = q.multiSelect
      ? (cur.selected.includes(label) ? cur.selected.filter((item) => item !== label) : [...cur.selected, label])
      : [label]
    patchQuestionDraft(q.id, { selected: next })
  }

  const commitOrAdvanceQuestion = (qItem: PendingUserQuestionItem): void => {
    const batch = qItem.items
    if (batch.length === 0) {
      settleQuestion(qItem, { answers: [] })
      return
    }
    const q = currentQuestion()
    const opts = currentOptions()
    let updatedDrafts = questionDrafts()
    if (q) {
      const cur = updatedDrafts[q.id] ?? { selected: [], custom: '' }
      if (!q.multiSelect && cur.selected.length === 0 && !cur.custom.trim() && questionRow() < opts.length) {
        const picked = opts[questionRow()]?.value
        if (picked !== undefined) {
          updatedDrafts = { ...updatedDrafts, [q.id]: { selected: [picked], custom: cur.custom } }
          setQuestionDrafts(updatedDrafts)
        }
      }
    }
    const clampedIdx = Math.max(0, Math.min(questionIdx(), batch.length - 1))
    if (clampedIdx < batch.length - 1) {
      setQuestionIdx(clampedIdx + 1)
      setQuestionRow(0)
      questionScrollRef?.scrollTo(0)
      return
    }
    const answers = batch.map((entry) => {
      const rec = updatedDrafts[entry.id] ?? { selected: [], custom: '' }
      const trimmedCustom = rec.custom.trim()
      return {
        id: entry.id,
        selected: [...rec.selected],
        ...(trimmedCustom.length > 0 ? { custom: trimmedCustom } : {}),
      }
    })
    settleQuestion(qItem, { answers })
  }

  const formattedPlanLines = createMemo<readonly FormattedPlanLine[]>(() => {
    const plan = headPlan()
    return plan ? formatPlanPreviewLines(plan.planMarkdown) : []
  })

  // Keep 3 choice rows pinned below the plan scrollbox whenever bodyMaxRows >= 4.
  const planChoicesPinned = createMemo(() => bodyMaxRows() >= 4)
  const planVisibleRowsBudget = createMemo(() =>
    planChoicesPinned() ? Math.max(1, bodyMaxRows() - 3) : Math.max(1, bodyMaxRows()),
  )
  const planScrollBoxHeight = createMemo(() => {
    if (!planChoicesPinned()) {
      return Math.max(1, Math.min(formattedPlanLines().length + 3, bodyMaxRows()))
    }
    return Math.max(1, Math.min(formattedPlanLines().length, planVisibleRowsBudget()))
  })

  const applyPlanScroll = (nextOffset: number): void => {
    const maxScroll = Math.max(
      0,
      (planChoicesPinned() ? formattedPlanLines().length : formattedPlanLines().length + 3) -
        planScrollBoxHeight(),
    )
    const clamped = Math.max(0, Math.min(maxScroll, nextOffset))
    setPlanScrollOffset(clamped)
    planScrollRef?.scrollTo(clamped)
  }

  const handleDrawerKeyPress = (evt: KeyEvent): void => {
    if (isModalLocked()) return
    const current = head()
    if (!current) return

    if (current.kind === 'approval') {
      const choices = approvalChoices()
      const last = choices.length - 1
      if (isCtrlKey(evt, 'u') || evt.name === 'pageup') {
        const step = Math.max(1, Math.ceil(approvalScrollHeight() / 2))
        approvalScrollRef?.scrollBy(-step)
        stopKey(evt)
        return
      }
      if (isCtrlKey(evt, 'd') || evt.name === 'pagedown') {
        const step = Math.max(1, Math.ceil(approvalScrollHeight() / 2))
        approvalScrollRef?.scrollBy(step)
        stopKey(evt)
        return
      }
      if (evt.name === 'up' || (!evt.ctrl && !evt.meta && evt.name === 'k')) {
        setApprovalCursor((i) => Math.max(0, i - 1))
        stopKey(evt)
      } else if (evt.name === 'down' || (!evt.ctrl && !evt.meta && evt.name === 'j')) {
        setApprovalCursor((i) => Math.min(last, i + 1))
        stopKey(evt)
      } else if (evt.name === 'home') {
        setApprovalCursor(0)
        approvalScrollRef?.scrollTo(0)
        stopKey(evt)
      } else if (evt.name === 'end') {
        setApprovalCursor(last)
        stopKey(evt)
      } else if (isPlainEnter(evt)) {
        decideApproval(current.item, (choices[approvalCursor()] ?? choices[0]!).action)
        stopKey(evt)
      } else if (!evt.ctrl && !evt.meta && (evt.name === '1' || evt.name === 'y')) {
        decideApproval(current.item, 'once')
        stopKey(evt)
      } else if (evt.name === 'escape' || (!evt.ctrl && !evt.meta && (evt.name === '2' || evt.name === 'n'))) {
        decideApproval(current.item, 'reject')
        stopKey(evt)
      }
      return
    }

    if (current.kind === 'question') {
      const opts = currentOptions()
      const lastRow = hasCustomQuestionInput() ? opts.length : Math.max(0, opts.length - 1)
      const q = currentQuestion()
      if (evt.name === 'escape') { cancelQuestion(current.item); stopKey(evt); return }
      if (evt.name === 'up') { setQuestionRow((r) => Math.max(0, r - 1)); stopKey(evt); return }
      if (evt.name === 'down') { setQuestionRow((r) => Math.min(lastRow, r + 1)); stopKey(evt); return }
      if (evt.name === 'pageup' || isCtrlKey(evt, 'u')) {
        const step = Math.max(1, Math.ceil(questionScrollHeight() / 2))
        setQuestionRow((r) => Math.max(0, r - step))
        stopKey(evt)
        return
      }
      if (evt.name === 'pagedown' || isCtrlKey(evt, 'd')) {
        const step = Math.max(1, Math.ceil(questionScrollHeight() / 2))
        setQuestionRow((r) => Math.min(lastRow, r + step))
        stopKey(evt)
        return
      }
      if (!isCustomQuestionInputFocused() && evt.name === 'home') { setQuestionRow(0); stopKey(evt); return }
      if (!isCustomQuestionInputFocused() && evt.name === 'end') { setQuestionRow(lastRow); stopKey(evt); return }
      if (evt.name === 'tab' && current.item.items.length > 1) {
        const count = current.item.items.length
        setQuestionIdx((i) => (i + (evt.shift ? -1 : 1) + count) % count)
        setQuestionRow(0)
        questionScrollRef?.scrollTo(0)
        stopKey(evt)
        return
      }
      if (!isCustomQuestionInputFocused()) {
        if ((evt.name === 'space' || evt.sequence === ' ') && q && questionRow() < opts.length) {
          const targetOpt = opts[questionRow()]
          if (targetOpt) toggleQuestionOption(q, targetOpt.value)
          stopKey(evt)
          return
        }
        if (q?.intent?.kind === 'approval' && !evt.ctrl && !evt.meta) {
          const hasRemember = q.intent.remember !== undefined
          if (evt.name === '1' || evt.name === 'y') {
            patchQuestionDraft(q.id, { selected: [q.intent.approve] })
            commitOrAdvanceQuestion(current.item)
            stopKey(evt)
            return
          }
          if (hasRemember && (evt.name === '2' || evt.name === 'a')) {
            patchQuestionDraft(q.id, { selected: [q.intent.remember!.approve] })
            commitOrAdvanceQuestion(current.item)
            stopKey(evt)
            return
          }
          if (evt.name === (hasRemember ? '3' : '2') || evt.name === 'n') {
            patchQuestionDraft(q.id, { selected: [q.intent.reject] })
            commitOrAdvanceQuestion(current.item)
            stopKey(evt)
            return
          }
        }
        if (isPlainEnter(evt)) {
          commitOrAdvanceQuestion(current.item)
          stopKey(evt)
        }
      }
      return
    }

    if (current.kind === 'plan-review') {
      const halfPageStep = Math.max(1, Math.ceil(planScrollBoxHeight() / 2))
      const fullPageStep = Math.max(1, planScrollBoxHeight())
      const maxScroll = Math.max(
        0,
        (planChoicesPinned() ? formattedPlanLines().length : formattedPlanLines().length + 3) -
          planScrollBoxHeight(),
      )

      if (evt.name === 'escape') {
        if (current.item.cancel) current.item.cancel()
        else current.item.keepPlanning(planFeedback().trim() || undefined)
        stopKey(evt)
        return
      }
      if (isCtrlKey(evt, 'u')) {
        applyPlanScroll(planScrollOffset() - halfPageStep)
        stopKey(evt)
        return
      }
      if (isCtrlKey(evt, 'd')) {
        applyPlanScroll(planScrollOffset() + halfPageStep)
        stopKey(evt)
        return
      }
      if (evt.name === 'pageup') {
        applyPlanScroll(planScrollOffset() - fullPageStep)
        stopKey(evt)
        return
      }
      if (evt.name === 'pagedown') {
        applyPlanScroll(planScrollOffset() + fullPageStep)
        stopKey(evt)
        return
      }
      if (planCursor() !== 2 && evt.name === 'home') {
        applyPlanScroll(0)
        stopKey(evt)
        return
      }
      if (planCursor() !== 2 && evt.name === 'end') {
        applyPlanScroll(maxScroll)
        stopKey(evt)
        return
      }
      if (evt.name === 'up') {
        setPlanCursor((r) => Math.max(0, r - 1))
        if (!planChoicesPinned()) {
          keepRowVisibleInScrollBox(planScrollRef, formattedPlanLines().length + Math.max(0, planCursor() - 1), planScrollBoxHeight())
        }
        stopKey(evt)
        return
      }
      if (evt.name === 'down') {
        setPlanCursor((r) => Math.min(2, r + 1))
        if (!planChoicesPinned()) {
          keepRowVisibleInScrollBox(planScrollRef, formattedPlanLines().length + Math.min(2, planCursor() + 1), planScrollBoxHeight())
        }
        stopKey(evt)
        return
      }
      if (evt.name === 'tab') {
        setPlanCursor((r) => (r + (evt.shift ? -1 : 1) + 3) % 3)
        stopKey(evt)
        return
      }
      if (planCursor() !== 2) {
        if (!evt.ctrl && !evt.meta && (evt.name === '1' || evt.name === 'y')) {
          current.item.approve()
          stopKey(evt)
          return
        }
        if (!evt.ctrl && !evt.meta && evt.name === '2') {
          current.item.keepPlanning(planFeedback().trim() || undefined)
          stopKey(evt)
          return
        }
        if (isPlainEnter(evt)) {
          if (planCursor() === 0) current.item.approve()
          else current.item.keepPlanning(planFeedback().trim() || undefined)
          stopKey(evt)
        }
      }
    }
  }

  onMount(() => {
    renderer.keyInput.prependListener('keypress', handleDrawerKeyPress)
  })

  onCleanup(() => {
    renderer.keyInput.off('keypress', handleDrawerKeyPress)
  })

  const drawerAccentColor = createMemo(() => {
    const cur = head()
    if (!cur) return props.palette.fgAccent
    if (cur.kind === 'approval') return props.palette.fgWarning
    if (cur.kind === 'plan-review') return props.palette.fgSuccess
    return props.palette.fgAccent
  })

  const queueBadge = createMemo(() => (queue().length > 1 ? `1 / ${queue().length}` : ''))
  const drawerSplitBorder = { ...PROMPT_SPLIT_BORDER_CHARS, bottomLeft: '╹' }

  const renderPlanChoices = (): JSX.Element => (
    <box flexDirection="column" width="100%" flexShrink={0}>
      <DrawerChoiceRow
        active={planCursor() === 0}
        accentColor={props.palette.fgSuccess}
        palette={props.palette}
        onHover={() => {
          if (!isModalLocked()) setPlanCursor(0)
        }}
        onSelect={() => {
          if (!isModalLocked()) headPlan()?.approve()
        }}
      >
        <text
          fg={planCursor() === 0 ? props.palette.fgSuccess : props.palette.fgBase}
          attributes={planCursor() === 0 ? TextAttributes.BOLD : undefined}
          wrapMode="none"
          truncate={true}
        >
          {isEn() ? 'Approve execution plan' : '批准执行计划'}
        </text>
        <text fg={props.palette.fgSubtle} wrapMode="none" flexShrink={0}>1 / y</text>
      </DrawerChoiceRow>

      <DrawerChoiceRow
        active={planCursor() === 1}
        accentColor={props.palette.fgWarning}
        palette={props.palette}
        onHover={() => {
          if (!isModalLocked()) setPlanCursor(1)
        }}
        onSelect={() => {
          if (!isModalLocked()) headPlan()?.keepPlanning(planFeedback().trim() || undefined)
        }}
      >
        <text
          fg={planCursor() === 1 ? props.palette.fgWarning : props.palette.fgBase}
          attributes={planCursor() === 1 ? TextAttributes.BOLD : undefined}
          wrapMode="none"
          truncate={true}
        >
          {isEn() ? 'Keep planning and revise' : '继续修改计划'}
        </text>
        <text fg={props.palette.fgSubtle} wrapMode="none" flexShrink={0}>2</text>
      </DrawerChoiceRow>

      <DrawerChoiceRow
        active={planCursor() === 2}
        accentColor={props.palette.fgAccent}
        palette={props.palette}
        restingBackground={props.palette.bgElevated}
        onHover={() => {
          if (!isModalLocked()) setPlanCursor(2)
        }}
      >
        <box flexDirection="row" alignItems="center" gap={1} width="100%">
          <text
            fg={planCursor() === 2 ? props.palette.fgAccent : props.palette.fgMuted}
            wrapMode="none"
            flexShrink={0}
          >
            {isEn() ? 'Feedback:' : '修改意见:'}
          </text>
          <input
            flexGrow={1}
            value={planFeedback()}
            focused={!isModalLocked() && planCursor() === 2}
            placeholder={isEn() ? 'Optional revision notes (Enter to keep planning)' : '输入修订意见后按 Enter 继续修改计划（可选）'}
            placeholderColor={props.palette.fgSubtle}
            textColor={props.palette.fgBase}
            focusedTextColor={props.palette.fgBase}
            backgroundColor={planCursor() === 2 ? props.palette.bgSelected : props.palette.bgElevated}
            focusedBackgroundColor={props.palette.bgSelected}
            onInput={(val: string) => setPlanFeedback(val)}
            onSubmit={(val: string) => headPlan()?.keepPlanning(val.trim() || undefined)}
          />
        </box>
      </DrawerChoiceRow>
    </box>
  )

  return (
    <Show when={head() !== undefined}>
      <box
        flexDirection="column"
        width="100%"
        maxHeight={maxDrawerHeight()}
        overflow="hidden"
        backgroundColor={props.palette.bgPanel}
        border={['left']}
        borderColor={drawerAccentColor()}
        customBorderChars={drawerSplitBorder}
        paddingLeft={2}
        paddingRight={2}
        paddingTop={useCompactDrawerChrome() ? 0 : 1}
        paddingBottom={useCompactDrawerChrome() ? 0 : 1}
        gap={0}
        flexShrink={0}
      >
        <Switch>
          <Match when={headApproval() !== undefined}>
            <box flexDirection="column" width="100%" gap={0}>
              <box flexDirection="row" justifyContent="space-between" width="100%" height={1} flexShrink={0}>
                <text fg={drawerAccentColor()} attributes={TextAttributes.BOLD} wrapMode="none" truncate={true}>
                  {approvalHeaderLabel()}
                </text>
                <Show when={queueBadge().length > 0}>
                  <text fg={props.palette.fgMuted} wrapMode="none" flexShrink={0}>{queueBadge()}</text>
                </Show>
              </box>

              <scrollbox
                ref={(el: ScrollBoxRenderable) => {
                  approvalScrollRef = el
                }}
                width="100%"
                height={approvalScrollHeight()}
                maxHeight={bodyMaxRows()}
                scrollY={true}
                scrollX={false}
                verticalScrollbarOptions={{ visible: false }}
                backgroundColor={props.palette.bgPanel}
                flexShrink={1}
              >
                <box flexDirection="column" width="100%">
                  <For each={approvalDetailLines()}>
                    {(detail) => (
                      <text
                        fg={detail.kind === 'reason' ? props.palette.fgMuted : props.palette.fgBase}
                        attributes={detail.kind === 'command' ? TextAttributes.BOLD : undefined}
                        wrapMode="word"
                      >
                        {detail.text.length > 0 ? detail.text : ' '}
                      </text>
                    )}
                  </For>

                  <For each={approvalChoices()}>
                    {(choice, idx) => {
                      const activeRow = () => idx() === approvalCursor()
                      return (
                        <DrawerChoiceRow
                          active={activeRow()}
                          accentColor={props.palette.fgAccent}
                          palette={props.palette}
                          onHover={() => {
                            if (!isModalLocked()) setApprovalCursor(idx())
                          }}
                          onSelect={() => {
                            const item = headApproval()
                            if (!isModalLocked() && item) decideApproval(item, choice.action)
                          }}
                        >
                          <text
                            fg={activeRow() ? props.palette.fgAccent : props.palette.fgBase}
                            attributes={activeRow() ? TextAttributes.BOLD : undefined}
                            wrapMode="none"
                            truncate={true}
                          >
                            {choice.label}
                          </text>
                          <text fg={props.palette.fgSubtle} wrapMode="none" flexShrink={0}>
                            {choice.hint}
                          </text>
                        </DrawerChoiceRow>
                      )
                    }}
                  </For>
                </box>
              </scrollbox>

              <DrawerActionFooter palette={props.palette} pairs={approvalFooterPairs()} />
            </box>
          </Match>

          <Match when={headQuestion() !== undefined}>
            <box flexDirection="column" width="100%" gap={0}>
              <box flexDirection="row" justifyContent="space-between" width="100%" height={1} flexShrink={0}>
                <text fg={drawerAccentColor()} attributes={TextAttributes.BOLD} wrapMode="none" truncate={true}>
                  {`${isEn() ? 'Question' : '补充提问'} (${Math.min(activeQuestionBatch().length, questionIdx() + 1)}/${Math.max(1, activeQuestionBatch().length)}) · ${currentQuestionTitle()}`}
                </text>
                <Show when={queueBadge().length > 0}>
                  <text fg={props.palette.fgMuted} wrapMode="none" flexShrink={0}>{queueBadge()}</text>
                </Show>
              </box>

              <scrollbox
                ref={(el: ScrollBoxRenderable) => {
                  questionScrollRef = el
                }}
                width="100%"
                height={questionScrollHeight()}
                maxHeight={bodyMaxRows()}
                scrollY={true}
                scrollX={false}
                verticalScrollbarOptions={{ visible: false }}
                backgroundColor={props.palette.bgPanel}
                flexShrink={1}
              >
                <box flexDirection="column" width="100%">
                  <For each={questionDetailLines()}>
                    {(line) => (
                      <text fg={props.palette.fgMuted} wrapMode="word">
                        {line.length > 0 ? line : ' '}
                      </text>
                    )}
                  </For>

                  <For each={currentOptions()}>
                    {(opt, idx) => {
                      const rowFocused = () => idx() === questionRow()
                      const checked = () => {
                        const q = currentQuestion()
                        return q ? readQuestionDraft(q.id).selected.includes(opt.value) : false
                      }
                      const marker = () =>
                        currentQuestion()?.multiSelect ? (checked() ? '[✓] ' : '[ ] ') : (checked() ? '● ' : '○ ')
                      return (
                        <DrawerChoiceRow
                          active={rowFocused()}
                          accentColor={props.palette.fgAccent}
                          palette={props.palette}
                          onHover={() => {
                            if (!isModalLocked()) setQuestionRow(idx())
                          }}
                          onSelect={() => {
                            const q = currentQuestion()
                            const qItem = headQuestion()
                            if (isModalLocked() || !q || !qItem) return
                            toggleQuestionOption(q, opt.value)
                            if (!q.multiSelect) commitOrAdvanceQuestion(qItem)
                          }}
                        >
                          <text
                            fg={rowFocused() ? props.palette.fgAccent : props.palette.fgBase}
                            attributes={rowFocused() ? TextAttributes.BOLD : undefined}
                            wrapMode="none"
                            truncate={true}
                          >
                            {`${marker()}${opt.label}`}
                          </text>
                          <Show when={Boolean(opt.description)}>
                            <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
                              {opt.description}
                            </text>
                          </Show>
                        </DrawerChoiceRow>
                      )
                    }}
                  </For>

                  <Show when={hasCustomQuestionInput()}>
                    <DrawerChoiceRow
                      active={isCustomQuestionInputFocused()}
                      accentColor={props.palette.fgAccent}
                      palette={props.palette}
                      restingBackground={props.palette.bgElevated}
                      onHover={() => {
                        if (!isModalLocked()) setQuestionRow(currentOptions().length)
                      }}
                    >
                      <box flexDirection="row" alignItems="center" gap={1} width="100%">
                        <text
                          fg={isCustomQuestionInputFocused() ? props.palette.fgAccent : props.palette.fgMuted}
                          wrapMode="none"
                          flexShrink={0}
                        >
                          {isEn() ? 'Custom:' : '自定义:'}
                        </text>
                        <input
                          flexGrow={1}
                          value={currentQuestion() ? readQuestionDraft(currentQuestion()!.id).custom : ''}
                          focused={!isModalLocked() && isCustomQuestionInputFocused()}
                          placeholder={isEn() ? 'Type a custom answer' : '输入自定义回答（可选）'}
                          placeholderColor={props.palette.fgSubtle}
                          textColor={props.palette.fgBase}
                          focusedTextColor={props.palette.fgBase}
                          backgroundColor={isCustomQuestionInputFocused() ? props.palette.bgSelected : props.palette.bgElevated}
                          focusedBackgroundColor={props.palette.bgSelected}
                          onInput={(val: string) => {
                            const q = currentQuestion()
                            if (q) patchQuestionDraft(q.id, { custom: val })
                          }}
                          onSubmit={() => {
                            const qItem = headQuestion()
                            if (qItem) commitOrAdvanceQuestion(qItem)
                          }}
                        />
                      </box>
                    </DrawerChoiceRow>
                  </Show>
                </box>
              </scrollbox>

              <DrawerActionFooter palette={props.palette} pairs={questionFooterPairs()} />
            </box>
          </Match>

          <Match when={headPlan() !== undefined}>
            <box flexDirection="column" width="100%" gap={0}>
              <box flexDirection="row" justifyContent="space-between" width="100%" height={1} flexShrink={0}>
                <text fg={drawerAccentColor()} attributes={TextAttributes.BOLD} wrapMode="none" truncate={true}>
                  {`${isEn() ? 'Plan Review' : '计划审阅'} · ${headPlan()?.title ?? (isEn() ? 'Execution Plan' : '执行计划')}`}
                </text>
                <text fg={props.palette.fgMuted} wrapMode="none" flexShrink={0}>
                  {queueBadge().length > 0
                    ? queueBadge()
                    : formattedPlanLines().length > planScrollBoxHeight()
                      ? `${planScrollOffset() + 1}-${Math.min(formattedPlanLines().length, planScrollOffset() + planScrollBoxHeight())}/${formattedPlanLines().length}`
                      : ''}
                </text>
              </box>

              <scrollbox
                ref={(el: ScrollBoxRenderable) => {
                  planScrollRef = el
                }}
                width="100%"
                height={planScrollBoxHeight()}
                maxHeight={planVisibleRowsBudget()}
                scrollY={true}
                scrollX={false}
                verticalScrollbarOptions={{ visible: false }}
                backgroundColor={props.palette.bgElevated}
                paddingLeft={1}
                paddingRight={1}
                flexShrink={1}
                onMouseScroll={() => {
                  if (planScrollRef && !planScrollRef.isDestroyed) {
                    setPlanScrollOffset(Math.max(0, Math.round(planScrollRef.scrollTop)))
                  }
                }}
              >
                <box flexDirection="column" width="100%">
                  <For each={formattedPlanLines()}>
                    {(line) => (
                      <text
                        fg={line.kind === 'heading' ? props.palette.fgAccent : line.kind === 'code' ? props.palette.fgSuccess : props.palette.fgBase}
                        attributes={line.kind === 'heading' ? TextAttributes.BOLD : undefined}
                        wrapMode="none"
                        truncate={true}
                      >
                        {line.text.length > 0 ? line.text : ' '}
                      </text>
                    )}
                  </For>
                  <Show when={!planChoicesPinned()}>
                    {renderPlanChoices()}
                  </Show>
                </box>
              </scrollbox>

              <Show when={planChoicesPinned()}>
                {renderPlanChoices()}
              </Show>

              <DrawerActionFooter palette={props.palette} pairs={planFooterPairs()} />
            </box>
          </Match>
        </Switch>
      </box>
    </Show>
  )
}
