// Mini loads the config module, and must not bundle Core, so the flag hooks live here rather than in "./index".
import { FlagResolve } from "@opencode/core/flag/resolve"
import type { ConfigFlag } from "@opencode/schema/config/flag"
import { useConfig } from "."

/**
 * Whether feature flag `key` is on in this TUI. `rich_media` defaults to `true` unless explicitly disabled.
 */
export function flagEnabled(key: ConfigFlag.Key, experimental: Record<string, boolean> | undefined, channel: string) {
  return flagState(key, experimental, channel).enabled
}

/** As {@link flagEnabled}, with what decided it. `rich_media` defaults to `true` when not explicitly set to `false`. */
export function flagState(key: ConfigFlag.Key, experimental: Record<string, boolean> | undefined, channel: string) {
  const effectiveExperimental =
    key === "rich_media" && experimental?.rich_media === undefined
      ? { ...experimental, rich_media: true }
      : experimental
  return FlagResolve.resolve({
    entries: [{ type: "document", info: { experimental: effectiveExperimental } }],
    channel,
    overrides: process.env.OPENCODE_FLAGS,
  })[key]
}

/** Reactive accessor for the `rich_media` feature flag (enabled by default unless `experimental.rich_media === false`). */
export function useRichMedia() {
  const config = useConfig()
  return () => config.data.experimental?.rich_media !== false
}

/**
 * Whether the transcript shows inline image/media previews: enabled by default unless `experimental.rich_media === false`
 * or `session.image_preview === false`.
 */
export function useTranscriptMedia() {
  const config = useConfig()
  const richMedia = useRichMedia()
  return () =>
    richMedia() ? config.data.session?.image_preview !== false : config.data.session?.image_preview === true
}
