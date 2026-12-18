import type { Plugin } from "@opencode/plugin/tui"
import type { SessionMessageInfo } from "@opencode/client"
import { useTerminalDimensions } from "../../../util/terminal-dimensions"
import { createMemo, createSignal, For } from "solid-js"
import { SidebarTodo } from "../../sidebar/todo"
import type { TodoStatus } from "../../../util/todo"
import type { Story } from "./index"
import { StoryFooter } from "./footer"

const statuses: TodoStatus[] = ["pending", "in_progress", "completed", "cancelled"]

const initial = [
  { content: "读取现有侧栏插件实现", status: "completed" as TodoStatus },
  { content: "从最新 todowrite 调用推导任务清单", status: "in_progress" as TodoStatus },
  { content: "渲染待办事项工具卡片", status: "pending" as TodoStatus },
  { content: "新增独立的待办数据表", status: "cancelled" as TodoStatus },
]

function TodoStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const theme = props.context.theme
  const [todos, setTodos] = createSignal(initial)
  const [selected, setSelected] = createSignal(0)
  const messages = createMemo((): SessionMessageInfo[] => [
    {
      id: "fixture-message",
      type: "assistant",
      agent: "build",
      model: { providerID: "fixture", id: "fixture" },
      time: { created: 0, completed: 1 },
      content: [
        {
          type: "tool",
          id: "fixture-todowrite",
          name: "todowrite",
          time: { created: 0, completed: 1 },
          state: {
            status: "completed",
            input: { todos: todos() },
            content: [{ type: "text", text: "updated" }],
          },
        },
      ],
    },
  ])
  const fixture: Plugin.Context = {
    ...props.context,
    data: {
      ...props.context.data,
      session: {
        ...props.context.data.session,
        get: () => undefined,
        message: { ...props.context.data.session.message, list: () => messages() },
      },
    },
  }
  const cycle = () =>
    setTodos((list) =>
      list.map((todo, index) =>
        index === selected()
          ? { ...todo, status: statuses[(statuses.indexOf(todo.status) + 1) % statuses.length] }
          : todo,
      ),
    )

  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: "返回组件预览",
        group: "组件预览",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
      {
        bind: "up,k",
        title: "上一项待办",
        group: "组件预览",
        run: () => setSelected((index) => Math.max(0, index - 1)),
      },
      {
        bind: "down,j",
        title: "下一项待办",
        group: "组件预览",
        run: () => setSelected((index) => Math.min(todos().length - 1, index + 1)),
      },
      { bind: "s", title: "切换状态", group: "组件预览", run: cycle },
      {
        bind: "a",
        title: "新增待办",
        group: "组件预览",
        run: () =>
          setTodos((list) => [
            ...list,
            { content: `后续任务 ${list.length + 1}（用于测试侧栏自动换行的较长描述文本）`, status: "pending" },
          ]),
      },
      {
        bind: "c",
        title: "全部完成",
        group: "组件预览",
        run: () => setTodos((list) => list.map((todo) => ({ ...todo, status: "completed" as TodoStatus }))),
      },
      {
        bind: "x",
        title: "清空待办",
        group: "组件预览",
        run: () => {
          setTodos([])
          setSelected(0)
        },
      },
      {
        bind: "r",
        title: "重置示例",
        group: "组件预览",
        run: () => {
          setTodos(initial)
          setSelected(0)
        },
      },
    ],
  }))

  return (
    <box width={dimensions().width} height={dimensions().height} backgroundColor={theme.background.base}>
      <box flexDirection="row" flexGrow={1} paddingTop={1} paddingLeft={2} paddingRight={2} gap={4}>
        <box flexGrow={1} flexDirection="column">
          <text fg={theme.text.base}>示例 todowrite 输入</text>
          <box height={1} />
          <For each={todos()}>
            {(todo, index) => (
              <text fg={index() === selected() ? theme.text.formfield.selected : theme.text.muted}>
                {index() === selected() ? "› " : "  "}
                {todo.status.padEnd(11)} {todo.content}
              </text>
            )}
          </For>
        </box>
        <box width={38} flexShrink={0} backgroundColor={theme.background.raised.base} padding={1}>
          <SidebarTodo context={fixture} sessionID="fixture-session" />
        </box>
      </box>
      <StoryFooter
        context={props.context}
        title="组件预览 / 待办侧栏"
        details={[`${todos().length} 项待办`]}
        message="无待处理或进行中任务时自动隐藏"
        controls={[
          { shortcut: "↑↓", label: "选择" },
          { shortcut: "s", label: "切换状态" },
          { shortcut: "a", label: "新增" },
          { shortcut: "c", label: "全部完成" },
          { shortcut: "x", label: "清空" },
          { shortcut: "r", label: "重置" },
          { shortcut: "esc", label: "返回" },
        ]}
      />
    </box>
  )
}

export const todoStory: Story = {
  id: "todo",
  title: "侧栏任务清单",
  render: (context) => <TodoStory context={context} />,
}
