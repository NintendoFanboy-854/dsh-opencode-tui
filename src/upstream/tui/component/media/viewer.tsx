import {
  CliRenderEvents,
  RGBA,
  TextAttributes,
  type BoxRenderable,
  type MouseEvent,
  type Renderable,
  type TimerHandle,
} from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { useTerminalDimensions } from "../../util/terminal-dimensions"
import { batch, createEffect, createMemo, createSignal, For, Match, on, onCleanup, Show, Switch } from "solid-js"
import { useNewDesigns } from "../../config"
import { Keymap } from "../../context/keymap"
import { MEDIA_VIEWER_Z_INDEX, useMedia, type MediaViewerRequest } from "../../context/media"
import { useTuiTerminalEnvironment } from "../../context/runtime"
import { useTheme } from "../../context/theme"
import { useDialog } from "../../ui/dialog"
import { usePathActions } from "../../ui/working-directory-actions"
import { Locale } from "../../util/locale"
import { PNG_VIEWER_BG_LABELS, precompositePngForTerminal, type PngViewerBgMode } from "../../util/media"
import { stringWidth } from "../../util/string-width"
import { statSync } from "node:fs"
import path from "node:path"
import { resolveRawImageSource } from "./file"
import { isPlayableVideo, mediaName, mediaPath, type MediaItem } from "./model"
import { Control, createTransport, TransportControls } from "./seek-bar"
import { createVideoFile, useMediaSources } from "./source"
import { createMediaClick, formatDuration, TileImage } from "./tile"
import { actualZoom, fillZoom, initialView, layoutView, panBy, zoomAt, type Size, type ZoomView } from "./zoom"

const CARD_HEIGHT = 4
const CARD_GAP = 2
const OSD_MS = 1_200
const PLAYABLE_HINT = "预览器支持播放编码为 H.264 视频与 AAC 音频的 MP4、MOV、M4V 文件。"
const KEYS = [
  {
    title: "播放控制",
    keys: [
      ["space", "播放或暂停"],
      ["⇧← ⇧→", "快退 / 快进 5 秒"],
      [", .", "逐帧后退 / 前进"],
      ["0–9", "跳转至 0–90%"],
      ["↑ ↓", "调整音量"],
      ["m", "静音切换"],
      ["l", "循环播放"],
    ],
  },
  {
    title: "浏览切换",
    keys: [
      ["← →", "上一张 / 下一张"],
      ["p", "画中画小窗"],
      ["esc", "关闭"],
    ],
  },
  {
    title: "视图操作",
    keys: [
      ["+ -", "放大 / 缩小"],
      ["f", "切换适应 / 填满 / 原始尺寸"],
      ["r", "重置缩放"],
      ["⇧← ⇧→", "平移已放大的画面"],
      ["拖拽", "平移已放大的画面"],
      ["i", "查看媒体详情"],
      ["b", "切换背景底色 (棋盘格/纯黑/纯白)"],
      ["c", "复制文件路径"],
      ["?", "快捷键帮助"],
    ],
  },
]

function padRightColumns(label: string, targetCols: number): string {
  const gap = Math.max(1, targetCols - stringWidth(label))
  return label + " ".repeat(gap)
}

/** The fullscreen viewer over a gallery, shown while `useMedia().viewer()` holds a request. */
export function MediaViewer(props: { request: MediaViewerRequest }) {
  const media = useMedia()
  const dialog = useDialog()
  const keymap = Keymap.use()
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const theme = useTheme()
  const newDesigns = useNewDesigns()
  const closeClick = createMediaClick(media.closeViewer)
  const prevClick = createMediaClick(() => go(index() - 1))
  const nextClick = createMediaClick(() => go(index() + 1))
  const localServer = useTuiTerminalEnvironment().localServer !== false
  const fileActions = usePathActions({
    title: () => mediaName(current()),
    path: () => mediaPath(current()),
    folder: () => {
      const file = mediaPath(current())
      return file && (current().path || localServer) ? path.dirname(file) : undefined
    },
  })
  const nameClick = createMediaClick(fileActions.onMouseUp)
  const items = props.request.items
  const remote = renderer.capabilities?.remote === true

  const [index, setIndex] = createSignal(Math.max(0, Math.min(items.length - 1, props.request.index)))
  const [image, setImage] = createSignal<Size>()
  const [error, setError] = createSignal<string[]>()
  const [view, setView] = createSignal<ZoomView>()
  const [stage, setStage] = createSignal<Size>({ width: 0, height: 0 })
  const [muted, setMuted] = createSignal(props.request.muted ?? false)
  const [volume, setVolume] = createSignal(props.request.volume ?? 1)
  const [loop, setLoop] = createSignal(props.request.loop ?? false)
  const [info, setInfo] = createSignal(false)
  const [keys, setKeys] = createSignal(false)
  let start: Partial<MediaViewerRequest> = props.request
  const transport = createMemo(on(index, () => createTransport(start)))
  const [keyListHeight, setKeyListHeight] = createSignal(0)
  const [keyScroll, setKeyScroll] = createSignal(0)
  const roomy = () => dimensions().height >= 22
  const filmstrip = () => items.length > 1 && dimensions().height >= 24
  const keyOverflow = () => Math.max(0, keyListHeight() - dimensions().height + 4 + (roomy() ? 1 : 0))
  const keyOffset = () => Math.min(keyScroll(), keyOverflow())
  const scrollKeys = (rows: number) => setKeyScroll(Math.max(0, Math.min(keyOverflow(), keyOffset() + rows)))

  const current = () => items[index()]!
  const failure = createMemo(() => error() ?? unsupported(current()))
  const playable = () => current().kind === "video" && !failure()
  const video = () => (playable() ? transport().player() : undefined)
  const metadata = () => transport().metadata()
  const facts = () => metadata() ?? image()

  const fallbackStage = createMemo<Size>(() => {
    const headerRows = (roomy() ? 1 : 0) + 1 + (roomy() ? 1 : 0)
    const controlRows =
      (playable() ? 1 + (roomy() ? 1 : 0) : 0) +
      (filmstrip() ? CARD_HEIGHT + 2 : 0) +
      (roomy() ? 1 : 0)
    return {
      width: Math.max(8, dimensions().width),
      height: Math.max(4, dimensions().height - headerRows - controlRows),
    }
  })
  const effectiveStage = createMemo<Size>(() => ({
    width: stage().width > 0 ? stage().width : fallbackStage().width,
    height: stage().height > 0 ? stage().height : fallbackStage().height,
  }))

  const geometry = createMemo(() => {
    const source = facts()
    const area = effectiveStage()
    if (!source?.width || !source.height || area.width < 1 || area.height < 1) return undefined
    return { source, stage: area, cellAspect: media.cellAspect() }
  })
  const layout = createMemo(() => {
    const value = geometry()
    return value && layoutView(value, view() ?? initialView(value.source))
  })
  const zoomed = () => (layout()?.view.zoom ?? 1) > 1
  const percent = () => `${Math.round(layout()!.scale * media.cellPixels() * 100)}%`
  const fps = () => metadata()?.fps || 30

  let focused = renderer.currentFocusedRenderable
  focused?.blur()
  const hold = (renderable: Renderable | null) => {
    if (!renderable || dialog.stack.length > 0) return
    focused = renderable
    renderable.blur()
  }
  renderer.on(CliRenderEvents.FOCUSED_RENDERABLE, hold)
  onCleanup(() => {
    renderer.off(CliRenderEvents.FOCUSED_RENDERABLE, hold)
    setTimeout(() => {
      if (!focused || focused.isDestroyed || dialog.stack.length > 0 || renderer.currentFocusedRenderable) return
      focused.focus()
    }, 1)
  })
  onCleanup(keymap.mode.push("modal"))

  const [osd, setOsd] = createSignal<string>()
  let osdTimer: TimerHandle | undefined
  function flash(message: string) {
    if (osdTimer) renderer.clock.clearTimeout(osdTimer)
    osdTimer = renderer.clock.setTimeout(() => setOsd(undefined), OSD_MS)
    setOsd(message)
  }
  onCleanup(() => osdTimer && renderer.clock.clearTimeout(osdTimer))

  const [bgMode, setBgMode] = createSignal<PngViewerBgMode>("checker")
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
  onCleanup(() => {
    if (clearTimer) renderer.clock.clearTimeout(clearTimer)
  })
  scheduleWipe()

  function cycleBg() {
    const order: readonly PngViewerBgMode[] = ["checker", "black", "white"]
    const next = order[(order.indexOf(bgMode()) + 1) % order.length]!
    setBgMode(next)
    flash(`背景: ${PNG_VIEWER_BG_LABELS[next]}`)
  }
  const bgClick = createMediaClick(cycleBg)

  function go(next: number) {
    if (items.length < 2) return
    const target = (next + items.length) % items.length
    if (target === index()) return
    start = {}
    scheduleWipe()
    batch(() => {
      setIndex(target)
      setImage(undefined)
      setError(undefined)
      setView(undefined)
    })
  }

  function seek(target: number, message?: string) {
    if (!video()) return
    transport().seek(target)
    if (message) flash(message)
  }

  function step(frames: number) {
    const player = video()
    if (!player) return
    player.pause()
    seek((Math.round(transport().position() * fps()) + frames) / fps(), frames > 0 ? "下一帧" : "上一帧")
  }

  function zoom(next: (value: NonNullable<ReturnType<typeof geometry>>, view: ZoomView) => ZoomView, label?: string) {
    const value = geometry()
    if (!value) return
    setView(next(value, layout()!.view))
    flash(label ?? (zoomed() ? `缩放 ${percent()}` : "适应窗口"))
  }

  function arrow(dx: number, dy: number) {
    if (keys() && dy !== 0) return scrollKeys(dy)
    if (current().kind === "image" && !zoomed()) return
    const area = effectiveStage()
    if (current().kind === "image")
      return setView(
        panBy(geometry()!, layout()!.view, -dx * Math.ceil(area.width / 8), -dy * Math.ceil(area.height / 8)),
      )
    if (dx !== 0) return seek(transport().position() + dx * 5, dx > 0 ? "+5 秒" : "−5 秒")
    if (!video()) return
    setVolume((value) => Math.round(Math.max(0, Math.min(1, value - dy * 0.1)) * 10) / 10)
    flash(`音量 ${Math.round(volume() * 100)}%`)
  }

  function pip() {
    const player = video()
    if (!player) return
    const playback = {
      time: transport().position(),
      playing: player.playing,
      muted: muted(),
      volume: volume(),
      loop: loop(),
    }
    batch(() => {
      media.closeViewer()
      media.openPip(current(), playback)
    })
  }

  createEffect(
    on(
      keymap.mode.current,
      (mode) => {
        if (mode === "modal") return
        if (video()?.playing) return pip()
        media.closeViewer()
      },
      { defer: true },
    ),
  )

  const toggleMute = () => {
    setMuted((value) => !value)
    flash(muted() ? "已静音" : `音量 ${Math.round(volume() * 100)}%`)
  }
  const toggleLoop = () => {
    setLoop((value) => !value)
    flash(loop() ? "已开启循环" : "已关闭循环")
  }
  const command = (bind: string, title: string, run: () => void) => ({ bind, title, group: "媒体", run })
  Keymap.createLayer(() => ({
    mode: "modal",
    enabled: dialog.stack.length === 0,
    commands: [
      command("escape,q,ctrl+c", "关闭", () => {
        if (keys() || info()) return batch(() => (setKeys(false), setInfo(false)))
        media.closeViewer()
      }),
      command("[,pageup", "上一张", () => go(index() - 1)),
      command("],pagedown", "下一张", () => go(index() + 1)),
      command("left", "上一张", () => go(index() - 1)),
      command("right", "下一张", () => go(index() + 1)),
      command("up", "向上平移或增大音量", () => arrow(0, -1)),
      command("down", "向下平移或减小音量", () => arrow(0, 1)),
      command("shift+left", "向左平移或快退", () => arrow(-1, 0)),
      command("shift+right", "向右平移或快进", () => arrow(1, 0)),
      command("shift+up", "向上平移", () => arrow(0, -1)),
      command("shift+down", "向下平移", () => arrow(0, 1)),
      command("space", "播放或暂停", () => video() && transport().toggle()),
      command(".", "下一帧", () => step(1)),
      ...Array.from({ length: 10 }, (_, digit) =>
        command(String(digit), `跳转至 ${digit * 10}%`, () => seek(((metadata()?.duration ?? 0) * digit) / 10)),
      ),
      command("m", "静音切换", toggleMute),
      command("l", "循环播放", toggleLoop),
      command("+,=", "放大", () => zoom((value, view) => zoomAt(value, view, 1.5))),
      command("-", "缩小", () => zoom((value, view) => zoomAt(value, view, 1 / 1.5))),
      command("r", "重置缩放", () => zoom((value) => initialView(value.source), "适应窗口")),
      command("f", "切换适应、填满与原始尺寸", () => {
        const value = geometry()
        if (!value) return
        const fill = fillZoom(value)
        const actual = actualZoom(value, media.cellPixels())
        const target = [fill, actual].sort((a, b) => a - b).find((target) => target > layout()!.view.zoom + 1e-3) ?? 1
        zoom(
          (_, view) => ({ ...view, zoom: target }),
          target === 1 ? "适应窗口" : target === fill ? "填满窗口" : "原始尺寸",
        )
      }),
      command("i", "媒体详情", () => setInfo((value) => !value)),
      command("b", "切换背景底色", cycleBg),
      command("c", "复制路径", () => (mediaPath(current()) ? fileActions.copy() : flash("无可复制的文件路径"))),
      command("?,shift+?,shift+/", "快捷键说明", () => {
        setKeyScroll(0)
        setKeys((value) => !value)
      }),
      command("p", "画中画小窗", pip),
    ],
  }))

  onCleanup(
    keymap.intercept("key", (context) => {
      const event = context.event
      if (dialog.stack.length > 0 || event.ctrl || event.meta || (event.name !== "," && event.sequence !== ",")) return
      step(-1)
      context.consume()
    }),
  )

  createEffect(() => metadata() && media.noteDuration(current(), metadata()!.duration))

  const strip = createMemo(() => {
    const room = dimensions().width - 4 + CARD_GAP
    const width = Math.max(12, Math.min(18, Math.floor(room / items.length) - CARD_GAP))
    const count = Math.max(1, Math.min(items.length, Math.floor(room / (width + CARD_GAP))))
    const first = Math.max(0, Math.min(items.length - count, index() - Math.floor(count / 2)))
    return { width, items: items.slice(first, first + count) }
  })

  const [fileState, setFileState] = createSignal(renderer.kittyImageTransportStatus.fileState)
  createEffect(() => {
    if (!info()) return
    const read = () => setFileState(renderer.kittyImageTransportStatus.fileState)
    read()
    const timer = renderer.clock.setInterval(read, 1_000)
    onCleanup(() => renderer.clock.clearInterval(timer))
  })

  const infoRows = () => {
    const item = current()
    const area = layout()
    const bytes = item.path ? (statSync(item.path, { throwIfNoEntry: false })?.size ?? 0) : 0
    const rows = [
      ["名称", Locale.truncateMiddle(mediaName(item), 40)],
      ["类型", item.mime || item.kind],
      [
        "分辨率",
        facts()
          ? `${facts()!.width}×${facts()!.height}${(() => {
              const orientation = media.imageDimensions(item)?.orientation ?? item.orientation
              return orientation && orientation !== 1 ? ` (EXIF ${orientation})` : ""
            })()}`
          : "…",
      ],
      item.kind === "video" && ["时长", metadata() ? formatDuration(metadata()!.duration) : "…"],
      item.kind === "video" && ["帧率", metadata()?.fps ? `${+metadata()!.fps.toFixed(2)} fps` : "…"],
      item.kind === "video" && [
        "音频",
        !metadata()?.hasAudio
          ? "无音轨"
          : remote
            ? "远程会话已静音"
            : muted()
              ? "已静音"
              : `${Math.round(volume() * 100)}%`,
      ],
      item.kind === "video" && [
        "画质",
        transport().tier() ? `自适应降采样 (等级 ${transport().tier()})` : "原始画质",
      ],
      bytes > 0 && ["大小", bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} KB`],
      [
        "渲染协议",
        media.protocol() === "kitty"
          ? `Kitty 图形 · ${fileState() === "ready" ? "文件传输" : fileState() === "probing" ? "探测中" : "内联传输"}`
          : media.protocolDiagnostic(),
      ],
      [
        "缩放",
        area && zoomed()
          ? `${percent()} · ${area.crop.width}×${area.crop.height} (${area.crop.left},${area.crop.top})`
          : "适应窗口",
      ],
      mediaPath(item) && ["路径", Locale.truncateMiddle(mediaPath(item)!, 40)],
    ]
    return rows.filter((row): row is string[] => Array.isArray(row))
  }

  function VideoStage(stageProps: { item: MediaItem }) {
    const file = createVideoFile(() => stageProps.item)
    createEffect(() => {
      if (file().failed) setError(["无法加载此视频", "未能读取到视频数据。"])
    })
    return (
      <Show when={file().path}>
        {(source) => (
          <video
            audio={!remote}
            source={source()}
            muted={muted()}
            volume={volume()}
            loop={loop()}
            fit="fit"
            crop={layout()?.crop}
            width={effectiveStage().width}
            height={effectiveStage().height}
            {...transport().events}
            onError={(cause) => setError(["无法播放此视频", cause.message, PLAYABLE_HINT])}
          />
        )}
      </Show>
    )
  }

  function ImageStage(stageProps: { item: MediaItem }) {
    const sources = useMediaSources()
    const [rawState, setRawState] = createSignal<{ value?: string | Uint8Array; failed: boolean }>({ failed: false })
    createEffect(
      on(
        () => stageProps.item,
        (item) => {
          setRawState({ failed: false })
          let active = true
          onCleanup(() => {
            active = false
          })
          resolveRawImageSource(item, sources).then(
            (value) => active && setRawState({ value, failed: false }),
            () => active && setRawState({ failed: true }),
          )
        },
      ),
    )
    const displaySource = createMemo(() => {
      const raw = rawState().value
      if (raw instanceof Uint8Array) {
        return precompositePngForTerminal(raw, { variant: "viewer", bgMode: bgMode() })
      }
      return raw
    })
    createEffect(() => {
      if (rawState().failed) setError(["无法加载图片预览"])
    })
    return (
      <image
        id="media-viewer-image"
        source={displaySource()}
        fit="fit"
        crop={layout()?.crop}
        protocol="auto"
        width={effectiveStage().width}
        height={effectiveStage().height}
        onLoad={(loaded) => setImage({ width: loaded.width, height: loaded.height })}
        onError={() => setRawState({ failed: true })}
      />
    )
  }

  let drag: { x: number; y: number; view?: ZoomView; moved: boolean } | undefined
  const wipeRow = createMemo(() => " ".repeat(Math.max(1, effectiveStage().width)))

  return (
    <box
      id="media-viewer"
      position="absolute"
      left={0}
      top={0}
      width={dimensions().width}
      height={dimensions().height}
      zIndex={MEDIA_VIEWER_Z_INDEX}
      backgroundColor={opaque(theme.background.base)}
      flexDirection="column"
    >
      <box marginTop={roomy() ? 1 : 0} paddingX={2} flexDirection="row" justifyContent="space-between" gap={2}>
        <text
          attributes={
            (newDesigns() ? TextAttributes.NONE : TextAttributes.BOLD) |
            (fileActions.hovered() && mediaPath(current()) ? TextAttributes.UNDERLINE : TextAttributes.NONE)
          }
          fg={theme.text.base}
          wrapMode="none"
          truncate
          flexShrink={1}
          selectable={false}
          onMouseOver={fileActions.onMouseOver}
          onMouseOut={fileActions.onMouseOut}
          {...nameClick}
        >
          {`图片预览 (第 ${index() + 1} / ${items.length} 张) · ${mediaName(current())}`}
        </text>
        <box flexDirection="row" gap={2} flexShrink={0}>
          <Show when={current().kind === "image"}>
            <text fg={theme.text.muted} selectable={false} {...bgClick}>
              {`背景: ${PNG_VIEWER_BG_LABELS[bgMode()]} (b)`}
            </text>
          </Show>
          <Show when={items.length > 1}>
            <text fg={theme.text.muted} selectable={false} {...prevClick}>
              ← 上一张
            </text>
            <text fg={theme.text.muted} selectable={false} {...nextClick}>
              下一张 →
            </text>
          </Show>
          <text fg={theme.text.muted} selectable={false} {...closeClick}>
            关闭 esc
          </text>
        </box>
      </box>
      <box
        id="media-viewer-stage"
        width="100%"
        flexGrow={1}
        minHeight={4}
        marginTop={roomy() ? 1 : 0}
        position="relative"
        backgroundColor={opaque(theme.background.base)}
        onSizeChange={function (this: BoxRenderable) {
          if (this.width > 0 && this.height > 0) {
            setStage({ width: this.width, height: this.height })
          }
        }}
        onMouseDown={(event: MouseEvent) => {
          if (event.button === 0)
            drag = { x: event.x, y: event.y, view: zoomed() ? layout()?.view : undefined, moved: false }
        }}
        onMouseDrag={(event: MouseEvent) => {
          const value = geometry()
          if (!drag || !value) return
          drag.moved ||= event.x !== drag.x || event.y !== drag.y
          if (drag.view) setView(panBy(value, drag.view, event.x - drag.x, event.y - drag.y))
        }}
        onMouseUp={(event: MouseEvent) => {
          const pressed = drag
          drag = undefined
          if (event.button === 0 && pressed && !pressed.moved && video()) transport().toggle()
        }}
        onMouseScroll={function (this: BoxRenderable, event: MouseEvent) {
          const direction = event.scroll?.direction
          if (!geometry() || (direction !== "up" && direction !== "down")) return
          event.stopPropagation()
          const point = { x: event.x - this.x, y: event.y - this.y }
          zoom((value, view) => zoomAt(value, view, direction === "up" ? 1.25 : 0.8, point))
        }}
      >
        <Show
          when={!clearing()}
          fallback={
            <box
              width={effectiveStage().width}
              height={effectiveStage().height}
              backgroundColor={opaque(theme.background.base)}
            >
              <text bg={opaque(theme.background.base)} fg={theme.text.base} selectable={false}>
                {wipeRow()}
              </text>
            </box>
          }
        >
          <Show
            when={failure()}
            fallback={
              <Show when={current()} keyed>
                {(item) => (
                  <Switch>
                    <Match when={item.kind === "image"}>
                      <ImageStage item={item} />
                    </Match>
                    <Match when={item.kind === "video"}>
                      <VideoStage item={item} />
                    </Match>
                  </Switch>
                )}
              </Show>
            }
          >
          {(value) => (
            <box width="100%" height="100%" alignItems="center" justifyContent="center" padding={1}>
              <box
                id="media-viewer-failure"
                maxWidth={64}
                border
                borderStyle="rounded"
                borderColor={theme.border.base}
                paddingX={2}
                paddingY={1}
                flexDirection="column"
                gap={1}
              >
                <For each={value()}>
                  {(line, index) => (
                    <text fg={index() === 0 ? theme.text.feedback.error.base : theme.text.muted} wrapMode="word">
                      {line}
                    </text>
                  )}
                </For>
              </box>
            </box>
          )}
        </Show>
        </Show>
        <Show when={osd()}>
          {(message) => (
            <box position="absolute" top={1} left={0} width="100%" zIndex={6} alignItems="center">
              <box id="media-viewer-osd" paddingX={2} backgroundColor={theme.background.raised.high}>
                <text fg={theme.text.base} wrapMode="none" selectable={false}>
                  {message()}
                </text>
              </box>
            </box>
          )}
        </Show>
        <Show when={info()}>
          <box
            id="media-viewer-info"
            position="absolute"
            top={0}
            right={2}
            zIndex={5}
            maxWidth={Math.max(4, effectiveStage().width - 4)}
            maxHeight={effectiveStage().height}
            overflow="hidden"
            border
            borderStyle="rounded"
            borderColor={theme.border.base}
            title=" 媒体详情 "
            titleColor={theme.text.base}
            paddingX={1}
            flexDirection="column"
            backgroundColor={theme.background.raised.base}
          >
            <For each={infoRows()}>
              {(row) => (
                <text wrapMode="none" truncate flexShrink={0} selectable={false}>
                  <span style={{ fg: theme.text.muted }}>{padRightColumns(row[0]!, 10)}</span>
                  <span style={{ fg: theme.text.base }}>{row[1]}</span>
                </text>
              )}
            </For>
          </box>
        </Show>
      </box>
      <box id="media-viewer-controls" flexShrink={0} paddingBottom={roomy() ? 1 : 0}>
        <Show when={playable()}>
          <box height={1} marginTop={roomy() ? 1 : 0} paddingX={2}>
            <Show when={metadata()}>
              <TransportControls transport={transport()} gap={2}>
                <Show when={metadata()?.hasAudio && !remote}>
                  <Control on={!muted()} struck={muted()} run={toggleMute}>
                    ♪
                  </Control>
                </Show>
                <Control on={loop()} run={toggleLoop}>
                  ↻
                </Control>
              </TransportControls>
            </Show>
          </box>
        </Show>
        <Show when={filmstrip()}>
          <box
            id="media-viewer-filmstrip"
            height={CARD_HEIGHT + 1}
            marginTop={1}
            flexDirection="row"
            justifyContent="center"
            gap={CARD_GAP}
          >
            <For each={strip().items}>
              {(item) => (
                <Card
                  item={item}
                  width={strip().width}
                  current={items.indexOf(item) === index()}
                  onOpen={() => go(items.indexOf(item))}
                />
              )}
            </For>
          </box>
        </Show>
      </box>
      <Show when={keys()}>
        <box
          position="absolute"
          left={0}
          top={0}
          width="100%"
          height="100%"
          zIndex={10}
          alignItems="center"
          justifyContent="center"
        >
          <box
            id="media-viewer-keys"
            maxWidth={dimensions().width - 2}
            maxHeight={dimensions().height - 2}
            overflow="hidden"
            onMouseScroll={(event: MouseEvent) => scrollKeys(event.scroll?.direction === "up" ? -1 : 1)}
            border
            borderStyle="rounded"
            borderColor={theme.border.base}
            title=" 快捷键说明 "
            titleColor={theme.text.base}
            backgroundColor={theme.background.raised.base}
            paddingX={2}
            paddingTop={roomy() ? 1 : 0}
          >
            <box
              onSizeChange={function (this: BoxRenderable) {
                setKeyListHeight(this.height)
              }}
              marginTop={-keyOffset()}
              flexShrink={0}
              flexDirection="row"
              flexWrap="wrap"
              columnGap={4}
            >
              <For each={KEYS}>
                {(group) => (
                  <box flexDirection="column" paddingBottom={1}>
                    <text fg={theme.text.base} attributes={TextAttributes.BOLD} wrapMode="none" selectable={false}>
                      {group.title}
                    </text>
                    <For each={group.keys}>
                      {(key) => (
                        <text wrapMode="none" selectable={false}>
                          <span style={{ fg: theme.text.base }}>{padRightColumns(key[0]!, 8)}</span>
                          <span style={{ fg: theme.text.muted }}>{key[1]}</span>
                        </text>
                      )}
                    </For>
                  </box>
                )}
              </For>
            </box>
          </box>
        </box>
      </Show>
    </box>
  )
}

function Card(props: { item: MediaItem; width: number; current: boolean; onOpen: () => void }) {
  const media = useMedia()
  const theme = useTheme()
  const click = createMediaClick(() => props.onOpen())
  const [hovered, setHovered] = createSignal(false)
  const formfield = theme.text.formfield
  const duration = () => media.duration(props.item)
  const innerWidth = () => Math.max(2, props.width - 2)
  const innerHeight = () => Math.max(2, CARD_HEIGHT - 2)
  return (
    <box width={props.width} flexShrink={0} flexDirection="column">
      <box
        height={CARD_HEIGHT}
        border
        borderStyle={props.current ? "heavy" : "rounded"}
        borderColor={props.current ? formfield.selected : hovered() ? formfield.hovered : theme.border.base}
        alignItems="center"
        justifyContent="center"
        onMouseOver={() => setHovered(true)}
        onMouseOut={() => setHovered(false)}
        {...click}
      >
        <Switch>
          <Match when={props.item.kind === "image"}>
            <TileImage item={props.item} width={innerWidth()} height={innerHeight()} />
          </Match>
          <Match when={props.item.kind === "video"}>
            <text fg={isPlayableVideo(props.item) ? theme.text.base : theme.text.muted} selectable={false}>
              ▶
            </text>
            <Show when={duration() !== undefined}>
              <text fg={theme.text.muted} selectable={false}>
                {formatDuration(duration()!)}
              </text>
            </Show>
          </Match>
        </Switch>
      </box>
      <text
        fg={props.current ? theme.text.base : theme.text.muted}
        alignSelf="center"
        wrapMode="none"
        selectable={false}
      >
        {Locale.truncateWidth(mediaName(props.item), props.width)}
      </text>
    </box>
  )
}

function unsupported(item: MediaItem) {
  if (item.kind === "other") return ["无法加载图片预览", item.mime]
  if (item.kind === "video" && !isPlayableVideo(item)) return [`无法播放 ${item.mime || "此视频"}`, PLAYABLE_HINT]
  return undefined
}

function opaque(color: RGBA) {
  return color.a === 1 ? color : RGBA.fromValues(color.r, color.g, color.b, 1)
}
