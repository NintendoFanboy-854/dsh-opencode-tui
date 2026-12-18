import { useRenderer } from "@opentui/solid"
import { useClient } from "../context/client"
import { useToast } from "../ui/toast"
import { isMissingMedia } from "../util/media"
import { restoredPromptInput, type ProjectedPrompt } from "./codec"
import type { PromptInfo } from "./history"
import { promptMentionsToCells } from "./mention"

/**
 * Reads a sent prompt back for the composer, with its images as bytes.
 */
export function usePromptRestore() {
  const client = useClient()
  const toast = useToast()
  const renderer = useRenderer()
  return async (input: ProjectedPrompt, options?: { allowMissing?: false }): Promise<PromptInfo> => {
    let missing = 0
    const prompt = await restoredPromptInput(input, (uri) =>
      client.media.read(uri).catch((error) => {
        if (options?.allowMissing === false || !isMissingMedia(error)) throw error
        missing++
        return undefined
      }),
    )
    if (missing)
      toast.show({
        message: `该消息中有 ${missing} 张图片已不在缓存中，无法一并恢复`,
        variant: "warning",
      })
    return { ...promptMentionsToCells(prompt, renderer.widthMethod), pasted: [] }
  }
}
