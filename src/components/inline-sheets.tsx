/**
 * Retired custom imitation inline action drawer JSX shells (replaced 1:1 by authentic upstream
 * OpenCode TUI `PermissionPrompt` and `FormPrompt` in `src/upstream/tui/routes/session/`).
 * Retains pure non-JSX budget calculation helper referenced by legacy unit specs prior to M4 migration.
 */
export interface L1DrawerBudget {
  readonly maxDrawerRows: number
  readonly transcriptRows: number
  readonly effectivePadRows: number
  readonly effectiveComposerRows: number
}

export function computeL1DrawerBudget(
  terminalRows: number,
  outerRows = 2,
  padRows = 1,
  composerRows = 4,
): L1DrawerBudget {
  const safeTerminal = Math.max(1, Math.floor(Number.isFinite(terminalRows) ? terminalRows : 24))
  const safeOuter = Math.max(0, Math.floor(Number.isFinite(outerRows) ? outerRows : 0))
  const rawPad = Math.max(0, Math.floor(Number.isFinite(padRows) ? padRows : 0))
  const rawComposer = Math.max(1, Math.floor(Number.isFinite(composerRows) ? composerRows : 4))

  let effectivePadRows = rawPad
  let effectiveComposerRows = rawComposer

  const minInnerForConservation = 11
  let innerAvailable = safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows
  if (safeTerminal >= 20 && innerAvailable < minInnerForConservation) {
    const shedPad = Math.min(effectivePadRows, minInnerForConservation - innerAvailable)
    effectivePadRows -= shedPad
    innerAvailable += shedPad
  }
  if (safeTerminal >= 20 && innerAvailable < minInnerForConservation) {
    const minComposer = Math.min(
      effectiveComposerRows,
      Math.max(1, safeTerminal - safeOuter - minInnerForConservation),
    )
    effectiveComposerRows = Math.max(
      minComposer,
      effectiveComposerRows - (minInnerForConservation - innerAvailable),
    )
    innerAvailable = safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows
  }

  const targetDrawerRows = safeTerminal < 24 ? 8 : Math.min(14, Math.floor(0.45 * safeTerminal))
  const budgetCap = Math.max(5, safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows - 6)
  let maxDrawerRows = Math.min(targetDrawerRows, budgetCap)

  if (safeTerminal >= 20 && safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows - maxDrawerRows < 6) {
    maxDrawerRows = Math.max(1, safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows - 6)
  }

  const transcriptRows = Math.max(
    0,
    safeTerminal - safeOuter - effectivePadRows - effectiveComposerRows - maxDrawerRows,
  )

  return {
    maxDrawerRows,
    transcriptRows,
    effectivePadRows,
    effectiveComposerRows,
  }
}
