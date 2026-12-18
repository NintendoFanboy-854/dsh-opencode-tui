import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout, useDialog } from "./dialog"

export function DialogHelp() {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const shortcuts = Keymap.useShortcuts()

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      { bind: "return", title: "关闭帮助", group: "对话框", run: () => dialog.clear() },
      { bind: "escape", title: "关闭帮助", group: "对话框", run: () => dialog.clear() },
    ],
  }))

  return (
    <DialogLayout
      header={<DialogHeader title="快捷键与命令帮助" closeLabel="关闭 esc/enter" />}
      footer={{ actions: { primary: [{ title: "关闭", key: "enter", onTrigger: () => dialog.clear() }] } }}
      legacyFooter={
        <box flexDirection="row" justifyContent="flex-end">
          <box
            paddingLeft={3}
            paddingRight={3}
            backgroundColor={theme.background.action.primary.focused}
            onMouseUp={() => dialog.clear()}
          >
            <text fg={theme.text.action.primary.focused}>关闭</text>
          </box>
        </box>
      }
    >
      <text fg={theme.text.muted}>
        在任意界面按下 {shortcuts.get("command.palette.show") ?? "Ctrl+P"} 即可打开命令面板，查看并搜索所有可用命令、功能与快捷键。
      </text>
    </DialogLayout>
  )
}
