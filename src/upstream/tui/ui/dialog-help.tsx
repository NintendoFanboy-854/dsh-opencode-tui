import { onMount } from "solid-js"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { useDialog } from "./dialog"
import { DialogSelect, type DialogSelectOption } from "./dialog-select"

type HelpEntry = {
  id: string
  category: string
  title: string
  description: string
  footer: string
}

export function DialogHelp() {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const shortcuts = Keymap.useShortcuts()

  onMount(() => {
    dialog.setSize("large")
  })

  const entries = (): DialogSelectOption<string>[] => {
    const paletteKey = shortcuts.get("command.palette.show") ?? "Ctrl+P"
    const items: HelpEntry[] = [
      { id: "send", category: "会话与输入操作", title: "  ├─ 发送消息", description: "提交当前输入内容并开始对话", footer: "Enter" },
      { id: "newline", category: "会话与输入操作", title: "  ├─ 输入换行", description: "在输入框中插入换行符", footer: "Shift+Enter / Ctrl+J" },
      { id: "queue", category: "会话与输入操作", title: "  ├─ 加入下一轮队列", description: "在运行中将消息加入下一轮发送队列", footer: "Ctrl+X Enter" },
      { id: "interrupt", category: "会话与输入操作", title: "  ├─ 中断当前生成", description: "停止正在进行的回复或关闭弹窗", footer: "Esc" },
      { id: "mode", category: "会话与输入操作", title: "  ├─ 切换权限预设与计划模式", description: "在工作区写入、计划模式、完全访问与只读之间循环切换", footer: "Shift+Tab / F10" },
      { id: "tabs", category: "会话与输入操作", title: "  ├─ 切换会话标签页", description: "在已打开的会话标签页之间切换", footer: "Ctrl+X ] / [" },
      { id: "effort", category: "会话与输入操作", title: "  ├─ 切换推理强度", description: "调整当前模型的思考深度", footer: "/effort" },
      { id: "compact", category: "会话与输入操作", title: "  ├─ 压缩上下文", description: "总结历史消息以释放上下文空间", footer: "/compact" },
      { id: "btw", category: "会话与输入操作", title: "  ├─ 旁路快问", description: "在不打断主线任务的情况下快速提问", footer: "/btw" },
      { id: "undo-redo", category: "会话与输入操作", title: "  └─ 撤销与恢复", description: "回退或恢复最近一次消息操作", footer: "/undo · /redo" },

      { id: "models", category: "模型、账号与余额", title: "  ├─ 切换模型", description: "搜索并切换当前会话使用的模型", footer: "/models" },
      { id: "account", category: "模型、账号与余额", title: "  ├─ 管理账号与 API 密钥", description: "登录官方账号或配置第三方密钥", footer: "/account" },
      { id: "balance", category: "模型、账号与余额", title: "  ├─ 查询 DeepSeek API 余额", description: "查看充值余额、赠送余额与可用状态", footer: "/balance" },
      { id: "context", category: "模型、账号与余额", title: "  └─ 查看 Token 与缓存命中率", description: "查看输入、输出、缓存读取与命中率", footer: "/context" },

      { id: "deepseek", category: "DeepSeek 官方接口工具箱", title: "  ├─ 官方能力总面板", description: "统一入口访问全部官方开放接口", footer: "/deepseek" },
      { id: "files", category: "DeepSeek 官方接口工具箱", title: "  ├─ 官方云端文件管理", description: "查看、上传或删除官方云端文件", footer: "/files" },
      { id: "ocr", category: "DeepSeek 官方接口工具箱", title: "  ├─ 文档与图片文字识别", description: "识别本地图片、PDF 或文档中的文字", footer: "/ocr" },
      { id: "tts", category: "DeepSeek 官方接口工具箱", title: "  ├─ 语音合成", description: "将文本合成为本地 WAV 音频文件", footer: "/tts" },
      { id: "asr", category: "DeepSeek 官方接口工具箱", title: "  ├─ 语音识别", description: "将本地 WAV 或 Opus 音频转为文字", footer: "/asr" },
      { id: "fim", category: "DeepSeek 官方接口工具箱", title: "  └─ FIM 代码补全", description: "根据前后文代码片段补全中间内容", footer: "/fim" },

      { id: "settings", category: "扩展、配置与视图", title: "  ├─ 宿主与插件运行设置", description: "查看并修改 18 个命名空间的运行参数", footer: "/dsh-settings" },
      { id: "plugins", category: "扩展、配置与视图", title: "  ├─ 扩展与插件市场", description: "查看已加载扩展包并搜索安装插件", footer: "/plugins" },
      { id: "plugin-update", category: "扩展、配置与视图", title: "  ├─ 插件版本更新", description: "检查、升级或回滚当前插件版本", footer: "/plugin-update" },
      { id: "upstream-sync", category: "扩展、配置与视图", title: "  ├─ 上游基线同步状态", description: "查看版本锁定快照与代码健康检查", footer: "/upstream-sync" },
      { id: "images", category: "扩展、配置与视图", title: "  ├─ 图片与文档画廊", description: "预览会话图片附件与渲染页面", footer: "/images" },
      { id: "palette", category: "扩展、配置与视图", title: "  └─ 打开全局命令面板", description: "搜索并执行全部可用命令与快捷操作", footer: paletteKey },
    ]
    return items.map((item) => ({
      title: item.title,
      value: item.id,
      category: item.category,
      description: item.description,
      footer: item.footer,
      searchText: `${item.category} ${item.title} ${item.description} ${item.footer}`,
      onSelect: () => dialog.back(),
    }))
  }

  return (
    <DialogSelect
      title="快捷键与命令帮助"
      description={`输入关键词筛选命令；按 ${shortcuts.get("command.palette.show") ?? "Ctrl+P"} 可打开全局命令面板`}
      placeholder="搜索快捷键、斜杠命令或功能说明"
      options={entries()}
      footer={<text fg={theme.text.muted}>上下键浏览 · 输入文字筛选 · Enter 关闭</text>}
      onSelect={() => dialog.back()}
    />
  )
}
