import type { PluginInfo } from "@opencode/client"
import { Plugin } from "@opencode/plugin/tui"
import path from "path"
import { createEffect, createMemo, createResource, createSignal, onCleanup, onMount, Show } from "solid-js"
import { DialogErrorDetails } from "../../component/dialog-error-details"
import { Spinner } from "../../component/spinner"
import { usePlugin } from "../../plugin/context"
import { DialogSelect, type DialogSelectOption } from "../../ui/dialog-select"
import { useDialog } from "../../ui/dialog"
import { errorMessage } from "../../util/error"

const id = "opencode.plugins"

type Entry =
  | { readonly key: string; readonly runtime: "server"; readonly internal: boolean; readonly plugin: PluginInfo }
  | {
      readonly key: string
      readonly runtime: "tui"
      readonly internal: boolean
      readonly id?: string
      readonly target: string
      readonly status: "active" | "inactive" | "failed"
      readonly error?: string
    }

export function PluginsDialog(props: { context: Plugin.Context; plugins: ReturnType<typeof usePlugin> }) {
  const dialog = useDialog()
  const [locked, setLocked] = createSignal(false)
  const [checking, setChecking] = createSignal(false)
  const [focused, setFocused] = createSignal<string>()
  const [detail, setDetail] = createSignal<Entry>()
  const [showInternal, setShowInternal] = createSignal(false)
  const [pending, setPending] = createSignal<readonly string[]>([])
  const [server, { refetch, mutate }] = createResource(
    () => props.context.location ?? props.context.data.location.default(),
    (location) => props.context.client.plugin.list({ location }).then((result) => result.data),
  )
  onMount(() => dialog.setSize("large"))
  onCleanup(props.context.data.on("plugin.updated", () => void refetch()))
  const updating = (entry: Entry) =>
    pending().includes(entry.key) ||
    (entry.runtime === "server" && entry.plugin.source.type === "package" && entry.plugin.source.updating === true)
  const updatable = (entry: Entry | undefined) => entry !== undefined && outdated(entry) && !updating(entry)
  const entries = createMemo<Entry[]>(() => {
    const builtins: Entry[] = props.plugins
      .registered()
      .filter((plugin) => plugin.id !== id && plugin.source === "builtin")
      .map((plugin) => ({
        key: `tui:${plugin.id}`,
        runtime: "tui" as const,
        internal: true,
        id: plugin.id,
        target: plugin.id,
        status: plugin.active ? ("active" as const) : ("inactive" as const),
      }))
    const external: Entry[] = props.plugins
      .list()
      .filter((plugin) => plugin.status !== "unsupported")
      .map((plugin) => ({
        key: `tui:${plugin.id ?? plugin.target}`,
        runtime: "tui" as const,
        internal: false,
        id: plugin.id,
        target: plugin.target,
        status: plugin.status,
        error: plugin.status === "failed" ? plugin.error : undefined,
      }))
    // A package without a server part runs nothing there; its TUI part has its own row.
    const serverEntries: Entry[] = (server() ?? [])
      .filter((plugin) => plugin.features.server || plugin.state.status === "failed")
      .map((plugin) => ({
        key: `server:${plugin.id ?? source(plugin, props.context)}`,
        runtime: "server" as const,
        internal: plugin.source.type === "builtin",
        plugin,
      }))
    return [
      ...[...builtins, ...external].sort((a, b) => label(a, props.context).localeCompare(label(b, props.context))),
      ...serverEntries.sort((a, b) => label(a, props.context).localeCompare(label(b, props.context))),
    ]
  })
  const visibleEntries = createMemo(() =>
    entries().filter((entry) => showInternal() || !entry.internal || status(entry) === "failed"),
  )
  createEffect(() => {
    if (visibleEntries().some((entry) => entry.key === focused())) return
    const first = visibleEntries().find((entry) => entry.runtime === "tui") ?? visibleEntries()[0]
    setFocused(first?.key)
  })

  const options = createMemo(() =>
    visibleEntries().map(
      (entry): DialogSelectOption<string> => ({
        title: label(entry, props.context),
        value: entry.key,
        category: entry.runtime === "tui" ? "界面扩展" : "运行时扩展",
        searchText: entry.runtime === "tui" ? entry.target : source(entry.plugin, props.context),
        footer: updating(entry) ? "更新中…" : footer(entry),
        footerColor:
          status(entry) === "failed"
            ? props.context.theme.text.feedback.error.base
            : outdated(entry)
              ? props.context.theme.text.feedback.info.base
              : props.context.theme.text.muted,
        gutter: updating(entry)
          ? (color) => <Spinner color={color} />
          : status(entry) === "failed"
            ? () => <text fg={props.context.theme.text.feedback.error.base}>x</text>
            : undefined,
      }),
    ),
  )
  const focusedEntry = createMemo(() => entries().find((entry) => entry.key === focused()))
  const focusedTui = createMemo(() => {
    const entry = focusedEntry()
    if (entry?.runtime !== "tui" || !entry.id) return
    return entry
  })
  const toggleTitle = createMemo(() => {
    const entry = focusedTui()
    if (!entry) return "切换"
    return props.plugins.registered().find((plugin) => plugin.id === entry.id)?.active ? "停用" : "启用"
  })
  const toggle = (entry: Entry | undefined) => {
    if (locked() || entry?.runtime !== "tui" || !entry.id) return
    const current = props.plugins.registered().find((plugin) => plugin.id === entry.id)
    if (!current) return
    setLocked(true)
    void (current.active ? props.plugins.deactivate(current.id) : props.plugins.activate(current.id))
      .then((ok) => {
        if (ok) return
        props.context.ui.toast.show({ variant: "error", message: `更新插件 ${current.id} 失败` })
      })
      .catch((cause) => {
        props.context.ui.toast.show({
          variant: "error",
          message: errorMessage(cause),
        })
      })
      .finally(() => setLocked(false))
  }
  const update = (entry: Entry | undefined) => {
    if (entry?.runtime !== "server" || entry.plugin.source.type !== "package" || !updatable(entry)) return
    const location = props.context.location ?? props.context.data.location.default()
    setPending((keys) => [...keys, entry.key])
    props.context.client.plugin
      .update({
        location,
        targets: [entry.plugin.source.target],
      })
      .then(() => refetch())
      .catch((cause) => {
        props.context.ui.toast.show({
          variant: "error",
          message: errorMessage(cause),
        })
      })
      .finally(() => setPending((keys) => keys.filter((key) => key !== entry.key)))
  }
  const check = () => {
    if (checking()) return
    setChecking(true)
    props.context.client.plugin
      .check({ location: props.context.location ?? props.context.data.location.default() })
      .then((result) => {
        mutate(result.data)
      })
      .catch((cause) => {
        props.context.ui.toast.show({
          variant: "error",
          message: errorMessage(cause),
        })
      })
      .finally(() => setChecking(false))
  }

  return (
    <box>
      <Show
        when={detail()}
        fallback={
          <DialogSelect
            title="已加载插件"
            options={options()}
            locked={locked()}
            preserveSelection={true}
            bindings={[
              {
                bind: "ctrl+a",
                title: "切换内置插件显示",
                group: "插件",
                run: () => {
                  setShowInternal((value) => !value)
                },
              },
            ]}
            footerHints={[
              ...(pluginError(focusedEntry()) && !focusedTui()
                ? [{ title: "查看错误", label: "enter", group: "primary" as const }]
                : []),
              { title: `${showInternal() ? "隐藏" : "显示"}内置插件`, label: "ctrl+a" },
            ]}
            onMove={(option) => setFocused(option.value)}
            onSelect={(option) => {
              const entry = entries().find((entry) => entry.key === option.value)
              if (
                entry?.runtime === "tui" &&
                entry.id &&
                props.plugins.registered().some((plugin) => plugin.id === entry.id)
              )
                return toggle(entry)
              if (pluginError(entry)) setDetail(entry)
            }}
            actions={[
              {
                title: checking() ? "正在检查更新" : "检查更新",
                command: "dialog.plugins.check",
                selection: "none",
                hidden: !entries().some(
                  (entry) => entry.runtime === "server" && entry.plugin.source.type === "package",
                ),
                disabled: checking(),
                onTrigger: check,
              },
              {
                title: "查看错误",
                command: "dialog.plugins.error",
                hidden: !pluginError(focusedTui()),
                onTrigger: (option) => {
                  const entry = entries().find((entry) => entry.key === option.value)
                  if (pluginError(entry)) setDetail(entry)
                },
              },
              {
                title: toggleTitle(),
                command: "plugins.toggle",
                side: "right",
                hidden: !focusedTui(),
                onTrigger: (option) => toggle(entries().find((entry) => entry.key === option.value)),
              },
              {
                title: "更新",
                command: "dialog.plugins.update",
                side: "right",
                hidden: !updatable(focusedEntry()),
                onTrigger: (option) => update(entries().find((entry) => entry.key === option.value)),
              },
            ]}
          />
        }
      >
        {(entry) => (
          <DialogErrorDetails
            title={`${entry().runtime === "tui" ? "界面" : "运行时"}插件错误`}
            source={pluginSource(entry(), props.context)}
            error={pluginError(entry()) ?? "未知插件错误"}
            diagnosticRef={pluginErrorRef(entry())}
            context={`插件: ${label(entry(), props.context)}\n状态: 异常\n运行层: ${entry().runtime}\n来源: ${pluginSource(entry(), props.context)}`}
            onBack={() => {
              setDetail()
              dialog.setSize("large")
            }}
          />
        )}
      </Show>
    </box>
  )
}

function label(entry: Entry, context: Plugin.Context) {
  if (entry.runtime === "tui") return entry.id ?? entry.target
  return entry.plugin.id ?? source(entry.plugin, context)
}

function pluginSource(entry: Entry, context: Plugin.Context) {
  if (entry.runtime === "tui") return entry.target
  return source(entry.plugin, context)
}

function source(plugin: PluginInfo, context: Plugin.Context) {
  if (plugin.source.type === "package") return plugin.source.target
  if (plugin.source.type === "local") return context.ui.format.path(plugin.source.path)
  return plugin.source.type
}

function isLocal(entry: Entry) {
  if (entry.runtime === "server") return entry.plugin.source.type === "local"
  const target = entry.target
  return target.startsWith("file://") || target.startsWith("./") || target.startsWith("../") || path.isAbsolute(target)
}

function status(entry: Entry) {
  if (entry.runtime === "server") return entry.plugin.state.status
  return entry.status
}

function statusLabel(value: string) {
  if (value === "active") return "已启用"
  if (value === "inactive") return "已停用"
  if (value === "failed") return "异常"
  return value
}

function outdated(entry: Entry) {
  return entry.runtime === "server" && entry.plugin.source.type === "package" && entry.plugin.source.outdated === true
}

function footer(entry: Entry) {
  const details = [
    ...(status(entry) === "active" ? [] : [statusLabel(status(entry))]),
    ...(isLocal(entry) ? ["本地"] : []),
    ...(entry.runtime === "server" && entry.plugin.source.type === "package" && entry.plugin.source.version
      ? [displayVersion(entry.plugin.source.version)]
      : []),
    ...(outdated(entry) ? ["可更新"] : []),
  ]
  return details.length ? details.join("，") : undefined
}

function displayVersion(version: string) {
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(version) ? version.slice(0, 7) : version
}

function pluginError(entry: Entry | undefined) {
  if (entry?.runtime === "server") return entry.plugin.state.status === "failed" ? entry.plugin.state.error : undefined
  return entry?.error
}

function pluginErrorRef(entry: Entry) {
  if (entry.runtime === "server" && entry.plugin.state.status === "failed") return entry.plugin.state.ref
}

function Commands(props: { context: Plugin.Context }) {
  const plugins = usePlugin()
  // Internal diagnostic command only (palette omitted, no /plugins slash registration) so /market (/plugins) in dsh.features is canonical.
  props.context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "plugins.list",
        title: "已加载插件诊断",
        group: "系统",
        run() {
          props.context.ui.dialog.show(() => <PluginsDialog context={props.context} plugins={plugins} />)
        },
      },
    ],
  }))
  return null
}

export default Plugin.define({
  id,
  setup(context) {
    context.ui.slot({ append: "app", render: () => <Commands context={context} /> })
  },
})
