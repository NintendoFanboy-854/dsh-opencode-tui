import { Buffer } from 'node:buffer'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import type {
  Agent,
  AgentCancelCause,
  AgentHandle,
  AgentStatus,
  AssistantStreamFrame,
  CreateAgentOptions,
  ModelSelection,
  ResumeAgentOptions,
  TurnBoundaryProjection,
} from '@deepseek-ai/dsh-agent'
import {
  boot,
  composeEntries,
  createRuntimeResolution,
  initProfile,
  loadOverlayPatches,
  loadProfileDirectory,
  PluginPackages,
  readProfilePatches,
  type ProfileContext,
} from '@deepseek-ai/dsh-app-boot'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import {
  SESSION_FORMAT_VERSION,
  SessionLogOffset,
  SessionSeq,
  type Session,
  type SessionEvent,
  type SessionHeader,
} from '@deepseek-ai/dsh-session'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { ScrollBoxRenderable, TextareaRenderable, type Renderable } from '@opentui/core'
import { createTestRenderer } from '@opentui/core/testing'
import { render } from '@opentui/solid'
import { createStore } from 'solid-js/store'
import { build as viteBuild } from 'vite'
import { expect, vi } from 'vitest'
import { DshOpenCodeApp } from '../../src/app.tsx'
import type { MountedUpstreamOpenCodeTui } from '../../src/dsh-adapter/index.ts'
import {
  DEFAULT_SIDEBAR_MIN_COLUMNS,
  extractContentBlocksText,
} from '../../src/bridge/adaptive-schema.ts'
import { createCordisTuiBridge } from '../../src/bridge/cordis-store.ts'
import { sanitizeChildShellEnvironment } from '../../src/bridge/host-services.ts'
import type {
  CordisTuiBridge,
  DshTuiPluginConfig,
  TerminalAdaptationState,
  TuiStartupOptions,
} from '../../src/types.ts'

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export function removeTempTreeSafely(targetDir: string): void {
  if (!fs.existsSync(targetDir)) return
  const restorePermissions = (currentPath: string): void => {
    try {
      const st = fs.lstatSync(currentPath)
      if (st.isDirectory() && !st.isSymbolicLink()) {
        fs.chmodSync(currentPath, 0o755)
        for (const entry of fs.readdirSync(currentPath)) {
          restorePermissions(path.join(currentPath, entry))
        }
      }
    } catch {
      // Best-effort permission restoration prior to recursive cleanup.
    }
  }
  restorePermissions(targetDir)
  fs.rmSync(targetDir, { recursive: true, force: true })
}

function makeAdaptation(columns: number, rows: number): TerminalAdaptationState {
  return {
    isInteractiveTty: true,
    isSshSession: false,
    columns,
    rows,
    layoutMode: columns >= DEFAULT_SIDEBAR_MIN_COLUMNS ? 'two-column' : 'single-column',
    sidebarMinColumns: DEFAULT_SIDEBAR_MIN_COLUMNS,
  }
}

function createMockBashTools(): readonly ToolDefinition[] {
  const bashTool: ToolDefinition = {
    name: 'bash',
    description: 'Execute shell command',
    parameters: { type: 'object', properties: { command: { type: 'string' } } },
    output: {
      schema: { type: 'object', properties: { output: { type: 'string' } } },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: async () => ({ output: 'ok' }),
    presentCall: (args: unknown) => ({
      card: 'terminal',
      title:
        args && typeof args === 'object' && 'command' in args && typeof args.command === 'string'
          ? args.command
          : 'bash',
      cwd: '/workspace/v071-probe',
    }),
    presentResult: (_args, result) => ({
      card: 'terminal',
      title: 'bash',
      output: extractContentBlocksText(result.content),
      exitCode: result.isError ? 1 : 0,
    }),
  }
  return [bashTool]
}

export async function createRealBridgeHarness(config?: DshTuiPluginConfig) {
  const ctx = new Context()
  const storedEvents: SessionEvent[] = []
  let nextSeq = 0
  let activeAgent: Agent | undefined
  let activeSession: Session | undefined

  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-reasoner' }),
    saveSelection: async () => {},
  })

  ctx.provide('sessions', {
    messageProjections: [],
    registerMessageProjection: () => async () => {},
    enter: () => () => {},
    announce: () => {},
    flush: async () => true,
    get: () => activeSession,
    list: () => (activeSession ? [activeSession] : []),
  })

  const instantiate = async (opts: CreateAgentOptions | ResumeAgentOptions): Promise<AgentHandle> => {
    const sessionId = 'sessionId' in opts ? opts.sessionId : opts.resumeSessionId
    const header: SessionHeader = Object.freeze({
      version: SESSION_FORMAT_VERSION,
      id: sessionId,
      createdAt: 1700000000000,
      cwd: '/workspace/v071-probe',
      isSeeded: false,
    })

    const session = {
      id: sessionId,
      header,
      inheritedEventCount: SessionLogOffset(0),
      firstLiveSeq: SessionLogOffset(0),
      firstLifecycleSeq: SessionLogOffset(0),
      get seq() {
        return SessionLogOffset(storedEvents.length)
      },
      currentBatchPublication: undefined,
      readEvents: async (fromSeq = 0, toSeq = storedEvents.length) =>
        Object.freeze(storedEvents.slice(fromSeq, toSeq)),
      snapshotEvents: (fromSeq = 0, toSeq = storedEvents.length) =>
        Object.freeze(storedEvents.slice(fromSeq, toSeq)),
      eventAt: (seq: number) => storedEvents[seq],
      ownEvents: () => [...storedEvents],
      isOwnSeq: () => true,
      requestHeader: () => undefined,
      requestContext: () => undefined,
      toolHistory: () => ({ tools: [], updates: [] }),
      deriveMessages: () => [],
      deriveEventMessage: () => null,
      surface: { nodes: [], contentGeneration: 0 },
    } as unknown as Session

    const agentFiber = await ctx.plugin({
      name: `v071-agent-${sessionId}`,
      apply() {},
    })

    let selectedModel: ModelSelection = { provider: 'deepseek', model: 'deepseek-reasoner' }
    let currentStatus: AgentStatus = 'idle'
    const cancelCauses: AgentCancelCause[] = []
    const followupMessages: UserMessage[] = []

    const agent = {
      id: sessionId,
      options: {},
      session,
      model: {
        current: () => ({ ...selectedModel }),
        select: (next: Readonly<ModelSelection>) => {
          selectedModel = { ...next }
        },
      },
      inbox: {
        nextTurn: [],
        nextStep: [],
        clear: vi.fn(),
        append: vi.fn(),
        prepend: vi.fn(),
        replace: vi.fn(() => false),
        remove: vi.fn(() => false),
        splice: vi.fn(() => []),
      },
      get status() {
        return currentStatus
      },
      set status(next: AgentStatus) {
        currentStatus = next
      },
      ctx: agentFiber.ctx,
      cancel: vi.fn((cause: AgentCancelCause) => {
        cancelCauses.push(cause)
      }),
      whenIdle: async () => {},
      runMaintenance: async <T>(task: (signal: AbortSignal) => Promise<T>) =>
        task(new AbortController().signal),
      send: vi.fn(),
      followup: vi.fn((msg: UserMessage) => {
        followupMessages.push(msg)
      }),
      steer: vi.fn(),
      inject: vi.fn(),
    } as unknown as Agent

    const setupRes = await opts.setup?.(agent.ctx, agent)
    if (setupRes && typeof setupRes === 'object' && 'commit' in setupRes) {
      setupRes.commit()
    }

    activeSession = session
    activeAgent = agent

    return {
      agent,
      dispose: async () => {
        await agentFiber.dispose()
      },
    }
  }

  ctx.provide('agents', {
    create: (opts: CreateAgentOptions) => instantiate(opts),
    resume: (opts: ResumeAgentOptions) => instantiate(opts),
    get: () => activeAgent,
    list: () => (activeAgent ? [activeAgent] : []),
    turnBoundaryOf: (): TurnBoundaryProjection => ({
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    }),
    withInitiator: <T>(_agent: Agent, op: () => T): T => op(),
    withoutInitiator: <T>(op: () => T): T => op(),
    currentInitiator: () => undefined,
  })

  ctx.provide('commands', {
    list: () => [{ name: 'compact', description: 'Compact history' }],
    find: () => undefined,
    execute: async () => undefined,
  })

  const tools = createMockBashTools()
  ctx.provide('tools', {
    get: (name: string) => tools.find((t) => t.name === name),
    getAll: () => [...tools],
  })

  ctx.provide('sessionProjections', {
    getProjections: () => ({ asOfSeq: -1 as const, values: { title: 'V071 Session' }, meta: {} }),
    summaryKeys: () => new Set<string>(),
    onChanged: () => () => {},
    onEventChanged: () => () => {},
  })

  ctx.provide('llm', {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    listModels: async () => [
      { provider: 'deepseek', id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
    ],
  })

  const bridge = await createCordisTuiBridge({
    ctx,
    startup: { cwd: '/workspace/v071-probe', locale: 'en-US' },
    config: { locale: 'en-US', ...config },
  })

  const emitSessionEvent = (
    eventWithoutSeq: Omit<SessionEvent, 'seq'> & { seq?: SessionSeq },
  ): SessionSeq => {
    const seq = eventWithoutSeq.seq ?? SessionSeq(nextSeq++)
    const ev = { ...eventWithoutSeq, seq } as SessionEvent
    storedEvents.push(ev)
    ;(ctx.emit as unknown as (name: string, s: Session, e: SessionEvent) => void)(
      'session/event',
      activeSession!,
      ev,
    )
    return seq
  }

  const emitStreamFrame = (frame: AssistantStreamFrame): void => {
    ;(
      activeAgent!.ctx.emit as unknown as (
        name: string,
        payload: { frame: AssistantStreamFrame },
      ) => void
    )('agent/assistant-stream', { frame })
  }

  const setAgentStatus = (status: AgentStatus): void => {
    ;(activeAgent as unknown as { status: AgentStatus }).status = status
    ;(activeAgent!.ctx.emit as unknown as (name: string, payload: { status: AgentStatus }) => void)(
      'agent/status',
      { status },
    )
  }

  return {
    ctx,
    bridge,
    emitSessionEvent,
    emitStreamFrame,
    setAgentStatus,
  }
}

export interface MountHeadlessAppOptions {
  readonly ctx?: Context
  readonly startup?: TuiStartupOptions
  readonly route?: 'session' | 'home'
}

export async function mountHeadlessApp(
  bridge: CordisTuiBridge,
  width = 100,
  height = 28,
  config?: DshTuiPluginConfig,
  options?: MountHeadlessAppOptions,
) {
  const onRequestQuit = vi.fn()
  const testSetup = await createTestRenderer({
    width,
    height,
    kittyKeyboard: true,
    useMouse: true,
    exitOnCtrlC: false,
  })
  const startup: TuiStartupOptions =
    options?.startup ??
    (options?.route === 'home'
      ? { cwd: bridge.state.cwd || '/workspace' }
      : {
          cwd: bridge.state.cwd || '/workspace',
          resumeSessionId: bridge.state.sessionId || 'default',
        })

  let mountedUpstream: MountedUpstreamOpenCodeTui | undefined
  let resolveReady!: (mounted: MountedUpstreamOpenCodeTui) => void
  const readyPromise = new Promise<MountedUpstreamOpenCodeTui>((resolve) => {
    resolveReady = resolve
  })

  await render(
    () =>
      DshOpenCodeApp({
        bridge,
        ctx: options?.ctx,
        startup,
        initialAdaptation: makeAdaptation(width, height),
        config,
        onRequestQuit,
        onReady: (mounted) => {
          mountedUpstream = mounted
          resolveReady(mounted)
        },
      }),
    testSetup.renderer,
  )
  await readyPromise

  const flush = async (waitMs = 20) => {
    await Promise.resolve()
    await new Promise<void>((r) => setTimeout(r, waitMs))
    await Promise.resolve()
    await testSetup.renderOnce()
    await new Promise<void>((r) => setImmediate(r))
    await testSetup.renderOnce()
  }
  await flush(35)
  const readyDeadline = Date.now() + 8000
  while (Date.now() < readyDeadline) {
    const hasExpectedSurface =
      options?.route === 'home'
        ? findAllRenderables(
            testSetup.renderer.root,
            (n): n is TextareaRenderable => n instanceof TextareaRenderable,
          ).length > 0
        : findAllRenderables(
            testSetup.renderer.root,
            (n): n is ScrollBoxRenderable => n instanceof ScrollBoxRenderable && n.screenX < 16,
          ).length > 0
    if (hasExpectedSurface) break
    await flush(20)
  }
  return {
    ...testSetup,
    mountedUpstream: mountedUpstream!,
    onRequestQuit,
    flush,
    dispose: async () => {
      if (mountedUpstream) {
        await mountedUpstream.dispose()
      }
      if (!testSetup.renderer.isDestroyed) {
        testSetup.renderer.destroy()
      }
      await bridge.dispose()
    },
  }
}

function findAllRenderables<T extends Renderable>(
  root: Renderable,
  pred: (node: Renderable) => node is T,
): T[] {
  const found: T[] = []
  const visit = (node: Renderable) => {
    if (pred(node)) found.push(node)
    for (const child of node.getChildren()) visit(child)
  }
  visit(root)
  return found
}

export function findTranscriptScrollBox(root: Renderable): ScrollBoxRenderable {
  const boxes = findAllRenderables(
    root,
    (n): n is ScrollBoxRenderable => n instanceof ScrollBoxRenderable,
  )
  expect(boxes.length).toBeGreaterThanOrEqual(1)
  return boxes.find((b) => b.screenX < 16) ?? boxes[0]!
}

export function findClickableRenderableByText(
  root: Renderable,
  needle: string,
): Renderable | undefined {
  let match: Renderable | undefined
  const visit = (node: Renderable) => {
    const anyNode = node as unknown as {
      plainText?: string
      _mouseListeners?: Record<string, unknown>
    }
    if (typeof anyNode.plainText === 'string' && anyNode.plainText.includes(needle)) {
      let clickable: Renderable | null = node
      while (clickable) {
        const listeners = (
          clickable as unknown as { _mouseListeners?: Record<string, unknown> }
        )._mouseListeners
        if (listeners && typeof listeners.up === 'function') {
          match = clickable
          return
        }
        clickable = clickable.parent
      }
    }
    for (const child of node.getChildren()) {
      if (match) return
      visit(child)
    }
  }
  visit(root)
  return match
}

export function findAllClickableRenderablesByText(
  root: Renderable,
  needle: string,
): Renderable[] {
  const results: Renderable[] = []
  const seen = new Set<Renderable>()
  const visit = (node: Renderable) => {
    const anyNode = node as unknown as {
      plainText?: string
      _mouseListeners?: Record<string, unknown>
    }
    if (typeof anyNode.plainText === 'string' && anyNode.plainText.includes(needle)) {
      let clickable: Renderable | null = node
      while (clickable) {
        const listeners = (
          clickable as unknown as { _mouseListeners?: Record<string, unknown> }
        )._mouseListeners
        if (listeners && typeof listeners.up === 'function') {
          if (!seen.has(clickable)) {
            seen.add(clickable)
            results.push(clickable)
          }
          break
        }
        clickable = clickable.parent
      }
    }
    for (const child of node.getChildren()) {
      visit(child)
    }
  }
  visit(root)
  return results
}

export function clickRenderable(node: Renderable | undefined): void {
  expect(node).toBeDefined()
  const upFn = (node as unknown as { _mouseListeners?: { up?: (e: unknown) => void } })
    ._mouseListeners?.up
  expect(typeof upFn).toBe('function')
  upFn!({ button: 0, stopPropagation: () => {}, preventDefault: () => {} })
}

export interface PtyRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly bottom?: number
}

export interface PtyInspectSnapshot {
  readonly isTTY: boolean
  readonly rendererWidth: number
  readonly rendererHeight: number
  readonly scrollTop: number
  readonly scrollHeight: number
  readonly viewportHeight: number
  readonly maxScrollTop: number
  readonly stickyScroll: boolean
  readonly transcriptRect: PtyRect | null
  readonly promptInputRect: PtyRect | null
  readonly promptBarRect: (PtyRect & { readonly bottom: number }) | null
  readonly draftText: string
  readonly quitCount: number
  readonly activeL1Kind: 'approval' | 'question' | 'plan-review' | null
  readonly l1ScrollTop: number | null
  readonly l1ScrollHeight: number | null
  readonly l1ViewportHeight: number | null
  readonly sawKittyProtocol: boolean
  readonly sawSgrMouseProtocol: boolean
}

export interface RealPtySession {
  inspect(): Promise<PtyInspectSnapshot>
  reset(): Promise<PtyInspectSnapshot>
  sendBytes(raw: string | Uint8Array, waitMs?: number): Promise<PtyInspectSnapshot>
  resize(cols: number, rows: number, waitMs?: number): Promise<PtyInspectSnapshot>
  rpc(
    op:
      | 'openApproval'
      | 'closeApproval'
      | 'openQuestion'
      | 'closeQuestion'
      | 'openLongPlan'
      | 'closePlan'
      | 'streamChunk',
    extra?: { readonly text?: string },
  ): Promise<PtyInspectSnapshot>
  close(): Promise<void>
}

const PYTHON_PTY_DRIVER = String.raw`
import fcntl
import json
import os
import pty
import select
import signal
import socket
import struct
import subprocess
import sys
import termios
import threading
import time

NODE_BIN = os.environ["DSH_V071_NODE_BIN"]
APP_BUNDLE = os.environ["DSH_V071_APP_BUNDLE"]
REL_SOCK = "./pty.sock"
STDERR_LOG = "./pty-child-stderr.log"

def set_winsize(fd: int, rows: int, cols: int) -> None:
    winsize = struct.pack("HHHH", rows, cols, cols * 8, rows * 16)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)

def main() -> int:
    if os.path.exists(REL_SOCK):
        os.unlink(REL_SOCK)

    master_fd, slave_fd = pty.openpty()
    set_winsize(master_fd, 36, 120)
    set_winsize(slave_fd, 36, 120)

    child_env = os.environ.copy()
    child_env["DSH_V071_PTY_SOCK"] = REL_SOCK
    child_env["TERM"] = "xterm-kitty"
    child_env["COLORTERM"] = "truecolor"

    stderr_f = open(STDERR_LOG, "wb")
    proc = subprocess.Popen(
        [NODE_BIN, APP_BUNDLE],
        stdin=slave_fd,
        stdout=slave_fd,
        stderr=stderr_f,
        cwd=os.getcwd(),
        env=child_env,
        close_fds=True,
        start_new_session=True,
    )
    os.close(slave_fd)

    stop_evt = threading.Event()
    write_lock = threading.Lock()
    flags = {"kitty": False, "mouse": False}

    def reader_loop() -> None:
        tail = b""
        while not stop_evt.is_set():
            try:
                r, _, _ = select.select([master_fd], [], [], 0.02)
            except (OSError, ValueError):
                break
            if not r:
                continue
            try:
                chunk = os.read(master_fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            combined = tail + chunk
            tail = combined[-64:]
            if b"\x1b[>" in combined:
                flags["kitty"] = True
            if b"1006h" in combined:
                flags["mouse"] = True
            with write_lock:
                try:
                    if b"\x1b[?u" in chunk:
                        os.write(master_fd, b"\x1b[?1u")
                    if b"\x1b[6n" in chunk:
                        os.write(master_fd, b"\x1b[1;1R")
                    if b"\x1b[c" in chunk:
                        os.write(master_fd, b"\x1b[?62;4c")
                except OSError:
                    break

    reader_thread = threading.Thread(target=reader_loop, daemon=True)
    reader_thread.start()

    rpc_sock = None
    rpc_buf = b""

    def rpc_call(payload: dict) -> dict:
        nonlocal rpc_buf
        assert rpc_sock is not None
        rpc_sock.sendall((json.dumps(payload) + "\n").encode("utf-8"))
        while b"\n" not in rpc_buf:
            chunk = rpc_sock.recv(65536)
            if not chunk:
                raise RuntimeError("PTY child RPC socket closed unexpectedly")
            rpc_buf += chunk
        line, rpc_buf = rpc_buf.split(b"\n", 1)
        res = json.loads(line.decode("utf-8"))
        if not res.get("ok"):
            raise RuntimeError(f"PTY child RPC error: {res}")
        snap = res.get("snap", {})
        if isinstance(snap, dict):
            snap["sawKittyProtocol"] = flags["kitty"]
            snap["sawSgrMouseProtocol"] = flags["mouse"]
        return snap

    try:
        deadline = time.monotonic() + 15.0
        while not os.path.exists(REL_SOCK):
            if proc.poll() is not None:
                stderr_f.flush()
                with open(STDERR_LOG, "rb") as ef:
                    err_txt = ef.read().decode("utf-8", "replace")
                raise RuntimeError(f"PTY child exited early ({proc.returncode}): {err_txt}")
            if time.monotonic() > deadline:
                stderr_f.flush()
                with open(STDERR_LOG, "rb") as ef:
                    err_txt = ef.read().decode("utf-8", "replace")
                raise TimeoutError(f"Timed out waiting for PTY socket; stderr={err_txt}")
            time.sleep(0.025)

        rpc_sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        rpc_sock.settimeout(12.0)
        rpc_sock.connect(REL_SOCK)
        time.sleep(0.12)
        init_snap = rpc_call({"op": "inspect"})
        sys.stdout.write(json.dumps({"ok": True, "snap": init_snap}) + "\n")
        sys.stdout.flush()

        for raw_line in sys.stdin:
            raw_line = raw_line.strip()
            if not raw_line:
                continue
            req = json.loads(raw_line)
            cmd = req.get("cmd")
            try:
                if cmd == "inspect":
                    snap = rpc_call({"op": "inspect"})
                    sys.stdout.write(json.dumps({"ok": True, "snap": snap}) + "\n")
                    sys.stdout.flush()
                elif cmd == "send_hex":
                    data = bytes.fromhex(req["hex"])
                    wait_sec = float(req.get("wait_ms", 75)) / 1000.0
                    with write_lock:
                        os.write(master_fd, data)
                    time.sleep(wait_sec)
                    snap = rpc_call({"op": "inspect"})
                    sys.stdout.write(json.dumps({"ok": True, "snap": snap}) + "\n")
                    sys.stdout.flush()
                elif cmd == "resize":
                    cols = int(req["cols"])
                    rows = int(req["rows"])
                    wait_sec = float(req.get("wait_ms", 130)) / 1000.0
                    set_winsize(master_fd, rows, cols)
                    os.kill(proc.pid, signal.SIGWINCH)
                    time.sleep(wait_sec)
                    snap = rpc_call({"op": "inspect"})
                    sys.stdout.write(json.dumps({"ok": True, "snap": snap}) + "\n")
                    sys.stdout.flush()
                elif cmd == "rpc":
                    payload = {"op": req["op"]}
                    if "text" in req and req["text"] is not None:
                        payload["text"] = req["text"]
                    snap = rpc_call(payload)
                    sys.stdout.write(json.dumps({"ok": True, "snap": snap}) + "\n")
                    sys.stdout.flush()
                elif cmd == "reset":
                    snap = rpc_call({"op": "reset"})
                    if (snap.get("rendererWidth"), snap.get("rendererHeight")) != (120, 36):
                        set_winsize(master_fd, 36, 120)
                        os.kill(proc.pid, signal.SIGWINCH)
                        time.sleep(0.13)
                        snap = rpc_call({"op": "inspect"})
                    with write_lock:
                        os.write(master_fd, b"\x1b[27u\x05\x15\x1b[1;5F")
                    time.sleep(0.08)
                    snap = rpc_call({"op": "reset"})
                    sys.stdout.write(json.dumps({"ok": True, "snap": snap}) + "\n")
                    sys.stdout.flush()
                elif cmd == "close":
                    try:
                        rpc_call({"op": "shutdown"})
                    except Exception:
                        pass
                    sys.stdout.write(json.dumps({"ok": True}) + "\n")
                    sys.stdout.flush()
                    break
                else:
                    sys.stdout.write(json.dumps({"ok": False, "error": f"Unknown cmd: {cmd}"}) + "\n")
                    sys.stdout.flush()
            except Exception as exc:
                sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\n")
                sys.stdout.flush()
        return 0
    finally:
        stop_evt.set()
        if rpc_sock is not None:
            try:
                rpc_sock.close()
            except OSError:
                pass
        try:
            os.close(master_fd)
        except OSError:
            pass
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3.0)
            except subprocess.TimeoutExpired:
                proc.kill()
        stderr_f.close()

if __name__ == "__main__":
    sys.exit(main())
`

const ssrBundleCache = new Map<string, Buffer>()

async function buildSsrEntry(entryFile: string, outDir: string, entryFileName: string): Promise<void> {
  const cacheKey = `${path.resolve(entryFile)}::${entryFileName}`
  const cached = ssrBundleCache.get(cacheKey)
  if (cached) {
    fs.mkdirSync(outDir, { recursive: true })
    fs.writeFileSync(path.join(outDir, entryFileName), cached)
    return
  }
  await viteBuild({
    configFile: path.join(PACKAGE_ROOT, 'vite.config.ts'),
    root: PACKAGE_ROOT,
    logLevel: 'silent',
    build: {
      ssr: entryFile,
      target: 'node26',
      outDir,
      emptyOutDir: true,
      minify: false,
      sourcemap: false,
      rollupOptions: {
        output: {
          format: 'esm',
          entryFileNames: entryFileName,
          inlineDynamicImports: true,
        },
      },
    },
  })
  const outPath = path.join(outDir, entryFileName)
  if (fs.existsSync(outPath)) {
    ssrBundleCache.set(cacheKey, fs.readFileSync(outPath))
  }
}

export async function startRealPtySession(): Promise<RealPtySession> {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v071-pty-'))
  const childTmp = path.join(runDir, 'tmp')
  const ptyDistDir = path.join(runDir, 'pty-dist')
  fs.mkdirSync(childTmp, { recursive: true })
  fs.symlinkSync(path.join(PACKAGE_ROOT, 'node_modules'), path.join(runDir, 'node_modules'))

  const entrySrc = path.join(PACKAGE_ROOT, 'tests/helpers/pty-child-entry.tsx')
  await buildSsrEntry(entrySrc, ptyDistDir, 'pty-child-entry.mjs')

  const proc: ChildProcessWithoutNullStreams = spawn('python3', ['-B', '-u', '-c', PYTHON_PTY_DRIVER], {
    cwd: runDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      TMPDIR: childTmp,
      NODE_PATH: path.join(PACKAGE_ROOT, 'node_modules'),
      DSH_V071_NODE_BIN: process.execPath,
      DSH_V071_APP_BUNDLE: path.join(ptyDistDir, 'pty-child-entry.mjs'),
    },
  })

  const stderrChunks: string[] = []
  proc.stderr.on('data', (chunk: Buffer) => {
    stderrChunks.push(chunk.toString('utf8'))
  })

  const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity })
  const pendingQueue: Array<{
    resolve: (msg: { ok: boolean; snap?: PtyInspectSnapshot; error?: string }) => void
    reject: (err: Error) => void
  }> = []

  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    const waiter = pendingQueue.shift()
    if (!waiter) return
    try {
      const parsed = JSON.parse(trimmed) as {
        ok: boolean
        snap?: PtyInspectSnapshot
        error?: string
      }
      waiter.resolve(parsed)
    } catch (err) {
      waiter.reject(err instanceof Error ? err : new Error(String(err)))
    }
  })

  proc.on('exit', (code, sig) => {
    while (pendingQueue.length > 0) {
      const waiter = pendingQueue.shift()
      waiter?.reject(
        new Error(
          `Python PTY bridge exited unexpectedly (code=${String(code)}, sig=${String(sig)}): ${stderrChunks.join('')}`,
        ),
      )
    }
  })

  const nextResponse = (): Promise<{ ok: boolean; snap?: PtyInspectSnapshot; error?: string }> =>
    new Promise((resolve, reject) => {
      pendingQueue.push({ resolve, reject })
    })

  let initRes: { ok: boolean; snap?: PtyInspectSnapshot; error?: string }
  try {
    initRes = await nextResponse()
  } catch (err) {
    rl.close()
    removeTempTreeSafely(runDir)
    throw err
  }
  if (!initRes.ok || !initRes.snap) {
    rl.close()
    removeTempTreeSafely(runDir)
    throw new Error(`Failed to initialize PTY session: ${initRes.error ?? stderrChunks.join('')}`)
  }

  let closed = false
  const sendCommand = async (payload: Record<string, unknown>): Promise<PtyInspectSnapshot> => {
    const respPromise = nextResponse()
    proc.stdin.write(JSON.stringify(payload) + '\n')
    const res = await respPromise
    if (!res.ok || !res.snap) {
      throw new Error(`PTY driver command failed: ${res.error ?? stderrChunks.join('')}`)
    }
    return res.snap
  }

  return {
    inspect: () => sendCommand({ cmd: 'inspect' }),
    reset: () => sendCommand({ cmd: 'reset' }),
    sendBytes: (raw: string | Uint8Array, waitMs = 75) => {
      const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : Buffer.from(raw)
      return sendCommand({ cmd: 'send_hex', hex: buf.toString('hex'), wait_ms: waitMs })
    },
    resize: (cols: number, rows: number, waitMs = 130) =>
      sendCommand({ cmd: 'resize', cols, rows, wait_ms: waitMs }),
    rpc: (op, extra) => sendCommand({ cmd: 'rpc', op, ...(extra?.text ? { text: extra.text } : {}) }),
    close: async () => {
      if (closed) return
      closed = true
      try {
        if (proc.exitCode === null) {
          const closePromise = nextResponse().catch(() => undefined)
          proc.stdin.write(JSON.stringify({ cmd: 'close' }) + '\n')
          await closePromise
        }
      } catch {
        // Ignore close pipe race on teardown.
      }
      rl.close()
      if (proc.exitCode === null) {
        proc.kill('SIGTERM')
        await new Promise<void>((resolve) => {
          const t = setTimeout(() => {
            if (proc.exitCode === null) proc.kill('SIGKILL')
            resolve()
          }, 1500)
          proc.once('exit', () => {
            clearTimeout(t)
            resolve()
          })
        })
      }
      removeTempTreeSafely(runDir)
    },
  }
}

export interface SandboxedBashRunResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly sandbox?: {
    readonly mode?: string
    readonly denied?: boolean
    readonly enforcement?: string
  }
  readonly effectiveEnv: {
    readonly MPLCONFIGDIR?: string
    readonly XDG_CACHE_HOME?: string
    readonly XDG_CONFIG_HOME?: string
  }
}

export interface ComposedEntryLike {
  readonly id?: string
  readonly disabled?: unknown
  readonly config?: Record<string, unknown>
}

export type BootPatchItem = ReturnType<typeof loadOverlayPatches>[number]

export interface BootIsolatedCordisOptions {
  readonly enableProfileContext?: boolean
  readonly args?: readonly string[]
  readonly extraPatches?: readonly BootPatchItem[]
  readonly preSeedEnv?: Readonly<Record<string, string>>
}

export interface IsolatedCordisRuntime {
  readonly scratchRoot: string
  readonly localTmp: string
  readonly dshHome: string
  readonly profileDir: string
  readonly rwHostHome: string
  readonly profileContext: ProfileContext | undefined
  readonly appReadyListenersCalled: number
  readonly pkgJson: Record<string, unknown>
  readonly composedEntries: readonly ComposedEntryLike[]
  readonly composeWarnings: readonly string[]
  readonly resolutionEntries: ReadonlyArray<{ readonly name: string; readonly version?: string }>
  readonly bootStderrText: string
  readonly nonTtyExitCode: number | null
  readonly ctx: Context
  withRuntimeEnv<T>(fn: () => Promise<T> | T): Promise<T>
  executeSandboxedBash(options: {
    readonly command: string
    readonly workdir: string
    readonly customHome?: string
    readonly customTmpDir?: string
    readonly poisonRcPath?: string
    readonly explicitXdg?: {
      readonly cacheHome?: string
      readonly configHome?: string
      readonly mplConfigDir?: string
    }
  }): Promise<SandboxedBashRunResult>
  dispose(): Promise<void>
}

function restoreProcessEnvSnapshot(snapshot: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in snapshot)) {
      delete process.env[key]
    }
  }
  for (const [key, val] of Object.entries(snapshot)) {
    if (val === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = val
    }
  }
}

export async function bootIsolatedCordisRuntime(
  options?: BootIsolatedCordisOptions,
): Promise<IsolatedCordisRuntime> {
  const enableProfileContext = options?.enableProfileContext ?? true
  const savedEnv: NodeJS.ProcessEnv = { ...process.env }
  const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v071-cordis-'))
  const localTmp = path.join(scratchRoot, 'local-tmp')
  const dshHome = path.join(scratchRoot, 'dsh-home')
  const rwHostHome = path.join(scratchRoot, 'rw-host-home')
  const stagedPkgDir = path.join(scratchRoot, 'staged-pkg')

  fs.mkdirSync(localTmp, { recursive: true })
  fs.mkdirSync(dshHome, { recursive: true })
  fs.mkdirSync(path.join(rwHostHome, '.cache'), { recursive: true, mode: 0o755 })
  fs.mkdirSync(path.join(rwHostHome, '.config'), { recursive: true, mode: 0o755 })
  fs.mkdirSync(stagedPkgDir, { recursive: true })

  fs.copyFileSync(path.join(PACKAGE_ROOT, 'package.json'), path.join(stagedPkgDir, 'package.json'))
  fs.copyFileSync(
    path.join(PACKAGE_ROOT, 'cordis.patch.yml'),
    path.join(stagedPkgDir, 'cordis.patch.yml'),
  )
  fs.symlinkSync(
    path.join(PACKAGE_ROOT, 'node_modules'),
    path.join(stagedPkgDir, 'node_modules'),
  )
  await buildSsrEntry(
    path.join(PACKAGE_ROOT, 'src/index.tsx'),
    path.join(stagedPkgDir, 'dist'),
    'index.js',
  )

  const pkgJson = JSON.parse(
    fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'),
  ) as Record<string, unknown>

  const basePatchPath = path.join(
    PACKAGE_ROOT,
    'node_modules/@deepseek-ai/dsh-base/cordis.patch.yml',
  )
  const tuiPatchPath = path.join(PACKAGE_ROOT, 'cordis.patch.yml')
  const basePatches = loadOverlayPatches('dsh', basePatchPath)
  const tuiPatches = loadOverlayPatches('dsh', tuiPatchPath)
  const composeWarnings: string[] = []
  const composedEntries = composeEntries([basePatches, tuiPatches], (w: string) =>
    composeWarnings.push(w),
  ) as unknown as readonly ComposedEntryLike[]

  const installAnchor = fs.realpathSync(
    path.join(PACKAGE_ROOT, 'node_modules/@deepseek-ai/dsh-base/package.json'),
  )
  const startedBundles = ['@deepseek-ai/dsh-base', '@local/dsh-opencode-tui'] as const
  const profileDir = path.join(dshHome, 'profiles', 'tui')
  initProfile(profileDir, [...startedBundles])

  const profPkgPath = path.join(profileDir, 'package.json')
  const profPkg = JSON.parse(fs.readFileSync(profPkgPath, 'utf8')) as {
    dependencies?: Record<string, string>
  }
  profPkg.dependencies = { '@local/dsh-opencode-tui': String(pkgJson.version ?? '0.7.0') }
  fs.writeFileSync(profPkgPath, JSON.stringify(profPkg, null, 2) + '\n')
  fs.mkdirSync(path.join(profileDir, 'node_modules', '@local'), { recursive: true })
  fs.symlinkSync(
    stagedPkgDir,
    path.join(profileDir, 'node_modules', '@local', 'dsh-opencode-tui'),
  )

  const cordisYml = path.join(profileDir, 'cordis.yml')
  fs.writeFileSync(cordisYml, '[]\n')

  let ctx: Context | undefined
  let nonTtyExitCode: number | null = null
  const bootStderr: string[] = []
  let resolutionEntries: ReadonlyArray<{ readonly name: string; readonly version?: string }> = []
  let activeProfileContext: ProfileContext | undefined
  let appReadyListenersCalled = 0

  const origStderrWrite = process.stderr.write
  try {
    process.env.DSH_HOME = dshHome
    process.env.DSH_TELEMETRY_DISABLED = '1'
    process.env.TMPDIR = localTmp
    process.env.HOME = rwHostHome
    delete process.env.MPLCONFIGDIR
    delete process.env.XDG_CACHE_HOME
    delete process.env.XDG_CONFIG_HOME
    if (options?.preSeedEnv) {
      for (const [k, v] of Object.entries(options.preSeedEnv)) {
        process.env[k] = v
      }
    }

    const loadedProfile = loadProfileDirectory('dsh', profileDir, installAnchor)
    const resolution = await createRuntimeResolution({
      installAnchor,
      profile: loadedProfile,
      home: dshHome,
    })
    resolutionEntries = resolution.entries as ReadonlyArray<{
      readonly name: string
      readonly version?: string
    }>
    const profileContext = {
      name: 'tui',
      dir: profileDir,
      patchPath: path.join(profileDir, 'cordis.patch.yml'),
      installAnchor,
      home: dshHome,
      cwd: scratchRoot,
      startedBundles: [...startedBundles],
      overlayPaths: [] as string[],
      telemetryDisabledEnv: '1',
    } as unknown as ProfileContext
    if (enableProfileContext) {
      activeProfileContext = profileContext
    }
    const baseBootPatches = readProfilePatches('dsh', profileContext, loadedProfile)
    const bootPatches = options?.extraPatches
      ? [...baseBootPatches, ...options.extraPatches]
      : baseBootPatches

    const readyListeners = new Set<() => void>()
    let readyCommitted = false

    process.stderr.write = ((chunk: string | Uint8Array) => {
      bootStderr.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      return true
    }) as typeof process.stderr.write

    ctx = await boot('dsh', cordisYml, bootPatches, async (c: Context) => {
      await c.plugin(PluginPackages, { resolution })
      if (enableProfileContext) {
        c.provide('profileContext', profileContext)
      }
      provideCmdline(c, {
        args: options?.args ? [...options.args] : ['--locale', 'en-US'],
        exit: (code: number) => {
          nonTtyExitCode = code
        },
        ready: {
          onReady: (listener: () => void) => {
            if (readyCommitted) {
              appReadyListenersCalled += 1
              listener()
              return () => {}
            }
            readyListeners.add(listener)
            return () => {
              readyListeners.delete(listener)
            }
          },
        },
      })
    })

    readyCommitted = true
    for (const listener of [...readyListeners]) {
      readyListeners.delete(listener)
      appReadyListenersCalled += 1
      listener()
    }
    await (ctx as unknown as { get?: (k: string) => { await?: () => Promise<void> } | undefined }).get?.('loader')?.await?.()
  } finally {
    process.stderr.write = origStderrWrite
    restoreProcessEnvSnapshot(savedEnv)
  }

  const bootedCtx = ctx!
  const shellSvc = (
    bootedCtx as unknown as {
      get(name: 'shell'): {
        resolve(req: Record<string, unknown>): unknown
        execute(resolved: unknown): Promise<{
          result(): Promise<{
            exitCode: number
            stdout: { text: string }
            stderr: { text: string }
            sandbox?: { mode?: string; denied?: boolean; enforcement?: string }
          }>
        }>
      }
    }
  ).get('shell')

  const sandboxPolicySvc = (
    bootedCtx as unknown as {
      get(name: 'sandboxPolicy'): {
        resolve(): Record<string, unknown>
      }
    }
  ).get('sandboxPolicy')

  const withRuntimeEnv = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    const envSnap: NodeJS.ProcessEnv = { ...process.env }
    try {
      process.env.DSH_HOME = dshHome
      process.env.DSH_TELEMETRY_DISABLED = '1'
      process.env.TMPDIR = localTmp
      process.env.HOME = rwHostHome
      if (options?.preSeedEnv) {
        for (const [k, v] of Object.entries(options.preSeedEnv)) {
          process.env[k] = v
        }
      }
      return await fn()
    } finally {
      restoreProcessEnvSnapshot(envSnap)
    }
  }

  return {
    scratchRoot,
    localTmp,
    dshHome,
    profileDir,
    rwHostHome,
    profileContext: activeProfileContext,
    appReadyListenersCalled,
    pkgJson,
    composedEntries,
    composeWarnings,
    resolutionEntries,
    bootStderrText: bootStderr.join(''),
    nonTtyExitCode,
    ctx: bootedCtx,
    withRuntimeEnv,
    executeSandboxedBash: async (bashOptions) => {
      const envSnap: NodeJS.ProcessEnv = { ...process.env }
      try {
        process.env.DSH_HOME = dshHome
        process.env.TMPDIR = bashOptions.customTmpDir ?? localTmp
        process.env.HOME = bashOptions.customHome ?? rwHostHome
        if (bashOptions.poisonRcPath) {
          process.env.BASH_ENV = bashOptions.poisonRcPath
          process.env.ENV = bashOptions.poisonRcPath
        }
        if (bashOptions.explicitXdg?.mplConfigDir !== undefined) {
          process.env.MPLCONFIGDIR = bashOptions.explicitXdg.mplConfigDir
        } else {
          delete process.env.MPLCONFIGDIR
        }
        if (bashOptions.explicitXdg?.cacheHome !== undefined) {
          process.env.XDG_CACHE_HOME = bashOptions.explicitXdg.cacheHome
        } else {
          delete process.env.XDG_CACHE_HOME
        }
        if (bashOptions.explicitXdg?.configHome !== undefined) {
          process.env.XDG_CONFIG_HOME = bashOptions.explicitXdg.configHome
        } else {
          delete process.env.XDG_CONFIG_HOME
        }

        sanitizeChildShellEnvironment(process.env)
        const effectiveEnv = {
          MPLCONFIGDIR: process.env.MPLCONFIGDIR,
          XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
          XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        }

        const policy = {
          ...sandboxPolicySvc.resolve(),
          workspaceRoot: bashOptions.workdir,
        }
        const proc = await shellSvc.execute(
          shellSvc.resolve({
            command: bashOptions.command,
            workdir: bashOptions.workdir,
            sandboxPolicy: policy,
          }),
        )
        const res = await proc.result()
        return {
          exitCode: res.exitCode,
          stdout: res.stdout.text,
          stderr: res.stderr.text,
          sandbox: res.sandbox,
          effectiveEnv,
        }
      } finally {
        restoreProcessEnvSnapshot(envSnap)
      }
    },
    dispose: async () => {
      try {
        await (
          bootedCtx as unknown as {
            fiber?: { dispose?: () => Promise<void> }
            stop?: () => Promise<void>
          }
        ).fiber?.dispose?.()
      } catch {
        // Ignore fiber dispose error on teardown.
      }
      try {
        await (bootedCtx as unknown as { stop?: () => Promise<void> }).stop?.()
      } catch {
        // Ignore stop error on teardown.
      }
      restoreProcessEnvSnapshot(savedEnv)
      removeTempTreeSafely(scratchRoot)
    },
  }
}

export const bootIsolatedRealCordis = bootIsolatedCordisRuntime

export function toDirectoryFileUrl(dirPath: string): string {
  const normalized = dirPath.endsWith(path.sep) ? dirPath : `${dirPath}${path.sep}`
  return pathToFileURL(normalized).href
}

export interface BridgeStateOverrideInput {
  readonly fleet?: Record<string, unknown>
  readonly [key: string]: unknown
}

export function withBridgeStateOverrides(
  baseBridge: CordisTuiBridge,
  initialOverrides: BridgeStateOverrideInput = {},
): {
  readonly bridge: CordisTuiBridge
  readonly setOverrides: (next: BridgeStateOverrideInput) => void
} {
  const { fleet: initFleet, ...initTop } = initialOverrides
  const [topOverlay, setTopOverlay] = createStore<Record<string, unknown>>({ ...initTop })
  const [fleetOverlay, setFleetOverlay] = createStore<Record<string, unknown>>({ pluginBundles: [], ...(initFleet ?? {}) })

  const mergedFleetProxy: NonNullable<CordisTuiBridge['state']['fleet']> = new Proxy({} as NonNullable<CordisTuiBridge['state']['fleet']>, {
    get(_t, prop, receiver) {
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(fleetOverlay, prop)) {
        return fleetOverlay[prop]
      }
      const baseFleet = baseBridge.state.fleet
      return baseFleet ? Reflect.get(baseFleet as object, prop, receiver) : undefined
    },
    has(_t, prop) {
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(fleetOverlay, prop)) return true
      return baseBridge.state.fleet ? prop in (baseBridge.state.fleet as object) : false
    },
    ownKeys() {
      const baseKeys = baseBridge.state.fleet ? Reflect.ownKeys(baseBridge.state.fleet as object) : []
      return Array.from(new Set([...baseKeys, ...Reflect.ownKeys(fleetOverlay)]))
    },
    getOwnPropertyDescriptor(_t, prop): PropertyDescriptor | undefined {
      return { configurable: true, enumerable: true, value: (mergedFleetProxy as unknown as Record<PropertyKey, unknown>)[prop] }
    },
  })

  const mergedStateProxy: CordisTuiBridge['state'] = new Proxy({} as CordisTuiBridge['state'], {
    get(_t, prop, receiver) {
      if (prop === 'fleet') return mergedFleetProxy
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(topOverlay, prop)) {
        return topOverlay[prop]
      }
      return Reflect.get(baseBridge.state as object, prop, receiver)
    },
    has(_t, prop) {
      if (prop === 'fleet') return true
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(topOverlay, prop)) return true
      return prop in (baseBridge.state as object)
    },
    ownKeys() {
      return Array.from(new Set([...Reflect.ownKeys(baseBridge.state as object), ...Reflect.ownKeys(topOverlay)]))
    },
    getOwnPropertyDescriptor(_t, prop): PropertyDescriptor | undefined {
      return { configurable: true, enumerable: true, value: (mergedStateProxy as unknown as Record<PropertyKey, unknown>)[prop] }
    },
  })

  const methodOverrides: Record<PropertyKey, unknown> = {}
  const wrappedBridge = new Proxy(baseBridge, {
    get(target, prop, receiver) {
      if (prop === 'state') return mergedStateProxy
      if (Object.prototype.hasOwnProperty.call(methodOverrides, prop)) {
        return methodOverrides[prop]
      }
      const val = Reflect.get(target as object, prop, receiver)
      return typeof val === 'function' ? val.bind(target) : val
    },
    set(_target, prop, value) {
      methodOverrides[prop] = value
      return true
    },
  })

  return {
    bridge: wrappedBridge,
    setOverrides(next: BridgeStateOverrideInput) {
      const { fleet, ...rest } = next
      for (const [k, v] of Object.entries(rest)) {
        setTopOverlay(k, v)
      }
      if (fleet) {
        for (const [k, v] of Object.entries(fleet)) {
          setFleetOverlay(k, v)
        }
      }
    },
  }
}
