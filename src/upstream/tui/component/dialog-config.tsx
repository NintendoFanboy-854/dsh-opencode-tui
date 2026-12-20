import { createMemo, createSignal } from "solid-js"
import { useConfig, useNewDesigns } from "../config"
import { useRichMedia } from "../config/flag"
import { Keymap } from "../context/keymap"
import { formatThemeDisplayName, useThemes } from "../context/theme"
import { useDialog, type DialogContext } from "../ui/dialog"
import { DialogSelect, DialogSelectChoice } from "../ui/dialog-select"
import { useToast } from "../ui/toast"
import { DialogThemeList } from "./dialog-theme-list"

type Setting = {
  title: string
  category: string
  path: string[]
  /** Shown below the list while the setting is selected, under the "new-designs" experiment. */
  description: string
  default: unknown
  /** The default under the `rich_media` flag, when it differs. */
  richMediaDefault?: unknown
  values?: readonly unknown[]
  labels?: readonly string[]
  step?: number
  min?: number
  max?: number
  format?: (value: unknown) => string
  keywords?: readonly string[]
  /** Opens a dedicated picker dialog on Enter instead of cycling in-place. */
  open?: (dialog: DialogContext, dispatchCommand: (command: string) => boolean) => boolean | void
}

export const settings: Setting[] = [
  {
    title: "主题配色",
    category: "外观与显示",
    path: ["theme", "name"],
    description: "界面整体使用的配色主题",
    default: "deepseek",
    format: (value) => formatThemeDisplayName(String(value ?? "deepseek")),
    keywords: ["theme", "color scheme", "colors", "主题", "配色", "颜色"],
    open: (dialog) => {
      dialog.push(
        () => <DialogThemeList onClose={() => dialog.back()} />,
        { nodeId: "tui:theme-list", title: "主题配色" },
      )
      return true
    },
  },
  {
    title: "明暗模式",
    category: "外观与显示",
    path: ["theme", "mode"],
    description: "切换深色、浅色或跟随终端系统外观",
    default: "system",
    values: ["system", "dark", "light"],
    labels: ["跟随系统", "深色", "浅色"],
    keywords: ["color mode", "dark mode", "light mode", "system theme", "深色", "浅色", "暗色"],
  },
  {
    title: "界面动画",
    category: "外观与显示",
    path: ["animations"],
    description: "是否启用加载指示器与过渡动画效果",
    default: false,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["animations", "motion", "effects", "动画", "动效"],
  },
  {
    title: "会话侧边栏",
    category: "会话视图",
    path: ["session", "sidebar"],
    description: "终端宽度充足时是否自动展示右侧信息边栏",
    default: "auto",
    values: ["hide", "auto"],
    labels: ["隐藏", "自动"],
    keywords: ["sidebar", "side panel", "侧边栏", "边栏"],
  },
  {
    title: "滚动条",
    category: "会话视图",
    path: ["session", "scrollbar"],
    description: "是否在对话流右侧显示滚动条",
    default: false,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["scrollbar", "scroll bar", "滚动条"],
  },
  {
    title: "发送后滚动策略",
    category: "会话视图",
    path: ["session", "submit_scroll"],
    description: "发送消息后是否自动跳转至底部最新回复",
    default: "bottom",
    values: ["bottom", "keep"],
    labels: ["跳至最新", "保持当前位置"],
    keywords: ["scroll on send", "submit", "scroll position", "jump to latest", "follow", "滚动", "发送"],
  },
  {
    title: "深度思考过程",
    category: "会话视图",
    path: ["session", "thinking"],
    description: "是否在对话流中展开模型的推理思考链",
    default: "hide",
    values: ["hide", "show"],
    labels: ["折叠隐藏", "展开显示"],
    keywords: ["thinking", "reasoning", "chain of thought", "思考", "推理", "思维链"],
  },
  {
    title: "Markdown 渲染",
    category: "会话视图",
    path: ["session", "markdown"],
    description: "对话回复以富文本排版渲染或显示原始 Markdown 源码",
    default: "rendered",
    values: ["source", "rendered"],
    labels: ["原始源码", "排版渲染"],
    keywords: ["markdown", "syntax", "concealment", "rendering", "渲染", "源码"],
  },
  {
    title: "连续工具调用合并",
    category: "会话视图",
    path: ["session", "grouping"],
    description: "是否自动折叠合并连续的文件读取与搜索操作",
    default: "auto",
    values: ["none", "auto"],
    labels: ["不合并", "自动合并"],
    keywords: ["tool grouping", "transcript", "messages", "reads", "searches", "合并", "分组"],
  },
  {
    title: "工具输出详略度",
    category: "会话视图",
    path: ["session", "verbosity"],
    description: "对话流中展示工具执行细节的详细程度",
    default: "low",
    values: ["low", "medium", "high"],
    labels: ["精简", "适中", "详细"],
    keywords: ["verbosity", "detail", "activity", "summary", "transcript", "详细度", "输出"],
  },
  {
    title: "对话流内联图片",
    category: "会话视图",
    path: ["session", "image_preview"],
    description: "是否在对话流中直接渲染图片预览缩略图",
    default: false,
    richMediaDefault: true,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["transcript images", "attachments", "images", "tool output", "图片", "预览"],
  },
  {
    title: "生成速率 (TPS)",
    category: "会话视图",
    path: ["session", "tps"],
    description: "是否在回复底部显示每秒生成 Token 速率",
    default: true,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["tps", "tokens per second", "throughput", "速率", "吞吐"],
  },
  {
    title: "新建会话默认目录",
    category: "会话视图",
    path: ["session", "new_location"],
    description: "新建会话时默认采用的工作目录来源",
    default: "launch",
    values: ["launch", "inherit"],
    labels: ["启动时目录", "继承当前会话"],
    keywords: ["new session location", "directory", "cwd", "inherit", "目录", "路径"],
  },
  {
    title: "权限审批策略",
    category: "会话视图",
    path: ["session", "permissions"],
    description: "配置工具执行与文件修改的权限预设（工作区写入 / 自动 / 计划模式 / 完全访问 / 只读）",
    default: "prompt",
    values: ["prompt", "autoaccept"],
    labels: ["配置审批模式 →", "自动允许"],
    format: () => "打开权限审批面板 →",
    keywords: ["permissions", "approve", "accept", "permission requests", "权限", "审批"],
    open: (_dialog, dispatch) => dispatch("dsh.permission"),
  },
  {
    title: "多标签页模式",
    category: "标签页",
    path: ["tabs", "mode"],
    description: "是否在多标签页栏中管理多个会话",
    default: "auto",
    values: ["off", "on", "auto"],
    labels: ["关闭", "开启", "自动"],
    keywords: ["tabs", "mode", "标签页"],
  },
  {
    title: "标签页可见范围",
    category: "标签页",
    path: ["tabs", "scope"],
    description: "标签页仅显示当前目录会话还是跨全局共享",
    default: "cwd",
    values: ["cwd", "global"],
    labels: ["仅当前目录", "全局共享"],
    keywords: ["scope", "tabs", "范围", "目录"],
  },
  {
    title: "标签栏布局方向",
    category: "标签页",
    path: ["tabs", "layout"],
    description: "标签页在顶部横向排列或在左侧纵向排列",
    default: "horizontal",
    values: ["horizontal", "vertical"],
    labels: ["顶部横向", "侧边纵向"],
    keywords: ["layout", "sidebar", "orientation", "left", "布局", "方向"],
  },
  {
    title: "标签页状态指示",
    category: "标签页",
    path: ["tabs", "indicators"],
    description: "标签页显示运行状态图标还是始终显示序号",
    default: "status",
    values: ["status", "numbers"],
    labels: ["状态图标", "始终显示序号"],
    keywords: ["indicators", "tab numbers", "number mode", "status icons", "图标", "序号"],
  },
  {
    title: "代码差异视图",
    category: "代码差异",
    path: ["diffs", "view"],
    description: "代码修改对比采用左右分栏还是单栏合并展示",
    default: "auto",
    values: ["auto", "split", "unified"],
    labels: ["自动适应", "左右分栏", "单栏合并"],
    keywords: ["diff layout", "split diff", "unified diff", "差异", "对比", "分栏"],
  },
  {
    title: "差异长行折行",
    category: "代码差异",
    path: ["diffs", "wrap"],
    description: "代码差异视图中的长行是否自动折行显示",
    default: "word",
    values: ["none", "word"],
    labels: ["不折行", "自动折行"],
    keywords: ["diff wrap", "word wrap", "line wrap", "换行", "折行"],
  },
  {
    title: "差异文件树",
    category: "代码差异",
    path: ["diffs", "tree"],
    description: "是否在代码差异面板旁展示变更文件树",
    default: true,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["file tree", "diff files", "文件树"],
  },
  {
    title: "单文件差异聚焦",
    category: "代码差异",
    path: ["diffs", "single"],
    description: "是否每次仅展示单个选中文件的差异内容",
    default: false,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["single patch", "one file", "selected file", "单文件"],
  },
  {
    title: "滚轮滚动步长",
    category: "输入与交互",
    path: ["scroll", "speed"],
    description: "每次鼠标滚轮或触控板滚动移动的行数倍率",
    default: 3,
    step: 0.25,
    min: 0.25,
    max: 10,
    format: (value) => Number(value).toFixed(2),
    keywords: ["scroll speed", "scrolling", "滚动速度"],
  },
  {
    title: "惯性滚动加速",
    category: "输入与交互",
    path: ["scroll", "acceleration"],
    description: "连续快速滚动时是否自动提升滚动速度",
    default: false,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["scroll acceleration", "滚动加速"],
  },
  {
    title: "鼠标支持",
    category: "输入与交互",
    path: ["mouse"],
    description: "终端界面是否响应鼠标点击、悬停与滚轮操作",
    default: true,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["mouse", "mouse capture", "鼠标"],
  },
  {
    title: "长文本粘贴折叠",
    category: "输入与交互",
    path: ["prompt", "paste"],
    description: "粘贴大段文本时折叠为摘要标签还是完整展开",
    default: "compact",
    values: ["compact", "full"],
    labels: ["折叠摘要", "完整展开"],
    keywords: ["large pastes", "paste summary", "clipboard", "pasted content", "粘贴"],
  },
  {
    title: "输入框图片预览",
    category: "输入与交互",
    path: ["prompt", "image_preview"],
    description: "是否在输入框上方直接展示已附加图片的缩略图",
    default: false,
    richMediaDefault: true,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["image previews", "attachments", "clipboard", "images", "prompt", "图片预览"],
  },
  {
    title: "底部快捷键提示",
    category: "输入与交互",
    path: ["prompt", "hints"],
    description: "是否在输入框下方显示代理切换与命令快捷键提示",
    default: true,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["shortcut hints", "footer hints", "keybind hints", "tab agents", "ctrl+p commands", "快捷键提示"],
  },
  {
    title: "前导键等待超时",
    category: "输入与交互",
    path: ["leader", "timeout"],
    description: "按下 Leader 前导键后等待下一按键的超时时间",
    default: 2000,
    step: 250,
    min: 250,
    max: 10000,
    format: (value) => `${value} ms`,
    keywords: ["leader timeout", "leader key", "shortcut timeout", "前导键", "超时"],
  },
  {
    title: "桌面系统通知",
    category: "提醒与通知",
    path: ["attention", "notifications"],
    description: "后台会话需要确认或完成任务时是否发送系统通知",
    default: false,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["notifications", "system notifications", "desktop notifications", "alerts", "通知"],
  },
  {
    title: "提示音效",
    category: "提醒与通知",
    path: ["attention", "sound"],
    description: "会话需要关注或操作确认时是否播放提示音",
    default: false,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["sounds", "audio", "sound effects", "alerts", "音效", "提示音"],
  },
  {
    title: "提示音音量",
    category: "提醒与通知",
    path: ["attention", "volume"],
    description: "提示音效播放音量大小",
    default: 0.4,
    step: 0.1,
    min: 0,
    max: 1,
    format: (value) => `${Math.round(Number(value) * 100)}%`,
    keywords: ["volume", "sound volume", "audio volume", "音量"],
  },
  {
    title: "终端窗口标题同步",
    category: "终端集成",
    path: ["terminal", "title"],
    description: "是否将当前会话标题同步显示在终端窗口标题栏",
    default: true,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["window title", "terminal title", "tab title", "窗口标题"],
  },
  {
    title: "文本选中自动复制",
    category: "终端集成",
    path: ["terminal", "copy"],
    description: "鼠标框选文本后是否自动复制到系统剪贴板",
    default: process.platform === "win32" ? "manual" : "select",
    values: ["manual", "select"],
    labels: ["手动复制", "选中即复制"],
    keywords: ["copy behavior", "selection", "clipboard", "自动复制", "剪贴板"],
  },
  {
    title: "开发者调试栏",
    category: "调试工具",
    path: ["debug", "devtools"],
    description: "是否在界面底部展示渲染性能与开发者调试工具栏",
    default: false,
    values: [false, true],
    labels: ["关闭", "开启"],
    keywords: ["developer tools", "debug bar", "调试", "开发者工具"],
  },
]

export function settingID(setting: Setting) {
  return setting.path.join(".")
}

export function DialogConfig(props: { current?: string }) {
  const config = useConfig()
  const newDesigns = useNewDesigns()
  const richMedia = useRichMedia()
  const dialog = useDialog()
  const keymap = Keymap.use()
  const registeredCommands = Keymap.useCommands()
  const dispatchCommand = (command: string) => {
    const exists = registeredCommands().some((entry) => entry.id === command)
    if (!exists) return false
    keymap.dispatch(command)
    return true
  }
  const toast = useToast()
  const themes = useThemes()
  const current = Math.max(
    0,
    settings.findIndex((setting) => settingID(setting) === props.current),
  )
  const [selected, setSelected] = createSignal(current)
  const [saving, setSaving] = createSignal(false)

  const value = (setting: Setting) => {
    const current = setting.path.reduce<unknown>((result, key) => {
      if (!result || typeof result !== "object") return undefined
      return (result as Record<string, unknown>)[key]
    }, config.data)
    if (setting.path.join(".") === "theme.name") return themes.selected
    return current ?? (richMedia() && "richMediaDefault" in setting ? setting.richMediaDefault : setting.default)
  }
  const values = (setting: Setting) =>
    setting.path.join(".") === "theme.name"
      ? Object.keys(themes.all()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
      : setting.values
  const display = (setting: Setting) => {
    const current = value(setting)
    if (setting.format) return setting.format(current)
    const index = setting.values?.indexOf(current)
    return index === undefined || index < 0 ? String(current) : (setting.labels?.[index] ?? String(current))
  }
  const options = createMemo(() =>
    settings.map((setting, index) => ({
      title: setting.title,
      category: setting.category,
      searchText: `${setting.path.join(".")} ${setting.keywords?.join(" ") ?? ""}`,
      footer: newDesigns() ? (
        <DialogSelectChoice value={display(setting)} active={selected() === index} open={setting.open !== undefined} />
      ) : (
        display(setting)
      ),
      footerOverhang: newDesigns() ? 2 : undefined,
      detail: newDesigns() ? setting.description : undefined,
      value: index,
    })),
  )

  async function change(direction: number, index = selected()) {
    if (saving()) return
    const setting = settings[index]
    if (!setting) return
    if (settingID(setting) === "session.permissions" && setting.open) {
      if (setting.open(dialog, dispatchCommand) !== false) return
    }
    const current = value(setting)
    const choices = values(setting)
    const next = choices
      ? choices[(choices.indexOf(current) + direction + choices.length) % choices.length]
      : Math.min(setting.max!, Math.max(setting.min!, Number(current) + direction * setting.step!))
    if (next === current) return
    setSaving(true)
    await config
      .update((draft) => {
        const parent = setting.path.slice(0, -1).reduce<Record<string, unknown>>((result, key) => {
          if (!result[key] || typeof result[key] !== "object") result[key] = {}
          return result[key] as Record<string, unknown>
        }, draft)
        parent[setting.path.at(-1)!] = next
      })
      .catch(toast.error)
      .finally(() => setSaving(false))
  }

  return (
    <DialogSelect
      title="界面与运行设置"
      searchInTitle
      titlePlaceholder="搜索设置项…"
      options={options()}
      current={newDesigns() ? undefined : current}
      focusTarget={newDesigns() ? current : undefined}
      preserveSelection={newDesigns()}
      filterThreshold={0.7}
      onMove={(option) => setSelected(option.value)}
      onSelect={(option) => {
        const setting = settings[option.value]
        const open = setting?.open
        if (open && (newDesigns() || settingID(setting) === "session.permissions" || settingID(setting) === "theme.name")) {
          if (open(dialog, dispatchCommand) !== false) return
        }
        void change(1, option.value)
      }}
      footerHints={newDesigns() ? [] : [{ title: "切换值", label: "←/→" }]}
      bindings={[
        {
          bind: "left",
          title: "上一个选项值",
          group: "设置",
          run: () => void change(-1),
        },
        {
          bind: "right",
          title: "下一个选项值",
          group: "设置",
          run: () => void change(1),
        },
      ]}
    />
  )
}
