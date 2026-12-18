import {
  migrateV1,
  migrateV1NewDesigns,
  parseThemeDocument,
  type ThemeDocument,
  type ModeDefinition,
} from "@opencode/theme/tui"
import { resolveThemeColors } from "./resolve"
import { DEFAULT_THEMES, type Theme, type ThemeV1Json } from "./v1"
import deepseek from "./assets/v2/deepseek.json" with { type: "json" }
import classicPalette from "./assets/v2/opencode-classic.json" with { type: "json" }

export { DEFAULT_THEMES, type Theme, type ThemeV1Json } from "./v1"

export type ThemeDocumentSource = Record<string, unknown>

export const DEFAULT_THEME_ID = "deepseek"

export function normalizeThemeId(rawName: string | undefined): string {
  const clean = rawName?.trim()
  if (!clean || clean === "opencode" || clean === "opencode2") return "deepseek"
  if (clean === "opencode-classic") return "deepseek-classic"
  return clean
}

let customThemes: Record<string, ThemeDocumentSource> = {}
let systemTheme: ThemeDocumentSource | undefined
const listeners = new Set<(themes: Record<string, ThemeDocumentSource>) => void>()
const parsed = { current: new WeakMap<object, ThemeDocument>(), newDesigns: new WeakMap<object, ThemeDocument>() }
type BothModes = ThemeDocument & {
  readonly light: ModeDefinition
  readonly dark: ModeDefinition
}
let deepseekTheme: BothModes | undefined
let deepseekClassicTheme: BothModes | undefined

/** The default "deepseek" theme. */
export function getDeepSeekTheme() {
  deepseekTheme ??= parseThemeDocument(deepseek, "deepseek") as BothModes
  return deepseekTheme
}

/** Classic neutral theme offered as "deepseek-classic". */
export function getDeepSeekClassicTheme() {
  deepseekClassicTheme ??= parseThemeDocument(classicPalette, "deepseek-classic") as BothModes
  return deepseekClassicTheme
}

// Preserve internal symbol aliases for downstream callers (e.g. mini/theme.ts).
export const getOpenCodeTheme = getDeepSeekTheme
export const getOpenCodeClassicTheme = getDeepSeekClassicTheme

function stripLegacyThemeKeys(input: Record<string, ThemeDocumentSource>): Record<string, ThemeDocumentSource> {
  const out: Record<string, ThemeDocumentSource> = {}
  for (const [key, value] of Object.entries(input)) {
    if (key === "opencode" || key === "opencode2" || key === "opencode-classic") continue
    out[key] = value
  }
  return out
}

function listThemes(): Record<string, ThemeDocumentSource> {
  // Priority: defaults < custom files < generated system.
  const defaultTheme = getDeepSeekTheme()
  const classicTheme = getDeepSeekClassicTheme()
  const cleanedCustom = stripLegacyThemeKeys(customThemes)
  const themes: Record<string, ThemeDocumentSource> = {
    ...DEFAULT_THEMES,
    deepseek: defaultTheme,
    "deepseek-classic": classicTheme,
    ...cleanedCustom,
  }
  const visible: Record<string, ThemeDocumentSource> = {
    ...themes,
    system: systemTheme ?? themes.system ?? defaultTheme,
  }
  // Define legacy config aliases as non-enumerable properties so `Object.keys(allThemes())`
  // in `/theme` never lists "opencode", while legacy config lookups (`sources.opencode`) still resolve.
  Object.defineProperties(visible, {
    opencode: {
      value: customThemes.opencode ?? defaultTheme,
      enumerable: false,
      configurable: true,
    },
    opencode2: {
      value: defaultTheme,
      enumerable: false,
      configurable: true,
    },
    "opencode-classic": {
      value: customThemes["opencode-classic"] ?? classicTheme,
      enumerable: false,
      configurable: true,
    },
  })
  return visible
}

function syncThemes() {
  const themes = listThemes()
  for (const listener of listeners) listener(themes)
}

export function allThemes() {
  return listThemes()
}

export function isThemeSource(source: unknown): source is ThemeDocumentSource {
  if (typeof source !== "object" || source === null || Array.isArray(source)) return false
  return "theme" in source || "base" in source
}

export function parseTheme(source: ThemeDocumentSource, name = "theme", options: { newDesigns?: boolean } = {}) {
  const cache = options.newDesigns ? parsed.newDesigns : parsed.current
  const cached = cache.get(source)
  if (cached) return cached

  const migrate = options.newDesigns ? migrateV1NewDesigns : migrateV1
  const document = "theme" in source ? migrate(source as ThemeV1Json) : parseThemeDocument(source, normalizeThemeId(name))

  cache.set(source, document)
  return document
}

export function subscribeThemes(listener: (themes: Record<string, ThemeDocumentSource>) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setCustomThemes(themes: Record<string, unknown>) {
  customThemes = Object.fromEntries(
    Object.entries(themes).filter((entry): entry is [string, ThemeDocumentSource] => isThemeSource(entry[1])),
  )
  syncThemes()
}

export function setSystemTheme(theme: ThemeDocumentSource | undefined) {
  systemTheme = theme
  syncThemes()
}

export function hasTheme(name: string) {
  if (!name) return false
  return allThemes()[name] !== undefined || allThemes()[normalizeThemeId(name)] !== undefined
}

export function resolveTheme(theme: ThemeV1Json, mode: "dark" | "light"): Theme {
  const resolved = resolveThemeColors(theme, mode)
  return {
    ...resolved.theme,
    _hasSelectedListItemText: resolved.hasSelectedListItemText,
    thinkingOpacity: resolved.thinkingOpacity,
  }
}
