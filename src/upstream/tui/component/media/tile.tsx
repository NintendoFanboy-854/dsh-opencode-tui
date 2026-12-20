import { RGBA, type BoxRenderable, type MouseEvent, type TimerHandle, type VideoRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createSignal, createUniqueId, Match, onCleanup, Show, Switch } from "solid-js"
import { useMedia } from "../../context/media"
import { useTheme } from "../../context/theme"
import { isPlayableVideo, mediaName, type MediaItem } from "./model"
import { createImageSource, createVideoFile } from "./source"

const HOVER_REST_MS = 300

const KIND_LABELS: Record<MediaItem["kind"], string> = {
  image: "图片",
  video: "视频",
  other: "文件",
}

function opaque(color: RGBA) {
  return color.a === 1 ? color : RGBA.fromValues(color.r, color.g, color.b, 1)
}

export function MediaTile(props: {
  item: MediaItem
  width: number
  height: number
  inViewerFilmstrip?: boolean
  onOpen?: () => void
}) {
  const media = useMedia()
  const theme = useTheme()
  const renderer = useRenderer()
  const key = createUniqueId()
  const click = createMediaClick(() => props.onOpen?.())
  const poster = () => isPlayableVideo(props.item)
  const isImage = () => props.item.kind === "image"
  const active = () => media.activeTile() === key
  const tileWidth = () => Math.max(2, Math.round(props.width || 16))
  const tileHeight = () => Math.max(2, Math.round(props.height || 6))
  const [trackedMounted, setTrackedMounted] = createSignal(false)
  let box: BoxRenderable | undefined
  let hovered = false
  let rest: TimerHandle | undefined
  const release = () => {
    if (rest) renderer.clock.clearTimeout(rest)
    rest = undefined
    if (active()) media.setActiveTile(undefined)
  }
  const arm = () => {
    release()
    rest = renderer.clock.setTimeout(() => {
      rest = undefined
      media.setActiveTile(key)
    }, HOVER_REST_MS)
  }

  createEffect(() => {
    const shouldTrack = (poster() || (isImage() && !props.inViewerFilmstrip)) && Boolean(box)
    if (shouldTrack && box) {
      setTrackedMounted(true)
      onCleanup(() => {
        setTrackedMounted(false)
      })
      onCleanup(media.trackPoster(key, box))
    }
  })
  onCleanup(release)

  const overlayOpen = () => Boolean(media.viewer()) || media.dialogImagePreviewOpen()
  const scrollPaused = () => media.protocol() === "sixel" && media.scrolling()
  const imagePaused = () =>
    isImage() &&
    !props.inViewerFilmstrip &&
    (overlayOpen() || scrollPaused() || (trackedMounted() && media.protocol() === "sixel" && !media.posterShown(key)))

  return (
    <box
      ref={(element: BoxRenderable) => (box = element)}
      width={tileWidth()}
      height={tileHeight()}
      flexShrink={0}
      position="relative"
      backgroundColor={opaque(theme.background.raised.base)}
      onMouseOver={() => {
        hovered = true
        if (poster() && !active() && !rest) arm()
      }}
      onMouseOut={() => {
        hovered = false
        queueMicrotask(() => !hovered && release())
      }}
      {...click}
    >
      <Switch fallback={<TileLabel item={props.item} />}>
        <Match when={isImage() && imagePaused()}>
          <box
            width={tileWidth()}
            height={tileHeight()}
            backgroundColor={opaque(theme.background.raised.base)}
          >
            <TileLabel item={props.item} />
          </box>
        </Match>
        <Match when={isImage()}>
          <TileImage item={props.item} width={tileWidth()} height={tileHeight()} />
        </Match>
        <Match when={poster() && (active() || media.posterOpen(key))}>
          <TileVideo item={props.item} active={active()} width={tileWidth()} height={tileHeight()} />
        </Match>
        <Match when={poster() && media.posterShown(key)}>
          <TileLabel item={props.item} text={`▶ ${mediaName(props.item)}`} />
        </Match>
        <Match when={poster()}>{null}</Match>
      </Switch>
    </box>
  )
}

function TileLabel(props: { item: MediaItem; text?: string }) {
  const theme = useTheme()
  const kindLabel = () => KIND_LABELS[props.item.kind] ?? "文件"
  return (
    <box width="100%" height="100%" alignItems="center" justifyContent="center">
      <text fg={theme.text.muted} wrapMode="none" truncate selectable={false}>
        {props.text ?? (props.item.name ? `${kindLabel()} · ${mediaName(props.item)}` : kindLabel())}
      </text>
    </box>
  )
}

export function TileImage(props: {
  item: MediaItem
  width?: number
  height?: number
  onLoad?: (loaded: { width: number; height: number }) => void
  onError?: () => void
}) {
  const media = useMedia()
  const source = createImageSource(() => props.item)
  return (
    <Show when={!source.failed()} fallback={<TileLabel item={props.item} text="无法加载图片预览" />}>
      <image
        source={source.source()}
        fit="fit"
        protocol="auto"
        width={props.width && props.width > 0 ? props.width : "100%"}
        height={props.height && props.height > 0 ? props.height : "100%"}
        onLoad={(loaded) => {
          if (loaded.width > 0 && loaded.height > 0 && !media.imageDimensions(props.item)) {
            media.recordImageDimensions(props.item.uri, {
              width: loaded.width,
              height: loaded.height,
              rawWidth: loaded.width,
              rawHeight: loaded.height,
            })
          }
          props.onLoad?.(loaded)
        }}
        onError={() => {
          source.onError()
          props.onError?.()
        }}
      />
    </Show>
  )
}

function TileVideo(props: { item: MediaItem; active: boolean; width?: number; height?: number }) {
  const media = useMedia()
  const theme = useTheme()
  const file = createVideoFile(() => props.item)
  const [video, setVideo] = createSignal<VideoRenderable>()
  const [duration, setDuration] = createSignal<number>()
  const [broken, setBroken] = createSignal<string>()

  createEffect(() => {
    const player = video()
    if (!player) return
    if (props.active) return player.play()
    const poster = posterTime(duration() ?? 0)
    if (player.paused && player.currentTime === poster) return
    player.pause()
    player.seek(poster)
  })

  return (
    <Show
      when={!file().failed && (broken() === undefined || broken() !== file().path)}
      fallback={<TileLabel item={props.item} />}
    >
      <Show when={file().path}>
        {(path) => {
          onCleanup(() => setVideo(undefined))
          return (
            <>
              <video
                ref={setVideo}
                audio={false}
                source={path()}
                loop
                fit="fit"
                maxFps={media.thumbnailFps()}
                width={props.width && props.width > 0 ? props.width : "100%"}
                height={props.height && props.height > 0 ? props.height : "100%"}
                onReady={(metadata) => {
                  setDuration(metadata.duration)
                  media.noteDuration(props.item, metadata.duration)
                }}
                onError={() => setBroken(path())}
              />
              <box position="absolute" left={0} bottom={0} zIndex={1} backgroundColor={theme.background.raised.high}>
                <text fg={theme.text.base} wrapMode="none" selectable={false}>
                  {duration() === undefined ? "▶" : `▶ ${formatDuration(duration()!)}`}
                </text>
              </box>
            </>
          )
        }}
      </Show>
    </Show>
  )
}

export function createMediaClick(run: () => void) {
  const renderer = useRenderer()
  let pressRect: { x: number; y: number; width: number; height: number } | undefined
  return {
    onMouseDown: (event: MouseEvent) => {
      if (event.button !== 0) {
        pressRect = undefined
        return
      }
      const element = event.currentTarget
      pressRect = element
        ? { x: element.x, y: element.y, width: element.width, height: element.height }
        : { x: event.x, y: event.y, width: 1, height: 1 }
    },
    onMouseUp: (event: MouseEvent) => {
      const pressed = pressRect
      pressRect = undefined
      if (!pressed || event.button !== 0 || event.isDragging || renderer.getSelection()?.getSelectedText()) return
      const element = event.currentTarget
      const inCurrent =
        element !== null &&
        element !== undefined &&
        event.x >= element.x - 1 &&
        event.x < element.x + element.width + 1 &&
        event.y >= element.y - 1 &&
        event.y < element.y + element.height + 1
      const inPressed =
        event.x >= pressed.x - 1 &&
        event.x < pressed.x + pressed.width + 1 &&
        event.y >= pressed.y - 1 &&
        event.y < pressed.y + pressed.height + 1
      if (!inCurrent && !inPressed) return
      event.stopPropagation()
      run()
    },
  }
}

export function posterTime(duration: number) {
  return duration < 3 ? 0 : Math.min(duration * 0.1, 30)
}

export function formatDuration(seconds: number) {
  const total = Math.max(0, Math.round(seconds))
  const minutes = Math.floor(total / 60)
  const clock = `${minutes % 60}:${String(total % 60).padStart(2, "0")}`
  return total >= 3600 ? `${Math.floor(total / 3600)}:${clock.padStart(5, "0")}` : clock
}
