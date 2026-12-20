export * as TuiKeybind from "./keybind"

import type { KeyEvent, Renderable } from "@opentui/core"
import type { Binding } from "@opentui/keymap"
import type { BindingConfig, BindingDefaults } from "@opentui/keymap/extras"
import { Schema } from "effect"

const KeyStroke = Schema.Struct({
  name: Schema.String,
  ctrl: Schema.optional(Schema.Boolean),
  shift: Schema.optional(Schema.Boolean),
  meta: Schema.optional(Schema.Boolean),
  super: Schema.optional(Schema.Boolean),
  hyper: Schema.optional(Schema.Boolean),
})

const BindingObject = Schema.StructWithRest(
  Schema.Struct({
    key: Schema.Union([Schema.String, KeyStroke]),
    event: Schema.optional(Schema.Literals(["press", "release"])),
    preventDefault: Schema.optional(Schema.Boolean),
    fallthrough: Schema.optional(Schema.Boolean),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

const BindingItem = Schema.Union([Schema.String, KeyStroke, BindingObject])
export const BindingValueSchema = Schema.Union([
  Schema.Literal(false),
  Schema.Literal("none"),
  BindingItem,
  Schema.Array(BindingItem),
]).annotate({ identifier: "TuiKeybind.BindingValue" })
export type BindingValueSchema = Schema.Schema.Type<typeof BindingValueSchema>

type Definition = {
  default: BindingValueSchema
  description: string
}

export const LeaderDefault = "ctrl+x"

const keybind = (value: Definition["default"], description: string): Definition => ({ default: value, description })

export const Definitions = {
  leader: keybind(LeaderDefault, "组合快捷键引导键（Leader）"),

  "app.exit": keybind("ctrl+c,ctrl+d,<leader>q", "退出终端"),
  "app.clear": keybind("ctrl+l", "清空终端屏幕"),
  "app.debug": keybind("none", "切换调试面板"),
  "app.console": keybind("none", "切换调试控制台"),
  "app.scrap": keybind("none", "打开草稿调试屏"),
  "app.toggle.animations": keybind("none", "开启或关闭界面动画"),
  "app.toggle.file_context": keybind("none", "已弃用：外部编辑器选区上下文"),
  "app.toggle.diffwrap": keybind("none", "开启或关闭代码差异自动换行"),
  "app.toggle.paste_summary": keybind("none", "开启或关闭长文本粘贴折叠"),
  "command.palette.show": keybind("ctrl+p,ctrl+shift+p,super+k", "打开命令面板"),
  "help.show": keybind("none", "快捷键与帮助"),
  "docs.open": keybind("none", "打开官方文档"),
  "opencode.settings": keybind("none", "界面与运行设置"),
  "server.pair": keybind("none", "设备配对（已停用）"),
  "service.restart": keybind("none", "重新加载配置与工作区"),
  "location.reload": keybind("none", "重新加载配置与工作区"),
  "diff.open": keybind("none", "打开代码差异视图"),
  "diff.close": keybind("escape,q", "关闭代码差异视图"),
  "diff.down": keybind("j,down", "差异视图向下滚动"),
  "diff.up": keybind("k,up", "差异视图向上滚动"),
  "diff.page.down": keybind("pagedown,ctrl+f", "差异视图向下翻页"),
  "diff.page.up": keybind("pageup,ctrl+b", "差异视图向上翻页"),
  "diff.half_page.down": keybind("ctrl+d", "差异视图向下滚动半页"),
  "diff.half_page.up": keybind("ctrl+u", "差异视图向上滚动半页"),
  "diff.first": keybind("gg,home", "跳至差异开头"),
  "diff.last": keybind("shift+g,end", "跳至差异末尾"),
  // Retain shipped configuration names without registering the removed tree navigation commands.
  "diff.toggle": keybind("none", "已弃用：文件树通过鼠标交互"),
  "diff.expand": keybind("none", "已弃用：文件树通过鼠标交互"),
  "diff.expand_all": keybind("none", "已弃用：文件树通过鼠标交互"),
  "diff.collapse": keybind("none", "已弃用：文件树通过鼠标交互"),
  "diff.switch_focus": keybind("none", "已弃用：键盘焦点始终控制差异视图"),
  "diff.next_hunk": keybind("]", "跳至下一个变更块"),
  "diff.previous_hunk": keybind("[", "跳至上一个变更块"),
  "diff.next_file": keybind("n,alt+down", "跳至下一个变更文件"),
  "diff.previous_file": keybind("p,alt+up", "跳至上一个变更文件"),
  "diff.toggle_file_tree": keybind("b", "显示或隐藏变更文件树"),
  "diff.single_patch": keybind("s", "切换单文件/全文件补丁视图"),
  "diff.switch_source": keybind("d", "切换代码差异对比来源"),
  "diff.toggle_view": keybind("v", "切换双栏/单栏差异布局"),
  "diff.toggle_fullscreen": keybind("f", "切换差异视图全屏模式"),
  "diff.mark_reviewed": keybind("m", "切换当前文件已审阅标记"),
  "diff.help": keybind("?,shift+?,shift+/", "显示差异视图快捷键"),

  "prompt.editor": keybind("<leader>e", "使用外部编辑器编辑输入内容"),
  "theme.switch": keybind("none", "切换主题配色"),
  "theme.switch_mode": keybind("none", "切换深色或浅色主题模式"),
  "theme.mode.lock": keybind("none", "锁定或解锁主题深浅模式"),
  "session.sidebar.toggle": keybind("<leader>b", "显示或隐藏侧边栏"),
  "pane.focus.left": keybind("<leader>left", "聚焦主会话面板"),
  "pane.focus.right": keybind("<leader>right", "聚焦右侧面板"),
  "terminal.select": keybind("none", "选择终端标签"),
  "terminal.toggle": keybind("none", "显示或隐藏内嵌终端面板"),
  "terminal.close": keybind("none", "关闭内嵌终端面板"),
  "session.toggle.scrollbar": keybind("none", "显示或隐藏对话滚动条"),
  "opencode.status": keybind("<leader>s", "系统状态与运行诊断"),
  "opencode.debug": keybind("none", "系统状态与运行诊断"),

  "session.export": keybind("<leader>x", "导出会话记录到编辑器"),
  "session.copy": keybind("none", "复制完整会话记录"),
  "session.copy.id": keybind("none", "复制当前会话 ID"),
  "session.move": keybind("none", "管理工作区目录"),
  "session.new": keybind("<leader>n", "新建会话"),
  "session.list": keybind("<leader>l", "历史会话列表"),
  "open.menu": keybind("ctrl+o", "切换会话或工作目录"),
  "session.tab.next": keybind("<leader>],ctrl+tab,alt+down", "切换至下一个会话标签页"),
  "session.tab.previous": keybind("<leader>[,ctrl+shift+tab,alt+up", "切换至上一个会话标签页"),
  "session.tab.history.back": keybind("none", "后退至上一个访问的会话标签"),
  "session.tab.history.forward": keybind("ctrl+i", "前进至下一个访问的会话标签"),
  "session.tab.next_unread": keybind("alt+shift+down", "切换至下一个未读会话标签"),
  "session.tab.previous_unread": keybind("alt+shift+up", "切换至上一个未读会话标签"),
  "session.tab.close": keybind("<leader>w", "关闭当前会话标签页"),
  "session.tab.reopen": keybind("ctrl+shift+t", "重新打开上次关闭的会话标签页"),
  "session.timeline": keybind("<leader>g", "查看会话时间线"),
  "session.find": keybind("<leader>f,super+f", "在会话记录中搜索"),
  "session.media.view": keybind("<leader>i", "查看会话图片与媒体"),
  "session.fork": keybind("none", "从指定消息分叉创建新会话"),
  "session.rename": keybind("ctrl+r", "重命名当前会话"),
  "session.delete": keybind("ctrl+d", "归档所选会话"),
  // Retain shipped configuration names; session sharing was removed.
  "session.share": keybind("none", "已弃用：会话分享功能已移除"),
  "session.unshare": keybind("none", "已弃用：会话分享功能已移除"),
  "session.interrupt": keybind("escape", "中断当前会话执行"),
  "session.background": keybind("ctrl+b", "将阻塞工具转入后台运行"),
  "session.compact": keybind("<leader>c", "压缩当前会话上下文"),
  "session.aside": keybind("none", "旁路快问（不写入主对话历史）"),
  "session.cd": keybind("none", "切换当前工作目录"),
  "session.queued_prompts": keybind("<leader>j", "管理排队待发送消息"),
  "queued_prompt.undo": keybind("ctrl+u", "撤回排队消息到输入框"),
  "queued_prompt.delete": keybind("ctrl+d", "删除排队消息"),
  "session.toggle.exploration_grouping": keybind("none", "切换连续工具调用自动折叠分组"),
  "session.verbosity.cycle": keybind("none", "切换对话详情展示级别"),
  "session.child.first": keybind("down", "展开或收起子代理与后台任务"),
  "session.child.next": keybind("right", "切换至下一个子代理会话"),
  "session.child.previous": keybind("left", "切换至上一个子代理会话"),
  "session.parent": keybind("up", "返回主会话"),
  "session.pin.toggle": keybind("ctrl+f", "置顶或取消置顶会话"),
  "session.quick_switch.1": keybind("<leader>1", "切换至快捷会话槽位 1"),
  "session.quick_switch.2": keybind("<leader>2", "切换至快捷会话槽位 2"),
  "session.quick_switch.3": keybind("<leader>3", "切换至快捷会话槽位 3"),
  "session.quick_switch.4": keybind("<leader>4", "切换至快捷会话槽位 4"),
  "session.quick_switch.5": keybind("<leader>5", "切换至快捷会话槽位 5"),
  "session.quick_switch.6": keybind("<leader>6", "切换至快捷会话槽位 6"),
  "session.quick_switch.7": keybind("<leader>7", "切换至快捷会话槽位 7"),
  "session.quick_switch.8": keybind("<leader>8", "切换至快捷会话槽位 8"),
  "session.quick_switch.9": keybind("<leader>9", "切换至快捷会话槽位 9"),
  "session.tab.select.1": keybind("<leader>1,ctrl+1", "切换至会话标签页 1"),
  "session.tab.select.2": keybind("<leader>2,ctrl+2", "切换至会话标签页 2"),
  "session.tab.select.3": keybind("<leader>3,ctrl+3", "切换至会话标签页 3"),
  "session.tab.select.4": keybind("<leader>4,ctrl+4", "切换至会话标签页 4"),
  "session.tab.select.5": keybind("<leader>5,ctrl+5", "切换至会话标签页 5"),
  "session.tab.select.6": keybind("<leader>6,ctrl+6", "切换至会话标签页 6"),
  "session.tab.select.7": keybind("<leader>7,ctrl+7", "切换至会话标签页 7"),
  "session.tab.select.8": keybind("<leader>8,ctrl+8", "切换至会话标签页 8"),
  "session.tab.select.9": keybind("<leader>9,ctrl+9", "切换至会话标签页 9"),
  "session.tab.select.10": keybind("<leader>0,ctrl+0", "切换至会话标签页 10"),

  "stash.delete": keybind("ctrl+d", "删除暂存草稿"),
  "model.dialog.provider": keybind("ctrl+a", "在模型弹窗中按提供商筛选"),
  "model.dialog.favorite": keybind("ctrl+f", "收藏或取消收藏模型"),
  "model.dialog.usage": keybind("ctrl+u", "查看模型用量与额度统计"),
  "model.list": keybind("<leader>m", "切换模型"),
  "model.cycle_recent": keybind("f2", "切换至下一个最近使用模型"),
  "model.cycle_recent_reverse": keybind("shift+f2", "切换至上一个最近使用模型"),
  "model.cycle_favorite": keybind("none", "切换至下一个收藏模型"),
  "model.cycle_favorite_reverse": keybind("none", "切换至上一个收藏模型"),
  "mcp.list": keybind("none", "MCP 服务管理"),
  "usage.show": keybind("none", "用量与上下文统计"),
  "provider.connect": keybind("none", "账号登录与 API 密钥"),
  "agent.list": keybind("<leader>a", "切换权限预设与计划模式"),
  "agent.cycle": keybind("shift+tab,f10", "循环切换权限预设与计划模式"),
  "agent.cycle.reverse": keybind("none", "反向切换权限预设与计划模式"),
  "variant.cycle": keybind("ctrl+t", "循环切换推理强度"),
  "variant.list": keybind("none", "切换推理强度"),

  "session.page.up": keybind("pageup,ctrl+alt+b,kppageup", "对话记录向上翻页"),
  "session.page.down": keybind("pagedown,ctrl+alt+f,kppagedown", "对话记录向下翻页"),
  "session.line.up": keybind("ctrl+alt+y", "对话记录向上滚动一行"),
  "session.line.down": keybind("ctrl+alt+e", "对话记录向下滚动一行"),
  "session.half.page.up": keybind("ctrl+alt+u", "对话记录向上滚动半页"),
  "session.half.page.down": keybind("ctrl+alt+d", "对话记录向下滚动半页"),
  "session.first": keybind("ctrl+g,home,alt+home,kphome", "跳至第一条消息"),
  "session.last": keybind("ctrl+alt+g,end,kpend", "跳至最新消息"),
  "session.message.next": keybind("none", "跳至下一条消息"),
  "session.message.previous": keybind("none", "跳至上一条消息"),
  "session.message.user.next": keybind("super+alt+]", "跳至下一条用户消息"),
  "session.message.user.previous": keybind("super+alt+[", "跳至上一条用户消息"),
  "session.messages_last_user": keybind("alt+end", "跳至最近一条用户消息"),
  "messages.copy": keybind("<leader>y", "复制当前消息"),
  "session.undo": keybind("<leader>u", "撤销上一条消息变更"),
  "session.redo": keybind("<leader>r", "重做已撤销的消息变更"),
  "session.toggle.thinking": keybind("none", "显示或隐藏思考推理过程"),

  "prompt.submit": keybind("none", "发送输入内容"),
  "prompt.queue": keybind("<leader>return,ctrl+return,alt+return", "将消息加入下一轮发送队列"),
  "prompt.editor_context.clear": keybind("none", "清除关联的编辑器上下文"),
  "prompt.images.view": keybind("<leader>i", "预览已添加的图片附件"),
  "prompt.skills": keybind("none", "选择并插入技能"),
  "prompt.stash": keybind("none", "暂存当前输入草稿"),
  "prompt.stash.pop": keybind("none", "恢复最近暂存的草稿"),
  "prompt.stash.list": keybind("none", "查看暂存草稿列表"),

  "prompt.clear": keybind("ctrl+c", "清空输入框"),
  "prompt.paste": keybind({ key: "ctrl+v", preventDefault: false }, "从剪贴板粘贴"),
  "input.submit": keybind("return", "确认或发送输入"),
  "input.newline": keybind("shift+return,ctrl+j", "在输入框中插入换行"),
  "input.move.left": keybind("left,ctrl+b", "光标左移"),
  "input.move.right": keybind("right,ctrl+f", "光标右移"),
  "input.move.up": keybind("up", "光标上移"),
  "input.move.down": keybind("down", "光标下移"),
  "input.select.left": keybind("shift+left", "向左选中文本"),
  "input.select.right": keybind("shift+right", "向右选中文本"),
  "input.select.up": keybind("shift+up", "向上选中文本"),
  "input.select.down": keybind("shift+down", "向下选中文本"),
  "input.line.home": keybind("ctrl+a", "移至当前行首"),
  "input.line.end": keybind("ctrl+e", "移至当前行尾"),
  "input.select.line.home": keybind("ctrl+shift+a", "选中至当前行首"),
  "input.select.line.end": keybind("ctrl+shift+e", "选中至当前行尾"),
  "input.visual.line.home": keybind("alt+a", "移至视觉折行行首"),
  "input.visual.line.end": keybind("alt+e", "移至视觉折行行尾"),
  "input.select.visual.line.home": keybind("alt+shift+a", "选中至视觉折行行首"),
  "input.select.visual.line.end": keybind("alt+shift+e", "选中至视觉折行行尾"),
  "input.buffer.home": keybind("none", "移至全文开头"),
  "input.buffer.end": keybind("none", "移至全文末尾"),
  "input.select.buffer.home": keybind("shift+home", "选中至全文开头"),
  "input.select.buffer.end": keybind("shift+end", "选中至全文末尾"),
  "input.delete.line": keybind("ctrl+shift+d", "删除整行"),
  "input.delete.to.line.end": keybind("ctrl+k", "删除至行尾"),
  "input.delete.to.line.start": keybind("ctrl+u", "删除至行首"),
  "input.backspace": keybind("backspace,shift+backspace", "退格删除字符"),
  "input.delete": keybind("ctrl+d,delete,shift+delete", "向后删除字符"),
  "input.undo": keybind("ctrl+-,super+z", "撤销输入编辑"),
  "input.redo": keybind("ctrl+.,super+shift+z", "重做输入编辑"),
  "input.word.forward": keybind("alt+f,alt+right,ctrl+right", "光标向前跳过一个词"),
  "input.word.backward": keybind("alt+b,alt+left,ctrl+left", "光标向后跳过一个词"),
  "input.select.word.forward": keybind("alt+shift+f,alt+shift+right", "向前选中一个词"),
  "input.select.word.backward": keybind("alt+shift+b,alt+shift+left", "向后选中一个词"),
  "input.delete.word.forward": keybind("alt+d,alt+delete,ctrl+delete", "向前删除一个词"),
  "input.delete.word.backward": keybind("ctrl+w,ctrl+backspace,alt+backspace", "向后删除一个词"),
  "input.select.all": keybind("super+a", "全选输入内容"),
  "prompt.history.previous": keybind("up", "调出上一条历史输入"),
  "prompt.history.next": keybind("down", "调出下一条历史输入"),

  "composer.subagent.up": keybind("up", "选择上一个子代理"),
  "composer.subagent.down": keybind("down", "选择下一个子代理"),
  "composer.subagent.select": keybind("return", "进入所选子代理会话"),
  "composer.subagent.interrupt": keybind("ctrl+d", "中断所选子代理"),
  "composer.shell.up": keybind("up", "选择上一个终端命令"),
  "composer.shell.down": keybind("down", "选择下一个终端命令"),
  "composer.shell.select": keybind("return", "查看终端命令输出"),
  "composer.shell.kill": keybind("ctrl+d", "终止所选终端命令"),
  "composer.script.up": keybind("up", "选择上一个脚本任务"),
  "composer.script.down": keybind("down", "选择下一个脚本任务"),
  "composer.script.cancel": keybind("ctrl+d", "取消所选脚本任务"),
  "composer.terminal.up": keybind("up,k", "选择上一个内嵌终端"),
  "composer.terminal.down": keybind("down,j", "选择下一个内嵌终端"),
  "composer.terminal.select": keybind("return", "聚焦所选内嵌终端"),

  "dialog.select.prev": keybind("up,ctrl+p", "弹窗列表上一项"),
  "dialog.select.next": keybind("down,ctrl+n", "弹窗列表下一项"),
  "dialog.select.page_up": keybind("pageup", "弹窗列表向上翻页"),
  "dialog.select.page_down": keybind("pagedown", "弹窗列表向下翻页"),
  "dialog.select.home": keybind("home", "跳至弹窗列表首项"),
  "dialog.select.end": keybind("end", "跳至弹窗列表末项"),
  "dialog.select.submit": keybind("return", "确认弹窗所选项"),
  "dialog.prompt.submit": keybind("return", "提交弹窗输入"),
  "dialog.integration.rename": keybind("ctrl+r", "重命名集成账号"),
  "dialog.integration.delete": keybind("ctrl+d", "移除集成账号或密钥"),
  "dialog.integration.copy": keybind("tab", "复制授权链接"),
  "dialog.worktree.generate": keybind("none", "已弃用：工作树名称生成"),
  "dialog.move_session.new": keybind("none", "已弃用：新建工作树"),
  "dialog.move_session.move": keybind("none", "已弃用：迁移会话到工作树"),
  "dialog.move_session.delete": keybind("none", "已弃用：删除工作树"),
  "dialog.move_session.refresh": keybind("none", "已弃用：刷新工作树列表"),
  "prompt.autocomplete.prev": keybind("up,ctrl+p", "补全列表上一项"),
  "prompt.autocomplete.next": keybind("down,ctrl+n", "补全列表下一项"),
  "prompt.autocomplete.hide": keybind("escape", "关闭自动补全"),
  "prompt.autocomplete.select": keybind("return", "确认自动补全项"),
  "prompt.autocomplete.complete": keybind("tab", "展开自动补全项"),
  "permission.prompt.fullscreen": keybind("ctrl+f", "切换权限审批全屏预览"),
  "plugins.toggle": keybind("return", "启用或禁用插件"),
  "dialog.mcp.toggle": keybind("space", "启用或停用 MCP 服务"),
  "dialog.plugins.error": keybind("space", "查看插件错误详情"),
  "dialog.plugins.update": keybind("ctrl+u", "更新插件"),
  "dialog.plugins.check": keybind("ctrl+r", "检查插件更新"),

  "terminal.suspend": keybind("ctrl+z", "挂起终端进程"),
  "terminal.title.toggle": keybind("none", "开启或关闭终端窗口标题更新"),
  "plugins.list": keybind("none", "插件与扩展市场"),

  "which-key.toggle": keybind("ctrl+alt+k", "显示或隐藏快捷键速查面板"),
  "which-key.layout.toggle": keybind("ctrl+alt+shift+k", "切换快捷键面板布局"),
  "which-key.pending.toggle": keybind("ctrl+alt+shift+p", "切换引导键待触发预览"),
  "which-key.group.previous": keybind("ctrl+alt+left,ctrl+alt+[", "上一个快捷键分组"),
  "which-key.group.next": keybind("ctrl+alt+right,ctrl+alt+]", "下一个快捷键分组"),
  "which-key.scroll.up": keybind("ctrl+alt+up,ctrl+alt+p", "快捷键面板向上滚动"),
  "which-key.scroll.down": keybind("ctrl+alt+down,ctrl+alt+n", "快捷键面板向下滚动"),
  "which-key.page.up": keybind("ctrl+alt+pageup", "快捷键面板向上翻页"),
  "which-key.page.down": keybind("ctrl+alt+pagedown", "快捷键面板向下翻页"),
  "which-key.home": keybind("ctrl+alt+home", "跳至快捷键面板首项"),
  "which-key.end": keybind("ctrl+alt+end", "跳至快捷键面板末项"),

  "media.pip.toggle": keybind("<leader>p", "播放或暂停画中画媒体"),
  "media.pip.expand": keybind("<leader>o", "在媒体预览器中展开画中画"),
  "media.pip.close": keybind("none", "关闭画中画窗口"),
} satisfies Record<string, Definition>

type KeybindName = keyof typeof Definitions
const KeybindNames = new Set<string>(Object.keys(Definitions))

export const KeybindOverrides = Schema.Struct(
  Object.fromEntries(
    Object.entries(Definitions).map(([name, item]) => [
      name,
      Schema.optional(BindingValueSchema).annotate({ description: item.description }),
    ]),
  ),
).annotate({ description: "终端快捷键覆盖配置" })
export const Descriptions = Object.fromEntries(
  Object.entries(Definitions).map(([name, item]) => [name, item.description]),
) as Record<KeybindName, string>

export type Keybinds = { [K in KeybindName]: BindingValueSchema }
export type KeybindOverrides = Partial<Keybinds>
export type BindingLookupView = {
  readonly bindings: readonly Binding<Renderable, KeyEvent>[]
  get(command: string): readonly Binding<Renderable, KeyEvent>[]
  has(command: string): boolean
  gather(name: string, commands: readonly string[]): readonly Binding<Renderable, KeyEvent>[]
  pick(name: string, commands: readonly string[]): Binding<Renderable, KeyEvent>[]
  omit(name: string, commands: readonly string[]): Binding<Renderable, KeyEvent>[]
}

export function toBindingConfig(keybinds: Keybinds): BindingConfig<Renderable, KeyEvent> {
  return Object.fromEntries(Object.entries(keybinds)) as BindingConfig<Renderable, KeyEvent>
}

const decodeBindingValue = Schema.decodeUnknownSync(BindingValueSchema)

export function defaultValue(name: KeybindName) {
  return Definitions[name].default
}

export function parse(keybinds: KeybindOverrides): Keybinds {
  const invalid = unknownKeys(keybinds)
  if (invalid.length) throw new Error(`未识别的快捷键配置项：${invalid.join(", ")}`)
  return Object.fromEntries(
    Object.entries(Definitions).map(([name, item]) => {
      const value = decodeBindingValue(keybinds[name as KeybindName] ?? item.default)
      // "none" inside an array disables that entry instead of becoming the key sequence n-o-n-e.
      return [name, Array.isArray(value) ? value.filter((entry) => entry !== "none") : value]
    }),
  ) as Keybinds
}

export function unknownKeys(input: object) {
  return Object.keys(input).filter((key) => !KeybindNames.has(key))
}

export function bindingDefaults(): BindingDefaults<Renderable, KeyEvent> {
  return ({ command, binding }) => {
    if (binding.desc !== undefined) return
    return { desc: Descriptions[command as KeybindName] }
  }
}
