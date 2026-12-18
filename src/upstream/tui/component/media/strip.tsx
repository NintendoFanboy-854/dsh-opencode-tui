import { createMemo, For, Show } from "solid-js"
import { useTheme } from "../../context/theme"
import { stringWidth } from "../../util/string-width"
import type { MediaItem } from "./model"
import { createMediaClick, MediaTile } from "./tile"

export function keepMediaItems(previous: readonly MediaItem[], next: readonly MediaItem[]) {
  const ids = new Map(previous.map((item) => [item.id, item]))
  const items = next.map((item) => {
    const old = ids.get(item.id)
    return old &&
      (old.path ? old.path === item.path : old.uri === item.uri) &&
      old.location?.directory === item.location?.directory &&
      old.location?.workspaceID === item.location?.workspaceID
      ? old
      : item
  })
  return items.length === previous.length && items.every((item, index) => item === previous[index]) ? previous : items
}

export function stripTiles(items: readonly MediaItem[], width: number, height: number) {
  const safeHeight = Math.max(2, height)
  const safeWidth = Math.max(6, width)
  const widths = items.map((item) => Math.max(4, Math.round(safeHeight * (item.kind === "video" ? 32 / 9 : 2))))
  let used = -1
  const ends = widths.map((tile) => (used += tile + 1))
  if (used <= safeWidth) return widths
  const reserve = stringWidth(`+${items.length} 张`) + 3
  const hidden = ends.findIndex((end) => end + reserve > safeWidth)
  const count = Math.max(1, hidden === -1 ? items.length : hidden)
  const room = Math.max(4, safeWidth - (count < items.length ? reserve : 0))
  return widths.slice(0, count).map((tile) => Math.min(room, tile))
}

export function MediaStrip(props: {
  items: readonly MediaItem[]
  width: number
  height: number
  onOpen: (index: number) => void
}) {
  const theme = useTheme()
  const safeHeight = () => Math.max(2, props.height || 6)
  const tiles = createMemo(() => stripTiles(props.items, props.width, safeHeight()))
  const count = () => tiles().length
  const moreClick = createMediaClick(() => props.onOpen(count()))
  const more = () => `+${props.items.length - count()} 张`

  return (
    <box flexDirection="row" flexShrink={0} gap={1}>
      <For each={props.items.slice(0, count())}>
        {(item, index) => (
          <MediaTile
            item={item}
            width={tiles()[index()]!}
            height={safeHeight()}
            onOpen={() => props.onOpen(index())}
          />
        )}
      </For>
      <Show when={count() < props.items.length}>
        <box
          width={stringWidth(more()) + 2}
          height={safeHeight()}
          alignItems="center"
          justifyContent="center"
          backgroundColor={theme.background.raised.base}
          {...moreClick}
        >
          <text fg={theme.text.muted} wrapMode="none" selectable={false}>
            {more()}
          </text>
        </box>
      </Show>
    </box>
  )
}
