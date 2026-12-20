import type { ModelInfo } from "@opencode/client"
import { useRenderer } from "@opentui/solid"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { useLocal } from "../context/local"
import { DialogSelect } from "../ui/dialog-select"
import { DIALOG_LIST_INSET, useDialog } from "../ui/dialog"
import { DialogIntegration } from "./dialog-integration"
import { DialogVariant } from "./dialog-variant"
import * as fuzzysort from "fuzzysort"
import { useConnected } from "./use-connected"
import { useData } from "../context/data"
import { modelPreferenceKey } from "../model-preference"
import { useLocation } from "../context/location"
import { useNewDesigns } from "../config"
import { DialogFreeModels } from "./dialog-model-free"
import { FavoriteMarker, isFreeModel, prioritizeFavorites, sortModelOptions } from "./model-options"
import { Spinner } from "./spinner"

const signInDefaults = new Map([
  ["deepseek-account", { modelID: "deepseek-chat", variant: "high" }],
  ["deepseek-official", { modelID: "deepseek-chat", variant: "high" }],
])

export function openAfterSignIn(
  local: ReturnType<typeof useLocal>,
  dialog: ReturnType<typeof useDialog>,
  integrationID?: string,
) {
  const preset = integrationID ? signInDefaults.get(integrationID) : undefined
  const model = integrationID && preset ? { providerID: integrationID, modelID: preset.modelID } : undefined
  if (!preset || !model || !local.model.available(model)) {
    dialog.replace(() => <DialogModel integrationID={integrationID} />)
    return
  }
  local.model.set(model, { recent: true })
  if (local.model.variant.list().includes(preset.variant)) local.model.variant.set(preset.variant)
  dialog.clear()
}

export function DialogModel(props: { integrationID?: string }) {
  const local = useLocal()
  const dialog = useDialog()
  const newDesigns = useNewDesigns()
  const connected = useConnected()

  function select(providerID: string, modelID: string) {
    local.model.set({ providerID, modelID }, { recent: true })
    const list = local.model.variant.list()
    const cur = local.model.variant.current()
    if (cur && list.includes(cur)) {
      dialog.clear()
      return
    }
    if (list.length > 0) {
      dialog.push(() => <DialogVariant />, { nodeId: "tui:variant", title: "推理强度" })
      return
    }
    dialog.clear()
  }

  function connect() {
    dialog.push(
      () => <DialogIntegration onConnected={(integrationID) => openAfterSignIn(local, dialog, integrationID)} />,
      { nodeId: "tui:integration", title: "连接服务" },
    )
  }

  return (
    <Show
      when={newDesigns() && !connected() && !props.integrationID && (local.model.current() === undefined)}
      fallback={<DialogConnectedModels integrationID={props.integrationID} onSelect={select} onConnect={connect} />}
    >
      <DialogFreeModels onSelect={select} onConnect={connect} />
    </Show>
  )
}

function DialogConnectedModels(props: {
  integrationID?: string
  onSelect: (providerID: string, modelID: string) => void
  onConnect: () => void
}) {
  const local = useLocal()
  const newDesigns = useNewDesigns()
  const data = useData()
  const location = useLocation()
  const [query, setQuery] = createSignal("")
  const favoritesAtOpen = [...local.model.favorite()]
  const favoritePriority = new Set(favoritesAtOpen.map(modelPreferenceKey))
  const isFavorite = (value: { providerID: string; modelID: string } | undefined) =>
    value !== undefined &&
    local.model.favorite().some((item) => item.providerID === value.providerID && item.modelID === value.modelID)
  const isCurrent = (value: { providerID: string; modelID: string } | undefined) => {
    const cur = local.model.current()
    return Boolean(value && cur && cur.providerID === value.providerID && cur.modelID === value.modelID)
  }
  const trailing = (model: ModelInfo, favorite: boolean, activeModel: boolean) => {
    if (activeModel) return "当前模型"
    if (newDesigns()) return favorite ? <FavoriteMarker /> : undefined
    return isFreeModel(model) ? "免费" : undefined
  }

  const connected = useConnected()
  const providers = createMemo(
    () => new Map((data.location.provider.list(location.ref) ?? []).map((item) => [item.id, item])),
  )
  const models = createMemo(() => data.location.model.list(location.ref) ?? [])

  const showExtra = createMemo(() => (connected() || models().length > 0) && !props.integrationID)

  const renderer = useRenderer()
  const [discovering, setDiscovering] = createSignal(props.integrationID !== undefined)
  if (props.integrationID) {
    const timer = renderer.clock.setTimeout(() => setDiscovering(false), 10_000)
    onCleanup(() => renderer.clock.clearTimeout(timer))
  }

  const formatProviderLabel = (rawName: string | undefined, providerID: string): string => {
    const clean = (rawName ?? providerID).replace(/OpenCode(?:\s+Zen|\s+Go|\s+Console)?/gi, "DeepSeek").trim()
    return clean || providerID
  }

  const modelOptions = createMemo(() =>
    sortModelOptions(
      models()
        .filter((model) => model.status !== "deprecated" && model.providerID !== "opencode" && model.providerID !== "opencode-go")
        .filter(
          (model) =>
            !props.integrationID ||
            model.providerID === props.integrationID ||
            providers().get(model.providerID)?.integrationID === props.integrationID,
        )
        .map((model) => {
          const provider = providers().get(model.providerID)
          const providerLabel = formatProviderLabel(provider?.name, model.providerID)
          const value = { providerID: model.providerID, modelID: model.id }
          const favorite = isFavorite(value)
          const activeModel = isCurrent(value)
          return {
            value,
            providerID: model.providerID,
            providerName: providerLabel,
            title: model.name,
            releaseDate: model.time.released,
            description: newDesigns() ? undefined : favorite ? "(已收藏)" : undefined,
            category: `${providerLabel} · 已连接提供商`,
            footer: trailing(model, favorite, activeModel),
            searchText: `${model.id} ${model.name} ${model.providerID} ${providerLabel}`,
            searchDescription: newDesigns() ? providerLabel : undefined,
            searchFooter: newDesigns() ? (trailing(model, favorite, activeModel) ?? "") : undefined,
            free: isFreeModel(model),
            onSelect() {
              props.onSelect(model.providerID, model.id)
            },
          }
        }),
      true,
    ),
  )

  const options = createMemo(() => {
    const needle = query().trim()
    if (needle)
      return prioritizeFavorites(
        sortModelOptions(
          fuzzysort.go(needle, modelOptions(), { keys: ["title", "category", "searchText"] }).map((item) => item.obj),
          false,
        ),
        favoritePriority,
      )

    const showSections = showExtra()
    const current = local.model.current()
    const favorites = showSections ? (newDesigns() ? favoritesAtOpen : local.model.favorite()) : []
    const recents = local.model.recent()

    function toOptions(items: ReadonlyArray<{ providerID: string; modelID: string }>, category: string) {
      if (!showSections) return []
      return items.flatMap((item) => {
        const model = models().find((m) => m.providerID === item.providerID && m.id === item.modelID)
        if (!model || model.providerID === "opencode" || model.providerID === "opencode-go") return []
        const provider = providers().get(model.providerID)
        const providerLabel = formatProviderLabel(provider?.name, model.providerID)
        return [
          {
            key: item,
            value: { providerID: model.providerID, modelID: model.id },
            title: model.name,
            releaseDate: model.time.released,
            description: providerLabel,
            category,
            footer: trailing(model, isFavorite(item), isCurrent(item)),
            onSelect: () => {
              props.onSelect(model.providerID, model.id)
            },
          },
        ]
      })
    }

    const currentOptions = current ? toOptions([current], "当前模型") : []
    const usedKeys = new Set(currentOptions.map((o) => modelPreferenceKey(o.value)))

    const favoriteOptions = toOptions(
      favorites.filter((item) => !usedKeys.has(modelPreferenceKey(item))),
      "已收藏",
    )
    for (const o of favoriteOptions) usedKeys.add(modelPreferenceKey(o.value))

    const recentOptions = toOptions(
      recents.filter((item) => !usedKeys.has(modelPreferenceKey(item))),
      "最近使用",
    )
    for (const o of recentOptions) usedKeys.add(modelPreferenceKey(o.value))

    const listed = modelOptions().filter((option) => !showSections || !usedKeys.has(modelPreferenceKey(option.value)))

    return [...currentOptions, ...favoriteOptions, ...recentOptions, ...listed]
  })

  const title = createMemo(() => {
    const matched =
      props.integrationID &&
      data.location.integration.list(location.ref)?.find((item) => item.id === props.integrationID)?.name
    return matched ? `${matched} · 切换模型` : "切换模型"
  })

  return (
    <DialogSelect<ReturnType<typeof options>[number]["value"]>
      searchInTitle
      titlePlaceholder="搜索模型或提供商…"
      placeholder="搜索模型或提供商…"
      options={options()}
      actions={[
        {
          command: "model.dialog.provider",
          title: "配置密钥",
          selection: "none",
          onTrigger: props.onConnect,
        },
        {
          command: "model.dialog.favorite",
          title: newDesigns() ? (option) => (isFavorite(option?.value) ? "取消收藏" : "收藏") : "收藏",
          onTrigger: (option) => {
            local.model.toggleFavorite(option.value as { providerID: string; modelID: string })
          },
        },
      ]}
      onFilter={setQuery}
      emptyView={
        discovering() ? (
          <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
            <Spinner>正在发现可用模型…</Spinner>
          </box>
        ) : undefined
      }
      flat={true}
      skipFilter={true}
      title={title()}
      current={local.model.current()}
    />
  )
}
