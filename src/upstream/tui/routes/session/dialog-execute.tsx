import { TextAttributes, type CodeRenderable, type LineInfo, type ScrollBoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "../../util/terminal-dimensions"
import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import stripAnsi from "strip-ansi"
import { useConfig } from "../../config"
import { useClipboard } from "../../context/clipboard"
import { Keymap } from "../../context/keymap"
import { useTheme, useThemes } from "../../context/theme"
import {
  DIALOG_INSET,
  DialogBleed,
  DialogFooter,
  DialogHeader,
  DialogLayout,
  dialogWidth,
  useDialog,
} from "../../ui/dialog"
import { useToast } from "../../ui/toast"
import { Locale } from "../../util/locale"
import { getScrollAcceleration } from "../../util/scroll"
import { stringWidth } from "../../util/string-width"
import { formatExecuteOutput } from "@opencode/util/execute-output"

export function DialogExecute(props: { part: SessionMessageAssistantTool }) {
  const dialog = useDialog()
  const clipboard = useClipboard()
  const toast = useToast()
  const theme = useTheme().surface("dialog")
  const contentTheme = useTheme()
  const dimensions = useTerminalDimensions()
  const config = useConfig().data
  const [copied, setCopied] = createSignal<"code" | "output">()
  const maxHeight = createMemo(() => Math.max(3, Math.floor(dimensions().height * 0.7) - 6))
  let scroll: ScrollBoxRenderable | undefined

  dialog.setSize("xlarge")
  dialog.setCentered(true)

  const code = createMemo(() => executeCode(props.part.state.input))
  const text = createMemo(() => outputText(props.part.state))
  const highlighted = createMemo(() => {
    const value = text()
    return value ? highlightedOutput(value) : undefined
  })
  const failed = createMemo(() => {
    const state = props.part.state
    if (state.status === "error") return true
    if (state.status === "streaming") return false
    return state.metadata?.error === true
  })
  const digits = createMemo(() => String(Math.max(lineCount(code()), lineCount(highlighted()?.json), 1)).length)
  const height = createMemo(() => {
    const width = Math.max(20, Math.min(dialogWidth(dialog.size), dimensions().width - 2) - DIALOG_INSET * 2)
    const codeWidth = Math.max(1, width - digits() - 1)
    const body = highlighted()
    const outputRows = body
      ? wrappedRows(body.json, codeWidth) + wrappedRows(body.rest, codeWidth)
      : wrappedRows(text(), width) || 1
    return Math.min(maxHeight(), (wrappedRows(code(), codeWidth) || 1) + outputRows + 5)
  })
  const status = createMemo(() => {
    const state = props.part.state
    if (state.status === "streaming") return "正在接收代码…"
    if (state.status === "running") return "正在运行"
    const duration = props.part.time.completed
      ? ` · ${Locale.duration(props.part.time.completed - (props.part.time.ran ?? props.part.time.created))}`
      : ""
    if (failed()) return `执行失败${duration}`
    return `已完成${duration}`
  })

  const copy = (kind: "code" | "output") => {
    const value = kind === "code" ? code() : text()
    if (!value) return
    void clipboard
      .write(value)
      .then(() => setCopied(kind))
      .catch(toast.error)
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    enabled: () => dialog.isTopFrame(),
    commands: [
      { bind: "up", title: "向上滚动", group: "代码执行", run: () => scroll?.scrollBy(-1) },
      { bind: "down", title: "向下滚动", group: "代码执行", run: () => scroll?.scrollBy(1) },
      { bind: "pageup", title: "上一页", group: "代码执行", run: () => scroll?.scrollBy(-maxHeight()) },
      { bind: "pagedown", title: "下一页", group: "代码执行", run: () => scroll?.scrollBy(maxHeight()) },
      { bind: "home", title: "跳至代码顶部", group: "代码执行", run: () => scroll?.scrollTo(0) },
      { bind: "end", title: "跳至输出底部", group: "代码执行", run: () => scroll?.scrollTo(Infinity) },
      { bind: "c", title: "复制代码", group: "代码执行", run: () => copy("code") },
      { bind: "o", title: "复制输出", group: "代码执行", run: () => copy("output") },
    ],
  }))

  const copyActions = () => [
    copied() === "code"
      ? { title: "✓ 已复制", color: theme.text.feedback.success.base, onTrigger: () => copy("code") }
      : { title: "复制代码", key: "c", onTrigger: () => copy("code") },
    copied() === "output"
      ? { title: "✓ 已复制", color: theme.text.feedback.success.base, onTrigger: () => copy("output") }
      : { title: "复制输出", key: "o", onTrigger: () => copy("output") },
  ]

  return (
    <DialogLayout
      header={
        <DialogHeader
          gap={2}
          titleView={
            <text fg={theme.text.base} attributes={TextAttributes.BOLD} flexGrow={1}>
              代码执行详情
            </text>
          }
        >
          <text fg={failed() ? theme.text.feedback.error.base : theme.text.muted}>{status()}</text>
        </DialogHeader>
      }
      footer={{ actions: { primary: copyActions() } }}
      footerGap={0}
      legacyFooter={
        <DialogFooter
          actions={{
            secondary: [
              { title: "滚动", key: "↑/↓" },
              ...copyActions(),
              { title: "返回", key: "esc", onTrigger: () => dialog.clear() },
            ],
          }}
        />
      }
    >
      <DialogBleed>
        <scrollbox
          id="execute-detail-scroll"
          ref={(value: ScrollBoxRenderable) => (scroll = value)}
          height={height()}
          contentOptions={{ minHeight: 0 }}
          backgroundColor={contentTheme.background.raised.high}
          scrollbarOptions={{ visible: false }}
          scrollAcceleration={getScrollAcceleration(config)}
        >
          <box gap={1} paddingLeft={DIALOG_INSET} paddingRight={DIALOG_INSET} paddingTop={1} paddingBottom={1}>
            <box>
              <text fg={contentTheme.text.muted} attributes={TextAttributes.BOLD}>
                执行代码
              </text>
              <Show when={code()} fallback={<text fg={contentTheme.text.muted}>等待代码输入…</text>}>
                {(value) => <GutteredCode content={value()} filetype="typescript" digits={digits()} />}
              </Show>
            </box>
            <box>
              <text fg={contentTheme.text.muted} attributes={TextAttributes.BOLD}>
                执行输出
              </text>
              <Show
                when={highlighted()}
                fallback={
                  <text
                    fg={
                      text()
                        ? failed()
                          ? contentTheme.text.feedback.error.base
                          : contentTheme.text.base
                        : contentTheme.text.muted
                    }
                    wrapMode="word"
                  >
                    {text() ?? (props.part.state.status === "completed" ? "无输出内容" : "等待输出返回…")}
                  </text>
                }
              >
                {(body) => (
                  <>
                    <GutteredCode content={body().json} filetype="json" digits={digits()} />
                    <Show when={body().rest}>
                      {(rest) => (
                        <box paddingLeft={digits() + 1}>
                          <text
                            fg={failed() ? contentTheme.text.feedback.error.base : contentTheme.text.base}
                            wrapMode="word"
                          >
                            {rest()}
                          </text>
                        </box>
                      )}
                    </Show>
                  </>
                )}
              </Show>
            </box>
          </box>
        </scrollbox>
      </DialogBleed>
    </DialogLayout>
  )
}

function executeCode(input: SessionMessageAssistantTool["state"]["input"]) {
  if (typeof input === "string") return
  return typeof input.code === "string" && input.code ? input.code : undefined
}

function outputText(state: SessionMessageAssistantTool["state"]) {
  if (state.status === "error") return stripAnsi(state.error.message) || undefined
  if (state.status !== "completed") return
  const text = stripAnsi(
    state.content
      .flatMap((item) => (item.type === "text" ? [item.text] : []))
      .join("\n")
      .trim(),
  )
  return text || undefined
}

function highlightedOutput(text: string) {
  const formatted = formatExecuteOutput(text)
  if (formatted.json === undefined) return
  return { json: formatted.json, rest: formatted.rest }
}

function lineCount(text: string | undefined) {
  return text ? text.split("\n").length : 0
}

function wrappedRows(text: string | undefined, width: number) {
  if (!text) return 0
  const safeWidth = Math.max(1, width)
  return text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(stringWidth(line) / safeWidth)), 0)
}

function GutteredCode(props: { content: string; filetype: "typescript" | "json"; digits: number }) {
  const theme = useTheme()
  const syntax = useThemes().currentSyntax
  const [info, setInfo] = createSignal<LineInfo>()
  const gutter = createMemo(() => {
    const sources = info()?.lineSources ?? props.content.split("\n").map((_, index) => index)
    return sources
      .map((source, index) => (sources[index - 1] === source ? "" : String(source + 1)).padEnd(props.digits))
      .join("\n")
  })
  const track = (block: CodeRenderable) => {
    const update = () => setInfo({ ...block.lineInfo })
    block.on("line-info-change", update)
    onCleanup(() => block.off("line-info-change", update))
  }

  return (
    <box flexDirection="row" gap={1} width="100%">
      <text fg={theme.text.muted} flexShrink={0} width={props.digits}>
        {gutter()}
      </text>
      <box flexGrow={1} flexShrink={1} minWidth={0}>
        <code
          ref={track}
          width="100%"
          conceal={false}
          wrapMode="char"
          fg={theme.text.base}
          filetype={props.filetype}
          syntaxStyle={syntax()}
          content={props.content}
        />
      </box>
    </box>
  )
}
