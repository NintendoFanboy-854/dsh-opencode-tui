import { createStore } from "solid-js/store"
import { createMemo, For, Match, Show, Switch } from "solid-js"
import { Portal, useRenderer, type JSX } from "@opentui/solid"
import { useTerminalDimensions } from "../../util/terminal-dimensions"
import type { ScrollBoxRenderable, TextareaRenderable } from "@opentui/core"
import { useTheme, useThemes } from "../../context/theme"
import type { PermissionReply, PermissionRequest } from "@opencode/client"
import { SplitBorder } from "../../ui/border"
import { useData } from "../../context/data"
import { filetype } from "../../util/filetype"
import { permissionAlwaysLines, permissionPresentation } from "../../util/permission"
import { getScrollAcceleration } from "../../util/scroll"
import { useConfig, useCursorStyle } from "../../config"
import { Keymap } from "../../context/keymap"
import { useInteractivity } from "../../context/interactivity"
import { usePathFormatter } from "../../context/path-format"
import { SimulationSemantics } from "../../simulation/semantics"
import { PatchDiff } from "../../component/patch-diff"
import { useToast } from "../../ui/toast"

type PermissionStage = "permission" | "reject"

function localizePermissionTitle(title: string) {
  return title
    .replace(/^Edit\s+/, "编辑 ")
    .replace(/^Read\s+/, "读取 ")
    .replace(/^List\s+/, "列出 ")
    .replace(/^Shell command$/, "终端命令")
    .replace(/^Call tool\s+/, "调用工具 ")
    .replace(/^Access external directory\s+/, "访问外部目录 ")
    .replace(/^Continue after repeated failures$/, "多次失败后继续执行")
    .replace(/\s+Subagent$/, " 子代理")
}

function localizePermissionLine(line: string) {
  return line
    .replace(/^Path:\s+/, "路径：")
    .replace(/^Pattern:\s+/, "匹配模式：")
    .replace(/^Query:\s+/, "查询词：")
    .replace(/^Operation:\s+/, "操作：")
    .replace(/^Position:\s+/, "位置：")
    .replace(/^Tool:\s+/, "工具：")
    .replace(
      /^This keeps the session running despite repeated failures\.$/,
      "尽管出现连续失败，仍继续运行当前会话。",
    )
}

function localizePermissionAlwaysLine(line: string) {
  const wildcard = line.match(/^This will always allow (.+) for this project\.$/)
  if (wildcard) return `当前项目内将始终允许执行 ${wildcard[1]}。`
  if (line === "This will always allow the following patterns for this project.") {
    return "当前项目内将始终允许以下匹配规则："
  }
  return line
}

function EditBody(props: { file?: string; diff?: string; patch?: string }) {
  const theme = useTheme()
  const themes = useThemes()
  const syntax = themes.currentSyntax
  const config = useConfig().data
  const dimensions = useTerminalDimensions()

  const filepath = createMemo(() => props.file ?? "")
  const diff = createMemo(() => props.diff ?? "")

  const view = createMemo(() => {
    const diffView = config.diffs?.view
    if (diffView === "unified") return "unified"
    if (diffView === "split") return "split"
    return dimensions().width > 120 ? "split" : "unified"
  })

  const ft = createMemo(() => filetype(filepath()))
  const scrollAcceleration = createMemo(() => getScrollAcceleration(config))

  return (
    <box flexDirection="column" gap={1}>
      <Show when={diff()}>
        <scrollbox
          height="100%"
          scrollAcceleration={scrollAcceleration()}
          verticalScrollbarOptions={{
            trackOptions: {
              backgroundColor: theme.background.base,
              foregroundColor: theme.scrollbar.base,
            },
          }}
        >
          <PatchDiff
            diff={diff()}
            hunkFg={theme.diff.text.hunkHeader}
            view={view()}
            filetype={ft()}
            syntaxStyle={syntax()}
            showLineNumbers={true}
            width="100%"
            wrapMode="word"
            fg={theme.text.base}
            addedBg={theme.diff.background.added}
            removedBg={theme.diff.background.removed}
            contextBg={theme.diff.background.context}
            addedSignColor={theme.diff.highlight.added}
            removedSignColor={theme.diff.highlight.removed}
            lineNumberFg={theme.diff.lineNumber.text}
            lineNumberBg={theme.diff.background.context}
            addedLineNumberBg={theme.diff.lineNumber.background.added}
            removedLineNumberBg={theme.diff.lineNumber.background.removed}
          />
        </scrollbox>
      </Show>
      <Show when={!diff()}>
        <Show
          when={props.patch}
          fallback={
            <box paddingLeft={1}>
              <text fg={theme.text.muted}>未提供差异对比内容</text>
            </box>
          }
        >
          {(patch) => (
            <scrollbox
              height="100%"
              scrollAcceleration={scrollAcceleration()}
              verticalScrollbarOptions={{
                trackOptions: {
                  backgroundColor: theme.background.base,
                  foregroundColor: theme.scrollbar.base,
                },
              }}
            >
              <code
                filetype="diff"
                drawUnstyledText={false}
                streaming={true}
                syntaxStyle={syntax()}
                content={patch()}
                fg={theme.text.muted}
              />
            </scrollbox>
          )}
        </Show>
      </Show>
    </box>
  )
}

export function PermissionPrompt(props: { request: PermissionRequest; directory?: string }) {
  const data = useData()
  const toast = useToast()
  const [store, setStore] = createStore({
    stage: "permission" as PermissionStage,
  })
  const pathFormatter = usePathFormatter()
  const session = createMemo(() => data.session.get(props.request.sessionID))

  const source = createMemo(() => {
    const tool = props.request.source
    if (!tool) return { input: undefined, metadata: undefined }
    const message = data.session.message.get(props.request.sessionID, tool.messageID)
    if (message?.type !== "assistant") return { input: undefined, metadata: undefined }
    const part = message.content.find((part) => part.type === "tool" && part.id === tool.id)
    if (part?.type === "tool" && part.state.status !== "streaming") {
      return { input: part.state.input, metadata: part.state.metadata }
    }
    return { input: undefined, metadata: undefined }
  })

  const theme = useTheme()
  const dimensions = useTerminalDimensions()

  function reply(value: PermissionReply, message?: string) {
    void data.session.permission
      .reply({ sessionID: props.request.sessionID, requestID: props.request.id, decision: value, message })
      .catch((error: unknown) => toast.error(error))
  }

  return (
    <Switch>
      <Match when={store.stage === "reject"}>
        <RejectPrompt
          action={props.request.action}
          instance={props.request.id}
          onConfirm={(message) => {
            reply("reject", message || undefined)
          }}
          onCancel={() => {
            setStore("stage", "permission")
          }}
        />
      </Match>
      <Match when={store.stage === "permission"}>
        {(() => {
          const current = permissionPresentation(
            {
              action: props.request.action,
              resources: props.request.resources,
              metadata: props.request.metadata,
              input: source().input,
              toolMetadata: source().metadata,
            },
            pathFormatter.format,
          )
          const localizedTitle = localizePermissionTitle(current.title)
          const localizedLines = current.lines.map(localizePermissionLine)
          let bodyScroll: ScrollBoxRenderable | undefined
          const bodyMaxHeight = () => Math.max(5, Math.floor(dimensions().height * 0.38))
          const presentationBody = () =>
            props.request.action === "edit" ? (
              <EditBody file={current.file} diff={current.diff} patch={current.patch} />
            ) : props.request.action === "external_directory" ? (
              <Show when={localizedLines.length > 0}>
                <box paddingLeft={1} gap={1} flexShrink={1}>
                  <text fg={theme.text.muted} flexShrink={0}>访问路径规则</text>
                  <scrollbox
                    ref={(r: ScrollBoxRenderable) => (bodyScroll = r)}
                    maxHeight={bodyMaxHeight()}
                    scrollbarOptions={{ visible: true }}
                    flexShrink={1}
                  >
                    <For each={localizedLines}>{(line) => <text fg={theme.text.base}>{line}</text>}</For>
                  </scrollbox>
                </box>
              </Show>
            ) : (
              <scrollbox
                ref={(r: ScrollBoxRenderable) => (bodyScroll = r)}
                maxHeight={bodyMaxHeight()}
                scrollbarOptions={{ visible: true }}
                flexShrink={1}
                paddingLeft={1}
              >
                <For each={localizedLines}>
                  {(line) => (
                    <text
                      fg={
                        props.request.action === "shell" ||
                        props.request.action === "subagent" ||
                        props.request.action === "task"
                          ? theme.text.base
                          : theme.text.muted
                      }
                    >
                      {line}
                    </text>
                  )}
                </For>
              </scrollbox>
            )

          const header = () => (
            <box flexDirection="column" gap={0}>
              <box flexDirection="row" gap={1} flexShrink={0}>
                <text fg={theme.text.feedback.warning.base}>{"△"}</text>
                <text fg={theme.text.base}>需要执行权限确认</text>
              </box>
              <Show when={props.request.action !== "shell" && localizedTitle}>
                <box flexDirection="row" gap={1} paddingLeft={2} flexShrink={0}>
                  <text fg={theme.text.muted} flexShrink={0}>
                    {current.icon}
                  </text>
                  <text fg={theme.text.base}>{localizedTitle}</text>
                </box>
              </Show>
            </box>
          )

          const body = (
            <SessionQuestion
              title="需要执行权限确认"
              semanticLabel={permissionSemanticLabel(props.request.action, localizedTitle)}
              instance={props.request.id}
              header={header()}
              body={(option) => (
                <Show when={option === "always"} fallback={presentationBody()}>
                  <box paddingLeft={1} gap={1}>
                    <For each={permissionAlwaysLines(props.request).map(localizePermissionAlwaysLine)}>
                      {(line, index) => <text fg={index() === 0 ? theme.text.muted : theme.text.base}>{line}</text>}
                    </For>
                  </box>
                </Show>
              )}
              options={
                props.request.save?.length
                  ? {
                      once: "允许一次",
                      always: "始终允许",
                      reject: "拒绝",
                    }
                  : { once: "允许一次", reject: "拒绝" }
              }
              escapeKey="reject"
              fullscreen
              canScroll={() => props.request.action !== "edit" && localizedLines.length > bodyMaxHeight()}
              onScroll={(delta) => bodyScroll?.scrollBy(delta)}
              onSelect={(option) => {
                if (option === "always") {
                  reply("always")
                  return
                }
                if (option === "reject") {
                  if (session()?.parentID) {
                    setStore("stage", "reject")
                    return
                  }
                  reply("reject")
                  return
                }
                reply("once")
              }}
            />
          )

          return body
        })()}
      </Match>
    </Switch>
  )
}

export function permissionSemanticLabel(action: string, title?: string) {
  return `需要执行权限确认：${title ?? action}`
}

function RejectPrompt(props: {
  action: string
  instance: string
  onConfirm: (message: string) => void
  onCancel: () => void
}) {
  let input: TextareaRenderable
  const enabled = useInteractivity()
  const theme = useTheme()
  const cursorStyle = useCursorStyle()
  const dimensions = useTerminalDimensions()
  const narrow = createMemo(() => dimensions().width < 80)
  Keymap.createLayer(() => ({
    mode: "base",
    commands: [
      {
        id: "app.exit",
        title: "取消拒绝",
        group: "权限",
        run(_input, event) {
          if (event?.ctrl && event.name === "c" && input.plainText) {
            input.setText("")
            return
          }
          props.onCancel()
        },
      },
      { bind: "escape", title: "取消拒绝", group: "权限", run: () => props.onCancel() },
      {
        bind: "return",
        title: "确认拒绝",
        group: "权限",
        run: () => props.onConfirm(input.plainText),
      },
    ],
  }))

  return (
    <box
      id="session.permission.reject"
      ref={SimulationSemantics.bind(() => ({
        instance: props.instance,
        role: "dialog",
        label: `拒绝权限：${props.action}`,
      }))}
      backgroundColor={theme.background.raised.base}
      border={["left"]}
      borderColor={theme.text.feedback.error.base}
      customBorderChars={SplitBorder.customBorderChars}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1}>
        <box flexDirection="row" gap={1} paddingLeft={1}>
          <text fg={theme.text.feedback.error.base}>{"△"}</text>
          <text fg={theme.text.base}>拒绝执行权限</text>
        </box>
        <box paddingLeft={1}>
          <text fg={theme.text.muted}>告诉 DeepSeek 你的修改建议或替代方案</text>
        </box>
      </box>
      <box
        flexDirection={narrow() ? "column" : "row"}
        flexShrink={0}
        paddingTop={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        backgroundColor={theme.decrease(theme.background.raised.base)}
        justifyContent={narrow() ? "flex-start" : "space-between"}
        alignItems={narrow() ? "flex-start" : "center"}
        gap={1}
      >
        <textarea
          id="session.permission.reject.message"
          ref={(val: TextareaRenderable) => {
            input = val
            SimulationSemantics.bind(() => ({
              instance: props.instance,
              role: "textbox",
              label: "拒绝原因",
              focused: val.focused,
              disabled: false,
            }))(val)
            val.traits = { status: "REJECT" }
          }}
          focused={enabled()}
          textColor={theme.text.base}
          focusedTextColor={theme.text.base}
          cursorColor={theme.text.base}
          cursorStyle={cursorStyle()}
        />
        <box
          id="session.permission.reject.actions"
          ref={SimulationSemantics.bind(() => ({
            instance: props.instance,
            role: "group",
            label: "拒绝操作",
          }))}
          flexDirection="row"
          gap={2}
          flexShrink={0}
        >
          <box
            id="session.permission.reject.confirm"
            ref={SimulationSemantics.bind(() => ({
              instance: props.instance,
              role: "button",
              label: "确认拒绝",
              disabled: false,
            }))}
            onMouseUp={() => props.onConfirm(input.plainText)}
          >
            <text fg={theme.text.base}>
              enter <span style={{ fg: theme.text.muted }}>确认</span>
            </text>
          </box>
          <box
            id="session.permission.reject.cancel"
            ref={SimulationSemantics.bind(() => ({
              instance: props.instance,
              role: "button",
              label: "取消拒绝",
              disabled: false,
            }))}
            onMouseUp={props.onCancel}
          >
            <text fg={theme.text.base}>
              esc <span style={{ fg: theme.text.muted }}>取消</span>
            </text>
          </box>
        </box>
      </box>
    </box>
  )
}

export function SessionQuestion<const T extends Record<string, string>>(props: {
  title: string
  semanticLabel?: string
  instance: string
  id?: string
  group?: string
  choicesLabel?: string
  header?: JSX.Element
  body: JSX.Element | ((option: keyof T) => JSX.Element)
  options: T
  escapeKey?: keyof T
  fullscreen?: boolean
  canScroll?: () => boolean
  onScroll?: (delta: number) => void
  onSelect: (option: keyof T) => void
}) {
  const theme = useTheme()
  const dimensions = useTerminalDimensions()
  const keys = Object.keys(props.options) as (keyof T)[]
  const [store, setStore] = createStore({
    selected: keys[0],
    expanded: false,
  })
  const narrow = createMemo(() => dimensions().width < 80)
  const shortcuts = Keymap.useShortcuts()
  const id = () => props.id ?? "session.permission"
  const group = () => props.group ?? "权限"
  const dismiss = () => {
    if (store.expanded) {
      setStore("expanded", false)
      return
    }
    if (props.escapeKey) props.onSelect(props.escapeKey)
  }

  Keymap.createLayer(() => ({
    mode: "base",
    commands: [
      ...(props.escapeKey
        ? [
            {
              id: "app.exit",
              title: "拒绝权限请求",
              group: group(),
              bind: false as const,
              run: dismiss,
            },
          ]
        : []),
      ...(props.fullscreen
        ? [
            {
              id: "permission.prompt.fullscreen",
              title: "切换权限全屏预览",
              group: group(),
              bind: false as const,
              run: () => setStore("expanded", (value) => !value),
            },
          ]
        : []),
      ...(props.onScroll && (props.canScroll ? props.canScroll() : true)
        ? [
            {
              bind: "pageup",
              title: "向上翻页",
              group: group(),
              run: () => props.onScroll?.(-Math.max(4, Math.floor(dimensions().height * 0.2))),
            },
            {
              bind: "pagedown",
              title: "向下翻页",
              group: group(),
              run: () => props.onScroll?.(Math.max(4, Math.floor(dimensions().height * 0.2))),
            },
            {
              bind: "ctrl+u",
              title: "向上半页滚动",
              group: group(),
              run: () => props.onScroll?.(-Math.max(3, Math.floor(dimensions().height * 0.2))),
            },
            {
              bind: "ctrl+d",
              title: "向下半页滚动",
              group: group(),
              run: () => props.onScroll?.(Math.max(3, Math.floor(dimensions().height * 0.2))),
            },
          ]
        : []),
      ...(keys.length > 1
        ? [
            {
              bind: "left,h",
              title: "上一选项",
              group: group(),
              run: () => {
                const index = keys.indexOf(store.selected)
                setStore("selected", keys[(index - 1 + keys.length) % keys.length])
              },
            },
            {
              bind: "right,l",
              title: "下一选项",
              group: group(),
              run: () => {
                const index = keys.indexOf(store.selected)
                setStore("selected", keys[(index + 1) % keys.length])
              },
            },
          ]
        : []),
      {
        bind: "return",
        title: "确认当前选项",
        group: group(),
        run: () => props.onSelect(store.selected),
      },
      ...(props.escapeKey ? [{ bind: "escape", title: "拒绝权限请求", group: group(), run: dismiss }] : []),
    ],
    bindings: [...(props.escapeKey ? ["app.exit"] : []), ...(props.fullscreen ? ["permission.prompt.fullscreen"] : [])],
  }))

  const hint = createMemo(() => (store.expanded ? "退出全屏" : "全屏查看"))
  useRenderer()

  const content = () => (
    <box
      id={id()}
      ref={SimulationSemantics.bind(() => ({
        instance: props.instance,
        role: "dialog",
        label: props.semanticLabel ?? props.title,
        expanded: store.expanded,
      }))}
      backgroundColor={theme.background.raised.base}
      border={["left"]}
      borderColor={theme.background.action.primary.focused}
      customBorderChars={SplitBorder.customBorderChars}
      {...(store.expanded
        ? { top: dimensions().height * -1 + 1, bottom: 1, left: 2, right: 2, position: "absolute" }
        : {
            top: 0,
            maxHeight: Math.max(10, Math.min(18, Math.floor(dimensions().height * 0.6))),
            bottom: 0,
            left: 0,
            right: 0,
            position: "relative",
          })}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1} flexGrow={1}>
        <Show
          when={props.header}
          fallback={
            <box flexDirection="row" gap={1} paddingLeft={1} flexShrink={0}>
              <text fg={theme.text.feedback.warning.base}>{"△"}</text>
              <text fg={theme.text.base}>{props.title}</text>
            </box>
          }
        >
          <box paddingLeft={1} flexShrink={0}>
            {props.header}
          </box>
        </Show>
        {typeof props.body === "function" ? props.body(store.selected) : props.body}
      </box>
      <box
        flexDirection={narrow() ? "column" : "row"}
        flexShrink={0}
        gap={1}
        paddingTop={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        backgroundColor={theme.decrease(theme.background.raised.base)}
        justifyContent={narrow() ? "flex-start" : "space-between"}
        alignItems={narrow() ? "flex-start" : "center"}
      >
        <box
          id={`${id()}.actions`}
          ref={SimulationSemantics.bind(() => ({
            instance: props.instance,
            role: "listbox",
            label: props.choicesLabel ?? "权限操作选项",
          }))}
          flexDirection="row"
          gap={1}
          flexShrink={0}
        >
          <For each={keys}>
            {(option) => (
              <box
                id={`${id()}.action.${String(option)}`}
                ref={SimulationSemantics.bind(() => ({
                  instance: props.instance,
                  role: "option",
                  label: props.options[option],
                  focused: option === store.selected,
                  selected: option === store.selected,
                  disabled: false,
                }))}
                paddingLeft={1}
                paddingRight={1}
                backgroundColor={
                  option === store.selected
                    ? theme.background.action.primary.focused
                    : theme.background.action.primary.base
                }
                onMouseMove={() => setStore("selected", option)}
                onMouseUp={() => {
                  setStore("selected", option)
                  props.onSelect(option)
                }}
              >
                <text
                  fg={option === store.selected ? theme.text.action.primary.focused : theme.text.action.primary.base}
                >
                  {props.options[option]}
                </text>
              </box>
            )}
          </For>
        </box>
        <box flexDirection="row" gap={2} flexShrink={0}>
          <Show when={props.fullscreen}>
            <text fg={theme.text.base}>
              {shortcuts.get("permission.prompt.fullscreen")} <span style={{ fg: theme.text.muted }}>{hint()}</span>
            </text>
          </Show>
          <Show when={keys.length > 1}>
            <text fg={theme.text.base}>
              {"⇆"} <span style={{ fg: theme.text.muted }}>选择</span>
            </text>
          </Show>
          <text fg={theme.text.base}>
            enter <span style={{ fg: theme.text.muted }}>确认</span>
          </text>
        </box>
      </box>
    </box>
  )

  return (
    <Show when={!store.expanded} fallback={<Portal>{content()}</Portal>}>
      {content()}
    </Show>
  )
}
