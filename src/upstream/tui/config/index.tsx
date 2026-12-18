export * as Config from "."

import { createBindingLookup } from "@opentui/keymap/extras"
import { Vcs } from "@opencode/schema/vcs"
import { Schema } from "effect"
import { createContext, createMemo, onCleanup, type JSX, useContext } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { safeWatch } from "../util/watch"
import { existsSync, lstatSync, realpathSync } from "node:fs"
import path from "path"
import { TuiKeybind } from "./keybind"

export interface Interface {
  readonly path?: string
  readonly get: () => Promise<Info>
  readonly update: (update: (draft: any) => void) => Promise<Info>
}

export const AttentionSoundName = Schema.Literals([
  "default",
  "question",
  "permission",
  "error",
  "done",
  "subagent_done",
])
export type AttentionSoundName = Schema.Schema.Type<typeof AttentionSoundName>
export type AttentionSoundPaths = Partial<Record<AttentionSoundName, string>>

export const MiniWorkSpinner = Schema.Literals([
  "block-soft-slide",
  "block-soft-sweep",
  "block-low-comet",
  "block-low-duet",
  "block-shuttle",
  "block-bridge",
  "block-squeeze",
  "small-toggle",
  "square-toggle",
  "grow-shrink",
  "quadrant-orbit",
  "crosshatch",
  "density-wave",
  "seed",
])
export type MiniWorkSpinner = Schema.Schema.Type<typeof MiniWorkSpinner>

export const Plugin = Schema.Union([
  Schema.String,
  Schema.Struct({
    package: Schema.String.annotate({ description: "插件包名或路径" }),
    options: Schema.optional(Schema.Record(Schema.String, Schema.Any)).annotate({
      description: "传递给插件的配置参数",
    }),
  }),
])

export const DiffSource = Schema.Union([Vcs.Mode, Schema.Literal("turn")])
export type DiffSource = Schema.Schema.Type<typeof DiffSource>

export const Cursor = Schema.Struct({
  style: Schema.optional(Schema.Literals(["block", "underline", "line", "default"])).annotate({
    description: "光标形状；设为 'default' 时保持终端原有光标样式",
  }),
  blinking: Schema.optional(Schema.Boolean).annotate({
    description: "光标是否闪烁；style 为 'default' 时不生效",
  }),
}).annotate({ description: "终端光标设置" })

export const Info = Schema.Struct({
  theme: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String).annotate({ description: "主题名称（默认 deepseek）" }),
      mode: Schema.optional(Schema.Literals(["system", "dark", "light"])).annotate({
        description: "深浅色模式；'system' 跟随终端配色",
      }),
    }),
  ).annotate({ description: "主题配色设置" }),
  keybinds: Schema.optional(TuiKeybind.KeybindOverrides).annotate({ description: "自定义快捷键绑定" }),
  plugins: Schema.optional(Schema.Array(Plugin)).annotate({
    description: "按顺序启用的插件列表与外部扩展包声明",
  }),
  leader: Schema.optional(
    Schema.Struct({
      timeout: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
        description: "按下引导键（Leader）后等待后续按键的超时时间（毫秒）",
      }),
    }),
  ).annotate({ description: "引导键行为设置" }),
  scroll: Schema.optional(
    Schema.Struct({
      speed: Schema.optional(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0.001))).annotate({
        description: "每次滚动步进的行距系数",
      }),
      acceleration: Schema.optional(Schema.Boolean).annotate({
        description: "连续快速滚动时启用惯性加速",
      }),
    }),
  ).annotate({ description: "滚动行为设置" }),
  attention: Schema.optional(
    Schema.Struct({
      notifications: Schema.optional(Schema.Boolean).annotate({ description: "发送系统桌面通知" }),
      sound: Schema.optional(Schema.Boolean).annotate({ description: "播放提示音" }),
      volume: Schema.optional(
        Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1)),
      ).annotate({ description: "提示音音量（0 至 1）" }),
      sound_pack: Schema.optional(Schema.String).annotate({ description: "当前启用的提示音包标识" }),
      sounds: Schema.optional(Schema.Record(AttentionSoundName, Schema.optionalKey(Schema.String))).annotate({
        description: "按事件自定义提示音文件路径",
      }),
    }),
  ).annotate({ description: "通知与提示音设置" }),
  diffs: Schema.optional(
    Schema.Struct({
      source: Schema.optional(DiffSource).annotate({
        description:
          "默认差异对比来源；默认为 'branch'（分支与本地未提交改动），'turn' 显示最近一轮会话改动（非会话状态下回退为 'branch'）",
      }),
      wrap: Schema.optional(Schema.Literals(["word", "none"])).annotate({
        description: "差异代码的自动换行方式",
      }),
      tree: Schema.optional(Schema.Boolean).annotate({ description: "显示差异文件树侧栏" }),
      single: Schema.optional(Schema.Boolean).annotate({ description: "单文件逐个查看补丁" }),
      fullscreen: Schema.optional(Schema.Boolean).annotate({
        description: "以全屏模式打开差异面板，并记住上次全屏状态",
      }),
      view: Schema.optional(Schema.Literals(["auto", "split", "unified"])).annotate({
        description: "差异布局方式；'auto' 根据可用宽度自动切换分栏或统一视图",
      }),
    }),
  ).annotate({ description: "代码差异视图设置" }),
  terminal: Schema.optional(
    Schema.Struct({
      title: Schema.optional(Schema.Boolean).annotate({ description: "自动更新终端窗口标题" }),
      copy: Schema.optional(Schema.Literals(["manual", "select"])).annotate({
        description: "复制方式：手动复制或选中文本后自动复制",
      }),
    }),
  ).annotate({ description: "终端集成设置" }),
  prompt: Schema.optional(
    Schema.Struct({
      editor: Schema.optional(Schema.Boolean).annotate({
        description: "将当前编辑器活动文件或选区作为提问上下文",
      }),
      paste: Schema.optional(Schema.Literals(["compact", "full"])).annotate({
        description: "大段粘贴文本显示为紧凑占位符或完整展开文本",
      }),
      image_preview: Schema.optional(Schema.Boolean).annotate({
        description: "在输入框上方显示图片附件缩略预览",
      }),
      hints: Schema.optional(Schema.Boolean).annotate({
        description: "在输入框下方显示代理切换与命令面板快捷键提示",
      }),
    }),
  ).annotate({ description: "输入框行为设置" }),
  session: Schema.optional(
    Schema.Struct({
      sidebar: Schema.optional(Schema.Literals(["auto", "hide"])).annotate({
        description: "会话侧边栏显示策略；'auto' 在终端宽度充足时自动展开",
      }),
      scrollbar: Schema.optional(Schema.Boolean).annotate({ description: "显示会话消息区滚动条" }),
      submit_scroll: Schema.optional(Schema.Literals(["bottom", "keep"])).annotate({
        description: "发送消息后自动滚动到底部，或保持当前位置",
      }),
      thinking: Schema.optional(Schema.Literals(["show", "hide"])).annotate({
        description: "默认展开或折叠模型推理思考过程",
      }),
      grouping: Schema.optional(Schema.Literals(["auto", "none"])).annotate({
        description: "自动归并连续工具与思考步骤，或逐条独立展示",
      }),
      verbosity: Schema.optional(Schema.Literals(["low", "medium", "high"])).annotate({
        description: "消息详情级别：low 折叠工具与思考摘要，high 默认展开探索与指令分组",
      }),
      image_preview: Schema.optional(Schema.Boolean).annotate({
        description: "在会话流中内联渲染用户图片附件与工具生成的图像",
      }),
      tps: Schema.optional(Schema.Boolean).annotate({
        description: "流式输出时实时显示每秒输出 Token 速率",
      }),
      markdown: Schema.optional(Schema.Literals(["source", "rendered"])).annotate({
        description: "显示 Markdown 原始语法标记或渲染后的排版内容",
      }),
      new_location: Schema.optional(Schema.Literals(["launch", "inherit"])).annotate({
        description: "新建会话时使用启动目录或继承当前会话所在目录",
      }),
      permissions: Schema.optional(Schema.Literals(["prompt", "autoaccept"])).annotate({
        description: "遇到工具权限请求时弹窗确认或自动批准",
      }),
    }),
  ).annotate({ description: "会话视图与交互设置" }),
  tabs: Schema.optional(
    Schema.Struct({
      mode: Schema.optional(Schema.Literals(["auto", "on", "off"])).annotate({
        description: "多会话标签栏开关：自动、始终开启或关闭",
      }),
      enabled: Schema.optional(Schema.Boolean).annotate({
        description: "旧版标签栏开关；建议使用 mode 配置",
      }),
      scope: Schema.optional(Schema.Literals(["global", "cwd"])).annotate({
        description: "全局共享标签页或按工作目录隔离标签页",
      }),
      layout: Schema.optional(Schema.Literals(["horizontal", "vertical"])).annotate({
        description: "顶部横向标签条或侧边纵向标签栏",
      }),
      indicators: Schema.optional(Schema.Literals(["status", "numbers"])).annotate({
        description: "标签指示器显示运行状态图标或序号",
      }),
    }),
  ).annotate({ description: "多会话标签栏设置" }),
  mini: Schema.optional(
    Schema.Struct({
      thinking: Schema.optional(Schema.Literals(["show", "hide"])).annotate({
        description: "显示或隐藏模型推理思考过程",
      }),
      tools: Schema.optional(Schema.Literals(["show", "hide"])).annotate({
        description: "显示或隐藏工具调用及前置说明文本",
      }),
      shell_output: Schema.optional(Schema.Literals(["show", "hide"])).annotate({
        description: "显示或隐藏原始终端命令输出",
      }),
      turn_summary: Schema.optional(Schema.Literals(["show", "hide"])).annotate({
        description: "在历史回滚区显示或隐藏代理、模型与耗时摘要",
      }),
      footer: Schema.optional(Schema.Literals(["show", "hide"])).annotate({
        description: "在底栏显示或隐藏活动状态、模型、用量与上下文信息",
      }),
      splash: Schema.optional(Schema.Literals(["show", "hide"])).annotate({
        description: "显示或隐藏启动与退出横幅",
      }),
      work_spinner: Schema.optional(MiniWorkSpinner).annotate({
        description: "Mini 模式底栏运行动画样式（默认 block-soft-slide）",
      }),
      mono: Schema.optional(Schema.Boolean).annotate({
        description: "使用单色纯 ASCII 输出",
      }),
      replay: Schema.optional(Schema.Boolean).annotate({
        description: "恢复会话或调整终端尺寸时重放历史记录",
      }),
      replay_limit: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
        description: "重放时恢复的最新消息最大条数",
      }),
    }),
  ).annotate({ description: "精简模式（Mini）显示设置" }),
  debug: Schema.optional(
    Schema.Struct({
      devtools: Schema.optional(Schema.Boolean).annotate({ description: "显示开发者调试状态栏" }),
      timing: Schema.optional(Schema.Boolean).annotate({ description: "显示首帧渲染耗时诊断" }),
      turn_tokens: Schema.optional(Schema.Union([Schema.Boolean, Schema.Literal("verbose")])).annotate({
        description: "显示每轮 Token 用量诊断（设为 verbose 时包含工具输入详情）",
      }),
    }),
  ).annotate({ description: "调试与诊断设置" }),
  experimental: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)).annotate({
    description: "实验性特性开关",
  }),
  animations: Schema.optional(Schema.Boolean).annotate({ description: "启用界面过渡与加载动画" }),
  highlights: Schema.optional(Schema.Boolean).annotate({
    description: "版本更新后显示更新亮点说明",
  }),
  mouse: Schema.optional(Schema.Boolean).annotate({ description: "启用终端鼠标事件捕获" }),
  cursor: Schema.optional(Cursor),
})
export type Info = Schema.Schema.Type<typeof Info>

export type Resolved = Omit<
  Info,
  "attention" | "cursor" | "keybinds" | "leader" | "mouse" | "session" | "tabs" | "theme"
> & {
  theme: {
    name: string
    mode?: "system" | "dark" | "light"
  }
  attention: {
    notifications: boolean
    sound: boolean
    volume: number
    sound_pack: string
    sounds: AttentionSoundPaths
  }
  keybinds: TuiKeybind.BindingLookupView
  leader: { timeout: number }
  mouse: boolean
  cursor: {
    style: "block" | "underline" | "line" | "default"
    blinking: boolean
  }
  session: Omit<NonNullable<Info["session"]>, "new_location" | "permissions" | "tps"> & {
    new_location: "launch" | "inherit"
    permissions: "prompt" | "autoaccept"
    tps: boolean
  }
  tabs: {
    mode: "auto" | "on" | "off"
    enabled: boolean
    scope: "global" | "cwd"
    layout: "horizontal" | "vertical"
    indicators: "status" | "numbers"
  }
}

export function normalizeConfigThemeName(rawName: string | undefined): string {
  const clean = rawName?.trim()
  if (!clean || clean === "opencode" || clean === "opencode2") return "deepseek"
  if (clean === "opencode-classic") return "deepseek-classic"
  return clean
}

export function resolve(
  input: Info,
  options: { terminalSuspend: boolean; environment?: Readonly<Record<string, string | undefined>> },
): Resolved {
  const tabsMode = input.tabs?.mode ?? (input.tabs?.enabled === undefined ? "auto" : input.tabs.enabled ? "on" : "off")
  const environment = options.environment ?? process.env
  const keybinds: TuiKeybind.KeybindOverrides = { ...input.keybinds }
  if (!options.terminalSuspend) {
    keybinds["terminal.suspend"] = "none"
    if (keybinds["input.undo"] === undefined) {
      const inputUndo = TuiKeybind.defaultValue("input.undo")
      keybinds["input.undo"] = ["ctrl+z", ...(typeof inputUndo === "string" ? inputUndo.split(",") : [])]
        .filter((value, index, values) => values.indexOf(value) === index)
        .join(",")
    }
  }

  return {
    ...input,
    theme: {
      ...input.theme,
      name: normalizeConfigThemeName(input.theme?.name),
    },
    attention: {
      notifications: input.attention?.notifications ?? false,
      sound: input.attention?.sound ?? false,
      volume: input.attention?.volume ?? 0.4,
      sound_pack:
        !input.attention?.sound_pack || input.attention.sound_pack === "opencode.default"
          ? "deepseek.default"
          : input.attention.sound_pack,
      sounds: input.attention?.sounds ?? {},
    },
    keybinds: createBindingLookup(TuiKeybind.toBindingConfig(TuiKeybind.parse(keybinds)), {
      bindingDefaults: TuiKeybind.bindingDefaults(),
    }),
    leader: { timeout: input.leader?.timeout ?? 2000 },
    mouse: input.mouse ?? true,
    cursor: {
      style: input.cursor?.style ?? "block",
      blinking: input.cursor?.blinking ?? true,
    },
    session: {
      ...input.session,
      new_location: input.session?.new_location ?? "launch",
      permissions: input.session?.permissions ?? "prompt",
      tps: input.session?.tps ?? true,
    },
    tabs: {
      ...input.tabs,
      mode: tabsMode,
      // herdr sets HERDR_ENV; Herdr.app (herdr-core) panes set HC_TERMINAL_ID instead.
      enabled:
        tabsMode === "on" || (tabsMode === "auto" && environment.HERDR_ENV !== "1" && !environment.HC_TERMINAL_ID),
      scope: input.tabs?.scope ?? "cwd",
      layout: input.tabs?.layout ?? "horizontal",
      indicators: input.tabs?.indicators ?? "status",
    },
  }
}

const ConfigContext = createContext<{
  data: Resolved
  path?: string
  update: Interface["update"]
}>()

export function ConfigProvider(props: {
  config: Resolved
  service?: Interface
  options?: { terminalSuspend: boolean; environment?: Readonly<Record<string, string | undefined>> }
  children: JSX.Element
}) {
  const [config, setConfig] = createStore(props.config)
  const host = props.service
  const apply = (info: Info) => setConfig(reconcile(resolve(info, props.options ?? { terminalSuspend: true })))
  let pending: Promise<unknown> = Promise.resolve()
  const update: Interface["update"] = async (update) => {
    if (!host) throw new Error("当前不支持保存配置更改")
    const save = pending.then(async () => {
      const info = await host.update(update)
      apply(info)
      return info
    })
    pending = save.catch(() => {})
    return save
  }
  const watchers = host?.path
    ? watchFile(host.path, () => {
        pending = pending
          .then(() => host.get())
          .then(apply)
          .catch(() => {})
      })
    : []
  onCleanup(() => watchers.forEach((watcher) => watcher?.close()))
  return (
    <ConfigContext.Provider value={{ data: config, path: host?.path, update }}>{props.children}</ConfigContext.Provider>
  )
}

// Editing a symlinked file's target changes nothing in the link's directory, so also watch the target's directory.
function watchFile(file: string, reload: () => void) {
  const watcher = safeWatch(path.dirname(file), reload)
  if (!lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() || !existsSync(file)) return [watcher]
  const target = realpathSync(file)
  if (path.dirname(target) === realpathSync(path.dirname(file))) return [watcher]
  return [
    watcher,
    safeWatch(path.dirname(target), (_event, filename) => {
      if (filename === null || filename === path.basename(target)) reload()
    }),
  ]
}

export function useConfig() {
  const value = useContext(ConfigContext)
  if (!value) throw new Error("缺少 ConfigProvider 上下文")
  return value
}

/**
 * The configured textarea cursor, replaced only when the cursor config changes. A fresh object on every render effect
 * would restyle the textarea whenever an unrelated prop changes, discarding a style a plugin set on it.
 */
export function useCursorStyle() {
  const config = useConfig()
  return createMemo(() => ({ style: config.data.cursor.style, blinking: config.data.cursor.blinking }))
}

/** Reactive accessor for the temporary "new-designs" experiment. On unless the config turns it off. */
export function useNewDesigns() {
  const config = useConfig()
  return () => config.data.experimental?.["new-designs"] !== false
}

/** Reactive accessor for the temporary "session-find" experiment. */
export function useSessionFindExperiment() {
  const config = useConfig()
  return () => config.data.experimental?.["session-find"] === true
}

/** Reactive accessor for the temporary "compaction_fold" experiment. */
export function useCompactionFoldExperiment() {
  const config = useConfig()
  return () => config.data.experimental?.compaction_fold === true
}

/** Reactive accessor for the temporary "client-mcp" experiment. */
export function useClientMcpExperiment() {
  const config = useConfig()
  return () => config.data.experimental?.["client-mcp"] === true
}
