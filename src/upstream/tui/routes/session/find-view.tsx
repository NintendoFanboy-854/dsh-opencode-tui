import {
  CodeRenderable,
  StyledText,
  TextRenderable,
  TextTableRenderable,
  type ChunkRenderContext,
  type InputRenderable,
  type MarkdownInlineHook,
  type MarkdownRenderable,
  type Renderable,
  type RGBA,
  type TextBufferRenderable,
  type TextChunk,
} from "@opentui/core"
import { useTerminalDimensions } from "../../util/terminal-dimensions"
import { createEffect, createMemo, For, on, onCleanup, Show } from "solid-js"
import { useCursorStyle } from "../../config"
import { Keymap } from "../../context/keymap"
import { useTheme } from "../../context/theme"
import { EmptyBorder, SplitBorder } from "../../ui/border"
import { useDialog } from "../../ui/dialog"
import { urlRanges } from "../../ui/link"
import { displayRanges, findRanges, offsetRow, paintChunks, type FindPart, type FindRange } from "./find"
import { use } from "./render-context"

export const FIND_MODE = "find"

export function FindBar(props: {
  query: string
  index: number
  count: number
  focus: number
  onInput: (value: string) => void
  onMove: (delta: 1 | -1) => void
  onClose: () => void
}) {
  const theme = useTheme()
  const cursorStyle = useCursorStyle()
  const dimensions = useTerminalDimensions()
  const dialog = useDialog()
  const keymap = Keymap.use()
  const active = () => dialog.stack.length === 0
  const background = createMemo(() => theme.decrease(theme.background.raised.base))
  let input: InputRenderable | undefined

  onCleanup(keymap.mode.push(FIND_MODE, active))
  Keymap.createLayer(() => ({
    mode: FIND_MODE,
    commands: [
      { bind: "return,down", title: "下一处匹配", group: "搜索", run: () => props.onMove(1) },
      { bind: "shift+return,up", title: "上一处匹配", group: "搜索", run: () => props.onMove(-1) },
      { bind: "escape", title: "关闭搜索", group: "搜索", run: props.onClose },
    ],
  }))

  createEffect(
    on([() => props.focus, active], () => {
      if (!active()) return
      setTimeout(() => {
        if (input && !input.isDestroyed) input.focus()
      }, 1)
    }),
  )

  return (
    <box width="100%">
      <box
        width="100%"
        border={["left"]}
        borderColor={theme.border.base}
        customBorderChars={{ ...SplitBorder.customBorderChars, bottomLeft: "╹" }}
      >
        <box
          paddingLeft={dimensions().width < 44 ? 1 : 2}
          paddingRight={dimensions().width < 44 ? 1 : 2}
          paddingTop={1}
          flexShrink={0}
          backgroundColor={background()}
          flexGrow={1}
          width="100%"
        >
          <input
            ref={input}
            width="100%"
            onInput={props.onInput}
            placeholder="在当前会话中搜索…"
            placeholderColor={theme.text.muted}
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            textColor={theme.text.base}
            focusedTextColor={theme.text.base}
            cursorColor={theme.text.base}
            cursorStyle={cursorStyle()}
          />
          <box flexDirection="row" flexShrink={0} paddingTop={1}>
            <text fg={theme.text.base} wrapMode="none">
              会话内搜索
              <Show when={props.query}>
                <span style={{ fg: theme.text.muted }}>
                  {" · "}
                  {props.count ? `第 ${props.index + 1} / ${props.count} 处` : "无匹配结果"}
                </span>
              </Show>
            </text>
          </box>
        </box>
      </box>
      <box
        height={1}
        border={["left"]}
        borderColor={theme.border.base}
        customBorderChars={{ ...EmptyBorder, vertical: background().a !== 0 ? "╹" : " " }}
      >
        <box
          height={1}
          border={["bottom"]}
          borderColor={background()}
          customBorderChars={{ ...EmptyBorder, horizontal: background().a !== 0 ? "▀" : " " }}
        />
      </box>
      <box width="100%" height={1} flexDirection="row" justifyContent="flex-end" gap={2}>
        <Show when={dimensions().width >= 50}>
          <text fg={theme.text.base} wrapMode="none" flexShrink={0}>
            enter <span style={{ fg: theme.text.muted }}>下一处</span>
          </text>
          <text fg={theme.text.base} wrapMode="none" flexShrink={0}>
            shift+enter <span style={{ fg: theme.text.muted }}>上一处</span>
          </text>
        </Show>
        <text fg={theme.text.base} wrapMode="none" flexShrink={0}>
          esc <span style={{ fg: theme.text.muted }}>关闭</span>
        </text>
      </box>
    </box>
  )
}

export function useFindHighlight(part: () => FindPart) {
  const ctx = use()
  const theme = useTheme()
  let markdown: MarkdownRenderable | undefined
  let links: MarkdownInlineHook | undefined
  let filter: readonly string[] | undefined
  let painting = false
  let settling = false
  let cache: { pattern: RegExp; items: ShownItem[] } | undefined
  const current = createMemo(() => {
    const match = ctx.find.current()
    return match?.messageID === part().messageID && match.partID === part().partID ? match.occurrence : -1
  })
  const paintMatch = <Chunk extends { bg?: RGBA }>(chunk: Chunk) => ({ ...chunk, bg: theme.find.background.match })
  const paintCurrent = <Chunk extends { fg?: RGBA; bg?: RGBA }>(chunk: Chunk) => ({
    ...chunk,
    fg: theme.find.text.current,
    bg: theme.find.background.current,
  })

  const prose: MarkdownInlineHook = (spans, context) => {
    const linked = links ? links(spans, context) : spans
    const pattern = ctx.find.pattern()
    if (!pattern) return linked
    cache = undefined
    if (!settling) {
      settling = true
      queueMicrotask(settle)
    }
    return paintChunks(linked, findRanges(linked.map((span) => span.text).join(""), pattern), paintMatch)
  }

  function settle() {
    settling = false
    const pattern = ctx.find.pattern()
    if (!pattern || !markdown || markdown.isDestroyed) return
    const items = shown(pattern)
    ctx.find.counted(part(), pattern, count(items))
    const occurrence = current()
    const item = items.find((item) => occurrence < item.first + item.ranges.length)
    const range = item?.ranges[occurrence - item.first]
    if (occurrence !== -1 && range) item?.mark?.(range, occurrence)
  }

  function shown(pattern: RegExp) {
    if (cache?.pattern === pattern) return cache.items
    const pieces = (markdown?.blocks ?? []).flatMap(({ renderable: node }): Omit<ShownItem, "first">[] => {
      if (node instanceof TextRenderable)
        return [
          {
            node,
            ranges: findRanges(node.plainText, pattern),
            mark: (range, occurrence) => {
              node.content = new StyledText(paintChunks(node.content.chunks, [range], paintCurrent))
              ctx.find.located({ ...part(), occurrence }, textRow(node, range.start))
            },
          },
        ]
      if (node instanceof CodeRenderable) return [{ node, ranges: findRanges(node.content, pattern) }]
      if (!(node instanceof TextTableRenderable)) return []
      return node.content.flatMap((row, r) =>
        row.flatMap((cell, c): Omit<ShownItem, "first">[] => {
          if (!cell) return []
          const mark = (range: FindRange, occurrence: number) => {
            node.content = node.content.map((cells, i) =>
              i === r
                ? cells.map((value, j) => (j === c && value ? paintChunks(value, [range], paintCurrent) : value))
                : cells,
            )
            ctx.find.located({ ...part(), occurrence }, () =>
              node.isDestroyed ? undefined : node.y + Math.floor((node.height * r) / node.content.length),
            )
          }
          return [{ node, ranges: findRanges(cell.map((chunk) => chunk.text).join(""), pattern), mark }]
        }),
      )
    })
    let first = 0
    const items = pieces.map((piece) => {
      const item = { ...piece, first }
      first += piece.ranges.length
      return item
    })
    cache = { pattern, items }
    return items
  }

  function code(this: CodeRenderable, chunks: TextChunk[], context: ChunkRenderContext) {
    const pattern = ctx.find.pattern()
    if (!pattern) return chunks
    const item = shown(pattern).find((item) => item.node === this)
    if (!item?.ranges.length) return chunks
    const occurrence = current()
    const ranges = findRanges(context.content, pattern).map((range, index) => ({
      ...range,
      current: item.first + index === occurrence,
    }))
    const display = displayRanges(chunks, context.sourceRanges ?? [], ranges)
    const target = display.find((range) => range.current)
    if (target) ctx.find.located({ ...part(), occurrence }, textRow(this, target.start))
    return paintChunks(chunks, display, (chunk, range) => (range.current ? paintCurrent(chunk) : paintMatch(chunk)))
  }

  function attach(node: Renderable, rerun: boolean) {
    if (node instanceof CodeRenderable) {
      const callback = node.onChunks
      if (rerun && callback === code) {
        node.onChunks = undefined
        node.onChunks = callback
      }
      if (!callback) node.onChunks = code
    }
    node.getChildren().forEach((child) => attach(child, rerun))
  }

  createEffect(
    on([ctx.find.pattern, current, () => part().text, ctx.markdownMode], ([pattern, occurrence], previous) => {
      if (!markdown) return
      cache = undefined
      const matches = pattern ? count(shown(pattern)) : 0
      if (pattern) ctx.find.counted(part(), pattern, matches)
      const moved = !previous || previous[0] !== pattern || previous[1] !== occurrence
      if (!moved && painting === matches > 0) {
        if (painting) attach(markdown, false)
        return
      }
      if (!painting && matches === 0) return
      painting = matches > 0
      markdown.inlineHookFilter = painting ? undefined : filter
      markdown.rerunInlineHook(() => true)
      attach(markdown, true)
    }),
  )

  return (renderable: MarkdownRenderable) => {
    markdown = renderable
    links = renderable.inlineHook
    filter = renderable.inlineHookFilter
    renderable.inlineHook = prose
  }
}

type ShownItem = {
  node: Renderable
  ranges: FindRange[]
  first: number
  mark?: (range: FindRange, occurrence: number) => void
}

const count = (items: readonly ShownItem[]) => items.reduce((total, item) => total + item.ranges.length, 0)

const textRow = (node: TextBufferRenderable, offset: number) => () =>
  node.isDestroyed ? undefined : node.y + offsetRow(node.lineInfo, node.plainText, offset)

export function FindText(props: { part: FindPart; fg: TextRenderable["fg"] }) {
  const ctx = use()
  const theme = useTheme()
  let node: TextRenderable | undefined
  const current = createMemo(() => {
    const match = ctx.find.current()
    return match?.messageID === props.part.messageID && match.partID === props.part.partID ? match.occurrence : -1
  })
  const ranges = createMemo(() => findRanges(props.part.text, ctx.find.pattern()))
  const links = createMemo(() => urlRanges(props.part.text))
  const pieces = createMemo(() => {
    const cuts = [
      ...new Set([
        0,
        ...[...ranges(), ...links()].flatMap((range) => [range.start, range.end]),
        props.part.text.length,
      ]),
    ].sort((a, b) => a - b)
    return cuts.slice(1).map((end, index) => {
      const start = cuts[index]!
      const occurrence = ranges().findIndex((range) => range.start <= start && start < range.end)
      return {
        text: props.part.text.slice(start, end),
        occurrence: occurrence === -1 ? undefined : occurrence,
        href: links().find((link) => link.start <= start && start < link.end)?.href,
      }
    })
  })
  const found = (occurrence: number | undefined) => {
    if (occurrence === undefined) return {}
    if (occurrence === current()) return { fg: theme.find.text.current, bg: theme.find.background.current }
    return { bg: theme.find.background.match }
  }

  createEffect(() => {
    const occurrence = current()
    const range = ranges()[occurrence]
    if (node && range) ctx.find.located({ ...props.part, occurrence }, textRow(node, range.start))
  })

  return (
    <text ref={node} fg={props.fg}>
      <For each={pieces()}>
        {(piece) => (
          <Show when={piece.href} fallback={<span style={found(piece.occurrence)}>{piece.text}</span>}>
            {(href) => (
              <a href={href()} style={{ fg: theme.markdown.link, underline: true, ...found(piece.occurrence) }}>
                {piece.text}
              </a>
            )}
          </Show>
        )}
      </For>
    </text>
  )
}
