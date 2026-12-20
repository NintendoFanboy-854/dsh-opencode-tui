import { createMemo, createSignal, For, Show } from "solid-js"
import { useMedia } from "../../context/media"
import { useTheme } from "../../context/theme"
import { computeFittedMediaCells } from "../../util/media"
import { stringWidth } from "../../util/string-width"
import { mediaName, type MediaItem } from "./model"
import { createMediaClick, MediaTile } from "./tile"

export type StripTileSize = Readonly<{ width: number; height: number }>

export type StripLayoutOptions = Readonly<{
  cellAspect?: number
  getDimensions?: (item: MediaItem) => { width: number; height: number } | undefined
  singleImage?: boolean
}>

export function keepMediaItems(previous: readonly MediaItem[], next: readonly MediaItem[]) {
  const ids = new Map(previous.map((item) => [item.id, item]))
  const items = next.map((item) => {
    const old = ids.get(item.id)
    return old &&
      (old.path ? old.path === item.path : old.uri === item.uri) &&
      old.location?.directory === item.location?.directory &&
      old.location?.workspaceID === item.location?.workspaceID &&
      old.width === item.width &&
      old.height === item.height &&
      old.orientation === item.orientation
      ? old
      : item
  })
  return items.length === previous.length && items.every((item, index) => item === previous[index]) ? previous : items
}

function scaleProportional(tiles: readonly StripTileSize[], scale: number, maxCols?: number): StripTileSize[] {
  return tiles.map((tile) => {
    const nextCols = Math.max(2, Math.floor(tile.width * scale))
    const width = maxCols !== undefined ? Math.min(maxCols, nextCols) : nextCols
    const height = Math.max(2, Math.round(tile.height * (width / Math.max(1, tile.width))))
    return { width, height }
  })
}

export function stripLayout(
  items: readonly MediaItem[],
  width: number,
  height: number,
  options?: StripLayoutOptions,
): StripTileSize[] {
  if (items.length === 0) return []
  const safeHeight = Math.max(2, Math.floor(height))
  const safeWidth = Math.max(6, Math.floor(width))
  const aspect = options?.cellAspect && Number.isFinite(options.cellAspect) && options.cellAspect > 0 ? options.cellAspect : 2
  const single = options?.singleImage === true && items.length === 1

  const fitted: StripTileSize[] = items.map((item) => {
    const dims =
      options?.getDimensions?.(item) ??
      (item.width && item.height && item.width > 0 && item.height > 0
        ? { width: item.width, height: item.height }
        : undefined)
    if (dims) {
      const cells = computeFittedMediaCells(dims, safeWidth, safeHeight, aspect)
      return { width: cells.cols, height: cells.rows }
    }
    if (item.kind === "video") {
      const cells = computeFittedMediaCells({ width: 16, height: 9 }, safeWidth, safeHeight, aspect)
      return { width: cells.cols, height: cells.rows }
    }
    const fallbackWidth = Math.max(2, Math.min(safeWidth, Math.round(safeHeight * aspect)))
    return { width: single ? fallbackWidth : Math.max(2, fallbackWidth), height: safeHeight }
  })

  const totalWidth = (list: readonly StripTileSize[]) =>
    list.reduce((sum, tile) => sum + tile.width, 0) + Math.max(0, list.length - 1)

  if (totalWidth(fitted) <= safeWidth) return fitted

  if (fitted.length === 1) {
    const first = fitted[0]!
    const scale = safeWidth / Math.max(1, first.width)
    return scaleProportional([first], scale, safeWidth)
  }

  // Try proportional dual-axis scaling for 2–3 images if height remains readable (>= 4).
  if (fitted.length <= 3) {
    const availForTiles = Math.max(2, safeWidth - (fitted.length - 1))
    const sumCols = fitted.reduce((sum, tile) => sum + tile.width, 0)
    const scale = availForTiles / Math.max(1, sumCols)
    const minScaledHeight = Math.min(...fitted.map((tile) => Math.round(tile.height * scale)))
    const minScaledWidth = Math.min(...fitted.map((tile) => Math.floor(tile.width * scale)))
    if (minScaledHeight >= 4 && minScaledWidth >= 2) {
      return scaleProportional(fitted, scale)
    }
  }

  // Fold overflow items into an exact-width `+N 张` badge.
  let bestCount = 1
  for (let count = fitted.length - 1; count >= 1; count--) {
    const badgeWidth = stringWidth(`+${items.length - count} 张`) + 2
    const used = totalWidth(fitted.slice(0, count)) + 1 + badgeWidth
    if (used <= safeWidth) {
      bestCount = count
      break
    }
  }

  const badgeWidth = stringWidth(`+${items.length - bestCount} 张`) + 2
  const room = Math.max(2, safeWidth - 1 - badgeWidth)
  const visible = fitted.slice(0, bestCount)
  if (totalWidth(visible) <= room) return visible

  const sumVisible = visible.reduce((sum, tile) => sum + tile.width, 0)
  const availVisible = Math.max(2, room - (visible.length - 1))
  const scale = availVisible / Math.max(1, sumVisible)
  return scaleProportional(visible, scale, availVisible)
}

export function stripTiles(
  items: readonly MediaItem[],
  width: number,
  height: number,
  options?: StripLayoutOptions,
): number[] {
  return stripLayout(items, width, height, options).map((tile) => tile.width)
}

export function MediaStrip(props: {
  items: readonly MediaItem[]
  width: number
  height: number
  singleImage?: boolean
  inViewerFilmstrip?: boolean
  onOpen: (index: number) => void
}) {
  const media = useMedia()
  const theme = useTheme()
  const [expanded, setExpanded] = createSignal(false)
  const isSixelOrWt = () =>
    media.protocol() === "sixel" || (media.protocol() !== "kitty" && Boolean(process.env.WT_SESSION))
  const shouldDefaultCollapse = () =>
    !props.inViewerFilmstrip && (props.items.length >= 3 || (props.items.length >= 2 && isSixelOrWt()))
  const collapsed = () => shouldDefaultCollapse() && !expanded()

  const safeHeight = () => Math.max(2, props.height || 6)
  const layout = createMemo(() =>
    stripLayout(props.items, props.width, safeHeight(), {
      cellAspect: media.cellAspect(),
      getDimensions: (item) => media.imageDimensions(item),
      singleImage: props.singleImage,
    }),
  )
  const count = () => layout().length
  const moreClick = createMediaClick(() => props.onOpen(count()))
  const previewClick = createMediaClick(() => props.onOpen(0))
  const expandClick = createMediaClick(() => setExpanded(true))
  const collapseClick = createMediaClick(() => setExpanded(false))
  const more = () => `+${props.items.length - count()} 张`
  const badgeHeight = () => Math.max(2, Math.min(safeHeight(), ...layout().map((tile) => tile.height)))
  const previewNames = () => {
    const sample = props.items.slice(0, 2).map(mediaName).join("、")
    return props.items.length > 2 ? `${sample}…` : sample
  }

  return (
    <Show
      when={!collapsed()}
      fallback={
        <box
          flexDirection="row"
          flexShrink={0}
          alignItems="center"
          gap={2}
          paddingX={1}
          height={1}
          maxWidth={Math.max(12, props.width)}
          backgroundColor={theme.background.raised.base}
        >
          <text fg={theme.text.base} wrapMode="none" truncate flexShrink={1} selectable={false} {...previewClick}>
            {`▣ 图片画廊（共 ${props.items.length} 张：${previewNames()}）`}
          </text>
          <text fg={theme.text.action.primary.base} wrapMode="none" flexShrink={0} selectable={false} {...previewClick}>
            [点击预览画廊]
          </text>
          <text fg={theme.text.muted} wrapMode="none" flexShrink={0} selectable={false} {...expandClick}>
            [展开缩略图]
          </text>
        </box>
      }
    >
      <box flexDirection="column" flexShrink={0} gap={0}>
        <Show when={shouldDefaultCollapse()}>
          <box flexDirection="row" alignItems="center" justifyContent="space-between" height={1} paddingX={1}>
            <text fg={theme.text.muted} wrapMode="none" selectable={false}>
              {`▣ 图片画廊（共 ${props.items.length} 张）`}
            </text>
            <text fg={theme.text.muted} wrapMode="none" selectable={false} {...collapseClick}>
              [收起缩略图]
            </text>
          </box>
        </Show>
        <box flexDirection="row" flexShrink={0} gap={1} alignItems="center">
          <For each={props.items.slice(0, count())}>
            {(item, index) => (
              <MediaTile
                item={item}
                width={layout()[index()]!.width}
                height={layout()[index()]!.height}
                inViewerFilmstrip={props.inViewerFilmstrip}
                onOpen={() => props.onOpen(index())}
              />
            )}
          </For>
          <Show when={count() < props.items.length}>
            <box
              width={stringWidth(more()) + 2}
              height={badgeHeight()}
              flexShrink={0}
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
      </box>
    </Show>
  )
}
