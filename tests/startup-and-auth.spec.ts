import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentService from '@deepseek-ai/dsh-agent'
import AuthorizationService, { AuthorizationDeclinedError } from '@deepseek-ai/dsh-authorization'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { internals as cmdlineInternals, provideCmdline } from '@deepseek-ai/dsh-cmdline'
import {
  CredentialProvider,
  type CredentialInfo,
  type CredentialKey,
  type CredentialRecord,
  type CredentialRecordEntry,
  type CredentialRecordInfo,
  type CredentialRef,
  type ResolvedCredential,
} from '@deepseek-ai/dsh-credentials'
import { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import {
  SESSION_FORMAT_VERSION,
  SessionId,
  SessionSeq,
  type Session,
  type SessionEvent,
} from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import {
  encodeOsc52ClipboardSequence,
  relaySshOAuthCallback,
  validateAndBuildSshOAuthCallbackUrl,
} from '../src/bridge/host-services.ts'
import { apply, bootstrapTuiRuntime } from '../src/index.tsx'

const cleanups: Array<() => Promise<unknown>> = []

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    await fn?.()
  }
})

class InMemoryCordisCredentialProvider extends CredentialProvider {
  readonly refs = new Map<CredentialRef, string>()
  readonly records = new Map<CredentialKey, CredentialRecord>()

  constructor(ctx: Context) {
    super(ctx)
  }

  async resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    const val = this.refs.get(ref)
    return val !== undefined && val.length > 0 ? { value: val, source: 'store' } : undefined
  }

  async describe(ref: CredentialRef): Promise<CredentialInfo> {
    const val = this.refs.get(ref)
    const configured = val !== undefined && val.length > 0
    return {
      configured,
      writable: true,
      ...(configured ? { source: 'store', masked: 'sk-••••' } : {}),
    }
  }

  async set(ref: CredentialRef, value: string): Promise<void> {
    this.refs.set(ref, value)
    this.notifyUpdated(ref)
  }

  async unset(ref: CredentialRef): Promise<void> {
    this.refs.delete(ref)
    this.notifyUpdated(ref)
  }

  async readRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    return this.records.get(key)
  }

  async describeRecord(key: CredentialKey): Promise<CredentialRecordInfo> {
    const rec = this.records.get(key)
    return {
      configured: rec !== undefined,
      writable: true,
      ...(rec !== undefined ? { kind: rec.kind } : {}),
    }
  }

  async listRecords(): Promise<readonly CredentialRecordEntry[]> {
    return [...this.records.entries()].map(([key, rec]) => ({ key, kind: rec.kind }))
  }

  async modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    const current = this.records.get(key)
    const next = await mutate(current)
    if (next === undefined) {
      return current
    }
    this.records.set(key, next)
    this.notifyRecordUpdated(key)
    return next
  }

  async deleteRecord(key: CredentialKey): Promise<void> {
    this.records.delete(key)
    this.notifyRecordUpdated(key)
  }
}

function buildMinimalSession(id: string, cwd: string): Session {
  const sid = SessionId(id)
  const events: SessionEvent[] = []
  return {
    id: sid,
    header: {
      version: SESSION_FORMAT_VERSION,
      id: sid,
      createdAt: Date.now(),
      cwd,
      origin: 'user',
    },
    events: () => events,
    readEvents: async () => [...events],
    requestHeader: () => undefined,
    append: (event: Omit<SessionEvent, 'seq' | 'time'>) => {
      const seq = SessionSeq(events.length)
      const full = { ...event, seq, time: Date.now() } as SessionEvent
      events.push(full)
      return full
    },
  } as unknown as Session
}

function installMinimalBridgeAgentServices(
  ctx: Context,
  cwd: string,
  onInitDefaultModel?: () => void,
) {
  const sessionsById = new Map<string, Session>()
  const followups: UserMessage[] = []
  const steers: UserMessage[] = []
  const initDefaultModelSpy = vi.fn(async () => {
    onInitDefaultModel?.()
  })

  const createAgentObj = (session: Session) => {
    const agentCtx = new Context()
    let currentSel = { provider: '', model: '' }
    const agent = {
      id: session.id,
      session,
      ctx: agentCtx,
      status: 'idle' as 'idle' | 'running',
      model: {
        current: () =>
          currentSel.provider && currentSel.model ? currentSel : undefined,
        select: (sel: { provider: string; model: string }) => {
          currentSel = { provider: sel.provider, model: sel.model }
        },
      },
      followup: (msg: UserMessage) => {
        followups.push(msg)
      },
      steer: (msg: UserMessage) => {
        steers.push(msg)
      },
      cancel: () => {},
    }
    return { agent }
  }

  ctx.provide('sessions', {
    get: (id: string) => sessionsById.get(id),
    list: () => [...sessionsById.values()],
    flush: async () => true,
  })
  ctx.provide('agents', {
    create: async (opts: { sessionId?: string; meta?: { cwd?: string } }) => {
      const id = opts.sessionId ?? 'sess-auth-1'
      const session = buildMinimalSession(id, opts.meta?.cwd ?? cwd)
      sessionsById.set(id, session)
      const { agent } = createAgentObj(session)
      return { agent, dispose: async () => {} }
    },
    resume: async (opts: { resumeSessionId: string }) => {
      const session =
        sessionsById.get(opts.resumeSessionId) ??
        buildMinimalSession(opts.resumeSessionId, cwd)
      sessionsById.set(session.id, session)
      const { agent } = createAgentObj(session)
      return { agent, dispose: async () => {} }
    },
    get: () => undefined,
    list: () => [],
    turnBoundaryOf: () => ({
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 0,
    }),
  })
  ctx.provide('commands', {
    list: () => [],
    find: () => undefined,
    execute: async () => undefined,
  })
  ctx.provide('tools', {
    get: () => undefined,
    getAll: () => [],
  })
  ctx.provide('sessionProjections', {
    getProjections: () => ({ asOfSeq: -1, values: {}, meta: {} }),
    summaryKeys: () => new Set(),
    onChanged: () => () => {},
    onEventChanged: () => () => {},
  })
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-chat' }),
    saveSelection: async () => {},
  })
  ctx.provide('modelController', {
    initializeDefaultModel: initDefaultModelSpy,
  })

  return { followups, steers, initDefaultModelSpy }
}

async function createRealCordisAccountStack(cwd = '/workspace/real-cordis-auth') {
  const initPayloads: Array<Record<string, string>> = []
  const exchangePayloads: Array<Record<string, string>> = []
  let logoutCount = 0
  let platformOrigin = ''

  const handlePlatformRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.url === '/auth-api/v0/users/logout') {
      logoutCount += 1
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: null } }))
      return
    }

    if (req.method === 'GET') {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/auth-api/v0/users/current') {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              biz_code: 0,
              biz_data: {
                id: 'real-cordis-user-1',
                email: 't***@example.invalid',
                mobile: '138****5678',
                id_profile: { name: 'Real Cordis Account', picture: null },
              },
            },
          }),
        )
        return
      }
      if (req.url === '/api/v0/users/get_user_summary') {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              biz_code: 0,
              biz_data: {
                normal_wallets: [
                  { currency: 'CNY', balance: '128.50', token_estimation: '0' },
                  { currency: 'USD', balance: '6.78', token_estimation: '0' },
                ],
                bonus_wallets: [{ currency: 'CNY', balance: '10.00' }],
              },
            },
          }),
        )
        return
      }
      if (req.url === '/api/v0/users/notifications/list') {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              biz_code: 0,
              biz_data: {
                next_poll_after: 300,
                notifications: [],
              },
            },
          }),
        )
        return
      }
      res.writeHead(404).end()
      return
    }

    req.setEncoding('utf8')
    let text = ''
    for await (const chunk of req) {
      text += String(chunk)
    }
    const body = (text.length > 0 ? JSON.parse(text) : {}) as Record<string, string>

    if (req.url?.endsWith('auth_cancel')) {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_msg: '', biz_data: null } }))
      return
    }

    if (req.url?.endsWith('auth_init')) {
      initPayloads.push(body)
      const attemptNum = initPayloads.length
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          code: 0,
          data: {
            biz_code: 0,
            biz_msg: '',
            biz_data: {
              authorize_url: `${platformOrigin}/dsh/authorize?authorize_id=real-att-${String(attemptNum)}`,
              expires_in: 600,
              authorize_id: `real-att-${String(attemptNum)}`,
            },
          },
        }),
      )
      return
    }

    if (req.url?.endsWith('auth_exchange')) {
      const latestInit = initPayloads[initPayloads.length - 1]
      expect(latestInit).toBeDefined()
      expect(body.redirect_uri).toBe(latestInit?.redirect_uri)
      const computedChallenge = createHash('sha256')
        .update(body.code_verifier ?? '')
        .digest('base64url')
      expect(computedChallenge).toBe(latestInit?.code_challenge)
      exchangePayloads.push(body)
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          code: 0,
          data: {
            biz_code: 0,
            biz_msg: '',
            biz_data: {
              user: null,
              token: `dsh_real_grant_${String(exchangePayloads.length)}`,
              authorized_url: `${platformOrigin}/dsh/authorized?result=ok&locale=zh_CN`,
            },
          },
        }),
      )
      return
    }

    res.writeHead(404).end()
  }

  const platformServer = http.createServer((req, res) => {
    void handlePlatformRequest(req, res).catch(() => {
      res.writeHead(500).end()
    })
  })
  await new Promise<void>((resolve) => platformServer.listen(0, '127.0.0.1', resolve))
  const address = platformServer.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind mock Platform server')
  }
  platformOrigin = `http://127.0.0.1:${String(address.port)}`
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        platformServer.close(() => resolve())
        platformServer.closeAllConnections()
      }),
  )

  const ctx = new Context()
  const agentHooks = installMinimalBridgeAgentServices(ctx, cwd)

  let webServerRequests = 0
  ctx.on('webserver/request', async (_req, _res, next) => {
    webServerRequests += 1
    await next()
  })

  const web = ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await web
  const connection = ctx.plugin(Connection)
  await connection.await()
  const credentials = ctx.plugin(InMemoryCordisCredentialProvider)
  await credentials
  const authorization = ctx.plugin(AuthorizationService)
  await authorization
  const accountProvider = ctx.plugin(DeepSeekAccount, {
    platformOrigin,
    harnessOrigin: platformOrigin,
    inferenceOrigin: 'https://api.deepseek.com',
    allowLoopbackHttp: true,
    logoutRetryDelayMs: 1,
  })
  await accountProvider

  cleanups.push(async () => {
    await accountProvider.dispose()
    await authorization.dispose()
    await connection.dispose()
    await credentials.dispose()
    await web.dispose()
  })

  return {
    ctx,
    platformOrigin,
    webServerOrigin: ctx.webServer.getOrigin(),
    webServerPort: ctx.webServer.port!,
    initPayloads,
    exchangePayloads,
    getLogoutCount: () => logoutCount,
    getWebServerRequests: () => webServerRequests,
    resetWebServerRequests: () => {
      webServerRequests = 0
    },
    ...agentHooks,
  }
}

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise<void>((resolve) => setTimeout(resolve, 15))
  }
  throw new Error('Timed out waiting for async account state transition')
}

function sendTunnelledLoopbackGet(params: {
  port: number
  pathWithQuery: string
  hostHeader: string
}): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const req = http.request(
      {
        protocol: 'http:',
        hostname: '127.0.0.1',
        port: params.port,
        method: 'GET',
        path: params.pathWithQuery,
        headers: {
          Host: params.hostHeader,
          Connection: 'close',
        },
      },
      (res) => {
        const code = res.statusCode ?? 0
        res.resume()
        res.once('end', () => resolve(code))
      },
    )
    req.once('error', reject)
    req.end()
  })
}

function buildAuthTestContext(options: {
  cwd: string
  webServerOrigin?: string
  initialAccountStatus?: 'signed-out' | 'credential-stored'
  hasRunningAccountTasks?: () => boolean
  onSignIn?: () => void
  onSignOut?: () => void
  onInitDefaultModel?: () => void
}) {
  const ctx = new Context()
  const credentialStore = new Map<string, string>()
  let accountStatus: 'signed-out' | 'credential-stored' =
    options.initialAccountStatus ?? 'signed-out'
  let activeAttempt: {
    id: string
    phase: 'waiting-browser' | 'succeeded' | 'cancelled'
    authorizeUrl?: string
  } | null = null

  installMinimalBridgeAgentServices(ctx, options.cwd, options.onInitDefaultModel)

  if (options.webServerOrigin) {
    ctx.provide('webServer', {
      getOrigin: () => options.webServerOrigin!,
    })
  }

  ctx.provide('deepseekAccount', {
    getState: async () => ({
      status: accountStatus,
      attempt: activeAttempt,
      links: {
        usageUrl: 'https://platform.deepseek.com/usage',
        topUpUrl: 'https://platform.deepseek.com/top_up',
      },
    }),
    getProfile: async () => ({
      status: 'ready',
      value: { id: 'u-1', name: 'Alice', contact: 'alice@example.com' },
    }),
    getBalance: async () => ({
      status: 'ready',
      value: [{ currency: 'CNY', balance: '42.50' }],
      bonusWallets: [],
    }),
    getNotifications: async () => ({ notifications: [] }),
    startSignIn: vi.fn(async (_client: unknown, origin: string) => {
      activeAttempt = {
        id: 'attempt-1',
        phase: 'waiting-browser',
        authorizeUrl: `${origin}/oauth/start`,
      }
      options.onSignIn?.()
    }),
    cancelSignIn: vi.fn(async () => {
      activeAttempt = null
    }),
    signOut: vi.fn(async () => {
      accountStatus = 'signed-out'
      activeAttempt = null
      options.onSignOut?.()
    }),
    hasRunningAccountTasks: () => options.hasRunningAccountTasks?.() ?? false,
  })

  ctx.provide('credentials', {
    describe: async (ref: string) => {
      const val = credentialStore.get(ref)
      return {
        configured: val !== undefined,
        writable: true,
        source: val !== undefined ? 'store' : undefined,
        masked: val !== undefined ? 'sk-••••' : undefined,
      }
    },
    set: async (ref: string, value: string) => {
      credentialStore.set(ref, value)
    },
    unset: async (ref: string) => {
      credentialStore.delete(ref)
    },
  })

  return {
    ctx,
    credentialStore,
    markSignedIn: () => {
      accountStatus = 'credential-stored'
      activeAttempt = { id: 'attempt-1', phase: 'succeeded' }
    },
  }
}

describe('startup race elimination, keyless cold launch, and non-TTY guard', () => {
  it('awaits loader.await() before Agent creation when setFactory runs 40ms asynchronously and launches keyless with 0 modals', async () => {
    const ctx = new Context()
    let factoryRegistered = false
    const createSpy = vi.fn(async (opts: { sessionId?: string; meta?: { cwd?: string } }) => {
      if (!factoryRegistered) {
        throw new Error('no agent factory registered')
      }
      const session = buildMinimalSession(
        opts.sessionId ?? 'sess-race-1',
        opts.meta?.cwd ?? '/workspace/keyless',
      )
      return {
        agent: {
          id: session.id,
          session,
          ctx: new Context(),
          status: 'idle' as const,
          model: { current: () => undefined, select: () => {} },
          followup: () => {},
          steer: () => {},
          cancel: () => {},
        },
        dispose: async () => {},
      }
    })

    let resolveLoader!: () => void
    const loaderReady = new Promise<void>((resolve) => {
      resolveLoader = resolve
    })
    const timer = setTimeout(() => {
      factoryRegistered = true
      resolveLoader()
    }, 40)

    ctx.provide('loader', {
      await: () => loaderReady,
    })
    ctx.provide('agents', {
      create: createSpy,
      resume: vi.fn(),
      get: () => undefined,
      list: () => [],
      setFactory: () => {
        factoryRegistered = true
      },
      turnBoundaryOf: () => ({
        openTurnStartSeq: null,
        lastStepStartSeq: null,
        lastStepBoundary: null,
        lastTurn: 0,
      }),
    })
    ctx.provide('sessions', {
      get: () => undefined,
      list: () => [],
      flush: async () => true,
    })
    ctx.provide('commands', { list: () => [], find: () => undefined, execute: async () => undefined })
    ctx.provide('tools', { get: () => undefined, getAll: () => [] })
    ctx.provide('sessionProjections', {
      getProjections: () => ({ asOfSeq: -1, values: {}, meta: {} }),
      summaryKeys: () => new Set(),
      onChanged: () => () => {},
      onEventChanged: () => () => {},
    })
    ctx.provide('agentDefaultModel', {
      currentSelection: () => undefined,
      saveSelection: async () => {},
    })

    const origStdin = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    const origStdout = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })
    const origCmdStderr = cmdlineInternals.stderr.write
    cmdlineInternals.stderr.write = () => true
    const stderrChunks: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrChunks.push(String(chunk))
      return true
    })

    try {
      const appExitSpy = vi.fn()
      provideCmdline(ctx, {
        args: [],
        exit: appExitSpy,
        ready: { onReady: (fn) => { fn(); return () => {} } },
      })
      const ret = apply(ctx, { themeName: 'opencode' })
      expect(ret).toBeUndefined()
      expect(appExitSpy).toHaveBeenCalledWith(1)
      const diag = stderrChunks.join('')
      expect(diag.trim().split('\n').length).toBe(1)
      expect(diag).not.toContain('    at ')
    } finally {
      cmdlineInternals.stderr.write = origCmdStderr
      if (origStdin) Object.defineProperty(process.stdin, 'isTTY', origStdin)
      if (origStdout) Object.defineProperty(process.stdout, 'isTTY', origStdout)
    }

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const result = await bootstrapTuiRuntime({
        ctx,
        startup: { cwd: '/workspace/keyless', locale: 'zh-CN' },
      })
      clearTimeout(timer)
      expect(result).toBeDefined()
      expect(createSpy).toHaveBeenCalledTimes(1)
      expect(result?.bridge.state.activeDialog).toBe('none')
      expect(result?.bridge.state.account?.status).toBe('signed-out')
      expect(unhandled).toEqual([])
      await result?.bridge.dispose()
    } finally {
      clearTimeout(timer)
      process.off('unhandledRejection', onUnhandled)
    }

    expect(typeof AgentService).toBe('function')
  })
})

describe('Real Cordis DeepSeekAccount + WebServer + AuthorizationService end-to-end login integration', () => {
  it('Flow 1 (Local Browser-Launch Loopback): transitions to waiting-browser, auto-opens browser once with theme=dark, completes PKCE callback to credential-stored, and triggers post-sign-in model refresh + toast', async () => {
    vi.stubEnv('DSH_TUI_NO_BROWSER', '')
    const stack = await createRealCordisAccountStack('/workspace/local-login')
    const openedUrls: string[] = []
    const browserOpenerSpy = vi.fn((url: string) => {
      openedUrls.push(url)
      return true
    })

    const bridge = await createCordisTuiBridge({
      ctx: stack.ctx,
      startup: { cwd: '/workspace/local-login', theme: 'dark' },
      isSshSession: false,
      openExternalUrl: browserOpenerSpy,
    })
    cleanups.push(() => bridge.dispose())

    expect(bridge.state.account?.status).toBe('signed-out')
    expect(bridge.state.account?.webServerOrigin).toBe(stack.webServerOrigin)

    await bridge.startAccountSignIn?.()
    await waitForCondition(() => bridge.state.account?.attempt?.phase === 'waiting-browser')

    expect(browserOpenerSpy).toHaveBeenCalledTimes(1)
    const launchedUrl = openedUrls[0] ?? ''
    expect(launchedUrl).toContain(`${stack.platformOrigin}/dsh/authorize?authorize_id=real-att-1`)
    expect(new URL(launchedUrl).searchParams.get('theme')).toBe('dark')
    expect(bridge.state.account?.browserAutoOpened).toBe(true)

    ;(stack.ctx.emit as (ev: string) => void)('deepseek-account/changed')
    await new Promise<void>((r) => setTimeout(r, 30))
    expect(browserOpenerSpy).toHaveBeenCalledTimes(1)

    const init = stack.initPayloads[0]
    expect(init?.redirect_uri).toBe(`${stack.webServerOrigin}/oauth/callback`)

    const headers = {
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
    }
    const callbackResponse = await fetch(
      `${init!.redirect_uri}?code=local-pkce-code-01&state=${encodeURIComponent(init!.state!)}`,
      { headers, redirect: 'manual' },
    )
    expect(callbackResponse.status).toBe(302)
    expect(callbackResponse.headers.get('cache-control')).toBe('no-store')
    expect(stack.exchangePayloads.length).toBe(1)
    expect(stack.exchangePayloads[0]?.code).toBe('local-pkce-code-01')

    await waitForCondition(() => bridge.state.account?.status === 'credential-stored')
    expect((await stack.ctx.deepseekAccount.getState()).status).toBe('credential-stored')
    expect(bridge.state.account?.profile?.name).toBe('Real Cordis Account')
    expect(bridge.state.account?.wallets[0]).toEqual({ currency: 'CNY', balance: '128.50' })
    expect(stack.initDefaultModelSpy).toHaveBeenCalled()
    expect(bridge.state.activeToast?.message).toBe('DeepSeek 账号登录成功')
  })

  it('Flow 2 (SSH Mode A — ssh -L Custom Forwarded Origin/Port): passes custom forwarded origin to DeepSeekAccount, computes sshTunnelCommand, and completes credential-stored on tunnelled Host-matched callback', async () => {
    vi.stubEnv('USER', 'spark')
    vi.stubEnv('SSH_CONNECTION', '192.0.2.10 54111 198.51.100.42 22')

    const stack = await createRealCordisAccountStack('/workspace/ssh-mode-a')
    const browserOpenerSpy = vi.fn()

    const bridge = await createCordisTuiBridge({
      ctx: stack.ctx,
      startup: { cwd: '/workspace/ssh-mode-a' },
      isSshSession: true,
      openExternalUrl: browserOpenerSpy,
    })
    cleanups.push(() => bridge.dispose())

    bridge.setCustomCallbackOrigin?.('18923')
    expect(bridge.state.account?.customCallbackOrigin).toBe('http://127.0.0.1:18923')
    expect(bridge.state.account?.sshTunnelCommand).toBe(
      `ssh -L 18923:127.0.0.1:${String(stack.webServerPort)} spark@198.51.100.42`,
    )

    bridge.setCustomCallbackOrigin?.('http://localhost:18923')
    expect(bridge.state.account?.customCallbackOrigin).toBe('http://localhost:18923')
    expect(bridge.state.account?.callbackOrigin).toBe('http://localhost:18923')
    expect(bridge.state.account?.sshTunnelCommand).toBe(
      `ssh -L 18923:127.0.0.1:${String(stack.webServerPort)} spark@198.51.100.42`,
    )

    await bridge.startAccountSignIn?.()
    await waitForCondition(() => bridge.state.account?.attempt?.phase === 'waiting-browser')

    expect(browserOpenerSpy).not.toHaveBeenCalled()
    const init = stack.initPayloads[0]
    expect(init?.redirect_uri).toBe('http://localhost:18923/oauth/callback')

    const untrustedStatus = await sendTunnelledLoopbackGet({
      port: stack.webServerPort,
      pathWithQuery: `/oauth/callback?code=ssh-tunnel-code-99&state=${encodeURIComponent(init!.state!)}`,
      hostHeader: 'untrusted.invalid',
    })
    expect(untrustedStatus).toBe(404)
    expect(stack.exchangePayloads.length).toBe(0)

    const tunnelStatus = await sendTunnelledLoopbackGet({
      port: stack.webServerPort,
      pathWithQuery: `/oauth/callback?code=ssh-tunnel-code-99&state=${encodeURIComponent(init!.state!)}`,
      hostHeader: 'localhost:18923',
    })
    expect(tunnelStatus).toBe(302)

    await waitForCondition(() => bridge.state.account?.status === 'credential-stored')
    expect((await stack.ctx.deepseekAccount.getState()).status).toBe('credential-stored')
    expect(stack.exchangePayloads.length).toBe(1)
    expect(stack.exchangePayloads[0]?.redirect_uri).toBe('http://localhost:18923/oauth/callback')
    expect(stack.initDefaultModelSpy).toHaveBeenCalled()
    expect(bridge.state.activeToast?.message).toBe('DeepSeek 账号登录成功')
  })

  it('Flow 3 (SSH Mode B — Zero-Tunnel Callback Paste Relay + Direct Prompt Interception + OSC-52 Copy + SSRF Zero-Network Guard): completes login via modal paste and direct prompt paste with 0 transcript leakage', async () => {
    const stack = await createRealCordisAccountStack('/workspace/ssh-mode-b')
    const oscWrites: string[] = []

    const bridge = await createCordisTuiBridge({
      ctx: stack.ctx,
      startup: { cwd: '/workspace/ssh-mode-b' },
      isSshSession: true,
      writeOsc52: (seq) => oscWrites.push(seq),
    })
    cleanups.push(() => bridge.dispose())

    bridge.setCustomCallbackOrigin?.('http://localhost:18923')
    await bridge.startAccountSignIn?.()
    await waitForCondition(() => bridge.state.account?.attempt?.phase === 'waiting-browser')

    const authorizeUrl = bridge.state.account?.attempt?.authorizeUrl ?? ''
    expect(authorizeUrl).toContain(`${stack.platformOrigin}/dsh/authorize?authorize_id=real-att-1`)
    expect(new URL(authorizeUrl).searchParams.get('theme')).toBe('dark')

    // 3a. OSC-52 copy sequence verification (standard and tmux DCS passthrough)
    vi.stubEnv('TMUX', '')
    await bridge.copyToClipboard?.(authorizeUrl)
    expect(oscWrites.length).toBe(1)
    const expectedBase64 = Buffer.from(authorizeUrl, 'utf8').toString('base64')
    expect(oscWrites[0]).toBe(`\x1b]52;c;${expectedBase64}\x07`)

    const tmuxSeq = encodeOsc52ClipboardSequence(authorizeUrl, { TMUX: '/tmp/tmux-1000/default,42,0' })
    expect(tmuxSeq).toBe(`\x1bPtmux;\x1b\x1b]52;c;${expectedBase64}\x07\x1b\\`)

    // 3b. Negative SSRF vectors must perform 0 network requests and set persistent inline error
    const firstInit = stack.initPayloads[0]!
    const ssrfVectors = [
      `https://localhost:18923/oauth/callback?code=c1&state=${encodeURIComponent(firstInit.state!)}`,
      `http://evil.example:18923/oauth/callback?code=c1&state=${encodeURIComponent(firstInit.state!)}`,
      `http://admin:secret@localhost:18923/oauth/callback?code=c1&state=${encodeURIComponent(firstInit.state!)}`,
      `http://localhost:29999/oauth/callback?code=c1&state=${encodeURIComponent(firstInit.state!)}`,
      `http://127.0.0.1:${String(stack.webServerPort)}/oauth/callback?code=c1&state=${encodeURIComponent(firstInit.state!)}`,
      `http://localhost:18923/admin?code=c1&state=${encodeURIComponent(firstInit.state!)}`,
      `http://localhost:18923/oauth/callback/../secret?code=c1&state=${encodeURIComponent(firstInit.state!)}`,
      'http://localhost:18923/oauth/callback?code=only-code',
      'http://localhost:18923/oauth/callback?state=only-state',
      `http://localhost:18923/oauth/callback?code=c1&code=c2&state=${encodeURIComponent(firstInit.state!)}`,
      'http://localhost:18923/oauth/callback?code=c1&state=s1&state=s2',
    ]

    stack.resetWebServerRequests()
    const httpRequestSpy = vi.spyOn(http, 'request')
    for (const badVector of ssrfVectors) {
      bridge.clearInlineError?.('account')
      await bridge.submitSshOAuthCallback?.(badVector)
      expect(bridge.state.inlineErrors?.account).toBeTruthy()
    }
    expect(httpRequestSpy).not.toHaveBeenCalled()
    expect(stack.getWebServerRequests()).toBe(0)
    httpRequestSpy.mockRestore()

    // 3c. Valid zero-tunnel paste via submitSshOAuthCallback relays to 127.0.0.1:<wsPort> with Host: localhost:18923 -> 302 -> credential-stored
    const validModalPaste = `http://localhost:18923/oauth/callback?code=ssh-paste-code-mode-b1&state=${encodeURIComponent(firstInit.state!)}`
    await bridge.submitSshOAuthCallback?.(validModalPaste)
    await waitForCondition(() => bridge.state.account?.status === 'credential-stored')
    expect((await stack.ctx.deepseekAccount.getState()).status).toBe('credential-stored')
    expect(bridge.state.inlineErrors?.account).toBeUndefined()
    expect(stack.exchangePayloads.length).toBe(1)
    expect(stack.exchangePayloads[0]?.code).toBe('ssh-paste-code-mode-b1')

    // 3d. Sign out (waiting for background Platform revocation), start second SSH attempt, and paste callback URL directly into main prompt bridge.submitInput(...)
    await bridge.signOutAccount?.()
    await waitForCondition(() => bridge.state.account?.status === 'signed-out')
    await waitForCondition(() => stack.getLogoutCount() === 1)

    bridge.setCustomCallbackOrigin?.('http://localhost:18923')
    await bridge.startAccountSignIn?.()
    await waitForCondition(() => bridge.state.account?.attempt?.phase === 'waiting-browser')
    const secondInit = stack.initPayloads[1]!
    const directPromptCallback = `http://localhost:18923/oauth/callback?code=ssh-prompt-secret-b2&state=${encodeURIComponent(secondInit.state!)}`

    await bridge.submitInput(directPromptCallback)
    await waitForCondition(() => bridge.state.account?.status === 'credential-stored')
    expect((await stack.ctx.deepseekAccount.getState()).status).toBe('credential-stored')
    expect(stack.exchangePayloads.length).toBe(2)
    expect(stack.exchangePayloads[1]?.code).toBe('ssh-prompt-secret-b2')

    // Secret callback URL and code MUST NEVER enter transcript or LLM followup/steer calls
    expect(stack.followups.length).toBe(0)
    expect(stack.steers.length).toBe(0)
    expect(bridge.state.transcript.length).toBe(0)
  })
})

describe('DeepSeek Account sign-out busy guard and validator unit invariants', () => {
  it('guards sign-out during active account tasks and rejects standalone SSRF vectors cleanly', async () => {
    const trustedOrigin = 'http://127.0.0.1:43123'
    const fetchSpy = vi.fn<typeof fetch>()

    const maliciousUrls = [
      'https://127.0.0.1:43123/oauth/callback?code=a&state=b',
      'http://evil.example:43123/oauth/callback?code=a&state=b',
      'http://127.0.0.1:9999/oauth/callback?code=a&state=b',
      'http://user:pass@127.0.0.1:43123/oauth/callback?code=a&state=b',
      'http://127.0.0.1:43123/admin?code=a&state=b',
      'http://127.0.0.1:43123/oauth/callback',
      'http://127.0.0.1:43123/oauth/callback?code=only-code',
      'http://127.0.0.1:43123/oauth/callback/../secret?code=a&state=b',
      'http://127.0.0.1:43123/oauth/callback?code=a&code=b&state=s',
    ]

    for (const badUrl of maliciousUrls) {
      const checked = validateAndBuildSshOAuthCallbackUrl(badUrl, trustedOrigin)
      expect(checked.ok).toBe(false)
      const relayed = await relaySshOAuthCallback(badUrl, trustedOrigin, fetchSpy)
      expect(relayed.ok).toBe(false)
    }
    expect(fetchSpy).not.toHaveBeenCalled()

    let tasksBusy = true
    const signOutSpy = vi.fn()
    const fixture = buildAuthTestContext({
      cwd: '/workspace/signout-guard',
      webServerOrigin: trustedOrigin,
      initialAccountStatus: 'credential-stored',
      hasRunningAccountTasks: () => tasksBusy,
      onSignOut: signOutSpy,
    })
    const bridge = await createCordisTuiBridge({
      ctx: fixture.ctx,
      startup: { cwd: '/workspace/signout-guard' },
    })

    await bridge.signOutAccount?.()
    expect(signOutSpy).not.toHaveBeenCalled()
    expect(bridge.state.inlineErrors?.account).toBeTruthy()

    tasksBusy = false
    await bridge.signOutAccount?.()
    expect(signOutSpy).toHaveBeenCalledTimes(1)
    expect(bridge.state.account?.status).toBe('signed-out')

    await bridge.dispose()
  })
})

describe('multi-provider credentials, ctx.authorization OAuth, and secret non-echo', () => {
  it('validates and saves/deletes API keys, runs ctx.authorization flows, and never leaks secrets into transcript or /export', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-tui-auth-'))
    try {
      const fixture = buildAuthTestContext({
        cwd: tmpDir,
        webServerOrigin: 'http://127.0.0.1:44444',
      })

      let caughtCancelErr: unknown
      const authBeginSpy = vi.fn(
        async (opts: {
          key: string
          interaction: {
            notify: (n: { message: string; url?: string; code?: string }) => void
            prompt: (p: { kind: 'text' | 'secret' | 'select'; message: string }) => Promise<string>
          }
        }) => {
          opts.interaction.notify({
            message: 'Open verification page',
            url: 'https://auth.example.com/device',
            code: 'DEV-1234',
          })
          try {
            const secretAnswer = await opts.interaction.prompt({
              kind: 'secret',
              message: 'Paste device token',
            })
            expect(secretAnswer).toBe('tok-super-secret-8888')
            return { status: 'authorized' as const }
          } catch (err) {
            caughtCancelErr = err
            throw err
          }
        },
      )

      fixture.ctx.provide('authorization', {
        list: () => [
          {
            key: 'llm-pi-ai/openai',
            label: 'OpenAI OAuth',
            methods: [{ id: 'device', label: 'Device Code' }],
            inFlight: false,
          },
        ],
        begin: authBeginSpy,
        cancel: vi.fn(),
      })

      const bridge = await createCordisTuiBridge({
        ctx: fixture.ctx,
        startup: { cwd: tmpDir },
      })

      await bridge.saveApiKey?.('DEEPSEEK_API_KEY', 'sk-bad key with space')
      expect(bridge.state.inlineErrors?.apikey).toBeTruthy()
      expect(fixture.credentialStore.has('DEEPSEEK_API_KEY')).toBe(false)

      const rawSecretKey = 'sk-' + 'live-secret-key-9876543210'
      await bridge.saveApiKey?.('DEEPSEEK_API_KEY', rawSecretKey)
      expect(bridge.state.inlineErrors?.apikey).toBeUndefined()
      expect(fixture.credentialStore.get('DEEPSEEK_API_KEY')).toBe(rawSecretKey)

      const flowPromise = bridge.startAuthorizationFlow?.('llm-pi-ai/openai', 'device')
      await new Promise((r) => setTimeout(r, 15))
      expect(bridge.state.account?.activeAuthNotice?.url).toBe('https://auth.example.com/device')
      expect(bridge.state.account?.activeAuthNotice?.code).toBe('DEV-1234')
      expect(bridge.state.account?.activeAuthPrompt?.kind).toBe('secret')
      bridge.submitAuthorizationPrompt?.('tok-super-secret-8888')
      await flowPromise

      const cancelPromise = bridge.startAuthorizationFlow?.('llm-pi-ai/openai', 'device')
      await new Promise((r) => setTimeout(r, 15))
      await bridge.cancelAuthorizationFlow?.('llm-pi-ai/openai')
      await cancelPromise
      expect(caughtCancelErr).toBeInstanceOf(AuthorizationDeclinedError)

      const pastedCallback =
        'http://127.0.0.1:44444/oauth/callback?code=oauth-secret-code-xyz&state=st-999'
      await bridge.submitInput(pastedCallback)
      await bridge.submitInput(`Check token ${rawSecretKey} and tok-super-secret-8888`)

      const transcriptJoined = bridge.state.transcript
        .map((it) => (it.kind === 'user' || it.kind === 'system-notice' ? it.text : ''))
        .join('\n')
      expect(transcriptJoined).not.toContain(rawSecretKey)
      expect(transcriptJoined).not.toContain('tok-super-secret-8888')
      expect(transcriptJoined).not.toContain('oauth-secret-code-xyz')

      await bridge.submitInput('/export sanitized-export.md')
      const exported = await readFile(path.join(tmpDir, 'sanitized-export.md'), 'utf8')
      expect(exported).not.toContain(rawSecretKey)
      expect(exported).not.toContain('tok-super-secret-8888')
      expect(exported).not.toContain('oauth-secret-code-xyz')

      await bridge.deleteApiKey?.('DEEPSEEK_API_KEY')
      expect(fixture.credentialStore.has('DEEPSEEK_API_KEY')).toBe(false)

      expect(
        createUserMessage({ content: [{ type: 'text', text: 'ok' }], source: { kind: 'user' } })
          .content.length,
      ).toBe(1)

      await bridge.dispose()
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })
})
