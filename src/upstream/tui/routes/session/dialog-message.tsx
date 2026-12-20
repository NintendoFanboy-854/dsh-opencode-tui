import { createMemo } from "solid-js"
import { useRenderer } from "@opentui/solid"
import { useData } from "../../context/data"
import { DialogSelect } from "../../ui/dialog-select"
import { useClipboard } from "../../context/clipboard"
import { useToast } from "../../ui/toast"
import { useClient } from "../../context/client"
import { errorMessage } from "../../util/error"
import { DialogFork } from "./dialog-fork"
import { usePromptRestore } from "../../prompt/restore"
import { appendToSessionPrompt } from "../../component/prompt/draft-stash"

export function DialogMessage(props: { messageID: string; sessionID: string }) {
  const data = useData()
  const clipboard = useClipboard()
  const toast = useToast()
  const client = useClient()
  const renderer = useRenderer()
  const restorePrompt = usePromptRestore()
  const message = createMemo(() => data.session.message.get(props.sessionID, props.messageID))

  return (
    <DialogSelect
      title="消息操作"
      searchInTitle
      titlePlaceholder="搜索操作"
      options={[
        {
          title: "定位到此消息",
          value: "message.jump",
          description: "在会话中查看此消息位置",
          onSelect: (dialog) => dialog.clear(),
        },
        {
          title: "回退到此消息前",
          value: "session.revert",
          description: "撤销后续消息及文件更改",
          onSelect: (dialog) => {
            const value = message()
            const { sessionID, messageID } = props
            void (async () => {
              const restored = value?.type === "user" ? await restorePrompt(value) : undefined
              await client.api.session.revert.stage({ sessionID, messageID })
              if (restored) appendToSessionPrompt(sessionID, restored, renderer.widthMethod)
            })().catch((error) => toast.show({ message: errorMessage(error), variant: "error", duration: 5000 }))
            dialog.clear()
          },
        },
        {
          title: "复制文本",
          value: "message.copy",
          description: "复制该条消息文本到剪贴板",
          onSelect: async (dialog) => {
            const value = message()
            if (!value) return
            const text =
              value.type === "user"
                ? value.text
                : value.type === "assistant"
                  ? value.content
                      .filter((content) => content.type === "text")
                      .map((content) => content.text)
                      .join("\n")
                  : "text" in value
                    ? value.text
                    : ""
            try {
              await clipboard.write(text)
              dialog.clear()
              toast.show({ message: "已复制到剪贴板", variant: "success" })
            } catch (error) {
              toast.error(error)
            }
          },
        },
        {
          title: "从此处分叉会话",
          value: "session.fork",
          description: "以此节点为基础创建新会话",
          onSelect: (dialog) => {
            const value = message()
            if (!value || value.type !== "user") return
            dialog.push(() => <DialogFork sessionID={props.sessionID} messageID={props.messageID} />, undefined, {
              nodeId: "session:fork",
              title: "分支会话",
            })
          },
        },
      ]}
    />
  )
}
