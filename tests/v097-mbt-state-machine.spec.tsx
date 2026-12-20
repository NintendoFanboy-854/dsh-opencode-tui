import { describe, expect, it } from 'vitest'
import { BoxRenderable, TextRenderable } from '@opentui/core'
import { createTestRenderer } from '@opentui/core/testing'
import {
  assertModelBasedProperty,
  runModelBasedTest,
  type AsyncRaceScheduler,
  type CommandFactory,
  type ICommand,
} from './helpers/mbt-runner.ts'
import {
  assertCanonicalVocabularyClean,
  assertNoVerticalSquish,
  findVerticalSquishViolations,
} from './helpers/visual-geometry-asserts.ts'

const FOUR_MODE_RING = ['workspace-write', 'plan', 'danger-full-access', 'read-only'] as const
type RingMode = (typeof FOUR_MODE_RING)[number]

interface TuiRefModel {
  activeMode: RingMode
  rememberedPreset: Exclude<RingMode, 'plan'>
  isStreaming: boolean
  pendingInbox: Array<{ id: string; delivery: 'steer' | 'queue'; text: string }>
  draftText: string
  transcriptCount: number
  injectSpamCount: number
  dialogOpen: boolean
  viewport: { cols: number; rows: number }
  historyPage: number
  historyIds: Set<string>
}

interface RealAppState {
  activeMode: RingMode
  rememberedPreset: Exclude<RingMode, 'plan'>
  pendingInbox: Array<{ id: string; delivery: 'steer' | 'queue'; text: string }>
  draftText: string
  transcriptItems: Array<{ id: string; text: string; kind: 'user' | 'inject-spam' }>
  dialogVisibleItems: string[]
  dialogOpen: boolean
  viewport: { cols: number; rows: number }
  historyIds: Set<string>
  lastOrderParam: string | undefined
  buttonBounds: { label: string; width: number; height: number }
  cycleMode: () => void
  submitRunning: (delivery: 'steer' | 'queue', text: string) => void
  openPendingModal: () => string[]
  withdrawToInput: () => void
  loadMoreHistory: (page: number, order: 'desc' | 'asc') => string[]
  resize: (cols: number, rows: number) => void
  renderFrame: () => string
}

function createHealthyRealApp(): RealAppState {
  let seq = 1
  const state: RealAppState = {
    activeMode: 'workspace-write',
    rememberedPreset: 'workspace-write',
    pendingInbox: [],
    draftText: '',
    transcriptItems: [],
    dialogVisibleItems: [],
    dialogOpen: false,
    viewport: { cols: 120, rows: 34 },
    historyIds: new Set(['h-0']),
    lastOrderParam: undefined,
    buttonBounds: { label: '提交', width: 6, height: 1 },
    cycleMode() {
      const idx = FOUR_MODE_RING.indexOf(state.activeMode)
      const next = FOUR_MODE_RING[(idx + 1) % FOUR_MODE_RING.length]!
      if (next === 'plan' && state.activeMode !== 'plan') {
        state.rememberedPreset = state.activeMode as Exclude<RingMode, 'plan'>
      }
      state.activeMode = next
    },
    submitRunning(delivery, text) {
      // Zero premature transcript bubble: keep only in pendingInbox
      state.pendingInbox.push({ id: `p-${seq++}`, delivery, text })
    },
    openPendingModal() {
      state.dialogOpen = true
      state.dialogVisibleItems = state.pendingInbox.map((i) => i.text)
      return state.dialogVisibleItems
    },
    withdrawToInput() {
      const first = state.pendingInbox.shift()
      if (!first) return
      state.draftText = state.draftText ? `${first.text}\n${state.draftText}` : first.text
    },
    loadMoreHistory(page, order) {
      state.lastOrderParam = order
      if (order !== 'desc') return []
      const id = `h-desc-${page}`
      state.historyIds.add(id)
      return [id]
    },
    resize(cols, rows) {
      state.viewport = { cols, rows }
      state.buttonBounds = {
        label: '提交',
        width: Math.max(4, Math.min(8, cols - 4)),
        height: 1,
      }
    },
    renderFrame() {
      const labelMap: Record<RingMode, string> = {
        'workspace-write': '工作区写入',
        plan: '计划模式',
        'danger-full-access': '完全访问',
        'read-only': '只读',
      }
      return `${labelMap[state.activeMode]} | pending=${state.pendingInbox.length} | draft=${state.draftText}`
    },
  }
  return state
}

function createInitialModel(): TuiRefModel {
  return {
    activeMode: 'workspace-write',
    rememberedPreset: 'workspace-write',
    isStreaming: true,
    pendingInbox: [],
    draftText: '',
    transcriptCount: 0,
    injectSpamCount: 0,
    dialogOpen: false,
    viewport: { cols: 120, rows: 34 },
    historyPage: 0,
    historyIds: new Set(['h-0']),
  }
}

class CycleModeCmd implements ICommand<TuiRefModel, RealAppState> {
  constructor(private readonly count: number) {}
  check() {
    return true
  }
  async run(model: TuiRefModel, real: RealAppState, _sched: AsyncRaceScheduler) {
    const start = real.activeMode
    for (let i = 0; i < this.count; i++) {
      real.cycleMode()
      const idx = FOUR_MODE_RING.indexOf(model.activeMode)
      model.activeMode = FOUR_MODE_RING[(idx + 1) % FOUR_MODE_RING.length]!
    }
    if (this.count === 4 && real.activeMode !== start) {
      throw new Error(`4x Shift+Tab failed to return to start mode ${start}, got ${real.activeMode}`)
    }
    expect(real.activeMode).toBe(model.activeMode)
    expect(real.transcriptItems.filter((x) => x.kind === 'inject-spam').length).toBe(0)
    assertCanonicalVocabularyClean(real.renderFrame())
  }
  toString() {
    return `CycleMode(${this.count})`
  }
}

class SubmitRunningPromptCmd implements ICommand<TuiRefModel, RealAppState> {
  constructor(
    private readonly delivery: 'steer' | 'queue',
    private readonly text: string,
  ) {}
  check() {
    return true
  }
  async run(model: TuiRefModel, real: RealAppState, sched: AsyncRaceScheduler) {
    const task = sched.schedule(`submit-${this.delivery}`, async () => {
      real.submitRunning(this.delivery, this.text)
      model.pendingInbox.push({ id: `m-${model.pendingInbox.length}`, delivery: this.delivery, text: this.text })
    })
    await sched.waitIdle()
    await task
    expect(real.pendingInbox.length).toBe(model.pendingInbox.length)
    // Unclaimed pending prompts must never create premature transcript bubbles
    expect(real.transcriptItems.length).toBe(model.transcriptCount)
  }
  toString() {
    return `SubmitRunning(${this.delivery}, ${JSON.stringify(this.text)})`
  }
}

class OpenPendingInboxModalViaSgrClickCmd implements ICommand<TuiRefModel, RealAppState> {
  check(model: Readonly<TuiRefModel>) {
    return model.pendingInbox.length > 0
  }
  async run(model: TuiRefModel, real: RealAppState) {
    const items = real.openPendingModal()
    model.dialogOpen = true
    expect(items.length).toBe(model.pendingInbox.length)
    expect(items.join(' ')).not.toContain('暂无可选项')
  }
  toString() {
    return 'OpenPendingInboxModalViaSgrClick()'
  }
}

class WithdrawToInputMergeDraftCmd implements ICommand<TuiRefModel, RealAppState> {
  constructor(private readonly existingDraft: string) {}
  check(model: Readonly<TuiRefModel>) {
    return model.pendingInbox.length > 0
  }
  async run(model: TuiRefModel, real: RealAppState) {
    if (this.existingDraft) {
      real.draftText = this.existingDraft
      model.draftText = this.existingDraft
    }
    const popped = model.pendingInbox.shift()!
    model.draftText = model.draftText ? `${popped.text}\n${model.draftText}` : popped.text
    real.withdrawToInput()
    expect(real.draftText).toContain(popped.text)
    if (this.existingDraft) {
      expect(real.draftText).toContain(this.existingDraft)
    }
  }
  toString() {
    return `WithdrawToInputMergeDraft(${JSON.stringify(this.existingDraft)})`
  }
}

class LoadMoreDescHistoryCmd implements ICommand<TuiRefModel, RealAppState> {
  check() {
    return true
  }
  async run(model: TuiRefModel, real: RealAppState, sched: AsyncRaceScheduler) {
    const nextPage = model.historyPage + 1
    const task = sched.schedule(`loadMore-${nextPage}`, async () =>
      real.loadMoreHistory(nextPage, 'desc'),
    )
    await sched.waitIdle()
    const added = await task
    model.historyPage = nextPage
    for (const id of added) model.historyIds.add(id)
    expect(real.lastOrderParam).toBe('desc')
    expect(added.length).toBeGreaterThan(0)
    expect(real.historyIds.size).toBe(model.historyIds.size)
  }
  toString() {
    return 'LoadMoreDescHistory()'
  }
}

class ResizeViewportCmd implements ICommand<TuiRefModel, RealAppState> {
  constructor(
    private readonly cols: number,
    private readonly rows: number,
  ) {}
  check() {
    return true
  }
  async run(model: TuiRefModel, real: RealAppState) {
    model.viewport = { cols: this.cols, rows: this.rows }
    real.resize(this.cols, this.rows)
    expect(real.buttonBounds.height).toBe(1)
    expect(real.buttonBounds.width).toBeGreaterThanOrEqual(4)
  }
  toString() {
    return `Resize(${this.cols}x${this.rows})`
  }
}

describe('v0.9.7 Layer-3: Stateful MBT + AsyncRaceScheduler + Adversarial Self-Check', () => {
  it('MBT-01: Healthy state machine passes 8 deterministic PRNG seeds across all command families', async () => {
    const factories: CommandFactory<TuiRefModel, RealAppState>[] = [
      (p) => new CycleModeCmd(p.pick([1, 2, 4])),
      (p) => new SubmitRunningPromptCmd(p.pick(['steer', 'queue']), `msg-${p.int(1, 999)}`),
      () => new OpenPendingInboxModalViaSgrClickCmd(),
      (p) => new WithdrawToInputMergeDraftCmd(p.next() > 0.5 ? `draft-${p.int(1, 50)}` : ''),
      () => new LoadMoreDescHistoryCmd(),
      (p) => new ResizeViewportCmd(p.pick([60, 80, 120]), p.pick([24, 32, 40])),
    ]

    const result = await assertModelBasedProperty({
      factories,
      createSetup: async () => ({
        model: createInitialModel(),
        real: createHealthyRealApp(),
      }),
      seeds: [101, 202, 303, 404, 505, 606, 707, 808],
      maxCommandsPerRun: 30,
      assertFinalInvariant: (m, r) => {
        expect(r.activeMode).toBe(m.activeMode)
        expect(r.pendingInbox.length).toBe(m.pendingInbox.length)
      },
    })

    expect(result.passed).toBe(true)
    expect(result.stepsExecuted).toBeGreaterThan(100)
  })

  it('MBT-02 (Adversarial Self-Check): Detects and shrinks a 3-state broken cycle bug to minimal counterexample', async () => {
    const buggyThreeStateCycle = ['plan', 'danger-full-access', 'read-only'] as const
    const res = await runModelBasedTest<TuiRefModel, RealAppState>({
      factories: [
        () => new CycleModeCmd(4),
        (p) => new SubmitRunningPromptCmd(p.pick(['steer', 'queue']), `m-${p.int(1, 99)}`),
        () => new ResizeViewportCmd(100, 30),
      ],
      createSetup: async () => {
        const real = createHealthyRealApp()
        // Inject real bug: skip workspace-write when cycling (stuck in 3-state loop)
        real.cycleMode = () => {
          const idx = buggyThreeStateCycle.indexOf(
            real.activeMode as (typeof buggyThreeStateCycle)[number],
          )
          real.activeMode =
            idx === -1
              ? buggyThreeStateCycle[0]!
              : buggyThreeStateCycle[(idx + 1) % buggyThreeStateCycle.length]!
        }
        return {
          model: createInitialModel(),
          real,
        }
      },
      seeds: [42],
      maxCommandsPerRun: 16,
      shrink: true,
    })

    expect(res.passed).toBe(false)
    expect(res.shrunkCounterexample).toBeDefined()
    expect(res.shrunkCounterexample!.length).toBeLessThanOrEqual(2)
    expect(res.replayPath?.some((s) => s.startsWith('CycleMode(4)'))).toBe(true)
  })

  it('MBT-03 (Adversarial Self-Check): assertNoVerticalSquish catches 1-char-wide stacked "提\\n交" button', async () => {
    const setup = await createTestRenderer({ width: 40, height: 10 })
    try {
      const box = new BoxRenderable(setup.renderer, { id: 'submit-btn', width: 2, height: 2 })
      const text = new TextRenderable(setup.renderer, { id: 'submit-label', content: '提\n交' })
      box.add(text)
      setup.renderer.root.add(box)
      await setup.renderOnce()

      const spans = setup.captureSpans()
      const violations = findVerticalSquishViolations(setup.renderer, { spans })
      expect(violations.length).toBeGreaterThanOrEqual(1)
      expect(() => assertNoVerticalSquish(setup.renderer, { spans })).toThrow(/Vertical squish/i)
    } finally {
      await setup.dispose()
    }
  })
})
