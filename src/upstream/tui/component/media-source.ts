import { createEffect, createSignal, on, onCleanup, useContext, type Accessor } from "solid-js"
import { ClientContext } from "../context/client"
import { decodeUniversalImageUri, peekUniversalImageBytes, shouldResolveToBytes } from "../util/media"

/**
 * An `<image>` source for a URI that may be `media:<sha256>`, `http(s)://dsh.local/...`, `file:///...` / local path,
 * or `data:image/...;base64,...`. Decodes all 4 forms directly to `Uint8Array` so `<image>` never hits OS DNS on
 * `dsh.local` or fails in sandboxed renderers.
 */
export function createMediaSource(uri: Accessor<string>) {
  const media = useContext(ClientContext)?.media
  const [bytes, setBytes] = createSignal<Uint8Array | undefined>(peekUniversalImageBytes(uri(), media))
  const [failed, setFailed] = createSignal(false)

  createEffect(
    on(uri, (current) => {
      const trimmed = (current ?? "").trim()
      if (!trimmed) {
        setBytes(undefined)
        setFailed(true)
        return
      }
      setFailed(false)
      const immediate = peekUniversalImageBytes(trimmed, media)
      setBytes(immediate)
      if (immediate || !shouldResolveToBytes(trimmed)) return

      let active = true
      onCleanup(() => {
        active = false
      })
      decodeUniversalImageUri(trimmed, { media }).then(
        (result) => {
          if (active) setBytes(result)
        },
        () => {
          if (active) setFailed(true)
        },
      )
    }),
  )

  return {
    source: (): string | Uint8Array | undefined => {
      const current = (uri() ?? "").trim()
      if (!current) return undefined
      return shouldResolveToBytes(current) ? bytes() : current
    },
    failed,
    onError: () => setFailed(true),
  }
}
