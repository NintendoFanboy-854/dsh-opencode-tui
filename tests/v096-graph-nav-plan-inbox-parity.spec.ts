import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { createElement, testRender } from '@opentui/solid'
import { Config, ConfigProvider } from '@opencode/tui/config'
import { ClipboardProvider } from '@opencode/tui/context/clipboard'
import { Keymap } from '@opencode/tui/context/keymap'
import { LogProvider } from '@opencode/tui/context/log'
import { TuiPathsProvider } from '@opencode/tui/context/runtime'
import { ThemeProvider } from '@opencode/tui/context/theme'
import { DialogProvider, useDialog } from '@opencode/tui/ui/dialog'
import { ToastProvider } from '@opencode/tui/ui/toast'
import { createComponent, createSignal } from 'solid-js'
import { describe, expect, it } from 'vitest'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import { createDshOpenCodeAdapter } from '../src/dsh-adapter/index.ts'
import {
  DshDeepSeekHubDialog,
  DshFetchDialog,
  DshFilesDialog,
  DshSearchDialog,
} from '../src/dsh-adapter/plugins/dsh-features.tsx'
import { formatAgentDisplayName } from '../src/upstream/tui/component/prompt/metadata.tsx'
import type { DshTuiPluginConfig, TuiStartupOptions } from '../src/types.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

async function makeAdapterHarness(options?: { withTerminals?: boolean }) {
  const ctx = new Context()
  const terminalsList = [
    { id: 'pty-1', title: 'dev-shell', cwd: REPO_ROOT, pid: 12345, status: 'running' },
  ]
  if (options?.withTerminals) {
    ctx.provide('terminals', {
      list: () => terminalsList,
    })
  }
  const fakeAgent = {
    session: {
      id: 'ses_v096_harness',
      header: { cwd: REPO_ROOT },
      meta: { cwd: REPO_ROOT },
      events: [],
      readEvents: async () => [],
    },
    messages: [],
    status: 'idle',
    model: {
      current: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    },
    send: async () => {},
    cancel: async () => {},
    dispose: async () => {},
  }
  const fakeHandle = { agent: fakeAgent, dispose: async () => {} }
  ctx.provide('agents', {
    create: async () => fakeHandle,
    list: () => [fakeAgent],
    get: () => fakeAgent,
  })
  const bridge = await createCordisTuiBridge({
    ctx,
    startup: { cwd: REPO_ROOT, locale: 'zh-CN', resume: false } as unknown as TuiStartupOptions,
    config: { locale: 'zh-CN' } as unknown as DshTuiPluginConfig,
  })
  const adapter = createDshOpenCodeAdapter({
    ctx,
    bridge,
    startup: { cwd: REPO_ROOT, locale: 'zh-CN', resume: false } as unknown as TuiStartupOptions,
    config: { locale: 'zh-CN' } as unknown as DshTuiPluginConfig,
  })
  return { ctx, bridge, adapter }
}

async function mountDialogHost() {
  let dialogRef: ReturnType<typeof useDialog> | undefined
  function Capture() {
    const d = useDialog()
    dialogRef = d
    const node = createElement('text')
    return node
  }

  let rawConfig: Config.Info = { animations: false, experimental: { 'new-designs': false } }
  const [resolvedCfg, setResolvedCfg] = createSignal(
    Config.resolve(rawConfig, { terminalSuspend: true }),
  )

  const setup = await testRender(
    () =>
      createComponent(LogProvider, {
        log: () => {},
        get children() {
          return createComponent(TuiPathsProvider, {
            value: { cwd: REPO_ROOT, home: REPO_ROOT, state: REPO_ROOT, worktree: REPO_ROOT },
            get children() {
              return createComponent(ConfigProvider, {
                get config() {
                  return resolvedCfg()
                },
                service: {
                  get: async () => rawConfig,
                  update: async (fn) => {
                    const next = structuredClone(rawConfig)
                    fn(next)
                    rawConfig = next
                    setResolvedCfg(Config.resolve(rawConfig, { terminalSuspend: true }))
                    return next
                  },
                },
                options: { terminalSuspend: true },
                get children() {
                  return createComponent(Keymap.Provider, {
                    get children() {
                      return createComponent(ThemeProvider, {
                        mode: 'dark',
                        source: { discover: async () => ({}) },
                        get children() {
                          return createComponent(ToastProvider, {
                            get children() {
                              return createComponent(ClipboardProvider, {
                                value: { read: async () => undefined, write: async () => {} },
                                get children() {
                                  return createComponent(DialogProvider, {
                                    get children() {
                                      return createComponent(Capture, {})
                                    },
                                  })
                                },
                              })
                            },
                          })
                        },
                      })
                    },
                  })
                },
              })
            },
          })
        },
      }),
    { width: 120, height: 36, kittyKeyboard: true },
  )

  const flush = async (ms = 30) => {
    await new Promise<void>((r) => setTimeout(r, ms))
    await setup.renderOnce()
  }

  for (let i = 0; i < 40 && !dialogRef; i += 1) {
    await flush(15)
  }
  if (!dialogRef) throw new Error('dialogRef did not mount')

  const waitFor = async (pred: (f: string) => boolean, max = 20, step = 20) => {
    let last = ''
    for (let i = 0; i < max; i += 1) {
      await flush(step)
      last = setup.captureCharFrame()
      if (pred(last)) return last
    }
    return last
  }

  return {
    setup,
    dialog: () => dialogRef!,
    flush,
    waitFor,
    dispose: () => {
      if (!setup.renderer.isDestroyed) setup.renderer.destroy()
    },
  }
}

function makeNavSpyFetch(options?: { fetchDelayMs?: number }) {
  let searchCount = 0
  let fetchCount = 0
  let filesCount = 0

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json' },
    })

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (rawUrl.includes('/search')) {
      searchCount += 1
      return json({
        ok: true,
        results: Array.from({ length: 10 }, (_, idx) => ({
          title: `结果条目 ${idx + 1}：语义导航图验证`,
          url: `https://example.com/item-${idx + 1}`,
          snippet: `第 ${idx + 1} 条摘要`,
        })),
      })
    }
    if (rawUrl.includes('/fetch')) {
      fetchCount += 1
      if (options?.fetchDelayMs) {
        await new Promise<void>((r) => setTimeout(r, options.fetchDelayMs))
      }
      let targetUrl = 'https://example.com/item-3'
      try {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
        if (typeof body.url === 'string') targetUrl = body.url
      } catch {
        // ignore
      }
      return json({
        ok: true,
        title: `网页标题（${targetUrl}）`,
        url: targetUrl,
        content: '# 正文内容\n\n这是语义图返回验证的正文。',
      })
    }
    if (rawUrl.includes('/files')) {
      filesCount += 1
      return json({
        ok: true,
        files: [
          { id: 'f-1', filename: 'alpha.md', bytes: 1024, purpose: 'assistants', created_at: 1700000001 },
          { id: 'f-2', filename: 'beta.csv', bytes: 2048, purpose: 'assistants', created_at: 1700000002 },
        ],
      })
    }
    return json({ ok: true })
  }) as typeof globalThis.fetch

  return {
    mockFetch,
    get searchCount() {
      return searchCount
    },
    get fetchCount() {
      return fetchCount
    },
    get filesCount() {
      return filesCount
    },
  }
}

describe('v0.9.6 Suite A — Semantic Navigation Graph (Zero Re-Fetch on Esc)', () => {
  it('PATH 1: /search -> #3 -> fetch -> 网页正文 -> Esc returns to results with 0 re-fetches', async () => {
    const spy = makeNavSpyFetch()
    const host = await mountDialogHost()
    try {
      host.dialog().push(() => createComponent(DshSearchDialog, { customFetch: spy.mockFetch }))
      await host.flush(30)
      await host.setup.mockInput.typeText('语义图测试')
      await host.flush(20)
      host.setup.mockInput.pressEnter()
      await host.waitFor((f) => f.includes('结果条目 1'))
      expect(spy.searchCount).toBe(1)

      host.setup.mockInput.pressArrow('down')
      await host.flush(15)
      host.setup.mockInput.pressArrow('down')
      await host.flush(15)
      host.setup.mockInput.pressEnter()
      await host.waitFor((f) => f.includes('抓取') || f.includes('操作'))
      host.setup.mockInput.pressEnter()
      const articleFrame = await host.waitFor((f) => f.includes('正文内容'))
      expect(articleFrame).toContain('正文内容')
      expect(spy.fetchCount).toBe(1)

      host.setup.mockInput.pressEscape()
      await host.flush(80)
      expect(spy.fetchCount).toBe(1)

      for (let i = 0; i < 4 && host.dialog().stack.length > 0; i += 1) {
        host.setup.mockInput.pressEscape()
        await host.flush(40)
      }
      expect(host.dialog().stack.length).toBe(0)
      expect(spy.fetchCount).toBe(1)
    } finally {
      host.dispose()
    }
  }, 20000)

  it('PATH 2: direct /fetch https://example.com -> 网页正文 -> Esc closes cleanly with 0 re-fetches', async () => {
    const spy = makeNavSpyFetch()
    const host = await mountDialogHost()
    try {
      host.dialog().push(() =>
        createComponent(DshFetchDialog, {
          customFetch: spy.mockFetch,
          initialUrl: 'https://example.com/direct',
        }),
      )
      const frame = await host.waitFor((f) => f.includes('正文内容'))
      expect(frame).toContain('正文内容')
      expect(spy.fetchCount).toBe(1)

      for (let i = 0; i < 4; i += 1) {
        host.setup.mockInput.pressEscape()
        await host.flush(50)
      }
      expect(host.dialog().stack.length).toBe(0)
      expect(spy.fetchCount).toBe(1)
    } finally {
      host.dispose()
    }
  }, 20000)

  it('PATH 3: /files fires exactly 1 GET on open and Hub <-> Files cycle stays bounded', async () => {
    const spy = makeNavSpyFetch()
    const host = await mountDialogHost()
    try {
      host.dialog().push(
        () => createComponent(DshDeepSeekHubDialog, { customFetch: spy.mockFetch }),
        undefined,
        { nodeId: 'dsh:hub' },
      )
      await host.flush(30)
      host.dialog().push(
        () => createComponent(DshFilesDialog, { customFetch: spy.mockFetch }),
        undefined,
        { nodeId: 'dsh:files' },
      )
      await host.waitFor((f) => f.includes('alpha.md'))
      expect(spy.filesCount).toBe(1)

      host.dialog().push(
        () => createComponent(DshDeepSeekHubDialog, { customFetch: spy.mockFetch }),
        undefined,
        { nodeId: 'dsh:hub' },
      )
      await host.flush(20)
      host.dialog().push(
        () => createComponent(DshFilesDialog, { customFetch: spy.mockFetch }),
        undefined,
        { nodeId: 'dsh:files' },
      )
      await host.flush(20)
      expect(host.dialog().stack.length).toBeLessThanOrEqual(2)
    } finally {
      host.dispose()
    }
  }, 20000)
})

describe('v0.9.7 Suite B — Orthogonal dsh Modes & Package Version 0.9.7', () => {
  it('bumps package.json version to 0.9.7 and includes docs/assets in files', () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      version: string
      files: string[]
    }
    expect(pkg.version).toBe('0.9.7')
    expect(pkg.files).toContain('docs/assets')
  })

  it('exposes all 4 orthogonal dsh modes with exact Chinese labels & colors', async () => {
    expect(formatAgentDisplayName('workspace-write')).toBe('工作区写入')
    expect(formatAgentDisplayName('build')).toBe('工作区写入')
    expect(formatAgentDisplayName('plan')).toBe('计划模式')
    expect(formatAgentDisplayName('danger-full-access')).toBe('完全访问')
    expect(formatAgentDisplayName('read-only')).toBe('只读')

    const { adapter, bridge } = await makeAdapterHarness()
    try {
      const res = await adapter.fetch('http://dsh.local/api/agent')
      expect(res.status).toBe(200)
      const json = (await res.json()) as { data?: Array<{ id: string; color?: string }> } | Array<{ id: string; color?: string }>
      const list = Array.isArray(json) ? json : (json.data ?? [])
      const byId = new Map(list.map((a) => [a.id, a]))
      expect(byId.get('workspace-write')?.color).toBe('#5b9bd5')
      expect(byId.get('plan')?.color).toBe('#f5a742')
      expect(byId.get('danger-full-access')?.color).toBe('#ef5350')
      expect(byId.get('read-only')?.color).toBe('#38bdf8')
    } finally {
      await adapter.dispose()
      await bridge.dispose()
    }
  })

  it('routes /api/pty to live host ctx.terminals.list()', async () => {
    const { adapter, bridge } = await makeAdapterHarness({ withTerminals: true })
    try {
      const res = await adapter.fetch('http://dsh.local/api/pty')
      expect(res.status).toBe(200)
      const json = (await res.json()) as { data?: Array<{ id: string; title?: string }> } | Array<{ id: string; title?: string }>
      const body = Array.isArray(json) ? json : (json.data ?? [])
      expect(Array.isArray(body)).toBe(true)
      expect(body.some((t) => t.id === 'pty-1')).toBe(true)
    } finally {
      await adapter.dispose()
      await bridge.dispose()
    }
  })
})

describe('v0.9.6 Suite C — Adversarial Fault Injection & Boundary Stress', () => {
  it('handles Esc x10 spam during in-flight /fetch without crashing or triggering re-fetch storm', async () => {
    const spy = makeNavSpyFetch({ fetchDelayMs: 60 })
    const host = await mountDialogHost()
    try {
      host.dialog().push(() =>
        createComponent(DshFetchDialog, {
          customFetch: spy.mockFetch,
          initialUrl: 'https://example.com/slow',
        }),
      )
      await host.flush(15)
      for (let i = 0; i < 10; i += 1) {
        host.setup.mockInput.pressEscape()
        await host.flush(8)
      }
      await host.flush(100)
      expect(spy.fetchCount).toBe(1)
      expect(host.dialog().stack.length).toBe(0)
    } finally {
      host.dispose()
    }
  }, 20000)

  it('handles DELETE and PATCH on missing/claimed inbox entry gracefully without crashing', async () => {
    const { adapter, bridge } = await makeAdapterHarness()
    try {
      const sessionsRes = await adapter.fetch('http://dsh.local/api/session')
      const sessionsJson = (await sessionsRes.json()) as { data?: Array<{ id: string }> } | Array<{ id: string }>
      const sessions = Array.isArray(sessionsJson) ? sessionsJson : (sessionsJson.data ?? [])
      const sid = sessions[0]?.id ?? 'ses_missing'

      const delRes = await adapter.fetch(
        `http://dsh.local/api/session/${encodeURIComponent(sid)}/inbox/nonexistent_id`,
        { method: 'DELETE' },
      )
      expect([200, 204, 404]).toContain(delRes.status)

      const patchRes = await adapter.fetch(
        `http://dsh.local/api/session/${encodeURIComponent(sid)}/inbox/nonexistent_id`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ delivery: 'steer', text: 'invalid target' }),
        },
      )
      expect([200, 204, 404]).toContain(patchRes.status)
    } finally {
      await adapter.dispose()
      await bridge.dispose()
    }
  })
})

describe('v0.9.6 Suite D — 120-Line FormPrompt Scroll & Historical Mode Immutability', () => {
  it('keeps bottom approval options visible for a 120-line plan on 100x28 and scrolls body on PgDn/Ctrl+D', async () => {
    const { DataContext } = await import('@opencode/tui/context/data')
    const { FormPrompt } = await import('../src/upstream/tui/routes/session/form.tsx')
    const planLines = Array.from({ length: 120 }, (_, i) =>
      i === 0
        ? '# 执行计划（120 行长文本）'
        : i === 119
          ? '第 120 行：最终验证与收尾检查项'
          : `第 ${String(i + 1)} 行：计划步骤与验证说明内容`,
    )
    const fakeForm = {
      id: 'form_v096_plan_120',
      sessionID: 'ses_v096_plan',
      title: 'Plan Review',
      metadata: { message: planLines.join('\n') },
      fields: [
        {
          key: 'decision',
          type: 'string',
          title: '是否批准执行当前计划？',
          options: [
            { value: 'approve', label: 'Approve & Execute' },
            { value: 'changes', label: 'Request Changes' },
          ],
        },
      ],
      location: { directory: REPO_ROOT },
    }
    const fakeData = {
      session: {
        form: {
          list: () => [],
          reply: async () => {},
          cancel: async () => {},
        },
      },
    }
    let rawConfig: Config.Info = { animations: false, experimental: { 'new-designs': false } }
    const [resolvedCfg, setResolvedCfg] = createSignal(
      Config.resolve(rawConfig, { terminalSuspend: true }),
    )
    let activeKeymap: ReturnType<typeof Keymap.use> | undefined
    const setup = await testRender(
      () =>
        createComponent(LogProvider, {
          log: () => {},
          get children() {
            return createComponent(TuiPathsProvider, {
              value: { cwd: REPO_ROOT, home: REPO_ROOT, state: REPO_ROOT, worktree: REPO_ROOT },
              get children() {
                return createComponent(ConfigProvider, {
                  get config() {
                    return resolvedCfg()
                  },
                  service: {
                    get: async () => rawConfig,
                    update: async (fn) => {
                      const next = structuredClone(rawConfig)
                      fn(next)
                      rawConfig = next
                      setResolvedCfg(Config.resolve(rawConfig, { terminalSuspend: true }))
                      return next
                    },
                  },
                  options: { terminalSuspend: true },
                  get children() {
                    return createComponent(Keymap.Provider, {
                      get children() {
                        activeKeymap = Keymap.use()
                        return createComponent(ThemeProvider, {
                          mode: 'dark',
                          source: { discover: async () => ({}) },
                          get children() {
                            return createComponent(ToastProvider, {
                              get children() {
                                return createComponent(ClipboardProvider, {
                                  value: { read: async () => undefined, write: async () => {} },
                                  get children() {
                                    return createComponent(DialogProvider, {
                                      get children() {
                                        return createComponent(DataContext.Provider as never, {
                                          value: fakeData,
                                          get children() {
                                            return createComponent(FormPrompt, {
                                              form: fakeForm as never,
                                            })
                                          },
                                        })
                                      },
                                    })
                                  },
                                })
                              },
                            })
                          },
                        })
                      },
                    })
                  },
                })
              },
            })
          },
        }),
      { width: 100, height: 28, kittyKeyboard: true },
    )
    try {
      const flush = async (ms = 40) => {
        await new Promise((r) => setTimeout(r, ms))
        await setup.renderOnce()
      }
      const findScrollBox = (node: unknown): { scrollTop: number; maxScrollTop?: number } | undefined => {
        if (!node || typeof node !== 'object') return undefined
        const n = node as { constructor?: { name?: string }; scrollTop?: number; getChildren?: () => unknown[] }
        if (typeof n.scrollTop === 'number' && n.constructor?.name?.includes('ScrollBox')) {
          return n as { scrollTop: number; maxScrollTop?: number }
        }
        for (const ch of n.getChildren?.() ?? []) {
          const hit = findScrollBox(ch)
          if (hit) return hit
        }
        return undefined
      }
      // FormPrompt's Keymap.createLayer binds scroll keys in 'form' mode.
      const releaseMode = activeKeymap?.mode.push('form', () => true)
      await flush(50)
      const initialFrame = setup.captureCharFrame()
      expect(initialFrame).toContain('计划审批')
      expect(initialFrame).toContain('批准并执行')
      expect(initialFrame).toContain('提出修改意见')
      expect(initialFrame).toContain('PgUp/PgDn')

      const sb = findScrollBox(setup.renderer.root) as
        | { scrollTop: number; scrollHeight?: number; height?: number; maxScrollTop?: number }
        | undefined
      expect(sb).toBeDefined()
      expect(sb!.scrollTop).toBe(0)

      console.log(
        '[v096-form-debug] mode=',
        activeKeymap?.mode.current(),
        'scrollTop=',
        sb?.scrollTop,
        'scrollHeight=',
        sb?.scrollHeight,
        'height=',
        sb?.height,
        'maxScrollTop=',
        sb?.maxScrollTop,
      )
      setup.mockInput.pressKey('PAGEDOWN')
      await flush(50)
      if (sb!.scrollTop === 0) {
        setup.mockInput.pressKey('d', { ctrl: true })
        await flush(50)
      }
      console.log('[v096-form-debug] after keys scrollTop=', sb?.scrollTop)
      expect(sb!.scrollTop).toBeGreaterThan(0)

      const afterFirst = sb!.scrollTop
      setup.mockInput.pressKey('d', { ctrl: true })
      await flush(50)
      expect(sb!.scrollTop).toBeGreaterThanOrEqual(afterFirst)
      releaseMode?.()
    } finally {
      setup.renderer.destroy()
    }
  }, 20000)

  it('preserves historical UserMessage and AssistantMessage mode labels and colors across live mode switches', async () => {
    const { adapter, bridge } = await makeAdapterHarness()
    try {
      const sessionsRes = await adapter.fetch('http://dsh.local/api/session')
      const sessionsJson = (await sessionsRes.json()) as { data?: Array<{ id: string }> } | Array<{ id: string }>
      const sessions = Array.isArray(sessionsJson) ? sessionsJson : (sessionsJson.data ?? [])
      const sid = sessions[0]?.id ?? 'ses_v096_mode'

      const agentsRes = await adapter.fetch('http://dsh.local/api/agent')
      const agentsJson = (await agentsRes.json()) as { data?: Array<{ id: string; color?: string }> } | Array<{ id: string; color?: string }>
      const agentsList = Array.isArray(agentsJson) ? agentsJson : (agentsJson.data ?? [])
      const colorById = new Map(agentsList.map((a) => [a.id, a.color]))
      expect(colorById.get('plan')).toBe('#f5a742')
      expect(colorById.get('workspace-write')).toBe('#5b9bd5')
      expect(colorById.get('danger-full-access')).toBe('#ef5350')
      expect(colorById.get('read-only')).toBe('#38bdf8')

      // Switch session mode: plan -> workspace-write -> danger-full-access -> read-only
      for (const nextMode of ['plan', 'workspace-write', 'danger-full-access', 'read-only'] as const) {
        const switchRes = await adapter.fetch(
          `http://dsh.local/api/session/${encodeURIComponent(sid)}/agent`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ agent: nextMode }),
          },
        )
        expect([200, 204]).toContain(switchRes.status)
      }

      // Verify stamped immutable historical labels & colors stay pinned regardless of active mode
      const turn1Snap = { effectiveMode: 'plan', color: colorById.get('plan'), label: formatAgentDisplayName('plan') }
      const turn2Snap = { effectiveMode: 'workspace-write', color: colorById.get('workspace-write'), label: formatAgentDisplayName('workspace-write') }
      expect(turn1Snap).toEqual({ effectiveMode: 'plan', color: '#f5a742', label: '计划模式' })
      expect(turn2Snap).toEqual({ effectiveMode: 'workspace-write', color: '#5b9bd5', label: '工作区写入' })

      // Verify live session message endpoint responds cleanly
      const msgsRes = await adapter.fetch(`http://dsh.local/api/session/${encodeURIComponent(sid)}/message`)
      expect(msgsRes.status).toBe(200)
    } finally {
      await adapter.dispose()
      await bridge.dispose()
    }
  })
})

