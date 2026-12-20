/**
 * Layer 2 (`bridge`): DeepSeek Account local browser auto-open, dual SSH (`ssh -L` +
 * Host-header-preserving callback relay) PKCE sign-in, OSC-52 clipboard, multi-provider
 * credentials & OAuth flows, persistent `!command` PTY shell, `@image`/`@file` staging &
 * `ctx.attachments` image byte/path hydration, modal deep-link state, and local `openPathInApp`.
 */
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ModelController } from '@deepseek-ai/dsh-api-settings-controller'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import {
  AttachmentId, admitEncodedImages,
  type AttachmentStore, type EncodedImageAttachment, type FileAttachmentRef, type ImageAttachmentRef, type ImageMediaType,
} from '@deepseek-ai/dsh-attachment'
import { AuthorizationDeclinedError, type AuthorizationPrompt, type AuthorizationService } from '@deepseek-ai/dsh-authorization'
import type { default as ConnectorAccounts, ConnectorAccountEntry } from '@deepseek-ai/dsh-client-ui-connector-account'
import { credentialRef, isCredentialRefName, normalizeApiKey, parseCredentialKey, type CredentialKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { AccountClientMetadata, DeepSeekAccount, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account'
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { ContentBlock, LlmRuntime } from '@deepseek-ai/dsh-llm'
import type { PermissionPresetService } from '@deepseek-ai/dsh-permission-presets'
import type PluginManager from '@deepseek-ai/dsh-plugin-manager'
import type {
  BundleInfo, ChangeResult, PluginInstallCancellation, PluginInstallLogChunk,
  PluginInstallRequestId, PluginUpdateProgress, PluginUpdateResult, PluginUpdateStep,
  PluginVersion, PluginVersionList,
} from '@deepseek-ai/dsh-plugin-manager'
import type { SettingsForms } from '@deepseek-ai/dsh-settings'
import type { TerminalSendOperation, TerminalSessionId, TerminalSessionService } from '@deepseek-ai/dsh-terminal'
import type {
  AccountNotificationView, AccountStateSnapshot, AccountWalletView, ApiKeyCredentialRow,
  AttachedFileMention, AttachedImageMention, AuthorizationFlowView, AuthorizationNoticeView,
  AuthorizationPromptView, ConnectorAccountRow, ImagePreviewEntry, InlineErrorScope,
  ModalRouteTarget, ShellExecutionItem, SignInAttemptSnapshot, ThemeModeName,
  TranscriptFileItem, TranscriptImageItem, UiLocale,
} from '../types.ts'
import { detectTerminalAdaptation, errorMessageText, hasGuiDisplay, isPlainRecord, safeCtxGet, safeTry } from './adaptive-schema.ts'
import {
  completeSlashCommandArgs, groupModelsByProvider, localizeStatusEnum,
  orderModelProviders, parseModalRouteTarget, resolveSlashModalRoute,
  scoreTokenizedModelMatch, SLASH_COMMAND_MODAL_ROUTES,
} from './fleet-bridge.ts'

export {
  completeSlashCommandArgs,
  groupModelsByProvider,
  localizeStatusEnum,
  orderModelProviders,
  parseModalRouteTarget,
  resolveSlashModalRoute,
  scoreTokenizedModelMatch,
  SLASH_COMMAND_MODAL_ROUTES,
}

export interface SshOAuthCallbackValidationOptions {
  readonly allowPortMismatch?: boolean
}
export interface SshOAuthCallbackRelayOptions {
  readonly allowPortMismatch?: boolean
  readonly strictPort?: boolean
}
export type SshOAuthCallbackValidationResult = { readonly ok: true; readonly targetUrl: URL } | { readonly ok: false; readonly error: string }
export type SshOAuthCallbackRelayResult = { readonly ok: true; readonly status: number; readonly targetUrl: URL } | { readonly ok: false; readonly error: string }
export interface AdmittedImageBatch {
  readonly mentions: readonly AttachedImageMention[]
  readonly imageBlocks: readonly ContentBlock[]
  readonly transcriptImages: readonly TranscriptImageItem[]
}

const LOOPBACK_CALLBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const [OAUTH_CALLBACK_PATH, SHELL_EXIT_SENTINEL_CMD] = ['/oauth/callback', 'printf "\\n__DSH_TUI_EC:%d__\\n" "$?"']
const SHELL_EXIT_MARKER_RE = /__DSH_TUI_EC:(-?\d+)__/g
const [SHELL_STREAM_POLL_MS, ATTEMPT_WATCH_POLL_MS, CLIPBOARD_CMD_TIMEOUT_MS, RELAY_TIMEOUT_MS] = [40, 50, 1200, 5000]
const DEFAULT_IMAGE_EXTENSION_MEDIA_TYPES: Readonly<Record<string, ImageMediaType>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
}
const MEDIA_TYPE_TO_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
  'image/bmp': ['.bmp'],
  'image/avif': ['.avif'],
}
function resolveSupportedImageExtensionMediaTypes(ctx?: Context): Readonly<Record<string, ImageMediaType>> {
  const attachments = ctx !== undefined ? safeCtxGet<AttachmentStore>(ctx, 'attachments') : undefined
  const rawMediaTypes = attachments !== undefined
    ? (attachments as unknown as { readonly imageLimits?: { readonly mediaTypes?: readonly string[] } }).imageLimits?.mediaTypes
    : undefined
  if (!Array.isArray(rawMediaTypes) || rawMediaTypes.length === 0) {
    return DEFAULT_IMAGE_EXTENSION_MEDIA_TYPES
  }
  const map: Record<string, ImageMediaType> = {}
  for (const mt of rawMediaTypes) {
    if (typeof mt !== 'string') continue
    const normalized = mt.trim().toLowerCase()
    const exts = MEDIA_TYPE_TO_EXTENSIONS[normalized]
    if (exts !== undefined) {
      for (const ext of exts) map[ext] = normalized as ImageMediaType
    } else if (normalized.startsWith('image/')) {
      const sub = normalized.slice('image/'.length).replace(/\+.*/u, '')
      if (sub.length > 0) map[`.${sub}`] = normalized as ImageMediaType
    }
  }
  return Object.keys(map).length > 0 ? map : DEFAULT_IMAGE_EXTENSION_MEDIA_TYPES
}

function stripOuterMatchingQuotes(input: string): string {
  const trimmed = input.trim()
  if (
    trimmed.length >= 2
    && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

const extractExplicitLoopbackPort = (url: URL, rawText: string): string =>
  url.port !== '' ? url.port : (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)(?:\/|[?#]|$)/i.exec(rawText.trim())?.[1] ?? '')

function isValidPortString(portStr: string): boolean {
  if (!/^\d+$/.test(portStr)) return false
  const num = Number(portStr)
  return Number.isInteger(num) && num >= 1 && num <= 65535
}
function parseStrictLoopbackOrigin(raw: string): { readonly url: URL; readonly port: string; readonly origin: string } | undefined {
  const url = safeTry(() => new URL(raw), undefined)
  if (
    url === undefined
    || url.protocol !== 'http:'
    || url.username !== ''
    || url.password !== ''
    || !LOOPBACK_CALLBACK_HOSTS.has(url.hostname.toLowerCase())
  ) return undefined
  const port = extractExplicitLoopbackPort(url, raw)
  if (!isValidPortString(port)) return undefined
  const normalizedOrigin = Number(port) === 80 ? `http://${url.hostname.toLowerCase()}:80` : url.origin
  return { url, port, origin: normalizedOrigin }
}

/** Extract the normalized loopback `http://<host>:<port>` origin from `attempt.authorizeUrl`'s `redirect_uri` query parameter. */
export function extractRedirectOriginFromAuthorizeUrl(authorizeUrl?: string): string | null {
  if (typeof authorizeUrl !== 'string' || authorizeUrl.trim().length === 0) return null
  const outer = safeTry(() => new URL(authorizeUrl.trim()), undefined)
  if (outer === undefined) return null
  const redirectUri = outer.searchParams.get('redirect_uri')
  if (redirectUri === null || redirectUri.trim().length === 0) return null
  return parseStrictLoopbackOrigin(redirectUri.trim())?.origin ?? null
}

export function authorizeUrlWithTheme(rawUrl: string, themeMode: ThemeModeName): string {
  const parsed = safeTry(() => new URL(rawUrl), undefined)
  if (parsed === undefined || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return rawUrl
  parsed.searchParams.set('theme', themeMode === 'light' ? 'light' : 'dark')
  return parsed.href
}
export function normalizeCustomCallbackOrigin(
  rawInput: string, _fallbackOrigin: string | null = null,
): { readonly ok: true; readonly origin: string | null } | { readonly ok: false; readonly error: string } {
  const trimmed = rawInput.trim()
  if (trimmed.length === 0) return { ok: true, origin: null }
  if (/^[+-]?\d+$/.test(trimmed)) {
    return isValidPortString(trimmed)
      ? { ok: true, origin: `http://127.0.0.1:${String(Number(trimmed))}` }
      : { ok: false, error: '自定义转发端口必须在 1 到 65535 之间。' }
  }
  const parsed = safeTry(() => new URL(trimmed), undefined)
  if (parsed === undefined) return { ok: false, error: '自定义回调源格式无效，请输入端口号（1-65535）或 http://127.0.0.1:<端口>。' }
  if (parsed.protocol !== 'http:') return { ok: false, error: '自定义回调源必须使用 http: 本地回环协议，不支持 https: 或其他协议。' }
  if (parsed.username !== '' || parsed.password !== '') return { ok: false, error: '自定义回调源不允许包含用户名或密码字段。' }
  if (!LOOPBACK_CALLBACK_HOSTS.has(parsed.hostname.toLowerCase())) return { ok: false, error: '自定义回调主机必须为 127.0.0.1、localhost 或 [::1]。' }
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '' || trimmed.includes('?') || trimmed.includes('#')) {
    return { ok: false, error: '自定义回调源不能包含路径、查询参数或片段。' }
  }
  const explicitPort = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)\/?$/i.exec(trimmed)?.[1] ?? ''
  if (!isValidPortString(explicitPort)) return { ok: false, error: '自定义回调源必须显式指定 1 到 65535 之间的端口。' }
  return { ok: true, origin: Number(explicitPort) === 80 ? `http://${parsed.hostname.toLowerCase()}:80` : parsed.origin }
}
export function buildSshTunnelCommand(webServerOrigin: string | null, callbackOrigin: string | null, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!webServerOrigin || webServerOrigin.trim().length === 0) return null
  const ws = parseStrictLoopbackOrigin(webServerOrigin.trim())
  if (ws === undefined) return null
  const cbRaw = callbackOrigin && callbackOrigin.trim().length > 0 ? callbackOrigin.trim() : webServerOrigin.trim()
  const cbPort = parseStrictLoopbackOrigin(cbRaw)?.port ?? ws.port
  const rawUser = (env?.USER ?? env?.LOGNAME ?? '').trim()
  const safeUser = /^[A-Za-z0-9._-]+$/.test(rawUser) ? rawUser : ''
  const connTokens = (env?.SSH_CONNECTION ?? '').trim().split(/\s+/).filter(Boolean)
  const rawServerIp = connTokens.length >= 3 ? (connTokens[2] ?? '') : ''
  const safeServerIp = /^[A-Za-z0-9._:%[\]-]+$/.test(rawServerIp) ? rawServerIp : ''
  const sshTarget = safeUser.length > 0 && safeServerIp.length > 0 ? `${safeUser}@${safeServerIp}` : `${safeUser || 'user'}@remote-host`
  return `ssh -L ${String(Number(cbPort))}:127.0.0.1:${String(Number(ws.port))} ${sshTarget}`
}
export function encodeOsc52ClipboardSequence(text: string, env: NodeJS.ProcessEnv = process.env): string {
  const osc = `\x1b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\x07`
  return typeof env?.TMUX === 'string' && env.TMUX.trim().length > 0 ? `\x1bPtmux;\x1b${osc}\x1b\\` : osc
}
export function createInitialAccountSnapshot(callbackOrigin: string | null = null): AccountStateSnapshot {
  return {
    status: 'signed-out', profile: null, wallets: [], bonusWallets: [], notifications: [], chatExportStatus: 'idle',
    attempt: null, callbackOrigin, webServerOrigin: callbackOrigin, customCallbackOrigin: null, browserAutoOpened: false,
    sshTunnelCommand: buildSshTunnelCommand(callbackOrigin, callbackOrigin), authFlows: [], activeAuthNotice: null,
    activeAuthPrompt: null, apiKeys: [], connectorAccounts: [], signInRequired: false, sessionExpired: false,
  }
}
export function resolveWebServerOrigin(ctx: Context): string | null {
  const webServer = safeCtxGet<WebServer & { readonly origin?: string | (() => string) }>(ctx, 'webServer')
  if (webServer === undefined || webServer === null) return null
  if (typeof webServer.getOrigin === 'function') {
    const resolved = safeTry(() => webServer.getOrigin(), '')
    if (resolved.length > 0) return resolved
  }
  if (typeof webServer.origin === 'function') {
    const fnOrigin = webServer.origin
    const resolved = safeTry(() => fnOrigin(), '')
    if (resolved.length > 0) return resolved
  }
  return typeof webServer.origin === 'string' && webServer.origin.length > 0 ? webServer.origin : null
}
export function validateAndBuildSshOAuthCallbackUrl(
  rawInput: string,
  trustedWebServerOrigin: string,
  expectedCallbackOrigin?: string | null,
  options?: SshOAuthCallbackValidationOptions,
): SshOAuthCallbackValidationResult {
  const unquoted = stripOuterMatchingQuotes(rawInput)
  if (unquoted.length === 0) return { ok: false, error: '请输入浏览器跳转后的完整 OAuth 回调地址。' }
  const trustedRaw = trustedWebServerOrigin.trim()
  if (safeTry(() => new URL(trustedRaw), undefined) === undefined) return { ok: false, error: '本地回调服务地址未就绪，无法校验 SSH 回调端口。' }
  const trusted = parseStrictLoopbackOrigin(trustedRaw)
  if (trusted === undefined) return { ok: false, error: '本地回调服务源不合法，必须为带显式端口的本地 HTTP 回环地址。' }
  const expectedRaw = typeof expectedCallbackOrigin === 'string' && expectedCallbackOrigin.trim().length > 0 ? expectedCallbackOrigin.trim() : trustedRaw
  const expected = parseStrictLoopbackOrigin(expectedRaw)
  if (expected === undefined) return { ok: false, error: '预期回调源不合法，必须为带显式端口的本地 HTTP 回环地址。' }

  const beforeQuery = unquoted.split(/[?#]/u)[0] ?? unquoted
  if (/(?:^|\/)\.\.(?:\/|$)/.test(beforeQuery)) {
    return { ok: false, error: `回调路径必须严格为 ${OAUTH_CALLBACK_PATH}。` }
  }

  let normalizedInput = unquoted
  let wasBareCallbackPath = false
  if (/^(?:127\.0\.0\.1|localhost|\[::1\]):\d+\//i.test(normalizedInput)) {
    normalizedInput = `http://${normalizedInput}`
  } else if (/^\/oauth\/callback\?/i.test(normalizedInput)) {
    wasBareCallbackPath = true
    normalizedInput = safeTry(() => new URL(normalizedInput, expected.origin).href, normalizedInput)
  } else if (/^\?(?:[^#]*&)?(?:code|state|error)=/i.test(normalizedInput)) {
    wasBareCallbackPath = true
    normalizedInput = safeTry(() => new URL(`${OAUTH_CALLBACK_PATH}${normalizedInput}`, expected.origin).href, normalizedInput)
  } else if (/^(?:code|state)=[^&\s]+&/i.test(normalizedInput)) {
    wasBareCallbackPath = true
    normalizedInput = safeTry(() => new URL(`${OAUTH_CALLBACK_PATH}?${normalizedInput}`, expected.origin).href, normalizedInput)
  }

  const parsed = safeTry(() => new URL(normalizedInput), undefined)
  if (parsed === undefined) return { ok: false, error: '回调地址格式无效，请粘贴形如 http://127.0.0.1:<端口>/oauth/callback?... 的完整 URL。' }
  if (parsed.protocol !== 'http:') {
    return { ok: false, error: '回调协议必须为 http:，已拒绝非本地明文回环协议。' }
  }
  if (parsed.username !== '' || parsed.password !== '') return { ok: false, error: '回调地址不允许包含用户名或密码字段。' }
  if (!LOOPBACK_CALLBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, error: '回调主机必须为 127.0.0.1、localhost 或 [::1]，已拦截外部主机请求。' }
  }

  if (!wasBareCallbackPath) {
    const parsedPort = extractExplicitLoopbackPort(parsed, normalizedInput)
    const hasExplicitZeroPort = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):0+(?:\/|[?#]|$)/i.test(normalizedInput)
    if (hasExplicitZeroPort) {
      return { ok: false, error: '回调端口必须在 1 到 65535 之间。' }
    }
    if (options?.allowPortMismatch === true) {
      if (parsedPort !== '' && !isValidPortString(parsedPort)) {
        return { ok: false, error: `回调端口（${parsedPort}）无效。` }
      }
    } else if (!isValidPortString(parsedPort) || parsedPort !== expected.port) {
      return { ok: false, error: `回调端口（${parsedPort || '默认端口'}）与当前登录预期端口（${expected.port}）不匹配。` }
    }
  }

  if (parsed.pathname !== OAUTH_CALLBACK_PATH) return { ok: false, error: `回调路径必须严格为 ${OAUTH_CALLBACK_PATH}。` }
  const [codes, states, errors, errorDescs] = [
    parsed.searchParams.getAll('code'), parsed.searchParams.getAll('state'),
    parsed.searchParams.getAll('error'), parsed.searchParams.getAll('error_description'),
  ]
  if (codes.length > 1 || states.length > 1 || errors.length > 1) return { ok: false, error: '回调查询参数包含重复的 code、state 或 error 字段。' }
  const [rawCode, rawState, rawError, rawErrorDesc] = [codes[0], states[0], errors[0], errorDescs[0]]
  const hasCodeAndState = Boolean(rawCode && rawCode.trim().length > 0 && rawState && rawState.trim().length > 0)
  const hasError = Boolean(rawError && rawError.trim().length > 0)
  if (!hasCodeAndState && !hasError) return { ok: false, error: '回调地址缺少非空的 code + state 参数（或 error 参数）。' }
  const targetUrl = new URL(OAUTH_CALLBACK_PATH, trusted.origin)
  if (rawCode !== undefined && rawCode.trim().length > 0) targetUrl.searchParams.set('code', rawCode)
  if (rawState !== undefined && rawState.trim().length > 0) targetUrl.searchParams.set('state', rawState)
  if (rawError !== undefined && rawError.trim().length > 0) targetUrl.searchParams.set('error', rawError)
  if (rawErrorDesc !== undefined && rawErrorDesc.trim().length > 0) targetUrl.searchParams.set('error_description', rawErrorDesc)
  return { ok: true, targetUrl }
}
export async function relaySshOAuthCallback(
  rawInput: string,
  trustedWebServerOrigin: string,
  expectedCallbackOrigin?: string | null | typeof fetch,
  options?: SshOAuthCallbackRelayOptions,
): Promise<SshOAuthCallbackRelayResult> {
  const resolvedExpectedOrigin = typeof expectedCallbackOrigin === 'string' ? expectedCallbackOrigin : null
  const allowPortMismatch = options?.strictPort === true ? false : (options?.allowPortMismatch === true)
  const validation = validateAndBuildSshOAuthCallbackUrl(rawInput, trustedWebServerOrigin, resolvedExpectedOrigin, { allowPortMismatch })
  if (!validation.ok) return { ok: false, error: validation.error }
  const wsUrl = new URL(trustedWebServerOrigin.trim())
  const wsPort = Number(extractExplicitLoopbackPort(wsUrl, trustedWebServerOrigin))
  const wsHostname = wsUrl.hostname.replace(/^\[|\]$/g, '')
  const expectedRaw = resolvedExpectedOrigin && resolvedExpectedOrigin.trim().length > 0 ? resolvedExpectedOrigin.trim() : trustedWebServerOrigin.trim()
  const expectedUrl = new URL(expectedRaw)
  const expectedPort = extractExplicitLoopbackPort(expectedUrl, expectedRaw)
  const expectedHostHeader = Number(expectedPort) === 80 ? `${expectedUrl.hostname}:80` : expectedUrl.host
  const requestPath = `${OAUTH_CALLBACK_PATH}?${validation.targetUrl.searchParams.toString()}`
  try {
    const status = await new Promise<number>((resolve, reject) => {
      let settled = false
      const finish = (code: number): void => { if (!settled) { settled = true; resolve(code) } }
      const req = http.request(
        { protocol: 'http:', hostname: wsHostname, port: wsPort, method: 'GET', path: requestPath, headers: { Host: expectedHostHeader, Connection: 'close' }, timeout: RELAY_TIMEOUT_MS },
        (res) => { const code = res.statusCode ?? 502; res.resume(); res.once('end', () => finish(code)); res.once('close', () => finish(code)) },
      )
      req.once('timeout', () => req.destroy(new Error('连接本地授权回调服务超时')))
      req.once('error', (err) => { if (!settled) { settled = true; reject(err) } })
      req.end()
    })
    return status >= 200 && status < 400
      ? { ok: true, status, targetUrl: validation.targetUrl }
      : { ok: false, error: `本地授权回调校验未通过或已过期（HTTP ${String(status)}），请重新发起登录。` }
  } catch (error) {
    return { ok: false, error: `无法连接本地授权回调服务：${errorMessageText(error)}` }
  }
}
export function looksLikeLoopbackOAuthCallback(rawText: string): boolean {
  const cleaned = stripOuterMatchingQuotes(rawText)
  if (cleaned.length === 0) return false
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/oauth\/callback(?:$|[/?#])/i.test(cleaned)) {
    return true
  }
  if (/^(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/oauth\/callback(?:$|[/?#])/i.test(cleaned)) {
    return true
  }
  return /^\/oauth\/callback\?(?:[^#]*&)?(?:code|error)=/i.test(cleaned)
}
export function redactSensitiveText(text: string, trackedSecrets?: Iterable<string>): string {
  if (text.length === 0) return text
  let out = text
    .replace(/([?&](?:code|state|access_token|refresh_token)=)[^&\s#]+/gi, '$1[REDACTED]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED_BEARER]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, '[REDACTED_API_KEY]')
  if (trackedSecrets !== undefined) {
    for (const secret of trackedSecrets) if (secret.length >= 6 && out.includes(secret)) out = out.split(secret).join('[REDACTED]')
  }
  return out
}
export function extractImageMentionTokens(
  rawText: string,
  ctx?: Context,
): Array<{ readonly rawPath: string; readonly mediaType: ImageMediaType }> {
  const mediaMap = resolveSupportedImageExtensionMediaTypes(ctx)
  const found: Array<{ readonly rawPath: string; readonly mediaType: ImageMediaType }> = []
  const seen = new Set<string>()
  for (const match of rawText.matchAll(/(?:^|\s)@(?:"([^"]+)"|([^\s]+))/g)) {
    const candidate = (match[1] ?? match[2] ?? '').trim()
    if (candidate.length === 0 || seen.has(candidate)) continue
    const mediaType = mediaMap[path.extname(candidate).toLowerCase()]
    if (mediaType !== undefined) { seen.add(candidate); found.push({ rawPath: candidate, mediaType }) }
  }
  return found
}
function extractFileMentionTokens(rawText: string, ctx?: Context): string[] {
  const mediaMap = resolveSupportedImageExtensionMediaTypes(ctx)
  const found: string[] = []
  const seen = new Set<string>()
  for (const match of rawText.matchAll(/(?:^|\s)@(?:"([^"]+)"|([^\s]+))/g)) {
    const candidate = (match[1] ?? match[2] ?? '').trim()
    if (candidate.length === 0 || seen.has(candidate)) continue
    if (candidate.startsWith('[') || candidate.toLowerCase().startsWith('session:') || candidate.startsWith('dsh-session:')) continue
    const ext = path.extname(candidate).toLowerCase()
    if (mediaMap[ext] !== undefined) continue
    seen.add(candidate)
    found.push(candidate)
  }
  return found
}
async function admitEncodedBatchOnStore(attachments: AttachmentStore, batch: readonly EncodedImageAttachment[]): Promise<readonly ImageAttachmentRef[]> {
  const custom = attachments as AttachmentStore & { admitEncodedImages?: (items: readonly EncodedImageAttachment[]) => Promise<readonly ImageAttachmentRef[]> }
  return typeof custom.admitEncodedImages === 'function' ? custom.admitEncodedImages(batch) : admitEncodedImages(attachments, batch)
}
export async function admitPromptImageMentions(
  ctx: Context, rawText: string, cwd: string, excludedAbsPaths?: ReadonlySet<string>,
): Promise<AdmittedImageBatch> {
  const tokens = extractImageMentionTokens(rawText, ctx).filter(
    t => !(excludedAbsPaths?.has(path.resolve(cwd, t.rawPath))),
  )
  if (tokens.length === 0) return { mentions: [], imageBlocks: [], transcriptImages: [] }
  const attachments = safeCtxGet<AttachmentStore>(ctx, 'attachments')
  if (attachments === undefined) throw new Error('当前宿主未挂载附件存储服务（ctx.attachments），无法添加二进制图片附件。')
  const [encodedBatch, rawPaths, absPaths, rawBytesList]: [EncodedImageAttachment[], string[], string[], Uint8Array[]] = [[], [], [], []]
  for (const token of tokens) {
    const absPath = path.resolve(cwd, token.rawPath)
    const fileStat = await stat(absPath).catch(() => undefined)
    if (fileStat === undefined || !fileStat.isFile()) throw new Error(`找不到图片文件或路径不是普通文件：${token.rawPath}`)
    const bytes = await readFile(absPath)
    encodedBatch.push({ mediaType: token.mediaType, data: Buffer.from(bytes).toString('base64'), name: path.basename(absPath) })
    rawPaths.push(token.rawPath)
    absPaths.push(absPath)
    rawBytesList.push(new Uint8Array(bytes))
  }
  const refs = await admitEncodedBatchOnStore(attachments, encodedBatch)
  const [mentions, imageBlocks, transcriptImages]: [AttachedImageMention[], ContentBlock[], TranscriptImageItem[]] = [[], [], []]
  for (const [idx, ref] of refs.entries()) {
    const rawPath = rawPaths[idx] ?? ref.name ?? `image-${String(idx + 1)}`
    const hostPath = absPaths[idx] ?? path.resolve(cwd, rawPath)
    const pngBytes = rawBytesList[idx]
    mentions.push({ path: rawPath, mediaType: ref.mediaType, bytes: ref.bytes, attachmentId: ref.attachmentId, hostPath })
    imageBlocks.push({ type: 'image', attachment: ref })
    transcriptImages.push({
      id: ref.attachmentId,
      name: ref.name ?? path.basename(hostPath),
      mediaType: ref.mediaType,
      bytes: ref.bytes,
      hostPath,
      ...(pngBytes !== undefined ? { pngBytes } : {}),
      ...(typeof ref.width === 'number' && ref.width > 0 ? { width: ref.width } : {}),
      ...(typeof ref.height === 'number' && ref.height > 0 ? { height: ref.height } : {}),
    })
  }
  return { mentions, imageBlocks, transcriptImages }
}
async function stagePromptFileMentions(
  rawText: string, cwd: string, excludedAbsPaths?: ReadonlySet<string>,
): Promise<readonly AttachedFileMention[]> {
  const tokens = extractFileMentionTokens(rawText)
  if (tokens.length === 0) return []
  const staged: AttachedFileMention[] = []
  for (const rawPath of tokens) {
    const absPath = path.resolve(cwd, rawPath)
    if (excludedAbsPaths?.has(absPath)) continue
    const fileStat = await stat(absPath).catch(() => undefined)
    if (fileStat !== undefined && fileStat.isFile()) {
      staged.push({ path: rawPath, name: path.basename(absPath), bytes: fileStat.size })
    }
  }
  return staged
}
function toImageAttachmentRef(item: {
  readonly id: string
  readonly name?: string
  readonly mediaType?: string
  readonly bytes?: number
  readonly width?: number
  readonly height?: number
}): ImageAttachmentRef {
  const mt = item.mediaType
  const mediaType: ImageMediaType = (mt === 'image/png' || mt === 'image/jpeg' || mt === 'image/webp' || mt === 'image/gif')
    ? mt
    : 'image/png'
  return {
    attachmentId: AttachmentId(item.id),
    mediaType,
    bytes: item.bytes ?? 0,
    width: item.width ?? 1,
    height: item.height ?? 1,
    ...(item.name !== undefined ? { name: item.name } : {}),
  }
}
async function hydrateTranscriptImages(
  ctx: Context, items: readonly TranscriptImageItem[], rawBlocks?: readonly ContentBlock[],
): Promise<TranscriptImageItem[]> {
  if (items.length === 0) return []
  const attachments = safeCtxGet<AttachmentStore>(ctx, 'attachments')
  const refById = new Map<string, ImageAttachmentRef>()
  if (rawBlocks !== undefined) {
    for (const block of rawBlocks) {
      const raw = block as unknown
      if (isPlainRecord(raw) && raw.type === 'image' && isPlainRecord(raw.attachment) && typeof raw.attachment.attachmentId === 'string') {
        refById.set(raw.attachment.attachmentId, raw.attachment as unknown as ImageAttachmentRef)
      }
    }
  }
  const out: TranscriptImageItem[] = []
  for (const item of items) {
    if (item.offloaded === true) {
      out.push({
        id: item.id,
        name: item.name,
        mediaType: item.mediaType,
        ...(item.bytes !== undefined ? { bytes: item.bytes } : {}),
        ...(item.width !== undefined ? { width: item.width } : {}),
        ...(item.height !== undefined ? { height: item.height } : {}),
        offloaded: true,
      })
      continue
    }
    const ref = refById.get(item.id) ?? toImageAttachmentRef(item)
    const storeHostPath = attachments !== undefined && typeof attachments.imageHostPath === 'function'
      ? safeTry(() => attachments.imageHostPath(ref), undefined)
      : undefined
    const hostPath = item.hostPath ?? (typeof storeHostPath === 'string' && storeHostPath.length > 0 ? storeHostPath : undefined)
    let pngBytes = item.pngBytes
    let width = item.width
    let height = item.height
    let bytes = item.bytes
    let mediaType = item.mediaType
    if (pngBytes === undefined && attachments !== undefined && typeof attachments.readImage === 'function') {
      const stored = await attachments.readImage(ref).catch(() => undefined)
      if (stored !== undefined) {
        pngBytes = stored.data
        const sRef = stored.ref ?? (stored as unknown as { attachment?: ImageAttachmentRef }).attachment
        if (typeof sRef?.width === 'number' && sRef.width > 0) width = sRef.width
        if (typeof sRef?.height === 'number' && sRef.height > 0) height = sRef.height
        if (typeof sRef?.bytes === 'number' && sRef.bytes >= 0) bytes = sRef.bytes
        if (typeof sRef?.mediaType === 'string' && sRef.mediaType.length > 0) mediaType = sRef.mediaType
      }
    }
    if (pngBytes === undefined && hostPath !== undefined) {
      const diskBytes = await readFile(hostPath).catch(() => undefined)
      if (diskBytes !== undefined) pngBytes = new Uint8Array(diskBytes)
    }
    out.push({
      ...item,
      mediaType,
      ...(hostPath !== undefined ? { hostPath } : {}),
      ...(pngBytes !== undefined ? { pngBytes } : {}),
      ...(bytes !== undefined ? { bytes } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    })
  }
  return out
}
async function hydrateTranscriptFiles(
  ctx: Context, items: readonly TranscriptFileItem[], rawBlocks?: readonly ContentBlock[],
): Promise<TranscriptFileItem[]> {
  if (items.length === 0) return []
  const attachments = safeCtxGet<AttachmentStore>(ctx, 'attachments')
  if (attachments === undefined || typeof attachments.fileHostPath !== 'function') return [...items]
  const refById = new Map<string, FileAttachmentRef>()
  if (rawBlocks !== undefined) {
    for (const block of rawBlocks) {
      const raw = block as unknown
      if (isPlainRecord(raw) && raw.type === 'file' && isPlainRecord(raw.attachment) && typeof raw.attachment.attachmentId === 'string') {
        refById.set(raw.attachment.attachmentId, raw.attachment as unknown as FileAttachmentRef)
      }
    }
  }
  return items.map((item) => {
    const ref: FileAttachmentRef = refById.get(item.id) ?? {
      attachmentId: AttachmentId(item.id), name: item.name, bytes: item.bytes ?? 0,
    }
    const resolved = item.hostPath ?? safeTry(() => attachments.fileHostPath(ref), undefined)
    return resolved !== undefined && resolved.length > 0 ? { ...item, hostPath: resolved } : item
  })
}
async function hydrateImagePreviewEntries(
  ctx: Context, items: readonly ImagePreviewEntry[],
): Promise<ImagePreviewEntry[]> {
  if (items.length === 0) return []
  const attachments = safeCtxGet<AttachmentStore>(ctx, 'attachments')
  const out: ImagePreviewEntry[] = []
  for (const entry of items) {
    let hostPath = entry.hostPath
    let pngBytes = entry.pngBytes
    let width = entry.width
    let height = entry.height
    let bytes = entry.bytes
    let mediaType = entry.mediaType
    const ref = toImageAttachmentRef({
      id: entry.id, name: entry.title, ...(mediaType !== undefined ? { mediaType } : {}),
      ...(bytes !== undefined ? { bytes } : {}), ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}),
    })
    if (hostPath === undefined && attachments !== undefined && typeof attachments.imageHostPath === 'function') {
      const storePath = safeTry(() => attachments.imageHostPath(ref), undefined)
      if (typeof storePath === 'string' && storePath.length > 0) hostPath = storePath
    }
    if (pngBytes === undefined && attachments !== undefined && typeof attachments.readImage === 'function') {
      const stored = await attachments.readImage(ref).catch(() => undefined)
      if (stored !== undefined) {
        pngBytes = stored.data
        const sRef = stored.ref ?? (stored as unknown as { attachment?: ImageAttachmentRef }).attachment
        if (typeof sRef?.width === 'number' && sRef.width > 0) width = sRef.width
        if (typeof sRef?.height === 'number' && sRef.height > 0) height = sRef.height
        if (typeof sRef?.bytes === 'number' && sRef.bytes >= 0) bytes = sRef.bytes
        if (typeof sRef?.mediaType === 'string') mediaType = sRef.mediaType
      }
    }
    if (pngBytes === undefined && hostPath !== undefined) {
      const diskBytes = await readFile(hostPath).catch(() => undefined)
      if (diskBytes !== undefined) {
        pngBytes = new Uint8Array(diskBytes)
        bytes ??= diskBytes.byteLength
      }
    }
    out.push({
      ...entry,
      ...(mediaType !== undefined ? { mediaType } : {}),
      ...(bytes !== undefined ? { bytes } : {}),
      ...(hostPath !== undefined ? { hostPath } : {}),
      ...(pngBytes !== undefined ? { pngBytes } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    })
  }
  return out
}

function pickLocalizedText(value: unknown, locale: UiLocale): string {
  if (typeof value === 'string') return value
  if (!isPlainRecord(value)) return ''
  for (const key of [locale, 'zh-CN', 'zh_CN', 'zh', 'en-US', 'en_US', 'en']) if (typeof value[key] === 'string') return value[key] as string
  return Object.values(value).find((v): v is string => typeof v === 'string') ?? ''
}
function mapConnectorAccountEntry(entry: ConnectorAccountEntry, locale: UiLocale): ConnectorAccountRow {
  const operations: string[] = []
  for (const btn of entry.display.buttons) if (btn.command.kind === 'start' && !operations.includes(btn.command.operation)) operations.push(btn.command.operation)
  const canCancel = entry.display.buttons.some(btn => btn.command.kind === 'cancel')
  const rawDetail = pickLocalizedText(entry.display.detail, locale) || pickLocalizedText(entry.display.failure?.text, locale)
  const detail = rawDetail.length > 0 ? localizeStatusEnum(rawDetail, locale) : ''
  const rawStatus = pickLocalizedText(entry.display.status, locale)
  const statusText = localizeStatusEnum(rawStatus.trim().length > 0 ? rawStatus : entry.display.phase, locale)
  return {
    key: entry.key, ...(entry.packageName !== undefined ? { packageName: entry.packageName } : {}),
    title: pickLocalizedText(entry.copy.title, locale) || entry.key,
    phase: entry.display.phase, statusText,
    ...(detail.length > 0 ? { detail } : {}),
    ...(entry.operation?.authorizationUrl !== undefined ? { authorizationUrl: entry.operation.authorizationUrl } : {}),
    ...(operations.length > 0 ? { operations } : {}),
    ...(canCancel && entry.operation !== undefined ? { cancellableOperationId: entry.operation.id } : {}),
  }
}
export function cleanPtyCommandOutput(rawText: string, command: string, settled: boolean): { readonly stdout: string; readonly exitCode: number | null } {
  let text = rawText.replace(/\r\n/g, '\n')
  if (text.startsWith(`${command}\n`)) text = text.slice(command.length + 1)
  else if (text === command) text = ''
  let exitCode: number | null = null
  for (const match of text.matchAll(SHELL_EXIT_MARKER_RE)) {
    const parsed = Number.parseInt(match[1] ?? '', 10)
    if (Number.isSafeInteger(parsed)) exitCode = parsed
  }
  text = text
    .replace(/\n?(?:dsh>\s*)?printf\s+"\\n__DSH_TUI_EC:%d__\\n"\s+"\$\?"[^\n]*\n?/g, '\n')
    .replace(/\n?__DSH_TUI_EC:-?\d+__\n?/g, '\n')
  text = settled ? text.replace(/\n?dsh>\s*$/, '') : text.replace(/\n?(?:dsh>\s*)?printf[^\n]*$/, '')
  return { stdout: text.replace(/^\n+/, '').replace(/\n+$/, ''), exitCode }
}
function spawnDetachedTarget(target: string): boolean {
  try {
    const child = process.platform === 'darwin'
      ? spawn('open', [target], { detached: true, stdio: 'ignore' })
      : process.platform === 'win32'
        ? spawn('cmd', ['/c', 'start', '', target], { detached: true, stdio: 'ignore', windowsHide: true })
        : spawn('xdg-open', [target], { detached: true, stdio: 'ignore' })
    child.on('error', () => undefined)
    child.unref()
    return true
  } catch {
    return false
  }
}
function launchDetachedBrowser(url: string, customOpener?: (url: string) => Promise<boolean> | boolean | void): void {
  if (!/^https?:\/\//i.test(url)) return
  if (customOpener !== undefined) { void Promise.resolve(safeTry(() => customOpener(url), undefined)).catch(() => undefined); return }
  spawnDetachedTarget(url)
}
function tryPipeToLocalClipboardCommand(command: string, args: readonly string[], text: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (ok: boolean): void => { if (!settled) { settled = true; clearTimeout(timer); resolve(ok) } }
    const timer = setTimeout(() => { safeTry(() => child.kill(), false); finish(false) }, CLIPBOARD_CMD_TIMEOUT_MS)
    timer.unref?.()
    let child: ReturnType<typeof spawn>
    try { child = spawn(command, [...args], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true }) }
    catch { finish(false); return }
    child.on('error', () => finish(false)); child.on('close', code => finish(code === 0))
    if (!child.stdin) { finish(false); return }
    child.stdin.on('error', () => undefined)
    try { child.stdin.end(text, 'utf8') } catch { finish(false) }
  })
}
async function copyViaLocalOsCommand(text: string): Promise<boolean> {
  if (process.platform === 'darwin') return tryPipeToLocalClipboardCommand('pbcopy', [], text)
  if (process.platform === 'win32') return tryPipeToLocalClipboardCommand('clip', [], text)
  if (!hasGuiDisplay(process.env)) return false
  return (await tryPipeToLocalClipboardCommand('wl-copy', [], text)) || tryPipeToLocalClipboardCommand('xclip', ['-selection', 'clipboard'], text)
}
const isAttemptInFlightPhase = (phase: SignInAttemptSnapshot['phase'] | undefined): boolean =>
  phase === 'initializing' || phase === 'waiting-browser' || phase === 'exchanging' || phase === 'committing'

export interface HostServicesHostHooks {
  readonly ctx: Context; readonly getActiveAgent: () => Agent | undefined; readonly getLocale: () => UiLocale
  readonly getThemeMode: () => ThemeModeName; readonly getCwd: () => string; readonly isAgentTurnRunning: () => boolean
  readonly cancelActiveTurn: () => void; readonly onAccountSnapshot: (snapshot: AccountStateSnapshot) => void
  readonly onShellExecutions: (items: readonly ShellExecutionItem[]) => void
  readonly onAttachedImages: (items: readonly AttachedImageMention[]) => void
  readonly onAttachedFiles?: (items: readonly AttachedFileMention[]) => void
  readonly onModalRouteChanged?: (route: ModalRouteTarget | null) => void
  readonly onPermissionPresetChanged: (preset: string) => void; readonly onModelsMayHaveChanged: () => Promise<void>
  readonly pushToast: (message: string) => void; readonly setInlineError: (scope: InlineErrorScope, message: string) => void
  readonly clearInlineError: (scope: InlineErrorScope) => void; readonly initialCallbackPort?: number
  readonly isSshSession?: () => boolean; readonly openExternalUrl?: (url: string) => Promise<boolean> | boolean | void
  readonly writeOsc52?: (sequence: string) => void; readonly runSystemClipboard?: (text: string) => Promise<boolean>
}
interface ActiveShellRunRecord {
  readonly id: string; readonly agent: Agent; readonly sessionId: TerminalSessionId
  readonly operation: TerminalSendOperation; readonly abort: AbortController; interrupted: boolean; done: Promise<void>
}
function isSlashTmpPath(candidatePath: string): boolean {
  const resolved = path.resolve(candidatePath)
  if (
    resolved === '/tmp'
    || resolved === '/private/tmp'
    || resolved.startsWith('/tmp/')
    || resolved.startsWith('/private/tmp/')
  ) {
    return true
  }
  try {
    const real = realpathSync.native(resolved)
    return (
      real === '/tmp'
      || real === '/private/tmp'
      || real.startsWith('/tmp/')
      || real.startsWith('/private/tmp/')
    )
  } catch {
    return false
  }
}

function ensureNonTmpSubdir(tmpBase: string, leafName: string): string {
  const target = path.join(tmpBase, leafName)
  try {
    mkdirSync(target, { recursive: true })
    return target
  } catch {
    return tmpBase
  }
}

/**
 * Scrub inherited shell startup files (`BASH_ENV`, `ENV`) so non-interactive `bash -c`
 * executions inside `@deepseek-ai/dsh-bash-local` stay rooted in `--cwd` / `args.workdir`,
 * and populate existing writable sandbox cache/config fallbacks (`MPLCONFIGDIR`,
 * `XDG_CACHE_HOME`, `XDG_CONFIG_HOME`) for `bwrap` child tools (`matplotlib`, `fontconfig`,
 * headless `soffice`) without writing to outer `/tmp` or `$HOME`.
 */
export function sanitizeChildShellEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  delete env.BASH_ENV
  delete env.ENV

  const tmpBase = typeof env.TMPDIR === 'string' && env.TMPDIR.trim().length > 0
    ? env.TMPDIR.trim()
    : os.tmpdir()
  const usesEphemeralSlashTmp = isSlashTmpPath(tmpBase)

  if (typeof env.MPLCONFIGDIR !== 'string' || env.MPLCONFIGDIR.trim().length === 0) {
    env.MPLCONFIGDIR = usesEphemeralSlashTmp
      ? '/tmp/dsh-matplotlib-cache'
      : ensureNonTmpSubdir(tmpBase, 'dsh-matplotlib-cache')
  }

  if (typeof env.XDG_CACHE_HOME !== 'string' || env.XDG_CACHE_HOME.trim().length === 0) {
    env.XDG_CACHE_HOME = usesEphemeralSlashTmp
      ? '/tmp'
      : ensureNonTmpSubdir(tmpBase, 'dsh-xdg-cache')
  }

  if (typeof env.XDG_CONFIG_HOME !== 'string' || env.XDG_CONFIG_HOME.trim().length === 0) {
    env.XDG_CONFIG_HOME = usesEphemeralSlashTmp
      ? '/tmp'
      : ensureNonTmpSubdir(tmpBase, 'dsh-xdg-config')
  }
}

export type PluginUpdateSource = 'registry' | 'git'

export interface PluginUpdateSettings {
  readonly autoCheckUpdates: boolean
  readonly updateCheckIntervalHours: number
  readonly updateSource: PluginUpdateSource
  readonly upstreamRepo: string
  readonly showBalanceInSidebar?: boolean
}

export const PLUGIN_UPDATE_SETTINGS_NS = 'dsh-opencode-tui.update'

export const DEFAULT_PLUGIN_UPDATE_SETTINGS: PluginUpdateSettings = {
  autoCheckUpdates: true,
  updateCheckIntervalHours: 24,
  updateSource: 'registry',
  upstreamRepo: 'anomalyco/opencode',
  showBalanceInSidebar: false,
}

export interface UpstreamLockSnapshot {
  readonly present: boolean
  readonly schemaVersion: number
  readonly upstreamRepo: string
  readonly upstreamTag: string
  readonly upstreamCommit: string
  readonly syncedAt: string | null
  readonly opentuiVersion: string | null
  readonly opentuiPackages: readonly string[]
  readonly protectedLocalFiles: readonly string[]
  readonly hygieneGates: Readonly<Record<string, unknown>>
  readonly remoteStatus: 'skipped' | 'offline' | 'up-to-date' | 'update-available'
  readonly latestRemoteTag: string | null
  readonly lastCheckedAt: string | null
  readonly error: string | null
}

export interface PluginUpdateLogEntry {
  readonly timestamp: number
  readonly requestId?: string
  readonly jobId: string
  readonly stream: 'stdout' | 'stderr'
  readonly text: string
  readonly exitCode?: number | null
}

export interface PluginUpdateVersionEntry {
  readonly version: string
  readonly publishedAt?: string
  readonly tags: readonly string[]
  readonly prerelease: boolean
  readonly deprecated?: string
  readonly bundle: boolean
  readonly compatible: boolean
  readonly incompatibleReason?: string
}

export interface PluginUpdateSnapshot {
  readonly available: boolean
  readonly targetBundle: string | null
  readonly installedVersion: string | null
  readonly updateKind: PluginUpdateSource | 'local' | null
  readonly latestVersion: string | null
  readonly hasUpdate: boolean
  readonly versions: readonly PluginUpdateVersionEntry[]
  readonly omittedVersions: number
  readonly status: 'idle' | 'checking' | 'available' | 'up-to-date' | 'updating' | 'unavailable' | 'error'
  readonly step: PluginUpdateStep | null
  readonly activeRequestId: string | null
  readonly lastCheckedAt: string | null
  readonly lastResult: {
    readonly from: string
    readonly to: string
    readonly step: 'check' | 'remove' | 'install'
    readonly application: ChangeResult['application']
    readonly restartReason?: string
    readonly error?: string
    readonly restored: boolean
    readonly restoreResult?: ChangeResult
  } | null
  readonly logs: readonly PluginUpdateLogEntry[]
  readonly error: string | null
  readonly changeSeq: number
}

export interface PluginUpdateStatusEnvelope {
  readonly pluginUpdate: PluginUpdateSnapshot
  readonly upstreamSync: UpstreamLockSnapshot
  readonly settings: PluginUpdateSettings
}

const MAX_UPDATE_LOG_LINES = 120
const UPDATE_STARTUP_DELAY_MS = 1500
const UPSTREAM_REMOTE_TIMEOUT_MS = 4000
const UPDATE_AGENT_UA = 'Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)'

function clampIntervalHours(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(num)) return DEFAULT_PLUGIN_UPDATE_SETTINGS.updateCheckIntervalHours
  return Math.max(1, Math.min(168, Math.round(num)))
}

function normalizeUpdateSource(raw: unknown): PluginUpdateSource {
  return raw === 'git' ? 'git' : 'registry'
}

function resolveDefaultPackageRoot(): string {
  const candidates = [
    path.resolve(process.cwd()),
    path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..'),
    path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'),
  ]
  for (const dir of candidates) {
    try {
      const pkgRaw = readFileSync(path.join(dir, 'package.json'), 'utf8')
      const parsed = JSON.parse(pkgRaw) as { name?: unknown }
      if (parsed.name === '@local/dsh-opencode-tui') return dir
    } catch {
      // Try next candidate.
    }
  }
  return process.cwd()
}

export function readUpstreamLockSnapshot(
  packageRoot?: string,
  fallbackRepo: string = DEFAULT_PLUGIN_UPDATE_SETTINGS.upstreamRepo,
): UpstreamLockSnapshot {
  const baseDir = packageRoot ?? resolveDefaultPackageRoot()
  const lockPath = path.join(baseDir, 'upstream-lock.json')
  try {
    const raw = readFileSync(lockPath, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const opentuiPackages = Array.isArray(parsed.opentuiPackages)
      ? parsed.opentuiPackages.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : isPlainRecord(parsed.opentuiPackages)
        ? Object.entries(parsed.opentuiPackages)
          .filter(([name]) => name.trim().length > 0)
          .map(([name, version]) => (typeof version === 'string' && version.trim().length > 0 ? `${name.trim()}@${version.trim()}` : name.trim()))
        : []
    const protectedLocalFiles = Array.isArray(parsed.protectedLocalFiles)
      ? parsed.protectedLocalFiles
        .map((item) => {
          if (typeof item === 'string') return item.trim()
          if (isPlainRecord(item) && typeof item.path === 'string') return item.path.trim()
          return ''
        })
        .filter((item): item is string => item.length > 0)
      : []
    const hygieneGates = isPlainRecord(parsed.hygieneGates) ? { ...parsed.hygieneGates } : {}
    return {
      present: true,
      schemaVersion: typeof parsed.schemaVersion === 'number' && Number.isFinite(parsed.schemaVersion) ? parsed.schemaVersion : 1,
      upstreamRepo: typeof parsed.upstreamRepo === 'string' && parsed.upstreamRepo.trim().length > 0
        ? parsed.upstreamRepo.trim()
        : fallbackRepo,
      upstreamTag: typeof parsed.upstreamTag === 'string' ? parsed.upstreamTag.trim() : '',
      upstreamCommit: typeof parsed.upstreamCommit === 'string' ? parsed.upstreamCommit.trim() : '',
      syncedAt: typeof parsed.syncedAt === 'string' && parsed.syncedAt.trim().length > 0 ? parsed.syncedAt.trim() : null,
      opentuiVersion: typeof parsed.opentuiVersion === 'string' && parsed.opentuiVersion.trim().length > 0 ? parsed.opentuiVersion.trim() : null,
      opentuiPackages,
      protectedLocalFiles,
      hygieneGates,
      remoteStatus: 'skipped',
      latestRemoteTag: null,
      lastCheckedAt: null,
      error: null,
    }
  } catch {
    return {
      present: false,
      schemaVersion: 1,
      upstreamRepo: fallbackRepo,
      upstreamTag: '',
      upstreamCommit: '',
      syncedAt: null,
      opentuiVersion: null,
      opentuiPackages: [],
      protectedLocalFiles: [],
      hygieneGates: {},
      remoteStatus: 'skipped',
      latestRemoteTag: null,
      lastCheckedAt: null,
      error: null,
    }
  }
}

export function buildPluginUpdateSettingsDescriptor(settings: PluginUpdateSettings, revision: number): Record<string, unknown> {
  return {
    ns: PLUGIN_UPDATE_SETTINGS_NS,
    namespace: PLUGIN_UPDATE_SETTINGS_NS,
    title: '插件自动更新与上游同步',
    description: '控制自动检查插件更新、检查周期、更新源类型与上游源码跟踪仓库',
    revision,
    schema: {
      type: 'object',
      properties: {
        autoCheckUpdates: {
          type: 'boolean',
          title: '自动检查更新',
          description: '启动与定时自动检查插件及上游更新',
          default: DEFAULT_PLUGIN_UPDATE_SETTINGS.autoCheckUpdates,
        },
        updateCheckIntervalHours: {
          type: 'number',
          title: '检查间隔（小时）',
          description: '自动检查更新间隔（小时）',
          minimum: 1,
          maximum: 168,
          default: DEFAULT_PLUGIN_UPDATE_SETTINGS.updateCheckIntervalHours,
        },
        updateSource: {
          type: 'string',
          title: '更新源类型',
          description: '插件更新源类型',
          enum: ['registry', 'git'],
          default: DEFAULT_PLUGIN_UPDATE_SETTINGS.updateSource,
        },
        upstreamRepo: {
          type: 'string',
          title: '上游仓库',
          description: '上游源码同步跟踪仓库',
          default: DEFAULT_PLUGIN_UPDATE_SETTINGS.upstreamRepo,
        },
        showBalanceInSidebar: {
          type: 'boolean',
          title: '侧边栏显示余额摘要',
          description: '在侧边栏显示账户余额摘要（默认关闭以保护截屏隐私并免除后台轮询）',
          default: DEFAULT_PLUGIN_UPDATE_SETTINGS.showBalanceInSidebar ?? false,
        },
      },
    },
    value: {
      autoCheckUpdates: settings.autoCheckUpdates,
      updateCheckIntervalHours: settings.updateCheckIntervalHours,
      updateSource: settings.updateSource,
      upstreamRepo: settings.upstreamRepo,
      showBalanceInSidebar: settings.showBalanceInSidebar ?? false,
    },
    secrets: [],
  }
}

export interface CreatePluginUpdateControllerOptions {
  readonly ctx: Context
  readonly packageRoot?: string
  readonly trackedSecrets?: Iterable<string>
  readonly onChange?: () => void
  readonly onNotifyNewVersion?: (version: string, bundleName: string) => void
  readonly enableAutoCheck?: boolean
  readonly startupDelayMs?: number
  readonly fetchFn?: typeof globalThis.fetch
}

const UPDATE_CONTROLLER_BY_CTX = new WeakMap<object, PluginUpdateController>()

export function getOrCreatePluginUpdateController(options: CreatePluginUpdateControllerOptions): PluginUpdateController {
  const ctxKey = options.ctx as unknown as object
  if (ctxKey !== null && typeof ctxKey === 'object') {
    const existing = UPDATE_CONTROLLER_BY_CTX.get(ctxKey)
    if (existing !== undefined) return existing
    const created = createPluginUpdateController(options)
    UPDATE_CONTROLLER_BY_CTX.set(ctxKey, created)
    return created
  }
  return createPluginUpdateController(options)
}

export function createPluginUpdateController(options: CreatePluginUpdateControllerOptions) {
  const { ctx } = options
  let disposed = false
  let settings: PluginUpdateSettings = { ...DEFAULT_PLUGIN_UPDATE_SETTINGS }
  let settingsRevision = 1
  let changeSeq = 0
  let notifiedVersion: string | null = null
  let startupTimer: ReturnType<typeof setTimeout> | undefined
  let intervalTimer: ReturnType<typeof setInterval> | undefined
  const disposers: Array<() => unknown> = []
  const logs: PluginUpdateLogEntry[] = []

  const getPluginManager = (): PluginManager | undefined => safeCtxGet<PluginManager>(ctx, 'pluginManager')

  let upstreamSync: UpstreamLockSnapshot = readUpstreamLockSnapshot(options.packageRoot, settings.upstreamRepo)

  let pluginUpdate: PluginUpdateSnapshot = {
    available: getPluginManager() !== undefined,
    targetBundle: null,
    installedVersion: null,
    updateKind: null,
    latestVersion: null,
    hasUpdate: false,
    versions: [],
    omittedVersions: 0,
    status: getPluginManager() !== undefined ? 'idle' : 'unavailable',
    step: null,
    activeRequestId: null,
    lastCheckedAt: null,
    lastResult: null,
    logs: [],
    error: null,
    changeSeq: 0,
  }

  const bump = (): void => {
    changeSeq += 1
    pluginUpdate = { ...pluginUpdate, changeSeq, logs: [...logs] }
    safeTry(() => options.onChange?.(), undefined)
  }

  const appendLog = (chunk: PluginInstallLogChunk): void => {
    const redacted = redactSensitiveText(chunk.text ?? '', options.trackedSecrets)
    const entry: PluginUpdateLogEntry = {
      timestamp: Date.now(),
      ...(chunk.requestId !== undefined ? { requestId: String(chunk.requestId) } : {}),
      jobId: chunk.jobId,
      stream: chunk.stream,
      text: redacted,
      ...(chunk.exitCode !== undefined ? { exitCode: chunk.exitCode } : {}),
    }
    logs.push(entry)
    if (logs.length > MAX_UPDATE_LOG_LINES) {
      logs.splice(0, logs.length - MAX_UPDATE_LOG_LINES)
    }
    bump()
  }

  const clearTimers = (): void => {
    if (startupTimer !== undefined) {
      clearTimeout(startupTimer)
      startupTimer = undefined
    }
    if (intervalTimer !== undefined) {
      clearInterval(intervalTimer)
      intervalTimer = undefined
    }
  }

  const selectTargetBundle = (
    bundles: readonly BundleInfo[],
    preferredName?: string,
    preferredSource?: PluginUpdateSource,
  ): BundleInfo | undefined => {
    if (preferredName && preferredName.trim().length > 0) {
      const exact = bundles.find(b => b.name === preferredName.trim())
      if (exact !== undefined) return exact
    }
    const selfPkg = bundles.find(b => b.name === '@local/dsh-opencode-tui')
    if (selfPkg !== undefined) return selfPkg
    const matchingSource = preferredSource
      ? bundles.filter(b => b.installed && b.update === preferredSource)
      : bundles.filter(b => b.installed)
    const tuiBundle = matchingSource.find(b => b.name.toLowerCase().includes('tui'))
    if (tuiBundle !== undefined) return tuiBundle
    return bundles.find(b => b.installed && b.name.toLowerCase().includes('tui'))
      ?? matchingSource[0]
      ?? bundles.find(b => b.installed)
  }

  const mapVersionList = (list: PluginVersionList): {
    readonly versions: PluginUpdateVersionEntry[]
    readonly omitted: number
    readonly installed: string | null
    readonly error: string | null
  } => {
    if (list.status === 'refused') {
      return {
        versions: [],
        omitted: 0,
        installed: null,
        error: list.reason || `无法读取可用版本（${list.problem}）`,
      }
    }
    const versions: PluginUpdateVersionEntry[] = list.versions.map((v: PluginVersion) => ({
      version: v.version,
      ...(v.publishedAt !== undefined ? { publishedAt: v.publishedAt } : {}),
      tags: [...v.tags],
      prerelease: v.prerelease,
      ...(v.deprecated !== undefined ? { deprecated: v.deprecated } : {}),
      bundle: v.bundle,
      compatible: v.incompatible === undefined,
      ...(v.incompatible !== undefined
        ? { incompatibleReason: `与当前宿主运行时 ${v.incompatible.runtimeVersion} 不兼容` }
        : {}),
    }))
    return {
      versions,
      omitted: list.omitted,
      installed: list.installed,
      error: null,
    }
  }

  const checkUpstreamRemoteTag = async (repo: string, currentTag: string): Promise<{
    readonly remoteStatus: UpstreamLockSnapshot['remoteStatus']
    readonly latestRemoteTag: string | null
    readonly error: string | null
  }> => {
    const cleanRepo = repo.trim()
    if (!cleanRepo || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(cleanRepo)) {
      return { remoteStatus: 'skipped', latestRemoteTag: null, error: '上游仓库格式无效' }
    }
    const fetchImpl = options.fetchFn ?? globalThis.fetch
    if (typeof fetchImpl !== 'function') {
      return { remoteStatus: 'offline', latestRemoteTag: null, error: '当前运行环境不支持远端请求' }
    }
    try {
      const response = await fetchImpl(`https://api.github.com/repos/${cleanRepo}/releases/latest`, {
        method: 'GET',
        headers: {
          'User-Agent': UPDATE_AGENT_UA,
          Accept: 'application/vnd.github+json',
        },
        signal: AbortSignal.timeout(UPSTREAM_REMOTE_TIMEOUT_MS),
      })
      if (!response.ok) {
        return { remoteStatus: 'offline', latestRemoteTag: null, error: `HTTP ${String(response.status)}` }
      }
      const data = await response.json().catch(() => ({})) as { tag_name?: unknown }
      const tag = typeof data.tag_name === 'string' ? data.tag_name.trim() : ''
      if (!tag) {
        return { remoteStatus: 'offline', latestRemoteTag: null, error: '远端返回缺少 tag_name' }
      }
      const isSame = currentTag.length > 0 && tag.toLowerCase() === currentTag.toLowerCase()
      return {
        remoteStatus: isSame ? 'up-to-date' : 'update-available',
        latestRemoteTag: tag,
        error: null,
      }
    } catch {
      return { remoteStatus: 'offline', latestRemoteTag: null, error: '网络不可达或请求超时' }
    }
  }

  const checkUpdates = async (params?: {
    readonly source?: PluginUpdateSource
    readonly checkUpstreamRemote?: boolean
    readonly bundleName?: string
  }): Promise<PluginUpdateStatusEnvelope> => {
    if (disposed) {
      return { pluginUpdate, upstreamSync, settings }
    }
    const nowIso = new Date().toISOString()
    const source = params?.source !== undefined ? normalizeUpdateSource(params.source) : settings.updateSource
    const lockSnap = readUpstreamLockSnapshot(options.packageRoot, settings.upstreamRepo)

    let nextUpstream: UpstreamLockSnapshot = {
      ...lockSnap,
      upstreamRepo: lockSnap.upstreamRepo || settings.upstreamRepo,
      lastCheckedAt: nowIso,
    }

    if (params?.checkUpstreamRemote === true) {
      const remote = await checkUpstreamRemoteTag(nextUpstream.upstreamRepo, nextUpstream.upstreamTag)
      nextUpstream = {
        ...nextUpstream,
        remoteStatus: remote.remoteStatus,
        latestRemoteTag: remote.latestRemoteTag,
        error: remote.error,
      }
    }
    upstreamSync = nextUpstream

    const pm = getPluginManager()
    if (pm === undefined || typeof pm.listBundles !== 'function') {
      pluginUpdate = {
        ...pluginUpdate,
        available: false,
        status: 'unavailable',
        step: null,
        lastCheckedAt: nowIso,
        error: '当前运行配置未挂载插件包管理器（ctx.pluginManager）。',
      }
      bump()
      return { pluginUpdate, upstreamSync, settings }
    }

    pluginUpdate = {
      ...pluginUpdate,
      available: true,
      status: 'checking',
      step: 'checking',
      error: null,
    }
    bump()

    try {
      const bundles = await pm.listBundles()
      const target = selectTargetBundle(bundles, params?.bundleName, source)
      if (target === undefined) {
        pluginUpdate = {
          ...pluginUpdate,
          available: true,
          targetBundle: null,
          installedVersion: null,
          updateKind: null,
          latestVersion: null,
          hasUpdate: false,
          versions: [],
          omittedVersions: 0,
          status: 'up-to-date',
          step: null,
          lastCheckedAt: nowIso,
          error: null,
        }
        bump()
        return { pluginUpdate, upstreamSync, settings }
      }

      let versions: PluginUpdateVersionEntry[] = []
      let omitted = 0
      let installedVersion = target.version ?? null
      let checkError: string | null = null
      const rawUpdateKind = target.update as string | undefined
      const isLocalBundle =
        target.name.startsWith('@local/')
        || rawUpdateKind === undefined
        || rawUpdateKind === 'local'

      if (!isLocalBundle && typeof pm.listVersions === 'function' && rawUpdateKind === 'registry') {
        const list = await pm.listVersions(target.name)
        const mapped = mapVersionList(list)
        versions = mapped.versions
        omitted = mapped.omitted
        if (mapped.installed !== null) installedVersion = mapped.installed
        checkError = mapped.error
      }

      const compatibleVersions = versions.filter(v => v.bundle && v.compatible && !v.deprecated)
      const latestVersion = compatibleVersions[0]?.version ?? versions[0]?.version ?? null
      const hasUpdate = latestVersion !== null && latestVersion !== installedVersion
      const effectiveUpdateKind = isLocalBundle ? 'local' : (target.update ?? source)

      pluginUpdate = {
        ...pluginUpdate,
        available: true,
        targetBundle: target.name,
        installedVersion,
        updateKind: effectiveUpdateKind,
        latestVersion,
        hasUpdate,
        versions,
        omittedVersions: omitted,
        status: checkError !== null && versions.length === 0 ? 'error' : (hasUpdate ? 'available' : 'up-to-date'),
        step: null,
        lastCheckedAt: nowIso,
        error: checkError,
      }
      bump()

      if (hasUpdate && latestVersion !== null && notifiedVersion !== latestVersion) {
        notifiedVersion = latestVersion
        safeTry(() => options.onNotifyNewVersion?.(latestVersion, target.name), undefined)
      }
    } catch (error) {
      pluginUpdate = {
        ...pluginUpdate,
        available: true,
        status: 'error',
        step: null,
        lastCheckedAt: nowIso,
        error: errorMessageText(error),
      }
      bump()
    }

    return { pluginUpdate, upstreamSync, settings }
  }

  const applyUpdate = async (params?: {
    readonly bundleName?: string
    readonly version?: string
    readonly requestId?: string
  }) => {
    const pm = getPluginManager()
    if (pm === undefined || typeof pm.updateBundle !== 'function') {
      return {
        ok: false,
        from: pluginUpdate.installedVersion ?? '',
        to: params?.version ?? pluginUpdate.latestVersion ?? '',
        step: 'check' as const,
        application: 'failed' as const,
        error: '当前运行配置未挂载插件包管理器（ctx.pluginManager）。',
        restored: false,
      }
    }
    const bundleName = params?.bundleName?.trim() || pluginUpdate.targetBundle || '@local/dsh-opencode-tui'
    const targetVersion = params?.version?.trim() || pluginUpdate.latestVersion || ''
    if (!targetVersion) {
      return {
        ok: false,
        from: pluginUpdate.installedVersion ?? '',
        to: '',
        step: 'check' as const,
        application: 'failed' as const,
        error: '缺少目标版本号，请先执行更新检查。',
        restored: false,
      }
    }
    const requestId = (params?.requestId?.trim() || `upd-${randomUUID()}`) as PluginInstallRequestId
    pluginUpdate = {
      ...pluginUpdate,
      status: 'updating',
      step: 'checking',
      activeRequestId: String(requestId),
      error: null,
    }
    bump()

    try {
      const updateRes: PluginUpdateResult = await pm.updateBundle(bundleName, targetVersion, { requestId })
      const restored = updateRes.restore !== undefined
      const errMsg = updateRes.result.error?.diagnostic ?? updateRes.result.error?.code
      const mapped = {
        from: updateRes.from,
        to: updateRes.to,
        step: updateRes.step,
        application: updateRes.result.application,
        ...(updateRes.result.restartReason !== undefined ? { restartReason: updateRes.result.restartReason } : {}),
        ...(errMsg !== undefined ? { error: errMsg } : {}),
        restored,
        ...(updateRes.restore !== undefined ? { restoreResult: updateRes.restore } : {}),
      }
      pluginUpdate = {
        ...pluginUpdate,
        status: updateRes.result.application === 'applied' || updateRes.result.application === 'restart-required'
          ? 'up-to-date'
          : (updateRes.result.application === 'cancelled' ? 'available' : 'error'),
        step: null,
        activeRequestId: null,
        installedVersion: updateRes.result.application === 'applied' ? updateRes.to : pluginUpdate.installedVersion,
        hasUpdate: updateRes.result.application === 'applied' ? false : pluginUpdate.hasUpdate,
        lastResult: mapped,
        error: errMsg ?? null,
      }
      bump()
      return { ok: updateRes.result.application !== 'failed', ...mapped }
    } catch (error) {
      const msg = errorMessageText(error)
      const mapped = {
        from: pluginUpdate.installedVersion ?? '',
        to: targetVersion,
        step: 'install' as const,
        application: 'failed' as const,
        error: msg,
        restored: false,
      }
      pluginUpdate = {
        ...pluginUpdate,
        status: 'error',
        step: null,
        activeRequestId: null,
        lastResult: mapped,
        error: msg,
      }
      bump()
      return { ok: false, ...mapped }
    }
  }

  const cancelUpdate = async (requestId: string): Promise<{ readonly outcome: PluginInstallCancellation['status'] }> => {
    const pm = getPluginManager()
    const cleanId = requestId.trim()
    if (pm === undefined || typeof pm.cancelInstall !== 'function' || !cleanId) {
      return { outcome: 'not-running' }
    }
    const res = await pm.cancelInstall(cleanId as PluginInstallRequestId)
    return { outcome: res.status }
  }

  const scheduleAutoChecks = (): void => {
    clearTimers()
    if (disposed || options.enableAutoCheck === false || !settings.autoCheckUpdates) return
    const delayMs = options.startupDelayMs ?? UPDATE_STARTUP_DELAY_MS
    startupTimer = setTimeout(() => {
      startupTimer = undefined
      if (!disposed && settings.autoCheckUpdates && getPluginManager() !== undefined) {
        void checkUpdates()
      }
    }, delayMs)
    startupTimer.unref?.()

    const intervalMs = clampIntervalHours(settings.updateCheckIntervalHours) * 3600_000
    intervalTimer = setInterval(() => {
      if (!disposed && settings.autoCheckUpdates && getPluginManager() !== undefined) {
        void checkUpdates()
      }
    }, intervalMs)
    intervalTimer.unref?.()
  }

  const applySettingsOps = (ops: readonly unknown[]): PluginUpdateSettings => {
    const next: {
      autoCheckUpdates: boolean
      updateCheckIntervalHours: number
      updateSource: PluginUpdateSource
      upstreamRepo: string
    } = { ...settings }

    for (const rawOp of ops) {
      if (!isPlainRecord(rawOp) || rawOp.op !== 'set') continue
      const key = Array.isArray(rawOp.path) ? String(rawOp.path[0] ?? '') : String(rawOp.path ?? '')
      if (key === 'autoCheckUpdates' && typeof rawOp.value === 'boolean') {
        next.autoCheckUpdates = rawOp.value
      } else if (key === 'updateCheckIntervalHours') {
        next.updateCheckIntervalHours = clampIntervalHours(rawOp.value)
      } else if (key === 'updateSource') {
        next.updateSource = normalizeUpdateSource(rawOp.value)
      } else if (key === 'upstreamRepo' && typeof rawOp.value === 'string' && rawOp.value.trim().length > 0) {
        next.upstreamRepo = rawOp.value.trim()
      }
    }
    settings = next
    settingsRevision += 1
    upstreamSync = { ...upstreamSync, upstreamRepo: settings.upstreamRepo }
    scheduleAutoChecks()
    bump()
    return settings
  }

  // Subscribe to Cordis plugin-manager lifecycle events when available.
  if (typeof ctx?.on === 'function') {
    const onDyn = ctx.on.bind(ctx) as unknown as (event: string, fn: (...args: unknown[]) => void) => () => void
    disposers.push(
      onDyn('plugin-manager/update-state', (raw: unknown) => {
        if (!isPlainRecord(raw)) return
        const progress = raw as unknown as PluginUpdateProgress
        pluginUpdate = {
          ...pluginUpdate,
          status: 'updating',
          step: progress.step,
          activeRequestId: progress.requestId ? String(progress.requestId) : pluginUpdate.activeRequestId,
        }
        bump()
      }),
      onDyn('plugin-manager/install-log', (raw: unknown) => {
        if (!isPlainRecord(raw)) return
        appendLog(raw as unknown as PluginInstallLogChunk)
      }),
      onDyn('plugin-manager/changed', () => {
        bump()
      }),
    )
  }

  if (options.enableAutoCheck !== false) {
    scheduleAutoChecks()
  }

  return {
    getStatus: (): PluginUpdateStatusEnvelope => ({
      pluginUpdate: { ...pluginUpdate, logs: [...logs] },
      upstreamSync: readUpstreamLockSnapshot(options.packageRoot, settings.upstreamRepo).present
        ? { ...readUpstreamLockSnapshot(options.packageRoot, settings.upstreamRepo), remoteStatus: upstreamSync.remoteStatus, latestRemoteTag: upstreamSync.latestRemoteTag, lastCheckedAt: upstreamSync.lastCheckedAt, error: upstreamSync.error }
        : upstreamSync,
      settings: { ...settings },
    }),
    getSettingsDescriptor: () => buildPluginUpdateSettingsDescriptor(settings, settingsRevision),
    getSettingsRevision: () => settingsRevision,
    applySettingsOps,
    checkUpdates,
    applyUpdate,
    cancelUpdate,
    dispose(): void {
      if (disposed) return
      disposed = true
      clearTimers()
      while (disposers.length > 0) {
        safeTry(() => disposers.pop()?.(), undefined)
      }
      if (ctx !== null && typeof ctx === 'object') {
        UPDATE_CONTROLLER_BY_CTX.delete(ctx as unknown as object)
      }
    },
  }
}

export type PluginUpdateController = ReturnType<typeof createPluginUpdateController>

export function createHostServicesController(hooks: HostServicesHostHooks) {
  sanitizeChildShellEnvironment()
  const { ctx } = hooks
  const lifetime = new AbortController()
  const disposers: Array<() => unknown> = []
  const [customCredentialRefs, trackedSecrets, excludedStagedAbsPaths] = [new Set<string>(), new Set<string>(), new Set<string>()]
  const initLlm = safeCtxGet<LlmRuntime>(ctx, 'llm')
  if (initLlm !== undefined && typeof initLlm.listConfigurableProviders === 'function') {
    for (const provider of safeTry(() => initLlm.listConfigurableProviders(), [])) {
      const envName = isPlainRecord(provider) && typeof provider.apiKeyEnv === 'string' ? provider.apiKeyEnv.trim() : ''
      const envVal = envName.length > 0 ? process.env[envName] : undefined
      if (typeof envVal === 'string' && envVal.trim().length >= 8) {
        trackedSecrets.add(envVal.trim())
      }
    }
  }
  const SECRET_ENV_KEY_RE = /(?:API_KEY|SECRET|TOKEN|PASSWORD|ACCESS_KEY|AUTH_KEY|PRIVATE_KEY)$/i
  for (const [envKey, envVal] of Object.entries(process.env)) {
    if (SECRET_ENV_KEY_RE.test(envKey) && typeof envVal === 'string' && envVal.trim().length >= 6) {
      trackedSecrets.add(envVal.trim())
    }
  }
  const openPtyByAgent = new Map<Agent, TerminalSessionId>()
  const activeAuthControllers = new Map<string, AbortController>()
  const updateController = getOrCreatePluginUpdateController({
    ctx,
    trackedSecrets,
    onNotifyNewVersion: (version) => {
      if (!disposed) {
        hooks.pushToast(`检测到新版本 v${version}，输入 /update 查看并升级`)
      }
    },
  })
  disposers.push(() => updateController.dispose())

  const initialWsOrigin = resolveWebServerOrigin(ctx)
  let initialCustomOrigin: string | null = null
  if (typeof hooks.initialCallbackPort === 'number' && Number.isInteger(hooks.initialCallbackPort) && hooks.initialCallbackPort >= 1 && hooks.initialCallbackPort <= 65535) {
    const wsPort = initialWsOrigin ? parseStrictLoopbackOrigin(initialWsOrigin)?.port ?? '' : ''
    if (wsPort !== String(hooks.initialCallbackPort)) initialCustomOrigin = `http://127.0.0.1:${String(hooks.initialCallbackPort)}`
  }

  let [disposed, signInRequired, sessionExpired, signOutConfirmArmed, hasHydratedInitialStatus, signInInitiated] = [false, false, false, false, false, false]
  let chatExportStatus: AccountStateSnapshot['chatExportStatus'] = 'idle'
  let lastAccountStatus: AccountStateSnapshot['status'] = 'signed-out'
  let [lastOpenedAttemptId, autoOpenedAttemptId, activeAttemptCallbackOrigin]: Array<string | null> = [null, null, null]
  let customCallbackOrigin: string | null = initialCustomOrigin
  let attemptWatchTimer: ReturnType<typeof setTimeout> | undefined
  let activeAuthNotice: AuthorizationNoticeView | null = null
  let activeAuthPrompt: AuthorizationPromptView | null = null
  let activeModalRoute: ModalRouteTarget | null = null
  let connectorRows: ConnectorAccountRow[] = []
  let shellExecutions: ShellExecutionItem[] = []
  let stagedImagePrompt: { readonly rawText: string; readonly batch: AdmittedImageBatch } | null = null
  let stagedFiles: readonly AttachedFileMention[] = []
  let activeShellRun: ActiveShellRunRecord | null = null
  let latestSnapshot: AccountStateSnapshot = {
    ...createInitialAccountSnapshot(initialWsOrigin), callbackOrigin: initialCustomOrigin ?? initialWsOrigin,
    webServerOrigin: initialWsOrigin, customCallbackOrigin: initialCustomOrigin,
    sshTunnelCommand: buildSshTunnelCommand(initialWsOrigin, initialCustomOrigin ?? initialWsOrigin),
  }
  let pendingPromptHandlers: {
    readonly key: string; readonly prompt: AuthorizationPromptView
    readonly resolve: (answer: string) => void; readonly reject: (reason: unknown) => void
  } | null = null

  const runtimeClientVersion = safeTry(() => getDshRuntimeVersion(), '') || '0.3.0-rc.2'
  const checkIsSshSession = (): boolean => hooks.isSshSession !== undefined ? hooks.isSshSession() : detectTerminalAdaptation(ctx).isSshSession
  const clearAttemptWatcher = (): void => { if (attemptWatchTimer !== undefined) { clearTimeout(attemptWatchTimer); attemptWatchTimer = undefined } }
  const scheduleAttemptWatcher = (): void => {
    if (disposed || attemptWatchTimer !== undefined) return
    attemptWatchTimer = setTimeout(() => { attemptWatchTimer = undefined; if (!disposed) void refreshAccountState() }, ATTEMPT_WATCH_POLL_MS)
    attemptWatchTimer.unref?.()
  }
  const buildClientMetadata = (): AccountClientMetadata => {
    const rawOffset = -new Date().getTimezoneOffset() * 60
    return { version: runtimeClientVersion, locale: hooks.getLocale(), timezoneOffsetSeconds: rawOffset === 0 ? 0 : rawOffset }
  }
  const collectCredentialRefRows = async (): Promise<ApiKeyCredentialRow[]> => {
    const credentials = safeCtxGet<CredentialProvider & { listRecords?: () => unknown }>(ctx, 'credentials')
    if (credentials === undefined || typeof credentials.describe !== 'function') return []
    const refs = new Map<string, string>()
    const referencedByProviders = new Set<string>()
    const [llm, settings] = [safeCtxGet<LlmRuntime>(ctx, 'llm'), safeCtxGet<SettingsForms>(ctx, 'settings')]
    if (llm !== undefined && typeof llm.listConfigurableProviders === 'function') {
      const namespaces = settings !== undefined && typeof settings.describe === 'function'
        ? safeTry(() => settings.describe({ redactSecrets: true }), [])
        : []
      for (const provider of safeTry(() => llm.listConfigurableProviders(), [])) {
        let cursor: unknown = namespaces.find(ns => ns.ns === provider.settingsNs)?.value
        for (const key of provider.settingsPath ?? []) cursor = isPlainRecord(cursor) ? cursor[key] : undefined
        const directEnv = isPlainRecord(provider) && typeof provider.apiKeyEnv === 'string' ? provider.apiKeyEnv.trim() : ''
        const envName = isPlainRecord(cursor) && typeof cursor.apiKeyEnv === 'string' ? cursor.apiKeyEnv.trim() : directEnv
        if (envName.length > 0 && isCredentialRefName(envName)) {
          referencedByProviders.add(envName)
          if (!refs.has(envName)) refs.set(envName, `${provider.provider} (${envName})`)
        }
      }
    }
    if (settings !== undefined && typeof settings.describe === 'function') {
      const namespaces = safeTry(() => settings.describe({ redactSecrets: true }), [])
      for (const ns of namespaces) {
        if (!isPlainRecord(ns)) continue
        const nsLabel = typeof ns.ns === 'string' && ns.ns.length > 0
          ? ns.ns
          : (typeof ns.namespace === 'string' ? ns.namespace : 'settings')
        const secrets = Array.isArray(ns.secrets) ? ns.secrets : []
        for (const sec of secrets) {
          if (!isPlainRecord(sec)) continue
          const refName = typeof sec.ref === 'string'
            ? sec.ref.trim()
            : (typeof sec.credentialRef === 'string'
              ? sec.credentialRef.trim()
              : (typeof sec.apiKeyEnv === 'string'
                ? sec.apiKeyEnv.trim()
                : (typeof sec.name === 'string' ? sec.name.trim() : '')))
          if (refName.length > 0 && isCredentialRefName(refName)) {
            referencedByProviders.add(refName)
            if (!refs.has(refName)) refs.set(refName, `${nsLabel} (${refName})`)
          }
        }
        if (isPlainRecord(ns.value)) {
          for (const key of ['apiKeyEnv', 'credentialRef']) {
            const val = ns.value[key]
            if (typeof val === 'string') {
              const refName = val.trim()
              if (refName.length > 0 && isCredentialRefName(refName)) {
                referencedByProviders.add(refName)
                if (!refs.has(refName)) refs.set(refName, `${nsLabel} (${refName})`)
              }
            }
          }
        }
      }
    }
    if (typeof credentials?.listRecords === 'function') {
      const records = await Promise.resolve().then(() => credentials.listRecords!()).catch(() => undefined)
      if (Array.isArray(records)) {
        for (const rec of records) {
          const refName = typeof rec === 'string'
            ? rec.trim()
            : (isPlainRecord(rec) && typeof rec.ref === 'string'
              ? rec.ref.trim()
              : (isPlainRecord(rec) && typeof rec.credentialRef === 'string'
                ? rec.credentialRef.trim()
                : (isPlainRecord(rec) && typeof rec.name === 'string' ? rec.name.trim() : '')))
          if (refName.length > 0 && isCredentialRefName(refName) && !refs.has(refName)) {
            refs.set(refName, refName)
          }
        }
      } else if (isPlainRecord(records)) {
        for (const key of Object.keys(records)) {
          const refName = key.trim()
          if (refName.length > 0 && isCredentialRefName(refName) && !refs.has(refName)) {
            refs.set(refName, refName)
          }
        }
      }
    }
    for (const custom of customCredentialRefs) {
      if (!refs.has(custom)) refs.set(custom, custom)
    }
    const rows: ApiKeyCredentialRow[] = []
    for (const [refName, label] of refs) {
      if (!isCredentialRefName(refName)) continue
      const info = await credentials.describe(credentialRef(refName)).catch(() => undefined)
      if (info === undefined) continue
      const shouldInclude = info.configured === true
        || customCredentialRefs.has(refName)
        || referencedByProviders.has(refName)
      if (shouldInclude) {
        rows.push({
          ref: refName, label, configured: info.configured, writable: info.writable,
          ...(info.source !== undefined ? { source: info.source } : {}), ...(info.masked !== undefined ? { masked: info.masked } : {}),
        })
      }
    }
    return rows
  }
  const collectAuthFlowRows = (): AuthorizationFlowView[] => {
    const auth = safeCtxGet<AuthorizationService>(ctx, 'authorization')
    if (auth === undefined || typeof auth.list !== 'function') return []
    return safeTry(() => auth.list(), []).map(flow => ({
      key: flow.key, label: flow.label, inFlight: flow.inFlight, methods: flow.methods.map(m => ({ id: m.id, label: m.label })),
    }))
  }
  const handlePostSignInDefaultModel = async (): Promise<void> => {
    signInRequired = false; sessionExpired = false; signOutConfirmArmed = false; hooks.clearInlineError('account')
    const modelController = safeCtxGet<ModelController>(ctx, 'modelController')
    if (modelController !== undefined && typeof modelController.initializeDefaultModel === 'function') {
      await modelController.initializeDefaultModel().catch(() => undefined)
    }
    await hooks.onModelsMayHaveChanged()
  }

  const refreshAccountState = async (): Promise<AccountStateSnapshot> => {
    if (disposed) return latestSnapshot
    const [webServerOrigin, accountSvc, client] = [resolveWebServerOrigin(ctx), safeCtxGet<DeepSeekAccount>(ctx, 'deepseekAccount'), buildClientMetadata()]
    let status: AccountStateSnapshot['status'] = 'signed-out'
    let attempt: SignInAttemptSnapshot | null = null
    let links: AccountStateSnapshot['links']
    let profile: AccountStateSnapshot['profile'] = null
    let [wallets, bonusWallets]: [AccountWalletView[], AccountWalletView[]] = [[], []]
    let notifications: AccountNotificationView[] = []

    if (accountSvc !== undefined && typeof accountSvc.getState === 'function') {
      const view = await accountSvc.getState().catch(() => undefined)
      if (view !== undefined) {
        status = view.status
        if (isPlainRecord(view.links) && typeof view.links.usageUrl === 'string' && typeof view.links.topUpUrl === 'string') {
          links = { usageUrl: view.links.usageUrl, topUpUrl: view.links.topUpUrl }
        }
        if (view.attempt !== null && view.attempt !== undefined) {
          const rawAuthorizeUrl = view.attempt.authorizeUrl
          const themedAuthorizeUrl = typeof rawAuthorizeUrl === 'string' && rawAuthorizeUrl.trim().length > 0
            ? authorizeUrlWithTheme(rawAuthorizeUrl, hooks.getThemeMode()) : undefined
          const canAutoOpenBrowser = hooks.openExternalUrl !== undefined || hasGuiDisplay(process.env)
          if (
            view.attempt.phase === 'waiting-browser'
            && themedAuthorizeUrl !== undefined
            && !checkIsSshSession()
            && canAutoOpenBrowser
            && lastOpenedAttemptId !== view.attempt.id
            && process.env.DSH_TUI_NO_BROWSER !== '1'
          ) {
            lastOpenedAttemptId = view.attempt.id; autoOpenedAttemptId = view.attempt.id
            launchDetachedBrowser(themedAuthorizeUrl, hooks.openExternalUrl)
          }
          attempt = {
            id: view.attempt.id, phase: view.attempt.phase,
            ...(themedAuthorizeUrl !== undefined ? { authorizeUrl: themedAuthorizeUrl } : {}),
            ...(view.attempt.expiresAt !== undefined ? { expiresAt: view.attempt.expiresAt } : {}),
            ...(view.attempt.errorCode !== undefined ? { errorCode: view.attempt.errorCode } : {}),
          }
        }
      }
      if (status === 'credential-stored') {
        const [profileRes, balanceRes, notifRes] = await Promise.all([
          typeof accountSvc.getProfile === 'function' ? accountSvc.getProfile(client).catch(() => null) : Promise.resolve(null),
          typeof accountSvc.getBalance === 'function' ? accountSvc.getBalance(client).catch(() => null) : Promise.resolve(null),
          typeof accountSvc.getNotifications === 'function' ? accountSvc.getNotifications(client).catch(() => null) : Promise.resolve(null),
        ])
        if (profileRes?.status === 'ready') {
          const { id, name, contact, avatarUrl } = profileRes.value
          profile = { id, name, contact, ...(avatarUrl !== undefined ? { avatarUrl } : {}) }
        }
        if (balanceRes?.status === 'ready') {
          wallets = balanceRes.value.map(w => ({ currency: w.currency, balance: w.balance }))
          bonusWallets = balanceRes.bonusWallets.map(w => ({ currency: w.currency, balance: w.balance }))
        }
        if (notifRes !== null) notifications = notifRes.notifications.map(n => ({
          id: n.id, title: n.title, body: n.body, createdAt: n.createdAt, displayUntil: n.displayUntil, actions: n.actions.map(a => ({ label: a.label, style: a.style })),
        }))
      }
    }

    const attemptInFlight = isAttemptInFlightPhase(attempt?.phase)
    if (!attemptInFlight && status === 'credential-stored') activeAttemptCallbackOrigin = null
    const attemptRedirectOrigin = extractRedirectOriginFromAuthorizeUrl(attempt?.authorizeUrl)
    if (attemptInFlight && attemptRedirectOrigin !== null) {
      activeAttemptCallbackOrigin = attemptRedirectOrigin
    }
    const effectiveCallbackOrigin = attemptInFlight
      ? (attemptRedirectOrigin ?? activeAttemptCallbackOrigin ?? customCallbackOrigin ?? webServerOrigin)
      : (customCallbackOrigin ?? webServerOrigin)
    const [browserAutoOpened, sshTunnelCommand] = [attempt !== null && autoOpenedAttemptId === attempt.id, buildSshTunnelCommand(webServerOrigin, effectiveCallbackOrigin, process.env)]
    const transitionedToSignedIn = (hasHydratedInitialStatus || signInInitiated) && lastAccountStatus === 'signed-out' && status === 'credential-stored'
    hasHydratedInitialStatus = true; lastAccountStatus = status
    if (transitionedToSignedIn) signInInitiated = false
    if (attemptInFlight && status !== 'credential-stored') scheduleAttemptWatcher(); else clearAttemptWatcher()

    const [apiKeys, authFlows] = [await collectCredentialRefRows(), collectAuthFlowRows()]
    latestSnapshot = {
      status, profile, wallets, bonusWallets, ...(links !== undefined ? { links } : {}), notifications, chatExportStatus, attempt,
      callbackOrigin: effectiveCallbackOrigin, webServerOrigin, customCallbackOrigin, browserAutoOpened, sshTunnelCommand,
      authFlows, activeAuthNotice, activeAuthPrompt, apiKeys, connectorAccounts: [...connectorRows],
      signInRequired: status === 'credential-stored' ? false : signInRequired,
      sessionExpired: status === 'credential-stored' ? false : sessionExpired,
    }
    hooks.onAccountSnapshot(latestSnapshot)
    if (transitionedToSignedIn && !disposed) { await handlePostSignInDefaultModel(); hooks.pushToast('DeepSeek 账号登录成功') }
    return latestSnapshot
  }

  const watchAsyncStream = <T>(iter: AsyncIterable<T> | undefined, onItem: (item: T) => Promise<void>): void => {
    if (!iter) return
    void (async () => {
      try {
        for await (const it of iter) {
          if (disposed || lifetime.signal.aborted) break
          try { await onItem(it) } catch { /* keep stream alive */ }
        }
      } catch { /* closed */ }
    })()
  }
  const accountSvcInit = safeCtxGet<DeepSeekAccount>(ctx, 'deepseekAccount')
  if (typeof accountSvcInit?.watch === 'function') watchAsyncStream(accountSvcInit.watch(lifetime.signal), async () => { await refreshAccountState() })
  const watchedConnectorServices = new WeakSet<object>()
  const attachConnectorAccountsWatcher = (svc: ConnectorAccounts | undefined): void => {
    if (!svc || typeof svc.watch !== 'function' || watchedConnectorServices.has(svc as unknown as object)) return
    watchedConnectorServices.add(svc as unknown as object)
    watchAsyncStream(svc.watch(lifetime.signal), async (view) => {
      const rawAccounts = Array.isArray(view?.accounts) ? view.accounts : []
      const mapped: ConnectorAccountRow[] = []
      for (const entry of rawAccounts) {
        try { mapped.push(mapConnectorAccountEntry(entry, hooks.getLocale())) } catch { /* skip malformed entry */ }
      }
      connectorRows = mapped
      await refreshAccountState()
    })
  }
  const connectorSvcInit = safeCtxGet<ConnectorAccounts>(ctx, 'connectorAccounts')
  if (connectorSvcInit !== undefined) {
    attachConnectorAccountsWatcher(connectorSvcInit)
  } else if (typeof (ctx as { inject?: unknown }).inject === 'function') {
    const injected = safeTry(
      () =>
        ctx.inject(['connectorAccounts'], (childCtx) => {
          if (!disposed) attachConnectorAccountsWatcher(safeCtxGet<ConnectorAccounts>(childCtx, 'connectorAccounts'))
        }),
      undefined,
    )
    if (injected !== undefined && typeof injected.dispose === 'function') {
      disposers.push(() => injected.dispose().catch(() => undefined))
    }
  }
  if (typeof ctx.on === 'function') {
    const onCredChanged = (): void => { if (!disposed) { void refreshAccountState(); void hooks.onModelsMayHaveChanged() } }
    disposers.push(
      ctx.on('deepseek-account/model-sign-in-required', () => {
        if (!disposed) { signInRequired = true; hooks.setInlineError('account', '当前模型需要登录 DeepSeek 官方账号，请打开账号中心（/login）完成登录。'); void refreshAccountState() }
      }),
      ctx.on('deepseek-account/session-expired', () => {
        if (!disposed) { sessionExpired = true; hooks.setInlineError('account', 'DeepSeek 官方账号会话已过期，请重新登录。'); void refreshAccountState() }
      }),
      ctx.on('deepseek-account/signed-out', () => { if (!disposed) void refreshAccountState() }),
      ctx.on('credentials/reference-updated', onCredChanged),
      ctx.on('credentials/record-updated', onCredChanged),
      ctx.on('authorization/settled', onCredChanged),
    )
  }

  const publishShellExecutions = (next: ShellExecutionItem[]): void => { shellExecutions = next; hooks.onShellExecutions(shellExecutions) }
  const updateShellItem = (id: string, patch: Partial<ShellExecutionItem>): void =>
    publishShellExecutions(shellExecutions.map(item => (item.id === id ? { ...item, ...patch } : item)))
  const hasRunningAccountWork = (): boolean => {
    const accountSvc = safeCtxGet<DeepSeekAccount>(ctx, 'deepseekAccount')
    const busy = accountSvc !== undefined && typeof accountSvc.hasRunningAccountTasks === 'function' ? safeTry(() => accountSvc.hasRunningAccountTasks(), false) : false
    return busy || hooks.isAgentTurnRunning()
  }
  const closeIdleTerminalsForAgent = async (agent: Agent, reason = 'session cleanup'): Promise<void> => {
    const terminals = safeCtxGet<TerminalSessionService>(ctx, 'terminals')
    const trackedId = openPtyByAgent.get(agent)
    openPtyByAgent.delete(agent)
    if (terminals === undefined) return
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const idsToKill = new Set<TerminalSessionId>(attempt === 0 && trackedId !== undefined ? [trackedId] : [])
      if (typeof terminals.list === 'function') for (const snap of safeTry(() => terminals.list(agent), [])) idsToKill.add(snap.sessionId)
      if (idsToKill.size === 0) break
      for (const id of idsToKill) await terminals.kill(agent, id, reason).catch(() => false)
      if (typeof terminals.hasOwnerActivity !== 'function' || !safeTry(() => terminals.hasOwnerActivity(agent), false)) break
      await new Promise<void>(resolve => setTimeout(resolve, 30))
    }
  }
  const ensureAgentPtySession = async (terminals: TerminalSessionService, agent: Agent, signal: AbortSignal): Promise<TerminalSessionId> => {
    const existing = openPtyByAgent.get(agent)
    if (existing !== undefined && typeof terminals.list === 'function') {
      const live = safeTry(() => terminals.list(agent), []).find(s => s.sessionId === existing)
      if (live !== undefined && live.status.kind === 'running') return existing
      openPtyByAgent.delete(agent)
    } else if (existing !== undefined) return existing
    const backendType = (typeof terminals.listBackends === 'function' ? terminals.listBackends()[0] : undefined) ?? 'shell'
    const spawned = await terminals.spawn(agent, { type: backendType, cwd: hooks.getCwd() }, signal)
    openPtyByAgent.set(agent, spawned.sessionId)
    return spawned.sessionId
  }

  return {
    refreshAccountState, hasRunningAccountWork, closeIdleTerminalsForAgent,
    getActiveModalRoute: (): ModalRouteTarget | null => activeModalRoute,
    getActiveModalSubview: (): string | undefined => activeModalRoute?.subview,
    openModalWithRoute(target: ModalRouteTarget | string): ModalRouteTarget | null {
      if (disposed) return activeModalRoute
      const parsed = parseModalRouteTarget(target)
      if (parsed === undefined || parsed.surface === 'none') {
        activeModalRoute = null
        hooks.onModalRouteChanged?.(null)
        return null
      }
      activeModalRoute = parsed
      hooks.onModalRouteChanged?.(parsed)
      return parsed
    },
    closeModalRoute(): void {
      activeModalRoute = null
      hooks.onModalRouteChanged?.(null)
    },
    resetSignOutConfirmation(): void { signOutConfirmArmed = false },
    setCustomCallbackOrigin(originOrPort: string): void {
      if (disposed) return
      const webServerOrigin = resolveWebServerOrigin(ctx)
      const normalized = normalizeCustomCallbackOrigin(originOrPort, webServerOrigin)
      if (!normalized.ok) { hooks.setInlineError('account', normalized.error); return }
      customCallbackOrigin = normalized.origin
      if (!isAttemptInFlightPhase(latestSnapshot.attempt?.phase)) activeAttemptCallbackOrigin = null
      hooks.clearInlineError('account')
      const attemptRedirectOrigin = isAttemptInFlightPhase(latestSnapshot.attempt?.phase)
        ? extractRedirectOriginFromAuthorizeUrl(latestSnapshot.attempt?.authorizeUrl)
        : null
      const effectiveCallbackOrigin = isAttemptInFlightPhase(latestSnapshot.attempt?.phase)
        ? (attemptRedirectOrigin ?? activeAttemptCallbackOrigin ?? customCallbackOrigin ?? webServerOrigin)
        : (customCallbackOrigin ?? webServerOrigin)
      latestSnapshot = {
        ...latestSnapshot, callbackOrigin: effectiveCallbackOrigin, webServerOrigin, customCallbackOrigin,
        sshTunnelCommand: buildSshTunnelCommand(webServerOrigin, effectiveCallbackOrigin, process.env),
      }
      hooks.onAccountSnapshot(latestSnapshot)
    },
    async copyToClipboard(text: string, label?: string): Promise<boolean> {
      if (disposed || text.trim().length === 0) return false
      const oscSequence = encodeOsc52ClipboardSequence(text, process.env)
      let wroteOsc52 = false
      if (hooks.writeOsc52 !== undefined) {
        hooks.writeOsc52(oscSequence)
        wroteOsc52 = true
      } else if (process.stdout?.isTTY === true) {
        wroteOsc52 = safeTry(() => {
          process.stdout.write(oscSequence)
          return true
        }, false)
      }
      let cmdCopied = false
      if (!checkIsSshSession()) {
        if (hooks.runSystemClipboard !== undefined) {
          cmdCopied = await hooks.runSystemClipboard(text).catch(() => false)
        } else if (process.env.DSH_TUI_NO_CLIPBOARD_CMD !== '1') {
          cmdCopied = await copyViaLocalOsCommand(text).catch(() => false)
        }
      }
      const locale = hooks.getLocale()
      if (wroteOsc52 || cmdCopied) {
        const defaultSuccess = locale === 'en-US' ? 'Copied to clipboard' : '已复制到剪贴板'
        hooks.pushToast(typeof label === 'string' && label.trim().length > 0 ? label.trim() : defaultSuccess)
        return true
      }
      hooks.pushToast(
        locale === 'en-US'
          ? 'Clipboard unavailable in headless non-TTY mode'
          : '当前无头终端环境无法访问系统剪贴板',
      )
      return false
    },
    async openPathInApp(targetPath: string): Promise<boolean> {
      if (disposed) return false
      const clean = targetPath.trim()
      if (clean.length === 0) return false
      const resolvedTarget = /^https?:\/\//i.test(clean) ? clean : path.resolve(hooks.getCwd(), clean)
      const openInAppSvc = safeCtxGet<
        | ((target: string) => Promise<boolean | void> | boolean | void)
        | { readonly open?: (target: string) => Promise<boolean | void> | boolean | void }
      >(ctx, 'openInApp')
      if (typeof openInAppSvc === 'function') {
        try {
          const res = await openInAppSvc(resolvedTarget)
          return res !== false
        } catch {
          return false
        }
      }
      if (isPlainRecord(openInAppSvc) && typeof openInAppSvc.open === 'function') {
        try {
          const res = await openInAppSvc.open(resolvedTarget)
          return res !== false
        } catch {
          return false
        }
      }
      if (checkIsSshSession()) return false
      if (hooks.openExternalUrl !== undefined) {
        try {
          const res = await hooks.openExternalUrl(resolvedTarget)
          return res !== false
        } catch {
          return false
        }
      }
      if (process.env.DSH_TUI_NO_BROWSER === '1' || !hasGuiDisplay(process.env)) return false
      return spawnDetachedTarget(resolvedTarget)
    },
    async startAccountSignIn(customOriginOrPort?: string): Promise<void> {
      if (disposed) return
      const webServerOrigin = resolveWebServerOrigin(ctx)
      if (typeof customOriginOrPort === 'string') {
        const normalized = normalizeCustomCallbackOrigin(customOriginOrPort, webServerOrigin)
        if (!normalized.ok) { hooks.setInlineError('account', normalized.error); return }
        customCallbackOrigin = normalized.origin
      }
      const accountSvc = safeCtxGet<DeepSeekAccount>(ctx, 'deepseekAccount')
      if (accountSvc === undefined || typeof accountSvc.startSignIn !== 'function') { hooks.setInlineError('account', '当前宿主未挂载 DeepSeek 官方账号服务（ctx.deepseekAccount）。'); return }
      if (webServerOrigin === null) { hooks.setInlineError('account', '本地回调服务（ctx.webServer）未启动，无法发起浏览器授权登录。'); return }
      const existingAttempt = (typeof accountSvc.getState === 'function'
        ? (await accountSvc.getState().catch(() => undefined))?.attempt
        : undefined) ?? latestSnapshot.attempt
      if (
        existingAttempt !== null
        && existingAttempt !== undefined
        && (existingAttempt.phase === 'initializing' || existingAttempt.phase === 'waiting-browser')
        && typeof accountSvc.cancelSignIn === 'function'
      ) {
        await accountSvc.cancelSignIn(existingAttempt.id as SignInAttemptId).catch(() => undefined)
      }
      lastOpenedAttemptId = null
      autoOpenedAttemptId = null
      const effectiveCallbackOrigin = customCallbackOrigin ?? webServerOrigin
      activeAttemptCallbackOrigin = effectiveCallbackOrigin; signInInitiated = true; hooks.clearInlineError('account')
      try { await accountSvc.startSignIn(buildClientMetadata(), effectiveCallbackOrigin, 'web'); await refreshAccountState() }
      catch (error) { hooks.setInlineError('account', `发起账号登录失败：${errorMessageText(error)}`) }
    },
    async cancelAccountSignIn(): Promise<void> {
      if (disposed) return
      clearAttemptWatcher()
      const accountSvc = safeCtxGet<DeepSeekAccount>(ctx, 'deepseekAccount')
      if (accountSvc === undefined || typeof accountSvc.cancelSignIn !== 'function') return
      const attemptId = latestSnapshot.attempt?.id ?? (await accountSvc.getState().catch(() => undefined))?.attempt?.id
      if (attemptId !== undefined) await accountSvc.cancelSignIn(attemptId as SignInAttemptId).catch(() => undefined)
      lastOpenedAttemptId = null; autoOpenedAttemptId = null; activeAttemptCallbackOrigin = null; signInInitiated = false
      hooks.clearInlineError('account'); await refreshAccountState()
    },
    async signOutAccount(): Promise<void> {
      if (disposed) return
      const accountSvc = safeCtxGet<DeepSeekAccount>(ctx, 'deepseekAccount')
      if (accountSvc === undefined || typeof accountSvc.signOut !== 'function') { hooks.setInlineError('account', '当前宿主未挂载 DeepSeek 官方账号服务。'); return }
      if (hasRunningAccountWork() && !signOutConfirmArmed) {
        signOutConfirmArmed = true
        hooks.setInlineError('account', '当前仍有使用该账号的运行中任务，再次确认退出将中断当前请求（按 Esc 取消）。')
        return
      }
      signOutConfirmArmed = false; clearAttemptWatcher()
      lastOpenedAttemptId = null; autoOpenedAttemptId = null; activeAttemptCallbackOrigin = null; signInInitiated = false
      hooks.clearInlineError('account')
      if (hooks.isAgentTurnRunning()) hooks.cancelActiveTurn()
      try {
        await accountSvc.signOut(buildClientMetadata()); await refreshAccountState(); await hooks.onModelsMayHaveChanged()
        hooks.pushToast('已退出 DeepSeek 账号')
      } catch (error) { hooks.setInlineError('account', `退出账号失败：${errorMessageText(error)}`) }
    },
    async submitSshOAuthCallback(rawCallbackInput: string): Promise<void> {
      if (disposed) return
      const trustedOrigin = resolveWebServerOrigin(ctx)
      if (trustedOrigin === null) { hooks.setInlineError('account', '本地回调服务（ctx.webServer）未就绪，无法中继 SSH 授权回调。'); return }
      const accountSvc = safeCtxGet<DeepSeekAccount>(ctx, 'deepseekAccount')
      const liveAttempt = latestSnapshot.attempt
        ?? (accountSvc !== undefined && typeof accountSvc.getState === 'function'
          ? (await accountSvc.getState().catch(() => undefined))?.attempt ?? null
          : null)
      const attemptRedirectOrigin = extractRedirectOriginFromAuthorizeUrl(liveAttempt?.authorizeUrl)
      const expectedOrigin = attemptRedirectOrigin ?? activeAttemptCallbackOrigin ?? customCallbackOrigin ?? trustedOrigin
      const allowPortMismatch = customCallbackOrigin === null && isAttemptInFlightPhase(liveAttempt?.phase)
      const relayResult = await relaySshOAuthCallback(rawCallbackInput, trustedOrigin, expectedOrigin, { allowPortMismatch })
      if (!relayResult.ok) { hooks.setInlineError('account', relayResult.error); return }
      const oauthErr = relayResult.targetUrl.searchParams.get('error')
      if (oauthErr !== null && oauthErr.length > 0) {
        const desc = relayResult.targetUrl.searchParams.get('error_description')
        hooks.setInlineError('account', desc ? `授权服务端返回错误：${oauthErr}（${desc}）` : `授权服务端返回错误：${oauthErr}`)
        await refreshAccountState(); return
      }
      hooks.clearInlineError('account'); signInInitiated = true
      if (accountSvc !== undefined && typeof accountSvc.getState === 'function') {
        for (let i = 0; i < 25; i += 1) {
          const view = await accountSvc.getState().catch(() => undefined)
          const phase = view?.attempt?.phase
          if (view?.status === 'credential-stored' || (phase !== 'waiting-browser' && phase !== 'exchanging' && phase !== 'committing')) break
          await new Promise<void>(resolve => setTimeout(resolve, 20))
        }
      }
      const snap = await refreshAccountState()
      if (snap.status !== 'credential-stored' && (snap.attempt?.phase === 'failed' || snap.attempt?.phase === 'expired')) {
        const statusLabel = localizeStatusEnum(snap.attempt.errorCode ?? snap.attempt.phase, hooks.getLocale())
        hooks.setInlineError('account', `登录未完成（状态：${statusLabel}），请重新发起登录。`)
      }
    },
    async openChatHistoryExport(): Promise<void> {
      if (disposed) return
      const accountSvc = safeCtxGet<DeepSeekAccount>(ctx, 'deepseekAccount')
      if (accountSvc === undefined || typeof accountSvc.openChatHistoryExport !== 'function') {
        hooks.setInlineError('account', '当前宿主未挂载对话历史导出服务。'); return
      }
      chatExportStatus = 'opening'; await refreshAccountState()
      try {
        const access = accountSvc.openChatHistoryExport(buildClientMetadata())
        const current = await access.read(lifetime.signal)
        if (current === null) {
          chatExportStatus = 'error'; hooks.setInlineError('account', '请先登录 DeepSeek 官方账号后再导出云端历史。')
          await refreshAccountState(); return
        }
        if (current.status === 'none' || current.status === 'expired' || current.status === 'failed') await access.request(lifetime.signal)
        chatExportStatus = 'opened'; hooks.clearInlineError('account'); await refreshAccountState()
        hooks.pushToast('已提交云端对话历史导出请求')
      } catch (error) {
        chatExportStatus = 'error'; hooks.setInlineError('account', `对话历史导出请求失败：${errorMessageText(error)}`)
        await refreshAccountState()
      }
    },
    async saveApiKey(ref: string, rawKey: string): Promise<void> {
      if (disposed) return
      const cleanRef = ref.trim()
      if (!isCredentialRefName(cleanRef)) { hooks.setInlineError('apikey', '凭证引用名无效，请使用合法环境变量名（例如 DEEPSEEK_API_KEY）。'); return }
      const checked = normalizeApiKey(rawKey)
      if (!checked.ok) {
        hooks.setInlineError('apikey', checked.reason === 'empty' ? 'API Key 不能为空。' : 'API Key 包含非法字符（仅允许无空格的可见 ASCII 字符）。'); return
      }
      const credentials = safeCtxGet<CredentialProvider>(ctx, 'credentials')
      if (credentials === undefined || typeof credentials.set !== 'function') { hooks.setInlineError('apikey', '当前宿主未挂载凭证管理服务（ctx.credentials）。'); return }
      trackedSecrets.add(checked.value); customCredentialRefs.add(cleanRef)
      try {
        await credentials.set(credentialRef(cleanRef), checked.value)
        hooks.clearInlineError('apikey'); await refreshAccountState(); await hooks.onModelsMayHaveChanged()
        hooks.pushToast(`已保存凭证 ${cleanRef}`)
      } catch (error) { hooks.setInlineError('apikey', `保存凭证失败：${errorMessageText(error)}`) }
    },
    async deleteApiKey(ref: string): Promise<void> {
      if (disposed) return
      const cleanRef = ref.trim()
      if (!isCredentialRefName(cleanRef)) { hooks.setInlineError('apikey', '凭证引用名无效。'); return }
      const credentials = safeCtxGet<CredentialProvider>(ctx, 'credentials')
      if (credentials === undefined || typeof credentials.unset !== 'function') { hooks.setInlineError('apikey', '当前宿主未挂载凭证管理服务（ctx.credentials）。'); return }
      try {
        await credentials.unset(credentialRef(cleanRef))
        hooks.clearInlineError('apikey'); await refreshAccountState(); await hooks.onModelsMayHaveChanged()
        hooks.pushToast(`已清除凭证 ${cleanRef}`)
      } catch (error) { hooks.setInlineError('apikey', `清除凭证失败：${errorMessageText(error)}`) }
    },
    async startAuthorizationFlow(key: string, methodId?: string): Promise<void> {
      if (disposed) return
      const auth = safeCtxGet<AuthorizationService>(ctx, 'authorization')
      if (auth === undefined || typeof auth.begin !== 'function') { hooks.setInlineError('oauth', '当前宿主未挂载交互式授权服务（ctx.authorization）。'); return }
      const parsedKey: CredentialKey | undefined = safeTry(() => parseCredentialKey(key.trim()), undefined)
      if (parsedKey === undefined) { hooks.setInlineError('oauth', `授权流标识格式无效：${key}`); return }
      hooks.clearInlineError('oauth'); activeAuthNotice = null; activeAuthPrompt = null
      const flowAbort = new AbortController()
      activeAuthControllers.set(parsedKey, flowAbort); await refreshAccountState()
      try {
        const outcome = await auth.begin({
          key: parsedKey, ...(methodId !== undefined && methodId.trim().length > 0 ? { method: methodId.trim() } : {}), signal: flowAbort.signal,
          interaction: {
            notify(notice) {
              activeAuthNotice = { message: notice.message, ...(notice.url !== undefined ? { url: notice.url } : {}), ...(notice.code !== undefined ? { code: notice.code } : {}) }
              void refreshAccountState()
            },
            prompt(promptReq: AuthorizationPrompt): Promise<string> {
              if (promptReq.signal?.aborted === true) return Promise.reject(promptReq.signal.reason ?? new Error('authorization prompt aborted'))
              const promptView: AuthorizationPromptView = {
                kind: promptReq.kind, message: promptReq.message,
                ...('placeholder' in promptReq && promptReq.placeholder !== undefined ? { placeholder: promptReq.placeholder } : {}),
                ...(promptReq.kind === 'select' ? { options: promptReq.options } : {}),
              }
              activeAuthPrompt = promptView; void refreshAccountState()
              return new Promise<string>((resolvePrompt, rejectPrompt) => {
                let settled = false
                const cleanup = (): void => {
                  promptReq.signal?.removeEventListener('abort', onPromptAbort)
                  if (pendingPromptHandlers?.prompt === promptView) pendingPromptHandlers = null
                  if (activeAuthPrompt === promptView) { activeAuthPrompt = null; void refreshAccountState() }
                }
                const onPromptAbort = (): void => { if (!settled) { settled = true; cleanup(); rejectPrompt(promptReq.signal?.reason ?? new Error('authorization prompt withdrawn')) } }
                promptReq.signal?.addEventListener('abort', onPromptAbort, { once: true })
                pendingPromptHandlers = {
                  key: parsedKey, prompt: promptView,
                  resolve: (val: string) => { if (!settled) { settled = true; cleanup(); resolvePrompt(val) } },
                  reject: (reason: unknown) => { if (!settled) { settled = true; cleanup(); rejectPrompt(reason) } },
                }
              })
            },
          },
        })
        activeAuthNotice = null; activeAuthPrompt = null
        await refreshAccountState(); await hooks.onModelsMayHaveChanged()
        if (outcome.status === 'authorized') hooks.pushToast('授权已完成')
      } catch (error) {
        activeAuthNotice = null; activeAuthPrompt = null
        if (!(error instanceof AuthorizationDeclinedError)) hooks.setInlineError('oauth', `授权失败：${errorMessageText(error)}`)
        await refreshAccountState()
      } finally { if (activeAuthControllers.get(parsedKey) === flowAbort) activeAuthControllers.delete(parsedKey) }
    },
    async cancelAuthorizationFlow(key: string): Promise<void> {
      if (disposed) return
      const cleanKey = key.trim()
      if (pendingPromptHandlers !== null && (cleanKey.length === 0 || pendingPromptHandlers.key === cleanKey)) {
        pendingPromptHandlers.reject(new AuthorizationDeclinedError())
      }
      const auth = safeCtxGet<AuthorizationService>(ctx, 'authorization')
      if (auth !== undefined && typeof auth.cancel === 'function' && cleanKey.length > 0) {
        const parsed = safeTry(() => parseCredentialKey(cleanKey), undefined)
        if (parsed !== undefined) { auth.cancel(parsed); activeAuthControllers.get(parsed)?.abort() }
      }
      activeAuthNotice = null; activeAuthPrompt = null; await refreshAccountState()
    },
    async runConnectorAccountOperation(key: string, operation?: string): Promise<void> {
      if (disposed) return
      const cleanKey = key.trim()
      if (cleanKey.length === 0) return
      const connectorSvc = safeCtxGet<ConnectorAccounts>(ctx, 'connectorAccounts')
      const locale = hooks.getLocale()
      if (connectorSvc === undefined || typeof connectorSvc.start !== 'function') {
        hooks.setInlineError(
          'account',
          locale === 'en-US'
            ? 'Connector accounts service (ctx.connectorAccounts) is not mounted.'
            : '当前宿主未挂载连接器账号服务（ctx.connectorAccounts）。',
        )
        return
      }
      const op =
        operation?.trim()
        || latestSnapshot.connectorAccounts.find(c => c.key === cleanKey)?.operations?.[0]?.trim()
        || ''
      if (op.length === 0) {
        hooks.setInlineError(
          'account',
          locale === 'en-US'
            ? `No available operation for connector "${cleanKey}".`
            : `连接器 "${cleanKey}" 当前没有可执行的操作。`,
        )
        return
      }
      hooks.clearInlineError('account')
      try {
        await connectorSvc.start(cleanKey, op)
        await refreshAccountState()
      } catch (error) {
        hooks.setInlineError(
          'account',
          locale === 'en-US'
            ? `Connector operation failed: ${errorMessageText(error)}`
            : `连接器操作失败：${errorMessageText(error)}`,
        )
        await refreshAccountState()
      }
    },
    async cancelConnectorAccountOperation(key: string, operationId?: string): Promise<void> {
      if (disposed) return
      const cleanKey = key.trim()
      if (cleanKey.length === 0) return
      const connectorSvc = safeCtxGet<ConnectorAccounts>(ctx, 'connectorAccounts')
      const locale = hooks.getLocale()
      if (connectorSvc === undefined || typeof connectorSvc.cancel !== 'function') {
        hooks.setInlineError(
          'account',
          locale === 'en-US'
            ? 'Connector accounts service (ctx.connectorAccounts) is not mounted.'
            : '当前宿主未挂载连接器账号服务（ctx.connectorAccounts）。',
        )
        return
      }
      const opId =
        operationId?.trim()
        || latestSnapshot.connectorAccounts.find(c => c.key === cleanKey)?.cancellableOperationId?.trim()
        || ''
      if (opId.length === 0) {
        await refreshAccountState()
        return
      }
      hooks.clearInlineError('account')
      try {
        await connectorSvc.cancel(cleanKey, opId as never)
        await refreshAccountState()
      } catch (error) {
        hooks.setInlineError(
          'account',
          locale === 'en-US'
            ? `Failed to cancel connector operation: ${errorMessageText(error)}`
            : `取消连接器操作失败：${errorMessageText(error)}`,
        )
        await refreshAccountState()
      }
    },
    submitAuthorizationPrompt(value: string): void {
      if (disposed || pendingPromptHandlers === null) return
      const current = pendingPromptHandlers
      if (current.prompt.kind === 'secret') {
        const trimmedSecret = value.trim()
        if (trimmedSecret.length >= 6) trackedSecrets.add(trimmedSecret)
        current.resolve(trimmedSecret); return
      }
      if (current.prompt.kind === 'select' && current.prompt.options !== undefined) {
        const trimmed = value.trim()
        const byId = current.prompt.options.find(opt => opt.id === trimmed || opt.label === trimmed)
        if (byId !== undefined) { current.resolve(byId.id); return }
        const numericIdx = Number.parseInt(trimmed, 10)
        const picked = Number.isSafeInteger(numericIdx) && numericIdx >= 1 ? current.prompt.options[numericIdx - 1] : undefined
        if (picked !== undefined) { current.resolve(picked.id); return }
      }
      current.resolve(value)
    },
    isShellCommandRunning: (): boolean => activeShellRun !== null || shellExecutions.some(item => item.status === 'running'),
    async runShellCommand(command: string): Promise<void> {
      if (disposed) return
      const trimmedCmd = command.trim()
      if (trimmedCmd.length === 0) { hooks.setInlineError('shell', '请输入要执行的终端命令，例如 !git status。'); return }
      if (activeShellRun !== null) { hooks.setInlineError('shell', '当前已有正在运行的 !command 命令，请等待完成或按 Esc / Ctrl+C 中断。'); return }
      const agent = hooks.getActiveAgent()
      if (agent === undefined) { hooks.setInlineError('shell', '当前会话尚未就绪，无法启动终端。'); return }
      const terminals = safeCtxGet<TerminalSessionService>(ctx, 'terminals')
      if (terminals === undefined || typeof terminals.spawn !== 'function' || typeof terminals.startSend !== 'function') {
        hooks.setInlineError('shell', '当前宿主未挂载持久终端服务（ctx.terminals）。'); return
      }
      hooks.clearInlineError('shell')
      const [execId, abort] = [`shell-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`, new AbortController()]
      publishShellExecutions([...shellExecutions, { id: execId, command: trimmedCmd, stdout: '', stderr: '', status: 'running', exitCode: null, startedAt: Date.now(), collapsed: false }])
      let sessionId: TerminalSessionId
      try { sessionId = await ensureAgentPtySession(terminals, agent, abort.signal) }
      catch (error) {
        const errMsg = errorMessageText(error)
        updateShellItem(execId, { stderr: errMsg, status: abort.signal.aborted ? 'cancelled' : 'error', exitCode: abort.signal.aborted ? 130 : 1, endedAt: Date.now() })
        hooks.setInlineError('shell', `启动持久终端失败：${errMsg}`); return
      }
      let operation: TerminalSendOperation
      try { operation = terminals.startSend(agent, sessionId, { text: `${trimmedCmd}\n${SHELL_EXIT_SENTINEL_CMD}`, submit: true, signal: abort.signal }) }
      catch (error) {
        const errMsg = errorMessageText(error)
        updateShellItem(execId, { stderr: errMsg, status: 'error', exitCode: 1, endedAt: Date.now() })
        hooks.setInlineError('shell', `执行终端命令失败：${errMsg}`); return
      }
      const runRecord: ActiveShellRunRecord = { id: execId, agent, sessionId, operation, abort, interrupted: false, done: Promise.resolve() }
      activeShellRun = runRecord
      let rawAccumulated = ''
      const flushStreamDelta = (): void => {
        if (typeof operation.readOutput !== 'function') return
        const chunk = safeTry(() => operation.readOutput(), { delta: '', truncated: false })
        if (chunk.delta.length > 0) {
          rawAccumulated += chunk.delta
          updateShellItem(execId, { stdout: redactSensitiveText(cleanPtyCommandOutput(rawAccumulated, trimmedCmd, false).stdout, trackedSecrets) })
        }
      }
      const pollTimer = setInterval(flushStreamDelta, SHELL_STREAM_POLL_MS)
      pollTimer.unref?.()
      const runPromise = (async () => {
        try {
          const settled = await operation.done
          clearInterval(pollTimer); flushStreamDelta()
          if (settled.viewport.length > 0) rawAccumulated += settled.viewport
          if (settled.sessionStatus.kind === 'exited') openPtyByAgent.delete(agent)
          const wasCancelled = runRecord.interrupted || abort.signal.aborted
          const cleaned = cleanPtyCommandOutput(rawAccumulated, trimmedCmd, true)
          const resolvedExitCode = cleaned.exitCode ?? (settled.sessionStatus.kind === 'exited' ? (settled.sessionStatus.exitCode ?? 0) : (wasCancelled ? 130 : 0))
          const finalStatus: ShellExecutionItem['status'] = wasCancelled ? 'cancelled' : (settled.waitReason === 'timeout' || resolvedExitCode !== 0 ? 'error' : 'done')
          updateShellItem(execId, {
            stdout: redactSensitiveText(cleaned.stdout, trackedSecrets), ...(settled.waitReason === 'timeout' ? { stderr: '命令等待超时。' } : {}),
            status: finalStatus, exitCode: resolvedExitCode, endedAt: Date.now(),
          })
        } catch (error) {
          clearInterval(pollTimer)
          const wasCancelled = runRecord.interrupted || abort.signal.aborted
          const cleaned = cleanPtyCommandOutput(rawAccumulated, trimmedCmd, true)
          updateShellItem(execId, {
            stdout: redactSensitiveText(cleaned.stdout, trackedSecrets), stderr: wasCancelled ? '' : errorMessageText(error),
            status: wasCancelled ? 'cancelled' : 'error', exitCode: wasCancelled ? 130 : 1, endedAt: Date.now(),
          })
        } finally { if (activeShellRun === runRecord) activeShellRun = null }
      })()
      runRecord.done = runPromise
      await runPromise
    },
    async interruptShellCommand(): Promise<void> {
      const running = activeShellRun
      if (running === null) return
      running.interrupted = true; running.abort.abort(); safeTry(() => running.operation.cancel(), false)
      const terminals = safeCtxGet<TerminalSessionService>(ctx, 'terminals')
      if (terminals !== undefined && typeof terminals.signal === 'function') await terminals.signal(running.agent, running.sessionId, 'SIGINT').catch(() => undefined)
      await running.done.catch(() => undefined)
    },
    toggleShellOutputCollapsed(id: string): void {
      publishShellExecutions(shellExecutions.map(item => (item.id === id ? { ...item, collapsed: !item.collapsed } : item)))
    },
    readCurrentPermissionPreset(agent: Agent): string | undefined {
      const presets = safeCtxGet<PermissionPresetService>(ctx, 'permissionPresets')
      return presets !== undefined && typeof presets.current === 'function' ? safeTry(() => presets.current(agent.session), undefined) : undefined
    },
    async setPermissionPreset(preset: string): Promise<void> {
      if (disposed) return
      const cleanPreset = preset.trim()
      if (cleanPreset.length === 0) { hooks.setInlineError('permission', '权限预设名称不能为空。'); return }
      if (activeShellRun !== null || shellExecutions.some(item => item.status === 'running')) {
        hooks.setInlineError('permission', '当前有正在运行的 !command 终端命令，请等待命令结束或中断后再切换权限预设。'); return
      }
      const agent = hooks.getActiveAgent()
      if (agent === undefined) return
      const presetsSvc = safeCtxGet<PermissionPresetService>(ctx, 'permissionPresets')
      if (presetsSvc === undefined) { hooks.setInlineError('permission', '当前宿主未挂载权限预设服务（ctx.permissionPresets）。'); return }
      if (Array.isArray(presetsSvc.names) && presetsSvc.names.length > 0 && !presetsSvc.names.includes(cleanPreset)) {
        hooks.setInlineError('permission', `未知的权限预设 "${cleanPreset}"（可选：${presetsSvc.names.join(', ')}）。`); return
      }
      hooks.clearInlineError('permission')
      await closeIdleTerminalsForAgent(agent, `switching permission preset to ${cleanPreset}`)
      try {
        const approvalSvc = safeCtxGet<{ setPolicy?: (agent: Agent, policy: 'ask' | 'never') => void }>(ctx, 'approval')
        const switchPresetFn = (presetsSvc as unknown as {
          switchPreset?: (
            req: { readonly sessionId: string; readonly preset: string },
            setApproval: (_s: unknown, policy: 'ask' | 'never') => void,
          ) => unknown
        }).switchPreset
        if (typeof switchPresetFn === 'function' && typeof approvalSvc?.setPolicy === 'function') {
          switchPresetFn.call(
            presetsSvc,
            { sessionId: agent.session.id, preset: cleanPreset },
            (_s, policy) => {
              approvalSvc.setPolicy!(agent, policy)
            },
          )
        } else if (typeof presetsSvc.set === 'function') {
          presetsSvc.set(agent.session, cleanPreset)
        } else if (typeof presetsSvc.setPreset === 'function') {
          presetsSvc.setPreset({ sessionId: agent.session.id, preset: cleanPreset })
        }
        const effective = typeof presetsSvc.current === 'function' ? safeTry(() => presetsSvc.current(agent.session), cleanPreset) : cleanPreset
        const locale = hooks.getLocale()
        const localizedPreset = localizeStatusEnum(effective, locale)
        const toastLabel = locale === 'en-US' || localizedPreset === effective
          ? effective
          : `${localizedPreset} (${effective})`
        hooks.onPermissionPresetChanged(effective)
        hooks.pushToast(locale === 'en-US' ? `Permission preset switched to ${effective}` : `权限预设已切换为 ${toastLabel}`)
      } catch (error) { hooks.setInlineError('permission', `切换权限预设失败：${errorMessageText(error)}`) }
    },
    async admitImageMentions(rawText: string): Promise<readonly AttachedImageMention[]> {
      if (disposed) return []
      const cwd = hooks.getCwd()
      if (rawText.trim().length === 0) excludedStagedAbsPaths.clear()
      const [batch, files] = await Promise.all([
        admitPromptImageMentions(ctx, rawText, cwd, excludedStagedAbsPaths),
        stagePromptFileMentions(rawText, cwd, excludedStagedAbsPaths),
      ])
      stagedImagePrompt = batch.mentions.length > 0 ? { rawText: rawText.trim(), batch } : null
      stagedFiles = files
      hooks.onAttachedImages(batch.mentions)
      hooks.onAttachedFiles?.(stagedFiles)
      return batch.mentions
    },
    removeStagedAttachment(targetPath: string): void {
      if (disposed) return
      const clean = targetPath.trim()
      if (clean.length === 0) return
      const cwd = hooks.getCwd()
      const targetAbs = path.resolve(cwd, clean)
      excludedStagedAbsPaths.add(targetAbs)
      if (stagedImagePrompt !== null) {
        const keepIndices: number[] = []
        stagedImagePrompt.batch.mentions.forEach((m, i) => {
          const abs = m.hostPath ?? path.resolve(cwd, m.path)
          if (m.path !== clean && abs !== targetAbs) keepIndices.push(i)
        })
        const mentions = keepIndices.map(i => stagedImagePrompt!.batch.mentions[i]!)
        const imageBlocks = keepIndices.map(i => stagedImagePrompt!.batch.imageBlocks[i]!)
        const transcriptImages = keepIndices.map(i => stagedImagePrompt!.batch.transcriptImages[i]!)
        stagedImagePrompt = mentions.length > 0
          ? { rawText: stagedImagePrompt.rawText, batch: { mentions, imageBlocks, transcriptImages } }
          : null
        hooks.onAttachedImages(mentions)
      } else {
        hooks.onAttachedImages([])
      }
      stagedFiles = stagedFiles.filter(f => f.path !== clean && path.resolve(cwd, f.path) !== targetAbs)
      hooks.onAttachedFiles?.(stagedFiles)
    },
    clearStagedAttachments(): void {
      excludedStagedAbsPaths.clear()
      stagedImagePrompt = null
      stagedFiles = []
      hooks.onAttachedImages([])
      hooks.onAttachedFiles?.([])
    },
    async consumeAdmittedImagesForPrompt(rawText: string): Promise<AdmittedImageBatch> {
      const trimmed = rawText.trim()
      if (stagedImagePrompt !== null && stagedImagePrompt.rawText === trimmed) {
        const cached = stagedImagePrompt.batch
        stagedImagePrompt = null
        excludedStagedAbsPaths.clear()
        return cached
      }
      stagedImagePrompt = null
      const batch = await admitPromptImageMentions(ctx, trimmed, hooks.getCwd(), excludedStagedAbsPaths)
      excludedStagedAbsPaths.clear()
      hooks.onAttachedImages(batch.mentions)
      return batch
    },
    hydrateTranscriptImages: (items: readonly TranscriptImageItem[], rawBlocks?: readonly ContentBlock[]) =>
      hydrateTranscriptImages(ctx, items, rawBlocks),
    hydrateTranscriptFiles: (items: readonly TranscriptFileItem[], rawBlocks?: readonly ContentBlock[]) =>
      hydrateTranscriptFiles(ctx, items, rawBlocks),
    hydrateImagePreviewEntries: (items: readonly ImagePreviewEntry[]) =>
      hydrateImagePreviewEntries(ctx, items),
    containsTrackedSecret(text: string): boolean {
      for (const secret of trackedSecrets) {
        if (secret.length >= 6 && text.includes(secret)) return true
      }
      return false
    },
    redactText: (text: string): string => redactSensitiveText(text, trackedSecrets),
    updateController,
    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true; clearAttemptWatcher(); lifetime.abort()
      activeModalRoute = null
      if (pendingPromptHandlers !== null) { pendingPromptHandlers.reject(new AuthorizationDeclinedError()); pendingPromptHandlers = null }
      for (const controller of activeAuthControllers.values()) controller.abort()
      activeAuthControllers.clear()
      const running = activeShellRun
      if (running !== null) {
        running.interrupted = true; running.abort.abort(); safeTry(() => running.operation.cancel(), false)
        await running.done.catch(() => undefined)
      }
      for (const [agent] of [...openPtyByAgent]) await closeIdleTerminalsForAgent(agent, 'TUI bridge disposed')
      while (disposers.length > 0) safeTry(() => disposers.pop()?.(), undefined)
    },
  }
}
export type HostServicesController = ReturnType<typeof createHostServicesController>
