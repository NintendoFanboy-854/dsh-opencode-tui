import type { BoxRenderable, MouseEvent, TimerHandle, VideoRenderable } from "@opentui/core"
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

export function MediaTile(props: { item: MediaItem; width: number; height: number; onOpen?: () => void }) {
  const media = useMedia()
  const theme = useTheme()
  const renderer = useRenderer()
  const key = createUniqueId()
  const click = createMediaClick(() => props.onOpen?.())
  const poster = () => isPlayableVideo(props.item)
  const active = () => media.activeTile() === key
  const tileWidth = () => Math.max(4, Math.floor(props.width || 16))
  const tileHeight = () => Math.max(2, Math.floor(props.height || 6))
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
    if (poster() && box) onCleanup(media.trackPoster(key, box))
  })
  onCleanup(release)

  return (
    <box
      ref={(element: BoxRenderable) => (box = element)}
      width={tileWidth()}
      height={tileHeight()}
      flexShrink={0}
      position="relative"
      backgroundColor={theme.background.raised.base}
      onMouseOver={() => {
        hovered = true
        if (poster() && !active() && !rest) arm()
      }}
      onMouseMove={() => rest && arm()}
      onMouseOut={() => {
        hovered = false
        queueMicrotask(() => !hovered && release())
      }}
      {...click}
    >
      <Switch fallback={<TileLabel item={props.item} />}>
        <Match when={props.item.kind === "image"}>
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

export function TileImage(props: { item: MediaItem; width?: number; height?: number }) {
  const source = createImageSource(() => props.item)
  return (
    <Show when={!source.failed()} fallback={<TileLabel item={props.item} text="无法加载图片预览" />}>
      <image
        source={source.source()}
        fit="cover"
        protocol="auto"
        width={props.width && props.width > 0 ? props.width : "100%"}
        height={props.height && props.height > 0 ? props.height : "100%"}
        onError={source.onError}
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
                fit="cover"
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
  let pressed = false
  return {
    onMouseDown: (event: MouseEvent) => (pressed = event.button === 0),
    onMouseUp: (event: MouseEvent) => {
      const press = pressed
      pressed = false
      if (!press || event.button !== 0 || event.isDragging || renderer.getSelection()?.getSelectedText()) return
      const element = event.currentTarget!
      if (event.x < element.x || event.x >= element.x + element.width) return
      if (event.y < element.y || event.y >= element.y + element.height) return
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
