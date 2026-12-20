/**
 * DeepSeek Official API Backend Routes & Optional Agent Tools (`src/dsh-adapter/deepseek-api-routes.ts`).
 *
 * Covers official DeepSeek API endpoints documented at https://api-docs.deepseek.com/zh-cn/:
 * - Account balance (`GET /user/balance`)
 * - Model catalog (`GET /models`)
 * - FIM completion beta (`POST /beta/completions`)
 * - Chat prefix continuation beta (`POST /beta/chat/completions`) & JSON output (`POST /chat/completions`)
 * - Responses API (`POST /responses`) & Anthropic-compatible Messages API (`POST /anthropic/v1/messages`)
 * - Document/Image OCR (`POST /v1/tools/ocr`, strips leading keepalive newlines)
 * - Speech synthesis TTS (`POST /v1/tools/tts`) & Speech recognition ASR (`POST /v1/tools/asr`, <= 8 MiB)
 * - Files API (`GET/POST /files`, `GET/DELETE /files/:id`, strict FormData field ordering)
 * - Web search (`POST /v1/tools/search`) & Web fetch (`POST /v1/tools/fetch`)
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { errorMessageText, isPlainRecord, safeCtxGet, safeTry } from '../bridge/adaptive-schema.ts'
import { inferMimeFromPath } from './media-store.ts'
import {
  jsonResponse,
  type DshAdapterSharedContext,
  type RouteHandler,
} from './shared-types.ts'

const DEFAULT_BASE_URL = 'https://api.deepseek.com'
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)'
const MAX_ASR_BYTES = 8 * 1024 * 1024
const SK_SECRET_RE = /sk-[A-Za-z0-9_-]{6,}/g

const OFFICIAL_STATUS_MESSAGES: Readonly<Record<number, { readonly code: string; readonly message: string }>> = {
  400: { code: 'invalid_request', message: '请求格式有误，请检查参数后重试。' },
  401: { code: 'authentication_error', message: 'DeepSeek API 密钥无效或未授权，请检查配置。' },
  402: { code: 'insufficient_balance', message: 'DeepSeek 账户余额不足，请前往平台充值。' },
  413: { code: 'file_too_large', message: '请求体积超出限制，音频文件大小不能超过 8 MiB。' },
  422: { code: 'invalid_parameters', message: '请求参数校验未通过，请确认字段取值。' },
  429: { code: 'rate_limit_exceeded', message: '请求频率超出限制，请稍后重试。' },
  500: { code: 'server_error', message: 'DeepSeek 服务内部错误，请稍后重试。' },
  503: { code: 'server_overloaded', message: 'DeepSeek 服务当前繁忙，请稍后重试。' },
}

export interface DeepSeekApiErrorPayload {
  readonly status?: number
  readonly code: string
  readonly message: string
}

export interface DeepSeekApiCredentials {
  readonly apiKey: string | undefined
  readonly baseUrl: string
  readonly source: string
}

function redactSecrets(text: string): string {
  return text.replace(SK_SECRET_RE, 'sk-***')
}

function redactUnknown(value: unknown): unknown {
  if (typeof value === 'string') return redactSecrets(value)
  if (Array.isArray(value)) return value.map(redactUnknown)
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      if (/(?:api[_-]?key|x-api-key|authorization)/iu.test(k) && typeof v === 'string' && v.length > 0) {
        out[k] = '••••••••'
      } else {
        out[k] = redactUnknown(v)
      }
    }
    return out
  }
  return value
}

function resolveCtxService<T>(ctx: DshAdapterSharedContext['ctx'], key: string): T | undefined {
  const viaGet = safeCtxGet<T>(ctx, key)
  if (viaGet !== undefined) return viaGet
  return safeTry(() => {
    if (ctx === null || (typeof ctx !== 'object' && typeof ctx !== 'function')) return undefined
    return (ctx as unknown as Record<string, unknown>)[key] as T | undefined
  }, undefined)
}

function resolveFetchImpl(shared: DshAdapterSharedContext): typeof globalThis.fetch {
  const g = globalThis as { __dshOriginalFetch?: typeof globalThis.fetch; fetch: typeof globalThis.fetch }
  return shared.originalFetch ?? g.__dshOriginalFetch ?? globalThis.fetch
}

function normalizeBaseUrl(raw: string | undefined): string {
  const trimmed = raw?.trim()
  if (!trimmed) return DEFAULT_BASE_URL
  return trimmed.replace(/\/+$/u, '')
}

function expandLocalFilePath(rawPath: string, shared: DshAdapterSharedContext): string {
  const trimmed = rawPath.trim()
  const baseDir = shared.bridge.state.cwd || shared.cwd || process.cwd()
  const homeDir = process.env.HOME || os.homedir() || baseDir
  if (trimmed === '~') return homeDir
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(homeDir, trimmed.slice(2))
  }
  return path.resolve(baseDir, trimmed)
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text().catch(() => '')
  if (raw.trim().length === 0) return {}
  const parsed = safeTry(() => JSON.parse(raw) as unknown, undefined)
  return isPlainRecord(parsed) ? parsed : {}
}

function makeErrorPayload(status: number | undefined, fallbackCode: string, detail?: string): DeepSeekApiErrorPayload {
  const mapped = status !== undefined ? OFFICIAL_STATUS_MESSAGES[status] : undefined
  const safeDetail = detail ? redactSecrets(detail).trim() : ''
  const isGenericFallback = /^http_\d+$/u.test(fallbackCode) || fallbackCode.trim().length === 0
  const code = isGenericFallback ? (mapped?.code ?? fallbackCode) : fallbackCode
  const baseMessage = mapped?.message ?? (safeDetail || '调用 DeepSeek 官方接口失败，请稍后重试。')
  const message = mapped !== undefined && safeDetail.length > 0 && !safeDetail.includes(mapped.message)
    ? `${mapped.message}（${safeDetail}）`
    : baseMessage
  return {
    ...(status !== undefined ? { status } : {}),
    code,
    message: message.replace(/[\x21\uFF01]/g, '。'),
  }
}

function extractUpstreamErrorMessage(bodyText: string): string {
  const trimmed = bodyText.trim()
  if (!trimmed) return ''
  const parsed = safeTry(() => JSON.parse(trimmed) as unknown, undefined)
  if (isPlainRecord(parsed)) {
    const err = parsed.error
    if (typeof err === 'string' && err.trim().length > 0) return redactSecrets(err.trim())
    if (isPlainRecord(err) && typeof err.message === 'string' && err.message.trim().length > 0) {
      return redactSecrets(err.message.trim())
    }
    if (typeof parsed.message === 'string' && parsed.message.trim().length > 0) {
      return redactSecrets(parsed.message.trim())
    }
  }
  return redactSecrets(trimmed.slice(0, 320))
}

function parseJsonWithLeadingNewlineTrim(rawText: string): unknown {
  const cleaned = rawText.trim()
  if (!cleaned) return {}
  return JSON.parse(cleaned) as unknown
}

async function readSecretValue(obj: unknown): Promise<string | undefined> {
  if (typeof obj === 'string' && obj.trim().length > 0) return obj.trim()
  if (!isPlainRecord(obj)) return undefined
  for (const key of ['value', 'secret', 'apiKey', 'token', 'key']) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim().length > 0) return val.trim()
  }
  return undefined
}

async function resolveDeepSeekCredentials(shared: DshAdapterSharedContext): Promise<DeepSeekApiCredentials> {
  let apiKey: string | undefined
  let source = 'none'
  let baseUrl = normalizeBaseUrl(process.env.DEEPSEEK_BASE_URL)
  let apiKeyEnv = 'DEEPSEEK_API_KEY'

  // 1. Inspect host settings (`llm-deepseek`) for baseURL and apiKeyEnv
  const settingsSvc = resolveCtxService<{
    get?: (ns: string) => unknown
    describe?: (opts?: { redactSecrets?: boolean }) => unknown
  }>(shared.ctx, 'settings')
  if (settingsSvc !== undefined) {
    let deepseekSection: Record<string, unknown> | undefined
    if (typeof settingsSvc.get === 'function') {
      const val = safeTry(() => settingsSvc.get!('llm-deepseek'), undefined)
      if (isPlainRecord(val)) deepseekSection = val
    }
    if (deepseekSection === undefined && typeof settingsSvc.describe === 'function') {
      const descList = safeTry(() => settingsSvc.describe!({ redactSecrets: true }), [])
      if (Array.isArray(descList)) {
        const hit = descList.find(
          d => isPlainRecord(d) && (d.ns === 'llm-deepseek' || d.namespace === 'llm-deepseek'),
        )
        if (isPlainRecord(hit) && isPlainRecord(hit.value)) {
          deepseekSection = hit.value
        }
      }
    }
    if (deepseekSection !== undefined) {
      const cfgBase = deepseekSection.baseURL ?? deepseekSection.baseUrl
      if (typeof cfgBase === 'string' && cfgBase.trim().length > 0) {
        baseUrl = normalizeBaseUrl(cfgBase)
      }
      if (typeof deepseekSection.apiKeyEnv === 'string' && deepseekSection.apiKeyEnv.trim().length > 0) {
        apiKeyEnv = deepseekSection.apiKeyEnv.trim()
      }
    }
  }

  // 2. Check `ctx.deepseekAuth`
  const deepseekAuthSvc = resolveCtxService<{
    apiKey?: string
    getApiKey?: () => Promise<string | undefined> | string | undefined
    resolve?: () => Promise<unknown> | unknown
  }>(shared.ctx, 'deepseekAuth')
  if (deepseekAuthSvc !== undefined) {
    const candidate =
      (typeof deepseekAuthSvc.apiKey === 'string' && deepseekAuthSvc.apiKey.trim().length > 0
        ? deepseekAuthSvc.apiKey.trim()
        : undefined)
      ?? (typeof deepseekAuthSvc.getApiKey === 'function'
        ? await Promise.resolve(safeTry(() => deepseekAuthSvc.getApiKey!(), undefined))
        : undefined)
      ?? (typeof deepseekAuthSvc.resolve === 'function'
        ? await readSecretValue(await Promise.resolve(safeTry(() => deepseekAuthSvc.resolve!(), undefined)))
        : undefined)
    if (candidate) {
      apiKey = candidate
      source = 'ctx.deepseekAuth'
    }
  }

  // 3. Check `ctx.credentials` (async `listRecords()` / `resolve()`)
  if (!apiKey) {
    const credSvc = resolveCtxService<{
      listRecords?: () => Promise<readonly Record<string, unknown>[]> | readonly Record<string, unknown>[]
      resolve?: (key: unknown) => Promise<unknown> | unknown
      get?: (key: unknown) => Promise<unknown> | unknown
    }>(shared.ctx, 'credentials')
    if (credSvc !== undefined) {
      const targetRefs = new Set([apiKeyEnv.toUpperCase(), 'DEEPSEEK_API_KEY', 'DEEPSEEK_OFFICIAL_API_KEY'])
      const resolveByKey = async (key: unknown): Promise<string | undefined> => {
        if (typeof credSvc.resolve === 'function') {
          const val = await Promise.resolve(safeTry(() => credSvc.resolve!(key), undefined))
          const parsed = await readSecretValue(val)
          if (parsed) return parsed
        }
        if (typeof credSvc.get === 'function') {
          const val = await Promise.resolve(safeTry(() => credSvc.get!(key), undefined))
          const parsed = await readSecretValue(val)
          if (parsed) return parsed
        }
        return undefined
      }

      if (typeof credSvc.listRecords === 'function') {
        const records = await Promise.resolve(safeTry(() => credSvc.listRecords!(), []))
        if (Array.isArray(records)) {
          for (const rec of records) {
            if (!isPlainRecord(rec)) continue
            const rawKey = rec.key
            const keyText = typeof rawKey === 'string'
              ? rawKey
              : (isPlainRecord(rawKey)
                ? String(rawKey.name ?? rawKey.ref ?? rawKey.id ?? '')
                : '')
            const upperKey = keyText.trim().toUpperCase()
            if (targetRefs.has(upperKey) || upperKey.includes('DEEPSEEK')) {
              const resolved = await resolveByKey(rawKey)
              if (resolved) {
                apiKey = resolved
                source = 'ctx.credentials'
                break
              }
            }
          }
        }
      }

      if (!apiKey) {
        for (const ref of targetRefs) {
          const resolved = await resolveByKey(ref)
          if (resolved) {
            apiKey = resolved
            source = 'ctx.credentials'
            break
          }
        }
      }
    }
  }

  // 4. Fallback to environment variable
  if (!apiKey) {
    const envCandidates = [apiKeyEnv, 'DEEPSEEK_API_KEY']
    for (const envName of envCandidates) {
      const val = process.env[envName]
      if (typeof val === 'string' && val.trim().length > 0) {
        apiKey = val.trim()
        source = `env:${envName}`
        break
      }
    }
  }

  return { apiKey, baseUrl, source }
}

function normalizePurposeForFile(raw: unknown): string {
  const clean = typeof raw === 'string' ? raw.trim() : ''
  if (!clean || clean === 'assistants' || clean === 'file') return 'user_data'
  return clean
}

const MODEL_NOT_EXIST_RE = /model.*(?:not exist|invalid|not found|unsupported)/iu

function extractModelIdFromState(raw: unknown): string | undefined {
  let candidate: string | undefined
  if (typeof raw === 'string') {
    candidate = raw.trim()
  } else if (isPlainRecord(raw) && typeof raw.model === 'string') {
    candidate = raw.model.trim()
  }
  if (!candidate) return undefined
  const slashIdx = candidate.lastIndexOf('/')
  const stripped = slashIdx >= 0 ? candidate.slice(slashIdx + 1).trim() : candidate
  if (!stripped || stripped === 'unknown' || stripped === 'default' || stripped === 'none') {
    return undefined
  }
  return stripped
}

function hasExplicitModel(body: Record<string, unknown>): boolean {
  return typeof body.model === 'string' && body.model.trim().length > 0
}

function extractMessageText(message: unknown): string {
  if (!isPlainRecord(message)) return ''
  const content = message.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (isPlainRecord(part) && typeof part.text === 'string') return part.text
        return ''
      })
      .join(' ')
  }
  return ''
}

export function createDeepSeekApiRoutes(shared: DshAdapterSharedContext): {
  handler: RouteHandler
  attachDeepSeekTools: () => () => void
} {
  let cachedUpstreamModelId: string | undefined

  const resolveDefaultModelId = (explicitModel: unknown): string => {
    if (typeof explicitModel === 'string' && explicitModel.trim().length > 0) {
      return explicitModel.trim()
    }
    const stateModel = extractModelIdFromState(safeTry(() => shared.bridge?.state?.model, undefined))
    if (stateModel) return stateModel
    if (cachedUpstreamModelId) return cachedUpstreamModelId
    return 'deepseek-chat'
  }

  const requestJsonUpstream = async (
    creds: DeepSeekApiCredentials,
    urlPath: string,
    init: {
      method: string
      body?: unknown
      headers?: Record<string, string>
      useAnthropicAuth?: boolean
      trimLeadingWhitespace?: boolean
      timeoutMs?: number
    },
  ): Promise<{ ok: true; data: unknown; status: number } | { ok: false; status: number; error: DeepSeekApiErrorPayload }> => {
    if (!creds.apiKey) {
      return {
        ok: false,
        status: 401,
        error: makeErrorPayload(401, 'missing_api_key', '未检测到有效的 DeepSeek API 密钥，请在 /account 中配置或设置 DEEPSEEK_API_KEY。'),
      }
    }
    const fetchImpl = resolveFetchImpl(shared)
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'application/json',
      ...(init.headers ?? {}),
    }
    if (init.useAnthropicAuth) {
      headers['x-api-key'] = creds.apiKey
      headers['anthropic-version'] = headers['anthropic-version'] ?? '2023-06-01'
    } else {
      headers.Authorization = `Bearer ${creds.apiKey}`
    }

    let payloadBody: FormData | string | undefined
    if (init.body instanceof FormData) {
      payloadBody = init.body
    } else if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      payloadBody = JSON.stringify(init.body)
    }

    try {
      const response = await fetchImpl(`${creds.baseUrl}${urlPath}`, {
        method: init.method,
        headers,
        body: payloadBody,
        signal: AbortSignal.timeout(init.timeoutMs ?? 60_000),
      })
      const rawText = await response.text()
      if (!response.ok) {
        const detail = extractUpstreamErrorMessage(rawText)
        return {
          ok: false,
          status: response.status,
          error: makeErrorPayload(response.status, `http_${String(response.status)}`, detail),
        }
      }
      const parsed = init.trimLeadingWhitespace
        ? safeTry(() => parseJsonWithLeadingNewlineTrim(rawText), undefined)
        : safeTry(() => (rawText.trim() ? (JSON.parse(rawText) as unknown) : {}), undefined)
      if (parsed === undefined) {
        return {
          ok: false,
          status: 502,
          error: makeErrorPayload(502, 'invalid_json', '上游返回了无法解析的 JSON 内容。'),
        }
      }
      return { ok: true, status: response.status, data: redactUnknown(parsed) }
    } catch (err) {
      const msg = redactSecrets(errorMessageText(err))
      return {
        ok: false,
        status: 502,
        error: makeErrorPayload(undefined, 'network_error', `连接 DeepSeek 官方接口失败：${msg}`),
      }
    }
  }

  const refreshUpstreamModelCache = async (creds: DeepSeekApiCredentials): Promise<string | undefined> => {
    const modelsRes = await requestJsonUpstream(creds, '/models', { method: 'GET' })
    if (!modelsRes.ok) return undefined
    const list = isPlainRecord(modelsRes.data) && Array.isArray(modelsRes.data.data) ? modelsRes.data.data : []
    const first = isPlainRecord(list[0]) && typeof list[0].id === 'string' ? list[0].id.trim() : undefined
    if (first) {
      cachedUpstreamModelId = first
    }
    return first
  }

  const requestWithModelFallback = async (
    creds: DeepSeekApiCredentials,
    urlPath: string,
    payload: Record<string, unknown>,
    explicitModelProvided: boolean,
    init?: {
      useAnthropicAuth?: boolean
      trimLeadingWhitespace?: boolean
      timeoutMs?: number
    },
  ): Promise<{ ok: true; data: unknown; status: number } | { ok: false; status: number; error: DeepSeekApiErrorPayload }> => {
    const firstRes = await requestJsonUpstream(creds, urlPath, {
      method: 'POST',
      body: payload,
      ...init,
    })
    if (
      firstRes.ok
      || explicitModelProvided
      || (firstRes.status !== 400 && firstRes.status !== 404)
      || !MODEL_NOT_EXIST_RE.test(firstRes.error.message)
    ) {
      return firstRes
    }
    const fallbackModel = await refreshUpstreamModelCache(creds)
    if (!fallbackModel || fallbackModel === payload.model) {
      return firstRes
    }
    const retryPayload: Record<string, unknown> = { ...payload, model: fallbackModel }
    return requestJsonUpstream(creds, urlPath, {
      method: 'POST',
      body: retryPayload,
      ...init,
    })
  }

  const BALANCE_CACHE_TTL_MS = 60_000
  let balanceCache: {
    readonly payload: Record<string, unknown>
    readonly cachedAt: number
    readonly lowBalanceAlert: boolean
  } | null = null

  const computeLowBalanceAlert = (isAvailable: boolean, balanceInfos: readonly unknown[]): boolean => {
    if (!isAvailable) return true
    for (const raw of balanceInfos) {
      if (!isPlainRecord(raw)) continue
      const currency = typeof raw.currency === 'string' ? raw.currency.trim().toUpperCase() : ''
      const total = Number(raw.total_balance)
      if (!Number.isFinite(total)) continue
      if (currency === 'CNY' && total < 5) return true
      if (currency === 'USD' && total < 1) return true
    }
    return false
  }

  const syncLowBalanceAlertFlag = (flag: boolean): void => {
    const st = shared.bridge.state as unknown as Record<string, unknown>
    st.lowBalanceAlert = flag
  }

  const handleBalance = async (url?: URL): Promise<Response> => {
    const forceRefresh = url?.searchParams.get('refresh') === '1' || url?.searchParams.get('refresh') === 'true'
    const now = Date.now()
    if (!forceRefresh && balanceCache !== null && now - balanceCache.cachedAt < BALANCE_CACHE_TTL_MS) {
      syncLowBalanceAlertFlag(balanceCache.lowBalanceAlert)
      return jsonResponse({
        ...balanceCache.payload,
        cached: true,
        cachedAt: balanceCache.cachedAt,
        lowBalanceAlert: balanceCache.lowBalanceAlert,
      })
    }
    const creds = await resolveDeepSeekCredentials(shared)
    const res = await requestJsonUpstream(creds, '/user/balance', { method: 'GET' })
    if (!res.ok) {
      if (balanceCache !== null) {
        syncLowBalanceAlertFlag(balanceCache.lowBalanceAlert)
        return jsonResponse({
          ...balanceCache.payload,
          cached: true,
          cachedAt: balanceCache.cachedAt,
          stale: true,
          lowBalanceAlert: balanceCache.lowBalanceAlert,
          warning: res.error.message,
        })
      }
      return jsonResponse({ ok: false, error: res.error, source: creds.source }, { status: res.status })
    }
    const data = isPlainRecord(res.data) ? res.data : {}
    const isAvailable = Boolean(data.is_available)
    const balanceInfos = Array.isArray(data.balance_infos) ? data.balance_infos : []
    const lowBalanceAlert = computeLowBalanceAlert(isAvailable, balanceInfos)
    const payload: Record<string, unknown> = {
      ok: true,
      available: isAvailable,
      is_available: isAvailable,
      balance_infos: balanceInfos,
      lowBalanceAlert,
      source: creds.source,
    }
    balanceCache = { payload, cachedAt: Date.now(), lowBalanceAlert }
    syncLowBalanceAlertFlag(lowBalanceAlert)
    return jsonResponse(payload)
  }

  const handleModels = async (): Promise<Response> => {
    const creds = await resolveDeepSeekCredentials(shared)
    const res = await requestJsonUpstream(creds, '/models', { method: 'GET' })
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    const data = isPlainRecord(res.data) && Array.isArray(res.data.data) ? res.data.data : []
    const firstId = isPlainRecord(data[0]) && typeof data[0].id === 'string' ? data[0].id.trim() : undefined
    if (firstId) cachedUpstreamModelId = firstId
    return jsonResponse({ ok: true, data, source: creds.source })
  }

  const handleFim = async (body: Record<string, unknown>): Promise<Response> => {
    const prompt = typeof body.prompt === 'string' ? body.prompt : ''
    if (!prompt) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(400, 'missing_prompt', 'FIM 补全需要提供非空的 prompt 字段。') },
        { status: 400 },
      )
    }
    const creds = await resolveDeepSeekCredentials(shared)
    const payload: Record<string, unknown> = {
      model: resolveDefaultModelId(body.model),
      prompt,
      ...(typeof body.suffix === 'string' ? { suffix: body.suffix } : {}),
      ...(typeof body.max_tokens === 'number' ? { max_tokens: body.max_tokens } : {}),
      ...(typeof body.temperature === 'number' ? { temperature: body.temperature } : {}),
      ...(typeof body.top_p === 'number' ? { top_p: body.top_p } : {}),
      ...(body.stop !== undefined ? { stop: body.stop } : {}),
    }
    const res = await requestWithModelFallback(creds, '/beta/completions', payload, hasExplicitModel(body))
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    const data = isPlainRecord(res.data) ? res.data : {}
    const choices = Array.isArray(data.choices) ? data.choices : []
    const first = isPlainRecord(choices[0]) ? choices[0] : {}
    const text = typeof first.text === 'string' ? first.text : ''
    return jsonResponse({
      ok: true,
      id: data.id,
      model: data.model ?? payload.model,
      text,
      choices,
      ...(isPlainRecord(data.usage) ? { usage: data.usage } : {}),
    })
  }

  const handlePrefix = async (body: Record<string, unknown>): Promise<Response> => {
    const rawMessages = Array.isArray(body.messages) ? body.messages.slice() : []
    const prefixText = typeof body.prefix === 'string' ? body.prefix : undefined
    const promptText = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    const messages = rawMessages.map(m => (isPlainRecord(m) ? { ...m } : m))
    const hadNoMessages = messages.length === 0
    if (hadNoMessages && promptText.length > 0) {
      messages.push({ role: 'user', content: promptText })
    }
    if (prefixText !== undefined) {
      messages.push({ role: 'assistant', content: prefixText, prefix: true })
    } else if (messages.length > 0) {
      const last = messages[messages.length - 1]
      if (isPlainRecord(last) && last.role === 'assistant') {
        last.prefix = true
      }
    }
    if (messages.length === 0) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(400, 'missing_messages', '前缀续写需要提供 messages 数组。') },
        { status: 400 },
      )
    }
    const creds = await resolveDeepSeekCredentials(shared)
    const payload: Record<string, unknown> = {
      ...body,
      model: resolveDefaultModelId(body.model),
      messages,
      stream: false,
    }
    delete payload.prefix
    if (hadNoMessages && promptText.length > 0) {
      delete payload.prompt
    }
    const res = await requestWithModelFallback(creds, '/beta/chat/completions', payload, hasExplicitModel(body))
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    return jsonResponse({ ok: true, ...(isPlainRecord(res.data) ? res.data : { data: res.data }) })
  }

  const handleJsonOutput = async (body: Record<string, unknown>): Promise<Response> => {
    const rawMessages = Array.isArray(body.messages) ? body.messages.map(m => (isPlainRecord(m) ? { ...m } : m)) : []
    const promptText = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    const hadNoMessages = rawMessages.length === 0
    const messages = hadNoMessages && promptText.length > 0
      ? [{ role: 'user', content: promptText }]
      : rawMessages
    if (messages.length === 0) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(400, 'missing_messages', 'JSON 结构化输出需要提供 messages 数组。') },
        { status: 400 },
      )
    }
    const hasJsonKeyword = messages.some(m => /json/iu.test(extractMessageText(m)))
    if (!hasJsonKeyword) {
      messages.unshift({ role: 'system', content: '请输出合法的 JSON 对象（valid JSON object）。' })
    }
    const creds = await resolveDeepSeekCredentials(shared)
    const payload: Record<string, unknown> = {
      ...body,
      model: resolveDefaultModelId(body.model),
      messages,
      response_format: { type: 'json_object' },
      stream: false,
    }
    if (hadNoMessages && promptText.length > 0) {
      delete payload.prompt
    }
    const res = await requestWithModelFallback(creds, '/chat/completions', payload, hasExplicitModel(body))
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    return jsonResponse({ ok: true, ...(isPlainRecord(res.data) ? res.data : { data: res.data }) })
  }

  const handleResponses = async (body: Record<string, unknown>): Promise<Response> => {
    const creds = await resolveDeepSeekCredentials(shared)
    const promptText = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    const payload: Record<string, unknown> = {
      ...body,
      model: resolveDefaultModelId(body.model),
    }
    if (payload.input === undefined && promptText.length > 0) {
      payload.input = promptText
      delete payload.prompt
    }
    const res = await requestWithModelFallback(creds, '/responses', payload, hasExplicitModel(body))
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    return jsonResponse({ ok: true, ...(isPlainRecord(res.data) ? res.data : { data: res.data }) })
  }

  const handleAnthropicMessages = async (body: Record<string, unknown>): Promise<Response> => {
    const creds = await resolveDeepSeekCredentials(shared)
    const promptText = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    const payload: Record<string, unknown> = {
      ...body,
      model: resolveDefaultModelId(body.model),
    }
    if (!Array.isArray(body.messages) && promptText.length > 0) {
      payload.messages = [{ role: 'user', content: promptText }]
      delete payload.prompt
    }
    if (typeof body.max_tokens !== 'number' || !Number.isFinite(body.max_tokens) || body.max_tokens <= 0) {
      payload.max_tokens = 512
    }
    const res = await requestWithModelFallback(creds, '/anthropic/v1/messages', payload, hasExplicitModel(body), {
      useAnthropicAuth: true,
    })
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    return jsonResponse({ ok: true, ...(isPlainRecord(res.data) ? res.data : { data: res.data }) })
  }

  const handleOcr = async (body: Record<string, unknown>): Promise<Response> => {
    const rawFilePath = typeof body.filePath === 'string' ? body.filePath : ''
    if (!rawFilePath.trim()) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(400, 'missing_file', 'OCR 需要提供有效的本地 filePath。') },
        { status: 400 },
      )
    }
    const absPath = expandLocalFilePath(rawFilePath, shared)
    if (!existsSync(absPath) || !statSync(absPath).isFile()) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(400, 'file_not_found', `未找到本地文件：${rawFilePath}`) },
        { status: 400 },
      )
    }
    const purpose = body.purpose === 'rich_layout_recognition' ? 'rich_layout_recognition' : 'text_recognition'
    const fileBytes = readFileSync(absPath)
    const mime = inferMimeFromPath(absPath, 'application/octet-stream')
    const form = new FormData()
    // Official DeepSeek streaming multipart requires `purpose` before `file`
    form.append('purpose', purpose)
    form.append('file', new Blob([fileBytes], { type: mime }), path.basename(absPath))

    const creds = await resolveDeepSeekCredentials(shared)
    const res = await requestJsonUpstream(creds, '/v1/tools/ocr', {
      method: 'POST',
      body: form,
      trimLeadingWhitespace: true,
      timeoutMs: 120_000,
    })
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    const data = isPlainRecord(res.data) ? res.data : {}
    const pages = Array.isArray(data.pages) ? data.pages : []
    const text = typeof data.text === 'string' && data.text.length > 0
      ? data.text
      : pages
          .map(p => (isPlainRecord(p) && typeof p.text === 'string' ? p.text : ''))
          .filter(Boolean)
          .join('\n\n')
    return jsonResponse({
      ok: true,
      ...(typeof data.id === 'string' ? { id: data.id } : {}),
      page_count: typeof data.page_count === 'number' ? data.page_count : pages.length,
      pages,
      text,
      ...(isPlainRecord(data.usage) ? { usage: data.usage } : {}),
    })
  }

  const handleTts = async (body: Record<string, unknown>): Promise<Response> => {
    const text = typeof body.text === 'string' ? body.text : ''
    if (!text.trim()) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(400, 'missing_text', '语音合成需要提供非空的 text 字段。') },
        { status: 400 },
      )
    }
    const voiceId = body.voice_id === 'tide' ? 'tide' : 'stella'
    const format = body.format === 'pcm' ? 'pcm' : 'wav'
    const filterMarkdown = body.filter_markdown !== false
    const creds = await resolveDeepSeekCredentials(shared)
    if (!creds.apiKey) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(401, 'missing_api_key', '未检测到有效的 DeepSeek API 密钥。') },
        { status: 401 },
      )
    }

    const fetchImpl = resolveFetchImpl(shared)
    try {
      const response = await fetchImpl(`${creds.baseUrl}/v1/tools/tts`, {
        method: 'POST',
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Authorization: `Bearer ${creds.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text, voice_id: voiceId, format, filter_markdown: filterMarkdown }),
        signal: AbortSignal.timeout(120_000),
      })
      if (!response.ok) {
        const errText = await response.text().catch(() => '')
        return jsonResponse(
          { ok: false, error: makeErrorPayload(response.status, `http_${String(response.status)}`, extractUpstreamErrorMessage(errText)) },
          { status: response.status },
        )
      }
      const audioBytes = new Uint8Array(await response.arrayBuffer())
      const defaultOut = `deepseek-tts-${Date.now()}.${format}`
      const outPath = typeof body.outPath === 'string' && body.outPath.trim().length > 0
        ? expandLocalFilePath(body.outPath, shared)
        : expandLocalFilePath(defaultOut, shared)
      mkdirSync(path.dirname(outPath), { recursive: true })
      writeFileSync(outPath, audioBytes)
      const mime = format === 'pcm' ? 'audio/pcm' : 'audio/wav'
      const mediaHash = safeTry(() => shared.media.registerBuffer(audioBytes, mime, outPath, path.basename(outPath)), undefined)
      return jsonResponse({
        ok: true,
        outPath,
        bytes: audioBytes.byteLength,
        voice_id: voiceId,
        format,
        ...(mediaHash ? { mediaUri: `media:${mediaHash}` } : {}),
      })
    } catch (err) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(undefined, 'network_error', `调用 TTS 接口失败：${redactSecrets(errorMessageText(err))}`) },
        { status: 502 },
      )
    }
  }

  const handleAsr = async (body: Record<string, unknown>): Promise<Response> => {
    const rawFilePath = typeof body.filePath === 'string' ? body.filePath : ''
    if (!rawFilePath.trim()) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(400, 'missing_file', '语音识别需要提供有效的本地音频 filePath。') },
        { status: 400 },
      )
    }
    const absPath = expandLocalFilePath(rawFilePath, shared)
    if (!existsSync(absPath) || !statSync(absPath).isFile()) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(400, 'file_not_found', `未找到音频文件：${rawFilePath}`) },
        { status: 400 },
      )
    }
    const st = statSync(absPath)
    if (st.size > MAX_ASR_BYTES) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(413, 'file_too_large', '音频文件大小超过 8 MiB 上限，请裁剪或压缩后再试。') },
        { status: 413 },
      )
    }
    const bytes = readFileSync(absPath)
    const mime = inferMimeFromPath(absPath, 'audio/wav')
    const form = new FormData()
    form.append('file', new Blob([bytes], { type: mime }), path.basename(absPath))

    const creds = await resolveDeepSeekCredentials(shared)
    const res = await requestJsonUpstream(creds, '/v1/tools/asr', {
      method: 'POST',
      body: form,
      timeoutMs: 120_000,
    })
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    const data = isPlainRecord(res.data) ? res.data : {}
    return jsonResponse({
      ok: true,
      text: typeof data.text === 'string' ? data.text : '',
      ...(typeof data.duration_ms === 'number' ? { duration_ms: data.duration_ms } : {}),
    })
  }

  const handleFilesList = async (): Promise<Response> => {
    const creds = await resolveDeepSeekCredentials(shared)
    const res = await requestJsonUpstream(creds, '/files', { method: 'GET' })
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    const data = isPlainRecord(res.data) && Array.isArray(res.data.data) ? res.data.data : []
    return jsonResponse({ ok: true, data })
  }

  const handleFileUpload = async (body: Record<string, unknown>): Promise<Response> => {
    const rawFilePath = typeof body.filePath === 'string' ? body.filePath : ''
    if (!rawFilePath.trim()) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(400, 'missing_file', '上传文件需要提供有效的本地 filePath。') },
        { status: 400 },
      )
    }
    const absPath = expandLocalFilePath(rawFilePath, shared)
    if (!existsSync(absPath) || !statSync(absPath).isFile()) {
      return jsonResponse(
        { ok: false, error: makeErrorPayload(400, 'file_not_found', `未找到本地文件：${rawFilePath}`) },
        { status: 400 },
      )
    }
    const purpose = normalizePurposeForFile(body.purpose)
    const expiresAfterSeconds = typeof body.expiresAfterSeconds === 'number' && Number.isFinite(body.expiresAfterSeconds) && body.expiresAfterSeconds > 0
      ? Math.floor(body.expiresAfterSeconds)
      : undefined
    const bytes = readFileSync(absPath)
    const mime = inferMimeFromPath(absPath, 'application/octet-stream')
    const form = new FormData()
    // Strict official streaming multipart field order: purpose -> expires_after -> file
    form.append('purpose', purpose)
    if (expiresAfterSeconds !== undefined) {
      form.append('expires_after[anchor]', 'created_at')
      form.append('expires_after[seconds]', String(expiresAfterSeconds))
    }
    form.append('file', new Blob([bytes], { type: mime }), path.basename(absPath))

    const creds = await resolveDeepSeekCredentials(shared)
    const res = await requestJsonUpstream(creds, '/files', {
      method: 'POST',
      body: form,
      timeoutMs: 120_000,
    })
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    return jsonResponse({
      ok: true,
      file: isPlainRecord(res.data) ? res.data : {},
    })
  }

  const handleFileDetail = async (fileId: string): Promise<Response> => {
    const creds = await resolveDeepSeekCredentials(shared)
    const res = await requestJsonUpstream(creds, `/files/${encodeURIComponent(fileId)}`, { method: 'GET' })
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    return jsonResponse({ ok: true, file: isPlainRecord(res.data) ? res.data : {} })
  }

  const handleFileDelete = async (fileId: string): Promise<Response> => {
    const creds = await resolveDeepSeekCredentials(shared)
    const res = await requestJsonUpstream(creds, `/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' })
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    const data = isPlainRecord(res.data) ? res.data : {}
    return jsonResponse({
      ok: true,
      id: typeof data.id === 'string' ? data.id : fileId,
      deleted: data.deleted !== false,
    })
  }

  const handleWebSearch = async (body: Record<string, unknown>): Promise<Response> => {
    const creds = await resolveDeepSeekCredentials(shared)
    const res = await requestJsonUpstream(creds, '/v1/tools/search', {
      method: 'POST',
      body,
      timeoutMs: 60_000,
    })
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    return jsonResponse({ ok: true, ...(isPlainRecord(res.data) ? res.data : { data: res.data }) })
  }

  const handleWebFetch = async (body: Record<string, unknown>): Promise<Response> => {
    const creds = await resolveDeepSeekCredentials(shared)
    const res = await requestJsonUpstream(creds, '/v1/tools/fetch', {
      method: 'POST',
      body,
      timeoutMs: 60_000,
    })
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, { status: res.status })
    return jsonResponse({ ok: true, ...(isPlainRecord(res.data) ? res.data : { data: res.data }) })
  }

  const handler: RouteHandler = async (url, request) => {
    const pathname = url.pathname
    if (!pathname.startsWith('/api/dsh/deepseek/')) return undefined
    const method = request.method.toUpperCase()

    if (method === 'GET' && pathname === '/api/dsh/deepseek/balance') return handleBalance(url)
    if (method === 'GET' && pathname === '/api/dsh/deepseek/models') return handleModels()
    if (method === 'POST' && pathname === '/api/dsh/deepseek/fim') return handleFim(await readJsonBody(request))
    if (method === 'POST' && pathname === '/api/dsh/deepseek/prefix') return handlePrefix(await readJsonBody(request))
    if (method === 'POST' && pathname === '/api/dsh/deepseek/json') return handleJsonOutput(await readJsonBody(request))
    if (method === 'POST' && pathname === '/api/dsh/deepseek/responses') return handleResponses(await readJsonBody(request))
    if (method === 'POST' && pathname === '/api/dsh/deepseek/messages') return handleAnthropicMessages(await readJsonBody(request))
    if (method === 'POST' && pathname === '/api/dsh/deepseek/ocr') return handleOcr(await readJsonBody(request))
    if (method === 'POST' && pathname === '/api/dsh/deepseek/tts') return handleTts(await readJsonBody(request))
    if (method === 'POST' && pathname === '/api/dsh/deepseek/asr') return handleAsr(await readJsonBody(request))
    if (pathname === '/api/dsh/deepseek/files') {
      if (method === 'GET') return handleFilesList()
      if (method === 'POST') return handleFileUpload(await readJsonBody(request))
    }
    const fileItemMatch = /^\/api\/dsh\/deepseek\/files\/([^/]+)$/u.exec(pathname)
    if (fileItemMatch !== null) {
      const fileId = decodeURIComponent(fileItemMatch[1]!)
      if (method === 'GET') return handleFileDetail(fileId)
      if (method === 'DELETE') return handleFileDelete(fileId)
    }
    if (method === 'POST' && pathname === '/api/dsh/deepseek/search') return handleWebSearch(await readJsonBody(request))
    if (method === 'POST' && pathname === '/api/dsh/deepseek/fetch') return handleWebFetch(await readJsonBody(request))

    return undefined
  }

  const attachDeepSeekTools = (): (() => void) => {
    const disposers: Array<() => void> = []
    const toolsSvc = resolveCtxService<{
      register?: (tool: Record<string, unknown>) => (() => void) | undefined
    }>(shared.ctx, 'tools')
    if (!toolsSvc || typeof toolsSvc.register !== 'function') {
      return () => {}
    }

    const safeRegister = (def: Record<string, unknown>): void => {
      safeTry(() => {
        const dispose = toolsSvc.register!(def)
        if (typeof dispose === 'function') disposers.push(dispose)
      }, undefined)
    }

    safeRegister({
      name: 'deepseek_balance',
      description: '查询当前 DeepSeek 官方 API 账户的可用状态与各币种余额明细。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args: unknown, value: unknown) => {
          const lines: string[] = []
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            const obj = value as Record<string, unknown>
            const data = (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
              ? obj.data
              : obj) as Record<string, unknown>
            if (typeof data.is_available === 'boolean') {
              lines.push(`账户状态：${data.is_available ? '可用' : '不可用'}`)
            }
            const infos = Array.isArray(data.balance_infos) ? data.balance_infos : []
            if (infos.length > 0) {
              for (const info of infos) {
                if (info && typeof info === 'object') {
                  const row = info as Record<string, unknown>
                  const currency = typeof row.currency === 'string' ? row.currency : '未记录'
                  const total = row.total_balance ?? '0'
                  const granted = row.granted_balance ?? '0'
                  const topped = row.topped_up_balance ?? '0'
                  lines.push(`币种 ${currency}：总余额 ${String(total)}（赠送 ${String(granted)}，充值 ${String(topped)}）`)
                }
              }
            } else {
              for (const [k, v] of Object.entries(data)) {
                if (k === 'is_available' || k === 'balance_infos') continue
                const valText = v === null || v === undefined ? '未记录' : (typeof v === 'object' ? '结构化明细' : String(v))
                lines.push(`${k}：${valText}`)
              }
            }
          }
          if (lines.length === 0) {
            lines.push(value === null || value === undefined ? '未返回余额信息' : String(value))
          }
          return [{ type: 'text', text: lines.join('\n') }]
        },
      },
      execute: async () => {
        const res = await handleBalance()
        return await res.json()
      },
    })

    return () => {
      while (disposers.length > 0) {
        safeTry(() => disposers.pop()?.(), undefined)
      }
    }
  }

  return { handler, attachDeepSeekTools }
}
