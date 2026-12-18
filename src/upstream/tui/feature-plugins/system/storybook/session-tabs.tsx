import { Plugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "../../../util/terminal-dimensions"
import { batch, createSignal, For, Show } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import {
  EMPTY_SESSION_TAB_STATUS,
  SessionTabs,
  TAB_SPINNERS,
  TAB_UNREAD_MARKERS,
  type SessionTabsController,
  type TabSpinner,
  type TabUnreadMarker,
} from "../../../component/session-tabs"
import { closeSessionTab, cycleSessionTab, moveSessionTab } from "../../../context/session-tabs-model"
import { StoryFooter } from "./footer"
import { DialogPrompt } from "../../../ui/dialog-prompt"
import { useDialog } from "../../../ui/dialog"
import { DialogSelect } from "../../../ui/dialog-select"
import {
  clampSessionTabsWidth,
  sessionTabsFitVertically,
  SESSION_SIDEBAR_WIDTH,
  SESSION_TABS_COMPACT_BREAKPOINT,
  SESSION_TABS_COMPACT_WIDTH,
} from "../../../ui/layout"
import { createPaneResize } from "../../../ui/pane-resize"
import { PaneResizeHandle } from "../../../ui/pane-resize-handle"
import type { Story } from "./index"

type FixtureStatus = ReturnType<SessionTabsController["status"]>

const FIXTURE_TABS = [
  { sessionID: "fixture-1", title: "实现多会话标签栏", project: "deepseek" },
  { sessionID: "fixture-2", title: "排查终端图像渲染", project: "deepseek" },
  { sessionID: "fixture-3", title: "用于测试截断省略效果的超长会话标题示例", project: "deepseek-cli" },
  { sessionID: "fixture-4", title: "修复模型服务商连接状态", project: "deepseek" },
  { sessionID: "fixture-5", title: "审阅过渡动画性能", project: "deepseek-cli" },
  { sessionID: "fixture-6", title: "未命名会话自动生成标题", project: "deepseek-harness" },
  { sessionID: "fixture-7", title: "编排后续子任务队列", project: "deepseek" },
  { sessionID: "fixture-8", title: "检查窄屏终端自适应布局", project: "deepseek-harness" },
  { sessionID: "fixture-9", title: "分析流式输出延迟", project: "deepseek" },
  { sessionID: "fixture-10", title: "处理工具执行权限审批", project: "deepseek-cli" },
  { sessionID: "fixture-11", title: "运行压力测试套件", project: "deepseek" },
  { sessionID: "fixture-12", title: "整理代码评审摘要", project: "deepseek-harness" },
]

const FIXTURE_STATUSES: Record<string, FixtureStatus> = {
  "fixture-2": { ...EMPTY_SESSION_TAB_STATUS, busy: true },
  "fixture-3": { ...EMPTY_SESSION_TAB_STATUS, busy: true, attention: "question" },
  "fixture-4": { ...EMPTY_SESSION_TAB_STATUS, busy: true, attention: "permission" },
  "fixture-5": { ...EMPTY_SESSION_TAB_STATUS, unread: "activity" },
  "fixture-6": { ...EMPTY_SESSION_TAB_STATUS, unread: "error" },
}
const FIXTURE_OUTCOMES = { "fixture-5": "completed", "fixture-6": "failed" } as const

const TRANSCRIPT_FILES = [
  "src/upstream/tui/component/session-tabs.tsx",
  "src/upstream/tui/component/tab-pulse.tsx",
  "src/upstream/tui/context/session-tabs-model.ts",
  "src/bridge/cordis-store.ts",
  "src/dsh-adapter/session-routes.ts",
  "src/upstream/tui/ui/animation.ts",
]

function SessionTabsStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const theme = props.context.theme
  const dialog = useDialog()
  const [tabStore, setTabStore] = createStore<{ items: { sessionID: string; title?: string }[] }>({
    items: FIXTURE_TABS.slice(0, 6).map((tab) => ({ ...tab })),
  })
  const tabs = () => tabStore.items
  const setItems = (next: { sessionID: string; title?: string }[]) =>
    setTabStore("items", reconcile(next, { key: "sessionID" }))
  const [active, setActive] = createSignal<string | undefined>("fixture-1")
  const [lastEvent, setLastEvent] = createSignal("空闲 / 运行中 / 提问 / 权限确认 / 完成 / 异常")
  const [statuses, setStatuses] = createSignal<Record<string, FixtureStatus>>(FIXTURE_STATUSES)
  const [orientation, setOrientation] = createSignal<"horizontal" | "vertical">("vertical")
  const [width, setWidth] = createSignal(SESSION_SIDEBAR_WIDTH)
  const resize = createPaneResize({
    value: width,
    defaultValue: () => SESSION_SIDEBAR_WIDTH,
    clamp: (width) => clampSessionTabsWidth(width, dimensions().width),
    fromMouse: (event) => event.x + 1,
    contains: (event, width) => event.x >= width - 1 && event.x <= width,
    onCommit: setWidth,
  })
  const vertical = () => orientation() === "vertical" && sessionTabsFitVertically(dimensions().width, resize.size())
  const [indicators, setIndicators] = createSignal<"status" | "numbers">("status")
  const railCompact = () => resize.size() < SESSION_TABS_COMPACT_BREAKPOINT
  const spinners = Object.keys(TAB_SPINNERS) as TabSpinner[]
  const [spinner, setSpinner] = createSignal<TabSpinner>("dots")
  const markers = Object.keys(TAB_UNREAD_MARKERS) as TabUnreadMarker[]
  const [marker, setMarker] = createSignal<TabUnreadMarker>("small-dot")
  const [animations, setAnimations] = createSignal(true)
  const [outcomes, setOutcomes] = createSignal<Record<string, "completed" | "failed">>(FIXTURE_OUTCOMES)
  const number = (sessionID: string) => tabs().findIndex((tab) => tab.sessionID === sessionID) + 1

  function finishRun(sessionID: string, failed = Math.random() >= 0.75) {
    if (!tabs().some((item) => item.sessionID === sessionID)) return
    const unread = active() === sessionID ? undefined : failed ? ("error" as const) : ("activity" as const)
    batch(() => {
      setOutcomes((current) => ({ ...current, [sessionID]: failed ? "failed" : "completed" }))
      setStatuses((current) => ({
        ...current,
        [sessionID]: { ...(current[sessionID] ?? EMPTY_SESSION_TAB_STATUS), busy: false, attention: false, unread },
      }))
      const index = number(sessionID) - 1
      const fixture = FIXTURE_TABS.find((tab) => tab.sessionID === sessionID)
      if (!failed && fixture && tabs()[index]?.title === undefined) setTabStore("items", index, "title", fixture.title)
    })
    setLastEvent(`标签 ${number(sessionID)} ${failed ? "执行失败" : "已完成"}${unread ? "（未读）" : ""}`)
  }

  const select = (sessionID: string) => {
    const status = statuses()[sessionID]
    batch(() => {
      setActive(sessionID)
      if (status?.unread) setStatuses((current) => ({ ...current, [sessionID]: { ...status, unread: undefined } }))
    })
  }

  const addTab = () => {
    const next = FIXTURE_TABS.find((fixture) => !tabs().some((tab) => tab.sessionID === fixture.sessionID))
    if (!next) {
      setLastEvent("所有示例标签页均已打开")
      return
    }
    setItems([...tabs().map((tab) => ({ ...tab })), { sessionID: next.sessionID }])
    select(next.sessionID)
    setLastEvent(`标签 ${number(next.sessionID)} 已新建`)
  }

  const controller = {
    tabs,
    current: active,
    add: addTab,
    search() {
      dialog.replace(() => (
        <DialogSelect
          title="示例会话列表"
          current={active()}
          options={FIXTURE_TABS.map((tab) => ({ title: tab.title, value: tab.sessionID, description: tab.project }))}
          onSelect={(option) => {
            if (!tabs().some((tab) => tab.sessionID === option.value)) {
              setItems([...tabs(), { ...FIXTURE_TABS.find((tab) => tab.sessionID === option.value)! }])
            }
            select(option.value)
            dialog.clear()
          }}
        />
      ))
    },
    detail(sessionID) {
      return FIXTURE_TABS.find((tab) => tab.sessionID === sessionID)?.project
    },
    status(sessionID) {
      return statuses()[sessionID] ?? EMPTY_SESSION_TAB_STATUS
    },
    select,
    rename(sessionID: string) {
      dialog.replace(() => (
        <DialogPrompt
          title="重命名示例标签页"
          value={tabs().find((tab) => tab.sessionID === sessionID)?.title}
          onConfirm={(title) => {
            if (!title.trim()) return
            setTabStore("items", (tab) => tab.sessionID === sessionID, "title", title.trim())
            dialog.clear()
          }}
        />
      ))
    },
    move(sessionID: string, index: number) {
      const next = moveSessionTab(tabs(), sessionID, index)
      if (next === tabs()) return
      setItems(next.map((tab) => ({ ...tab })))
    },
    close(sessionID?: string) {
      const target = sessionID ?? active()
      if (!target) return
      const result = closeSessionTab(tabs(), target)
      if (result.tabs === tabs()) return
      batch(() => {
        setItems(result.tabs.map((tab) => ({ ...tab })))
        setStatuses((current) => {
          const updated = { ...current }
          delete updated[target]
          return updated
        })
        if (active() === target && result.next) select(result.next)
        if (active() === target && !result.next) setActive(undefined)
      })
    },
  } satisfies SessionTabsController

  const cycle = (direction: 1 | -1) => {
    const tab = cycleSessionTab(tabs(), active(), direction)
    if (tab) select(tab.sessionID)
  }
  const startRun = (sessionID: string) => {
    setStatuses((current) => ({
      ...current,
      [sessionID]: {
        ...(current[sessionID] ?? EMPTY_SESSION_TAB_STATUS),
        busy: true,
        attention: false,
        unread: undefined,
      },
    }))
    setOutcomes((current) => {
      const next = { ...current }
      delete next[sessionID]
      return next
    })
    setLastEvent(`标签 ${number(sessionID)} 运行中`)
  }
  const prompt = (sessionID: string) => {
    const wasBusy = controller.status(sessionID).busy
    setStatuses((current) => {
      const status = current[sessionID] ?? EMPTY_SESSION_TAB_STATUS
      return {
        ...current,
        [sessionID]: {
          ...status,
          busy: true,
          unread: undefined,
          promptPulse: status.promptPulse + 1,
        },
      }
    })
    setLastEvent(`已向标签 ${number(sessionID)} 发送消息${wasBusy ? "（运行中排队）" : ""}`)
  }
  const randomInactiveTab = () => {
    const candidates = tabs().filter((tab) => {
      const status = controller.status(tab.sessionID)
      return !status.busy && !status.unread && !status.attention
    })
    const untitled = candidates.filter((tab) => tab.title === undefined)
    const pool = untitled.length > 0 ? untitled : candidates
    return pool[Math.floor(Math.random() * pool.length)]
  }
  const randomRunningTab = () => {
    const candidates = tabs().filter((tab) => {
      const status = controller.status(tab.sessionID)
      return status.busy && !status.attention
    })
    return candidates[Math.floor(Math.random() * candidates.length)]
  }
  const transcript = () => {
    const current = active()
    if (!current) return [{ text: "未选中任何会话", color: theme.text.muted }]
    const index = Math.max(
      0,
      FIXTURE_TABS.findIndex((fixture) => fixture.sessionID === current),
    )
    const fixture = FIXTURE_TABS[index]
    const status = controller.status(current)
    const outcome = outcomes()[current]
    const file = TRANSCRIPT_FILES[index % TRANSCRIPT_FILES.length]
    const lines = [
      { text: `> ${fixture.title}`, color: theme.text.base },
      { text: "", color: theme.text.base },
    ]
    if (!status.busy && !status.attention && outcome === undefined) {
      lines.push({ text: "暂无执行记录 — 按 s 启动此会话", color: theme.text.muted })
      return lines
    }
    lines.push(
      { text: "● 正在检查相关代码文件。", color: theme.text.base },
      { text: "", color: theme.text.base },
      { text: `  ✱ 读取 ${file}`, color: theme.text.muted },
      { text: `  ✱ 编辑 ${file}`, color: theme.text.muted },
      { text: `  ✱ 执行 npm test`, color: theme.text.muted },
      { text: "", color: theme.text.base },
    )
    if (status.attention === "question")
      lines.push({ text: "? 请选择实施方案", color: theme.hue.accent[200] })
    else if (status.attention === "permission")
      lines.push({ text: "! 等待命令执行权限确认", color: theme.hue.accent[200] })
    else if (status.busy) lines.push({ text: "● 执行中…", color: theme.hue.interactive[200] })
    else if (outcome === "failed")
      lines.push({
        text: `✗ npm test 失败 — ${file} 中有 3 项用例未通过`,
        color: theme.text.feedback.error.base,
      })
    else
      lines.push({
        text: `✓ 已完成 — 已更新 ${file} 且测试全部通过。`,
        color: theme.text.feedback.success.base,
      })
    return lines
  }

  const stateSummary = () => {
    const values = tabs().map((tab) => controller.status(tab.sessionID))
    const running = values.filter((status) => status.busy && !status.attention).length
    const waiting = values.filter((status) => status.attention).length
    const unread = values.filter((status) => status.unread !== undefined).length
    return [`当前 ${number(active() ?? "")}`, `${running} 运行中`, `${waiting} 待处理`, `${unread} 未读`].join("  ·  ")
  }

  const reset = (showcase = false) => {
    batch(() => {
      setItems(FIXTURE_TABS.slice(0, 6).map((tab) => ({ ...tab })))
      setStatuses(showcase ? FIXTURE_STATUSES : {})
      setOutcomes(showcase ? FIXTURE_OUTCOMES : {})
      setActive("fixture-1")
      setSpinner("dots")
      setMarker("small-dot")
      setAnimations(true)
      setOrientation("vertical")
      setWidth(SESSION_SIDEBAR_WIDTH)
      setIndicators("status")
    })
    setLastEvent(showcase ? "展示全部六种状态" : "已重置为空闲状态")
  }

  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: "返回组件预览",
        group: "组件预览",
        run() {
          props.context.ui.router.navigate({ type: "plugin", name: "storybook" })
        },
      },
      { bind: "up,k,left,h", title: "上一个标签页", group: "组件预览", run: () => cycle(-1) },
      { bind: "down,j,right,l", title: "下一个标签页", group: "组件预览", run: () => cycle(1) },
      ...Array.from({ length: 10 }, (_, index) => ({
        bind: `${(index + 1) % 10},ctrl+${(index + 1) % 10}`,
        title: `选择标签页 ${index + 1}`,
        group: "组件预览",
        run() {
          const tab = tabs()[index]
          if (tab) select(tab.sessionID)
        },
      })),
      {
        bind: "space",
        title: "随机启动空闲标签页",
        group: "组件预览",
        run() {
          const tab = randomInactiveTab()
          if (!tab) {
            setLastEvent("所有标签页均在运行或未读；请切换阅读或按 r 重置")
            return
          }
          startRun(tab.sessionID)
        },
      },
      {
        bind: "e",
        title: "随机结束运行中标签页",
        group: "组件预览",
        run() {
          const tab = randomRunningTab()
          if (!tab) {
            setLastEvent("当前无运行中标签页；按空格启动")
            return
          }
          finishRun(tab.sessionID)
        },
      },
      {
        bind: "p",
        title: "向当前标签页发送消息",
        group: "组件预览",
        run() {
          const current = active()
          if (!current) return
          prompt(current)
        },
      },
      {
        bind: "s",
        title: "运行当前标签页",
        group: "组件预览",
        run() {
          const current = active()
          if (!current) return
          if (controller.status(current).busy && !controller.status(current).attention) {
            setLastEvent(`标签 ${number(current)} 已在运行中`)
            return
          }
          startRun(current)
        },
      },
      ...(
        [
          { bind: "q", title: "模拟提问", attention: "question" },
          { bind: "a", title: "模拟权限确认", attention: "permission" },
          { bind: "i", title: "设为空闲", attention: false },
        ] as const
      ).map((state) => ({
        bind: state.bind,
        title: state.title,
        group: "组件预览",
        run() {
          const current = active()
          if (!current) return
          startRun(current)
          setStatuses((statuses) => ({
            ...statuses,
            [current]: { ...EMPTY_SESSION_TAB_STATUS, busy: Boolean(state.attention), attention: state.attention },
          }))
          setLastEvent(`标签 ${number(current)} ${state.attention || "空闲"}`)
        },
      })),
      ...(
        [
          { bind: "f", title: "完成当前标签页", failed: false },
          { bind: "x", title: "使当前标签页失败", failed: true },
        ] as const
      ).map((state) => ({
        bind: state.bind,
        title: state.title,
        group: "组件预览",
        run() {
          const current = active()
          if (!current) return
          cycle(1)
          finishRun(current, state.failed)
        },
      })),
      {
        bind: "c",
        title: "切换加载图标样式",
        group: "组件预览",
        run: () => setSpinner((value) => spinners[(spinners.indexOf(value) + 1) % spinners.length]),
      },
      {
        bind: "u",
        title: "切换未读标记样式",
        group: "组件预览",
        run: () => setMarker((value) => markers[(markers.indexOf(value) + 1) % markers.length]),
      },
      { bind: "m", title: "开关动画", group: "组件预览", run: () => setAnimations((value) => !value) },
      {
        bind: "g",
        title: "切换状态图标或序号",
        group: "组件预览",
        run: () => setIndicators((value) => (value === "status" ? "numbers" : "status")),
      },
      { bind: "t", title: "新建标签页", group: "组件预览", run: addTab },
      { bind: "d", title: "关闭标签页", group: "组件预览", run: () => controller.close() },
      {
        bind: "b",
        title: "切换紧凑或默认宽度",
        group: "组件预览",
        run: () => setWidth(railCompact() ? SESSION_SIDEBAR_WIDTH : SESSION_TABS_COMPACT_WIDTH),
      },
      {
        bind: "n",
        title: "切换标签页数量",
        group: "组件预览",
        run() {
          const count = tabs().length < 6 ? 6 : tabs().length < 12 ? 12 : 3
          setItems(FIXTURE_TABS.slice(0, count).map((tab) => ({ ...tab })))
          if (!tabs().some((tab) => tab.sessionID === active())) setActive("fixture-1")
        },
      },
      {
        bind: "o",
        title: "切换横向或纵向布局",
        group: "组件预览",
        run() {
          setOrientation((value) => (value === "vertical" ? "horizontal" : "vertical"))
        },
      },
      { bind: "r,shift+r", title: "重置为空闲", group: "组件预览", run: () => reset() },
      { bind: "v", title: "展示全部状态", group: "组件预览", run: () => reset(true) },
    ],
  }))

  return (
    <box
      width={dimensions().width}
      height={dimensions().height}
      flexDirection="column"
      backgroundColor={theme.background.base}
    >
      <box
        flexGrow={1}
        minHeight={0}
        flexDirection={vertical() ? "row" : "column"}
        onMouseDrag={resize.onMouseDrag}
        onMouseDragEnd={resize.onMouseDragEnd}
        onMouseUp={resize.onMouseUp}
      >
        <SessionTabs
          controller={controller}
          orientation={vertical() ? "vertical" : "horizontal"}
          width={resize.size()}
          spinner={spinner()}
          unreadMarker={marker()}
          animations={animations()}
          indicators={indicators()}
        />
        <box flexGrow={1} minWidth={0} paddingLeft={2} paddingRight={2} paddingTop={1} flexDirection="column">
          <For each={transcript()}>
            {(line) => (
              <text fg={line.color} wrapMode="none" selectable={false}>
                {line.text || " "}
              </text>
            )}
          </For>
        </box>
        <Show when={vertical()}>
          <PaneResizeHandle resize={resize} left={resize.size() - 1} />
        </Show>
      </box>
      <StoryFooter
        context={props.context}
        title="组件预览 / 会话标签栏"
        details={[
          vertical() ? `${railCompact() ? "紧凑侧栏" : "展开侧栏"} · ${resize.size()} 列` : "顶部横条",
          spinner(),
          indicators(),
          `${TAB_UNREAD_MARKERS[marker()]} ${marker()}`,
          animations() ? "动画开启" : "静态",
        ]}
        status={stateSummary()}
        message={lastEvent()}
        controls={[
          { shortcut: "b", label: "紧凑/默认宽度" },
          { shortcut: "n", label: "3/6/12 标签" },
          { shortcut: "s", label: "运行" },
          { shortcut: "space/e", label: "随机运行" },
          { shortcut: "p", label: "发送" },
          { shortcut: "q", label: "提问" },
          { shortcut: "a", label: "权限" },
          { shortcut: "i", label: "空闲" },
          { shortcut: "f/x", label: "完成/失败" },
          { shortcut: "t/d", label: "新增/关闭" },
          { shortcut: "c", label: "加载样式" },
          { shortcut: "g", label: "图标/序号" },
          { shortcut: "u", label: "未读样式" },
          { shortcut: "m", label: "动画" },
          { shortcut: "↑/↓", label: "选择" },
          { shortcut: "o", label: "布局" },
          { shortcut: "拖拽边缘", label: "调整宽度" },
          { shortcut: "r", label: "重置" },
          { shortcut: "v", label: "全部状态" },
          { shortcut: "esc", label: "返回" },
        ]}
      />
    </box>
  )
}

export const sessionTabsStory: Story = {
  id: "session-tabs",
  title: "多会话标签栏",
  render: (context) => <SessionTabsStory context={context} />,
}
