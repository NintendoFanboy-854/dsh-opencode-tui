import type { ModelInfo, SessionMessageAssistant } from "@opencode/client"
import { GoRefusal } from "@opencode/schema/go-refusal"
import { TextAttributes } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import { useData } from "../context/data"
import { Keymap } from "../context/keymap"
import { useLocal } from "../context/local"
import { useLocation } from "../context/location"
import { useRoute } from "../context/route"
import { useTheme } from "../context/theme"
import { SplitBorder } from "../ui/border"
import { Link } from "../ui/link"
import { DIALOG_LIST_INSET, DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { useToast } from "../ui/toast"
import { Locale } from "../util/locale"
import {
  formatDollars,
  formatDay,
  formatReset,
  goActionLabel,
  goWindowName,
  limitScope,
  modelUsage,
  goLimitLink,
  goLimitName,
  refusalReset,
  retryReset,
  servedByConsole,
  usageLevel,
  type ModelUsage,
} from "../util/usage-limits"

/**
 * Workspace model quota limits and current session token statistics.
 */
export function useUsageLimits() {
  const data = useData()
  const location = useLocation()
  const ref = () => location.ref ?? data.location.default()
  const providers = createMemo(() => new Map((data.location.provider.list(ref()) ?? []).map((item) => [item.id, item])))
  const info = () => data.location.usage.limits(ref())
  const usage = (model: ModelInfo) => {
    const value = info()
    return value ? modelUsage(value, model, providers().get(model.providerID)) : undefined
  }
  return {
    info,
    load: (refresh = false) => {
      if (refresh) data.location.usage.invalidate(ref())
      void data.location.usage.sync(ref()).catch(() => undefined)
    },
    models: () => data.location.model.list(ref()) ?? [],
    usage,
    go: () => info()?.go,
    served: (providerID: string) => servedByConsole(providers().get(providerID)),
    fromConsole: (providerID: string) => servedByConsole(providers().get(providerID)),
    unlimited: (model: ModelInfo) =>
      Boolean(info()) &&
      servedByConsole(providers().get(model.providerID)) &&
      !model.cost.every((cost) => cost.input === 0) &&
      usage(model) === undefined,
  }
}

/** How a model's limits read where they are short on space: nothing while there's plenty left. */
export function limitLabel(usage: ModelUsage | undefined, model: ModelInfo) {
  if (!usage) return undefined
  const level = usageLevel(usage, model)
  if (level === "plenty") return undefined
  if (level === "reached") return { text: "已达额度上限", danger: true }
  return { text: `剩余 ${formatDollars(usage.left)}`, danger: level === "out" }
}

/** `/usage`: workspace quota limits or live session token & context statistics. */
export function DialogUsage() {
  const limits = useUsageLimits()
  const data = useData()
  const local = useLocal()
  const route = useRoute()
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  onMount(() => limits.load(true))
  const key = (model: ModelInfo) => `${model.providerID}/${model.id}`
  const rows = createMemo(() =>
    limits
      .models()
      .flatMap((model) => {
        const usage = limits.usage(model)
        return usage ? [{ model, usage, level: usageLevel(usage, model) }] : []
      })
      .toSorted((a, b) => a.model.name.localeCompare(b.model.name)),
  )
  const go = createMemo(() => {
    const value = limits.go()
    if (!value) return []
    return GO_WINDOWS.map(([window, title]) => ({ title, value: `go:${window}`, meter: value[window] }))
  })
  const [active, setActive] = createSignal<string>()
  const selected = () => active() ?? go()[0]?.value ?? (rows()[0] ? key(rows()[0].model) : undefined)
  const resets = () => Math.min(...rows().map((row) => row.usage.resetsAt))

  const sessionStats = createMemo(() => {
    const activeSessionID = route.data.type === "session" ? route.data.sessionID : undefined
    const targetSessions = activeSessionID
      ? [activeSessionID]
      : data.session.list().map((item) => item.id)
    let input = 0
    let output = 0
    let reasoning = 0
    let cacheRead = 0
    let cacheWrite = 0
    let turns = 0
    let latestContext = 0
    for (const sid of targetSessions) {
      const messages = data.session.message.list(sid)
      for (const msg of messages) {
        if (msg.type !== "assistant" || !msg.tokens) continue
        turns++
        input += msg.tokens.input
        output += msg.tokens.output
        reasoning += msg.tokens.reasoning
        cacheRead += msg.tokens.cache.read
        cacheWrite += msg.tokens.cache.write
        const stepTotal =
          msg.tokens.input +
          msg.tokens.output +
          msg.tokens.reasoning +
          msg.tokens.cache.read +
          msg.tokens.cache.write
        if (activeSessionID && stepTotal > 0) latestContext = stepTotal
      }
    }
    const selectedModel = local.model.current()
    const modelInfo = limits
      .models()
      .find((item) => item.providerID === selectedModel?.providerID && item.id === selectedModel?.modelID)
    return {
      isCurrentSession: Boolean(activeSessionID),
      turns,
      input,
      output,
      reasoning,
      cacheRead,
      cacheWrite,
      total: input + output + reasoning + cacheRead + cacheWrite,
      latestContext,
      modelName: modelInfo?.name ?? local.model.parsed().model,
      contextLimit: modelInfo?.limit.context ?? 0,
    }
  })

  return (
    <Switch>
      <Match when={limits.info()}>
        {(info) => (
          <DialogSelect
            title="用量与上下文统计"
            description={[
              info().workspace.name ? `工作区：${info().workspace.name}` : undefined,
              rows().length > 0 ? `重置时间：${formatReset(resets())}` : undefined,
            ]
              .filter(Boolean)
              .join(" · ")}
            placeholder="搜索模型"
            options={[
              ...go().map((row) => ({
                title: row.title,
                value: row.value,
                category: "订阅额度",
                description: `重置时间：${formatReset(row.meter.resetsAt)}`,
                footer: `已使用 ${Math.round(row.meter.percent)}%`,
                footerColor: row.meter.limited ? theme.text.feedback.error.base : undefined,
              })),
              ...rows().map((row) => ({
                title: row.model.name,
                value: key(row.model),
                category: go().length > 0 ? "模型额度" : undefined,
                footer: selected() === key(row.model) ? `剩余 ${formatDollars(row.usage.left)}` : undefined,
                footerColor:
                  row.level === "out" || row.level === "reached" ? theme.text.feedback.error.base : undefined,
                onSelect: () => dialog.replace(() => <DialogUsageModel model={row.model} />),
              })),
            ]}
            onMove={(option) => setActive(option.value)}
            emptyView={
              <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
                <text fg={theme.text.muted} wrapMode="word">
                  当前模型未设置单独配额限制。
                </text>
              </box>
            }
          />
        )}
      </Match>
      <Match when={limits.info() === null}>
        <DialogLayout header={<DialogHeader title="用量与上下文统计" />}>
          <box gap={1}>
            <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
              {sessionStats().isCurrentSession ? "当前会话 Token 统计" : "已加载会话累计 Token 统计"}
            </text>
            <box>
              <text fg={theme.text.muted}>
                当前模型：<span style={{ fg: theme.text.base }}>{sessionStats().modelName || "未选择"}</span>
                <Show when={sessionStats().contextLimit > 0}>
                  <span> · 上下文窗口 {Locale.number(sessionStats().contextLimit)}</span>
                </Show>
              </text>
              <Show when={sessionStats().latestContext > 0}>
                <text fg={theme.text.muted}>
                  最近一轮上下文：<span style={{ fg: theme.text.base }}>{Locale.number(sessionStats().latestContext)}</span>
                  <Show when={sessionStats().contextLimit > 0}>
                    <span>
                      {" "}
                      ({Math.min(100, Math.round((sessionStats().latestContext / sessionStats().contextLimit) * 100))}%)
                    </span>
                  </Show>
                </text>
              </Show>
            </box>
            <box>
              <text fg={theme.text.muted}>
                输入：<span style={{ fg: theme.text.base }}>{Locale.number(sessionStats().input)}</span> · 输出：
                <span style={{ fg: theme.text.base }}>{Locale.number(sessionStats().output)}</span>
              </text>
              <text fg={theme.text.muted}>
                推理：<span style={{ fg: theme.text.base }}>{Locale.number(sessionStats().reasoning)}</span> · 缓存读取：
                <span style={{ fg: theme.text.base }}>{Locale.number(sessionStats().cacheRead)}</span>
              </text>
              <text fg={theme.text.muted}>
                缓存写入：<span style={{ fg: theme.text.base }}>{Locale.number(sessionStats().cacheWrite)}</span> · 缓存命中率：
                <span style={{ fg: theme.text.base }}>
                  {sessionStats().input + sessionStats().cacheRead + sessionStats().cacheWrite > 0
                    ? `${((sessionStats().cacheRead / (sessionStats().input + sessionStats().cacheRead + sessionStats().cacheWrite)) * 100).toFixed(1)}%`
                    : "暂无"}
                </span>
              </text>
              <text fg={theme.text.muted}>
                累计总计：<span style={{ fg: theme.text.base }}>{Locale.number(sessionStats().total)}</span>（共{" "}
                {sessionStats().turns} 步响应）
              </text>
            </box>
            <text fg={theme.text.muted} wrapMode="word">
              可通过 /account 管理 DeepSeek 账号与第三方提供商 API 密钥。
            </text>
          </box>
        </DialogLayout>
      </Match>
      <Match when={true}>
        <DialogLayout header={<DialogHeader title="用量与上下文统计" />}>
          <text fg={theme.text.muted}>正在加载…</text>
        </DialogLayout>
      </Match>
    </Switch>
  )
}

/** Every limit on one model, the one setting what's left marked. */
export function DialogUsageModel(props: { model: ModelInfo }) {
  const limits = useUsageLimits()
  const theme = useTheme().surface("dialog")
  const usage = () => limits.usage(props.model)
  const short = () => {
    const value = usage()
    if (!value) return false
    const level = usageLevel(value, props.model)
    return level === "out" || level === "reached"
  }
  const workspace = () => limits.info()?.workspace.name

  return (
    <DialogLayout
      header={
        <DialogHeader
          titleView={
            <text fg={theme.text.base}>
              <span style={{ fg: theme.text.muted }}>用量与上下文统计 › </span>
              {props.model.name}
            </text>
          }
        />
      }
    >
      <Show when={usage()} fallback={<text fg={theme.text.muted}>{props.model.name} 未设置额度限制。</text>}>
        {(value) => (
          <box gap={1}>
            <box>
              <text fg={short() ? theme.text.feedback.error.base : theme.text.base} attributes={TextAttributes.BOLD}>
                剩余 {formatDollars(value().left)}
              </text>
              <text fg={theme.text.muted}>重置时间：{formatReset(value().resetsAt)}</text>
            </box>
            <box>
              <text fg={theme.text.muted}>额度明细</text>
              <For each={value().limits}>
                {(item, index) => (
                  <box>
                    <text fg={theme.text.base}>
                      <span
                        style={{
                          fg:
                            index() > 0
                              ? theme.text.muted
                              : value().reached
                                ? theme.text.feedback.error.base
                                : theme.text.feedback.warning.base,
                        }}
                      >
                        {index() === 0 ? "•" : "-"}{" "}
                      </span>
                      已用 {formatDollars(item.spent)} / 总额 {formatDollars(item.budget.limit)}
                    </text>
                    <box paddingLeft={2}>
                      <text fg={theme.text.muted} wrapMode="word">
                        {limitScope(item.budget, workspace())}
                      </text>
                    </box>
                  </box>
                )}
              </For>
            </box>
          </box>
        )}
      </Show>
    </DialogLayout>
  )
}

const GO_WINDOWS = [
  ["rolling", "5 小时滚动窗口"],
  ["weekly", "每周额度"],
  ["monthly", "每月额度"],
] as const

const warned = new Set<string>()

/** Reloads limits as the session's turns end, and warns once as the selected model runs low and once at its limit. */
export function useUsageAlerts(sessionID: () => string) {
  const data = useData()
  const local = useLocal()
  const toast = useToast()
  const keymap = Keymap.use()
  const limits = useUsageLimits()
  onCleanup(
    data.on("session.execution.succeeded", (event) => {
      if (event.data.sessionID === sessionID() && limits.info()) limits.load(true)
    }),
  )
  createEffect(() => {
    const selected = local.model.current()
    const model = limits
      .models()
      .find((item) => item.providerID === selected?.providerID && item.id === selected?.modelID)
    const usage = model && limits.usage(model)
    if (!model || !usage) return
    const level = usageLevel(usage, model)
    if (level === "plenty") return
    const key = `${model.providerID}/${model.id}:${level === "reached" ? "reached" : "low"}`
    if (warned.has(key)) return
    warned.add(key)
    if (level === "reached") {
      toast.show({
        title: `${model.name} 已达额度上限`,
        message: `重置时间：${formatReset(usage.resetsAt)}`,
        variant: "error",
        action: { label: "切换模型", run: () => keymap.dispatch("model.list") },
      })
      return
    }
    toast.show({
      title: `${model.name} 剩余额度较低`,
      message: `剩余 ${formatDollars(usage.left)} · 重置时间：${formatReset(usage.resetsAt)}`,
      variant: "warning",
      action: { label: "查看用量", run: () => keymap.dispatch("usage.show") },
    })
  })
}

/** Why a turn stopped at a usage limit or for lack of credits, and how to keep going; nothing for other errors. */
export function useLimitNotice(message: () => SessionMessageAssistant) {
  const limits = useUsageLimits()
  const shortcut = Keymap.useShortcut("model.list")
  return createMemo(() => {
    const value = message()
    const error = value.error
    if (!error) return
    const reset = refusalReset(error) ?? retryReset(error, value.time.completed ?? value.time.created)
    const resets = reset === undefined ? "" : `将于 ${formatReset(reset)} 重置。`
    const name =
      limits.models().find((item) => item.providerID === value.model.providerID && item.id === value.model.id)?.name ??
      value.model.id
    const go = goNotice(error, resets, limits.fromConsole(value.model.providerID))
    if (go) return { ...go, key: shortcut() ?? "/models" }
    if (error.type === "provider.go-limit")
      return {
        title: `${[goLimitName(error), "已达额度上限"].filter(Boolean).join(" ")}`,
        body: `${resets}请切换其他可用模型：`,
        key: shortcut() ?? "/models",
        link: { label: "或查看账号额度详情：", href: goLimitLink(error) },
      }
    if (error.type === "provider.model-budget-limit")
      return { title: `${name} 已达用量上限`, body: `${resets}请切换模型：`, key: shortcut() ?? "/models" }
    if (error.type === "provider.budget-limit")
      return {
        title: "已达工作区用量上限",
        body: `${resets}当前付费模型已暂停，请切换其他可用模型：`,
        key: shortcut() ?? "/models",
      }
    if (error.status === 402 && limits.served(value.model.providerID))
      return {
        title: `${limits.info()?.workspace.name ?? "当前工作区"} 余额不足`,
        body: "付费模型已暂停，请通过 /account 检查密钥配置或充值后重试。",
      }
    return undefined
  })
}

function goNotice(error: NonNullable<SessionMessageAssistant["error"]>, resets: string, fromConsole: boolean) {
  if (error.type === "provider.go-active")
    return { title: "订阅额度已激活", body: "可通过以下命令切换至订阅模型：" }
  const funding = error.status === 402 && fromConsole
  if (!funding && error.type !== "provider.go-limit" && error.type !== "provider.go-access") return
  const refusal = GoRefusal.decode(error.response?.body)
  if (!refusal) return
  const plan = GoRefusal.planName(refusal.product)
  const links = [refusal.action, refusal.secondary].flatMap((action) =>
    action ? [{ label: `${goActionLabel(action.kind, plan)}：`, href: action.url }] : [],
  )
  const admin = (text: string) => (links.length > 0 ? "" : `${text}`)
  if (funding) {
    if (refusal.source === undefined || (links.length === 0 && refusal.workspace === undefined)) return
    const title = refusal.source === "go_balance" ? "订阅额度已用完" : "账户余额不足"
    const empty = refusal.source === "go_balance" ? "当前余额已耗尽。" : ""
    return {
      title,
      body: `${empty}${admin("请联系管理员补充额度。")}可切换其他模型：`,
      links,
    }
  }
  if (error.type === "provider.go-limit") {
    const title = `${plan} ${[goWindowName(refusal.limitName), "额度已达上限"].filter(Boolean).join(" ")}`
    if (links.length === 0 && refusal.workspace === undefined) return
    return {
      title,
      body: `${resets}${admin("管理员可开启余额抵扣。")}可切换其他模型：`,
      links,
    }
  }
  if (links.length === 0) return
  const body = (text: string) => ({ body: `${text} 可切换其他模型：`, links })
  if (refusal.reason === "ended")
    return { title: `${plan} 订阅已结束`, ...body("你的会话与本地配置均保持不变。") }
  if (refusal.reason === "paused")
    return refusal.resumesAt === undefined
      ? { title: `${plan} 订阅已暂停`, ...body("暂停期结束后将自动恢复。") }
      : {
          title: `${plan} 订阅已暂停至 ${formatDay(refusal.resumesAt)}`,
          ...body("届时将自动恢复。"),
        }
  if (refusal.reason === "lapsed")
    return {
      title: `${plan} 等待续费`,
      ...body(refusal.action?.kind === "pay" ? "完成续费后即可恢复使用。" : "更新支付方式后即可恢复使用。"),
    }
  return undefined
}

export function UsageLimitNotice(props: {
  notice: {
    title: string
    body: string
    key?: string
    link?: { label: string; href: string }
    links?: ReadonlyArray<{ label: string; href: string }>
  }
}) {
  const theme = useTheme()
  return (
    <box
      marginLeft={2}
      border={["left"]}
      customBorderChars={SplitBorder.customBorderChars}
      borderColor={theme.border.base}
      paddingLeft={1}
      paddingTop={1}
      paddingBottom={1}
    >
      <text fg={theme.text.base}>{props.notice.title}</text>
      <text fg={theme.text.muted} wrapMode="word">
        {props.notice.body}
        <Show when={props.notice.key}>
          {(key) => (
            <>
              {" "}
              <span style={{ fg: theme.text.base }}>{key()}</span> 继续。
            </>
          )}
        </Show>
      </text>
      <Show when={props.notice.link}>
        {(link) => (
          <box paddingTop={1}>
            <text fg={theme.text.muted} wrapMode="word">
              {link().label}
            </text>
            <Link href={link().href} fg={theme.text.base} />
          </box>
        )}
      </Show>
      <Show when={props.notice.links?.length}>
        <box paddingTop={1}>
          <For each={props.notice.links}>
            {(link, index) => (
              <box paddingTop={index() > 0 ? 1 : 0}>
                <text fg={theme.text.muted} wrapMode="word">
                  {link.label}
                </text>
                <Link href={link.href} fg={theme.text.base} />
              </box>
            )}
          </For>
        </box>
      </Show>
    </box>
  )
}
