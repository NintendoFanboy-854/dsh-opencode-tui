import { DialogSelect, type DialogSelectRef } from "../ui/dialog-select"
import { formatThemeDisplayName, useThemes } from "../context/theme"
import { useDialog } from "../ui/dialog"
import { createMemo, onCleanup } from "solid-js"

/** `onClose` returns to the caller, e.g. Settings, instead of closing every dialog. */
export function DialogThemeList(props: { onClose?: () => void }) {
  const themes = useThemes()
  const options = createMemo(() => {
    const all = themes.all()
    const hasDeepseek = "deepseek" in all
    return Object.keys(all)
      .filter((key) => !(hasDeepseek && (key === "opencode" || key === "opencode2")))
      .sort((a, b) => {
        const aDefault = a === "deepseek" || a === "opencode" ? 0 : 1
        const bDefault = b === "deepseek" || b === "opencode" ? 0 : 1
        if (aDefault !== bDefault) return aDefault - bDefault
        return a.localeCompare(b, undefined, { sensitivity: "base" })
      })
      .map((value) => {
        const display = formatThemeDisplayName(value)
        return {
          title: display,
          value,
          searchText: value === "deepseek" || value === "opencode" ? "deepseek 默认默认主题 dark" : `${value} ${display}`,
        }
      })
  })
  const dialog = useDialog()
  let confirmed = false
  let ref: DialogSelectRef<string>
  const initial = themes.selected

  onCleanup(() => {
    if (!confirmed) themes.set(initial)
  })

  return (
    <DialogSelect
      title="切换主题配色"
      searchInTitle
      titlePlaceholder="搜索主题…"
      placeholder="搜索主题…"
      options={options()}
      current={initial}
      onCancel={props.onClose}
      onMove={(opt) => {
        themes.set(opt.value)
      }}
      onSelect={(opt) => {
        themes.set(opt.value)
        confirmed = true
        if (props.onClose) return props.onClose()
        dialog.clear()
      }}
      ref={(r) => {
        ref = r
      }}
      onFilter={(query) => {
        if (query.length === 0) {
          themes.set(initial)
          return
        }

        const first = ref.filtered[0]
        if (first) themes.set(first.value)
      }}
    />
  )
}
