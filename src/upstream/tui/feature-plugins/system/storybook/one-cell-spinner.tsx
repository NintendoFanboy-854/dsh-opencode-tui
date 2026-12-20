import type { Plugin } from "@opencode/plugin/tui"
import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "../../../util/terminal-dimensions"
import { batch, createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { OneCellSpinner } from "../../../component/one-cell-spinner"
import { useConfig } from "../../../config"
import { entrySplashLayout } from "../../../mini/splash"
import { resolveDshTuiVersion } from "../../../editor"
import { stringWidth } from "../../../util/string-width"
import { StoryFooter } from "./footer"
import type { Story } from "./index"
import { ONE_CELL_SPINNERS } from "./one-cell-spinner.fixtures"

function OneCellSpinnerStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const theme = props.context.theme
  const config = useConfig()
  const [selected, setSelected] = createSignal(39)
  const [speed, setSpeed] = createSignal(1)
  const [animations, setAnimations] = createSignal(config.data.animations ?? true)
  const [paused, setPaused] = createSignal(false)
  const [glow, setGlow] = createSignal(true)
  const [solo, setSolo] = createSignal(false)
  const [epoch, setEpoch] = createSignal(0)
  const [age, setAge] = createSignal(0)
  const animation = () => ONE_CELL_SPINNERS[selected()]!
  const timing = createMemo(() => {
    const item = animation()
    const cycle = (item.frames.length * item.interval) / speed()
    if (!item.pace) return `${Math.round((item.interval / speed()) * 10) / 10}ms tick / ${cycle}ms cycle`
    return `${(cycle / item.pace.initial / 1000).toFixed(2)}s to ${(cycle / item.pace.final / 1000).toFixed(2)}s cycle`
  })
  const previewWidth = () => (solo() ? Math.min(dimensions().width, 64) : dimensions().width)
  const speeds = createMemo(() => (dimensions().width >= 60 ? [0.5, 1, 2] : [speed()]))
  const splash = createMemo(() =>
    entrySplashLayout({ width: Math.max(1, previewWidth() - 8), version: resolveDshTuiVersion(), detail: "~/src/deepseek" }),
  )
  let scroll: ScrollBoxRenderable | undefined
  const revealSelected = () => {
    if (!scroll || scroll.isDestroyed) return
    const rows = scroll.viewport.height
    scroll.scrollTo(Math.max(0, Math.min(selected() - Math.floor(rows / 2), ONE_CELL_SPINNERS.length - rows)))
  }
  createEffect(revealSelected)

  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: solo() ? "退出聚焦" : "返回组件预览",
        group: "组件预览",
        run: () => {
          if (solo()) return setSolo(false)
          props.context.ui.router.navigate({ type: "plugin", name: "storybook" })
        },
      },
      {
        bind: "up,k",
        title: "上一个动画",
        group: "组件预览",
        run: () => setSelected((value) => (value + ONE_CELL_SPINNERS.length - 1) % ONE_CELL_SPINNERS.length),
      },
      {
        bind: "down,j",
        title: "下一个动画",
        group: "组件预览",
        run: () => setSelected((value) => (value + 1) % ONE_CELL_SPINNERS.length),
      },
      {
        bind: "s",
        title: "切换速度",
        group: "组件预览",
        run: () => setSpeed((value) => (value === 0.5 ? 1 : value === 1 ? 2 : 0.5)),
      },
      { bind: "space", title: "暂停 / 继续", group: "组件预览", run: () => setPaused((value) => !value) },
      { bind: "a", title: "开关动画", group: "组件预览", run: () => setAnimations((value) => !value) },
      { bind: "g", title: "开关呼吸亮度", group: "组件预览", run: () => setGlow((value) => !value) },
      {
        bind: "f",
        title: "聚焦当前动画",
        group: "组件预览",
        run: () =>
          batch(() => {
            setSolo((value) => !value)
            if (solo()) setEpoch((value) => value + 1)
          }),
      },
      {
        bind: "p",
        title: "重播动画",
        group: "组件预览",
        run: () =>
          batch(() => {
            setAge(0)
            setEpoch((value) => value + 1)
          }),
      },
      ...(animation().pace
        ? [
            {
              bind: "t",
              title: "切换运行耗时",
              group: "组件预览",
              run: () => setAge((value) => (value === 0 ? 30_000 : value === 30_000 ? 60_000 : 0)),
            },
          ]
        : []),
      {
        bind: "r",
        title: "重置预览",
        group: "组件预览",
        run: () =>
          batch(() => {
            setSelected(39)
            setSpeed(1)
            setAnimations(config.data.animations ?? true)
            setPaused(false)
            setGlow(true)
            setSolo(false)
            setAge(0)
            setEpoch((value) => value + 1)
          }),
      },
    ],
  }))

  return (
    <box
      width={dimensions().width}
      height={dimensions().height}
      backgroundColor={theme.background.base}
      justifyContent={solo() ? "center" : undefined}
      alignItems={solo() ? "center" : undefined}
    >
      <Show when={!solo()}>
        <text fg={theme.text.base} flexShrink={0}>
          one-cell motion lab.
        </text>
      </Show>
      <For each={[epoch()]}>
        {() => (
          <>
            <Show when={!solo()}>
              <box flexDirection="row" height={1} flexShrink={0} paddingLeft={1}>
                <text width={22} fg={theme.text.muted}>
                  pattern
                </text>
                <For each={speeds()}>
                  {(value) => (
                    <text width={7} fg={theme.text.muted}>
                      {value}x
                    </text>
                  )}
                </For>
                <text fg={theme.text.muted}>cycle @1x</text>
              </box>
              <scrollbox
                ref={scroll}
                flexGrow={1}
                minHeight={1}
                viewportOptions={{ paddingLeft: 1 }}
                onSizeChange={() => queueMicrotask(revealSelected)}
              >
                <For each={ONE_CELL_SPINNERS}>
                  {(item, index) => (
                    <box height={1} flexShrink={0} flexDirection="row">
                      <text
                        width={22}
                        wrapMode="none"
                        fg={index() === selected() ? theme.text.formfield.selected : theme.text.formfield.base}
                      >
                        {index() === selected() ? ">" : " "}
                        {String(index() + 1).padStart(2)} {item.name.toLowerCase()}.
                      </text>
                      <For each={speeds()}>
                        {(value) => (
                          <box width={7} flexShrink={0}>
                            <OneCellSpinner
                              animation={item}
                              age={age()}
                              speed={value}
                              animations={animations()}
                              paused={paused()}
                              glow={glow()}
                              color={theme.hue.interactive[200]}
                            />
                          </box>
                        )}
                      </For>
                      <text width={10} fg={theme.text.muted}>
                        {item.pace ? "adaptive" : `${item.frames.length * item.interval}ms`}
                      </text>
                      <Show when={dimensions().width >= 80}>
                        <text fg={theme.text.muted}>
                          {[...new Set(item.frames)].join(" ")}
                          {item.levels ? "  + intensity" : ""}
                        </text>
                      </Show>
                    </box>
                  )}
                </For>
              </scrollbox>
            </Show>
            <box
              width={previewWidth()}
              flexShrink={0}
              paddingLeft={1}
              paddingRight={1}
              alignItems={solo() ? "center" : undefined}
            >
              <text fg={theme.text.base} maxWidth="100%" attributes={solo() ? TextAttributes.BOLD : 0}>
                <Show when={!solo()}>{String(selected() + 1).padStart(2, "0")} / </Show>
                {animation().name.toLowerCase()}.
              </text>
              <Show when={!solo()}>
                <text fg={theme.text.muted} maxWidth="100%">
                  {animation().description}
                </text>
                <text fg={theme.text.muted}>
                  {speed()}x: {timing()}
                </text>
              </Show>
              <box
                width={
                  solo() ? Math.min(previewWidth() - 2, stringWidth(splash().label + splash().metadata) + 7) : "100%"
                }
                marginTop={solo() ? 1 : 0}
              >
                <box height={1} flexDirection="row">
                  <text width={7} fg={theme.text.muted}>
                    work
                  </text>
                  <OneCellSpinner
                    animation={animation()}
                    age={age()}
                    speed={speed()}
                    animations={animations()}
                    paused={paused()}
                    glow={glow()}
                    color={theme.hue.interactive[200]}
                  />
                  <text fg={theme.text.base}> esc 停止</text>
                </box>
                <box height={1} flexDirection="row">
                  <text width={7} fg={theme.text.muted}>
                    launch
                  </text>
                  <OneCellSpinner
                    animation={animation().launch ?? animation()}
                    speed={speed()}
                    animations={animations()}
                    paused={paused()}
                    glow={glow()}
                    color={theme.text.base}
                  />
                  <text fg={theme.text.base} wrapMode="none">
                    {splash().label.slice(1)}
                    <span style={{ fg: theme.text.muted }}>{splash().metadata}</span>
                  </text>
                </box>
              </box>
            </box>
          </>
        )}
      </For>
      <Show when={!solo()}>
        <StoryFooter
          context={props.context}
          title="组件预览 / 单格动效"
          details={[animations() ? (paused() ? "已暂停" : "播放中") : "动画关闭", glow() ? "呼吸开启" : "仅形状"]}
          status={animation().pace ? `起始 ${age() / 1000}s | 30s 后减速` : undefined}
          controls={[
            { shortcut: "j/k", label: "选择" },
            { shortcut: "s", label: "速度" },
            { shortcut: "space", label: "暂停" },
            { shortcut: "a", label: "动画" },
            { shortcut: "g", label: "呼吸" },
            { shortcut: "f", label: "聚焦" },
            { shortcut: "p", label: "重播" },
            ...(animation().pace ? [{ shortcut: "t", label: "耗时 0/30/60s" }] : []),
            { shortcut: "r", label: "重置" },
            { shortcut: "esc", label: "返回" },
          ]}
        />
      </Show>
    </box>
  )
}

export const oneCellSpinnerStory: Story = {
  id: "one-cell-spinners",
  title: "单格加载动画",
  render: (context) => <OneCellSpinnerStory context={context} />,
}
