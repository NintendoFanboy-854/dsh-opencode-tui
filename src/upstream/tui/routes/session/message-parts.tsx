import { createMemo, createSignal, Index, Match, Show, Switch } from "solid-js"
import { RGBA, TextAttributes, type MouseEvent } from "@opentui/core"
import { useRenderer, type JSX } from "@opentui/solid"
import type {
  SessionMessageAssistant,
  SessionMessageAssistantReasoning,
  SessionMessageAssistantText,
} from "@opencode/client"
import { parseMarkdownMediaBlocks, viewerMedia, type MediaItem } from "../../component/media/model"
import { MediaStrip } from "../../component/media/strip"
import { useRichMedia, useTranscriptMedia } from "../../config/flag"
import { Spinner } from "../../component/spinner"
import { useMedia } from "../../context/media"
import { createSyntaxStyleMemo, useTheme, useThemes } from "../../context/theme"
import { reasoningSummary } from "../../context/thinking"
import { usePlugin } from "../../plugin/context"
import { SplitBorder } from "../../ui/border"
import { Locale } from "../../util/locale"
import { inPart } from "./gallery"
import { use } from "./render-context"
import { generateThinkingSyntax } from "./thinking-syntax"
import { multiImageRowHeight, singleImageBudget } from "../../util/media"
import { canonicalToolName } from "../../util/tool-display"
import { useSessionLinks } from "../../ui/session-link"
import { useInlineMath } from "../../ui/inline-math"
import { useFindHighlight } from "./find-view"

export const INLINE_TOOL_ICON_WIDTH = 2

const toolDisplays = new Set([
  "shell",
  "glob",
  "read",
  "grep",
  "webfetch",
  "websearch",
  "write",
  "edit",
  "subagent",
  "execute",
  "patch",
  "todowrite",
  "question",
  "skill",
])

export function toolDisplay(tool: string) {
  const normalized = canonicalToolName(tool)
  return toolDisplays.has(normalized) ? normalized : "generic"
}

export function ReasoningPart(props: {
  last: boolean
  part: SessionMessageAssistantReasoning
  message: SessionMessageAssistant
}) {
  const theme = useTheme()
  const ctx = use()
  const [expanded, setExpanded] = createSignal(false)

  const content = createMemo(() => reasoningContent(props.part))
  const isDone = createMemo(
    () => props.part.time?.completed !== undefined || props.message.time.completed !== undefined,
  )
  const inMinimal = createMemo(() => ctx.thinkingMode() === "hide")
  const duration = createMemo(() => {
    const end = props.part.time?.completed ?? props.message.time.completed
    const start = props.part.time?.created ?? props.message.time.created
    return end === undefined ? 0 : Math.max(0, end - start)
  })
  const summary = createMemo(() => reasoningSummary(content()))
  const toggle = () => {
    if (!inMinimal()) return
    setExpanded((prev) => !prev)
  }

  return (
    <Show when={content()}>
      <box paddingLeft={3} flexDirection="column" flexShrink={0}>
        <box
          border={!inMinimal() || expanded() ? ["left"] : undefined}
          customBorderChars={SplitBorder.customBorderChars}
          borderColor={theme.decrease(theme.background.base)}
          paddingLeft={!inMinimal() || expanded() ? 1 : 0}
        >
          <box onMouseUp={toggle}>
            <ReasoningHeader
              toggleable={inMinimal()}
              open={!inMinimal() || expanded()}
              done={isDone()}
              title={
                inMinimal() && !expanded()
                  ? !isDone()
                    ? (reasoningTailPreview(content(), Math.max(16, Math.min(56, ctx.width - 20))) ?? summary().title)
                    : summary().title
                  : null
              }
              duration={isDone() ? Locale.duration(duration()) : undefined}
            />
          </box>
        </box>
        <Show when={!inMinimal() || expanded()}>
          <box marginTop={1}>
            <box
              border={["left"]}
              customBorderChars={SplitBorder.customBorderChars}
              borderColor={theme.decrease(theme.background.base)}
              paddingLeft={inMinimal() ? 3 : 1}
            >
              <ReasoningBody content={content()} streaming={!isDone()} sourceStreaming={true} />
            </box>
          </box>
        </Show>
      </box>
    </Show>
  )
}

export function ReasoningBody(props: { content: string; streaming: boolean; sourceStreaming: boolean }) {
  const ctx = use()
  const theme = useTheme()
  const { currentSyntax: syntax } = useThemes()
  const renderer = useRenderer()
  const thinkingSyntax = createSyntaxStyleMemo(() =>
    generateThinkingSyntax(syntax(), theme.text.muted, renderer.nativeScene),
  )
  return (
      <Show
        when={ctx.markdownMode() === "rendered"}
        fallback={
          <code
            filetype="markdown"
            drawUnstyledText={true}
            streaming={props.sourceStreaming}
            syntaxStyle={thinkingSyntax()}
            content={props.content}
            conceal={false}
            fg={theme.text.muted}
          />
        }
      >
        <markdown
          // @opentui/core@0.9.18 holds undecided trailing lines and disables drawUnstyledText on code blocks when streaming=true.
          streaming={false}
          syntaxStyle={thinkingSyntax()}
          content={props.content}
          tableOptions={{ style: "grid", cellPaddingX: 1, borderColor: theme.border.base }}
          conceal={true}
          fg={theme.text.muted}
        />
      </Show>
  )
}

export function reasoningContent(part: SessionMessageAssistantReasoning) {
  return part.text.replace("[REDACTED]", "").trim()
}

export function reasoningTailPreview(text: string, maxWidth = 48): string | null {
  const lines = text.split("\n")
  for (let i = lines.length - 1; i >= 0; i--) {
    const cleaned = lines[i]!
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/, "")
      .replace(/[*_~`]+/g, "")
      .replace(/\s+/g, " ")
      .trim()
    if (cleaned) return Locale.truncateWidth(cleaned, maxWidth)
  }
  return null
}

function ReasoningHeader(props: {
  toggleable: boolean
  open: boolean
  done: boolean
  title: string | null
  duration?: string
}) {
  const theme = useTheme()
  const fg = () =>
    props.open
      ? RGBA.fromValues(
          theme.text.feedback.warning.base.r,
          theme.text.feedback.warning.base.g,
          theme.text.feedback.warning.base.b,
          0.6,
        )
      : theme.text.feedback.warning.base

  return (
    <Switch>
      <Match when={!props.done}>
        <box flexDirection="row">
          <Spinner color={fg()}>{props.title ? `思考中：${props.title}` : "思考中"}</Spinner>
        </box>
      </Match>
      <Match when={true}>
        <text fg={fg()} wrapMode="none">
          <Show when={props.toggleable}>
            <span>{props.open ? "- " : "+ "}</span>
          </Show>
          <span>已思考</span>
          <Show when={props.title || props.duration}>
            <span>：</span>
          </Show>
          <Show when={props.title}>
            <span>{props.title}</span>
          </Show>
          <Show when={props.duration}>
            <span>
              {props.title ? " · " : ""}
              {props.duration}
            </span>
          </Show>
        </text>
      </Match>
    </Switch>
  )
}

function TextMarkdownSegment(props: {
  content: string
  streaming: boolean
  enableFind: boolean
  messageID: string
  partID: string
  fullText: string
}) {
  const ctx = use()
  const theme = useTheme()
  const { currentSyntax: syntax } = useThemes()
  const plugins = usePlugin()
  const links = useSessionLinks()
  const math = useInlineMath()
  const find = props.enableFind
    ? useFindHighlight(() => ({
        messageID: props.messageID,
        partID: props.partID,
        text: props.fullText,
      }))
    : undefined

  return (
    <Show when={props.content}>
      <box paddingLeft={3} flexShrink={0}>
        <markdown
          ref={(renderable) => {
            links(renderable)
            math(renderable)
            find?.(renderable)
          }}
          syntaxStyle={syntax()}
          renderBlock={plugins.markdown()}
          content={props.content}
          // @opentui/core@0.9.18 holds undecided trailing lines and disables drawUnstyledText on code blocks when streaming=true.
          // Setting streaming=false keeps incremental block reuse in apply()/update() while emitting every token and code block immediately.
          streaming={false}
          tableOptions={{ style: "grid", cellPaddingX: 1, borderColor: theme.border.base }}
          conceal={ctx.markdownMode() === "rendered"}
          fg={theme.markdown.text}
          bg={theme.background.base}
        />
      </box>
    </Show>
  )
}

export function TextPart(props: {
  last: boolean
  part: SessionMessageAssistantText
  partID: string
  message: SessionMessageAssistant
}) {
  const ctx = use()
  const richMedia = useRichMedia()
  const transcriptMedia = useTranscriptMedia()
  const gallery = () => ctx.media?.() ?? []
  const streaming = () => props.message.time.completed === undefined

  const partItems = createMemo(() => gallery().filter(inPart(props.message.id, props.partID)))
  const partItemById = createMemo(() => new Map(partItems().map((item) => [item.id, item])))
  const blocks = createMemo(() => parseMarkdownMediaBlocks(props.part.text))

  const usePositionalBlocks = createMemo(
    () =>
      richMedia() &&
      transcriptMedia() &&
      ctx.markdownMode() === "rendered" &&
      blocks().some((block) => block.kind === "images"),
  )

  const firstMarkdownBlockIndex = createMemo(() => blocks().findIndex((block) => block.kind === "markdown"))

  const resolveBlockItems = (occurrenceIndices: readonly number[]): MediaItem[] =>
    occurrenceIndices.flatMap((occIdx) => {
      const matched = partItemById().get(`${props.message.id}:${props.partID}:md:${occIdx}`)
      return matched ? [matched] : []
    })

  const renderedInlineIds = createMemo(() => {
    if (!usePositionalBlocks()) return new Set<string>()
    const ids = new Set<string>()
    for (const block of blocks()) {
      if (block.kind !== "images") continue
      for (const item of resolveBlockItems(block.occurrenceIndices)) {
        ids.add(item.id)
      }
    }
    return ids
  })

  return (
    <Show when={props.part.text.trim()}>
      <Show
        when={usePositionalBlocks()}
        fallback={
          <>
            <TextMarkdownSegment
              content={props.part.text.trim()}
              streaming={streaming()}
              enableFind={true}
              messageID={props.message.id}
              partID={props.partID}
              fullText={props.part.text.trim()}
            />
            <SessionMedia match={inPart(props.message.id, props.partID)} />
          </>
        }
      >
        <Index each={blocks()}>
          {(block, index) => (
            <Switch>
              <Match when={(() => { const b = block(); return b.kind === "markdown" ? b : undefined })()}>
                {(mdBlock) => (
                  <TextMarkdownSegment
                    content={mdBlock().content}
                    streaming={streaming() && index === blocks().length - 1}
                    enableFind={index === firstMarkdownBlockIndex()}
                    messageID={props.message.id}
                    partID={props.partID}
                    fullText={props.part.text.trim()}
                  />
                )}
              </Match>
              <Match when={(() => { const b = block(); return b.kind === "images" ? b : undefined })()}>
                {(imgBlock) => {
                  const matchedItems = createMemo(() => resolveBlockItems(imgBlock().occurrenceIndices))
                  return (
                    <Show
                      when={matchedItems().length > 0}
                      fallback={
                        <Show when={imgBlock().fallbackContent}>
                          <TextMarkdownSegment
                            content={imgBlock().fallbackContent}
                            streaming={false}
                            enableFind={false}
                            messageID={props.message.id}
                            partID={props.partID}
                            fullText={props.part.text.trim()}
                          />
                        </Show>
                      }
                    >
                      <SessionMedia items={matchedItems()} />
                    </Show>
                  )
                }}
              </Match>
            </Switch>
          )}
        </Index>
        <SessionMedia
          match={(item) => inPart(props.message.id, props.partID)(item) && !renderedInlineIds().has(item.id)}
        />
      </Show>
    </Show>
  )
}

export function SessionMedia(props: {
  match?: (item: MediaItem) => boolean
  items?: readonly MediaItem[]
  paddingLeft?: number
}) {
  const ctx = use()
  const media = useMedia()
  const gallery = () => ctx.media?.() ?? []
  const transcriptMedia = useTranscriptMedia()
  const items = createMemo(() => {
    if (!transcriptMedia()) return []
    if (props.items !== undefined) return props.items
    return props.match ? gallery().filter(props.match) : []
  })
  const paddingLeft = () => props.paddingLeft ?? 3
  const safeWidth = () => Math.max(6, ctx.width - paddingLeft() - 2)
  const isSingle = () => items().length === 1
  const budget = () =>
    isSingle()
      ? singleImageBudget(safeWidth(), ctx.terminal.height)
      : { maxWidth: safeWidth(), maxHeight: multiImageRowHeight(ctx.terminal.height) }

  return (
    <Show when={items().length > 0}>
      <box flexShrink={0} paddingTop={1} paddingLeft={paddingLeft()} paddingRight={2} paddingBottom={1}>
        <MediaStrip
          items={items()}
          width={budget().maxWidth}
          height={budget().maxHeight}
          singleImage={isSingle()}
          onOpen={(index) => {
            const view = viewerMedia(gallery(), items()[index])
            media.openViewer(view.items, view.index)
          }}
        />
      </box>
    </Show>
  )
}

export function InlineToolRow(props: {
  icon: string
  iconColor?: RGBA
  color?: RGBA
  errorColor?: RGBA
  failed?: boolean
  denied?: boolean
  error?: string
  errorExpanded?: boolean
  complete: unknown
  pending: string
  failure?: string
  spinner?: boolean
  status?: JSX.Element
  children: JSX.Element
  onMouseOver?: () => void
  onMouseOut?: () => void
  onMouseUp?: (event: MouseEvent) => void
}) {
  return (
    <box paddingLeft={3} onMouseOver={props.onMouseOver} onMouseOut={props.onMouseOut} onMouseUp={props.onMouseUp}>
      <Switch>
        <Match when={props.spinner}>
          <Show when={props.status} fallback={<Spinner color={props.color} children={props.children} />}>
            {(status) => (
              <box flexDirection="row" gap={1}>
                <Spinner color={props.color} />
                <InlineToolLabel color={props.color} status={status()}>
                  {props.children}
                </InlineToolLabel>
              </box>
            )}
          </Show>
        </Match>
        <Match when={true}>
          <Show fallback={<Spinner color={props.color}>{props.pending}</Spinner>} when={props.complete || props.failed}>
            <box flexDirection="row">
              <text
                width={INLINE_TOOL_ICON_WIDTH}
                fg={props.failed ? props.errorColor : (props.iconColor ?? props.color)}
                attributes={props.denied ? TextAttributes.STRIKETHROUGH : undefined}
              >
                {props.icon}
              </text>
              <Show
                when={props.status}
                fallback={
                  <text
                    flexGrow={1}
                    fg={props.failed ? props.errorColor : props.color}
                    attributes={props.denied ? TextAttributes.STRIKETHROUGH : undefined}
                  >
                    {props.failed && !props.complete ? (props.failure ?? props.children) : props.children}
                  </text>
                }
              >
                {(status) => (
                  <InlineToolLabel
                    color={props.failed ? props.errorColor : props.color}
                    denied={props.denied}
                    status={status()}
                  >
                    {props.failed && !props.complete ? (props.failure ?? props.children) : props.children}
                  </InlineToolLabel>
                )}
              </Show>
            </box>
          </Show>
        </Match>
      </Switch>
      <Show when={props.failed && props.errorExpanded}>
        <box paddingLeft={INLINE_TOOL_ICON_WIDTH}>
          <text fg={props.errorColor}>{props.error}</text>
        </box>
      </Show>
    </box>
  )
}

function InlineToolLabel(props: { color?: RGBA; denied?: boolean; status: JSX.Element; children: JSX.Element }) {
  return (
    <box flexDirection="row" flexWrap="wrap" columnGap={1} flexGrow={1}>
      <text
        maxWidth="100%"
        flexShrink={0}
        fg={props.color}
        attributes={props.denied ? TextAttributes.STRIKETHROUGH : undefined}
      >
        {props.children}
      </text>
      {props.status}
    </box>
  )
}
