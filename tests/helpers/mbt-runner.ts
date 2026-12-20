export interface Prng {
  next(): number
  int(min: number, maxInclusive: number): number
  pick<T>(items: readonly T[]): T
  shuffle<T>(items: T[]): T[]
}

export function createMulberry32(seed: number): Prng {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (min: number, maxInclusive: number) => {
    if (maxInclusive <= min) return min
    return min + Math.floor(next() * (maxInclusive - min + 1))
  }
  const pick = <T,>(items: readonly T[]): T => {
    if (items.length === 0) throw new Error('Cannot pick from empty array')
    return items[int(0, items.length - 1)]!
  }
  const shuffle = <T,>(items: T[]): T[] => {
    const out = [...items]
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(0, i)
      const tmp = out[i]!
      out[i] = out[j]!
      out[j] = tmp
    }
    return out
  }
  return { next, int, pick, shuffle }
}

interface ScheduledTask {
  readonly label: string
  readonly run: () => Promise<unknown>
}

export class AsyncRaceScheduler {
  private readonly pending: ScheduledTask[] = []
  readonly releaseLog: string[] = []
  private readonly prng: Prng

  constructor(seed: number) {
    this.prng = createMulberry32(seed)
  }

  schedule<T>(label: string, factory: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.push({
        label,
        run: async () => {
          try {
            const value = await factory()
            resolve(value)
            return value
          } catch (err) {
            reject(err)
            throw err
          }
        },
      })
    })
  }

  async waitIdle(): Promise<void> {
    while (this.pending.length > 0) {
      const idx = this.prng.int(0, this.pending.length - 1)
      const [task] = this.pending.splice(idx, 1)
      if (!task) break
      this.releaseLog.push(task.label)
      try {
        await task.run()
      } catch {
        // Error is forwarded to the scheduled promise caller
      }
      await Promise.resolve()
    }
  }

  get pendingCount(): number {
    return this.pending.length
  }
}

export interface ICommand<Model, Real> {
  check(model: Readonly<Model>): boolean
  run(model: Model, real: Real, scheduler: AsyncRaceScheduler): void | Promise<void>
  toString(): string
}

export type CommandFactory<Model, Real> = (prng: Prng) => ICommand<Model, Real>

export interface ModelRunResult<Model, Real> {
  readonly passed: boolean
  readonly seed?: number
  readonly stepsExecuted: number
  readonly replayPath?: readonly string[]
  readonly originalLength?: number
  readonly shrunkCounterexample?: readonly ICommand<Model, Real>[]
  readonly error?: unknown
}

export interface RunModelBasedOptions<Model, Real> {
  readonly factories: readonly CommandFactory<Model, Real>[]
  readonly createSetup: () => Promise<{ model: Model; real: Real; dispose?: () => Promise<void> | void }>
  readonly seeds: readonly number[]
  readonly maxCommandsPerRun?: number
  readonly shrink?: boolean
  readonly assertFinalInvariant?: (model: Readonly<Model>, real: Real) => void | Promise<void>
}

async function executeSequence<Model, Real>(
  commands: readonly ICommand<Model, Real>[],
  createSetup: RunModelBasedOptions<Model, Real>['createSetup'],
  seed: number,
  assertFinalInvariant?: RunModelBasedOptions<Model, Real>['assertFinalInvariant'],
): Promise<{ ok: true; executed: ICommand<Model, Real>[] } | { ok: false; error: unknown; executed: ICommand<Model, Real>[] }> {
  const setup = await createSetup()
  const scheduler = new AsyncRaceScheduler(seed ^ 0x9e3779b9)
  const executed: ICommand<Model, Real>[] = []
  try {
    for (const cmd of commands) {
      if (!cmd.check(setup.model)) continue
      executed.push(cmd)
      await cmd.run(setup.model, setup.real, scheduler)
      await scheduler.waitIdle()
    }
    if (assertFinalInvariant) {
      await assertFinalInvariant(setup.model, setup.real)
    }
    return { ok: true, executed }
  } catch (error) {
    return { ok: false, error, executed }
  } finally {
    if (setup.dispose) {
      await setup.dispose()
    }
  }
}

async function deltaDebugShrink<Model, Real>(
  failing: readonly ICommand<Model, Real>[],
  createSetup: RunModelBasedOptions<Model, Real>['createSetup'],
  seed: number,
  assertFinalInvariant?: RunModelBasedOptions<Model, Real>['assertFinalInvariant'],
): Promise<ICommand<Model, Real>[]> {
  let best = [...failing]
  let granularity = 2
  let changed = true

  while (changed && best.length > 1) {
    changed = false
    const chunkSize = Math.max(1, Math.floor(best.length / granularity))
    for (let start = 0; start < best.length; start += chunkSize) {
      const candidate = [...best.slice(0, start), ...best.slice(start + chunkSize)]
      if (candidate.length === 0) continue
      const res = await executeSequence(candidate, createSetup, seed, assertFinalInvariant)
      if (!res.ok) {
        best = res.executed.length > 0 ? res.executed : candidate
        changed = true
        granularity = Math.max(2, granularity - 1)
        break
      }
    }
    if (!changed && granularity < best.length) {
      granularity = Math.min(best.length, granularity * 2)
      changed = true
    }
  }
  return best
}

export async function runModelBasedTest<Model, Real>(
  options: RunModelBasedOptions<Model, Real>,
): Promise<ModelRunResult<Model, Real>> {
  const maxCmds = options.maxCommandsPerRun ?? 24
  let totalSteps = 0

  for (const seed of options.seeds) {
    const prng = createMulberry32(seed)
    const generated: ICommand<Model, Real>[] = []
    for (let i = 0; i < maxCmds; i++) {
      const factory = prng.pick(options.factories)
      generated.push(factory(prng))
    }

    const result = await executeSequence(
      generated,
      options.createSetup,
      seed,
      options.assertFinalInvariant,
    )
    totalSteps += result.executed.length

    if (!result.ok) {
      const shouldShrink = options.shrink !== false
      const shrunk = shouldShrink
        ? await deltaDebugShrink(result.executed, options.createSetup, seed, options.assertFinalInvariant)
        : result.executed
      return {
        passed: false,
        seed,
        stepsExecuted: totalSteps,
        originalLength: result.executed.length,
        shrunkCounterexample: shrunk,
        replayPath: shrunk.map((c) => c.toString()),
        error: result.error,
      }
    }
  }

  return {
    passed: true,
    stepsExecuted: totalSteps,
  }
}

export async function assertModelBasedProperty<Model, Real>(
  options: RunModelBasedOptions<Model, Real>,
): Promise<ModelRunResult<Model, Real>> {
  const res = await runModelBasedTest(options)
  if (!res.passed) {
    const reason = res.error instanceof Error ? res.error.message : String(res.error)
    throw new Error(
      `MBT failure on seed=${res.seed} (originalLen=${res.originalLength} -> shrunkLen=${res.shrunkCounterexample?.length}):\n  replayPath: [${res.replayPath?.join(', ')}]\n  error: ${reason}`,
    )
  }
  return res
}
