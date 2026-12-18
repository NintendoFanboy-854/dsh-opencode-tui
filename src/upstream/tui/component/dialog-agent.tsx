import { createMemo } from "solid-js"
import { useLocal } from "../context/local"
import { DialogSelect } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"

const AGENT_TITLE_ZH: Record<string, string> = {
  build: "构建模式",
  plan: "规划模式",
  general: "通用执行子代理",
  explore: "代码探索子代理",
}

const AGENT_DESCRIPTION_ZH: Record<string, string> = {
  build: "默认编码与执行模式，可直接读写文件与运行命令",
  plan: "只读规划与架构分析模式，生成可执行方案而不直接修改代码",
  general: "通用多步骤调研与子任务执行子代理",
  explore: "快速代码库检索与结构探索子代理",
}

function localizeAgentTitle(id: string) {
  return AGENT_TITLE_ZH[id] ?? id
}

function localizeAgentDescription(id: string, description?: string) {
  if (!description) return AGENT_DESCRIPTION_ZH[id]
  if (/[\u4e00-\u9fff]/.test(description)) return description
  return AGENT_DESCRIPTION_ZH[id] ?? description
}

export function DialogAgent() {
  const local = useLocal()
  const dialog = useDialog()

  const options = createMemo(() =>
    local.agent.list().map((item) => {
      const title = localizeAgentTitle(item.id)
      const description = localizeAgentDescription(item.id, item.description)
      return {
        value: item.id,
        title,
        description,
        searchText: `${item.id} ${title} ${description ?? ""} ${item.description ?? ""}`,
      }
    }),
  )

  return (
    <DialogSelect
      title="切换协作模式"
      searchInTitle
      titlePlaceholder="搜索协作模式…"
      current={local.agent.current()?.id}
      options={options()}
      onSelect={(option) => {
        local.agent.set(option.value)
        dialog.clear()
      }}
    />
  )
}
