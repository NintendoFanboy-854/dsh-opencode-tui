/**
 * Idiomatic upstream OpenCode TUI builtin feature plugin (`dsh.features`) exposing
 * DeepSeek Harness capabilities that have no native upstream dialog:
 *   - Permission Mode (`dsh.permission`, `/permission`, `/权限`)
 *   - Agent Presets (`dsh.preset`, `/preset`, `/presets`)
 *   - Multi-Agent Team Board (`dsh.team`, `/team`)
 *   - Schedules & Timers (`dsh.schedule`, `/schedule`, `/schedules`)
 *   - Plugin Market (`dsh.market`, `/market`)
 *   - DeepSeek Chat Archive Import (`dsh.import`, `/import`)
 *   - Message Feedback (`dsh.feedback`, `/rate`, `/feedback`, `/反馈`)
 *   - Office & Rendered Images Gallery (`dsh.images`, `/images`)
 *   - Concise `sidebar.content` section matching upstream `SidebarMcp` visual style 1:1
 *
 * Built exclusively from upstream `DialogSelect`, `DialogPrompt`, `DialogConfirm`,
 * `DialogImagePreview`, `useMedia`, `useDialog`, `useToast`, `Plugin.define`,
 * `context.keymap.layer`, and `context.ui.slot` primitives.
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
export const MAX_FEEDBACK_NOTE_BYTES = 8192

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

export interface DshStateSnapshot {
  readonly permissionMode: string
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
          const leftMsg = `Overlaps #${peer.id} (${rightScope})`
          const rightMsg = `Overlaps #${current.id} (${leftScope})`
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
    return range ? `Sheet "${sheet}" ${range}` : `Sheet "${sheet}"`
  }
  const slide = typeof raw.slide === 'number' && Number.isFinite(raw.slide) ? raw.slide : undefined
  const explicitTitle = (asString(raw.label) || asString(raw.title) || asString(raw.name)).trim()
  if (slide !== undefined) {
    return explicitTitle && !/^slide\s+\d+/i.test(explicitTitle)
      ? `Slide ${slide} — ${explicitTitle}`
      : explicitTitle || `Slide ${slide}`
  }
  const page = typeof raw.page === 'number' && Number.isFinite(raw.page) ? raw.page : undefined
  if (page !== undefined) {
    return explicitTitle && !/^page\s+\d+/i.test(explicitTitle)
      ? `Page ${page} — ${explicitTitle}`
      : explicitTitle || `Page ${page}`
  }
  return explicitTitle || `Rendered Image ${fallbackIndex + 1}`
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
      title: (asString(row.title) || asString(row.subject) || `Task ${idx + 1}`).trim(),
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
      'scheduled'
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
      const category =
        asString(row.category).trim() ||
        (row.sheet || row.slide || row.page || asString(row.sourceTool) === 'document_render'
          ? 'Office & Document Render'
          : 'Rendered Media')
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
    name: (asString(row.label) || asString(row.name) || `subagent-${idx + 1}`).trim(),
    status: (asString(row.status) || 'running').trim(),
    role: asString(row.role).trim() || undefined,
  }))

  return {
    permissionMode,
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
    renderedImages,
    goal: goal && goal.objective ? goal : null,
    subagents,
  }
}

export async function fetchDshState(customFetch?: typeof globalThis.fetch): Promise<DshStateSnapshot> {
  const response = await dshFetch(DSH_STATE_URL, { method: 'GET' }, customFetch)
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(detail || `Failed to load DSH state (HTTP ${response.status})`)
  }
  const body = await response.json().catch(() => ({}))
  return normalizeDshState(body)
}

function extractActionError(body: unknown, status: number): string {
  if (isRecord(body)) {
    if (typeof body.error === 'string' && body.error.trim()) return body.error.trim()
    if (isRecord(body.error) && typeof body.error.message === 'string' && body.error.message.trim()) {
      return body.error.message.trim()
    }
    if (typeof body.message === 'string' && body.message.trim()) return body.message.trim()
  }
  return `Action failed (HTTP ${status})`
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

function useDshSnapshot(customFetch?: typeof globalThis.fetch, initialState?: DshStateSnapshot) {
  const [state, setState] = createSignal<DshStateSnapshot>(initialState ?? createEmptyDshState())
  const [loading, setLoading] = createSignal(initialState === undefined)
  const [loadError, setLoadError] = createSignal<string | null>(null)

  let hydrated = initialState !== undefined
  const reload = async () => {
    if (!hydrated) setLoading(true)
    try {
      const next = await fetchDshState(customFetch)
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
    title: 'Default (Ask on write & shell)',
    description: 'Prompt for confirmation before workspace edits or shell execution',
    aliases: ['ask', 'workspace-write'],
  },
  {
    value: 'accept-edits',
    title: 'Accept Edits',
    description: 'Auto-approve workspace file edits while still asking on shell commands',
    aliases: ['auto'],
  },
  {
    value: 'plan-only',
    title: 'Plan Only (Read-only)',
    description: 'Read-only inspection and planning with mutating tools blocked',
    aliases: ['read-only', 'readonly'],
  },
  {
    value: 'bypass',
    title: 'Bypass / Full Access',
    description: 'Unrestricted tool and shell execution without approval prompts',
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
  const toolCountLabel = createMemo(() => `${state().registeredToolNames.length} active tools`)

  const options = createMemo<DialogSelectOption<string>[]>(() =>
    PERMISSION_MODES.map((item) => ({
      title: item.title,
      value: item.value,
      description: item.description,
      searchText: `${item.value} ${(item.aliases ?? []).join(' ')}`,
      footer: item.value === currentMode() ? `active · ${toolCountLabel()}` : toolCountLabel(),
    })),
  )

  return (
    <DialogSelect
      title={`Permission Mode (${toolCountLabel()})`}
      description={`${toolCountLabel()} registered on active agent`}
      placeholder="Filter permission modes"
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
              toast.show({ variant: 'error', title: 'Permission Mode', message: res.error ?? 'Failed to update mode' })
              return
            }
            if (res.state) setState(res.state)
            toast.show({
              variant: 'success',
              title: 'Permission Mode',
              message: res.message ?? `Permission mode set to ${option.value}`,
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
      const lockBadge = state().presetLocked ? '[Locked after Turn 1]' : undefined
      return {
        title: preset.title,
        value: preset.name,
        description: [preset.description, lockBadge].filter(Boolean).join(' '),
        searchText: `${preset.name} ${preset.description ?? ''}`,
        footer:
          lockBadge ?? (isCurrent ? 'active' : undefined),
        footerColor: state().presetLocked ? theme.text.feedback.warning.base : theme.text.muted,
      }
    }),
  )

  return (
    <DialogSelect
      title={state().presetLocked ? 'Agent Presets [Locked after Turn 1]' : 'Agent Presets'}
      description={
        state().presetLocked
          ? '[Locked after Turn 1] Create a new session to change the agent preset.'
          : 'Select an agent preset for this session'
      }
      placeholder="Search presets"
      options={options()}
      current={state().activePreset}
      locked={busy()}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1} paddingBottom={1}>
          <text fg={theme.text.muted}>
            {state().presetLocked ? 'No presets configured [Locked after Turn 1]' : 'No presets configured'}
          </text>
        </box>
      }
      footer={
        state().presetLocked ? (
          <text fg={theme.text.feedback.warning.base}>[Locked after Turn 1]</text>
        ) : undefined
      }
      onSelect={(option) => {
        if (state().presetLocked) {
          toast.show({
            variant: 'warning',
            title: 'Agent Presets',
            message: 'Presets are [Locked after Turn 1]; start a new session to switch presets.',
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
              toast.show({ variant: 'error', title: 'Agent Presets', message: res.error ?? 'Failed to select preset' })
              return
            }
            if (res.state) setState(res.state)
            toast.show({
              variant: 'success',
              title: 'Agent Presets',
              message: res.message ?? `Activated preset ${option.value}`,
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
      const scopeLabel = task.writeScopes.length > 0 ? `scopes: ${task.writeScopes.join(', ')}` : 'scopes: none'
      const ownerLabel = task.ownerName ? `owner: ${task.ownerName}` : 'owner: unassigned'
      const warnLabel =
        task.writeScopeWarnings.length > 0
          ? `scope overlap: ${task.writeScopeWarnings.join('; ')}`
          : undefined
      const readyTag = task.ready ? ' [ready]' : ''
      return {
        title: `#${task.id} ${task.title}`,
        value: task.id,
        description: [ownerLabel, scopeLabel, warnLabel, task.description].filter(Boolean).join(' · '),
        searchText: `${task.id} ${task.title} ${task.ownerName ?? ''} ${task.writeScopes.join(' ')} ${task.status}`,
        footer:
          task.writeScopeWarnings.length > 0
            ? `${task.status}${readyTag} · overlap warning`
            : `${task.status}${readyTag}`,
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
      ? `Write-scope overlap: ${state().writeScopeWarnings.join(' | ')}`
      : undefined,
  )

  return (
    <DialogSelect
      title="Multi-Agent Team Board"
      description={warningSummary()}
      placeholder="Filter team tasks by ID, title, owner, or write scope"
      options={options()}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1} paddingBottom={1}>
          <text fg={theme.text.muted}>No multi-agent team tasks recorded</text>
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
          title: 'refresh',
          selection: 'none',
          onTrigger: () => {
            void reload().then(() => {
              toast.show({ variant: 'info', title: 'Team Board', message: 'Refreshed team tasks' })
            })
          },
        },
      ]}
      onSelect={(option) => {
        const task = state().team.find((item) => item.id === option.value)
        if (!task) return
        toast.show({
          variant: task.writeScopeWarnings.length > 0 ? 'warning' : 'info',
          title: `Task #${task.id} (${task.status}${task.ready ? ' [ready]' : ''})`,
          message:
            task.writeScopeWarnings.length > 0
              ? `${task.title} — ${task.writeScopeWarnings.join('; ')}`
              : `${task.title} (${task.ownerName ?? 'unassigned'})`,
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
      title="Create Schedule"
      subtitle="Format: <cron or delay> | <prompt>"
      placeholder="*/15 * * * * | Run test suite"
      busy={busy()}
      busyText="Creating schedule…"
      description={() => (
        <box>
          <text fg={theme.text.muted}>
            Enter `&lt;cron|delay&gt; | &lt;prompt&gt;` (for example `10m | Check deployment` or `0 9 * * * | Daily summary`).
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
          const msg = 'Use "<cron or delay> | <prompt>" (e.g. "10m | Check build").'
          setErrorText(msg)
          toast.show({ variant: 'error', title: 'Create Schedule', message: msg })
          return
        }
        setBusy(true)
        setErrorText(null)
        void dispatchDshAction('createSchedule', parsed, props.customFetch)
          .then((res) => {
            if (!res.ok) {
              const msg = res.error ?? 'Failed to create schedule'
              setErrorText(msg)
              toast.show({ variant: 'error', title: 'Create Schedule', message: msg })
              return
            }
            toast.show({
              variant: 'success',
              title: 'Schedules',
              message: res.message ?? `Created schedule (${parsed.schedule})`,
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
          toast.show({ variant: 'error', title: 'Schedules', message: res.error ?? 'Failed to toggle schedule' })
          return
        }
        if (res.state) setState(res.state)
        else await reload()
        toast.show({
          variant: 'success',
          title: 'Schedules',
          message: res.message ?? `${target.enabled ? 'Paused' : 'Enabled'} schedule ${target.id}`,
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
        title="Delete Schedule"
        message={`Delete schedule "${target.schedule}" (${target.prompt})?`}
        label={{ confirm: 'Delete', cancel: 'Cancel' }}
        onCancel={() => {
          dialog.replace(() => <DshScheduleDialog customFetch={props.customFetch} initialState={snapshot} />)
        }}
        onConfirm={() => {
          void dispatchDshAction('deleteSchedule', { id: target.id }, props.customFetch).then((res) => {
            if (!res.ok) {
              toast.show({ variant: 'error', title: 'Schedules', message: res.error ?? 'Failed to delete schedule' })
              dialog.replace(() => <DshScheduleDialog customFetch={props.customFetch} initialState={snapshot} />)
              return
            }
            toast.show({
              variant: 'success',
              title: 'Schedules',
              message: res.message ?? `Deleted schedule ${target.id}`,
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
      category: 'Active & Paused Schedules',
      description: [
        sched.enabled ? 'enabled' : 'disabled',
        sched.lastFiredStatus ? `last fired: ${sched.lastFiredStatus}` : undefined,
      ]
        .filter(Boolean)
        .join(' · '),
      searchText: `${sched.id} ${sched.schedule} ${sched.prompt} ${sched.status}`,
      footer: [sched.enabled ? 'enabled' : 'paused', sched.lastFiredStatus ? `last: ${sched.lastFiredStatus}` : undefined]
        .filter(Boolean)
        .join(' · '),
      footerColor: sched.enabled ? theme.text.feedback.success.base : theme.text.muted,
    })),
    {
      title: '+ Create new schedule…',
      value: CREATE_SCHEDULE_SENTINEL,
      category: 'Actions',
      description: 'Add a cron expression or delay timer prompt',
      footer: 'ctrl+a',
    },
  ])

  return (
    <DialogSelect
      title="Schedules & Timers"
      placeholder="Filter schedules or select + Create new schedule"
      options={options()}
      locked={busy()}
      preserveSelection={true}
      actions={[
        {
          command: 'dsh.schedule.create',
          bind: 'ctrl+a',
          title: 'new',
          selection: 'none',
          onTrigger: openCreatePrompt,
        },
        {
          command: 'dsh.schedule.toggle',
          bind: 'ctrl+t',
          title: 'toggle',
          disabled: (opt) => !opt || opt.value === CREATE_SCHEDULE_SENTINEL,
          onTrigger: (opt) => toggleSchedule(opt.value),
        },
        {
          command: 'dsh.schedule.delete',
          bind: 'ctrl+d',
          title: 'delete',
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
      title="Plugin Market Indexes"
      subtitle="Comma-separated index URLs"
      value={props.initialUrls.join(', ')}
      placeholder="https://registry.example.com/plugins.json"
      busy={busy()}
      busyText="Updating market indexes…"
      description={() => (
        <box>
          <text fg={theme.text.muted}>Enter one or more plugin market index URLs separated by commas.</text>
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
              const msg = res.error ?? 'Failed to update market indexes'
              setErrorText(msg)
              toast.show({ variant: 'error', title: 'Plugin Market', message: msg })
              return
            }
            toast.show({
              variant: 'success',
              title: 'Plugin Market',
              message: res.message ?? `Configured ${urls.length} market index URL(s)`,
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
}) {
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface('dialog')
  const [state, setState] = createSignal<DshStateSnapshot>(props.initialState ?? createEmptyDshState())
  const [searching, setSearching] = createSignal(false)
  const [installingKey, setInstallingKey] = createSignal<string | null>(null)
  const [marketErr, setMarketErr] = createSignal<string | null>(props.initialState?.marketError ?? null)

  const runSearchOnce = async (query = '') => {
    setSearching(true)
    try {
      const res = await dispatchDshAction('searchPluginMarket', { query }, props.customFetch)
      if (!res.ok) {
        setMarketErr(res.error ?? 'Market search failed')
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
            />
          ))
        }}
      />
    ))
  }

  const options = createMemo<DialogSelectOption<string>[]>(() =>
    state().marketPlugins.map((row) => ({
      title: `${row.name} (${row.version})`,
      value: `${row.name}::${row.registry ?? ''}::${row.indexUrl}`,
      category: row.installed ? 'Installed' : 'Available',
      description: [row.description, row.registry ? `registry: ${row.registry}` : undefined]
        .filter(Boolean)
        .join(' · '),
      searchText: `${row.name} ${row.title} ${row.version} ${row.registry ?? ''} ${row.description}`,
      footer:
        installingKey() === row.name
          ? 'installing…'
          : [row.installed ? 'installed' : 'install', row.registry].filter(Boolean).join(' · '),
      footerColor: row.installed ? theme.text.feedback.success.base : theme.text.muted,
    })),
  )

  return (
    <DialogSelect
      title="Plugin Market"
      description={marketErr() ?? undefined}
      placeholder="Search market plugins (ctrl+u to edit index URLs)"
      options={options()}
      locked={installingKey() !== null}
      preserveSelection={true}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1} paddingBottom={1} gap={1}>
          <Show
            when={!searching()}
            fallback={<text fg={theme.text.muted}>Searching plugin market…</text>}
          >
            <Show
              when={marketErr()}
              fallback={<text fg={theme.text.muted}>No market plugins found. Press ctrl+u to configure index URLs.</text>}
            >
              {(err) => <text fg={theme.text.feedback.error.base}>Market error: {err()}</text>}
            </Show>
          </Show>
        </box>
      }
      footer={
        marketErr() ? (
          <text fg={theme.text.feedback.error.base} wrapMode="none" truncate>
            {marketErr()}
          </text>
        ) : undefined
      }
      actions={[
        {
          command: 'dsh.market.indexes',
          bind: 'ctrl+u',
          title: 'edit indexes',
          selection: 'none',
          onTrigger: openIndexesPrompt,
        },
        {
          command: 'dsh.market.refresh',
          bind: 'ctrl+r',
          title: 'refresh',
          selection: 'none',
          disabled: searching(),
          onTrigger: () => {
            void runSearchOnce('')
          },
        },
      ]}
      onSelect={(option) => {
        if (option.value === EDIT_MARKET_INDEXES_SENTINEL) {
          openIndexesPrompt()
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
              const msg = res.error ?? `Failed to install ${row.name}`
              setMarketErr(msg)
              toast.show({ variant: 'error', title: 'Plugin Market', message: msg })
              return
            }
            if (res.state) setState(res.state)
            else {
              const refreshed = await fetchDshState(props.customFetch).catch(() => undefined)
              if (refreshed) setState(refreshed)
            }
            toast.show({
              variant: 'success',
              title: 'Plugin Market',
              message: res.message ?? `Installed ${row.name}@${row.version}`,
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
      title="Import DeepSeek Chat Archive"
      subtitle="Provide a DeepSeek chat export .zip archive path"
      value={props.initialPath}
      placeholder="/path/to/deepseek-chat-export.zip"
      busy={busy()}
      busyText="Importing archive…"
      description={() => (
        <box>
          <text fg={theme.text.muted}>Enter the local filesystem path to a `.zip` DeepSeek chat archive.</text>
          <Show when={errorText()}>
            {(err) => <text fg={theme.text.feedback.error.base}>{err()}</text>}
          </Show>
        </box>
      )}
      onConfirm={(rawPath) => {
        const archivePath = rawPath.trim()
        if (!archivePath) {
          const msg = 'Archive path is required.'
          setErrorText(msg)
          toast.show({ variant: 'error', title: 'Import Archive', message: msg })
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
              const msg = res.error ?? 'Failed to import DeepSeek chat archive'
              // Keep prompt open with inline error AND toast visible on invalid .json or corrupt archive.
              setErrorText(msg)
              toast.show({ variant: 'error', title: 'Import Failed', message: msg })
              return
            }
            toast.show({
              variant: 'success',
              title: 'Import Complete',
              message: res.message ?? `Imported DeepSeek archive ${archivePath}`,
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
      title={`Rate Response: ${props.rating === 'helpful' ? 'Helpful' : 'Unhelpful'}`}
      subtitle="Optional feedback note (<= 8192 bytes)"
      placeholder="Optional note — press Enter to submit immediately"
      busy={busy()}
      busyText="Submitting feedback…"
      description={() => (
        <box>
          <text fg={theme.text.muted}>
            Add an optional note (max {MAX_FEEDBACK_NOTE_BYTES} UTF-8 bytes) or leave blank to submit.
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
          const msg = `Feedback note exceeds ${MAX_FEEDBACK_NOTE_BYTES} bytes (${byteLength} bytes).`
          setErrorText(msg)
          toast.show({ variant: 'error', title: 'Feedback Note Too Long', message: msg })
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
              const msg = res.error ?? 'Failed to submit message feedback'
              setErrorText(msg)
              toast.show({ variant: 'error', title: 'Feedback Failed', message: msg })
              return
            }
            toast.show({
              variant: 'success',
              title: 'Feedback Submitted',
              message: res.message ?? `Recorded ${props.rating} rating`,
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
      title: 'Helpful',
      value: 'helpful',
      description: 'Upvote the latest assistant response',
      searchText: 'helpful upvote good positive',
      footer: 'upvote',
    },
    {
      title: 'Unhelpful',
      value: 'unhelpful',
      description: 'Downvote the latest assistant response and attach an optional note',
      searchText: 'unhelpful downvote bad issue',
      footer: 'downvote',
    },
  ]

  return (
    <DialogSelect
      title="Rate Latest Response"
      placeholder="Choose rating"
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

export function DshImagesDialog(props: {
  customFetch?: typeof globalThis.fetch
  initialState?: DshStateSnapshot
}) {
  const dialog = useDialog()
  const theme = useTheme().surface('dialog')
  const media = tryUseMedia()
  const { state } = useDshSnapshot(props.customFetch, props.initialState)

  onMount(() => dialog.setSize('large'))

  const options = createMemo<DialogSelectOption<number>[]>(() =>
    state().renderedImages.map((img, idx) => {
      const dims = img.width && img.height ? `${img.width}×${img.height}` : undefined
      return {
        title: img.label,
        value: idx,
        category: img.category,
        description: img.description,
        searchText: `${img.label} ${img.category} ${img.description ?? ''} ${img.mime}`,
        footer: [dims, img.mime].filter(Boolean).join(' · '),
      }
    }),
  )

  const openAtIndex = (selectedIndex: number) => {
    const items = state().renderedImages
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

    const previewItems = items.map((entry) => ({
      uri: entry.uri,
      mention: { text: entry.label },
    }))
    dialog.replace(() => <DialogImagePreview images={previewItems} initial={safeIndex} />)
  }

  return (
    <DialogSelect
      title="Office & Rendered Images"
      placeholder="Filter slides, sheets, pages, or rendered images"
      options={options()}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1} paddingBottom={1}>
          <text fg={theme.text.muted}>No rendered Office pages or images in this session</text>
        </box>
      }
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

  const { state, reload } = useDshSnapshot(props.customFetch, props.initialState)

  onMount(() => {
    const unsubLocal = subscribeDshStateRefresh(() => {
      void reload()
    })
    const unsubConnected = props.context?.data.on('server.connected', () => {
      void reload()
    })
    onCleanup(() => {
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
        label: `Goal: ${snap.goal.objective}`,
        statusText: `${snap.goal.status}${rounds}`,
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
        statusText: hasWarn ? 'Overlap' : task.ready ? 'Ready' : task.status,
        tone: hasWarn ? 'warning' : task.status === 'in_progress' || task.ready ? 'success' : 'muted',
        onOpen: () => showDialog(() => <DshTeamDialog customFetch={props.customFetch} />),
      })
    }

    for (const sched of snap.schedules.filter((s) => s.enabled)) {
      rows.push({
        key: `sched:${sched.id}`,
        label: `${sched.schedule} ${sched.prompt}`,
        statusText: sched.lastFiredStatus ?? 'Active',
        tone: sched.lastFiredStatus === 'error' || sched.lastFiredStatus === 'failed' ? 'error' : 'success',
        onOpen: () => showDialog(() => <DshScheduleDialog customFetch={props.customFetch} />),
      })
    }

    for (const sub of snap.subagents.filter((s) => s.status === 'running' || s.status === 'failed')) {
      rows.push({
        key: `sub:${sub.id}`,
        label: sub.role ? `${sub.name} (${sub.role})` : sub.name,
        statusText: sub.status === 'running' ? 'Running' : 'Error',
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
            <b>DSH</b>
            <Show when={!isOpen()}>
              <span style={{ fg: theme().text.muted }}> ({entries().length} active)</span>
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

function DshPluginCommands(props: { context: Plugin.Context }) {
  props.context.keymap.layer(() => ({
    mode: 'global',
    commands: [
      {
        id: 'dsh.permission',
        title: 'Permission mode',
        description: 'Switch DeepSeek Harness tool & shell approval policy',
        group: 'DeepSeek Harness',
        slash: { name: 'permission', aliases: ['权限'] },
        palette: true,
        run() {
          props.context.ui.dialog.show(() => <DshPermissionDialog />)
        },
      },
      {
        id: 'dsh.preset',
        title: 'Agent presets',
        description: 'Select an agent preset before Turn 1',
        group: 'DeepSeek Harness',
        slash: { name: 'preset', aliases: ['presets'] },
        palette: true,
        run() {
          props.context.ui.dialog.show(() => <DshPresetDialog />)
        },
      },
      {
        id: 'dsh.team',
        title: 'Multi-agent team board',
        description: 'Inspect shared team tasks, owners, and write-scope overlap warnings',
        group: 'DeepSeek Harness',
        slash: { name: 'team' },
        palette: true,
        run() {
          props.context.ui.dialog.show(() => <DshTeamDialog />)
        },
      },
      {
        id: 'dsh.schedule',
        title: 'Schedules & timers',
        description: 'Create, toggle, or delete recurring cron and delay schedules',
        group: 'DeepSeek Harness',
        slash: { name: 'schedule', aliases: ['schedules'] },
        palette: true,
        run() {
          props.context.ui.dialog.show(() => <DshScheduleDialog />)
        },
      },
      {
        id: 'dsh.market',
        title: 'Plugin market',
        description: 'Search and install DeepSeek Harness plugins and configure market indexes',
        group: 'DeepSeek Harness',
        slash: { name: 'market' },
        palette: true,
        run() {
          props.context.ui.dialog.show(() => <DshMarketDialog />)
        },
      },
      {
        id: 'dsh.import',
        title: 'Import DeepSeek chat archive',
        description: 'Import a DeepSeek chat export .zip archive',
        group: 'DeepSeek Harness',
        slash: { name: 'import' },
        palette: true,
        run(input) {
          const initialPath = typeof input === 'string' && input.trim() ? input.trim() : undefined
          props.context.ui.dialog.show(() => <DshImportDialog initialPath={initialPath} />)
        },
      },
      {
        id: 'dsh.feedback',
        title: 'Rate latest response',
        description: 'Submit helpful/unhelpful feedback and an optional note on the latest reply',
        group: 'DeepSeek Harness',
        slash: { name: 'rate', aliases: ['feedback', '反馈'] },
        palette: true,
        run() {
          props.context.ui.dialog.show(() => <DshFeedbackDialog />)
        },
      },
      {
        id: 'dsh.images',
        title: 'Office & rendered images',
        description: 'Preview rendered Office slides, sheets, PDF pages, and session media',
        group: 'DeepSeek Harness',
        slash: { name: 'images' },
        palette: true,
        run() {
          props.context.ui.dialog.show(() => <DshImagesDialog />)
        },
      },
      {
        id: 'dsh.account',
        title: 'DeepSeek account & API keys',
        description: 'Connect DeepSeek Account OAuth or manage provider API keys',
        group: 'DeepSeek Harness',
        slash: { name: 'account', aliases: ['apikey'] },
        palette: true,
        run() {
          props.context.keymap.dispatch('provider.connect')
        },
      },
    ],
  }))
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
