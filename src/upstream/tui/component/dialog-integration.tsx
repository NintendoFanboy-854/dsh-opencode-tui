import { ScrollBoxRenderable, TextareaRenderable } from "@opentui/core"
import { useTerminalDimensions } from "../util/terminal-dimensions"
import type {
  ConnectionInfo,
  IntegrationCommandConnectOutput,
  IntegrationInfo,
  IntegrationOauthConnectOutput,
  IntegrationOAuthMethod,
  FormAnswer,
  FormField,
  FormFields,
  FormValue,
  LocationRef,
} from "@opencode/client"
import { openUrl } from "@opencode/util/open"
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useNewDesigns } from "../config"
import { useClipboard } from "../context/clipboard"
import { useData } from "../context/data"
import { useClient } from "../context/client"
import { Keymap } from "../context/keymap"
import { useLocation } from "../context/location"
import { useTheme } from "../context/theme"
import {
  DIALOG_INSET,
  DIALOG_LIST_INSET,
  dialogWidth,
  DialogBleed,
  DialogFooter,
  DialogHeader,
  DialogLayout,
  useDialog,
} from "../ui/dialog"
import { DialogPrompt } from "../ui/dialog-prompt"
import { DialogSelect } from "../ui/dialog-select"
import { Link } from "../ui/link"
import { useToast } from "../ui/toast"
import { errorMessage } from "../util/error"
import { Locale } from "../util/locale"
import {
  formInitialValues,
  formLabel,
  formRows,
  formSelected,
  formToggleMultiselect,
  formValidateValue,
  type FormAnswerField,
} from "../util/form"

const INTEGRATION_PRIORITY: Record<string, number> = {
  "deepseek-account": 0,
  "deepseek-official": 1,
  deepseek: 2,
  openai: 3,
  anthropic: 4,
  "claude-agent": 5,
  google: 6,
  openrouter: 7,
  "github-copilot": 8,
  "google-ai-plan": 9,
}

const INTEGRATION_DISPLAY_NAMES: Record<string, string> = {
  "deepseek-account": "DeepSeek 官方账号",
  "deepseek-official": "DeepSeek 官方 API",
  deepseek: "DeepSeek 官方 API",
  openai: "OpenAI",
  anthropic: "Anthropic (Claude)",
  google: "Google Gemini",
  openrouter: "OpenRouter",
}

const LISTED_UNDER: Record<string, string> = { "claude-agent": "anthropic" }

type ConnectMethod = Exclude<IntegrationInfo["methods"][number], { type: "env" }>
type ConnectChoice = { integration: IntegrationInfo; method: ConnectMethod }
type IntegrationAttempt = IntegrationOauthConnectOutput["data"]
type CommandAttempt = IntegrationCommandConnectOutput["data"]
type OnIntegrationConnected = (integrationID?: string) => void
const CANCELLED = Symbol("cancelled")
const CUSTOM = Symbol("custom")
const OPEN = Symbol("open")
const SUBMIT = Symbol("submit")
const OAUTH_CODE = /[A-Z0-9]{4}-[A-Z0-9]{4,5}/

function formatIntegrationName(integration: Pick<IntegrationInfo, "id" | "name">): string {
  const mapped = INTEGRATION_DISPLAY_NAMES[integration.id]
  if (mapped) return mapped
  return integration.name.replace(/OpenCode(?:\s+Zen|\s+Go|\s+Console)?/gi, "DeepSeek").trim() || integration.id
}

function formatMethodLabel(method: ConnectMethod): string {
  const raw = method.label ?? ""
  if (/ssh|callback|paste/i.test(raw)) return "浏览器登录 / 粘贴远程 SSH 授权回调链接"
  if (method.type === "key") return raw && !/api key/i.test(raw) ? raw : "输入 API 密钥"
  if (method.type === "oauth") return raw || "账号授权登录"
  return raw || "连接服务"
}

export function integrationOptions(list: IntegrationInfo[]) {
  const seenIds = new Set<string>()
  const deduped: IntegrationInfo[] = []
  for (const integration of list) {
    const key = integration.id.trim().toLowerCase()
    if (!key || seenIds.has(key)) continue
    seenIds.add(key)
    deduped.push(integration)
  }
  return deduped
    .filter((integration) => integration.id !== "opencode" && integration.id !== "opencode-go")
    .filter((integration) => !deduped.some((item) => item.id === LISTED_UNDER[integration.id]))
    .toSorted(
      (a, b) =>
        (INTEGRATION_PRIORITY[a.id] ?? 99) - (INTEGRATION_PRIORITY[b.id] ?? 99) ||
        formatIntegrationName(a).localeCompare(formatIntegrationName(b), "zh-CN") ||
        a.id.localeCompare(b.id),
    )
}

export function integrationMembers(integration: IntegrationInfo, list: IntegrationInfo[]) {
  return [integration, ...list.filter((item) => LISTED_UNDER[item.id] === integration.id)]
}

export function connectChoices(members: IntegrationInfo[]): ConnectChoice[] {
  return members
    .flatMap((integration) => connectMethods(integration).map((method) => ({ integration, method })))
    .toSorted((a, b) => Number(a.method.type === "key") - Number(b.method.type === "key"))
}

export function connectMethods(integration: IntegrationInfo): ConnectMethod[] {
  return integration.methods
    .filter((method): method is ConnectMethod => method.type !== "env")
    .toSorted((a, b) => Number(a.type === "key") - Number(b.type === "key"))
}

export function credentialConnections(integration: IntegrationInfo) {
  return integration.connections.filter(
    (connection): connection is Extract<ConnectionInfo, { type: "credential" }> => connection.type === "credential",
  )
}

export function connectionSummary(integration: Pick<IntegrationInfo, "connections">) {
  const connections = integration.connections
  if (connections.length > 1) return `已连接 (${connections.length} 项)`
  const connection = connections[0]
  if (!connection) return ""
  if (connection.type === "env") return `已连接 · 环境变量 $${connection.name}`
  if (connection.method === "oauth") return "已连接 · 官方账号"
  if (connection.method === "key") return "已连接 · API 密钥"
  return "已连接"
}

export function DialogIntegration(
  props: { onConnected?: OnIntegrationConnected; integrationID?: string; autoConnect?: boolean } = {},
) {
  const data = useData()
  const currentLocation = useLocation()
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const location = currentLocation.ref ?? data.location.default()
  const list = createMemo(() => data.location.integration.list(location) ?? [])
  const integrations = createMemo(() =>
    integrationOptions(list()).filter((integration) =>
      props.integrationID === undefined
        ? integration.metadata?.source !== "mcp"
        : integration.id === props.integrationID,
    ),
  )

  createEffect(() => {
    if (!props.autoConnect) return
    const integration = integrations()[0]
    if (!integration) return
    const members = integrationMembers(integration, list())
    const choices = connectChoices(members)
    if (members.some((member) => credentialConnections(member).length)) {
      manageConnections(members, choices, location, dialog, props.onConnected)
      return
    }
    selectMethod(integration, choices, location, dialog, props.onConnected)
  })

  const options = createMemo(() => {
    return integrations().map((integration) => {
      const members = integrationMembers(integration, list())
      const choices = connectChoices(members)
      const credentials = members.flatMap(credentialConnections)
      const connections = members.flatMap((member) => member.connections)
      let category = "外部服务与连接器"
      if (integration.id.startsWith("deepseek")) category = "DeepSeek 官方服务"
      else if (integration.id in INTEGRATION_PRIORITY) category = "主流模型提供商"
      const status = members.map((member) => member.connections[0]?.status).find((status) => status !== undefined)
      const displayName = formatIntegrationName(integration)
      const isConnected = connections.length > 0 && !status
      return {
        title: displayName,
        value: integration.id,
        searchText: [
          integration.id,
          integration.name,
          displayName,
          ...members.slice(1).flatMap((member) => [member.id, member.name, formatIntegrationName(member)]),
        ].join(" "),
        description: choices.length === 0 ? "仅支持环境变量配置" : undefined,
        footer: status ? "需重新登录 →" : isConnected ? connectionSummary({ connections }) || "已连接" : "未连接",
        footerColor: status
          ? theme.text.feedback.warning.base
          : isConnected
            ? theme.text.feedback.success.base
            : theme.text.muted,
        category,
        disabled: choices.length === 0 && credentials.length === 0,
        gutter: isConnected ? () => <text fg={theme.text.feedback.success.base}>✓</text> : undefined,
        onSelect: () => {
          if (credentials.length) return manageConnections(members, choices, location, dialog, props.onConnected)
          return selectMethod(integration, choices, location, dialog, props.onConnected)
        },
      }
    })
  })

  return (
    <DialogSelect
      title="账号登录与 API 密钥"
      description="登录官方账号、配置 API 密钥或连接外部服务（可输入 /balance 查询密钥余额）"
      placeholder="搜索账号或提供商…"
      options={options()}
      emptyView={
        <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
          <text fg={theme.text.muted}>暂无可用的账号或密钥服务</text>
        </box>
      }
      noMatchView={
        <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
          <text fg={theme.text.muted}>未找到匹配的账号或提供商</text>
        </box>
      }
    />
  )
}

function manageConnections(
  members: IntegrationInfo[],
  choices: ConnectChoice[],
  location: LocationRef,
  dialog: ReturnType<typeof useDialog>,
  onConnected?: OnIntegrationConnected,
) {
  dialog.replace(() => {
    const data = useData()
    const client = useClient()
    const toast = useToast()
    const theme = useTheme().surface("dialog")
    const shortcuts = Keymap.useShortcuts()
    const [deleting, setDeleting] = createSignal<string>()
    const integration = members[0]
    const displayName = formatIntegrationName(integration)
    const current = createMemo(() => {
      const list = data.location.integration.list(location) ?? []
      return members.map((member) => list.find((item) => item.id === member.id) ?? member)
    })
    const credentials = createMemo(() =>
      current().flatMap((member) => credentialConnections(member).map((connection) => ({ member, connection }))),
    )
    const active = createMemo(() =>
      current().flatMap((member) =>
        credentialConnections(member)
          .slice(0, 1)
          .map((connection) => connection.id),
      ),
    )
    const identity = (id: string | undefined) =>
      credentials().find((item) => item.connection.id === id)?.connection.experimental?.identity
    const adding = createMemo(
      () => choices.length > 0 && !credentials().some((item) => item.connection.experimental?.identity),
    )
    const [selected, setSelected] = createSignal(adding() ? "add" : credentials()[0]?.connection.id)

    return (
      <DialogSelect
        title={`${displayName} · 已连接`}
        placeholder="筛选账号或密钥…"
        focusCurrent={false}
        preserveSelection
        onMove={(option) => {
          setSelected(option.value)
          setDeleting(undefined)
        }}
        options={[
          ...(adding()
            ? [
                {
                  title: "新增账号或更新 API 密钥",
                  value: "add",
                  onSelect: () => selectMethod(integration, choices, location, dialog, onConnected),
                },
              ]
            : []),
          ...credentials()
            .toSorted(
              (a, b) =>
                a.connection.label.localeCompare(b.connection.label) || a.connection.id.localeCompare(b.connection.id),
            )
            .map(({ member, connection }) => {
              const confirming = deleting() === connection.id
              return {
                title: confirming
                  ? connection.experimental?.identity
                    ? `再次按 ${shortcuts.get("dialog.integration.delete") ?? "Ctrl+D"} 确认退出并断开连接 (${connection.experimental.identity})`
                    : `再次按 ${shortcuts.get("dialog.integration.delete") ?? "Ctrl+D"} 确认断开连接`
                  : connection.label,
                value: connection.id,
                footer: connection.status ? "需重新登录 →" : "已连接",
                footerColor: connection.status ? theme.text.feedback.warning.base : theme.text.feedback.success.base,
                category: "已连接凭证",
                current: active().includes(connection.id),
                bg: confirming ? theme.background.action.destructive.focused : undefined,
                fg: confirming ? theme.text.action.destructive.focused : undefined,
                onSelect: () => {
                  if (connection.status?.url) return void openUrl(connection.status.url).catch(toast.error)
                  if (connection.status)
                    return selectMethod(
                      integration,
                      choices.filter((choice) => choice.integration.id === member.id),
                      location,
                      dialog,
                      onConnected,
                    )
                  if (active().includes(connection.id)) return
                  void client.api.credential.activate({ credentialID: connection.id }).catch(toast.error)
                },
              }
            }),
        ]}
        actions={[
          {
            command: "dialog.integration.rename",
            title: "重命名",
            hidden: selected() === "add" || identity(selected()) !== undefined,
            disabled: (option) => !option || option.value === "add" || identity(option.value) !== undefined,
            onTrigger: (option) => {
              dialog.replace(() => (
                <DialogPrompt
                  title="重命名账号或密钥"
                  placeholder="输入显示名称…"
                  submitLabel="保存"
                  value={credentials().find((item) => item.connection.id === option.value)?.connection.label}
                  onConfirm={(value) => {
                    const label = value.trim()
                    if (!label) return
                    void client.api.credential
                      .update({ credentialID: option.value, label })
                      .then(() => manageConnections(members, choices, location, dialog, onConnected))
                      .catch(toast.error)
                  }}
                />
              ))
            },
          },
          {
            command: "dialog.integration.delete",
            title: "断开连接",
            hidden: selected() === "add",
            disabled: (option) => !option || option.value === "add",
            onTrigger: (option) => {
              if (deleting() !== option.value) return setDeleting(option.value)
              const final = credentials().length === 1
              const signedOut = identity(option.value)
              void client.api.credential
                .remove({ credentialID: option.value })
                .then(() => {
                  setDeleting(undefined)
                  if (!final) return
                  toast.show({
                    variant: "success",
                    message: signedOut ? `已退出登录：${signedOut}` : `已断开连接：${displayName}`,
                  })
                  dialog.clear()
                })
                .catch((error) => {
                  setDeleting(undefined)
                  toast.error(error)
                })
            },
          },
        ]}
      />
    )
  })
}

function selectMethod(
  integration: IntegrationInfo,
  choices: ConnectChoice[],
  location: LocationRef,
  dialog: ReturnType<typeof useDialog>,
  onConnected?: OnIntegrationConnected,
) {
  if (choices.length === 1) return openMethod(choices[0].integration, choices[0].method, location, dialog, onConnected)
  dialog.replace(() => {
    const newDesigns = useNewDesigns()
    return (
      <DialogSelect
        title={`连接 ${formatIntegrationName(integration)}`}
        renderFilter={!newDesigns()}
        options={choices.map((choice) => ({
          title: formatMethodLabel(choice.method),
          value: choice.method.type === "key" ? "key" : choice.method.id,
          onSelect: () => openMethod(choice.integration, choice.method, location, dialog, onConnected),
        }))}
      />
    )
  })
}

function openMethod(
  integration: IntegrationInfo,
  method: ConnectMethod,
  location: LocationRef,
  dialog: ReturnType<typeof useDialog>,
  onConnected?: OnIntegrationConnected,
) {
  if (method.type === "key") {
    void beginKey(integration, method, location, dialog, onConnected)
    return
  }
  if (method.type === "command") {
    dialog.replace(() => (
      <CommandStarting integration={integration} method={method} location={location} onConnected={onConnected} />
    ))
    return
  }
  if (method.type === "external") {
    void beginExternal(integration, method, location, dialog, onConnected)
    return
  }
  void beginOAuth(integration, method, location, dialog, onConnected)
}

async function beginExternal(
  integration: IntegrationInfo,
  method: Extract<ConnectMethod, { type: "external" }>,
  location: LocationRef,
  dialog: ReturnType<typeof useDialog>,
  onConnected?: OnIntegrationConnected,
) {
  const label = formatMethodLabel(method)
  const answer = method.form ? await formAnswer(dialog, label, method.form) : undefined
  if (answer === null) return
  dialog.replace(() => (
    <ExternalStarting
      integration={integration}
      method={method}
      location={location}
      answer={answer}
      onConnected={onConnected}
    />
  ))
}

function ExternalStarting(props: {
  integration: IntegrationInfo
  method: Extract<ConnectMethod, { type: "external" }>
  location: LocationRef
  answer?: FormAnswer
  onConnected?: OnIntegrationConnected
}) {
  const data = useData()
  const dialog = useDialog()
  const client = useClient()
  const toast = useToast()

  onMount(() => {
    void client.api.integration.connect
      .external({
        integrationID: props.integration.id,
        location: locationQuery(props.location),
        methodID: props.method.id,
        ...(props.answer ? { answer: props.answer } : {}),
      })
      .then(() => connected(props.integration, props.location, data, dialog, toast, props.onConnected))
      .catch((cause) => {
        toast.show({ variant: "error", message: errorMessage(cause) })
        dialog.clear()
      })
  })
  return <OAuthView title={formatMethodLabel(props.method)} message="正在连接服务…" />
}

async function beginKey(
  integration: IntegrationInfo,
  method: Extract<ConnectMethod, { type: "key" }>,
  location: LocationRef,
  dialog: ReturnType<typeof useDialog>,
  onConnected?: OnIntegrationConnected,
) {
  const title = `配置 ${formatIntegrationName(integration)} API 密钥`
  const answer = method.form ? await formAnswer(dialog, title, method.form) : undefined
  if (answer === null) return
  dialog.replace(() => (
    <KeyMethod
      integration={integration}
      method={method}
      location={location}
      answer={answer}
      onConnected={onConnected}
    />
  ))
}

function CommandStarting(props: {
  integration: IntegrationInfo
  method: Extract<ConnectMethod, { type: "command" }>
  location: LocationRef
  onConnected?: OnIntegrationConnected
}) {
  const dialog = useDialog()
  const client = useClient()
  const toast = useToast()
  let closed = false
  let handedOff = false

  onMount(() => {
    void client.api.integration.command
      .connect({
        integrationID: props.integration.id,
        methodID: props.method.id,
        location: locationQuery(props.location),
      })
      .then((result) => {
        if (closed) {
          void client.api.integration.command.cancel({
            integrationID: props.integration.id,
            attemptID: result.data.attemptID,
            location: locationQuery(props.location),
          })
          return
        }
        handedOff = true
        dialog.replace(() => (
          <CommandPending
            integration={props.integration}
            title={formatMethodLabel(props.method)}
            attempt={result.data}
            location={props.location}
            onConnected={props.onConnected}
          />
        ))
      })
      .catch((cause) => {
        if (closed) return
        toast.show({ variant: "error", message: errorMessage(cause) })
        dialog.clear()
      })
  })
  onCleanup(() => {
    if (!handedOff) closed = true
  })

  return <CommandView title={formatMethodLabel(props.method)} output="" message="正在启动授权命令…" />
}

function CommandPending(props: {
  integration: IntegrationInfo
  title: string
  attempt: CommandAttempt
  location: LocationRef
  onConnected?: OnIntegrationConnected
}) {
  const data = useData()
  const dialog = useDialog()
  const client = useClient()
  const toast = useToast()
  const [output, setOutput] = createSignal("")
  let timer: ReturnType<typeof setTimeout> | undefined
  let settled = false

  const poll = () => {
    void client.api.integration.command
      .status({
        integrationID: props.integration.id,
        attemptID: props.attempt.attemptID,
        location: locationQuery(props.location),
      })
      .then((result) => {
        const status = result.data
        if (status.status === "pending") {
          setOutput(status.message ?? "")
          timer = setTimeout(poll, 500)
          return
        }
        settled = true
        if (status.status === "complete") {
          void connected(props.integration, props.location, data, dialog, toast, props.onConnected)
          return
        }
        toast.show({
          variant: "error",
          message: status.status === "failed" ? status.message : "授权已过期，请重试",
        })
        dialog.clear()
      })
      .catch((cause) => {
        settled = true
        toast.show({ variant: "error", message: errorMessage(cause) })
        dialog.clear()
      })
  }

  onMount(poll)
  onCleanup(() => {
    if (timer) clearTimeout(timer)
    if (settled) return
    void client.api.integration.command.cancel({
      integrationID: props.integration.id,
      attemptID: props.attempt.attemptID,
      location: locationQuery(props.location),
    })
  })

  return <CommandView title={props.title} output={output()} message="正在等待授权命令完成…" />
}

function CommandView(props: { title: string; output: string; message: string }) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const overlayTheme = useTheme()
  onMount(() => dialog.setSize("large"))
  return (
    <DialogLayout header={<DialogHeader title={props.title} closeLabel="关闭 esc" />}>
      <box gap={1}>
        <DialogBleed>
          <box
            backgroundColor={overlayTheme.background.raised.high}
            paddingLeft={DIALOG_INSET}
            paddingRight={DIALOG_INSET}
            paddingTop={1}
            paddingBottom={1}
          >
            <text fg={overlayTheme.text.base}>{props.output.trim()}</text>
          </box>
        </DialogBleed>
        <text fg={theme.text.muted}>{props.message}</text>
      </box>
    </DialogLayout>
  )
}

function KeyMethod(props: {
  integration: IntegrationInfo
  method: Extract<ConnectMethod, { type: "key" }>
  location: LocationRef
  answer?: FormAnswer
  onConnected?: OnIntegrationConnected
}) {
  const data = useData()
  const dialog = useDialog()
  const client = useClient()
  const toast = useToast()
  const theme = useTheme().surface("dialog")
  const [error, setError] = createSignal<string>()

  return (
    <DialogPrompt
      title={`配置 ${formatIntegrationName(props.integration)} · 输入 API 密钥`}
      placeholder="输入 API 密钥"
      masked={true}
      submitLabel="保存"
      onConfirm={(key) => {
        if (!key.trim()) return
        void client.api.integration.connect
          .key({
            integrationID: props.integration.id,
            location: locationQuery(props.location),
            key: key.trim(),
            ...(props.answer ? { answer: props.answer } : {}),
          })
          .then(() => connected(props.integration, props.location, data, dialog, toast, props.onConnected))
          .catch((cause) => setError(errorMessage(cause)))
      }}
      description={() => (
        <Show when={error()}>{(value) => <text fg={theme.text.feedback.error.base}>{value()}</text>}</Show>
      )}
    />
  )
}

async function beginOAuth(
  integration: IntegrationInfo,
  method: IntegrationOAuthMethod,
  location: LocationRef,
  dialog: ReturnType<typeof useDialog>,
  onConnected?: OnIntegrationConnected,
) {
  const title = `${formatIntegrationName(integration)} · 账号授权登录`
  const answer = method.form ? await formAnswer(dialog, title, method.form) : undefined
  if (answer === null) return
  dialog.replace(() => (
    <OAuthStarting
      integration={integration}
      method={method}
      location={location}
      answer={answer}
      onConnected={onConnected}
    />
  ))
}

function OAuthStarting(props: {
  integration: IntegrationInfo
  method: IntegrationOAuthMethod
  location: LocationRef
  answer?: FormAnswer
  onConnected?: OnIntegrationConnected
}) {
  const dialog = useDialog()
  const client = useClient()
  const toast = useToast()
  const title = () => `${formatIntegrationName(props.integration)} · 账号授权登录`

  onMount(() => {
    void client.api.integration.oauth
      .connect({
        integrationID: props.integration.id,
        location: locationQuery(props.location),
        methodID: props.method.id,
        ...(props.answer ? { answer: props.answer } : {}),
      })
      .then((result) => {
        if (result.data.mode === "code") {
          dialog.replace(() => (
            <OAuthCode
              integration={props.integration}
              title={title()}
              attempt={result.data}
              location={props.location}
              onConnected={props.onConnected}
            />
          ))
          return
        }
        dialog.replace(() => (
          <OAuthAuto
            integration={props.integration}
            title={title()}
            attempt={result.data}
            location={props.location}
            onConnected={props.onConnected}
          />
        ))
      })
      .catch((cause) => {
        toast.show({ variant: "error", message: errorMessage(cause) })
        dialog.clear()
      })
  })

  return <OAuthView title={title()} message="正在初始化登录授权…" />
}

function LinkRows(props: { url: string }) {
  const theme = useTheme().surface("dialog")
  const dimensions = useTerminalDimensions()
  const rows = createMemo(() => {
    const width = Math.min(dialogWidth("medium"), dimensions().width - 2) - DIALOG_INSET * 2
    if (Locale.takeWidth(props.url, width) === props.url) return [props.url]
    const head = props.url.slice(0, width)
    const cut = Math.max(head.lastIndexOf("/"), head.lastIndexOf("?"), head.lastIndexOf("&"))
    const at = cut > 0 && cut < width ? cut + 1 : width
    return [props.url.slice(0, at), Locale.truncateWidth(props.url.slice(at), width)]
  })
  return (
    <box>
      <For each={rows()}>
        {(row) => (
          <Link href={props.url} fg={theme.markdown.link} wrapMode="none">
            {row}
          </Link>
        )}
      </For>
    </box>
  )
}

function OAuthAuto(props: {
  integration: IntegrationInfo
  title: string
  attempt: IntegrationAttempt
  location: LocationRef
  onConnected?: OnIntegrationConnected
}) {
  const data = useData()
  const dialog = useDialog()
  const client = useClient()
  const toast = useToast()
  const clipboard = useClipboard()
  const newDesigns = useNewDesigns()
  const theme = useTheme().surface("dialog")
  let timer: ReturnType<typeof setTimeout> | undefined
  let settled = false

  const open = () => {
    openUrl(props.attempt.url).catch(() =>
      toast.show({
        message: "无法自动打开浏览器，请复制授权链接在本地浏览器中打开。",
        variant: "error",
      }),
    )
  }

  const copy = () => {
    const value = props.attempt.instructions.match(OAUTH_CODE)?.[0] ?? props.attempt.url
    clipboard
      .write(value)
      .then(() => toast.show({ message: "授权链接已复制到剪贴板", variant: "info" }))
      .catch(toast.error)
  }

  const [error, setError] = createSignal<string>()
  const paste = (value: string) => {
    if (!value.trim()) return open()
    setError(undefined)
    void client.api.integration.oauth
      .complete({
        integrationID: props.integration.id,
        attemptID: props.attempt.attemptID,
        location: locationQuery(props.location),
        code: value.trim(),
      })
      .catch((cause) => setError(errorMessage(cause)))
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    enabled: !props.attempt.paste,
    commands: [
      { bind: newDesigns() ? "return" : "o", title: "打开授权链接", group: "对话框", run: open },
      { bind: "c", title: "复制授权链接", group: "对话框", run: copy },
    ],
  }))

  const poll = () => {
    void client.api.integration.oauth
      .status({
        integrationID: props.integration.id,
        attemptID: props.attempt.attemptID,
        location: locationQuery(props.location),
      })
      .then((result) => {
        const status = result.data
        if (status.status === "pending") {
          timer = setTimeout(poll, 500)
          return
        }
        settled = true
        if (status.status === "complete") {
          void connected(props.integration, props.location, data, dialog, toast, props.onConnected)
          return
        }
        toast.show({
          variant: "error",
          message: status.status === "failed" ? status.message : "登录授权已超时，请重新发起",
        })
        dialog.clear()
      })
      .catch((cause) => {
        settled = true
        toast.show({ variant: "error", message: errorMessage(cause) })
        dialog.clear()
      })
  }

  onMount(() => {
    dialog.setFit(true)
    poll()
  })
  onCleanup(() => {
    if (timer) clearTimeout(timer)
    if (settled) return
    void client.api.integration.oauth.cancel({
      integrationID: props.integration.id,
      attemptID: props.attempt.attemptID,
      location: locationQuery(props.location),
    })
  })

  return (
    <Show
      when={props.attempt.paste}
      fallback={
        <OAuthView
          title={props.title}
          url={props.attempt.url}
          instructions={props.attempt.instructions}
          notice={props.attempt.notice}
          message="正在等待浏览器授权完成…"
          onCopy={copy}
          onOpen={open}
        />
      }
    >
      <DialogPrompt
        title={props.title}
        placeholder="粘贴远程 SSH 授权回调链接"
        submitLabel="保存"
        onConfirm={paste}
        actions={[
          {
            title: "复制授权链接",
            command: "dialog.integration.copy",
            commandTitle: "复制授权链接",
            onTrigger: copy,
          },
        ]}
        description={() => (
          <box gap={1}>
            <text fg={theme.text.muted}>{props.attempt.instructions}</text>
            <Show when={props.attempt.notice}>
              {(notice) => <text fg={theme.text.muted}>{notice()}</text>}
            </Show>
            <LinkRows url={props.attempt.url} />
            <text fg={theme.text.muted}>
              等待浏览器完成授权… 直接按 Enter 可打开授权页面；若处于远程 SSH 环境，请将浏览器跳转后的回调链接粘贴到上方输入框并按 Enter 保存。
            </text>
            <Show when={error()}>{(value) => <text fg={theme.text.feedback.error.base}>{value()}</text>}</Show>
          </box>
        )}
      />
    </Show>
  )
}

function OAuthCode(props: {
  integration: IntegrationInfo
  title: string
  attempt: IntegrationAttempt
  location: LocationRef
  onConnected?: OnIntegrationConnected
}) {
  const data = useData()
  const dialog = useDialog()
  const client = useClient()
  const toast = useToast()
  const theme = useTheme().surface("dialog")
  const [error, setError] = createSignal<string>()
  let settled = false

  onMount(() => dialog.setFit(true))

  onCleanup(() => {
    if (settled) return
    void client.api.integration.oauth.cancel({
      integrationID: props.integration.id,
      attemptID: props.attempt.attemptID,
      location: locationQuery(props.location),
    })
  })

  return (
    <DialogPrompt
      title={props.title}
      placeholder="输入授权验证码"
      submitLabel="保存"
      onConfirm={(code) => {
        if (!code.trim()) return
        void client.api.integration.oauth
          .complete({
            integrationID: props.integration.id,
            attemptID: props.attempt.attemptID,
            location: locationQuery(props.location),
            code: code.trim(),
          })
          .then(() => {
            settled = true
            return connected(props.integration, props.location, data, dialog, toast, props.onConnected)
          })
          .catch((cause) => setError(errorMessage(cause)))
      }}
      description={() => (
        <box gap={1}>
          <text fg={theme.text.muted}>{props.attempt.instructions}</text>
          <Show when={props.attempt.notice}>
            {(notice) => <text fg={theme.text.muted}>{notice()}</text>}
          </Show>
          <LinkRows url={props.attempt.url} />
          <Show when={error()}>{(value) => <text fg={theme.text.feedback.error.base}>{value()}</text>}</Show>
        </box>
      )}
    />
  )
}

function OAuthView(props: {
  title: string
  url?: string
  instructions?: string
  notice?: string
  message: string
  onCopy?: () => void
  onOpen?: () => void
}) {
  const theme = useTheme().surface("dialog")
  return (
    <DialogLayout
      header={<DialogHeader title={props.title} />}
      footer={{
        actions: {
          primary: [
            ...(props.onCopy
              ? [
                  {
                    title: props.instructions?.match(OAUTH_CODE) ? "复制验证码" : "复制链接",
                    key: "c",
                    onTrigger: props.onCopy,
                  },
                ]
              : []),
            ...(props.onOpen ? [{ title: "打开链接", key: "enter", onTrigger: props.onOpen }] : []),
          ],
        },
      }}
      legacyFooter={
        <DialogFooter
          actions={{
            secondary: [
              ...(props.onOpen ? [{ title: "打开", key: "o" }] : []),
              ...(props.onCopy ? [{ title: "复制", key: "c" }] : []),
            ],
          }}
        />
      }
    >
      <box gap={1}>
        <Show when={props.url}>
          {(url) => (
            <box gap={1}>
              <LinkRows url={url()} />
              <Show when={props.instructions}>
                {(instructions) => <text fg={theme.text.muted}>{instructions()}</text>}
              </Show>
              <Show when={props.notice}>
                {(notice) => <text fg={theme.text.muted}>{notice()}</text>}
              </Show>
            </box>
          )}
        </Show>
        <text fg={theme.text.muted}>{props.message}</text>
      </box>
    </DialogLayout>
  )
}

async function formAnswer(dialog: ReturnType<typeof useDialog>, title: string, fields: FormFields) {
  const answer: FormAnswer = {}
  for (const field of fields) {
    if (!active(field, answer)) continue
    const value = field.type !== "external" && field.hidden ? field.default : await fieldAnswer(dialog, title, field)
    if (value === CANCELLED) return null
    if (value !== undefined) answer[field.key] = value
  }
  return answer
}

function active(field: FormField, answer: FormAnswer) {
  if (field.type === "external" || !field.when) return true
  return field.when.every((when) => {
    const value = answer[when.key]
    if (value === undefined) return false
    const hit = Array.isArray(value) ? value.includes(String(when.value)) : value === when.value
    return when.op === "eq" ? hit : !hit
  })
}

function fieldAnswer(
  dialog: ReturnType<typeof useDialog>,
  title: string,
  field: FormField,
): Promise<FormValue | undefined | typeof CANCELLED> {
  if (field.type === "external") return externalAnswer(dialog, title, field)
  if (field.type === "multiselect") return multiselectAnswer(dialog, title, field)
  if (field.type === "boolean" || (field.type === "string" && field.options)) {
    return selectAnswer(dialog, title, field)
  }
  return textAnswer(dialog, title, field)
}

async function selectAnswer(
  dialog: ReturnType<typeof useDialog>,
  title: string,
  field: Extract<FormAnswerField, { type: "boolean" | "string" }>,
): Promise<FormValue | undefined | typeof CANCELLED> {
  if (field.type === "string" && field.custom)
    return new Promise((resolve) => {
      dialog.replace(
        () => <StringChoiceField field={field} onSubmit={resolve} />,
        () => resolve(CANCELLED),
      )
    })
  const options =
    field.type === "boolean"
      ? field.default === false
        ? [
            { title: "否", value: false as FormValue },
            { title: "是", value: true as FormValue },
          ]
        : [
            { title: "是", value: true as FormValue },
            { title: "否", value: false as FormValue },
          ]
      : (field.options ?? []).map((option) => ({
          title: option.label,
          value: option.value as FormValue,
          description: option.description,
        }))
  return new Promise<FormValue | undefined | typeof CANCELLED>((resolve) => {
    dialog.replace(
      () => (
        <DialogSelect<FormValue | undefined>
          title={formLabel(field) || title}
          options={[...options, ...(!field.required ? [{ title: "跳过", value: undefined }] : [])]}
          current={field.type === "string" ? field.default : undefined}
          onSelect={(option) => resolve(option.value)}
        />
      ),
      () => resolve(CANCELLED),
    )
  })
}

function StringChoiceField(props: {
  field: Extract<FormAnswerField, { type: "string" }>
  onSubmit: (value: string | undefined) => void
}) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const dimensions = useTerminalDimensions()
  const rows = formRows(props.field)
  const count = rows.length + (props.field.required ? 1 : 2)
  const [store, setStore] = createStore({
    selected: formSelected(props.field, props.field.default),
    editing: false,
    text: formInitialValues([props.field]).custom[props.field.key] ?? "",
    error: "",
  })
  const [textarea, setTextarea] = createSignal<TextareaRenderable>()
  let scroll: ScrollBoxRenderable | undefined
  createEffect(() => {
    const row = scroll?.getChildren()[store.selected]
    if (row) scroll?.scrollChildIntoView(row.id)
  })
  const fg = (index: number) => (store.selected === index ? theme.text.formfield.focused : theme.text.formfield.base)
  const submit = (value: string | undefined) => {
    const invalid = formValidateValue(props.field, value)
    if (invalid) return setStore("error", invalid)
    props.onSubmit(value)
  }
  const select = (index: number) => {
    setStore({ selected: index, error: "" })
    if (index === rows.length) return setStore("editing", true)
    submit(index < rows.length ? String(rows[index].value) : undefined)
  }
  const back = () => setStore({ editing: false, text: textarea()?.plainText ?? store.text, error: "" })
  Keymap.createLayer(() => ({
    mode: "modal",
    enabled: !store.editing,
    commands: [
      {
        id: "dialog.select.prev",
        title: "上一选项",
        group: "表单",
        run: () => setStore("selected", (store.selected + count - 1) % count),
      },
      {
        id: "dialog.select.next",
        title: "下一选项",
        group: "表单",
        run: () => setStore("selected", (store.selected + 1) % count),
      },
      { id: "dialog.select.submit", title: "确认选择", group: "表单", run: () => select(store.selected) },
    ],
  }))
  Keymap.createLayer(() => ({
    mode: "modal",
    priority: 1,
    target: textarea,
    enabled: store.editing,
    commands: [
      {
        id: "dialog.prompt.submit",
        title: "提交回答",
        group: "表单",
        run: () => submit(textarea()?.plainText.trim() || undefined),
      },
      { bind: "escape", title: "返回选项列表", group: "表单", run: back },
    ],
  }))
  return (
    <DialogLayout
      header={<DialogHeader title={formLabel(props.field)} onClose={() => (store.editing ? back() : dialog.clear())} />}
      footer={{
        actions: {
          secondary: store.editing
            ? [
                { title: "确认", key: "enter", onTrigger: () => submit(textarea()?.plainText.trim() || undefined) },
                { title: "返回", key: "esc", onTrigger: back },
              ]
            : [
                { title: "选择", key: "↑/↓" },
                { title: "确认", key: "enter", onTrigger: () => select(store.selected) },
                { title: "关闭", key: "esc", onTrigger: () => dialog.clear() },
              ],
        },
      }}
    >
      <box gap={1}>
        <Show when={props.field.description}>
          {(description) => <text fg={theme.text.muted}>{description()}</text>}
        </Show>
        <scrollbox
          gap={1}
          height={Math.min(
            count + rows.filter((row) => row.description).length,
            Math.max(3, Math.floor(dimensions().height / 2) - 6),
          )}
          scrollbarOptions={{ visible: false }}
          ref={(value: ScrollBoxRenderable) => {
            scroll = value
          }}
        >
          <For each={rows}>
            {(row, index) => (
              <box onMouseUp={() => select(index())}>
                <text fg={fg(index())}>
                  {index() + 1}. {row.label}
                </text>
                <Show when={row.description}>
                  {(description) => (
                    <box paddingLeft={3}>
                      <text fg={theme.text.muted}>{description()}</text>
                    </box>
                  )}
                </Show>
              </box>
            )}
          </For>
          <box flexDirection="row" gap={1} onMouseUp={() => select(rows.length)}>
            <text fg={fg(rows.length)}>{rows.length + 1}.</text>
            <Show
              when={store.editing}
              fallback={<text fg={fg(rows.length)}>{store.text || "输入自定义内容…"}</text>}
            >
              <textarea
                height={1}
                flexGrow={1}
                wrapMode="none"
                initialValue={store.text}
                placeholder={props.field.placeholder ?? "输入自定义内容…"}
                placeholderColor={theme.text.muted}
                textColor={theme.text.formfield.focused}
                focusedTextColor={theme.text.formfield.focused}
                cursorColor={theme.text.formfield.focused}
                ref={(value: TextareaRenderable) => {
                  setTextarea(value)
                  value.traits = { status: "ANSWER" }
                  queueMicrotask(() => {
                    if (value.isDestroyed) return
                    value.focus()
                    value.gotoLineEnd()
                  })
                }}
                onContentChange={() => {
                  const text = textarea()?.plainText ?? ""
                  setStore("text", text)
                  if (store.error && !formValidateValue(props.field, text.trim() || undefined)) setStore("error", "")
                }}
              />
            </Show>
          </box>
          <Show when={!props.field.required}>
            <text fg={fg(rows.length + 1)} onMouseUp={() => select(rows.length + 1)}>
              {rows.length + 2}. 跳过
            </text>
          </Show>
        </scrollbox>
        <Show when={store.error}>{(error) => <text fg={theme.text.feedback.error.base}>{error()}</text>}</Show>
      </box>
    </DialogLayout>
  )
}

function textAnswer(
  dialog: ReturnType<typeof useDialog>,
  title: string,
  field: Extract<FormAnswerField, { type: "string" | "number" | "integer" }>,
  initial = field.default === undefined ? undefined : String(field.default),
): Promise<FormValue | undefined | typeof CANCELLED> {
  return new Promise<FormValue | undefined | typeof CANCELLED>((resolve) => {
    dialog.replace(
      () => {
        const theme = useTheme().surface("dialog")
        const [error, setError] = createSignal<string>()
        return (
          <DialogPrompt
            title={formLabel(field) || title}
            placeholder={field.type === "string" ? field.placeholder : undefined}
            value={initial}
            submitLabel="保存"
            onConfirm={(input) => {
              const text = input.trim()
              const value = text === "" && !field.required ? undefined : field.type === "string" ? text : Number(text)
              const invalid = formValidateValue(field, value)
              if (invalid) {
                setError(invalid)
                return
              }
              resolve(value)
            }}
            description={() => (
              <Show when={field.description || error()}>
                <box gap={1}>
                  <Show when={field.description}>
                    {(description) => <text fg={theme.text.muted}>{description()}</text>}
                  </Show>
                  <Show when={error()}>{(value) => <text fg={theme.text.feedback.error.base}>{value()}</text>}</Show>
                </box>
              </Show>
            )}
          />
        )
      },
      () => resolve(CANCELLED),
    )
  })
}

async function multiselectAnswer(
  dialog: ReturnType<typeof useDialog>,
  title: string,
  field: Extract<FormAnswerField, { type: "multiselect" }>,
): Promise<FormValue | typeof CANCELLED> {
  const selected = field.default ? [...field.default] : []
  while (true) {
    const invalid = formValidateValue(field, selected)
    const choice = await new Promise<string | typeof CUSTOM | typeof SUBMIT | typeof CANCELLED>((resolve) => {
      dialog.replace(
        () => (
          <DialogSelect<string | typeof CUSTOM | typeof SUBMIT>
            title={formLabel(field) || title}
            options={[
              ...field.options.map((option) => ({
                title: `[${selected.includes(option.value) ? "x" : " "}] ${option.label}`,
                value: option.value,
                description: option.description,
                disabled:
                  !selected.includes(option.value) && field.maxItems !== undefined && selected.length >= field.maxItems,
              })),
              ...(field.custom ? [{ title: "输入自定义内容…", value: CUSTOM as typeof CUSTOM }] : []),
              {
                title: "确认继续",
                value: SUBMIT as typeof SUBMIT,
                description: invalid,
                disabled: invalid !== undefined,
              },
            ]}
            onSelect={(option) => resolve(option.value)}
          />
        ),
        () => resolve(CANCELLED),
      )
    })
    if (choice === CANCELLED) return CANCELLED
    if (choice === SUBMIT) return selected
    if (choice === CUSTOM) {
      const value = await customAnswer(dialog, title, field)
      if (value === CANCELLED) return CANCELLED
      if (value && !selected.includes(value)) selected.push(value)
      continue
    }
    selected.splice(0, selected.length, ...formToggleMultiselect(selected, choice))
  }
}

function customAnswer(
  dialog: ReturnType<typeof useDialog>,
  title: string,
  field: Extract<FormAnswerField, { type: "multiselect" }>,
): Promise<string | typeof CANCELLED> {
  return new Promise<string | typeof CANCELLED>((resolve) => {
    dialog.replace(
      () => (
        <DialogPrompt
          title={formLabel(field) || title}
          placeholder="输入自定义内容…"
          onConfirm={(value) => {
            if (value) resolve(value)
          }}
        />
      ),
      () => resolve(CANCELLED),
    )
  })
}

async function externalAnswer(
  dialog: ReturnType<typeof useDialog>,
  title: string,
  field: Extract<FormField, { type: "external" }>,
): Promise<true | typeof CANCELLED> {
  let opened = false
  while (true) {
    const choice = await new Promise<true | typeof OPEN | typeof CANCELLED>((resolve) => {
      dialog.replace(
        () => (
          <DialogSelect<true | typeof OPEN>
            title={formLabel(field) || title}
            options={[
              { title: opened ? "重新打开链接" : "打开链接", value: OPEN as typeof OPEN, description: field.url },
              { title: "已完成操作", value: true as const, description: field.description, disabled: !opened },
            ]}
            onSelect={(option) => resolve(option.value)}
          />
        ),
        () => resolve(CANCELLED),
      )
    })
    if (choice === CANCELLED) return CANCELLED
    if (choice === true) return true
    const result = await new Promise<boolean | typeof CANCELLED>((resolve) => {
      dialog.replace(
        () => <OAuthView title={formLabel(field) || title} message="正在打开链接…" />,
        () => resolve(CANCELLED),
      )
      void openUrl(field.url).then(
        () => resolve(true),
        () => resolve(false),
      )
    })
    if (result === CANCELLED) return CANCELLED
    opened ||= result
  }
}

async function connected(
  integration: IntegrationInfo,
  location: LocationRef,
  data: ReturnType<typeof useData>,
  dialog: ReturnType<typeof useDialog>,
  toast: ReturnType<typeof useToast>,
  onConnected?: OnIntegrationConnected,
) {
  data.location.integration.invalidate(location)
  data.location.model.invalidate(location)
  data.location.provider.invalidate(location)
  await Promise.all([
    data.location.integration.sync(location),
    data.location.model.sync(location),
    data.location.provider.sync(location),
  ])
  const displayName = formatIntegrationName(integration)
  const before = new Set(credentialConnections(integration).map((connection) => connection.id))
  const updated = data.location.integration.list(location)?.find((item) => item.id === integration.id)
  const added = updated && credentialConnections(updated).find((connection) => !before.has(connection.id))
  const who = added && !added.label.startsWith(integration.name) ? ` (${added.label})` : ""
  toast.show({ variant: "success", message: `已连接 ${displayName}${who}` })
  if (onConnected) {
    onConnected(
      (data.location.provider.list(location) ?? []).some(
        (provider) => provider.integrationID === integration.id || provider.id === integration.id,
      )
        ? integration.id
        : undefined,
    )
    return
  }
  dialog.clear()
}

function locationQuery(location: LocationRef) {
  return { directory: location.directory }
}
