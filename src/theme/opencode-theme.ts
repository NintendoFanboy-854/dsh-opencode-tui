/**
 * Layer 1 (`theme`): OpenCode multi-theme catalog (WCAG 2.1 calibrated dark and light palettes),
 * perceptual bipolar modal scrim dimming, `Home` 4-row half-block pixel wordmark with 25%-tinted
 * inner shadow markers, `Ctrl+X` leader chord state machine, and pure width-safe terminal formatters.
 */

import type {
  KeybindActionId,
  KeybindDescriptor,
  SemanticThemePalette,
  ThemeCatalogEntry,
  ThemeColor,
  ThemeModeName,
  ThemeName,
} from '../types.ts'

/** Extended semantic theme palette with primary/secondary foreground aliases and modal border token. */
export interface ThemePalette extends SemanticThemePalette {
  readonly fgPrimary: ThemeColor
  readonly fgSecondary: ThemeColor
  readonly borderModal: ThemeColor
}

interface CalibratedThemeCatalogEntry extends ThemeCatalogEntry {
  readonly dark: ThemePalette
  readonly light: ThemePalette
}

const DARK_MODAL_BORDER_COLOR: ThemeColor = '#6e6e6e'
const LIGHT_MODAL_BORDER_COLOR: ThemeColor = '#5e5e5e'

/** Ordered list of supported OpenCode theme identifiers. */
export const THEME_NAMES: readonly ThemeName[] = [
  'opencode',
  'tokyonight',
  'catppuccin',
  'dracula',
  'gruvbox',
  'nord',
]

/** Default OpenCode dark palette calibrated to WCAG 2.1 AA across all 4 background surfaces. */
export const OPENCODE_DARK_PALETTE: ThemePalette = {
  themeName: 'opencode',
  mode: 'dark',
  bgBase: '#0a0a0a',
  bgPanel: '#141414',
  bgElevated: '#1e1e1e',
  bgSelected: '#262626',
  bgInput: '#141414',
  fgBase: '#eeeeee',
  fgPrimary: '#eeeeee',
  fgSecondary: '#c3c3c3',
  fgMuted: '#8e8e8e',
  fgSubtle: '#717171',
  fgAccent: '#fab283',
  fgOnAccent: '#0a0a0a',
  fgSuccess: '#7fd88f',
  fgWarning: '#f5a742',
  fgDanger: '#e06c75',
  borderBase: '#2a2a2a',
  borderFocused: '#484848',
  borderAccent: '#fab283',
  borderModal: DARK_MODAL_BORDER_COLOR,
}

/** Default OpenCode light palette calibrated with monotonic low-glare surface steps and WCAG AA/AAA contrast. */
export const OPENCODE_LIGHT_PALETTE: ThemePalette = {
  themeName: 'opencode',
  mode: 'light',
  bgBase: '#ffffff',
  bgPanel: '#f8f8f8',
  bgElevated: '#f0f0f0',
  bgSelected: '#e5e5e5',
  bgInput: '#f8f8f8',
  fgBase: '#1a1a1a',
  fgPrimary: '#1a1a1a',
  fgSecondary: '#3c3c3c',
  fgMuted: '#666666',
  fgSubtle: '#818181',
  fgAccent: '#235db0',
  fgOnAccent: '#ffffff',
  fgSuccess: '#28733e',
  fgWarning: '#8f5a10',
  fgDanger: '#c2282d',
  borderBase: '#d4d4d4',
  borderFocused: '#a0a0a0',
  borderAccent: '#235db0',
  borderModal: LIGHT_MODAL_BORDER_COLOR,
}

const TOKYONIGHT_DARK_PALETTE: ThemePalette = {
  themeName: 'tokyonight',
  mode: 'dark',
  bgBase: '#16161e',
  bgPanel: '#1a1b26',
  bgElevated: '#222436',
  bgSelected: '#292e42',
  bgInput: '#1a1b26',
  fgBase: '#c8d3f5',
  fgPrimary: '#c8d3f5',
  fgSecondary: '#adb7dc',
  fgMuted: '#8d95be',
  fgSubtle: '#6d77a3',
  fgAccent: '#82aaff',
  fgOnAccent: '#16161e',
  fgSuccess: '#c3e88d',
  fgWarning: '#ff966c',
  fgDanger: '#ff757f',
  borderBase: '#2f3549',
  borderFocused: '#545c7e',
  borderAccent: '#82aaff',
  borderModal: DARK_MODAL_BORDER_COLOR,
}

const TOKYONIGHT_LIGHT_PALETTE: ThemePalette = {
  themeName: 'tokyonight',
  mode: 'light',
  bgBase: '#e6e7ed',
  bgPanel: '#dcdee6',
  bgElevated: '#d1d4de',
  bgSelected: '#c4c8d4',
  bgInput: '#dcdee6',
  fgBase: '#1f2335',
  fgPrimary: '#1f2335',
  fgSecondary: '#333850',
  fgMuted: '#4c5170',
  fgSubtle: '#676d7e',
  fgAccent: '#1850a4',
  fgOnAccent: '#ffffff',
  fgSuccess: '#3f5b26',
  fgWarning: '#824200',
  fgDanger: '#a3153e',
  borderBase: '#b8bcc9',
  borderFocused: '#737a8c',
  borderAccent: '#1850a4',
  borderModal: LIGHT_MODAL_BORDER_COLOR,
}

const CATPPUCCIN_DARK_PALETTE: ThemePalette = {
  themeName: 'catppuccin',
  mode: 'dark',
  bgBase: '#11111b',
  bgPanel: '#181825',
  bgElevated: '#1e1e2e',
  bgSelected: '#2a2b3d',
  bgInput: '#181825',
  fgBase: '#cdd6f4',
  fgPrimary: '#cdd6f4',
  fgSecondary: '#b3bbd6',
  fgMuted: '#9399b2',
  fgSubtle: '#71768d',
  fgAccent: '#89b4fa',
  fgOnAccent: '#11111b',
  fgSuccess: '#a6e3a1',
  fgWarning: '#f9e2af',
  fgDanger: '#f38ba8',
  borderBase: '#313244',
  borderFocused: '#45475a',
  borderAccent: '#89b4fa',
  borderModal: DARK_MODAL_BORDER_COLOR,
}

const CATPPUCCIN_LIGHT_PALETTE: ThemePalette = {
  themeName: 'catppuccin',
  mode: 'light',
  bgBase: '#eff1f5',
  bgPanel: '#e6e9ef',
  bgElevated: '#dce0e8',
  bgSelected: '#cfd4df',
  bgInput: '#e6e9ef',
  fgBase: '#2c2f44',
  fgPrimary: '#2c2f44',
  fgSecondary: '#3f4258',
  fgMuted: '#575970',
  fgSubtle: '#717489',
  fgAccent: '#0a4ed7',
  fgOnAccent: '#ffffff',
  fgSuccess: '#28681b',
  fgWarning: '#814f0d',
  fgDanger: '#b50d31',
  borderBase: '#ccd0da',
  borderFocused: '#9ca0b0',
  borderAccent: '#0a4ed7',
  borderModal: LIGHT_MODAL_BORDER_COLOR,
}

const DRACULA_DARK_PALETTE: ThemePalette = {
  themeName: 'dracula',
  mode: 'dark',
  bgBase: '#1e1f29',
  bgPanel: '#252734',
  bgElevated: '#2d3040',
  bgSelected: '#383b4e',
  bgInput: '#252734',
  fgBase: '#f8f8f2',
  fgPrimary: '#f8f8f2',
  fgSecondary: '#cfd3e0',
  fgMuted: '#9da6cb',
  fgSubtle: '#7987b1',
  fgAccent: '#bd93f9',
  fgOnAccent: '#1e1f29',
  fgSuccess: '#50fa7b',
  fgWarning: '#f1fa8c',
  fgDanger: '#ff8282',
  borderBase: '#383b4e',
  borderFocused: '#6272a4',
  borderAccent: '#bd93f9',
  borderModal: DARK_MODAL_BORDER_COLOR,
}

const DRACULA_LIGHT_PALETTE: ThemePalette = {
  themeName: 'dracula',
  mode: 'light',
  bgBase: '#f8f8f2',
  bgPanel: '#efefea',
  bgElevated: '#e5e5df',
  bgSelected: '#d9d9d2',
  bgInput: '#efefea',
  fgBase: '#282a36',
  fgPrimary: '#282a36',
  fgSecondary: '#3b4157',
  fgMuted: '#525c80',
  fgSubtle: '#707899',
  fgAccent: '#6c3ec1',
  fgOnAccent: '#ffffff',
  fgSuccess: '#1f6b33',
  fgWarning: '#805500',
  fgDanger: '#b32626',
  borderBase: '#c8c8c0',
  borderFocused: '#8c90a6',
  borderAccent: '#6c3ec1',
  borderModal: LIGHT_MODAL_BORDER_COLOR,
}

const GRUVBOX_DARK_PALETTE: ThemePalette = {
  themeName: 'gruvbox',
  mode: 'dark',
  bgBase: '#1d2021',
  bgPanel: '#282828',
  bgElevated: '#32302f',
  bgSelected: '#3c3836',
  bgInput: '#282828',
  fgBase: '#ebdbb2',
  fgPrimary: '#ebdbb2',
  fgSecondary: '#d0c1a1',
  fgMuted: '#afa18d',
  fgSubtle: '#908175',
  fgAccent: '#89aa9d',
  fgOnAccent: '#1d2021',
  fgSuccess: '#b8bb26',
  fgWarning: '#fe8019',
  fgDanger: '#fc7d6e',
  borderBase: '#3c3836',
  borderFocused: '#665c54',
  borderAccent: '#89aa9d',
  borderModal: DARK_MODAL_BORDER_COLOR,
}

const GRUVBOX_LIGHT_PALETTE: ThemePalette = {
  themeName: 'gruvbox',
  mode: 'light',
  bgBase: '#fbf1c7',
  bgPanel: '#f2e5bc',
  bgElevated: '#e6d7ad',
  bgSelected: '#d5c4a1',
  bgInput: '#f2e5bc',
  fgBase: '#282828',
  fgPrimary: '#282828',
  fgSecondary: '#3a3735',
  fgMuted: '#504945',
  fgSubtle: '#76695f',
  fgAccent: '#065969',
  fgOnAccent: '#fbf1c7',
  fgSuccess: '#575309',
  fgWarning: '#923103',
  fgDanger: '#9d0006',
  borderBase: '#c9b896',
  borderFocused: '#928374',
  borderAccent: '#065969',
  borderModal: LIGHT_MODAL_BORDER_COLOR,
}

const NORD_DARK_PALETTE: ThemePalette = {
  themeName: 'nord',
  mode: 'dark',
  bgBase: '#242933',
  bgPanel: '#2e3440',
  bgElevated: '#363d4c',
  bgSelected: '#41495b',
  bgInput: '#2e3440',
  fgBase: '#eceff4',
  fgPrimary: '#eceff4',
  fgSecondary: '#d1d7e0',
  fgMuted: '#b1bac8',
  fgSubtle: '#8f98a8',
  fgAccent: '#88c0d0',
  fgOnAccent: '#242933',
  fgSuccess: '#a7c190',
  fgWarning: '#ebcb8b',
  fgDanger: '#f8a3ab',
  borderBase: '#3b4252',
  borderFocused: '#4c566a',
  borderAccent: '#88c0d0',
  borderModal: DARK_MODAL_BORDER_COLOR,
}

const NORD_LIGHT_PALETTE: ThemePalette = {
  themeName: 'nord',
  mode: 'light',
  bgBase: '#eceff4',
  bgPanel: '#e5e9f0',
  bgElevated: '#dce1ea',
  bgSelected: '#d0d7e3',
  bgInput: '#e5e9f0',
  fgBase: '#2e3440',
  fgPrimary: '#2e3440',
  fgSecondary: '#3c4353',
  fgMuted: '#4c566a',
  fgSubtle: '#68738a',
  fgAccent: '#395f88',
  fgOnAccent: '#eceff4',
  fgSuccess: '#386739',
  fgWarning: '#8b4b31',
  fgDanger: '#a33641',
  borderBase: '#c4ccd9',
  borderFocused: '#8b95a7',
  borderAccent: '#395f88',
  borderModal: LIGHT_MODAL_BORDER_COLOR,
}

/** Complete catalog of 6 OpenCode themes in both dark and light modes. */
export const THEME_CATALOG: Readonly<Record<ThemeName, CalibratedThemeCatalogEntry>> = {
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    dark: OPENCODE_DARK_PALETTE,
    light: OPENCODE_LIGHT_PALETTE,
  },
  tokyonight: {
    id: 'tokyonight',
    label: 'Tokyo Night',
    dark: TOKYONIGHT_DARK_PALETTE,
    light: TOKYONIGHT_LIGHT_PALETTE,
  },
  catppuccin: {
    id: 'catppuccin',
    label: 'Catppuccin',
    dark: CATPPUCCIN_DARK_PALETTE,
    light: CATPPUCCIN_LIGHT_PALETTE,
  },
  dracula: {
    id: 'dracula',
    label: 'Dracula',
    dark: DRACULA_DARK_PALETTE,
    light: DRACULA_LIGHT_PALETTE,
  },
  gruvbox: {
    id: 'gruvbox',
    label: 'Gruvbox',
    dark: GRUVBOX_DARK_PALETTE,
    light: GRUVBOX_LIGHT_PALETTE,
  },
  nord: {
    id: 'nord',
    label: 'Nord',
    dark: NORD_DARK_PALETTE,
    light: NORD_LIGHT_PALETTE,
  },
}

/** Left (`dsh`, 12 cols) 4-row half-block pixel wordmark modelled after `opencode-ref/packages/tui/src/logo.ts`. */
export const DSH_LOGO_LEFT_LINES: readonly string[] = [
  '   ▄     ▄  ',
  '█▀▀█ █▀▀ █▀▄',
  '█__█ ▀▀█ █_█',
  '▀▀▀▀ ▀▀▀ ▀~▀',
]

/** Right (`harness`, 29 cols; total width 42 cols <= 44) 4-row half-block pixel wordmark for the `Home` view. */
export const DSH_LOGO_RIGHT_LINES: readonly string[] = [
  '▄                            ',
  '█▀▄ ▀▀▀█ █▀▀ █▀▄ █▀▀█ █▀▀ █▀▀',
  '█_█ █^^█ █_  █_█ █^^^ ▀▀█ ▀▀█',
  '▀~▀ ▀▀▀▀ ▀   ▀~▀ ▀▀▀▀ ▀▀▀ ▀▀▀',
]

function parseHexRgb(hex: string): readonly [number, number, number] {
  const clean = hex.trim().replace(/^#/, '')
  if (clean.length === 3 || clean.length === 4) {
    const r = Number.parseInt(`${clean[0]}${clean[0]}`, 16)
    const g = Number.parseInt(`${clean[1]}${clean[1]}`, 16)
    const b = Number.parseInt(`${clean[2]}${clean[2]}`, 16)
    return [
      Number.isFinite(r) ? r : 0,
      Number.isFinite(g) ? g : 0,
      Number.isFinite(b) ? b : 0,
    ]
  }
  if (clean.length < 6) return [0, 0, 0]
  const r = Number.parseInt(clean.slice(0, 2), 16)
  const g = Number.parseInt(clean.slice(2, 4), 16)
  const b = Number.parseInt(clean.slice(4, 6), 16)
  return [
    Number.isFinite(r) ? r : 0,
    Number.isFinite(g) ? g : 0,
    Number.isFinite(b) ? b : 0,
  ]
}

function clampByteHex(channel: number): string {
  return Math.max(0, Math.min(255, Math.round(channel)))
    .toString(16)
    .padStart(2, '0')
}

function formatHexRgb(r: number, g: number, b: number): string {
  return `#${clampByteHex(r)}${clampByteHex(g)}${clampByteHex(b)}`
}

/** Compute WCAG 2.1 relative luminance (`0.0` black to `1.0` white) for an sRGB hex color. */
export function relativeLuminance(hex: string): number {
  const [r8, g8, b8] = parseHexRgb(hex)
  const linearize = (channel8: number): number => {
    const s = channel8 / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linearize(r8) + 0.7152 * linearize(g8) + 0.0722 * linearize(b8)
}

/** Compute WCAG 2.1 contrast ratio (`1.0` to `21.0`) between two sRGB hex colors. */
export function wcagContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

/** Return `true` when `theme.bgBase` has WCAG relative luminance `< 0.5`. */
export function isDarkTheme(theme: { readonly bgBase: ThemeColor }): boolean {
  return relativeLuminance(theme.bgBase) < 0.5
}

/** Resolve semantic modal border token (`#6e6e6e` on dark themes, `>= 3.0:1` dark neutral on light themes). */
export function resolveModalBorderColor(theme: {
  readonly bgBase: ThemeColor
  readonly borderModal?: ThemeColor
}): ThemeColor {
  if (typeof theme.borderModal === 'string' && theme.borderModal.trim().length > 0) {
    return theme.borderModal
  }
  return isDarkTheme(theme) ? DARK_MODAL_BORDER_COLOR : LIGHT_MODAL_BORDER_COLOR
}

/** Blend `baseHex` toward `tintHex` by `factor` (e.g. `0.25` for OpenCode logo inner shadow cells). */
export function tintHexColor(baseHex: string, tintHex: string, factor = 0.25): string {
  const clamped = Math.max(0, Math.min(1, factor))
  const [br, bg, bb] = parseHexRgb(baseHex)
  const [tr, tg, tb] = parseHexRgb(tintHex)
  return formatHexRgb(
    br + (tr - br) * clamped,
    bg + (tg - bg) * clamped,
    bb + (tb - bb) * clamped,
  )
}

/** Resolve a calibrated theme palette by OpenCode theme identifier and mode. */
export function getThemePalette(themeName: ThemeName, mode: ThemeModeName): ThemePalette {
  const entry = THEME_CATALOG[themeName] ?? THEME_CATALOG.opencode
  return mode === 'light' ? entry.light : entry.dark
}

/**
 * Perceptually dim `theme` for modal scrim backgrounds while preserving underlying wide CJK glyphs:
 * - Dark themes (`isDarkTheme(theme)`): scale RGB toward deep background (`round(0.45 * C)` or explicit `factor`).
 * - Light themes: linearly interpolate RGB toward `#d8d8d8` (`round(0.62 * C + 0.38 * 216)`) so `#ffffff -> #f0f0f0`
 *   without inverting polarity into dark mode.
 */
export function dimThemePalette(
  theme: SemanticThemePalette & Partial<Pick<ThemePalette, 'fgPrimary' | 'fgSecondary' | 'borderModal'>>,
  factor?: number,
): ThemePalette {
  const dark = isDarkTheme(theme)
  const darkScale =
    factor !== undefined && Number.isFinite(factor) ? Math.max(0, Math.min(1, factor)) : 0.45
  const dim = (hex: string): string => {
    const [r, g, b] = parseHexRgb(hex)
    if (dark) {
      return formatHexRgb(darkScale * r, darkScale * g, darkScale * b)
    }
    return formatHexRgb(
      0.62 * r + 0.38 * 216,
      0.62 * g + 0.38 * 216,
      0.62 * b + 0.38 * 216,
    )
  }
  const primary = theme.fgPrimary ?? theme.fgBase
  const secondary = theme.fgSecondary ?? theme.fgBase
  const modalBorder = resolveModalBorderColor(theme)
  return {
    themeName: theme.themeName,
    mode: theme.mode,
    bgBase: dim(theme.bgBase),
    bgPanel: dim(theme.bgPanel),
    bgElevated: dim(theme.bgElevated),
    bgSelected: dim(theme.bgSelected),
    bgInput: dim(theme.bgInput),
    fgBase: dim(theme.fgBase),
    fgPrimary: dim(primary),
    fgSecondary: dim(secondary),
    fgMuted: dim(theme.fgMuted),
    fgSubtle: dim(theme.fgSubtle),
    fgAccent: dim(theme.fgAccent),
    fgOnAccent: dim(theme.fgOnAccent),
    fgSuccess: dim(theme.fgSuccess),
    fgWarning: dim(theme.fgWarning),
    fgDanger: dim(theme.fgDanger),
    borderBase: dim(theme.borderBase),
    borderFocused: dim(theme.borderFocused),
    borderAccent: dim(theme.borderAccent),
    borderModal: dim(modalBorder),
  }
}

/** Default timeout window in milliseconds for `Ctrl+X` leader chords. */
export const DEFAULT_LEADER_TIMEOUT_MS = 1500

/** Shortcut descriptors displayed in the help dialog and command palette. */
export const DEFAULT_KEYBINDS: readonly KeybindDescriptor[] = [
  {
    id: 'submit',
    keyDisplay: 'Enter',
    description: 'Submit prompt in active mode',
    isLeaderChord: false,
  },
  {
    id: 'steer',
    keyDisplay: 'Alt+Enter',
    description: 'Steer running agent immediately',
    isLeaderChord: false,
  },
  {
    id: 'cancel_turn',
    keyDisplay: 'Esc',
    description: 'Interrupt active turn or close popup',
    isLeaderChord: false,
  },
  {
    id: 'open_palette',
    keyDisplay: 'Ctrl+P',
    description: 'Open command palette',
    isLeaderChord: false,
  },
  {
    id: 'open_sessions',
    keyDisplay: 'Ctrl+O / Ctrl+X l',
    description: 'List and switch sessions',
    isLeaderChord: true,
  },
  {
    id: 'new_session',
    keyDisplay: 'Ctrl+X n',
    description: 'Create a new session',
    isLeaderChord: true,
  },
  {
    id: 'open_models',
    keyDisplay: 'Ctrl+X m',
    description: 'Select provider and model',
    isLeaderChord: true,
  },
  {
    id: 'open_account',
    keyDisplay: 'Ctrl+X a',
    description: 'Open account, OAuth, and API key center',
    isLeaderChord: true,
  },
  {
    id: 'toggle_plan_mode',
    keyDisplay: 'Ctrl+X p',
    description: 'Toggle plan collaboration mode',
    isLeaderChord: true,
  },
  {
    id: 'cycle_effort',
    keyDisplay: 'Ctrl+X e',
    description: 'Cycle model reasoning effort',
    isLeaderChord: true,
  },
  {
    id: 'open_images',
    keyDisplay: 'Ctrl+X i',
    description: 'Open session images and deliverables preview',
    isLeaderChord: true,
  },
  {
    id: 'open_context',
    keyDisplay: 'Ctrl+X u',
    description: 'Inspect remaining context window, token breakdown, and session telemetry',
    isLeaderChord: true,
  },
  {
    id: 'open_mcp',
    keyDisplay: 'Ctrl+X v',
    description: 'Open MCP server fleet manager',
    isLeaderChord: true,
  },
  {
    id: 'open_skills',
    keyDisplay: 'Ctrl+X k',
    description: 'Browse discovered skills catalog',
    isLeaderChord: true,
  },
  {
    id: 'open_tasks',
    keyDisplay: 'Ctrl+X j',
    description: 'Inspect goals, todos, jobs, subagents, and schedules',
    isLeaderChord: true,
  },
  {
    id: 'open_changes',
    keyDisplay: 'Ctrl+X g',
    description: 'Inspect workspace file changes and unified diffs',
    isLeaderChord: true,
  },
  {
    id: 'open_themes',
    keyDisplay: 'Ctrl+X t',
    description: 'Switch theme and color mode',
    isLeaderChord: true,
  },
  {
    id: 'open_settings',
    keyDisplay: 'Ctrl+X s',
    description: 'Open live plugin bundles and settings',
    isLeaderChord: true,
  },
  {
    id: 'toggle_sidebar',
    keyDisplay: 'Ctrl+X b',
    description: 'Toggle session sidebar or status summary',
    isLeaderChord: true,
  },
  {
    id: 'compact_session',
    keyDisplay: 'Ctrl+X c',
    description: 'Compact current session context',
    isLeaderChord: true,
  },
  {
    id: 'toggle_reasoning',
    keyDisplay: 'Ctrl+X r',
    description: 'Toggle reasoning block visibility',
    isLeaderChord: true,
  },
  {
    id: 'toggle_theme_mode',
    keyDisplay: 'Ctrl+X d',
    description: 'Toggle between dark and light mode',
    isLeaderChord: true,
  },
  {
    id: 'open_help',
    keyDisplay: 'Ctrl+X h',
    description: 'Open keyboard and command help',
    isLeaderChord: true,
  },
  {
    id: 'quit',
    keyDisplay: 'Ctrl+C / Ctrl+D / Ctrl+X q',
    description: 'Exit the application',
    isLeaderChord: true,
  },
]

/** Minimal normalized key input accepted by `LeaderChordTracker`. */
export interface KeyInputLike {
  readonly name?: string
  readonly ctrl?: boolean
  readonly meta?: boolean
  readonly shift?: boolean
}

/** Result of feeding one key press through `LeaderChordTracker.step`. */
export interface LeaderChordStepResult {
  readonly leaderPending: boolean
  readonly action?: KeybindActionId
  readonly consumed: boolean
}

/** Stateful `Ctrl+X` leader chord tracker with automatic timeout cancellation. */
export interface LeaderChordTracker {
  readonly isPending: () => boolean
  step(evt: KeyInputLike): LeaderChordStepResult
  reset(): void
  dispose(): void
}

const LEADER_FOLLOWUP_ACTIONS: Readonly<Record<string, KeybindActionId>> = {
  m: 'open_models',
  l: 'open_sessions',
  n: 'new_session',
  t: 'open_themes',
  s: 'open_settings',
  a: 'open_account',
  p: 'toggle_plan_mode',
  e: 'cycle_effort',
  k: 'open_skills',
  j: 'open_tasks',
  g: 'open_changes',
  h: 'open_help',
  i: 'open_images',
  u: 'open_context',
  v: 'open_mcp',
  b: 'toggle_sidebar',
  c: 'compact_session',
  r: 'toggle_reasoning',
  d: 'toggle_theme_mode',
  q: 'quit',
}

/** Create a `Ctrl+X` leader chord state machine matching OpenCode shortcuts. */
export function createLeaderChordTracker(options?: {
  timeoutMs?: number
  onTimeout?: () => void
}): LeaderChordTracker {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_LEADER_TIMEOUT_MS
  let pending = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const startTimer = (): void => {
    clearTimer()
    if (timeoutMs <= 0) {
      return
    }
    timer = setTimeout(() => {
      if (!pending) {
        return
      }
      pending = false
      timer = undefined
      options?.onTimeout?.()
    }, timeoutMs)
  }

  const reset = (): void => {
    clearTimer()
    pending = false
  }

  const step = (evt: KeyInputLike): LeaderChordStepResult => {
    const name = (evt.name ?? '').toLowerCase()
    const ctrl = Boolean(evt.ctrl)
    const meta = Boolean(evt.meta)

    if (pending) {
      clearTimer()
      pending = false
      if (!ctrl && !meta) {
        const mappedAction = LEADER_FOLLOWUP_ACTIONS[name]
        if (mappedAction !== undefined) {
          return {
            leaderPending: false,
            action: mappedAction,
            consumed: true,
          }
        }
      }
      return {
        leaderPending: false,
        consumed: true,
      }
    }

    if (ctrl && name === 'x') {
      pending = true
      startTimer()
      return {
        leaderPending: true,
        consumed: true,
      }
    }

    if (ctrl && name === 'p') {
      return {
        leaderPending: false,
        action: 'open_palette',
        consumed: true,
      }
    }

    if (ctrl && name === 'o') {
      return {
        leaderPending: false,
        action: 'open_sessions',
        consumed: true,
      }
    }

    if (ctrl && (name === 'c' || name === 'd')) {
      return {
        leaderPending: false,
        action: 'quit',
        consumed: true,
      }
    }

    if (!ctrl && !meta && name === 'escape') {
      return {
        leaderPending: false,
        action: 'cancel_turn',
        consumed: false,
      }
    }

    if (meta && !ctrl && (name === 'return' || name === 'enter')) {
      return {
        leaderPending: false,
        action: 'steer',
        consumed: false,
      }
    }

    return {
      leaderPending: false,
      consumed: false,
    }
  }

  return {
    isPending: () => pending,
    step,
    reset,
    dispose: reset,
  }
}

/** Alias for `createLeaderChordTracker` supporting `M1` callers. */
export const createLeaderKeyTracker = createLeaderChordTracker

const ANSI_ESCAPE_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const COMBINING_MARK_PATTERN = /\p{Mark}/u

function normalizeColumnBudget(rawColumns: number): number | null {
  if (Number.isNaN(rawColumns) || rawColumns <= 0) return null
  if (rawColumns === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY
  const floored = Math.floor(rawColumns)
  return floored > 0 ? floored : null
}

function isZeroWidthCodePoint(cp: number, ch: string): boolean {
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return true
  if (cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff) return true
  if ((cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef)) return true
  return COMBINING_MARK_PATTERN.test(ch)
}

function isWideCodePoint(cp: number): boolean {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0x303e) ||
      (cp >= 0x3040 && cp <= 0x33ff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0xa4cf) ||
      (cp >= 0xa960 && cp <= 0xa97c) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff01 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1f64f) ||
      (cp >= 0x1f680 && cp <= 0x1f6ff) ||
      (cp >= 0x1f900 && cp <= 0x1f9ff) ||
      (cp >= 0x1fa70 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  )
}

function charColumnWidth(ch: string): number {
  const cp = ch.codePointAt(0)
  if (cp === undefined || isZeroWidthCodePoint(cp, ch)) return 0
  return isWideCodePoint(cp) ? 2 : 1
}

/**
 * Measure terminal display column width of `text`, stripping ANSI escape sequences
 * and accounting for 0-column combining marks and 2-column CJK / fullwidth characters.
 */
export function measureTerminalColumns(text: string): number {
  if (text.length === 0) return 0
  const stripped = text.replace(ANSI_ESCAPE_PATTERN, '')
  let cols = 0
  for (const ch of stripped) {
    cols += charColumnWidth(ch)
  }
  return cols
}

/**
 * Deterministically split single-line or multi-line `text` (such as a long OAuth
 * `authorizeUrl`) into explicit non-wrapping chunks of `<= Math.max(12, maxCols)`
 * terminal display columns so OpenTUI `<For>` rows never overlap vertically.
 */
export function wrapFixedWidthLines(text: string, maxCols: number): readonly string[] {
  if (text.length === 0) return []
  const clean = text.replace(ANSI_ESCAPE_PATTERN, '').replace(/\r\n?/g, '\n')
  if (clean.length === 0) return []
  if (maxCols === Number.POSITIVE_INFINITY) {
    return clean.split('\n')
  }
  const budget = Math.max(12, Number.isFinite(maxCols) ? Math.floor(maxCols) : 12)
  const out: string[] = []

  for (const rawLine of clean.split('\n')) {
    if (rawLine.length === 0) {
      out.push('')
      continue
    }
    let chunk = ''
    let used = 0
    for (const ch of rawLine) {
      const w = charColumnWidth(ch)
      if (used + w > budget && chunk.length > 0) {
        out.push(chunk)
        chunk = ch
        used = w
      } else {
        chunk += ch
        used += w
      }
    }
    if (chunk.length > 0) {
      out.push(chunk)
    }
  }

  return out
}

function slicePrefixByColumns(
  chars: readonly string[],
  maxCols: number,
): { readonly text: string; readonly width: number } {
  if (maxCols <= 0) return { text: '', width: 0 }
  let out = ''
  let used = 0
  for (const ch of chars) {
    const w = charColumnWidth(ch)
    if (used + w > maxCols) break
    out += ch
    used += w
  }
  return { text: out, width: used }
}

function sliceSuffixByColumns(
  chars: readonly string[],
  maxCols: number,
): { readonly text: string; readonly width: number } {
  if (maxCols <= 0) return { text: '', width: 0 }
  const picked: string[] = []
  let used = 0
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const ch = chars[i]!
    const w = charColumnWidth(ch)
    if (used + w > maxCols) break
    picked.push(ch)
    used += w
  }
  picked.reverse()
  return { text: picked.join(''), width: used }
}

/**
 * Deterministically end-truncate a single-line string to `<= maxColumns`
 * terminal display columns (CJK-width aware) using ASCII `'...'` when truncated.
 */
export function truncateTerminalText(text: string, maxColumns: number): string {
  const maxCols = normalizeColumnBudget(maxColumns)
  if (maxCols === null) return ''
  const clean = text.replace(ANSI_ESCAPE_PATTERN, '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (maxCols === Number.POSITIVE_INFINITY || measureTerminalColumns(clean) <= maxCols) {
    return clean
  }
  const chars = Array.from(clean)
  if (maxCols <= 3) {
    const prefix = slicePrefixByColumns(chars, maxCols)
    return prefix.width > 0 ? prefix.text : '.'.repeat(maxCols)
  }
  const prefix = slicePrefixByColumns(chars, maxCols - 3)
  return `${prefix.text.trimEnd()}...`
}

/**
 * Deterministically middle-ellipsize a single-line string to `<= maxColumns`
 * terminal display columns using ASCII `'...'` while preserving head and tail context.
 */
export function middleEllipsizeText(text: string, maxColumns: number): string {
  const maxCols = normalizeColumnBudget(maxColumns)
  if (maxCols === null) return ''
  const clean = text.replace(ANSI_ESCAPE_PATTERN, '').replace(/[\r\n]+/g, ' ')
  if (maxCols === Number.POSITIVE_INFINITY || measureTerminalColumns(clean) <= maxCols) {
    return clean
  }

  const chars = Array.from(clean)
  if (maxCols <= 3) {
    const prefix = slicePrefixByColumns(chars, maxCols)
    return prefix.width > 0 ? prefix.text : '.'.repeat(maxCols)
  }

  const avail = maxCols - 3
  const headBudget = Math.ceil(avail / 2)
  const head = slicePrefixByColumns(chars, headBudget)
  const tailBudget = avail - head.width
  const tail = sliceSuffixByColumns(chars, tailBudget)
  return `${head.text}...${tail.text}`
}

/**
 * Format `provider/model` within `maxColumns` without ever truncating away the
 * distinguishing `model` name at the `/` boundary:
 * 1. Return `provider/model` when it fits within `maxColumns`.
 * 2. Drop `provider/` first when constrained so full `model` is preserved.
 * 3. Apply middle-ellipsis to `model` only when `model` alone exceeds `maxColumns`.
 */
export function formatModelBadgePreservingName(
  provider: string | null | undefined,
  model: string | null | undefined,
  maxColumns: number,
): string {
  const maxCols = normalizeColumnBudget(maxColumns)
  if (maxCols === null) return ''

  const cleanProvider = (provider ?? '').replace(ANSI_ESCAPE_PATTERN, '').replace(/[\r\n]+/g, ' ').trim()
  const cleanModel = (model ?? '').replace(ANSI_ESCAPE_PATTERN, '').replace(/[\r\n]+/g, ' ').trim()

  if (cleanModel.length === 0) {
    return cleanProvider.length === 0 ? '' : middleEllipsizeText(cleanProvider, maxCols)
  }

  if (cleanProvider.length > 0) {
    const combined = `${cleanProvider}/${cleanModel}`
    if (maxCols === Number.POSITIVE_INFINITY || measureTerminalColumns(combined) <= maxCols) {
      return combined
    }
  }

  if (maxCols === Number.POSITIVE_INFINITY || measureTerminalColumns(cleanModel) <= maxCols) {
    return cleanModel
  }

  return middleEllipsizeText(cleanModel, maxCols)
}

/**
 * Replace `$HOME` prefix with `~` when applicable and middle-ellipsize long paths
 * (`~/.../dir/leaf`) to `<= maxColumns` terminal display columns (CJK-width aware).
 */
export function middleEllipsizePath(
  rawPath: string,
  maxColumns: number,
  homeDir?: string,
): string {
  const maxCols = normalizeColumnBudget(maxColumns)
  if (maxCols === null) return ''

  const rawClean = rawPath
    .replace(ANSI_ESCAPE_PATTERN, '')
    .replace(/[\r\n]+/g, '')
    .trim()
    .replace(/\\/g, '/')
  if (rawClean.length === 0) return ''

  const normalizedPath = /^\/+$/.test(rawClean)
    ? '/'
    : /^[A-Za-z]:\/+$/.test(rawClean)
      ? `${rawClean.slice(0, 2)}/`
      : rawClean.replace(/\/+$/, '')

  const rawHome = (homeDir ?? process.env.HOME ?? process.env.USERPROFILE ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')

  let displayPath = normalizedPath
  if (rawHome.length > 1) {
    if (normalizedPath === rawHome) {
      displayPath = '~'
    } else if (normalizedPath.startsWith(`${rawHome}/`)) {
      displayPath = `~${normalizedPath.slice(rawHome.length)}`
    }
  }

  if (maxCols === Number.POSITIVE_INFINITY || measureTerminalColumns(displayPath) <= maxCols) {
    return displayPath
  }

  let anchor = ''
  let segments: string[] = []
  if (displayPath.startsWith('~/')) {
    anchor = '~/'
    segments = displayPath.slice(2).split('/').filter(Boolean)
  } else if (displayPath.startsWith('/')) {
    anchor = '/'
    segments = displayPath.slice(1).split('/').filter(Boolean)
  } else {
    const parts = displayPath.split('/').filter(Boolean)
    if (parts.length >= 3) {
      anchor = `${parts[0]}/`
      segments = parts.slice(1)
    }
  }

  if (segments.length >= 2) {
    for (let keep = segments.length - 1; keep >= 1; keep -= 1) {
      const tailJoined = segments.slice(segments.length - keep).join('/')
      const candidate = `${anchor}.../${tailJoined}`
      if (measureTerminalColumns(candidate) <= maxCols) {
        return candidate
      }
    }
  }

  if (segments.length >= 1) {
    const leaf = segments[segments.length - 1]!
    const prefix = `${anchor}...`
    const prefixWidth = measureTerminalColumns(prefix)
    if (maxCols > prefixWidth + 1) {
      const suffix = sliceSuffixByColumns(Array.from(leaf), maxCols - prefixWidth)
      if (suffix.width > 0) {
        return `${prefix}${suffix.text}`
      }
    }
  }

  return middleEllipsizeText(displayPath, maxCols)
}

/**
 * Fit `left` and `right` onto a single non-wrapping row of terminal display width
 * `<= totalColumns` separated by at least `minGap` spaces when both sides are non-empty.
 */
export function fitSingleLineRow(
  left: string,
  right: string,
  totalColumns: number,
  minGap = 2,
): string {
  const cols = normalizeColumnBudget(totalColumns)
  if (cols === null) return ''

  const gap = Math.max(1, Math.floor(Number.isFinite(minGap) ? minGap : 2))
  const leftClean = left.replace(ANSI_ESCAPE_PATTERN, '').replace(/[\r\n]+/g, ' ').trimEnd()
  const rightClean = right.replace(ANSI_ESCAPE_PATTERN, '').replace(/[\r\n]+/g, ' ').trim()

  if (cols === Number.POSITIVE_INFINITY) {
    if (rightClean.length === 0) return leftClean
    if (leftClean.trim().length === 0) return rightClean
    return `${leftClean}${' '.repeat(gap)}${rightClean}`
  }

  if (rightClean.length === 0) {
    return middleEllipsizeText(leftClean, cols)
  }

  if (leftClean.trim().length === 0) {
    const rw = measureTerminalColumns(rightClean)
    return rw <= cols
      ? `${' '.repeat(cols - rw)}${rightClean}`
      : middleEllipsizeText(rightClean, cols)
  }

  const lw = measureTerminalColumns(leftClean)
  const rw = measureTerminalColumns(rightClean)

  if (lw + gap + rw <= cols) {
    return `${leftClean}${' '.repeat(cols - lw - rw)}${rightClean}`
  }

  if (cols <= gap + 2) {
    return middleEllipsizeText(`${leftClean} ${rightClean}`, cols)
  }

  const avail = cols - gap
  let rightBudget = rw <= Math.ceil(avail * 0.6) ? rw : Math.max(4, Math.floor(avail * 0.45))
  let leftBudget = avail - rightBudget
  if (lw < leftBudget) {
    leftBudget = lw
    rightBudget = avail - leftBudget
  }

  const fittedLeft = middleEllipsizeText(leftClean, leftBudget)
  const fittedRight = middleEllipsizeText(rightClean, rightBudget)
  const flw = measureTerminalColumns(fittedLeft)
  const frw = measureTerminalColumns(fittedRight)
  const pad = Math.max(1, cols - flw - frw)
  const row = `${fittedLeft}${' '.repeat(pad)}${fittedRight}`
  return measureTerminalColumns(row) <= cols ? row : middleEllipsizeText(row, cols)
}

/** Alias matching `CONTRACTS.md` for single-row status and metadata bar fitting. */
export const formatSingleLineBar = fitSingleLineRow
