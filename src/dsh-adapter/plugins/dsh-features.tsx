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
import { Buffer } from 'node:buffer'
import { pathToFileURL } from 'node:url'
import { Plugin } from '@opencode/plugin/tui'
import { DialogImagePreview } from '@opencode/tui/component/dialog-image-preview'
import type { MediaItem } from '@opencode/tui/component/media/model'
import { useMedia } from '@opencode/tui/context/media'
import { useTheme } from '@opencode/tui/context/theme'
import { useDialog } from '@opencode/tui/ui/dialog'
import { DialogConfirm } from '@opencode/tui/ui/dialog-confirm'
import { DialogPrompt } from '@opencode/tui/ui/dialog-prompt'
import { DialogSelect, type DialogSelectOption } from '@opencode/tui/ui/dialog-select'
import { useToast } from '@opencode/tui/ui/toast'
import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'

export const DSH_PLUGIN_ID = 'dsh.features'
export const DSH_STATE_URL = 'http://dsh.local/api/dsh/state'
export const DSH_ACTION_URL = 'http://dsh.local/api/dsh/action'
export const DSH_SETTINGS_URL = 'http://dsh.local/api/dsh/settings'
export const DSH_PLUGINS_URL = 'http://dsh.local/api/plugin'
export const DSH_UPDATE_STATUS_URL = 'http://dsh.local/api/dsh/update/status'
export const DSH_UPDATE_CHECK_URL = 'http://dsh.local/api/dsh/update/check'
export const DSH_UPDATE_APPLY_URL = 'http://dsh.local/api/dsh/update/apply'
export const DSH_UPDATE_CANCEL_URL = 'http://dsh.local/api/dsh/update/cancel'
export const MAX_FEEDBACK_NOTE_BYTES = 8192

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

export interface DshSettingsDescriptor {
  readonly ns?: string
  readonly namespace?: string
  readonly title?: string
  readonly description?: string
  readonly revision?: number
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
  readonly aliases?: readonly string[]
}> = [
  {
    value: 'default',
    title: '默认模式（修改与命令均需确认）',
    description: '在修改工作区文件或执行终端命令前弹出确认提示',
    aliases: ['ask', 'workspace-write'],
  },
  {
    value: 'accept-edits',
    title: '自动批准文件编辑',
    description: '自动允许工作区文件读写修改，执行终端命令时仍需确认',
    aliases: ['auto'],
  },
  {
    value: 'plan-only',
    title: '仅规划只读模式',
    description: '仅允许只读检索与方案规划，拦截所有写入与命令工具',
    aliases: ['read-only', 'readonly'],
  },
  {
    value: 'bypass',
    title: '完全放行模式（跳过审批）',
    description: '无限制执行文件修改与终端命令，不弹出权限确认',
    aliases: ['full-access', 'danger-full-access'],
  },
]

function canonicalizePermissionValue(mode: string): string {
  const clean = mode.trim().toLowerCase()
  for (const item of PERMISSION_MODES) {
    if (item.value === clean || item.aliases?.includes(clean)) return item.value
  }
  return clean || 'default'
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
  const toolCountLabel = createMemo(() => `已加载 ${state().registeredToolNames.length} 个工具`)

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const live = state().permissionPresetOptions
    if (Array.isArray(live) && live.length > 0) {
      const mapped: DialogSelectOption<string>[] = live.map((item) => {
        const canonical = canonicalizePermissionValue(item.name)
        const known = PERMISSION_MODES.find((m) => m.value === canonical)
        const hasCustomTitle = Boolean(item.title && item.title.trim() && item.title.trim() !== item.name)
        const hasCustomDesc = Boolean(item.description && item.description.trim() && item.description.trim() !== item.name)
        const title = hasCustomTitle ? item.title! : (known?.title ?? item.title ?? item.name)
        const description = hasCustomDesc ? item.description! : (known?.description ?? item.description ?? item.name)
        const aliases = known?.aliases ?? []
        const filterValue = known?.value ?? item.name
        return {
          title,
          value: filterValue,
          description,
          category: undefined,
          searchText: `${item.name} ${filterValue} ${title} ${aliases.join(' ')}`,
          footer: (item.name === currentMode() || filterValue === currentMode()) ? `当前启用 · ${toolCountLabel()}` : toolCountLabel(),
        }
      })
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
      return mapped
    }
    return PERMISSION_MODES.map((item) => ({
      title: item.title,
      value: item.value,
      description: item.description,
      searchText: `${item.value} ${item.title} ${(item.aliases ?? []).join(' ')}`,
      footer: item.value === currentMode() ? `当前启用 · ${toolCountLabel()}` : toolCountLabel(),
    }))
  })

  return (
    <DialogSelect
      title={`权限审批模式（${toolCountLabel()}）`}
      description={`当前代理会话共注册 ${state().registeredToolNames.length} 个可用工具`}
      placeholder="筛选权限审批模式"
      options={options()}
      current={currentMode()}
      locked={busy()}
      footer={<text fg={theme.text.muted}>{toolCountLabel()}</text>}
      onSelect={(option) => {
        if (busy()) return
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
      placeholder="*/15 * * * * | 运行测试套件并汇报结果"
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
          const msg = '请使用 "<cron 或延时> | <执行指令>" 格式（例如 "10m | 检查构建状态"）。'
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
    dialog.replace(() => (
      <DshScheduleCreatePrompt
        customFetch={props.customFetch}
        onDone={(nextState) => {
          dialog.replace(() => (
            <DshScheduleDialog
              customFetch={props.customFetch}
              initialState={nextState}
            />
          ))
        }}
      />
    ))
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
    dialog.replace(() => (
      <DialogConfirm
        title="删除定时任务"
        message={`确认删除定时任务 "${target.schedule}"（${target.prompt}）？`}
        label={{ confirm: '删除', cancel: '取消' }}
        onCancel={() => {
          dialog.replace(() => <DshScheduleDialog customFetch={props.customFetch} initialState={snapshot} />)
        }}
        onConfirm={() => {
          void dispatchDshAction('deleteSchedule', { id: target.id }, props.customFetch).then((res) => {
            if (!res.ok) {
              toast.show({ variant: 'error', title: '定时任务', message: res.error ?? '删除定时任务失败' })
              dialog.replace(() => <DshScheduleDialog customFetch={props.customFetch} initialState={snapshot} />)
              return
            }
            toast.show({
              variant: 'success',
              title: '定时任务',
              message: res.message ?? `已删除定时任务 ${target.id}`,
            })
            dialog.replace(() => <DshScheduleDialog customFetch={props.customFetch} initialState={res.state} />)
          })
        }}
      />
    ))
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
      placeholder="https://registry.example.com/plugins.json"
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
    dialog.replace(() => (
      <DshMarketIndexesPrompt
        initialUrls={currentUrls}
        customFetch={props.customFetch}
        onDone={(nextState) => {
          dialog.replace(() => (
            <DshMarketDialog
              customFetch={props.customFetch}
              initialState={nextState ?? state()}
              initialTab={activeTab()}
            />
          ))
        }}
      />
    ))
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

    const marketItems: DialogSelectOption<string>[] = state().marketPlugins.map((row) => ({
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
    }))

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
      placeholder="/path/to/deepseek-chat-export.zip"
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
        dialog.replace(() => (
          <DshFeedbackNotePrompt
            rating={option.value}
            customFetch={props.customFetch}
            onBack={() => dialog.replace(() => <DshFeedbackDialog customFetch={props.customFetch} />)}
          />
        ))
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
    dialog.replace(() => <DialogImagePreview images={previewItems} initial={safeIndex} />)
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
              <box flexDirection="row" gap={1} minWidth={0} onMouseUp={() => item.onOpen()}>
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
    void loadDescriptors()
  })

  const options = createMemo<DialogSelectOption<{ ns: string; key: string; schema: Record<string, unknown>; current: unknown; revision?: number; isSecret: boolean }>[]>(() => {
    const out: DialogSelectOption<{ ns: string; key: string; schema: Record<string, unknown>; current: unknown; revision?: number; isSecret: boolean }>[] = []
    for (const desc of descriptors()) {
      const ns = (desc.ns || desc.namespace || '').trim()
      if (!ns) continue
      const schema = isRecord(desc.schema) ? desc.schema : {}
      const propsMap = isRecord(schema.properties) ? schema.properties : {}
      const valMap = isRecord(desc.value) ? desc.value : {}
      const secretNames = new Set(
        (desc.secrets ?? [])
          .map((s) => (typeof s.path === 'string' ? s.path : (Array.isArray(s.path) ? s.path.join('.') : (s.name || s.ref || ''))))
          .filter(Boolean),
      )
      for (const [key, rawField] of Object.entries(propsMap)) {
        const fieldSchema = isRecord(rawField) ? rawField : {}
        const isSecret = secretNames.has(key) || fieldSchema.format === 'password'
        const current = valMap[key]
        const rawDisplayVal = isSecret
          ? '••••••••'
          : (current === undefined ? '未设置' : (typeof current === 'object' ? JSON.stringify(current) : String(current)))
        const displayVal = (!isSecret && key === 'upstreamRepo')
          ? rawDisplayVal.replace(/\/opencode\b/gi, '/上游终端基线')
          : rawDisplayVal
        out.push({
          title: `${ns}.${key}`,
          value: { ns, key, schema: fieldSchema, current, revision: desc.revision, isSecret },
          description: asString(fieldSchema.description) || asString(fieldSchema.title) || asString(fieldSchema.type) || '配置项',
          footer: displayVal,
          searchText: `${ns} ${key} ${asString(fieldSchema.title)} ${asString(fieldSchema.description)}`,
        })
      }
    }
    return out
  })

  const applySettingOp = async (ns: string, key: string, nextValue: unknown, expectedRevision?: number) => {
    if (busy()) return
    setBusy(true)
    try {
      const res = await fetchFn()(DSH_SETTINGS_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ns,
          ops: [{ op: 'set', path: [key], value: nextValue }],
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        }),
      })
      const body = await res.json().catch(() => ({})) as { ok?: boolean; error?: { message?: string }; descriptors?: DshSettingsDescriptor[] }
      if (!res.ok || body.ok === false) {
        toast.show({
          variant: 'error',
          title: '宿主配置',
          message: body.error?.message || `更新 ${ns}.${key} 失败 (HTTP ${String(res.status)})`,
        })
        return
      }
      if (Array.isArray(body.descriptors)) setDescriptors(body.descriptors)
      toast.show({ variant: 'success', title: '宿主配置', message: `已更新 ${ns}.${key}` })
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogSelect
      title="宿主与插件配置"
      description={loading() ? '正在读取宿主配置 Schema…' : (!available() ? '当前宿主未挂载 settings 服务' : `共发现 ${descriptors().length} 个配置命名空间`)}
      placeholder="搜索配置项（namespace.key）"
      options={options()}
      locked={busy() || loading()}
      footer={<text fg={theme.text.muted}>回车切换布尔值、枚举项或打开编辑框</text>}
      onSelect={(option) => {
        const { ns, key, schema, current, revision, isSecret } = option.value
        const fieldType = asString(schema.type)
        const enumVals = Array.isArray(schema.enum) ? schema.enum : undefined
        if (fieldType === 'boolean') {
          void applySettingOp(ns, key, !Boolean(current), revision)
          return
        }
        if (enumVals && enumVals.length > 0) {
          dialog.replace(() => (
            <DialogSelect
              title={`选择 ${ns}.${key}`}
              options={enumVals.map((v) => ({ title: String(v), value: v, footer: v === current ? '当前值' : '' }))}
              current={current}
              onSelect={(picked) => {
                void applySettingOp(ns, key, picked.value, revision).then(() => dialog.clear())
              }}
            />
          ))
          return
        }
        toast.show({
          variant: 'info',
          title: `${ns}.${key}`,
          message: isSecret
            ? '敏感字段已脱敏，请通过 /apikey 或宿主配置接口更新'
            : `当前值：${current === undefined ? '未设置' : String(current)}`,
        })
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
    readonly updateKind: 'registry' | 'git' | null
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

export function DshUpdateDialog(props: {
  customFetch?: typeof globalThis.fetch
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const [statusData, setStatusData] = createSignal<DshUpdateStatusData | null>(null)
  const [loading, setLoading] = createSignal(true)
  const [busy, setBusy] = createSignal(false)
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  const loadStatus = async () => {
    try {
      const res = await fetchFn()(DSH_UPDATE_STATUS_URL)
      if (!res.ok) return
      const data = await res.json() as DshUpdateStatusData
      setStatusData(data)
    } catch {
      // Leave previous snapshot in place on transient read failure.
    } finally {
      setLoading(false)
    }
  }

  onMount(() => {
    dialog.setSize('large')
    void loadStatus()
    const unsub = subscribeDshStateRefresh(() => {
      void loadStatus()
    })
    const timer = setInterval(() => {
      if (statusData()?.pluginUpdate.status === 'updating' || busy()) {
        void loadStatus()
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
    const current = pu.installedVersion ? `v${pu.installedVersion}` : '未知'
    const latest = pu.latestVersion ? `v${pu.latestVersion}` : '暂无更高版本'
    if (pu.status === 'updating') return `${formatUpdateStepLabel(pu.step)}（当前 ${current}）`
    if (pu.lastResult) {
      const r = pu.lastResult
      if (r.application === 'applied') return `已热更新生效：v${r.from} -> v${r.to}`
      if (r.application === 'restart-required') return `已安装完成，请重启宿主进程生效（${formatRestartReasonLabel(r.restartReason)}）`
      if (r.application === 'cancelled') return `已取消更新（保持 v${r.from}）`
      if (r.restored) return `安装失败，已自动回滚至 v${r.from}`
      if (r.application === 'failed') return `更新失败：${r.error || '未知错误'}`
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
      locked={loading()}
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
          dialog.replace(() => <DshUpstreamSyncDialog customFetch={props.customFetch} />)
        }
      }}
    />
  )
}

export function DshUpstreamSyncDialog(props: {
  customFetch?: typeof globalThis.fetch
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const [statusData, setStatusData] = createSignal<DshUpdateStatusData | null>(null)
  const [loading, setLoading] = createSignal(true)
  const fetchFn = () => props.customFetch ?? globalThis.__dshInProcessFetch ?? globalThis.fetch

  const loadStatus = async () => {
    try {
      const res = await fetchFn()(DSH_UPDATE_STATUS_URL)
      if (!res.ok) return
      setStatusData(await res.json() as DshUpdateStatusData)
    } finally {
      setLoading(false)
    }
  }

  onMount(() => {
    dialog.setSize('large')
    void loadStatus()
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

  const options = createMemo<DialogSelectOption<{ kind: string }>[]>(() => {
    const up = statusData()?.upstreamSync
    const shortCommit = up?.upstreamCommit ? up.upstreamCommit.slice(0, 7) : '未记录'
    const gateEntries = Object.entries(up?.hygieneGates ?? {})
    const gateLabelMap: Record<string, string> = {
      maxUnshimmedBunRefs: '未垫片运行时引用上限',
      maxVisibleOpenCodeMentions: '可见旧品牌词上限',
      maxFitCoverCount: '裁切填充模式上限',
      maxOnKeyPressProps: '旧版按键属性上限',
    }
    const formatGateLabel = (key: string) => gateLabelMap[key] ?? key.replace(/opencode/gi, '旧品牌')
    const out: DialogSelectOption<{ kind: string }>[] = [
      {
        title: '检查远端最新标签',
        value: { kind: 'remote-check' },
        description: formatRemoteStatusLabel(up?.remoteStatus ?? 'skipped'),
        footer: up?.latestRemoteTag || '未拉取',
      },
      {
        title: `上游基线快照：${up?.upstreamTag || '未锁定'}`,
        value: { kind: 'noop' },
        description: `提交：${shortCommit} | 锁定标签：${up?.upstreamTag || '未锁定'}`,
        footer: up?.present ? '锁文件有效' : '锁文件缺失',
      },
      {
        title: `核心渲染库版本：${up?.opentuiVersion || '未记录'}`,
        value: { kind: 'noop' },
        description: `关联包数量：${String(up?.opentuiPackages.length ?? 0)} | 受保护本地文件：${String(up?.protectedLocalFiles.length ?? 0)}`,
        footer: up?.syncedAt || '未同步',
      },
    ]
    if (gateEntries.length > 0) {
      for (const [gateKey, gateVal] of gateEntries.slice(0, 4)) {
        out.push({
          title: `静态门禁：${formatGateLabel(gateKey)}`,
          value: { kind: 'noop' },
          description: '上游三路同步后必须通过的静态校验阈值',
          footer: typeof gateVal === 'object' ? JSON.stringify(gateVal) : String(gateVal),
        })
      }
    }
    out.push({
      title: '命令行三路同步指引',
      value: { kind: 'guide' },
      description: 'npm run sync:upstream -- --check',
      footer: '回车查看提示',
    })
    out.push({
      title: '返回插件更新面板',
      value: { kind: 'back' },
      description: '切换回 /update 自动更新与版本管理',
      footer: '/update',
    })
    return out
  })

  return (
    <DialogSelect
      title="上游终端基线锁定与同步状态"
      description={loading() ? '正在读取 upstream-lock.json…' : (statusData()?.upstreamSync.present ? '已加载本地上游锁定快照' : '当前目录未检测到 upstream-lock.json（并行构建或精简环境）')}
      placeholder="查看锁定信息或发起远端检查"
      options={options()}
      locked={loading()}
      footer={<text fg={theme.text.muted}>开发者可在仓库根目录执行 npm run sync:upstream -- --check 进行干跑核查</text>}
      onSelect={(option) => {
        if (option.value.kind === 'remote-check') {
          void runRemoteCheck()
        } else if (option.value.kind === 'guide') {
          toast.show({ variant: 'info', title: '三路同步指引', message: '请在终端执行 npm run sync:upstream -- --check' })
        } else if (option.value.kind === 'back') {
          dialog.replace(() => <DshUpdateDialog customFetch={props.customFetch} />)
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
            message: `检测到新版本 v${latest}，输入 /update 查看并升级`,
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
        title: '宿主与插件配置',
        description: '查看并实时热更新宿主插件配置 Schema（敏感字段自动脱敏）',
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
        slash: { name: 'update', aliases: ['更新'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshUpdateDialog />)
        },
      },
      {
        id: 'dsh.upstream-sync',
        title: '上游终端基线同步状态',
        description: '查看 upstream-lock.json 锁定版本、受保护文件与静态门禁阈值',
        group: '扩展与协作',
        slash: { name: 'upstream-sync', aliases: ['上游同步'] },
        palette: true as const,
        enabled: true,
        run() {
          props.context.ui.dialog.show(() => <DshUpstreamSyncDialog />)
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
