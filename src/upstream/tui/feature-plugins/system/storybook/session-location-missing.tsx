import type { Plugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "../../../util/terminal-dimensions"
import { TextAttributes } from "@opentui/core"
import { createSignal } from "solid-js"
import { DialogWorkspaces } from "../../../component/dialog-workspaces"
import { SessionLocationUnavailable } from "../../../routes/session/location-missing"
import type { Story } from "./index"
import { StoryFooter } from "./footer"

const directory = "/Users/dev/code/deepseek-workerd-profile"

function SessionLocationMissingStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const theme = props.context.theme
  const [message, setMessage] = createSignal("请选择其他目录继续会话")
  const open = () =>
    props.context.ui.dialog.show(() => (
      <DialogWorkspaces
        projectID="fixture-project"
        initialDirectories={[
          { directory: "/Users/dev/code/deepseek-harness" },
          {
            directory: "/Users/dev/code/deepseek-feature-branch",
            strategy: "git_worktree",
          },
        ]}
        fixture
        onSelect={(selection) => {
          if (selection.type !== "directory") return
          setMessage(`已选择 ${selection.directory}`)
          props.context.ui.dialog.clear()
        }}
      />
    ))

  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: "返回组件预览",
        group: "组件预览",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
    ],
  }))

  return (
    <box width={dimensions().width} height={dimensions().height} backgroundColor={theme.background.raised.base}>
      <box paddingLeft={2} paddingRight={2} paddingTop={1} flexGrow={1}>
        <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
          工作区目录迁移示例
        </text>
        <text fg={theme.text.muted}>build · DeepSeek-Reasoner (high)</text>
        <box height={1} />
        <text fg={theme.text.base}>用户</text>
        <text fg={theme.text.muted}>检查挂载的工作区并验证部署状态。</text>
        <box height={1} />
        <text fg={theme.text.base}>Build · DeepSeek-Reasoner (high)</text>
        <text fg={theme.text.muted}>部署验证通过，当前工作区无未提交冲突。</text>
        <box flexGrow={1} />
        <SessionLocationUnavailable directory={directory} onMove={open} />
      </box>
      <StoryFooter
        context={props.context}
        title="组件预览 / 会话目录缺失"
        status={message()}
        controls={[
          { shortcut: "enter", label: "确认" },
          { shortcut: "esc", label: "返回" },
        ]}
      />
    </box>
  )
}

export const sessionLocationMissingStory: Story = {
  id: "session-location-missing",
  title: "会话目录缺失",
  render: (context) => <SessionLocationMissingStory context={context} />,
}
