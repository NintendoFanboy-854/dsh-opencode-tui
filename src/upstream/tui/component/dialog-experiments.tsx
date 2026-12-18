import { createMemo, createSignal } from "solid-js"
import type { ConfigFlag } from "@opencode/schema/config/flag"
import { useConfig, useNewDesigns } from "../config"
import { flagEnabled, flagState } from "../config/flag"
import { useTuiApp } from "../context/runtime"
import { DIALOG_LIST_INSET } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { useTheme } from "../context/theme"
import { useToast } from "../ui/toast"

type Experiment = {
  id: string
  title: string
  description: string
  /** Whether the experiment is on when the config does not set it. */
  default?: boolean
  /**
   * The feature flag the entry switches, whose id is its key in the TUI config. A flag is on by default in local and
   * dev builds, so the entry shows its resolved value rather than only the config's.
   */
  flag?: ConfigFlag.Key
}

export const experiments: Experiment[] = [
  {
    id: "new-designs",
    title: "新版界面设计",
    description: "启用新版终端界面视觉与弹窗排版",
    default: true,
  },
  {
    id: "client-mcp",
    title: "内置终端工具联动",
    description: "允许代理在当前 TUI 界面中直接打开内嵌终端（需服务端支持）",
  },
  {
    id: "session-find",
    title: "会话内全文查找",
    description: "使用 /find 或 <leader>f 在当前会话记录中搜索文本",
  },
  {
    id: "compaction_fold",
    title: "折叠上下文压缩摘要",
    description: "将已完成的上下文压缩折叠为单行摘要条目，点击可展开查看",
  },
  {
    id: "rich_media",
    title: "富媒体预览增强",
    description: "支持内联图片与视频缩略图、全屏媒体查看器及画中画",
    flag: "rich_media",
  },
]

export function DialogExperiments() {
  const config = useConfig()
  const app = useTuiApp()
  const newDesigns = useNewDesigns()
  const theme = useTheme()
  const toast = useToast()
  const [selected, setSelected] = createSignal<Experiment>()
  const [saving, setSaving] = createSignal(false)

  const enabled = (experiment: Experiment) =>
    experiment.flag
      ? flagEnabled(experiment.flag, config.data.experimental, app.channel)
      : (config.data.experimental?.[experiment.id] ?? experiment.default ?? false) === true

  const options = createMemo(() =>
    experiments.map((experiment) => ({
      title: experiment.title,
      searchText: `${experiment.id} ${experiment.description}`,
      footer: enabled(experiment) ? "开启" : "关闭",
      value: experiment,
    })),
  )

  async function change(experiment = selected()) {
    if (saving()) return
    if (!experiment) return
    if (experiment.flag && flagState(experiment.flag, config.data.experimental, app.channel).source === "env")
      return toast.show({
        message: `环境变量已锁定「${experiment.title}」，无法在此处修改`,
        variant: "warning",
      })
    const next = !enabled(experiment)
    setSaving(true)
    await config
      .update((draft) => {
        if (!draft.experimental || typeof draft.experimental !== "object") draft.experimental = {}
        draft.experimental[experiment.id] = next
      })
      .catch(toast.error)
      .finally(() => setSaving(false))
  }

  return (
    <DialogSelect
      title="实验性功能"
      options={options()}
      renderFilter={experiments.length > 0}
      onMove={(option) => setSelected(option.value)}
      onSelect={(option) => void change(option.value)}
      emptyView={
        <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
          <text fg={theme.text.muted}>暂无可用的实验性功能</text>
        </box>
      }
      footerHints={experiments.length > 0 && !newDesigns() ? [{ title: "切换", label: "←/→" }] : []}
      bindings={
        experiments.length > 0
          ? [
              {
                bind: "left",
                title: "切换上一状态",
                group: "实验性功能",
                run: () => void change(),
              },
              {
                bind: "right",
                title: "切换下一状态",
                group: "实验性功能",
                run: () => void change(),
              },
            ]
          : []
      }
    />
  )
}
