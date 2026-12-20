import { TextareaRenderable } from "@opentui/core"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogButtons, DialogFooter, DialogHeader, DialogLayout, useDialog, type DialogSize } from "./dialog"
import { Show, createEffect, createSignal, onCleanup, onMount, type JSX } from "solid-js"
import { Spinner } from "../component/spinner"
import { useCursorStyle, useNewDesigns } from "../config"
import { useRenderer } from "@opentui/solid"

export type DialogPromptAction = {
  title: string
  command: string
  commandTitle?: string
  onTrigger: (prompt: { setValue: (value: string) => void }) => void
}

export type DialogPromptProps = {
  title: string
  size?: DialogSize
  subtitle?: string
  description?: () => JSX.Element
  placeholder?: string
  masked?: boolean
  value?: string
  submitLabel?: string
  busy?: boolean
  busyText?: string
  errorMessage?: string
  actions?: DialogPromptAction[]
  onConfirm?: (value: string) => void
  onCancel?: () => void
  onCancelBusy?: () => void
}

export function DialogPrompt(props: DialogPromptProps) {
  const dialog = useDialog()
  const renderer = useRenderer()
  const theme = useTheme().surface("dialog")
  const cursorStyle = useCursorStyle()
  const newDesigns = useNewDesigns()
  const [textareaTarget, setTextareaTarget] = createSignal<TextareaRenderable>()
  const [maskedLen, setMaskedLen] = createSignal((props.value ?? "").length)
  let textarea: TextareaRenderable

  function confirm() {
    if (props.busy) return
    props.onConfirm?.(textarea.plainText)
  }

  const cancel = () => {
    if (props.busy) {
      props.onCancelBusy?.()
      return
    }
    ;(props.onCancel ?? dialog.back)()
  }

  const handle = {
    setValue(value: string) {
      textarea.setText(value)
      textarea.gotoLineEnd()
    },
  }

  const extraActions = () =>
    (props.actions ?? []).map((action) => ({
      title: action.title,
      command: action.command,
      disabled: props.busy,
      onTrigger: () => action.onTrigger(handle),
    }))

  Keymap.createLayer(() => ({
    mode: "modal",
    target: textareaTarget,
    enabled: dialog.isTopFrame() && textareaTarget() !== undefined && !props.busy,
    priority: 1,
    commands: [
      {
        id: "dialog.prompt.submit",
        title: "提交输入",
        group: "对话框",
        run: confirm,
      },
      ...(props.actions ?? []).map((action) => ({
        id: action.command,
        title: action.commandTitle ?? action.title,
        group: "对话框",
        run: () => action.onTrigger(handle),
      })),
    ],
  }))

  Keymap.createLayer(() => ({
    mode: "modal",
    enabled: dialog.isTopFrame() && (props.onCancel !== undefined || Boolean(props.busy)),
    priority: 1,
    commands: [
      {
        bind: "escape",
        title: props.busy ? "取消请求" : "取消",
        group: "对话框",
        run: () => {
          if (renderer.getSelection()) {
            renderer.clearSelection()
            return
          }
          if (props.busy) {
            props.onCancelBusy?.()
            return
          }
          ;(props.onCancel ?? dialog.back)()
        },
      },
    ],
  }))

  createEffect(() => {
    if (!props.masked) return
    const timer = setInterval(() => {
      if (textarea && !textarea.isDestroyed) {
        setMaskedLen(textarea.plainText.length)
      }
    }, 30)
    onCleanup(() => clearInterval(timer))
  })

  onMount(() => {
    dialog.setSize(props.size ?? "medium")
    setTimeout(() => {
      if (!textarea || textarea.isDestroyed) return
      if (props.busy || !dialog.isTopFrame()) return
      textarea.focus()
    }, 1)
    textarea.gotoLineEnd()
  })

  createEffect(() => {
    if (!textarea || textarea.isDestroyed) return
    const isTop = dialog.isTopFrame()
    const traits = props.busy
      ? {
          suspend: true,
          status: "BUSY",
        }
      : {}
    textarea.traits = traits
    if (props.busy || !isTop) {
      textarea.blur()
      return
    }
    textarea.focus()
  })

  return (
    <DialogLayout
      header={<DialogHeader title={props.title} description={props.subtitle} onClose={cancel} />}
      buttons={
        newDesigns() ? (
          <DialogButtons
            buttons={[{ label: props.submitLabel ?? "确认", run: confirm }]}
            active={0}
            hints={[
              ...extraActions(),
              ...(props.busy && props.onCancelBusy
                ? [{ title: "取消请求", key: "esc", onTrigger: cancel }]
                : []),
            ]}
          />
        ) : undefined
      }
      legacyFooter={
        <Show
          when={!props.busy}
          fallback={
            props.onCancelBusy ? (
              <DialogFooter
                actions={{
                  secondary: [{ title: "取消请求", key: "esc", onTrigger: cancel }],
                }}
              />
            ) : (
              <text fg={theme.text.muted}>正在处理…</text>
            )
          }
        >
          <DialogFooter
            actions={{
              secondary: [
                { title: props.submitLabel ?? "确认", command: "dialog.prompt.submit", onTrigger: confirm },
                ...extraActions(),
              ],
            }}
          />
        </Show>
      }
    >
      <box gap={1}>
        {props.description?.()}
        <box position="relative" height={1} width="100%">
          <textarea
            height={1}
            wrapMode="none"
            onContentChange={() => {
              if (props.masked && textarea && !textarea.isDestroyed) {
                setMaskedLen(textarea.plainText.length)
              }
            }}
            ref={(val: TextareaRenderable) => {
              textarea = val
              setTextareaTarget(val)
            }}
            initialValue={props.value}
            placeholder={props.placeholder ?? "请输入内容…"}
            placeholderColor={props.masked ? theme.background.base : theme.text.muted}
            textColor={props.masked ? theme.background.base : (props.busy ? theme.text.formfield.disabled : theme.text.formfield.base)}
            focusedTextColor={props.masked ? theme.background.base : (props.busy ? theme.text.formfield.disabled : theme.text.formfield.base)}
            cursorColor={props.busy ? theme.background.formfield.disabled : theme.text.base}
            cursorStyle={cursorStyle()}
          />
          <Show when={props.masked}>
            <box position="absolute" left={0} right={0} top={0} height={1} zIndex={5} backgroundColor={theme.background.base}>
              <text fg={maskedLen() > 0 ? theme.text.formfield.base : theme.text.muted} wrapMode="none">
                {maskedLen() > 0 ? "•".repeat(Math.min(56, maskedLen())) : (props.placeholder ?? "请输入内容")}
              </text>
            </box>
          </Show>
        </box>
        <Show when={!props.busy && props.errorMessage}>
          <text fg={theme.text.feedback.error.base} wrapMode="none" truncate>
            {props.errorMessage}
          </text>
        </Show>
        <Show when={props.busy}>
          <Spinner color={theme.text.muted}>{props.busyText ?? "正在处理…"}</Spinner>
        </Show>
      </box>
    </DialogLayout>
  )
}
