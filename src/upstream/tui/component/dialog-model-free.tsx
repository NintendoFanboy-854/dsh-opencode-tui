import * as fuzzysort from "fuzzysort"
import { createMemo, createSignal } from "solid-js"
import { useData } from "../context/data"
import { useLocal } from "../context/local"
import { useLocation } from "../context/location"
import { modelPreferenceKey } from "../model-preference"
import { DialogSelect } from "../ui/dialog-select"
import { FavoriteMarker, ModelDetail, isFreeModel, prioritizeFavorites } from "./model-options"

export function DialogFreeModels(props: {
  onSelect: (providerID: string, modelID: string) => void
  onConnect: () => void
}) {
  const local = useLocal()
  const data = useData()
  const location = useLocation()
  const [query, setQuery] = createSignal("")
  const favoritePriority = new Set(local.model.favorite().map(modelPreferenceKey))
  const recentRank = new Map(local.model.recent().map((item, index) => [modelPreferenceKey(item), index]))
  const isFavorite = (value: { providerID: string; modelID: string } | undefined) =>
    value !== undefined &&
    local.model.favorite().some((item) => item.providerID === value.providerID && item.modelID === value.modelID)

  const options = createMemo(() => {
    const all = (data.location.model.list(location.ref) ?? [])
      .filter((model) => model.status !== "deprecated" && isFreeModel(model))
      .map((model) => {
        const value = { providerID: model.providerID, modelID: model.id }
        return {
          value,
          title: model.name,
          footer: isFavorite(value) ? <FavoriteMarker /> : undefined,
          detail: () => <ModelDetail model={model} price={false} />,
          onSelect: () => props.onSelect(model.providerID, model.id),
        }
      })
    const needle = query().trim()
    if (needle)
      return prioritizeFavorites(
        fuzzysort.go(needle, all, { key: "title" }).map((item) => item.obj),
        favoritePriority,
      )
    const rank = (option: (typeof all)[number]) => recentRank.get(modelPreferenceKey(option.value)) ?? Infinity
    return prioritizeFavorites(
      all.toSorted((a, b) => rank(a) - rank(b)),
      favoritePriority,
    )
  })

  return (
    <DialogSelect
      title="切换模型"
      description="登录 DeepSeek 账号或配置密钥以解锁全部模型"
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
          title: (option) => (isFavorite(option?.value) ? "取消收藏" : "收藏"),
          onTrigger: (option) => local.model.toggleFavorite(option.value),
        },
      ]}
      onFilter={setQuery}
      flat={true}
      skipFilter={true}
      current={local.model.current()}
    />
  )
}
