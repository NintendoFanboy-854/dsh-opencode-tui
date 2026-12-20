import { Keymap } from "../context/keymap"
import { useNewDesigns } from "../config"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout, useDialog, type DialogContext } from "./dialog"
import { DialogSelect, DialogSelectChoice } from "./dialog-select"
import { createStore } from "solid-js/store"
import { createMemo, createSignal, For, Show } from "solid-js"

export type ExportFormat = "markdown" | "json"
export type ExportLocation = "project" | "temp"

export type DialogExportOptionsProps = {
  defaultThinking: boolean
  onConfirm?: (options: {
    action: "copy" | "export"
    format: ExportFormat
    location?: ExportLocation
    thinking: boolean
    tools: boolean
    sanitize: boolean
  }) => void
  onCancel?: () => void
}

type Active = ExportFormat | "thinking" | "tools" | "sanitize" | "copy" | "export"

export function DialogExportOptions(props: DialogExportOptionsProps) {
  const newDesigns = useNewDesigns()
  return (
    <Show when={newDesigns()} fallback={<LegacyDialogExportOptions {...props} />}>
      <DialogExportOptionsList {...props} />
    </Show>
  )
}

type Row = "format" | "location" | "thinking" | "tools" | "sanitize"

function DialogExportOptionsList(props: DialogExportOptionsProps) {
  const [store, setStore] = createStore({
    format: "markdown" as ExportFormat,
    location: "project" as ExportLocation,
    thinking: props.defaultThinking,
    tools: true,
    sanitize: false,
  })
  const [selected, setSelected] = createSignal<Row>("format")

  const confirm = (action: "copy" | "export") =>
    props.onConfirm?.({
      action,
      format: store.format,
      location: store.location,
      thinking: store.thinking,
      tools: store.tools,
      sanitize: store.sanitize,
    })

  const change = (row: Row) => {
    if (row === "format") return setStore("format", store.format === "markdown" ? "json" : "markdown")
    if (row === "location") return setStore("location", store.location === "project" ? "temp" : "project")
    setStore(row, !store[row])
  }

  const include = (value: boolean) => (value ? "包含" : "不包含")
  const locationLabel = (value: ExportLocation) => (value === "project" ? "项目目录" : "临时目录")
  const options = createMemo(() => [
    {
      title: "导出格式",
      value: "format" as Row,
      onSelect: () => change("format"),
      footerOverhang: 2,
      footer: <DialogSelectChoice value={store.format === "markdown" ? "Markdown" : "JSON"} active={selected() === "format"} />,
    },
    {
      title: "保存位置",
      value: "location" as Row,
      onSelect: () => change("location"),
      footerOverhang: 2,
      footer: <DialogSelectChoice value={locationLabel(store.location)} active={selected() === "location"} />,
    },
    ...(store.format === "markdown"
      ? [
          {
            title: "思考推理过程",
            value: "thinking" as Row,
            onSelect: () => change("thinking"),
            category: "导出选项",
            footerOverhang: 2,
            footer: <DialogSelectChoice value={include(store.thinking)} active={selected() === "thinking"} />,
          },
          {
            title: "工具调用记录",
            value: "tools" as Row,
            onSelect: () => change("tools"),
            category: "导出选项",
            footerOverhang: 2,
            footer: <DialogSelectChoice value={include(store.tools)} active={selected() === "tools"} />,
          },
        ]
      : [
          {
            title: "脱敏敏感字段",
            value: "sanitize" as Row,
            onSelect: () => change("sanitize"),
            category: "导出选项",
            footerOverhang: 2,
            footer: <DialogSelectChoice value={store.sanitize ? "开启" : "关闭"} active={selected() === "sanitize"} />,
          },
        ]),
  ])

  return (
    <DialogSelect
      title="导出会话记录"
      renderFilter={false}
      options={options()}
      onMove={(option) => setSelected(option.value)}
      actions={[
        {
          command: "dialog.export.copy",
          title: "复制内容",
          bind: "c",
          selection: "none",
          group: "primary",
          onTrigger: () => confirm("copy"),
        },
      ]}
      footerHints={[{ title: "保存到文件", label: "enter", group: "primary" }]}
      bindings={[
        { bind: "left", title: "切换选项", group: "对话框", run: () => change(selected()) },
        { bind: "right", title: "切换选项", group: "对话框", run: () => change(selected()) },
        { bind: "space", title: "切换选项", group: "对话框", run: () => change(selected()) },
        { bind: "return", title: "保存到文件", group: "对话框", run: () => confirm("export") },
      ]}
    />
  )
}

function LegacyDialogExportOptions(props: DialogExportOptionsProps) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const markColor = (active: boolean, checked: boolean) =>
    active ? theme.text.formfield.focused : checked ? theme.text.formfield.selected : theme.text.muted
  const labelColor = (active: boolean) => (active ? theme.text.formfield.focused : theme.text.formfield.base)
  const [store, setStore] = createStore({
    format: "markdown" as ExportFormat,
    thinking: props.defaultThinking,
    tools: true,
    sanitize: false,
    active: "markdown" as Active,
  })

  const confirm = (action: "copy" | "export") =>
    props.onConfirm?.({
      action,
      format: store.format,
      thinking: store.thinking,
      tools: store.tools,
      sanitize: store.sanitize,
    })

  const activate = () => {
    if (store.active === "markdown" || store.active === "json") {
      setStore("format", store.active)
      return
    }
    if (store.active === "thinking") setStore("thinking", !store.thinking)
    if (store.active === "tools") setStore("tools", !store.tools)
    if (store.active === "sanitize") setStore("sanitize", !store.sanitize)
    if (store.active === "copy" || store.active === "export") confirm(store.active)
  }

  const move = (offset: number) => {
    const options: Active[] =
      store.format === "markdown" ? ["markdown", "json", "thinking", "tools"] : ["markdown", "json", "sanitize"]
    const order: Active[] = [...options, "copy", "export"]
    setStore("active", order[(order.indexOf(store.active) + offset + order.length) % order.length])
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    enabled: dialog.isTopFrame(),
    commands: [
      { bind: "tab", title: "下一导出选项", group: "对话框", run: () => move(1) },
      { bind: "shift+tab", title: "上一导出选项", group: "对话框", run: () => move(-1) },
      {
        bind: "return",
        title: "确认导出选项",
        group: "对话框",
        run: activate,
      },
    ],
  }))

  const selectFormat = (format: ExportFormat) => {
    setStore("format", format)
    setStore("active", format)
  }

  return (
    <DialogLayout
      header={<DialogHeader title="导出会话记录" />}
      legacyFooter={
        <box flexDirection="row" justifyContent="flex-end" gap={1}>
          <box
            paddingLeft={4}
            paddingRight={4}
            backgroundColor={
              store.active === "copy" ? theme.background.action.primary.focused : theme.background.action.primary.base
            }
            onMouseUp={() => confirm("copy")}
          >
            <text fg={store.active === "copy" ? theme.text.action.primary.focused : theme.text.action.primary.base}>
              复制
            </text>
          </box>
          <box
            paddingLeft={4}
            paddingRight={4}
            backgroundColor={
              store.active === "export" ? theme.background.action.primary.focused : theme.background.action.primary.base
            }
            onMouseUp={() => confirm("export")}
          >
            <text fg={store.active === "export" ? theme.text.action.primary.focused : theme.text.action.primary.base}>
              导出
            </text>
          </box>
        </box>
      }
    >
      <box gap={1}>
        <box flexDirection="row" gap={1}>
          <text fg={theme.text.base}>导出格式：</text>
          <box flexDirection="row" gap={1}>
            <For each={["markdown", "json"] as const}>
              {(format) => (
                <box
                  flexDirection="row"
                  gap={1}
                  paddingLeft={1}
                  paddingRight={1}
                  onMouseUp={() => selectFormat(format)}
                >
                  <text fg={markColor(store.active === format, store.format === format)}>
                    {store.format === format ? "◉" : "○"}
                  </text>
                  <text fg={labelColor(store.active === format)}>{format === "markdown" ? "Markdown" : "JSON"}</text>
                </box>
              )}
            </For>
          </box>
        </box>
        <Show when={store.format === "markdown"}>
          <box
            flexDirection="row"
            gap={1}
            onMouseUp={() => {
              setStore("active", "thinking")
              setStore("thinking", !store.thinking)
            }}
          >
            <text fg={markColor(store.active === "thinking", store.thinking)}>{store.thinking ? "[x]" : "[ ]"}</text>
            <text fg={labelColor(store.active === "thinking")}>包含思考推理过程</text>
          </box>
          <box
            flexDirection="row"
            gap={1}
            onMouseUp={() => {
              setStore("active", "tools")
              setStore("tools", !store.tools)
            }}
          >
            <text fg={markColor(store.active === "tools", store.tools)}>{store.tools ? "[x]" : "[ ]"}</text>
            <text fg={labelColor(store.active === "tools")}>包含工具调用记录</text>
          </box>
        </Show>
        <Show when={store.format === "json"}>
          <box
            flexDirection="row"
            gap={1}
            onMouseUp={() => {
              setStore("active", "sanitize")
              setStore("sanitize", !store.sanitize)
            }}
          >
            <text fg={markColor(store.active === "sanitize", store.sanitize)}>{store.sanitize ? "[x]" : "[ ]"}</text>
            <text fg={labelColor(store.active === "sanitize")}>脱敏敏感信息</text>
          </box>
        </Show>
      </box>
    </DialogLayout>
  )
}

DialogExportOptions.show = (dialog: DialogContext, defaultThinking: boolean) => {
  return new Promise<{
    action: "copy" | "export"
    format: ExportFormat
    location?: ExportLocation
    thinking: boolean
    tools: boolean
    sanitize: boolean
  } | null>((resolve) => {
    dialog.push(
      () => (
        <DialogExportOptions
          defaultThinking={defaultThinking}
          onConfirm={(options) => resolve(options)}
          onCancel={() => resolve(null)}
        />
      ),
      () => resolve(null),
      { nodeId: "dialog:export-options", title: "导出会话记录" },
    )
  })
}
