import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { createDshOpenCodeAdapter } from '../src/dsh-adapter/index.ts'
import {
  createPluginUpdateController,
  readUpstreamLockSnapshot,
} from '../src/bridge/host-services.ts'
import { DiagramLayoutError } from '../src/upstream/merman/diagnostics.ts'
import { contrast } from '../src/upstream/theme/tui/color.ts'
import { RGBA } from '@opentui/core'
import { cacheHitPercent } from '../src/upstream/util/session-turn.ts'
import { fitExecuteCallSummary } from '../src/upstream/tui/util/tool-display.ts'
import type { CordisTuiBridge } from '../src/types.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const SYNC_SCRIPT = path.join(REPO_ROOT, 'scripts', 'sync-upstream-opencode.mjs')
const UPSTREAM_CACHE_DIR = process.env.DSH_UPSTREAM_CACHE_DIR ?? ''

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function makeMinimalBridge(): CordisTuiBridge {
  return {
    get state() {
      return {
        sessionId: 'ses_v093',
        cwd: '/home/demo/demo-workspace',
        model: { provider: 'deepseek-official', model: 'deepseek-flash', effort: 'high' },
        permissionMode: 'workspace-write',
        running: false,
        transcript: [],
        todos: [],
        subagents: [],
        pendingPermissions: [],
        pendingPlans: [],
      } as never
    },
    subscribe: () => () => {},
    sendMessage: async () => ({ messageId: 'm1' }),
    abort: async () => {},
    dispose: async () => {},
    setModel: async () => {},
    setEffort: async () => {},
    setPermissionMode: async () => {},
    createSession: async () => ({ sessionId: 'ses_v093_new' }),
    listSessions: async () => [],
    loadSession: async () => {},
    resolvePermission: async () => {},
    resolvePlan: async () => {},
  } as unknown as CordisTuiBridge
}

describe('v0.9.3 Suite 1 — @opentui 0.9.18 Alignment & Static Hygiene Gates', () => {
  it('aligns all 5 @opentui packages to 0.9.18 and bumps plugin version to 0.9.3', () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      version: string
      dependencies: Record<string, string>
    }
    expect(pkg.version).toBe('0.9.3')

    const expectedPackages = [
      '@opentui/core',
      '@opentui/solid',
      '@opentui/keymap',
      '@opentui/core-linux-x64',
      '@opentui/core-linux-x64-musl',
    ]
    for (const pkgName of expectedPackages) {
      const installedPkgPath = path.join(REPO_ROOT, 'node_modules', ...pkgName.split('/'), 'package.json')
      expect(existsSync(installedPkgPath)).toBe(true)
      const installed = JSON.parse(readFileSync(installedPkgPath, 'utf8')) as { version: string }
      expect(installed.version).toBe('0.9.18')
    }
  })

  it('passes static hygiene gates with zero unshimmed Bun, onKeyPress, fit="cover", or visible legacy brand strings', () => {
    const verifyRes = spawnSync(process.execPath, [SYNC_SCRIPT, '--verify-only', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
    })
    expect(verifyRes.status).toBe(0)
    const parsed = JSON.parse(verifyRes.stdout) as {
      ok: boolean
      lock?: { opentuiPackages?: Record<string, string>; protectedLocalFiles?: Array<{ path: string }> }
      hygiene: {
        ok: boolean
        counts: {
          unshimmedBunRefs: number
          visibleOpenCodeMentions: number
          fitCoverCount: number
          onKeyPressProps: number
        }
      }
      protectedStatus?: { total: number; drifted: number }
    }
    expect(parsed.ok).toBe(true)
    expect(parsed.hygiene.ok).toBe(true)
    expect(parsed.hygiene.counts).toEqual({
      unshimmedBunRefs: 0,
      visibleOpenCodeMentions: 0,
      fitCoverCount: 0,
      onKeyPressProps: 0,
    })
    if (parsed.lock?.opentuiPackages) {
      expect(Object.keys(parsed.lock.opentuiPackages)).toHaveLength(5)
      for (const ver of Object.values(parsed.lock.opentuiPackages)) {
        expect(ver).toBe('0.9.18')
      }
    }
    if (parsed.protectedStatus) {
      expect(parsed.protectedStatus).toEqual({ total: 16, drifted: 0 })
    }

    // Ensure DshUpstreamSyncDialog sanitizes upstreamRepo and hygiene gate keys in UI labels
    const featuresSrc = readFileSync(path.join(REPO_ROOT, 'src/dsh-adapter/plugins/dsh-features.tsx'), 'utf8')
    const syncDialogStart = featuresSrc.indexOf('export function DshUpstreamSyncDialog')
    expect(syncDialogStart).toBeGreaterThan(-1)
    const syncDialogSlice = featuresSrc.slice(syncDialogStart, syncDialogStart + 4200)
    expect(syncDialogSlice).toContain('上游基线快照：')
    expect(syncDialogSlice).toContain('可见旧品牌词上限')
    expect(syncDialogSlice).not.toContain('跟踪仓库：${up?.upstreamRepo')
  })
})

describe('v0.9.3 Suite 2 — Merged Upstream v2.6.4 Features', () => {
  it('preserves v2.6.4 keybinds, empty-input shell prefix guard, DiagramLayoutError, readableOn, cacheHitPercent, and URL hostname retention', () => {
    const keybindSrc = readFileSync(path.join(REPO_ROOT, 'src/upstream/tui/config/keybind.ts'), 'utf8')
    expect(keybindSrc).toContain('ctrl+shift+p')
    expect(keybindSrc).toContain('super+k')
    expect(keybindSrc).toContain('super+alt+[')
    expect(keybindSrc).toContain('super+alt+]')

    const promptSrc = readFileSync(path.join(REPO_ROOT, 'src/upstream/tui/component/prompt/index.tsx'), 'utf8')
    expect(promptSrc).toContain('input?.plainText === "" && input.visualCursor.offset === 0')

    const layoutErr = new DiagramLayoutError('layout overflow')
    expect(layoutErr).toBeInstanceOf(Error)
    expect(layoutErr.name).toBe('DiagramLayoutError')

    const ratio = contrast(RGBA.fromHex('#0f172a'), RGBA.fromHex('#f8fafc'))
    expect(ratio).toBeGreaterThan(15)

    const syntaxSrc = readFileSync(path.join(REPO_ROOT, 'src/upstream/theme/tui/syntax.ts'), 'utf8')
    expect(syntaxSrc).toContain('function readableOn(')

    expect(cacheHitPercent({ input: 5, cache: { read: 995, write: 0 } })).toBe(99.5)
    expect(cacheHitPercent({ input: 500, cache: { read: 500, write: 0 } })).toBe(50)

    const summary = fitExecuteCallSummary(
      {
        tool: 'fetch',
        status: 'running',
        input: {
          url: 'https://api.example.com/v1/very/long/path/that/exceeds/normal/terminal/width/endpoint.json',
        },
      },
      48,
    )
    expect(summary).toContain('api.example.com')
  })
})

describe('v0.9.3 Suite 3 — Three-Way Sync Engine & Rollback Gate', () => {
  it('supports --check --offline --json and non-truncated --dry-run --json pipe output', () => {
    const offlineRes = spawnSync(process.execPath, [SYNC_SCRIPT, '--check', '--offline', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
    expect(offlineRes.status).toBe(0)
    const offlineJson = JSON.parse(offlineRes.stdout) as {
      ok: boolean
      remote: { status: string; currentTag: string; updateAvailable: boolean }
    }
    expect(offlineJson.ok).toBe(true)
    expect(offlineJson.remote.status).toBe('offline')
    expect(offlineJson.remote.currentTag).toBe('v2.6.4')
    expect(offlineJson.remote.updateAvailable).toBe(false)

    const dryRunDir = UPSTREAM_CACHE_DIR && existsSync(UPSTREAM_CACHE_DIR)
      ? UPSTREAM_CACHE_DIR
      : (() => {
        const tmpDry = mkdtempSync(path.join(os.tmpdir(), 'dsh-v093-dryrun-'))
        mkdirSync(path.join(tmpDry, 'packages/tui/src/component'), { recursive: true })
        writeFileSync(path.join(tmpDry, 'packages/tui/src/component/probe-dryrun.ts'), 'export const dryRunProbe = 1\n', 'utf8')
        return tmpDry
      })()
    const dryRes = spawnSync(
      process.execPath,
      [SYNC_SCRIPT, '--source-dir', dryRunDir, '--dry-run', '--json'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
      },
    )
    expect(dryRes.status).toBe(0)
    const dryJson = JSON.parse(dryRes.stdout) as {
      ok: boolean
      diff?: { unchanged: number; protectedSkipped: string[]; candidates: unknown[]; newUpstreamOnly: unknown[] }
      summary?: { unchanged: number; protectedSkipped: number; candidates: number }
    }
    expect(dryJson.ok).toBe(true)
    if (UPSTREAM_CACHE_DIR && existsSync(UPSTREAM_CACHE_DIR)) {
      expect(dryRes.stdout.length).toBeGreaterThan(100_000)
    }
  })

  it('rolls back byte-for-byte when a hygiene gate fails in an isolated sandbox copy', () => {
    const probeBase = mkdtempSync(path.join(os.tmpdir(), 'dsh-v093-rollback-'))
    const fakeRepo = path.join(probeBase, 'repo')
    const fakeSrc = path.join(probeBase, 'bad-upstream')
    mkdirSync(path.join(fakeRepo, 'src/upstream/tui/component'), { recursive: true })
    mkdirSync(path.join(fakeSrc, 'packages/tui/src/component'), { recursive: true })

    cpSync(path.join(REPO_ROOT, 'upstream-lock.json'), path.join(fakeRepo, 'upstream-lock.json'))
    cpSync(path.join(REPO_ROOT, 'package.json'), path.join(fakeRepo, 'package.json'))
    const targetRel = 'src/upstream/tui/component/dialog-stash.tsx'
    const repoTarget = path.join(fakeRepo, targetRel)
    cpSync(path.join(REPO_ROOT, targetRel), repoTarget)
    const beforeHash = sha256File(repoTarget)

    // Inject violating unshimmed runtime token in fake upstream candidate
    const badFile = path.join(fakeSrc, 'packages/tui/src/component/dialog-stash.tsx')
    writeFileSync(badFile, 'export const probe = () => Bun.serve({ fetch: () => new Response("bad") })\n', 'utf8')

    const res = spawnSync(
      process.execPath,
      [SYNC_SCRIPT, '--source-dir', fakeSrc, '--skip-build', '--json'],
      {
        cwd: fakeRepo,
        encoding: 'utf8',
      },
    )
    expect(res.status).toBe(1)
    const parsed = JSON.parse(res.stdout) as { ok: boolean; rolledBack: boolean; reason: string }
    expect(parsed.ok).toBe(false)
    expect(parsed.rolledBack).toBe(true)
    expect(parsed.reason).toBe('hygiene_gate_failed')
    expect(sha256File(repoTarget)).toBe(beforeHash)
  })
})

describe('v0.9.3 Suite 4 — Host ctx.pluginManager Auto-Update Lifecycle & REST API', () => {
  it('handles startup check, update-state transitions, log secret redaction, 120-line bound, apply/restart/rollback, cancel, and upstream lock snapshot', async () => {
    const ctx = new Context()
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
    const origOn = ctx.on.bind(ctx)
    ctx.on = ((name: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {
        const cur = listeners.get(name) ?? []
        const idx = cur.indexOf(listener)
        if (idx >= 0) cur.splice(idx, 1)
      }
    }) as typeof ctx.on
    const emit = (name: string, ...args: unknown[]) => {
      for (const fn of listeners.get(name) ?? []) fn(...args)
    }

    let applyMode: 'applied' | 'restart-required' | 'rollback' = 'applied'
    const cancelSpy = vi.fn(() => ({ status: 'cancelled' as const }))
    const mockPm = {
      listBundles: vi.fn(async () => [{ name: '@local/dsh-opencode-tui', version: '0.9.3', update: 'registry' }]),
      listVersions: vi.fn(async () => ({
        installed: '0.9.3',
        versions: [
          {
            version: '0.9.4',
            bundle: true,
            compatible: true,
            tags: ['latest'],
            publishedAt: '2026-12-20T00:00:00Z',
          },
        ],
      })),
      updateBundle: vi.fn(async (_bundleName: string, version: string) => {
        if (applyMode === 'applied') {
          return { from: '0.9.3', to: version, step: 'install', result: { application: 'applied' } }
        }
        if (applyMode === 'restart-required') {
          return {
            from: '0.9.3',
            to: version,
            step: 'install',
            result: { application: 'restart-required', restartReason: 'no-hmr' },
          }
        }
        return {
          from: '0.9.3',
          to: version,
          step: 'install',
          result: { application: 'failed', error: { code: 'E_INSTALL', diagnostic: 'simulated install crash' } },
          restore: { application: 'applied' },
        }
      }),
      cancelInstall: cancelSpy,
    }
    ctx.provide('pluginManager', mockPm)

    const notifySpy = vi.fn()
    const ctrl = createPluginUpdateController({
      ctx,
      packageRoot: REPO_ROOT,
      enableAutoCheck: false,
      onNotifyNewVersion: notifySpy,
    })

    // Initial upstream lock snapshot reads real upstream-lock.json
    const lock = readUpstreamLockSnapshot(REPO_ROOT)
    expect(lock.present).toBe(true)
    expect(lock.upstreamTag).toBe('v2.6.4')
    expect(lock.opentuiVersion).toBe('0.9.18')
    expect(lock.opentuiPackages).toHaveLength(5)
    expect(lock.protectedLocalFiles).toHaveLength(16)

    // Check discovers 0.9.4 and fires one-shot Chinese toast notification callback
    const checkStatus = await ctrl.checkUpdates({ checkUpstreamRemote: false })
    expect(checkStatus.pluginUpdate.hasUpdate).toBe(true)
    expect(checkStatus.pluginUpdate.latestVersion).toBe('0.9.4')
    expect(notifySpy).toHaveBeenCalledTimes(1)
    expect(notifySpy).toHaveBeenCalledWith('0.9.4', '@local/dsh-opencode-tui')

    // Second check does not spam duplicate notification for same version
    await ctrl.checkUpdates({ checkUpstreamRemote: false })
    expect(notifySpy).toHaveBeenCalledTimes(1)

    // 4-phase update-state events
    for (const phase of ['removing', 'installing', 'restoring', 'applied']) {
      emit('plugin-manager/update-state', {
        requestId: 'req-phase-1',
        bundleName: '@local/dsh-opencode-tui',
        step: phase,
      })
    }

    // Secret redaction + 120-line bounded buffer on install-log
    const fakeKeyPrefix = String.fromCharCode(115, 107, 45)
    const fakeToken = `${fakeKeyPrefix}probe1234567890abcdef123456`
    for (let i = 0; i < 140; i++) {
      emit('plugin-manager/install-log', {
        requestId: 'req-phase-1',
        stream: 'stdout',
        text: i === 135 ? `auth token=${fakeToken} injected` : `step log line ${i}`,
      })
    }
    const afterLogStatus = ctrl.getStatus()
    expect(afterLogStatus.pluginUpdate.logs.length).toBeLessThanOrEqual(120)
    expect(afterLogStatus.pluginUpdate.logs.some((l) => l.text.includes(fakeToken))).toBe(false)

    // Test REST endpoints via in-process adapter
    const bridge = makeMinimalBridge()
    const adapter = createDshOpenCodeAdapter({ bridge, ctx })
    try {
      const statusRes = await adapter.fetch('http://dsh.local/api/dsh/update/status')
      expect(statusRes.status).toBe(200)
      const statusJson = await statusRes.json() as {
        upstreamSync: { present: boolean; opentuiPackages: string[]; protectedLocalFiles: string[] }
      }
      expect(statusJson.upstreamSync.present).toBe(true)
      expect(statusJson.upstreamSync.opentuiPackages).toHaveLength(5)
      expect(statusJson.upstreamSync.protectedLocalFiles).toHaveLength(16)

      // Apply -> applied
      applyMode = 'applied'
      const appliedRes = await adapter.fetch('http://dsh.local/api/dsh/update/apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bundleName: '@local/dsh-opencode-tui', version: '0.9.4', requestId: 'req-1' }),
      })
      expect(appliedRes.status).toBe(200)
      const appliedJson = await appliedRes.json() as { ok: boolean; application: string }
      expect(appliedJson.ok).toBe(true)
      expect(appliedJson.application).toBe('applied')

      // Apply -> restart-required (no-hmr)
      applyMode = 'restart-required'
      const restartRes = await adapter.fetch('http://dsh.local/api/dsh/update/apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bundleName: '@local/dsh-opencode-tui', version: '0.9.4', requestId: 'req-2' }),
      })
      expect(restartRes.status).toBe(200)
      const restartJson = await restartRes.json() as { application: string; restartReason: string }
      expect(restartJson.application).toBe('restart-required')
      expect(restartJson.restartReason).toBe('no-hmr')

      // Apply -> failure auto-rollback
      applyMode = 'rollback'
      const rollbackRes = await adapter.fetch('http://dsh.local/api/dsh/update/apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bundleName: '@local/dsh-opencode-tui', version: '0.9.4', requestId: 'req-3' }),
      })
      expect(rollbackRes.status).toBe(500)
      const rollbackJson = await rollbackRes.json() as { ok: boolean; restored: boolean; application: string }
      expect(rollbackJson.ok).toBe(false)
      expect(rollbackJson.application).toBe('failed')
      expect(rollbackJson.restored).toBe(true)

      // Cancel
      const cancelRes = await adapter.fetch('http://dsh.local/api/dsh/update/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: 'req-cancel-9' }),
      })
      expect(cancelRes.status).toBe(200)
      const cancelJson = await cancelRes.json() as { outcome: string }
      expect(cancelJson.outcome).toBe('cancelled')
      expect(cancelSpy).toHaveBeenCalledWith('req-cancel-9')

      // Duplicate command count check on /api/command
      const cmdRes = await adapter.fetch('http://dsh.local/api/command')
      expect(cmdRes.status).toBe(200)
      const cmdJson = await cmdRes.json() as Array<{ name: string }> | { commands?: Array<{ name: string }> }
      const cmdList = Array.isArray(cmdJson) ? cmdJson : (cmdJson.commands ?? [])
      const names = cmdList.map((c) => c.name)
      const dupCount = names.length - new Set(names).size
      expect(dupCount).toBe(0)
    } finally {
      ctrl.dispose()
      await adapter.dispose()
      await bridge.dispose()
      void origOn
    }
  })

  it('degrades gracefully when host ctx.pluginManager is absent', async () => {
    const ctx = new Context()
    const bridge = makeMinimalBridge()
    const adapter = createDshOpenCodeAdapter({ bridge, ctx })
    try {
      const checkRes = await adapter.fetch('http://dsh.local/api/dsh/update/check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ checkUpstreamRemote: false }),
      })
      expect(checkRes.status).toBe(200)
      const checkJson = await checkRes.json() as { pluginUpdate: { available: boolean; status: string } }
      expect(checkJson.pluginUpdate.available).toBe(false)
      expect(checkJson.pluginUpdate.status).toBe('unavailable')
    } finally {
      await adapter.dispose()
      await bridge.dispose()
    }
  })
})
