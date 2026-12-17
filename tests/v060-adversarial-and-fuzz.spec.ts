import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import {
  completeSlashCommandArgs,
  filterAndRankModels,
  localizeStatusEnum,
  scoreTokenizedModelMatch,
} from '../src/bridge/fleet-bridge.ts'
import { computeL1DrawerBudget } from '../src/components/inline-sheets.tsx'
import {
  dimThemePalette,
  fitSingleLineRow,
  formatModelBadgePreservingName,
  getThemePalette,
  measureTerminalColumns,
  THEME_NAMES,
  wrapFixedWidthLines,
} from '../src/theme/opencode-theme.ts'
import type { ModelOption } from '../src/types.ts'
import { createRealBridgeHarness, findTranscriptScrollBox, mountHeadlessApp } from './helpers/v071-harness.ts'

describe('T-26: Adversarial UI Layering, Modal Isolation, CJK Narrow Viewport & Rapid Resize Stability', () => {
  it('1a: blocks underlying PermissionPrompt approval while Ctrl+P Command Palette modal is open until Escape closes dialog', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    let resolvedDecision: string | undefined
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: 1700000000110,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Verify modal focus isolation over PermissionPrompt' }],
          source: { kind: 'user' },
        }),
      })
      const origResolve = harness.bridge.resolveApproval.bind(harness.bridge)
      const spyResolve = (id: string, dec: 'allowed-once' | 'allowed-always' | 'denied', extra?: unknown) => {
        resolvedDecision = dec
        return (origResolve as (a: string, b: string, c?: unknown) => void)(id, dec, extra)
      }
      harness.bridge.resolveApproval = spyResolve as typeof harness.bridge.resolveApproval

      const abort = new AbortController()
      const agents = harness.ctx.get('agents' as never) as unknown as { get: () => { ctx: { emit: (n: string, r: unknown) => void } } }
      const activeAgent = agents.get()
      activeAgent.ctx.emit('approval/request', {
        agent: activeAgent,
        toolName: 'bash',
        reason: 'rm -rf ./build-cache',
        signal: abort.signal,
      })
      await setup.flush(60)
      expect(setup.captureCharFrame()).toContain('rm -rf ./build-cache')
      expect(setup.captureCharFrame()).toContain('Allow once')

      // Open Command Palette over active PermissionPrompt: Escape dismisses Command Palette ONLY, NOT PermissionPrompt
      setup.mockInput.pressKey('p', { ctrl: true })
      await setup.flush(50)
      expect(setup.captureCharFrame()).toContain('Search commands')
      setup.mockInput.pressEscape()
      await setup.flush(50)
      expect(resolvedDecision).toBeUndefined()
      expect(setup.captureCharFrame()).toContain('Allow once')

      // Now Enter confirms PermissionPrompt cleanly
      setup.mockInput.pressEnter()
      await setup.flush(60)
      expect(resolvedDecision).toBe('allowed-once')
      abort.abort()
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('1b: isolates FormPrompt question navigation from underlying Prompt draft and submits selected option cleanly', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      const abort = new AbortController()
      const agents = harness.ctx.get('agents' as never) as unknown as { get: () => { ctx: { emit: (n: string, r: unknown) => void } } }
      const activeAgent = agents.get()
      activeAgent.ctx.emit('user-questions/request', {
        questions: [
          {
            id: 'q-env',
            header: 'Cluster',
            question: 'Select deployment ring',
            detail: 'Select deployment ring',
            options: [
              { label: 'canary', description: 'Canary ring' },
              { label: 'prod', description: 'Production ring' },
            ],
          },
        ],
        signal: abort.signal,
      })
      await setup.flush(65)
      const qFrame = setup.captureCharFrame()
      expect(qFrame).toContain('Select deployment ring')
      expect(qFrame).toContain('canary')
      expect(qFrame).toContain('prod')

      let answered: unknown
      const origAnswer = harness.bridge.resolveUserQuestion.bind(harness.bridge)
      harness.bridge.resolveUserQuestion = ((id: string, ans: Parameters<typeof origAnswer>[1]) => {
        answered = ans
        origAnswer(id, ans)
      }) as typeof harness.bridge.resolveUserQuestion

      setup.mockInput.pressArrow('down')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(65)
      expect(answered).toEqual({
        answers: [{ id: 'q-env', selected: ['prod'] }],
      })
      abort.abort()
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('1c: renders CJK double-width titles and model names at 80x24 narrow viewport without horizontal overflow', async () => {
    const harness = await createRealBridgeHarness({ locale: 'zh-CN' })
    const setup = await mountHeadlessApp(harness.bridge, 80, 24, { locale: 'zh-CN' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: 1700000000110,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: '测试超长中文双宽字符在八十列窄终端下的换行与裁剪安全性验证' }],
          source: { kind: 'user' },
        }),
      })
      await setup.flush(55)
      const frame = setup.captureCharFrame()
      expect(frame).toContain('测试超长中文')
      for (const line of frame.split('\n')) {
        expect(line.length).toBeLessThanOrEqual(80)
      }
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('1d: survives rapid multi-viewport resize oscillation (132x36 -> 80x24 -> 100x30 -> 140x40) during active streaming', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 132, 36, { locale: 'en-US' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: 1700000000110,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Oscillate terminal dimensions rapidly' }],
          source: { kind: 'user' },
        }),
      })
      await setup.flush(40)
      for (const [w, h] of [
        [80, 24],
        [100, 30],
        [140, 40],
        [80, 24],
        [132, 36],
      ] as const) {
        setup.resize(w, h)
        await setup.flush(30)
      }
      const finalFrame = setup.captureCharFrame()
      expect(finalFrame).toContain('Oscillate terminal dimensions rapidly')
      expect(setup.renderer.width).toBe(132)
      expect(setup.renderer.height).toBe(36)
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('2a: cycles across all 6 DSH OpenCode themes and dark/light modes without losing transcript scroll position', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 100, 28, { locale: 'en-US' })
    try {
      harness.emitSessionEvent({ type: 'turn/start', time: 1700000000100, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: 1700000000110,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: Array.from({ length: 40 }, (_, i) => `Theme row ${i + 1}`).join('\n') }],
          source: { kind: 'user' },
        }),
      })
      await setup.flush(50)
      const sb = findTranscriptScrollBox(setup.renderer.root)
      expect(sb.scrollHeight).toBeGreaterThan(30)
      setup.mockInput.pressKey('b', { ctrl: true, meta: true })
      await setup.flush(30)
      const heldTop = sb.scrollTop

      for (const theme of ['opencode', 'tokyonight', 'catppuccin', 'gruvbox', 'nord', 'dracula'] as const) {
        harness.bridge.setTheme(theme, 'dark')
        await setup.flush(25)
      }
      harness.bridge.toggleThemeMode()
      await setup.flush(25)
      expect(harness.bridge.state.themeMode).toBe('light')
      expect(sb.scrollTop).toBe(heldTop)
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('2b: handles rapid dialog open/close stacking (/permission -> Escape -> /team -> Escape -> /schedule -> Escape) cleanly', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      for (const [cmd, expectedTitle, stepDown] of [
        ['/permission', 'Permission Mode', true],
        ['/team', 'Multi-Agent Team Board', false],
        ['/schedule', 'Schedules & Timers', false],
      ] as const) {
        await setup.mockInput.typeText(cmd)
        await setup.flush(35)
        if (stepDown) {
          setup.mockInput.pressArrow('down')
          await setup.flush(20)
        }
        setup.mockInput.pressEnter()
        await setup.flush(65)
        expect(setup.captureCharFrame()).toContain(expectedTitle)
        setup.mockInput.pressEscape()
        await setup.flush(40)
      }
      expect(setup.captureCharFrame()).not.toContain('Schedules & Timers')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('2c: keeps /import dialog open and displays inline error when given a non-ZIP or missing archive path', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    harness.bridge.importDeepseekChatArchive = async (zipPath: string) => {
      throw new Error(`Invalid archive format: ${zipPath}`)
    }
    const setup = await mountHeadlessApp(harness.bridge, 120, 34, { locale: 'en-US' })
    try {
      await setup.mockInput.typeText('/import')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(60)
      expect(setup.captureCharFrame()).toContain('Import DeepSeek Chat Archive')

      await setup.mockInput.typeText('/nonexistent/corrupt.json')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(65)
      const errFrame = setup.captureCharFrame()
      expect(errFrame).toContain('Import DeepSeek Chat Archive')
      expect(errFrame).toContain('Invalid archive format')
    } finally {
      await setup.dispose()
    }
  }, 20000)

  it('2d: boots cleanly on Home route when transcript is empty and transitions to Session on prompt submit', async () => {
    const harness = await createRealBridgeHarness({ locale: 'en-US' })
    let submittedText = ''
    harness.bridge.submitInput = async (text: string) => {
      submittedText = text
      harness.emitSessionEvent({ type: 'turn/start', time: 1700000000200, data: { turn: 1 } })
      harness.emitSessionEvent({
        type: 'user/message',
        time: 1700000000210,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
        }),
      })
    }
    const setup = await mountHeadlessApp(harness.bridge, 100, 30, { locale: 'en-US' }, { route: 'home' })
    try {
      const homeFrame = setup.captureCharFrame()
      expect(homeFrame).toContain('ctrl+p commands')
      await setup.mockInput.typeText('Launch session from Home route')
      await setup.flush(30)
      setup.mockInput.pressEnter()
      await setup.flush(80)
      expect(submittedText).toBe('Launch session from Home route')
      expect(setup.captureCharFrame()).toContain('Launch session from Home route')
    } finally {
      await setup.dispose()
    }
  }, 20000)
})

// Deterministic Mulberry32 PRNG for reproducible fuzzing
function createRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1))
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]!
}

// Independent WCAG 2.1 luminance and contrast ratio (not imported from SUT)
function independentParseHex(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '')
  if (clean.length === 3 || clean.length === 4) {
    return [
      Number.parseInt(clean[0]! + clean[0]!, 16),
      Number.parseInt(clean[1]! + clean[1]!, 16),
      Number.parseInt(clean[2]! + clean[2]!, 16),
    ]
  }
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function independentRelativeLuminance(hex: string): number {
  const [r8, g8, b8] = independentParseHex(hex)
  const lin = (c8: number): number => {
    const s = c8 / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r8) + 0.7152 * lin(g8) + 0.0722 * lin(b8)
}

function independentWcagContrast(fgHex: string, bgHex: string): number {
  const l1 = independentRelativeLuminance(fgHex)
  const l2 = independentRelativeLuminance(bgHex)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

const ASCII_ATOMS = [
  'a', 'b', 'c', 'x', 'Z', '0', '9', '-', '_', '.', '/', ':', ' ', '!', '?', '~',
] as const
const CJK_ATOMS = [
  '中', '文', '测', '试', '模', '型', '会', '话', '设', '置', '权', '限', 'Ａ', 'Ｂ', '한', '글',
] as const
const EMOJI_ZWJ_ATOMS = [
  '😀', '🚀', '✨', '🔥', '👨‍👩‍👧‍👦', '👩‍💻', '🏳️‍🌈', '⚙️',
] as const
const COMBINING_ATOMS = [
  'e\u0301', 'a\u0300\u0323', 'n\u0303', 'o\u0308', 'u\u0302',
] as const
const ANSI_ATOMS = [
  '\x1b[31m', '\x1b[0m', '\x1b[1;38;5;208m', '\x1b[4m', '\x1b]8;;https://example.com\x07link\x1b]8;;\x07',
] as const

function genFuzzTerminalString(rng: () => number, minLen = 0, maxLen = 48): string {
  const count = randInt(rng, minLen, maxLen)
  let out = ''
  for (let i = 0; i < count; i += 1) {
    const r = rng()
    if (r < 0.45) out += pick(rng, ASCII_ATOMS)
    else if (r < 0.7) out += pick(rng, CJK_ATOMS)
    else if (r < 0.82) out += pick(rng, EMOJI_ZWJ_ATOMS)
    else if (r < 0.92) out += pick(rng, COMBINING_ATOMS)
    else out += pick(rng, ANSI_ATOMS)
  }
  return out
}

const FUZZ_CASES = 600

describe('Hostile Property-Based & Fuzzing Suite (T-27)', () => {
  describe('1. Terminal Width Bounds & formatModelBadgePreservingName Monotonicity (600+ cases)', () => {
    it('fitSingleLineRow never exceeds target column budget across 600 fuzzed Unicode/CJK/Emoji/ANSI inputs (cols 20..200)', () => {
      const rng = createRng(0x1a2b3c4d)
      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const left = genFuzzTerminalString(rng, 0, 60)
        const right = genFuzzTerminalString(rng, 0, 60)
        const cols = randInt(rng, 20, 200)
        const minGap = randInt(rng, 1, 4)

        const row = fitSingleLineRow(left, right, cols, minGap)
        const measured = measureTerminalColumns(row)
        expect(
          measured,
          `case=${String(i)} cols=${String(cols)} minGap=${String(minGap)} left=${JSON.stringify(left)} right=${JSON.stringify(right)} row=${JSON.stringify(row)}`,
        ).toBeLessThanOrEqual(cols)
        expect(row).not.toMatch(/[\r\n\x1b]/)
      }
    })

    it('wrapFixedWidthLines keeps every wrapped line within budget across 600 fuzzed inputs (cols 20..200)', () => {
      const rng = createRng(0x2b3c4d5e)
      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const raw =
          genFuzzTerminalString(rng, 0, 120) +
          (rng() < 0.3 ? '\n' + genFuzzTerminalString(rng, 0, 50) : '')
        const cols = randInt(rng, 20, 200)
        const lines = wrapFixedWidthLines(raw, cols)

        for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
          const line = lines[lineIdx]!
          const measured = measureTerminalColumns(line)
          expect(
            measured,
            `case=${String(i)} lineIdx=${String(lineIdx)} cols=${String(cols)} line=${JSON.stringify(line)}`,
          ).toBeLessThanOrEqual(cols)
          expect(line).not.toMatch(/[\r\n\x1b]/)
        }
      }
    })

    it('formatModelBadgePreservingName is width-safe and monotonically non-decreasing in column width across 20..200 (600 cases)', () => {
      const rng = createRng(0x3c4d5e6f)
      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const provider = rng() < 0.1 ? '' : genFuzzTerminalString(rng, 1, 24)
        const model = rng() < 0.05 ? '' : genFuzzTerminalString(rng, 1, 64)
        const cleanModel = model
          .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
          .replace(/[\r\n]+/g, ' ')
          .trim()

        let prevWidth = -1
        for (let cols = 20; cols <= 200; cols += 1) {
          const badge = formatModelBadgePreservingName(provider, model, cols)
          const width = measureTerminalColumns(badge)

          expect(
            width,
            `width bound failed case=${String(i)} cols=${String(cols)} provider=${JSON.stringify(provider)} model=${JSON.stringify(model)} badge=${JSON.stringify(badge)}`,
          ).toBeLessThanOrEqual(cols)

          expect(
            width,
            `monotonicity failed case=${String(i)} cols=${String(cols)} prevWidth=${String(prevWidth)} width=${String(width)} provider=${JSON.stringify(provider)} model=${JSON.stringify(model)}`,
          ).toBeGreaterThanOrEqual(prevWidth)

          if (cleanModel.length > 0 && measureTerminalColumns(cleanModel) <= cols) {
            expect(
              badge.endsWith(cleanModel),
              `model name lost when it fits: case=${String(i)} cols=${String(cols)} cleanModel=${JSON.stringify(cleanModel)} badge=${JSON.stringify(badge)}`,
            ).toBe(true)
          }

          prevWidth = width
        }
      }
    }, 20_000)
  })

  describe('2. Independent WCAG 2.1 Contrast & Bipolar Scrim Exhaustive Matrix (12 themes)', () => {
    const TEXT_FG_KEYS = [
      'fgPrimary',
      'fgSecondary',
      'fgMuted',
      'fgAccent',
      'fgSuccess',
      'fgWarning',
      'fgDanger',
    ] as const
    const SURFACE_KEYS = ['bgBase', 'bgPanel', 'bgElevated', 'bgSelected'] as const
    const MODES = ['dark', 'light'] as const

    it('checks all 12 themes x 7 foregrounds x 4 surfaces (336 pairs >= 4.5:1) and 48 fgSubtle pairs (>= 3.0:1)', () => {
      let textPairCount = 0
      let subtlePairCount = 0

      for (const themeName of THEME_NAMES) {
        for (const mode of MODES) {
          const palette = getThemePalette(themeName, mode)
          for (const bgKey of SURFACE_KEYS) {
            const bgHex = palette[bgKey]
            for (const fgKey of TEXT_FG_KEYS) {
              const fgHex = palette[fgKey]
              const ratio = independentWcagContrast(fgHex, bgHex)
              textPairCount += 1
              expect(
                ratio,
                `${themeName}/${mode} ${fgKey}(${fgHex}) on ${bgKey}(${bgHex}) ratio=${ratio.toFixed(2)} < 4.5`,
              ).toBeGreaterThanOrEqual(4.5)
            }

            const subtleRatio = independentWcagContrast(palette.fgSubtle, bgHex)
            subtlePairCount += 1
            expect(
              subtleRatio,
              `${themeName}/${mode} fgSubtle(${palette.fgSubtle}) on ${bgKey}(${bgHex}) ratio=${subtleRatio.toFixed(2)} < 3.0`,
            ).toBeGreaterThanOrEqual(3.0)
          }
        }
      }

      expect(textPairCount).toBe(336)
      expect(subtlePairCount).toBe(48)
    })

    it('verifies dimThemePalette polarity preservation and borderModal >= 3.0:1 against dimmed scrim across all 12 themes', () => {
      for (const themeName of THEME_NAMES) {
        for (const mode of MODES) {
          const palette = getThemePalette(themeName, mode)
          const dimmed = dimThemePalette(palette)
          const origL = independentRelativeLuminance(palette.bgBase)
          const dimL = independentRelativeLuminance(dimmed.bgBase)

          if (mode === 'light') {
            expect(
              dimL,
              `light theme ${themeName} inverted below L=0.5: origL=${origL.toFixed(3)} dimL=${dimL.toFixed(3)} (${dimmed.bgBase})`,
            ).toBeGreaterThanOrEqual(0.5)
          } else {
            expect(
              dimL,
              `dark theme ${themeName} brightened or >= 0.5: origL=${origL.toFixed(3)} dimL=${dimL.toFixed(3)}`,
            ).toBeLessThan(0.5)
            expect(dimL).toBeLessThanOrEqual(origL)
          }

          const modalBorderRatio = independentWcagContrast(palette.borderModal, dimmed.bgBase)
          expect(
            modalBorderRatio,
            `${themeName}/${mode} borderModal(${palette.borderModal}) on dimmed.bgBase(${dimmed.bgBase}) ratio=${modalBorderRatio.toFixed(2)} < 3.0`,
          ).toBeGreaterThanOrEqual(3.0)
        }
      }
    })
  })

  describe('3. L1 Drawer Height Conservation Fuzzing & Exhaustive Grid (H_transcript >= 6)', () => {
    it('enforces H_transcript >= 6 and exact row conservation across exhaustive [20..100] x [1..4] x [0..4] x [1..12] (19,440 states)', () => {
      let checked = 0
      for (let terminalRows = 20; terminalRows <= 100; terminalRows += 1) {
        for (let outerRows = 1; outerRows <= 4; outerRows += 1) {
          for (let padRows = 0; padRows <= 4; padRows += 1) {
            for (let composerRows = 1; composerRows <= 12; composerRows += 1) {
              const budget = computeL1DrawerBudget(terminalRows, outerRows, padRows, composerRows)
              checked += 1

              expect(
                budget.transcriptRows,
                `H_transcript < 6 at T=${String(terminalRows)}, outer=${String(outerRows)}, pad=${String(padRows)}, comp=${String(composerRows)}: ${JSON.stringify(budget)}`,
              ).toBeGreaterThanOrEqual(6)

              expect(budget.maxDrawerRows).toBeGreaterThanOrEqual(1)
              expect(budget.effectiveComposerRows).toBeGreaterThanOrEqual(1)
              expect(budget.effectivePadRows).toBeGreaterThanOrEqual(0)

              const total =
                outerRows +
                budget.effectivePadRows +
                budget.effectiveComposerRows +
                budget.maxDrawerRows +
                budget.transcriptRows
              expect(total).toBe(terminalRows)

              if (terminalRows < 24) {
                expect(budget.maxDrawerRows).toBeLessThanOrEqual(8)
              } else {
                expect(budget.maxDrawerRows).toBeLessThanOrEqual(
                  Math.min(14, Math.floor(0.45 * terminalRows)),
                )
              }
            }
          }
        }
      }
      expect(checked).toBe(19440)
    })
  })

  describe('4. Tokenized Model Search, Stage-2 Completion & Status Localization Fuzzing (600+ cases)', () => {
    const SAMPLE_MODELS: ModelOption[] = [
      {
        id: 'openrouter/anthropic/claude-3.7-sonnet:thinking',
        provider: 'openrouter',
        providerId: 'openrouter',
        providerLabel: 'OpenRouter',
        model: 'anthropic/claude-3.7-sonnet:thinking',
        modelId: 'anthropic/claude-3.7-sonnet:thinking',
        displayName: 'Claude 3.7 Sonnet (Thinking)',
        label: 'Claude 3.7 Sonnet (Thinking)',
        variants: ['thinking'],
        effortLevels: ['low', 'medium', 'high'],
        isCurrent: true,
      },
      {
        id: 'deepseek/deepseek-reasoner',
        provider: 'deepseek',
        providerId: 'deepseek',
        providerLabel: 'DeepSeek',
        model: 'deepseek-reasoner',
        modelId: 'deepseek-reasoner',
        displayName: 'DeepSeek R1 Reasoner',
        label: 'DeepSeek R1 Reasoner',
        effortLevels: ['medium', 'high'],
        isCurrent: false,
      },
      {
        id: 'openai/gpt-4o-mini',
        provider: 'openai',
        providerId: 'openai',
        providerLabel: 'OpenAI',
        model: 'gpt-4o-mini',
        modelId: 'gpt-4o-mini',
        displayName: 'GPT-4o Mini',
        label: 'GPT-4o Mini',
        isCurrent: false,
      },
    ]

    it('fuzzes scoreTokenizedModelMatch and filterAndRankModels for order-independence, case-insensitivity, and empty/punctuation safety (600 cases)', () => {
      const rng = createRng(0x4d5e6f70)
      const TOKENS = [
        'openrouter', 'claude', 'think', 'thinking', 'sonnet', 'deepseek', 'reasoner', 'r1',
        'openai', 'gpt', '4o', 'mini', 'high', 'medium', 'low', ':thinking', 'anthropic',
        '!!!', '///', '...', '   ', 'unknown-xyz', '中文',
      ] as const

      expect(filterAndRankModels(SAMPLE_MODELS, '')).toEqual(SAMPLE_MODELS)
      expect(filterAndRankModels(SAMPLE_MODELS, '   ')).toEqual(SAMPLE_MODELS)

      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const tokenCount = randInt(rng, 0, 4)
        const picked: string[] = []
        for (let t = 0; t < tokenCount; t += 1) {
          picked.push(pick(rng, TOKENS))
        }
        const query = picked.join(' ')
        const reversed = [...picked].reverse().join(' ')

        const ranked = filterAndRankModels(SAMPLE_MODELS, query)
        expect(Array.isArray(ranked)).toBe(true)
        expect(ranked.length).toBeLessThanOrEqual(SAMPLE_MODELS.length)

        for (const entry of SAMPLE_MODELS) {
          const s1 = scoreTokenizedModelMatch(entry, query)
          const s2 = scoreTokenizedModelMatch(entry, query.toUpperCase())
          const s3 = scoreTokenizedModelMatch(entry, reversed)

          expect(Number.isFinite(s1)).toBe(true)
          expect(s1).toBeGreaterThanOrEqual(0)
          expect(s2).toBe(s1)
          if (query.trim().length > 0) {
            expect(s1 > 0).toBe(s3 > 0)
          }
        }
      }
    })

    it('fuzzes completeSlashCommandArgs across all completable commands and random prefixes (600 cases)', () => {
      const rng = createRng(0x5e6f7081)
      const COMMANDS = [
        'goal', 'permission', 'model', 'theme', 'themes', 'preset', 'effort',
        'plan', 'team', 'feedback', 'export', 'apikey', 'fork', 'unknown-cmd', '',
      ] as const
      const PREFIXES = [
        '', ' ', 'p', 'PA', 'on', 'off', 'dark', 'opencode ', 'opencode d',
        'high', 'danger', 'claude', 'DEEP', '1', 'nonexistent!@#', '中文',
      ] as const

      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const cmd = pick(rng, COMMANDS)
        const prefix = rng() < 0.7 ? pick(rng, PREFIXES) : genFuzzTerminalString(rng, 0, 20)
        const locale = rng() < 0.5 ? 'zh-CN' : 'en-US'

        const result = completeSlashCommandArgs(cmd, prefix, { locale }, undefined, undefined, locale)
        expect(Array.isArray(result)).toBe(true)
        for (const item of result) {
          expect(typeof item.value).toBe('string')
          expect(typeof item.label).toBe('string')
          expect(item.value.length).toBeGreaterThan(0)
        }
      }
    })

    it('verifies all 11+ contract status enums localize to zh-CN and fuzzes localizeStatusEnum (600 cases)', () => {
      const CONTRACT_ENUMS = [
        'connected', 'idle', 'completed', 'pending', 'running', 'active',
        'allow', 'ask', 'deny', 'high', 'medium', 'low', 'seq',
      ] as const

      for (const en of CONTRACT_ENUMS) {
        const zh = localizeStatusEnum(en, 'zh-CN')
        expect(zh, `enum ${en} did not localize in zh-CN`).not.toBe(en)
        expect(zh.length).toBeGreaterThan(0)
        expect(localizeStatusEnum(en.toUpperCase(), 'zh-CN')).toBe(zh)
        expect(localizeStatusEnum(`  ${en}  `, 'zh-CN')).toBe(zh)
        expect(localizeStatusEnum(en, 'en-US')).toBe(en)
      }

      expect(localizeStatusEnum('seq 42', 'zh-CN')).toBe('序号 42')
      expect(localizeStatusEnum('seq:7', 'zh-CN')).toBe('序号:7')

      const rng = createRng(0x6f708192)
      for (let i = 0; i < FUZZ_CASES; i += 1) {
        const raw = rng() < 0.2 ? '' : genFuzzTerminalString(rng, 0, 24)
        const locale = rng() < 0.5 ? 'zh-CN' : 'en-US'
        const out = localizeStatusEnum(raw, locale)
        expect(typeof out).toBe('string')
      }
    })
  })
})
