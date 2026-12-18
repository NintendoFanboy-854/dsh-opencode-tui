import { useTerminalDimensions } from "../util/terminal-dimensions"
import { createMemo, createSignal, Show } from "solid-js"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DIALOG_INSET, DialogHeader, DialogLayout, dialogWidth, useDialog } from "../ui/dialog"
import { createMediaSource } from "./media-source"

type ImagePreviewItem = Readonly<{
  uri: string
  mention?: Readonly<{ text: string }>
}>

export function DialogImagePreview(props: { images: readonly ImagePreviewItem[]; initial: number }) {
  const dialog = useDialog()
  const dimensions = useTerminalDimensions()
  const theme = useTheme().surface("dialog")
  const total = () => Math.max(1, props.images.length)
  const [index, setIndex] = createSignal(
    props.images.length > 0 ? Math.max(0, Math.min(props.images.length - 1, props.initial)) : 0,
  )
  const current = createMemo(() => props.images[index()])
  const media = createMediaSource(() => current()?.uri ?? "")
  const imageWidth = createMemo(() =>
    Math.max(8, Math.min(dialogWidth("xlarge"), dimensions().width - 2) - DIALOG_INSET * 2),
  )
  const imageHeight = createMemo(() => Math.max(4, dimensions().height - 8))

  dialog.setSize("xlarge")
  dialog.setCentered(true)

  function move(direction: number) {
    if (props.images.length < 2) return
    setIndex((value) => (value + direction + props.images.length) % props.images.length)
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      { bind: "left", title: "上一张", group: "对话框", run: () => move(-1) },
      { bind: "right", title: "下一张", group: "对话框", run: () => move(1) },
    ],
  }))

  return (
    <DialogLayout
      id="prompt-image-viewer"
      header={
        <DialogHeader
          title={`图片预览 (第 ${Math.min(index() + 1, total())} / ${props.images.length} 张)`}
          closeLabel="关闭 esc"
        />
      }
      footer={{
        actions: {
          primary: [
            ...(props.images.length > 1
              ? [
                  { title: "上一张", key: "←", onTrigger: () => move(-1) },
                  { title: "下一张", key: "→", onTrigger: () => move(1) },
                ]
              : []),
            { title: "关闭", key: "esc", onTrigger: () => dialog.clear() },
          ],
        },
        get children() {
          return (
            <text
              fg={media.failed() || !current() ? theme.text.feedback.error.base : theme.text.muted}
              wrapMode="none"
              truncate
            >
              {media.failed() || !current()
                ? "无法加载图片预览"
                : (current()?.mention?.text ?? `第 ${index() + 1} 张图片`)}
            </text>
          )
        },
      }}
      legacyFooter={
        <box flexDirection="row" justifyContent="space-between">
          <text fg={theme.text.muted} onMouseUp={() => move(-1)}>
            {props.images.length > 1 ? "← 上一张" : ""}
          </text>
          <text
            fg={media.failed() || !current() ? theme.text.feedback.error.base : theme.text.muted}
            wrapMode="none"
            truncate
          >
            {media.failed() || !current()
              ? "无法加载图片预览"
              : (current()?.mention?.text ?? `第 ${index() + 1} 张图片`)}
          </text>
          <text fg={theme.text.muted} onMouseUp={() => (props.images.length > 1 ? move(1) : dialog.clear())}>
            {props.images.length > 1 ? "下一张 →" : "关闭"}
          </text>
        </box>
      }
    >
      <Show
        when={current() && !media.failed()}
        fallback={
          <box width={imageWidth()} height={imageHeight()} alignItems="center" justifyContent="center">
            <text fg={theme.text.feedback.error.base}>无法加载图片预览</text>
          </box>
        }
      >
        <image
          id="prompt-image-viewer-image"
          source={media.source()}
          fit="fit"
          protocol="auto"
          width={imageWidth()}
          height={imageHeight()}
          onError={media.onError}
        />
      </Show>
    </DialogLayout>
  )
}
