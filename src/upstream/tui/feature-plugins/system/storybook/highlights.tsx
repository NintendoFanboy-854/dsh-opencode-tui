import type { Plugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "../../../util/terminal-dimensions"
import { onMount } from "solid-js"
import { DialogHighlights } from "../../../component/dialog-highlights"
import { resolveDshTuiVersion } from "../../../editor"
import type { Story } from "./index"
import { StoryFooter } from "./footer"

const items = [
  {
    title: "内置多代理协作看板",
    body: "在编码模式中调用多代理协作与写入范围冲突检测，安全隔离各任务分支与文件目录。",
  },
  {
    title: "统一账号与多模型密钥接入",
    body: "通过 `/account` 一站式管理 DeepSeek 官方账号登录与各主流模型提供商 API 密钥。",
  },
  {
    title: "终端原生图像与文档预览",
    body: "默认开启会话流内联图像与 `/images` 文档渲染画廊预览，兼容 Kitty、Sixel 与真彩色半块终端。",
  },
  {
    title: "清晰的会话异常诊断",
    body: "会话时间线直接展示模型步骤前后的详细执行错误信息，便于快速定位与恢复。",
  },
  {
    title: "自动清理失效项目目录",
    body: "已不存在的历史项目目录会自动从项目列表中隐藏，重新打开目录后即自动恢复。",
  },
]

function HighlightsStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const open = (count: number) =>
    props.context.ui.dialog.show(() => <DialogHighlights version={resolveDshTuiVersion()} items={items.slice(0, count)} />)

  props.context.keymap.layer(() => ({
    commands: [
      { bind: "o", title: "打开五条更新亮点", group: "组件预览", run: () => open(5) },
      { bind: "t", title: "打开两条更新亮点", group: "组件预览", run: () => open(2) },
      {
        bind: "escape",
        title: "返回组件预览",
        group: "组件预览",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
    ],
  }))
  onMount(() => open(5))

  return (
    <box width={dimensions().width} height={dimensions().height} backgroundColor={props.context.theme.background.base}>
      <box flexGrow={1} />
      <StoryFooter
        context={props.context}
        title="组件预览 / 版本更新亮点"
        controls={[
          { shortcut: "o", label: "5 条亮点" },
          { shortcut: "t", label: "2 条亮点" },
          { shortcut: "esc", label: "返回" },
        ]}
      />
    </box>
  )
}

export const highlightsStory: Story = {
  id: "highlights",
  title: "版本更新亮点",
  render: (context) => <HighlightsStory context={context} />,
}
