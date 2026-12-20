import { createStore, unwrap } from "solid-js/store"
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { usePaste, useRenderer } from "@opentui/solid"
import { useTerminalDimensions } from "../../util/terminal-dimensions"
import {
  decodePasteBytes,
  stripAnsiSequences,
  TextAttributes,
  type BoxRenderable,
  type ScrollBoxRenderable,
  type TextareaRenderable,
} from "@opentui/core"
import { openUrl } from "@opencode/util/open"
import { useTheme } from "../../context/theme"
import type { FormAnswer, FormField, FormValue } from "@opencode/client"
import { useData, type FormWithLocation } from "../../context/data"
import { useClipboard } from "../../context/clipboard"
import { SplitBorder } from "../../ui/border"
import { useDialog } from "../../ui/dialog"
import { useToast } from "../../ui/toast"
import { Keymap } from "../../context/keymap"
import { useInteractivity } from "../../context/interactivity"
import { useCursorStyle } from "../../config"
import { errorMessage } from "../../util/error"
import { stringWidth } from "../../util/string-width"
import { Locale } from "../../util/locale"
import {
  formCustom,
  formDisplayValue,
  formInitialValues,
  formLabel,
  formRows,
  formSelected,
  formSetMultiselectCustom,
  formTextual,
  formToggleMultiselect,
  formValidateValue,
  isFormAnswerField,
} from "../../util/form"
import type { FormAnswerField } from "../../util/form"

export const FORM_MODE = "form"

function truncate(label: string, max: number) {
  return Locale.truncateWidth(label, max)
}

function localizeFormTitle(title: string | undefined) {
  if (!title) return "问题确认"
  const normalized = title.trim()
  if (/^plan review$/i.test(normalized)) return "计划审批"
  if (/^questions?$/i.test(normalized)) return "问题确认"
  return title
}

function localizeOptionLabel(label: string) {
  const normalized = label.trim()
  if (/^approve\s*&\s*execute$/i.test(normalized)) return "批准并执行"
  if (/^request changes$/i.test(normalized)) return "提出修改意见"
  if (/^yes$/i.test(normalized)) return "是"
  if (/^no$/i.test(normalized)) return "否"
  return label
}

type FormDraft = {
  tab: number
  answers: Record<string, FormValue | undefined>
  custom: Record<string, string | undefined>
  externalReady: Record<string, boolean>
  selected: number
  editing: boolean
  error: string
}

const drafts = new Map<string, FormDraft>()

export function FormPrompt(props: { form: FormWithLocation; onPageUp?: () => void; onPageDown?: () => void }) {
  const data = useData()
  const theme = useTheme()
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const dialog = useDialog()
  const keymap = Keymap.use()
  const enabled = useInteractivity()
  const active = () => enabled() && dialog.stack.length === 0 && keymap.mode.current() === FORM_MODE
  const cursorStyle = useCursorStyle()
  const clipboard = useClipboard()
  const toast = useToast()
  const configuredFields = props.form.fields.filter(isFormAnswerField)
  const initial = formInitialValues(props.form.fields)
  const draft = drafts.get(props.form.id)
  drafts.delete(props.form.id)

  const [tabHover, setTabHover] = createSignal<number | "confirm" | null>(null)
  const [reviewContentHeight, setReviewContentHeight] = createSignal(0)
  const [store, setStore] = createStore<FormDraft>(
    draft ?? {
      tab: 0,
      answers: initial.answers,
      custom: initial.custom,
      externalReady: {},
      selected: formSelected(configuredFields[0], configuredFields[0]?.default),
      editing: false,
      error: "",
    },
  )

  let textarea: TextareaRenderable | undefined
  const [inputTarget, setInputTarget] = createSignal<TextareaRenderable>()
  let review: ScrollBoxRenderable | undefined

  const message = createMemo(() => {
    const value = props.form.metadata?.["message"]
    return typeof value === "string" ? value : undefined
  })
  const fields = createMemo(() => {
    const answers: Record<string, FormValue | undefined> = {}
    return props.form.fields.filter((field) => {
      if (field.type === "external") return true
      const active = (field.when ?? []).every((when) => {
        const value = answers[when.key]
        if (value === undefined) return false
        const hit = Array.isArray(value) ? value.some((item) => item === when.value) : value === when.value
        return when.op === "eq" ? hit : !hit
      })
      if (active) answers[field.key] = store.answers[field.key]
      return active
    })
  })
  const single = createMemo(() => {
    const list = fields()
    if (list.length !== 1) return false
    const field = list[0]
    if (field.type === "external") return false
    return field.type === "boolean" || (field.type === "string" && field.options !== undefined)
  })
  const tabs = createMemo(() => (single() ? 1 : fields().length + 1))
  const cleanText = (value: string | undefined) => (value ?? "").replace(/\r\n?/g, "\n")
  const stepWindow = createMemo(() => {
    const list = fields()
    const total = list.length
    if (single() || total === 0)
      return {
        start: 0,
        end: total,
        hasLeft: false,
        hasRight: false,
        items: [] as { item: FormField; index: number; label: string }[],
      }
    const avail = Math.max(24, dimensions().width - 18)
    const labelOf = (item: FormField, idx: number) =>
      `[${idx + 1}/${total} ${truncate(cleanText(formLabel(item)), 12)}]`
    const widths = list.map((item, idx) => stringWidth(labelOf(item, idx)) + 2)
    const focus = Math.min(Math.max(0, store.tab), total - 1)
    let start = focus
    let end = focus + 1
    let used = widths[focus] ?? 0
    while (true) {
      let expanded = false
      const leftReserve = start > 0 ? 2 : 0
      const rightReserve = end < total ? 2 : 0
      if (end < total && used + (widths[end] ?? 0) + leftReserve + rightReserve <= avail) {
        used += widths[end] ?? 0
        end++
        expanded = true
      }
      const leftReserve2 = start > 0 ? 2 : 0
      const rightReserve2 = end < total ? 2 : 0
      if (start > 0 && used + (widths[start - 1] ?? 0) + leftReserve2 + rightReserve2 <= avail) {
        used += widths[start - 1] ?? 0
        start--
        expanded = true
      }
      if (!expanded) break
    }
    return {
      start,
      end,
      hasLeft: start > 0,
      hasRight: end < total,
      items: list.slice(start, end).map((item, offset) => ({
        item,
        index: start + offset,
        label: labelOf(item, start + offset),
      })),
    }
  })
  const completed = (item: FormField) => {
    const value = store.answers[item.key]
    if (value === undefined) return false
    if (item.type === "external") return value === true
    return formValidateValue(item, value) === undefined
  }
  const answered = createMemo(() => fields().filter(completed).length)
  const field = createMemo(() => fields()[store.tab])
  const answerField = createMemo(() => {
    const current = field()
    return current && isFormAnswerField(current) ? current : undefined
  })
  const externalField = createMemo(() => {
    const current = field()
    return current?.type === "external" ? current : undefined
  })
  const confirm = createMemo(() => !single() && store.tab >= fields().length)
  const reviewMaxHeight = createMemo(() => Math.max(3, dimensions().height - 14))
  const configuredRows = createMemo(() => {
    const current = answerField()
    return current ? formRows(current) : []
  })
  const rows = createMemo(() => {
    const current = answerField()
    if (!current) return []
    const configured = configuredRows()
    const value = store.answers[current.key]
    if (current.type !== "multiselect" || !Array.isArray(value)) return configured
    const known = new Set(configured.map((row) => row.value))
    return [
      ...configured,
      ...value
        .filter((item) => !known.has(item) && item !== store.custom[current.key])
        .map((item) => ({ value: item, label: item, description: undefined })),
    ]
  })
  const textual = createMemo(() => {
    if (confirm()) return false
    return formTextual(answerField())
  })
  const custom = createMemo(() => {
    return formCustom(answerField())
  })
  const multi = createMemo(() => answerField()?.type === "multiselect")
  const placeholder = createMemo(() => {
    const current = answerField()
    if (current?.type === "string") {
      if (current.placeholder) return current.placeholder
      if (current.format === "email") return "输入邮箱地址"
      if (current.format === "uri") return "输入网址链接"
      if (current.format === "date") return "YYYY-MM-DD"
      if (current.format === "date-time") return "YYYY-MM-DDTHH:MM:SSZ"
    }
    if (current?.type === "number" || current?.type === "integer") {
      const minimum = typeof current.minimum === "number" ? current.minimum : undefined
      const maximum = typeof current.maximum === "number" ? current.maximum : undefined
      if (minimum !== undefined && maximum !== undefined) return `${minimum}-${maximum}`
      if (minimum !== undefined) return `不少于 ${minimum}`
      if (maximum !== undefined) return `不超过 ${maximum}`
    }
    return "请输入回答"
  })
  const other = createMemo(() => custom() && store.selected === rows().length)
  const input = createMemo(() => store.custom[answerField()?.key ?? ""] ?? "")
  const customPicked = createMemo(() => {
    const value = input()
    if (!value) return false
    const answer = store.answers[answerField()?.key ?? ""]
    if (Array.isArray(answer)) return answer.includes(value)
    return answer === value
  })
  const customChecked = createMemo(() => customPicked() || (multi() && other() && store.editing))
  const actionLabel = createMemo(() => {
    if (confirm()) return "提交"
    const external = externalField()
    if (external) {
      if (store.answers[external.key] === true) return "继续"
      return store.externalReady[external.key] ? "已完成" : "打开链接"
    }
    if (multi()) {
      if (other() && store.editing) return "完成"
      if (other() && !input()) return "编辑"
      return "勾选"
    }
    if (single()) return "提交"
    return "确认"
  })

  onCleanup(() => {
    const pending = data.session.form
      .list(props.form.sessionID, props.form.location)
      ?.some((item) => item.id === props.form.id)
    if (!pending) return
    const current = answerField()
    const snapshot = unwrap(store)
    drafts.set(props.form.id, {
      ...snapshot,
      custom:
        current && textarea && !textarea.isDestroyed
          ? { ...snapshot.custom, [current.key]: textarea.plainText }
          : snapshot.custom,
    })
  })

  createEffect(() => {
    const target = inputTarget()
    if (!target || target.isDestroyed) return
    if (!active()) {
      target.blur()
      target.focusable = false
      return
    }
    target.focusable = true
    target.focus()
  })

  onCleanup(
    keymap.intercept("key", ({ event, consume }) => {
      if (!active()) return
      if (textual() || !other() || (store.editing && renderer.currentFocusedEditor === textarea)) return
      if (event.ctrl || event.meta || event.option || event.super || event.hyper) return
      if ((!store.editing && event.sequence === " ") || !/^[^\p{C}\p{Zl}\p{Zp}]$/u.test(event.sequence)) return
      const current = answerField()
      if (!current) return
      updateCustom(current, input() + event.sequence)
      if (!store.editing) setStore("editing", true)
      consume()
    }),
  )

  function answer(key: string, value: FormValue | undefined) {
    const field = fields().find((item) => item.key === key)
    setStore(
      "answers",
      key,
      Array.isArray(value) && value.length === 0 && field?.type === "multiselect" && !field.required
        ? undefined
        : value,
    )
    setStore("error", "")
  }

  function reply(answer: FormAnswer) {
    void data.session.form
      .reply({ sessionID: props.form.sessionID, formID: props.form.id, answer }, props.form.location)
      .catch(showError)
  }

  function replySingle(field: FormAnswerField, value: FormValue) {
    reply({ [field.key]: value })
  }

  function pick(value: FormValue, customValue?: string) {
    const current = answerField()
    if (!current) return
    const invalid = formValidateValue(current, value)
    if (invalid) {
      setStore("error", invalid)
      return
    }
    answer(current.key, value)
    if (customValue !== undefined) setStore("custom", current.key, customValue)
    if (single()) {
      replySingle(current, value)
      return
    }
    selectTab(store.tab + 1)
  }

  function toggle(value: string) {
    const current = answerField()
    if (!current) return
    answer(current.key, formToggleMultiselect(store.answers[current.key], value))
  }

  function updateCustom(current: FormAnswerField, value: string) {
    const previous = store.custom[current.key]
    if (previous === value) return
    setStore("custom", current.key, value)
    answer(
      current.key,
      current.type === "multiselect"
        ? formSetMultiselectCustom(store.answers[current.key], previous, value)
        : value || undefined,
    )
  }

  function selectTab(index: number) {
    const next = fields()[index]
    setStore("tab", index)
    setStore("selected", next && isFormAnswerField(next) ? formSelected(next, store.answers[next.key]) : 0)
    setStore("editing", false)
    setStore("error", "")
  }

  function selectOption() {
    if (other()) {
      if (!multi()) {
        setStore("editing", true)
        return
      }
      const value = input()
      if (value && customPicked()) {
        toggle(value)
        return
      }
      setStore("editing", true)
      return
    }
    const row = rows()[store.selected]
    if (!row) return
    if (multi()) {
      toggle(String(row.value))
      return
    }
    pick(row.value)
  }

  function pasteCustom(value: string) {
    const current = answerField()
    if (!current || textual() || !custom() || confirm()) return false
    setStore("selected", rows().length)
    updateCustom(current, input() + value)
    setStore("editing", true)
    return true
  }

  usePaste((event) => {
    if (!active()) return
    const value = stripAnsiSequences(decodePasteBytes(event.bytes)).replace(/\r\n?/g, "\n")
    if (store.editing && renderer.currentFocusedEditor === textarea) {
      textarea.insertText(value)
      event.preventDefault()
      return
    }
    if (!pasteCustom(value)) return
    event.preventDefault()
  })

  function pasteClipboard() {
    return clipboard
      .read()
      .then((content) => {
        if (!active() || content?.mime !== "text/plain") return
        const value = stripAnsiSequences(content.data).replace(/\r\n?/g, "\n")
        if (store.editing || textual()) {
          textarea?.insertText(value)
          return
        }
        pasteCustom(value)
      })
      .catch(toast.error)
  }

  function commitInput(text: string) {
    const current = answerField()
    if (!current) return false
    const isTextual = textual()
    const isMulti = multi()
    if (!text) {
      const value =
        !isTextual && isMulti
          ? formSetMultiselectCustom(store.answers[current.key], store.custom[current.key], "")
          : undefined
      if (isTextual || !isMulti) {
        const invalid = formValidateValue(current, value)
        if (invalid) {
          setStore("error", invalid)
          return false
        }
      }
      answer(current.key, value)
      setStore("custom", current.key, "")
      setStore("editing", false)
      return true
    }

    if (isTextual && (current.type === "number" || current.type === "integer")) {
      const value = Number(text)
      const invalid = formValidateValue(current, value)
      if (invalid) {
        setStore("error", invalid)
        return false
      }
      answer(current.key, value)
    }

    if (isTextual && current.type === "string") {
      const invalid = formValidateValue(current, text)
      if (invalid) {
        setStore("error", invalid)
        return false
      }
      answer(current.key, text)
    }

    if (!isTextual && isMulti) {
      answer(current.key, formSetMultiselectCustom(store.answers[current.key], store.custom[current.key], text))
    }

    if (!isTextual && !isMulti) {
      const invalid = formValidateValue(current, text)
      if (invalid) {
        setStore("error", invalid)
        return false
      }
      answer(current.key, text)
    }

    const configured = current.type === "string" && current.options?.some((option) => option.value === text)
    setStore("custom", current.key, configured ? "" : text)
    setStore("editing", false)
    return true
  }

  function submitInput(text: string, direction: 1 | -1 = 1) {
    if (!commitInput(text)) {
      if (direction === -1) selectTab((store.tab + direction + tabs()) % tabs())
      return
    }
    if (!single()) selectTab((store.tab + direction + tabs()) % tabs())
  }

  function selectTabFromMouse(target?: FormField) {
    const targetIndex = () => {
      const index = target ? fields().findIndex((field) => field === target) : fields().length
      return index === -1 ? fields().length : index
    }
    const move = () => selectTab(targetIndex())
    if (!textual() && !store.editing) {
      move()
      return
    }
    if (!commitInput(textarea?.plainText?.trim() ?? "")) {
      if (targetIndex() < store.tab) move()
      return
    }
    move()
  }

  function cancel() {
    void data.session.form
      .cancel({ sessionID: props.form.sessionID, formID: props.form.id }, props.form.location)
      .catch(showError)
  }

  function showError(error: unknown) {
    setStore("error", errorMessage(error))
  }

  function openExternal() {
    const current = externalField()
    if (!current) return
    setStore("error", "")
    void openUrl(current.url)
      .then(() => setStore("externalReady", { ...store.externalReady, [current.key]: true }))
      .catch(() => setStore("error", "无法自动打开浏览器，请复制链接手动访问后确认。"))
  }

  function copyExternal() {
    const current = externalField()
    if (!current) return
    void clipboard
      .write(current.url)
      .then(() => {
        setStore("externalReady", { ...store.externalReady, [current.key]: true })
        toast.show({ message: "已复制链接到剪贴板", variant: "info" })
      })
      .catch(toast.error)
  }

  function acknowledgeExternal() {
    const current = externalField()
    if (!current) return
    if (store.answers[current.key] === true) {
      selectTab(store.tab + 1)
      return
    }
    if (!store.externalReady[current.key]) {
      openExternal()
      return
    }
    answer(current.key, true)
    selectTab(store.tab + 1)
  }

  function submit() {
    const unacknowledged = fields().find((field) => field.type === "external" && store.answers[field.key] !== true)
    if (unacknowledged) {
      setStore("error", `请先完成并确认外部操作：${formLabel(unacknowledged)}`)
      return
    }
    const invalid = fields()
      .filter(isFormAnswerField)
      .find((field) => formValidateValue(field, store.answers[field.key]))
    if (invalid) {
      setStore("error", formValidateValue(invalid, store.answers[invalid.key]) ?? "输入内容无效")
      return
    }
    reply(
      Object.fromEntries(
        fields().flatMap((field) => {
          const value = store.answers[field.key]
          return value === undefined ? [] : [[field.key, value] as const]
        }),
      ),
    )
  }

  onMount(() => onCleanup(keymap.mode.push(FORM_MODE, () => dialog.stack.length === 0)))

  Keymap.createLayer(() => ({
    mode: FORM_MODE,
    enabled: !confirm() && answerField() !== undefined,
    commands: [
      {
        id: "prompt.paste",
        title: "从剪贴板粘贴",
        group: "表单",
        run: (_input, event) => {
          event?.preventDefault()
          event?.stopPropagation()
          return pasteClipboard()
        },
      },
    ],
  }))

  Keymap.createLayer(() => ({
    mode: FORM_MODE,
    priority: 1,
    enabled: (store.editing || textual()) && !confirm(),
    commands: [
      {
        id: "prompt.clear",
        title: "清空当前输入",
        group: "表单",
        run() {
          const text = textarea?.plainText ?? ""
          if (!text) {
            if (textual()) {
              cancel()
              return
            }
            setStore("editing", false)
            return
          }
          textarea?.setText("")
        },
      },
      {
        bind: "escape",
        title: textual() ? "取消表单" : "退出编辑",
        group: "表单",
        run: () => {
          if (textual()) {
            cancel()
            return
          }
          setStore("editing", false)
        },
      },
      {
        bind: "tab",
        title: "下一字段",
        group: "表单",
        run: () => {
          const text = textarea?.plainText?.trim() ?? ""
          submitInput(text)
        },
      },
      {
        bind: "shift+tab",
        title: "上一字段",
        group: "表单",
        run: () => {
          const text = textarea?.plainText?.trim() ?? ""
          submitInput(text, -1)
        },
      },
      {
        bind: "up",
        title: "退出自定义输入",
        group: "表单",
        run: () => {
          if (textual() || !textarea || textarea.isDestroyed || store.selected === 0) return false
          if (textarea.scrollY + textarea.visualCursor.visualRow > 0) return false
          setStore("editing", false)
          setStore("selected", store.selected - 1)
        },
      },
      {
        bind: "return",
        title: "确认输入内容",
        group: "表单",
        run: () => {
          const text = textarea?.plainText?.trim() ?? ""
          const current = answerField()
          if (!current) return
          if (textual()) {
            submitInput(text)
            return
          }
          const wasMulti = multi()
          if (!commitInput(text) || wasMulti || !text) return
          if (single()) {
            replySingle(current, text)
            return
          }
          selectTab(store.tab + 1)
        },
      },
    ],
  }))

  Keymap.createLayer(() => {
    const total = rows().length + (custom() ? 1 : 0)
    const max = Math.min(total, 9)
    const external = externalField()

    return {
      mode: FORM_MODE,
      enabled: !store.editing && !textual(),
      commands: [
        {
          id: "app.exit",
          title: "取消表单",
          group: "表单",
          run: cancel,
        },
        {
          bind: "left",
          title: "上一字段",
          group: "表单",
          run: () => selectTab((store.tab - 1 + tabs()) % tabs()),
        },
        {
          bind: "h",
          title: "上一字段",
          group: "表单",
          run: () => selectTab((store.tab - 1 + tabs()) % tabs()),
        },
        { bind: "right", title: "下一字段", group: "表单", run: () => selectTab((store.tab + 1) % tabs()) },
        { bind: "l", title: "下一字段", group: "表单", run: () => selectTab((store.tab + 1) % tabs()) },
        {
          bind: "tab",
          title: "下一字段",
          group: "表单",
          run: () => selectTab((store.tab + 1) % tabs()),
        },
        {
          bind: "shift+tab",
          title: "上一字段",
          group: "表单",
          run: () => selectTab((store.tab - 1 + tabs()) % tabs()),
        },
        ...(messageOverflows() || (confirm() && fields().length > bodyMaxHeight())
          ? [
              {
                bind: "pageup",
                title: "向上翻页",
                group: "表单",
                run: () => scrollBodyBy(-Math.max(4, Math.floor(bodyMaxHeight() / 2))),
              },
              {
                bind: "pagedown",
                title: "向下翻页",
                group: "表单",
                run: () => scrollBodyBy(Math.max(4, Math.floor(bodyMaxHeight() / 2))),
              },
              {
                bind: "ctrl+u",
                title: "向上半页滚动",
                group: "表单",
                run: () => scrollBodyBy(-Math.max(3, Math.floor(bodyMaxHeight() / 2))),
              },
              {
                bind: "ctrl+d",
                title: "向下半页滚动",
                group: "表单",
                run: () => scrollBodyBy(Math.max(3, Math.floor(bodyMaxHeight() / 2))),
              },
            ]
          : []),
        ...(external
          ? [
              {
                bind: "return",
                title:
                  store.answers[external.key] === true
                    ? "继续"
                    : store.externalReady[external.key]
                      ? "确认完成"
                      : "打开链接",
                group: "表单",
                run: acknowledgeExternal,
              },
              { bind: "c", title: "复制链接", group: "表单", run: copyExternal },
              { bind: "escape", title: "取消表单", group: "表单", run: cancel },
            ]
          : confirm()
            ? [
                {
                  bind: "return",
                  title: "提交表单",
                  group: "表单",
                  run: submit,
                },
                {
                  bind: "escape",
                  title: "取消表单",
                  group: "表单",
                  run: cancel,
                },
                { bind: "up", title: "向上滚动汇总", group: "表单", run: () => review?.scrollBy(-1) },
                { bind: "k", title: "向上滚动汇总", group: "表单", run: () => review?.scrollBy(-1) },
                { bind: "down", title: "向下滚动汇总", group: "表单", run: () => review?.scrollBy(1) },
                { bind: "j", title: "向下滚动汇总", group: "表单", run: () => review?.scrollBy(1) },
              ]
            : [
                ...Array.from({ length: max }, (_, index) => ({
                  bind: String(index + 1),
                  title: `选择第 ${index + 1} 项`,
                  group: "表单",
                  run: () => {
                    setStore("selected", index)
                    selectOption()
                  },
                })),
                {
                  bind: "up",
                  title: "上一选项",
                  group: "表单",
                  run: () => setStore("selected", (store.selected - 1 + total) % total),
                },
                {
                  bind: "k",
                  title: "上一选项",
                  group: "表单",
                  run: () => setStore("selected", (store.selected - 1 + total) % total),
                },
                {
                  bind: "down",
                  title: "下一选项",
                  group: "表单",
                  run: () => setStore("selected", (store.selected + 1) % total),
                },
                {
                  bind: "j",
                  title: "下一选项",
                  group: "表单",
                  run: () => setStore("selected", (store.selected + 1) % total),
                },
                { bind: "return", title: "确认选项", group: "表单", run: () => selectOption() },
                ...(multi()
                  ? [{ bind: "space", title: "切换勾选", group: "表单", run: () => selectOption() }]
                  : []),
                {
                  bind: "escape",
                  title: "取消表单",
                  group: "表单",
                  run: cancel,
                },
              ]),
      ],
    }
  })

  let bodyScroll: ScrollBoxRenderable | undefined
  const bodyMaxHeight = createMemo(() => Math.max(6, Math.floor(dimensions().height * 0.42)))
  const messageLines = createMemo(() => (message() ?? "").split(/\r?\n/))
  const messageOverflows = createMemo(() => messageLines().length > bodyMaxHeight())
  const scrollBodyBy = (delta: number) => {
    const target = confirm() ? review : bodyScroll
    if (!target) {
      if (delta < 0) props.onPageUp?.()
      else if (delta > 0) props.onPageDown?.()
      return
    }
    const maxScroll = Math.max(0, (target.scrollHeight ?? 0) - (target.viewport?.height ?? target.height ?? 0))
    const currentTop = target.scrollTop ?? 0
    if (delta < 0 && currentTop <= 0 && props.onPageUp) {
      props.onPageUp()
      return
    }
    if (delta > 0 && currentTop >= maxScroll && props.onPageDown) {
      props.onPageDown()
      return
    }
    target.scrollBy(delta)
  }

  return (
    <box
      backgroundColor={theme.background.raised.base}
      border={["left"]}
      borderColor={theme.background.action.primary.focused}
      customBorderChars={SplitBorder.customBorderChars}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1}>
        <box flexDirection="row" justifyContent="space-between" gap={2} paddingLeft={1} flexShrink={0}>
          <text fg={theme.text.muted} wrapMode="none" truncate>
            {localizeFormTitle(props.form.title)}
          </text>
          <Show when={messageOverflows()}>
            <text fg={theme.text.muted} wrapMode="none" flexShrink={0}>
              PgUp/PgDn · Ctrl+U/D 滚动计划全文
            </text>
          </Show>
        </box>
        <Show when={message()}>
          <scrollbox
            ref={(r: ScrollBoxRenderable) => (bodyScroll = r)}
            maxHeight={bodyMaxHeight()}
            scrollbarOptions={{ visible: true }}
            flexShrink={1}
            paddingLeft={1}
          >
            <text fg={theme.text.base}>{message()}</text>
          </scrollbox>
        </Show>
        <Show when={!single() && fields().length > 0}>
          <box flexDirection="row" alignItems="center" height={1} paddingLeft={1} gap={1} flexShrink={0}>
            <Show when={stepWindow().hasLeft}>
              <text fg={theme.text.muted} wrapMode="none" flexShrink={0}>
                ‹
              </text>
            </Show>
            <box flexDirection="row" alignItems="center" gap={1} flexGrow={1} flexShrink={1} minWidth={0} height={1}>
              <For each={stepWindow().items}>
                {(entry) => {
                  const isTab = () => entry.index === store.tab
                  const color = () =>
                    isTab()
                      ? theme.text.base
                      : tabHover() === entry.index
                        ? theme.text.formfield.focused
                        : theme.text.muted
                  return (
                    <box
                      height={1}
                      flexShrink={0}
                      backgroundColor={theme.background.raised.base}
                      onMouseOver={() => setTabHover(entry.index)}
                      onMouseOut={() => setTabHover(null)}
                      onMouseUp={(event) => {
                        event.stopPropagation()
                        if (renderer.getSelection()?.getSelectedText()) return
                        selectTabFromMouse(entry.item)
                      }}
                    >
                      <text fg={color()} wrapMode="none" attributes={isTab() ? TextAttributes.BOLD : undefined}>
                        {entry.label}
                      </text>
                    </box>
                  )
                }}
              </For>
            </box>
            <Show when={stepWindow().hasRight}>
              <text fg={theme.text.muted} wrapMode="none" flexShrink={0}>
                ›
              </text>
            </Show>
            <box
              height={1}
              flexShrink={0}
              backgroundColor={theme.background.raised.base}
              onMouseOver={() => setTabHover("confirm")}
              onMouseOut={() => setTabHover(null)}
              onMouseUp={(event) => {
                event.stopPropagation()
                if (renderer.getSelection()?.getSelectedText()) return
                selectTabFromMouse()
              }}
            >
              <text
                wrapMode="none"
                fg={
                  confirm()
                    ? theme.text.base
                    : tabHover() === "confirm"
                      ? theme.text.formfield.focused
                      : theme.text.muted
                }
                attributes={confirm() ? TextAttributes.BOLD : undefined}
              >
                {`[提交 ${answered()}/${fields().length}]`}
              </text>
            </box>
          </box>
        </Show>

        <Show when={!confirm() && externalField()}>
          {(external) => (
            <box paddingLeft={1} gap={1}>
              <Show when={external().title}>
                <text fg={theme.text.base}>{external().title}</text>
              </Show>
              <Show when={external().description}>
                <text fg={theme.text.muted}>{external().description}</text>
              </Show>
              <text
                fg={theme.text.action.primary.base}
                onMouseUp={() => {
                  if (renderer.getSelection()?.getSelectedText()) return
                  openExternal()
                }}
              >
                {external().url}
              </text>
              <text
                fg={store.answers[external().key] === true ? theme.text.feedback.success.base : theme.text.muted}
              >
                {store.answers[external().key] === true
                  ? "✓ 已确认完成"
                  : store.externalReady[external().key]
                    ? "完成外部操作后，按 Enter 确认继续。"
                    : "请打开或复制上方链接，完成操作后确认。"}
              </text>
            </box>
          )}
        </Show>

        <Show when={!confirm() && answerField()}>
          <box paddingLeft={1} gap={1}>
            <scrollbox maxHeight={8} scrollbarOptions={{ visible: true }} flexShrink={0}>
              <text fg={theme.text.base} wrapMode="word">
                {cleanText(answerField()!.description ?? formLabel(answerField()!))}
              </text>
            </scrollbox>
            <Show when={textual() ? answerField()!.key : undefined} keyed>
              <box paddingLeft={1}>
                <textarea
                  cursorStyle={cursorStyle()}
                  ref={(val: TextareaRenderable) => {
                    textarea = val
                    val.traits = { status: "ANSWER" }
                    queueMicrotask(() => {
                      if (val.isDestroyed) return
                      val.gotoLineEnd()
                      setInputTarget(val)
                    })
                  }}
                  initialValue={
                    input() || formDisplayValue(answerField()!, store.answers[answerField()!.key], "（无）")
                  }
                  placeholder={placeholder()}
                  placeholderColor={theme.text.muted}
                  minHeight={1}
                  maxHeight={6}
                  textColor={theme.text.base}
                  focusedTextColor={theme.text.base}
                  cursorColor={theme.text.base}
                />
              </box>
            </Show>
            <Show when={!textual()}>
              <box>
                <For each={rows()}>
                  {(row, i) => {
                    const active = () => i() === store.selected
                    const picked = () => {
                      const value = store.answers[answerField()?.key ?? ""]
                      if (Array.isArray(value)) return value.includes(String(row.value))
                      return value === row.value
                    }
                    return (
                      <box
                        onMouseMove={() => setStore("selected", i())}
                        onMouseDown={() => setStore("selected", i())}
                        onMouseUp={() => {
                          if (renderer.getSelection()?.getSelectedText()) return
                          selectOption()
                        }}
                      >
                        <box flexDirection="row">
                          <box
                            backgroundColor={theme.background.raised.base}
                            paddingRight={1}
                          >
                            <text
                              fg={active() ? theme.text.formfield.focused : theme.text.muted}
                            >{`${i() + 1}.`}</text>
                          </box>
                          <box
                            backgroundColor={theme.background.raised.base}
                            flexDirection="row"
                          >
                            <Show when={multi()}>
                              <text
                                width={4}
                                flexShrink={0}
                                fg={
                                  active()
                                    ? theme.text.formfield.focused
                                    : picked()
                                      ? theme.text.formfield.selected
                                      : theme.text.muted
                                }
                              >
                                [{picked() ? "✓" : " "}]
                              </text>
                            </Show>
                            <text fg={active() ? theme.text.formfield.focused : theme.text.formfield.base}>
                              {localizeOptionLabel(row.label)}
                            </text>
                          </box>
                          <Show when={!multi()}>
                            <text fg={theme.text.formfield.selected}>{picked() ? " ✓" : ""}</text>
                          </Show>
                        </box>
                        <Show when={row.description}>
                          <box paddingLeft={multi() ? 7 : 3}>
                            <text fg={theme.text.muted}>{row.description}</text>
                          </box>
                        </Show>
                      </box>
                    )
                  }}
                </For>
                <Show when={custom()}>
                  <box
                    onMouseMove={() => setStore("selected", rows().length)}
                    onMouseDown={() => setStore("selected", rows().length)}
                    onMouseUp={() => {
                      if (renderer.getSelection()?.getSelectedText()) return
                      selectOption()
                    }}
                  >
                    <box flexDirection="row">
                      <box
                        backgroundColor={theme.background.raised.base}
                        paddingRight={1}
                      >
                        <text fg={other() ? theme.text.formfield.focused : theme.text.muted}>
                          {`${rows().length + 1}.`}
                        </text>
                      </box>
                      <box
                        flexDirection="row"
                        flexGrow={1}
                        backgroundColor={theme.background.raised.base}
                      >
                        <Show when={multi()}>
                          <text
                            width={4}
                            flexShrink={0}
                            fg={
                              other()
                                ? theme.text.formfield.focused
                                : customChecked()
                                  ? theme.text.formfield.selected
                                  : theme.text.muted
                            }
                          >
                            [{customChecked() ? "✓" : " "}]
                          </text>
                        </Show>
                        <Show
                          when={store.editing}
                          fallback={
                            <>
                              <text fg={other() ? theme.text.formfield.focused : theme.text.formfield.base}>
                                {input() || "自定义输入…"}
                              </text>
                              <Show when={!multi() && customPicked()}>
                                <text fg={theme.text.formfield.selected}>✓</text>
                              </Show>
                            </>
                          }
                        >
                          <textarea
                            flexGrow={1}
                            cursorStyle={cursorStyle()}
                            ref={(val: TextareaRenderable) => {
                              textarea = val
                              val.traits = { status: "ANSWER" }
                              queueMicrotask(() => {
                                if (val.isDestroyed) return
                                val.setText(input())
                                val.gotoLineEnd()
                                setInputTarget(val)
                              })
                            }}
                            initialValue={input()}
                            placeholder="自定义输入…"
                            placeholderColor={theme.text.muted}
                            minHeight={1}
                            maxHeight={6}
                            textColor={theme.text.formfield.focused}
                            focusedTextColor={theme.text.formfield.focused}
                            cursorColor={theme.text.formfield.focused}
                            onContentChange={(value) => {
                              const current = answerField()
                              if (!current || !textarea || textarea.isDestroyed) return
                              updateCustom(current, typeof value === "string" ? value : textarea.plainText)
                            }}
                          />
                        </Show>
                      </box>
                    </box>
                  </box>
                </Show>
              </box>
            </Show>
          </box>
        </Show>

        <Show when={confirm()}>
          <scrollbox
            maxHeight={reviewMaxHeight()}
            contentOptions={{ minHeight: 0 }}
            scrollbarOptions={{ visible: false }}
            ref={(r: ScrollBoxRenderable) => (review = r)}
          >
            <box
              onSizeChange={function (this: BoxRenderable) {
                setReviewContentHeight(this.height)
              }}
            >
              <For each={fields()}>
                {(item) => {
                  if (item.type === "external") {
                    const acknowledged = () => store.answers[item.key] === true
                    return (
                      <box paddingLeft={1}>
                        <text>
                          <span style={{ fg: theme.text.muted }}>{truncate(formLabel(item), 40)}：</span>{" "}
                          <span
                            style={{
                              fg: acknowledged()
                                ? theme.text.feedback.success.base
                                : theme.text.feedback.error.base,
                            }}
                          >
                            {acknowledged() ? "已确认" : "（需确认）"}
                          </span>
                        </text>
                      </box>
                    )
                  }
                  const value = () => localizeOptionLabel(formDisplayValue(item, store.answers[item.key], "（无）"))
                  const answered = () => store.answers[item.key] !== undefined
                  const missing = () => !answered() && item.required === true
                  const invalid = () => formValidateValue(item, store.answers[item.key])
                  return (
                    <box paddingLeft={1}>
                      <text>
                        <span style={{ fg: theme.text.muted }}>{truncate(formLabel(item), 40)}：</span>{" "}
                        <span
                          style={{
                            fg:
                              invalid() || missing()
                                ? theme.text.feedback.error.base
                                : answered()
                                  ? theme.text.base
                                  : theme.text.muted,
                          }}
                        >
                          {invalid() ?? (answered() ? value() : missing() ? "（必填）" : "（未填写）")}
                        </span>
                      </text>
                    </box>
                  )
                }}
              </For>
            </box>
          </scrollbox>
        </Show>
      </box>
      <box
        flexDirection="row"
        flexShrink={0}
        height={1}
        gap={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        justifyContent="space-between"
      >
        <box flexDirection="row" gap={2} flexShrink={0} height={1}>
          <Show when={!single()}>
            <box
              flexShrink={0}
              height={1}
              onMouseUp={(event) => {
                event.stopPropagation()
                if (renderer.getSelection()?.getSelectedText()) return
                const prevIdx = (store.tab - 1 + tabs()) % tabs()
                selectTab(prevIdx)
              }}
            >
              <text fg={theme.text.muted} wrapMode="none">
                [← 上一题]
              </text>
            </box>
            <box
              flexShrink={0}
              height={1}
              onMouseUp={(event) => {
                event.stopPropagation()
                if (renderer.getSelection()?.getSelectedText()) return
                const nextIdx = (store.tab + 1) % tabs()
                selectTab(nextIdx)
              }}
            >
              <text fg={theme.text.muted} wrapMode="none">
                [下一题 →]
              </text>
            </box>
            <box
              flexShrink={0}
              height={1}
              onMouseUp={(event) => {
                event.stopPropagation()
                if (renderer.getSelection()?.getSelectedText()) return
                submit()
              }}
            >
              <text fg={theme.text.action.primary.base} wrapMode="none">
                {`[提交全部 (已答 ${answered()}/${fields().length})]`}
              </text>
            </box>
          </Show>
          <Show when={single()}>
            <box
              flexShrink={0}
              height={1}
              onMouseUp={(event) => {
                event.stopPropagation()
                if (renderer.getSelection()?.getSelectedText()) return
                if (confirm()) submit()
                if (externalField()) acknowledgeExternal()
              }}
            >
              <text fg={theme.text.base} wrapMode="none">
                enter <span style={{ fg: theme.text.muted }}>{actionLabel()}</span>
              </text>
            </box>
          </Show>
          <Show when={externalField()}>
            <box
              flexShrink={0}
              height={1}
              onMouseUp={(event) => {
                event.stopPropagation()
                copyExternal()
              }}
            >
              <text fg={theme.text.base} wrapMode="none">
                c <span style={{ fg: theme.text.muted }}>复制</span>
              </text>
            </box>
          </Show>
          <box
            flexShrink={0}
            height={1}
            onMouseUp={(event) => {
              event.stopPropagation()
              cancel()
            }}
          >
            <text fg={theme.text.base} wrapMode="none">
              esc <span style={{ fg: theme.text.muted }}>{store.editing && !textual() ? "关闭" : "取消"}</span>
            </text>
          </box>
        </box>
        <Show when={store.error}>
          <text fg={theme.text.feedback.error.base} wrapMode="none" truncate>
            {store.error}
          </text>
        </Show>
      </box>
    </box>
  )
}
