/**
 * Layer 2 (`bridge`): Schemastery JSON Schema Draft 2020-12 adaptive form projector,
 * live plugin config inspector, optional LSP and TTY/SSH/GUI/graphics detector,
 * multimodal block extractors, and 3+6 tool view normalizer.
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { Entry, Loader } from '@deepseek-ai/cordis-plugin-loader'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { LOADER_EXPRESSION_SCHEMA, createConfigProjector, isNativeConfigSchema } from '@deepseek-ai/dsh-app-boot'
import type { ConfigEditor } from '@deepseek-ai/dsh-config-editor'
import { launchEnvironmentOf, launchedThroughSsh } from '@deepseek-ai/dsh-launch-environment'
import type { ContentBlock, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { LspService } from '@deepseek-ai/dsh-lsp'
import type { ToolCallView, ToolDefinition, ToolResult, ToolResultView } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {
  AdaptiveFormField,
  DshTuiPluginConfig,
  PluginConfigFormEntry,
  TerminalAdaptationState,
  TranscriptFileItem,
  TranscriptImageItem,
} from '../types.ts'

/** Default terminal column threshold at which the two-column sidebar activates. */
export const DEFAULT_SIDEBAR_MIN_COLUMNS = 120

const DEFAULT_FALLBACK_COLUMNS = 80
const DEFAULT_FALLBACK_ROWS = 24
const LOADER_EXPR_REF = '#/$defs/loaderExpression'
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

interface CordisInspectLike {
  query(
    platform: 'host' | 'client',
    providerId: string,
    methodName: string,
    input: JsonValue | undefined,
    agent: Agent,
    signal: AbortSignal,
  ): Promise<JsonValue>
}

interface SchemaAnnotations {
  readonly title?: string
  readonly description?: string
  readonly hasDefault: boolean
  readonly defaultValue?: unknown
}

interface UnwrappedSchemaResult {
  readonly node: Record<string, unknown>
  readonly annotations: SchemaAnnotations
  readonly fallbackReason?: string
}

interface EditorLayerRow {
  readonly entry: Entry
  readonly inherited: Record<string, unknown>
  readonly override: Record<string, unknown>
}

interface TerminalDimensionsInput {
  readonly columns?: number
  readonly rows?: number
  readonly isTTY?: boolean
}

const COSMOKIT_VOLATILE_WRITE_SYMBOL = Symbol.for('cosmokit.volatile.write')

/** Check whether an unknown value implements the Cosmokit `Volatile<T>` reference protocol. */
export function isVolatile(value: unknown): value is Volatile<unknown> {
  return (
    typeof value === 'object'
    && value !== null
    && typeof (value as { get?: unknown }).get === 'function'
    && (COSMOKIT_VOLATILE_WRITE_SYMBOL in value || Object.keys(value).every(k => k === 'get'))
  )
}

/** Safely unwrap any Cosmokit `Volatile<T>` fields on `DshTuiPluginConfig` into plain values. */
export function resolvePlainTuiConfig(raw?: DshTuiPluginConfig): DshTuiPluginConfig {
  if (raw === undefined || raw === null || typeof raw !== 'object') return {}
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const unwrapped: unknown = isVolatile(val) ? val.get() : val
    if (unwrapped !== undefined) {
      out[key] = unwrapped
    }
  }
  return out as DshTuiPluginConfig
}

/** Check whether an unknown value is a non-array plain object record. */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Execute a synchronous lookup and return a fallback on throw. */
export function safeTry<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

/** Format an unknown thrown error into a readable message string. */
export function errorMessageText(error: unknown): string {
  if (error instanceof AggregateError && error.errors.length > 0) {
    return error.errors.map(item => (item instanceof Error ? item.message : String(item))).join('; ')
  }
  return error instanceof Error ? error.message : String(error)
}

/** Clone frozen plain objects and arrays into extensible copies for Solid's `createStore` proxy. */
export function thawForStore<T>(value: T, seen = new Map<object, unknown>()): T {
  if (value === null || typeof value !== 'object') return value
  const proto: unknown = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && proto !== null && proto !== Object.prototype) return value
  const cached = seen.get(value)
  if (cached !== undefined) return cached as T
  if (Array.isArray(value)) {
    const out: unknown[] = []
    seen.set(value, out)
    for (const item of value) out.push(thawForStore(item, seen))
    return out as T
  }
  const out: Record<string, unknown> = {}
  seen.set(value, out)
  for (const [k, v] of Object.entries(value)) out[k] = thawForStore(v, seen)
  return out as T
}

function isLoaderExpressionValue(value: unknown): value is { readonly __jsExpr: string } {
  return isPlainRecord(value) && typeof value.__jsExpr === 'string'
}

function isLoaderExpressionSchemaBranch(branch: unknown): boolean {
  if (!isPlainRecord(branch)) return false
  if (typeof branch.$ref === 'string') {
    return branch.$ref === LOADER_EXPR_REF || branch.$ref.endsWith('/loaderExpression')
  }
  if (branch.type === 'object' && isPlainRecord(branch.properties)) {
    const keys = Object.keys(branch.properties)
    return keys.length === 1 && keys[0] === '__jsExpr'
  }
  return false
}

function isPureNullSchemaBranch(branch: unknown): boolean {
  if (!isPlainRecord(branch)) return false
  if (branch.type === 'null') return true
  if (Array.isArray(branch.type) && branch.type.length === 1 && branch.type[0] === 'null') return true
  if (Object.hasOwn(branch, 'const') && branch.const === null) return true
  return Array.isArray(branch.enum) && branch.enum.length === 1 && branch.enum[0] === null
}

function isEmptyAnySchemaBranch(branch: unknown): boolean {
  return isPlainRecord(branch) && Object.keys(branch).length === 0
}

/** Safely look up an optional service on a Cordis `Context` without throwing when unmounted. */
export function safeCtxGet<T>(ctx: Context, key: string): T | undefined {
  return safeTry(() => (typeof ctx.get === 'function' ? (ctx.get(key) as T | undefined) : undefined), undefined)
}

/** Inspect optional `ctx.get('lsp')` availability without requiring `lsp` in `inject`. */
export function detectLspAvailability(ctx: Context): { available: boolean; label: string } {
  const lsp = safeCtxGet<LspService>(ctx, 'lsp')
  return lsp !== undefined && lsp !== null
    ? { available: true, label: 'LSP ready' }
    : { available: false, label: 'LSP off' }
}

/**
 * Determine whether the current environment exposes a local GUI display capable of
 * launching a desktop browser (`darwin` and `win32` default `true`; `linux` and other
 * X11/Wayland POSIX environments require `DISPLAY`, `WAYLAND_DISPLAY`, `WSL_DISTRO_NAME`, or `WSL_INTEROP`).
 */
export function hasGuiDisplay(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === 'darwin' || platform === 'win32') return true
  for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'WSL_DISTRO_NAME', 'WSL_INTEROP'] as const) {
    const val = env?.[key]
    if (typeof val === 'string' && val.trim().length > 0) return true
  }
  return false
}

function isDimensionsArgument(candidate: unknown): candidate is TerminalDimensionsInput {
  if (!isPlainRecord(candidate)) return false
  return (
    typeof candidate.columns === 'number'
    || typeof candidate.rows === 'number'
    || typeof candidate.isTTY === 'boolean'
  )
}

function detectSshSession(ctx: Context, explicitEnv?: NodeJS.ProcessEnv): boolean {
  if (explicitEnv !== undefined) {
    if (explicitEnv.SSH_CONNECTION || explicitEnv.SSH_CLIENT || explicitEnv.SSH_TTY) return true
  }
  try {
    if (typeof ctx.get === 'function') {
      const env = launchEnvironmentOf(ctx)
      if (launchedThroughSsh(env)) return true
      const sshClient = env.getFrom('SSH_CLIENT', ['process'])?.value
      if (sshClient !== undefined && sshClient.trim().length > 0) return true
    }
  } catch {
    // Fall back to direct process environment check when mock Context lacks full reflection.
  }
  if (explicitEnv !== undefined) return false
  return Boolean(process.env.SSH_CONNECTION || process.env.SSH_CLIENT || process.env.SSH_TTY)
}

function normalizeDimension(candidate: number | undefined, fallback: number): number {
  return typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0
    ? Math.max(1, Math.floor(candidate))
    : fallback
}

function readTerminalEnvVar(ctx: Context, key: string, explicitEnv?: NodeJS.ProcessEnv): string | undefined {
  if (explicitEnv !== undefined) {
    const direct = explicitEnv[key]
    return typeof direct === 'string' ? direct : undefined
  }
  try {
    if (typeof ctx.get === 'function') {
      const snap = launchEnvironmentOf(ctx)
      const fromLaunch = snap.getFrom(key, ['process'])?.value
      if (typeof fromLaunch === 'string' && fromLaunch.length > 0) return fromLaunch
    }
  } catch {
    // Fall back to process.env when launch environment snapshot is absent.
  }
  const procVal = process.env[key]
  return typeof procVal === 'string' ? procVal : undefined
}

/**
 * Compute terminal interactivity, SSH status, dimensions, 1-col / 2-col layout mode,
 * and terminal graphics / OSC capabilities (`kitty` / `sixel` / `blocks`, truecolor, OSC-8, OSC-52, multiplexer).
 */
export function detectTerminalAdaptation(
  ctx: Context,
  dimsOrEnv?: TerminalDimensionsInput | NodeJS.ProcessEnv,
  sidebarMinColumns?: number,
  envOverride?: NodeJS.ProcessEnv,
): TerminalAdaptationState {
  const hasDims = isDimensionsArgument(dimsOrEnv)
  const dims: TerminalDimensionsInput | undefined = hasDims ? dimsOrEnv : undefined
  const explicitEnv: NodeJS.ProcessEnv | undefined = envOverride
    ?? (!hasDims && dimsOrEnv !== undefined ? (dimsOrEnv as NodeJS.ProcessEnv) : undefined)

  const effectiveMinCols = normalizeDimension(sidebarMinColumns, DEFAULT_SIDEBAR_MIN_COLUMNS)
  const columns = normalizeDimension(dims?.columns ?? process.stdout?.columns, DEFAULT_FALLBACK_COLUMNS)
  const rows = normalizeDimension(dims?.rows ?? process.stdout?.rows, DEFAULT_FALLBACK_ROWS)
  const isInteractiveTty = typeof dims?.isTTY === 'boolean'
    ? dims.isTTY
    : Boolean(process.stdin?.isTTY && process.stdout?.isTTY)
  const isSshSession = detectSshSession(ctx, explicitEnv)
  const layoutMode = columns >= effectiveMinCols ? 'two-column' : 'single-column'

  const kittyWindowId = (readTerminalEnvVar(ctx, 'KITTY_WINDOW_ID', explicitEnv) ?? '').trim()
  const termProgramRaw = (readTerminalEnvVar(ctx, 'TERM_PROGRAM', explicitEnv) ?? '').trim()
  const termProgram = termProgramRaw.toLowerCase()
  const wtSession = (readTerminalEnvVar(ctx, 'WT_SESSION', explicitEnv) ?? '').trim()
  const term = (readTerminalEnvVar(ctx, 'TERM', explicitEnv) ?? '').trim().toLowerCase()
  const colorterm = (readTerminalEnvVar(ctx, 'COLORTERM', explicitEnv) ?? '').trim().toLowerCase()
  const tmux = (readTerminalEnvVar(ctx, 'TMUX', explicitEnv) ?? '').trim()
  const zellij = (
    readTerminalEnvVar(ctx, 'ZELLIJ', explicitEnv)
    ?? readTerminalEnvVar(ctx, 'ZELLIJ_SESSION_NAME', explicitEnv)
    ?? ''
  ).trim()

  const multiplexer = tmux.length > 0 ? 'tmux' : (zellij.length > 0 ? 'zellij' : undefined)
  const kittyGraphics = (
    kittyWindowId.length > 0
    || term === 'xterm-kitty'
    || termProgram === 'kitty'
    || termProgram === 'ghostty'
    || termProgram === 'wezterm'
  )
  const sixelGraphics = (
    termProgram === 'foot'
    || term === 'foot'
    || term.startsWith('foot-')
    || termProgram === 'wezterm'
    || termProgram === 'iterm.app'
    || (wtSession.length > 0 && multiplexer !== 'tmux')
  )
  const graphicsProtocol: 'kitty' | 'sixel' | 'blocks' = kittyGraphics
    ? 'kitty'
    : (sixelGraphics ? 'sixel' : 'blocks')
  const truecolor = (
    colorterm === 'truecolor'
    || colorterm === '24bit'
    || kittyGraphics
    || sixelGraphics
    || wtSession.length > 0
    || termProgram === 'iterm.app'
    || termProgram === 'vscode'
    || termProgram === 'alacritty'
  )
  const osc8Hyperlinks = (
    kittyGraphics
    || sixelGraphics
    || wtSession.length > 0
    || termProgram === 'iterm.app'
    || termProgram === 'vscode'
    || termProgram === 'alacritty'
  )
  const osc52Clipboard = (
    isInteractiveTty
    || kittyGraphics
    || sixelGraphics
    || multiplexer !== undefined
    || termProgram.length > 0
  )

  return {
    isInteractiveTty,
    isSshSession,
    columns,
    rows,
    layoutMode,
    sidebarMinColumns: effectiveMinCols,
    graphicsProtocol,
    kittyGraphics,
    sixelGraphics,
    truecolor,
    osc8Hyperlinks,
    osc52Clipboard,
    ...(multiplexer !== undefined ? { multiplexer } : {}),
  }
}

function collectDefs(schemaDoc: Record<string, unknown>): Record<string, Record<string, unknown>> {
  const defs: Record<string, Record<string, unknown>> = {}
  for (const container of [schemaDoc.definitions, schemaDoc.$defs]) {
    if (!isPlainRecord(container)) continue
    for (const [k, v] of Object.entries(container)) {
      if (isPlainRecord(v)) defs[k] = v
    }
  }
  return defs
}

function parseLocalRefName(ref: string): string | undefined {
  if (ref.startsWith('#/$defs/')) return ref.slice('#/$defs/'.length)
  if (ref.startsWith('#/definitions/')) return ref.slice('#/definitions/'.length)
  return undefined
}

function schemaNodeContainsRefTarget(
  node: unknown,
  targetRefName: string,
  defs: Readonly<Record<string, Record<string, unknown>>>,
  visitedDefs: Set<string>,
): boolean {
  if (Array.isArray(node)) return node.some(item => schemaNodeContainsRefTarget(item, targetRefName, defs, visitedDefs))
  if (!isPlainRecord(node)) return false
  if (typeof node.$ref === 'string' && !isLoaderExpressionSchemaBranch(node)) {
    const refName = parseLocalRefName(node.$ref)
    if (refName === targetRefName) return true
    if (refName !== undefined && !visitedDefs.has(refName) && defs[refName] !== undefined) {
      visitedDefs.add(refName)
      if (schemaNodeContainsRefTarget(defs[refName], targetRefName, defs, visitedDefs)) return true
    }
  }
  for (const [key, child] of Object.entries(node)) {
    if (key === '$defs' || key === 'definitions' || key === 'default' || key === 'examples') continue
    if (schemaNodeContainsRefTarget(child, targetRefName, defs, visitedDefs)) return true
  }
  return false
}

function isRecursiveDefinition(refName: string, defs: Readonly<Record<string, Record<string, unknown>>>): boolean {
  const defNode = defs[refName]
  return defNode !== undefined && schemaNodeContainsRefTarget(defNode, refName, defs, new Set([refName]))
}

function mergeAnnotations(outer: SchemaAnnotations, inner: SchemaAnnotations): SchemaAnnotations {
  const title = outer.title ?? inner.title
  const description = outer.description ?? inner.description
  const hasDefault = outer.hasDefault || inner.hasDefault
  const defaultValue = outer.hasDefault ? outer.defaultValue : inner.defaultValue
  return {
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    hasDefault,
    ...(hasDefault ? { defaultValue } : {}),
  }
}

function readOwnAnnotations(node: Record<string, unknown>): SchemaAnnotations {
  const title = typeof node.title === 'string' && node.title.trim().length > 0 ? node.title.trim() : undefined
  const description = typeof node.description === 'string' && node.description.trim().length > 0 ? node.description : undefined
  const hasDefault = Object.hasOwn(node, 'default') && node.default !== undefined
  return {
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    hasDefault,
    ...(hasDefault ? { defaultValue: node.default } : {}),
  }
}

function stripNullFromTypeField(node: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...node }
  if (Array.isArray(copy.type)) {
    const nonNull = copy.type.filter((t): t is string => typeof t === 'string' && t !== 'null')
    copy.type = nonNull.length === 1 ? nonNull[0] : (nonNull.length > 1 ? nonNull : 'null')
  }
  if (isPlainRecord(copy.not) && copy.not.type === 'null' && Object.keys(copy.not).length === 1) {
    Reflect.deleteProperty(copy, 'not')
  }
  return copy
}

function unwrapSchemaNode(
  rawNode: Record<string, unknown>,
  defs: Readonly<Record<string, Record<string, unknown>>>,
  seenRefs: ReadonlySet<string>,
  isRoot = false,
): UnwrappedSchemaResult {
  const cleaned = stripNullFromTypeField(rawNode)
  const ownAnnotations = readOwnAnnotations(cleaned)

  if (isLoaderExpressionSchemaBranch(cleaned)) {
    return { node: cleaned, annotations: ownAnnotations, fallbackReason: 'Loader expression schema requires raw JSON input' }
  }
  if (typeof cleaned.$ref === 'string') {
    const refString = cleaned.$ref
    const refName = parseLocalRefName(refString)
    if (refName === undefined || defs[refName] === undefined) {
      return { node: cleaned, annotations: ownAnnotations, fallbackReason: `Unresolved schema reference ${refString}` }
    }
    if (seenRefs.has(refName) || (!isRoot && isRecursiveDefinition(refName, defs))) {
      return { node: cleaned, annotations: ownAnnotations, fallbackReason: `Recursive schema reference ${refString}` }
    }
    const nextSeen = new Set(seenRefs)
    nextSeen.add(refName)
    const target = unwrapSchemaNode(defs[refName], defs, nextSeen, false)
    return {
      node: target.node,
      annotations: mergeAnnotations(ownAnnotations, target.annotations),
      ...(target.fallbackReason !== undefined ? { fallbackReason: target.fallbackReason } : {}),
    }
  }

  const unionKey = Array.isArray(cleaned.anyOf) ? 'anyOf' : (Array.isArray(cleaned.oneOf) ? 'oneOf' : undefined)
  if (unionKey !== undefined) {
    const activeBranches: UnwrappedSchemaResult[] = []
    for (const branch of cleaned[unionKey] as unknown[]) {
      if (!isPlainRecord(branch) || isLoaderExpressionSchemaBranch(branch) || isPureNullSchemaBranch(branch)) continue
      const unwrappedBranch = unwrapSchemaNode(branch, defs, seenRefs, false)
      if (!isLoaderExpressionSchemaBranch(unwrappedBranch.node) && !isPureNullSchemaBranch(unwrappedBranch.node)) {
        activeBranches.push(unwrappedBranch)
      }
    }
    const filteredBranches = isRoot && activeBranches.length === 2
      && activeBranches.some(b => isEmptyAnySchemaBranch(b.node))
      && activeBranches.some(b => isPlainRecord(b.node.properties))
      ? activeBranches.filter(b => !isEmptyAnySchemaBranch(b.node))
      : activeBranches

    if (filteredBranches.length === 1) {
      const sole = filteredBranches[0]
      const restEnvelope: Record<string, unknown> = { ...cleaned }
      for (const k of [unionKey, 'title', 'description', 'default', '$comment', 'x-cordis', '$schema', '$defs', 'definitions']) {
        Reflect.deleteProperty(restEnvelope, k)
      }
      const mergedNode = Object.keys(restEnvelope).length > 0 ? stripNullFromTypeField({ ...restEnvelope, ...sole.node }) : sole.node
      return {
        node: mergedNode,
        annotations: mergeAnnotations(ownAnnotations, sole.annotations),
        ...(sole.fallbackReason !== undefined ? { fallbackReason: sole.fallbackReason } : {}),
      }
    }
    if (filteredBranches.length > 1) {
      return { node: { ...cleaned, [unionKey]: filteredBranches.map(b => b.node) }, annotations: ownAnnotations }
    }
  }
  return { node: cleaned, annotations: ownAnnotations }
}

function isScalarEnumLiteral(val: unknown): val is string | number | boolean {
  return typeof val === 'string' || (typeof val === 'number' && Number.isFinite(val)) || typeof val === 'boolean'
}

function extractConstUnionLiterals(branches: readonly unknown[]): (string | number | boolean)[] | undefined {
  const values: (string | number | boolean)[] = []
  const addUnique = (val: string | number | boolean): void => {
    if (!values.includes(val)) values.push(val)
  }
  const collect = (branch: unknown): boolean => {
    if (!isPlainRecord(branch)) return false
    if (isLoaderExpressionSchemaBranch(branch) || isPureNullSchemaBranch(branch)) return true
    if (Object.hasOwn(branch, 'const')) {
      if (branch.const === null) return true
      if (!isScalarEnumLiteral(branch.const)) return false
      addUnique(branch.const)
      return true
    }
    if (Array.isArray(branch.enum)) {
      const nonNull = branch.enum.filter(item => item !== null)
      if (nonNull.length === 0 || !nonNull.every(isScalarEnumLiteral)) return false
      for (const item of nonNull) addUnique(item)
      return true
    }
    const subUnion = Array.isArray(branch.anyOf) ? branch.anyOf : (Array.isArray(branch.oneOf) ? branch.oneOf : undefined)
    return subUnion !== undefined && subUnion.every(collect)
  }
  return branches.every(collect) && values.length > 0 ? values : undefined
}

function projectFieldNode(
  key: string,
  rawPropSchema: Record<string, unknown>,
  path: readonly string[],
  required: boolean,
  defs: Readonly<Record<string, Record<string, unknown>>>,
  seenRefs: ReadonlySet<string>,
): AdaptiveFormField {
  const unwrapped = unwrapSchemaNode(rawPropSchema, defs, seenRefs, false)
  const { node, annotations } = unwrapped
  const baseMeta = {
    path, key, label: annotations.title ?? key, required,
    ...(annotations.description !== undefined ? { description: annotations.description } : {}),
    ...(annotations.hasDefault ? { defaultValue: annotations.defaultValue } : {}),
  }
  const fallback = (fallbackReason: string): AdaptiveFormField => ({ ...baseMeta, kind: 'json-fallback', fallbackReason })

  if (unwrapped.fallbackReason !== undefined) return fallback(unwrapped.fallbackReason)
  if (isLoaderExpressionValue(annotations.defaultValue)) return fallback('Default value uses a loader expression (__jsExpr)')
  if (isPlainRecord(node.not) && Object.keys(node.not).length === 0) return fallback('Schema rejects all inputs')

  const unionBranches = Array.isArray(node.anyOf) ? node.anyOf : (Array.isArray(node.oneOf) ? node.oneOf : undefined)
  if (unionBranches !== undefined) {
    const literals = extractConstUnionLiterals(unionBranches)
    return literals !== undefined ? { ...baseMeta, kind: 'enum', enumValues: literals } : fallback('Multi-type union requires raw JSON input')
  }
  if (Object.hasOwn(node, 'const')) {
    if (isLoaderExpressionValue(node.const)) return fallback('Constant loader expression (__jsExpr) requires raw JSON input')
    return isScalarEnumLiteral(node.const) ? { ...baseMeta, kind: 'enum', enumValues: [node.const] } : fallback('Non-scalar constant requires raw JSON input')
  }
  if (Array.isArray(node.enum)) {
    const nonNull = node.enum.filter(v => v !== null)
    return nonNull.length > 0 && nonNull.every(isScalarEnumLiteral)
      ? { ...baseMeta, kind: 'enum', enumValues: nonNull }
      : fallback('Non-scalar enum requires raw JSON input')
  }
  if (Array.isArray(node.type)) return fallback(`Multi-type field (${node.type.map(String).join(' | ')}) requires raw JSON input`)

  const effectiveType = typeof node.type === 'string' ? node.type : (isPlainRecord(node.properties) ? 'object' : undefined)
  if (effectiveType === 'object') {
    return isPlainRecord(node.properties) && Object.keys(node.properties).length > 0
      ? { ...baseMeta, kind: 'object-group', children: projectObjectProperties(node, path, defs, seenRefs) }
      : fallback('Dynamic or open object requires raw JSON input')
  }
  if (effectiveType === 'boolean' || effectiveType === 'integer' || effectiveType === 'number' || effectiveType === 'string') {
    return { ...baseMeta, kind: effectiveType }
  }
  if (effectiveType === 'array') {
    if (Array.isArray(node.prefixItems) || node.items === false) return fallback('Tuple array requires raw JSON input')
    if (isPlainRecord(node.items)) {
      const itemUnwrapped = unwrapSchemaNode(node.items, defs, seenRefs, false)
      const itemNode = itemUnwrapped.node
      const itemUnion = Array.isArray(itemNode.anyOf) ? itemNode.anyOf : (Array.isArray(itemNode.oneOf) ? itemNode.oneOf : undefined)
      const itemLiterals = itemUnion !== undefined ? extractConstUnionLiterals(itemUnion) : undefined
      const isStringItems = itemUnwrapped.fallbackReason === undefined && (
        itemNode.type === 'string'
        || typeof itemNode.const === 'string'
        || (Array.isArray(itemNode.enum) && itemNode.enum.every(v => v === null || typeof v === 'string'))
        || (itemLiterals !== undefined && itemLiterals.every(v => typeof v === 'string'))
      )
      if (isStringItems) return { ...baseMeta, kind: 'string-array' }
    }
    return fallback('Complex array requires raw JSON input')
  }
  return isPlainRecord(node['x-cordis']) && node['x-cordis'].loose === true
    ? fallback('Loose schema requires raw JSON input')
    : fallback('Unconstrained schema requires raw JSON input')
}

function projectObjectProperties(
  objectNode: Record<string, unknown>,
  parentPath: readonly string[],
  defs: Readonly<Record<string, Record<string, unknown>>>,
  seenRefs: ReadonlySet<string>,
): AdaptiveFormField[] {
  if (!isPlainRecord(objectNode.properties)) return []
  const requiredSet = new Set<string>(
    Array.isArray(objectNode.required) ? objectNode.required.filter((x): x is string => typeof x === 'string') : [],
  )
  return Object.entries(objectNode.properties).map(([propKey, propValue]) => {
    const propPath = [...parentPath, propKey]
    return isPlainRecord(propValue)
      ? projectFieldNode(propKey, propValue, propPath, requiredSet.has(propKey), defs, seenRefs)
      : {
        path: propPath, key: propKey, label: propKey, kind: 'json-fallback',
        required: requiredSet.has(propKey), fallbackReason: 'Boolean or non-object property schema requires raw JSON input',
      }
  })
}

/**
 * Project a JSON Schema Draft 2020-12 document (including `createConfigProjector()` output
 * wrapped with `loaderExpression` and `nullable` branches) into typed form fields.
 */
export function projectJsonSchemaToFields(
  schemaDoc: Record<string, unknown>,
  parentPath: readonly string[] = [],
): AdaptiveFormField[] {
  if (!isPlainRecord(schemaDoc)) return []
  const defs = collectDefs(schemaDoc)
  const initialSeen = new Set<string>()
  if (typeof schemaDoc.$ref === 'string') {
    const rootRefName = parseLocalRefName(schemaDoc.$ref)
    if (rootRefName !== undefined) initialSeen.add(rootRefName)
  }
  const rootUnwrapped = unwrapSchemaNode(schemaDoc, defs, initialSeen, true)
  return rootUnwrapped.fallbackReason !== undefined
    ? []
    : projectObjectProperties(rootUnwrapped.node, parentPath, defs, initialSeen)
}

function readNestedValue(source: Record<string, unknown>, path: readonly string[]): unknown {
  let cursor: unknown = source
  for (const segment of path) {
    if (!isPlainRecord(cursor) || !Object.hasOwn(cursor, segment)) return undefined
    cursor = cursor[segment]
  }
  return cursor
}

function applyLiveExpressionFallbacks(
  fields: readonly AdaptiveFormField[],
  values: Record<string, unknown>,
): AdaptiveFormField[] {
  return fields.map((field) => {
    if (isLoaderExpressionValue(readNestedValue(values, field.path))) {
      const { children: _children, enumValues: _enumValues, ...rest } = field
      return { ...rest, kind: 'json-fallback', fallbackReason: 'Active value is a dynamic loader expression (__jsExpr)' }
    }
    return field.kind === 'object-group' && field.children !== undefined
      ? { ...field, children: applyLiveExpressionFallbacks(field.children, values) }
      : field
  })
}

function clonePlainObject(source: unknown): Record<string, unknown> {
  const unwrappedSource = isVolatile(source) ? source.get() : source
  if (!isPlainRecord(unwrappedSource)) return {}
  const out: Record<string, unknown> = {}
  for (const [k, rawVal] of Object.entries(unwrappedSource)) {
    if (UNSAFE_OBJECT_KEYS.has(k)) continue
    const v = isVolatile(rawVal) ? rawVal.get() : rawVal
    if (isPlainRecord(v) && !isLoaderExpressionValue(v)) out[k] = clonePlainObject(v)
    else if (Array.isArray(v)) out[k] = v.map((item) => {
      const elem = isVolatile(item) ? item.get() : item
      return isPlainRecord(elem) ? clonePlainObject(elem) : elem
    })
    else out[k] = v
  }
  return out
}

function mergeConfigLayers(inherited: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const merged = clonePlainObject(inherited)
  for (const [key, val] of Object.entries(override)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) continue
    const existing = merged[key]
    if (isPlainRecord(existing) && !isLoaderExpressionValue(existing) && isPlainRecord(val) && !isLoaderExpressionValue(val)) {
      merged[key] = mergeConfigLayers(existing, val)
    } else if (isPlainRecord(val) && !isLoaderExpressionValue(val)) {
      merged[key] = clonePlainObject(val)
    } else if (Array.isArray(val)) {
      merged[key] = val.map(item => (isPlainRecord(item) ? clonePlainObject(item) : item))
    } else {
      merged[key] = val
    }
  }
  return merged
}

function isConfigEntryStatus(value: unknown): value is PluginConfigFormEntry['status'] {
  return value === 'schema' || value === 'absent' || value === 'unsupported' || value === 'tree' || value === 'inactive'
}

function collectConfigMaps(ctx: Context): {
  readonly loaderEntries: Entry[]
  readonly entryById: Map<string, Entry>
  readonly editorById: Map<string, EditorLayerRow>
} {
  const loader = safeCtxGet<Loader>(ctx, 'loader')
  const configEditor = safeCtxGet<ConfigEditor>(ctx, 'configEditor')
  const entryById = new Map<string, Entry>()
  const editorById = new Map<string, EditorLayerRow>()
  const loaderEntries: Entry[] = []

  if (loader !== undefined && typeof loader.entries === 'function') {
    for (const entry of loader.entries()) {
      loaderEntries.push(entry)
      entryById.set(entry.id, entry)
    }
  }
  if (configEditor !== undefined && typeof configEditor.configuration === 'function') {
    for (const row of configEditor.configuration()) {
      editorById.set(row.entry.id, {
        entry: row.entry,
        inherited: clonePlainObject(row.inherited),
        override: clonePlainObject(row.override),
      })
      if (!entryById.has(row.entry.id)) {
        loaderEntries.push(row.entry)
        entryById.set(row.entry.id, row.entry)
      }
    }
  }
  return { loaderEntries, entryById, editorById }
}

function resolveValuesForEntry(
  id: string,
  entryRef: Entry | undefined,
  editorById: ReadonlyMap<string, EditorLayerRow>,
): { inheritedValues: Record<string, unknown>; currentValues: Record<string, unknown> } {
  const editorRow = editorById.get(id)
  if (editorRow !== undefined) {
    const inheritedValues = clonePlainObject(editorRow.inherited)
    return { inheritedValues, currentValues: mergeConfigLayers(inheritedValues, editorRow.override) }
  }
  return {
    inheritedValues: {},
    currentValues: clonePlainObject(entryRef?.options?.config ?? entryRef?.fiber?.effectiveConfig),
  }
}

/** Discover live Cordis plugin configuration entries and project their native Schemastery schemas. */
export async function inspectLivePluginConfigs(
  ctx: Context,
  agent?: Agent,
  signal?: AbortSignal,
): Promise<PluginConfigFormEntry[]> {
  const effectiveSignal = signal ?? new AbortController().signal
  const { loaderEntries, entryById, editorById } = collectConfigMaps(ctx)

  const cordisInspect = safeCtxGet<CordisInspectLike>(ctx, 'cordisInspect')
  if (cordisInspect !== undefined && agent !== undefined && typeof cordisInspect.query === 'function') {
    try {
      const directoryRows: Array<{ id: string; patchId: string; name: string; status: PluginConfigFormEntry['status'] }> = []
      let offset = 0
      while (true) {
        effectiveSignal.throwIfAborted()
        const page = await cordisInspect.query('host', 'Config', 'listConfigs', { offset, limit: 100 }, agent, effectiveSignal)
        if (!isPlainRecord(page) || !Array.isArray(page.entries)) break
        for (const item of page.entries) {
          if (
            isPlainRecord(item) && typeof item.id === 'string' && typeof item.patchId === 'string'
            && typeof item.name === 'string' && isConfigEntryStatus(item.status)
          ) {
            directoryRows.push({ id: item.id, patchId: item.patchId, name: item.name, status: item.status })
          }
        }
        if (typeof page.nextOffset === 'number' && page.nextOffset > offset) offset = page.nextOffset
        else break
      }

      const entries: PluginConfigFormEntry[] = []
      for (const item of directoryRows) {
        effectiveSignal.throwIfAborted()
        const entryRef = entryById.get(item.id)
        const { inheritedValues, currentValues } = resolveValuesForEntry(item.id, entryRef, editorById)
        if (item.status !== 'schema') {
          entries.push({
            id: item.id, patchId: item.patchId, pluginName: item.name, status: item.status,
            ...(entryRef !== undefined ? { entryRef } : {}), currentValues, inheritedValues, fields: [], limitations: [],
          })
          continue
        }
        const detail = await cordisInspect.query('host', 'Config', 'listConfigs', { entry: item.id }, agent, effectiveSignal)
        const rawSchemaDoc = isPlainRecord(detail) && isPlainRecord(detail.schema) ? detail.schema : {}
        const limitations = isPlainRecord(detail) && Array.isArray(detail.limitations)
          ? detail.limitations.filter((line): line is string => typeof line === 'string')
          : []
        const fields = applyLiveExpressionFallbacks(projectJsonSchemaToFields(rawSchemaDoc), currentValues)
        entries.push({
          id: item.id, patchId: item.patchId, pluginName: item.name, status: item.status,
          ...(entryRef !== undefined ? { entryRef } : {}), currentValues, inheritedValues, fields, limitations,
        })
      }
      return entries
    } catch (error) {
      if (effectiveSignal.aborted) throw error
    }
  }

  if (loaderEntries.length === 0) return []
  let projector: Awaited<ReturnType<typeof createConfigProjector>> | undefined
  const results: PluginConfigFormEntry[] = []

  for (const entry of loaderEntries) {
    effectiveSignal.throwIfAborted()
    const id = entry.id
    const patchId = entry.options.id
    const pluginName = entry.options.name
    const { inheritedValues, currentValues } = resolveValuesForEntry(id, entry, editorById)
    const rawConfigSchema: unknown = entry.fiber?.runtime?.Config

    let status: PluginConfigFormEntry['status']
    if (entry.subgroup !== undefined || entry.subtree !== undefined) status = 'tree'
    else if (entry.fiber === undefined || entry.fiber.uid === null || entry.disabled) status = 'inactive'
    else if (rawConfigSchema === undefined || rawConfigSchema === null) status = 'absent'
    else if (!isNativeConfigSchema(rawConfigSchema)) status = 'unsupported'
    else status = 'schema'

    if (status !== 'schema' || !isNativeConfigSchema(rawConfigSchema)) {
      results.push({ id, patchId, pluginName, status, entryRef: entry, currentValues, inheritedValues, fields: [], limitations: [] })
      continue
    }

    projector ??= await createConfigProjector()
    const projection = projector(rawConfigSchema, 'config')
    const schemaDoc: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $defs: { ...projection.definitions, loaderExpression: LOADER_EXPRESSION_SCHEMA },
      ...projection.schema,
    }
    const fields = applyLiveExpressionFallbacks(projectJsonSchemaToFields(schemaDoc), currentValues)
    results.push({
      id, patchId, pluginName, status: 'schema', entryRef: entry,
      currentValues, inheritedValues, fields, limitations: projection.limitations,
    })
  }
  return results
}

/** Parse and validate user text edited inside `AdaptiveSettingsDialog` for one projected field. */
export function coerceFieldInputValue(
  field: AdaptiveFormField,
  rawInput: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = rawInput.trim()
  switch (field.kind) {
    case 'string':
      return { ok: true, value: rawInput }
    case 'boolean': {
      const norm = trimmed.toLowerCase()
      if (norm === 'true' || norm === '1' || norm === 'yes' || norm === 'on') return { ok: true, value: true }
      if (norm === 'false' || norm === '0' || norm === 'no' || norm === 'off') return { ok: true, value: false }
      return { ok: false, error: 'Expected boolean value (true or false)' }
    }
    case 'integer': {
      if (trimmed.length === 0) return { ok: false, error: 'Expected an integer value' }
      const parsed = Number(trimmed)
      return Number.isFinite(parsed) && Number.isSafeInteger(parsed)
        ? { ok: true, value: parsed === 0 ? 0 : parsed }
        : { ok: false, error: 'Expected a safe integer value' }
    }
    case 'number': {
      if (trimmed.length === 0) return { ok: false, error: 'Expected a numeric value' }
      const parsed = Number(trimmed)
      return Number.isFinite(parsed)
        ? { ok: true, value: parsed === 0 ? 0 : parsed }
        : { ok: false, error: 'Expected a finite number' }
    }
    case 'enum': {
      const options = field.enumValues ?? []
      const exactStr = options.find(opt => typeof opt === 'string' && opt === rawInput)
      if (exactStr !== undefined) return { ok: true, value: exactStr }
      for (const opt of options) {
        if (typeof opt === 'string' && opt === trimmed) return { ok: true, value: opt }
        if (typeof opt === 'number' && trimmed.length > 0 && Number(trimmed) === opt) return { ok: true, value: opt }
        if (typeof opt === 'boolean' && ((trimmed.toLowerCase() === 'true' && opt) || (trimmed.toLowerCase() === 'false' && !opt))) {
          return { ok: true, value: opt }
        }
      }
      return { ok: false, error: `Expected one of: ${options.map(String).join(', ')}` }
    }
    case 'string-array': {
      if (trimmed.length === 0) return { ok: true, value: [] }
      if (trimmed.startsWith('[')) {
        try {
          const parsed: unknown = JSON.parse(trimmed)
          return Array.isArray(parsed) && parsed.every(item => typeof item === 'string')
            ? { ok: true, value: parsed }
            : { ok: false, error: 'Expected a JSON array of strings' }
        } catch {
          return { ok: false, error: 'Invalid JSON array syntax' }
        }
      }
      return { ok: true, value: trimmed.split(/[,\n]/).map(p => p.trim()).filter(p => p.length > 0) }
    }
    case 'object-group': {
      if (trimmed.length === 0) return { ok: false, error: 'Expected a JSON object' }
      try {
        const parsed: unknown = JSON.parse(trimmed)
        return isPlainRecord(parsed) ? { ok: true, value: parsed } : { ok: false, error: 'Expected a JSON object' }
      } catch {
        return { ok: false, error: 'Invalid JSON object syntax' }
      }
    }
    case 'json-fallback': {
      if (trimmed.length === 0) return { ok: false, error: 'Expected valid JSON input' }
      try {
        return { ok: true, value: JSON.parse(trimmed) as unknown }
      } catch {
        return { ok: false, error: 'Invalid JSON syntax' }
      }
    }
  }
}

/** Immutably update a nested configuration path on a plain config record. */
export function setNestedConfigValue(
  base: Record<string, unknown>,
  path: readonly string[],
  value: unknown,
): Record<string, unknown> {
  if (path.length === 0) return isPlainRecord(value) ? clonePlainObject(value) : clonePlainObject(base)
  const [head, ...rest] = path
  if (head === undefined || UNSAFE_OBJECT_KEYS.has(head)) return clonePlainObject(base)

  const next: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(base)) {
    if (!UNSAFE_OBJECT_KEYS.has(k)) next[k] = v
  }
  if (rest.length === 0) {
    if (value === undefined) Reflect.deleteProperty(next, head)
    else next[head] = value
    return next
  }
  const existingChild = isPlainRecord(next[head]) && !isLoaderExpressionValue(next[head])
    ? (next[head] as Record<string, unknown>)
    : {}
  next[head] = setNestedConfigValue(existingChild, rest, value)
  return next
}

/** Extract human-readable text from model or tool `ContentBlock` arrays. */
export function extractContentBlocksText(blocks: readonly ContentBlock[] | undefined): string {
  if (blocks === undefined || blocks.length === 0) return ''
  const parts: string[] = []
  for (const block of blocks) {
    if (block.type === 'text' && block.text.length > 0) parts.push(block.text)
    else if (block.type === 'image') parts.push('[image]')
    else if (block.type === 'file') parts.push('[file]')
  }
  return parts.join('\n')
}

const DOC_RENDER_LABEL_RE = /^([^\r\n]+?):\s*\d+x\d+\s*px$/i

/** Extract `ImageBlock` (`{ type: 'image', attachment, offloaded? }`) metadata into `TranscriptImageItem[]`. */
export function extractImageBlocks(blocks: readonly ContentBlock[] | undefined): TranscriptImageItem[] {
  if (blocks === undefined || blocks.length === 0) return []
  const out: TranscriptImageItem[] = []
  let idx = 0
  for (let i = 0; i < blocks.length; i += 1) {
    const raw = blocks[i] as unknown
    if (!isPlainRecord(raw) || raw.type !== 'image' || !isPlainRecord(raw.attachment)) continue
    idx += 1
    const att = raw.attachment
    const id = typeof att.attachmentId === 'string' && att.attachmentId.length > 0
      ? att.attachmentId
      : `image-${String(idx)}`
    const mediaType = typeof att.mediaType === 'string' && att.mediaType.length > 0
      ? att.mediaType
      : 'image/png'
    let name: string
    if (typeof att.name === 'string' && att.name.trim().length > 0) {
      name = att.name.trim()
    } else {
      const prev = i > 0 ? (blocks[i - 1] as unknown) : undefined
      const prevMatch =
        isPlainRecord(prev) && prev.type === 'text' && typeof prev.text === 'string'
          ? DOC_RENDER_LABEL_RE.exec(prev.text.trim())
          : null
      if (prevMatch?.[1] !== undefined && prevMatch[1].trim().length > 0) {
        name = prevMatch[1].trim()
      } else if (id.startsWith('sha256:')) {
        name = `Image #${String(idx)}`
      } else {
        name = id
      }
    }
    const bytes = typeof att.bytes === 'number' && Number.isFinite(att.bytes) && att.bytes >= 0
      ? att.bytes
      : undefined
    const width = typeof att.width === 'number' && Number.isFinite(att.width) && att.width > 0
      ? att.width
      : undefined
    const height = typeof att.height === 'number' && Number.isFinite(att.height) && att.height > 0
      ? att.height
      : undefined
    const offloaded = raw.offloaded === true ? true : undefined
    out.push({
      id,
      name,
      mediaType,
      ...(bytes !== undefined ? { bytes } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(offloaded !== undefined ? { offloaded } : {}),
    })
  }
  return out
}

/** Extract `FileBlock` (`{ type: 'file', attachment }`) metadata into `TranscriptFileItem[]`. */
export function extractFileBlocks(blocks: readonly ContentBlock[] | undefined): TranscriptFileItem[] {
  if (blocks === undefined || blocks.length === 0) return []
  const out: TranscriptFileItem[] = []
  let idx = 0
  for (const block of blocks) {
    const raw = block as unknown
    if (!isPlainRecord(raw) || raw.type !== 'file' || !isPlainRecord(raw.attachment)) continue
    idx += 1
    const att = raw.attachment
    const id = typeof att.attachmentId === 'string' && att.attachmentId.length > 0
      ? att.attachmentId
      : `file-${String(idx)}`
    const name = typeof att.name === 'string' && att.name.trim().length > 0
      ? att.name.trim()
      : id
    const mediaType = typeof att.mediaType === 'string' && att.mediaType.length > 0
      ? att.mediaType
      : undefined
    const bytes = typeof att.bytes === 'number' && Number.isFinite(att.bytes) && att.bytes >= 0
      ? att.bytes
      : undefined
    out.push({
      id,
      name,
      ...(mediaType !== undefined ? { mediaType } : {}),
      ...(bytes !== undefined ? { bytes } : {}),
    })
  }
  return out
}

/** Extract concatenated `reasoning` blocks from an assistant message's `ContentBlock` array. */
export function extractReasoningText(blocks: readonly ContentBlock[] | undefined): string {
  if (blocks === undefined || blocks.length === 0) return ''
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: 'reasoning' }> => b.type === 'reasoning' && b.text.length > 0)
    .map(b => b.text).join('\n')
}

/** Compute finite total token usage from an assistant `TokenUsage` record. */
export function computeTokenTotal(usage: TokenUsage | undefined): number | undefined {
  if (usage === undefined) return undefined
  if (typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens)) return usage.totalTokens
  const sum = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  return Number.isFinite(sum) ? sum : undefined
}

/** Extract the first Markdown ATX heading (`# ...`) from a plan or document string. */
export function firstHeadingOf(markdown: string): string | undefined {
  for (const line of markdown.split('\n')) {
    const match = /^#{1,6}\s+(.+?)\s*$/.exec(line)
    if (match?.[1] !== undefined) return match[1]
  }
  return undefined
}

/** Safely parse a raw JSON tool-argument string, returning `undefined` when empty or malformed. */
export function tryParseRawArgs(rawArgs: string): unknown {
  const trimmed = rawArgs.trim()
  return trimmed.length === 0 ? undefined : safeTry(() => JSON.parse(trimmed) as unknown, undefined)
}

function isValidToolCallView(candidate: unknown): candidate is ToolCallView {
  if (!isPlainRecord(candidate) || typeof candidate.card !== 'string') return false
  if (candidate.card === 'generic' || candidate.card === 'terminal') return typeof candidate.title === 'string'
  return candidate.card === 'diff' && typeof candidate.title === 'string' && Array.isArray(candidate.diffs)
}

/** Normalize any pending tool call across all 3 `ToolCallView` variants (`generic`, `terminal`, `diff`). */
export function normalizeToolCallView(
  toolDef: ToolDefinition | undefined,
  toolName: string,
  parsedArgs: unknown,
  rawArgs: string,
): ToolCallView {
  const effectiveArgs = parsedArgs !== undefined ? parsedArgs : tryParseRawArgs(rawArgs)
  if (toolDef !== undefined && typeof toolDef.presentCall === 'function') {
    try {
      const presented = toolDef.presentCall(effectiveArgs)
      if (isValidToolCallView(presented)) return presented
    } catch {
      // Fall back to generic card while streaming partial or invalid JSON arguments.
    }
  }
  const summary = rawArgs.trim()
  return summary.length > 0
    ? { card: 'generic', title: toolName, rawInput: summary.length > 140 ? `${summary.slice(0, 137)}...` : summary }
    : { card: 'generic', title: toolName }
}

function isValidToolResultView(candidate: unknown): candidate is ToolResultView {
  if (!isPlainRecord(candidate) || typeof candidate.card !== 'string') return false
  switch (candidate.card) {
    case 'generic':
    case 'terminal':
      return true
    case 'diff':
      return Array.isArray(candidate.diffs)
    case 'search':
      return (candidate.shape === 'matches' && Array.isArray(candidate.files))
        || (candidate.shape === 'paths' && Array.isArray(candidate.paths))
    case 'read':
      return typeof candidate.path === 'string' && Array.isArray(candidate.lines)
    case 'web':
      return (candidate.kind === 'search' && Array.isArray(candidate.sources))
        || (candidate.kind === 'fetch' && typeof candidate.url === 'string')
    default:
      return false
  }
}

function deriveResultFallbackText(view: ToolResultView, rawResultText: string): string {
  switch (view.card) {
    case 'generic': {
      const viewText = extractContentBlocksText(view.content)
      return viewText.length > 0 ? viewText : rawResultText
    }
    case 'terminal':
      return typeof view.output === 'string' && view.output.length > 0 ? view.output : rawResultText
    case 'diff':
      return rawResultText.length > 0 ? rawResultText : view.diffs.map(d => d.path).join('\n')
    case 'search':
      if (rawResultText.length > 0) return rawResultText
      return view.shape === 'paths' ? view.paths.join('\n') : view.files.map(f => `${f.path} (${f.matches.length})`).join('\n')
    case 'read': {
      const contentText = extractContentBlocksText(view.content)
      if (contentText.length > 0) return contentText
      return rawResultText.length > 0 ? rawResultText : view.lines.map(line => `${line.number}: ${line.text}`).join('\n')
    }
    case 'web':
      if (rawResultText.length > 0) return rawResultText
      if (view.kind === 'fetch') return `${view.url} (${view.statusCode})`
      return typeof view.answer === 'string' && view.answer.length > 0
        ? view.answer
        : view.sources.map(src => (src.title ? `${src.title}: ${src.url}` : src.url)).join('\n')
  }
}

/**
 * Normalize any completed tool execution across all 6 `ToolResultView` variants
 * (`generic`, `terminal`, `diff`, `search`, `read`, `web`) with plain fallback text.
 */
export function normalizeToolResultView(
  toolDef: ToolDefinition | undefined,
  parsedArgs: unknown,
  result: ToolResult,
): { view: ToolResultView; fallbackText: string } {
  const rawResultText = extractContentBlocksText(result.content)
  if (toolDef !== undefined && typeof toolDef.presentResult === 'function') {
    try {
      const presented = toolDef.presentResult(parsedArgs, result)
      if (isValidToolResultView(presented)) {
        return { view: presented, fallbackText: deriveResultFallbackText(presented, rawResultText) }
      }
    } catch {
      // Fall back to raw content generic result card if tool presenter throws on historical replay.
    }
  }
  const fallbackView: ToolResultView = {
    card: 'generic',
    ...(result.content.length > 0 ? { content: [...result.content] } : {}),
  }
  return { view: fallbackView, fallbackText: rawResultText }
}
