import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { useNewDesigns } from "../config"
import { useClipboard } from "../context/clipboard"
import { useData } from "../context/data"
import { Keymap } from "../context/keymap"
import { useLocal } from "../context/local"
import { useLocation } from "../context/location"
import { useRoute } from "../context/route"
import { useTuiApp, useTuiPaths } from "../context/runtime"
import { useTheme } from "../context/theme"
import { builtins } from "../plugin/builtins"
import { tryUsePlugin } from "../plugin/context"
import { abbreviateHome } from "../runtime"
import { DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { useToast } from "../ui/toast"
import { Locale } from "../util/locale"
import { stringWidth } from "../util/string-width"
import { describeOS, describeTerminal } from "../util/system"

const AGENT_MODE_LABELS: Record<string, string> = {
  "workspace-write": "工作区写入",
  build: "工作区写入",
  plan: "计划模式",
  "danger-full-access": "完全访问",
  "read-only": "只读",
  auto: "自动",
  custom: "自定义",
  general: "通用执行子代理",
  explore: "代码探索子代理",
}

function formatAgentMode(id: string | undefined): string {
  if (!id) return "工作区写入"
  return AGENT_MODE_LABELS[id] ?? id
}

function formatMcpStatusText(status: { status: string; error?: string }): string {
  if (status.status === "connected") return "已连接"
  if (status.status === "disabled") return "已在配置中禁用"
  if (status.status === "needs_auth") return status.error ? `需要认证授权：${status.error}` : "需要认证授权"
  if (status.status === "failed") return status.error ? `连接异常：${status.error}` : "连接异常"
  return status.status
}

export function DialogStatus() {
  const data = useData()
  const theme = useTheme().surface("dialog")
  const dialog = useDialog()
  const route = useRoute()
  const local = useLocal()
  const location = useLocation()
  const clipboard = useClipboard()
  const toast = useToast()
  const app = useTuiApp()
  const paths = useTuiPaths()
  const plugins = tryUsePlugin()
  const newDesigns = useNewDesigns()
  const [copied, setCopied] = createSignal(false)

  dialog.setSize("large")

  const locRef = createMemo(() => location.ref ?? data.location.default())
  const mcp = createMemo(() => data.location.mcp.server.list(locRef()) ?? [])
  const activePluginsCount = createMemo(() => (plugins ? plugins.registered().filter((item) => item.active).length : builtins.length))

  const workspaceSummary = createMemo(() => {
    const dir = locRef().directory
    const shortDir = abbreviateHome(dir, paths.home)
    const branch = data.location.vcs.info(locRef())?.branch.current
    return branch ? `${shortDir} (${branch})` : shortDir
  })

  const sessionSummary = createMemo(() => {
    const sessionID = route.data.type === "session" ? route.data.sessionID : undefined
    const targetIDs = sessionID ? [sessionID] : []
    let userMessages = 0
    let assistantTurns = 0
    let input = 0
    let output = 0
    let reasoning = 0
    let cacheRead = 0
    for (const sid of targetIDs) {
      for (const msg of data.session.message.list(sid)) {
        if (msg.type === "user") {
          userMessages++
          continue
        }
        if (msg.type === "assistant") {
          assistantTurns++
          if (msg.tokens) {
            input += msg.tokens.input
            output += msg.tokens.output
            reasoning += msg.tokens.reasoning
            cacheRead += msg.tokens.cache.read
          }
        }
      }
    }
    return {
      sessionID,
      userMessages,
      assistantTurns,
      input,
      output,
      reasoning,
      cacheRead,
    }
  })

  const sections = createMemo(() => {
    const model = local.model.current()
    const variant = local.model.variant.current()
    const agent = local.agent.current()
    const sess = sessionSummary()
    const versionStr = app.version.startsWith("v") ? app.version : `v${app.version}`
    return [
      {
        heading: "运行环境",
        rows: [
          { label: "客户端版本", value: `DeepSeek TUI ${versionStr}` },
          { label: "操作系统", value: describeOS() },
          { label: "终端环境", value: describeTerminal() },
          { label: "工作目录", value: workspaceSummary() },
        ],
      },
      {
        heading: "模型与代理",
        rows: [
          { label: "当前模型", value: model ? `${model.providerID}/${model.modelID}` : "未选择" },
          { label: "推理档位", value: variant ?? "默认" },
          { label: "协作模式", value: formatAgentMode(agent?.id) },
        ],
      },
      {
        heading: "当前会话",
        rows: [
          { label: "会话标识", value: sess.sessionID ?? "首页（尚未进入会话）" },
          ...(sess.sessionID
            ? [
                {
                  label: "对话轮次",
                  value: `用户 ${sess.userMessages} 条 · 助手 ${sess.assistantTurns} 条`,
                },
                {
                  label: "累计用量",
                  value: `输入 ${Locale.number(sess.input)} · 输出 ${Locale.number(sess.output)} · 推理 ${Locale.number(sess.reasoning)} · 缓存读取 ${Locale.number(sess.cacheRead)}`,
                },
              ]
            : []),
        ],
      },
    ]
  })

  const buildDiagnosticReport = () => {
    const lines: string[] = []
    for (const section of sections()) {
      lines.push(`[${section.heading}]`)
      for (const row of section.rows) {
        lines.push(`${row.label}: ${row.value}`)
      }
      lines.push("")
    }
    lines.push("[MCP 与扩展服务]")
    lines.push(`已启用界面扩展: ${activePluginsCount()} 个`)
    if (mcp().length === 0) {
      lines.push("MCP 服务: 暂未配置外部 MCP 服务")
    } else {
      for (const item of mcp()) {
        lines.push(`MCP (${item.name}): ${formatMcpStatusText(item.status as { status: string; error?: string })}`)
      }
    }
    return lines.join("\n")
  }

  const copy = () => {
    const text = buildDiagnosticReport()
    void clipboard
      .write(text)
      .then(() => {
        setCopied(true)
        toast.show({ message: "系统状态与诊断信息已复制到剪贴板", variant: "info" })
      })
      .catch(toast.error)
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    enabled: dialog.isTopFrame(),
    commands: [
      { bind: "c", title: "复制诊断信息", group: "弹窗", run: copy },
      { bind: "return", title: "复制诊断信息", group: "弹窗", run: copy },
    ],
  }))

  const copyAction = () => ({
    title: copied() ? "✓ 已复制" : "复制诊断信息",
    key: newDesigns() ? "c" : "enter",
    color: copied() ? theme.text.feedback.success.base : undefined,
    onTrigger: copy,
  })

  const dotColor = (status: string) => {
    if (status === "connected") return theme.text.feedback.success.base
    if (status === "failed") return theme.text.feedback.error.base
    if (status === "needs_auth") return theme.text.feedback.warning.base
    return theme.text.muted
  }

  return (
    <DialogLayout
      header={<DialogHeader title="系统状态与运行诊断" description="查看当前运行环境、模型配置、会话用量与扩展连接状态" />}
      footer={{
        actions: { primary: [copyAction()] },
        get children() {
          if (newDesigns()) return undefined
          return <text fg={theme.text.muted}>按 Enter 或 C 可一键复制完整诊断信息</text>
        },
      }}
    >
      <box gap={1}>
        <For each={sections()}>
          {(section) => (
            <box>
              <text fg={theme.text.base}>
                <b>{section.heading}</b>
              </text>
              <For each={section.rows}>
                {(entry) => (
                  <box flexDirection="row" gap={1}>
                    <text flexShrink={0} fg={theme.text.muted}>
                      {"  " + entry.label + " ".repeat(Math.max(0, 10 - stringWidth(entry.label)))}
                    </text>
                    <text fg={theme.text.base} wrapMode="word">
                      {entry.value}
                    </text>
                  </box>
                )}
              </For>
            </box>
          )}
        </For>

        <box>
          <text fg={theme.text.base}>
            <b>MCP 与扩展服务</b>
          </text>
          <box flexDirection="row" gap={1}>
            <text flexShrink={0} fg={theme.text.muted}>
              {"  扩展组件  "}
            </text>
            <text fg={theme.text.base}>已启用 {activePluginsCount()} 个界面扩展组件</text>
          </box>
          <Show
            when={mcp().length > 0}
            fallback={
              <box flexDirection="row" gap={1}>
                <text flexShrink={0} fg={theme.text.muted}>
                  {"  MCP 服务  "}
                </text>
                <text fg={theme.text.muted}>暂未配置外部 MCP 服务</text>
              </box>
            }
          >
            <For each={mcp()}>
              {(item) => (
                <box flexDirection="row" gap={1} paddingLeft={2}>
                  <text flexShrink={0} style={{ fg: dotColor(item.status.status) }}>
                    •
                  </text>
                  <text fg={theme.text.base} wrapMode="word">
                    <b>{item.name}</b>{" "}
                    <span style={{ fg: theme.text.muted }}>
                      <Switch fallback={item.status.status}>
                        <Match when={item.status.status === "connected"}>已连接</Match>
                        <Match when={item.status.status === "failed" && item.status}>
                          {(val) => `连接异常：${val().error}`}
                        </Match>
                        <Match when={item.status.status === "disabled"}>已在配置中禁用</Match>
                        <Match when={item.status.status === "needs_auth" && item.status}>
                          {(val) => `需要认证授权：${val().error}`}
                        </Match>
                      </Switch>
                    </span>
                  </text>
                </box>
              )}
            </For>
          </Show>
        </box>
      </box>
    </DialogLayout>
  )
}
