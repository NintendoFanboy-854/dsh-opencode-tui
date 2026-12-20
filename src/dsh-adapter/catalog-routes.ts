/**
 * OpenCode v2 catalog, workspace, VCS, filesystem, config, model/provider, agent, command,
 * skill, reference, and plugin routes (`src/dsh-adapter/catalog-routes.ts`).
 */
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { safeCtxGet } from '../bridge/adaptive-schema.ts'
import {
  buildMergedCommands,
  discoverAgentPresets,
  orderModelProviders,
} from '../bridge/fleet-bridge.ts'
import type {
  ModelOptionItem,
  PluginBundleRow,
  SkillCatalogRow,
  WorkspaceChangedFileRow,
  WorkspaceFileDiffView,
} from '../types.ts'
import { inferMimeFromPath } from './media-store.ts'
import {
  empty204,
  jsonResponse,
  type DshAdapterSharedContext,
  type DshLocationEnvelope,
  type RouteHandler,
} from './shared-types.ts'

const BOOT_EPOCH_MS = Date.now()

const PACKAGE_RUNTIME_VERSION: string = (() => {
  for (const relPath of ['../package.json', '../../package.json']) {
    try {
      const raw = readFileSync(new URL(relPath, import.meta.url), 'utf8')
      const parsed = JSON.parse(raw) as { name?: unknown; version?: unknown }
      if (
        parsed.name === '@local/dsh-opencode-tui' &&
        typeof parsed.version === 'string' &&
        parsed.version.trim().length > 0
      ) {
        return parsed.version.trim()
      }
    } catch {
      // Try next candidate path across bundled dist/index.js and source tree.
    }
  }
  return '0.9.3'
})()

const DEFAULT_AGENT_PERMISSIONS = [
  { action: '*', resource: '*', effect: 'allow' as const },
  { action: 'read', resource: '*.env', effect: 'ask' as const },
  { action: 'read', resource: '*.env.*', effect: 'ask' as const },
  { action: 'read', resource: '*.env.example', effect: 'allow' as const },
]

const PLAN_READONLY_PERMISSIONS = [
  { action: '*', resource: '*', effect: 'deny' as const },
  { action: 'read', resource: '*', effect: 'allow' as const },
  { action: 'read', resource: '*.env', effect: 'ask' as const },
  { action: 'read', resource: '*.env.*', effect: 'ask' as const },
  { action: 'read', resource: '*.env.example', effect: 'allow' as const },
  { action: 'glob', resource: '*', effect: 'allow' as const },
  { action: 'grep', resource: '*', effect: 'allow' as const },
  { action: 'list', resource: '*', effect: 'allow' as const },
  { action: 'webfetch', resource: '*', effect: 'allow' as const },
  { action: 'websearch', resource: '*', effect: 'allow' as const },
  { action: 'edit', resource: '*', effect: 'deny' as const },
  { action: 'write', resource: '*', effect: 'deny' as const },
  { action: 'patch', resource: '*', effect: 'deny' as const },
  { action: 'shell', resource: '*', effect: 'ask' as const },
]

const IGNORED_FS_WALK_DIRS = new Set([
  '.git',
  'node_modules',
  '.pnpm-store',
  '.turbo',
  '.next',
  '.cache',
])

const HEAVY_HOME_DOT_DIRS = new Set([
  '.local',
  '.cargo',
  '.conda',
  '.rustup',
  '.npm',
  '.venv',
  '.docker',
  '.vscode-server',
  '.Trash',
  '.mozilla',
  '.thunderbird',
])

/**
 * Minimal set of frontend-registered local UI dialog/keymap commands and synonymous built-in
 * aliases so newly mounted DeepSeek Harness plugin commands automatically appear in `/command`
 * with zero duplicates (`duplicate_commands_count == 0`).
 */
const LOCAL_UI_DIALOG_AND_SYNONYMS: ReadonlySet<string> = new Set([
  'account', 'connect', 'login', 'logout', 'auth', 'apikey', '账号', '密钥',
  'model', 'models', '模型',
  'effort', 'variants', 'variant', 'thinking', 'reasoning', '推理', '思考',
  'theme', 'themes', '主题',
  'sessions', 'session', '会话',
  'help', 'keybinds', 'shortcuts', '帮助',
  'clear', 'new', '清屏', '新建',
  'exit', 'quit', 'q', '退出',
  'settings', 'config', 'dsh-settings', '设置',
  'plugin-update', '插件更新',
  'upstream-sync', '上游同步',
  'plugins', 'market', '市场',
  'permission', '权限',
  'preset', 'presets', '预设',
  'team', '团队',
  'schedule', 'schedules', '定时',
  'import', '导入',
  'rate', 'feedback', '反馈',
  'images', 'media', 'gallery', '图片',
  'balance', '余额',
  'files', '文件',
  'deepseek', '官方工具', 'ocr', '文字识别', 'tts', '语音合成', 'asr', '语音识别', 'fim', '代码补全',
  'search', '搜索', 'fetch', '抓取',
])

const PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  'deepseek-account': 'DeepSeek 官方账号',
  'deepseek-official': 'DeepSeek 官方 API',
  deepseek: 'DeepSeek',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  google: 'Google Gemini',
  openrouter: 'OpenRouter',
}

interface GitInfoSnapshot {
  readonly isGit: boolean
  readonly gitDir?: string
  readonly currentBranch?: string
  readonly defaultBranch?: string
  readonly branches: readonly string[]
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const raw = await request.text()
    if (!raw.trim()) return {}
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function resolveSafeTmpDir(cwd: string): string {
  const envTmp = process.env.TMPDIR || process.env.TMP || process.env.TEMP
  if (envTmp && envTmp.trim().length > 0) {
    return path.resolve(envTmp.trim())
  }
  return path.resolve(cwd, '.dsh-tmp')
}

const GIT_SNAPSHOT_TTL_MS = 2_500
const gitSnapshotCache = new Map<string, { expiresAt: number; value: GitInfoSnapshot }>()

async function resolveGitSnapshot(directory: string): Promise<GitInfoSnapshot> {
  const cacheKey = path.resolve(directory)
  const now = Date.now()
  const cached = gitSnapshotCache.get(cacheKey)
  if (cached !== undefined && now < cached.expiresAt) {
    return cached.value
  }
  const computed = await computeGitSnapshotUncached(cacheKey)
  gitSnapshotCache.set(cacheKey, { expiresAt: Date.now() + GIT_SNAPSHOT_TTL_MS, value: computed })
  return computed
}

async function computeGitSnapshotUncached(directory: string): Promise<GitInfoSnapshot> {
  let cursor = path.resolve(directory)
  let gitPath: string | undefined
  for (let depth = 0; depth < 8; depth++) {
    const candidate = path.join(cursor, '.git')
    if (existsSync(candidate)) {
      gitPath = candidate
      break
    }
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }

  if (!gitPath) {
    return { isGit: false, branches: [] }
  }

  let actualGitDir = gitPath
  try {
    const st = await stat(gitPath)
    if (st.isFile()) {
      const content = await readFile(gitPath, 'utf8')
      const match = /^gitdir:\s*(.+)$/mu.exec(content.trim())
      if (match?.[1]) {
        actualGitDir = path.resolve(path.dirname(gitPath), match[1].trim())
      }
    }
  } catch {
    // Keep gitPath fallback
  }

  let currentBranch: string | undefined
  try {
    const headRaw = (await readFile(path.join(actualGitDir, 'HEAD'), 'utf8')).trim()
    const refMatch = /^ref:\s*refs\/heads\/(.+)$/u.exec(headRaw)
    if (refMatch?.[1]) {
      currentBranch = refMatch[1].trim()
    } else if (headRaw.length >= 7) {
      currentBranch = `HEAD (${headRaw.slice(0, 8)})`
    }
  } catch {
    // Detached or unreadable HEAD
  }

  const branchSet = new Set<string>()
  if (currentBranch && !currentBranch.startsWith('HEAD (')) {
    branchSet.add(currentBranch)
  }

  let commonGitDir = actualGitDir
  try {
    const commondirRaw = (await readFile(path.join(actualGitDir, 'commondir'), 'utf8')).trim()
    if (commondirRaw) {
      commonGitDir = path.resolve(actualGitDir, commondirRaw)
    }
  } catch {
    // Standard non-worktree git dir
  }

  try {
    const headsDir = path.join(commonGitDir, 'refs', 'heads')
    const entries = await readdir(headsDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isFile()) branchSet.add(entry.name)
    }
  } catch {
    // Packed-refs or empty repo
  }

  let defaultBranch: string | undefined
  try {
    const originHead = (await readFile(path.join(commonGitDir, 'refs', 'remotes', 'origin', 'HEAD'), 'utf8')).trim()
    const m = /^ref:\s*refs\/remotes\/origin\/(.+)$/u.exec(originHead)
    if (m?.[1]) defaultBranch = m[1].trim()
  } catch {
    if (branchSet.has('main')) defaultBranch = 'main'
    else if (branchSet.has('master')) defaultBranch = 'master'
    else defaultBranch = currentBranch
  }

  return {
    isGit: true,
    gitDir: actualGitDir,
    currentBranch,
    defaultBranch,
    branches: [...branchSet].sort((a, b) => a.localeCompare(b)),
  }
}

function inferChangeStatus(row: WorkspaceChangedFileRow): 'added' | 'deleted' | 'modified' {
  if (row.added > 0 && row.deleted === 0) return 'added'
  if (row.deleted > 0 && row.added === 0) return 'deleted'
  return 'modified'
}

export function formatWorkspaceFileDiffPatch(
  row: WorkspaceChangedFileRow,
  diffView: WorkspaceFileDiffView | null | undefined,
): string {
  const fileLabel = (row.display || row.path).replace(/^\/+/u, '')
  if (!diffView) {
    return `--- a/${fileLabel}\n+++ b/${fileLabel}\n`
  }
  if (diffView.kind === 'binary') {
    return `--- a/${fileLabel}\n+++ b/${fileLabel}\nBinary files a/${fileLabel} and b/${fileLabel} differ\n`
  }
  if (diffView.kind === 'oversized') {
    return `--- a/${fileLabel}\n+++ b/${fileLabel}\n@@ -1,0 +1,0 @@\n (diff omitted: oversized file)\n`
  }
  const fromHeader = diffView.before ? `a/${fileLabel}` : '/dev/null'
  const toHeader = diffView.after ? `b/${fileLabel}` : '/dev/null'
  const hunkBlocks = diffView.hunks.map((hunk) => {
    const header = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`
    return [header, ...hunk.lines].join('\n')
  })
  return [`--- ${fromHeader}`, `+++ ${toHeader}`, ...hunkBlocks].join('\n') + '\n'
}

function isWithinRealRoot(realTarget: string, realRoot: string): boolean {
  return realTarget === realRoot || realTarget.startsWith(`${realRoot}${path.sep}`)
}

function resolveInsideWorkspace(baseDir: string, requestedRelOrAbs: string): string | null {
  const root = path.resolve(baseDir)
  const cleaned = requestedRelOrAbs.trim()
  const candidate = cleaned.length === 0 || cleaned === '.'
    ? root
    : (path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(root, cleaned))
  if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) {
    return null
  }

  // When `root` exists on disk, verify via `realpathSync` that neither `candidate` nor its
  // nearest existing ancestor escapes `realpathSync(root)` through a workspace symlink.
  let realRoot: string
  try {
    if (!existsSync(root)) {
      return candidate
    }
    realRoot = realpathSync(root)
  } catch {
    return candidate
  }

  let probe = candidate
  let probeStat: ReturnType<typeof lstatSync> | undefined
  while (true) {
    try {
      probeStat = lstatSync(probe)
      break
    } catch {
      if (probe === root) break
      const parent = path.dirname(probe)
      if (parent === probe) break
      probe = parent
    }
  }

  if (!probeStat) {
    return candidate
  }

  try {
    const realProbe = realpathSync(probe)
    return isWithinRealRoot(realProbe, realRoot) ? candidate : null
  } catch {
    if (probeStat.isSymbolicLink()) {
      try {
        const rawLink = readlinkSync(probe)
        const realParent = realpathSync(path.dirname(probe))
        const resolvedBrokenTarget = path.isAbsolute(rawLink)
          ? path.resolve(rawLink)
          : path.resolve(realParent, rawLink)
        return isWithinRealRoot(resolvedBrokenTarget, realRoot) ? candidate : null
      } catch {
        return null
      }
    }
    return null
  }
}

function toRelativeWorkspacePath(baseDir: string, absTarget: string): string {
  const rel = path.relative(path.resolve(baseDir), absTarget).split(path.sep).join('/')
  return rel.length === 0 ? '.' : rel
}

async function walkWorkspaceEntries(
  baseDir: string,
  query: string,
  typeFilter: 'file' | 'directory' | undefined,
  limit: number,
): Promise<Array<{ readonly path: string; readonly type: 'file' | 'directory' }>> {
  const root = path.resolve(baseDir)
  const lowerQuery = query.trim().toLowerCase()
  const skipHeavyHomeDotDirs = !lowerQuery.startsWith('.')
  const results: Array<{ readonly path: string; readonly type: 'file' | 'directory'; readonly score: number }> = []
  const queue: Array<{ readonly dir: string; readonly depth: number }> = [{ dir: root, depth: 0 }]
  let visited = 0
  const maxVisited = 2_500

  while (queue.length > 0 && visited < maxVisited) {
    const current = queue.shift()!
    let dirents
    try {
      dirents = await readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of dirents) {
      if (
        dirent.name === '.git'
        || (dirent.isDirectory() && IGNORED_FS_WALK_DIRS.has(dirent.name))
        || (skipHeavyHomeDotDirs && HEAVY_HOME_DOT_DIRS.has(dirent.name))
      ) {
        continue
      }
      visited++
      if (visited > maxVisited) break
      const absChild = path.join(current.dir, dirent.name)
      const relPath = toRelativeWorkspacePath(root, absChild)
      const entryType: 'file' | 'directory' = dirent.isDirectory() ? 'directory' : 'file'

      if (dirent.isDirectory() && current.depth < 6) {
        queue.push({ dir: absChild, depth: current.depth + 1 })
      }

      if (typeFilter && entryType !== typeFilter) continue

      if (lowerQuery.length === 0) {
        results.push({ path: relPath, type: entryType, score: 100 - current.depth })
        continue
      }

      const lowerRel = relPath.toLowerCase()
      const lowerBase = dirent.name.toLowerCase()
      let score = -1
      if (lowerBase === lowerQuery) score = 1000
      else if (lowerBase.startsWith(lowerQuery)) score = 800 - lowerBase.length
      else if (lowerBase.includes(lowerQuery)) score = 600 - lowerBase.length
      else if (lowerRel.includes(lowerQuery)) score = 400 - lowerRel.length
      else {
        // Subsequence match for compact fuzzy file lookup
        let qi = 0
        for (let i = 0; i < lowerRel.length && qi < lowerQuery.length; i++) {
          if (lowerRel[i] === lowerQuery[qi]) qi++
        }
        if (qi === lowerQuery.length) {
          score = 150 - lowerRel.length
        }
      }

      if (score >= 0) {
        results.push({ path: relPath, type: entryType, score })
      }
    }
  }

  results.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.path.localeCompare(b.path)))
  return results.slice(0, limit).map(({ path: p, type }) => ({ path: p, type }))
}

function buildModelCatalog(shared: DshAdapterSharedContext): {
  readonly models: Array<Record<string, unknown>>
  readonly providers: Array<Record<string, unknown>>
} {
  const state = shared.bridge.state
  const llmSvc = safeCtxGet<{
    resolveModel?: (provider: string, model: string) => Record<string, unknown> | undefined
  }>(shared.ctx, 'llm')
  const toolsSvc = safeCtxGet<{
    list?: () => unknown[]
    definitions?: () => unknown[]
  }>(shared.ctx, 'tools')
  const hasToolsMounted = Boolean(
    toolsSvc
    && (
      (typeof toolsSvc.list === 'function' && (() => { try { return (toolsSvc.list!() ?? []).length > 0 } catch { return true } })())
      || (typeof toolsSvc.definitions === 'function' && (() => { try { return (toolsSvc.definitions!() ?? []).length > 0 } catch { return true } })())
      || (typeof toolsSvc.list !== 'function' && typeof toolsSvc.definitions !== 'function')
    ),
  )
  const resolveHostModelInfo = (providerID: string, modelID: string): Record<string, unknown> | undefined => {
    if (!llmSvc || typeof llmSvc.resolveModel !== 'function') return undefined
    try {
      const info = llmSvc.resolveModel(providerID, modelID)
      return info && typeof info === 'object' ? info : undefined
    } catch {
      return undefined
    }
  }

  const rawModels: ModelOptionItem[] = [...state.availableModels]

  const providerMap = new Map<string, { id: string; name: string; routable: boolean }>()
  const seenModelKeys = new Set<string>()
  const models: Array<Record<string, unknown>> = []

  for (const item of rawModels) {
    const providerID = (item.providerId || item.provider || '').trim()
    const modelID = (item.modelId || item.model || '').trim()
    if (!providerID || !modelID) continue
    const dedupKey = `${providerID}/${modelID}`
    if (seenModelKeys.has(dedupKey)) continue
    seenModelKeys.add(dedupKey)

    const resolved = resolveHostModelInfo(providerID, modelID)
    const providerLabel = item.providerLabel
      || (typeof resolved?.providerLabel === 'string' ? resolved.providerLabel : '')
      || PROVIDER_DISPLAY_NAMES[providerID]
      || providerID
    const existingProvider = providerMap.get(providerID)
    providerMap.set(providerID, {
      id: providerID,
      name: providerLabel,
      routable: Boolean(existingProvider?.routable || item.routable !== false),
    })

    const resolvedReasoning = resolved && typeof resolved.reasoning === 'object' && resolved.reasoning !== null
      ? (resolved.reasoning as { efforts?: unknown; defaultEffort?: unknown })
      : undefined
    const resolvedEfforts = Array.isArray(resolvedReasoning?.efforts)
      ? resolvedReasoning.efforts.filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
      : []
    const itemEfforts = [
      ...(item.reasoningEfforts ?? item.effortLevels ?? item.variants ?? []),
    ].filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
    const uniqueEfforts = [...new Set(resolvedEfforts.length > 0 ? resolvedEfforts : itemEfforts)]
    const defaultVariant = typeof resolvedReasoning?.defaultEffort === 'string' && resolvedReasoning.defaultEffort.trim().length > 0
      ? resolvedReasoning.defaultEffort.trim()
      : item.defaultEffort

    const resolvedCtx = resolved && typeof resolved.context === 'object' && resolved.context !== null
      ? (resolved.context as { contextWindow?: unknown })
      : undefined
    const resolvedContextWindow = typeof resolvedCtx?.contextWindow === 'number' && resolvedCtx.contextWindow > 0
      ? Math.trunc(resolvedCtx.contextWindow)
      : (typeof resolved?.contextWindow === 'number' && resolved.contextWindow > 0 ? Math.trunc(resolved.contextWindow) : undefined)
    const contextLimit = resolvedContextWindow
      ?? (typeof item.contextWindow === 'number' && item.contextWindow > 0 ? Math.trunc(item.contextWindow) : undefined)
      ?? state.contextMeter?.contextWindow

    const resolvedOutputLimit = typeof resolved?.defaultMaxTokens === 'number' && resolved.defaultMaxTokens > 0
      ? Math.trunc(resolved.defaultMaxTokens)
      : (typeof resolved?.maxOutputTokens === 'number' && resolved.maxOutputTokens > 0 ? Math.trunc(resolved.maxOutputTokens) : undefined)

    const resolvedInputModalities = Array.isArray(resolved?.inputModalities)
      ? resolved.inputModalities.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      : []
    const inputModalities = resolvedInputModalities.length > 0
      ? resolvedInputModalities
      : (item.supportsVision ? ['text', 'image'] : ['text'])
    const resolvedOutputModalities = Array.isArray(resolved?.outputModalities)
      ? resolved.outputModalities.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      : ['text']
    const resolvedCaps = resolved && typeof resolved.capabilities === 'object' && resolved.capabilities !== null
      ? (resolved.capabilities as { toolcall?: unknown; tools?: unknown })
      : undefined
    const supportsTools = typeof resolvedCaps?.toolcall === 'boolean'
      ? resolvedCaps.toolcall
      : (typeof resolvedCaps?.tools === 'boolean' ? resolvedCaps.tools : (toolsSvc ? hasToolsMounted : true))

    models.push({
      id: modelID,
      modelID,
      providerID,
      name: item.displayName || item.label || modelID,
      type: 'chat',
      capabilities: {
        tools: supportsTools,
        toolcall: supportsTools,
        input: inputModalities,
        output: resolvedOutputModalities,
      },
      variants: uniqueEfforts.map(id => ({ id })),
      ...(defaultVariant ? { defaultVariant } : {}),
      time: { released: 0 },
      cost: [],
      status: 'active',
      enabled: item.routable !== false,
      limit: {
        context: contextLimit ?? 0,
        output: resolvedOutputLimit ?? 0,
      },
    })
  }

  // Ensure active bridge model is present in catalog only when a real provider & model are configured
  if (state.provider && state.model) {
    const activeKey = `${state.provider}/${state.model}`
    if (!seenModelKeys.has(activeKey)) {
      seenModelKeys.add(activeKey)
      const resolved = resolveHostModelInfo(state.provider, state.model)
      if (!providerMap.has(state.provider)) {
        providerMap.set(state.provider, {
          id: state.provider,
          name: PROVIDER_DISPLAY_NAMES[state.provider] ?? state.provider,
          routable: true,
        })
      }
      const resolvedReasoning = resolved && typeof resolved.reasoning === 'object' && resolved.reasoning !== null
        ? (resolved.reasoning as { efforts?: unknown; defaultEffort?: unknown })
        : undefined
      const activeEfforts = Array.isArray(resolvedReasoning?.efforts)
        ? resolvedReasoning.efforts.filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
        : (state.supportedEfforts ?? [])
      const resolvedCtx = resolved && typeof resolved.context === 'object' && resolved.context !== null
        ? (resolved.context as { contextWindow?: unknown })
        : undefined
      const resolvedContextWindow = typeof resolvedCtx?.contextWindow === 'number' && resolvedCtx.contextWindow > 0
        ? Math.trunc(resolvedCtx.contextWindow)
        : state.contextMeter?.contextWindow
      const resolvedOutputLimit = typeof resolved?.defaultMaxTokens === 'number' && resolved.defaultMaxTokens > 0
        ? Math.trunc(resolved.defaultMaxTokens)
        : (typeof resolved?.maxOutputTokens === 'number' && resolved.maxOutputTokens > 0 ? Math.trunc(resolved.maxOutputTokens) : undefined)
      const resolvedInputModalities = Array.isArray(resolved?.inputModalities)
        ? resolved.inputModalities.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        : ['text']
      const resolvedOutputModalities = Array.isArray(resolved?.outputModalities)
        ? resolved.outputModalities.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        : ['text']
      const supportsTools = toolsSvc ? hasToolsMounted : true
      models.unshift({
        id: state.model,
        modelID: state.model,
        providerID: state.provider,
        name: state.model,
        type: 'chat',
        capabilities: {
          tools: supportsTools,
          toolcall: supportsTools,
          input: resolvedInputModalities.length > 0 ? resolvedInputModalities : ['text'],
          output: resolvedOutputModalities.length > 0 ? resolvedOutputModalities : ['text'],
        },
        variants: activeEfforts.map(id => ({ id })),
        ...(typeof resolvedReasoning?.defaultEffort === 'string' && resolvedReasoning.defaultEffort.trim().length > 0
          ? { defaultVariant: resolvedReasoning.defaultEffort.trim() }
          : {}),
        time: { released: 0 },
        cost: [],
        status: 'active',
        enabled: true,
        limit: {
          context: resolvedContextWindow ?? 0,
          output: resolvedOutputLimit ?? 0,
        },
      })
    }
  }

  const orderedProviders = orderModelProviders([...providerMap.values()]).map(p => ({
    id: p.id,
    integrationID: p.id,
    name: p.name,
    activation: 'enabled' as const,
    package: '@deepseek-ai/dsh',
  }))

  return { models, providers: orderedProviders }
}

async function buildAgentCatalog(shared: DshAdapterSharedContext): Promise<Array<Record<string, unknown>>> {
  const state = shared.bridge.state
  const activeModelRef = state.provider && state.model
    ? {
      providerID: state.provider,
      id: state.model,
      ...(state.reasoningEffort ? { variant: state.reasoningEffort } : {}),
    }
    : undefined

  const agents: Array<Record<string, unknown>> = [
    {
      id: 'build',
      name: 'build',
      ...(activeModelRef ? { model: activeModelRef } : {}),
      request: { settings: {}, headers: {}, body: {} },
      description: '读写模式 (workspace-write)',
      mode: 'primary',
      native: true,
      hidden: false,
      color: '#5b9bd5',
      permissions: DEFAULT_AGENT_PERMISSIONS,
    },
    {
      id: 'plan',
      name: 'plan',
      ...(activeModelRef ? { model: activeModelRef } : {}),
      request: { settings: {}, headers: {}, body: {} },
      description: '规划模式 (plan)',
      mode: 'primary',
      native: true,
      hidden: false,
      color: '#f5a742',
      permissions: PLAN_READONLY_PERMISSIONS,
    },
    {
      id: 'danger-full-access',
      name: 'danger-full-access',
      ...(activeModelRef ? { model: activeModelRef } : {}),
      request: { settings: {}, headers: {}, body: {} },
      description: '完全模式 (danger-full-access)',
      mode: 'primary',
      native: true,
      hidden: false,
      color: '#ef4444',
      permissions: DEFAULT_AGENT_PERMISSIONS,
    },
    {
      id: 'read-only',
      name: 'read-only',
      ...(activeModelRef ? { model: activeModelRef } : {}),
      request: { settings: {}, headers: {}, body: {} },
      description: '只读模式 (read-only)',
      mode: 'primary',
      native: true,
      hidden: false,
      color: '#38bdf8',
      permissions: PLAN_READONLY_PERMISSIONS,
    },
  ]

  const permPresetsSvc = safeCtxGet<{ catalog?: () => { presets?: ReadonlyArray<{ name?: string; id?: string }> } | ReadonlyArray<{ name?: string; id?: string }> }>(shared.ctx, 'permissionPresets')
  const permCatalogRaw = permPresetsSvc && typeof permPresetsSvc.catalog === 'function' ? permPresetsSvc.catalog() : undefined
  const permPresetEntries: ReadonlyArray<{ name?: string; id?: string }> = Array.isArray(permCatalogRaw)
    ? (permCatalogRaw as ReadonlyArray<{ name?: string; id?: string }>)
    : (permCatalogRaw && typeof permCatalogRaw === 'object' && 'presets' in permCatalogRaw && Array.isArray(permCatalogRaw.presets)
      ? permCatalogRaw.presets
      : [])
  const hasAutoPreset = permPresetEntries.some(
    (entry: { name?: string; id?: string }) => entry && typeof entry === 'object' && ((entry.name ?? entry.id) === 'auto'),
  )
  const seenIds = new Set<string>(['build', 'plan', 'danger-full-access', 'read-only'])
  if (hasAutoPreset) {
    seenIds.add('auto')
    agents.push({
      id: 'auto',
      name: 'auto',
      ...(activeModelRef ? { model: activeModelRef } : {}),
      request: { settings: {}, headers: {}, body: {} },
      description: '自动审查模式 (auto)',
      mode: 'primary',
      native: true,
      hidden: false,
      color: '#a855f7',
      permissions: DEFAULT_AGENT_PERMISSIONS,
    })
  }
  const discoveredPresets = await discoverAgentPresets(shared.ctx, undefined).catch(() => ({ activePreset: 'default', availablePresets: [] as readonly string[] }))
  const presetNames = [...new Set([...(state.availablePresets ?? []), ...discoveredPresets.availablePresets])]

  for (const presetName of presetNames) {
    if (typeof presetName !== 'string') continue
    const clean = presetName.trim()
    if (!clean || seenIds.has(clean)) continue
    seenIds.add(clean)
    const isReadOnlyPreset = clean === 'plan' || clean === 'plan-only' || clean.endsWith('-readonly')
    agents.push({
      id: clean,
      name: clean,
      ...(activeModelRef ? { model: activeModelRef } : {}),
      request: { settings: {}, headers: {}, body: {} },
      description: `DeepSeek 代理预设 (${clean})`,
      mode: 'all',
      hidden: false,
      permissions: isReadOnlyPreset ? PLAN_READONLY_PERMISSIONS : DEFAULT_AGENT_PERMISSIONS,
    })
  }

  // Dynamically discover subagent roles from host subagentCatalog / subagents service
  const subagentCatalogSvc = safeCtxGet<{
    list?: () => ReadonlyArray<Record<string, unknown> | string> | Promise<ReadonlyArray<Record<string, unknown> | string>>
  }>(shared.ctx, 'subagentCatalog') ?? safeCtxGet<{
    list?: () => ReadonlyArray<Record<string, unknown> | string> | Promise<ReadonlyArray<Record<string, unknown> | string>>
    catalog?: () => ReadonlyArray<Record<string, unknown> | string> | Promise<ReadonlyArray<Record<string, unknown> | string>>
  }>(shared.ctx, 'subagents')

  let discoveredSubagents: Array<{ id: string; description?: string; readOnly?: boolean }> = []
  if (subagentCatalogSvc) {
    const catalogFn = typeof subagentCatalogSvc.list === 'function'
      ? subagentCatalogSvc.list.bind(subagentCatalogSvc)
      : (typeof (subagentCatalogSvc as { catalog?: unknown }).catalog === 'function'
        ? ((subagentCatalogSvc as { catalog: () => unknown }).catalog.bind(subagentCatalogSvc))
        : undefined)
    if (catalogFn) {
      const rawList = await Promise.resolve(catalogFn()).catch(() => [])
      if (Array.isArray(rawList)) {
        for (const entry of rawList) {
          if (typeof entry === 'string' && entry.trim().length > 0) {
            discoveredSubagents.push({ id: entry.trim() })
          } else if (entry && typeof entry === 'object') {
            const rec = entry as Record<string, unknown>
            const id = typeof rec.id === 'string'
              ? rec.id.trim()
              : (typeof rec.name === 'string' ? rec.name.trim() : '')
            if (!id) continue
            discoveredSubagents.push({
              id,
              description: typeof rec.description === 'string' ? rec.description : undefined,
              readOnly: rec.readOnly === true || rec.mode === 'plan-only',
            })
          }
        }
      }
    }
  }

  // Minimal fallback only when compact mock environment lacks both agentPresets and subagentCatalog services
  const hasPresetsService = Boolean(safeCtxGet(shared.ctx, 'agentPresets'))
  const hasSubagentService = Boolean(subagentCatalogSvc)
  if (discoveredSubagents.length === 0 && !hasPresetsService && !hasSubagentService) {
    discoveredSubagents = [
      { id: 'general', description: '通用并行任务子代理 (@general)' },
      { id: 'explore', description: '代码库快速检索子代理 (@explore)', readOnly: true },
    ]
  }

  for (const sub of discoveredSubagents) {
    if (seenIds.has(sub.id)) continue
    seenIds.add(sub.id)
    agents.push({
      id: sub.id,
      name: sub.id,
      request: { settings: {}, headers: {}, body: {} },
      description: sub.description || `子代理角色 (@${sub.id})`,
      mode: 'subagent',
      hidden: false,
      permissions: sub.readOnly ? PLAN_READONLY_PERMISSIONS : DEFAULT_AGENT_PERMISSIONS,
    })
  }

  return agents
}

async function buildSkillCatalog(
  shared: DshAdapterSharedContext,
  baseDir: string,
): Promise<Array<Record<string, unknown>>> {
  const skillsByName = new Map<string, {
    readonly name: string
    readonly description: string
    readonly path: string
    readonly content: string
    readonly autoinvoke: boolean
  }>()

  const skillsSvc = safeCtxGet<{
    list?: (opts?: { cwd?: string }) => Promise<ReadonlyArray<Record<string, unknown>>>
    load?: (name: string, opts?: { cwd?: string }) => Promise<Record<string, unknown> | undefined>
  }>(shared.ctx, 'skills')

  if (skillsSvc && typeof skillsSvc.list === 'function') {
    const listed = await skillsSvc.list({ cwd: baseDir }).catch(() => [])
    for (const raw of listed) {
      const name = typeof raw.name === 'string' ? raw.name.trim() : ''
      if (!name) continue
      const description = typeof raw.description === 'string' ? raw.description : ''
      const rawPath = typeof raw.filePath === 'string'
        ? raw.filePath
        : (typeof raw.location === 'string'
          ? raw.location
          : (typeof raw.path === 'string' ? raw.path : ''))
      const resolvedPath = rawPath && path.isAbsolute(rawPath)
        ? rawPath
        : path.resolve(baseDir, rawPath || `.skills/${name}/SKILL.md`)
      let content = typeof raw.body === 'string'
        ? raw.body
        : (typeof raw.content === 'string' ? raw.content : '')
      if (!content && existsSync(resolvedPath)) {
        content = await readFile(resolvedPath, 'utf8').catch(() => '')
      }
      const invocation = typeof raw.invocation === 'object' && raw.invocation !== null
        ? (raw.invocation as { modelInvocable?: boolean })
        : undefined
      const autoinvoke = invocation?.modelInvocable !== undefined
        ? invocation.modelInvocable !== false
        : raw.modelInvocable !== false
      skillsByName.set(name, {
        name,
        description,
        path: resolvedPath,
        content,
        autoinvoke,
      })
    }
  }

  const fleetSkills: readonly SkillCatalogRow[] = shared.bridge.state.fleet?.skills ?? []
  for (const row of fleetSkills) {
    const name = row.name.trim()
    if (!name || skillsByName.has(name)) continue
    const rawLoc = row.location || row.source || ''
    const resolvedPath = rawLoc && path.isAbsolute(rawLoc)
      ? rawLoc
      : path.resolve(baseDir, rawLoc || `.skills/${name}/SKILL.md`)
    const content = existsSync(resolvedPath)
      ? await readFile(resolvedPath, 'utf8').catch(() => '')
      : ''
    skillsByName.set(name, {
      name,
      description: row.description || '',
      path: resolvedPath,
      content,
      autoinvoke: row.modelInvocable !== false,
    })
  }

  return [...skillsByName.values()].map(s => ({
    id: s.name,
    name: s.name,
    description: s.description,
    autoinvoke: s.autoinvoke,
    path: s.path,
    location: s.path,
    content: s.content,
  }))
}

async function buildCommandCatalog(
  shared: DshAdapterSharedContext,
  baseDir: string,
): Promise<Array<{ readonly name: string; readonly description?: string }>> {
  const state = shared.bridge.state
  const map = new Map<string, string | undefined>()
  const seenLower = new Set<string>()

  const addIfAllowed = (rawName: string, description?: string): void => {
    const cleanName = rawName.replace(/^\/+/u, '').trim()
    if (!cleanName) return
    const lower = cleanName.toLowerCase()
    if (LOCAL_UI_DIALOG_AND_SYNONYMS.has(cleanName) || LOCAL_UI_DIALOG_AND_SYNONYMS.has(lower)) {
      return
    }
    if (seenLower.has(lower)) return
    seenLower.add(lower)
    map.set(cleanName, description)
  }

  const agentsSvc = safeCtxGet<{ get?: (id: string) => unknown }>(shared.ctx, 'agents')
  let liveAgent: unknown
  try {
    liveAgent = agentsSvc?.get?.(state.sessionId)
  } catch {
    liveAgent = undefined
  }

  // 1. Merged commands helper (builtinCommandTokens + host commands + skills) when live agent exists
  const fleetSkills = state.fleet?.skills ?? []
  if (liveAgent !== undefined) {
    try {
      const merged = buildMergedCommands(
        shared.ctx,
        liveAgent as Parameters<typeof buildMergedCommands>[1],
        state.locale ?? 'zh-CN',
        fleetSkills,
      )
      for (const cmd of merged) {
        addIfAllowed(cmd.name, cmd.description)
      }
    } catch {
      // Fallback to direct skill & command enumeration below
    }
  }

  // 2. Live `ctx.commands` descriptors (dynamically expose any host plugin command not covered above)
  const commandsSvc = safeCtxGet<{
    list?: (agent?: unknown) => ReadonlyArray<Record<string, unknown>>
  }>(shared.ctx, 'commands')
  if (commandsSvc && typeof commandsSvc.list === 'function') {
    let hostCmds: ReadonlyArray<Record<string, unknown>> = []
    try {
      hostCmds = commandsSvc.list(liveAgent) ?? []
    } catch {
      try {
        hostCmds = commandsSvc.list(undefined) ?? []
      } catch {
        hostCmds = []
      }
    }
    for (const cmd of hostCmds) {
      const name = typeof cmd?.name === 'string' ? cmd.name.trim() : ''
      if (!name) continue
      const description = typeof cmd.description === 'string' ? cmd.description : undefined
      addIfAllowed(name, description)
    }
  }

  // 3. Discovered skills from `fleet.skills` and live `ctx.skills.list()`
  for (const skill of fleetSkills) {
    if (skill.userInvocable === false) continue
    addIfAllowed(skill.name, skill.description)
  }

  const skillsSvc = safeCtxGet<{
    list?: (opts?: { cwd?: string }) => Promise<ReadonlyArray<Record<string, unknown>>>
  }>(shared.ctx, 'skills')
  if (skillsSvc && typeof skillsSvc.list === 'function') {
    const listed = await skillsSvc.list({ cwd: baseDir }).catch(() => [])
    for (const raw of listed) {
      const name = typeof raw.name === 'string' ? raw.name.trim() : ''
      if (!name) continue
      const invocation = typeof raw.invocation === 'object' && raw.invocation !== null
        ? (raw.invocation as { userInvocable?: boolean })
        : undefined
      const userInvocable = invocation?.userInvocable !== undefined
        ? invocation.userInvocable !== false
        : raw.userInvocable !== false
      if (!userInvocable) continue
      const description = typeof raw.description === 'string' ? raw.description : undefined
      addIfAllowed(name, description)
    }
  }

  const isZhLocale = (state.locale ?? 'zh-CN').toLowerCase().startsWith('zh')
  if (isZhLocale) {
    for (const [name, desc] of map.entries()) {
      const lower = name.toLowerCase()
      if (lower === 'office' && (!desc || !/文档|生成/u.test(desc))) {
        map.set(name, '生成或编辑 Word、Excel、PPT 等办公文档')
      } else if (lower === 'goal' && (!desc || !/目标/u.test(desc))) {
        map.set(name, '管理与追踪当前会话目标')
      }
    }
  }

  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, description]) => ({
      name,
      ...(description ? { description } : {}),
    }))
}

function buildOpenCodeConfigDocument(shared: DshAdapterSharedContext): Record<string, unknown> {
  const state = shared.bridge.state
  const tuiCfg = shared.getConfig() as Record<string, unknown>
  const cfgExp = typeof tuiCfg.experimental === 'object' && tuiCfg.experimental !== null && !Array.isArray(tuiCfg.experimental)
    ? (tuiCfg.experimental as Record<string, unknown>)
    : {}
  const cfgSession = typeof tuiCfg.session === 'object' && tuiCfg.session !== null && !Array.isArray(tuiCfg.session)
    ? (tuiCfg.session as Record<string, unknown>)
    : {}
  const cfgPrompt = typeof tuiCfg.prompt === 'object' && tuiCfg.prompt !== null && !Array.isArray(tuiCfg.prompt)
    ? (tuiCfg.prompt as Record<string, unknown>)
    : {}
  const modelSelection = state.provider && state.model
    ? {
      providerID: state.provider,
      model: state.model,
      ...(state.reasoningEffort ? { variant: state.reasoningEffort } : {}),
    }
    : undefined

  return {
    shell: process.env.SHELL || '/bin/bash',
    locale: (typeof tuiCfg.locale === 'string' && tuiCfg.locale ? tuiCfg.locale : undefined) ?? state.locale ?? 'zh-CN',
    default_agent: state.collaborationMode === 'plan' ? 'plan' : 'build',
    ...(modelSelection ? { model: modelSelection } : {}),
    update: 'disable',
    share: 'disabled',
    snapshots: true,
    ...tuiCfg,
    experimental: {
      rich_media: true,
      ...cfgExp,
    },
    prompt: {
      image_preview: true,
      ...cfgPrompt,
    },
    session: {
      image_preview: true,
      ...cfgSession,
    },
  }
}

function mapPluginBundleToOpenCodePlugin(bundle: PluginBundleRow): Record<string, unknown> {
  return {
    id: bundle.name,
    source: bundle.official
      ? { type: 'builtin' as const }
      : {
        type: 'package' as const,
        target: bundle.name,
        ...(bundle.version ? { version: bundle.version } : {}),
      },
    features: { server: true, tui: false },
    state: bundle.error
      ? { status: 'failed' as const, error: bundle.error }
      : { status: 'active' as const },
  }
}

function resolveDshRuntimeVersion(shared: DshAdapterSharedContext): string {
  const rootPkg = safeCtxGet<{ version?: string }>(shared.ctx, 'runtimeInfo')
  if (typeof rootPkg?.version === 'string' && rootPkg.version.length > 0) {
    return rootPkg.version
  }
  return PACKAGE_RUNTIME_VERSION
}

export function createCatalogRoutes(shared: DshAdapterSharedContext): RouteHandler {
  const projectOverrides = new Map<string, Record<string, unknown>>()

  const publicLocOf = (loc: DshLocationEnvelope) => ({
    directory: loc.directory,
    ...(loc.workspaceID ? { workspaceID: loc.workspaceID } : {}),
  })

  return async (url: URL, request: Request): Promise<Response | undefined> => {
    const method = request.method.toUpperCase()
    const { pathname } = url
    const loc = shared.location()
    const publicLoc = publicLocOf(loc)
    const baseDir = loc.directory || shared.cwd

    // 1. Server, Location & Paths
    if (method === 'GET' && pathname === '/api/info') {
      return jsonResponse({
        version: resolveDshRuntimeVersion(shared),
        pid: process.pid,
        hostname: 'dsh.local',
        urls: [],
        paths: { tmp: resolveSafeTmpDir(baseDir) },
        capabilities: { persistentPty: Boolean(safeCtxGet(shared.ctx, 'terminal')) },
      })
    }

    if (method === 'GET' && pathname === '/api/location') {
      let rawRequested =
        url.searchParams.get('location[directory]')
        ?? url.searchParams.get('location.directory')
        ?? url.searchParams.get('directory')
      if (!rawRequested) {
        const rawLocParam = url.searchParams.get('location')
        if (rawLocParam && rawLocParam.trim().length > 0) {
          const trimmedLoc = rawLocParam.trim()
          if (trimmedLoc.startsWith('{')) {
            try {
              const parsed = JSON.parse(trimmedLoc) as { directory?: unknown }
              if (typeof parsed?.directory === 'string') {
                rawRequested = parsed.directory
              }
            } catch {
              rawRequested = trimmedLoc
            }
          } else {
            rawRequested = trimmedLoc
          }
        }
      }

      if (rawRequested && rawRequested.trim().length > 0) {
        const trimmedDir = rawRequested.trim()
        const homeDir = process.env.HOME || os.homedir() || baseDir
        const expanded = trimmedDir === '~'
          ? homeDir
          : (trimmedDir.startsWith('~/') || trimmedDir.startsWith('~\\')
            ? path.join(homeDir, trimmedDir.slice(2))
            : trimmedDir)
        const resolved = path.resolve(baseDir, expanded)
        if (
          trimmedDir === loc.directory
          || trimmedDir === baseDir
          || resolved === path.resolve(baseDir)
          || resolved === path.resolve(loc.directory)
        ) {
          return jsonResponse({
            directory: loc.directory,
            project: loc.project,
          })
        }
        let isValidDir = false
        try {
          isValidDir = existsSync(resolved) && statSync(resolved).isDirectory()
        } catch {
          isValidDir = false
        }
        if (!isValidDir) {
          const errMsg = `目标目录不存在或不是有效文件夹：${trimmedDir}`
          return jsonResponse(
            {
              _tag: 'LocationNotFoundError',
              location: { directory: trimmedDir },
              message: errMsg,
              error: {
                type: 'InvalidDirectory',
                message: errMsg,
              },
            },
            { status: 400 },
          )
        }
        const updatedLoc = shared.setDirectory
          ? await shared.setDirectory(resolved)
          : {
            directory: resolved,
            project: {
              ...loc.project,
              directory: resolved,
              canonical: resolved,
            },
          }
        return jsonResponse({
          directory: updatedLoc.directory,
          project: updatedLoc.project,
        })
      }
      return jsonResponse({
        directory: loc.directory,
        project: loc.project,
      })
    }

    if (method === 'POST' && pathname === '/api/location/reload') {
      await Promise.all([
        shared.bridge.refreshFleet?.().catch(() => undefined),
        shared.bridge.refreshAvailableModels?.().catch(() => undefined),
      ])
      return empty204()
    }

    if (method === 'GET' && (pathname === '/path' || pathname === '/api/path')) {
      return jsonResponse({
        home: process.env.HOME || baseDir,
        state: baseDir,
        config: baseDir,
        worktree: loc.project.directory,
        directory: loc.directory,
      })
    }

    // 2. Project, Worktree & VCS
    if (method === 'GET' && pathname === '/api/project') {
      const git = await resolveGitSnapshot(loc.project.directory)
      const override = projectOverrides.get(loc.project.id) ?? {}
      const now = Date.now()
      return jsonResponse([
        {
          id: loc.project.id,
          directory: loc.project.directory,
          canonical: loc.project.canonical,
          name: path.basename(loc.project.canonical) || 'workspace',
          ...(git.isGit ? { vcs: 'git' } : {}),
          worktrees: [loc.project.directory],
          sandboxes: [loc.project.directory],
          time: {
            created: BOOT_EPOCH_MS,
            updated: now,
            active: now,
          },
          ...override,
        },
      ])
    }

    const projectUpdateMatch = method === 'PATCH' ? /^\/api\/project\/([^/]+)$/u.exec(pathname) : null
    if (projectUpdateMatch) {
      const projectID = decodeURIComponent(projectUpdateMatch[1] ?? loc.project.id)
      const body = await readJsonBody(request)
      const git = await resolveGitSnapshot(loc.project.directory)
      const prev = projectOverrides.get(projectID) ?? {}
      const nextOverride: Record<string, unknown> = {
        ...prev,
        ...(typeof body.name === 'string' ? { name: body.name } : {}),
        ...(typeof body.canonical === 'string' ? { canonical: body.canonical } : {}),
        ...(body.icon !== undefined ? { icon: body.icon } : {}),
        ...(body.commands !== undefined ? { commands: body.commands } : {}),
      }
      projectOverrides.set(projectID, nextOverride)
      const now = Date.now()
      const updated = {
        id: projectID,
        directory: loc.project.directory,
        canonical: loc.project.canonical,
        name: path.basename(loc.project.canonical) || 'workspace',
        ...(git.isGit ? { vcs: 'git' } : {}),
        worktrees: [loc.project.directory],
        sandboxes: [loc.project.directory],
        time: { created: BOOT_EPOCH_MS, updated: now, active: now },
        ...nextOverride,
      }
      shared.sse.emit({ type: 'project.updated', location: loc, data: updated })
      return jsonResponse(updated)
    }

    if (pathname === '/api/worktree') {
      if (method === 'GET') {
        return jsonResponse([{ directory: loc.project.directory }])
      }
      if (method === 'POST') {
        const body = await readJsonBody(request)
        const dir = typeof body.directory === 'string' && body.directory.trim().length > 0
          ? path.resolve(body.directory.trim())
          : loc.project.directory
        return jsonResponse({ directory: dir })
      }
      if (method === 'DELETE') {
        return empty204()
      }
    }

    if (method === 'POST' && pathname === '/api/worktree/refresh') {
      return empty204()
    }

    if (method === 'POST' && pathname === '/api/vcs/init') {
      return empty204()
    }

    if (method === 'GET' && pathname === '/vcs') {
      const git = await resolveGitSnapshot(baseDir)
      return jsonResponse({ branch: git.currentBranch ?? '' })
    }

    if (method === 'GET' && pathname === '/api/vcs') {
      const git = await resolveGitSnapshot(baseDir)
      return jsonResponse({
        location: publicLoc,
        data: {
          ...(git.isGit ? { provider: 'git' } : {}),
          branch: {
            ...(git.currentBranch ? { current: git.currentBranch } : {}),
            ...(git.defaultBranch ? { default: git.defaultBranch } : {}),
          },
        },
      })
    }

    if (method === 'GET' && pathname === '/api/vcs/base') {
      const git = await resolveGitSnapshot(baseDir)
      const data = git.isGit && git.defaultBranch
        ? { name: git.defaultBranch, ref: git.defaultBranch, source: 'default' as const }
        : null
      return jsonResponse({ location: publicLoc, data })
    }

    if (method === 'GET' && pathname === '/api/vcs/branch') {
      const git = await resolveGitSnapshot(baseDir)
      const search = (url.searchParams.get('search') ?? '').trim().toLowerCase()
      const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') || 50) || 50))
      const filtered = search
        ? git.branches.filter(b => b.toLowerCase().includes(search))
        : git.branches
      return jsonResponse({
        location: publicLoc,
        data: filtered.slice(0, limit),
      })
    }

    if (method === 'GET' && (pathname === '/api/vcs/status' || pathname === '/api/file/status')) {
      const rows = shared.bridge.state.fleet?.workspaceChanges ?? []
      const statuses = rows.map(row => ({
        file: row.display || row.path,
        additions: Math.max(0, Math.trunc(row.added || 0)),
        deletions: Math.max(0, Math.trunc(row.deleted || 0)),
        status: inferChangeStatus(row),
      }))
      return jsonResponse({ location: publicLoc, data: statuses })
    }

    if (method === 'GET' && pathname === '/api/vcs/diff') {
      const rows = shared.bridge.state.fleet?.workspaceChanges ?? []
      const diffs = await Promise.all(
        rows.map(async (row) => {
          const diffView = await shared.bridge.loadWorkspaceFileDiff?.(row).catch(() => null)
          return {
            file: row.display || row.path,
            patch: formatWorkspaceFileDiffPatch(row, diffView),
            additions: Math.max(0, Math.trunc(row.added || 0)),
            deletions: Math.max(0, Math.trunc(row.deleted || 0)),
            status: inferChangeStatus(row),
          }
        }),
      )
      return jsonResponse({ location: publicLoc, data: diffs })
    }

    // 3. Experimental Flags, Migration, Capabilities, Console, Usage Limits & WebSearch
    if (method === 'GET' && pathname === '/api/experimental/migration/v1') {
      return jsonResponse({ status: 'completed' })
    }

    if (method === 'GET' && pathname === '/api/experimental/flag') {
      return jsonResponse({
        location: publicLoc,
        data: {
          'experimental.rich_media': true,
        },
      })
    }

    if (method === 'GET' && pathname === '/api/experimental/capabilities') {
      return jsonResponse({
        location: publicLoc,
        data: {
          persistentPty: Boolean(safeCtxGet(shared.ctx, 'terminal')),
          richMedia: true,
        },
      })
    }

    if (method === 'GET' && pathname === '/api/experimental/console') {
      return jsonResponse({
        location: publicLoc,
        data: { enabled: false },
      })
    }

    if (method === 'GET' && pathname === '/api/experimental/usage/limits') {
      return jsonResponse({
        location: publicLoc,
        data: null,
      })
    }

    if (method === 'GET' && pathname === '/api/websearch/provider') {
      return jsonResponse({
        location: publicLoc,
        data: [],
      })
    }

    // 4. Config
    if (method === 'GET' && pathname === '/api/config') {
      return jsonResponse([
        {
          type: 'document',
          info: buildOpenCodeConfigDocument(shared),
        },
      ])
    }

    if (method === 'GET' && pathname === '/config') {
      return jsonResponse(buildOpenCodeConfigDocument(shared))
    }

    if (method === 'GET' && pathname === '/api/config/shell') {
      const sh = process.env.SHELL || '/bin/bash'
      return jsonResponse([
        {
          path: sh,
          name: path.basename(sh) || 'bash',
          acceptable: true,
        },
      ])
    }

    if (method === 'PATCH' && pathname === '/api/experimental/config') {
      const body = await readJsonBody(request)
      await shared.updateConfig((draft) => {
        Object.assign(draft, body)
      }).catch(() => undefined)
      shared.sse.emit({ type: 'config.updated', location: loc, data: {} })
      return empty204()
    }

    if (method === 'PATCH' && (pathname === '/api/config' || pathname === '/config')) {
      const body = await readJsonBody(request)
      await shared.updateConfig((draft) => {
        Object.assign(draft, body)
      }).catch(() => undefined)
      shared.sse.emit({ type: 'config.updated', location: loc, data: {} })
      return jsonResponse(buildOpenCodeConfigDocument(shared))
    }

    // 5. Agents
    if (method === 'GET' && (pathname === '/api/dsh/permissions/catalog' || pathname === '/dsh/permissions/catalog')) {
      const permSvc = safeCtxGet<{
        catalog?: () => unknown
      }>(shared.ctx, 'permissionPresets')
      const rawCatalog = permSvc && typeof permSvc.catalog === 'function' ? permSvc.catalog() : undefined
      const presets = Array.isArray(rawCatalog)
        ? rawCatalog
        : (rawCatalog && typeof rawCatalog === 'object' && Array.isArray((rawCatalog as { presets?: unknown[] }).presets)
          ? (rawCatalog as { presets: unknown[] }).presets
          : [
              { name: 'workspace-write', description: '读写模式 (workspace-write)', color: '#5b9bd5' },
              { name: 'read-only', description: '只读模式 (read-only)', color: '#38bdf8' },
              { name: 'danger-full-access', description: '完全模式 (danger-full-access)', color: '#ef4444' },
            ])
      return jsonResponse({
        presets,
        planMode: shared.bridge.state.collaborationMode === 'plan',
        activePreset: shared.bridge.state.activePreset ?? 'workspace-write',
      })
    }

    if (method === 'GET' && (pathname === '/api/agent' || pathname === '/agent')) {
      const agents = await buildAgentCatalog(shared)
      if (pathname === '/agent') return jsonResponse(agents)
      return jsonResponse({ location: publicLoc, data: agents })
    }

    const agentGetMatch = method === 'GET' ? /^\/api\/agent\/([^/]+)$/u.exec(pathname) : null
    if (agentGetMatch) {
      const agentID = decodeURIComponent(agentGetMatch[1] ?? '')
      const agents = await buildAgentCatalog(shared)
      const hit = agents.find(a => a.id === agentID || a.name === agentID)
      if (!hit) {
        return jsonResponse(
          { error: { type: 'agent_not_found', message: `Agent not found: ${agentID}` } },
          { status: 404 },
        )
      }
      return jsonResponse({ location: publicLoc, data: hit })
    }

    // 6. Providers & Models
    if (
      method === 'GET'
      && (
        pathname === '/api/provider'
        || pathname === '/provider'
        || pathname === '/config/providers'
        || pathname.startsWith('/api/provider/')
        || pathname === '/api/model'
        || pathname === '/api/model/default'
      )
    ) {
      if (shared.bridge.state.availableModels.length === 0) {
        await shared.bridge.refreshAvailableModels().catch(() => [])
      }
      const { models, providers } = buildModelCatalog(shared)

      if (pathname === '/api/provider') {
        return jsonResponse({ location: publicLoc, data: providers })
      }
      if (pathname === '/provider' || pathname === '/config/providers') {
        return jsonResponse({
          all: providers,
          default: Object.fromEntries(
            providers.map((p) => {
              const firstModel = models.find(m => m.providerID === p.id)
              return [p.id, firstModel?.id ?? '']
            }),
          ),
          connected: providers.map(p => p.id),
        })
      }
      const providerGetMatch = /^\/api\/provider\/([^/]+)$/u.exec(pathname)
      if (providerGetMatch) {
        const providerID = decodeURIComponent(providerGetMatch[1] ?? '')
        const hit = providers.find(p => p.id === providerID)
        if (!hit) {
          return jsonResponse(
            { error: { type: 'provider_not_found', message: `Provider not found: ${providerID}` } },
            { status: 404 },
          )
        }
        return jsonResponse({ location: publicLoc, data: hit })
      }
      if (pathname === '/api/model/default') {
        const current = models.find(
          m => m.providerID === shared.bridge.state.provider && m.id === shared.bridge.state.model,
        ) ?? models[0] ?? null
        return jsonResponse({ location: publicLoc, data: current })
      }
      if (pathname === '/api/model') {
        return jsonResponse({ location: publicLoc, data: models })
      }
    }

    // 7. Commands & Skills
    if (method === 'GET' && (pathname === '/api/command' || pathname === '/command')) {
      const commands = await buildCommandCatalog(shared, baseDir)
      if (pathname === '/command') return jsonResponse(commands)
      return jsonResponse({ location: publicLoc, data: commands })
    }

    if (method === 'GET' && pathname === '/api/skill') {
      const skills = await buildSkillCatalog(shared, baseDir)
      return jsonResponse({ location: publicLoc, data: skills })
    }

    const skillFileMatch = method === 'GET'
      ? /^\/api\/experimental\/skill\/([^/]+)\/file\/(.+)$/u.exec(pathname)
      : null
    if (skillFileMatch) {
      const skillID = decodeURIComponent(skillFileMatch[1] ?? '')
      const relFile = skillFileMatch[2]
        .split('/')
        .map(seg => decodeURIComponent(seg))
        .join('/')
      const skills = await buildSkillCatalog(shared, baseDir)
      const skill = skills.find(s => s.id === skillID || s.name === skillID)
      if (!skill || typeof skill.path !== 'string') {
        return jsonResponse(
          { error: { type: 'skill_not_found', message: `Skill not found: ${skillID}` } },
          { status: 404 },
        )
      }
      const skillDir = path.dirname(skill.path)
      const resolved = resolveInsideWorkspace(skillDir, relFile)
      if (!resolved) {
        return jsonResponse(
          { error: { type: 'invalid_path', message: `Invalid skill file path: ${relFile}` } },
          { status: 400 },
        )
      }
      try {
        const buf = await readFile(resolved)
        return new Response(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), {
          status: 200,
          headers: { 'content-type': inferMimeFromPath(resolved, 'text/plain; charset=utf-8') },
        })
      } catch {
        return jsonResponse(
          { error: { type: 'file_not_found', message: `Skill file not found: ${relFile}` } },
          { status: 404 },
        )
      }
    }

    // 8. Filesystem (`fs/list`, `fs/find`, `fs/read/:path`, legacy `/api/file*`)
    if (method === 'GET' && (pathname === '/api/fs/list' || pathname === '/api/file')) {
      const rel = url.searchParams.get('path') ?? ''
      const resolvedDir = resolveInsideWorkspace(baseDir, rel)
      if (!resolvedDir) {
        return jsonResponse(
          { error: { type: 'invalid_path', message: `Path escapes workspace: ${rel}` } },
          { status: 400 },
        )
      }
      try {
        const dirents = await readdir(resolvedDir, { withFileTypes: true })
        const entries = dirents
          .filter(d => d.name !== '.git')
          .map(d => ({
            name: d.name,
            path: toRelativeWorkspacePath(baseDir, path.join(resolvedDir, d.name)),
            type: d.isDirectory() ? ('directory' as const) : ('file' as const),
          }))
          .sort((a, b) => (a.type !== b.type ? (a.type === 'directory' ? -1 : 1) : a.path.localeCompare(b.path)))
        if (pathname === '/api/file') return jsonResponse(entries)
        return jsonResponse({
          location: publicLoc,
          data: entries.map(({ path: p, type }) => ({ path: p, type })),
        })
      } catch {
        if (pathname === '/api/file') return jsonResponse([])
        return jsonResponse({ location: publicLoc, data: [] })
      }
    }

    if (method === 'GET' && pathname === '/api/fs/find') {
      const query = url.searchParams.get('query') ?? ''
      const rawType = url.searchParams.get('type')
      const typeFilter = rawType === 'file' || rawType === 'directory' ? rawType : undefined
      const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') || 50) || 50))

      const entryMap = new Map<string, { readonly path: string; readonly type: 'file' | 'directory' }>()
      const mentionToken = `@${query}`
      const bridgeMentions = await shared.bridge
        .queryFileMentions(mentionToken, mentionToken.length)
        .catch(() => [])

      for (const m of bridgeMentions) {
        const candidate = m.candidate as unknown as {
          readonly relativePath?: string
          readonly path?: string
          readonly kind?: string
          readonly isDirectory?: boolean
        }
        const rawPath = (candidate?.relativePath || candidate?.path || '').replace(/^@+/u, '').trim()
        if (!rawPath) continue
        const resolved = resolveInsideWorkspace(baseDir, rawPath)
        if (!resolved) continue
        const relPath = toRelativeWorkspacePath(baseDir, resolved)
        if (relPath === '.') continue
        const entryType: 'file' | 'directory' = candidate?.kind === 'directory' || candidate?.isDirectory || rawPath.endsWith('/')
          ? 'directory'
          : 'file'
        if (typeFilter && entryType !== typeFilter) continue
        entryMap.set(relPath, { path: relPath, type: entryType })
        if (entryMap.size >= limit) break
      }

      if (entryMap.size < limit) {
        const fsMatches = await walkWorkspaceEntries(baseDir, query, typeFilter, limit)
        for (const item of fsMatches) {
          if (!entryMap.has(item.path)) {
            entryMap.set(item.path, item)
          }
          if (entryMap.size >= limit) break
        }
      }

      return jsonResponse({
        location: publicLoc,
        data: [...entryMap.values()].slice(0, limit),
      })
    }

    if (method === 'GET' && pathname.startsWith('/api/fs/read/')) {
      const encodedRel = pathname.slice('/api/fs/read/'.length)
      const decodedPath = encodedRel
        .split('/')
        .map(seg => decodeURIComponent(seg))
        .join('/')
      const resolved = resolveInsideWorkspace(baseDir, decodedPath)
      if (!resolved) {
        return jsonResponse(
          { error: { type: 'invalid_path', message: `Path escapes workspace: ${decodedPath}` } },
          { status: 400 },
        )
      }
      try {
        const buf = await readFile(resolved)
        return new Response(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), {
          status: 200,
          headers: {
            'content-type': inferMimeFromPath(resolved, 'text/plain; charset=utf-8'),
            'content-length': String(buf.byteLength),
          },
        })
      } catch {
        return jsonResponse(
          { error: { type: 'file_not_found', message: `File not found: ${decodedPath}` } },
          { status: 404 },
        )
      }
    }

    if (method === 'GET' && pathname === '/api/file/content') {
      const rel = url.searchParams.get('path') ?? ''
      const resolved = resolveInsideWorkspace(baseDir, rel)
      if (!resolved) {
        return jsonResponse(
          { error: { type: 'invalid_path', message: `Path escapes workspace: ${rel}` } },
          { status: 400 },
        )
      }
      try {
        const content = await readFile(resolved, 'utf8')
        return jsonResponse({ type: 'text', content })
      } catch {
        return jsonResponse(
          { error: { type: 'file_not_found', message: `File not found: ${rel}` } },
          { status: 404 },
        )
      }
    }

    // 9. References & Plugins
    if (method === 'GET' && pathname === '/api/reference') {
      return jsonResponse({
        location: publicLoc,
        data: [],
      })
    }

    if (method === 'GET' && pathname === '/api/plugin') {
      const bundles = shared.bridge.state.fleet?.pluginBundles ?? []
      return jsonResponse({
        location: publicLoc,
        data: bundles.map(mapPluginBundleToOpenCodePlugin),
      })
    }

    if (method === 'POST' && pathname === '/api/plugin/check') {
      return jsonResponse({ location: publicLoc, data: [] })
    }

    if (method === 'POST' && pathname === '/api/plugin/update') {
      return empty204()
    }

    return undefined
  }
}
