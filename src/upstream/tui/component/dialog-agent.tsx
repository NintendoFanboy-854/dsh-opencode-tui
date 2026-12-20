import { createMemo } from "solid-js"
import { useLocal } from "../context/local"
import { DialogSelect } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"

const AGENT_TITLE_ZH: Record<string, string> = {
  "workspace-write": "工作区写入",
  build: "工作区写入",
  plan: "计划模式",
  "danger-full-access": "完全访问",
  "read-only": "只读",
  auto: "自动",
  custom: "自定义",
  general: "通用执行子代理",
  explore: "代码探索子代理",
}

const AGENT_DESCRIPTION_ZH: Record<string, string> = {
  "workspace-write": "默认工作区写入权限预设，可在工作区内编辑文件并执行命令",
  build: "默认工作区写入权限预设，可在工作区内编辑文件并执行命令",
  plan: "计划模式，专注方案设计与分析而不直接修改文件",
  "danger-full-access": "完全访问权限预设，允许无限制访问文件与执行命令",
  "read-only": "只读权限预设，仅允许浏览与检索而不修改文件",
  auto: "自动权限预设，根据操作风险动态评估",
  custom: "自定义权限预设",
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
