/**
 * DeepSeek Harness TUI 内置功能扩展插件 (`dsh.features`)：
 *   - 权限审批模式 (`dsh.permission`, `/permission`, `/权限`)
 *   - 切换代理角色预设 (`dsh.preset`, `/preset`, `/presets`, `/预设`)
 *   - 多代理协作看板 (`dsh.team`, `/team`, `/团队`)
 *   - 定时与延时任务 (`dsh.schedule`, `/schedule`, `/schedules`, `/定时`)
 *   - 插件与扩展市场 (`dsh.market`, `/market`, `/plugins`, `/市场`) — 含已加载 Cordis 扩展包查看标签页
 *   - 导入历史对话归档 (`dsh.import`, `/import`, `/导入`)
 *   - 回复质量评价 (`dsh.feedback`, `/rate`, `/feedback`, `/反馈`)
 *   - 图片与文档画廊 (`dsh.images`, `/images`, `/media`, `/gallery`, `/图片`)
 *   - 侧边栏状态概览 (`sidebar.content`, 250ms 防抖刷新)
 */
import type { ScrollBoxRenderable } from '@opentui/core'
import { useKeyboard } from '@opentui/solid'
import { Buffer } from 'node:buffer'
import { pathToFileURL } from 'node:url'
import { Plugin } from '@opencode/plugin/tui'
import { DialogImagePreview } from '@opencode/tui/component/dialog-image-preview'
import type { MediaItem } from '@opencode/tui/component/media/model'
import { useClipboard } from '@opencode/tui/context/clipboard'
import { Keymap } from '@opencode/tui/context/keymap'
import { useMedia } from '@opencode/tui/context/media'
import { useTheme } from '@opencode/tui/context/theme'
import { DialogHeader, DialogLayout, useDialog } from '@opencode/tui/ui/dialog'
import { DialogConfirm } from '@opencode/tui/ui/dialog-confirm'
import { DialogPrompt } from '@opencode/tui/ui/dialog-prompt'
import { DialogSelect, type DialogSelectOption } from '@opencode/tui/ui/dialog-select'
import { useToast } from '@opencode/tui/ui/toast'
import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from 'solid-js'

export const DSH_PLUGIN_ID = 'dsh.features'
export const DSH_STATE_URL = 'http://dsh.local/api/dsh/state'
export const DSH_ACTION_URL = 'http://dsh.local/api/dsh/action'
export const DSH_SETTINGS_URL = 'http://dsh.local/api/dsh/settings'
export const DSH_PLUGINS_URL = 'http://dsh.local/api/plugin'
export const DSH_UPDATE_STATUS_URL = 'http://dsh.local/api/dsh/update/status'
export const DSH_UPDATE_CHECK_URL = 'http://dsh.local/api/dsh/update/check'
export const DSH_UPDATE_APPLY_URL = 'http://dsh.local/api/dsh/update/apply'
export const DSH_UPDATE_CANCEL_URL = 'http://dsh.local/api/dsh/update/cancel'
export const DSH_DEEPSEEK_BALANCE_URL = 'http://dsh.local/api/dsh/deepseek/balance'
export const DSH_DEEPSEEK_MODELS_URL = 'http://dsh.local/api/dsh/deepseek/models'
export const DSH_DEEPSEEK_FILES_URL = 'http://dsh.local/api/dsh/deepseek/files'
export const DSH_DEEPSEEK_OCR_URL = 'http://dsh.local/api/dsh/deepseek/ocr'
export const DSH_DEEPSEEK_TTS_URL = 'http://dsh.local/api/dsh/deepseek/tts'
export const DSH_DEEPSEEK_ASR_URL = 'http://dsh.local/api/dsh/deepseek/asr'
export const DSH_DEEPSEEK_FIM_URL = 'http://dsh.local/api/dsh/deepseek/fim'
export const DSH_DEEPSEEK_PREFIX_URL = 'http://dsh.local/api/dsh/deepseek/prefix'
export const DSH_DEEPSEEK_JSON_URL = 'http://dsh.local/api/dsh/deepseek/json'
export const DSH_DEEPSEEK_RESPONSES_URL = 'http://dsh.local/api/dsh/deepseek/responses'
export const DSH_DEEPSEEK_MESSAGES_URL = 'http://dsh.local/api/dsh/deepseek/messages'
export const DSH_DEEPSEEK_SEARCH_URL = 'http://dsh.local/api/dsh/deepseek/search'
export const DSH_DEEPSEEK_FETCH_URL = 'http://dsh.local/api/dsh/deepseek/fetch'
export const MAX_FEEDBACK_NOTE_BYTES = 8192

export type DshDialogPushOptions = {
  key?: unknown
  size?: 'medium' | 'large' | 'xlarge'
  nodeId?: string
  title?: string
  transient?: boolean
  centered?: boolean
  fit?: boolean
  tight?: boolean
  onClose?: () => void
}

type SemanticDialogCompat = ReturnType<typeof useDialog> & {
  push?: (
    input: () => unknown,
    onCloseOrOpts?: (() => void) | DshDialogPushOptions,
    options?: DshDialogPushOptions,
  ) => void
  replaceTop?: (input: () => unknown, options?: DshDialogPushOptions) => void
  back?: () => void
  canGoBack?: () => boolean
  parentTitle?: () => string | undefined
  isTopFrame?: () => boolean
}

function dshDialogPush(
  dialog: ReturnType<typeof useDialog>,
  input: () => JSX.Element,
  opts?: DshDialogPushOptions,
): void {
  const d = dialog as SemanticDialogCompat
  if (typeof d.replaceTop === 'function' && typeof d.push === 'function') {
    d.push(input, opts)
    return
  }
  if (typeof d.push === 'function') {
    d.push(input, opts?.onClose, { key: opts?.key, size: opts?.size })
    return
  }
  dialog.replace(input, opts?.onClose, { key: opts?.key, size: opts?.size })
}

function dshDialogReplaceTop(
  dialog: ReturnType<typeof useDialog>,
  input: () => JSX.Element,
  opts?: DshDialogPushOptions,
): void {
  const d = dialog as SemanticDialogCompat
  if (typeof d.replaceTop === 'function') {
    d.replaceTop(input, opts)
    return
  }
  if (dialog.stack.length > 1 && typeof d.pop === 'function' && typeof d.push === 'function') {
    d.pop()
    d.push(input, opts?.onClose, { key: opts?.key, size: opts?.size })
    return
  }
  dialog.replace(input, opts?.onClose, { key: opts?.key, size: opts?.size })
}

function dshDialogBack(dialog: ReturnType<typeof useDialog>): void {
  const d = dialog as SemanticDialogCompat
  if (typeof d.back === 'function') {
    d.back()
    return
  }
  if (dialog.stack.length > 1) {
    dialog.pop()
    return
  }
  dialog.clear()
}

function dshDialogCanGoBack(dialog: ReturnType<typeof useDialog>): boolean {
  const d = dialog as SemanticDialogCompat
  if (typeof d.canGoBack === 'function') return d.canGoBack()
  return dialog.stack.length > 1
}

function dshDialogParentTitle(dialog: ReturnType<typeof useDialog>): string | undefined {
  const d = dialog as SemanticDialogCompat
  if (typeof d.parentTitle === 'function') return d.parentTitle()
  return undefined
}

function dshDialogIsTopFrame(dialog: ReturnType<typeof useDialog>): boolean {
  const d = dialog as SemanticDialogCompat
  if (typeof d.isTopFrame === 'function') return d.isTopFrame()
  return true
}

const FALLBACK_INSPECTION_RE = /^(?:read|fs_read|read_file|view|view_file|file_read)$/i

declare global {
  // Zero-TCP in-process fetch hook wired by `src/dsh-adapter/` before `Tui.run()` boots.
  // eslint-disable-next-line no-var
  var __dshInProcessFetch: typeof globalThis.fetch | undefined
}

export type DshActionName =
  | 'setPermissionMode'
  | 'selectPreset'
  | 'createSchedule'
  | 'toggleSchedule'
  | 'deleteSchedule'
  | 'searchPluginMarket'
  | 'installMarketPlugin'
  | 'setPluginMarketIndexes'
  | 'importChatArchive'
  | 'submitMessageFeedback'
  | 'setAgentTeamEnabled'
  | 'signOutAccount'

export interface DshPresetEntry {
  readonly name: string
  readonly title: string
  readonly description?: string
}

export interface DshTeamTaskEntry {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly status: 'pending' | 'in_progress' | 'completed' | 'deleted' | string
  readonly ready: boolean
  readonly ownerName?: string
  readonly writeScopes: readonly string[]
  readonly writeScopeWarnings: readonly string[]
}

export interface DshScheduleEntry {
  readonly id: string
  readonly title: string
  readonly schedule: string
  readonly cron?: string
  readonly delay?: string
  readonly prompt: string
  readonly enabled: boolean
  readonly status: string
  readonly lastFiredStatus?: string
}

export interface DshMarketPluginEntry {
  readonly name: string
  readonly title: string
  readonly version: string
  readonly description: string
  readonly registry?: string
  readonly indexUrl: string
  readonly installSpec: string
  readonly installed: boolean
  readonly compatible: boolean
}

export interface DshMarketIndexEntry {
  readonly url: string
  readonly status?: string
  readonly error?: string
}

export interface DshPluginBundleEntry {
  readonly name: string
  readonly version?: string
  readonly official: boolean
  readonly status: 'active' | 'failed' | 'inactive' | string
  readonly error?: string
}

export interface DshRenderedImageEntry {
  readonly id: string
  readonly label: string
  readonly uri: string
  readonly mime: string
  readonly category: string
  readonly description?: string
  readonly path?: string
  readonly width?: number
  readonly height?: number
  readonly bytes?: number
}

export interface DshGoalSummary {
  readonly id: string
  readonly objective: string
  readonly status: string
  readonly rounds?: number
  readonly maxRounds?: number
}

export interface DshSubagentSummary {
  readonly id: string
  readonly name: string
  readonly status: string
  readonly role?: string
}

export interface DshPermissionPresetOption {
  readonly name: string
  readonly title?: string
  readonly description?: string
}

export interface DshCapabilities {
  readonly subagents?: boolean
  readonly teams?: boolean
  readonly goals?: boolean
  readonly schedules?: boolean
  readonly workflows?: boolean
  readonly skills?: boolean
  readonly settings?: boolean
  readonly permissionPresets?: boolean
  readonly accountAuth?: boolean
  readonly persistentPty?: boolean
  readonly pluginManager?: boolean
}

export interface DshSettingsField {
  readonly key: string
  readonly path: readonly string[]
  readonly type: 'boolean' | 'string' | 'number' | 'integer' | 'enum' | 'json'
  readonly enum?: readonly unknown[]
  readonly description?: string
  readonly default?: unknown
  readonly current?: unknown
  readonly isSecret?: boolean
}

export interface DshSettingsDescriptor {
  readonly ns?: string
  readonly namespace?: string
  readonly title?: string
  readonly description?: string
  readonly revision?: number
  readonly fields?: readonly DshSettingsField[]
  readonly schema?: Record<string, unknown>
  readonly value?: Record<string, unknown>
  readonly secrets?: ReadonlyArray<{ readonly name?: string; readonly ref?: string; readonly path?: string | readonly string[]; readonly hasSecret?: boolean }>
}

export interface DshStateSnapshot {
  readonly permissionMode: string
  readonly permissionPresetOptions?: readonly DshPermissionPresetOption[]
  readonly capabilities?: DshCapabilities
  readonly registeredToolNames: readonly string[]
  readonly presets: readonly DshPresetEntry[]
  readonly activePreset?: string
  readonly presetLocked: boolean
  readonly team: readonly DshTeamTaskEntry[]
  readonly teamEnabled: boolean
  readonly writeScopeWarnings: readonly string[]
  readonly schedules: readonly DshScheduleEntry[]
  readonly marketPlugins: readonly DshMarketPluginEntry[]
  readonly marketIndexes: readonly DshMarketIndexEntry[]
  readonly marketError: string | null
  readonly pluginBundles: readonly DshPluginBundleEntry[]
  readonly renderedImages: readonly DshRenderedImageEntry[]
  readonly goal: DshGoalSummary | null
  readonly subagents: readonly DshSubagentSummary[]
}

export interface DshActionResult<T = unknown> {
  readonly ok: boolean
  readonly data?: T
  readonly state?: DshStateSnapshot
  readonly message?: string
  readonly error?: string
}

export interface FetchDshStateOptions {
  readonly includeImages?: boolean
}

let injectedFetch: typeof globalThis.fetch | undefined
const stateListeners = new Set<() => void>()

export function setDshInProcessFetch(fn: typeof globalThis.fetch | undefined): void {
  injectedFetch = fn
  globalThis.__dshInProcessFetch = fn
}

export function getDshInProcessFetch(): typeof globalThis.fetch {
  return injectedFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch
}

export function subscribeDshStateRefresh(listener: () => void): () => void {
  stateListeners.add(listener)
  return () => {
    stateListeners.delete(listener)
  }
}

export function notifyDshStateRefresh(): void {
  for (const listener of stateListeners) {
    try {
      listener()
    } catch {
      // Listeners manage their own UI error surfaces.
    }
  }
}

function resolveDshUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl
  const suffix = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`
  return `http://dsh.local${suffix}`
}

export async function dshFetch(
  pathOrUrl: string,
  init?: RequestInit,
  customFetch?: typeof globalThis.fetch,
): Promise<Response> {
  const fn = customFetch ?? getDshInProcessFetch()
  const headers = new Headers(init?.headers)
  if (init?.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json')
  }
  return fn(resolveDshUrl(pathOrUrl), {
    ...init,
    headers,
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function scopesOverlap(a: string, b: string): boolean {
  const norm = (value: string) => value.trim().replace(/\\/g, '/').replace(/\/+$/, '').replace(/\/?\*\*$/, '')
  const left = norm(a)
  const right = norm(b)
  if (!left || !right) return false
  if (left === '*' || right === '*' || left === '.' || right === '.') return true
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

function computeScopeOverlaps(tasks: readonly DshTeamTaskEntry[]): Map<string, string[]> {
  const active = tasks.filter((task) => task.status !== 'completed' && task.status !== 'deleted')
  const warningsByTask = new Map<string, string[]>()
  for (let i = 0; i < active.length; i++) {
    const current = active[i]!
    for (let j = i + 1; j < active.length; j++) {
      const peer = active[j]!
      for (const leftScope of current.writeScopes) {
        for (const rightScope of peer.writeScopes) {
          if (!scopesOverlap(leftScope, rightScope)) continue
          const leftMsg = `与 #${peer.id} 冲突 (${rightScope})`
          const rightMsg = `与 #${current.id} 冲突 (${leftScope})`
          const leftList = warningsByTask.get(current.id) ?? []
          if (!leftList.includes(leftMsg)) leftList.push(leftMsg)
          warningsByTask.set(current.id, leftList)
          const rightList = warningsByTask.get(peer.id) ?? []
          if (!rightList.includes(rightMsg)) rightList.push(rightMsg)
          warningsByTask.set(peer.id, rightList)
        }
      }
    }
  }
  return warningsByTask
}

export function formatRenderedImageLabel(raw: Record<string, unknown>, fallbackIndex: number): string {
  const sheet = asString(raw.sheet).trim()
  const range = asString(raw.range).trim()
  if (sheet) {
    return range ? `工作表 "${sheet}" ${range}` : `工作表 "${sheet}"`
  }
  const slide = typeof raw.slide === 'number' && Number.isFinite(raw.slide) ? raw.slide : undefined
  const explicitTitle = (asString(raw.label) || asString(raw.title) || asString(raw.name)).trim()
  if (slide !== undefined) {
    return explicitTitle && !/^(?:slide\s+\d+|幻灯片\s*\d+)/i.test(explicitTitle)
      ? `幻灯片 ${slide} — ${explicitTitle}`
      : explicitTitle || `幻灯片 ${slide}`
  }
  const page = typeof raw.page === 'number' && Number.isFinite(raw.page) ? raw.page : undefined
  if (page !== undefined) {
    return explicitTitle && !/^(?:page\s+\d+|第\s*\d+\s*页)/i.test(explicitTitle)
      ? `第 ${page} 页 — ${explicitTitle}`
      : explicitTitle || `第 ${page} 页`
  }
  return explicitTitle || `渲染图像 ${fallbackIndex + 1}`
}

function resolveRenderedImageUri(raw: Record<string, unknown>, mime: string): { uri: string; path?: string } {
  const directUri = asString(raw.uri).trim()
  const hostPath = (asString(raw.hostPath) || asString(raw.path)).trim() || undefined
  if (directUri) {
    return { uri: directUri, path: hostPath }
  }
  const hash = (asString(raw.mediaHash) || asString(raw.hash) || asString(raw.sha256)).trim()
  if (hash) {
    return { uri: hash.startsWith('media:') ? hash : `media:${hash}`, path: hostPath }
  }
  if (raw.pngBytes instanceof Uint8Array && raw.pngBytes.byteLength > 0) {
    return {
      uri: `data:${mime};base64,${Buffer.from(raw.pngBytes).toString('base64')}`,
      path: hostPath,
    }
  }
  if (typeof raw.base64 === 'string' && raw.base64.trim().length > 0) {
    return {
      uri: `data:${mime};base64,${raw.base64.trim()}`,
      path: hostPath,
    }
  }
  if (hostPath) {
    const uri = hostPath.startsWith('file:')
      ? hostPath
      : hostPath.startsWith('/')
        ? pathToFileURL(hostPath).href
        : `file:///${hostPath.replace(/^\/+/, '')}`
    return { uri, path: hostPath }
  }
  return { uri: '' }
}

function parsePluginBundleRows(rawList: unknown): DshPluginBundleEntry[] {
  if (!Array.isArray(rawList)) return []
  return rawList
    .filter(isRecord)
    .map((row, idx): DshPluginBundleEntry | undefined => {
      const sourceRec = isRecord(row.source) ? row.source : undefined
      const stateRec = isRecord(row.state) ? row.state : undefined
      const name = (
        asString(row.name) ||
        asString(row.id) ||
        asString(sourceRec?.target) ||
        `bundle-${idx + 1}`
      ).trim()
      if (!name) return undefined
      const version = (asString(row.version) || asString(sourceRec?.version)).trim() || undefined
      const official =
        typeof row.official === 'boolean'
          ? row.official
          : sourceRec?.type === 'builtin'
      const error = (asString(row.error) || asString(stateRec?.error)).trim() || undefined
      const rawStatus = asString(stateRec?.status) || asString(row.status)
      const status = error
        ? 'failed'
        : row.enabled === false || rawStatus === 'inactive' || rawStatus === 'disabled'
          ? 'inactive'
          : rawStatus || 'active'
      return {
        name,
        ...(version ? { version } : {}),
        official,
        status,
        ...(error ? { error } : {}),
      }
    })
    .filter((entry): entry is DshPluginBundleEntry => entry !== undefined)
}

export function createEmptyDshState(): DshStateSnapshot {
  return {
    permissionMode: 'default',
    registeredToolNames: [],
    presets: [],
    activePreset: undefined,
    presetLocked: false,
    team: [],
    teamEnabled: true,
    writeScopeWarnings: [],
    schedules: [],
    marketPlugins: [],
    marketIndexes: [],
    marketError: null,
    pluginBundles: [],
    renderedImages: [],
    goal: null,
    subagents: [],
  }
}

export function normalizeDshState(payload: unknown): DshStateSnapshot {
  if (!isRecord(payload)) return createEmptyDshState()
  const unwrapped =
    isRecord(payload.state)
      ? payload.state
      : isRecord(payload.data) && !('permissionMode' in payload) && !('team' in payload)
        ? payload.data
        : isRecord(payload.value) && !('permissionMode' in payload)
          ? payload.value
          : payload

  const fleet = isRecord(unwrapped.fleet) ? unwrapped.fleet : undefined

  const permissionMode =
    asString(unwrapped.permissionMode) ||
    asString(unwrapped.permissionPreset) ||
    'default'

  const registeredToolNames = asStringArray(unwrapped.registeredToolNames)

  const rawPermPresets = Array.isArray(unwrapped.permissionPresetOptions) ? unwrapped.permissionPresetOptions : []
  const permissionPresetOptions: DshPermissionPresetOption[] = rawPermPresets
    .map((entry): DshPermissionPresetOption | undefined => {
      if (typeof entry === 'string' && entry.trim()) return { name: entry.trim(), title: entry.trim() }
      if (isRecord(entry)) {
        const name = (asString(entry.name) || asString(entry.id)).trim()
        if (!name) return undefined
        const title = (asString(entry.title) || asString(entry.label) || name).trim()
        const description = asString(entry.description).trim() || undefined
        return { name, title, ...(description ? { description } : {}) }
      }
      return undefined
    })
    .filter((entry): entry is DshPermissionPresetOption => entry !== undefined)

  const rawCaps = isRecord(unwrapped.capabilities) ? unwrapped.capabilities : undefined
  const capabilities: DshCapabilities | undefined = rawCaps
    ? {
        ...(typeof rawCaps.subagents === 'boolean' ? { subagents: rawCaps.subagents } : {}),
        ...(typeof rawCaps.teams === 'boolean' ? { teams: rawCaps.teams } : {}),
        ...(typeof rawCaps.goals === 'boolean' ? { goals: rawCaps.goals } : {}),
        ...(typeof rawCaps.schedules === 'boolean' ? { schedules: rawCaps.schedules } : {}),
        ...(typeof rawCaps.workflows === 'boolean' ? { workflows: rawCaps.workflows } : {}),
        ...(typeof rawCaps.skills === 'boolean' ? { skills: rawCaps.skills } : {}),
        ...(typeof rawCaps.settings === 'boolean' ? { settings: rawCaps.settings } : {}),
        ...(typeof rawCaps.permissionPresets === 'boolean' ? { permissionPresets: rawCaps.permissionPresets } : {}),
        ...(typeof rawCaps.accountAuth === 'boolean' ? { accountAuth: rawCaps.accountAuth } : {}),
        ...(typeof rawCaps.persistentPty === 'boolean' ? { persistentPty: rawCaps.persistentPty } : {}),
        ...(typeof rawCaps.pluginManager === 'boolean' ? { pluginManager: rawCaps.pluginManager } : {}),
      }
    : undefined

  const rawPresets = Array.isArray(unwrapped.presets)
    ? unwrapped.presets
    : Array.isArray(unwrapped.availablePresets)
      ? unwrapped.availablePresets
      : []

  const presets: DshPresetEntry[] = rawPresets
    .map((entry): DshPresetEntry | undefined => {
      if (typeof entry === 'string' && entry.trim()) {
        const name = entry.trim()
        return { name, title: name }
      }
      if (isRecord(entry)) {
        const name = (asString(entry.name) || asString(entry.id)).trim()
        if (!name) return undefined
        const title = (asString(entry.title) || asString(entry.label) || name).trim()
        const description = asString(entry.description).trim() || undefined
        return { name, title, description }
      }
      return undefined
    })
    .filter((entry): entry is DshPresetEntry => entry !== undefined)

  const activePreset = asString(unwrapped.activePreset).trim() || undefined
  const presetLocked = Boolean(
    unwrapped.presetLocked ?? (typeof unwrapped.activeTurn === 'number' && unwrapped.activeTurn >= 1),
  )

  const rawTeam = Array.isArray(unwrapped.team)
    ? unwrapped.team
    : Array.isArray(unwrapped.teamTasks)
      ? unwrapped.teamTasks
      : Array.isArray(fleet?.teamTasks)
        ? fleet.teamTasks
        : []

  const preliminaryTeam: DshTeamTaskEntry[] = rawTeam
    .filter(isRecord)
    .map((row, idx): DshTeamTaskEntry => ({
      id: (asString(row.id) || String(idx + 1)).trim(),
      title: (asString(row.title) || asString(row.subject) || `任务 ${idx + 1}`).trim(),
      description: asString(row.description).trim(),
      status: (asString(row.status) || 'pending').trim(),
      ready: Boolean(row.ready),
      ownerName: (asString(row.ownerName) || asString(row.ownerId)).trim() || undefined,
      writeScopes: asStringArray(row.writeScopes),
      writeScopeWarnings: asStringArray(row.writeScopeWarnings),
    }))

  const computedOverlaps = computeScopeOverlaps(preliminaryTeam)
  const team: DshTeamTaskEntry[] = preliminaryTeam.map((task) => {
    const mergedWarnings = [...task.writeScopeWarnings]
    for (const autoWarn of computedOverlaps.get(task.id) ?? []) {
      if (!mergedWarnings.includes(autoWarn)) mergedWarnings.push(autoWarn)
    }
    return {
      ...task,
      writeScopeWarnings: mergedWarnings,
    }
  })

  const topWarnings = asStringArray(unwrapped.writeScopeWarnings)
  for (const task of team) {
    for (const warning of task.writeScopeWarnings) {
      const labeled = warning.includes(`#${task.id}`) ? warning : `#${task.id}: ${warning}`
      if (!topWarnings.includes(labeled) && !topWarnings.includes(warning)) {
        topWarnings.push(labeled)
      }
    }
  }

  const rawSchedules = Array.isArray(unwrapped.schedules)
    ? unwrapped.schedules
    : Array.isArray(fleet?.schedules)
      ? fleet.schedules
      : []

  const schedules: DshScheduleEntry[] = rawSchedules.filter(isRecord).map((row, idx) => {
    const id = (asString(row.id) || `sched-${idx + 1}`).trim()
    const cron = asString(row.cron).trim() || undefined
    const delay = asString(row.delay).trim() || undefined
    const schedule =
      cron ||
      delay ||
      asString(row.schedule).trim() ||
      asString(row.scheduledAtLocal).trim() ||
      asString(row.scheduledAt).trim() ||
      asString(row.kind).trim() ||
      '定时'
    const status = (asString(row.status) || (row.enabled === false ? 'paused' : 'active')).trim()
    const enabled =
      typeof row.enabled === 'boolean'
        ? row.enabled
        : status !== 'paused' && status !== 'disabled' && status !== 'ended'
    const prompt = (asString(row.prompt) || asString(row.title) || id).trim()
    const title = (asString(row.title) || prompt).trim()
    const lastFiredStatus =
      (asString(row.lastFiredStatus) || asString(row.lastRunStatus) || asString(row.lastStatus)).trim() || undefined
    return {
      id,
      title,
      schedule,
      cron,
      delay,
      prompt,
      enabled,
      status,
      lastFiredStatus,
    }
  })

  const rawMarket = Array.isArray(unwrapped.marketPlugins)
    ? unwrapped.marketPlugins
    : Array.isArray(fleet?.marketPlugins)
      ? fleet.marketPlugins
      : []

  const marketPlugins: DshMarketPluginEntry[] = rawMarket.filter(isRecord).map((row, idx) => {
    const name = (asString(row.name) || `plugin-${idx + 1}`).trim()
    const version = (asString(row.version) || 'latest').trim()
    return {
      name,
      title: (asString(row.title) || name).trim(),
      version,
      description: asString(row.description).trim(),
      registry: asString(row.registry).trim() || undefined,
      indexUrl: asString(row.indexUrl).trim(),
      installSpec: (asString(row.installSpec) || `${name}@${version}`).trim(),
      installed: Boolean(row.installed),
      compatible: row.compatible !== false,
    }
  })

  const rawIndexes = Array.isArray(unwrapped.marketIndexes)
    ? unwrapped.marketIndexes
    : Array.isArray(fleet?.marketIndexes)
      ? fleet.marketIndexes
      : []

  const marketIndexes: DshMarketIndexEntry[] = rawIndexes
    .map((entry): DshMarketIndexEntry | undefined => {
      if (typeof entry === 'string' && entry.trim()) return { url: entry.trim() }
      if (isRecord(entry)) {
        const url = asString(entry.url).trim()
        if (!url) return undefined
        return {
          url,
          status: asString(entry.status).trim() || undefined,
          error: asString(entry.error).trim() || undefined,
        }
      }
      return undefined
    })
    .filter((entry): entry is DshMarketIndexEntry => entry !== undefined)

  const indexErrors = marketIndexes
    .filter((idx) => idx.error)
    .map((idx) => `${idx.url}: ${idx.error}`)
  const explicitMarketError =
    (asString(unwrapped.marketError) || asString(fleet?.marketError)).trim() || null
  const marketError = explicitMarketError ?? (indexErrors.length > 0 ? indexErrors.join('; ') : null)

  const pluginBundles = parsePluginBundleRows(
    Array.isArray(unwrapped.pluginBundles) ? unwrapped.pluginBundles : fleet?.pluginBundles,
  )

  const rawImages = Array.isArray(unwrapped.renderedImages)
    ? unwrapped.renderedImages
    : isRecord(unwrapped.imagePreview) && Array.isArray(unwrapped.imagePreview.items)
      ? unwrapped.imagePreview.items
      : []

  const renderedImages: DshRenderedImageEntry[] = rawImages
    .filter(isRecord)
    .map((row, idx): DshRenderedImageEntry | undefined => {
      const mime = (asString(row.mime) || asString(row.mediaType) || 'image/png').trim()
      const resolved = resolveRenderedImageUri(row, mime)
      if (!resolved.uri) return undefined
      const label = formatRenderedImageLabel(row, idx)
      const rawCat = asString(row.category).trim()
      const category =
        rawCat === 'Office & Document Render'
          ? '文档与表格页面渲染'
          : rawCat === 'Rendered Media'
            ? '会话生成图像'
            : rawCat ||
              (row.sheet || row.slide || row.page || asString(row.sourceTool) === 'document_render'
                ? '文档与表格页面渲染'
                : '会话生成图像')
      return {
        id: (asString(row.id) || `dsh-img-${idx + 1}`).trim(),
        label,
        uri: resolved.uri,
        mime,
        category,
        description: asString(row.description).trim() || resolved.path,
        path: resolved.path,
        width: typeof row.width === 'number' ? row.width : undefined,
        height: typeof row.height === 'number' ? row.height : undefined,
        bytes: typeof row.bytes === 'number' ? row.bytes : undefined,
      }
    })
    .filter((entry): entry is DshRenderedImageEntry => entry !== undefined)

  const rawGoal = isRecord(unwrapped.goal)
    ? unwrapped.goal
    : isRecord(unwrapped.activeGoal)
      ? unwrapped.activeGoal
      : isRecord(fleet?.activeGoal)
        ? fleet.activeGoal
        : null

  const goal: DshGoalSummary | null = rawGoal
    ? {
        id: (asString(rawGoal.id) || 'goal').trim(),
        objective: asString(rawGoal.objective).trim(),
        status: (asString(rawGoal.status) || asString(rawGoal.phase) || 'active').trim(),
        rounds:
          typeof rawGoal.rounds === 'number'
            ? rawGoal.rounds
            : typeof rawGoal.roundsStarted === 'number'
              ? rawGoal.roundsStarted
              : undefined,
        maxRounds:
          typeof rawGoal.maxRounds === 'number'
            ? rawGoal.maxRounds
            : typeof rawGoal.maxGoalRounds === 'number'
              ? rawGoal.maxGoalRounds
              : undefined,
      }
    : null

  const rawSubagents = Array.isArray(unwrapped.subagents)
    ? unwrapped.subagents
    : Array.isArray(fleet?.subagents)
      ? fleet.subagents
      : []

  const subagents: DshSubagentSummary[] = rawSubagents.filter(isRecord).map((row, idx) => ({
    id: (asString(row.sessionId) || asString(row.id) || `sub-${idx + 1}`).trim(),
    name: (asString(row.label) || asString(row.name) || `子代理-${idx + 1}`).trim(),
    status: (asString(row.status) || 'running').trim(),
    role: asString(row.role).trim() || undefined,
  }))

  return {
    permissionMode,
    ...(permissionPresetOptions.length > 0 ? { permissionPresetOptions } : {}),
    ...(capabilities !== undefined ? { capabilities } : {}),
    registeredToolNames,
    presets,
    activePreset,
    presetLocked,
    team,
    teamEnabled: unwrapped.teamEnabled !== false && fleet?.teamEnabled !== false,
    writeScopeWarnings: topWarnings,
    schedules,
    marketPlugins,
    marketIndexes,
    marketError,
    pluginBundles,
    renderedImages,
    goal: goal && goal.objective ? goal : null,
    subagents,
  }
}

export async function fetchDshState(
  customFetch?: typeof globalThis.fetch,
  options?: FetchDshStateOptions,
): Promise<DshStateSnapshot> {
  const includeImages = options?.includeImages ?? true
  const url = includeImages ? DSH_STATE_URL : `${DSH_STATE_URL}?excludeImages=1`
  const response = await dshFetch(url, { method: 'GET' }, customFetch)
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(detail || `加载扩展状态失败 (HTTP ${response.status})`)
  }
  const body = await response.json().catch(() => ({}))
  return normalizeDshState(body)
}

async function fetchCordisPluginBundles(customFetch?: typeof globalThis.fetch): Promise<DshPluginBundleEntry[]> {
  try {
    const response = await dshFetch(DSH_PLUGINS_URL, { method: 'GET' }, customFetch)
    if (!response.ok) return []
    const body = await response.json().catch(() => ({}))
    if (Array.isArray(body)) return parsePluginBundleRows(body)
    if (isRecord(body) && Array.isArray(body.data)) return parsePluginBundleRows(body.data)
    return []
  } catch {
    return []
  }
}

function extractActionError(body: unknown, status: number): string {
  if (isRecord(body)) {
    if (typeof body.error === 'string' && body.error.trim()) return body.error.trim()
    if (isRecord(body.error) && typeof body.error.message === 'string' && body.error.message.trim()) {
      return body.error.message.trim()
    }
    if (typeof body.message === 'string' && body.message.trim()) return body.message.trim()
  }
  return `操作失败 (HTTP ${status})`
}

export async function dispatchDshAction<T = unknown>(
  action: DshActionName,
  payload: Record<string, unknown> = {},
  customFetch?: typeof globalThis.fetch,
): Promise<DshActionResult<T>> {
  try {
    const response = await dshFetch(
      DSH_ACTION_URL,
      {
        method: 'POST',
        body: JSON.stringify({ action, payload }),
      },
      customFetch,
    )
    if (response.status === 204) {
      notifyDshStateRefresh()
      return { ok: true }
    }
    const text = await response.text()
    const parsed: unknown = text ? JSON.parse(text) : {}
    if (!response.ok || (isRecord(parsed) && parsed.ok === false)) {
      return {
        ok: false,
        error: extractActionError(parsed, response.status),
      }
    }
    const nextState =
      isRecord(parsed) && isRecord(parsed.state) ? normalizeDshState(parsed.state) : undefined
    const message =
      isRecord(parsed) && typeof (parsed.toast ?? parsed.message) === 'string'
        ? String(parsed.toast ?? parsed.message)
        : undefined
    const data = isRecord(parsed)
      ? ((parsed.data ?? parsed.value ?? parsed) as T)
      : (parsed as T)
    notifyDshStateRefresh()
    return {
      ok: true,
      data,
      state: nextState,
      message,
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function useDshSnapshot(
  customFetch?: typeof globalThis.fetch,
  initialState?: DshStateSnapshot,
  options?: FetchDshStateOptions,
) {
  const [state, setState] = createSignal<DshStateSnapshot>(initialState ?? createEmptyDshState())
  const [loading, setLoading] = createSignal(initialState === undefined)
  const [loadError, setLoadError] = createSignal<string | null>(null)

  let hydrated = initialState !== undefined
  const reload = async () => {
    if (!hydrated) setLoading(true)
    try {
      const next = await fetchDshState(customFetch, options)
      setState(next)
      setLoadError(null)
      return next
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      setLoadError(msg)
      return state()
    } finally {
      hydrated = true
      setLoading(false)
    }
  }

  onMount(() => {
    if (!initialState) {
      void reload()
    }
  })

  return { state, setState, loading, loadError, reload }
}

function tryUseMedia(): ReturnType<typeof useMedia> | undefined {
  try {
    return useMedia()
  } catch {
    return undefined
  }
}

const PERMISSION_MODES: ReadonlyArray<{
  readonly value: string
  readonly title: string
  readonly description: string
  readonly color: string
  readonly aliases?: readonly string[]
}> = [
  {
    value: 'read-only',
    title: '只读',
    description: '只读浏览与分析，禁止写入与危险命令',
    color: '#38bdf8',
    aliases: ['readonly', 'plan-only'],
  },
  {
    value: 'workspace-write',
    title: '工作区写入',
    description: '默认工作区写入与受控命令审批',
    color: '#5b9bd5',
    aliases: ['build', 'default', 'ask'],
  },
  {
    value: 'danger-full-access',
    title: '完全访问',
    description: '完全文件系统与命令执行权限，跳过常规审批',
    color: '#ef5350',
    aliases: ['bypass', 'full-access'],
  },
]

const AUTO_PERMISSION_PRESET = {
  value: 'auto',
  title: '自动',
  description: '宿主动态提供的自动审批预设',
  color: '#a78bfa',
} as const

const CUSTOM_PERMISSION_PRESET = {
  value: 'custom',
  title: '自定义',
  description: '当前子项策略偏离标准预设（只读派生展示）',
  color: '#c084fc',
} as const

function canonicalizePermissionValue(mode: string): string {
  const clean = mode.trim().toLowerCase()
  if (clean === 'auto') return 'auto'
  if (clean === 'custom') return 'custom'
  for (const item of PERMISSION_MODES) {
    if (item.value === clean || item.aliases?.includes(clean)) return item.value
  }
  return clean || 'workspace-write'
}

function formatTaskStatusLabel(status: string): string {
  const clean = status.toLowerCase()
  if (clean === 'pending') return '待执行'
  if (clean === 'in_progress' || clean === 'running') return '进行中'
  if (clean === 'completed' || clean === 'complete') return '已完成'
  if (clean === 'paused') return '已暂停'
  if (clean === 'blocked') return '受阻'
  if (clean === 'failed' || clean === 'error') return '异常'
  return status
}

export function DshPermissionDialog(props: {
  customFetch?: typeof globalThis.fetch
  initialState?: DshStateSnapshot
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const { state, setState } = useDshSnapshot(props.customFetch, props.initialState)
  const [busy, setBusy] = createSignal(false)

  const currentMode = createMemo(() => canonicalizePermissionValue(state().permissionMode))
  const planModeActive = createMemo(() => {
    const raw = state() as DshStateSnapshot & { planMode?: boolean; interactionMode?: string }
    return Boolean(raw.planMode || raw.interactionMode === 'plan')
  })
  const toolCountLabel = createMemo(() => `已加载 ${state().registeredToolNames.length} 个工具`)

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const live = state().permissionPresetOptions
    const mapped: DialogSelectOption<string>[] = []
    if (Array.isArray(live) && live.length > 0) {
      for (const item of live) {
        const canonical = canonicalizePermissionValue(item.name)
        const known = canonical === 'auto'
          ? AUTO_PERMISSION_PRESET
          : (canonical === 'custom'
            ? CUSTOM_PERMISSION_PRESET
            : PERMISSION_MODES.find((m) => m.value === canonical))
        const title = known?.title ?? item.title ?? item.name
        const description = known?.description ?? item.description ?? item.name
        const aliases = 'aliases' in (known ?? {}) ? ((known as { aliases?: readonly string[] }).aliases ?? []) : []
        const filterValue = known?.value ?? item.name
        mapped.push({
          title,
          value: filterValue,
          description,
          category: undefined,
          searchText: `${item.name} ${filterValue} ${title} ${aliases.join(' ')}`,
          footer: (item.name === currentMode() || filterValue === currentMode()) ? `当前启用 · ${toolCountLabel()}` : toolCountLabel(),
        })
      }
      const seenValues = new Set(mapped.map((m) => m.value))
      for (const mode of PERMISSION_MODES) {
        if (!seenValues.has(mode.value)) {
          mapped.push({
            title: mode.title,
            value: mode.value,
            description: mode.description,
            category: undefined,
            searchText: `${mode.value} ${mode.title} ${(mode.aliases ?? []).join(' ')}`,
            footer: mode.value === currentMode() ? `当前启用 · ${toolCountLabel()}` : toolCountLabel(),
          })
        }
      }
    } else {
      for (const item of PERMISSION_MODES) {
        mapped.push({
          title: item.title,
          value: item.value,
          description: item.description,
          searchText: `${item.value} ${item.title} ${(item.aliases ?? []).join(' ')}`,
          footer: item.value === currentMode() ? `当前启用 · ${toolCountLabel()}` : toolCountLabel(),
        })
      }
    }
    if (currentMode() === 'custom' && !mapped.some((m) => m.value === 'custom')) {
      mapped.push({
        title: CUSTOM_PERMISSION_PRESET.title,
        value: CUSTOM_PERMISSION_PRESET.value,
        description: CUSTOM_PERMISSION_PRESET.description,
        searchText: 'custom 自定义',
        footer: `当前启用（只读） · ${toolCountLabel()}`,
      })
    }
    return mapped
  })

  return (
    <DialogSelect
      title={`权限审批模式（${toolCountLabel()}）`}
      description={`当前代理会话共注册 ${state().registeredToolNames.length} 个可用工具 · 计划模式：${planModeActive() ? '已开启（#f5a742，按 Shift+Tab 切换）' : '未开启（按 Shift+Tab 切换）'}`}
      placeholder="筛选权限审批模式"
      options={options()}
      current={currentMode()}
      locked={busy()}
      footer={<text fg={theme.text.muted}>{toolCountLabel()}</text>}
      onSelect={(option) => {
        if (busy()) return
        if (option.value === 'custom') {
          toast.show({ variant: 'info', title: '权限模式', message: '自定义为只读派生状态，请选择标准预设切换' })
          return
        }
        setBusy(true)
        void dispatchDshAction(
          'setPermissionMode',
          { mode: option.value, preset: option.value },
          props.customFetch,
        )
          .then((res) => {
            if (!res.ok) {
              toast.show({ variant: 'error', title: '权限模式', message: res.error ?? '更新权限模式失败' })
              return
            }
            if (res.state) setState(res.state)
            toast.show({
              variant: 'success',
              title: '权限模式',
              message: res.message ?? `已切换权限模式为 ${option.title}`,
            })
            dialog.clear()
          })
          .finally(() => setBusy(false))
      }}
    />
  )
}

export function DshPresetDialog(props: {
  customFetch?: typeof globalThis.fetch
  initialState?: DshStateSnapshot
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const { state, setState } = useDshSnapshot(props.customFetch, props.initialState)
  const [busy, setBusy] = createSignal(false)

  const options = createMemo<DialogSelectOption<string>[]>(() =>
    state().presets.map((preset) => {
      const isCurrent = state().activePreset === preset.name
      const lockBadge = state().presetLocked ? '[首轮对话后已锁定]' : undefined
      return {
        title: preset.title,
        value: preset.name,
        description: [preset.description, lockBadge].filter(Boolean).join(' '),
        searchText: `${preset.name} ${preset.title} ${preset.description ?? ''}`,
        footer: lockBadge ?? (isCurrent ? '当前启用' : undefined),
        footerColor: state().presetLocked ? theme.text.feedback.warning.base : theme.text.muted,
      }
    }),
  )

  return (
    <DialogSelect
      title={state().presetLocked ? '代理预设 [首轮对话后已锁定]' : '代理预设'}
      description={
        state().presetLocked
          ? '会话进入首轮对话后已锁定代理预设；如需切换请使用 /new 新建会话。'
          : '为当前会话选择代理角色预设'
      }
      placeholder="搜索代理预设"
      options={options()}
      current={state().activePreset}
      locked={busy()}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1} paddingBottom={1}>
          <text fg={theme.text.muted}>
            {state().presetLocked ? '暂无可用代理预设 [首轮对话后已锁定]' : '暂无已配置的代理预设'}
          </text>
        </box>
      }
      footer={
        state().presetLocked ? (
          <text fg={theme.text.feedback.warning.base}>[首轮对话后已锁定]</text>
        ) : undefined
      }
      onSelect={(option) => {
        if (state().presetLocked) {
          toast.show({
            variant: 'warning',
            title: '代理预设已锁定',
            message: '首轮对话开始后无法更改预设，请新建会话后再切换。',
          })
          return
        }
        if (busy()) return
        setBusy(true)
        void dispatchDshAction(
          'selectPreset',
          { preset: option.value, name: option.value },
          props.customFetch,
        )
          .then((res) => {
            if (!res.ok) {
              toast.show({ variant: 'error', title: '代理预设', message: res.error ?? '切换代理预设失败' })
              return
            }
            if (res.state) setState(res.state)
            toast.show({
              variant: 'success',
              title: '代理预设',
              message: res.message ?? `已启用代理预设 ${option.title}`,
            })
            dialog.clear()
          })
          .finally(() => setBusy(false))
      }}
    />
  )
}

export function DshTeamDialog(props: {
  customFetch?: typeof globalThis.fetch
  initialState?: DshStateSnapshot
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const { state, reload } = useDshSnapshot(props.customFetch, props.initialState)

  onMount(() => dialog.setSize('large'))

  const options = createMemo<DialogSelectOption<string>[]>(() =>
    state().team.map((task) => {
      const scopeLabel = task.writeScopes.length > 0 ? `写入范围: ${task.writeScopes.join(', ')}` : '写入范围: 未指定'
      const ownerLabel = task.ownerName ? `负责人: ${task.ownerName}` : '负责人: 未分配'
      const warnLabel =
        task.writeScopeWarnings.length > 0
          ? `范围冲突: ${task.writeScopeWarnings.join('; ')}`
          : undefined
      const readyTag = task.ready ? ' [可就绪]' : ''
      const statusText = formatTaskStatusLabel(task.status)
      return {
        title: `#${task.id} ${task.title}`,
        value: task.id,
        description: [ownerLabel, scopeLabel, warnLabel, task.description].filter(Boolean).join(' · '),
        searchText: `${task.id} ${task.title} ${task.ownerName ?? ''} ${task.writeScopes.join(' ')} ${task.status}`,
        footer:
          task.writeScopeWarnings.length > 0
            ? `${statusText}${readyTag} · 写入范围冲突`
            : `${statusText}${readyTag}`,
        footerColor:
          task.writeScopeWarnings.length > 0
            ? theme.text.feedback.warning.base
            : task.ready
              ? theme.text.feedback.success.base
              : theme.text.muted,
      }
    }),
  )

  const warningSummary = createMemo(() =>
    state().writeScopeWarnings.length > 0
      ? `写入范围冲突告警: ${state().writeScopeWarnings.join(' | ')}`
      : undefined,
  )

  return (
    <DialogSelect
      title="多代理协作看板"
      description={warningSummary()}
      placeholder="按任务编号、标题、负责人或写入范围筛选"
      options={options()}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1} paddingBottom={1}>
          <text fg={theme.text.muted}>当前暂无多代理协作任务</text>
        </box>
      }
      footer={
        warningSummary() ? (
          <text fg={theme.text.feedback.warning.base} wrapMode="none" truncate>
            {warningSummary()}
          </text>
        ) : undefined
      }
      actions={[
        {
          command: 'dsh.team.refresh',
          bind: 'ctrl+r',
          title: '刷新',
          selection: 'none',
          onTrigger: () => {
            void reload().then(() => {
              toast.show({ variant: 'info', title: '协作看板', message: '已刷新团队任务状态' })
            })
          },
        },
      ]}
      onSelect={(option) => {
        const task = state().team.find((item) => item.id === option.value)
        if (!task) return
        toast.show({
          variant: task.writeScopeWarnings.length > 0 ? 'warning' : 'info',
          title: `任务 #${task.id}（${formatTaskStatusLabel(task.status)}${task.ready ? ' · 可就绪' : ''}）`,
          message:
            task.writeScopeWarnings.length > 0
              ? `${task.title} — ${task.writeScopeWarnings.join('; ')}`
              : `${task.title}（${task.ownerName ?? '未分配负责人'}）`,
        })
      }}
    />
  )
}

function parseScheduleInput(raw: string): {
  readonly schedule: string
  readonly cron?: string
  readonly delay?: string
  readonly prompt: string
} | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let specPart = ''
  let promptPart = ''
  const pipeIdx = trimmed.indexOf('|')
  if (pipeIdx > 0) {
    specPart = trimmed.slice(0, pipeIdx).trim()
    promptPart = trimmed.slice(pipeIdx + 1).trim()
  } else {
    const cronMatch = /^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/u.exec(trimmed)
    if (cronMatch) {
      specPart = cronMatch[1]!.trim()
      promptPart = cronMatch[2]!.trim()
    } else {
      const delayMatch = /^(\S+)\s+(.+)$/u.exec(trimmed)
      if (delayMatch) {
        specPart = delayMatch[1]!.trim()
        promptPart = delayMatch[2]!.trim()
      }
    }
  }
  if (!specPart || !promptPart) return null
  const isCron = specPart.split(/\s+/u).length >= 5
  return {
    schedule: specPart,
    ...(isCron ? { cron: specPart } : { delay: specPart }),
    prompt: promptPart,
  }
}

export function DshScheduleCreatePrompt(props: {
  customFetch?: typeof globalThis.fetch
  onDone: (nextState?: DshStateSnapshot) => void
}) {
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const [busy, setBusy] = createSignal(false)
  const [errorText, setErrorText] = createSignal<string | null>(null)

  return (
    <DialogPrompt
      title="新建定时任务"
      subtitle="格式：<cron 表达式或延时> | <执行指令>"
      placeholder="输入定时表达式与执行指令"
      busy={busy()}
      busyText="正在创建定时任务…"
      description={() => (
        <box>
          <text fg={theme.text.muted}>
            请输入 `&lt;cron|延时&gt; | &lt;指令&gt;`（例如 `10m | 检查部署状态` 或 `0 9 * * * | 生成每日摘要`）。
          </text>
          <Show when={errorText()}>
            {(err) => <text fg={theme.text.feedback.error.base}>{err()}</text>}
          </Show>
        </box>
      )}
      onCancel={() => props.onDone()}
      onConfirm={(value) => {
        const parsed = parseScheduleInput(value)
        if (!parsed) {
          const msg = '请使用 "<cron 或延时> | <执行指令>" 格式（例如 "10m | 检查编译状态"）。'
          setErrorText(msg)
          toast.show({ variant: 'error', title: '新建定时任务', message: msg })
          return
        }
        setBusy(true)
        setErrorText(null)
        void dispatchDshAction('createSchedule', parsed, props.customFetch)
          .then((res) => {
            if (!res.ok) {
              const msg = res.error ?? '创建定时任务失败'
              setErrorText(msg)
              toast.show({ variant: 'error', title: '新建定时任务', message: msg })
              return
            }
            toast.show({
              variant: 'success',
              title: '定时任务',
              message: res.message ?? `已创建定时任务 (${parsed.schedule})`,
            })
            props.onDone(res.state)
          })
          .finally(() => setBusy(false))
      }}
    />
  )
}

const CREATE_SCHEDULE_SENTINEL = '__create_schedule__'

export function DshScheduleDialog(props: {
  customFetch?: typeof globalThis.fetch
  initialState?: DshStateSnapshot
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const { state, setState, loading, reload } = useDshSnapshot(props.customFetch, props.initialState)
  const [busy, setBusy] = createSignal(false)

  onMount(() => dialog.setSize('large'))

  const openCreatePrompt = () => {
    dshDialogPush(
      dialog,
      () => (
        <DshScheduleCreatePrompt
          customFetch={props.customFetch}
          onDone={(nextState) => {
            if (nextState) setState(nextState)
            else void reload()
            dshDialogBack(dialog)
          }}
        />
      ),
      { nodeId: 'dsh:schedule-create', title: '新建定时任务', transient: true },
    )
  }

  const toggleSchedule = (id: string) => {
    const target = state().schedules.find((item) => item.id === id)
    if (!target || busy()) return
    setBusy(true)
    void dispatchDshAction(
      'toggleSchedule',
      { id: target.id, enabled: !target.enabled },
      props.customFetch,
    )
      .then(async (res) => {
        if (!res.ok) {
          toast.show({ variant: 'error', title: '定时任务', message: res.error ?? '切换定时任务状态失败' })
          return
        }
        if (res.state) setState(res.state)
        else await reload()
        toast.show({
          variant: 'success',
          title: '定时任务',
          message: res.message ?? `已${target.enabled ? '暂停' : '启用'}定时任务 ${target.id}`,
        })
      })
      .finally(() => setBusy(false))
  }

  const confirmDeleteSchedule = (id: string) => {
    const target = state().schedules.find((item) => item.id === id)
    if (!target || busy()) return
    const snapshot = state()
    void snapshot
    dshDialogPush(
      dialog,
      () => (
        <DialogConfirm
          title="删除定时任务"
          message={`确认删除定时任务 "${target.schedule}"（${target.prompt}）？`}
          label={{ confirm: '删除', cancel: '取消' }}
          onCancel={() => dshDialogBack(dialog)}
          onConfirm={() => {
            void dispatchDshAction('deleteSchedule', { id: target.id }, props.customFetch).then((res) => {
              if (!res.ok) {
                toast.show({ variant: 'error', title: '定时任务', message: res.error ?? '删除定时任务失败' })
                dshDialogBack(dialog)
                return
              }
              if (res.state) setState(res.state)
              else void reload()
              toast.show({
                variant: 'success',
                title: '定时任务',
                message: res.message ?? `已删除定时任务 ${target.id}`,
              })
              dshDialogBack(dialog)
            })
          }}
        />
      ),
      { nodeId: 'dsh:schedule-delete', title: '删除定时任务', transient: true },
    )
  }

  const options = createMemo<DialogSelectOption<string>[]>(() =>
    loading()
      ? []
      : [
          ...state().schedules.map((sched): DialogSelectOption<string> => ({
            title: `${sched.schedule} — ${sched.prompt}`,
            value: sched.id,
            category: '已配置的定时任务',
            description: [
              sched.enabled ? '已启用' : '已暂停',
              sched.lastFiredStatus ? `上次触发: ${sched.lastFiredStatus}` : undefined,
            ]
              .filter(Boolean)
              .join(' · '),
            searchText: `${sched.id} ${sched.schedule} ${sched.prompt} ${sched.status}`,
            footer: [
              sched.enabled ? '已启用' : '已暂停',
              sched.lastFiredStatus ? `上次: ${sched.lastFiredStatus}` : undefined,
            ]
              .filter(Boolean)
              .join(' · '),
            footerColor: sched.enabled ? theme.text.feedback.success.base : theme.text.muted,
          })),
          {
            title: '+ 新建定时或延时任务…',
            value: CREATE_SCHEDULE_SENTINEL,
            category: '操作',
            description: '添加 Cron 周期表达式或延时提醒指令',
            footer: 'ctrl+a',
          },
        ],
  )

  return (
    <DialogSelect
      title="定时与延时任务"
      placeholder="筛选定时任务，或选择“+ 新建定时或延时任务”"
      options={options()}
      locked={busy()}
      preserveSelection={true}
      actions={[
        {
          command: 'dsh.schedule.create',
          bind: 'ctrl+a',
          title: '新建',
          selection: 'none',
          onTrigger: openCreatePrompt,
        },
        {
          command: 'dsh.schedule.toggle',
          bind: 'ctrl+t',
          title: '启用/暂停',
          disabled: (opt) => !opt || opt.value === CREATE_SCHEDULE_SENTINEL,
          onTrigger: (opt) => toggleSchedule(opt.value),
        },
        {
          command: 'dsh.schedule.delete',
          bind: 'ctrl+d',
          title: '删除',
          side: 'right',
          disabled: (opt) => !opt || opt.value === CREATE_SCHEDULE_SENTINEL,
          onTrigger: (opt) => confirmDeleteSchedule(opt.value),
        },
      ]}
      onSelect={(option) => {
        if (option.value === CREATE_SCHEDULE_SENTINEL) {
          openCreatePrompt()
          return
        }
        toggleSchedule(option.value)
      }}
    />
  )
}

const EDIT_MARKET_INDEXES_SENTINEL = '__edit_market_indexes__'
const SWITCH_TO_BUNDLES_SENTINEL = '__switch_to_bundles__'
const SWITCH_TO_MARKET_SENTINEL = '__switch_to_market__'
const BUNDLE_ITEM_PREFIX = 'bundle::'

export function DshMarketIndexesPrompt(props: {
  initialUrls: readonly string[]
  customFetch?: typeof globalThis.fetch
  onDone: (nextState?: DshStateSnapshot) => void
}) {
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const [busy, setBusy] = createSignal(false)
  const [errorText, setErrorText] = createSignal<string | null>(null)

  return (
    <DialogPrompt
      title="配置插件市场索引地址"
      subtitle="多个索引 URL 请使用英文逗号分隔"
      value={props.initialUrls.join(', ')}
      placeholder="输入插件市场索引地址，多个地址以逗号分隔"
      busy={busy()}
      busyText="正在保存索引地址…"
      description={() => (
        <box>
          <text fg={theme.text.muted}>请输入一个或多个插件市场索引 JSON 地址（以逗号或换行分隔）。</text>
          <Show when={errorText()}>
            {(err) => <text fg={theme.text.feedback.error.base}>{err()}</text>}
          </Show>
        </box>
      )}
      onCancel={() => props.onDone()}
      onConfirm={(raw) => {
        const urls = raw
          .split(/[,\n]+/u)
          .map((item) => item.trim())
          .filter(Boolean)
        setBusy(true)
        setErrorText(null)
        void dispatchDshAction('setPluginMarketIndexes', { urls, indexes: urls }, props.customFetch)
          .then((res) => {
            if (!res.ok) {
              const msg = res.error ?? '更新市场索引地址失败'
              setErrorText(msg)
              toast.show({ variant: 'error', title: '插件市场', message: msg })
              return
            }
            toast.show({
              variant: 'success',
              title: '插件市场',
              message: res.message ?? `已保存 ${urls.length} 个市场索引地址`,
            })
            props.onDone(res.state)
          })
          .finally(() => setBusy(false))
      }}
    />
  )
}

export function DshMarketDialog(props: {
  customFetch?: typeof globalThis.fetch
  initialState?: DshStateSnapshot
  initialTab?: 'market' | 'bundles'
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const [state, setState] = createSignal<DshStateSnapshot>(props.initialState ?? createEmptyDshState())
  const [extraBundles, setExtraBundles] = createSignal<readonly DshPluginBundleEntry[]>([])
  const [activeTab, setActiveTab] = createSignal<'market' | 'bundles'>(props.initialTab ?? 'market')
  const [searching, setSearching] = createSignal(false)
  const [installingKey, setInstallingKey] = createSignal<string | null>(null)
  const [marketErr, setMarketErr] = createSignal<string | null>(props.initialState?.marketError ?? null)

  const mergedBundles = createMemo<readonly DshPluginBundleEntry[]>(() => {
    const byName = new Map<string, DshPluginBundleEntry>()
    for (const item of state().pluginBundles) byName.set(item.name, item)
    for (const item of extraBundles()) {
      if (!byName.has(item.name)) byName.set(item.name, item)
    }
    return [...byName.values()]
  })

  const runSearchOnce = async (query = '') => {
    setSearching(true)
    try {
      const [res, fetchedBundles] = await Promise.all([
        dispatchDshAction('searchPluginMarket', { query }, props.customFetch),
        fetchCordisPluginBundles(props.customFetch),
      ])
      setExtraBundles(fetchedBundles)
      if (!res.ok) {
        setMarketErr(res.error ?? '搜索插件市场失败')
      }
      if (res.state) {
        setState(res.state)
        if (res.state.marketError) setMarketErr(res.state.marketError)
        else if (res.ok) setMarketErr(null)
      } else {
        const refreshed = await fetchDshState(props.customFetch).catch(() => undefined)
        if (refreshed) {
          setState(refreshed)
          if (refreshed.marketError) setMarketErr(refreshed.marketError)
          else if (res.ok) setMarketErr(null)
        }
      }
    } finally {
      setSearching(false)
    }
  }

  // Query `searchPluginMarket` strictly once on mount (zero reactive infinite loop).
  onMount(() => {
    dialog.setSize('large')
    void runSearchOnce('')
  })

  const openIndexesPrompt = () => {
    const currentUrls = state().marketIndexes.map((idx) => idx.url)
    dshDialogPush(
      dialog,
      () => (
        <DshMarketIndexesPrompt
          initialUrls={currentUrls}
          customFetch={props.customFetch}
          onDone={(nextState) => {
            if (nextState) {
              setState(nextState)
              setMarketErr(nextState.marketError ?? null)
            }
            dshDialogBack(dialog)
            if (nextState) {
              void runSearchOnce('')
            }
          }}
        />
      ),
      { nodeId: 'dsh:market-indexes', title: '插件市场索引', size: 'medium' },
    )
  }

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const bundles = mergedBundles()
    if (activeTab() === 'bundles') {
      return [
        {
          title: '← 返回插件市场列表',
          value: SWITCH_TO_MARKET_SENTINEL,
          category: '视图切换',
          description: '切回在线插件市场搜索与安装列表',
          footer: 'ctrl+b',
        },
        ...bundles.map((bundle): DialogSelectOption<string> => ({
          title: bundle.version ? `${bundle.name} (${bundle.version})` : bundle.name,
          value: `${BUNDLE_ITEM_PREFIX}${bundle.name}`,
          category: bundle.official ? '内置 Cordis 扩展包' : '外部 Cordis 扩展包',
          description: bundle.error
            ? `加载异常: ${bundle.error}`
            : bundle.official
              ? '运行时官方内置扩展包'
              : '已挂载扩展包',
          searchText: `${bundle.name} ${bundle.version ?? ''} ${bundle.official ? '内置 official' : 'package'} ${bundle.status}`,
          footer: bundle.status === 'failed' ? '异常' : bundle.status === 'inactive' ? '已停用' : '运行中',
          footerColor:
            bundle.status === 'failed'
              ? theme.text.feedback.error.base
              : bundle.status === 'inactive'
                ? theme.text.muted
                : theme.text.feedback.success.base,
        })),
      ]
    }

    const marketItems: DialogSelectOption<string>[] = []
    if (marketErr()) {
      marketItems.push({
        title: `市场索引错误: ${marketErr()}`,
        value: '__dsh_market_error__',
        category: '索引诊断',
        description: '按 ctrl+u 编辑索引地址，或按 ctrl+r 重试刷新',
        searchText: `error 错误 诊断 ${marketErr()}`,
        footer: 'ctrl+u',
        footerColor: theme.text.feedback.error.base,
      })
    }
    marketItems.push(...state().marketPlugins.map((row) => ({
      title: `${row.name} (${row.version})`,
      value: `${row.name}::${row.registry ?? ''}::${row.indexUrl}`,
      category: row.installed ? '已安装插件' : '可安装插件',
      description: [row.description, row.registry ? `镜像源: ${row.registry}` : undefined]
        .filter(Boolean)
        .join(' · '),
      searchText: `${row.name} ${row.title} ${row.version} ${row.registry ?? ''} ${row.description}`,
      footer:
        installingKey() === row.name
          ? '正在安装…'
          : [row.installed ? '已安装' : '回车安装', row.registry].filter(Boolean).join(' · '),
      footerColor: row.installed ? theme.text.feedback.success.base : theme.text.muted,
    })))

    if (bundles.length > 0) {
      marketItems.push({
        title: `查看已加载的 Cordis 扩展包（共 ${bundles.length} 个）…`,
        value: SWITCH_TO_BUNDLES_SENTINEL,
        category: '运行时扩展包',
        description: '检视当前会话已激活的 Cordis 扩展包状态与版本',
        searchText: 'plugins bundles cordis 扩展包 已加载',
        footer: 'ctrl+b',
      })
    }

    return marketItems
  })

  return (
    <DialogSelect
      title={
        activeTab() === 'bundles'
          ? `已加载扩展包（共 ${mergedBundles().length} 个）`
          : '插件与扩展市场'
      }
      description={activeTab() === 'market' ? (marketErr() ?? undefined) : '当前运行时已激活的 Cordis 扩展包清单'}
      placeholder={
        activeTab() === 'bundles'
          ? '搜索已加载扩展包（ctrl+b 返回插件市场）'
          : '搜索插件（ctrl+b 查看已加载扩展包，ctrl+u 配置索引地址）'
      }
      options={options()}
      locked={installingKey() !== null}
      preserveSelection={true}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1} paddingBottom={1} gap={1}>
          <Show
            when={!searching()}
            fallback={<text fg={theme.text.muted}>正在检索插件市场与扩展列表…</text>}
          >
            <Show
              when={marketErr()}
              fallback={
                <text fg={theme.text.muted}>
                  暂无可用市场插件。按 ctrl+u 配置市场索引地址，或按 ctrl+b 查看已加载扩展包。
                </text>
              }
            >
              {(err) => <text fg={theme.text.feedback.error.base}>市场索引错误: {err()}</text>}
            </Show>
          </Show>
        </box>
      }
      footer={
        activeTab() === 'market' && marketErr() ? (
          <text fg={theme.text.feedback.error.base} wrapMode="none" truncate>
            {marketErr()}
          </text>
        ) : undefined
      }
      actions={[
        {
          command: 'dsh.market.bundles',
          bind: 'ctrl+b',
          title: activeTab() === 'bundles' ? '插件市场' : `已加载扩展 (${mergedBundles().length})`,
          selection: 'none',
          onTrigger: () => {
            setActiveTab((tab) => (tab === 'bundles' ? 'market' : 'bundles'))
          },
        },
        {
          command: 'dsh.market.indexes',
          bind: 'ctrl+u',
          title: '索引源',
          selection: 'none',
          onTrigger: openIndexesPrompt,
        },
        {
          command: 'dsh.market.refresh',
          bind: 'ctrl+r',
          title: '刷新',
          selection: 'none',
          disabled: searching(),
          onTrigger: () => {
            void runSearchOnce('')
          },
        },
      ]}
      onSelect={(option) => {
        if (option.value === SWITCH_TO_BUNDLES_SENTINEL) {
          setActiveTab('bundles')
          return
        }
        if (option.value === SWITCH_TO_MARKET_SENTINEL) {
          setActiveTab('market')
          return
        }
        if (option.value === EDIT_MARKET_INDEXES_SENTINEL) {
          openIndexesPrompt()
          return
        }
        if (option.value.startsWith(BUNDLE_ITEM_PREFIX)) {
          const bundleName = option.value.slice(BUNDLE_ITEM_PREFIX.length)
          const bundle = mergedBundles().find((item) => item.name === bundleName)
          if (!bundle) return
          toast.show({
            variant: bundle.status === 'failed' ? 'error' : 'info',
            title: bundle.name,
            message: bundle.error
              ? `状态异常：${bundle.error}`
              : `${bundle.official ? '官方内置扩展' : '外部扩展包'}${bundle.version ? ` v${bundle.version}` : ''}（${bundle.status === 'inactive' ? '已停用' : '运行正常'}）`,
          })
          return
        }
        const row = state().marketPlugins.find(
          (item) => `${item.name}::${item.registry ?? ''}::${item.indexUrl}` === option.value,
        )
        if (!row || installingKey() !== null) return
        setInstallingKey(row.name)
        void dispatchDshAction(
          'installMarketPlugin',
          {
            name: row.name,
            version: row.version,
            installSpec: row.installSpec,
            indexUrl: row.indexUrl,
            ...(row.registry ? { registry: row.registry } : {}),
            plugin: row,
          },
          props.customFetch,
        )
          .then(async (res) => {
            if (!res.ok) {
              const msg = res.error ?? `安装插件 ${row.name} 失败`
              setMarketErr(msg)
              toast.show({ variant: 'error', title: '插件市场', message: msg })
              return
            }
            if (res.state) setState(res.state)
            else {
              const refreshed = await fetchDshState(props.customFetch).catch(() => undefined)
              if (refreshed) setState(refreshed)
            }
            toast.show({
              variant: 'success',
              title: '插件市场',
              message: res.message ?? `已安装 ${row.name}@${row.version}`,
            })
          })
          .finally(() => setInstallingKey(null))
      }}
    />
  )
}

export function DshImportDialog(props: {
  initialPath?: string
  customFetch?: typeof globalThis.fetch
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const [busy, setBusy] = createSignal(false)
  const [errorText, setErrorText] = createSignal<string | null>(null)

  return (
    <DialogPrompt
      title="导入 DeepSeek 历史对话归档"
      subtitle="输入 DeepSeek 导出的 .zip 对话归档本地文件路径"
      value={props.initialPath}
      placeholder="输入本地 .zip 对话归档路径"
      busy={busy()}
      busyText="正在导入历史对话归档…"
      description={() => (
        <box>
          <text fg={theme.text.muted}>请输入本地 `.zip` 格式的 DeepSeek 历史对话导出文件路径。</text>
          <Show when={errorText()}>
            {(err) => <text fg={theme.text.feedback.error.base}>{err()}</text>}
          </Show>
        </box>
      )}
      onConfirm={(rawPath) => {
        const archivePath = rawPath.trim()
        if (!archivePath) {
          const msg = '请输入有效的归档文件路径。'
          setErrorText(msg)
          toast.show({ variant: 'error', title: '导入归档', message: msg })
          return
        }
        setBusy(true)
        setErrorText(null)
        void dispatchDshAction(
          'importChatArchive',
          { path: archivePath, archivePath },
          props.customFetch,
        )
          .then((res) => {
            if (!res.ok) {
              const msg = res.error ?? '导入 DeepSeek 历史对话归档失败'
              // Keep prompt open with inline error AND toast visible on invalid .json or corrupt archive.
              setErrorText(msg)
              toast.show({ variant: 'error', title: '导入失败', message: msg })
              return
            }
            toast.show({
              variant: 'success',
              title: '导入完成',
              message: res.message ?? `已导入历史对话归档 ${archivePath}`,
            })
            dialog.clear()
          })
          .finally(() => setBusy(false))
      }}
    />
  )
}

export function DshFeedbackNotePrompt(props: {
  rating: 'helpful' | 'unhelpful'
  customFetch?: typeof globalThis.fetch
  onBack: () => void
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const [busy, setBusy] = createSignal(false)
  const [errorText, setErrorText] = createSignal<string | null>(null)

  return (
    <DialogPrompt
      title={`评价最近回复：${props.rating === 'helpful' ? '有帮助' : '需改进'}`}
      subtitle="可选填补充说明（不超过 8192 字节）"
      placeholder="补充说明（可留空，直接按回车立即提交）"
      busy={busy()}
      busyText="正在提交反馈…"
      description={() => (
        <box>
          <text fg={theme.text.muted}>
            可输入不超过 {MAX_FEEDBACK_NOTE_BYTES} 字节（UTF-8）的反馈备注，或直接留空按回车提交。
          </text>
          <Show when={errorText()}>
            {(err) => <text fg={theme.text.feedback.error.base}>{err()}</text>}
          </Show>
        </box>
      )}
      onCancel={props.onBack}
      onConfirm={(rawNote) => {
        const byteLength = Buffer.byteLength(rawNote, 'utf8')
        if (byteLength > MAX_FEEDBACK_NOTE_BYTES) {
          const msg = `反馈备注超出 ${MAX_FEEDBACK_NOTE_BYTES} 字节上限（当前 ${byteLength} 字节）。`
          setErrorText(msg)
          toast.show({ variant: 'error', title: '反馈内容过长', message: msg })
          return
        }
        const trimmedNote = rawNote.trim()
        setBusy(true)
        setErrorText(null)
        void dispatchDshAction(
          'submitMessageFeedback',
          {
            rating: props.rating,
            vote: props.rating === 'helpful' ? 'up' : 'down',
            ...(trimmedNote ? { note: trimmedNote } : {}),
          },
          props.customFetch,
        )
          .then((res) => {
            if (!res.ok) {
              const msg = res.error ?? '提交回复反馈失败'
              setErrorText(msg)
              toast.show({ variant: 'error', title: '反馈提交失败', message: msg })
              return
            }
            toast.show({
              variant: 'success',
              title: '感谢反馈',
              message: res.message ?? `已记录“${props.rating === 'helpful' ? '有帮助' : '需改进'}”评价`,
            })
            dialog.clear()
          })
          .finally(() => setBusy(false))
      }}
    />
  )
}

export function DshFeedbackDialog(props: { customFetch?: typeof globalThis.fetch }) {
  const dialog = useDialog()

  const options: DialogSelectOption<'helpful' | 'unhelpful'>[] = [
    {
      title: '有帮助（点赞）',
      value: 'helpful',
      description: '认可最近一条助手回复的质量与准确性',
      searchText: 'helpful upvote good positive 有帮助 点赞 好评',
      footer: '好评',
    },
    {
      title: '需改进（点踩）',
      value: 'unhelpful',
      description: '标记最近一条助手回复存在问题并附带可选说明',
      searchText: 'unhelpful downvote bad issue 需改进 点踩 反馈',
      footer: '需改进',
    },
  ]

  return (
    <DialogSelect
      title="评价最近一条回复"
      placeholder="选择评价结果"
      renderFilter={false}
      options={options}
      onSelect={(option) => {
        dshDialogPush(
          dialog,
          () => (
            <DshFeedbackNotePrompt
              rating={option.value}
              customFetch={props.customFetch}
              onBack={() => dshDialogBack(dialog)}
            />
          ),
          { nodeId: 'dsh:feedback-note', title: '补充反馈说明', transient: true },
        )
      }}
    />
  )
}

function formatGalleryDisplayPath(raw: string | undefined, cwd?: string, home?: string, maxLen = 46): string | undefined {
  if (!raw) return undefined
  let value = raw.trim()
  if (!value) return undefined
  if (/^file:\/\//i.test(value)) {
    try {
      value = decodeURIComponent(value.replace(/^file:\/\//i, ''))
    } catch {
      value = value.replace(/^file:\/\//i, '')
    }
  }
  const norm = value.replace(/\\/g, '/')
  const normCwd = cwd ? cwd.replace(/\\/g, '/').replace(/\/+$/, '') : ''
  const normHome = home ? home.replace(/\\/g, '/').replace(/\/+$/, '') : ''
  if (normCwd && (norm === normCwd || norm.startsWith(`${normCwd}/`))) {
    const rel = norm.slice(normCwd.length).replace(/^\/+/, '')
    if (rel) return rel
  }
  if (normHome && (norm === normHome || norm.startsWith(`${normHome}/`))) {
    return `~/${norm.slice(normHome.length).replace(/^\/+/, '')}`
  }
  if (norm.length <= maxLen) return norm
  const lastSlash = norm.lastIndexOf('/')
  const fileName = lastSlash >= 0 ? norm.slice(lastSlash + 1) : norm
  const keepTail = Math.max(fileName.length + 1, Math.min(28, norm.length))
  if (keepTail + 12 >= maxLen) {
    return `…/${fileName}`
  }
  const headLen = maxLen - keepTail - 1
  return `${norm.slice(0, headLen)}…${norm.slice(norm.length - keepTail)}`
}

export function DshImagesDialog(props: {
  context?: Plugin.Context
  customFetch?: typeof globalThis.fetch
  initialState?: DshStateSnapshot
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const media = tryUseMedia()
  const { state, reload } = useDshSnapshot(props.customFetch, props.initialState)

  onMount(() => dialog.setSize('large'))

  const galleryItems = createMemo<readonly DshRenderedImageEntry[]>(() => {
    const extractMediaKey = (rawUri: string): string => {
      const clean = rawUri.trim()
      if (clean.startsWith('media:')) return `hash:${clean.slice(6).toLowerCase()}`
      const m = /\/api\/(?:experimental|dsh)\/media\/([^/?#]+)/i.exec(clean)
      if (m?.[1]) return `hash:${decodeURIComponent(m[1]).toLowerCase()}`
      return clean
    }
    const base = [...state().renderedImages]
    const seenUris = new Set(base.map((item) => item.uri))
    const seenMediaKeys = new Set(base.map((item) => extractMediaKey(item.uri)))
    const ctx = props.context
    const currentRoute = ctx?.ui.router.current()
    if (ctx && currentRoute?.type === 'session') {
      const messages = ctx.data.session.message.list(currentRoute.sessionID)
      let attachmentIdx = 0
      const pushFilePart = (rawPart: unknown, role: string) => {
        if (!isRecord(rawPart)) return
        const mime = asString(rawPart.mime).trim()
        const rawUrl = (asString(rawPart.url) || asString(rawPart.uri)).trim()
        const rawData = asString(rawPart.data).trim()
        const uri = rawUrl || (rawData ? (rawData.startsWith('data:') ? rawData : `data:${mime || 'image/png'};base64,${rawData}`) : '')
        const mediaKey = uri ? extractMediaKey(uri) : ''
        if (!mime.startsWith('image/') || !uri || seenUris.has(uri) || seenMediaKeys.has(mediaKey)) return
        seenUris.add(uri)
        seenMediaKeys.add(mediaKey)
        attachmentIdx += 1
        const label =
          (asString(rawPart.filename) || asString(rawPart.name) || asString(rawPart.title)).trim() ||
          `会话图片附件 ${attachmentIdx}`
        base.push({
          id: asString(rawPart.id).trim() || `session-img-${attachmentIdx}`,
          label,
          uri,
          mime,
          category: '会话图片附件',
          description: role === 'user' ? '用户输入图片附件' : '工具输出与助手生成图片',
        })
      }
      const sessionDataRec = ctx.data.session as unknown as Record<string, unknown>
      const partStore = isRecord(sessionDataRec.part) ? sessionDataRec.part : undefined
      const listPartsFn =
        partStore && typeof partStore.list === 'function'
          ? (partStore.list as (messageID: string) => readonly unknown[])
          : undefined
      for (const msg of messages) {
        const msgRec = msg as unknown as Record<string, unknown>
        const inlineFiles = Array.isArray(msgRec.files) ? msgRec.files : []
        for (const f of inlineFiles) pushFilePart(f, msg.type)
        const inlineParts = Array.isArray(msgRec.content)
          ? msgRec.content
          : Array.isArray(msgRec.parts)
            ? msgRec.parts
            : listPartsFn
              ? listPartsFn(msg.id)
              : []
        for (const rawPart of inlineParts) {
          if (!isRecord(rawPart)) continue
          if (rawPart.type === 'tool') {
            const toolName = asString(rawPart.name).trim()
            const stateRec = isRecord(rawPart.state) ? rawPart.state : undefined
            const metaRec = isRecord(stateRec?.metadata) ? stateRec.metadata : undefined
            const dshToolName = asString(metaRec?.dshToolName).trim()
            const isMetaInspection = metaRec?.isInspection === true || metaRec?.category === 'read' || metaRec?.kind === 'read'
            const hasMetaClass = typeof metaRec?.isInspection === 'boolean' || typeof metaRec?.category === 'string' || typeof metaRec?.kind === 'string'
            if (isMetaInspection || (!hasMetaClass && (FALLBACK_INSPECTION_RE.test(toolName) || FALLBACK_INSPECTION_RE.test(dshToolName)))) {
              continue
            }
            if (Array.isArray(stateRec?.content)) {
              for (const item of stateRec.content) {
                if (isRecord(item) && item.type === 'file') pushFilePart(item, msg.type)
              }
            }
            continue
          }
          if (rawPart.type === 'file') {
            pushFilePart(rawPart, msg.type)
          } else if (Array.isArray(rawPart.attachments)) {
            for (const att of rawPart.attachments) pushFilePart(att, msg.type)
          }
        }
      }
    }
    return base
  })

  const activeCwd = () => {
    const ctxRec = props.context as unknown as { data?: { path?: { cwd?: string } } } | undefined
    const stateRec = state() as unknown as { cwd?: string }
    return (typeof stateRec.cwd === 'string' && stateRec.cwd.trim()) || ctxRec?.data?.path?.cwd || process.cwd()
  }

  const options = createMemo<DialogSelectOption<number>[]>(() => {
    const cwd = activeCwd()
    const home = typeof process !== 'undefined' ? process.env.HOME : undefined
    return galleryItems().map((img, idx) => {
      const dims = img.width && img.height ? `${img.width}×${img.height}` : undefined
      const displayDesc =
        formatGalleryDisplayPath(img.path, cwd, home)
        ?? formatGalleryDisplayPath(img.description, cwd, home)
        ?? formatGalleryDisplayPath(img.uri, cwd, home)
      return {
        title: img.label,
        value: idx,
        category: img.category,
        description: displayDesc,
        searchText: `${img.label} ${img.category} ${displayDesc ?? ''} ${img.description ?? ''} ${img.mime}`,
        footer: [dims, img.mime].filter(Boolean).join(' · '),
      }
    })
  })

  const openAtIndex = (selectedIndex: number) => {
    const items = galleryItems()
    if (items.length === 0) return
    const safeIndex = Math.max(0, Math.min(items.length - 1, selectedIndex))

    if (media) {
      const mediaItems: MediaItem[] = items.map((entry) => ({
        id: entry.id,
        kind: 'image',
        mime: entry.mime,
        uri: entry.uri,
        name: entry.label,
        ...(entry.path ? { path: entry.path } : {}),
      }))
      dialog.clear()
      media.openViewer(mediaItems, safeIndex)
      return
    }

    const previewItems = items.map((entry) => {
      const item = {
        uri: entry.uri,
        ...(entry.path ? { path: entry.path } : {}),
        mention: { text: entry.label },
      }
      return item
    })
    dshDialogPush(
      dialog,
      () => <DialogImagePreview images={previewItems} initial={safeIndex} />,
      { nodeId: 'dsh:images-preview', title: '图片预览', size: 'large' },
    )
  }

  return (
    <DialogSelect
      title="图片与文档画廊"
      placeholder="筛选会话图片、幻灯片、表格页、PDF 页面或渲染图表…"
      options={options()}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1} paddingBottom={1}>
          <text fg={theme.text.muted}>当前会话暂无已附加的图片或已渲染的文档页面</text>
        </box>
      }
      actions={[
        {
          command: 'dsh.images.refresh',
          bind: 'ctrl+r',
          title: '刷新',
          selection: 'none',
          onTrigger: () => {
            void reload().then(() => {
              toast.show({ variant: 'info', title: '图片与文档画廊', message: '已刷新图像与文档预览列表' })
            })
          },
        },
      ]}
      onSelect={(option) => openAtIndex(option.value)}
    />
  )
}

interface SidebarEntry {
  readonly key: string
  readonly label: string
  readonly statusText: string
  readonly tone: 'success' | 'warning' | 'error' | 'muted'
  readonly onOpen: () => void
}

export function DshSidebarSection(props: {
  context?: Plugin.Context
  sessionID?: string
  customFetch?: typeof globalThis.fetch
  initialState?: DshStateSnapshot
}) {
  const fallbackDialog = (() => {
    try {
      return useDialog()
    } catch {
      return undefined
    }
  })()
  const fallbackTheme = (() => {
    try {
      return useTheme()
    } catch {
      return undefined
    }
  })()

  const [localOpen, setLocalOpen] = createSignal(true)
  const storedView = props.context?.storage.store('sidebar', { initial: { open: true } })
  const isOpen = () => (storedView ? storedView[0].open : localOpen())
  const toggleOpen = () => {
    if (storedView) {
      void storedView[1]((draft) => {
        draft.open = !draft.open
      }).catch(() => {})
      return
    }
    setLocalOpen((prev) => !prev)
  }

  const { state, reload } = useDshSnapshot(props.customFetch, props.initialState, { includeImages: false })

  onMount(() => {
    let refreshTimer: ReturnType<typeof setTimeout> | undefined
    const scheduleReload = () => {
      if (refreshTimer !== undefined) clearTimeout(refreshTimer)
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined
        void reload()
      }, 250)
    }
    const unsubLocal = subscribeDshStateRefresh(scheduleReload)
    const unsubConnected = props.context?.data.on('server.connected', scheduleReload)
    onCleanup(() => {
      if (refreshTimer !== undefined) {
        clearTimeout(refreshTimer)
        refreshTimer = undefined
      }
      unsubLocal()
      unsubConnected?.()
    })
  })

  const showDialog = (render: () => ReturnType<typeof DshTeamDialog>) => {
    if (props.context) {
      props.context.ui.dialog.show(render)
      return
    }
    fallbackDialog?.replace(render)
  }

  const entries = createMemo<SidebarEntry[]>(() => {
    const snap = state()
    const rows: SidebarEntry[] = []

    if (snap.goal) {
      const status = snap.goal.status.toLowerCase()
      const rounds =
        snap.goal.rounds !== undefined && snap.goal.maxRounds !== undefined
          ? ` ${snap.goal.rounds}/${snap.goal.maxRounds}`
          : ''
      rows.push({
        key: `goal:${snap.goal.id}`,
        label: `目标: ${snap.goal.objective}`,
        statusText: `${formatTaskStatusLabel(snap.goal.status)}${rounds}`,
        tone:
          status === 'paused' || status === 'blocked'
            ? 'warning'
            : status === 'active' || status === 'complete'
              ? 'success'
              : 'muted',
        onOpen: () => showDialog(() => <DshTeamDialog customFetch={props.customFetch} />),
      })
    }

    for (const task of snap.team.filter((t) => t.status !== 'completed' && t.status !== 'deleted')) {
      const hasWarn = task.writeScopeWarnings.length > 0
      rows.push({
        key: `team:${task.id}`,
        label: `#${task.id} ${task.title}`,
        statusText: hasWarn ? '范围冲突' : task.ready ? '可就绪' : formatTaskStatusLabel(task.status),
        tone: hasWarn ? 'warning' : task.status === 'in_progress' || task.ready ? 'success' : 'muted',
        onOpen: () => showDialog(() => <DshTeamDialog customFetch={props.customFetch} />),
      })
    }

    for (const sched of snap.schedules.filter((s) => s.enabled)) {
      const failed = sched.lastFiredStatus === 'error' || sched.lastFiredStatus === 'failed'
      rows.push({
        key: `sched:${sched.id}`,
        label: `${sched.schedule} ${sched.prompt}`,
        statusText: failed ? '触发异常' : (sched.lastFiredStatus ? formatTaskStatusLabel(sched.lastFiredStatus) : '运行中'),
        tone: failed ? 'error' : 'success',
        onOpen: () => showDialog(() => <DshScheduleDialog customFetch={props.customFetch} />),
      })
    }

    for (const sub of snap.subagents.filter((s) => s.status === 'running' || s.status === 'failed')) {
      rows.push({
        key: `sub:${sub.id}`,
        label: sub.role ? `${sub.name} (${sub.role})` : sub.name,
        statusText: sub.status === 'running' ? '运行中' : '异常',
        tone: sub.status === 'failed' ? 'error' : 'success',
        onOpen: () => showDialog(() => <DshTeamDialog customFetch={props.customFetch} />),
      })
    }

    return rows
  })

  const theme = () => props.context?.theme ?? fallbackTheme!
  const dotColor = (tone: SidebarEntry['tone']) => {
    const t = theme()
    if (tone === 'success') return t.text.feedback.success.base
    if (tone === 'warning') return t.text.feedback.warning.base
    if (tone === 'error') return t.text.feedback.error.base
    return t.text.muted
  }

  return (
    <Show when={entries().length > 0}>
      <box>
        <box
          flexDirection="row"
          gap={1}
          onMouseDown={() => {
            if (entries().length <= 2) return
            toggleOpen()
          }}
        >
          <Show when={entries().length > 2}>
            <text fg={theme().text.base}>{isOpen() ? '▼' : '▶'}</text>
          </Show>
          <text fg={theme().text.base}>
            <b>协作与任务</b>
            <Show when={!isOpen()}>
              <span style={{ fg: theme().text.muted }}> ({entries().length} 项进行中)</span>
            </Show>
          </text>
        </box>
        <Show when={entries().length <= 2 || isOpen()}>
          <For each={entries()}>
            {(item) => (
              <box flexDirection="row" gap={1} minWidth={0} onMouseUp={(e) => { e.stopPropagation(); item.onOpen() }}>
                <text flexShrink={0} style={{ fg: dotColor(item.tone) }}>
                  •
                </text>
                <text fg={theme().text.base} wrapMode="none" truncate flexGrow={1} flexShrink={1} minWidth={0}>
                  <b>{item.label}</b>
                </text>
                <text
                  fg={item.tone === 'error' ? theme().text.feedback.error.base : theme().text.muted}
                  wrapMode="none"
                  flexShrink={0}
                >
                  {item.statusText}
                </text>
              </box>
            )}
          </For>
        </Show>
      </box>
    </Show>
  )
}

function inferSettingFieldType(
  rawSchema: Record<string, unknown> | undefined,
  currentVal: unknown,
): DshSettingsField['type'] {
  if (rawSchema) {
    if (Array.isArray(rawSchema.enum) && rawSchema.enum.length > 0) return 'enum'
    const t = asString(rawSchema.type).toLowerCase()
    if (t === 'boolean' || t === 'bool') return 'boolean'
    if (t === 'integer' || t === 'int') return 'integer'
    if (t === 'number') return 'number'
    if (t === 'string') return 'string'
    if (t === 'object' || t === 'array' || t === 'dict' || t === 'list') return 'json'
    if (Array.isArray(rawSchema.list)) {
      const constVals = rawSchema.list
        .filter(isRecord)
        .map((item) => item.value)
        .filter((v) => v !== undefined)
      if (constVals.length > 0) return 'enum'
    }
  }
  if (typeof currentVal === 'boolean') return 'boolean'
  if (typeof currentVal === 'number') return Number.isInteger(currentVal) ? 'integer' : 'number'
  if (typeof currentVal === 'string') return 'string'
  if (currentVal !== undefined && currentVal !== null && typeof currentVal === 'object') return 'json'
  return 'string'
}

function extractSchemaDictEntries(
  schema: Record<string, unknown>,
  target: Map<string, Record<string, unknown>>,
): void {
  if (isRecord(schema.properties)) {
    for (const [k, v] of Object.entries(schema.properties)) {
      if (isRecord(v) && !target.has(k)) target.set(k, v)
    }
  }
  if (isRecord(schema.dict)) {
    for (const [k, v] of Object.entries(schema.dict)) {
      if (isRecord(v) && !target.has(k)) target.set(k, v)
    }
  }
  if (Array.isArray(schema.list)) {
    for (const item of schema.list) {
      if (isRecord(item) && (isRecord(item.properties) || isRecord(item.dict) || Array.isArray(item.list))) {
        extractSchemaDictEntries(item, target)
      }
    }
  }
}

function extractDescriptorFields(desc: DshSettingsDescriptor): DshSettingsField[] {
  if (Array.isArray(desc.fields) && desc.fields.length > 0) {
    return [...desc.fields]
  }
  const schema = isRecord(desc.schema) ? desc.schema : {}
  const valMap = isRecord(desc.value) ? desc.value : {}
  const secretNames = new Set(
    (desc.secrets ?? [])
      .map((s) => (typeof s.path === 'string' ? s.path : (Array.isArray(s.path) ? s.path.join('.') : (s.name || s.ref || ''))))
      .filter(Boolean),
  )
  const dict = new Map<string, Record<string, unknown>>()
  extractSchemaDictEntries(schema, dict)
  for (const key of Object.keys(valMap)) {
    if (!dict.has(key)) dict.set(key, {})
  }
  const fields: DshSettingsField[] = []
  for (const [key, fieldSchema] of dict.entries()) {
    const current = valMap[key]
    const enumFromList = Array.isArray(fieldSchema.list)
      ? fieldSchema.list
          .filter(isRecord)
          .filter((item) => 'value' in item && item.type === 'const')
          .map((item) => item.value)
      : undefined
    const enumVals = Array.isArray(fieldSchema.enum)
      ? fieldSchema.enum
      : (enumFromList && enumFromList.length > 0 ? enumFromList : undefined)
    const isSecret =
      secretNames.has(key) ||
      fieldSchema.format === 'password' ||
      /api.?key|secret|token|password/i.test(key)
    const metaDesc =
      asString(fieldSchema.description) ||
      (isRecord(fieldSchema.meta) ? asString(fieldSchema.meta.description) : '') ||
      asString(fieldSchema.title) ||
      undefined
    fields.push({
      key,
      path: [key],
      type: enumVals ? 'enum' : inferSettingFieldType(fieldSchema, current),
      ...(enumVals ? { enum: enumVals } : {}),
      ...(metaDesc ? { description: metaDesc } : {}),
      default: fieldSchema.default,
      current,
      isSecret,
    })
  }
  return fields
}

function formatScalarPreview(value: unknown): string {
  if (value === undefined) return '未设置'
  if (value === null) return '空'
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  if (typeof value === 'number' || typeof value === 'string') {
    const text = String(value)
    return text.length > 20 ? `${text.slice(0, 17)}…` : text
  }
  if (Array.isArray(value)) return `列表 ${value.length} 项`
  if (typeof value === 'object') return `对象 ${Object.keys(value as Record<string, unknown>).length} 项`
  return String(value)
}

function formatSettingDisplayValue(value: unknown, isSecret: boolean): string {
  if (isSecret) return '••••••••'
  if (value === undefined) return '未设置'
  if (value === null) return '空'
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  if (Array.isArray(value)) {
    if (value.length === 0) return '空列表（0 项）'
    const allScalar = value.every(item => item === null || ['string', 'number', 'boolean'].includes(typeof item))
    if (allScalar && value.length <= 3) {
      const joined = value.map(item => (typeof item === 'boolean' ? (item ? '开启' : '关闭') : String(item))).join(', ')
      if (joined.length <= 36) return joined
    }
    return `共 ${value.length} 项`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length === 0) return '默认配置（0 项）'
    const preview = entries
      .slice(0, 2)
      .map(([k, v]) => `${k}: ${formatScalarPreview(v)}`)
      .join(' · ')
    if (entries.length <= 2 && preview.length <= 36) return preview
    return `共 ${entries.length} 项配置`
  }
  const text = String(value)
  return text.length > 36 ? `${text.slice(0, 33)}…` : text
}

function isPlainObjectValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function DshSettingsDialog(props: {
  customFetch?: typeof globalThis.fetch
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const [descriptors, setDescriptors] = createSignal<DshSettingsDescriptor[]>([])
  const [available, setAvailable] = createSignal(true)
  const [loading, setLoading] = createSignal(true)
  const [busy, setBusy] = createSignal(false)
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  const loadDescriptors = async () => {
    setLoading(true)
    try {
      const res = await fetchFn()(DSH_SETTINGS_URL)
      if (!res.ok) {
        setAvailable(false)
        setDescriptors([])
        return
      }
      const data = await res.json() as { available?: boolean; descriptors?: DshSettingsDescriptor[] }
      setAvailable(data.available !== false)
      setDescriptors(Array.isArray(data.descriptors) ? data.descriptors : [])
    } catch {
      setAvailable(false)
      setDescriptors([])
    } finally {
      setLoading(false)
    }
  }

  onMount(() => {
    dialog.setSize('large')
    void loadDescriptors()
  })

  type SettingOptionVal = {
    ns: string
    field: DshSettingsField
    revision?: number
  }

  const options = createMemo<DialogSelectOption<SettingOptionVal>[]>(() => {
    const out: DialogSelectOption<SettingOptionVal>[] = []
    for (const desc of descriptors()) {
      const ns = (desc.ns || desc.namespace || '').trim()
      if (!ns) continue
      const category = desc.title ? `${ns}（${desc.title}）` : ns
      const fields = extractDescriptorFields(desc)
      if (fields.length === 0) {
        out.push({
          title: '  └─ （当前无公开字段）',
          value: {
            ns,
            field: { key: '', path: [], type: 'string', description: '该命名空间暂未公开可编辑字段' },
            revision: desc.revision,
          },
          category,
          description: desc.description || '可在配置文件中查看',
          footer: '只读',
          searchText: `${ns} ${desc.title ?? ''} ${desc.description ?? ''}`,
        })
        continue
      }
      fields.forEach((field, idx) => {
        const prefix = idx === fields.length - 1 ? '  └─ ' : '  ├─ '
        const isSecret = Boolean(field.isSecret)
        out.push({
          title: `${prefix}${field.key}`,
          value: { ns, field, revision: desc.revision },
          category,
          description: field.description || `类型：${field.type}`,
          footer: formatSettingDisplayValue(field.current, isSecret),
          searchText: `${ns} ${desc.title ?? ''} ${field.key} ${field.description ?? ''} ${field.type}`,
        })
      })
    }
    return out
  })

  const applySettingOp = async (
    ns: string,
    path: readonly string[],
    keyLabel: string,
    nextValue: unknown,
    expectedRevision?: number,
  ) => {
    if (busy()) return
    setBusy(true)
    try {
      const res = await fetchFn()(DSH_SETTINGS_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ns,
          ops: [{ op: 'set', path: path.length > 0 ? [...path] : [keyLabel], value: nextValue }],
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        }),
      })
      const body = await res.json().catch(() => ({})) as { ok?: boolean; error?: { message?: string }; descriptors?: DshSettingsDescriptor[] }
      if (!res.ok || body.ok === false) {
        toast.show({
          variant: 'error',
          title: '运行设置',
          message: body.error?.message || `更新 ${ns}.${keyLabel} 失败 (HTTP ${String(res.status)})`,
        })
        return
      }
      if (Array.isArray(body.descriptors)) setDescriptors(body.descriptors)
      toast.show({ variant: 'success', title: '运行设置', message: `已更新 ${ns}.${keyLabel}` })
    } finally {
      setBusy(false)
    }
  }

  const openRawJsonPrompt = (
    ns: string,
    fieldPath: readonly string[],
    label: string,
    currentVal: unknown,
    revision: number | undefined,
    onBack: () => void,
  ) => {
    const initialText = currentVal === undefined ? '' : JSON.stringify(currentVal, null, 2)
    dshDialogPush(
      dialog,
      () => (
        <DialogPrompt
          title={`进阶：编辑原始 JSON（${ns}.${label}）`}
          subtitle="仅建议熟悉配置结构的进阶用户直接编辑 JSON 文本"
          placeholder="输入 JSON 格式配置"
          value={initialText}
          submitLabel="保存"
          onCancel={onBack}
          onConfirm={(raw) => {
            const trimmed = raw.trim()
            let parsed: unknown = null
            try {
              parsed = trimmed ? JSON.parse(trimmed) : null
            } catch {
              toast.show({ variant: 'error', title: '格式错误', message: '请输入有效的 JSON 内容' })
              return
            }
            void applySettingOp(ns, fieldPath, label, parsed, revision).then(() => {
              dshDialogBack(dialog)
            })
          }}
        />
      ),
      { nodeId: `dsh:settings-json:${ns}.${label}`, title: `编辑 ${label}`, transient: true },
    )
  }

  const parseScalarInput = (raw: string, template: unknown): { ok: true; value: unknown } | { ok: false } => {
    const trimmed = raw.trim()
    if (typeof template === 'number') {
      const num = Number(trimmed)
      if (!trimmed || !Number.isFinite(num)) return { ok: false }
      return { ok: true, value: Number.isInteger(template) ? Math.trunc(num) : num }
    }
    if (typeof template === 'boolean') {
      if (trimmed === 'true' || trimmed === '开启' || trimmed === '1') return { ok: true, value: true }
      if (trimmed === 'false' || trimmed === '关闭' || trimmed === '0') return { ok: true, value: false }
      return { ok: false }
    }
    return { ok: true, value: trimmed }
  }

  const openObjectEditor = (
    ns: string,
    basePath: readonly string[],
    label: string,
    currentObj: Record<string, unknown>,
    revision: number | undefined,
    onBack: () => void,
    inPlace = false,
  ) => {
    const reopen = (nextObj: Record<string, unknown>) => {
      openObjectEditor(ns, basePath, label, nextObj, revision, onBack, true)
    }
    const entries = Object.entries(currentObj)
    const opts: DialogSelectOption<{ kind: 'child' | 'add' | 'raw' | 'back'; key?: string }>[] = entries.map(([k, v], idx) => {
      const prefix = idx === entries.length - 1 ? '  └─ ' : '  ├─ '
      const isChildSecret = /api.?key|secret|token|password/i.test(k)
      return {
        title: `${prefix}${k}`,
        value: { kind: 'child' as const, key: k },
        category: '子配置项',
        description: isPlainObjectValue(v)
          ? '回车进入子配置编辑器'
          : (Array.isArray(v) ? '回车进入列表编辑器' : (typeof v === 'boolean' ? '回车直接切换开关' : '回车修改此项内容')),
        footer: formatSettingDisplayValue(v, isChildSecret),
      }
    })
    opts.push({
      title: '+ 新增配置字段',
      value: { kind: 'add' },
      category: '编辑操作',
      description: '交互式输入新字段名与取值',
      footer: 'Enter',
    })
    opts.push({
      title: '← 返回设置主面板',
      value: { kind: 'back' },
      category: '编辑操作',
      description: '放弃未保存更改并返回上级',
      footer: 'Esc',
    })
    opts.push({
      title: '进阶：编辑原始 JSON',
      value: { kind: 'raw' },
      category: '进阶选项',
      description: '仅面向进阶用户直接修改原始 JSON 对象',
      footer: 'JSON',
    })

    const openObjDialog = inPlace ? dshDialogReplaceTop : dshDialogPush
    openObjDialog(
      dialog,
      () => (
        <DialogSelect
          title={`编辑对象配置：${ns}.${label}`}
          description={`共 ${entries.length} 个子配置项 · 使用方向键选择并通过回车交互式编辑`}
          placeholder="搜索子配置字段"
          options={opts}
          onSelect={(picked) => {
            if (picked.value.kind === 'back') {
              onBack()
              return
            }
            if (picked.value.kind === 'raw') {
              openRawJsonPrompt(ns, basePath, label, currentObj, revision, () => dshDialogBack(dialog))
              return
            }
            if (picked.value.kind === 'add') {
              dshDialogPush(
                dialog,
                () => (
                  <DialogPrompt
                    title={`新增字段（${ns}.${label}）`}
                    subtitle="第 1 步：输入新配置字段名称"
                    placeholder="输入配置字段名称"
                    submitLabel="下一步"
                    onCancel={() => dshDialogBack(dialog)}
                    onConfirm={(rawKey) => {
                      const newKey = rawKey.trim()
                      if (!newKey) return
                      dshDialogReplaceTop(
                        dialog,
                        () => (
                          <DialogPrompt
                            title={`设置字段值：${newKey}`}
                            subtitle="第 2 步：输入该字段的字符串或数字取值"
                            placeholder="输入字段取值"
                            submitLabel="添加并保存"
                            onCancel={() => dshDialogBack(dialog)}
                            onConfirm={(rawVal) => {
                              const trimmedVal = rawVal.trim()
                              const nextVal: unknown =
                                trimmedVal === 'true'
                                  ? true
                                  : (trimmedVal === 'false'
                                    ? false
                                    : (trimmedVal !== '' && Number.isFinite(Number(trimmedVal)) ? Number(trimmedVal) : trimmedVal))
                              const nextObj = { ...currentObj, [newKey]: nextVal }
                              void applySettingOp(ns, basePath, label, nextObj, revision).then(() => {
                                dshDialogBack(dialog)
                                reopen(nextObj)
                              })
                            }}
                          />
                        ),
                        { nodeId: `dsh:settings-object-add-val:${ns}.${label}`, title: `设置字段值 ${newKey}`, transient: true },
                      )
                    }}
                  />
                ),
                { nodeId: `dsh:settings-object-add-key:${ns}.${label}`, title: `新增字段 ${label}`, transient: true },
              )
              return
            }
            const childKey = picked.value.key
            if (!childKey) return
            const childVal = currentObj[childKey]
            if (/api.?key|secret|token|password/i.test(childKey)) {
              toast.show({ variant: 'info', title: `${ns}.${label}.${childKey}`, message: '敏感字段已隐藏，请前往 /account 管理' })
              return
            }
            if (typeof childVal === 'boolean') {
              const nextObj = { ...currentObj, [childKey]: !childVal }
              void applySettingOp(ns, basePath, label, nextObj, revision).then(() => {
                reopen(nextObj)
              })
              return
            }
            if (isPlainObjectValue(childVal)) {
              openObjectEditor(ns, [...basePath, childKey], `${label}.${childKey}`, childVal, revision, () => dshDialogBack(dialog))
              return
            }
            if (Array.isArray(childVal)) {
              openArrayEditor(ns, [...basePath, childKey], `${label}.${childKey}`, childVal, revision, () => dshDialogBack(dialog))
              return
            }
            dshDialogPush(
              dialog,
              () => (
                <DialogPrompt
                  title={`修改 ${label}.${childKey}`}
                  subtitle="输入新的取值并回车保存"
                  placeholder="输入字段取值"
                  value={childVal === undefined || childVal === null ? '' : String(childVal)}
                  submitLabel="保存"
                  onCancel={() => dshDialogBack(dialog)}
                  onConfirm={(raw) => {
                    const parsed = parseScalarInput(raw, childVal)
                    if (!parsed.ok) {
                      toast.show({ variant: 'error', title: '格式错误', message: '请输入有效的数字或开关取值' })
                      return
                    }
                    const nextObj = { ...currentObj, [childKey]: parsed.value }
                    void applySettingOp(ns, basePath, label, nextObj, revision).then(() => {
                      dshDialogBack(dialog)
                      reopen(nextObj)
                    })
                  }}
                />
              ),
              { nodeId: `dsh:settings-object-edit:${ns}.${label}.${childKey}`, title: `修改 ${childKey}`, transient: true },
            )
          }}
        />
      ),
      { nodeId: `dsh:settings-object:${ns}.${label}`, title: `对象配置：${label}`, size: 'large' },
    )
  }

  const openArrayEditor = (
    ns: string,
    basePath: readonly string[],
    label: string,
    currentArr: unknown[],
    revision: number | undefined,
    onBack: () => void,
    inPlace = false,
  ) => {
    const reopen = (nextArr: unknown[]) => {
      openArrayEditor(ns, basePath, label, nextArr, revision, onBack, true)
    }
    const opts: DialogSelectOption<{ kind: 'item' | 'add' | 'raw' | 'back'; index?: number }>[] = currentArr.map((item, idx) => {
      const prefix = idx === currentArr.length - 1 ? '  └─ ' : '  ├─ '
      return {
        title: `${prefix}#${idx + 1} ${formatSettingDisplayValue(item, false)}`,
        value: { kind: 'item' as const, index: idx },
        category: '列表条目',
        description: '回车修改或删除此条目',
        footer: `第 ${idx + 1} 项`,
      }
    })
    opts.push({
      title: '+ 添加新条目',
      value: { kind: 'add' },
      category: '编辑操作',
      description: '交互式向列表末尾添加新条目',
      footer: 'Enter',
    })
    opts.push({
      title: '← 返回设置主面板',
      value: { kind: 'back' },
      category: '编辑操作',
      description: '返回上级设置界面',
      footer: 'Esc',
    })
    opts.push({
      title: '进阶：编辑原始 JSON',
      value: { kind: 'raw' },
      category: '进阶选项',
      description: '仅面向进阶用户直接修改原始 JSON 数组',
      footer: 'JSON',
    })

    const openArrDialog = inPlace ? dshDialogReplaceTop : dshDialogPush
    openArrDialog(
      dialog,
      () => (
        <DialogSelect
          title={`编辑列表配置：${ns}.${label}`}
          description={`共 ${currentArr.length} 个条目 · 可交互式添加、修改或删除`}
          placeholder="搜索列表条目"
          options={opts}
          onSelect={(picked) => {
            if (picked.value.kind === 'back') {
              onBack()
              return
            }
            if (picked.value.kind === 'raw') {
              openRawJsonPrompt(ns, basePath, label, currentArr, revision, () => dshDialogBack(dialog))
              return
            }
            if (picked.value.kind === 'add') {
              dshDialogPush(
                dialog,
                () => (
                  <DialogPrompt
                    title={`添加新条目（${ns}.${label}）`}
                    subtitle="输入新列表条目的取值"
                    placeholder="输入条目内容"
                    submitLabel="添加并保存"
                    onCancel={() => dshDialogBack(dialog)}
                    onConfirm={(raw) => {
                      const trimmed = raw.trim()
                      if (!trimmed) return
                      const nextArr = [...currentArr, trimmed]
                      void applySettingOp(ns, basePath, label, nextArr, revision).then(() => {
                        dshDialogBack(dialog)
                        reopen(nextArr)
                      })
                    }}
                  />
                ),
                { nodeId: `dsh:settings-array-add:${ns}.${label}`, title: '添加列表条目', transient: true },
              )
              return
            }
            const idx = picked.value.index
            if (idx === undefined || idx < 0 || idx >= currentArr.length) return
            const targetItem = currentArr[idx]
            dshDialogPush(
              dialog,
              () => (
                <DialogSelect
                  title={`操作条目 #${idx + 1}`}
                  description={formatSettingDisplayValue(targetItem, false)}
                  placeholder="选择条目操作"
                  options={[
                    { title: '修改此条目', value: 'edit', description: '编辑该条目的取值', footer: 'Enter' },
                    { title: '删除此条目', value: 'delete', description: '从列表中移除该条目', footer: '移除' },
                    { title: '← 返回列表', value: 'back', description: '返回列表编辑界面', footer: 'Esc' },
                  ]}
                  onSelect={(actionOpt) => {
                    if (actionOpt.value === 'back') {
                      dshDialogBack(dialog)
                      return
                    }
                    if (actionOpt.value === 'delete') {
                      const nextArr = currentArr.filter((_, i) => i !== idx)
                      void applySettingOp(ns, basePath, label, nextArr, revision).then(() => {
                        dshDialogBack(dialog)
                        reopen(nextArr)
                      })
                      return
                    }
                    if (isPlainObjectValue(targetItem)) {
                      openObjectEditor(ns, [...basePath, String(idx)], `${label}[${idx}]`, targetItem, revision, () => dshDialogBack(dialog))
                      return
                    }
                    dshDialogPush(
                      dialog,
                      () => (
                        <DialogPrompt
                          title={`修改条目 #${idx + 1}`}
                          subtitle="输入修改后的内容"
                          placeholder="输入条目内容"
                          value={targetItem === undefined || targetItem === null ? '' : String(targetItem)}
                          submitLabel="保存"
                          onCancel={() => dshDialogBack(dialog)}
                          onConfirm={(raw) => {
                            const parsed = parseScalarInput(raw, targetItem)
                            if (!parsed.ok) {
                              toast.show({ variant: 'error', title: '格式错误', message: '请输入有效取值' })
                              return
                            }
                            const nextArr = currentArr.map((item, i) => (i === idx ? parsed.value : item))
                            void applySettingOp(ns, basePath, label, nextArr, revision).then(() => {
                              dshDialogBack(dialog)
                              dshDialogBack(dialog)
                              reopen(nextArr)
                            })
                          }}
                        />
                      ),
                      { nodeId: `dsh:settings-array-edit:${ns}.${label}[${idx}]`, title: `修改条目 #${idx + 1}`, transient: true },
                    )
                  }}
                />
              ),
              { nodeId: `dsh:settings-array-item:${ns}.${label}[${idx}]`, title: `操作条目 #${idx + 1}`, size: 'medium' },
            )
          }}
        />
      ),
      { nodeId: `dsh:settings-array:${ns}.${label}`, title: `列表配置：${label}`, size: 'large' },
    )
  }

  return (
    <DialogSelect
      title="宿主与插件运行设置"
      description={
        loading()
          ? '正在读取宿主与插件运行设置…'
          : (!available() ? '当前宿主未启用运行设置服务' : `共 ${descriptors().length} 个命名空间 · 密钥类敏感项已自动隐藏`)
      }
      placeholder="搜索命名空间或参数名称"
      options={options()}
      locked={busy() || loading()}
      footer={<text fg={theme.text.muted}>回车切换开关、进入交互式子编辑器或打开编辑框；密钥请前往 /account 修改</text>}
      onSelect={(option) => {
        const { ns, field, revision } = option.value
        if (!field.key) return
        if (field.isSecret) {
          toast.show({
            variant: 'info',
            title: `${ns}.${field.key}`,
            message: '密钥等敏感信息已自动隐藏，请前往 /account 管理',
          })
          return
        }
        if (field.type === 'boolean') {
          void applySettingOp(ns, field.path, field.key, !Boolean(field.current), revision)
          return
        }
        if (field.type === 'enum' && Array.isArray(field.enum) && field.enum.length > 0) {
          dshDialogPush(
            dialog,
            () => (
              <DialogSelect
                title={`选择 ${ns}.${field.key}`}
                options={field.enum!.map((v) => ({
                  title: String(v),
                  value: v,
                  footer: v === field.current ? '当前值' : '',
                }))}
                current={field.current}
                onSelect={(picked) => {
                  void applySettingOp(ns, field.path, field.key, picked.value, revision).then(() => {
                    dshDialogBack(dialog)
                  })
                }}
              />
            ),
            { nodeId: `dsh:settings-enum:${ns}.${field.key}`, title: `选择 ${field.key}`, transient: true },
          )
          return
        }
        if (Array.isArray(field.current)) {
          openArrayEditor(ns, field.path, field.key, [...field.current], revision, () => {
            dshDialogBack(dialog)
          })
          return
        }
        if (isPlainObjectValue(field.current) || field.type === 'json') {
          const objVal = isPlainObjectValue(field.current) ? field.current : {}
          openObjectEditor(ns, field.path, field.key, { ...objVal }, revision, () => {
            dshDialogBack(dialog)
          })
          return
        }
        const initialText = field.current === undefined ? '' : String(field.current)
        const fieldTypeLabelMap: Record<string, string> = {
          number: '数值',
          integer: '整数',
          string: '文本',
          boolean: '开关',
          json: '结构化配置',
        }
        const fieldTypeLabel = fieldTypeLabelMap[field.type] ?? '配置'
        dshDialogPush(
          dialog,
          () => (
            <DialogPrompt
              title={`编辑 ${ns}.${field.key}`}
              subtitle={field.description || `请输入新的${fieldTypeLabel}值`}
              placeholder={`输入${fieldTypeLabel}值`}
              value={initialText}
              submitLabel="保存"
              onCancel={() => dshDialogBack(dialog)}
              onConfirm={(raw) => {
                const trimmed = raw.trim()
                let parsed: unknown = trimmed
                if (field.type === 'number' || field.type === 'integer') {
                  const num = Number(trimmed)
                  if (!trimmed || !Number.isFinite(num)) {
                    toast.show({ variant: 'error', title: '格式错误', message: '请输入有效的数字' })
                    return
                  }
                  parsed = field.type === 'integer' ? Math.trunc(num) : num
                }
                void applySettingOp(ns, field.path, field.key, parsed, revision).then(() => {
                  dshDialogBack(dialog)
                })
              }}
            />
          ),
          { nodeId: `dsh:settings-scalar:${ns}.${field.key}`, title: `编辑 ${field.key}`, transient: true },
        )
      }}
    />
  )
}

interface DshUpdateVersionItem {
  readonly version: string
  readonly publishedAt?: string
  readonly tags: readonly string[]
  readonly prerelease: boolean
  readonly deprecated?: string
  readonly bundle: boolean
  readonly compatible: boolean
  readonly incompatibleReason?: string
}

interface DshUpdateLogItem {
  readonly timestamp: number
  readonly requestId?: string
  readonly jobId: string
  readonly stream: 'stdout' | 'stderr'
  readonly text: string
  readonly exitCode?: number | null
}

interface DshUpdateStatusData {
  readonly pluginUpdate: {
    readonly available: boolean
    readonly targetBundle: string | null
    readonly installedVersion: string | null
    readonly updateKind: 'registry' | 'git' | 'local' | null
    readonly latestVersion: string | null
    readonly hasUpdate: boolean
    readonly versions: readonly DshUpdateVersionItem[]
    readonly omittedVersions: number
    readonly status: string
    readonly step: string | null
    readonly activeRequestId: string | null
    readonly lastCheckedAt: string | null
    readonly lastResult: {
      readonly from: string
      readonly to: string
      readonly step: string
      readonly application: string
      readonly restartReason?: string
      readonly error?: string
      readonly restored: boolean
    } | null
    readonly logs: readonly DshUpdateLogItem[]
    readonly error: string | null
  }
  readonly upstreamSync: {
    readonly present: boolean
    readonly schemaVersion: number
    readonly upstreamRepo: string
    readonly upstreamTag: string
    readonly upstreamCommit: string
    readonly syncedAt: string | null
    readonly opentuiVersion: string | null
    readonly opentuiPackages: readonly string[]
    readonly protectedLocalFiles: readonly string[]
    readonly hygieneGates: Readonly<Record<string, unknown>>
    readonly remoteStatus: 'skipped' | 'offline' | 'up-to-date' | 'update-available'
    readonly latestRemoteTag: string | null
    readonly lastCheckedAt: string | null
    readonly error: string | null
  }
  readonly settings: {
    readonly autoCheckUpdates: boolean
    readonly updateCheckIntervalHours: number
    readonly updateSource: 'registry' | 'git'
    readonly upstreamRepo: string
  }
}

function formatUpdateStepLabel(step: string | null): string {
  switch (step) {
    case 'checking': return '正在检查版本'
    case 'removing': return '正在卸载旧版'
    case 'installing': return '正在安装新版'
    case 'restoring': return '更新失败正在自动回滚'
    default: return '空闲'
  }
}

function formatRestartReasonLabel(reason?: string): string {
  switch (reason) {
    case 'no-hmr': return '当前运行模式未启用热更新'
    case 'package-moved': return '包安装路径已变更'
    case 'host-module': return '涉及宿主进程已导入模块'
    case 'unmanaged-plugin': return '涉及非 Loader 托管插件'
    case 'module-comparison': return '无法比对已加载模块与磁盘文件'
    default: return reason ? `原因：${reason}` : '请重启宿主进程以应用变更'
  }
}

function formatRemoteStatusLabel(status: string): string {
  switch (status) {
    case 'up-to-date': return '已与远端最新标签一致'
    case 'update-available': return '远端存在新标签'
    case 'offline': return '离线或网络不可达'
    default: return '未发起远端联网检查'
  }
}

const UPDATE_STATUS_CACHE_TTL_MS = 10_000
let cachedUpdateStatus: { data: DshUpdateStatusData; at: number } | null = null

export function DshUpdateDialog(props: {
  customFetch?: typeof globalThis.fetch
  initialStatus?: DshUpdateStatusData | null
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const seeded = props.initialStatus ?? (
    cachedUpdateStatus && Date.now() - cachedUpdateStatus.at < UPDATE_STATUS_CACHE_TTL_MS
      ? cachedUpdateStatus.data
      : null
  )
  const [statusData, setStatusData] = createSignal<DshUpdateStatusData | null>(seeded)
  const [loading, setLoading] = createSignal(!seeded)
  const [busy, setBusy] = createSignal(false)
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  const loadStatus = async (force = false) => {
    if (!force && !props.customFetch && cachedUpdateStatus && Date.now() - cachedUpdateStatus.at < UPDATE_STATUS_CACHE_TTL_MS) {
      setStatusData(cachedUpdateStatus.data)
      setLoading(false)
      return
    }
    try {
      const res = await fetchFn()(DSH_UPDATE_STATUS_URL)
      if (!res.ok) return
      const data = await res.json() as DshUpdateStatusData
      if (!props.customFetch) cachedUpdateStatus = { data, at: Date.now() }
      setStatusData(data)
    } catch {
      // Leave previous snapshot in place on transient read failure.
    } finally {
      setLoading(false)
    }
  }

  onMount(() => {
    dialog.setSize('large')
    if (!seeded) void loadStatus()
    const unsub = subscribeDshStateRefresh(() => {
      void loadStatus(true)
    })
    const timer = setInterval(() => {
      if (statusData()?.pluginUpdate.status === 'updating' || busy()) {
        void loadStatus(true)
      }
    }, 300)
    timer.unref?.()
    onCleanup(() => {
      clearInterval(timer)
      unsub()
    })
  })

  const runCheck = async () => {
    if (busy()) return
    setBusy(true)
    try {
      const res = await fetchFn()(DSH_UPDATE_CHECK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ checkUpstreamRemote: false }),
      })
      if (res.ok) {
        const data = await res.json() as DshUpdateStatusData
        setStatusData(data)
        const latest = data.pluginUpdate.latestVersion
        if (data.pluginUpdate.hasUpdate && latest) {
          toast.show({ variant: 'info', title: '插件更新', message: `检测到可用新版本 v${latest}` })
        } else if (!data.pluginUpdate.available) {
          toast.show({ variant: 'warning', title: '插件更新', message: '当前宿主未挂载插件管理服务' })
        } else {
          toast.show({ variant: 'success', title: '插件更新', message: '当前已是最新兼容版本' })
        }
      }
    } finally {
      setBusy(false)
    }
  }

  const runApply = async (version: string) => {
    if (busy()) return
    const snap = statusData()
    const requestId = `tui-upd-${Date.now().toString(36)}`
    setBusy(true)
    try {
      const res = await fetchFn()(DSH_UPDATE_APPLY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(snap?.pluginUpdate.targetBundle ? { bundleName: snap.pluginUpdate.targetBundle } : {}),
          version,
          requestId,
        }),
      })
      const body = await res.json().catch(() => ({})) as {
        from?: string
        to?: string
        application?: string
        restartReason?: string
        error?: string
        restored?: boolean
      }
      await loadStatus()
      if (body.application === 'applied') {
        toast.show({ variant: 'success', title: '插件更新', message: `已热更新生效：v${body.from ?? ''} -> v${body.to ?? version}` })
      } else if (body.application === 'restart-required') {
        toast.show({
          variant: 'warning',
          title: '插件更新',
          message: `已安装完成，请重启宿主进程生效（${formatRestartReasonLabel(body.restartReason)}）`,
        })
      } else if (body.application === 'cancelled') {
        toast.show({ variant: 'info', title: '插件更新', message: '已取消更新' })
      } else if (body.restored) {
        toast.show({ variant: 'error', title: '插件更新', message: `安装失败，已自动回滚至 v${body.from ?? ''}` })
      } else {
        toast.show({ variant: 'error', title: '插件更新', message: body.error || '更新失败' })
      }
    } finally {
      setBusy(false)
    }
  }

  const runCancel = async () => {
    const reqId = statusData()?.pluginUpdate.activeRequestId
    if (!reqId) return
    const res = await fetchFn()(DSH_UPDATE_CANCEL_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: reqId }),
    })
    const body = await res.json().catch(() => ({})) as { outcome?: string }
    const msg = body.outcome === 'cancelled'
      ? '已取消更新'
      : body.outcome === 'too-late'
        ? '已进入生效阶段，无法取消'
        : '当前没有可取消的更新任务'
    toast.show({ variant: 'info', title: '插件更新', message: msg })
    await loadStatus()
  }

  const options = createMemo<DialogSelectOption<{ kind: string; version?: string }>[]>(() => {
    const out: DialogSelectOption<{ kind: string; version?: string }>[] = []
    const snap = statusData()
    const pu = snap?.pluginUpdate
    if (pu?.activeRequestId) {
      out.push({
        title: '取消当前更新任务',
        value: { kind: 'cancel' },
        description: `当前阶段：${formatUpdateStepLabel(pu.step)}`,
        footer: pu.activeRequestId,
        searchText: 'cancel 取消 更新',
      })
    }
    out.push({
      title: '立即检查更新',
      value: { kind: 'check' },
      description: pu?.lastCheckedAt ? `上次检查：${pu.lastCheckedAt}` : '尚未执行检查',
      footer: snap?.settings.autoCheckUpdates ? '自动检查已开启' : '自动检查已关闭',
      searchText: 'check 检查 更新',
    })
    for (const ver of pu?.versions ?? []) {
      const badge = ver.compatible
        ? (ver.deprecated ? '已弃用' : (ver.tags.includes('latest') ? '最新稳定版' : '兼容'))
        : '不兼容'
      out.push({
        title: `升级至 v${ver.version}`,
        value: { kind: 'apply', version: ver.version },
        description: ver.incompatibleReason || ver.deprecated || ver.publishedAt || '点击回车执行升级',
        footer: badge,
        searchText: `${ver.version} ${ver.tags.join(' ')}`,
      })
    }
    out.push({
      title: '查看上游终端基线同步状态',
      value: { kind: 'upstream' },
      description: snap?.upstreamSync.upstreamTag
        ? `当前锁定标签：${snap.upstreamSync.upstreamTag}`
        : '查看本地锁文件与静态门禁阈值',
      footer: '/upstream-sync',
      searchText: 'upstream 同步 基线',
    })
    return out
  })

  const statusSummary = createMemo(() => {
    const snap = statusData()
    if (loading()) return '正在读取更新状态…'
    if (!snap) return '未能读取更新状态'
    const pu = snap.pluginUpdate
    if (!pu.available) return '当前宿主未挂载插件管理服务，已降级为只读状态'
    const current = pu.installedVersion ? `v${pu.installedVersion}` : '未记录'
    const latest = pu.latestVersion ? `v${pu.latestVersion}` : '暂无更高版本'
    if (pu.status === 'updating') return `${formatUpdateStepLabel(pu.step)}（当前 ${current}）`
    if (pu.lastResult) {
      const r = pu.lastResult
      if (r.application === 'applied') return `已热更新生效：v${r.from} -> v${r.to}`
      if (r.application === 'restart-required') return `已安装完成，请重启宿主进程生效（${formatRestartReasonLabel(r.restartReason)}）`
      if (r.application === 'cancelled') return `已取消更新（保持 v${r.from}）`
      if (r.restored) return `安装失败，已自动回滚至 v${r.from}`
      if (r.application === 'failed') return `更新失败：${r.error || '未返回'}`
    }
    return `当前 ${current} | 最新 ${latest} | 自动检查：${snap.settings.autoCheckUpdates ? '开启' : '关闭'}`
  })

  const logTail = createMemo(() => {
    const logs = statusData()?.pluginUpdate.logs ?? []
    return logs.slice(-5).map((item) => item.text.replace(/\s+$/u, '')).filter(Boolean)
  })

  return (
    <DialogSelect
      title="插件自动更新与版本管理"
      description={statusSummary()}
      placeholder="选择操作或目标版本"
      options={options()}
      locked={loading() || busy()}
      footer={
        <box flexDirection="column">
          <Show when={logTail().length > 0}>
            <For each={logTail()}>
              {(line) => <text fg={theme.text.muted} wrapMode="none" truncate>{line}</text>}
            </For>
          </Show>
          <text fg={theme.text.muted}>回车执行所选操作；更新进行中可选择取消任务</text>
        </box>
      }
      onSelect={(option) => {
        if (option.value.kind === 'check') {
          void runCheck()
        } else if (option.value.kind === 'cancel') {
          void runCancel()
        } else if (option.value.kind === 'apply' && option.value.version) {
          void runApply(option.value.version)
        } else if (option.value.kind === 'upstream') {
          dshDialogPush(dialog, () => <DshUpstreamSyncDialog customFetch={props.customFetch} initialStatus={statusData()} />, { nodeId: 'dsh:upstream-sync', title: '上游同步', size: 'large' })
        }
      }}
    />
  )
}

export function DshUpstreamSyncDialog(props: {
  customFetch?: typeof globalThis.fetch
  initialStatus?: DshUpdateStatusData | null
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const seeded = props.initialStatus ?? (
    cachedUpdateStatus && Date.now() - cachedUpdateStatus.at < UPDATE_STATUS_CACHE_TTL_MS
      ? cachedUpdateStatus.data
      : null
  )
  const [statusData, setStatusData] = createSignal<DshUpdateStatusData | null>(seeded)
  const [loading, setLoading] = createSignal(!seeded)
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  const loadStatus = async (force = false) => {
    if (!force && !props.customFetch && cachedUpdateStatus && Date.now() - cachedUpdateStatus.at < UPDATE_STATUS_CACHE_TTL_MS) {
      setStatusData(cachedUpdateStatus.data)
      setLoading(false)
      return
    }
    try {
      const res = await fetchFn()(DSH_UPDATE_STATUS_URL)
      if (!res.ok) return
      const data = await res.json() as DshUpdateStatusData
      if (!props.customFetch) cachedUpdateStatus = { data, at: Date.now() }
      setStatusData(data)
    } finally {
      setLoading(false)
    }
  }

  onMount(() => {
    dialog.setSize('large')
    if (!seeded) void loadStatus()
  })

  const runRemoteCheck = async () => {
    const res = await fetchFn()(DSH_UPDATE_CHECK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ checkUpstreamRemote: true }),
    })
    if (res.ok) {
      const data = await res.json() as DshUpdateStatusData
      setStatusData(data)
      toast.show({
        variant: data.upstreamSync.remoteStatus === 'offline' ? 'warning' : 'info',
        title: '上游基线检查',
        message: formatRemoteStatusLabel(data.upstreamSync.remoteStatus),
      })
    }
  }

  type SyncOptionValue = {
    kind: 'remote-check' | 'info' | 'guide' | 'back'
    id: string
  }

  const options = createMemo<DialogSelectOption<SyncOptionValue>[]>(() => {
    const up = statusData()?.upstreamSync
    const shortCommit = up?.upstreamCommit ? up.upstreamCommit.slice(0, 7) : '未记录'
    const gateEntries = Object.entries(up?.hygieneGates ?? {})
    const gateLabelMap: Record<string, string> = {
      maxUnshimmedBunRefs: '未兼容运行时引用',
      maxVisibleOpenCodeMentions: '可见旧品牌词',
      maxFitCoverCount: '裁切填充模式',
      maxOnKeyPressProps: '旧版按键属性',
    }
    const formatGateLabel = (key: string) => gateLabelMap[key] ?? key

    const out: DialogSelectOption<SyncOptionValue>[] = [
      {
        title: '检查远端最新版本',
        value: { kind: 'remote-check', id: 'remote-check' },
        category: '版本锁定状态',
        description: formatRemoteStatusLabel(up?.remoteStatus ?? 'skipped'),
        footer: up?.latestRemoteTag || '未拉取',
      },
      {
        title: '  ├─ 当前锁定基线',
        value: { kind: 'info', id: 'snapshot' },
        category: '版本锁定状态',
        description: `版本 ${up?.upstreamTag || '未锁定'} · 提交 ${shortCommit}`,
        footer: (loading() || !statusData()) ? '读取中' : (up?.present ? '锁文件有效' : '未检测到锁文件'),
      },
      {
        title: '  └─ 终端渲染引擎',
        value: { kind: 'info', id: 'opentui' },
        category: '版本锁定状态',
        description: `@opentui ${up?.opentuiVersion || '未记录'} · 受保护本地适配文件 ${String(up?.protectedLocalFiles.length ?? 0)} 个`,
        footer: up?.syncedAt || '未同步',
      },
    ]

    if (gateEntries.length > 0) {
      const shown = gateEntries.slice(0, 4)
      shown.forEach(([gateKey, gateVal], idx) => {
        const prefix = idx === shown.length - 1 ? '  └─ ' : '  ├─ '
        const valText = typeof gateVal === 'object' ? formatSettingDisplayValue(gateVal, false) : String(gateVal)
        out.push({
          title: `${prefix}${formatGateLabel(gateKey)}`,
          value: { kind: 'info', id: `gate-${gateKey}` },
          category: '代码健康检查（全部为 0 即通过）',
          description: `阈值上限：${valText}`,
          footer: valText === '0' ? '已达标' : valText,
        })
      })
    } else {
      out.push({
        title: '  └─ 静态检查汇总',
        value: { kind: 'info', id: 'gate-summary' },
        category: '代码健康检查（全部为 0 即通过）',
        description: '当前未加载静态检查明细，请在仓库根目录运行检查命令',
        footer: '待读取',
      })
    }

    out.push({
      title: '  ├─ 命令行同步检查指引',
      value: { kind: 'guide', id: 'guide' },
      category: '维护操作',
      description: 'npm run sync:upstream -- --check',
      footer: '回车查看',
    })
    out.push({
      title: '  └─ 返回插件更新面板（/plugin-update）',
      value: { kind: 'back', id: 'back' },
      category: '维护操作',
      description: '切换回插件自动更新与版本管理面板',
      footer: '/plugin-update',
    })
    return out
  })

  return (
    <DialogSelect
      title="上游终端基线锁定与同步状态"
      description={loading() ? '正在读取 upstream-lock.json…' : (statusData()?.upstreamSync.present ? '已加载本地上游锁定快照' : '当前目录未检测到 upstream-lock.json')}
      placeholder="查看锁定信息或发起远端检查"
      options={options()}
      locked={loading()}
      footer={<text fg={theme.text.muted}>在仓库根目录执行 npm run sync:upstream -- --check 可做只读检查</text>}
      onSelect={(option) => {
        if (option.value.kind === 'remote-check') {
          void runRemoteCheck()
        } else if (option.value.kind === 'guide') {
          toast.show({ variant: 'info', title: '同步检查指引', message: '请在终端执行 npm run sync:upstream -- --check' })
        } else if (option.value.kind === 'back') {
          dshDialogPush(dialog, () => <DshUpdateDialog customFetch={props.customFetch} initialStatus={statusData()} />, { nodeId: 'dsh:update', title: '版本更新', size: 'large' })
        }
      }}
    />
  )
}

interface DeepSeekBalanceInfo {
  readonly currency: string
  readonly total_balance: string
  readonly granted_balance: string
  readonly topped_up_balance: string
}

interface DeepSeekBalanceResponse {
  readonly ok: boolean
  readonly available?: boolean
  readonly is_available?: boolean
  readonly balance_infos?: readonly DeepSeekBalanceInfo[]
  readonly source?: string
  readonly cached?: boolean
  readonly cachedAt?: string
  readonly fetchedAt?: string
  readonly error?: { readonly code?: string; readonly status?: number; readonly message?: string }
}

export function DshBalanceDialog(props: {
  customFetch?: typeof globalThis.fetch
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const [data, setData] = createSignal<DeepSeekBalanceResponse | null>(null)
  const [loading, setLoading] = createSignal(true)
  const [errorMsg, setErrorMsg] = createSignal<string | null>(null)
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  const loadBalance = async () => {
    setLoading(true)
    setErrorMsg(null)
    try {
      const res = await fetchFn()(DSH_DEEPSEEK_BALANCE_URL)
      const body = await res.json().catch(() => ({})) as DeepSeekBalanceResponse
      if (!res.ok || body.ok === false) {
        setData(body)
        setErrorMsg(body.error?.message || `查询余额失败 (HTTP ${String(res.status)})`)
        return
      }
      setData(body)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '网络异常，无法查询余额')
    } finally {
      setLoading(false)
    }
  }

  onMount(() => {
    dialog.setSize('large')
    void loadBalance()
  })

  const balanceDescription = createMemo(() => {
    if (loading()) return '正在查询官方余额接口…'
    if (errorMsg()) return '查询未成功，请确认已在 /account 配置有效的 API 密钥'
    const info = data()
    const stamp = info?.cachedAt || info?.fetchedAt
    if (info?.cached && stamp) return `实时余额摘要（来自短时缓存：${stamp}）`
    if (stamp) return `已获取官方账户各币种总余额、充值余额与赠送余额（更新于 ${stamp}）`
    return '实时显示官方账户各币种总余额、充值余额与赠送余额'
  })

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const out: DialogSelectOption<string>[] = []
    const info = data()
    const isAvail = Boolean(info?.available ?? info?.is_available)
    const rows = info?.balance_infos ?? []
    if (!loading() && !errorMsg() && rows.length > 0) {
      for (const row of rows) {
        const cur = row.currency || 'CNY'
        out.push({
          title: `${cur} 总可用余额`,
          value: `total-${cur}`,
          category: `账户状态：${isAvail ? '可用' : '余额不足'}`,
          description: `币种 ${cur}${info?.cached && info?.cachedAt ? ` · 缓存时间 ${info.cachedAt}` : ''}`,
          footer: row.total_balance,
        })
        out.push({
          title: '  ├─ 充值余额',
          value: `topup-${cur}`,
          category: `账户状态：${isAvail ? '可用' : '余额不足'}`,
          description: '账户现金充值部分（topped_up_balance）',
          footer: row.topped_up_balance,
        })
        out.push({
          title: '  └─ 赠送余额',
          value: `grant-${cur}`,
          category: `账户状态：${isAvail ? '可用' : '余额不足'}`,
          description: '活动或体验赠送部分（granted_balance）',
          footer: row.granted_balance,
        })
      }
    }
    if (errorMsg()) {
      out.push({
        title: '  └─ 查询提示',
        value: 'err-info',
        category: '未获取到余额',
        description: errorMsg()!,
        footer: '请检查 /account 密钥',
      })
    }
    out.push({
      title: '  ├─ 刷新余额',
      value: 'refresh',
      category: '快捷操作',
      description: '重新调用官方余额接口获取最新数据',
      footer: 'Enter',
    })
    out.push({
      title: '  └─ 前往官方能力总面板（/deepseek）',
      value: 'hub',
      category: '快捷操作',
      description: '查看云端文件、OCR、语音与补全工具',
      footer: '/deepseek',
    })
    return out
  })

  return (
    <DialogSelect
      title="DeepSeek API 账户余额"
      description={balanceDescription()}
      placeholder="筛选币种或操作"
      options={options()}
      locked={loading()}
      footer={<text fg={theme.text.muted}>按 Enter 刷新余额；如需更换密钥请输入 /account</text>}
      onSelect={(option) => {
        if (option.value === 'refresh') {
          void loadBalance().then(() => {
            toast.show({ variant: 'info', title: '账户余额', message: '已完成余额刷新' })
          })
        } else if (option.value === 'hub') {
          dshDialogPush(dialog, () => <DshDeepSeekHubDialog customFetch={props.customFetch} />, { nodeId: 'dsh:hub', title: 'DeepSeek 功能中心', size: 'large' })
        }
      }}
    />
  )
}

interface DeepSeekCloudFile {
  readonly id: string
  readonly filename: string
  readonly bytes: number
  readonly created_at: number
  readonly purpose: string
  readonly status?: string
}

function formatFileSizeBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${String(bytes)} B`
}

export function DshFilesDialog(props: {
  customFetch?: typeof globalThis.fetch
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const [files, setFiles] = createSignal<DeepSeekCloudFile[]>([])
  const [loading, setLoading] = createSignal(true)
  const [busyLabel, setBusyLabel] = createSignal<string | null>(null)
  const [errorMsg, setErrorMsg] = createSignal<string | null>(null)
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  const loadFiles = async () => {
    setLoading(true)
    setErrorMsg(null)
    try {
      const res = await fetchFn()(DSH_DEEPSEEK_FILES_URL)
      const body = await res.json().catch(() => ({})) as { ok?: boolean; data?: DeepSeekCloudFile[]; error?: { message?: string } }
      if (!res.ok || body.ok === false) {
        setErrorMsg(body.error?.message || `读取云端文件列表失败 (HTTP ${String(res.status)})`)
        setFiles([])
        return
      }
      setFiles(Array.isArray(body.data) ? body.data : [])
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '网络异常，无法读取云端文件')
      setFiles([])
    } finally {
      setLoading(false)
    }
  }

  let hasLoadedFiles = false
  onMount(() => {
    dialog.setSize('large')
    if (hasLoadedFiles) return
    hasLoadedFiles = true
    void loadFiles()
  })

  const submitUpload = (filePath: string, purpose: string, expectedTopNodeId?: string) => {
    if (busyLabel()) return
    setBusyLabel(`正在上传文件：${filePath}`)
    void (async () => {
      try {
        const res = await fetchFn()(DSH_DEEPSEEK_FILES_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ filePath, purpose }),
        })
        const body = await res.json().catch(() => ({})) as { ok?: boolean; error?: { message?: string } }
        if (!res.ok || body.ok === false) {
          toast.show({ variant: 'error', title: '上传失败', message: body.error?.message || `HTTP ${String(res.status)}` })
        } else {
          toast.show({ variant: 'success', title: '上传成功', message: `已上传 ${filePath}` })
        }
      } catch (err) {
        toast.show({ variant: 'error', title: '上传失败', message: err instanceof Error ? err.message : '请求异常' })
      } finally {
        setBusyLabel(null)
        await loadFiles()
        const stack = dialog.stack as ReadonlyArray<{ nodeId?: string }>
        const top = stack.length > 1 ? stack[stack.length - 1] : undefined
        if (top && expectedTopNodeId && top.nodeId === expectedTopNodeId) {
          dshDialogBack(dialog)
        }
      }
    })()
  }

  const openUploadPrompt = () => {
    const uploadPathNodeId = 'dsh:files-upload-path'
    dshDialogPush(
      dialog,
      () => (
        <DialogPrompt
          title="上传文件至官方云端"
          subtitle="填写本地文件绝对路径，默认用途为 user_data"
          placeholder="输入本地文件路径"
          submitLabel="下一步"
          onCancel={() => dshDialogBack(dialog)}
          onConfirm={(rawPath) => {
            const filePath = rawPath.trim()
            if (!filePath) return
            dshDialogPush(
              dialog,
              () => (
                <DialogSelect
                  title="选择文件上传用途"
                  description={busyLabel() || filePath}
                  placeholder="选择上传用途"
                  locked={Boolean(busyLabel())}
                  options={[
                    { title: '  ├─ 通用数据文件（user_data，推荐）', value: 'user_data', description: '用于通用问答、解析与归档', footer: '默认' },
                    { title: '  ├─ 常规文字识别（text_recognition）', value: 'text_recognition', description: '适合扫描件与普通截图', footer: 'OCR' },
                    { title: '  └─ 版面结构化识别（rich_layout_recognition）', value: 'rich_layout_recognition', description: '适合表格、论文与复杂排版文档', footer: 'OCR' },
                  ]}
                  onSelect={(picked) => {
                    dshDialogBack(dialog)
                    submitUpload(filePath, picked.value, uploadPathNodeId)
                  }}
                />
              ),
              { nodeId: 'dsh:files-upload-purpose', title: '选择上传用途', transient: true },
            )
          }}
        />
      ),
      { nodeId: uploadPathNodeId, title: '上传文件', transient: true },
    )
  }

  const openFileActions = (target: DeepSeekCloudFile) => {
    const created = target.created_at ? new Date(target.created_at * 1000).toISOString().replace('T', ' ').slice(0, 19) : '未记录'
    const detailText = [
      `文件名：${target.filename}`,
      `文件 ID：${target.id}`,
      `文件大小：${formatFileSizeBytes(target.bytes)}（${String(target.bytes)} 字节）`,
      `用途：${target.purpose || 'user_data'}`,
      `创建时间：${created}`,
      ...(target.status ? [`状态：${target.status}`] : []),
    ].join('\n')
    const rawJson = JSON.stringify(target, null, 2)

    dshDialogPush(
      dialog,
      () => (
        <DialogSelect
          title={`文件操作：${target.filename}`}
          description={`ID: ${target.id} · ${formatFileSizeBytes(target.bytes)} · 用途: ${target.purpose || 'user_data'}`}
          placeholder="选择对该文件的操作"
          options={[
            { title: '  ├─ 查看文件详情', value: 'detail', category: '常用操作', description: '以中文结构化格式查看文件元数据', footer: 'Enter' },
            { title: '  ├─ 对此文件执行文字识别（OCR）', value: 'ocr', category: '常用操作', description: '跳转到 OCR 工具面板继续识别', footer: '/ocr' },
            { title: '  ├─ 删除此云端文件', value: 'delete', category: '常用操作', description: '确认后从官方云端移除此文件', footer: '删除' },
            { title: '  └─ 返回云端文件列表', value: 'back', category: '常用操作', description: '返回上一级文件列表', footer: 'Esc' },
            { title: '进阶：查看原始 JSON 元数据', value: 'raw', category: '进阶选项', description: '仅面向进阶用户查看接口原始 JSON', footer: 'JSON' },
          ]}
          onSelect={(act) => {
            if (act.value === 'back') {
              dshDialogBack(dialog)
            } else if (act.value === 'detail') {
              dshDialogPush(
                dialog,
                () => (
                  <DshTextResultDialog
                    title={`文件详情（${target.filename}）`}
                    subtitle={`文件 ID：${target.id}`}
                    content={detailText}
                    rawJson={rawJson}
                  />
                ),
                { nodeId: `dsh:file-detail:${target.id}`, transient: true, title: `文件详情（${target.filename}）` },
              )
            } else if (act.value === 'raw') {
              dshDialogPush(
                dialog,
                () => (
                  <DshTextResultDialog
                    title={`文件元数据（${target.filename}）`}
                    subtitle={`文件 ID：${target.id}`}
                    content=""
                    rawJson={rawJson}
                    mode="raw-only"
                  />
                ),
                { nodeId: `dsh:file-raw:${target.id}`, transient: true, title: `文件元数据（${target.filename}）` },
              )
            } else if (act.value === 'ocr') {
              dshDialogPush(
                dialog,
                () => <DshOcrDialog customFetch={props.customFetch} />,
                { nodeId: 'dsh:ocr', title: '文字识别（OCR）', size: 'large' },
              )
            } else if (act.value === 'delete') {
              dshDialogPush(
                dialog,
                () => (
                  <DialogConfirm
                    title="删除云端文件"
                    message={`确定删除文件「${target.filename}」（${target.id}）吗？删除后无法恢复。`}
                    onConfirm={() => {
                      if (busyLabel()) return
                      setBusyLabel(`正在删除文件：${target.filename}`)
                      dshDialogBack(dialog)
                      dshDialogBack(dialog)
                      void (async () => {
                        try {
                          const res = await fetchFn()(`${DSH_DEEPSEEK_FILES_URL}/${encodeURIComponent(target.id)}`, { method: 'DELETE' })
                          const body = await res.json().catch(() => ({})) as { ok?: boolean; error?: { message?: string } }
                          if (!res.ok || body.ok === false) {
                            toast.show({ variant: 'error', title: '删除失败', message: body.error?.message || `HTTP ${String(res.status)}` })
                          } else {
                            toast.show({ variant: 'success', title: '已删除', message: target.filename })
                          }
                        } catch (err) {
                          toast.show({ variant: 'error', title: '删除失败', message: err instanceof Error ? err.message : '请求异常' })
                        } finally {
                          setBusyLabel(null)
                          await loadFiles()
                        }
                      })()
                    }}
                    onCancel={() => dshDialogBack(dialog)}
                  />
                ),
                { nodeId: `dsh:files-delete-confirm:${target.id}`, transient: true, title: '删除云端文件' },
              )
            }
          }}
        />
      ),
      { nodeId: `dsh:files-actions:${target.id}`, transient: true, title: `文件操作：${target.filename}` },
    )
  }

  const options = createMemo<DialogSelectOption<{ kind: 'upload' | 'refresh' | 'file' | 'hub'; file?: DeepSeekCloudFile }>[]>(() => {
    const out: DialogSelectOption<{ kind: 'upload' | 'refresh' | 'file' | 'hub'; file?: DeepSeekCloudFile }>[] = [
      {
        title: '  ├─ 上传本地文件',
        value: { kind: 'upload' },
        category: '文件操作',
        description: '输入本地文件路径并交互式选择上传用途',
        footer: 'Enter',
      },
      {
        title: '  ├─ 刷新文件列表',
        value: { kind: 'refresh' },
        category: '文件操作',
        description: '重新拉取官方云端已上传的文件记录',
        footer: 'Enter',
      },
      {
        title: '  └─ 返回官方能力总面板（/deepseek）',
        value: { kind: 'hub' },
        category: '文件操作',
        description: '查看其余官方开放接口工具',
        footer: '/deepseek',
      },
    ]
    const list = files()
    list.forEach((f, idx) => {
      const prefix = idx === list.length - 1 ? '  └─ ' : '  ├─ '
      const created = f.created_at ? new Date(f.created_at * 1000).toISOString().slice(0, 10) : '未记录'
      out.push({
        title: `${prefix}${f.filename}`,
        value: { kind: 'file', file: f },
        category: `云端文件（共 ${list.length} 个）`,
        description: `ID: ${f.id} · 用途: ${f.purpose || 'user_data'} · ${created}`,
        footer: `${formatFileSizeBytes(f.bytes)} · 回车操作`,
        searchText: `${f.filename} ${f.id} ${f.purpose}`,
      })
    })
    return out
  })

  return (
    <DialogSelect
      title="官方云端文件管理"
      description={busyLabel() ? `${busyLabel()}…` : (loading() ? '正在读取云端文件列表…' : (errorMsg() ? errorMsg()! : `共 ${files().length} 个云端文件 · 选中文件按 Enter 打开操作菜单`))}
      placeholder="搜索文件名、用途或文件 ID"
      options={options()}
      locked={loading() || Boolean(busyLabel())}
      footer={<text fg={theme.text.muted}>按 Enter 上传、刷新或打开选中文件的交互操作菜单</text>}
      onSelect={(option) => {
        if (option.value.kind === 'upload') {
          openUploadPrompt()
        } else if (option.value.kind === 'refresh') {
          void loadFiles()
        } else if (option.value.kind === 'hub') {
          dshDialogPush(dialog, () => <DshDeepSeekHubDialog customFetch={props.customFetch} />, { nodeId: 'dsh:hub', title: 'DeepSeek 功能中心', size: 'large' })
        } else if (option.value.kind === 'file' && option.value.file) {
          openFileActions(option.value.file)
        }
      }}
    />
  )
}

function formatUsageLine(usage: unknown): string {
  if (!isRecord(usage)) return ''
  const promptTok = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0)
  const hitTok = Number(usage.prompt_cache_hit_tokens ?? usage.cache_read_input_tokens ?? 0)
  const compTok = Number(usage.completion_tokens ?? usage.output_tokens ?? 0)
  const totalTok = Number(usage.total_tokens ?? (promptTok + compTok))
  if (!Number.isFinite(promptTok) && !Number.isFinite(compTok) && !Number.isFinite(totalTok)) return ''
  const parts: string[] = []
  if (Number.isFinite(promptTok) && promptTok > 0) parts.push(`输入 ${String(promptTok)}`)
  if (Number.isFinite(hitTok) && hitTok > 0) parts.push(`缓存命中 ${String(hitTok)}`)
  if (Number.isFinite(compTok) && compTok > 0) parts.push(`输出 ${String(compTok)}`)
  if (parts.length === 0 && Number.isFinite(totalTok) && totalTok > 0) parts.push(`总计 ${String(totalTok)}`)
  if (parts.length === 0) return ''
  const totalSuffix = Number.isFinite(totalTok) && totalTok > 0 ? `（总计 ${String(totalTok)}）` : ''
  return `令牌用量：${parts.join(' · ')}${totalSuffix}`
}

function extractCompatText(body: Record<string, unknown>): string {
  if (typeof body.text === 'string' && body.text.trim()) return body.text
  if (typeof body.output_text === 'string' && body.output_text.trim()) return body.output_text
  if (Array.isArray(body.choices)) {
    const first = isRecord(body.choices[0]) ? body.choices[0] : undefined
    if (first && isRecord(first.message) && typeof first.message.content === 'string') {
      return first.message.content
    }
    if (first && typeof first.text === 'string') return first.text
  }
  if (Array.isArray(body.content)) {
    const texts = body.content
      .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
    if (texts.length > 0) return texts.join('\n')
  }
  if (Array.isArray(body.output)) {
    const texts: string[] = []
    for (const item of body.output) {
      if (isRecord(item) && Array.isArray(item.content)) {
        for (const c of item.content) {
          if (isRecord(c) && typeof c.text === 'string') texts.push(c.text)
        }
      }
    }
    if (texts.length > 0) return texts.join('\n')
  }
  return ''
}

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError')
}

type DialogFsmPhase = 'input' | 'loading' | 'error'

function DshAsyncPromptDialog(props: {
  title: string
  subtitle?: string
  placeholder?: string
  submitLabel?: string
  initialValue?: string
  allowEmpty?: boolean
  loadingText: (value: string) => string
  onCancel?: () => void
  run: (value: string, signal: AbortSignal) => Promise<{ ok: true } | { ok: false; error: string }>
}) {
  const dialog = useDialog()
  const [phase, setPhase] = createSignal<DialogFsmPhase>('input')
  const [busyText, setBusyText] = createSignal('')
  const [errorMsg, setErrorMsg] = createSignal<string | undefined>(undefined)
  let abortCtrl: AbortController | undefined
  let runSeq = 0

  onCleanup(() => {
    runSeq += 1
    abortCtrl?.abort()
    abortCtrl = undefined
  })

  const cancelBusy = () => {
    runSeq += 1
    abortCtrl?.abort()
    abortCtrl = undefined
    setBusyText('')
    setErrorMsg(undefined)
    setPhase('input')
  }

  const handleConfirm = (rawValue: string) => {
    if (phase() === 'loading') return
    const value = props.allowEmpty ? rawValue : rawValue.trim()
    if (!props.allowEmpty && !value) return
    abortCtrl?.abort()
    const ctrl = new AbortController()
    abortCtrl = ctrl
    const seq = ++runSeq
    setErrorMsg(undefined)
    setBusyText(props.loadingText(value))
    setPhase('loading')
    void (async () => {
      try {
        const result = await props.run(value, ctrl.signal)
        if (ctrl.signal.aborted || seq !== runSeq) return
        if (!result.ok) {
          setErrorMsg(result.error)
          setBusyText('')
          setPhase('error')
          return
        }
        setBusyText('')
        setErrorMsg(undefined)
        setPhase('input')
      } catch (err) {
        if (ctrl.signal.aborted || seq !== runSeq || isAbortError(err)) return
        setErrorMsg(err instanceof Error ? err.message : '请求异常')
        setBusyText('')
        setPhase('error')
      } finally {
        if (abortCtrl === ctrl) abortCtrl = undefined
      }
    })()
  }

  return (
    <DialogPrompt
      title={props.title}
      subtitle={props.subtitle}
      value={props.initialValue}
      placeholder={props.placeholder}
      submitLabel={props.submitLabel}
      busy={phase() === 'loading'}
      busyText={busyText()}
      errorMessage={phase() === 'error' ? errorMsg() : undefined}
      onCancelBusy={cancelBusy}
      onCancel={props.onCancel ?? (() => (dialog.stack.length > 1 ? dialog.pop() : dialog.clear()))}
      onConfirm={handleConfirm}
    />
  )
}

function DshTextResultDialog(props: {
  title: string
  subtitle?: string
  content: string
  rawJson?: string
  initialShowRawJson?: boolean
  mode?: 'dual' | 'raw-only'
  onBack?: () => void
}) {
  const dialog = useDialog()
  const clipboard = useClipboard()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const isRawOnly = () => props.mode === 'raw-only'
  const [showRawJson, setShowRawJson] = createSignal(isRawOnly() || Boolean(props.initialShowRawJson))
  let scroll: ScrollBoxRenderable | undefined

  onMount(() => {
    dialog.setSize('large')
  })

  const isShowingRaw = createMemo(() => Boolean(props.rawJson && (isRawOnly() || showRawJson())))

  const headerTitle = createMemo(() => {
    if (isShowingRaw() && !props.title.includes('原始')) {
      return `${props.title}（原始 JSON）`
    }
    return props.title
  })

  const displayText = createMemo(() =>
    isShowingRaw() ? props.rawJson! : (props.content || '（无文本输出）'),
  )

  const goBack = () => {
    if (props.onBack) {
      props.onBack()
      return
    }
    dshDialogBack(dialog)
  }

  const copyContent = () => {
    void clipboard.write(displayText()).then(() => {
      toast.show({ variant: 'success', title: '已复制', message: '结果文本已写入剪贴板' })
    })
  }

  const toggleRaw = () => {
    if (!props.rawJson) return
    if (isRawOnly()) {
      goBack()
      return
    }
    setShowRawJson((prev) => !prev)
  }

  Keymap.createLayer(() => ({
    mode: 'modal',
    priority: 2,
    enabled: () => dshDialogIsTopFrame(dialog),
    commands: [
      { bind: 'escape', title: '返回上级', group: '弹窗', run: goBack },
      { bind: 'ctrl+y', title: '复制结果', group: '弹窗', run: copyContent },
      ...(props.rawJson
        ? [{ bind: 'ctrl+o', title: isRawOnly() ? '返回结构化列表' : '切换原始数据', group: '弹窗', run: toggleRaw }]
        : []),
    ],
  }))

  useKeyboard((event) => {
    if (!dshDialogIsTopFrame(dialog)) return
    if (event.name === 'up' || event.name === 'k') return scroll?.scrollBy(-1)
    if (event.name === 'down' || event.name === 'j') return scroll?.scrollBy(1)
    if (event.name === 'pageup') return scroll?.scrollBy(-20)
    if (event.name === 'pagedown') return scroll?.scrollBy(20)
    if (event.name === 'home') return scroll?.scrollTo(0)
    if (event.name === 'end' && scroll) return scroll.scrollTo(scroll.scrollHeight)
  })

  const semanticCloseLabel = () => {
    if (props.onBack) return 'esc 返回'
    if (dshDialogCanGoBack(dialog)) {
      const parent = dshDialogParentTitle(dialog)
      return parent ? `esc 返回 · ${parent}` : 'esc 返回上级'
    }
    return 'esc 关闭'
  }

  return (
    <DialogLayout
      header={
        <DialogHeader
          title={headerTitle()}
          description={props.subtitle}
          closeLabel={semanticCloseLabel()}
          onClose={goBack}
        />
      }
      footer={{
        actions: {
          secondary: [
            {
              title: '复制结果',
              key: 'ctrl+y',
              onTrigger: copyContent,
            },
            ...(props.rawJson
              ? [
                  {
                    title: isRawOnly()
                      ? '返回结构化列表'
                      : (showRawJson() ? '返回正文视图' : '查看原始数据'),
                    key: 'ctrl+o',
                    onTrigger: toggleRaw,
                  },
                ]
              : []),
          ],
          primary: [],
        },
      }}
    >
      <scrollbox ref={(el: ScrollBoxRenderable) => (scroll = el)} maxHeight={18}>
        <text fg={theme.text.base} wrapMode="word">
          {displayText()}
        </text>
      </scrollbox>
    </DialogLayout>
  )
}

export function DshOcrDialog(props: {
  customFetch?: typeof globalThis.fetch
}) {
  const dialog = useDialog()
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  const startOcr = (purpose: 'text_recognition' | 'rich_layout_recognition') => {
    dshDialogPush(
      dialog,
      () => (
      <DshAsyncPromptDialog
        title={purpose === 'rich_layout_recognition' ? '版面结构化识别（OCR）' : '常规文字识别（OCR）'}
        subtitle="填写本地图片、PDF 或 Office 文档路径"
        placeholder="输入本地图片或文档路径"
        submitLabel="开始识别"
        loadingText={(filePath) => `正在识别文档：${filePath}（按 Esc 取消）`}
        run={async (filePath, signal) => {
          const res = await fetchFn()(DSH_DEEPSEEK_OCR_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ filePath, purpose }),
            signal,
          })
          const body = await res.json().catch(() => ({})) as {
            ok?: boolean
            page_count?: number
            text?: string
            pages?: Array<{ index: number; text: string }>
            error?: { message?: string }
          }
          if (signal.aborted) return { ok: true }
          if (!res.ok || body.ok === false) {
            return { ok: false, error: body.error?.message || `识别失败（HTTP ${String(res.status)}）` }
          }
          const merged = body.text || (body.pages ?? []).map((p) => `--- 第 ${String(p.index + 1)} 页 ---\n${p.text}`).join('\n\n')
          dshDialogReplaceTop(
            dialog,
            () => (
              <DshTextResultDialog
                title="文字识别结果"
                subtitle={`共识别 ${String(body.page_count ?? body.pages?.length ?? 1)} 页`}
                content={merged}
                rawJson={JSON.stringify(body, null, 2)}
              />
            ),
            { nodeId: 'dsh:ocr-result', title: '文字识别结果', size: 'large' },
          )
          return { ok: true }
        }}
      />
      ),
      { nodeId: 'dsh:ocr-prompt', title: 'OCR 输入', transient: true },
    )
  }

  return (
    <DialogSelect
      title="文档与图片文字识别（/ocr）"
      description="选择识别模式后输入本地图片、PDF 或 Office 文件路径"
      placeholder="选择识别模式"
      options={[
        {
          title: '  ├─ 常规文字识别',
          value: 'text_recognition',
          category: '识别模式',
          description: '提取纯文本内容，适合普通扫描件与截图',
          footer: 'text_recognition',
        },
        {
          title: '  └─ 版面结构化识别',
          value: 'rich_layout_recognition',
          category: '识别模式',
          description: '保留表格、标题与段落层级，适合报表与论文',
          footer: 'rich_layout_recognition',
        },
      ]}
      onSelect={(opt) => startOcr(opt.value as 'text_recognition' | 'rich_layout_recognition')}
    />
  )
}

export function DshTtsDialog(props: {
  customFetch?: typeof globalThis.fetch
}) {
  const dialog = useDialog()
  const clipboard = useClipboard()
  const toast = useToast()
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  const startTts = (voiceId: 'stella' | 'tide') => {
    dshDialogPush(
      dialog,
      () => (
        <DshAsyncPromptDialog
          title={`语音合成（音色：${voiceId}）`}
          subtitle="输入需要合成为 WAV 音频的文本内容"
          placeholder="输入待合成文本"
          submitLabel="合成音频"
          loadingText={() => `正在合成 WAV 音频（音色：${voiceId}，按 Esc 取消）`}
          run={async (text, signal) => {
            const res = await fetchFn()(DSH_DEEPSEEK_TTS_URL, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ text, voice_id: voiceId, format: 'wav' }),
              signal,
            })
            const body = await res.json().catch(() => ({})) as {
              ok?: boolean
              outPath?: string
              bytes?: number
              voice_id?: string
              error?: { message?: string }
            }
            if (signal.aborted) return { ok: true }
            if (!res.ok || body.ok === false) {
              return { ok: false, error: body.error?.message || `合成失败（HTTP ${String(res.status)}）` }
            }
            const outPath = body.outPath || ''
            const rawJson = JSON.stringify(body, null, 2)
            dshDialogPush(
              dialog,
              () => (
                <DialogSelect
                  title="语音合成完成"
                  description={`音色：${body.voice_id || voiceId} · 大小：${formatFileSizeBytes(body.bytes ?? 0)}`}
                  placeholder="选择后续操作"
                  options={[
                    { title: '  ├─ 使用语音转文字（/asr）立即核验该音频', value: 'verify-asr', category: '后续操作', description: outPath || '自动填入刚生成的音频路径', footer: '/asr' },
                    { title: '  ├─ 复制音频保存路径', value: 'copy', category: '后续操作', description: outPath || '无可用路径', footer: 'Enter' },
                    { title: '  └─ 返回上一级', value: 'back', category: '后续操作', description: '返回输入或音色选择界面', footer: 'Esc' },
                    { title: '进阶：查看原始 JSON', value: 'raw', category: '进阶选项', description: '仅面向进阶用户查看接口原始 JSON', footer: 'JSON' },
                  ]}
                  onSelect={(act) => {
                    if (act.value === 'verify-asr') {
                      dshDialogPush(dialog, () => <DshAsrDialog customFetch={props.customFetch} initialPath={outPath} />, { nodeId: 'dsh:asr', title: '语音转写', size: 'medium' })
                    } else if (act.value === 'copy') {
                      void clipboard.write(outPath).then(() => {
                        toast.show({ variant: 'success', title: '已复制', message: '音频保存路径已写入剪贴板' })
                      })
                    } else if (act.value === 'raw') {
                      dshDialogPush(
                        dialog,
                        () => (
                          <DshTextResultDialog
                            title="语音合成结果"
                            subtitle={`音色：${body.voice_id || voiceId}`}
                            content=""
                            rawJson={rawJson}
                            mode="raw-only"
                          />
                        ),
                        { nodeId: 'dsh:tts-raw', title: '语音合成原始数据', size: 'large' },
                      )
                    } else {
                      dshDialogBack(dialog)
                    }
                  }}
                />
              ),
              { nodeId: 'dsh:tts-result', title: '语音合成完成', size: 'medium' },
            )
            return { ok: true }
          }}
        />
      ),
      { nodeId: `dsh:tts-prompt:${voiceId}`, title: `语音合成（${voiceId}）`, transient: true },
    )
  }

  return (
    <DialogSelect
      title="语音合成播报（/tts）"
      description="选择音色后输入待合成文本，结果将保存为本地 WAV 文件"
      placeholder="选择播报音色"
      options={[
        {
          title: '  ├─ stella（清晰女声）',
          value: 'stella',
          category: '音色选择',
          description: '自然清晰的朗读风格',
          footer: 'stella',
        },
        {
          title: '  └─ tide（沉稳男声）',
          value: 'tide',
          category: '音色选择',
          description: '平稳低沉的讲解风格',
          footer: 'tide',
        },
      ]}
      onSelect={(opt) => startTts(opt.value as 'stella' | 'tide')}
    />
  )
}

export function DshAsrDialog(props: {
  customFetch?: typeof globalThis.fetch
  initialPath?: string
}) {
  const dialog = useDialog()
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  return (
    <DshAsyncPromptDialog
      title="语音转文字（/asr）"
      subtitle="填写本地 WAV 或 Opus 音频路径（文件大小不超过 8 MiB）"
      initialValue={props.initialPath}
      placeholder="输入本地音频文件路径"
      submitLabel="开始转写"
      loadingText={(filePath) => `正在转写音频：${filePath}（按 Esc 取消）`}
      run={async (filePath, signal) => {
        const res = await fetchFn()(DSH_DEEPSEEK_ASR_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ filePath }),
          signal,
        })
        const body = await res.json().catch(() => ({})) as {
          ok?: boolean
          text?: string
          duration_ms?: number
          error?: { message?: string }
        }
        if (signal.aborted) return { ok: true }
        if (!res.ok || body.ok === false) {
          return { ok: false, error: body.error?.message || `转写失败（HTTP ${String(res.status)}）` }
        }
        const durationText = body.duration_ms !== undefined ? `${(body.duration_ms / 1000).toFixed(2)} 秒` : '未记录'
        dshDialogReplaceTop(
          dialog,
          () => (
            <DshTextResultDialog
              title="语音转写结果"
              subtitle={`音频时长：${durationText}`}
              content={body.text || ''}
              rawJson={JSON.stringify(body, null, 2)}
            />
          ),
          { nodeId: 'dsh:asr-result', title: '语音转写结果', size: 'large' },
        )
        return { ok: true }
      }}
    />
  )
}

export function DshFimDialog(props: {
  customFetch?: typeof globalThis.fetch
}) {
  const dialog = useDialog()
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  const openSuffixPrompt = (prefixText: string) => {
    dshDialogPush(
      dialog,
      () => (
        <DshAsyncPromptDialog
          title="FIM 代码补全 · 第 2 步（输入后缀）"
          subtitle="输入光标之后的后缀代码（可留空直接回车）"
          placeholder="输入后缀代码片段（可留空）"
          submitLabel="生成补全"
          allowEmpty
          loadingText={() => '正在生成中间代码补全（按 Esc 取消）'}
          run={async (rawSuffix, signal) => {
            const res = await fetchFn()(DSH_DEEPSEEK_FIM_URL, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ prompt: prefixText, suffix: rawSuffix }),
              signal,
            })
            const body = await res.json().catch(() => ({})) as {
              ok?: boolean
              text?: string
              usage?: Record<string, unknown>
              error?: { message?: string }
            }
            if (signal.aborted) return { ok: true }
            if (!res.ok || body.ok === false) {
              return { ok: false, error: body.error?.message || `补全失败（HTTP ${String(res.status)}）` }
            }
            const usageFormatted = formatUsageLine(body.usage)
            const usageBlock = usageFormatted ? `\n\n${usageFormatted}` : ''
            dshDialogReplaceTop(
              dialog,
              () => (
                <DshTextResultDialog
                  title="FIM 代码补全结果"
                  subtitle="默认展示结构化补全文本，按 Ctrl+O 可切换原始数据"
                  content={`${body.text || ''}${usageBlock}`}
                  rawJson={JSON.stringify(body, null, 2)}
                />
              ),
              { nodeId: 'dsh:fim-result', title: 'FIM 补全结果', size: 'large' },
            )
            return { ok: true }
          }}
        />
      ),
      { nodeId: 'dsh:fim-suffix', title: 'FIM 补全后缀', transient: true },
    )
  }

  return (
    <DialogPrompt
      title="FIM 代码补全 · 第 1 步（输入前缀）"
      subtitle="输入光标之前的前缀代码片段"
      placeholder="输入前缀代码片段"
      submitLabel="下一步"
      onCancel={() => (dialog.stack.length > 1 ? dialog.pop() : dialog.clear())}
      onConfirm={(rawPrefix) => {
        if (!rawPrefix.trim()) return
        openSuffixPrompt(rawPrefix)
      }}
    />
  )
}

export function DshFetchDialog(props: {
  customFetch?: typeof globalThis.fetch
  initialUrl?: string
}) {
  const dialog = useDialog()
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch
  const [phase, setPhase] = createSignal<DialogFsmPhase>('input')
  const [busyText, setBusyText] = createSignal('')
  const [errorMsg, setErrorMsg] = createSignal<string | undefined>(undefined)
  let abortCtrl: AbortController | undefined
  let runSeq = 0

  onCleanup(() => {
    runSeq += 1
    abortCtrl?.abort()
    abortCtrl = undefined
  })

  const cancelBusy = () => {
    runSeq += 1
    abortCtrl?.abort()
    abortCtrl = undefined
    setBusyText('')
    setErrorMsg(undefined)
    setPhase('input')
  }

  const runFetch = (targetUrl: string) => {
    if (phase() === 'loading') return
    abortCtrl?.abort()
    const ctrl = new AbortController()
    abortCtrl = ctrl
    const seq = ++runSeq
    setErrorMsg(undefined)
    setBusyText(`正在抓取网页正文：${targetUrl}（按 Esc 取消）`)
    setPhase('loading')
    void (async () => {
      try {
        const res = await fetchFn()(DSH_DEEPSEEK_FETCH_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ url: targetUrl }),
          signal: ctrl.signal,
        })
        const body = await res.json().catch(() => ({})) as Record<string, unknown>
        if (ctrl.signal.aborted || seq !== runSeq) return
        if (!res.ok || body.ok === false) {
          const errObj = isRecord(body.error) ? body.error : undefined
          setErrorMsg(asString(errObj?.message) || `抓取失败（HTTP ${String(res.status)}）`)
          setBusyText('')
          setPhase('error')
          return
        }
        const titleText = asString(body.title) || targetUrl
        const contentText = asString(body.content) || asString(body.text) || extractCompatText(body) || '（未提取到正文）'
        setBusyText('')
        setErrorMsg(undefined)
        setPhase('input')
        dshDialogReplaceTop(
          dialog,
          () => (
            <DshTextResultDialog
              title={`网页正文：${titleText}`}
              subtitle={`链接：${targetUrl}`}
              content={contentText}
              rawJson={JSON.stringify(body, null, 2)}
            />
          ),
          { nodeId: 'dsh:fetch-result', title: '网页正文', size: 'large' },
        )
      } catch (err) {
        if (ctrl.signal.aborted || seq !== runSeq || isAbortError(err)) return
        setErrorMsg(err instanceof Error ? err.message : '请求异常')
        setBusyText('')
        setPhase('error')
      } finally {
        if (abortCtrl === ctrl) abortCtrl = undefined
      }
    })()
  }

  let hasAutoFetched = false
  onMount(() => {
    if (hasAutoFetched) return
    if (props.initialUrl && props.initialUrl.trim()) {
      hasAutoFetched = true
      runFetch(props.initialUrl.trim())
    }
  })

  return (
    <DialogPrompt
      title="网页正文抓取（/fetch）"
      subtitle="输入需要提取正文的网页地址"
      value={props.initialUrl}
      placeholder="输入网页链接"
      submitLabel="开始抓取"
      busy={phase() === 'loading'}
      busyText={busyText()}
      errorMessage={phase() === 'error' ? errorMsg() : undefined}
      onCancelBusy={cancelBusy}
      onCancel={() => dshDialogBack(dialog)}
      onConfirm={(rawUrl) => {
        const url = rawUrl.trim()
        if (!url) return
        runFetch(url)
      }}
    />
  )
}

export function DshSearchDialog(props: {
  customFetch?: typeof globalThis.fetch
}) {
  const dialog = useDialog()
  const clipboard = useClipboard()
  const toast = useToast()
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  const openHitActions = (
    hit: { title: string; url: string; snippet: string },
    rawJson: string,
  ) => {
    dshDialogPush(
      dialog,
      () => (
        <DialogSelect
          title={hit.title || hit.url}
          description={hit.url}
          placeholder="选择操作"
          options={[
            { title: '  ├─ 抓取并阅读该网页正文（/fetch）', value: 'fetch', category: '网页操作', description: '提取网页正文并展示为可读文本', footer: '/fetch' },
            { title: '  ├─ 查看摘要详情', value: 'snippet', category: '网页操作', description: '查看标题、链接与搜索摘要', footer: 'Enter' },
            { title: '  ├─ 复制网页链接', value: 'copy', category: '网页操作', description: hit.url, footer: '复制' },
            { title: '  └─ 返回搜索结果列表', value: 'back', category: '网页操作', description: '返回上一级搜索结果', footer: 'Esc' },
            { title: '进阶：查看原始 JSON', value: 'raw', category: '进阶选项', description: '仅面向进阶用户查看原始搜索返回', footer: 'JSON' },
          ]}
          onSelect={(act) => {
            if (act.value === 'back') {
              dshDialogBack(dialog)
            } else if (act.value === 'fetch') {
              dshDialogPush(
                dialog,
                () => <DshFetchDialog customFetch={props.customFetch} initialUrl={hit.url} />,
                { nodeId: 'dsh:fetch-loader', title: '正在抓取网页', transient: true },
              )
            } else if (act.value === 'copy') {
              void clipboard.write(hit.url).then(() => {
                toast.show({ variant: 'success', title: '已复制', message: '网页链接已写入剪贴板' })
              })
            } else if (act.value === 'snippet') {
              dshDialogReplaceTop(
                dialog,
                () => (
                  <DshTextResultDialog
                    title={hit.title || '搜索结果摘要'}
                    subtitle={hit.url}
                    content={`${hit.title}\n${hit.url}\n\n${hit.snippet || '（无摘要）'}`}
                    rawJson={rawJson}
                  />
                ),
                { nodeId: 'dsh:search-snippet', title: '搜索摘要', size: 'large' },
              )
            } else if (act.value === 'raw') {
              dshDialogReplaceTop(
                dialog,
                () => (
                  <DshTextResultDialog
                    title={`搜索结果（${hit.title || hit.url}）`}
                    subtitle={hit.url}
                    content=""
                    rawJson={rawJson}
                    mode="raw-only"
                  />
                ),
                { nodeId: 'dsh:search-hit-raw', title: '原始 JSON', size: 'large', transient: true },
              )
            }
          }}
        />
      ),
      { nodeId: 'dsh:search-hit-actions', title: '操作菜单', transient: true },
    )
  }

  return (
    <DshAsyncPromptDialog
      title="联网搜索（/search）"
      subtitle="输入要检索的关键词"
      placeholder="输入搜索关键词"
      submitLabel="开始搜索"
      loadingText={(query) => `正在搜索：${query}（按 Esc 取消）`}
      run={async (query, signal) => {
        const res = await fetchFn()(DSH_DEEPSEEK_SEARCH_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ query }),
          signal,
        })
        const body = await res.json().catch(() => ({})) as Record<string, unknown>
        if (signal.aborted) return { ok: true }
        if (!res.ok || body.ok === false) {
          const errObj = isRecord(body.error) ? body.error : undefined
          return { ok: false, error: asString(errObj?.message) || `搜索失败（HTTP ${String(res.status)}）` }
        }
        const rawResults = Array.isArray(body.results)
          ? body.results
          : (Array.isArray(body.data) ? body.data : [])
        const hits = rawResults
          .filter(isRecord)
          .map((r) => ({
            title: asString(r.title) || asString(r.url) || '未命名网页',
            url: asString(r.url),
            snippet: asString(r.snippet) || asString(r.summary) || asString(r.content),
          }))
        const rawJson = JSON.stringify(body, null, 2)
        type SearchOptionVal =
          | { kind: 'hit'; hit: { title: string; url: string; snippet: string } }
          | { kind: 'raw' }
        dshDialogReplaceTop(
          dialog,
          () => (
          <DialogSelect<SearchOptionVal>
            title={`搜索结果（${query}）`}
            description={`共 ${String(hits.length)} 条结果 · 选中后可抓取正文或查看摘要`}
            placeholder="筛选搜索结果"
            options={[
              ...hits.map((h, idx) => ({
                title: `${idx === hits.length - 1 ? '  └─ ' : '  ├─ '}${h.title}`,
                value: { kind: 'hit' as const, hit: h },
                category: `检索结果（${String(hits.length)} 条）`,
                description: h.snippet || h.url,
                footer: h.url ? '回车操作' : '',
              })),
              {
                title: '进阶：查看原始 JSON',
                value: { kind: 'raw' as const },
                category: '进阶选项',
                description: '仅面向进阶用户查看接口原始返回',
                footer: 'JSON',
              },
            ]}
            onSelect={(picked) => {
              if (picked.value.kind === 'raw') {
                dshDialogPush(
                  dialog,
                  () => (
                    <DshTextResultDialog
                      title={`搜索结果（${query}）`}
                      content=""
                      rawJson={rawJson}
                      mode="raw-only"
                    />
                  ),
                  { nodeId: 'dsh:search-raw', title: '原始 JSON', size: 'large', transient: true },
                )
              } else if (picked.value.hit) {
                openHitActions(picked.value.hit, rawJson)
              }
            }}
          />
          ),
          { nodeId: 'dsh:search', title: '网页搜索', size: 'large' },
        )
        return { ok: true }
      }}
    />
  )
}

export function DshDeepSeekHubDialog(props: {
  customFetch?: typeof globalThis.fetch
}) {
  const dialog = useDialog()
  const clipboard = useClipboard()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch
  const [hubBusyText, setHubBusyText] = createSignal<string | null>(null)

  onMount(() => {
    dialog.setSize('large')
  })

  const showStructuredRows = (
    title: string,
    parsedObj: Record<string, unknown>,
    rawJson: string,
    usageLine: string,
  ) => {
    const entries = Object.entries(parsedObj)
    type StructuredOptionVal =
      | { kind: 'field'; key: string; val: unknown }
      | { kind: 'back' }
      | { kind: 'raw' }
    dshDialogPush(
      dialog,
      () => (
        <DialogSelect<StructuredOptionVal>
          title={title}
          description={usageLine ? `已提取 ${String(entries.length)} 个字段 · ${usageLine}` : `已提取 ${String(entries.length)} 个字段`}
          placeholder="搜索提取字段或内容"
          options={[
            ...entries.map(([k, v], idx) => ({
              title: `${idx === entries.length - 1 ? '  └─ ' : '  ├─ '}${k}`,
              value: { kind: 'field' as const, key: k, val: v },
              category: '提取结果字段',
              description: formatSettingDisplayValue(v, false),
              footer: '回车查看',
            })),
            {
              title: '← 返回上一级',
              value: { kind: 'back' as const },
              category: '操作',
              description: '返回上一层菜单',
              footer: 'Esc',
            },
            {
              title: '进阶：查看原始 JSON',
              value: { kind: 'raw' as const },
              category: '进阶选项',
              description: '仅面向进阶用户查看原始 JSON 输出',
              footer: 'JSON',
            },
          ]}
          onSelect={(opt) => {
            if (opt.value.kind === 'back') {
              dshDialogBack(dialog)
            } else if (opt.value.kind === 'raw') {
              dshDialogPush(
                dialog,
                () => (
                  <DshTextResultDialog
                    title={title}
                    content=""
                    rawJson={rawJson}
                    mode="raw-only"
                  />
                ),
                { nodeId: 'dsh:compat-raw', title: `${title} · 原始数据`, size: 'large' },
              )
            } else if (opt.value.kind === 'field') {
              const fieldOpt = opt.value
              const valText = typeof fieldOpt.val === 'string'
                ? fieldOpt.val
                : formatSettingDisplayValue(fieldOpt.val, false)
              void clipboard.write(valText).then(() => {
                toast.show({ variant: 'success', title: `字段：${fieldOpt.key}`, message: '已复制字段内容到剪贴板' })
              })
              dshDialogPush(
                dialog,
                () => (
                  <DshTextResultDialog
                    title={`字段详情：${fieldOpt.key}`}
                    subtitle={usageLine || title}
                    content={valText}
                    rawJson={rawJson}
                  />
                ),
                { nodeId: `dsh:compat-field:${fieldOpt.key}`, title: `字段详情：${fieldOpt.key}`, size: 'large' },
              )
            }
          }}
        />
      ),
      { nodeId: 'dsh:compat-structured', title, size: 'large' },
    )
  }

  const runCompatRequest = async (
    kind: 'prefix' | 'json' | 'responses' | 'messages',
    label: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const urlMap = {
      prefix: DSH_DEEPSEEK_PREFIX_URL,
      json: DSH_DEEPSEEK_JSON_URL,
      responses: DSH_DEEPSEEK_RESPONSES_URL,
      messages: DSH_DEEPSEEK_MESSAGES_URL,
    }
    const url = urlMap[kind]
    if (!signal) {
      if (hubBusyText()) return { ok: false, error: '已有进行中的接口请求' }
      setHubBusyText(`正在调用 ${label}…`)
    }
    try {
      const res = await fetchFn()(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      })
      const body = await res.json().catch(() => ({})) as Record<string, unknown>
      if (signal?.aborted) return { ok: true }
      if (!res.ok || body.ok === false) {
        const errObj = isRecord(body.error) ? body.error : undefined
        const msg = asString(errObj?.message) || `请求失败（HTTP ${String(res.status)}）`
        if (!signal) toast.show({ variant: 'error', title: label, message: msg })
        return { ok: false, error: msg }
      }
      const rawJson = JSON.stringify(body, null, 2)
      const textOut = extractCompatText(body)
      const usageLine = formatUsageLine(body.usage)
      const modelLabel = asString(body.model)
      if (kind === 'json') {
        try {
          const parsed = JSON.parse(textOut.trim()) as unknown
          if (isRecord(parsed)) {
            showStructuredRows(label, parsed, rawJson, usageLine)
            return { ok: true }
          }
        } catch {
          // Fall through to clean text dialog if upstream output is plain text
        }
      }
      const headerParts = [modelLabel ? `模型：${modelLabel}` : '', usageLine].filter(Boolean)
      const content = headerParts.length > 0 ? `${textOut}\n\n${headerParts.join('\n')}` : textOut
      dshDialogPush(
        dialog,
        () => (
          <DshTextResultDialog
            title={label}
            subtitle={`接口：${url.replace('http://dsh.local', '')} · 按 Ctrl+O 切换原始数据`}
            content={content}
            rawJson={rawJson}
          />
        ),
        { nodeId: `dsh:compat-result:${kind}`, title: label, size: 'large' },
      )
      return { ok: true }
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) return { ok: true }
      const msg = err instanceof Error ? err.message : '请求异常'
      if (!signal) toast.show({ variant: 'error', title: label, message: msg })
      return { ok: false, error: msg }
    } finally {
      if (!signal) setHubBusyText(null)
    }
  }

  const openPrefixMenu = () => {
    dshDialogPush(
      dialog,
      () => (
        <DialogSelect
          title="前缀续写（Prefix）"
          description={hubBusyText() || '选择自定义输入或快速体验'}
          placeholder="选择运行方式"
          locked={Boolean(hubBusyText())}
          options={[
            { title: '  ├─ 自定义输入提示词与续写前缀', value: 'custom', description: '交互式两步输入提示词与助手前缀', footer: 'Enter' },
            { title: '  └─ 使用预设示例快速体验', value: 'sample', description: '调用官方前缀续写接口验证连通性', footer: '快速' },
          ]}
          onSelect={(picked) => {
            if (picked.value === 'sample') {
              void runCompatRequest('prefix', '前缀续写结果', {
                messages: [{ role: 'user', content: '请用一句话总结 TypeScript 类型系统的作用' }],
                prefix: 'TypeScript 的类型系统主要作用是：',
                max_tokens: 256,
              })
              return
            }
            dshDialogPush(
              dialog,
              () => (
                <DialogPrompt
                  title="前缀续写 · 第 1 步（用户提示词）"
                  subtitle="输入需要续写的任务说明"
                  placeholder="输入任务提示词"
                  submitLabel="下一步"
                  onCancel={() => dshDialogBack(dialog)}
                  onConfirm={(rawPrompt) => {
                    const userText = rawPrompt.trim()
                    if (!userText) return
                    dshDialogPush(
                      dialog,
                      () => (
                        <DshAsyncPromptDialog
                          title="前缀续写 · 第 2 步（助手前缀）"
                          subtitle="输入期望模型接着续写的开头文本"
                          placeholder="输入助手续写前缀"
                          submitLabel="开始续写"
                          allowEmpty
                          loadingText={() => '正在执行前缀续写（按 Esc 取消）'}
                          run={(rawPrefix, signal) =>
                            runCompatRequest('prefix', '前缀续写结果', {
                              messages: [{ role: 'user', content: userText }],
                              prefix: rawPrefix,
                              max_tokens: 256,
                            }, signal)
                          }
                        />
                      ),
                      { nodeId: 'dsh:compat-prefix-step2', title: '前缀续写 · 助手前缀', transient: true },
                    )
                  }}
                />
              ),
              { nodeId: 'dsh:compat-prefix-step1', title: '前缀续写 · 用户提示词', transient: true },
            )
          }}
        />
      ),
      { nodeId: 'dsh:compat-prefix', title: '前缀续写', size: 'medium' },
    )
  }

  const openStructuredOutputMenu = () => {
    dshDialogPush(
      dialog,
      () => (
        <DialogSelect
          title="结构化字段提取"
          description={hubBusyText() || '无需手写 JSON，按字段名交互式提取并以列表展示'}
          placeholder="选择提取方式"
          locked={Boolean(hubBusyText())}
          options={[
            { title: '  ├─ 交互式提取指定字段', value: 'interactive', category: '推荐方式', description: '两步输入待提取文本与逗号分隔的字段名', footer: 'Enter' },
            { title: '  └─ 预设模板：提取任务清单与优先级', value: 'template', category: '推荐方式', description: '一键验证结构化输出并以行项目展示', footer: '模板' },
            { title: '进阶：自定义原始 JSON 提示词', value: 'raw', category: '进阶选项', description: '仅面向进阶用户直接编写原始 JSON 提示词', footer: 'JSON' },
          ]}
          onSelect={(picked) => {
            if (picked.value === 'template') {
              void runCompatRequest('json', '结构化字段提取结果', {
                messages: [{ role: 'user', content: '返回一个包含 status="ok" 和 language="zh-CN" 的 JSON 对象' }],
                max_tokens: 256,
              })
              return
            }
            if (picked.value === 'raw') {
              dshDialogPush(
                dialog,
                () => (
                  <DshAsyncPromptDialog
                    title="进阶：自定义原始 JSON 提示词"
                    subtitle="输入包含 JSON 字段要求的用户提示词"
                    placeholder="输入自定义提示词"
                    submitLabel="执行请求"
                    loadingText={() => '正在执行结构化请求（按 Esc 取消）'}
                    run={(text, signal) =>
                      runCompatRequest('json', '结构化字段提取结果', {
                        messages: [{ role: 'user', content: text }],
                        max_tokens: 256,
                      }, signal)
                    }
                  />
                ),
                { nodeId: 'dsh:compat-json-raw', title: '原始 JSON 提示词', transient: true },
              )
              return
            }
            dshDialogPush(
              dialog,
              () => (
                <DialogPrompt
                  title="结构化字段提取 · 第 1 步（待提取文本）"
                  subtitle="输入需要抽取信息的原始文本"
                  placeholder="输入待提取的文本内容"
                  submitLabel="下一步"
                  onCancel={() => dshDialogBack(dialog)}
                  onConfirm={(rawSource) => {
                    const sourceText = rawSource.trim()
                    if (!sourceText) return
                    dshDialogPush(
                      dialog,
                      () => (
                        <DshAsyncPromptDialog
                          title="结构化字段提取 · 第 2 步（字段名称）"
                          subtitle="使用逗号分隔需要提取的字段名称"
                          placeholder="输入逗号分隔的字段名"
                          submitLabel="开始提取"
                          allowEmpty
                          loadingText={() => '正在提取结构化字段（按 Esc 取消）'}
                          run={(rawFields, signal) => {
                            const fields = rawFields
                              .split(/[,，]+/u)
                              .map((s) => s.trim())
                              .filter(Boolean)
                            const fieldSpec = fields.length > 0 ? fields.join('、') : '摘要、结论'
                            return runCompatRequest('json', '结构化字段提取结果', {
                              messages: [
                                {
                                  role: 'user',
                                  content: `请从以下文本中提取字段（${fieldSpec}），并以 JSON 对象返回：\n\n${sourceText}`,
                                },
                              ],
                              max_tokens: 512,
                            }, signal)
                          }}
                        />
                      ),
                      { nodeId: 'dsh:compat-json-step2', title: '结构化字段提取 · 字段名称', transient: true },
                    )
                  }}
                />
              ),
              { nodeId: 'dsh:compat-json-step1', title: '结构化字段提取 · 待提取文本', transient: true },
            )
          }}
        />
      ),
      { nodeId: 'dsh:compat-json', title: '结构化字段提取', size: 'medium' },
    )
  }

  const openSimpleCompatMenu = (kind: 'responses' | 'messages') => {
    const label = kind === 'responses' ? 'Responses 兼容对话' : 'Messages 兼容对话'
    dshDialogPush(
      dialog,
      () => (
        <DialogSelect
          title={label}
          description={hubBusyText() || '选择自定义对话内容或快速连通性核验'}
          placeholder="选择运行方式"
          locked={Boolean(hubBusyText())}
          options={[
            { title: '  ├─ 输入自定义对话内容', value: 'custom', description: '向官方兼容接口发送自定义消息', footer: 'Enter' },
            { title: '  └─ 一键连通性快速核验', value: 'quick', description: '验证接口状态与模型返回文本', footer: '快速' },
          ]}
          onSelect={(picked) => {
            if (picked.value === 'quick') {
              void runCompatRequest(
                kind,
                `${label}结果`,
                kind === 'responses'
                  ? { input: '回复：Responses 接口连通正常', max_output_tokens: 256 }
                  : { messages: [{ role: 'user', content: '回复：Messages 接口连通正常' }], max_tokens: 256 },
              )
              return
            }
            dshDialogPush(
              dialog,
              () => (
                <DshAsyncPromptDialog
                  title={label}
                  subtitle="输入需要发送的文本内容"
                  placeholder="输入对话内容"
                  submitLabel="发送请求"
                  loadingText={() => `正在调用 ${label}（按 Esc 取消）`}
                  run={(text, signal) =>
                    runCompatRequest(
                      kind,
                      `${label}结果`,
                      kind === 'responses'
                        ? { input: text, max_output_tokens: 512 }
                        : { messages: [{ role: 'user', content: text }], max_tokens: 512 },
                      signal,
                    )
                  }
                />
              ),
              { nodeId: `dsh:compat-${kind}-prompt`, title: label, transient: true },
            )
          }}
        />
      ),
      { nodeId: `dsh:compat-${kind}`, title: label, size: 'medium' },
    )
  }

  return (
    <DialogSelect
      title="DeepSeek 官方能力工具箱"
      description={hubBusyText() || '统一访问官方余额查询、云端文件、OCR、语音、搜索、代码补全与兼容接口'}
      placeholder="选择官方能力或输入命令名"
      locked={Boolean(hubBusyText())}
      options={[
        {
          title: '  ├─ 账户余额查询（/balance）',
          value: 'balance',
          category: '账户与存储',
          description: '查看可用状态、总余额、充值余额与赠送余额',
          footer: '/balance',
        },
        {
          title: '  └─ 官方云端文件管理（/files）',
          value: 'files',
          category: '账户与存储',
          description: '列出、上传、查看详情或删除官方云端文件',
          footer: '/files',
        },
        {
          title: '  ├─ 文档与图片文字识别（/ocr）',
          value: 'ocr',
          category: '多模态与代码工具',
          description: '支持常规文字识别与版面结构化识别',
          footer: '/ocr',
        },
        {
          title: '  ├─ 语音合成播报（/tts）',
          value: 'tts',
          category: '多模态与代码工具',
          description: '选择 stella 或 tide 音色并保存本地 WAV 音频',
          footer: '/tts',
        },
        {
          title: '  ├─ 语音转文字（/asr）',
          value: 'asr',
          category: '多模态与代码工具',
          description: '将本地 WAV 或 Opus 音频（<= 8 MiB）转为文本',
          footer: '/asr',
        },
        {
          title: '  ├─ 联网搜索（/search）',
          value: 'search',
          category: '多模态与代码工具',
          description: '检索网页结果并交互式查看摘要或抓取正文',
          footer: '/search',
        },
        {
          title: '  ├─ 网页正文抓取（/fetch）',
          value: 'fetch',
          category: '多模态与代码工具',
          description: '提取指定网页的可读正文内容',
          footer: '/fetch',
        },
        {
          title: '  └─ FIM 代码中间补全（/fim）',
          value: 'fim',
          category: '多模态与代码工具',
          description: '输入前缀与后缀代码生成中间补全结果',
          footer: '/fim',
        },
        {
          title: '  ├─ 前缀续写（Prefix）',
          value: 'compat-prefix',
          category: '兼容接口交互工具',
          description: '自定义提示词与助手前缀续写并展示中文用量',
          footer: 'prefix',
        },
        {
          title: '  ├─ 结构化字段提取（JSON）',
          value: 'compat-json',
          category: '兼容接口交互工具',
          description: '按字段名交互式提取并以列表展示（原始 JSON 为进阶选项）',
          footer: 'json',
        },
        {
          title: '  ├─ Responses 兼容对话',
          value: 'compat-responses',
          category: '兼容接口交互工具',
          description: '交互式调用 /api/dsh/deepseek/responses',
          footer: 'responses',
        },
        {
          title: '  └─ Messages 兼容对话',
          value: 'compat-messages',
          category: '兼容接口交互工具',
          description: '交互式调用 /api/dsh/deepseek/messages',
          footer: 'messages',
        },
      ]}
      footer={<text fg={theme.text.muted}>按 Enter 打开对应交互工具；原始 JSON 已统一收纳至进阶选项</text>}
      onSelect={(opt) => {
        switch (opt.value) {
          case 'balance':
            dshDialogPush(dialog, () => <DshBalanceDialog customFetch={props.customFetch} />, { nodeId: 'dsh:balance', title: '账户余额', size: 'medium' })
            break
          case 'files':
            dshDialogPush(dialog, () => <DshFilesDialog customFetch={props.customFetch} />, { nodeId: 'dsh:files', title: '云端文件', size: 'large' })
            break
          case 'ocr':
            dshDialogPush(dialog, () => <DshOcrDialog customFetch={props.customFetch} />, { nodeId: 'dsh:ocr', title: '文字识别', size: 'medium' })
            break
          case 'tts':
            dshDialogPush(dialog, () => <DshTtsDialog customFetch={props.customFetch} />, { nodeId: 'dsh:tts', title: '语音合成', size: 'medium' })
            break
          case 'asr':
            dshDialogPush(dialog, () => <DshAsrDialog customFetch={props.customFetch} />, { nodeId: 'dsh:asr', title: '语音转写', size: 'medium' })
            break
          case 'search':
            dshDialogPush(dialog, () => <DshSearchDialog customFetch={props.customFetch} />, { nodeId: 'dsh:search', title: '网页搜索', size: 'large' })
            break
          case 'fetch':
            dshDialogPush(dialog, () => <DshFetchDialog customFetch={props.customFetch} />, { nodeId: 'dsh:fetch-loader', title: '网页抓取', transient: true })
            break
          case 'fim':
            dshDialogPush(dialog, () => <DshFimDialog customFetch={props.customFetch} />, { nodeId: 'dsh:fim', title: 'FIM 补全', size: 'medium' })
            break
          case 'compat-prefix':
            openPrefixMenu()
            break
          case 'compat-json':
            openStructuredOutputMenu()
            break
          case 'compat-responses':
            openSimpleCompatMenu('responses')
            break
          case 'compat-messages':
            openSimpleCompatMenu('messages')
            break
        }
      }}
    />
  )
}

function DshPluginCommands(props: { context: Plugin.Context }) {
  const { state } = useDshSnapshot()
  const toast = useToast()
  let notifiedVersion: string | null = null

  onMount(() => {
    const checkNotice = async () => {
      try {
        const res = await dshFetch(DSH_UPDATE_STATUS_URL, { method: 'GET' })
        if (!res.ok) return
        const body = await res.json() as Partial<DshUpdateStatusData>
        const latest = body.pluginUpdate?.latestVersion
        if (body.pluginUpdate?.hasUpdate && latest && notifiedVersion !== latest) {
          notifiedVersion = latest
          toast.show({
            variant: 'info',
            title: '插件更新',
            message: `检测到新版本 v${latest}，输入 /plugin-update 查看并升级`,
          })
        }
      } catch {
        // Non-blocking background check notice.
      }
    }
    const unsub = subscribeDshStateRefresh(() => {
      void checkNotice()
    })
    onCleanup(unsub)
  })

  props.context.keymap.layer(() => {
    const caps = state().capabilities
    const commands = [
      {
        id: 'dsh.permission',
        title: '权限审批模式',
        description: '切换文件编辑与终端命令执行审批策略',
        group: '扩展与协作',
        slash: { name: 'permission', aliases: ['权限'] },
        palette: true as const,
        enabled: caps?.permissionPresets !== false,
        run() {
          props.context.ui.dialog.show(() => <DshPermissionDialog />)
        },
      },
      {
        id: 'dsh.preset',
        title: '切换代理角色预设',
        description: '在会话首轮对话前选择代理角色预设',
        group: '扩展与协作',
        slash: { name: 'preset', aliases: ['presets', '预设'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshPresetDialog />)
        },
      },
      {
        id: 'dsh.team',
        title: '多代理协作看板',
        description: '查看共享团队任务、负责人与写入范围冲突告警',
        group: '扩展与协作',
        slash: { name: 'team', aliases: ['团队'] },
        palette: true as const,
        enabled: caps?.teams !== false,
        run() {
          props.context.ui.dialog.show(() => <DshTeamDialog />)
        },
      },
      {
        id: 'dsh.schedule',
        title: '定时与延时任务',
        description: '创建、暂停、启用或删除 Cron 周期与延时任务',
        group: '扩展与协作',
        slash: { name: 'schedule', aliases: ['schedules', '定时'] },
        palette: true as const,
        enabled: caps?.schedules !== false,
        run() {
          props.context.ui.dialog.show(() => <DshScheduleDialog />)
        },
      },
      {
        id: 'dsh.market',
        title: '插件与扩展市场',
        description: '查看已加载的 Cordis 扩展包、搜索安装插件或配置市场索引',
        group: '扩展与协作',
        slash: { name: 'market', aliases: ['plugins', '市场'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshMarketDialog />)
        },
      },
      {
        id: 'dsh.import',
        title: '导入 DeepSeek 对话归档',
        description: '从本地 .zip 导出文件导入 DeepSeek 历史对话',
        group: '扩展与协作',
        slash: { name: 'import', aliases: ['导入'] },
        palette: true as const,
        enabled: true,
        run(input?: string) {
          const initialPath = typeof input === 'string' && input.trim() ? input.trim() : undefined
          props.context.ui.dialog.show(() => <DshImportDialog initialPath={initialPath} />)
        },
      },
      {
        id: 'dsh.feedback',
        title: '评价最近回复',
        description: '对最近一条助手回复提交评价与补充备注',
        group: '扩展与协作',
        slash: { name: 'rate', aliases: ['feedback', '反馈'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshFeedbackDialog />)
        },
      },
      {
        id: 'dsh.images',
        title: '图片与文档画廊',
        description: '预览会话图片附件、已渲染的幻灯片、表格页、PDF 页面与图表',
        group: '扩展与协作',
        slash: { name: 'images', aliases: ['media', 'gallery', '图片'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshImagesDialog context={props.context} />)
        },
      },
      {
        id: 'dsh.settings',
        title: '宿主与插件运行设置',
        description: '查看并修改宿主与插件运行设置（密钥等敏感信息自动隐藏）',
        group: '扩展与协作',
        slash: { name: 'dsh-settings', aliases: ['设置'] },
        palette: true as const,
        enabled: caps?.settings !== false,
        run() {
          props.context.ui.dialog.show(() => <DshSettingsDialog />)
        },
      },
      {
        id: 'dsh.update',
        title: '插件自动更新与版本管理',
        description: '检查、升级或取消当前插件包更新，查看流式安装日志与回滚结果',
        group: '扩展与协作',
        slash: { name: 'plugin-update', aliases: ['插件更新'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshUpdateDialog />)
        },
      },
      {
        id: 'dsh.upstream-sync',
        title: '上游终端基线同步状态',
        description: '查看 upstream-lock.json 锁定版本、受保护文件与静态检查结果',
        group: '扩展与协作',
        slash: { name: 'upstream-sync', aliases: ['上游同步'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshUpstreamSyncDialog />)
        },
      },
      {
        id: 'dsh.balance',
        title: 'DeepSeek API 余额',
        description: '查询 DeepSeek 官方账户可用状态、总余额、充值与赠送余额',
        group: 'DeepSeek 官方工具',
        slash: { name: 'balance', aliases: ['余额'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshBalanceDialog />)
        },
      },
      {
        id: 'dsh.files',
        title: '官方云端文件管理',
        description: '列出、上传或删除 DeepSeek 官方云端文件',
        group: 'DeepSeek 官方工具',
        slash: { name: 'files', aliases: ['文件'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshFilesDialog />)
        },
      },
      {
        id: 'dsh.deepseek',
        title: 'DeepSeek 官方能力工具箱',
        description: '统一打开余额、文件、OCR、语音、FIM 补全与兼容接口验证',
        group: 'DeepSeek 官方工具',
        slash: { name: 'deepseek', aliases: ['官方工具'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshDeepSeekHubDialog />)
        },
      },
      {
        id: 'dsh.ocr',
        title: '文档与图片文字识别',
        description: '调用官方 OCR 接口识别本地图片、PDF 或 Office 文件',
        group: 'DeepSeek 官方工具',
        slash: { name: 'ocr', aliases: ['文字识别'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshOcrDialog />)
        },
      },
      {
        id: 'dsh.tts',
        title: '语音合成播报',
        description: '将文本合成为本地 WAV 音频文件',
        group: 'DeepSeek 官方工具',
        slash: { name: 'tts', aliases: ['语音合成'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshTtsDialog />)
        },
      },
      {
        id: 'dsh.asr',
        title: '语音转文字',
        description: '将本地 WAV 或 Opus 音频文件转写为文字',
        group: 'DeepSeek 官方工具',
        slash: { name: 'asr', aliases: ['语音识别'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshAsrDialog />)
        },
      },
      {
        id: 'dsh.fim',
        title: 'FIM 代码补全',
        description: '根据前缀与后缀代码片段生成中间补全内容',
        group: 'DeepSeek 官方工具',
        slash: { name: 'fim', aliases: ['代码补全'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshFimDialog />)
        },
      },
      {
        id: 'dsh.search',
        title: '联网搜索',
        description: '调用官方搜索接口检索网页结果并交互式查看或抓取正文',
        group: 'DeepSeek 官方工具',
        slash: { name: 'search', aliases: ['搜索'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshSearchDialog />)
        },
      },
      {
        id: 'dsh.fetch',
        title: '网页正文抓取',
        description: '调用官方抓取接口提取指定网页的可读正文内容',
        group: 'DeepSeek 官方工具',
        slash: { name: 'fetch', aliases: ['抓取'] },
        palette: true as const,
        enabled: true,
        run(input?: string) {
          const initialUrl = typeof input === 'string' && input.trim() ? input.trim() : undefined
          props.context.ui.dialog.show(() => <DshFetchDialog initialUrl={initialUrl} />)
        },
      },
    ].filter((cmd) => cmd.enabled)
    return {
      mode: 'global' as const,
      commands,
    }
  })
  return null
}

export const DshFeaturesPlugin = Plugin.define({
  id: DSH_PLUGIN_ID,
  setup(context) {
    context.ui.slot({
      append: 'app',
      render: () => <DshPluginCommands context={context} />,
    })
    context.ui.slot({
      append: 'sidebar.content',
      render: (props) => <DshSidebarSection context={context} sessionID={props.sessionID} />,
    })
  },
})

export { DshFeaturesPlugin as dshFeaturesPlugin }
export default DshFeaturesPlugin
