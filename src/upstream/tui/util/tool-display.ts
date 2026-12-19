export function canonicalToolName(name: string) {
  if (name === "bash") return "shell"
  if (name === "task") return "subagent"
  if (name === "apply_patch") return "patch"
  return name
}

export function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return
  return value
}

function primitiveEntries(input: Record<string, unknown>, omit: readonly string[] = []) {
  return Object.entries(input).filter(
    ([key, value]) =>
      !omit.includes(key) && (typeof value === "string" || typeof value === "number" || typeof value === "boolean"),
  )
}

export function primitiveInputSummary(input: Record<string, unknown>, omit: readonly string[] = []) {
  const entries = primitiveEntries(input, omit)
  if (entries.length === 0) return ""
  return `[${entries.map(([key, value]) => `${key}=${String(value)}`).join(", ")}]`
}

export type ExecuteCall = {
  tool: string
  status: "running" | "completed" | "error" | "interrupted"
  input?: Record<string, unknown>
}

export function executeCalls(value: unknown): ExecuteCall[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((call) => {
    if (!isRecord(call)) return []
    const tool = call.tool
    const status = call.status
    if (
      typeof tool !== "string" ||
      (status !== "running" && status !== "completed" && status !== "error" && status !== "interrupted")
    )
      return []
    return [{ tool, status, input: isRecord(call.input) ? call.input : undefined }]
  })
}

export function executeCallSummary(call: ExecuteCall) {
  const args = primitiveInputSummary(call.input ?? {}).replace(/\s+/g, " ")
  return `${call.tool}${args ? ` ${args}` : ""}`
}

type HttpUrl = { head: string; rest: string }

export function fitExecuteCallSummary(call: ExecuteCall, maxWidth: number) {
  const full = executeCallSummary(call)
  if (!Number.isFinite(maxWidth) || maxWidth <= 0) return full
  let overflow = stringWidth(full) - maxWidth
  if (overflow <= 0) return full

  const entries = primitiveEntries(call.input ?? {}).map(([key, value]) => {
    const raw = String(value).replace(/\s+/g, " ")
    return { label: key.replace(/\s+/g, " "), raw, url: parseHttpUrl(raw) }
  })
  if (!entries.some((entry) => entry.url !== undefined)) return full

  const values = entries.map((entry) => entry.raw)
  const trim = (mode: "url-path" | "other" | "url-host") => {
    entries.forEach((entry, index) => {
      if (overflow <= 0 || (mode === "other") === Boolean(entry.url)) return
      const width = stringWidth(values[index]!)
      const min =
        mode === "url-path"
          ? Math.min(
              width,
              stringWidth(entry.url!.head) + (entry.url!.rest.startsWith("/") ? 2 : entry.url!.rest ? 1 : 0),
            )
          : mode === "other"
            ? width <= 4
              ? width
              : 1
            : 1
      const limit = Math.max(min, width - overflow)
      if (limit >= width) return
      const next = entry.url ? shortenUrl(entry.url, limit) : Locale.truncateWidth(values[index]!, limit)
      values[index] = next
      overflow -= width - stringWidth(next)
    })
  }
  trim("url-path")
  trim("other")
  const urlWidth = entries.reduce((sum, entry, index) => sum + (entry.url ? stringWidth(values[index]!) : 0), 0)
  if (overflow > 0 && overflow < urlWidth) trim("url-host")

  return `${call.tool} [${entries.map((entry, index) => `${entry.label}=${values[index]!}`).join(", ")}]`
}

function parseHttpUrl(value: string): HttpUrl | undefined {
  const trimmed = value.trim()
  const match = trimmed.match(/^(https?:\/\/)([^/?#\\]+)/i)
  if (!match) return
  const parsed = URL.parse(trimmed)
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) return
  const authority = match[2]!
  const at = authority.lastIndexOf("@")
  const head = at === -1 ? `${match[1]!}${authority}` : `${match[1]!}…@${authority.slice(at + 1)}`
  return { head, rest: trimmed.slice(match[0].length) }
}

function shortenUrl(url: HttpUrl, maxWidth: number) {
  const base = `${url.head}${url.rest}`
  if (stringWidth(base) <= maxWidth) return base
  if (!url.rest.startsWith("/")) return Locale.truncateWidth(base, maxWidth)
  const cut = url.rest.search(/[?#]/)
  const pathname = cut === -1 ? url.rest : url.rest.slice(0, cut)
  const segments = pathname.split("/").filter(Boolean)
  if (segments.length < 2) return Locale.truncateWidth(base, maxWidth)
  const compact = `${url.head}/…/${segments.at(-1)!}${pathname.endsWith("/") ? "/" : ""}${cut === -1 ? "" : url.rest.slice(cut)}`
  return stringWidth(compact) <= maxWidth ? compact : Locale.truncateWidth(base, maxWidth)
}

export function webSearchProviderName(provider: unknown) {
  if (typeof provider !== "string" || !provider) return ""
  if (provider === "opencode" || provider === "deepseek") return "DeepSeek"
  return `${provider[0].toUpperCase()}${provider.slice(1)}`
}

export function webSearchProviderLabel(provider: unknown) {
  const name = webSearchProviderName(provider)
  return name ? `网页搜索 (${name})` : "网页搜索"
}

export function toolDisplayMetadata(state: unknown): Record<string, unknown> {
  if (!state || typeof state !== "object" || Array.isArray(state)) return {}
  if (!("status" in state) || state.status === "streaming") return {}
  if (!("metadata" in state) || !state.metadata || typeof state.metadata !== "object") return {}
  if (Array.isArray(state.metadata)) return {}
  return state.metadata as Record<string, unknown>
}

export function toolDisplayContent(state: SessionMessageAssistantTool["state"]) {
  if (state.status === "streaming" || state.status === "running") return []
  return state.content ?? []
}

export function nonEmptyToolContent<T>(content: ReadonlyArray<T> | undefined): [T, ...T[]] | undefined {
  if (!content) return undefined
  const [first, ...rest] = content
  return first === undefined ? undefined : [first, ...rest]
}
import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import { Locale } from "./locale"
import { isRecord } from "./record"
import { stringWidth } from "./string-width"

export type ToolPresentationDiff = Readonly<{
  path?: string
  oldText?: string
  newText?: string
  patch?: string
}>

export type HarnessPresentation = Readonly<{
  callView?: Readonly<{
    title?: string
    locations?: readonly string[]
    diffs?: readonly ToolPresentationDiff[]
  }>
  resultView?: Readonly<{
    card?: string
    title?: string
    diffs?: readonly ToolPresentationDiff[]
    exitCode?: number
  }>
}>

export function toolMetadataCategory(state: unknown): string | undefined {
  const category = toolDisplayMetadata(state).category
  return typeof category === "string" && category.trim() ? category.trim().toLowerCase() : undefined
}

function parsePresentationDiffs(value: unknown): ToolPresentationDiff[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return []
    const path = typeof entry.path === "string" ? entry.path : undefined
    const oldText = typeof entry.oldText === "string" ? entry.oldText : undefined
    const newText = typeof entry.newText === "string" ? entry.newText : undefined
    const patch = typeof entry.patch === "string" ? entry.patch : undefined
    if (!path && oldText === undefined && newText === undefined && !patch) return []
    return [{ path, oldText, newText, patch }]
  })
}

export function toolHarnessPresentationFromMetadata(metadata: Record<string, unknown>): HarnessPresentation | undefined {
  const raw = metadata.harnessPresentation
  if (!isRecord(raw)) return undefined
  const callViewRaw = isRecord(raw.callView) ? raw.callView : undefined
  const resultViewRaw = isRecord(raw.resultView) ? raw.resultView : undefined
  const callView = callViewRaw
    ? {
        title: typeof callViewRaw.title === "string" && callViewRaw.title.trim() ? callViewRaw.title.trim() : undefined,
        locations: Array.isArray(callViewRaw.locations)
          ? callViewRaw.locations.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          : undefined,
        diffs: parsePresentationDiffs(callViewRaw.diffs),
      }
    : undefined
  const resultView = resultViewRaw
    ? {
        card: typeof resultViewRaw.card === "string" ? resultViewRaw.card : undefined,
        title:
          typeof resultViewRaw.title === "string" && resultViewRaw.title.trim()
            ? resultViewRaw.title.trim()
            : undefined,
        diffs: parsePresentationDiffs(resultViewRaw.diffs),
        exitCode: finiteNumber(resultViewRaw.exitCode),
      }
    : undefined
  if (!callView && !resultView) return undefined
  return { callView, resultView }
}

export function toolHarnessPresentation(state: unknown): HarnessPresentation | undefined {
  return toolHarnessPresentationFromMetadata(toolDisplayMetadata(state))
}
