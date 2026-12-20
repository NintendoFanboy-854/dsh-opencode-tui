import { createHash } from "node:crypto"
import {
  CliRenderEvents,
  LayoutEvents,
  resolveImageRenderProtocol,
  ScrollBoxRenderable,
  type Renderable,
  type TimerHandle,
} from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createContext, createEffect, createSignal, on, onCleanup, Show, useContext, type JSX } from "solid-js"
import { createMediaFiles } from "../component/media/file"
import { mediaFileKey, type MediaItem } from "../component/media/model"
import { MediaPip } from "../component/media/pip"
import { MediaViewer } from "../component/media/viewer"
import { useRichMedia } from "../config/flag"
import type { ImageDimensions } from "../util/media"

type MediaSound = Readonly<{ muted?: boolean; volume?: number; loop?: boolean }>
export type MediaPlayback = Readonly<{ time?: number; playing?: boolean }> & MediaSound
export type MediaViewerRequest = Readonly<{ items: readonly MediaItem[]; index: number } & MediaPlayback>
export type MediaPipRequest = Readonly<{ item: MediaItem } & MediaPlayback>

/** The PiP draws below the viewer, and both below dialogs (3000). */
export const MEDIA_PIP_Z_INDEX = 2000
export const MEDIA_VIEWER_Z_INDEX = 2500

const THUMBNAIL_FPS = { kitty: 15, sixel: 10, blocks: 12 }
const POSTER_LIMIT = 4
const POSTER_GRACE_MS = 2_000
const SCROLL_DEBOUNCE_MS = 120

const MediaContext = createContext<ReturnType<typeof init>>()

function init(directory: string) {
  const renderer = useRenderer()
  const richMedia = useRichMedia()
  const [viewer, setViewer] = createSignal<MediaViewerRequest>()
  const [dialogImagePreviewOpen, setDialogImagePreviewOpen] = createSignal(false)
  const [scrolling, setScrolling] = createSignal(false)
  const [activeTile, setActiveTile] = createSignal<string>()
  const [pip, setPip] = createSignal<MediaPipRequest>()
  const [shown, setShown] = createSignal<ReadonlySet<string>>(new Set(), { equals: sameKeys })
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set(), { equals: sameKeys })
  const [durations, setDurations] = createSignal<ReadonlyMap<string, number>>(new Map())
  const [imageDims, setImageDims] = createSignal<ReadonlyMap<string, ImageDimensions>>(new Map())
  const layoutGuards = new Set<{ beforeResize?: () => void; afterResize?: () => void }>()
  const read = () => {
    const resolution = renderer.resolution
    const hasValidResolution = Boolean(resolution && resolution.width > 0 && resolution.height > 0)
    const protocol = resolveImageRenderProtocol("auto", renderer.capabilities, hasValidResolution)
    const protocolDiagnostic =
      protocol === "kitty"
        ? "Kitty 图形协议"
        : protocol === "sixel"
          ? "Sixel 图形协议"
          : !hasValidResolution
            ? "真彩色半块字符（未获取到终端像素分辨率）"
            : "真彩色半块字符（终端未声明 Kitty/Sixel 能力）"
    const cellWidth =
      hasValidResolution && renderer.width > 0 ? resolution!.width / renderer.width : 0
    const rawAspect =
      cellWidth > 0 && renderer.height > 0 ? resolution!.height / renderer.height / cellWidth : 2
    const cellAspect = Number.isFinite(rawAspect) && rawAspect > 0 ? rawAspect : 2
    return { protocol, cellWidth, cellAspect, hasValidResolution, protocolDiagnostic }
  }
  const [terminal, setTerminal] = createSignal(read(), {
    equals: (a, b) =>
      a.protocol === b.protocol &&
      a.cellAspect === b.cellAspect &&
      a.cellWidth === b.cellWidth &&
      a.hasValidResolution === b.hasValidResolution &&
      a.protocolDiagnostic === b.protocolDiagnostic,
  })
  let poll: TimerHandle | undefined
  let polls = 0
  const stop = () => {
    if (poll) renderer.clock.clearTimeout(poll)
    poll = undefined
  }
  const update = () => {
    stop()
    setTerminal(read())
    if (renderer.resolution || !richMedia() || polls++ >= 40) return
    poll = renderer.clock.setTimeout(update, 250)
  }
  const restart = () => {
    polls = 0
    update()
  }
  restart()
  renderer.on(CliRenderEvents.CAPABILITIES, restart)
  renderer.on(CliRenderEvents.RESIZE, restart)
  onCleanup(() => {
    renderer.off(CliRenderEvents.CAPABILITIES, restart)
    renderer.off(CliRenderEvents.RESIZE, restart)
    stop()
  })

  const transport = renderer.kittyImageTransport
  createEffect(() => (renderer.kittyImageTransport = richMedia() ? "file" : transport))
  onCleanup(() => (renderer.kittyImageTransport = transport))

  const tracked = new Map<string, Renderable>()
  let boxes = new Set<ScrollBoxRenderable>()
  let players = new Map<string, number>()
  let placed: Placed[] = []
  let relaid = false
  const relayout = () => (relaid = true)
  let measuring = false
  let expiry: TimerHandle | undefined
  let scrollTimer: TimerHandle | undefined
  const markScrolling = () => {
    setScrolling(true)
    if (scrollTimer) renderer.clock.clearTimeout(scrollTimer)
    scrollTimer = renderer.clock.setTimeout(() => {
      scrollTimer = undefined
      setScrolling(false)
      invalidate()
    }, SCROLL_DEBOUNCE_MS)
  }
  const invalidate = () => {
    if (measuring) return
    measuring = true
    renderer.once(CliRenderEvents.FRAME, place)
  }
  const onScrollChange = () => {
    markScrolling()
    invalidate()
  }
  const watch = (box: ScrollBoxRenderable, method: "on" | "off") => {
    box.verticalScrollBar[method]("change", onScrollChange)
    box.horizontalScrollBar[method]("change", onScrollChange)
    box.viewport[method]("resize", invalidate)
    box.content[method]("resize", invalidate)
  }
  const check = () => {
    if (relaid && !measuring && placed.some(moved)) place()
    relaid = false
  }
  const place = () => {
    measuring = false
    const now = renderer.clock.now()
    const seen = new Set<ScrollBoxRenderable>()
    const tiles = [...tracked].map(([key, element]) => ({ key, ...measure(element, renderer, seen) }))
    const near = tiles.filter((tile) => tile.near)
    placed = [...tracked.values()].map((element) => ({
      element,
      x: element.x,
      y: element.y,
      hidden: underHidden(element),
    }))
    const best = viewer() ? [] : near.toSorted((a, b) => b.share - a.share).slice(0, POSTER_LIMIT)
    const fresh = best.filter((tile) => !players.has(tile.key))
    const ranked = best.filter((tile) => players.has(tile.key) || tile === fresh[0])
    const kept = [...players]
      .map(([key, since]) => [key, Math.min(since, now)] as const)
      .filter(
        ([key, since]) => tracked.has(key) && now - since < POSTER_GRACE_MS && !ranked.some((tile) => tile.key === key),
      )
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, POSTER_LIMIT)
    players = new Map([...ranked.map((tile) => [tile.key, Infinity] as const), ...kept])
    setShown(new Set(near.map((tile) => tile.key)))
    setOpen(new Set(players.keys()))
    if (fresh.length > 1) {
      invalidate()
      renderer.requestRender()
    }

    for (const box of boxes) if (!seen.has(box)) watch(box, "off")
    for (const box of seen) if (!boxes.has(box)) watch(box, "on")
    boxes = seen
    if (expiry) renderer.clock.clearTimeout(expiry)
    expiry = undefined
    if (kept.length === 0) return
    expiry = renderer.clock.setTimeout(
      () => {
        expiry = undefined
        invalidate()
        renderer.requestRender()
      },
      Math.min(...kept.map(([, since]) => since + POSTER_GRACE_MS - now)),
    )
  }
  createEffect(
    on(
      () => viewer() !== undefined,
      () => tracked.size > 0 && invalidate(),
      { defer: true },
    ),
  )
  onCleanup(() => {
    renderer.off(CliRenderEvents.FRAME, place)
    renderer.off(CliRenderEvents.FRAME, check)
    renderer.off(CliRenderEvents.RESIZE, invalidate)
    renderer.root.off(LayoutEvents.LAYOUT_CHANGED, relayout)
    for (const box of boxes) watch(box, "off")
    if (expiry) renderer.clock.clearTimeout(expiry)
    if (scrollTimer) renderer.clock.clearTimeout(scrollTimer)
  })

  createEffect(
    on(
      richMedia,
      (enabled) => {
        restart()
        if (enabled) return
        setViewer(undefined)
        setPip(undefined)
        setActiveTile(undefined)
      },
      { defer: true },
    ),
  )

  return {
    files: createMediaFiles(directory),
    scrolling,
    dialogImagePreviewOpen,
    setDialogImagePreviewOpen,
    protocol: () => terminal().protocol,
    protocolDiagnostic: () => terminal().protocolDiagnostic,
    hasResolution: () => terminal().hasValidResolution,
    thumbnailFps: () => THUMBNAIL_FPS[terminal().protocol],
    /** How many times taller than wide a cell is; twice as tall without a known pixel resolution. */
    cellAspect: () => terminal().cellAspect,
    imageDimensions(itemOrUri: string | MediaItem): ImageDimensions | undefined {
      const map = imageDims()
      if (typeof itemOrUri === "string") return map.get(itemOrUri)
      const cached =
        map.get(itemOrUri.uri) ??
        (itemOrUri.path ? map.get(itemOrUri.path) : undefined) ??
        (itemOrUri.source ? map.get(itemOrUri.source) : undefined)
      if (cached) return cached
      if (itemOrUri.width && itemOrUri.height && itemOrUri.width > 0 && itemOrUri.height > 0) {
        return {
          width: itemOrUri.width,
          height: itemOrUri.height,
          rawWidth: itemOrUri.width,
          rawHeight: itemOrUri.height,
          ...(itemOrUri.orientation !== undefined ? { orientation: itemOrUri.orientation } : {}),
        }
      }
      return undefined
    },
    recordImageDimensions(uri: string, dims: ImageDimensions) {
      if (!uri || !Number.isFinite(dims.width) || !Number.isFinite(dims.height) || dims.width <= 0 || dims.height <= 0) {
        return
      }
      const prev = imageDims().get(uri)
      if (
        prev &&
        prev.width === dims.width &&
        prev.height === dims.height &&
        prev.rawWidth === dims.rawWidth &&
        prev.rawHeight === dims.rawHeight &&
        prev.orientation === dims.orientation
      ) {
        return
      }
      for (const guard of layoutGuards) guard.beforeResize?.()
      setImageDims((current) => {
        const next = new Map(current)
        next.set(uri, dims)
        return next
      })
      for (const guard of layoutGuards) guard.afterResize?.()
    },
    registerLayoutGuard(guard: { beforeResize?: () => void; afterResize?: () => void }) {
      layoutGuards.add(guard)
      return () => {
        layoutGuards.delete(guard)
      }
    },
    /** Terminal pixels across a cell. Blocks draw two per cell; a pixel protocol without a resolution guesses 10. */
    cellPixels: () => (terminal().protocol === "blocks" ? 2 : terminal().cellWidth > 0 ? terminal().cellWidth : 10),
    viewer,
    /** Opens the viewer over a gallery at `index`; inline tiles stop playing. */
    openViewer(items: readonly MediaItem[], index: number, playback?: MediaPlayback) {
      if (items.length === 0) return
      const safeIndex = Math.max(0, Math.min(items.length - 1, index))
      setActiveTile(undefined)
      setViewer({ items, index: safeIndex, ...playback })
    },
    closeViewer: () => setViewer(undefined),
    activeTile,
    setActiveTile,
    trackPoster(key: string, element: Renderable) {
      if (tracked.size === 0) {
        renderer.on(CliRenderEvents.RESIZE, invalidate)
        renderer.on(CliRenderEvents.FRAME, check)
        renderer.root.on(LayoutEvents.LAYOUT_CHANGED, relayout)
      }
      tracked.set(key, element)
      invalidate()
      return () => {
        tracked.delete(key)
        if (tracked.size === 0) {
          renderer.off(CliRenderEvents.RESIZE, invalidate)
          renderer.off(CliRenderEvents.FRAME, check)
          renderer.root.off(LayoutEvents.LAYOUT_CHANGED, relayout)
        }
        invalidate()
      }
    },
    posterShown: (key: string) => shown().has(key),
    posterOpen: (key: string) => open().has(key),
    duration: (item: MediaItem) => durations().get(durationKey(item)),
    noteDuration(item: MediaItem, seconds: number) {
      const key = durationKey(item)
      if (durations().get(key) !== seconds) setDurations((value) => new Map(value).set(key, seconds))
    },
    pip,
    openPip: (item: MediaItem, playback?: MediaPlayback) => setPip({ item, ...playback }),
    closePip: () => setPip(undefined),
  }
}

export function MediaProvider(props: { directory: string; children: JSX.Element }) {
  return <MediaContext.Provider value={init(props.directory)}>{props.children}</MediaContext.Provider>
}

export function useMedia() {
  const value = useContext(MediaContext)
  if (!value) throw new Error("MediaProvider is missing")
  return value
}

export function useOptionalMedia() {
  return useContext(MediaContext)
}

function measure(element: Renderable, screen: { width: number; height: number }, boxes: Set<ScrollBoxRenderable>) {
  if (underHidden(element)) return { share: 0, near: false }
  const clips = [{ x: 0, y: 0, width: screen.width, height: screen.height }]
  for (let node: Renderable | null = element.parent; node; node = node.parent) {
    if (!(node instanceof ScrollBoxRenderable)) continue
    boxes.add(node)
    const viewport = node.viewport
    clips.push({ x: viewport.x, y: viewport.y, width: viewport.width, height: viewport.height })
  }
  const rect = { x: element.x, y: element.y, width: element.width, height: element.height }
  const area = (grow: number) => {
    const left = Math.max(rect.x, ...clips.map((clip) => clip.x - clip.width * grow))
    const top = Math.max(rect.y, ...clips.map((clip) => clip.y - clip.height * grow))
    const right = Math.min(rect.x + rect.width, ...clips.map((clip) => clip.x + clip.width * (1 + grow)))
    const bottom = Math.min(rect.y + rect.height, ...clips.map((clip) => clip.y + clip.height * (1 + grow)))
    return Math.max(0, right - left) * Math.max(0, bottom - top)
  }
  return { share: area(0) / (rect.width * rect.height || 1), near: area(0.5) > 0 }
}

type Placed = Readonly<{ element: Renderable; x: number; y: number; hidden: boolean }>

function moved(tile: Placed) {
  return tile.element.x !== tile.x || tile.element.y !== tile.y || underHidden(tile.element) !== tile.hidden
}

function underHidden(element: Renderable) {
  for (let node: Renderable | null = element; node; node = node.parent) if (!node.visible) return true
  return false
}

function durationKey(item: MediaItem) {
  return mediaFileKey(item) ?? createHash("sha256").update(item.uri).digest("hex").slice(0, 16)
}

function sameKeys(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  return a.size === b.size && [...a].every((key) => b.has(key))
}

export function MediaHost() {
  const media = useMedia()
  return (
    <>
      <Show when={media.pip()} keyed>
        {(pip) => <MediaPip pip={pip} />}
      </Show>
      <Show when={media.viewer()} keyed>
        {(request) => <MediaViewer request={request} />}
      </Show>
    </>
  )
}
