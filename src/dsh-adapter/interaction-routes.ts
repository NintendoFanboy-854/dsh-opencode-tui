/**
 * OpenCode v2 Interaction Routes:
 * - Tool approvals (`PermissionPrompt` <-> `dsh-user-approval`)
 * - Interactive questions & `exit_plan_mode` plan reviews (`FormPrompt` <-> `dsh-user-questions` & `dsh-plan-mode`)
 * - Autonomous goal monitor RPC & events (`opencode.goal` <-> `dsh-goal`)
 */
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type {
  AskUserQuestionAnswer,
  AskUserQuestionAnswerItem,
  AskUserQuestionItem,
} from '@deepseek-ai/dsh-user-questions'
import type {
  FormAnswer,
  FormField,
  FormInfo,
  FormValue,
  PermissionReply,
  PermissionRequest,
  PermissionSavedInfo,
} from '@opencode/client'
import { Event } from '@opencode/schema/event'
import type { Goal } from '@opencode/schema/goal'
import { Identifier } from '@opencode/schema/identifier'
import { createEffect, createRoot } from 'solid-js'
import { isPlainRecord, safeCtxGet, safeTry } from '../bridge/adaptive-schema.ts'
import type {
  GoalSummaryView,
  NormalizedToolCard,
  PendingApprovalItem,
  PendingPlanReviewItem,
  PendingUserQuestionItem,
  TranscriptItem,
} from '../types.ts'
import {
  empty204,
  jsonResponse,
  type DshAdapterSharedContext,
  type RouteHandler,
} from './shared-types.ts'

function resolveCtxService<T>(ctx: DshAdapterSharedContext['ctx'], key: string): T | undefined {
  const viaGet = safeCtxGet<T>(ctx, key)
  if (viaGet !== undefined) return viaGet
  return safeTry(() => {
    if (ctx === null || (typeof ctx !== 'object' && typeof ctx !== 'function')) return undefined
    return (ctx as unknown as Record<string, unknown>)[key] as T | undefined
  }, undefined)
}

const EDIT_TOOL_NAMES = new Set([
  'edit',
  'write',
  'multi_edit',
  'edit_file',
  'write_file',
  'create_file',
  'delete_file',
  'move_file',
  'apply_patch',
  'notebook_edit',
])

const SHELL_TOOL_NAMES = new Set([
  'bash',
  'shell',
  'sh',
  'zsh',
  'terminal',
  'exec_command',
  'run_command',
  'command',
])

const READ_TOOL_NAMES = new Set(['read', 'read_file', 'view_file'])
const LIST_TOOL_NAMES = new Set(['list', 'ls', 'list_dir', 'list_directory'])

const COMMAND_KEYS = ['command', 'cmd', 'script', 'shellCommand'] as const
const PATH_KEYS = ['file_path', 'filePath', 'filepath', 'path', 'target_file', 'notebook_path'] as const

function errorResponse(status: number, tag: string, message: string): Response {
  return jsonResponse(
    {
      _tag: tag,
      message,
      error: { type: tag, message },
    },
    { status },
  )
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text().catch(() => '')
  if (raw.trim().length === 0) return {}
  const parsed = safeTry(() => JSON.parse(raw) as unknown, undefined)
  return isPlainRecord(parsed) ? parsed : {}
}

function ensurePrefix(id: string, prefix: string): string {
  return id.startsWith(prefix) ? id : `${prefix}${id}`
}

function normalizePermissionAction(toolName: string): string {
  const lower = toolName.trim().toLowerCase()
  if (EDIT_TOOL_NAMES.has(lower)) return 'edit'
  if (SHELL_TOOL_NAMES.has(lower)) return 'shell'
  if (READ_TOOL_NAMES.has(lower)) return 'read'
  if (LIST_TOOL_NAMES.has(lower)) return 'list'
  if (lower === 'glob' || lower === 'grep' || lower === 'webfetch' || lower === 'websearch' || lower === 'lsp') {
    return lower
  }
  return toolName.trim() || 'tool'
}

function pickString(record: unknown, keys: readonly string[]): string | undefined {
  if (!isPlainRecord(record)) return undefined
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string' && val.trim().length > 0) return val.trim()
  }
  return undefined
}

function parseLooseArgs(value: unknown): Record<string, unknown> | undefined {
  if (isPlainRecord(value)) return value
  if (typeof value === 'string' && value.trim().startsWith('{')) {
    const parsed = safeTry(() => JSON.parse(value) as unknown, undefined)
    if (isPlainRecord(parsed)) return parsed
  }
  return undefined
}

function findMatchingToolCard(
  item: PendingApprovalItem,
  transcript: readonly TranscriptItem[],
): NormalizedToolCard | undefined {
  if (!Array.isArray(transcript)) return undefined
  if (item.callId !== undefined) {
    for (let i = transcript.length - 1; i >= 0; i -= 1) {
      const entry = transcript[i]
      if (entry?.kind === 'tool' && entry.callId === item.callId) return entry.card
    }
  }
  for (let i = transcript.length - 1; i >= 0; i -= 1) {
    const entry = transcript[i]
    if (
      entry?.kind === 'tool'
      && entry.card.toolName === item.toolName
      && (entry.card.status === 'running' || entry.card.status === 'streaming-args')
    ) {
      return entry.card
    }
  }
  return undefined
}

function buildUnifiedDiffFromEditArgs(
  filepath: string | undefined,
  args: Record<string, unknown> | undefined,
  callView: unknown,
): { readonly diff?: string; readonly patch?: string } {
  if (isPlainRecord(callView)) {
    if (typeof callView.diff === 'string' && callView.diff.trim().length > 0) {
      return { diff: callView.diff }
    }
    if (typeof callView.patch === 'string' && callView.patch.trim().length > 0) {
      return { diff: callView.patch }
    }
    if (Array.isArray(callView.diffs) && isPlainRecord(callView.diffs[0])) {
      const firstDiff = callView.diffs[0]
      if (typeof firstDiff.patch === 'string' && firstDiff.patch.trim().length > 0) {
        return { diff: firstDiff.patch }
      }
      if (typeof firstDiff.diff === 'string' && firstDiff.diff.trim().length > 0) {
        return { diff: firstDiff.diff }
      }
    }
  }
  if (args !== undefined) {
    if (typeof args.diff === 'string' && args.diff.trim().length > 0) return { diff: args.diff }
    if (typeof args.patch === 'string' && args.patch.trim().length > 0) return { patch: args.patch }
    if (typeof args.patchText === 'string' && args.patchText.trim().length > 0) return { patch: args.patchText }
    const oldStr = typeof args.old_string === 'string' ? args.old_string : (typeof args.oldText === 'string' ? args.oldText : undefined)
    const newStr = typeof args.new_string === 'string' ? args.new_string : (typeof args.newText === 'string' ? args.newText : undefined)
    if (oldStr !== undefined && newStr !== undefined) {
      const target = filepath || 'file'
      const removed = oldStr.split('\n').map(line => `-${line}`).join('\n')
      const added = newStr.split('\n').map(line => `+${line}`).join('\n')
      const oldCount = oldStr.split('\n').length
      const newCount = newStr.split('\n').length
      const diff = `--- a/${target}\n+++ b/${target}\n@@ -1,${String(oldCount)} +1,${String(newCount)} @@\n${removed}\n${added}`
      return { diff }
    }
  }
  return {}
}

function collectRawApprovals(shared: DshAdapterSharedContext): PendingApprovalItem[] {
  const state = shared.bridge.state
  const stateRec = state as unknown as Record<string, unknown>
  const out: PendingApprovalItem[] = []
  const seen = new Set<string>()
  const push = (candidate: unknown): void => {
    if (!isPlainRecord(candidate) || typeof candidate.id !== 'string' || typeof candidate.toolName !== 'string') return
    if (seen.has(candidate.id)) return
    seen.add(candidate.id)
    out.push(candidate as unknown as PendingApprovalItem)
  }

  for (const entry of state.l1Queue ?? []) {
    if (entry?.kind === 'approval') push(entry.item)
  }
  for (const item of state.pendingApprovals ?? []) {
    push(item)
  }
  if (isPlainRecord(stateRec.pendingApproval)) {
    push(stateRec.pendingApproval)
  }
  return out
}

type ProjectedFormSource =
  | { readonly kind: 'question'; readonly dshId: string; readonly item: PendingUserQuestionItem; readonly form: FormInfo }
  | { readonly kind: 'plan-review'; readonly dshId: string; readonly item: PendingPlanReviewItem; readonly form: FormInfo }

function buildPlanReviewForm(
  shared: DshAdapterSharedContext,
  planItem: PendingPlanReviewItem,
  sessionID: string,
): FormInfo {
  const normalizeLineEndings = (value: string): string => value.replace(/\r\n?/gu, '\n')
  const formId = ensurePrefix(shared.idCodec.toFormId(planItem.id), 'frm_')
  const rawPlan = planItem as unknown as {
    readonly options?: ReadonlyArray<{
      readonly id?: string
      readonly value?: string
      readonly label?: string
      readonly description?: string
    }>
    readonly approveValue?: string
  }
  const dynamicOptions = Array.isArray(rawPlan.options) && rawPlan.options.length > 0
    ? rawPlan.options
      .map((opt) => {
        const value = normalizeLineEndings(opt.value ?? opt.id ?? opt.label ?? '').trim()
        const label = normalizeLineEndings(opt.label ?? opt.value ?? opt.id ?? '').trim()
        if (!value || !label) return null
        return {
          value,
          label,
          ...(typeof opt.description === 'string' && opt.description.trim().length > 0
            ? { description: normalizeLineEndings(opt.description).trim() }
            : {}),
        }
      })
      .filter((o): o is { value: string; label: string; description?: string } => o !== null)
    : []

  const options = dynamicOptions.length > 0
    ? dynamicOptions
    : [
      {
        value: 'approve',
        label: '批准并执行',
        description: '退出计划模式并恢复原权限预设开始执行',
      },
      {
        value: 'revise',
        label: '退回修改',
        description: '保持计划模式并发送补充修改意见',
      },
    ]

  const approveValue = rawPlan.approveValue ?? options[0]?.value ?? 'approve'
  const cleanPlanTitle = planItem.title ? normalizeLineEndings(planItem.title).trim() : ''
  const fields: [FormField, ...FormField[]] = [
    {
      key: 'decision',
      type: 'string',
      title: cleanPlanTitle ? `是否批准计划方案：${cleanPlanTitle}？` : '是否批准当前计划方案？',
      required: true,
      options,
    },
    {
      key: 'feedback',
      type: 'string',
      title: '修改意见（可选）',
      placeholder: '请描述下一轮计划需要调整的内容或约束条件',
      when: [{ key: 'decision', op: 'neq', value: approveValue }],
    },
  ]
  return {
    id: formId,
    sessionID,
    title: cleanPlanTitle ? `计划审批：${cleanPlanTitle}` : '计划审批',
    metadata: {
      kind: 'plan-review',
      message: normalizeLineEndings(planItem.planMarkdown ?? ''),
      approveValue,
      ...(dynamicOptions.length > 0 ? { optionCount: dynamicOptions.length } : {}),
    },
    fields,
  }
}

function normalizeQuestionText(raw: string | undefined): string {
  return typeof raw === 'string' ? raw.replace(/\r\n?/gu, '\n') : ''
}

function mapQuestionItemToFormField(q: AskUserQuestionItem, locale: string, idx: number): FormField {
  const isEn = locale === 'en-US'
  const qRec = q as unknown as { readonly custom?: boolean }
  const cleanHeader = normalizeQuestionText(q.header).trim()
  const cleanQuestion = normalizeQuestionText(q.question).trim()
  const cleanDetail = normalizeQuestionText(q.detail).trim()
  const shortHeader = cleanHeader || (isEn ? `Q${idx + 1}` : `问题 ${idx + 1}`)
  const fullStem = [cleanQuestion, cleanDetail].filter(part => part.length > 0).join('\n\n')

  if (q.intent?.kind === 'approval') {
    const intent = q.intent
    const rawQuestionText = intent.display?.question
      ? (isEn ? intent.display.question.en : (intent.display.question['zh-CN'] ?? intent.display.question.zh ?? intent.display.question.en))
      : q.question
    const questionText = normalizeQuestionText(rawQuestionText).trim()
    const rawApproveLabel = intent.display?.approve
      ? (isEn ? intent.display.approve.en : (intent.display.approve['zh-CN'] ?? intent.display.approve.zh ?? intent.display.approve.en))
      : intent.approve
    const approveLabel = normalizeQuestionText(rawApproveLabel).trim()
    const options = [
      { value: intent.approve, label: approveLabel },
      ...(intent.remember?.approve !== undefined
        ? [{ value: intent.remember.approve, label: isEn ? 'Always allow' : '始终允许' }]
        : []),
      { value: intent.reject, label: normalizeQuestionText(intent.reject).trim() },
      ...(intent.remember?.reject !== undefined
        ? [{ value: intent.remember.reject, label: isEn ? 'Always deny' : '始终拒绝' }]
        : []),
    ]
    const approvalDesc = [questionText, cleanDetail].filter(part => part.length > 0).join('\n\n')
    return {
      key: q.id,
      type: 'string',
      title: cleanHeader || questionText || shortHeader,
      ...(approvalDesc.length > 0 ? { description: approvalDesc } : {}),
      required: true,
      options,
      custom: typeof qRec.custom === 'boolean' ? qRec.custom : false,
    }
  }

  const rawOptions = Array.isArray(q.options) ? q.options : []
  const mappedOptions = rawOptions.map((opt) => {
    const optRec = opt as unknown as { readonly id?: string; readonly value?: string; readonly label: string; readonly description?: string }
    const cleanLabel = normalizeQuestionText(optRec.label)
    const cleanOptDesc = optRec.description !== undefined ? normalizeQuestionText(optRec.description) : undefined
    const val = typeof optRec.value === 'string' && optRec.value.trim().length > 0
      ? normalizeQuestionText(optRec.value).trim()
      : (typeof optRec.id === 'string' && optRec.id.trim().length > 0 ? normalizeQuestionText(optRec.id).trim() : cleanLabel)
    return {
      value: val,
      label: cleanLabel,
      ...(cleanOptDesc !== undefined ? { description: cleanOptDesc } : {}),
    }
  })
  const allowCustom = typeof qRec.custom === 'boolean' ? qRec.custom : true

  if (q.multiSelect === true && mappedOptions.length > 0) {
    return {
      key: q.id,
      type: 'multiselect',
      title: shortHeader,
      ...(fullStem.length > 0 ? { description: fullStem } : {}),
      options: mappedOptions,
      custom: allowCustom,
    }
  }

  if (mappedOptions.length > 0) {
    return {
      key: q.id,
      type: 'string',
      title: shortHeader,
      ...(fullStem.length > 0 ? { description: fullStem } : {}),
      options: mappedOptions,
      custom: allowCustom,
    }
  }

  return {
    key: q.id,
    type: 'string',
    title: shortHeader,
    ...(fullStem.length > 0 ? { description: fullStem } : {}),
    ...(typeof qRec.custom === 'boolean' ? { custom: qRec.custom } : {}),
  }
}

function buildQuestionForm(
  shared: DshAdapterSharedContext,
  qItem: PendingUserQuestionItem,
  sessionID: string,
): FormInfo {
  const formId = ensurePrefix(shared.idCodec.toFormId(qItem.id), 'frm_')
  const locale = shared.bridge.state.locale ?? 'zh-CN'
  const mappedFields = qItem.items.map((q, idx) => mapQuestionItemToFormField(q, locale, idx))
  const nonEmptyFields: [FormField, ...FormField[]] = mappedFields.length > 0
    ? [mappedFields[0]!, ...mappedFields.slice(1)]
    : [{ key: 'answer', type: 'string', title: '您的回复' }]
  const singleHeader = qItem.items.length === 1
    ? normalizeQuestionText(qItem.items[0]?.header ?? qItem.items[0]?.question).trim()
    : ''
  const detailMessages = qItem.items
    .map(q => (typeof q.detail === 'string' && q.detail.trim().length > 0 ? normalizeQuestionText(q.detail).trim() : undefined))
    .filter((d): d is string => d !== undefined)

  return {
    id: formId,
    sessionID,
    title: singleHeader.length > 0 ? singleHeader : '需要确认的问题',
    metadata: {
      kind: 'question',
      ...(detailMessages.length > 0 ? { message: detailMessages.join('\n\n') } : {}),
    },
    fields: nonEmptyFields,
  }
}

function collectProjectedForms(shared: DshAdapterSharedContext): ProjectedFormSource[] {
  const state = shared.bridge.state
  const stateRec = state as unknown as Record<string, unknown>
  const sessionID = ensurePrefix(shared.idCodec.toSessionId(state.sessionId || 'default'), 'ses')
  const out: ProjectedFormSource[] = []
  const seenDshIds = new Set<string>()

  const pushPlan = (planCandidate: unknown): void => {
    if (!isPlainRecord(planCandidate) || typeof planCandidate.id !== 'string' || typeof planCandidate.planMarkdown !== 'string') {
      return
    }
    if (seenDshIds.has(planCandidate.id)) return
    seenDshIds.add(planCandidate.id)
    const planItem = planCandidate as unknown as PendingPlanReviewItem
    out.push({
      kind: 'plan-review',
      dshId: planItem.id,
      item: planItem,
      form: buildPlanReviewForm(shared, planItem, sessionID),
    })
  }

  const pushQuestion = (qCandidate: unknown): void => {
    if (!isPlainRecord(qCandidate) || typeof qCandidate.id !== 'string' || !Array.isArray(qCandidate.items)) {
      return
    }
    if (seenDshIds.has(qCandidate.id)) return
    const qItem = qCandidate as unknown as PendingUserQuestionItem
    const first = qItem.items.length === 1 ? qItem.items[0] : undefined
    if (first !== undefined && (first.id === 'plan-review' || first.intent?.kind === 'plan-review')) {
      seenDshIds.add(qItem.id)
      const planMarkdown = typeof first.detail === 'string' && first.detail.trim().length > 0 ? first.detail : first.question
      const approveLabel = first.intent?.kind === 'plan-review' ? first.intent.approve : 'Approve'
      const syntheticPlan = {
        id: qItem.id,
        planMarkdown,
        ...(first.header !== undefined ? { title: first.header } : {}),
        ...(Array.isArray(first.options) && first.options.length > 0 ? { options: first.options } : {}),
        approveValue: approveLabel,
        approve() {
          shared.bridge.resolveUserQuestion(qItem.id, {
            answers: [{ id: first.id, selected: [approveLabel] }],
          })
        },
        keepPlanning(feedback?: string) {
          const clean = feedback?.trim()
          const declineOpt = (first.options ?? []).find(o => o.label !== approveLabel)
          shared.bridge.resolveUserQuestion(qItem.id, {
            answers: [
              {
                id: first.id,
                selected: [declineOpt?.label ?? 'Keep planning'],
                ...(clean ? { custom: clean } : {}),
              },
            ],
          })
        },
        cancel() {
          shared.bridge.dismissUserQuestion(qItem.id)
        },
      } as PendingPlanReviewItem
      out.push({
        kind: 'plan-review',
        dshId: qItem.id,
        item: syntheticPlan,
        form: buildPlanReviewForm(shared, syntheticPlan, sessionID),
      })
      return
    }

    seenDshIds.add(qItem.id)
    out.push({
      kind: 'question',
      dshId: qItem.id,
      item: qItem,
      form: buildQuestionForm(shared, qItem, sessionID),
    })
  }

  for (const entry of state.l1Queue ?? []) {
    if (entry?.kind === 'plan-review') pushPlan(entry.item)
    else if (entry?.kind === 'question') pushQuestion(entry.item)
  }
  if (isPlainRecord(stateRec.pendingPlanReview)) {
    pushPlan(stateRec.pendingPlanReview)
  }
  for (const q of state.pendingQuestions ?? []) {
    pushQuestion(q)
  }
  if (isPlainRecord(stateRec.pendingQuestion)) {
    pushQuestion(stateRec.pendingQuestion)
  }
  return out
}

function convertFormAnswerToDsh(
  qItem: PendingUserQuestionItem,
  formAnswer: FormAnswer,
): AskUserQuestionAnswer {
  const answers: AskUserQuestionAnswerItem[] = qItem.items.map((q) => {
    const rawVal: FormValue | undefined = formAnswer[q.id]
    const aliasToCanonical = new Map<string, string>()
    for (const opt of q.options ?? []) {
      const optRec = opt as unknown as { readonly id?: string; readonly value?: string; readonly label: string }
      const canonical = optRec.label
      aliasToCanonical.set(canonical, canonical)
      if (typeof optRec.value === 'string' && optRec.value.trim().length > 0) {
        aliasToCanonical.set(optRec.value.trim(), canonical)
      }
      if (typeof optRec.id === 'string' && optRec.id.trim().length > 0) {
        aliasToCanonical.set(optRec.id.trim(), canonical)
      }
    }
    if (q.intent?.kind === 'approval') {
      aliasToCanonical.set(q.intent.approve, q.intent.approve)
      aliasToCanonical.set(q.intent.reject, q.intent.reject)
      if (q.intent.remember !== undefined) {
        aliasToCanonical.set(q.intent.remember.approve, q.intent.remember.approve)
        aliasToCanonical.set(q.intent.remember.reject, q.intent.remember.reject)
      }
    }

    if (Array.isArray(rawVal)) {
      const selected: string[] = []
      const customParts: string[] = []
      for (const entry of rawVal) {
        const str = String(entry)
        const matchedCanonical = aliasToCanonical.get(str)
        if (aliasToCanonical.size === 0) selected.push(str)
        else if (matchedCanonical !== undefined) selected.push(matchedCanonical)
        else customParts.push(str)
      }
      const custom = customParts.join(', ').trim()
      return {
        id: q.id,
        selected,
        ...(custom.length > 0 ? { custom } : {}),
      }
    }

    if (rawVal === undefined || rawVal === null) {
      return { id: q.id, selected: [] }
    }

    const strVal = String(rawVal)
    if (aliasToCanonical.size > 0) {
      const matchedCanonical = aliasToCanonical.get(strVal)
      if (matchedCanonical !== undefined) {
        return { id: q.id, selected: [matchedCanonical] }
      }
      return { id: q.id, selected: [], ...(strVal.trim().length > 0 ? { custom: strVal.trim() } : {}) }
    }

    return {
      id: q.id,
      selected: [],
      ...(strVal.trim().length > 0 ? { custom: strVal.trim() } : {}),
    }
  })

  return { answers }
}


function matchesSavedPermissionPattern(rulePattern: string, candidate: string): boolean {
  if (rulePattern === '*' || rulePattern === candidate) return true
  if (!rulePattern.includes('*')) return false
  const escaped = rulePattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 's').test(candidate)
}

export function createInteractionRoutes(shared: DshAdapterSharedContext): {
  handler: RouteHandler
  attachInteractionSync(): () => void
} {
  const bootId = `boot_${Identifier.ascending()}`
  const savedRules = new Map<string, PermissionSavedInfo>()
  const knownApprovalIds = new Map<string, { readonly sessionID: string; readonly requestID: string }>()
  const repliedApprovalIds = new Set<string>()
  const autoResolvedApprovalIds = new Set<string>()
  const knownFormIds = new Map<string, { readonly sessionID: string; readonly formID: string }>()
  const settledFormIds = new Set<string>()

  let lastGoalSignature = ''
  let lastGoalUpdatedAt = Date.now()

  const emitSse = (type: string, data: Record<string, unknown>): void => {
    const loc = shared.location()
    shared.sse.emit({
      id: Event.ID.create(),
      type,
      created: Date.now(),
      location: {
        directory: loc.directory,
        ...(loc.workspaceID !== undefined ? { workspaceID: loc.workspaceID } : {}),
      },
      data,
    })
  }

  const projectApproval = (item: PendingApprovalItem): PermissionRequest => {
    const raw = item as unknown as Record<string, unknown>
    const sessionID = ensurePrefix(
      shared.idCodec.toSessionId(
        typeof raw.sessionId === 'string' && raw.sessionId.length > 0
          ? raw.sessionId
          : (shared.bridge.state.sessionId || 'default'),
      ),
      'ses',
    )
    const requestID = ensurePrefix(shared.idCodec.toPermissionId(item.id), 'per')
    const action = normalizePermissionAction(item.toolName)
    const card = findMatchingToolCard(item, shared.bridge.state.transcript)
    const args =
      parseLooseArgs(raw.parsedArguments)
      ?? parseLooseArgs(raw.input)
      ?? parseLooseArgs(raw.args)
      ?? parseLooseArgs(card?.parsedArguments)
      ?? parseLooseArgs(card?.rawArguments)
    const rawMeta = isPlainRecord(raw.metadata) ? raw.metadata : {}

    const filepath =
      pickString(raw, PATH_KEYS)
      ?? pickString(rawMeta, PATH_KEYS)
      ?? pickString(args, PATH_KEYS)
    const command =
      pickString(raw, COMMAND_KEYS)
      ?? pickString(rawMeta, COMMAND_KEYS)
      ?? pickString(args, COMMAND_KEYS)
    const { diff, patch } = buildUnifiedDiffFromEditArgs(filepath, args, card?.callView)

    const explicitResources = Array.isArray(raw.resources)
      ? raw.resources.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
      : []
    const resources = explicitResources.length > 0
      ? explicitResources
      : filepath !== undefined
        ? [filepath]
        : command !== undefined
          ? [command]
          : [item.reason?.trim() || item.toolName]
    const save = Array.isArray(raw.save)
      ? raw.save.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : resources

    const metadata: Record<string, unknown> = {
      ...rawMeta,
      toolName: item.toolName,
      ...(filepath !== undefined ? { filepath } : {}),
      ...(command !== undefined ? { command } : {}),
      ...(diff !== undefined ? { diff } : {}),
      ...(patch !== undefined ? { patch } : {}),
      ...(item.reason !== undefined ? { description: item.reason } : {}),
    }

    const rawDshSessionId =
      typeof raw.sessionId === 'string' && raw.sessionId.length > 0
        ? raw.sessionId
        : (shared.bridge.state.sessionId || 'default')
    const callId = item.callId ?? card?.callId
    const sourceMessageID = callId !== undefined && typeof shared.resolveToolStepMessageId === 'function'
      ? shared.resolveToolStepMessageId(rawDshSessionId, callId, card?.turn, card?.step)
      : undefined

    return {
      id: requestID,
      sessionID,
      action,
      resources,
      save,
      metadata: metadata as PermissionRequest['metadata'],
      ...(item.reason !== undefined ? { message: item.reason } : {}),
      ...(callId !== undefined && sourceMessageID !== undefined
        ? { source: { type: 'tool', messageID: sourceMessageID, id: callId } }
        : {}),
    }
  }

  const readActiveGoalRaw = (): GoalSummaryView | null => {
    const fleet = shared.bridge.state.fleet
    if (fleet?.activeGoal !== undefined && fleet.activeGoal !== null) return fleet.activeGoal
    const fleetRec = fleet as unknown as Record<string, unknown> | undefined
    if (isPlainRecord(fleetRec?.goal)) {
      const g = fleetRec.goal
      if (typeof g.id === 'string' && typeof g.objective === 'string') {
        return {
          id: g.id,
          revision: typeof g.revision === 'number' ? g.revision : 1,
          objective: g.objective,
          phase:
            g.phase === 'paused' || g.phase === 'blocked' || g.phase === 'complete' || g.phase === 'active'
              ? g.phase
              : (g.status === 'paused' || g.status === 'complete' ? g.status : 'active'),
          roundsStarted:
            typeof g.roundsStarted === 'number'
              ? g.roundsStarted
              : (typeof g.rounds === 'number' ? g.rounds : 0),
          maxGoalRounds:
            typeof g.maxGoalRounds === 'number'
              ? g.maxGoalRounds
              : (typeof g.maxRounds === 'number' ? g.maxRounds : 10),
          ...(g.activation === 'armed' || g.activation === 'disarmed' ? { activation: g.activation } : {}),
          ...(isPlainRecord(g.blockedReason) && typeof g.blockedReason.code === 'string' && typeof g.blockedReason.message === 'string'
            ? { blockedReason: { code: g.blockedReason.code, message: g.blockedReason.message } }
            : {}),
        }
      }
    }
    return null
  }

  const projectGoalState = (goal: GoalSummaryView | null): Goal.State | null => {
    if (goal === null) return null
    const rawRec = goal as unknown as Record<string, unknown>
    let status: Goal.State['status'] = 'active'
    if (goal.phase === 'complete') {
      status = 'complete'
    } else if (goal.phase === 'paused' || goal.phase === 'blocked' || goal.activation === 'disarmed') {
      status = 'paused'
    }

    const reason =
      goal.blockedReason !== undefined
        ? `${goal.blockedReason.code}: ${goal.blockedReason.message}`
        : typeof rawRec.reason === 'string' && rawRec.reason.trim().length > 0
          ? rawRec.reason.trim()
          : goal.activation === 'disarmed' && status === 'paused'
            ? '目标自动推进已暂停'
            : undefined
    const stalls = typeof rawRec.stalls === 'number' && Number.isFinite(rawRec.stalls) ? rawRec.stalls : undefined

    return {
      id: goal.id,
      objective: goal.objective,
      status,
      ...(reason !== undefined ? { reason } : {}),
      rounds: Math.max(0, Math.floor(goal.roundsStarted ?? 0)),
      maxRounds: Math.max(1, Math.floor(goal.maxGoalRounds ?? 10)),
      ...(stalls !== undefined ? { stalls } : {}),
      boot: bootId,
      updatedAt: lastGoalUpdatedAt,
    }
  }

  const isMatchedBySavedRules = (projected: PermissionRequest): boolean => {
    if (savedRules.size === 0) return false
    const projectID = shared.location().project.id
    const targets = projected.resources.length > 0 ? projected.resources : (projected.save ?? [])
    if (targets.length === 0) return false
    const rules = [...savedRules.values()].filter(
      r => r.projectID === projectID && (r.action === projected.action || r.action === '*'),
    )
    if (rules.length === 0) return false
    return targets.every(target =>
      rules.some(
        rule =>
          matchesSavedPermissionPattern(rule.resource, target)
          || (projected.save ?? []).some(s => matchesSavedPermissionPattern(rule.resource, s)),
      ),
    )
  }

  const autoApproveIfSaved = (rawItem: PendingApprovalItem, projected: PermissionRequest): boolean => {
    if (autoResolvedApprovalIds.has(rawItem.id)) return true
    if (!isMatchedBySavedRules(projected)) return false
    autoResolvedApprovalIds.add(rawItem.id)
    repliedApprovalIds.add(rawItem.id)
    knownApprovalIds.delete(rawItem.id)
    const bridgeAny = shared.bridge as unknown as {
      resolveApproval: (id: string, outcome: ApprovalOutcome, meta?: { decision?: string; message?: string }) => void
    }
    bridgeAny.resolveApproval(rawItem.id, 'allowed-once', { decision: 'always' })
    if (typeof rawItem.resolve === 'function') {
      const stillQueued = collectRawApprovals(shared).some(a => a.id === rawItem.id)
      if (stillQueued) rawItem.resolve('allowed-once')
    }
    return true
  }

  const collectPendingProjectedApprovals = (): PermissionRequest[] => {
    const out: PermissionRequest[] = []
    for (const rawItem of collectRawApprovals(shared)) {
      const projected = projectApproval(rawItem)
      if (autoApproveIfSaved(rawItem, projected)) continue
      out.push(projected)
    }
    return out
  }

  const reconcileInteractionState = (emitInitialSnapshot: boolean): void => {
    // 1. Approvals
    const activeApprovals = collectRawApprovals(shared)
    const activeRawIds = new Set(activeApprovals.map(a => a.id))
    for (const oldAutoId of [...autoResolvedApprovalIds]) {
      if (!activeRawIds.has(oldAutoId)) autoResolvedApprovalIds.delete(oldAutoId)
    }
    const seenApprovals = new Set<string>()
    for (const rawItem of activeApprovals) {
      const projected = projectApproval(rawItem)
      if (autoApproveIfSaved(rawItem, projected)) {
        continue
      }
      seenApprovals.add(rawItem.id)
      if (!knownApprovalIds.has(rawItem.id)) {
        knownApprovalIds.set(rawItem.id, { sessionID: projected.sessionID, requestID: projected.id })
        repliedApprovalIds.delete(rawItem.id)
        if (emitInitialSnapshot) {
          emitSse('permission.asked', projected as unknown as Record<string, unknown>)
        }
      }
    }
    for (const [dshId, meta] of [...knownApprovalIds.entries()]) {
      if (!seenApprovals.has(dshId)) {
        knownApprovalIds.delete(dshId)
        if (!repliedApprovalIds.delete(dshId)) {
          emitSse('permission.replied', {
            sessionID: meta.sessionID,
            requestID: meta.requestID,
            reply: 'reject',
          })
        }
      }
    }

    // 2. Forms (Questions + Plan Review)
    const activeForms = collectProjectedForms(shared)
    const seenForms = new Set<string>()
    for (const entry of activeForms) {
      seenForms.add(entry.dshId)
      if (!knownFormIds.has(entry.dshId)) {
        knownFormIds.set(entry.dshId, { sessionID: entry.form.sessionID, formID: entry.form.id })
        settledFormIds.delete(entry.dshId)
        if (emitInitialSnapshot) {
          emitSse('form.created', { form: entry.form })
        }
      }
    }
    for (const [dshId, meta] of [...knownFormIds.entries()]) {
      if (!seenForms.has(dshId)) {
        knownFormIds.delete(dshId)
        if (!settledFormIds.delete(dshId)) {
          emitSse('form.cancelled', {
            id: meta.formID,
            sessionID: meta.sessionID,
          })
        }
      }
    }

    // 3. Autonomous Goal
    const rawGoal = readActiveGoalRaw()
    const nextSig = rawGoal === null
      ? 'null'
      : JSON.stringify([
          rawGoal.id,
          rawGoal.revision,
          rawGoal.objective,
          rawGoal.phase,
          rawGoal.activation ?? '',
          rawGoal.roundsStarted,
          rawGoal.maxGoalRounds,
          rawGoal.blockedReason?.code ?? '',
          rawGoal.blockedReason?.message ?? '',
        ])
    if (nextSig !== lastGoalSignature) {
      const hadInitialized = lastGoalSignature !== ''
      lastGoalSignature = nextSig
      lastGoalUpdatedAt = Date.now()
      if (hadInitialized || (emitInitialSnapshot && rawGoal !== null)) {
        const activeSessionID = ensurePrefix(
          shared.idCodec.toSessionId(shared.bridge.state.sessionId || 'default'),
          'ses',
        )
        emitSse('rpc.opencode.goal.changed', {
          sessionID: activeSessionID,
          goal: projectGoalState(rawGoal),
        })
      }
    }
  }

  const handlePermissionReply = async (
    requestID: string,
    sessionIDHint: string | undefined,
    request: Request,
  ): Promise<Response> => {
    const body = await readJsonBody(request)
    const rawDecision = body.decision ?? body.reply
    if (rawDecision !== 'once' && rawDecision !== 'always' && rawDecision !== 'reject') {
      return errorResponse(400, 'BadRequest', 'Permission reply decision must be "once", "always", or "reject".')
    }
    const decision: PermissionReply = rawDecision
    const rejectMessage = typeof body.message === 'string' && body.message.trim().length > 0
      ? body.message.trim()
      : undefined

    const activeApprovals = collectRawApprovals(shared)
    const decodedDshId = safeTry(() => shared.idCodec.fromPermissionId(requestID), requestID)
    const matched = activeApprovals.find((item) => {
      const wireId = ensurePrefix(shared.idCodec.toPermissionId(item.id), 'per')
      return wireId === requestID || item.id === decodedDshId || item.id === requestID
    })

    const targetDshId = matched?.id ?? decodedDshId
    const projected = matched !== undefined ? projectApproval(matched) : undefined
    const effectiveSessionID = ensurePrefix(
      sessionIDHint ?? projected?.sessionID ?? shared.idCodec.toSessionId(shared.bridge.state.sessionId || 'default'),
      'ses',
    )
    const effectiveRequestID = projected?.id ?? ensurePrefix(requestID, 'per')

    if (decision === 'always' && projected !== undefined) {
      const loc = shared.location()
      const now = Date.now()
      for (const pattern of projected.save ?? projected.resources) {
        const existingRule = [...savedRules.values()].find(
          r => r.projectID === loc.project.id && r.action === projected.action && r.resource === pattern,
        )
        if (existingRule !== undefined) {
          savedRules.set(existingRule.id, {
            ...existingRule,
            time: { created: existingRule.time.created, updated: now },
          })
        } else {
          const savedId = `psv_${Identifier.ascending()}`
          const savedRule: PermissionSavedInfo = {
            id: savedId,
            projectID: loc.project.id,
            action: projected.action,
            resource: pattern,
            time: { created: now, updated: now },
          }
          savedRules.set(savedId, savedRule)
        }
      }
    }

    const dshOutcome: ApprovalOutcome = decision === 'reject' ? 'rejected' : 'allowed-once'
    repliedApprovalIds.add(targetDshId)
    knownApprovalIds.delete(targetDshId)

    const bridgeAny = shared.bridge as unknown as {
      resolveApproval: (
        id: string,
        outcome: ApprovalOutcome,
        meta?: { decision?: string; message?: string; persist?: boolean },
      ) => void
    }
    bridgeAny.resolveApproval(targetDshId, dshOutcome, {
      decision,
      ...(decision === 'always' ? { persist: true } : {}),
      ...(rejectMessage !== undefined ? { message: rejectMessage } : {}),
    })
    if (matched !== undefined && typeof matched.resolve === 'function') {
      const stillQueued = collectRawApprovals(shared).some(a => a.id === matched.id)
      if (stillQueued) matched.resolve(dshOutcome)
    }
    if (decision === 'reject' && rejectMessage !== undefined && shared.bridge.state.agentStatus === 'running') {
      void shared.bridge.submitInput(rejectMessage, 'steer').catch(() => {})
    }

    emitSse('permission.replied', {
      sessionID: effectiveSessionID,
      requestID: effectiveRequestID,
      reply: decision,
    })
    if (decision === 'always') {
      reconcileInteractionState(true)
    }
    return empty204()
  }

  const handleFormReply = async (
    formID: string,
    sessionIDHint: string | undefined,
    request: Request,
  ): Promise<Response> => {
    const body = await readJsonBody(request)
    const answerRaw = isPlainRecord(body.answer) ? (body.answer as FormAnswer) : (body as FormAnswer)
    const forms = collectProjectedForms(shared)
    const decodedDshId = safeTry(() => shared.idCodec.fromFormId(formID), formID)
    const matched = forms.find(
      entry => entry.form.id === formID || entry.dshId === decodedDshId || entry.dshId === formID,
    )
    if (matched === undefined) {
      return errorResponse(404, 'FormNotFoundError', `Form ${formID} is no longer active.`)
    }

    const effectiveSessionID = sessionIDHint ?? matched.form.sessionID
    settledFormIds.add(matched.dshId)
    knownFormIds.delete(matched.dshId)

    const bridgeExt = shared.bridge as unknown as {
      submitQuestionAnswers?: (id: string, answer: AskUserQuestionAnswer) => void
      resolvePlanReview?: (id: string, decision: { approved: boolean; feedback?: string }) => void
    }

    if (matched.kind === 'plan-review') {
      const formMeta = isPlainRecord(matched.form.metadata) ? matched.form.metadata : {}
      const expectedApprove = typeof formMeta.approveValue === 'string' && formMeta.approveValue.trim().length > 0
        ? formMeta.approveValue.trim().toLowerCase()
        : 'approve'
      const rawDecision = String(answerRaw.decision ?? expectedApprove).trim()
      const decisionVal = rawDecision.toLowerCase()
      const approved = decisionVal === expectedApprove || decisionVal === 'approve' || decisionVal === 'yes' || decisionVal === 'true'
      const feedback = typeof answerRaw.feedback === 'string' && answerRaw.feedback.trim().length > 0
        ? answerRaw.feedback.trim()
        : undefined
      const isSynthetic = Boolean((matched as unknown as { readonly isSynthetic?: boolean }).isSynthetic)
      let consumedByItem = false
      if (approved) {
        if (typeof matched.item.approve === 'function') {
          matched.item.approve()
          consumedByItem = true
        }
      } else {
        if (typeof matched.item.keepPlanning === 'function') {
          matched.item.keepPlanning(feedback)
          consumedByItem = true
        }
      }
      if (!isSynthetic && !consumedByItem) {
        bridgeExt.resolvePlanReview?.(matched.dshId, {
          approved,
          ...(feedback !== undefined ? { feedback } : {}),
        })
      }
      if (approved) {
        const rawPreset = (shared.bridge.state.permissionPreset ?? shared.bridge.state.activePreset ?? 'workspace-write').trim()
        const restoredPreset = rawPreset === 'default' || rawPreset === 'build' || !rawPreset ? 'workspace-write' : rawPreset
        emitSse('session.agent.selected', {
          sessionID: effectiveSessionID,
          agent: restoredPreset,
          previous: 'plan',
        })
        emitSse('session.updated', {
          sessionID: effectiveSessionID,
          agent: restoredPreset,
        })
      }
    } else {
      const dshAnswer = convertFormAnswerToDsh(matched.item, answerRaw)
      shared.bridge.resolveUserQuestion(matched.dshId, dshAnswer)
      bridgeExt.submitQuestionAnswers?.(matched.dshId, dshAnswer)
      const stillPresent = collectProjectedForms(shared).some(f => f.dshId === matched.dshId)
      if (stillPresent && typeof matched.item.resolve === 'function') {
        matched.item.resolve(dshAnswer)
      }
    }

    emitSse('form.replied', {
      id: matched.form.id,
      sessionID: effectiveSessionID,
      answer: answerRaw,
    })
    return empty204()
  }

  const handleFormDismiss = (formID: string, sessionIDHint?: string): Response => {
    const forms = collectProjectedForms(shared)
    const decodedDshId = safeTry(() => shared.idCodec.fromFormId(formID), formID)
    const matched = forms.find(
      entry => entry.form.id === formID || entry.dshId === decodedDshId || entry.dshId === formID,
    )
    const targetDshId = matched?.dshId ?? decodedDshId
    const effectiveSessionID = ensurePrefix(
      sessionIDHint ?? matched?.form.sessionID ?? shared.idCodec.toSessionId(shared.bridge.state.sessionId || 'default'),
      'ses',
    )
    const effectiveFormID = matched?.form.id ?? ensurePrefix(formID, 'frm_')

    settledFormIds.add(targetDshId)
    knownFormIds.delete(targetDshId)

    if (matched?.kind === 'plan-review') {
      if (typeof matched.item.cancel === 'function') matched.item.cancel()
      else shared.bridge.dismissUserQuestion(targetDshId)
    } else {
      shared.bridge.dismissUserQuestion(targetDshId)
      if (matched?.kind === 'question' && typeof matched.item.rejectCancel === 'function') {
        const stillPresent = collectProjectedForms(shared).some(f => f.dshId === matched.dshId)
        if (stillPresent) matched.item.rejectCancel()
      }
    }

    emitSse('form.cancelled', {
      id: effectiveFormID,
      sessionID: effectiveSessionID,
    })
    return empty204()
  }

  const handleGoalRpc = async (method: string, request: Request): Promise<Response> => {
    const body = await readJsonBody(request)
    const input = isPlainRecord(body.input) ? body.input : body
    const activeOpenCodeSessionId = ensurePrefix(
      shared.idCodec.toSessionId(shared.bridge.state.sessionId || 'default'),
      'ses',
    )
    const requestedSessionID = typeof input.sessionID === 'string' && input.sessionID.length > 0
      ? input.sessionID
      : activeOpenCodeSessionId

    if (method === 'get') {
      const requestedDshId = safeTry(() => shared.idCodec.fromSessionId(requestedSessionID), requestedSessionID)
      const currentDshId = shared.bridge.state.sessionId || 'default'
      if (requestedSessionID !== activeOpenCodeSessionId && requestedDshId !== currentDshId) {
        return jsonResponse({ output: null })
      }
      return jsonResponse({ output: projectGoalState(readActiveGoalRaw()) })
    }

    if (method === 'pause' || method === 'resume') {
      await shared.bridge.pauseResumeGoal?.(method)
      await shared.bridge.refreshFleet?.()
      lastGoalUpdatedAt = Date.now()
      const nextGoal = projectGoalState(readActiveGoalRaw())
      lastGoalSignature = ''
      reconcileInteractionState(false)
      emitSse('rpc.opencode.goal.changed', {
        sessionID: activeOpenCodeSessionId,
        goal: nextGoal,
      })
      return jsonResponse({ output: nextGoal })
    }

    if (method === 'clear' || method === 'cancel' || method === 'stop') {
      const goalsSvc = resolveCtxService<{
        clear?: (agent: unknown, ref: { id: string; revision: number }) => unknown
      }>(shared.ctx, 'goals')
      const currentGoal = readActiveGoalRaw()
      const liveAgent = safeTry(
        () => (shared.ctx as unknown as { agents?: { get?: (id: string) => unknown } }).agents?.get?.(shared.bridge.state.sessionId),
        undefined,
      )
      if (goalsSvc !== undefined && typeof goalsSvc.clear === 'function' && currentGoal !== null && liveAgent !== undefined) {
        safeTry(() => goalsSvc.clear!(liveAgent, { id: currentGoal.id, revision: currentGoal.revision }), undefined)
      } else {
        await shared.bridge.submitInput('/goal clear').catch(() => {})
      }
      await shared.bridge.refreshFleet?.()
      lastGoalUpdatedAt = Date.now()
      lastGoalSignature = 'null'
      emitSse('rpc.opencode.goal.changed', {
        sessionID: activeOpenCodeSessionId,
        goal: null,
      })
      return jsonResponse({ output: null })
    }

    if (method === 'set') {
      const objective = typeof input.objective === 'string' ? input.objective.trim() : ''
      if (objective.length === 0) {
        return errorResponse(400, 'BadRequest', 'Goal objective cannot be empty.')
      }
      await shared.bridge.submitInput(`/goal ${objective}`)
      await shared.bridge.refreshFleet?.()
      lastGoalUpdatedAt = Date.now()
      const nextGoal = projectGoalState(readActiveGoalRaw())
      lastGoalSignature = ''
      reconcileInteractionState(false)
      emitSse('rpc.opencode.goal.changed', {
        sessionID: activeOpenCodeSessionId,
        goal: nextGoal,
      })
      return jsonResponse({ output: nextGoal })
    }

    return errorResponse(404, 'RpcMethodNotFound', `Unsupported opencode.goal RPC method: ${method}`)
  }

  const handler: RouteHandler = async (url, request) => {
    const pathname = url.pathname
    const method = request.method.toUpperCase()

    // --- Approvals (`PermissionPrompt`) ---
    if (method === 'GET' && (pathname === '/api/permission' || pathname === '/api/permission/request')) {
      const list = collectPendingProjectedApprovals()
      return jsonResponse({ location: shared.location(), data: list })
    }

    if (method === 'GET' && pathname === '/api/permission/saved') {
      return jsonResponse({ data: [...savedRules.values()] })
    }

    const savedMatch = /^\/api\/permission\/saved\/([^/]+)$/.exec(pathname)
    if (savedMatch !== null) {
      const ruleId = decodeURIComponent(savedMatch[1]!)
      if (method === 'DELETE') {
        savedRules.delete(ruleId)
        return empty204()
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(request)
        const existing = savedRules.get(ruleId)
        if (existing === undefined) return errorResponse(404, 'NotFound', `Saved permission ${ruleId} not found`)
        const updated: PermissionSavedInfo = {
          ...existing,
          ...(typeof body.action === 'string' ? { action: body.action } : {}),
          ...(typeof body.resource === 'string' ? { resource: body.resource } : {}),
          time: {
            created: existing.time.created,
            updated: Date.now(),
          },
        }
        savedRules.set(ruleId, updated)
        return jsonResponse({ data: updated })
      }
    }

    const sessionPermListMatch = /^\/api\/session\/([^/]+)\/permission$/.exec(pathname)
    if (sessionPermListMatch !== null && method === 'GET') {
      const sessionID = decodeURIComponent(sessionPermListMatch[1]!)
      const list = collectPendingProjectedApprovals().filter(item => item.sessionID === sessionID)
      return jsonResponse({ data: list })
    }

    const sessionPermGetMatch = /^\/api\/session\/([^/]+)\/permission\/([^/]+)$/.exec(pathname)
    if (sessionPermGetMatch !== null && method === 'GET') {
      const sessionID = decodeURIComponent(sessionPermGetMatch[1]!)
      const requestID = decodeURIComponent(sessionPermGetMatch[2]!)
      const found = collectPendingProjectedApprovals().find(
        item => item.sessionID === sessionID && item.id === requestID,
      )
      if (found === undefined) {
        return errorResponse(404, 'NotFound', `Permission request ${requestID} not found`)
      }
      return jsonResponse({ data: found })
    }

    const sessionPermReplyMatch = /^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/.exec(pathname)
    if (sessionPermReplyMatch !== null && method === 'POST') {
      const sessionID = decodeURIComponent(sessionPermReplyMatch[1]!)
      const requestID = decodeURIComponent(sessionPermReplyMatch[2]!)
      return handlePermissionReply(requestID, sessionID, request)
    }

    const directPermReplyMatch = /^\/api\/permission\/([^/]+)\/reply$/.exec(pathname)
    if (directPermReplyMatch !== null && method === 'POST') {
      const requestID = decodeURIComponent(directPermReplyMatch[1]!)
      return handlePermissionReply(requestID, undefined, request)
    }

    // --- Interactive Questions & Plan Review (`FormPrompt`) ---
    if (method === 'GET' && pathname === '/api/form') {
      const forms = collectProjectedForms(shared).map(entry => entry.form)
      return jsonResponse({ location: shared.location(), data: forms })
    }

    const sessionFormListMatch = /^\/api\/session\/([^/]+)\/form$/.exec(pathname)
    if (sessionFormListMatch !== null && method === 'GET') {
      const sessionID = decodeURIComponent(sessionFormListMatch[1]!)
      const forms = collectProjectedForms(shared)
        .map(entry => entry.form)
        .filter(form => form.sessionID === sessionID)
      return jsonResponse({ data: forms })
    }

    const sessionFormItemMatch = /^\/api\/session\/([^/]+)\/form\/([^/]+)$/.exec(pathname)
    if (sessionFormItemMatch !== null) {
      const sessionID = decodeURIComponent(sessionFormItemMatch[1]!)
      const formID = decodeURIComponent(sessionFormItemMatch[2]!)
      if (method === 'GET') {
        const matched = collectProjectedForms(shared).find(
          entry => entry.form.sessionID === sessionID && entry.form.id === formID,
        )
        if (matched === undefined) return errorResponse(404, 'FormNotFoundError', `Form ${formID} not found`)
        return jsonResponse({ data: { ...matched.form, state: { status: 'pending' } } })
      }
      if (method === 'DELETE') {
        return handleFormDismiss(formID, sessionID)
      }
    }

    const sessionFormReplyMatch = /^\/api\/session\/([^/]+)\/form\/([^/]+)\/reply$/.exec(pathname)
    if (sessionFormReplyMatch !== null && method === 'POST') {
      const sessionID = decodeURIComponent(sessionFormReplyMatch[1]!)
      const formID = decodeURIComponent(sessionFormReplyMatch[2]!)
      return handleFormReply(formID, sessionID, request)
    }

    const directFormReplyMatch = /^\/api\/form\/([^/]+)\/reply$/.exec(pathname)
    if (directFormReplyMatch !== null && method === 'POST') {
      const formID = decodeURIComponent(directFormReplyMatch[1]!)
      return handleFormReply(formID, undefined, request)
    }

    const directFormDismissMatch = /^\/api\/form\/([^/]+)(?:\/dismiss)?$/.exec(pathname)
    if (directFormDismissMatch !== null && (method === 'DELETE' || (method === 'POST' && pathname.endsWith('/dismiss')))) {
      const formID = decodeURIComponent(directFormDismissMatch[1]!)
      return handleFormDismiss(formID, undefined)
    }

    // --- Autonomous Goal RPC (`POST /api/rpc/opencode.goal/:method`) ---
    const goalRpcMatch = /^\/api\/rpc\/opencode\.goal\/([^/]+)$/.exec(pathname)
    if (goalRpcMatch !== null && method === 'POST') {
      return handleGoalRpc(decodeURIComponent(goalRpcMatch[1]!), request)
    }

    return undefined
  }

  const attachInteractionSync = (): (() => void) => {
    const disposers: Array<() => void> = []
    let initialized = false

    const disposeRoot = createRoot((dispose) => {
      createEffect(() => {
        // Touch reactive store slices so Solid tracks mutations when backed by createStore
        const st = shared.bridge.state
        void st.sessionId
        void st.l1Queue?.length
        void st.pendingApprovals?.length
        void st.pendingQuestions?.length
        const g = st.fleet?.activeGoal
        void g?.id
        void g?.revision
        void g?.phase
        void g?.activation
        void g?.roundsStarted
        reconcileInteractionState(initialized)
        initialized = true
      })
      return dispose
    })
    disposers.push(disposeRoot)

    const pollTimer = setInterval(() => {
      reconcileInteractionState(true)
    }, 150)
    pollTimer.unref?.()
    disposers.push(() => clearInterval(pollTimer))

    if (typeof shared.ctx?.on === 'function') {
      const onDyn = shared.ctx.on.bind(shared.ctx) as unknown as (
        ev: string,
        fn: (...args: unknown[]) => void,
      ) => () => void
      disposers.push(
        onDyn('goal/activation-changed', () => {
          reconcileInteractionState(true)
        }),
      )
    }

    return () => {
      while (disposers.length > 0) {
        safeTry(() => disposers.pop()?.(), undefined)
      }
    }
  }

  return {
    handler,
    attachInteractionSync,
  }
}
