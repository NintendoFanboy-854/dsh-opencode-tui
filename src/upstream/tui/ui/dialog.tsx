import { useRenderer } from "@opentui/solid"
import { useTerminalDimensions } from "../util/terminal-dimensions"
import {
  batch,
  children,
  createContext,
  createEffect,
  createSignal,
  For,
  onCleanup,
  Show,
  useContext,
  type JSX,
  type ParentProps,
} from "solid-js"
import { Keymap } from "../context/keymap"
import { ThemeContextProvider, useTheme } from "../context/theme"
import { BoxRenderable, InputRenderable, MouseButton, Renderable, RGBA, TextAttributes } from "@opentui/core"
import { createStore } from "solid-js/store"
import { useToast } from "./toast"
import { useClipboard } from "../context/clipboard"
import { useConfig, useNewDesigns } from "../config"
import { copy, copyOnSelectRelease } from "../util/selection"

export type DialogSize = "medium" | "large" | "xlarge"

export type DialogPushOptions = {
  key?: unknown
  size?: DialogSize
  /** Stable resting node identifier in G = (V_rest, E_trans). Pushing an already-mounted nodeId compresses the cycle back to that existing frame instead of stacking duplicates. */
  nodeId?: string
  /** Human-readable resting title for child semantic return breadcrumbs. */
  title?: string
  /** Transient edge/loader/prompt/sub-menu frame: automatically evicted when pushing or transitioning to the next resting destination so Esc never lands on a dead prompt or re-fetches. */
  transient?: boolean
  /** Per-frame layout props so keep-alive frames never clobber each other's layout. */
  centered?: boolean
  fit?: boolean
  tight?: boolean
  onClose?: () => void
}

export const DIALOG_INSET = 3
export const DIALOG_LIST_INSET = DIALOG_INSET + 1

export function dialogWidth(size: DialogSize) {
  if (size === "xlarge") return 116
  if (size === "large") return 88
  return 60
}

export function Dialog(
  props: ParentProps<{
    size?: DialogSize
    centered?: boolean
    fit?: boolean
    onClose: () => void
  }>,
) {
  const dialog = useDialog()
  const dimensions = useTerminalDimensions()
  const theme = useTheme().surface("dialog")
  const renderer = useRenderer()
  const [contentHeight, setContentHeight] = createSignal(0)
  let content: BoxRenderable | undefined
  const trailing = () => (dialog.tight ? 0 : 1)
  const topGap = () => {
    if (props.centered) return 0
    if (!props.fit) return dimensions().height / 4
    return Math.max(0, Math.min(dimensions().height / 4, dimensions().height - (contentHeight() - trailing())))
  }
  const measure = () => {
    if (!content || content.isDestroyed) return setContentHeight(0)
    setContentHeight(content.height)
    if (props.fit && content.height > dimensions().height) dialog.setTight(true)
  }
  createEffect(() => {
    dimensions()
    props.fit
    dialog.setTight(false)
    queueMicrotask(measure)
  })

  let dismiss = false
  return (
    <ThemeContextProvider context="dialog">
      <box
        onMouseDown={() => {
          dismiss = !!renderer.getSelection()
        }}
        onMouseUp={() => {
          if (dismiss) {
            dismiss = false
            return
          }
          props.onClose?.()
        }}
        width={dimensions().width}
        height={dimensions().height}
        alignItems="center"
        justifyContent={props.centered ? "center" : undefined}
        position="absolute"
        zIndex={3000}
        paddingTop={topGap()}
        left={0}
        top={0}
        backgroundColor={RGBA.fromInts(0, 0, 0, 0)}
      >
        <box
          ref={(value: BoxRenderable) => {
            content = value
          }}
          onSizeChange={measure}
          onMouseUp={(e: { stopPropagation(): void }) => {
            if (renderer.getSelection()?.getSelectedText()) return
            dismiss = false
            e.stopPropagation()
          }}
          width={dialogWidth(props.size ?? "medium")}
          maxWidth={dimensions().width - 2}
          backgroundColor={theme.background.base}
          border={["top", "bottom", "left", "right"]}
          borderColor={theme.border.base}
          paddingTop={dialog.tight ? 0 : 1}
        >
          {props.children}
        </box>
      </box>
    </ThemeContextProvider>
  )
}

export function DialogHeader(
  props: ParentProps<{
    title?: JSX.Element
    titleView?: JSX.Element
    closeLabel?: string
    onClose?: () => void
    gap?: number
    description?: string
  }>,
) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const newDesigns = useNewDesigns()
  const closeLabel = () => {
    if (props.closeLabel !== undefined) return props.closeLabel
    if (!dialog.canGoBack()) return "关闭 esc"
    const parent = dialog.parentTitle()
    return parent ? `esc 返回 · ${parent}` : "esc 返回上级"
  }
  const row = () => (
    <box flexDirection="row" justifyContent="space-between" gap={props.gap ?? 2}>
      {props.titleView ?? (
        <text
          attributes={newDesigns() ? undefined : TextAttributes.BOLD}
          fg={theme.text.base}
          flexShrink={1}
          flexGrow={1}
          minWidth={0}
          overflow="hidden"
          wrapMode="none"
          truncate
        >
          {props.title}
        </text>
      )}
      {props.children}
      <box
        flexShrink={0}
        onMouseUp={(e: { stopPropagation(): void }) => {
          e.stopPropagation()
          ;(props.onClose ?? dialog.back)()
        }}
      >
        <text fg={theme.text.muted} wrapMode="none">
          {closeLabel()}
        </text>
      </box>
    </box>
  )
  return (
    <Show when={newDesigns() && props.description} fallback={row()}>
      <box>
        {row()}
        <text fg={theme.text.muted} wrapMode="word">
          {props.description}
        </text>
      </box>
    </Show>
  )
}

export function DialogLayout(
  props: ParentProps<{
    id?: string
    header: JSX.Element
    footer?: DialogFooterProps
    legacyFooter?: JSX.Element
    buttons?: JSX.Element
    inset?: number
    footerGap?: number
    grow?: boolean
  }>,
) {
  const dialog = useDialog()
  const inset = () => props.inset ?? DIALOG_INSET
  const newDesigns = useNewDesigns()
  const tight = () => dialog.tight
  const footerGap = () => (newDesigns() && props.footer && props.buttons === undefined ? (props.footerGap ?? 1) : 1)
  return (
    <box
      id={props.id}
      paddingLeft={inset()}
      paddingRight={inset()}
      paddingBottom={tight() ? 0 : 1}
      gap={tight() ? 0 : 1}
      flexGrow={props.grow ? 1 : undefined}
    >
      {props.header}
      <box
        paddingBottom={tight() ? 0 : Math.max(0, footerGap() - 1)}
        marginBottom={tight() ? 0 : Math.min(0, footerGap() - 1)}
        flexGrow={props.grow ? 1 : undefined}
      >
        {props.children}
      </box>
      <Show when={props.buttons === undefined} fallback={props.buttons}>
        <Show when={newDesigns() || props.legacyFooter === undefined} fallback={props.legacyFooter}>
          <Show when={props.footer}>
            {(footer) => (
              <DialogFooter actions={footer().actions} inset={footer().inset}>
                {footer().children}
              </DialogFooter>
            )}
          </Show>
        </Show>
      </Show>
    </box>
  )
}

export type DialogButton = { label: string; run: () => void }

export function DialogButtons(props: {
  buttons: DialogButton[]
  active: number
  onActive?: (index: number) => void
  hints?: DialogFooterAction[]
}) {
  const theme = useTheme().surface("dialog")
  const shortcuts = Keymap.useShortcuts()
  const hints = () =>
    (props.hints ?? []).flatMap((action) => {
      if (action.key !== undefined || action.command === undefined) return [action]
      const key = shortcuts.get(action.command)
      return key ? [{ ...action, key }] : []
    })
  return (
    <box flexDirection="row" justifyContent={hints().length > 0 ? "space-between" : "flex-end"}>
      <Show when={hints().length > 0}>
        <box flexDirection="row" marginLeft={-1}>
          <For each={hints()}>{(action) => <DialogFooterItem action={action} variant="secondary" />}</For>
        </box>
      </Show>
      <box flexDirection="row">
        <For each={props.buttons}>
          {(button, index) => (
            <box
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={props.active === index() ? theme.background.action.primary.focused : undefined}
              onMouseOver={() => props.onActive?.(index())}
              onMouseUp={() => button.run()}
            >
              <text fg={props.active === index() ? theme.text.action.primary.focused : theme.text.muted}>
                {button.label}
              </text>
            </box>
          )}
        </For>
      </box>
    </box>
  )
}

export function DialogBleed(props: ParentProps) {
  return (
    <box marginLeft={-DIALOG_INSET} marginRight={-DIALOG_INSET}>
      {props.children}
    </box>
  )
}

export type DialogFooterAction = {
  title: string
  key?: string
  command?: string
  onTrigger?: () => void
  disabled?: boolean
  color?: RGBA
}

export type DialogFooterActions = {
  secondary?: DialogFooterAction[]
  primary?: DialogFooterAction[]
}

export type DialogFooterProps = ParentProps<{
  actions?: DialogFooterActions
  inset?: number
}>

export function DialogFooter(props: DialogFooterProps) {
  const dimensions = useTerminalDimensions()
  const shortcuts = Keymap.useShortcuts()
  const theme = useTheme().surface("dialog")
  const newDesigns = useNewDesigns()
  const narrow = () => dimensions().width < 60
  const resolve = (actions: DialogFooterAction[] = []) =>
    actions.flatMap((action) => {
      if (action.key !== undefined || action.command === undefined) return [action]
      const key = shortcuts.get(action.command)
      return key ? [{ ...action, key }] : []
    })
  const secondary = () => resolve(props.actions?.secondary)
  const primary = () => resolve(props.actions?.primary)
  const content = children(() => props.children)
  const band = () => newDesigns() && (secondary().length > 0 || primary().length > 0 || content.toArray().length > 0)
  const bandInset = () => DIALOG_INSET + (props.inset ?? 0) - 1
  return (
    <box
      marginLeft={band() ? -DIALOG_INSET : undefined}
      marginRight={band() ? -DIALOG_INSET : undefined}
      marginBottom={band() ? -1 : undefined}
      paddingLeft={band() ? bandInset() : props.inset}
      paddingRight={band() ? bandInset() : props.inset}
      paddingTop={band() ? 1 : undefined}
      paddingBottom={band() ? 1 : undefined}
      backgroundColor={band() ? theme.background.raised.high : undefined}
      flexDirection="row"
      justifyContent="space-between"
      gap={newDesigns() ? 2 : undefined}
      flexShrink={0}
    >
      <box
        flexDirection={narrow() ? "column" : "row"}
        gap={narrow() || newDesigns() ? 0 : 2}
        columnGap={newDesigns() && !narrow() ? 1 : undefined}
        flexWrap={newDesigns() ? "wrap" : undefined}
        flexShrink={newDesigns() ? 1 : undefined}
        minWidth={newDesigns() ? 0 : undefined}
      >
        {content()}
        <For each={secondary()}>{(action) => <DialogFooterItem action={action} variant="secondary" />}</For>
      </box>
      <box flexDirection="row" gap={newDesigns() ? 1 : 2} flexShrink={newDesigns() ? 0 : undefined}>
        <For each={primary()}>{(action) => <DialogFooterItem action={action} variant="primary" />}</For>
      </box>
    </box>
  )
}

function DialogFooterItem(props: { action: DialogFooterAction; variant: "primary" | "secondary" }) {
  const theme = useTheme().surface("dialog")
  const newDesigns = useNewDesigns()
  const [hovered, setHovered] = createSignal(false)
  const trigger = () => {
    if (props.action.disabled) return
    props.action.onTrigger?.()
  }
  const label = (key: RGBA) => (
    <>
      <span
        style={{
          fg: props.action.disabled ? theme.text.action.primary.disabled : (props.action.color ?? theme.text.base),
        }}
      >
        {props.action.title}
      </span>
      <Show when={props.action.key}>
        <span style={{ fg: props.action.disabled ? theme.text.action.primary.disabled : (props.action.color ?? key) }}>
          {" " + props.action.key}
        </span>
      </Show>
    </>
  )
  return (
    <Show
      when={newDesigns()}
      fallback={
        <box
          flexShrink={0}
          onMouseUp={(e: { stopPropagation(): void }) => {
            e.stopPropagation()
            trigger()
          }}
        >
          <text wrapMode="none">{label(theme.text.muted)}</text>
        </box>
      }
    >
      <box
        paddingLeft={1}
        paddingRight={1}
        flexShrink={0}
        backgroundColor={
          hovered() && !props.action.disabled ? theme.background.action[props.variant].hovered : undefined
        }
        onMouseOver={() => setHovered(true)}
        onMouseOut={() => setHovered(false)}
        onMouseUp={trigger}
      >
        <text>{label(theme.text.muted)}</text>
      </box>
    </Show>
  )
}

type DialogFrame = {
  id: number
  element: () => JSX.Element
  onClose?: () => void
  key?: unknown
  size: DialogSize
  nodeId?: string
  title?: string
  transient: boolean
  centered: boolean
  fit: boolean
  tight: boolean
}

type DialogFrameContextValue = {
  frameId: number
  index: () => number
  isTop: () => boolean
}

const frameCtx = createContext<DialogFrameContextValue>()

function normalizeDialogArgs(
  onCloseOrOpts?: (() => void) | DialogPushOptions,
  maybeOpts?: DialogPushOptions,
): { onClose?: () => void; opts: DialogPushOptions } {
  if (typeof onCloseOrOpts === "function") {
    const opts = maybeOpts ?? {}
    return { onClose: onCloseOrOpts, opts }
  }
  const opts = onCloseOrOpts ?? maybeOpts ?? {}
  return { onClose: opts.onClose, opts }
}

function init() {
  let nextFrameId = 1
  const savedFocusByFrame = new Map<number, Renderable | null>()

  const [store, setStore] = createStore({
    stack: [] as DialogFrame[],
  })

  const renderer = useRenderer()
  const keymap = Keymap.use()

  createEffect(() => {
    if (store.stack.length === 0) return
    const popMode = keymap.mode.push("modal")
    onCleanup(popMode)
  })

  let rootFocus: Renderable | null = null

  function findInTree(item: Renderable, target: Renderable): boolean {
    for (const child of item.getChildren()) {
      if (child === target) return true
      if (findInTree(child, target)) return true
    }
    return false
  }

  function refocusRoot() {
    setTimeout(() => {
      if (store.stack.length > 0) return
      if (!rootFocus) return
      if (rootFocus.isDestroyed) return
      if (!findInTree(renderer.root, rootFocus)) return
      rootFocus.focus()
    }, 1)
  }

  function restoreFrameFocus(frameId: number) {
    const target = savedFocusByFrame.get(frameId)
    const run = () => {
      if (store.stack.at(-1)?.id !== frameId) return
      if (!target || target.isDestroyed) return
      if (!findInTree(renderer.root, target)) return
      target.focus()
    }
    queueMicrotask(() => setTimeout(run, 0))
  }

  function captureCurrentFocusBeforeTransition() {
    const current = renderer.currentFocusedRenderable
    if (store.stack.length === 0) {
      rootFocus = current
      rootFocus?.blur()
      return
    }
    const top = store.stack.at(-1)
    if (top) {
      savedFocusByFrame.set(top.id, current)
      current?.blur()
    }
  }

  function makeFrame(element: () => JSX.Element, onClose: (() => void) | undefined, opts: DialogPushOptions): DialogFrame {
    return {
      id: nextFrameId++,
      element,
      onClose,
      key: opts.key,
      size: opts.size ?? "medium",
      nodeId: opts.nodeId,
      title: opts.title,
      transient: opts.transient ?? false,
      centered: opts.centered ?? false,
      fit: opts.fit ?? false,
      tight: opts.tight ?? false,
    }
  }

  function applyLayoutToFrameIndex(idx: number, opts: DialogPushOptions) {
    if (opts.size !== undefined) setStore("stack", idx, "size", opts.size)
    if (opts.centered !== undefined) setStore("stack", idx, "centered", opts.centered)
    if (opts.fit !== undefined) setStore("stack", idx, "fit", opts.fit)
    if (opts.tight !== undefined) setStore("stack", idx, "tight", opts.tight)
    if (opts.title !== undefined) setStore("stack", idx, "title", opts.title)
  }

  function setFrameField<K extends "size" | "centered" | "fit" | "tight">(
    field: K,
    value: DialogFrame[K],
    frameId?: number,
  ) {
    if (store.stack.length === 0) return
    const idx =
      frameId !== undefined ? store.stack.findIndex((item) => item.id === frameId) : store.stack.length - 1
    if (idx === -1) return
    setStore("stack", idx, field, value)
  }

  function back() {
    if (store.stack.length === 0) return
    const stack = store.stack
    const popped: DialogFrame[] = []
    let cursor = stack.length - 1
    popped.push(stack[cursor])
    cursor -= 1
    while (cursor >= 0 && stack[cursor].transient) {
      popped.push(stack[cursor])
      cursor -= 1
    }
    const nextStack = stack.slice(0, cursor + 1)
    for (const item of popped) {
      savedFocusByFrame.delete(item.id)
    }
    setStore("stack", nextStack)
    for (const item of popped) {
      item.onClose?.()
    }
    const nextTop = nextStack.at(-1)
    if (nextTop) restoreFrameFocus(nextTop.id)
    else refocusRoot()
  }

  function push(
    input: () => JSX.Element,
    onCloseOrOpts?: (() => void) | DialogPushOptions,
    maybeOpts?: DialogPushOptions,
  ) {
    const { onClose, opts } = normalizeDialogArgs(onCloseOrOpts, maybeOpts)
    captureCurrentFocusBeforeTransition()

    // 1. Auto-evict trailing transient frames on forward transition (no cancel side effects).
    let baseEnd = store.stack.length
    while (baseEnd > 0 && store.stack[baseEnd - 1].transient) {
      savedFocusByFrame.delete(store.stack[baseEnd - 1].id)
      baseEnd -= 1
    }
    const base = store.stack.slice(0, baseEnd)

    // 2. Cycle compression on nodeId.
    if (opts.nodeId !== undefined) {
      const idx = base.findIndex((item) => item.nodeId === opts.nodeId)
      if (idx !== -1) {
        for (let i = idx + 1; i < base.length; i++) {
          savedFocusByFrame.delete(base[i].id)
        }
        const targetFrame = base[idx]
        batch(() => {
          setStore("stack", base.slice(0, idx + 1))
          applyLayoutToFrameIndex(idx, opts)
        })
        restoreFrameFocus(targetFrame.id)
        return
      }
    }

    const nextFrame = makeFrame(input, onClose, opts)
    setStore("stack", [...base, nextFrame])
  }

  function replaceTop(
    input: () => JSX.Element,
    onCloseOrOpts?: (() => void) | DialogPushOptions,
    maybeOpts?: DialogPushOptions,
  ) {
    if (store.stack.length === 0) {
      push(input, onCloseOrOpts, maybeOpts)
      return
    }
    const { onClose, opts } = normalizeDialogArgs(onCloseOrOpts, maybeOpts)
    const top = store.stack[store.stack.length - 1]
    savedFocusByFrame.delete(top.id)

    let baseEnd = store.stack.length - 1
    if (top.transient) {
      while (baseEnd > 0 && store.stack[baseEnd - 1].transient) {
        savedFocusByFrame.delete(store.stack[baseEnd - 1].id)
        baseEnd -= 1
      }
    }
    const base = store.stack.slice(0, baseEnd)

    if (opts.nodeId !== undefined) {
      const idx = base.findIndex((item) => item.nodeId === opts.nodeId)
      if (idx !== -1) {
        for (let i = idx + 1; i < base.length; i++) {
          savedFocusByFrame.delete(base[i].id)
        }
        const targetFrame = base[idx]
        batch(() => {
          setStore("stack", base.slice(0, idx + 1))
          applyLayoutToFrameIndex(idx, opts)
        })
        restoreFrameFocus(targetFrame.id)
        return
      }
    }

    const nextFrame = makeFrame(input, onClose, opts)
    setStore("stack", [...base, nextFrame])
  }

  function replace(
    input: () => JSX.Element,
    onCloseOrOpts?: (() => void) | DialogPushOptions,
    maybeOpts?: DialogPushOptions,
  ) {
    const { onClose, opts } = normalizeDialogArgs(onCloseOrOpts, maybeOpts)
    if (store.stack.length === 0) {
      rootFocus = renderer.currentFocusedRenderable
      rootFocus?.blur()
    }
    const previous = store.stack.slice()
    savedFocusByFrame.clear()
    const nextFrame = makeFrame(input, onClose, opts)
    setStore("stack", [nextFrame])
    for (const item of previous) {
      item.onClose?.()
    }
  }

  function clear() {
    const previous = store.stack.slice()
    savedFocusByFrame.clear()
    setStore("stack", [])
    for (const item of previous) {
      item.onClose?.()
    }
    refocusRoot()
  }

  function canGoBack() {
    const stack = store.stack
    for (let i = stack.length - 2; i >= 0; i--) {
      if (!stack[i].transient) return true
    }
    return false
  }

  function parentTitle() {
    const stack = store.stack
    for (let i = stack.length - 2; i >= 0; i--) {
      if (!stack[i].transient) return stack[i].title
    }
    return undefined
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    enabled: store.stack.length > 0,
    commands: [
      {
        bind: "escape",
        title: "关闭对话框",
        group: "对话框",
        run: () => {
          if (renderer.getSelection()) {
            renderer.clearSelection()
            return
          }
          back()
        },
      },
      {
        bind: "ctrl+c",
        title: "关闭对话框",
        group: "对话框",
        run: () => {
          if (renderer.getSelection()) {
            renderer.clearSelection()
            return
          }
          const editor = renderer.currentFocusedEditor
          if (editor?.plainText) {
            if (editor instanceof InputRenderable) editor.value = ""
            else editor.setText("")
            return
          }
          back()
        },
      },
    ],
  }))

  function closeByNodeId(nodeId: string): boolean {
    const idx = store.stack.findIndex((item) => item.nodeId === nodeId)
    if (idx === -1) return false
    const removed = store.stack.slice(idx)
    const nextStack = store.stack.slice(0, idx)
    for (const item of removed) {
      savedFocusByFrame.delete(item.id)
    }
    setStore("stack", nextStack)
    for (const item of removed) {
      item.onClose?.()
    }
    const nextTop = nextStack.at(-1)
    if (nextTop) restoreFrameFocus(nextTop.id)
    else refocusRoot()
    return true
  }

  return {
    clear,
    push,
    replaceTop,
    replace,
    back,
    closeByNodeId,
    pop() {
      back()
    },
    canGoBack,
    parentTitle,
    isTopFrame() {
      return true
    },
    get stack() {
      return store.stack
    },
    get size() {
      return store.stack.at(-1)?.size ?? "medium"
    },
    get centered() {
      return store.stack.at(-1)?.centered ?? false
    },
    get key() {
      return store.stack.at(-1)?.key
    },
    setSize(size: DialogSize, frameId?: number) {
      setFrameField("size", size, frameId)
    },
    setCentered(centered: boolean, frameId?: number) {
      setFrameField("centered", centered, frameId)
    },
    get fit() {
      return store.stack.at(-1)?.fit ?? false
    },
    setFit(fit: boolean, frameId?: number) {
      setFrameField("fit", fit, frameId)
    },
    get tight() {
      return store.stack.at(-1)?.tight ?? false
    },
    setTight(tight: boolean, frameId?: number) {
      setFrameField("tight", tight, frameId)
    },
  }
}

export type DialogContext = ReturnType<typeof init>

const ctx = createContext<DialogContext>()

export function DialogProvider(props: ParentProps) {
  const value = init()
  const renderer = useRenderer()
  const toast = useToast()
  const clipboard = useClipboard()
  const config = useConfig()
  const copyOnSelectEnabled = () =>
    (config.data.terminal?.copy ?? (process.platform === "win32" ? "manual" : "select")) === "select"

  return (
    <ctx.Provider value={value}>
      {props.children}
      <box
        position="absolute"
        zIndex={3000}
        onMouseDown={(evt: { button: number; preventDefault(): void; stopPropagation(): void }) => {
          if (copyOnSelectEnabled()) return
          if (evt.button !== MouseButton.RIGHT) return

          if (!copy(renderer, toast, clipboard)) return
          evt.preventDefault()
          evt.stopPropagation()
        }}
        onMouseUp={
          copyOnSelectEnabled() ? (event) => copyOnSelectRelease(event, renderer, toast, clipboard) : undefined
        }
      >
        <Show when={value.stack.length}>
          <Dialog
            onClose={() => value.back()}
            size={value.size}
            centered={value.centered}
            fit={value.fit}
          >
            <For each={value.stack}>
              {(item, idx) => {
                const isTop = () => idx() === value.stack.length - 1
                const fc: DialogFrameContextValue = {
                  frameId: item.id,
                  index: idx,
                  isTop,
                }
                return (
                  <frameCtx.Provider value={fc}>
                    <box
                      visible={isTop()}
                      height={isTop() ? undefined : 0}
                      overflow="hidden"
                    >
                      {item.element()}
                    </box>
                  </frameCtx.Provider>
                )
              }}
            </For>
          </Dialog>
        </Show>
      </box>
    </ctx.Provider>
  )
}

export function useDialog(): DialogContext {
  const value = useContext(ctx)
  if (!value) {
    throw new Error("useDialog must be used within a DialogProvider")
  }
  const frame = useContext(frameCtx)
  if (!frame) return value
  return Object.create(value, {
    isTopFrame: { value: () => frame.isTop() },
    setSize: { value: (size: DialogSize) => value.setSize(size, frame.frameId) },
    setCentered: { value: (centered: boolean) => value.setCentered(centered, frame.frameId) },
    setFit: { value: (fit: boolean) => value.setFit(fit, frame.frameId) },
    setTight: { value: (tight: boolean) => value.setTight(tight, frame.frameId) },
  })
}
