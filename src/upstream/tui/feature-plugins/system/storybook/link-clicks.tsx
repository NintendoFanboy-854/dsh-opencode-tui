import type { Plugin } from "@opencode/plugin/tui"
import type { SessionMessageAssistant, SessionMessageAssistantText } from "@opencode/client"
import { useTerminalDimensions } from "../../../util/terminal-dimensions"
import { createSignal } from "solid-js"
import { useConfig } from "../../../config"
import { createTimelineAnchors } from "../../../routes/session/anchors"
import { TextPart } from "../../../routes/session/message-parts"
import { context } from "../../../routes/session/render-context"
import { StoryFooter } from "./footer"
import type { Story } from "./index"

const text = `Click, double-click, drag, right-click, or Ctrl/Shift+click the links below.

**Long bare URL:** https://www.rockauto.com/en/catalog/dodge,2004,ram+1500,4.7l+v8,1432463,brake+&+wheel+hub,brake+pad,1684

**Named link:** read [the DeepSeek API documentation](https://api-docs.deepseek.com/) for details.

**URL in inline code (not linked):** \`https://github.com/deepseek-ai/DeepSeek-V3/issues/1#issuecomment-wrapped-link\`

**Relative link (not http):** see [link.tsx](src/upstream/tui/ui/link.tsx).

| Issue | Link |
| --- | --- |
| Wrapped links | https://github.com/deepseek-ai/DeepSeek-V3/issues/1 |
| Ctrl+click | https://github.com/deepseek-ai/DeepSeek-R1/issues/2 |

- A list item ending in https://example.com/a/very/long/path/that/keeps/going/until/it/wraps/around`

const part: SessionMessageAssistantText = { type: "text", text }
const message: SessionMessageAssistant = {
  id: "link-clicks",
  type: "assistant",
  agent: "build",
  model: { providerID: "fixture", id: "fixture" },
  time: { created: 0, completed: 1 },
  content: [part],
}

function LinkClicksStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const theme = props.context.theme
  const config = useConfig()
  const [narrow, setNarrow] = createSignal(true)
  const [markdownMode, setMarkdownMode] = createSignal<"source" | "rendered">("rendered")
  const width = () => (narrow() ? Math.min(48, dimensions().width) : dimensions().width)

  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: "返回组件预览",
        group: "组件预览",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
      {
        bind: "w",
        title: "切换窄屏宽度",
        group: "组件预览",
        run: () => setNarrow((value) => !value),
      },
      {
        bind: "m",
        title: "切换 Markdown 模式",
        group: "组件预览",
        run: () => setMarkdownMode((mode) => (mode === "rendered" ? "source" : "rendered")),
      },
    ],
  }))

  return (
    <box
      width={dimensions().width}
      height={dimensions().height}
      flexDirection="column"
      backgroundColor={theme.background.base}
    >
      <context.Provider
        value={{
          get width() {
            return width()
          },
          get terminal() {
            return dimensions()
          },
          sessionID: "link-clicks",
          anchors: createTimelineAnchors(),
          groupExpanded: () => true,
          setGroupExpanded: () => {},
          thinkingMode: () => "show",
          markdownMode,
          groupExploration: () => false,
          diffWrapMode: () => "word",
          models: () => [],
          messageIndex: () => undefined,
          legacyTurns: () => false,
          config: config.data,
          mutatePending: async () => false,
          pendingDelivery: () => undefined,
          find: { pattern: () => undefined, current: () => undefined, counted: () => {}, located: () => {} },
        }}
      >
        <scrollbox flexGrow={1} minHeight={0}>
          <box width={width()} paddingTop={1} paddingRight={2}>
            <TextPart part={part} partID="text:0" message={message} last />
          </box>
        </scrollbox>
      </context.Provider>
      <StoryFooter
        context={props.context}
        title="组件预览 / 链接点击"
        details={[`${width()} 列`, markdownMode()]}
        controls={[
          { shortcut: "w", label: "窄屏/全宽" },
          { shortcut: "m", label: "渲染/源码" },
          { shortcut: "esc", label: "返回" },
        ]}
      />
    </box>
  )
}

export const linkClicksStory: Story = {
  id: "link-clicks",
  title: "链接点击",
  render: (context) => <LinkClicksStory context={context} />,
}
