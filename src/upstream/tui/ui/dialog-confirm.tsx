import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { useNewDesigns } from "../config"
import { DialogButtons, DialogHeader, DialogLayout, useDialog } from "./dialog"
import { createStore } from "solid-js/store"

export type DialogConfirmProps = {
  title: string
  message: string
  onConfirm?: () => void
  onCancel?: () => void
  label?: {
    confirm?: string
    cancel?: string
  }
}

const keys = ["cancel", "confirm"] as const
const defaultLabels = {
  cancel: "取消",
  confirm: "确认",
} as const

export function DialogConfirm(props: DialogConfirmProps) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const newDesigns = useNewDesigns()
  const [store, setStore] = createStore({
    active: "confirm" as "confirm" | "cancel",
  })

  const choose = (key: "confirm" | "cancel") => {
    if (key === "confirm") props.onConfirm?.()
    if (key === "cancel") props.onCancel?.()
    dialog.back()
  }

  const toggle = () => setStore("active", store.active === "confirm" ? "cancel" : "confirm")

  Keymap.createLayer(() => ({
    mode: "modal",
    enabled: dialog.isTopFrame(),
    commands: [
      { bind: "return", title: "确认对话框选择", group: "对话框", run: () => choose(store.active) },
      { bind: "left", title: "上一个选项", group: "对话框", run: toggle },
      { bind: "right", title: "下一个选项", group: "对话框", run: toggle },
      { bind: "tab", title: "下一个选项", group: "对话框", run: toggle },
      { bind: "shift+tab", title: "上一个选项", group: "对话框", run: toggle },
      ...(newDesigns() ? [{ bind: "escape", title: "取消", group: "对话框", run: () => choose("cancel") }] : []),
    ],
  }))
  return (
    <DialogLayout
      header={<DialogHeader title={props.title} />}
      buttons={
        <DialogButtons
          buttons={keys.map((key) => ({ label: props.label?.[key] ?? defaultLabels[key], run: () => choose(key) }))}
          active={keys.indexOf(store.active)}
          onActive={(index) => setStore("active", keys[index]!)}
        />
      }
    >
      <text fg={theme.text.muted}>{props.message}</text>
    </DialogLayout>
  )
}
