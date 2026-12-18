import path from "path"
import { createMemo, createResource, createSignal, useContext } from "solid-js"
import { parseSessionID } from "@opencode/util/session-mention"
import { isFallbackTitle } from "@opencode/util/session-title-fallback"
import { DialogSelect, type DialogSelectRef } from "../ui/dialog-select"
import { DIALOG_LIST_INSET, type DialogContext } from "../ui/dialog"
import { ClientContext } from "../context/client"
import { DataContext } from "../context/data"
import { COMMAND_PALETTE_COMMAND, Keymap, type KeymapCommand } from "../context/keymap"
import { LocationContext } from "../context/location"
import { RouteContext } from "../context/route"
import { useTheme } from "../context/theme"
import { Locale } from "../util/locale"
import { projectName } from "../util/project"
import { DialogConfig, settingID, settings } from "./dialog-config"

const GROUP_TRANSLATIONS: Record<string, string> = {
  Suggested: "常用推荐",
  Session: "会话管理",
  Sessions: "会话管理",
  Model: "模型与推理",
  Models: "模型与推理",
  Agent: "代理模式",
  Agents: "代理模式",
  Prompt: "输入与编辑",
  System: "系统与设置",
  Settings: "界面与运行设置",
  Appearance: "外观主题",
  Media: "媒体预览",
  Dialog: "对话框",
  Tabs: "会话标签页",
  Navigation: "导航与跳转",
  Workspace: "工作目录",
  MCP: "MCP 服务",
  Skills: "技能与自动化",
  DSH: "DeepSeek 扩展",
}

// Exclude settings that already have a dedicated top-level command in the palette
// (`theme.switch` -> "切换主题配色", `dsh.permission` -> "权限审批模式").
const EXCLUDED_PALETTE_SETTING_IDS = new Set(["theme.name", "session.permissions"])

function localizeGroup(group: string | undefined): string | undefined {
  if (!group) return undefined
  return GROUP_TRANSLATIONS[group] ?? group
}

function formatSessionTitle(session: { title?: string; parentID?: string }) {
  if (session.title && !isFallbackTitle(session.title)) return session.title
  return session.parentID ? "子会话" : "新会话"
}

function isSuggestedPaletteCommand(command: KeymapCommand) {
  const suggested = command.suggested
  if (typeof suggested === "boolean") return suggested
  if (typeof suggested === "function") return suggested() === true
  return false
}

export function CommandPaletteDialog() {
  const commands = Keymap.useCommands()
  const shortcuts = Keymap.useShortcuts()
  const client = useContext(ClientContext)
  const data = useContext(DataContext)
  const route = useContext(RouteContext)
  const location = useContext(LocationContext)
  const theme = useTheme().surface("dialog")
  const [filter, setFilter] = createSignal("")

  const sessionID = createMemo(() => {
    const trimmed = filter().trim()
    if (!trimmed) return undefined
    return parseSessionID(trimmed) ?? (data?.session.get(trimmed) ? trimmed : undefined)
  })

  const [matched] = createResource(
    () => {
      const id = sessionID()
      if (!id || !client || !route) return undefined
      return data?.session.get(id) ? undefined : id
    },
    (id) =>
      client!.api.session
        .get({ sessionID: id })
        .then((session) => (session.id === id ? session : undefined))
        .catch(() => undefined),
  )

  const matchedSession = createMemo(() => {
    const id = sessionID()
    if (!id || !route) return undefined
    const local = data?.session.get(id)
    if (local) return local
    const remote = matched()
    return remote?.id === id ? remote : undefined
  })

  const sessionOptions = createMemo(() => {
    const session = matchedSession()
    if (!session || !route) return []
    const project = data?.project.get(session.projectID)
    const name = projectName(project)
    const basename = path.basename(session.location.directory)
    const label =
      name && session.location.directory !== project?.canonical && name.toLowerCase() !== basename.toLowerCase()
        ? `${name} · ${basename}`
        : name || basename
    const searchFooter = [
      session.time.archived !== undefined ? "已归档会话" : "会话",
      label ? Locale.truncate(label, 30) : undefined,
    ]
      .filter(Boolean)
      .join(" · ")
    return [
      {
        title: formatSessionTitle(session),
        category: "会话",
        searchText: filter().trim(),
        searchFooter,
        value: `session:${session.id}`,
        onSelect: (dialog: DialogContext) => {
          location?.set(session.location)
          route.navigate({ type: "session", sessionID: session.id })
          dialog.clear()
        },
      },
    ]
  })

  const options = createMemo(() => {
    const seenTitles = new Set<string>()
    return commands().flatMap((command) => {
      if (!command.id || !command.palette || command.id === COMMAND_PALETTE_COMMAND) return []
      const title = command.title ?? command.id
      if (/opencode/i.test(title) && /zen|update|highlight|pair/i.test(command.id)) return []
      if (seenTitles.has(title)) return []
      seenTitles.add(title)
      const footer = shortcuts.all(command.id)
      const groupLabel = localizeGroup(command.group)
      return {
        title,
        description: command.description,
        category: groupLabel,
        searchText: [command.id, command.group, groupLabel, command.description].filter(Boolean).join(" "),
        searchFooter: [groupLabel, footer].filter(Boolean).join(" · "),
        footer,
        value: command.id,
        suggested: isSuggestedPaletteCommand(command),
        onSelect: (dialog: DialogContext) => {
          dialog.clear()
          command.run()
        },
      }
    })
  })

  const settingOptions = settings
    .filter((setting) => !EXCLUDED_PALETTE_SETTING_IDS.has(settingID(setting)))
    .map((setting) => ({
      title: setting.title,
      category: setting.category,
      searchText: [setting.title, setting.category, ...(setting.keywords ?? [])].join(" "),
      searchFooter: `设置 · ${setting.category}`,
      value: `setting:${settingID(setting)}`,
      onSelect: (dialog: DialogContext) => {
        dialog.replace(() => <DialogConfig current={settingID(setting)} />)
      },
    }))

  let ref: DialogSelectRef<string>
  const list = () => {
    if (filter() || ref?.filter) return [...sessionOptions(), ...options(), ...settingOptions]
    return [
      ...options()
        .filter((option) => option.suggested)
        .map((option) => ({
          ...option,
          value: `suggested:${option.value}`,
          category: "常用推荐",
        })),
      ...options().filter((option) => !option.suggested),
    ]
  }

  return (
    <DialogSelect
      ref={(value) => (ref = value)}
      title="命令面板"
      searchInTitle
      titlePlaceholder="输入命令或功能名称搜索…"
      placeholder="输入命令或功能名称搜索…"
      options={list()}
      onFilter={setFilter}
      noMatchView={
        sessionID() && matched.loading ? (
          <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
            <text fg={theme.text.muted}>正在搜索会话…</text>
          </box>
        ) : undefined
      }
      flat={true}
      filterThreshold={0.7}
    />
  )
}
