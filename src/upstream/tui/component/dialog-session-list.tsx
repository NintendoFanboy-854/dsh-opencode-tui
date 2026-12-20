import { createMemo, createResource, createSignal, onMount, Show, type JSX } from "solid-js"
import path from "path"
import type { SessionInfo } from "@opencode/client"
import { Project } from "@opencode/schema/project"
import { TextAttributes, type RGBA } from "@opentui/core"
import { DIALOG_LIST_INSET, useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { useRoute } from "../context/route"
import { useData } from "../context/data"
import { Keymap } from "../context/keymap"
import { Locale } from "../util/locale"
import { useTheme } from "../context/theme"
import { useClient } from "../context/client"
import { useLocal } from "../context/local"
import { createDebouncedSignal } from "../util/signal"
import { useToast } from "../ui/toast"
import { DialogSessionRename } from "./dialog-session-rename"
import { Spinner } from "./spinner"
import { errorMessage } from "../util/error"
import { useSessionTabs } from "../context/session-tabs"
import { useStorage } from "../context/storage"
import { useConfig, useNewDesigns } from "../config"
import { parseSessionID } from "@opencode/util/session-mention"
import { withTimestampedFallback } from "@opencode/util/session-title-fallback"
import { projectName } from "../util/project"
import { useLocation } from "../context/location"

export function DialogSessionList() {
  const dialog = useDialog()
  const route = useRoute()
  const data = useData()
  const theme = useTheme().surface("dialog")
  const client = useClient()
  const local = useLocal()
  const sessionTabs = useSessionTabs()
  const config = useConfig().data
  const newDesigns = useNewDesigns()
  const toast = useToast()
  const activeLocation = useLocation()
  const [filter, setFilter] = createSignal("")
  const shortcuts = Keymap.useShortcuts()
  const [search, setSearch] = createDebouncedSignal("", 150)
  const [toDelete, setToDelete] = createSignal<string>()
  const [extraSessions, setExtraSessions] = createSignal<SessionInfo[]>([])
  const [nextCursor, setNextCursor] = createSignal<string | undefined>(undefined)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [prefs, updatePrefs] = useStorage().store("session-list", {
    initial: { allProjects: config.tabs?.scope !== "cwd" },
  })
  const allProjects = () => prefs.allProjects
  const pickerLocation = () =>
    (route.data.type === "session" ? data.session.get(route.data.sessionID)?.location : undefined) ??
    activeLocation.ref ??
    data.location.default()

  const buildListParams = (
    current: NonNullable<ReturnType<typeof data.location.info>>,
    query: string,
    allProjectsFlag: boolean,
    cursor?: string,
  ) => ({
    ...(allProjectsFlag
      ? {}
      : current.project.id === Project.ID.global
        ? { directory: current.directory }
        : {
            project: current.project.id,
            subpath: path.relative(current.project.directory, current.directory).replaceAll("\\", "/"),
          }),
    ...(query ? { search: query } : {}),
    ...(cursor ? { cursor } : {}),
    limit: 50,
    order: "desc" as const,
    parentID: null,
    archived: false,
  })

  const [searchResults, { mutate: setSearchResults }] = createResource(
    () => ({
      query: search().trim(),
      allProjects: allProjects(),
      location: pickerLocation(),
    }),
    async ({ query, allProjects, location }) => {
      try {
        setExtraSessions([])
        setNextCursor(undefined)
        if (!data.location.info(location)) await data.location.sync(location)
        const current = data.location.info(location)
        if (!current) throw new Error("工作目录不可用")
        const exactID = parseSessionID(query)
        const [listed, exact] = await Promise.all([
          client.api.session.list(buildListParams(current, query, allProjects)),
          exactID
            ? client.api.session
                .get({ sessionID: exactID })
                .then((session) => (session.id === exactID ? session : undefined))
                .catch(() => undefined)
            : Promise.resolve(undefined),
        ])
        const cursor = (listed as { cursor?: { next?: string } }).cursor?.next
        setNextCursor(cursor)
        const sessions = exact ? [exact, ...listed.data.filter((session) => session.id !== exact.id)] : listed.data
        return { query, allProjects, sessions, error: undefined }
      } catch (error) {
        return { query, allProjects, sessions: [] as SessionInfo[], error }
      }
    },
  )

  const loadMoreSessions = async () => {
    const cursor = nextCursor()
    if (!cursor || loadingMore()) return
    const current = data.location.info(pickerLocation())
    if (!current) return
    setLoadingMore(true)
    try {
      const listed = await client.api.session.list(
        buildListParams(current, search().trim(), allProjects(), cursor),
      )
      setExtraSessions((prev) => {
        const seen = new Set([...(searchResults.latest?.sessions ?? []).map((s) => s.id), ...prev.map((s) => s.id)])
        const appended = listed.data.filter((session) => !seen.has(session.id))
        return [...prev, ...appended]
      })
      setNextCursor((listed as { cursor?: { next?: string } }).cursor?.next)
    } catch (error) {
      toast.show({
        message: `加载更多历史会话失败: ${errorMessage(error)}`,
        variant: "error",
        duration: 5000,
      })
    } finally {
      setLoadingMore(false)
    }
  }

  const currentSessionID = createMemo(() => (route.data.type === "session" ? route.data.sessionID : undefined))
  const localSessions = createMemo(() => {
    const raw = filter().trim()
    const query = raw.toLowerCase()
    const exactID = parseSessionID(raw)
    if (exactID) {
      const exact = data.session.get(exactID)
      if (exact) return [exact]
    }
    const current = data.location.info(pickerLocation())
    const sessions = data.session
      .list()
      .filter(
        (session) =>
          session.time.archived === undefined &&
          (allProjects() ||
            (session.projectID === current?.project.id && session.location.directory === current.directory)),
      )
    if (!query) return sessions
    return sessions.filter(
      (session) =>
        !session.parentID &&
        (withTimestampedFallback(session).toLowerCase().includes(query) || session.id.toLowerCase().includes(query)),
    )
  })
  const sessions = createMemo(() => {
    const query = filter().trim()
    const local = localSessions()
    if (query !== search().trim()) return [...(searchResults.latest?.sessions ?? local), ...extraSessions()]
    if (searchResults.loading) return searchResults.latest?.sessions ?? []
    const result = searchResults()
    if (result?.query !== query || result.allProjects !== allProjects() || result.error) return local
    const base = result.sessions
    const seen = new Set(base.map((session) => session.id))
    return [...base, ...extraSessions().filter((session) => !seen.has(session.id))]
  })
  const searchState = createMemo(() => {
    const query = filter().trim()
    if (query !== search().trim() || searchResults.loading)
      return { message: query ? "正在搜索会话…" : "正在加载历史会话…", error: false }
    const result = searchResults()
    if (result?.query === query && result.error)
      return {
        message: query ? "搜索会话失败，请修改关键词重试。" : "无法加载历史会话列表。",
        error: true,
      }
    return { message: query ? "未找到匹配的会话" : "暂无历史会话", error: false }
  })

  const quickSwitchHint = createMemo(() => {
    if (sessionTabs.enabled()) return
    const first = shortcuts.get("session.quick_switch.1")
    const last = shortcuts.get("session.quick_switch.9")
    if (!first || !last) return
    return quickSwitchRange(first, last)
  })
  const quickSwitchFooterHints = createMemo(() => {
    const hint = quickSwitchHint()
    return hint && local.session.slots().length > 0 ? [{ title: "切换", label: hint }] : []
  })
  const currentProjectName = createMemo(() => {
    const current = data.location.info(pickerLocation())
    if (!current) return ""
    const project = data.project.get(current.project.id)
    return projectName(project) ?? ""
  })

  const options = createMemo(() => {
    const today = new Date().toDateString()
    const exactID = parseSessionID(filter().trim())
    const visible = (session: SessionInfo) => !session.parentID || session.id === exactID
    const sessionMap = new Map(
      sessions()
        .filter(visible)
        .map((session) => [session.id, session]),
    )
    const pinned = sessionTabs.enabled() ? [] : local.session.pinned().filter((sessionID) => sessionMap.has(sessionID))
    const pinnedSet = new Set(pinned)
    const slotByID = new Map(local.session.slots().map((sessionID, index) => [sessionID, index + 1]))

    const option = (session: SessionInfo, category: string) => {
      const directory = session.location.directory
      const project = data.project.get(session.projectID)
      const root = session.subpath ? path.resolve(directory, ...session.subpath.split("/").map(() => "..")) : directory
      const relative = path.relative(project?.canonical ?? root, root)
      const footer =
        relative.startsWith("..") || path.isAbsolute(relative)
          ? Locale.truncate(path.basename(relative), 25)
          : undefined
      const slot = sessionTabs.enabled() ? undefined : slotByID.get(session.id)
      const deleting = toDelete() === session.id
      const attention = sessionTabs.status(session.id).attention
      return {
        title: deleting
          ? `确认归档该会话？再次按 ${shortcuts.get("session.delete") ?? "Ctrl+D"} 确认`
          : withTimestampedFallback(session),
        value: session.id,
        category,
        footer,
        bg: deleting ? theme.background.action.destructive.focused : undefined,
        fg: deleting ? theme.text.action.destructive.focused : undefined,
        gutter: sessionStatusGutter(
          theme,
          attention,
          !attention &&
            (data.session.status(session.id) === "running" ||
              data.session.family(session.id).some((id) => data.session.status(id) === "running")),
          slot === undefined ? undefined : () => <text fg={theme.hue.accent[200]}>{slot}</text>,
        ),
      }
    }

    const remaining = sessions()
      .filter((session) => visible(session) && !pinnedSet.has(session.id))
      .map((session) => {
        const d = new Date(session.time.updated)
        const category = d.toDateString() === today ? "今天" : d.toLocaleDateString("zh-CN", { month: "short", day: "numeric", year: "numeric" })
        return option(session, category)
      })

    const loadMoreOption = nextCursor()
      ? [
          {
            title: loadingMore() ? "正在加载更多历史会话…" : "加载更多历史会话",
            value: "__load_more__",
            category: "分页",
            footer: undefined,
            bg: undefined,
            fg: theme.text.muted,
            gutter: undefined,
          },
        ]
      : []

    return [...pinned.map((sessionID) => option(sessionMap.get(sessionID)!, "置顶会话")), ...remaining, ...loadMoreOption]
  })

  onMount(() => dialog.setSize("large"))

  return (
    <DialogSelect
      title="历史会话列表"
      titleView={
        <box flexDirection="row">
          <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
            历史会话列表
          </text>
          <Show when={!allProjects() && currentProjectName()}>
            <text fg={theme.text.muted}> · {currentProjectName()}</text>
          </Show>
        </box>
      }
      searchInTitle
      titlePlaceholder={
        !allProjects() && currentProjectName()
          ? `搜索 ${currentProjectName()} 中的会话标题或对话内容…`
          : "搜索会话标题或对话内容…"
      }
      placeholder="搜索会话标题或对话内容…"
      options={options()}
      skipFilter={true}
      current={currentSessionID()}
      focusCurrent={false}
      preserveSelection
      onFilter={(query) => {
        setFilter(query)
        setSearch(query)
      }}
      bindings={[
        {
          bind: "ctrl+a",
          title: allProjects() ? "仅显示当前目录会话" : "显示全部项目会话",
          group: "对话框",
          run: () => {
            void updatePrefs((draft) => {
              draft.allProjects = !draft.allProjects
            }).catch(() => {})
          },
        },
      ]}
      emptyView={
        <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
          <text fg={searchState().error ? theme.text.feedback.error.base : theme.text.muted}>
            {searchState().message}
          </text>
        </box>
      }
      noMatchView={
        <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
          <text fg={searchState().error ? theme.text.feedback.error.base : theme.text.muted}>
            {searchState().message}
          </text>
        </box>
      }
      onMove={() => setToDelete(undefined)}
      onSelect={(option) => {
        if (option.value === "__load_more__") {
          void loadMoreSessions()
          return
        }
        const selected = sessions().find((session) => session.id === option.value)
        if (selected) activeLocation.set(selected.location)
        route.navigate({ type: "session", sessionID: option.value })
        dialog.clear()
      }}
      actions={[
        {
          command: "session.pin.toggle",
          title: "置顶/取消",
          hidden: sessionTabs.enabled(),
          onTrigger: (option) => {
            if (option.value === "__load_more__") return
            local.session.togglePin(option.value)
          },
        },
        {
          command: "session.delete",
          title: "归档会话",
          onTrigger: (option: { value: string }) => {
            if (option.value === "__load_more__") return
            if (toDelete() !== option.value) {
              setToDelete(option.value)
              return
            }
            void client.api.session
              .remove({ sessionID: option.value })
              .then(() => {
                setSearchResults((result) =>
                  result
                    ? { ...result, sessions: result.sessions.filter((session) => session.id !== option.value) }
                    : result,
                )
                setExtraSessions((prev) => prev.filter((session) => session.id !== option.value))
                setToDelete(undefined)
              })
              .catch((error) => {
                setToDelete(undefined)
                toast.show({
                  message: `归档会话失败: ${errorMessage(error)}`,
                  variant: "error",
                  duration: 5000,
                })
              })
          },
        },
        {
          command: "session.rename",
          title: "重命名",
          onTrigger: (option: { value: string }) => {
            if (option.value === "__load_more__") return
            const session = sessions().find((session) => session.id === option.value)
            DialogSessionRename.show(dialog, option.value, session && withTimestampedFallback(session))
          },
        },
      ]}
      footerHints={[
        ...(newDesigns() ? [] : quickSwitchFooterHints()),
        { title: allProjects() ? "当前目录" : "全部项目", label: "ctrl+a", side: "right" },
      ]}
    />
  )
}

function quickSwitchRange(first: string, last: string) {
  const prefix = first.slice(0, -1)
  if (first.endsWith("1") && last === `${prefix}9`) return `${prefix}1-9`
  return `${first} 至 ${last}`
}

export function sessionStatusGutter(
  theme: ReturnType<ReturnType<typeof useTheme>["surface"]>,
  attention: "permission" | "question" | false,
  running: boolean,
  fallback?: () => JSX.Element,
) {
  if (attention) {
    return (color: RGBA) => (
      <text
        fg={color === theme.text.action.primary.focused ? color : theme.text.feedback.warning.base}
        attributes={TextAttributes.BOLD}
      >
        {attention === "permission" ? "!" : "?"}
      </text>
    )
  }
  if (running) return (color: RGBA) => <Spinner color={color} />
  return fallback
}
