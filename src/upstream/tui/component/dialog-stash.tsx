import { useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { createMemo, createSignal } from "solid-js"
import { useToast } from "../ui/toast"
import { Locale } from "../util/locale"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { usePromptStash, type StashEntry } from "../prompt/stash"

function getRelativeTime(timestamp: number): string {
  const now = Date.now()
  const diff = now - timestamp
  const seconds = Math.floor(diff / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)

  if (seconds < 60) return "刚刚"
  if (minutes < 60) return `${minutes} 分钟前`
  if (hours < 24) return `${hours} 小时前`
  if (days < 7) return `${days} 天前`
  return Locale.datetime(timestamp)
}

function getStashPreview(input: string, maxLength: number = 50): string {
  const firstLine = input.split("\n")[0].trim()
  return Locale.truncate(firstLine, maxLength)
}

export function DialogStash(props: { onSelect: (entry: StashEntry) => void }) {
  const dialog = useDialog()
  const toast = useToast()
  const stash = usePromptStash()
  const theme = useTheme().surface("dialog")
  const shortcuts = Keymap.useShortcuts()

  const [toDelete, setToDelete] = createSignal<StashEntry>()

  const options = createMemo(() => {
    const entries = stash.list()
    return entries
      .map((entry) => {
        const isDeleting = toDelete() === entry
        const lineCount = (entry.prompt.text.match(/\n/g)?.length ?? 0) + 1
        return {
          title: isDeleting
            ? `再次按 ${shortcuts.get("stash.delete")} 确认删除`
            : getStashPreview(entry.prompt.text),
          bg: isDeleting ? theme.background.action.destructive.focused : undefined,
          fg: isDeleting ? theme.text.action.destructive.focused : undefined,
          value: entry,
          description: getRelativeTime(entry.timestamp),
          footer: lineCount > 1 ? `约 ${lineCount} 行` : undefined,
        }
      })
      .toReversed()
  })

  return (
    <DialogSelect
      title="草稿暂存箱"
      options={options()}
      onMove={() => {
        setToDelete(undefined)
      }}
      onSelect={async (option) => {
        const entry = await stash.remove(option.value).catch(toast.error)
        if (entry) props.onSelect(entry)
        dialog.clear()
      }}
      actions={[
        {
          command: "stash.delete",
          title: "删除",
          onTrigger: (option) => {
            if (toDelete() === option.value) {
              void stash.remove(option.value).catch(toast.error)
              setToDelete(undefined)
              return
            }
            setToDelete(option.value)
          },
        },
      ]}
    />
  )
}
