import { createEffect, createMemo, createResource, createSignal, onCleanup, Show } from "solid-js"
import type { OpenCodeEvent, SessionInfo } from "@opencode/client"
import path from "path"
import { useTerminalDimensions } from "../util/terminal-dimensions"
import { DIALOG_LIST_INSET, dialogWidth, useDialog } from "../ui/dialog"
import { DialogSelect, dialogSelectContentWidth } from "../ui/dialog-select"
import { useRoute } from "../context/route"
import { useData } from "../context/data"
import { useClient } from "../context/client"
import { useLocation } from "../context/location"
import { useSessionTabs } from "../context/session-tabs"
import { useTheme } from "../context/theme"
import { Keymap } from "../context/keymap"
import { Locale } from "../util/locale"
import { abbreviateHome } from "../runtime"
import { useTuiPaths } from "../context/runtime"
import { truncateFilePath } from "../ui/file-path"
import { useToast } from "../ui/toast"
import { errorMessage } from "../util/error"
import { stringWidth } from "../util/string-width"
import { parseSessionID } from "@opencode/util/session-mention"
import { isFallbackTitle } from "@opencode/util/session-title-fallback"
import { sessionStatusGutter } from "./dialog-session-list"
import { Spinner } from "./spinner"
import { projectName } from "../util/project"

const RECENT_LIMIT = 8
export const DialogOpenKey = Symbol("DialogOpen")

type OpenTarget =
  | { type: "session"; sessionID: string }
  | { type: "project"; directory: string }
  | { type: "directory"; directory: string }

function formatOpenSessionTitle(session: Pick<SessionInfo, "title" | "parentID">) {
  if (session.title && !isFallbackTitle(session.title)) return session.title
  return session.parentID ? "子会话" : "新会话"
}

function looksLikePathInput(input: string): boolean {
  return (
    input === "~" ||
    input.startsWith("~/") ||
    input.startsWith("/") ||
    input.startsWith("./") ||
    input.startsWith("../") ||
    input === "." ||
    input === ".." ||
    input.includes("/")
  )
}

export function DialogOpen(props: { sessions: SessionInfo[]; onLoad: (sessions: SessionInfo[]) => void }) {
  const dialog = useDialog()
  const route = useRoute()
  const data = useData()
  const client = useClient()
  const location = useLocation()
  const sessionTabs = useSessionTabs()
  const toast = useToast()
  const theme = useTheme().surface("dialog")
  const paths = useTuiPaths()
  const dimensions = useTerminalDimensions()
  const shortcuts = Keymap.useShortcuts()
  const [filter, setFilter] = createSignal("")
  const [selectionMoved, setSelectionMoved] = createSignal(false)
  const [switching, setSwitching] = createSignal(false)
  let closed = false
  onCleanup(() => {
    closed = true
  })

  const [recent] = createResource(() => {
    const changed = new Map<string, Extract<OpenCodeEvent, { type: "session.deleted" | "session.moved" }>>()
    const unsubscribe = client.event.listen((message) => {
      const event = message.details
      if (event.type === "session.deleted" || event.type === "session.moved") changed.set(event.data.sessionID, event)
    })
    onCleanup(unsubscribe)
    return client.api.session
      .list({ limit: 50, order: "desc", parentID: null, archived: false })
      .then((response) => {
        if (!closed)
          props.onLoad(
            response.data.flatMap((session) => {
              const event = changed.get(session.id)
              if (!event) return [session]
              if (event.type === "session.deleted") return []
              return [moveOpenSession(props.sessions.find((entry) => entry.id === session.id) ?? session, event)]
            }),
          )
        return true
      })
      .catch(() => false)
      .finally(unsubscribe)
  })

  const [projects] = createResource(() =>
    data.project.sync().then(
      () => true,
      () => false,
    ),
  )

  const [matched] = createResource(
    () => parseSessionID(filter()),
    (sessionID) =>
      client.api.session
        .get({ sessionID })
        .then((session) => (session.id === sessionID ? session : undefined))
        .catch(() => undefined),
  )

  const openTabs = createMemo(
    () => new Set(sessionTabs.enabled() ? sessionTabs.tabs().map((tab) => tab.sessionID) : []),
  )
  const currentSessionID = createMemo(() =>
    route.data.type === "session" ? data.session.root(route.data.sessionID) : undefined,
  )
  const attention = (sessionID: string) => sessionTabs.status(sessionID).attention
  const sessions = createMemo(() => {
    const seen = new Set<string>()
    const match = matched()
    const list = [...data.session.list(), ...props.sessions, ...(match ? [match] : [])].filter((session) => {
      if ((session.parentID && session.id !== match?.id) || seen.has(session.id)) return false
      if (session.time.archived !== undefined && session.id !== match?.id) return false
      seen.add(session.id)
      return true
    })
    const attentionByID = new Map(list.map((session) => [session.id, Boolean(attention(session.id))]))
    return list.toSorted((a, b) => {
      const attentionA = attentionByID.get(a.id) ?? false
      const attentionB = attentionByID.get(b.id) ?? false
      if (attentionA !== attentionB) return attentionA ? -1 : 1
      return b.time.updated - a.time.updated
    })
  })

  createEffect(() => {
    const knownRoots = new Set(props.sessions.map((session) => session.id))
    const active = data.session.active()
    active.forEach((id) => {
      void data.session.permission.sync(id).catch(() => undefined)
      void data.session.form.sync(id).catch(() => undefined)
    })
    new Set(
      [
        ...data.session.permission.sessions(),
        ...data.session.form.sessions(),
        ...(recent() === true ? active : []),
      ].map((id) => data.session.root(id)),
    ).forEach((rootID) => {
      if (!knownRoots.has(rootID) && !data.session.get(rootID)) {
        void data.session.sync(rootID).catch(() => undefined)
      }
    })
  })

  const switchToDirectory = async (directory: string) => {
    if (switching()) return
    setSwitching(true)
    try {
      const resolved = await client.api.location.get({ location: { directory } }).catch((error: unknown) => {
        toast.show({ title: "切换工作目录失败", message: errorMessage(error), variant: "error" })
        return undefined
      })
      if (!resolved) return

      if (route.data.type === "session") {
        const activeSessionID = route.data.sessionID
        const moved = await client.api.session
          .move({ sessionID: activeSessionID, directory: resolved.directory })
          .then(
            () => true,
            (error: unknown) => {
              toast.show({ title: "切换工作目录失败", message: errorMessage(error), variant: "error" })
              return false
            },
          )
        if (!moved) return
        location.set({ directory: resolved.directory })
        dialog.clear()
        toast.show({
          variant: "success",
          message: `已切换工作目录至 ${abbreviateHome(resolved.directory, paths.home)}`,
        })
        return
      }

      const target = { directory: resolved.directory }
      dialog.clear()
      location.set(target)
      route.navigate({ type: "home", location: target })
      toast.show({
        variant: "success",
        message: `已切换工作目录至 ${abbreviateHome(resolved.directory, paths.home)}`,
      })
    } finally {
      setSwitching(false)
    }
  }

  const options = createMemo(() => {
    const tabs = openTabs()
    const currentID = currentSessionID()
    const candidates = sessions().filter(
      (session) => !tabs.has(session.id) || (attention(session.id) && session.id !== currentID),
    )
    const attentionCount = candidates.filter((session) => attention(session.id)).length
    const recentList = filter().trim() ? sessions() : candidates.slice(0, Math.max(RECENT_LIMIT, attentionCount))
    const sessionOptions = recentList.map((session) => {
      const project = data.project.get(session.projectID)
      const name = projectName(project)
      const basename = path.basename(session.location.directory)
      const label =
        name && session.location.directory !== project?.canonical && name.toLowerCase() !== basename.toLowerCase()
          ? `${name} · ${basename}`
          : name || basename
      const state = attention(session.id)
      const running =
        !state &&
        (data.session.status(session.id) === "running" ||
          data.session.family(session.id).some((id) => data.session.status(id) === "running"))
      const title = formatOpenSessionTitle(session)
      return {
        title,
        searchText: `${title} ${session.id} ${session.location.directory}`,
        value: { type: "session", sessionID: session.id } as OpenTarget,
        category: "最近会话",
        footer: `${label ? `${Locale.truncate(label, 30)} · ` : ""}${timeAgo(session.time.updated)}`,
        gutter: sessionStatusGutter(
          theme,
          state,
          running,
          tabs.has(session.id) ? () => <text fg={theme.hue.accent[200]}>▪</text> : undefined,
        ),
      }
    })

    const current = location.ref ?? data.location.default()
    const knownDirectories = new Set<string>()
    const projectOptions = data.project
      .list()
      .filter((project) => project.canonical !== "/")
      .filter((project, index, list) => list.findIndex((item) => item.canonical === project.canonical) === index)
      .map((project) => ({ directory: project.canonical, project }))
      .map((item) => {
        knownDirectories.add(item.directory)
        const title =
          item.directory === item.project?.canonical
            ? (projectName(item.project) ?? path.basename(item.directory))
            : path.basename(item.directory)
        const footer = abbreviateHome(item.directory, paths.home)
        const width =
          dialogSelectContentWidth(Math.min(dialogWidth("large"), dimensions().width - 2)) - stringWidth(title)
        return {
          title,
          footer: truncateFilePath(footer, width),
          searchText: `${footer} ${item.directory} ${projectName(item.project) ?? ""}`,
          value: {
            type: "project",
            directory: item.directory,
          } as OpenTarget,
          category: "项目工作区",
          gutter:
            item.directory === current.directory || item.directory === location.current?.project.canonical
              ? () => <text fg={theme.text.formfield.selected}>●</text>
              : undefined,
        }
      })

    const trimmed = filter().trim()
    const customDirOptions: typeof projectOptions = []
    if (trimmed && !parseSessionID(trimmed)) {
      const expanded =
        trimmed === "~"
          ? paths.home
          : trimmed.startsWith("~/")
            ? path.join(paths.home, trimmed.slice(2))
            : trimmed
      const resolvedDir = path.resolve(current.directory, expanded)
      if (!knownDirectories.has(resolvedDir) || looksLikePathInput(trimmed)) {
        const displayPath = abbreviateHome(resolvedDir, paths.home)
        const title = `切换至目录：${displayPath}`
        const width = Math.max(
          10,
          dialogSelectContentWidth(Math.min(dialogWidth("large"), dimensions().width - 2)) - stringWidth(title),
        )
        customDirOptions.push({
          title,
          footer: truncateFilePath(resolvedDir, width),
          searchText: `${trimmed} ${resolvedDir} ${displayPath}`,
          value: {
            type: "directory",
            directory: resolvedDir,
          } as OpenTarget,
          category: "指定工作目录",
          gutter:
            resolvedDir === current.directory
              ? () => <text fg={theme.text.formfield.selected}>●</text>
              : undefined,
        })
      }
    }

    return [...customDirOptions, ...sessionOptions, ...projectOptions]
  })

  return (
    <box>
      <DialogSelect
        ref={() => {
          dialog.setSize("large")
        }}
        title="切换会话或工作目录"
        placeholder="搜索最近会话、项目，或直接输入目录路径…"
        options={options()}
        locked={switching()}
        current={
          currentSessionID() ? ({ type: "session", sessionID: currentSessionID()! } as OpenTarget) : undefined
        }
        sectionNavigation={true}
        preserveSelection={selectionMoved()}
        onMove={() => {
          setSelectionMoved(true)
        }}
        onFilter={setFilter}
        emptyView={
          <Show when={!recent.loading && !projects.loading}>
            <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
              <text fg={theme.text.muted}>暂无最近会话或项目目录，可直接输入路径切换工作目录</text>
            </box>
          </Show>
        }
        footer={
          <Show when={recent.loading || projects.loading || recent() === false || projects() === false}>
            <box>
              <Show when={recent.loading || projects.loading}>
                <Spinner color={theme.text.muted}>正在刷新会话与项目列表…</Spinner>
              </Show>
              <Show when={recent() === false || projects() === false}>
                <text fg={theme.text.feedback.error.base}>
                  刷新{recent() === false ? (projects() === false ? "会话与项目" : "会话") : "项目"}失败。
                </text>
              </Show>
            </box>
          </Show>
        }
        noMatchView={
          <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
            <text fg={theme.text.muted}>
              {recent.loading || projects.loading || matched.loading
                ? "正在搜索会话与项目…"
                : shortcuts.get("session.list")
                  ? `未找到匹配项 · 按 ${shortcuts.get("session.list")} 可搜索全部历史会话`
                  : "未找到匹配项"}
            </text>
          </box>
        }
        onSelect={(option) => {
          const val = option.value
          if (val.type === "session") {
            const targetSession = sessions().find((entry) => entry.id === val.sessionID)
            if (targetSession) location.set(targetSession.location)
            dialog.clear()
            route.navigate({ type: "session", sessionID: val.sessionID })
            return
          }
          void switchToDirectory(val.directory)
        }}
      />
    </box>
  )
}

export function moveOpenSession(session: SessionInfo, event: Extract<OpenCodeEvent, { type: "session.moved" }>) {
  return {
    ...session,
    location: event.data.location,
    projectID: event.data.projectID ?? session.projectID,
    subpath: event.data.subpath,
    time: { ...session.time, updated: Math.max(session.time.updated, event.created) },
  }
}

function timeAgo(timestamp: number) {
  const minutes = Math.floor((Date.now() - timestamp) / 60_000)
  if (minutes < 1) return "刚刚"
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months} 个月前`
  return `${Math.floor(days / 365)} 年前`
}
