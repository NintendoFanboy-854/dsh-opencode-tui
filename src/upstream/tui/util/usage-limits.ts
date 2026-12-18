import type { UsageLimitsBudget, UsageLimitsInfo } from "@opencode/client"
import type { GoRefusal } from "@opencode/schema/go-refusal"

export type LimitedModel = {
  readonly id: string
  readonly providerID: string
  readonly cost: ReadonlyArray<{ readonly input: number }>
  readonly limit: { readonly context: number }
}

export type LimitedProvider = { readonly id: string; readonly integrationID?: string }

export type ModelLimit = {
  readonly budget: UsageLimitsBudget
  readonly spent: number
  readonly left: number
}

export type ModelUsage = {
  readonly left: number
  readonly reached: boolean
  readonly resetsAt: number
  readonly limits: readonly ModelLimit[]
}

export type UsageLevel = "plenty" | "low" | "out" | "reached"

export function servedByConsole(provider: LimitedProvider | undefined) {
  return provider?.integrationID === "deepseek-account" || provider?.integrationID === "deepseek"
}

export function modelUsage(
  info: UsageLimitsInfo,
  model: LimitedModel,
  provider: LimitedProvider | undefined,
): ModelUsage | undefined {
  if (model.cost.length > 0 && model.cost.every((cost) => cost.input === 0)) return undefined
  const limits = info.budgets
    .flatMap((budget): ModelLimit[] => {
      if (budget.coverage === "all") return servedByConsole(provider) ? [limit(budget, budget.spent)] : []
      const entry = budget.models.find((item) => item.providerID === model.providerID && item.modelID === model.id)
      if (!entry) return []
      return [limit(budget, budget.per === "model" ? (entry.spent ?? 0) : budget.spent)]
    })
    .toSorted((a, b) => a.left - b.left)
  const binding = limits[0]
  if (!binding) return undefined
  return {
    left: binding.left,
    reached: limits.some((item) => item.spent >= item.budget.limit),
    resetsAt: Math.min(...limits.map((item) => item.budget.resetsAt)),
    limits,
  }
}

export function usageLevel(usage: ModelUsage, model: LimitedModel): UsageLevel {
  if (usage.reached || usage.left <= 0) return "reached"
  const request = (model.limit.context / 1_000_000) * (model.cost[0]?.input ?? 0)
  if (usage.left < request) return "out"
  if (usage.left < request * 3) return "low"
  return "plenty"
}

export function formatDollars(value: number) {
  if (value > 0 && value < 0.01) return "<$0.01"
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value)
}

export function formatReset(at: number) {
  const date = new Date(at)
  const time = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }).replace(/\u202f/g, " ")
  if (date.toDateString() === new Date().toDateString()) return `今日 ${time}`
  const day = date.toLocaleDateString("zh-CN", { month: "short", day: "numeric" })
  return date.getHours() === 0 && date.getMinutes() === 0 ? day : `${day} ${time}`
}

export function formatDay(at: number) {
  return new Date(at).toLocaleDateString("zh-CN", { month: "short", day: "numeric" })
}

export function goWindowName(limitName: string | undefined) {
  if (limitName === "5 hour") return "5 小时周期"
  if (limitName === "weekly") return "每周"
  if (limitName === "monthly") return "每月"
  return limitName
}

export function goActionLabel(kind: GoRefusal.ActionKind, plan = "套餐") {
  return {
    renew: `续订${plan}`,
    pay: "支付下月账单",
    update_payment: "更新支付方式",
    resume: `恢复${plan}`,
    extra_usage: "开启余额抵扣",
    upgrade: "升级套餐额度",
    add_balance: "充值余额",
  }[kind]
}

export function refusalReset(error: { readonly response?: { readonly body: string } } | undefined) {
  const at = Date.parse(/"resetsAt"\s*:\s*"([^"]+)"/.exec(error?.response?.body ?? "")?.[1] ?? "")
  return Number.isNaN(at) ? undefined : at
}

export function retryReset(error: { readonly retryAfterMs?: number } | undefined, base: number) {
  const delay = error?.retryAfterMs
  if (delay === undefined || !Number.isFinite(delay) || delay < 0 || delay > 45 * 86_400_000) return undefined
  const at = base + delay
  return Number.isNaN(new Date(at).getTime()) ? undefined : at
}

export function goLimitName(error: { readonly response?: { readonly body: string } } | undefined) {
  return /"limitName"\s*:\s*"([^"]+)"/.exec(error?.response?.body ?? "")?.[1]
}

export function goLimitLink(_error: { readonly response?: { readonly body: string } } | undefined) {
  return "https://platform.deepseek.com"
}

export function limitScope(budget: UsageLimitsBudget, workspace: string | undefined) {
  const who =
    budget.scope === "each"
      ? "仅限当前账号"
      : budget.shared
        ? `${workspace ?? "当前工作空间"} 全体成员`
        : "当前账号与共享成员"
  if (budget.per === "model") return who
  return `${who} · ${limitModels(budget)}`
}

function limitModels(budget: UsageLimitsBudget) {
  if (budget.coverage === "all") return "全部模型"
  const vendors = budget.vendors.length > 0 ? list(budget.vendors) : undefined
  const price = budget.inputPriceAtLeast === undefined ? undefined : `单价高于 ${formatDollars(budget.inputPriceAtLeast)}/1M`
  if (vendors && price) return `${vendors} 旗下${price}的模型`
  if (vendors) return `${vendors} 全部模型`
  if (price) return `${price}的模型`
  const names = budget.models.map((model) => model.name)
  if (names.length > 3) return `${names.slice(0, 3).join("、")} 等 ${names.length} 个模型`
  return names.join("、")
}

function list(items: readonly string[]) {
  return new Intl.ListFormat("zh-CN", { style: "long", type: "conjunction" }).format(items)
}

function limit(budget: UsageLimitsBudget, spent: number): ModelLimit {
  return { budget, spent, left: Math.max(0, budget.limit - spent) }
}
