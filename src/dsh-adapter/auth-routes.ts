/**
 * OpenCode v2 Authentication & Integration Routes:
 * - `DeepSeek API` (`KeyMethod` + `EnvMethod` `DEEPSEEK_API_KEY` <-> `bridge.saveApiKey` / `deleteApiKey`)
 * - `DeepSeek Account` (`OAuthMethod` with `mode: "auto", paste: true`, `ssh -L` port-forward instructions,
 *   and SSRF-guarded zero-tunnel Remote SSH callback URL paste <-> `validateAndBuildSshOAuthCallbackUrl` & `submitSshOAuthCallback`)
 * - Multi-provider API keys (`openai`, `anthropic`, `google`, `openrouter`), `connectorAccounts`, and `mcp:<server>` OAuth
 * - Reactive `integration.updated` / `credential.updated` / `model.updated` / `provider.updated` SSE sync for `DialogModel`
 */
import type {
  ConnectionInfo,
  IntegrationAttemptStatus,
  IntegrationCommandAttemptStatus,
  IntegrationInfo,
} from '@opencode/client'
import { Event } from '@opencode/schema/event'
import { Integration } from '@opencode/schema/integration'
import { createEffect, createRoot } from 'solid-js'
import { errorMessageText, isPlainRecord, safeTry } from '../bridge/adaptive-schema.ts'
import {
  authorizeUrlWithTheme,
  buildSshTunnelCommand,
  extractRedirectOriginFromAuthorizeUrl,
  validateAndBuildSshOAuthCallbackUrl,
} from '../bridge/host-services.ts'
import type {
  AccountStateSnapshot,
  ApiKeyCredentialRow,
  ConnectorAccountRow,
  McpServerRow,
} from '../types.ts'
import {
  empty204,
  jsonResponse,
  type DshAdapterSharedContext,
  type RouteHandler,
} from './shared-types.ts'

interface TrackedOAuthAttempt {
  readonly attemptID: string
  readonly integrationID: string
  readonly dshAttemptId?: string
  readonly url: string
  readonly trustedOrigin: string | null
  readonly expectedOrigin: string | null
  readonly allowPortMismatch: boolean
  readonly created: number
  readonly expires: number
  completed: boolean
  cancelled: boolean
  failureMessage?: string
}

interface TrackedCommandAttempt {
  readonly attemptID: string
  readonly integrationID: string
  readonly connectorKey: string
  readonly created: number
  readonly expires: number
  status: 'pending' | 'complete' | 'failed' | 'expired'
  message?: string
}

const DEFAULT_ATTEMPT_TTL_MS = 10 * 60 * 1000

function errorResponse(status: number, tag: string, message: string): Response {
  return jsonResponse(
    {
      _tag: tag,
      message,
      error: { type: tag, message },
    },
    { status },
  )
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text().catch(() => '')
  if (raw.trim().length === 0) return {}
  const parsed = safeTry(() => JSON.parse(raw) as unknown, undefined)
  return isPlainRecord(parsed) ? parsed : {}
}

interface DynamicKeyProviderEntry {
  readonly integrationID: string
  readonly name: string
  readonly credentialRef: string
  readonly keyLabel: string
}

function isDeepSeekApiProviderAlias(id: string, ref?: string): boolean {
  const cleanId = id.trim().toLowerCase()
  const upperRef = (ref ?? '').trim().toUpperCase()
  return (
    cleanId === 'deepseek'
    || cleanId === 'deepseek-official'
    || cleanId === 'deepseek-api'
    || cleanId === 'llm-deepseek'
    || upperRef === 'DEEPSEEK_API_KEY'
    || upperRef === 'DEEPSEEK_OFFICIAL_API_KEY'
  )
}

function isDeepSeekAccountConnector(connector: ConnectorAccountRow): boolean {
  const keyLower = (connector.key ?? '').trim().toLowerCase()
  const pkgLower = (connector.packageName ?? '').trim().toLowerCase()
  const titleClean = (connector.title ?? '').trim()
  return (
    keyLower.includes('deepseek-account')
    || keyLower === 'deepseek'
    || pkgLower === '@deepseek-ai/dsh-deepseek-account'
    || titleClean === 'DeepSeek 官方账号'
  )
}

function resolveCredentialRefForIntegration(
  integrationID: string,
  dynamicProviders: readonly DynamicKeyProviderEntry[] = [],
): string {
  const clean = integrationID.trim().toLowerCase()
  const matched = dynamicProviders.find(p => p.integrationID.toLowerCase() === clean)
  if (matched !== undefined) return matched.credentialRef
  if (isDeepSeekApiProviderAlias(clean)) {
    return 'DEEPSEEK_API_KEY'
  }
  if (clean === 'gemini') return 'GEMINI_API_KEY'
  const upper = integrationID.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_')
  return upper.endsWith('_API_KEY') ? upper : `${upper}_API_KEY`
}

async function discoverConfigurableKeyProviders(shared: DshAdapterSharedContext): Promise<DynamicKeyProviderEntry[]> {
  const ctxAny = shared.ctx as unknown as Record<string, unknown> | undefined
  const llmSvc = (safeTry(() => (ctxAny?.get as ((k: string) => unknown) | undefined)?.('llm'), undefined) ?? ctxAny?.llm) as
    | { listConfigurableProviders?: () => ReadonlyArray<Record<string, unknown>> }
    | undefined
  const credSvc = (safeTry(() => (ctxAny?.get as ((k: string) => unknown) | undefined)?.('credentials'), undefined) ?? ctxAny?.credentials) as
    | { listRecords?: () => Promise<ReadonlyArray<Record<string, unknown>>> | ReadonlyArray<Record<string, unknown>> }
    | undefined

  const entries: DynamicKeyProviderEntry[] = []
  const seenRefs = new Set<string>()
  const seenIds = new Set<string>()
  const formatKeyLabel = (labelName: string): string => {
    const trimmed = labelName.trim()
    return /\bapi$/i.test(trimmed) ? `${trimmed} 密钥` : `${trimmed} API 密钥`
  }
  const pushEntry = (rawId: string, rawName: string, rawRef: string, keyLabel?: string): void => {
    const isDsApi = isDeepSeekApiProviderAlias(rawId, rawRef)
    const cleanId = isDsApi ? 'deepseek-official' : rawId.trim()
    const upperRef = isDsApi ? 'DEEPSEEK_API_KEY' : rawRef.trim().toUpperCase()
    const name = isDsApi ? 'DeepSeek 官方 API' : (rawName.trim() || cleanId)
    if (!cleanId || !upperRef || seenRefs.has(upperRef) || seenIds.has(cleanId.toLowerCase())) return
    seenRefs.add(upperRef)
    seenIds.add(cleanId.toLowerCase())
    entries.push({
      integrationID: cleanId,
      name,
      credentialRef: upperRef,
      keyLabel: keyLabel?.trim() || formatKeyLabel(name),
    })
  }

  // 1. Live `ctx.llm.listConfigurableProviders()`
  if (llmSvc && typeof llmSvc.listConfigurableProviders === 'function') {
    const list = await Promise.resolve(safeTry(() => llmSvc.listConfigurableProviders!(), []))
    if (Array.isArray(list)) {
      for (const raw of list) {
        if (!isPlainRecord(raw)) continue
        const id = typeof raw.provider === 'string' && raw.provider.trim().length > 0
          ? raw.provider
          : (typeof raw.id === 'string' && raw.id.trim().length > 0
            ? raw.id
            : (typeof raw.providerId === 'string' && raw.providerId.trim().length > 0
              ? raw.providerId
              : (typeof raw.settingsNs === 'string' ? raw.settingsNs : '')))
        if (!id) continue
        const cleanId = id.trim().toLowerCase()
        if (id === 'deepseek-account' || cleanId === 'deepseek-account') continue
        const ref = typeof raw.apiKeyEnv === 'string' && raw.apiKeyEnv.trim().length > 0
          ? raw.apiKeyEnv
          : (typeof raw.credentialRef === 'string' && raw.credentialRef.trim().length > 0
            ? raw.credentialRef
            : (typeof raw.envVar === 'string' && raw.envVar.trim().length > 0
              ? raw.envVar
              : (typeof raw.env === 'string' && raw.env.trim().length > 0
                ? raw.env
                : resolveCredentialRefForIntegration(id))))
        const name = typeof raw.displayName === 'string' && raw.displayName.trim().length > 0
          ? raw.displayName
          : (typeof raw.label === 'string' && raw.label.trim().length > 0
            ? raw.label
            : (typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name : id))
        const keyLabel = typeof raw.keyLabel === 'string' ? raw.keyLabel : undefined
        pushEntry(id, name, ref, keyLabel)
      }
    }
  }

  // 2. Live `ctx.credentials.listRecords()` (async Promise<readonly CredentialRecordEntry[]>)
  if (credSvc && typeof credSvc.listRecords === 'function') {
    const records = await Promise.resolve(safeTry(() => credSvc.listRecords!(), []))
    if (Array.isArray(records)) {
      for (const raw of records) {
        if (!isPlainRecord(raw)) continue
        const rawKey = raw.key
        const ref = typeof raw.ref === 'string'
          ? raw.ref
          : (typeof rawKey === 'string'
            ? rawKey
            : (isPlainRecord(rawKey) && typeof rawKey.name === 'string'
              ? rawKey.name
              : (typeof raw.id === 'string' ? raw.id : '')))
        if (!ref) continue
        const slug = ref.toLowerCase().replace(/_api_key$/i, '').replace(/_/g, '-')
        const name = typeof raw.label === 'string'
          ? raw.label
          : (typeof raw.name === 'string' ? raw.name : slug)
        pushEntry(slug, name, ref)
      }
    }
  }

  // 3. Fallback: dynamic providers from `ctx.llm.listProviders()` when `listConfigurableProviders()` is absent
  const llmProvidersSvc = llmSvc as { listProviders?: () => ReadonlyArray<unknown> } | undefined
  if (entries.length === 0 && llmProvidersSvc && typeof llmProvidersSvc.listProviders === 'function') {
    const listed = safeTry(() => llmProvidersSvc.listProviders!(), [])
    if (Array.isArray(listed)) {
      for (const raw of listed) {
        const id = typeof raw === 'string'
          ? raw.trim()
          : (isPlainRecord(raw) && typeof raw.id === 'string'
            ? raw.id.trim()
            : (isPlainRecord(raw) && typeof raw.providerId === 'string'
              ? raw.providerId.trim()
              : (isPlainRecord(raw) && typeof raw.provider === 'string' ? raw.provider.trim() : '')))
        if (!id) continue
        const rawName = isPlainRecord(raw) && typeof raw.displayName === 'string'
          ? raw.displayName
          : (isPlainRecord(raw) && typeof raw.label === 'string'
            ? raw.label
            : (isPlainRecord(raw) && typeof raw.name === 'string' ? raw.name : id))
        const ref = isPlainRecord(raw) && typeof raw.credentialRef === 'string'
          ? raw.credentialRef
          : (isPlainRecord(raw) && typeof raw.apiKeyEnv === 'string'
            ? raw.apiKeyEnv
            : `${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`)
        pushEntry(id, rawName, ref)
      }
    }
  }

  // 4. Fallback: derive from bridge.state.availableModels when ctx.llm services are absent
  if (entries.length === 0) {
    for (const m of shared.bridge.state.availableModels ?? []) {
      const id = (m.provider || m.providerId || '').trim()
      if (!id) continue
      const rawName = (m.providerLabel || id).trim()
      const ref = `${id.replace(/-official$/i, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
      pushEntry(id, rawName, ref)
    }
  }

  return entries
}

function detectSshOrHeadless(shared: DshAdapterSharedContext): boolean {
  const st = shared.bridge.state
  if (st.terminalCapabilities?.isSshSession === true) return true
  if (st.isHeadlessDisplay === true) return true
  if (typeof process.env.SSH_CONNECTION === 'string' && process.env.SSH_CONNECTION.trim().length > 0) return true
  if (typeof process.env.SSH_TTY === 'string' && process.env.SSH_TTY.trim().length > 0) return true
  return false
}

function formatAccountIdentityLabel(
  account: AccountStateSnapshot,
  customLabels: ReadonlyMap<string, string>,
): string {
  const override = customLabels.get('cred_oauth_deepseek_account')
  if (override !== undefined && override.trim().length > 0) return override.trim()
  const baseName =
    account.profile?.name?.trim()
    || account.profile?.contact?.trim()
    || 'DeepSeek 官方账号'
  const walletText = (account.wallets ?? [])
    .filter(w => typeof w.balance === 'string' && w.balance.trim().length > 0)
    .map(w => `${w.currency} ${w.balance}`)
    .join(' · ')
  return walletText.length > 0 ? `${baseName} (${walletText})` : baseName
}

function collectMcpRows(shared: DshAdapterSharedContext): readonly McpServerRow[] {
  const fleetRows = shared.bridge.state.fleet?.mcpServers
  if (Array.isArray(fleetRows) && fleetRows.length > 0) return fleetRows
  const stateRec = shared.bridge.state as unknown as Record<string, unknown>
  return Array.isArray(stateRec.mcpServers) ? (stateRec.mcpServers as McpServerRow[]) : (fleetRows ?? [])
}

export function createAuthRoutes(shared: DshAdapterSharedContext): {
  handler: RouteHandler
  attachAuthSync(): () => void
} {
  const oauthAttempts = new Map<string, TrackedOAuthAttempt>()
  const commandAttempts = new Map<string, TrackedCommandAttempt>()
  const customCredentialLabels = new Map<string, string>()
  const locallyConfiguredKeyRefs = new Set<string>()
  let lastAuthSignature = ''

  const emitSse = (type: string, data: Record<string, unknown>): void => {
    const loc = shared.location()
    shared.sse.emit({
      id: Event.ID.create(),
      type,
      created: Date.now(),
      location: {
        directory: loc.directory,
        ...(loc.workspaceID !== undefined ? { workspaceID: loc.workspaceID } : {}),
      },
      data,
    })
  }

  const emitAuthAndCatalogRefresh = (integrationID?: string, credentialID?: string): void => {
    if (integrationID !== undefined && credentialID !== undefined) {
      emitSse('credential.updated', { integrationID, credentialID })
    }
    emitSse('integration.updated', {})
    emitSse('provider.updated', {})
    emitSse('model.updated', {})
  }

  const readAccountState = (): AccountStateSnapshot | undefined => {
    const st = shared.bridge.state
    if (st.account !== undefined) return st.account
    const stRec = st as unknown as Record<string, unknown>
    return isPlainRecord(stRec.accountState) ? (stRec.accountState as unknown as AccountStateSnapshot) : undefined
  }

  const findApiKeyRow = (ref: string, account: AccountStateSnapshot | undefined): ApiKeyCredentialRow | undefined =>
    (account?.apiKeys ?? []).find(row => row.ref.toUpperCase() === ref.toUpperCase())

  const hasAccountAuthService = (): boolean => {
    const ctxAny = shared.ctx as unknown as Record<string, unknown> | undefined
    const getFn = ctxAny?.get as ((k: string) => unknown) | undefined
    const svc = safeTry(() => getFn?.('accountAuth') ?? getFn?.('deepseekAccount'), undefined)
      ?? ctxAny?.accountAuth
      ?? ctxAny?.deepseekAccount
    return Boolean(svc)
  }

  const formatKeyLabel = (labelName: string): string => {
    const trimmed = labelName.trim()
    return /\bapi$/i.test(trimmed) ? `${trimmed} 密钥` : `${trimmed} API 密钥`
  }

  const buildIntegrationsList = async (): Promise<IntegrationInfo[]> => {
    const account = readAccountState()
    const integrations: IntegrationInfo[] = []
    const emittedIntegrationIds = new Set<string>()
    const pushIntegration = (info: IntegrationInfo): void => {
      const key = info.id.trim().toLowerCase()
      if (!key || emittedIntegrationIds.has(key)) return
      emittedIntegrationIds.add(key)
      integrations.push(info)
    }
    const handledRefs = new Set<string>()
    const dynamicProviders = await discoverConfigurableKeyProviders(shared)

    // 1. DeepSeek Account (OAuth PKCE + Remote SSH Callback Paste) — only exposed when `ctx.accountAuth` is mounted or active account state exists
    const connectorRows = (account?.connectorAccounts ?? []) as readonly ConnectorAccountRow[]
    const matchedDeepSeekAccountConnector = connectorRows.find(isDeepSeekAccountConnector)
    const shouldExposeAccountOAuth =
      hasAccountAuthService()
      || account?.status === 'credential-stored'
      || Boolean(account?.attempt)
      || matchedDeepSeekAccountConnector !== undefined
    if (shouldExposeAccountOAuth) {
      const accountConnections: ConnectionInfo[] = []
      const connectorConnected = matchedDeepSeekAccountConnector?.phase === 'connected'
      if (account?.status === 'credential-stored' || connectorConnected) {
        const label =
          account?.status === 'credential-stored'
            ? formatAccountIdentityLabel(account, customCredentialLabels)
            : (customCredentialLabels.get('cred_oauth_deepseek_account')
              ?? (matchedDeepSeekAccountConnector?.statusText || matchedDeepSeekAccountConnector?.title || 'DeepSeek 官方账号'))
        accountConnections.push({
          type: 'credential',
          id: 'cred_oauth_deepseek_account',
          label,
          method: 'oauth',
          ...(account?.sessionExpired || account?.signInRequired
            ? {
                status: {
                  status: 'needs_auth',
                  message: 'DeepSeek 官方账号登录态已过期，请重新登录。',
                },
              }
            : {}),
          experimental: { identity: label },
        })
      }
      pushIntegration({
        id: 'deepseek-account',
        name: 'DeepSeek 官方账号',
        methods: [
          {
            id: 'deepseek-oauth',
            type: 'oauth',
            label: 'DeepSeek 官方账号（浏览器授权 / 免隧道回调粘贴）',
          },
        ],
        connections: accountConnections,
      })
    }

    // 2. Dynamic providers from `ctx.llm.listConfigurableProviders()` & `ctx.credentials.listRecords()`
    for (const provider of dynamicProviders) {
      handledRefs.add(provider.credentialRef)
      const row = findApiKeyRow(provider.credentialRef, account)
      const isConfigured = row?.configured === true || locallyConfiguredKeyRefs.has(provider.credentialRef)
      const connections: ConnectionInfo[] = []
      if (isConfigured) {
        if (row?.source === 'env' && row.writable === false) {
          connections.push({
            type: 'env',
            name: provider.credentialRef,
          })
        } else {
          const credId = `cred_key_${provider.credentialRef}`
          const label =
            customCredentialLabels.get(credId)
            ?? (row?.masked ? `${provider.keyLabel} (${row.masked})` : provider.keyLabel)
          connections.push({
            type: 'credential',
            id: credId,
            label,
            method: 'key',
          })
        }
      } else if (typeof process.env[provider.credentialRef] === 'string' && process.env[provider.credentialRef]!.trim().length > 0 && row === undefined) {
        connections.push({
          type: 'env',
          name: provider.credentialRef,
        })
      }

      pushIntegration({
        id: provider.integrationID,
        name: provider.name,
        methods: [
          { type: 'key', label: provider.keyLabel },
          { type: 'env', names: [provider.credentialRef] },
        ],
        connections,
      })
    }

    // 3. Additional dynamic `apiKeys` rows from bridge account state
    for (const extraRow of account?.apiKeys ?? []) {
      const upperRef = extraRow.ref.toUpperCase()
      const slug = extraRow.ref.toLowerCase().replace(/_api_key$/i, '').replace(/_/g, '-')
      const isDsApi = isDeepSeekApiProviderAlias(slug, upperRef)
      const canonicalRef = isDsApi ? 'DEEPSEEK_API_KEY' : upperRef
      if (handledRefs.has(canonicalRef)) continue
      handledRefs.add(canonicalRef)
      const integrationID = isDsApi ? 'deepseek-official' : slug
      const displayName = isDsApi ? 'DeepSeek 官方 API' : (extraRow.label ?? extraRow.ref)
      const credId = `cred_key_${canonicalRef}`
      const isConfigured = extraRow.configured === true || locallyConfiguredKeyRefs.has(canonicalRef)
      const connections: ConnectionInfo[] = isConfigured
        ? extraRow.source === 'env' && extraRow.writable === false
          ? [{ type: 'env', name: canonicalRef }]
          : [
              {
                type: 'credential',
                id: credId,
                label:
                  customCredentialLabels.get(credId)
                  ?? (extraRow.masked ? `${displayName} (${extraRow.masked})` : displayName),
                method: 'key',
              },
            ]
        : []
      pushIntegration({
        id: integrationID,
        name: displayName,
        methods: [
          { type: 'key', label: formatKeyLabel(displayName) },
          { type: 'env', names: [canonicalRef] },
        ],
        connections,
      })
    }

    // 4. Locally configured key refs not yet reflected in `account.apiKeys` or `dynamicProviders`
    for (const ref of locallyConfiguredKeyRefs) {
      const upperRef = ref.toUpperCase()
      if (handledRefs.has(upperRef)) continue
      handledRefs.add(upperRef)
      const slug = upperRef.toLowerCase().replace(/_api_key$/i, '').replace(/_/g, '-')
      const integrationID = slug === 'deepseek' ? 'deepseek-official' : slug
      const displayName = integrationID === 'deepseek-official' ? 'DeepSeek 官方 API' : integrationID
      const credId = `cred_key_${upperRef}`
      pushIntegration({
        id: integrationID,
        name: displayName,
        methods: [
          { type: 'key', label: formatKeyLabel(displayName) },
          { type: 'env', names: [upperRef] },
        ],
        connections: [
          {
            type: 'credential',
            id: credId,
            label: customCredentialLabels.get(credId) ?? formatKeyLabel(displayName),
            method: 'key',
          },
        ],
      })
    }

    // 5. Connector Accounts (`ctx.connectorAccounts` / `ctx.cliAccounts`) — skip DeepSeek official account already shown in section 1
    for (const connector of connectorRows) {
      if (isDeepSeekAccountConnector(connector)) continue
      const integrationID = `connector:${connector.key}`
      const credId = `cred_connector_${connector.key}`
      const hasOauth = typeof connector.authorizationUrl === 'string' && connector.authorizationUrl.trim().length > 0
      const defaultOp = connector.operations?.[0] ?? 'connect'
      const connections: ConnectionInfo[] =
        connector.phase === 'connected'
          ? [
              {
                type: 'credential',
                id: credId,
                label: customCredentialLabels.get(credId) ?? (connector.statusText || connector.title),
                method: hasOauth ? 'oauth' : 'external',
              },
            ]
          : []

      pushIntegration({
        id: integrationID,
        name: connector.title,
        metadata: {
          source: 'connector',
          key: connector.key,
          phase: connector.phase,
          ...(connector.packageName !== undefined ? { packageName: connector.packageName } : {}),
        },
        methods: hasOauth
          ? [{ id: 'connector-oauth', type: 'oauth', label: `授权 ${connector.title}` }]
          : [
              {
                id: 'connector-command',
                type: 'command',
                label: `连接 ${connector.title}`,
                command: [defaultOp],
              },
            ],
        connections,
      })
    }

    // 6. Auth-gated MCP servers (`metadata: { source: "mcp" }` for `DialogMcp` -> `DialogIntegration`)
    for (const srv of collectMcpRows(shared)) {
      const hasOauth =
        (typeof srv.authorizationUrl === 'string' && srv.authorizationUrl.trim().length > 0)
        || srv.state === 'authorizing'
      if (!hasOauth && srv.state !== 'connected') continue
      const integrationID = `mcp:${srv.name}`
      const credId = `cred_mcp_${srv.name}`
      const connections: ConnectionInfo[] =
        srv.state === 'connected' && hasOauth
          ? [{ type: 'credential', id: credId, label: srv.name, method: 'oauth' }]
          : []
      pushIntegration({
        id: integrationID,
        name: `MCP: ${srv.name}`,
        metadata: { source: 'mcp', server: srv.name },
        methods: [
          {
            id: 'mcp-oauth',
            type: 'oauth',
            label: `登录并授权 ${srv.name}`,
          },
        ],
        connections,
      })
    }

    return integrations
  }

  const buildSanitizedCredentialsList = async () => {
    const integrations = await buildIntegrationsList()
    const entries: Array<{
      id: string
      integrationID: string
      label: string
      active: boolean
      value:
        | { type: 'key'; key: string }
        | { type: 'oauth'; methodID: string; refresh: string; access: string; expires: number }
        | { type: 'external'; methodID: string }
    }> = []

    for (const integration of integrations) {
      const oauthMethod = integration.methods.find(m => m.type === 'oauth')
      const resolvedOauthMethodID =
        oauthMethod && 'id' in oauthMethod && typeof oauthMethod.id === 'string' && oauthMethod.id.trim().length > 0
          ? oauthMethod.id
          : integration.id.startsWith('mcp:')
            ? 'mcp-oauth'
            : integration.id.startsWith('connector:')
              ? 'connector-oauth'
              : 'deepseek-oauth'
      let first = true
      for (const conn of integration.connections) {
        if (conn.type !== 'credential') continue
        entries.push({
          id: conn.id,
          integrationID: integration.id,
          label: conn.label,
          active: first,
          value:
            conn.method === 'key'
              ? { type: 'key', key: '[REDACTED]' }
              : conn.method === 'oauth'
                ? {
                    type: 'oauth',
                    methodID: resolvedOauthMethodID,
                    refresh: '[REDACTED]',
                    access: '[REDACTED]',
                    expires: Date.now() + DEFAULT_ATTEMPT_TTL_MS,
                  }
                : { type: 'external', methodID: 'external' },
        })
        first = false
      }
    }
    return entries
  }

  const saveIntegrationKey = async (integrationID: string, rawKey: string, label?: string): Promise<Response> => {
    const trimmedKey = rawKey.trim()
    if (trimmedKey.length === 0) {
      return errorResponse(400, 'InvalidApiKey', 'API 密钥不能为空。')
    }
    const ref = resolveCredentialRefForIntegration(integrationID, await discoverConfigurableKeyProviders(shared))
    const credId = `cred_key_${ref}`

    shared.bridge.clearInlineError?.('apikey')
    const bridgeExt = shared.bridge as unknown as {
      saveApiKey?: (refOrKey: string, maybeKey?: string) => Promise<void>
    }
    if (typeof bridgeExt.saveApiKey === 'function') {
      if (bridgeExt.saveApiKey.length <= 1 && ref === 'DEEPSEEK_API_KEY') {
        // Support both 2-arg `saveApiKey(ref, key)` (CordisTuiBridge) and 1-arg mock `saveApiKey(key)` if arity === 1
        await shared.bridge.saveApiKey!(ref, trimmedKey)
      } else {
        await shared.bridge.saveApiKey!(ref, trimmedKey)
      }
    }

    const inlineErr = shared.bridge.state.inlineErrors?.apikey
    if (typeof inlineErr === 'string' && inlineErr.length > 0) {
      return errorResponse(400, 'InvalidApiKey', inlineErr)
    }

    locallyConfiguredKeyRefs.add(ref)
    if (typeof label === 'string' && label.trim().length > 0) {
      customCredentialLabels.set(credId, label.trim())
    }

    await shared.bridge.refreshAvailableModels?.()
    lastAuthSignature = JSON.stringify(await buildIntegrationsList())
    emitAuthAndCatalogRefresh(integrationID, credId)
    return empty204()
  }

  const startOAuthConnect = async (integrationID: string): Promise<Response> => {
    const now = Date.now()

    // Case A: MCP OAuth server (`mcp:<serverName>`)
    if (integrationID.startsWith('mcp:')) {
      const serverName = integrationID.slice('mcp:'.length)
      shared.bridge.clearInlineError?.('prompt')
      await shared.bridge.authorizeMcpServer?.(serverName, 'start')
      await shared.bridge.refreshFleet?.()
      const srv = collectMcpRows(shared).find(r => r.name === serverName)
      const promptErr = shared.bridge.state.inlineErrors?.prompt
      if (!srv?.authorizationUrl || srv.authorizationUrl.trim().length === 0) {
        return errorResponse(
          400,
          'McpOAuthStartFailed',
          (typeof promptErr === 'string' && promptErr.length > 0)
            ? promptErr
            : `宿主未返回 MCP 服务 "${serverName}" 的授权链接。`,
        )
      }
      const url = srv.authorizationUrl
      const attemptID = Integration.AttemptID.create()
      const expires = now + DEFAULT_ATTEMPT_TTL_MS
      const redirectOrigin = extractRedirectOriginFromAuthorizeUrl(url)
      oauthAttempts.set(attemptID, {
        attemptID,
        integrationID,
        url,
        trustedOrigin: redirectOrigin,
        expectedOrigin: redirectOrigin,
        allowPortMismatch: false,
        created: now,
        expires,
        completed: srv?.state === 'connected',
        cancelled: false,
      })
      return jsonResponse({
        location: shared.location(),
        data: {
          attemptID,
          url,
          instructions: `请在浏览器中完成 MCP 服务 "${serverName}" 授权，或在下方粘贴本地回调地址。`,
          mode: 'auto',
          paste: true,
          time: { created: now, expires },
        },
      })
    }

    // Case B: Connector Account OAuth (`connector:<key>`)
    if (integrationID.startsWith('connector:')) {
      const connectorKey = integrationID.slice('connector:'.length)
      await shared.bridge.runConnectorAccountOperation?.(connectorKey, 'connect')
      const account = readAccountState()
      const connector = (account?.connectorAccounts ?? []).find(c => c.key === connectorKey)
      if (!connector?.authorizationUrl || connector.authorizationUrl.trim().length === 0) {
        return errorResponse(400, 'ConnectorOAuthStartFailed', `宿主未返回连接器 "${connectorKey}" 的授权链接。`)
      }
      const url = connector.authorizationUrl
      const attemptID = Integration.AttemptID.create()
      const expires = now + DEFAULT_ATTEMPT_TTL_MS
      const redirectOrigin = extractRedirectOriginFromAuthorizeUrl(url)
      oauthAttempts.set(attemptID, {
        attemptID,
        integrationID,
        url,
        trustedOrigin: redirectOrigin,
        expectedOrigin: redirectOrigin,
        allowPortMismatch: false,
        created: now,
        expires,
        completed: connector?.phase === 'connected',
        cancelled: false,
      })
      return jsonResponse({
        location: shared.location(),
        data: {
          attemptID,
          url,
          instructions: `请在浏览器中完成 ${connector?.title ?? connectorKey} 的登录授权。`,
          mode: 'auto',
          paste: true,
          time: { created: now, expires },
        },
      })
    }

    // Case C: DeepSeek Account (`deepseek-account` / `deepseek`)
    shared.bridge.clearInlineError?.('oauth')
    shared.bridge.clearInlineError?.('account')
    await shared.bridge.startAccountSignIn?.()

    const account = readAccountState()
    const rawAttempt = account?.attempt
    const oauthErr = shared.bridge.state.inlineErrors?.oauth ?? shared.bridge.state.inlineErrors?.account
    if (rawAttempt === null || rawAttempt === undefined || !rawAttempt.authorizeUrl || rawAttempt.authorizeUrl.trim().length === 0) {
      return errorResponse(
        400,
        'OAuthStartFailed',
        (typeof oauthErr === 'string' && oauthErr.length > 0)
          ? oauthErr
          : '宿主未返回 DeepSeek 官方账号授权链接，请检查 accountAuth 服务配置。',
      )
    }

    const themeMode = shared.bridge.state.themeMode ?? 'dark'
    const rawUrl = rawAttempt.authorizeUrl
    const url = authorizeUrlWithTheme(rawUrl, themeMode)
    const redirectOriginFromUrl = extractRedirectOriginFromAuthorizeUrl(url)
    const trustedOrigin = account?.webServerOrigin ?? account?.callbackOrigin ?? redirectOriginFromUrl
    const expectedOrigin = account?.customCallbackOrigin ?? account?.callbackOrigin ?? redirectOriginFromUrl ?? trustedOrigin
    const sshTunnel =
      account?.sshTunnelCommand
      ?? buildSshTunnelCommand(trustedOrigin ?? null, expectedOrigin ?? null)
    const isSsh = detectSshOrHeadless(shared)

    const instructions =
      isSsh && sshTunnel !== null
        ? `检测到远程或无桌面环境：请在本机浏览器打开授权链接，完成登录后直接复制跳转地址栏中的回调链接（或 code 与 state 参数）粘贴至下方即可，无需配置 SSH 端口转发。（进阶可选：${sshTunnel}）`
        : '请在浏览器中完成 DeepSeek 官方账号登录。若浏览器运行在其他设备上，请在下方粘贴跳转后的回调链接（或 code 与 state 参数）。'

    const attemptID =
      typeof rawAttempt?.id === 'string' && rawAttempt.id.startsWith('con_')
        ? rawAttempt.id
        : Integration.AttemptID.create()
    const expires =
      typeof rawAttempt?.expiresAt === 'number' && Number.isFinite(rawAttempt.expiresAt)
        ? rawAttempt.expiresAt
        : now + DEFAULT_ATTEMPT_TTL_MS

    oauthAttempts.set(attemptID, {
      attemptID,
      integrationID,
      ...(rawAttempt?.id !== undefined ? { dshAttemptId: rawAttempt.id } : {}),
      url,
      trustedOrigin: trustedOrigin ?? null,
      expectedOrigin: expectedOrigin ?? null,
      allowPortMismatch: Boolean(account?.customCallbackOrigin),
      created: now,
      expires,
      completed: account?.status === 'credential-stored' || rawAttempt?.phase === 'succeeded',
      cancelled: false,
    })

    return jsonResponse({
      location: shared.location(),
      data: {
        attemptID,
        url,
        instructions,
        mode: 'auto',
        paste: true,
        ...(sshTunnel !== null ? { notice: `进阶可选（SSH 本地端口转发）：\n${sshTunnel}` } : {}),
        time: { created: now, expires },
      },
    })
  }

  const getOAuthStatus = (integrationID: string, attemptID: string): Response => {
    const tracked = oauthAttempts.get(attemptID)
    const now = Date.now()
    const time = {
      created: tracked?.created ?? now,
      expires: tracked?.expires ?? (now + DEFAULT_ATTEMPT_TTL_MS),
    }

    if (integrationID.startsWith('mcp:')) {
      const serverName = integrationID.slice('mcp:'.length)
      const srv = collectMcpRows(shared).find(r => r.name === serverName)
      let statusPayload: IntegrationAttemptStatus
      if (tracked?.completed || srv?.state === 'connected') {
        statusPayload = { status: 'complete', time }
      } else if (srv?.state === 'failed') {
        statusPayload = { status: 'failed', message: srv.lastError ?? 'MCP 授权失败', time }
      } else if (now > time.expires) {
        statusPayload = { status: 'expired', time }
      } else {
        statusPayload = { status: 'pending', time }
      }
      return jsonResponse({ location: shared.location(), data: statusPayload })
    }

    if (integrationID.startsWith('connector:')) {
      const connectorKey = integrationID.slice('connector:'.length)
      const connector = (readAccountState()?.connectorAccounts ?? []).find(c => c.key === connectorKey)
      const statusPayload: IntegrationAttemptStatus =
        tracked?.completed || connector?.phase === 'connected'
          ? { status: 'complete', time }
          : { status: 'pending', time }
      return jsonResponse({ location: shared.location(), data: statusPayload })
    }

    const account = readAccountState()
    const phase = account?.attempt?.phase
    let statusPayload: IntegrationAttemptStatus
    if (tracked?.completed || account?.status === 'credential-stored' || phase === 'succeeded') {
      if (tracked !== undefined && !tracked.completed) {
        tracked.completed = true
        emitAuthAndCatalogRefresh(integrationID, 'cred_oauth_deepseek_account')
      }
      statusPayload = { status: 'complete', time }
    } else if (tracked?.failureMessage !== undefined) {
      statusPayload = { status: 'failed', message: tracked.failureMessage, time }
    } else if (phase === 'expired' || account?.attempt?.errorCode === 'expired' || now > time.expires) {
      statusPayload = { status: 'expired', time }
    } else if (phase === 'failed' || phase === 'cancelled' || tracked?.cancelled) {
      const msg =
        shared.bridge.state.inlineErrors?.oauth
        ?? shared.bridge.state.inlineErrors?.account
        ?? (phase === 'cancelled' || tracked?.cancelled ? '已取消授权' : '登录授权失败')
      statusPayload = { status: 'failed', message: msg, time }
    } else {
      statusPayload = { status: 'pending', time }
    }

    return jsonResponse({ location: shared.location(), data: statusPayload })
  }

  const completeOAuthAttempt = async (
    integrationID: string,
    attemptID: string,
    request: Request,
  ): Promise<Response> => {
    const body = await readJsonBody(request)
    const rawCodeOrUrl = typeof body.code === 'string' ? body.code.trim() : ''
    if (rawCodeOrUrl.length === 0) {
      return errorResponse(400, 'OAuthCallbackInvalid', '请粘贴浏览器回调地址（/oauth/callback?code=...&state=...）。')
    }

    const tracked = oauthAttempts.get(attemptID)
    const account = readAccountState()
    const trustedOrigin =
      account?.webServerOrigin
      ?? account?.callbackOrigin
      ?? tracked?.trustedOrigin
      ?? extractRedirectOriginFromAuthorizeUrl(account?.attempt?.authorizeUrl)
      ?? 'http://127.0.0.1:18492'
    const expectedOrigin =
      account?.customCallbackOrigin
      ?? account?.callbackOrigin
      ?? tracked?.expectedOrigin
      ?? trustedOrigin
    const allowPortMismatch =
      Boolean(account?.customCallbackOrigin)
      || Boolean(tracked?.allowPortMismatch)
      || (account?.webServerOrigin == null && account?.callbackOrigin == null && tracked?.trustedOrigin == null)

    const validation = validateAndBuildSshOAuthCallbackUrl(
      rawCodeOrUrl,
      trustedOrigin,
      expectedOrigin,
      { allowPortMismatch },
    )
    if (!validation.ok) {
      return errorResponse(400, 'OAuthCallbackInvalid', validation.error)
    }

    shared.bridge.clearInlineError?.('oauth')
    shared.bridge.clearInlineError?.('account')

    const bridgeExt = shared.bridge as unknown as {
      submitSshCallbackUrl?: (input: string) => Promise<void>
    }
    if (typeof shared.bridge.submitSshOAuthCallback === 'function') {
      await shared.bridge.submitSshOAuthCallback(rawCodeOrUrl)
    } else if (typeof bridgeExt.submitSshCallbackUrl === 'function') {
      await bridgeExt.submitSshCallbackUrl(rawCodeOrUrl)
    }

    const postErr = shared.bridge.state.inlineErrors?.oauth ?? shared.bridge.state.inlineErrors?.account
    const postAccount = readAccountState()
    if (typeof postErr === 'string' && postErr.length > 0 && postAccount?.status !== 'credential-stored') {
      return errorResponse(400, 'OAuthCallbackFailed', postErr)
    }

    if (tracked !== undefined) {
      tracked.completed = true
    }

    await shared.bridge.refreshAvailableModels?.()
    lastAuthSignature = JSON.stringify(await buildIntegrationsList())
    const credId = integrationID.startsWith('mcp:')
      ? `cred_mcp_${integrationID.slice('mcp:'.length)}`
      : integrationID.startsWith('connector:')
        ? `cred_connector_${integrationID.slice('connector:'.length)}`
        : 'cred_oauth_deepseek_account'
    emitAuthAndCatalogRefresh(integrationID, credId)
    return empty204()
  }

  const removeCredential = async (credentialID: string): Promise<Response> => {
    customCredentialLabels.delete(credentialID)
    const bridgeExt = shared.bridge as unknown as {
      clearApiKey?: (ref?: string) => Promise<void> | void
    }

    if (credentialID === 'cred_oauth_deepseek_account') {
      await shared.bridge.signOutAccount?.()
      await shared.bridge.refreshAvailableModels?.()
      lastAuthSignature = JSON.stringify(await buildIntegrationsList())
      emitAuthAndCatalogRefresh('deepseek-account', credentialID)
      return empty204()
    }

    if (credentialID.startsWith('cred_key_')) {
      const ref = credentialID.slice('cred_key_'.length)
      locallyConfiguredKeyRefs.delete(ref)
      if (typeof shared.bridge.deleteApiKey === 'function') {
        await shared.bridge.deleteApiKey(ref)
      } else if (typeof bridgeExt.clearApiKey === 'function') {
        await bridgeExt.clearApiKey(ref)
      }
      const provider = (await discoverConfigurableKeyProviders(shared)).find(p => p.credentialRef === ref)
      await shared.bridge.refreshAvailableModels?.()
      lastAuthSignature = JSON.stringify(await buildIntegrationsList())
      const fallbackSlug = ref.toLowerCase().replace(/_api_key$/i, '').replace(/_/g, '-')
      emitAuthAndCatalogRefresh(
        provider?.integrationID ?? (fallbackSlug === 'deepseek' ? 'deepseek-official' : fallbackSlug),
        credentialID,
      )
      return empty204()
    }

    if (credentialID.startsWith('cred_mcp_')) {
      const serverName = credentialID.slice('cred_mcp_'.length)
      await shared.bridge.authorizeMcpServer?.(serverName, 'signout')
      await shared.bridge.refreshFleet?.()
      emitSse('mcp.status.changed', {})
      emitAuthAndCatalogRefresh(`mcp:${serverName}`, credentialID)
      return empty204()
    }

    if (credentialID.startsWith('cred_connector_')) {
      const key = credentialID.slice('cred_connector_'.length)
      await shared.bridge.runConnectorAccountOperation?.(key, 'disconnect')
      emitAuthAndCatalogRefresh(`connector:${key}`, credentialID)
      return empty204()
    }

    return empty204()
  }

  let reconcileInFlight = false
  const reconcileAuthState = (emitEvents: boolean): void => {
    if (reconcileInFlight) return
    reconcileInFlight = true
    void buildIntegrationsList()
      .then((list) => {
        const nextSig = JSON.stringify(list)
        if (nextSig !== lastAuthSignature) {
          const initialized = lastAuthSignature !== ''
          lastAuthSignature = nextSig
          if (emitEvents && initialized) {
            emitSse('integration.updated', {})
            emitSse('provider.updated', {})
            emitSse('model.updated', {})
          }
        }
      })
      .finally(() => {
        reconcileInFlight = false
      })
  }

  const handler: RouteHandler = async (url, request) => {
    const pathname = url.pathname
    const method = request.method.toUpperCase()

    // --- Integrations Catalog ---
    if (method === 'GET' && pathname === '/api/integration') {
      return jsonResponse({ location: shared.location(), data: await buildIntegrationsList() })
    }
    if (method === 'GET' && pathname === '/provider/auth') {
      return jsonResponse({})
    }

    const integrationGetMatch = /^\/api\/integration\/([^/]+)$/.exec(pathname)
    if (integrationGetMatch !== null && method === 'GET') {
      const integrationID = decodeURIComponent(integrationGetMatch[1]!)
      const list = await buildIntegrationsList()
      const found =
        list.find(item => item.id === integrationID)
        ?? (integrationID === 'deepseek' ? list.find(item => item.id === 'deepseek-official') : undefined)
      if (found === undefined) {
        return errorResponse(404, 'IntegrationNotFound', `Integration ${integrationID} not found`)
      }
      return jsonResponse({ location: shared.location(), data: found })
    }

    // --- API Key & External Connect ---
    const connectKeyMatch = /^\/api\/integration\/([^/]+)\/connect\/key$/.exec(pathname)
    if (connectKeyMatch !== null && method === 'POST') {
      const integrationID = decodeURIComponent(connectKeyMatch[1]!)
      const body = await readJsonBody(request)
      const key = typeof body.key === 'string' ? body.key : ''
      const label = typeof body.label === 'string' ? body.label : undefined
      return saveIntegrationKey(integrationID, key, label)
    }

    const connectExternalMatch = /^\/api\/integration\/([^/]+)\/connect\/external$/.exec(pathname)
    if (connectExternalMatch !== null && method === 'POST') {
      const integrationID = decodeURIComponent(connectExternalMatch[1]!)
      if (integrationID.startsWith('connector:')) {
        const key = integrationID.slice('connector:'.length)
        await shared.bridge.runConnectorAccountOperation?.(key, 'connect')
      }
      emitAuthAndCatalogRefresh(integrationID)
      return empty204()
    }

    // --- OAuth PKCE & Zero-Tunnel SSH Callback Paste ---
    const oauthStartMatch = /^\/api\/integration\/([^/]+)\/connect\/oauth$/.exec(pathname)
    if (oauthStartMatch !== null && method === 'POST') {
      const integrationID = decodeURIComponent(oauthStartMatch[1]!)
      return startOAuthConnect(integrationID)
    }

    const oauthCompleteMatch = /^\/api\/integration\/([^/]+)\/connect\/oauth\/([^/]+)\/complete$/.exec(pathname)
    if (oauthCompleteMatch !== null && method === 'POST') {
      const integrationID = decodeURIComponent(oauthCompleteMatch[1]!)
      const attemptID = decodeURIComponent(oauthCompleteMatch[2]!)
      return completeOAuthAttempt(integrationID, attemptID, request)
    }

    const oauthAttemptMatch = /^\/api\/integration\/([^/]+)\/connect\/oauth\/([^/]+)$/.exec(pathname)
    if (oauthAttemptMatch !== null) {
      const integrationID = decodeURIComponent(oauthAttemptMatch[1]!)
      const attemptID = decodeURIComponent(oauthAttemptMatch[2]!)
      if (method === 'GET') {
        return getOAuthStatus(integrationID, attemptID)
      }
      if (method === 'DELETE') {
        const tracked = oauthAttempts.get(attemptID)
        if (tracked !== undefined) tracked.cancelled = true
        if (integrationID.startsWith('mcp:')) {
          await shared.bridge.authorizeMcpServer?.(integrationID.slice('mcp:'.length), 'cancel')
        } else {
          await shared.bridge.cancelAccountSignIn?.()
        }
        return empty204()
      }
    }

    // --- Command Connect (`connectorAccounts`) ---
    const cmdStartMatch = /^\/api\/integration\/([^/]+)\/connect\/command$/.exec(pathname)
    if (cmdStartMatch !== null && method === 'POST') {
      const integrationID = decodeURIComponent(cmdStartMatch[1]!)
      const connectorKey = integrationID.startsWith('connector:') ? integrationID.slice('connector:'.length) : integrationID
      const now = Date.now()
      const expires = now + DEFAULT_ATTEMPT_TTL_MS
      const attemptID = Integration.AttemptID.create()
      const entry: TrackedCommandAttempt = {
        attemptID,
        integrationID,
        connectorKey,
        created: now,
        expires,
        status: 'pending',
        message: `正在连接 ${connectorKey}`,
      }
      commandAttempts.set(attemptID, entry)
      void Promise.resolve(shared.bridge.runConnectorAccountOperation?.(connectorKey))
        .then(() => {
          entry.status = 'complete'
          emitAuthAndCatalogRefresh(integrationID, `cred_connector_${connectorKey}`)
        })
        .catch((err) => {
          entry.status = 'failed'
          entry.message = errorMessageText(err)
        })
      return jsonResponse({
        location: shared.location(),
        data: { attemptID, time: { created: now, expires } },
      })
    }

    const cmdAttemptMatch = /^\/api\/integration\/([^/]+)\/connect\/command\/([^/]+)$/.exec(pathname)
    if (cmdAttemptMatch !== null) {
      const attemptID = decodeURIComponent(cmdAttemptMatch[2]!)
      const tracked = commandAttempts.get(attemptID)
      const now = Date.now()
      const time = { created: tracked?.created ?? now, expires: tracked?.expires ?? (now + DEFAULT_ATTEMPT_TTL_MS) }
      if (method === 'GET') {
        const statusPayload: IntegrationCommandAttemptStatus =
          tracked === undefined
            ? { status: 'expired', time }
            : tracked.status === 'failed'
              ? { status: 'failed', message: tracked.message ?? '连接器命令执行失败', time }
              : tracked.status === 'complete'
                ? { status: 'complete', time }
                : { status: 'pending', ...(tracked.message !== undefined ? { message: tracked.message } : {}), time }
        return jsonResponse({ location: shared.location(), data: statusPayload })
      }
      if (method === 'DELETE') {
        if (tracked !== undefined) {
          tracked.status = 'expired'
          await shared.bridge.cancelConnectorAccountOperation?.(tracked.connectorKey)
        }
        return empty204()
      }
    }

    // --- Credential Management (`/api/credential`) ---
    if (pathname === '/api/credential') {
      if (method === 'GET') {
        return jsonResponse({ data: await buildSanitizedCredentialsList() })
      }
      if (method === 'POST') {
        const body = await readJsonBody(request)
        const integrationID = typeof body.integrationID === 'string' ? body.integrationID : 'deepseek-official'
        const label = typeof body.label === 'string' ? body.label : undefined
        const val = isPlainRecord(body.value) ? body.value : {}
        if (val.type === 'key' && typeof val.key === 'string') {
          const saveRes = await saveIntegrationKey(integrationID, val.key, label)
          if (saveRes.status >= 400) return saveRes
          const ref = resolveCredentialRefForIntegration(integrationID, await discoverConfigurableKeyProviders(shared))
          const credId = `cred_key_${ref}`
          return jsonResponse({
            data: {
              id: credId,
              integrationID,
              label: label ?? `${ref}`,
              active: true,
              value: { type: 'key', key: '[REDACTED]' },
            },
          })
        }
        return errorResponse(400, 'BadRequest', 'Unsupported credential value payload.')
      }
    }

    const credActivateMatch = /^\/api\/credential\/([^/]+)\/activate$/.exec(pathname)
    if (credActivateMatch !== null && method === 'POST') {
      const credentialID = decodeURIComponent(credActivateMatch[1]!)
      const matched = (await buildSanitizedCredentialsList()).find(c => c.id === credentialID)
      if (matched !== undefined) {
        emitSse('credential.switched', { integrationID: matched.integrationID, credentialID })
        emitSse('integration.updated', {})
      }
      return empty204()
    }

    const credItemMatch = /^\/api\/credential\/([^/]+)$/.exec(pathname)
    if (credItemMatch !== null) {
      const credentialID = decodeURIComponent(credItemMatch[1]!)
      if (method === 'PATCH') {
        const body = await readJsonBody(request)
        if (typeof body.label === 'string' && body.label.trim().length > 0) {
          customCredentialLabels.set(credentialID, body.label.trim())
        }
        const matched = (await buildSanitizedCredentialsList()).find(c => c.id === credentialID)
        emitAuthAndCatalogRefresh(matched?.integrationID, credentialID)
        return empty204()
      }
      if (method === 'DELETE') {
        return removeCredential(credentialID)
      }
    }

    return undefined
  }

  const attachAuthSync = (): (() => void) => {
    const disposers: Array<() => void> = []
    let initialized = false

    const disposeRoot = createRoot((dispose) => {
      createEffect(() => {
        const acct = shared.bridge.state.account
        void acct?.status
        void acct?.sessionExpired
        void acct?.signInRequired
        void acct?.attempt?.id
        void acct?.attempt?.phase
        void acct?.apiKeys?.length
        void acct?.connectorAccounts?.length
        reconcileAuthState(initialized)
        initialized = true
      })
      return dispose
    })
    disposers.push(disposeRoot)

    const pollTimer = setInterval(() => {
      reconcileAuthState(true)
    }, 250)
    pollTimer.unref?.()
    disposers.push(() => clearInterval(pollTimer))

    if (typeof shared.ctx?.on === 'function') {
      const onDyn = shared.ctx.on.bind(shared.ctx) as unknown as (
        ev: string,
        fn: (...args: unknown[]) => void,
      ) => () => void
      disposers.push(
        onDyn('llm/models-updated', () => {
          reconcileAuthState(true)
        }),
        onDyn('llm/adapters-updated', () => {
          reconcileAuthState(true)
        }),
      )
    }

    return () => {
      while (disposers.length > 0) {
        safeTry(() => disposers.pop()?.(), undefined)
      }
    }
  }

  return {
    handler,
    attachAuthSync,
  }
}
