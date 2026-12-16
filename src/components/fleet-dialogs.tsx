/**
 * Single-surface OpenCode modals for Account & Credentials (progressive guided
 * local browser & remote SSH 3-step sign-in walkthroughs with lossless wrapped
 * authorization URLs and inline ready-to-paste callback capture), Multi-Provider
 * API Keys, Third-Party OAuth, Connectors, Plugins / Market / Live Schemastery Settings,
 * Goals/Todos/Subagents/Team/Jobs & Workflows/Schedules, and `ModalOverlayHost`.
 */
import { TextAttributes, type KeyEvent, type PasteEvent } from '@opentui/core'
import { useKeyboard, usePaste, type JSX } from '@opentui/solid'
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js'
import { coerceFieldInputValue } from '../bridge/adaptive-schema.ts'
import { wrapFixedWidthLines } from '../theme/opencode-theme.ts'
import type {
  AccountStateSnapshot,
  ActiveDialogKind,
  AdaptiveFormField,
  BackgroundJobRow,
  ConnectorAccountRow,
  CordisTuiBridge,
  GoalSummaryView,
  PluginConfigFormEntry,
  PluginMarketRow,
  SemanticThemePalette,
  SignInAttemptSnapshot,
  TeamTaskRow,
  UiLocale,
  WorkflowRunRow,
} from '../types.ts'
import {
  CoreModalSwitch,
  ModalDetailCaption,
  ModalFilterInput,
  ModalSelectableRow,
  ModalSurfaceShell,
  ModalTabStrip,
  clampModalIndex,
  computeModalRowInnerCols,
  consumeModalKey,
  formatListPositionIndicator,
  isModalEnterKey,
  localizeGoalPhase,
  sliceModalWindow,
  stepListIndexWithMomentum,
  type ModalFooterActionsConfig,
} from './dialogs.tsx'

const IGNORED_PRINTABLE_KEY_NAMES = new Set([
  'up',
  'down',
  'left',
  'right',
  'pageup',
  'pagedown',
  'home',
  'end',
  'tab',
  'escape',
  'return',
  'enter',
  'kpenter',
  'linefeed',
  'backspace',
  'delete',
])

function isPrintableKeySequence(evt: KeyEvent): boolean {
  return (
    !evt.ctrl
    && !evt.meta
    && !evt.option
    && !IGNORED_PRINTABLE_KEY_NAMES.has((evt.name ?? '').toLowerCase())
    && typeof evt.sequence === 'string'
    && evt.sequence.length > 0
    && !/^[\x00-\x1f\x7f]/.test(evt.sequence)
  )
}

function looksLikeCallbackUrlStart(raw: string): boolean {
  const trimmed = raw.trimStart()
  return /^(?:https?:\/\/|127\.|localhost(?::|\/|\?|$)|\[::1\]|\/oauth\/callback)/i.test(trimmed)
}

function maskDisplayText(raw: string, mode: 'secret' | 'oauth-callback'): string {
  if (raw.length === 0) return ''
  return mode === 'secret'
    ? '•'.repeat(Math.min(52, raw.length))
    : raw.replace(/([?&](?:code|access_token)=)[^&\s]+/gi, '$1••••••')
}

function MaskedSecretInputRow(props: {
  label: string
  placeholder: string
  mode: 'secret' | 'oauth-callback'
  focused: boolean
  palette: SemanticThemePalette
  controlledValue?: string
  captureInput?: boolean
  onSubmit: (rawValue: string) => void
  onCancel: () => void
  onChange?: () => void
}): JSX.Element {
  const [raw, setRaw] = createSignal('')
  const shouldCapture = () => props.focused && (props.captureInput ?? true)

  usePaste((evt: PasteEvent) => {
    if (!shouldCapture()) return
    const text = new TextDecoder().decode(evt.bytes).replace(/[\r\n]+/g, '')
    if (text.length > 0) {
      setRaw((prev) => prev + text)
      props.onChange?.()
    }
    evt.preventDefault()
    evt.stopPropagation()
  })

  useKeyboard((evt: KeyEvent) => {
    if (!shouldCapture()) return
    if (evt.name === 'escape') {
      setRaw('')
      props.onCancel()
      consumeModalKey(evt)
      return
    }
    if (isModalEnterKey(evt)) {
      const submitted = raw()
      setRaw('')
      props.onSubmit(submitted)
      consumeModalKey(evt)
      return
    }
    if (evt.name === 'backspace' || evt.name === 'delete') {
      setRaw((prev) => prev.slice(0, -1))
      props.onChange?.()
      consumeModalKey(evt)
      return
    }
    if (evt.ctrl && evt.name === 'u') {
      setRaw('')
      props.onChange?.()
      consumeModalKey(evt)
      return
    }
    if (isPrintableKeySequence(evt)) {
      setRaw((prev) => prev + evt.sequence)
      props.onChange?.()
      consumeModalKey(evt)
    }
  })

  const display = createMemo(() =>
    maskDisplayText(props.controlledValue !== undefined ? props.controlledValue : raw(), props.mode),
  )

  return (
    <box flexDirection="row" alignItems="center" height={1} width="100%" overflow="hidden" flexShrink={0}>
      <text width={1} flexShrink={0} fg={props.palette.fgAccent}>
        ┃
      </text>
      <box
        flexDirection="row"
        flexGrow={1}
        alignItems="center"
        gap={1}
        height={1}
        overflow="hidden"
        backgroundColor={props.palette.bgElevated}
        paddingLeft={1}
        paddingRight={1}
      >
        <text fg={props.palette.fgAccent} attributes={TextAttributes.BOLD} wrapMode="none" flexShrink={0}>
          {`${props.label}:`}
        </text>
        <text
          fg={display().length > 0 ? props.palette.fgBase : props.palette.fgSubtle}
          wrapMode="none"
          truncate={true}
          flexShrink={1}
        >
          {display().length > 0 ? display() : props.placeholder}
        </text>
      </box>
    </box>
  )
}

function humanAttemptPhaseText(phase: SignInAttemptSnapshot['phase'] | undefined, isEn: boolean): string {
  switch (phase) {
    case 'initializing':
      return isEn ? 'Generating secure sign-in link...' : '正在生成安全登录链接...'
    case 'waiting-browser':
      return isEn ? 'Waiting for browser authorization...' : '等待浏览器完成官方账号授权...'
    case 'exchanging':
    case 'committing':
      return isEn
        ? 'Authorization received, verifying and loading models...'
        : '已收到浏览器授权，正在验证并加载模型...'
    case 'succeeded':
      return isEn ? 'Official account authorization completed' : '已完成官方账号授权'
    case 'expired':
      return isEn
        ? 'Authorization link expired · press Enter to generate a new link'
        : '授权链接已过期 · 请按 Enter 重新生成授权链接'
    case 'cancelled':
      return isEn
        ? 'Sign-in cancelled · press Enter to generate a new link'
        : '本次登录已取消 · 可按 Enter 重新生成授权链接'
    case 'failed':
      return isEn
        ? 'Sign-in did not complete · press Enter to retry'
        : '登录未能完成 · 请检查提示或按 Enter 重新生成链接'
    default:
      return isEn ? 'Preparing sign-in...' : '正在准备登录流程...'
  }
}

function humanChatExportStatus(
  status: AccountStateSnapshot['chatExportStatus'] | undefined,
  isEn: boolean,
): string {
  switch (status) {
    case 'opening':
      return isEn ? 'Exporting...' : '导出中...'
    case 'opened':
      return isEn ? 'Opened in browser' : '已在浏览器打开'
    case 'error':
      return isEn ? 'Export failed · Enter retry' : '导出失败 · Enter 重试'
    default:
      return isEn ? 'Ready' : '就绪'
  }
}

function humanConnectorPhase(phase: ConnectorAccountRow['phase'], isEn: boolean): string {
  switch (phase) {
    case 'checking':
      return isEn ? 'Checking' : '检测中'
    case 'connecting':
      return isEn ? 'Connecting' : '连接中'
    case 'connected':
      return isEn ? 'Connected' : '已连接'
    case 'unavailable':
      return isEn ? 'Unavailable' : '不可用'
    default:
      return isEn ? 'Not connected' : '未连接'
  }
}

interface OfficialActionOption {
  readonly id: 'signin' | 'relogin' | 'copy' | 'paste' | 'port' | 'apikey' | 'export' | 'signout'
  readonly label: string
  readonly right: string
  readonly detail: string
}

function resolveAccountTab(subview?: string): 'official' | 'apikeys' | 'oauth' | 'connectors' {
  if (subview === 'apikey' || subview === 'apikeys') return 'apikeys'
  if (subview === 'oauth') return 'oauth'
  if (subview === 'connectors') return 'connectors'
  return 'official'
}

function AccountCenterModal(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  isSshSession?: boolean
  subview?: string
  itemId?: string
  onDirtyChange?: (dirty: boolean) => void
  onClose: () => void
}): JSX.Element {
  const [tab, setTab] = createSignal<'official' | 'apikeys' | 'oauth' | 'connectors'>(resolveAccountTab(props.subview))
  const [cursor, setCursor] = createSignal(0)
  const [pastingCallback, setPastingCallback] = createSignal(false)
  const [callbackRaw, setCallbackRaw] = createSignal('')
  const [customPortEditing, setCustomPortEditing] = createSignal(false)
  const [customPortDraft, setCustomPortDraft] = createSignal('')
  const [confirmSignOut, setConfirmSignOut] = createSignal(false)
  const [confirmCursor, setConfirmCursor] = createSignal(0)
  const [pendingDeleteKeyRef, setPendingDeleteKeyRef] = createSignal<string | null>(null)
  const [deleteKeyCursor, setDeleteKeyCursor] = createSignal(0)
  const [editingKeyRef, setEditingKeyRef] = createSignal<string | null>(null)
  const [editingKeyDirty, setEditingKeyDirty] = createSignal(false)
  const [confirmDiscard, setConfirmDiscard] = createSignal(false)
  const [discardCursor, setDiscardCursor] = createSignal(0)
  const [authTextDraft, setAuthTextDraft] = createSignal('')
  const [localErr, setLocalErr] = createSignal('')

  createEffect(() => {
    if (props.subview !== undefined) {
      setTab(resolveAccountTab(props.subview))
      setCursor(0)
    }
  })

  const acct = () => props.bridge.state.account
  const signedIn = createMemo(() => acct()?.status === 'credential-stored')
  const isSsh = createMemo(
    () =>
      Boolean(props.isSshSession)
      || Boolean(process.env.SSH_CONNECTION || process.env.SSH_CLIENT || process.env.SSH_TTY),
  )
  const hasAttempt = createMemo(() => acct()?.attempt !== null && acct()?.attempt !== undefined)
  const isRemoteOrHeadless = createMemo(
    () =>
      isSsh()
      || Boolean(props.bridge.state.isHeadlessDisplay)
      || (hasAttempt() && !acct()?.browserAutoOpened),
  )
  const attemptInFlight = createMemo(() => {
    const phase = acct()?.attempt?.phase
    return (
      phase === 'initializing'
      || phase === 'waiting-browser'
      || phase === 'exchanging'
      || phase === 'committing'
    )
  })
  const isWaitingBrowser = createMemo(() => acct()?.attempt?.phase === 'waiting-browser')

  const activeError = createMemo(() => {
    if (tab() === 'official') return props.bridge.state.inlineErrors?.account || localErr()
    if (tab() === 'apikeys') return props.bridge.state.inlineErrors?.apikey || localErr()
    if (tab() === 'oauth') return props.bridge.state.inlineErrors?.oauth || localErr()
    return localErr()
  })

  const isCompactModal = createMemo(
    () => props.height < 28 || (props.height < 31 && Boolean(activeError())),
  )

  const DIALOG_WIDTH = 78
  const dialogOuterWidth = createMemo(() => Math.max(32, Math.min(DIALOG_WIDTH, props.width - 4)))
  const dialogInnerWidth = createMemo(
    () => Math.max(22, dialogOuterWidth() - (dialogOuterWidth() >= 54 ? 3 : 2) * 2 - 1),
  )
  const rowCols = createMemo(() => computeModalRowInnerCols(props.width, DIALOG_WIDTH))
  // URL blocks use paddingLeft={2} and paddingRight={2}, reserving 4 cells inside dialogInnerWidth.
  const urlInnerCols = createMemo(() => Math.max(18, dialogInnerWidth() - 4))
  const wrappedAuthUrlLines = createMemo(() =>
    wrapFixedWidthLines(acct()?.attempt?.authorizeUrl ?? '', urlInnerCols()),
  )
  const wrappedNoticeUrlLines = createMemo(() =>
    wrapFixedWidthLines(acct()?.activeAuthNotice?.url ?? '', urlInnerCols()),
  )

  const attemptPhaseColor = createMemo(() => {
    const phase = acct()?.attempt?.phase
    if (phase === 'failed' || phase === 'expired') return props.palette.fgDanger
    if (phase === 'cancelled') return props.palette.fgMuted
    if (phase === 'succeeded') return props.palette.fgSuccess
    return props.palette.fgAccent
  })

  const copyAuthorizeUrl = (): void => {
    const url = acct()?.attempt?.authorizeUrl?.trim() ?? ''
    if (url.length > 0) {
      void props.bridge.copyToClipboard?.(
        url,
        props.isEn ? 'Copied authorization URL' : '已复制登录授权链接',
      )
    }
  }
  const copySshTunnelCmd = (): void => {
    const tunnel = acct()?.sshTunnelCommand?.trim() ?? ''
    if (tunnel.length > 0) {
      void props.bridge.copyToClipboard?.(
        tunnel,
        props.isEn ? 'Copied SSH tunnel command' : '已复制 SSH 隧道命令',
      )
    }
  }
  const openPortEditor = (): void => {
    setLocalErr('')
    setCustomPortDraft(acct()?.customCallbackOrigin ?? acct()?.callbackOrigin ?? '')
    setCustomPortEditing(true)
  }
  const submitCustomPort = (): void => {
    const val = customPortDraft().trim()
    setCustomPortEditing(false)
    if (val.length === 0) return
    setLocalErr('')
    props.bridge.clearInlineError?.('account')
    props.bridge.setCustomCallbackOrigin?.(val)
    if (!props.bridge.state.inlineErrors?.account && attemptInFlight()) {
      void props.bridge.startAccountSignIn?.(val)
    }
  }

  const officialActions = createMemo<readonly OfficialActionOption[]>(() => {
    const en = props.isEn
    if (signedIn()) {
      return [
        {
          id: 'export',
          label: en ? 'Export cloud chat history' : '导出云端对话历史',
          right: humanChatExportStatus(acct()?.chatExportStatus, en),
          detail: en
            ? 'Open the DeepSeek cloud chat archive export page in your browser'
            : '在浏览器中打开 DeepSeek 云端对话历史归档导出页面',
        },
        {
          id: 'relogin',
          label: en ? 'Sign in via browser again (refresh credentials)' : '重新发起浏览器登录（刷新凭证）',
          right: '',
          detail: en
            ? 'Start a new browser authorization flow to refresh your stored account session'
            : '重新发起一次浏览器安全授权流程，刷新本机保存的官方账号凭证',
        },
        {
          id: 'apikey',
          label: en ? 'Manage third-party API keys' : '管理第三方 API 密钥',
          right: en ? 'Press k' : '按 k',
          detail: en
            ? 'Switch to the API Keys tab to configure DeepSeek, OpenAI, or Anthropic keys'
            : '切换至 API 密钥分栏，配置或清除多模型提供商密钥',
        },
        {
          id: 'signout',
          label: en ? 'Sign out of current official account' : '退出当前官方账号',
          right: '',
          detail: en
            ? 'Remove stored DeepSeek official account credentials from this device'
            : '清除本机保存的 DeepSeek 官方账号登录凭证',
        },
      ]
    }

    if (hasAttempt() && isRemoteOrHeadless()) {
      return [
        {
          id: 'paste',
          label: en ? 'Paste callback URL and complete sign-in' : '粘贴回调链接并完成登录',
          right: en ? 'Press v' : '按 v',
          detail: en
            ? 'Paste the redirected http://127.0.0.1:<port>/oauth/callback?... URL from your local browser'
            : '粘贴本地浏览器跳转后的 http://127.0.0.1:<端口>/oauth/callback?... 完整地址',
        },
        {
          id: 'relogin',
          label: en ? 'Generate new authorization link' : '重新生成授权链接',
          right: '',
          detail: en
            ? 'Mint a fresh PKCE authorization link if the previous link expired'
            : '若当前授权链接已过期或失效，重新生成一条新的安全登录链接',
        },
        {
          id: 'apikey',
          label: en ? 'Switch to API Key' : '改用 API 密钥',
          right: en ? 'Press k' : '按 k',
          detail: en
            ? 'Configure DEEPSEEK_API_KEY directly without browser authorization'
            : '无需浏览器授权，直接录入 DEEPSEEK_API_KEY 等密钥连接模型',
        },
      ]
    }

    if (hasAttempt()) {
      return [
        {
          id: 'copy',
          label: en ? 'Copy authorization link' : '复制授权链接',
          right: en ? 'Press c' : '按 c',
          detail: en
            ? 'Copy the full browser authorization URL to your system clipboard'
            : '将上方完整授权链接复制到剪贴板，以便手动粘贴到浏览器打开',
        },
        {
          id: 'paste',
          label: en ? 'Paste callback URL manually' : '手动粘贴回调地址',
          right: en ? 'Press v' : '按 v',
          detail: en
            ? 'Paste the redirected callback URL if your browser ran on another machine'
            : '当浏览器位于外部宿主机或容器外无法自动回跳时，手动粘贴回调地址完成登录',
        },
        {
          id: 'relogin',
          label: en ? 'Generate new authorization link' : '重新生成授权链接',
          right: '',
          detail: en
            ? 'Restart browser sign-in with a fresh authorization link'
            : '重新拉起系统浏览器并生成新的安全登录授权链接',
        },
        {
          id: 'apikey',
          label: en ? 'Switch to API Key' : '改用 API 密钥',
          right: en ? 'Press k' : '按 k',
          detail: en
            ? 'Configure DEEPSEEK_API_KEY directly in the API Keys tab'
            : '切换至 API 密钥分栏，直接录入 DEEPSEEK_API_KEY 等提供商密钥',
        },
      ]
    }

    return [
      {
        id: 'signin',
        label: en ? 'Sign in with DeepSeek Account (Recommended)' : '使用 DeepSeek 官方账号登录（推荐）',
        right: en ? 'Enter to start' : 'Enter 开始',
        detail: en
          ? 'Sign in securely via browser; auto-returns locally, or paste callback URL / use ssh -L over remote SSH'
          : '通过浏览器登录官方账号，支持本地自动回跳与远程 SSH 粘贴回调或端口转发',
      },
      {
        id: 'apikey',
        label: en ? 'Use API Key directly (DEEPSEEK_API_KEY, etc.)' : '改用 API 密钥直连（DEEPSEEK_API_KEY 等）',
        right: en ? 'Press k' : '按 k',
        detail: en
          ? 'Configure DeepSeek, OpenAI, or Anthropic API keys directly for headless or automated servers'
          : '直接配置 DeepSeek、OpenAI 或 Anthropic 等提供商 API 密钥，适合无浏览器或自动化服务器环境',
      },
      {
        id: 'port',
        label: en ? 'Set fixed local callback port (optional, for ssh -L)' : '设置固定本地回调端口（可选，用于 ssh -L 隧道）',
        right: acct()?.customCallbackOrigin
          ? acct()!.customCallbackOrigin!
          : en
            ? 'Auto · f'
            : '自动分配 · 按 f',
        detail: en
          ? 'Only needed when forwarding a fixed port via ssh -L; keep Auto when pasting the callback URL'
          : '仅在使用 ssh -L 端口转发时需要固定端口；使用免隧道粘贴回调方式时保持自动分配即可',
      },
    ]
  })

  const apiKeyRows = createMemo(() => {
    const rows = acct()?.apiKeys ?? []
    return rows.length > 0
      ? rows
      : [{ ref: 'DEEPSEEK_API_KEY', label: 'DeepSeek API Key', configured: false, writable: true }]
  })

  const oauthFlows = createMemo(() => acct()?.authFlows ?? [])
  const connectors = createMemo(() => acct()?.connectorAccounts ?? [])
  const activePrompt = createMemo(() => acct()?.activeAuthPrompt ?? null)

  createEffect(() => {
    const targetItem = props.itemId?.trim()
    if (!targetItem || tab() !== 'apikeys') return
    const idx = apiKeyRows().findIndex((r) => r.ref.toLowerCase() === targetItem.toLowerCase())
    if (idx >= 0) setCursor(idx)
  })

  const isDirty = createMemo(() =>
    (editingKeyRef() !== null && editingKeyDirty())
    || (pastingCallback() && callbackRaw().trim().length > 0)
    || (customPortEditing() && customPortDraft().trim().length > 0)
    || (activePrompt()?.kind === 'text' && authTextDraft().trim().length > 0),
  )
  createEffect(() => props.onDirtyChange?.(isDirty()))
  onCleanup(() => props.onDirtyChange?.(false))
  const currentListLen = createMemo(() =>
    tab() === 'official'
      ? officialActions().length
      : tab() === 'apikeys'
        ? apiKeyRows().length
        : tab() === 'oauth'
          ? activePrompt()?.kind === 'select'
            ? (activePrompt()?.options?.length ?? 0)
            : oauthFlows().length
          : connectors().length,
  )
  const activeIdx = createMemo(() => clampModalIndex(cursor(), currentListLen()))
  const selectedOfficialDetail = createMemo(() => officialActions()[activeIdx()]?.detail ?? '')

  const hasRunningAccountWork = createMemo(
    () =>
      props.bridge.state.agentStatus === 'running'
      || (props.bridge.state.fleet?.jobs.some((j) => j.status === 'running') ?? false)
      || (props.bridge.state.fleet?.subagents.some((s) => s.status === 'running') ?? false),
  )

  const closeOrCancelSignIn = (): void => {
    if (isDirty()) {
      setDiscardCursor(0)
      setConfirmDiscard(true)
      return
    }
    if (attemptInFlight()) void props.bridge.cancelAccountSignIn?.()
    props.onClose()
  }

  const handleSshCallbackSubmit = (rawUrl: string): void => {
    const trimmed = rawUrl.trim()
    setCallbackRaw('')
    if (!trimmed) {
      const msg = props.isEn ? 'Callback URL cannot be empty' : '回调链接不能为空'
      setLocalErr(msg)
      props.bridge.setInlineError?.('account', msg)
      return
    }
    setLocalErr('')
    props.bridge.clearInlineError?.('account')
    if (!props.bridge.submitSshOAuthCallback) {
      setPastingCallback(false)
      return
    }
    void props.bridge
      .submitSshOAuthCallback(trimmed)
      .then(() => {
        if (!props.bridge.state.inlineErrors?.account) setPastingCallback(false)
      })
      .catch((err: unknown) => setLocalErr(err instanceof Error ? err.message : String(err)))
  }

  const handleApiKeySubmit = (ref: string, rawKey: string): void => {
    const trimmed = rawKey.trim()
    if (!trimmed) {
      const msg = props.isEn ? 'API key cannot be empty' : 'API 密钥不能为空'
      setLocalErr(msg)
      props.bridge.setInlineError?.('apikey', msg)
      return
    }
    setLocalErr('')
    props.bridge.clearInlineError?.('apikey')
    if (!props.bridge.saveApiKey) {
      setEditingKeyRef(null)
      return
    }
    void props.bridge
      .saveApiKey(ref, trimmed)
      .then(() => {
        if (!props.bridge.state.inlineErrors?.apikey) {
          setEditingKeyRef(null)
          setEditingKeyDirty(false)
        }
      })
      .catch((err: unknown) => setLocalErr(err instanceof Error ? err.message : String(err)))
  }

  usePaste((evt: PasteEvent) => {
    if (tab() !== 'official' || confirmSignOut() || customPortEditing() || editingKeyRef() !== null) return
    const text = new TextDecoder().decode(evt.bytes).replace(/[\r\n]+/g, '').trim()
    if (text.length === 0) return
    if (pastingCallback()) {
      setCallbackRaw((prev) => prev + text)
      if (localErr()) setLocalErr('')
      evt.preventDefault()
      evt.stopPropagation()
      return
    }
    if (looksLikeCallbackUrlStart(text) || isWaitingBrowser()) {
      setCallbackRaw(text)
      setPastingCallback(true)
      if (localErr()) setLocalErr('')
      evt.preventDefault()
      evt.stopPropagation()
    }
  })

  useKeyboard((evt: KeyEvent) => {
    if (confirmDiscard()) {
      if (evt.name === 'escape' || evt.name === 'n' || evt.name === '2') {
        setConfirmDiscard(false)
        consumeModalKey(evt)
      } else if (evt.name === 'up' || evt.name === 'left') {
        setDiscardCursor(0)
        consumeModalKey(evt)
      } else if (evt.name === 'down' || evt.name === 'right') {
        setDiscardCursor(1)
        consumeModalKey(evt)
      } else if (evt.name === 'y' || evt.name === '1' || isModalEnterKey(evt)) {
        const pick = evt.name === 'y' || evt.name === '1' ? 0 : discardCursor()
        setConfirmDiscard(false)
        if (pick === 0) {
          setEditingKeyRef(null)
          setEditingKeyDirty(false)
          setCallbackRaw('')
          setPastingCallback(false)
          setCustomPortEditing(false)
          setCustomPortDraft('')
          setAuthTextDraft('')
          props.onDirtyChange?.(false)
          if (attemptInFlight()) void props.bridge.cancelAccountSignIn?.()
          props.onClose()
        }
        consumeModalKey(evt)
      }
      return
    }
    if (pendingDeleteKeyRef() !== null) {
      if (evt.name === 'escape' || evt.name === 'n' || evt.name === '2') {
        setPendingDeleteKeyRef(null)
        consumeModalKey(evt)
      } else if (evt.name === 'up' || evt.name === 'left') {
        setDeleteKeyCursor(0)
        consumeModalKey(evt)
      } else if (evt.name === 'down' || evt.name === 'right') {
        setDeleteKeyCursor(1)
        consumeModalKey(evt)
      } else if (evt.name === 'y' || evt.name === '1' || isModalEnterKey(evt)) {
        const pick = evt.name === 'y' || evt.name === '1' ? 0 : deleteKeyCursor()
        const targetRef = pendingDeleteKeyRef()
        setPendingDeleteKeyRef(null)
        if (pick === 0 && targetRef) void props.bridge.deleteApiKey?.(targetRef)
        consumeModalKey(evt)
      }
      return
    }
    if (editingKeyRef() !== null || activePrompt()?.kind === 'secret') return
    if (customPortEditing()) {
      if (evt.name === 'escape') {
        setCustomPortEditing(false)
        setCustomPortDraft('')
        consumeModalKey(evt)
      }
      return
    }
    if (pastingCallback()) {
      if (evt.name === 'escape') {
        setCallbackRaw('')
        setPastingCallback(false)
        consumeModalKey(evt)
        return
      }
      if (isModalEnterKey(evt)) {
        handleSshCallbackSubmit(callbackRaw())
        consumeModalKey(evt)
        return
      }
      if (evt.name === 'backspace' || evt.name === 'delete') {
        setCallbackRaw((prev) => prev.slice(0, -1))
        if (localErr()) setLocalErr('')
        consumeModalKey(evt)
        return
      }
      if (evt.ctrl && evt.name === 'u') {
        setCallbackRaw('')
        if (localErr()) setLocalErr('')
        consumeModalKey(evt)
        return
      }
      if (
        callbackRaw().length === 0
        && evt.ctrl
        && evt.name === 'y'
        && Boolean(acct()?.attempt?.authorizeUrl)
      ) {
        copyAuthorizeUrl()
        consumeModalKey(evt)
        return
      }
      if (
        callbackRaw().length === 0
        && !evt.ctrl
        && !evt.meta
        && evt.name === 'c'
      ) {
        consumeModalKey(evt)
        return
      }
      if (isPrintableKeySequence(evt)) {
        setCallbackRaw((prev) => prev + evt.sequence)
        if (localErr()) setLocalErr('')
        consumeModalKey(evt)
      }
      return
    }
    if (activePrompt()?.kind === 'text') {
      if (evt.name === 'escape') {
        const inFlight = oauthFlows().find((f) => f.inFlight)
        if (inFlight) void props.bridge.cancelAuthorizationFlow?.(inFlight.key)
        consumeModalKey(evt)
      }
      return
    }
    if (confirmSignOut()) {
      if (evt.name === 'escape' || evt.name === 'n' || evt.name === '2') {
        setConfirmSignOut(false)
        consumeModalKey(evt)
      } else if (evt.name === 'up' || evt.name === 'left') {
        setConfirmCursor(0)
        consumeModalKey(evt)
      } else if (evt.name === 'down' || evt.name === 'right') {
        setConfirmCursor(1)
        consumeModalKey(evt)
      } else if (evt.name === 'y' || evt.name === '1' || isModalEnterKey(evt)) {
        const choice = evt.name === 'y' || evt.name === '1' ? 0 : confirmCursor()
        setConfirmSignOut(false)
        if (choice === 0) void props.bridge.signOutAccount?.()
        consumeModalKey(evt)
      }
      return
    }
    if (evt.name === 'escape') {
      const inFlightFlow = tab() === 'oauth' ? oauthFlows().find((f) => f.inFlight) : undefined
      if (inFlightFlow) void props.bridge.cancelAuthorizationFlow?.(inFlightFlow.key)
      else closeOrCancelSignIn()
      consumeModalKey(evt)
      return
    }
    if (evt.name === 'tab') {
      const order: readonly ('official' | 'apikeys' | 'oauth' | 'connectors')[] = [
        'official',
        'apikeys',
        'oauth',
        'connectors',
      ]
      setTab(order[(order.indexOf(tab()) + (evt.shift ? -1 : 1) + order.length) % order.length]!)
      setCursor(0)
      setLocalErr('')
      consumeModalKey(evt)
      return
    }
    if (tab() === 'official') {
      if (
        ((evt.ctrl && evt.name === 'y') || (!evt.ctrl && !evt.meta && evt.name === 'c'))
        && acct()?.attempt?.authorizeUrl
      ) {
        copyAuthorizeUrl()
        consumeModalKey(evt)
        return
      }
      if (!evt.ctrl && !evt.meta && evt.name === 't' && acct()?.sshTunnelCommand) {
        copySshTunnelCmd()
        consumeModalKey(evt)
        return
      }
      if (!evt.ctrl && !evt.meta && evt.name === 'f') {
        openPortEditor()
        consumeModalKey(evt)
        return
      }
      if (!evt.ctrl && !evt.meta && evt.name === 'k') {
        setTab('apikeys')
        setCursor(0)
        setLocalErr('')
        consumeModalKey(evt)
        return
      }
      if (!evt.ctrl && !evt.meta && evt.name === 'v') {
        setCallbackRaw('')
        setPastingCallback(true)
        consumeModalKey(evt)
        return
      }
      if (
        isWaitingBrowser()
        && isPrintableKeySequence(evt)
        && (
          looksLikeCallbackUrlStart(evt.sequence)
          || evt.sequence === 'h'
          || evt.sequence === 'H'
          || evt.sequence === '1'
          || evt.sequence === 'l'
          || evt.sequence === 'L'
          || evt.sequence === '['
          || evt.sequence === '/'
        )
      ) {
        setCallbackRaw(evt.sequence)
        setPastingCallback(true)
        if (localErr()) setLocalErr('')
        consumeModalKey(evt)
        return
      }
    }
    const stepped = stepListIndexWithMomentum(evt, activeIdx(), currentListLen(), {
      pageSize: 6,
      readOnlyKeys: tab() !== 'official',
    })
    if (stepped !== null) {
      setCursor(stepped)
      consumeModalKey(evt)
      return
    }
    if (tab() === 'apikeys' && !evt.ctrl && !evt.meta && (evt.name === 'd' || evt.name === 'delete')) {
      const row = apiKeyRows()[activeIdx()]
      if (row && row.writable && row.configured) {
        setDeleteKeyCursor(0)
        setPendingDeleteKeyRef(row.ref)
      }
      consumeModalKey(evt)
      return
    }
    if (tab() === 'oauth' && !evt.ctrl && !evt.meta && evt.name === 'x') {
      const flow = oauthFlows()[activeIdx()]
      if (flow?.inFlight) void props.bridge.cancelAuthorizationFlow?.(flow.key)
      consumeModalKey(evt)
      return
    }
    if (tab() === 'connectors' && !evt.ctrl && !evt.meta && evt.name === 'x') {
      const selected = connectors()[activeIdx()]
      if (selected) {
        void props.bridge.cancelConnectorAccountOperation?.(
          selected.key,
          selected.cancellableOperationId,
        )
      }
      consumeModalKey(evt)
      return
    }
    if (isModalEnterKey(evt)) {
      if (tab() === 'official') {
        const act = officialActions()[activeIdx()]
        if (!act) return
        if (act.id === 'signin' || act.id === 'relogin') {
          setLocalErr('')
          props.bridge.clearInlineError?.('account')
          setCursor(0)
          void props.bridge.startAccountSignIn?.()
        } else if (act.id === 'copy') {
          copyAuthorizeUrl()
        } else if (act.id === 'paste') {
          setCallbackRaw('')
          setPastingCallback(true)
        } else if (act.id === 'port') {
          openPortEditor()
        } else if (act.id === 'apikey') {
          setTab('apikeys')
          setCursor(0)
          setLocalErr('')
        } else if (act.id === 'export') {
          void props.bridge.openChatHistoryExport?.()
        } else if (act.id === 'signout') {
          setConfirmCursor(0)
          setConfirmSignOut(true)
        }
        consumeModalKey(evt)
      } else if (tab() === 'apikeys') {
        const row = apiKeyRows()[activeIdx()]
        if (row?.writable) {
          setLocalErr('')
          props.bridge.clearInlineError?.('apikey')
          setEditingKeyRef(row.ref)
        }
        consumeModalKey(evt)
      } else if (tab() === 'oauth') {
        if (activePrompt()?.kind === 'select') {
          const opt = activePrompt()?.options?.[activeIdx()]
          if (opt) props.bridge.submitAuthorizationPrompt?.(opt.id)
        } else {
          const flow = oauthFlows()[activeIdx()]
          if (flow) void props.bridge.startAuthorizationFlow?.(flow.key, flow.methods[0]?.id)
        }
        consumeModalKey(evt)
      } else if (tab() === 'connectors') {
        const selected = connectors()[activeIdx()]
        if (selected) {
          if (selected.phase === 'connecting' && selected.authorizationUrl) {
            void props.bridge.openPathInApp?.(selected.authorizationUrl)
          } else if (
            selected.phase === 'connecting'
            && selected.cancellableOperationId
            && (!selected.operations || selected.operations.length === 0)
          ) {
            void props.bridge.cancelConnectorAccountOperation?.(
              selected.key,
              selected.cancellableOperationId,
            )
          } else if (
            props.bridge.runConnectorAccountOperation
            && ((selected.operations?.length ?? 0) > 0 || !selected.authorizationUrl)
          ) {
            void props.bridge.runConnectorAccountOperation(selected.key, selected.operations?.[0])
          } else if (selected.authorizationUrl) {
            void props.bridge.openPathInApp?.(selected.authorizationUrl)
          } else if (selected.cancellableOperationId) {
            void props.bridge.cancelConnectorAccountOperation?.(
              selected.key,
              selected.cancellableOperationId,
            )
          }
        }
        consumeModalKey(evt)
      }
    }
  })

  const footerActions = createMemo<ModalFooterActionsConfig>(() => {
    const en = props.isEn
    if (confirmSignOut()) {
      return {
        secondary: [{ label: en ? 'choose' : '选择', key: '↑/↓' }],
        primary: [
          { label: en ? 'confirm' : '确认', key: 'enter' },
          { label: en ? 'cancel' : '取消', key: 'esc' },
        ],
      }
    }
    if (tab() === 'official') {
      if (pastingCallback() || customPortEditing()) {
        return {
          secondary: [{ label: en ? 'clear' : '清空', key: 'ctrl+u' }],
          primary: [
            { label: en ? 'submit' : '确认提交', key: 'enter' },
            { label: en ? 'cancel' : '取消输入', key: 'esc' },
          ],
        }
      }
      if (signedIn()) {
        return {
          secondary: [
            { label: en ? 'select' : '选择', key: '↑/↓' },
            { label: en ? 'API keys' : 'API 密钥', key: 'k' },
            { label: en ? 'section' : '切换分栏', key: 'tab' },
          ],
          primary: [
            { label: en ? 'run' : '执行', key: 'enter' },
            { label: en ? 'close' : '关闭', key: 'esc' },
          ],
        }
      }
      if (hasAttempt() && isRemoteOrHeadless()) {
        return {
          secondary: [
            { label: en ? 'copy link' : '复制链接', key: 'c' },
            { label: en ? 'paste callback' : '粘贴回调', key: 'v' },
            { label: en ? 'copy tunnel' : '复制隧道', key: 't' },
            { label: en ? 'API key' : 'API 密钥', key: 'k' },
          ],
          primary: [
            { label: en ? 'confirm' : '确认', key: 'enter' },
            { label: en ? 'cancel' : '取消', key: 'esc' },
          ],
        }
      }
      if (hasAttempt()) {
        return {
          secondary: [
            { label: en ? 'copy link' : '复制链接', key: 'c' },
            { label: en ? 'paste callback' : '粘贴回调', key: 'v' },
            { label: en ? 'API key' : 'API 密钥', key: 'k' },
          ],
          primary: [
            { label: en ? 'confirm' : '确认', key: 'enter' },
            { label: en ? 'cancel' : '取消', key: 'esc' },
          ],
        }
      }
      return {
        secondary: [
          { label: en ? 'select' : '选择', key: '↑/↓' },
          { label: en ? 'API key' : 'API 密钥', key: 'k' },
          { label: en ? 'section' : '切换分栏', key: 'tab' },
        ],
        primary: [
          { label: en ? 'start' : '开始', key: 'enter' },
          { label: en ? 'close' : '关闭', key: 'esc' },
        ],
      }
    }
    if (tab() === 'apikeys') {
      if (editingKeyRef() !== null) {
        return {
          secondary: [{ label: en ? 'clear' : '清空', key: 'ctrl+u' }],
          primary: [
            { label: en ? 'save' : '保存', key: 'enter' },
            { label: en ? 'cancel' : '取消', key: 'esc' },
          ],
        }
      }
      return {
        secondary: [
          { label: en ? 'select' : '选择', key: '↑/↓' },
          { label: en ? 'clear key' : '清除密钥', key: 'd' },
          { label: en ? 'section' : '切换分栏', key: 'tab' },
        ],
        primary: [
          { label: en ? 'set key' : '录入密钥', key: 'enter' },
          { label: en ? 'close' : '关闭', key: 'esc' },
        ],
      }
    }
    if (tab() === 'connectors') {
      return {
        secondary: [
          { label: en ? 'select' : '选择', key: '↑/↓' },
          { label: en ? 'cancel' : '取消', key: 'x' },
          { label: en ? 'section' : '切换分栏', key: 'tab' },
        ],
        primary: [
          { label: en ? 'run' : '执行', key: 'enter' },
          { label: en ? 'close' : '关闭', key: 'esc' },
        ],
      }
    }
    return {
      secondary: [
        { label: en ? 'select' : '选择', key: '↑/↓' },
        { label: en ? 'section' : '切换分栏', key: 'tab' },
      ],
      primary: [
        { label: en ? 'confirm' : '执行', key: 'enter' },
        { label: en ? 'close' : '关闭', key: 'esc' },
      ],
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={DIALOG_WIDTH}
      palette={props.palette}
      title={props.isEn ? 'Account & Credentials' : '账号与凭证中心'}
      errorText={activeError() || undefined}
      footerActions={footerActions()}
      onDismiss={closeOrCancelSignIn}
    >
      <ModalTabStrip
        active={tab()}
        palette={props.palette}
        onSelect={(next) => {
          setTab(next)
          setCursor(0)
          setLocalErr('')
        }}
        tabs={[
          { id: 'official', label: props.isEn ? 'DeepSeek Account' : '官方账号登录' },
          { id: 'apikeys', label: props.isEn ? 'API Keys' : 'API 密钥' },
          { id: 'oauth', label: props.isEn ? 'OAuth' : '第三方 OAuth' },
          { id: 'connectors', label: props.isEn ? 'Connectors' : '连接器' },
        ]}
      />
      <Show
        when={!confirmDiscard()}
        fallback={
          <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
            <text fg={props.palette.fgWarning}>
              {props.isEn ? 'Discard unsaved credential/callback input?' : '存在未保存的凭证或回调输入，确认放弃并关闭吗？'}
            </text>
            <ModalSelectableRow
              active={discardCursor() === 0}
              left={props.isEn ? 'Discard unsaved input' : '放弃未保存输入'}
              right="1 / y"
              palette={props.palette}
              leftColor={props.palette.fgDanger}
              maxCols={Math.max(12, rowCols() - 4)}
              onSelect={() => {
                setConfirmDiscard(false)
                setEditingKeyRef(null)
                setEditingKeyDirty(false)
                setCallbackRaw('')
                setPastingCallback(false)
                setCustomPortEditing(false)
                setCustomPortDraft('')
                setAuthTextDraft('')
                props.onDirtyChange?.(false)
                if (attemptInFlight()) void props.bridge.cancelAccountSignIn?.()
                props.onClose()
              }}
            />
            <ModalSelectableRow
              active={discardCursor() === 1}
              left={props.isEn ? 'Keep editing' : '继续编辑'}
              right="2 / n / Esc"
              palette={props.palette}
              maxCols={Math.max(12, rowCols() - 4)}
              onSelect={() => setConfirmDiscard(false)}
            />
          </box>
        }
      >
      <Switch>
        <Match when={tab() === 'official'}>
          <Show when={acct()?.signInRequired || acct()?.sessionExpired}>
            <text fg={props.palette.fgWarning} wrapMode="word" flexShrink={0}>
              {acct()?.sessionExpired
                ? props.isEn
                  ? 'Session expired. Sign in again to continue using official models.'
                  : '登录会话已过期，请重新登录以继续使用官方模型。'
                : props.isEn
                  ? 'Current model requires DeepSeek account sign-in.'
                  : '当前所选模型需要登录 DeepSeek 官方账号。'}
            </text>
          </Show>

          <Show
            when={!confirmSignOut()}
            fallback={
              <box
                flexDirection="column"
                backgroundColor={props.palette.bgElevated}
                paddingLeft={2}
                paddingRight={2}
                paddingTop={isCompactModal() ? 0 : 1}
                paddingBottom={isCompactModal() ? 0 : 1}
                gap={isCompactModal() ? 0 : 1}
              >
                <text fg={props.palette.fgWarning} wrapMode="word">
                  {hasRunningAccountWork()
                    ? props.isEn
                      ? 'Active turns or background tasks are running. Confirm sign-out?'
                      : '当前仍有运行中的对话轮次或账号关联任务，确认退出登录吗？'
                    : props.isEn
                      ? 'Confirm signing out of your DeepSeek account?'
                      : '确认退出当前官方 DeepSeek 账号吗？'}
                </text>
                <box flexDirection="column" width="100%">
                  <ModalSelectableRow
                    active={confirmCursor() === 0}
                    left={props.isEn ? 'Confirm sign-out' : '确认退出'}
                    right="1 / y"
                    palette={props.palette}
                    leftColor={props.palette.fgDanger}
                    maxCols={Math.max(12, rowCols() - 4)}
                  />
                  <ModalSelectableRow
                    active={confirmCursor() === 1}
                    left={props.isEn ? 'Cancel' : '取消'}
                    right="2 / n / Esc"
                    palette={props.palette}
                    maxCols={Math.max(12, rowCols() - 4)}
                  />
                </box>
              </box>
            }
          >
            <Switch>
              {/* State C — Signed In */}
              <Match when={signedIn()}>
                <box
                  flexDirection="column"
                  backgroundColor={props.palette.bgElevated}
                  paddingLeft={2}
                  paddingRight={2}
                  paddingTop={isCompactModal() ? 0 : 1}
                  paddingBottom={isCompactModal() ? 0 : 1}
                  flexShrink={0}
                >
                  <text wrapMode="none" truncate={true}>
                    <span style={{ fg: props.palette.fgSuccess, attributes: TextAttributes.BOLD }}>
                      {props.isEn ? '● Signed in to DeepSeek Account' : '● 已登录 DeepSeek 官方账号'}
                    </span>
                    <span style={{ fg: props.palette.fgBase }}>
                      {` · ${acct()?.profile?.name || acct()?.profile?.contact || (props.isEn ? 'DeepSeek User' : 'DeepSeek 用户')}`}
                    </span>
                  </text>
                  <Show when={(acct()?.wallets.length ?? 0) > 0}>
                    <text fg={props.palette.fgBase} wrapMode="none" truncate={true}>
                      {`${props.isEn ? 'Account balance' : '账户余额'}: ${(acct()?.wallets ?? []).map((w) => `${w.currency} ${w.balance}`).join(' · ')}`}
                    </text>
                  </Show>
                  <Show when={(acct()?.notifications.length ?? 0) > 0}>
                    <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
                      {`${props.isEn ? 'Notice' : '通知'}: ${acct()?.notifications[0]?.title ?? ''}`}
                    </text>
                  </Show>
                </box>
                <Show when={customPortEditing()}>
                  <ModalFilterInput
                    prefix={props.isEn ? 'Callback port/origin:' : '固定回调端口/源:'}
                    value={customPortDraft()}
                    placeholder={props.isEn ? 'e.g. 18923 or http://127.0.0.1:18923' : '输入端口号（如 18923）或 http://127.0.0.1:18923'}
                    palette={props.palette}
                    onInput={(val) => {
                      setCustomPortDraft(val)
                      if (localErr()) setLocalErr('')
                    }}
                    onSubmit={submitCustomPort}
                  />
                </Show>
                <Show when={pastingCallback()}>
                  <MaskedSecretInputRow
                    label={props.isEn ? 'Callback URL' : '回调地址'}
                    placeholder={
                      props.isEn
                        ? 'Paste http://127.0.0.1:<port>/oauth/callback?code=... then press Enter'
                        : '粘贴 http://127.0.0.1:<端口>/oauth/callback?code=... 后按 Enter'
                    }
                    mode="oauth-callback"
                    focused={true}
                    captureInput={false}
                    controlledValue={callbackRaw()}
                    palette={props.palette}
                    onSubmit={handleSshCallbackSubmit}
                    onCancel={() => {
                      setCallbackRaw('')
                      setPastingCallback(false)
                    }}
                  />
                </Show>
                <box flexDirection="column" width="100%" flexShrink={0}>
                  <For each={officialActions()}>
                    {(act, idx) => (
                      <ModalSelectableRow
                        active={!pastingCallback() && !customPortEditing() && idx() === activeIdx()}
                        left={act.label}
                        right={act.right}
                        palette={props.palette}
                        maxCols={rowCols()}
                      />
                    )}
                  </For>
                </box>
                <ModalDetailCaption text={selectedOfficialDetail()} palette={props.palette} />
              </Match>

              {/* State B2 — Active Browser Sign-In on REMOTE SSH or Headless Terminal */}
              <Match when={hasAttempt() && isRemoteOrHeadless()}>
                <box flexDirection="column" width="100%" gap={isCompactModal() ? 0 : 1} flexShrink={0}>
                  <text wrapMode="none" truncate={true} flexShrink={0}>
                    <span style={{ fg: props.palette.fgBase, attributes: TextAttributes.BOLD }}>
                      {props.isEn ? 'Remote SSH Account Sign-In' : '远程 SSH 官方账号登录'}
                    </span>
                    <span style={{ fg: attemptPhaseColor() }}>
                      {`  · ${humanAttemptPhaseText(acct()?.attempt?.phase, props.isEn)}`}
                    </span>
                  </text>

                  {/* Step 1: Copy full authorization link */}
                  <box flexDirection="column" width="100%" gap={0} flexShrink={0}>
                    <text fg={props.palette.fgMuted} wrapMode="none" truncate={true} flexShrink={0}>
                      <span style={{ fg: props.palette.fgAccent, attributes: TextAttributes.BOLD }}>
                        {props.isEn ? 'Step 1' : '第 1 步'}
                      </span>
                      {props.isEn ? '  Press ' : '  按 '}
                      <span style={{ fg: props.palette.fgBase, attributes: TextAttributes.BOLD }}>c</span>
                      {props.isEn ? ' to copy the full link below and open it in your ' : ' 复制下方完整授权链接，在'}
                      <span style={{ fg: props.palette.fgBase }}>
                        {props.isEn ? 'local browser' : '本地电脑浏览器'}
                      </span>
                      {props.isEn ? ':' : '中打开：'}
                    </text>
                    <Show when={wrappedAuthUrlLines().length > 0}>
                      <box
                        flexDirection="column"
                        width="100%"
                        backgroundColor={props.palette.bgElevated}
                        paddingLeft={2}
                        paddingRight={2}
                        flexShrink={0}
                      >
                        <For each={wrappedAuthUrlLines()}>
                          {(line) => (
                            <text fg={props.palette.fgAccent} wrapMode="none" flexShrink={0}>
                              {line}
                            </text>
                          )}
                        </For>
                      </box>
                    </Show>
                  </box>

                  {/* Step 2: Copy redirected 127.0.0.1 callback URL */}
                  <box flexDirection="column" width="100%" gap={0} flexShrink={0}>
                    <text fg={props.palette.fgMuted} wrapMode="none" truncate={true} flexShrink={0}>
                      <span style={{ fg: props.palette.fgAccent, attributes: TextAttributes.BOLD }}>
                        {props.isEn ? 'Step 2' : '第 2 步'}
                      </span>
                      {props.isEn ? '  After signing in, copy the redirected ' : '  网页登录后，复制浏览器跳转的 '}
                      <span style={{ fg: props.palette.fgBase }}>http://127.0.0.1:...</span>
                      {props.isEn ? ' URL from the address bar' : ' 完整链接'}
                    </text>
                    <Show when={!isCompactModal()}>
                      <text fg={props.palette.fgMuted} wrapMode="word" flexShrink={0}>
                        {props.isEn
                          ? 'Note: The callback port runs on the remote SSH server, so "Connection refused" in your local browser is normal — copy the full URL from the address bar.'
                          : '提示：回调端口位于远端 SSH 服务器，本地浏览器提示“无法访问此网站 / 拒绝连接”属正常现象，直接复制地址栏完整 URL 即可。'}
                      </text>
                    </Show>
                  </box>

                  {/* Step 3: Ready-to-paste callback box visible immediately */}
                  <box flexDirection="column" width="100%" gap={0} flexShrink={0}>
                    <text fg={props.palette.fgMuted} wrapMode="none" truncate={true} flexShrink={0}>
                      <span style={{ fg: props.palette.fgAccent, attributes: TextAttributes.BOLD }}>
                        {props.isEn ? 'Step 3' : '第 3 步'}
                      </span>
                      {props.isEn ? '  Paste the callback link directly here (or press ' : '  直接在此粘贴回调链接（或按 '}
                      <span style={{ fg: props.palette.fgBase, attributes: TextAttributes.BOLD }}>v</span>
                      {props.isEn ? ') and press ' : ' 输入）并按 '}
                      <span style={{ fg: props.palette.fgBase, attributes: TextAttributes.BOLD }}>Enter</span>
                      {props.isEn ? ' to finish:' : ' 完成登录：'}
                    </text>
                    <Show
                      when={pastingCallback()}
                      fallback={
                        <box
                          flexDirection="row"
                          alignItems="center"
                          height={1}
                          width="100%"
                          overflow="hidden"
                          flexShrink={0}
                          onMouseUp={() => {
                            setCallbackRaw('')
                            setPastingCallback(true)
                          }}
                        >
                          <text width={1} flexShrink={0} fg={props.palette.fgSubtle}>
                            ┃
                          </text>
                          <box
                            flexGrow={1}
                            height={1}
                            overflow="hidden"
                            backgroundColor={props.palette.bgElevated}
                            paddingLeft={1}
                            paddingRight={1}
                          >
                            <text fg={props.palette.fgSubtle} wrapMode="none" truncate={true}>
                              {props.isEn
                                ? 'Paste http://127.0.0.1:<port>/oauth/callback?... directly with Cmd+V / Ctrl+Shift+V (or press v)'
                                : '直接粘贴 http://127.0.0.1:<端口>/oauth/callback?...（或按 v 开始输入）'}
                            </text>
                          </box>
                        </box>
                      }
                    >
                      <MaskedSecretInputRow
                        label={props.isEn ? 'SSH Callback URL' : 'SSH 回调地址'}
                        placeholder={
                          props.isEn
                            ? 'Paste http://127.0.0.1:<port>/oauth/callback?code=... then press Enter'
                            : '粘贴 http://127.0.0.1:<端口>/oauth/callback?code=... 后按 Enter'
                        }
                        mode="oauth-callback"
                        focused={true}
                        captureInput={false}
                        controlledValue={callbackRaw()}
                        palette={props.palette}
                        onSubmit={handleSshCallbackSubmit}
                        onCancel={() => {
                          setCallbackRaw('')
                          setPastingCallback(false)
                        }}
                      />
                    </Show>
                  </box>

                  <Show when={customPortEditing()}>
                    <ModalFilterInput
                      prefix={props.isEn ? 'Fixed port/origin:' : '固定回调端口/源:'}
                      value={customPortDraft()}
                      placeholder={
                        props.isEn ? 'e.g. 18923 or http://127.0.0.1:18923' : '输入端口号（如 18923）或 http://127.0.0.1:18923'
                      }
                      palette={props.palette}
                      onInput={(val) => {
                        setCustomPortDraft(val)
                        if (localErr()) setLocalErr('')
                      }}
                      onSubmit={submitCustomPort}
                    />
                  </Show>

                  <box flexDirection="column" gap={0} width="100%" flexShrink={0}>
                    <Show when={!pastingCallback() && !customPortEditing()}>
                      <box flexDirection="column" width="100%" flexShrink={0}>
                        <For each={officialActions()}>
                          {(act, idx) => (
                            <ModalSelectableRow
                              active={idx() === activeIdx()}
                              left={act.label}
                              right={act.right}
                              palette={props.palette}
                              maxCols={rowCols()}
                            />
                          )}
                        </For>
                      </box>
                    </Show>
                    <text fg={props.palette.fgSubtle} wrapMode="none" truncate={true} flexShrink={0}>
                      {props.isEn
                        ? 'Auto-redirect tunnel (press t to copy, or pass --port / press f for fixed port):'
                        : '自动回跳隧道（按 t 复制，或启动加 --port / 按 f 设置固定端口）：'}
                    </text>
                    <text fg={props.palette.fgMuted} wrapMode="none" truncate={true} flexShrink={0}>
                      {`  ${acct()?.sshTunnelCommand || 'ssh -L ...'}`}
                    </text>
                  </box>
                </box>
              </Match>

              {/* State B1 — Active Browser Sign-In on LOCAL Terminal */}
              <Match when={hasAttempt()}>
                <box flexDirection="column" width="100%" gap={isCompactModal() ? 0 : 1} flexShrink={0}>
                  <text wrapMode="none" truncate={true} flexShrink={0}>
                    <span style={{ fg: attemptPhaseColor(), attributes: TextAttributes.BOLD }}>{'● '}</span>
                    <span style={{ fg: props.palette.fgBase, attributes: TextAttributes.BOLD }}>
                      {humanAttemptPhaseText(acct()?.attempt?.phase, props.isEn)}
                    </span>
                  </text>

                  {/* Step 1 */}
                  <box flexDirection="column" width="100%" gap={0} flexShrink={0}>
                    <text fg={props.palette.fgMuted} wrapMode="word" flexShrink={0}>
                      <span style={{ fg: props.palette.fgAccent, attributes: TextAttributes.BOLD }}>
                        {props.isEn ? 'Step 1' : '第 1 步'}
                      </span>
                      {props.isEn
                        ? '  Sign in and confirm in your browser (if it did not open automatically, press '
                        : '  在系统浏览器中登录并点击确认（若未自动弹出，按 '}
                      <span style={{ fg: props.palette.fgBase, attributes: TextAttributes.BOLD }}>c</span>
                      {props.isEn ? ' to copy the full link below)' : ' 复制下方完整链接打开）'}
                    </text>
                    <Show when={wrappedAuthUrlLines().length > 0}>
                      <box
                        flexDirection="column"
                        width="100%"
                        backgroundColor={props.palette.bgElevated}
                        paddingLeft={2}
                        paddingRight={2}
                        flexShrink={0}
                      >
                        <For each={wrappedAuthUrlLines()}>
                          {(line) => (
                            <text fg={props.palette.fgAccent} wrapMode="none" flexShrink={0}>
                              {line}
                            </text>
                          )}
                        </For>
                      </box>
                    </Show>
                  </box>

                  {/* Step 2 */}
                  <text fg={props.palette.fgMuted} wrapMode="word" flexShrink={0}>
                    <span style={{ fg: props.palette.fgAccent, attributes: TextAttributes.BOLD }}>
                      {props.isEn ? 'Step 2' : '第 2 步'}
                    </span>
                    {props.isEn
                      ? '  This terminal completes sign-in automatically once confirmed (if your browser runs on another host, press '
                      : '  网页确认后终端将自动完成登录（若浏览器在外部宿主机无法回跳，按 '}
                    <span style={{ fg: props.palette.fgBase, attributes: TextAttributes.BOLD }}>v</span>
                    {props.isEn ? ' to paste the callback URL)' : ' 粘贴跳转后的回调地址）'}
                  </text>

                  <Show when={customPortEditing()}>
                    <ModalFilterInput
                      prefix={props.isEn ? 'Fixed port/origin:' : '固定回调端口/源:'}
                      value={customPortDraft()}
                      placeholder={
                        props.isEn ? 'e.g. 18923 or http://127.0.0.1:18923' : '输入端口号（如 18923）或 http://127.0.0.1:18923'
                      }
                      palette={props.palette}
                      onInput={(val) => {
                        setCustomPortDraft(val)
                        if (localErr()) setLocalErr('')
                      }}
                      onSubmit={submitCustomPort}
                    />
                  </Show>

                  <Show
                    when={pastingCallback()}
                    fallback={
                      <box flexDirection="column" width="100%" flexShrink={0}>
                        <For each={officialActions()}>
                          {(act, idx) => (
                            <ModalSelectableRow
                              active={!customPortEditing() && idx() === activeIdx()}
                              left={act.label}
                              right={act.right}
                              palette={props.palette}
                              maxCols={rowCols()}
                            />
                          )}
                        </For>
                      </box>
                    }
                  >
                    <MaskedSecretInputRow
                      label={props.isEn ? 'Paste callback URL' : '粘贴回调地址'}
                      placeholder={
                        props.isEn
                          ? 'Paste http://127.0.0.1:<port>/oauth/callback?code=... then press Enter'
                          : '粘贴 http://127.0.0.1:<端口>/oauth/callback?code=... 后按 Enter'
                      }
                      mode="oauth-callback"
                      focused={true}
                      captureInput={false}
                      controlledValue={callbackRaw()}
                      palette={props.palette}
                      onSubmit={handleSshCallbackSubmit}
                      onCancel={() => {
                        setCallbackRaw('')
                        setPastingCallback(false)
                      }}
                    />
                  </Show>
                </box>
              </Match>

              {/* State A — Initial Not-Signed-In Overview */}
              <Match when={true}>
                <box flexDirection="column" gap={0} width="100%" flexShrink={0}>
                  <text wrapMode="none" truncate={true}>
                    <span style={{ fg: props.palette.fgBase, attributes: TextAttributes.BOLD }}>
                      {props.isEn ? 'Not signed in' : '当前未登录 DeepSeek 官方账号'}
                    </span>
                    <span style={{ fg: isRemoteOrHeadless() ? props.palette.fgWarning : props.palette.fgAccent }}>
                      {isSsh()
                        ? props.isEn
                          ? '  · Remote SSH session'
                          : '  · 当前为远程 SSH 终端'
                        : isRemoteOrHeadless()
                          ? props.isEn
                            ? '  · Headless remote session'
                            : '  · 当前为无桌面远程终端'
                        : props.isEn
                          ? '  · Local terminal'
                          : '  · 当前为本地终端'}
                    </span>
                  </text>
                  <text fg={props.palette.fgMuted} wrapMode="word">
                    {isRemoteOrHeadless()
                      ? props.isEn
                        ? 'Remote SSH detected: start browser sign-in, open the link locally, and paste the redirected 127.0.0.1 callback URL back here without restarting SSH.'
                        : '检测到远程 SSH 环境：推荐直接启动官方账号登录，在本地电脑浏览器打开授权链接后，将跳转的 127.0.0.1 回调地址粘贴回此处即可（无需重连 SSH）。'
                      : props.isEn
                        ? 'Choose a sign-in method below. Browser sign-in opens your default browser automatically and returns here once confirmed.'
                        : '选择下方方式完成认证。使用官方账号登录时会自动打开系统浏览器，网页点击确认后自动返回终端生效。'}
                  </text>
                </box>

                <Show when={customPortEditing()}>
                  <ModalFilterInput
                    prefix={props.isEn ? 'Fixed port/origin:' : '固定回调端口/源:'}
                    value={customPortDraft()}
                    placeholder={
                      props.isEn ? 'e.g. 18923 or http://127.0.0.1:18923' : '输入端口号（如 18923）或 http://127.0.0.1:18923'
                    }
                    palette={props.palette}
                    onInput={(val) => {
                      setCustomPortDraft(val)
                      if (localErr()) setLocalErr('')
                    }}
                    onSubmit={submitCustomPort}
                  />
                </Show>

                <Show when={pastingCallback()}>
                  <MaskedSecretInputRow
                    label={props.isEn ? 'SSH Callback URL' : 'SSH 回调地址'}
                    placeholder={
                      props.isEn
                        ? 'Paste http://127.0.0.1:<port>/oauth/callback?code=... then press Enter'
                        : '粘贴 http://127.0.0.1:<端口>/oauth/callback?code=... 后按 Enter'
                    }
                    mode="oauth-callback"
                    focused={true}
                    captureInput={false}
                    controlledValue={callbackRaw()}
                    palette={props.palette}
                    onSubmit={handleSshCallbackSubmit}
                    onCancel={() => {
                      setCallbackRaw('')
                      setPastingCallback(false)
                    }}
                  />
                </Show>

                <box flexDirection="column" width="100%" flexShrink={0}>
                  <For each={officialActions()}>
                    {(act, idx) => (
                      <ModalSelectableRow
                        active={!pastingCallback() && !customPortEditing() && idx() === activeIdx()}
                        left={act.label}
                        right={act.right}
                        palette={props.palette}
                        maxCols={rowCols()}
                      />
                    )}
                  </For>
                </box>

                <ModalDetailCaption text={selectedOfficialDetail()} palette={props.palette} />
              </Match>
            </Switch>
          </Show>
        </Match>

        {/* Tab 2 — Multi-Provider API Keys */}
        <Match when={tab() === 'apikeys'}>
          <Show
            when={pendingDeleteKeyRef() === null}
            fallback={
              <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
                <text fg={props.palette.fgWarning}>
                  {props.isEn
                    ? `Confirm clearing API key ${pendingDeleteKeyRef()}?`
                    : `确认清除 API 密钥 ${pendingDeleteKeyRef()} 吗？`}
                </text>
                <ModalSelectableRow
                  active={deleteKeyCursor() === 0}
                  left={props.isEn ? 'Confirm clear key' : '确认清除密钥'}
                  right="1 / y"
                  palette={props.palette}
                  leftColor={props.palette.fgDanger}
                  maxCols={Math.max(12, rowCols() - 4)}
                  onSelect={() => {
                    const targetRef = pendingDeleteKeyRef()
                    setPendingDeleteKeyRef(null)
                    if (targetRef) void props.bridge.deleteApiKey?.(targetRef)
                  }}
                />
                <ModalSelectableRow
                  active={deleteKeyCursor() === 1}
                  left={props.isEn ? 'Cancel' : '取消'}
                  right="2 / n / Esc"
                  palette={props.palette}
                  maxCols={Math.max(12, rowCols() - 4)}
                  onSelect={() => setPendingDeleteKeyRef(null)}
                />
              </box>
            }
          >
          <text fg={props.palette.fgMuted} wrapMode="word" flexShrink={0}>
            {props.isEn
              ? 'Select a model provider and press Enter to enter its key; input is masked with dots and stored encrypted locally.'
              : '选择模型提供商并按 Enter 录入密钥；输入全程以圆点掩码保护，仅加密存储于本机凭证库。'}
          </text>
          <box flexDirection="column" width="100%">
            <For each={sliceModalWindow(apiKeyRows(), activeIdx(), 8)}>
              {(entry) => {
                const isRowActive = () => editingKeyRef() === null && entry.index === activeIdx()
                const status = () =>
                  entry.item.configured
                    ? entry.item.writable
                      ? props.isEn
                        ? '● Configured · press d to clear'
                        : '● 已配置 · 按 d 清除'
                      : props.isEn
                        ? '● Configured (env)'
                        : '● 已配置（环境变量）'
                    : isRowActive()
                      ? props.isEn
                        ? 'Not configured · Enter to set'
                        : '未配置 · Enter 录入'
                      : props.isEn
                        ? 'Not configured'
                        : '未配置'
                return (
                  <ModalSelectableRow
                    active={isRowActive()}
                    current={entry.item.configured}
                    left={(entry.item.label ?? entry.item.ref).includes(entry.item.ref) ? (entry.item.label ?? entry.item.ref) : `${entry.item.label ?? entry.item.ref} (${entry.item.ref})`}
                    right={status()}
                    palette={props.palette}
                    rightColor={entry.item.configured ? props.palette.fgSuccess : props.palette.fgMuted}
                    maxCols={rowCols()}
                  />
                )
              }}
            </For>
          </box>
          <Show when={editingKeyRef() !== null}>
            <box flexDirection="column" gap={0} width="100%" flexShrink={0}>
              <text fg={props.palette.fgBase} wrapMode="none" truncate={true}>
                {props.isEn
                  ? `Entering ${editingKeyRef()} (paste key and press Enter to save, Esc to cancel)`
                  : `正在录入 ${editingKeyRef()}（粘贴密钥后按 Enter 保存，按 Esc 取消）`}
              </text>
              <MaskedSecretInputRow
                label={editingKeyRef() ?? 'API Key'}
                placeholder={
                  props.isEn
                    ? 'Type or paste secret key (masked with •) and press Enter'
                    : '输入或粘贴密钥（全程以 • 掩码显示）'
                }
                mode="secret"
                focused={true}
                palette={props.palette}
                onChange={() => {
                  setEditingKeyDirty(true)
                  if (localErr()) setLocalErr('')
                }}
                onSubmit={(rawKey) => {
                  const ref = editingKeyRef()
                  if (ref) handleApiKeySubmit(ref, rawKey)
                }}
                onCancel={() => {
                  setEditingKeyRef(null)
                  setEditingKeyDirty(false)
                }}
              />
            </box>
          </Show>
          </Show>
        </Match>

        {/* Tab 3 — Third-Party OAuth */}
        <Match when={tab() === 'oauth'}>
          <Show when={acct()?.activeAuthNotice !== null && acct()?.activeAuthNotice !== undefined}>
            <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
              <text fg={props.palette.fgAccent} wrapMode="word">
                {acct()?.activeAuthNotice?.message}
              </text>
              <Show when={wrappedNoticeUrlLines().length > 0}>
                <For each={wrappedNoticeUrlLines()}>
                  {(line) => (
                    <text fg={props.palette.fgBase} wrapMode="none">
                      {line}
                    </text>
                  )}
                </For>
              </Show>
              <Show when={Boolean(acct()?.activeAuthNotice?.code)}>
                <text fg={props.palette.fgWarning} attributes={TextAttributes.BOLD}>
                  {`${props.isEn ? 'Verification code' : '授权验证码'}: ${acct()?.activeAuthNotice?.code}`}
                </text>
              </Show>
            </box>
          </Show>
          <Switch>
            <Match when={activePrompt()?.kind === 'secret'}>
              <text fg={props.palette.fgBase}>{activePrompt()?.message}</text>
              <MaskedSecretInputRow
                label={props.isEn ? 'Secret' : '安全输入'}
                placeholder={activePrompt()?.placeholder ?? (props.isEn ? 'Enter secret' : '输入授权密钥')}
                mode="secret"
                focused={true}
                palette={props.palette}
                onSubmit={(val) => props.bridge.submitAuthorizationPrompt?.(val)}
                onCancel={() => {
                  const f = oauthFlows().find((it) => it.inFlight)
                  if (f) void props.bridge.cancelAuthorizationFlow?.(f.key)
                }}
              />
            </Match>
            <Match when={activePrompt()?.kind === 'text'}>
              <text fg={props.palette.fgBase}>{activePrompt()?.message}</text>
              <ModalFilterInput
                value={authTextDraft()}
                placeholder={
                  activePrompt()?.placeholder ?? (props.isEn ? 'Enter code or response' : '输入授权码或响应内容')
                }
                palette={props.palette}
                onInput={setAuthTextDraft}
                onSubmit={() => {
                  props.bridge.submitAuthorizationPrompt?.(authTextDraft())
                  setAuthTextDraft('')
                }}
              />
            </Match>
            <Match when={activePrompt()?.kind === 'select'}>
              <text fg={props.palette.fgBase}>{activePrompt()?.message}</text>
              <box flexDirection="column" width="100%">
                <For each={activePrompt()?.options ?? []}>
                  {(opt, idx) => (
                    <ModalSelectableRow
                      active={idx() === activeIdx()}
                      left={opt.label}
                      right={opt.description ?? ''}
                      palette={props.palette}
                      maxCols={rowCols()}
                    />
                  )}
                </For>
              </box>
            </Match>
            <Match when={true}>
              <Show
                when={oauthFlows().length > 0}
                fallback={
                  <text fg={props.palette.fgMuted}>
                    {props.isEn
                      ? 'No third-party OAuth integrations registered in current profile.'
                      : '当前配置中未注册第三方 OAuth 授权集成。'}
                  </text>
                }
              >
                <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
                  {props.isEn
                    ? 'Select an integration and press Enter to begin authorization:'
                    : '选择第三方服务并按 Enter 启动授权流程：'}
                </text>
                <box flexDirection="column" width="100%">
                  <For each={sliceModalWindow(oauthFlows(), activeIdx(), 8)}>
                    {(entry) => (
                      <ModalSelectableRow
                        active={entry.index === activeIdx()}
                        left={entry.item.label}
                        right={
                          entry.item.inFlight
                            ? props.isEn
                              ? 'Authorizing · press x to cancel'
                              : '授权进行中 · 按 x 取消'
                            : props.isEn
                              ? 'Enter to authorize'
                              : 'Enter 发起授权'
                        }
                        palette={props.palette}
                        rightColor={entry.item.inFlight ? props.palette.fgAccent : props.palette.fgMuted}
                        maxCols={rowCols()}
                      />
                    )}
                  </For>
                </box>
              </Show>
            </Match>
          </Switch>
        </Match>

        {/* Tab 4 — External Connectors */}
        <Match when={tab() === 'connectors'}>
          <Show
            when={connectors().length > 0}
            fallback={
              <text fg={props.palette.fgMuted}>
                {props.isEn
                  ? 'No external CLI or MCP connector accounts registered.'
                  : '当前无已注册的外部 CLI 或 MCP 连接器账号。'}
              </text>
            }
          >
            <box flexDirection="column" width="100%">
              <For each={sliceModalWindow(connectors(), activeIdx(), 8)}>
                {(entry) => {
                  const phaseLabel = humanConnectorPhase(entry.item.phase, props.isEn)
                  const rightText = entry.item.statusText
                    ? `${phaseLabel} · ${entry.item.statusText}`
                    : phaseLabel
                  const rightColor =
                    entry.item.phase === 'connected'
                      ? props.palette.fgSuccess
                      : entry.item.phase === 'unavailable'
                        ? props.palette.fgWarning
                        : props.palette.fgMuted
                  return (
                    <ModalSelectableRow
                      active={entry.index === activeIdx()}
                      current={entry.item.phase === 'connected'}
                      left={entry.item.title}
                      right={rightText}
                      palette={props.palette}
                      rightColor={rightColor}
                      maxCols={rowCols()}
                    />
                  )
                }}
              </For>
            </box>
            <ModalDetailCaption
              text={connectors()[activeIdx()]?.detail ?? ''}
              palette={props.palette}
            />
          </Show>
        </Match>
      </Switch>
      </Show>
    </ModalSurfaceShell>
  )
}

interface SchemaNavNode {
  readonly id: string
  readonly entryIndex: number
  readonly entry: PluginConfigFormEntry
  readonly depth: number
  readonly label: string
  readonly right: string
  readonly fields: readonly AdaptiveFormField[]
}

function collectGroupNodes(
  entry: PluginConfigFormEntry,
  entryIndex: number,
  fields: readonly AdaptiveFormField[],
  depth: number,
  isEn: boolean,
  out: SchemaNavNode[],
): void {
  for (const field of fields) {
    if (field.kind !== 'object-group') continue
    const children = field.children ?? []
    const leafFields = children.filter((c) => c.kind !== 'object-group')
    out.push({
      id: `${entry.id}:${field.path.join('.')}`,
      entryIndex,
      entry,
      depth,
      label: `▸ ${field.label}`,
      right: isEn ? `${leafFields.length} fields` : `${leafFields.length} 项`,
      fields: leafFields,
    })
    collectGroupNodes(entry, entryIndex, children, depth + 1, isEn, out)
  }
}

function filterAndSortConfigEntries(
  entries: readonly PluginConfigFormEntry[],
): readonly PluginConfigFormEntry[] {
  const rankOf = (status: PluginConfigFormEntry['status']): number =>
    status === 'schema' ? 0 : status === 'unsupported' ? 1 : status === 'absent' ? 2 : 3
  return entries
    .filter((entry) => entry.status !== 'tree' && entry.id !== 'include')
    .map((entry, originalIdx) => ({ entry, originalIdx, rank: rankOf(entry.status) }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.originalIdx - b.originalIdx))
    .map((item) => item.entry)
}

function formatConfigEntryTitle(entry: PluginConfigFormEntry): string {
  const cleanPatch = entry.patchId?.trim() ?? ''
  if (cleanPatch.length > 0) return cleanPatch
  const cleanId = entry.id.replace(/^include:/, '').trim()
  return cleanId.length > 0 ? cleanId : entry.pluginName
}

function buildSchemaNavNodes(
  entries: readonly PluginConfigFormEntry[],
  isEn: boolean,
): SchemaNavNode[] {
  const visible = filterAndSortConfigEntries(entries)
  const out: SchemaNavNode[] = []
  for (let i = 0; i < visible.length; i += 1) {
    const entry = visible[i]!
    const rootFields = entry.fields.filter((f) => f.kind !== 'object-group')
    out.push({
      id: entry.id,
      entryIndex: i,
      entry,
      depth: 0,
      label: formatConfigEntryTitle(entry),
      right: localizeConfigStatus(entry.status, isEn),
      fields: rootFields,
    })
    collectGroupNodes(entry, i, entry.fields, 1, isEn, out)
  }
  return out
}

function isSecretSchemaField(field: AdaptiveFormField): boolean {
  return /(?:secret|token|password|api[_-]?key|credential)/i.test(`${field.key} ${field.label}`)
}

function readSchemaFieldValue(entry: PluginConfigFormEntry, field: AdaptiveFormField): unknown {
  const readAt = (obj: Record<string, unknown>, path: readonly string[]): unknown => {
    let cur: unknown = obj
    for (const seg of path) {
      if (typeof cur !== 'object' || cur === null || Array.isArray(cur)) return undefined
      cur = (cur as Record<string, unknown>)[seg]
    }
    return cur
  }
  const direct = readAt(entry.currentValues, field.path)
  if (direct !== undefined) return direct
  const inherited = readAt(entry.inheritedValues, field.path)
  return inherited !== undefined ? inherited : field.defaultValue
}

function formatSchemaFieldValue(field: AdaptiveFormField, val: unknown): string {
  if (field.kind === 'boolean') return Boolean(val) ? '[✓] true' : '[ ] false'
  if (field.kind === 'enum') return `◀ ${val === undefined ? '(default)' : String(val)} ▶`
  if (isSecretSchemaField(field)) {
    const text = val === undefined ? '' : String(val)
    return text.length > 0 ? '••••••' : '(empty)'
  }
  if (val === undefined) return '(default)'
  if (field.kind === 'string-array' && Array.isArray(val)) return `[${val.join(', ')}]`
  return typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val)
}

function formatSchemaFieldSeed(field: AdaptiveFormField, val: unknown): string {
  if (val === undefined) return ''
  if (field.kind === 'string-array' && Array.isArray(val)) return val.join(', ')
  return field.kind === 'json-fallback' || field.kind === 'object-group'
    ? JSON.stringify(val)
    : String(val)
}

function localizeConfigStatus(status: PluginConfigFormEntry['status'], isEn: boolean): string {
  if (isEn) return status
  switch (status) {
    case 'schema':
      return '可配置'
    case 'absent':
      return '无配置项'
    case 'unsupported':
      return '只读'
    case 'tree':
      return '嵌套配置'
    case 'inactive':
      return '未激活'
    default:
      return ''
  }
}

function resolvePluginsTab(
  subview: string | undefined,
  fallback: 'bundles' | 'market' | 'configs',
): 'bundles' | 'market' | 'configs' {
  if (subview === 'market') return 'market'
  if (subview === 'settings' || subview === 'configs') return 'configs'
  if (subview === 'installed' || subview === 'bundles') return 'bundles'
  return fallback
}

function PluginsAndSettingsModal(props: {
  initialTab: 'bundles' | 'market' | 'configs'
  subview?: string
  itemId?: string
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  onDirtyChange?: (dirty: boolean) => void
  onClose: () => void
}): JSX.Element {
  const [tab, setTab] = createSignal<'bundles' | 'market' | 'configs'>(
    resolvePluginsTab(props.subview, props.initialTab),
  )
  createEffect(() => setTab(resolvePluginsTab(props.subview, props.initialTab)))
  const [bundleIdx, setBundleIdx] = createSignal(0)
  const [pendingRemoveBundle, setPendingRemoveBundle] = createSignal<string | null>(null)
  const [removeBundleCursor, setRemoveBundleCursor] = createSignal(0)
  const [installingBundle, setInstallingBundle] = createSignal(false)
  const [installSpec, setInstallSpec] = createSignal('')
  const [marketQuery, setMarketQuery] = createSignal('')
  const [marketIdx, setMarketIdx] = createSignal(0)
  const [marketFilterFocused, setMarketFilterFocused] = createSignal(true)
  const [editingMarketIndexes, setEditingMarketIndexes] = createSignal(false)
  const [marketIndexesDraft, setMarketIndexesDraft] = createSignal('')
  const [marketIndexesSeed, setMarketIndexesSeed] = createSignal('')
  const [searchedMarket, setSearchedMarket] = createSignal<readonly PluginMarketRow[] | null>(null)
  const [configPane, setConfigPane] = createSignal<'entries' | 'fields'>('entries')
  const [navIdx, setNavIdx] = createSignal(0)
  const [fieldIdx, setFieldIdx] = createSignal(0)
  const [editingField, setEditingField] = createSignal<AdaptiveFormField | null>(null)
  const [editSeed, setEditSeed] = createSignal('')
  const [editDraft, setEditDraft] = createSignal('')
  const [confirmDiscard, setConfirmDiscard] = createSignal(false)
  const [discardTarget, setDiscardTarget] = createSignal<'field' | 'modal'>('field')
  const [discardCursor, setDiscardCursor] = createSignal(0)
  const [localPluginErr, setLocalPluginErr] = createSignal('')
  const [localSettingsErr, setLocalSettingsErr] = createSignal('')
  const rowCols = createMemo(() => computeModalRowInnerCols(props.width, 92))

  let marketSeq = 0
  const runMarketSearch = (rawQuery: string): void => {
    const mySeq = ++marketSeq
    if (!props.bridge.searchPluginMarket) {
      setSearchedMarket(null)
      return
    }
    void props.bridge
      .searchPluginMarket(rawQuery.trim())
      .then((rows) => {
        if (mySeq === marketSeq) setSearchedMarket(rows)
      })
      .catch(() => {
        if (mySeq === marketSeq) setSearchedMarket(null)
      })
  }

  let lastPluginsTab: 'bundles' | 'market' | 'configs' | null = null
  let autoQueriedMarket = false
  createEffect(() => {
    const curTab = tab()
    if (curTab !== lastPluginsTab) {
      if (curTab === 'market') {
        autoQueriedMarket = false
        setMarketFilterFocused(true)
        setEditingMarketIndexes(false)
      }
      lastPluginsTab = curTab
    }
    if (curTab !== 'market' || autoQueriedMarket) return
    autoQueriedMarket = true
    untrack(() => {
      if (
        searchedMarket() === null
        && (props.bridge.state.fleet?.marketPlugins?.length ?? 0) === 0
        && props.bridge.searchPluginMarket
      ) {
        runMarketSearch(marketQuery())
      }
    })
  })

  const bundles = createMemo(() => props.bridge.state.fleet?.pluginBundles ?? [])
  const marketRows = createMemo<readonly PluginMarketRow[]>(() => {
    const fleetMarket = props.bridge.state.fleet?.marketPlugins ?? []
    const searched = searchedMarket()
    const q = marketQuery().trim().toLowerCase()
    const base =
      searched !== null && (q.length > 0 || searched.length > 0 || fleetMarket.length === 0)
        ? searched
        : fleetMarket
    if (!q || searched !== null) return base
    return base.filter(
      (r) =>
        r.name.toLowerCase().includes(q)
        || r.title.toLowerCase().includes(q)
        || r.description.toLowerCase().includes(q)
        || r.installSpec.toLowerCase().includes(q),
    )
  })
  const marketWarningText = createMemo(() => {
    const directErr = props.bridge.state.fleet?.marketError?.trim()
    if (directErr) return directErr
    const idxErrs = (props.bridge.state.fleet?.marketIndexes ?? [])
      .map((ix) => (ix.error?.trim() ? `${ix.url}: ${ix.error.trim()}` : ''))
      .filter((s) => s.length > 0)
    return idxErrs.join(' · ')
  })
  const entries = createMemo(() => filterAndSortConfigEntries(props.bridge.state.pluginConfigs))
  const navNodes = createMemo(() => buildSchemaNavNodes(props.bridge.state.pluginConfigs, props.isEn))
  const activeNavNode = createMemo(() => navNodes()[clampModalIndex(navIdx(), navNodes().length)])
  const activeEntry = createMemo(() => activeNavNode()?.entry)
  const activeFields = createMemo(() => activeNavNode()?.fields ?? [])
  const isDirty = createMemo(() =>
    (editingField() !== null && editDraft() !== editSeed())
    || (installingBundle() && installSpec().trim().length > 0)
    || (editingMarketIndexes() && marketIndexesDraft() !== marketIndexesSeed()),
  )

  createEffect(() => props.onDirtyChange?.(isDirty()))
  onCleanup(() => props.onDirtyChange?.(false))

  createEffect(() => {
    const targetItem = props.itemId?.trim()
    if (!targetItem) return
    if (tab() === 'bundles') {
      const idx = bundles().findIndex((b) => b.name === targetItem)
      if (idx >= 0) setBundleIdx(idx)
    } else if (tab() === 'market') {
      const idx = marketRows().findIndex((m) => m.name === targetItem || m.installSpec === targetItem)
      if (idx >= 0) setMarketIdx(idx)
    } else if (tab() === 'configs') {
      const idx = navNodes().findIndex(
        (n) =>
          n.entry.id === targetItem
          || n.entry.patchId === targetItem
          || n.entry.id.replace(/^include:/, '') === targetItem
          || n.entry.pluginName === targetItem,
      )
      if (idx >= 0) {
        setNavIdx(idx)
        setFieldIdx(0)
      }
    }
  })

  const installSelectedMarketPlugin = (): void => {
    const row = marketRows()[clampModalIndex(marketIdx(), marketRows().length)]
    if (!row || !row.installSpec) return
    setLocalPluginErr('')
    props.bridge.clearInlineError?.('plugin')
    if (props.bridge.installMarketPlugin) {
      void props.bridge.installMarketPlugin(row)
    } else {
      void props.bridge.installPluginBundle?.(row.installSpec)
    }
  }

  const openMarketIndexEditor = (): void => {
    const seed = (props.bridge.state.fleet?.marketIndexes ?? [])
      .map((ix) => ix.url.trim())
      .filter((u) => u.length > 0)
      .join(', ')
    setMarketIndexesSeed(seed)
    setMarketIndexesDraft(seed)
    setEditingMarketIndexes(true)
  }

  const commitMarketIndexes = (): void => {
    const urls = marketIndexesDraft()
      .split(/[\s,]+/)
      .map((u) => u.trim())
      .filter((u) => u.length > 0)
    setEditingMarketIndexes(false)
    setMarketFilterFocused(true)
    setLocalPluginErr('')
    props.bridge.clearInlineError?.('plugin')
    void Promise.resolve(props.bridge.setPluginMarketIndexes?.(urls)).then(() => {
      setSearchedMarket(null)
      runMarketSearch(marketQuery())
    })
  }

  const saveFieldValue = async (
    entry: PluginConfigFormEntry,
    field: AdaptiveFormField,
    nextVal: unknown,
  ): Promise<void> => {
    try {
      setLocalSettingsErr('')
      props.bridge.clearInlineError?.('settings')
      await props.bridge.savePluginConfigField(entry.id, field.path, nextVal)
      setEditingField(null)
      setEditDraft('')
      setEditSeed('')
    } catch (err) {
      setLocalSettingsErr(err instanceof Error ? err.message : String(err))
    }
  }
  const commitFieldDraft = (explicitVal?: string): void => {
    const field = editingField()
    const entry = activeEntry()
    if (!field || !entry) return
    const rawInput = explicitVal !== undefined ? explicitVal : editDraft()
    const coerced = coerceFieldInputValue(field, rawInput)
    if (!coerced.ok) {
      setLocalSettingsErr(coerced.error)
      props.bridge.setInlineError?.('settings', coerced.error)
      return
    }
    void saveFieldValue(entry, field, coerced.value)
  }

  const activateActiveField = (): void => {
    const entry = activeEntry()
    const field = activeFields()[clampModalIndex(fieldIdx(), activeFields().length)]
    if (!entry || !field) return
    const curVal = readSchemaFieldValue(entry, field)
    if (field.kind === 'boolean') void saveFieldValue(entry, field, !Boolean(curVal))
    else if (field.kind === 'enum' && field.enumValues && field.enumValues.length > 0) {
      const curPos = field.enumValues.findIndex((v) => v === curVal)
      void saveFieldValue(entry, field, field.enumValues[(curPos + 1) % field.enumValues.length])
    } else {
      const seed = formatSchemaFieldSeed(field, curVal)
      setEditSeed(seed)
      setEditDraft(seed)
      setEditingField(field)
    }
  }

  const requestClose = (): void => {
    if (isDirty()) {
      setDiscardTarget('modal')
      setDiscardCursor(0)
      setConfirmDiscard(true)
    } else {
      props.onClose()
    }
  }

  useKeyboard((evt: KeyEvent) => {
    if (confirmDiscard()) {
      if (evt.name === 'escape' || evt.name === 'n' || evt.name === '2') {
        setConfirmDiscard(false)
        consumeModalKey(evt)
      } else if (evt.name === 'up' || evt.name === 'left') {
        setDiscardCursor(0)
        consumeModalKey(evt)
      } else if (evt.name === 'down' || evt.name === 'right') {
        setDiscardCursor(1)
        consumeModalKey(evt)
      } else if (evt.name === 'y' || evt.name === '1' || isModalEnterKey(evt)) {
        const pick = evt.name === 'y' || evt.name === '1' ? 0 : discardCursor()
        const target = discardTarget()
        setConfirmDiscard(false)
        if (pick === 0) {
          setEditingField(null)
          setEditDraft('')
          setEditSeed('')
          setInstallSpec('')
          setInstallingBundle(false)
          setEditingMarketIndexes(false)
          setMarketIndexesDraft('')
          setMarketIndexesSeed('')
          setLocalSettingsErr('')
          props.onDirtyChange?.(false)
          if (target === 'modal') props.onClose()
        }
        consumeModalKey(evt)
      }
      return
    }
    if (pendingRemoveBundle() !== null) {
      if (evt.name === 'escape' || evt.name === 'n' || evt.name === '2') {
        setPendingRemoveBundle(null)
        consumeModalKey(evt)
      } else if (evt.name === 'up' || evt.name === 'left') {
        setRemoveBundleCursor(0)
        consumeModalKey(evt)
      } else if (evt.name === 'down' || evt.name === 'right') {
        setRemoveBundleCursor(1)
        consumeModalKey(evt)
      } else if (evt.name === 'y' || evt.name === '1' || isModalEnterKey(evt)) {
        const pick = evt.name === 'y' || evt.name === '1' ? 0 : removeBundleCursor()
        const targetName = pendingRemoveBundle()
        setPendingRemoveBundle(null)
        if (pick === 0 && targetName) {
          setLocalPluginErr('')
          void props.bridge.removePluginBundle?.(targetName)
        }
        consumeModalKey(evt)
      }
      return
    }
    if (installingBundle()) {
      if (evt.name === 'escape') {
        if (installSpec().trim().length > 0) {
          setDiscardTarget('field')
          setDiscardCursor(0)
          setConfirmDiscard(true)
        } else {
          setInstallingBundle(false)
          setInstallSpec('')
        }
        consumeModalKey(evt)
      }
      return
    }
    if (editingMarketIndexes()) {
      if (evt.name === 'escape') {
        if (marketIndexesDraft() !== marketIndexesSeed()) {
          setDiscardTarget('field')
          setDiscardCursor(0)
          setConfirmDiscard(true)
        } else {
          setEditingMarketIndexes(false)
          setMarketFilterFocused(true)
        }
        consumeModalKey(evt)
      }
      return
    }
    if (editingField() !== null) {
      if (evt.name === 'escape') {
        if (isDirty()) {
          setDiscardTarget('field')
          setDiscardCursor(0)
          setConfirmDiscard(true)
        } else {
          setEditingField(null)
          setLocalSettingsErr('')
        }
        consumeModalKey(evt)
      }
      return
    }
    if (evt.name === 'escape') {
      requestClose()
      consumeModalKey(evt)
      return
    }
    if (evt.name === 'tab') {
      const order: readonly ('bundles' | 'market' | 'configs')[] = ['bundles', 'market', 'configs']
      setTab(order[(order.indexOf(tab()) + (evt.shift ? -1 : 1) + order.length) % order.length]!)
      consumeModalKey(evt)
      return
    }
    if (evt.ctrl && evt.name === 'r') {
      void props.bridge.refreshPluginConfigs()
      void props.bridge.refreshFleet?.()
      if (tab() === 'market') runMarketSearch(marketQuery())
      consumeModalKey(evt)
      return
    }

    if (tab() === 'market') {
      if (!marketFilterFocused() && !evt.ctrl && !evt.meta && evt.sequence === '/') {
        setMarketFilterFocused(true)
        consumeModalKey(evt)
        return
      }
      if (
        (!marketFilterFocused() || marketQuery().length === 0)
        && !evt.ctrl
        && !evt.meta
        && evt.name === 'u'
      ) {
        openMarketIndexEditor()
        consumeModalKey(evt)
        return
      }
      if (
        !marketFilterFocused()
        && ((!evt.ctrl && !evt.meta && evt.name === 'i') || isModalEnterKey(evt))
      ) {
        installSelectedMarketPlugin()
        consumeModalKey(evt)
        return
      }
      const steppedMarket = stepListIndexWithMomentum(evt, marketIdx(), marketRows().length, {
        pageSize: 6,
        readOnlyKeys: !marketFilterFocused(),
      })
      if (steppedMarket !== null) {
        setMarketIdx(steppedMarket)
        setMarketFilterFocused(false)
        consumeModalKey(evt)
      }
      return
    }

    if (tab() === 'bundles') {
      const stepped = stepListIndexWithMomentum(evt, bundleIdx(), bundles().length, {
        pageSize: 6,
        readOnlyKeys: true,
      })
      if (stepped !== null) {
        setBundleIdx(stepped)
        consumeModalKey(evt)
        return
      }
      if (!evt.ctrl && !evt.meta && evt.name === 'i') {
        setInstallingBundle(true)
        consumeModalKey(evt)
        return
      }
      const curBundle = bundles()[clampModalIndex(bundleIdx(), bundles().length)]
      if (!curBundle) return
      const isProtected = Boolean(curBundle.protectedReason) || curBundle.name === '@local/dsh-opencode-tui'
      if (isModalEnterKey(evt) || evt.name === 'space' || evt.sequence === ' ') {
        if (curBundle.enabled && isProtected) {
          const msg =
            curBundle.protectedReason
            || (props.isEn
              ? 'Core host or active TUI bundle cannot be disabled'
              : '核心宿主或当前 TUI 插件受自禁用保护，不可停用')
          setLocalPluginErr(msg)
          props.bridge.setInlineError?.('plugin', msg)
        } else {
          setLocalPluginErr('')
          props.bridge.clearInlineError?.('plugin')
          void props.bridge.setPluginBundleEnabled?.(curBundle.name, !curBundle.enabled)
        }
        consumeModalKey(evt)
        return
      }
      if (!evt.ctrl && !evt.meta && (evt.name === 'd' || evt.name === 'delete')) {
        if (isProtected) {
          const msg =
            curBundle.protectedReason
            || (props.isEn ? 'Protected core bundle cannot be removed' : '核心受保护插件不可卸载')
          setLocalPluginErr(msg)
          props.bridge.setInlineError?.('plugin', msg)
        } else {
          setRemoveBundleCursor(0)
          setPendingRemoveBundle(curBundle.name)
        }
        consumeModalKey(evt)
      }
      return
    }

    if (evt.name === 'left' || evt.name === 'right') {
      setConfigPane((p) => (p === 'entries' && activeFields().length > 0 ? 'fields' : 'entries'))
      consumeModalKey(evt)
      return
    }
    if (configPane() === 'entries') {
      const stepped = stepListIndexWithMomentum(evt, navIdx(), navNodes().length, {
        pageSize: 6,
        readOnlyKeys: true,
      })
      if (stepped !== null) {
        setNavIdx(stepped)
        setFieldIdx(0)
        consumeModalKey(evt)
      } else if (isModalEnterKey(evt) && activeFields().length > 0) {
        setConfigPane('fields')
        consumeModalKey(evt)
      }
      return
    }
    const steppedField = stepListIndexWithMomentum(evt, fieldIdx(), activeFields().length, {
      pageSize: 6,
      readOnlyKeys: true,
    })
    if (steppedField !== null) {
      setFieldIdx(steppedField)
      consumeModalKey(evt)
      return
    }
    if (isModalEnterKey(evt) || evt.name === 'space' || evt.sequence === ' ') {
      activateActiveField()
      consumeModalKey(evt)
    }
  })

  const currentCount = createMemo(() =>
    tab() === 'bundles'
      ? bundles().length
      : tab() === 'market'
        ? marketRows().length
        : configPane() === 'entries'
          ? navNodes().length
          : activeFields().length,
  )
  const positionText = createMemo(() =>
    tab() === 'bundles'
      ? formatListPositionIndicator(bundleIdx(), bundles().length, props.isEn)
      : tab() === 'market'
        ? formatListPositionIndicator(marketIdx(), marketRows().length, props.isEn)
        : configPane() === 'entries'
          ? formatListPositionIndicator(navIdx(), navNodes().length, props.isEn)
          : formatListPositionIndicator(fieldIdx(), activeFields().length, props.isEn),
  )

  const activeMarketEntry = createMemo(
    () => marketRows()[clampModalIndex(marketIdx(), marketRows().length)],
  )

  const footerActions = createMemo<ModalFooterActionsConfig>(() => {
    const en = props.isEn
    if (confirmDiscard() || pendingRemoveBundle() !== null) {
      return {
        secondary: [{ label: en ? 'choose' : '选择', key: '↑/↓' }],
        primary: [
          { label: en ? 'confirm' : '确认', key: 'enter' },
          { label: en ? 'back' : '返回', key: 'esc' },
        ],
      }
    }
    if (tab() === 'bundles') {
      return {
        secondary: [
          { label: en ? 'install' : '安装插件', key: 'i', onPress: () => setInstallingBundle(true) },
          { label: en ? 'remove' : '卸载', key: 'd' },
          { label: en ? 'section' : '切换分栏', key: 'tab' },
        ],
        primary: [
          { label: en ? 'toggle' : '启停', key: 'enter' },
          { label: en ? 'close' : '关闭', key: 'esc', onPress: requestClose },
        ],
      }
    }
    if (tab() === 'market') {
      if (editingMarketIndexes()) {
        return {
          secondary: [],
          primary: [
            { label: en ? 'save URLs' : '保存索引源', key: 'enter', onPress: commitMarketIndexes },
            { label: en ? 'cancel' : '取消', key: 'esc', onPress: () => setEditingMarketIndexes(false) },
          ],
        }
      }
      return {
        secondary: [
          { label: en ? 'select' : '选择', key: '↑/↓' },
          { label: en ? 'index URLs' : '市场索引源', key: 'u', onPress: openMarketIndexEditor },
          { label: en ? 'refresh' : '刷新', key: 'ctrl+r' },
          { label: en ? 'section' : '切换分栏', key: 'tab' },
        ],
        primary: [
          { label: en ? 'install' : '安装', key: 'enter/i', onPress: installSelectedMarketPlugin },
          { label: en ? 'close' : '关闭', key: 'esc', onPress: requestClose },
        ],
      }
    }
    return {
      secondary: [
        { label: en ? 'pane' : '切换栏位', key: '←/→' },
        { label: en ? 'section' : '切换分栏', key: 'tab' },
      ],
      primary: [
        { label: en ? 'edit' : '编辑/切换', key: 'enter', onPress: activateActiveField },
        { label: en ? 'close' : '关闭', key: 'esc', onPress: requestClose },
      ],
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={92}
      palette={props.palette}
      title={props.isEn ? 'Plugins, Market & Live Settings' : '插件包、插件市场与实时配置'}
      positionText={positionText()}
      listLength={currentCount()}
      errorText={
        (tab() === 'bundles' || tab() === 'market'
          ? props.bridge.state.inlineErrors?.plugin || localPluginErr()
          : props.bridge.state.inlineErrors?.settings || localSettingsErr()) || undefined
      }
      footerActions={footerActions()}
      onDismiss={requestClose}
    >
      <ModalTabStrip
        active={tab()}
        palette={props.palette}
        onSelect={(next) => setTab(next)}
        tabs={[
          { id: 'bundles', label: props.isEn ? 'Plugin Bundles' : '已装插件' },
          { id: 'market', label: props.isEn ? 'Market' : '插件市场' },
          { id: 'configs', label: props.isEn ? 'Live Settings' : '实时配置表单' },
        ]}
      />
      <Show
        when={!confirmDiscard() && pendingRemoveBundle() === null}
        fallback={
          <Show
            when={confirmDiscard()}
            fallback={
              <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
                <text fg={props.palette.fgWarning}>
                  {props.isEn
                    ? `Confirm uninstalling plugin bundle ${pendingRemoveBundle()}?`
                    : `确认卸载插件包 ${pendingRemoveBundle()} 吗？`}
                </text>
                <ModalSelectableRow
                  active={removeBundleCursor() === 0}
                  left={props.isEn ? 'Confirm uninstall' : '确认卸载'}
                  right="1 / y"
                  palette={props.palette}
                  leftColor={props.palette.fgDanger}
                  maxCols={Math.max(12, rowCols() - 4)}
                  onSelect={() => {
                    const targetName = pendingRemoveBundle()
                    setPendingRemoveBundle(null)
                    if (targetName) {
                      setLocalPluginErr('')
                      void props.bridge.removePluginBundle?.(targetName)
                    }
                  }}
                />
                <ModalSelectableRow
                  active={removeBundleCursor() === 1}
                  left={props.isEn ? 'Cancel' : '取消'}
                  right="2 / n / Esc"
                  palette={props.palette}
                  maxCols={Math.max(12, rowCols() - 4)}
                  onSelect={() => setPendingRemoveBundle(null)}
                />
              </box>
            }
          >
            <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
              <text fg={props.palette.fgWarning}>
                {props.isEn
                  ? 'You have unsaved configuration changes.'
                  : '当前字段存在未保存的配置修改，请选择后续操作：'}
              </text>
              <ModalSelectableRow
                active={discardCursor() === 0}
                left={props.isEn ? 'Discard unsaved changes' : '放弃未保存修改'}
                right="1 / y"
                palette={props.palette}
                leftColor={props.palette.fgDanger}
                maxCols={Math.max(12, rowCols() - 4)}
                onSelect={() => {
                  const target = discardTarget()
                  setConfirmDiscard(false)
                  setEditingField(null)
                  setEditDraft('')
                  setEditSeed('')
                  setInstallSpec('')
                  setInstallingBundle(false)
                  setEditingMarketIndexes(false)
                  setMarketIndexesDraft('')
                  setMarketIndexesSeed('')
                  setLocalSettingsErr('')
                  props.onDirtyChange?.(false)
                  if (target === 'modal') props.onClose()
                }}
              />
              <ModalSelectableRow
                active={discardCursor() === 1}
                left={props.isEn ? 'Keep editing' : '继续编辑'}
                right="2 / n / Esc"
                palette={props.palette}
                maxCols={Math.max(12, rowCols() - 4)}
                onSelect={() => setConfirmDiscard(false)}
              />
            </box>
          </Show>
        }
      >
        <Switch>
          <Match when={tab() === 'bundles'}>
            <Show
              when={bundles().length > 0}
              fallback={
                <text fg={props.palette.fgMuted}>
                  {props.isEn ? 'No plugin bundles reported' : '当前未读取到插件包列表'}
                </text>
              }
            >
              <box flexDirection="column" width="100%">
                <For each={sliceModalWindow(bundles(), clampModalIndex(bundleIdx(), bundles().length), 8)}>
                  {(entry) => {
                    const b = entry.item
                    const guard = b.protectedReason || b.name === '@local/dsh-opencode-tui'
                    return (
                      <ModalSelectableRow
                        active={entry.index === clampModalIndex(bundleIdx(), bundles().length)}
                        current={b.enabled}
                        left={`${b.title ?? b.name} (${b.name})${guard ? (props.isEn ? ' · protected' : ' · 核心保护') : ''}`}
                        right={
                          b.enabled
                            ? props.isEn
                              ? 'Enabled'
                              : '已启用'
                            : props.isEn
                              ? 'Disabled'
                              : '已停用'
                        }
                        palette={props.palette}
                        rightColor={b.enabled ? props.palette.fgSuccess : props.palette.fgMuted}
                        maxCols={rowCols()}
                        onSelect={() => setBundleIdx(entry.index)}
                      />
                    )
                  }}
                </For>
              </box>
            </Show>
            <Show when={installingBundle()}>
              <ModalFilterInput
                value={installSpec()}
                placeholder={
                  props.isEn ? 'npm package spec or Git URL to install' : '输入要安装的插件包名称或 Git 地址'
                }
                palette={props.palette}
                onInput={setInstallSpec}
                onSubmit={() => {
                  const s = installSpec().trim()
                  if (s) void props.bridge.installPluginBundle?.(s)
                  setInstallSpec('')
                  setInstallingBundle(false)
                }}
              />
            </Show>
          </Match>

          <Match when={tab() === 'market'}>
            <Show
              when={!editingMarketIndexes()}
              fallback={
                <ModalFilterInput
                  prefix={props.isEn ? 'Index URLs:' : '市场索引源:'}
                  value={marketIndexesDraft()}
                  placeholder={
                    props.isEn
                      ? 'Enter comma-separated plugin market index URLs'
                      : '输入插件市场索引 JSON URL（多个用逗号分隔）'
                  }
                  palette={props.palette}
                  onInput={setMarketIndexesDraft}
                  onSubmit={commitMarketIndexes}
                />
              }
            >
              <ModalFilterInput
                value={marketQuery()}
                focused={marketFilterFocused()}
                placeholder={
                  props.isEn ? 'Search plugin market by package name or keyword' : '搜索插件市场包名、标题或关键词'
                }
                palette={props.palette}
                onMouseDown={() => setMarketFilterFocused(true)}
                onInput={(val) => {
                  setMarketQuery(val)
                  setMarketIdx(0)
                  setMarketFilterFocused(true)
                  runMarketSearch(val)
                }}
                onSubmit={installSelectedMarketPlugin}
              />
            </Show>
            <Show when={marketWarningText().length > 0}>
              <box backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2} width="100%">
                <text fg={props.palette.fgWarning} wrapMode="word">
                  {`⚠ ${marketWarningText()}`}
                </text>
              </box>
            </Show>
            <Show
              when={marketRows().length > 0}
              fallback={
                <text fg={props.palette.fgMuted} wrapMode="word">
                  {props.isEn
                    ? 'No plugin market index configured or matched; press i on the Plugin Bundles tab to install directly by package name or Git URL.'
                    : '当前未配置或未检索到插件市场索引，可在已装插件页按 i 直接输入包名或 Git 地址安装'}
                </text>
              }
            >
              <box flexDirection="column" width="100%">
                <For each={sliceModalWindow(marketRows(), clampModalIndex(marketIdx(), marketRows().length), 7)}>
                  {(entry) => {
                    const r = entry.item
                    const statusLabel = r.installed
                      ? props.isEn
                        ? 'Installed'
                        : '已安装'
                      : !r.compatible
                        ? props.isEn
                          ? 'Incompatible'
                          : '版本不兼容'
                        : props.isEn
                          ? 'Enter to install'
                          : 'Enter 安装'
                    const statusColor = r.installed
                      ? props.palette.fgSuccess
                      : !r.compatible
                        ? props.palette.fgWarning
                        : props.palette.fgAccent
                    return (
                      <ModalSelectableRow
                        active={entry.index === clampModalIndex(marketIdx(), marketRows().length)}
                        current={r.installed}
                        left={`${r.title || r.name} (${r.version})`}
                        right={statusLabel}
                        palette={props.palette}
                        rightColor={statusColor}
                        maxCols={rowCols()}
                        onSelect={() => {
                          setMarketFilterFocused(false)
                          if (entry.index === clampModalIndex(marketIdx(), marketRows().length)) installSelectedMarketPlugin()
                          else setMarketIdx(entry.index)
                        }}
                      />
                    )
                  }}
                </For>
              </box>
              <ModalDetailCaption
                text={
                  activeMarketEntry()
                    ? `${activeMarketEntry()!.description}${activeMarketEntry()!.installSpec ? ` · ${activeMarketEntry()!.installSpec}` : ''}`
                    : ''
                }
                palette={props.palette}
              />
            </Show>
          </Match>

          <Match when={tab() === 'configs'}>
            <box flexDirection="row" gap={2} width="100%">
              <box
                width={32}
                flexShrink={0}
                flexDirection="column"
                backgroundColor={props.palette.bgElevated}
                paddingLeft={1}
                paddingRight={1}
              >
                <text
                  fg={configPane() === 'entries' ? props.palette.fgBase : props.palette.fgMuted}
                  attributes={TextAttributes.BOLD}
                  wrapMode="none"
                  truncate={true}
                >
                  {`${props.isEn ? 'Plugins & Groups' : '插件与分组'} (${entries().length})`}
                </text>
                <For each={sliceModalWindow(navNodes(), clampModalIndex(navIdx(), navNodes().length), 8)}>
                  {(row) => (
                    <ModalSelectableRow
                      active={
                        configPane() === 'entries'
                        && row.index === clampModalIndex(navIdx(), navNodes().length)
                      }
                      left={`${'  '.repeat(row.item.depth)}${row.item.label}`}
                      right={row.item.right}
                      palette={props.palette}
                      maxCols={27}
                      onSelect={() => {
                        setConfigPane('entries')
                        setNavIdx(row.index)
                        setFieldIdx(0)
                      }}
                    />
                  )}
                </For>
              </box>
              <box
                flexGrow={1}
                flexDirection="column"
                backgroundColor={props.palette.bgElevated}
                paddingLeft={1}
                paddingRight={1}
              >
                <text
                  fg={configPane() === 'fields' ? props.palette.fgBase : props.palette.fgMuted}
                  attributes={TextAttributes.BOLD}
                  wrapMode="none"
                  truncate={true}
                >
                  {activeNavNode()
                    ? `${activeNavNode()!.entry.pluginName}${activeNavNode()!.depth > 0 ? ` · ${activeNavNode()!.label}` : ` (${formatConfigEntryTitle(activeNavNode()!.entry)})`}`
                    : props.isEn
                      ? 'Select a plugin or group'
                      : '请选择插件或配置分组'}
                </text>
                <Show
                  when={activeFields().length > 0}
                  fallback={
                    <text fg={props.palette.fgSubtle}>
                      {props.isEn ? 'No scalar fields in this group (select a child group on left)' : '当前分组无直接标量字段，可在左侧选择子分组'}
                    </text>
                  }
                >
                  <For each={sliceModalWindow(activeFields(), clampModalIndex(fieldIdx(), activeFields().length), 8)}>
                    {(fRow) => {
                      const focused = () =>
                        configPane() === 'fields'
                        && fRow.index === clampModalIndex(fieldIdx(), activeFields().length)
                      const curVal = () =>
                        activeEntry() ? readSchemaFieldValue(activeEntry()!, fRow.item) : undefined
                      return (
                        <ModalSelectableRow
                          active={focused()}
                          left={fRow.item.label}
                          right={formatSchemaFieldValue(fRow.item, curVal())}
                          palette={props.palette}
                          maxCols={Math.max(16, rowCols() - 36)}
                          onSelect={() => {
                            setConfigPane('fields')
                            if (focused()) activateActiveField()
                            else setFieldIdx(fRow.index)
                          }}
                        />
                      )
                    }}
                  </For>
                </Show>
                <Show when={editingField() !== null}>
                  <Show
                    when={editingField() !== null && isSecretSchemaField(editingField()!)}
                    fallback={
                      <ModalFilterInput
                        prefix={`${editingField()?.key ?? 'value'}:`}
                        value={editDraft()}
                        placeholder={
                          editingField()?.kind === 'string-array'
                            ? 'a, b, c'
                            : editingField()?.kind === 'json-fallback'
                              ? '{"key": "value"}'
                              : 'value'
                        }
                        palette={props.palette}
                        onInput={(val) => {
                          setEditDraft(val)
                          if (localSettingsErr()) setLocalSettingsErr('')
                        }}
                        onSubmit={() => commitFieldDraft()}
                      />
                    }
                  >
                    <MaskedSecretInputRow
                      label={editingField()?.key ?? 'secret'}
                      placeholder={props.isEn ? 'Enter secret value and press Enter' : '输入密钥值并按 Enter 保存'}
                      mode="secret"
                      focused={true}
                      palette={props.palette}
                      onChange={() => {
                        setEditDraft('***')
                        if (localSettingsErr()) setLocalSettingsErr('')
                      }}
                      onSubmit={(rawSecret) => commitFieldDraft(rawSecret)}
                      onCancel={() => {
                        setEditingField(null)
                        setEditDraft('')
                        setEditSeed('')
                      }}
                    />
                  </Show>
                </Show>
              </box>
            </box>
          </Match>
        </Switch>
      </Show>
    </ModalSurfaceShell>
  )
}

function localizeTodoStatus(status: string, isEn: boolean): string {
  if (isEn) return status.replace('_', ' ')
  switch (status) {
    case 'completed':
      return '已完成'
    case 'in_progress':
      return '进行中'
    case 'cancelled':
      return '已取消'
    default:
      return '待处理'
  }
}

function localizeJobOrSubagentStatus(status: string, isEn: boolean): string {
  if (isEn) return status
  switch (status) {
    case 'running':
      return '运行中'
    case 'idle':
      return '空闲'
    case 'completed':
      return '已完成'
    case 'killed':
    case 'cancelled':
      return '已终止'
    case 'failed':
    case 'error':
      return '失败'
    default:
      return '就绪'
  }
}

function localizeScheduleStatus(status: string, isEn: boolean): string {
  if (isEn) return status
  switch (status) {
    case 'active':
      return '启用中'
    case 'paused':
      return '已暂停'
    case 'ended':
      return '已结束'
    default:
      return '就绪'
  }
}

function localizeTeamTaskStatus(status: TeamTaskRow['status'], isEn: boolean): string {
  if (isEn) return status.replace('_', ' ')
  switch (status) {
    case 'completed':
      return '已完成'
    case 'in_progress':
      return '进行中'
    case 'deleted':
      return '已移除'
    default:
      return '待认领'
  }
}

type JobOrWorkflowEntry =
  | { readonly kind: 'job'; readonly job: BackgroundJobRow }
  | { readonly kind: 'workflow'; readonly wf: WorkflowRunRow }

function resolveTasksTab(subview?: string): 'goals' | 'subagents' | 'team' | 'jobs' | 'schedules' {
  if (subview === 'schedules' || subview === 'schedule') return 'schedules'
  if (subview === 'team') return 'team'
  if (subview === 'jobs' || subview === 'ptc') return 'jobs'
  if (subview === 'subagents') return 'subagents'
  return 'goals'
}

type PendingTaskConfirm =
  | { readonly kind: 'kill-job'; readonly id: string; readonly label: string }
  | { readonly kind: 'delete-schedule'; readonly id: string; readonly label: string }

function TasksAndSchedulesModal(props: {
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  isEn: boolean
  subview?: string
  itemId?: string
  onDirtyChange?: (dirty: boolean) => void
  onClose: () => void
}): JSX.Element {
  const [tab, setTab] = createSignal<'goals' | 'subagents' | 'team' | 'jobs' | 'schedules'>(resolveTasksTab(props.subview))
  const [selected, setSelected] = createSignal(0)
  const [steeringSessionId, setSteeringSessionId] = createSignal<string | null>(null)
  const [steerDraft, setSteerDraft] = createSignal('')
  const [pendingConfirm, setPendingConfirm] = createSignal<PendingTaskConfirm | null>(null)
  const [confirmCursor, setConfirmCursor] = createSignal(0)
  const [confirmDiscard, setConfirmDiscard] = createSignal(false)
  const [discardCursor, setDiscardCursor] = createSignal(0)
  const rowCols = createMemo(() => computeModalRowInnerCols(props.width, 84))

  createEffect(() => {
    if (props.subview !== undefined) {
      setTab(resolveTasksTab(props.subview))
      setSelected(0)
    }
  })
  const fleet = () => props.bridge.state.fleet
  const todos = createMemo(() => fleet()?.todos ?? [])
  const subagents = createMemo(() => fleet()?.subagents ?? [])
  const teamTasks = createMemo(() =>
    (fleet()?.teamTasks ?? []).filter((t) => t.status !== 'deleted'),
  )
  const shouldResumeModalGoal = (goal: GoalSummaryView): boolean =>
    goal.phase === 'paused' || goal.phase === 'blocked' || goal.activation === 'disarmed'

  const teamBoardWarnings = createMemo<readonly string[]>(() => {
    const seen = new Set<string>()
    const out: string[] = []
    for (const task of teamTasks()) {
      for (const warn of task.writeScopeWarnings ?? []) {
        const clean = warn.trim()
        if (clean.length > 0 && !seen.has(clean)) {
          seen.add(clean)
          out.push(clean)
        }
      }
    }
    return out
  })

  const jobAndWorkflowRows = createMemo<readonly JobOrWorkflowEntry[]>(() => {
    const wfs = fleet()?.workflows ?? []
    const wfJobIds = new Set<string>()
    const wfNames = new Set<string>()
    for (const wf of wfs) {
      if (wf.jobId) wfJobIds.add(wf.jobId)
      if (wf.runId) wfJobIds.add(wf.runId)
      if (wf.name) wfNames.add(wf.name)
    }
    const dedupedJobs = (fleet()?.jobs ?? []).filter((job) => {
      if (job.kind !== 'workflow') return true
      if (wfJobIds.has(job.jobId)) return false
      if (job.label && wfNames.has(job.label)) return false
      return true
    })
    return [
      ...dedupedJobs.map((job): JobOrWorkflowEntry => ({ kind: 'job', job })),
      ...wfs.map((wf): JobOrWorkflowEntry => ({ kind: 'workflow', wf })),
    ]
  })
  const schedules = createMemo(() => fleet()?.schedules ?? [])

  const currentLen = createMemo(() =>
    tab() === 'goals'
      ? todos().length
      : tab() === 'subagents'
        ? subagents().length
        : tab() === 'team'
          ? teamTasks().length
          : tab() === 'jobs'
            ? jobAndWorkflowRows().length
            : schedules().length,
  )
  const activeIdx = createMemo(() => clampModalIndex(selected(), currentLen()))

  const isDirty = createMemo(() => steeringSessionId() !== null && steerDraft().trim().length > 0)
  createEffect(() => props.onDirtyChange?.(isDirty()))
  onCleanup(() => props.onDirtyChange?.(false))

  createEffect(() => {
    const targetItem = props.itemId?.trim()
    if (!targetItem) return
    if (tab() === 'schedules') {
      const idx = schedules().findIndex((s) => s.id === targetItem)
      if (idx >= 0) setSelected(idx)
    } else if (tab() === 'jobs') {
      const idx = jobAndWorkflowRows().findIndex((r) => (r.kind === 'job' ? r.job.jobId === targetItem : r.wf.runId === targetItem))
      if (idx >= 0) setSelected(idx)
    } else if (tab() === 'subagents') {
      const idx = subagents().findIndex((s) => s.sessionId === targetItem || s.name === targetItem)
      if (idx >= 0) setSelected(idx)
    }
  })

  const requestClose = (): void => {
    if (isDirty()) {
      setDiscardCursor(0)
      setConfirmDiscard(true)
    } else {
      props.onClose()
    }
  }

  const executePendingConfirm = (confirm: PendingTaskConfirm): void => {
    if (confirm.kind === 'kill-job') {
      void props.bridge.killBackgroundJob?.(confirm.id)
    } else {
      void props.bridge.manageScheduleTask?.('delete', confirm.id)
    }
  }

  const submitSubagentSteer = (): void => {
    const targetSid = steeringSessionId()
    const text = steerDraft().trim()
    setSteeringSessionId(null)
    setSteerDraft('')
    if (targetSid && text.length > 0) {
      void props.bridge.steerSubagent?.(targetSid, text)
    }
  }

  useKeyboard((evt: KeyEvent) => {
    if (confirmDiscard()) {
      if (evt.name === 'escape' || evt.name === 'n' || evt.name === '2') {
        setConfirmDiscard(false)
        consumeModalKey(evt)
      } else if (evt.name === 'up' || evt.name === 'left') {
        setDiscardCursor(0)
        consumeModalKey(evt)
      } else if (evt.name === 'down' || evt.name === 'right') {
        setDiscardCursor(1)
        consumeModalKey(evt)
      } else if (evt.name === 'y' || evt.name === '1' || isModalEnterKey(evt)) {
        const pick = evt.name === 'y' || evt.name === '1' ? 0 : discardCursor()
        setConfirmDiscard(false)
        if (pick === 0) {
          setSteeringSessionId(null)
          setSteerDraft('')
          props.onDirtyChange?.(false)
          props.onClose()
        }
        consumeModalKey(evt)
      }
      return
    }
    const pending = pendingConfirm()
    if (pending !== null) {
      if (evt.name === 'escape' || evt.name === 'n' || evt.name === '2') {
        setPendingConfirm(null)
        consumeModalKey(evt)
      } else if (evt.name === 'up' || evt.name === 'left') {
        setConfirmCursor(0)
        consumeModalKey(evt)
      } else if (evt.name === 'down' || evt.name === 'right') {
        setConfirmCursor(1)
        consumeModalKey(evt)
      } else if (evt.name === 'y' || evt.name === '1' || isModalEnterKey(evt)) {
        const pick = evt.name === 'y' || evt.name === '1' ? 0 : confirmCursor()
        setPendingConfirm(null)
        if (pick === 0) executePendingConfirm(pending)
        consumeModalKey(evt)
      }
      return
    }
    if (steeringSessionId() !== null) {
      if (evt.name === 'escape') {
        if (steerDraft().trim().length > 0) {
          setDiscardCursor(0)
          setConfirmDiscard(true)
        } else {
          setSteeringSessionId(null)
          setSteerDraft('')
        }
        consumeModalKey(evt)
      }
      return
    }
    if (evt.name === 'escape') {
      requestClose()
      consumeModalKey(evt)
      return
    }
    if (evt.name === 'tab') {
      const order: readonly ('goals' | 'subagents' | 'team' | 'jobs' | 'schedules')[] = [
        'goals',
        'subagents',
        'team',
        'jobs',
        'schedules',
      ]
      setTab(order[(order.indexOf(tab()) + (evt.shift ? -1 : 1) + order.length) % order.length]!)
      setSelected(0)
      consumeModalKey(evt)
      return
    }
    if (evt.ctrl && evt.name === 'r') {
      void props.bridge.refreshFleet?.()
      consumeModalKey(evt)
      return
    }
    const stepped = stepListIndexWithMomentum(evt, activeIdx(), currentLen(), {
      pageSize: 6,
      readOnlyKeys: true,
    })
    if (stepped !== null) {
      setSelected(stepped)
      consumeModalKey(evt)
      return
    }
    if (tab() === 'goals' && isModalEnterKey(evt) && fleet()?.activeGoal) {
      const goal = fleet()!.activeGoal!
      void props.bridge.pauseResumeGoal?.(shouldResumeModalGoal(goal) ? 'resume' : 'pause')
      consumeModalKey(evt)
      return
    }
    if (tab() === 'subagents') {
      const sub = subagents()[activeIdx()]
      if (!sub) return
      if (isModalEnterKey(evt)) {
        if (sub.sessionId) {
          props.onClose()
          if (props.bridge.inspectSubagent) {
            void props.bridge.inspectSubagent(sub.sessionId)
          }
        }
        consumeModalKey(evt)
        return
      }
      if (!evt.ctrl && !evt.meta && evt.name === 's') {
        setSteeringSessionId(sub.sessionId)
        setSteerDraft('')
        consumeModalKey(evt)
        return
      }
      if (!evt.ctrl && !evt.meta && evt.name === 'x') {
        void props.bridge.interruptSubagent?.(sub.sessionId)
        consumeModalKey(evt)
      }
      return
    }
    if (tab() === 'team') {
      if (!evt.ctrl && !evt.meta && evt.name === 'e') {
        void props.bridge.setAgentTeamEnabled?.(!Boolean(fleet()?.teamEnabled))
        consumeModalKey(evt)
      }
      return
    }
    if (tab() === 'jobs' && (isModalEnterKey(evt) || (!evt.ctrl && !evt.meta && evt.name === 'x'))) {
      const entry = jobAndWorkflowRows()[activeIdx()]
      if (entry?.kind === 'job' && entry.job.status === 'running') {
        setConfirmCursor(0)
        setPendingConfirm({ kind: 'kill-job', id: entry.job.jobId, label: entry.job.label })
      } else if (entry?.kind === 'workflow' && entry.wf.status === 'running') {
        void props.bridge.cancelWorkflowRun?.(entry.wf.runId)
      }
      consumeModalKey(evt)
      return
    }
    if (tab() === 'schedules') {
      const sched = schedules()[activeIdx()]
      if (!sched) return
      if (isModalEnterKey(evt)) {
        void props.bridge.manageScheduleTask?.(sched.status === 'paused' ? 'resume' : 'pause', sched.id)
        consumeModalKey(evt)
      } else if (!evt.ctrl && !evt.meta && (evt.name === 'd' || evt.name === 'delete')) {
        setConfirmCursor(0)
        setPendingConfirm({ kind: 'delete-schedule', id: sched.id, label: sched.title })
        consumeModalKey(evt)
      }
    }
  })

  const selectedTeamTask = createMemo(() => teamTasks()[activeIdx()])
  const selectedJobOrWfPreview = createMemo(() => {
    const sel = jobAndWorkflowRows()[activeIdx()]
    if (!sel) return ''
    if (sel.kind === 'job') return sel.job.outputPreview ?? ''
    const lastLog = sel.wf.logs[sel.wf.logs.length - 1]
    return lastLog ?? sel.wf.description ?? ''
  })

  const footerActions = createMemo<ModalFooterActionsConfig>(() => {
    const en = props.isEn
    if (steeringSessionId() !== null) {
      return {
        secondary: [],
        primary: [
          { label: en ? 'send steer' : '发送引导', key: 'enter' },
          { label: en ? 'cancel' : '取消', key: 'esc' },
        ],
      }
    }
    if (tab() === 'subagents') {
      return {
        secondary: [
          { label: en ? 'steer' : '引导', key: 's' },
          { label: en ? 'interrupt' : '中断', key: 'x' },
          { label: en ? 'section' : '切换分栏', key: 'tab' },
        ],
        primary: [
          { label: en ? 'inspect' : '查看会话', key: 'enter' },
          { label: en ? 'close' : '关闭', key: 'esc' },
        ],
      }
    }
    if (tab() === 'team') {
      return {
        secondary: [
          { label: en ? 'toggle team' : '切换团队开关', key: 'e' },
          { label: en ? 'section' : '切换分栏', key: 'tab' },
          { label: en ? 'refresh' : '刷新', key: 'ctrl+r' },
        ],
        primary: [{ label: en ? 'close' : '关闭', key: 'esc' }],
      }
    }
    return {
      secondary: [
        { label: en ? 'browse' : '浏览', key: '↑/↓' },
        { label: en ? 'section' : '切换分栏', key: 'tab' },
        { label: en ? 'refresh' : '刷新', key: 'ctrl+r' },
      ],
      primary: [
        { label: en ? 'action' : '执行操作', key: 'enter' },
        { label: en ? 'close' : '关闭', key: 'esc' },
      ],
    }
  })

  return (
    <ModalSurfaceShell
      width={props.width}
      height={props.height}
      dialogWidth={84}
      palette={props.palette}
      title={props.isEn ? 'Goals, Subagents, Team, Jobs & Schedules' : '目标、子代理、协作看板、后台工作流与定时任务'}
      positionText={formatListPositionIndicator(activeIdx(), currentLen(), props.isEn)}
      listLength={currentLen()}
      onDismiss={requestClose}
      footerActions={footerActions()}
    >
      <ModalTabStrip
        active={tab()}
        palette={props.palette}
        onSelect={(next) => {
          setTab(next)
          setSelected(0)
        }}
        tabs={[
          { id: 'goals', label: props.isEn ? 'Goals' : '目标待办' },
          { id: 'subagents', label: props.isEn ? 'Subagents' : '子代理' },
          { id: 'team', label: props.isEn ? 'Team' : '协作看板' },
          { id: 'jobs', label: props.isEn ? 'Jobs & Workflows' : '后台与工作流' },
          { id: 'schedules', label: props.isEn ? 'Schedules' : '定时任务' },
        ]}
      />
      <Show
        when={!confirmDiscard() && pendingConfirm() === null}
        fallback={
          <Show
            when={confirmDiscard()}
            fallback={
              <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
                <text fg={props.palette.fgWarning}>
                  {pendingConfirm()?.kind === 'kill-job'
                    ? (props.isEn
                      ? `Confirm terminating running job "${pendingConfirm()?.label}"?`
                      : `确认终止运行中的任务 "${pendingConfirm()?.label}" 吗？`)
                    : (props.isEn
                      ? `Confirm deleting schedule "${pendingConfirm()?.label}"?`
                      : `确认删除定时任务 "${pendingConfirm()?.label}" 吗？`)}
                </text>
                <ModalSelectableRow
                  active={confirmCursor() === 0}
                  left={pendingConfirm()?.kind === 'kill-job'
                    ? (props.isEn ? 'Confirm terminate' : '确认终止')
                    : (props.isEn ? 'Confirm delete' : '确认删除')}
                  right="1 / y"
                  palette={props.palette}
                  leftColor={props.palette.fgDanger}
                  maxCols={Math.max(12, rowCols() - 4)}
                  onSelect={() => {
                    const p = pendingConfirm()
                    setPendingConfirm(null)
                    if (p) executePendingConfirm(p)
                  }}
                />
                <ModalSelectableRow
                  active={confirmCursor() === 1}
                  left={props.isEn ? 'Cancel' : '取消'}
                  right="2 / n / Esc"
                  palette={props.palette}
                  maxCols={Math.max(12, rowCols() - 4)}
                  onSelect={() => setPendingConfirm(null)}
                />
              </box>
            }
          >
            <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
              <text fg={props.palette.fgWarning}>
                {props.isEn ? 'Discard unsaved steer instruction?' : '存在未发送的子代理引导消息，确认放弃并关闭吗？'}
              </text>
              <ModalSelectableRow
                active={discardCursor() === 0}
                left={props.isEn ? 'Discard steer draft' : '放弃未发送引导'}
                right="1 / y"
                palette={props.palette}
                leftColor={props.palette.fgDanger}
                maxCols={Math.max(12, rowCols() - 4)}
                onSelect={() => {
                  setConfirmDiscard(false)
                  setSteeringSessionId(null)
                  setSteerDraft('')
                  props.onDirtyChange?.(false)
                  props.onClose()
                }}
              />
              <ModalSelectableRow
                active={discardCursor() === 1}
                left={props.isEn ? 'Keep editing' : '继续编辑'}
                right="2 / n / Esc"
                palette={props.palette}
                maxCols={Math.max(12, rowCols() - 4)}
                onSelect={() => setConfirmDiscard(false)}
              />
            </box>
          </Show>
        }
      >
      <Switch>
        <Match when={tab() === 'goals'}>
          <Show
            when={Boolean(fleet()?.activeGoal)}
            fallback={
              <text fg={props.palette.fgMuted}>
                {props.isEn ? 'No active session goal' : '当前会话未设置活动目标'}
              </text>
            }
          >
            <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
              <text fg={props.palette.fgAccent} attributes={TextAttributes.BOLD} wrapMode="word">
                {(() => {
                  const goal = fleet()!.activeGoal!
                  const disarmedTag =
                    goal.phase === 'active' && goal.activation === 'disarmed'
                      ? (props.isEn ? ' · disarmed' : ' · 待唤醒')
                      : ''
                  const actionHint = shouldResumeModalGoal(goal)
                    ? (props.isEn ? '[Enter: Resume]' : '[Enter: 继续]')
                    : (props.isEn ? '[Enter: Pause]' : '[Enter: 暂停]')
                  return `(${localizeGoalPhase(goal.phase, props.isEn)}${disarmedTag}) ${goal.objective} · ${goal.roundsStarted}/${goal.maxGoalRounds} · ${actionHint}`
                })()}
              </text>
              <Show when={Boolean(fleet()?.activeGoal?.blockedReason)}>
                <text fg={props.palette.fgWarning} wrapMode="word">
                  {fleet()?.activeGoal?.blockedReason?.message}
                </text>
              </Show>
            </box>
          </Show>
          <Show
            when={todos().length > 0}
            fallback={
              <text fg={props.palette.fgSubtle}>
                {props.isEn ? 'No todo items recorded' : '暂无待办事项'}
              </text>
            }
          >
            <box flexDirection="column" width="100%">
              <For each={sliceModalWindow(todos(), activeIdx(), 7)}>
                {(entry) => {
                  const marker =
                    entry.item.status === 'completed'
                      ? '✓'
                      : entry.item.status === 'in_progress'
                        ? '▶'
                        : '·'
                  return (
                    <ModalSelectableRow
                      active={entry.index === activeIdx()}
                      left={`${marker} ${entry.item.content}`}
                      right={localizeTodoStatus(entry.item.status, props.isEn)}
                      palette={props.palette}
                      maxCols={rowCols()}
                    />
                  )
                }}
              </For>
            </box>
          </Show>
        </Match>

        <Match when={tab() === 'subagents'}>
          <Show when={fleet()?.subagentCapacity !== undefined}>
            <box backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2} height={1}>
              <text fg={props.palette.fgMuted} wrapMode="none" truncate={true}>
                {props.isEn
                  ? `Concurrency slots: ${fleet()!.subagentCapacity!.running}/${fleet()!.subagentCapacity!.limit}`
                  : `并发槽位: ${fleet()!.subagentCapacity!.running}/${fleet()!.subagentCapacity!.limit}`}
              </text>
            </box>
          </Show>
          <Show
            when={subagents().length > 0}
            fallback={
              <text fg={props.palette.fgMuted}>
                {props.isEn ? 'No subagents active in this session' : '当前会话无活动子代理'}
              </text>
            }
          >
            <box flexDirection="column" width="100%">
              <For each={sliceModalWindow(subagents(), activeIdx(), 7)}>
                {(entry) => {
                  const sub = entry.item
                  const elapsedSuffix =
                    typeof sub.elapsedMs === 'number' && Number.isFinite(sub.elapsedMs) && sub.elapsedMs >= 0
                      ? ` · ${(sub.elapsedMs / 1000).toFixed(1)}s`
                      : ''
                  return (
                    <ModalSelectableRow
                      active={steeringSessionId() === null && entry.index === activeIdx()}
                      current={sub.status === 'running' || Boolean(sub.activeTurn)}
                      left={`${sub.name}${sub.role ? ` (${sub.role})` : ''}${sub.label ? ` · ${sub.label}` : ''}${sub.teamName ? ` · ${sub.teamName}` : ''}`}
                      right={`${localizeJobOrSubagentStatus(sub.status, props.isEn)}${sub.continuable ? (props.isEn ? ' · continuable' : ' · 可续接') : ''}${elapsedSuffix}${sub.model ? ` · ${sub.model}` : ''}`}
                      palette={props.palette}
                      maxCols={rowCols()}
                      onSelect={() => {
                        if (entry.index === activeIdx() && sub.sessionId && props.bridge.inspectSubagent) {
                          props.onClose()
                          void props.bridge.inspectSubagent(sub.sessionId)
                        } else {
                          setSelected(entry.index)
                        }
                      }}
                    />
                  )
                }}
              </For>
            </box>
            <Show when={steeringSessionId() !== null}>
              <ModalFilterInput
                prefix={props.isEn ? 'Steer:' : '引导子代理:'}
                value={steerDraft()}
                placeholder={
                  props.isEn ? 'Enter steer instruction and press Enter' : '输入给该子代理的引导消息并按 Enter 发送'
                }
                palette={props.palette}
                onInput={setSteerDraft}
                onSubmit={submitSubagentSteer}
              />
            </Show>
          </Show>
        </Match>

        <Match when={tab() === 'team'}>
          <box
            flexDirection="row"
            justifyContent="space-between"
            backgroundColor={props.palette.bgElevated}
            paddingLeft={2}
            paddingRight={2}
            height={1}
            width="100%"
          >
            <text
              fg={fleet()?.teamEnabled ? props.palette.fgSuccess : props.palette.fgMuted}
              attributes={TextAttributes.BOLD}
              wrapMode="none"
              truncate={true}
            >
              {fleet()?.teamEnabled
                ? (props.isEn ? '● Agent Team Board: Enabled' : '● 代理协作团队看板: 已启用')
                : (props.isEn ? '○ Agent Team Board: Disabled' : '○ 代理协作团队看板: 未启用')}
            </text>
            <text fg={props.palette.fgMuted} wrapMode="none">
              {props.isEn ? 'press e to toggle' : '按 e 切换'}
            </text>
          </box>
          <Show
            when={teamTasks().length > 0}
            fallback={
              <text fg={props.palette.fgMuted}>
                {props.isEn ? 'No shared team tasks on board' : '协作看板暂无共享任务条目'}
              </text>
            }
          >
            <box flexDirection="column" width="100%">
              <For each={sliceModalWindow(teamTasks(), activeIdx(), 7)}>
                {(entry) => {
                  const t = entry.item
                  const marker =
                    t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '▶' : '·'
                  const ownerLabel = t.ownerName || t.ownerId
                  const ownerText = ownerLabel ? ` · @${ownerLabel}` : ''
                  const readyBadge = t.ready ? (props.isEn ? ' [ready]' : ' [就绪]') : ''
                  const blockedText =
                    t.blockedBy.length > 0
                      ? (props.isEn ? ` · blocked(${t.blockedBy.length})` : ` · 依赖(${t.blockedBy.length})`)
                      : ''
                  const scopeText =
                    t.writeScopes.length > 0 ? ` · [${t.writeScopes.slice(0, 2).join(', ')}]` : ''
                  const hasScopeWarn = (t.writeScopeWarnings?.length ?? 0) > 0
                  return (
                    <ModalSelectableRow
                      active={entry.index === activeIdx()}
                      left={`${marker} ${t.subject}${ownerText}${readyBadge}`}
                      right={`${hasScopeWarn ? '⚠ ' : ''}${localizeTeamTaskStatus(t.status, props.isEn)}${blockedText}${scopeText}`}
                      rightColor={hasScopeWarn ? props.palette.fgWarning : undefined}
                      palette={props.palette}
                      maxCols={rowCols()}
                      onSelect={() => setSelected(entry.index)}
                    />
                  )
                }}
              </For>
            </box>
            <Show when={teamBoardWarnings().length > 0}>
              <box flexDirection="column" backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
                <For each={teamBoardWarnings()}>
                  {(warn) => (
                    <text fg={props.palette.fgWarning} wrapMode="word">
                      {`⚠ ${warn}`}
                    </text>
                  )}
                </For>
              </box>
            </Show>
            <Show when={Boolean(selectedTeamTask())}>
              <ModalDetailCaption
                text={
                  selectedTeamTask()
                    ? [
                        selectedTeamTask()!.ownerName
                          ? `${props.isEn ? 'Owner' : '负责人'}: ${selectedTeamTask()!.ownerName}`
                          : (props.isEn ? 'Unassigned' : '未认领'),
                        selectedTeamTask()!.blockedBy.length > 0
                          ? `${props.isEn ? 'Blocked by' : '前置依赖'}: ${selectedTeamTask()!.blockedBy.join(', ')}`
                          : '',
                        selectedTeamTask()!.writeScopes.length > 0
                          ? `${props.isEn ? 'Write scopes' : '写入范围'}: ${selectedTeamTask()!.writeScopes.join(', ')}`
                          : '',
                        selectedTeamTask()!.description,
                      ]
                        .filter((p) => p.length > 0)
                        .join(' · ')
                    : ''
                }
                palette={props.palette}
              />
            </Show>
          </Show>
        </Match>

        <Match when={tab() === 'jobs'}>
          <Show
            when={jobAndWorkflowRows().length > 0}
            fallback={
              <text fg={props.palette.fgMuted}>
                {props.isEn ? 'No background jobs or workflows in session' : '当前会话无后台运行任务或工作流'}
              </text>
            }
          >
            <box flexDirection="column" width="100%">
              <For each={sliceModalWindow(jobAndWorkflowRows(), activeIdx(), 7)}>
                {(entry) => {
                  if (entry.item.kind === 'job') {
                    const j = entry.item.job
                    return (
                      <ModalSelectableRow
                        active={entry.index === activeIdx()}
                        current={j.status === 'running'}
                        left={`${j.label} (${j.kind})`}
                        right={
                          j.status === 'running'
                            ? (props.isEn ? 'Running · Enter/x stop' : '运行中 · Enter/x 终止')
                            : `${localizeJobOrSubagentStatus(j.status, props.isEn)}${j.exitCode !== undefined ? ` (${j.exitCode})` : ''}`
                        }
                        palette={props.palette}
                        maxCols={rowCols()}
                      />
                    )
                  }
                  const wf = entry.item.wf
                  const phaseSuffix = wf.currentPhase ? ` · ${wf.currentPhase}` : ''
                  return (
                    <ModalSelectableRow
                      active={entry.index === activeIdx()}
                      current={wf.status === 'running'}
                      left={`[PTC] ${wf.name}${phaseSuffix}`}
                      right={`${localizeJobOrSubagentStatus(wf.status, props.isEn)} · ${props.isEn ? 'agents' : '代理'} ${wf.activeAgents}/${wf.totalAgents}${wf.status === 'running' ? (props.isEn ? ' · x cancel' : ' · x 取消') : ''}`}
                      palette={props.palette}
                      maxCols={rowCols()}
                    />
                  )
                }}
              </For>
            </box>
            <Show when={selectedJobOrWfPreview().length > 0}>
              <box backgroundColor={props.palette.bgElevated} paddingLeft={2} paddingRight={2}>
                <text fg={props.palette.fgMuted} wrapMode="word">
                  {selectedJobOrWfPreview()}
                </text>
              </box>
            </Show>
          </Show>
        </Match>

        <Match when={tab() === 'schedules'}>
          <Show
            when={schedules().length > 0}
            fallback={
              <text fg={props.palette.fgMuted}>
                {props.isEn ? 'No scheduled tasks configured' : '当前无定时任务'}
              </text>
            }
          >
            <box flexDirection="column" width="100%">
              <For each={sliceModalWindow(schedules(), activeIdx(), 8)}>
                {(entry) => (
                  <ModalSelectableRow
                    active={entry.index === activeIdx()}
                    left={`${entry.item.title} · ${entry.item.scheduledAtLocal ?? entry.item.scheduledAt}`}
                    right={`${localizeScheduleStatus(entry.item.status, props.isEn)} · Enter / d`}
                    palette={props.palette}
                    maxCols={rowCols()}
                  />
                )}
              </For>
            </box>
          </Show>
        </Match>
      </Switch>
      </Show>
    </ModalSurfaceShell>
  )
}

/** Single-slot modal overlay dispatcher across all workspace and fleet panels. */
export function ModalOverlayHost(props: {
  activeDialog: ActiveDialogKind
  bridge: CordisTuiBridge
  palette: SemanticThemePalette
  width: number
  height: number
  locale?: UiLocale
  isSshSession?: boolean
  subview?: string
  itemId?: string
  onOpenDialog: (dialog: ActiveDialogKind) => void
  onStageSkill?: (stagedText: string) => void
  onDirtyChange?: (dirty: boolean) => void
  onClose: () => void
}): JSX.Element {
  const isEn = createMemo(() => (props.locale ?? props.bridge.state.locale ?? 'zh-CN') === 'en-US')
  const effectiveSubview = () =>
    props.subview ?? props.bridge.state.activeModalSubview ?? props.bridge.state.activeModalRoute?.subview
  const effectiveItemId = () =>
    props.itemId ?? props.bridge.state.activeModalItemId ?? props.bridge.state.activeModalRoute?.itemId
  return (
    <Switch
      fallback={
        <CoreModalSwitch
          activeDialog={props.activeDialog}
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          locale={props.locale}
          subview={effectiveSubview()}
          itemId={effectiveItemId()}
          onDirtyChange={props.onDirtyChange}
          onOpenDialog={props.onOpenDialog}
          onStageSkill={props.onStageSkill}
          onClose={props.onClose}
        />
      }
    >
      <Match when={props.activeDialog === 'account'}>
        <AccountCenterModal
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          isSshSession={props.isSshSession}
          subview={effectiveSubview()}
          itemId={effectiveItemId()}
          onDirtyChange={props.onDirtyChange}
          onClose={props.onClose}
        />
      </Match>
      <Match when={props.activeDialog === 'plugins' || props.activeDialog === 'settings'}>
        <PluginsAndSettingsModal
          initialTab={props.activeDialog === 'settings' ? 'configs' : 'bundles'}
          subview={effectiveSubview()}
          itemId={effectiveItemId()}
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          onDirtyChange={props.onDirtyChange}
          onClose={props.onClose}
        />
      </Match>
      <Match when={props.activeDialog === 'tasks'}>
        <TasksAndSchedulesModal
          bridge={props.bridge}
          palette={props.palette}
          width={props.width}
          height={props.height}
          isEn={isEn()}
          subview={effectiveSubview()}
          itemId={effectiveItemId()}
          onDirtyChange={props.onDirtyChange}
          onClose={props.onClose}
        />
      </Match>
    </Switch>
  )
}
