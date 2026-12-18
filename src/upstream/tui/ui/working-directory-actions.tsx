import { createSignal } from "solid-js"
import { openPath } from "@opencode/util/open"
import { useRenderer } from "@opentui/solid"
import { useClipboard } from "../context/clipboard"
import { useDialog, type DialogContext } from "./dialog"
import { DialogSelect } from "./dialog-select"
import { useToast } from "./toast"

export function useWorkingDirectoryActions(input: { directory: () => string | undefined; onMove?: () => void }) {
  return usePathActions({
    title: () => "当前工作目录",
    path: input.directory,
    folder: input.directory,
    onMove: input.onMove,
  })
}

export function usePathActions(input: {
  title: () => string
  path: () => string | undefined
  folder?: () => string | undefined
  onMove?: () => void
}) {
  const clipboard = useClipboard()
  const dialog = useDialog()
  const renderer = useRenderer()
  const toast = useToast()
  const [hovered, setHovered] = createSignal(false)

  const copied = () => toast.show({ message: "路径已复制到剪贴板", variant: "info" })

  function openMenu() {
    if (renderer.getSelection()?.getSelectedText()) return
    const path = input.path()
    if (!path) return
    const folder = input.folder?.()
    dialog.replace(() => (
      <DialogSelect
        title={input.title()}
        renderFilter={false}
        options={[
          {
            title: "复制路径",
            value: "location.copy",
            description: path,
            onSelect: (dialog) => {
              void clipboard.write(path).then(() => {
                dialog.clear()
                copied()
              }, toast.error)
            },
          },
          ...(folder
            ? [
                {
                  title: "打开所在文件夹",
                  value: "location.open",
                  description: "在系统文件管理器中打开",
                  onSelect: (dialog: DialogContext) => {
                    dialog.clear()
                    void openPath(folder).catch(toast.error)
                  },
                },
              ]
            : []),
          ...(input.onMove
            ? [
                {
                  title: "切换工作目录",
                  value: "session.move",
                  description: "将会话移动至其他工作目录",
                  onSelect: () => void input.onMove?.(),
                },
              ]
            : []),
        ]}
      />
    ))
  }

  return {
    hovered,
    onMouseOver: () => setHovered(true),
    onMouseOut: () => setHovered(false),
    onMouseUp: openMenu,
    copy: () => {
      const path = input.path()
      if (path) void clipboard.write(path).then(copied, toast.error)
    },
  }
}
