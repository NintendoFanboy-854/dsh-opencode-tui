import { CliRenderEvents, RGBA, type TimerHandle } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { useTerminalDimensions } from "../util/terminal-dimensions"
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js"
import { Keymap } from "../context/keymap"
import { useOptionalMedia } from "../context/media"
import { useTheme } from "../context/theme"
import { DIALOG_INSET, DialogHeader, DialogLayout, dialogWidth, useDialog } from "../ui/dialog"
import { precompositePngForTerminal } from "../util/media"
import { createMediaSource } from "./media-source"

type ImagePreviewItem = Readonly<{
  uri: string
  mention?: Readonly<{ text: string }>
}>

function opaque(color: RGBA) {
  return color.a === 1 ? color : RGBA.fromValues(color.r, color.g, color.b, 1)
}

export function DialogImagePreview(props: { images: readonly ImagePreviewItem[]; initial: number }) {
  const dialog = useDialog()
  const renderer = useRenderer()
  const mediaContext = useOptionalMedia()
  const dimensions = useTerminalDimensions()
  const theme = useTheme().surface("dialog")
  const total = () => Math.max(1, props.images.length)
  const [index, setIndex] = createSignal(
    props.images.length > 0 ? Math.max(0, Math.min(props.images.length - 1, props.initial)) : 0,
  )
  const [clearing, setClearing] = createSignal(false)
  let clearTimer: TimerHandle | undefined
  const scheduleWipe = () => {
    setClearing(true)
    if (clearTimer) renderer.clock.clearTimeout(clearTimer)
    const done = () => {
      if (clearTimer) renderer.clock.clearTimeout(clearTimer)
      clearTimer = undefined
      setClearing(false)
    }
    renderer.once(CliRenderEvents.FRAME, done)
    clearTimer = renderer.clock.setTimeout(done, 40)
  }

  if (mediaContext) {
    mediaContext.setDialogImagePreviewOpen(true)
    onCleanup(() => mediaContext.setDialogImagePreviewOpen(false))
  }
  onCleanup(() => {
    if (clearTimer) renderer.clock.clearTimeout(clearTimer)
  })
  scheduleWipe()

  const current = createMemo(() => props.images[index()])
  const media = createMediaSource(() => current()?.uri ?? "")
  const displaySource = createMemo(() => {
    const src = media.source()
    if (src instanceof Uint8Array) {
      return precompositePngForTerminal(src, { variant: "viewer", bgMode: "checker" })
    }
    return src
  })
  const imageWidth = createMemo(() =>
    Math.max(8, Math.min(dialogWidth("xlarge"), dimensions().width - 2) - DIALOG_INSET * 2),
  )
  const imageHeight = createMemo(() => Math.max(4, dimensions().height - 8))
  const wipeRow = createMemo(() => " ".repeat(Math.max(1, imageWidth())))

  createEffect(
    on(
      index,
      () => scheduleWipe(),
      { defer: true },
    ),
  )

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
      <box
        width={imageWidth()}
        height={imageHeight()}
        backgroundColor={opaque(theme.background.base)}
        alignItems="center"
        justifyContent="center"
      >
        <Show
          when={!clearing()}
          fallback={
            <box width={imageWidth()} height={imageHeight()} backgroundColor={opaque(theme.background.base)}>
              <text bg={opaque(theme.background.base)} fg={theme.text.base} selectable={false}>
                {wipeRow()}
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
              source={displaySource()}
              fit="fit"
              protocol="auto"
              width={imageWidth()}
              height={imageHeight()}
              onError={media.onError}
            />
          </Show>
        </Show>
      </box>
    </DialogLayout>
  )
}
