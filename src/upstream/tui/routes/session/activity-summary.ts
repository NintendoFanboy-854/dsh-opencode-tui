import type {
  SessionMessageAssistant,
  SessionMessageAssistantReasoning,
  SessionMessageAssistantTool,
  SessionMessageInfo,
} from "@opencode/client"
import { canonicalToolName, executeCalls, toolHarnessPresentation, toolMetadataCategory } from "../../util/tool-display"
import { visitEntries } from "./anchor-view"
import { instructionPaths, type PartRef, type SessionEntry, type SessionNode } from "./grouping/session"
import { reasoningContent } from "./message-parts"
import { resolvePart } from "./rows"

type Item = {
  message: SessionMessageAssistant
  part: SessionMessageAssistantReasoning | SessionMessageAssistantTool
}

/**
 * Summary for an activity group's subtree; permission-blocked tools are left out.
 * Until something finishes, the label is the first running item's status, e.g. "正在运行命令…".
 */
export function summarizeActivity(
  node: Extract<SessionNode, { type: "group" }>,
  message: (messageID: string) => SessionMessageInfo | undefined,
  pending: readonly PartRef[],
  closed: boolean,
) {
  const entries: SessionEntry[] = []
  visitEntries(node.children, (entry) => entries.push(entry))
  const items = entries.flatMap((entry) => {
    if (entry.type !== "part") return []
    if (pending.some((ref) => ref.messageID === entry.ref.messageID && ref.partID === entry.ref.partID)) return []
    const item = message(entry.ref.messageID)
    if (item?.type !== "assistant") return []
    const part = resolvePart(item, entry.ref.partID)
    return part?.type === "reasoning" || part?.type === "tool" ? [{ entry, message: item, part }] : []
  })
  const files = new Set(
    entries.flatMap((entry) => (entry.type === "message" ? instructionPaths(message(entry.messageID)) : [])),
  )
  const summary = activitySummary(items, files.size, closed)
  const current = items.find((item) => isActive(item, closed))
  return { ...summary, label: summary.label || (current ? busyLabel(current.part) : "") }
}

/** Status for a running item, independent of its details, so it doesn't flicker as they arrive. */
export function busyLabel(part: Item["part"]) {
  if (part.type === "reasoning") return "思考中…"
  const preparing = part.state.status === "streaming"
  const presentation = toolHarnessPresentation(part.state)
  const category = toolMetadataCategory(part.state)
  const title = presentation?.callView?.title
  if (title) return `${preparing ? "正在准备" : "正在执行"} ${title}…`
  if (category === "execute") return preparing ? "正在准备代码…" : "正在运行命令…"
  if (category === "read") return "正在读取文件…"
  if (category === "edit" || category === "delete" || category === "move") return preparing ? "正在准备修改…" : "正在编辑文件…"
  if (category === "search") return "正在搜索文件…"
  if (category === "fetch") return "正在检索网页…"
  const name = canonicalToolName(part.name)
  if (name === "shell") return preparing ? "正在准备命令…" : "正在运行命令…"
  if (name === "execute") return preparing ? "正在准备代码…" : "正在执行代码…"
  if (name === "read") return "正在读取文件…"
  if (name === "edit" || name === "write" || name === "patch") return preparing ? "正在准备修改…" : "正在编辑文件…"
  if (name === "grep" || name === "glob") return "正在搜索文件…"
  if (name === "websearch" || name === "webfetch") return "正在检索网页…"
  return `${preparing ? "正在准备" : "正在调用"} ${name}…`
}

const COUNT_LABELS: Record<string, (count: number) => string> = {
  thought: (count) => `${count} 段思考`,
  read: (count) => `${count} 次读取`,
  edit: (count) => `${count} 次编辑`,
  command: (count) => `${count} 条命令`,
  search: (count) => `${count} 次搜索`,
  tool: (count) => `${count} 次工具调用`,
  instruction: (count) => `${count} 个指令文件`,
}

/**
 * Low verbosity's activity summary in idiomatic Chinese, e.g. "2 段思考，4 次读取，1 次编辑，3 条命令".
 */
export function activitySummary(items: readonly Item[], instructions: number, closed = false) {
  const counts = {
    thought: 0,
    read: 0,
    edit: 0,
    command: 0,
    search: 0,
    tool: 0,
    instruction: instructions,
  }
  items.forEach((item) => {
    if (item.part.type === "reasoning") {
      if (!isActive(item, closed) && reasoningContent(item.part)) counts.thought++
      return
    }
    const name = canonicalToolName(item.part.name)
    if (name === "execute") {
      const calls = executeCalls(
        item.part.state.status === "streaming" ? undefined : item.part.state.metadata?.toolCalls,
      ).filter((call) => call.status !== "running")
      calls.forEach((call) => {
        const sub = canonicalToolName(call.tool)
        if (sub === "read") counts.read++
        else if (sub === "grep" || sub === "glob" || sub === "websearch") counts.search++
        else counts.tool++
      })
      if (calls.length === 0 && !isActive(item, closed)) counts.tool++
      return
    }
    if (isActive(item, closed)) return
    const category = toolMetadataCategory(item.part.state)
    if (category === "read") counts.read++
    else if (category === "search" || category === "fetch") counts.search++
    else if (category === "execute") counts.command++
    else if (category === "edit" || category === "delete" || category === "move") counts.edit++
    else if (name === "shell") counts.command++
    else if (name === "read") counts.read++
    else if (name === "edit" || name === "write" || name === "patch") counts.edit++
    else if (name === "grep" || name === "glob" || name === "websearch") counts.search++
    else counts.tool++
  })
  return {
    label: Object.entries(counts)
      .filter(([, count]) => count > 0)
      .map(([name, count]) => COUNT_LABELS[name]?.(count) ?? `${count} ${name}`)
      .join("，"),
    active: items.some((item) => isActive(item, closed)),
  }
}

function isActive(item: Item, closed: boolean) {
  if (item.part.type === "reasoning")
    return !closed && item.part.time?.completed === undefined && item.message.time.completed === undefined
  return item.part.state.status === "streaming" || item.part.state.status === "running"
}
