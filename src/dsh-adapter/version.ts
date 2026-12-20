/**
 * Single dynamic package runtime version resolver for `@local/dsh-opencode-tui`
 * (`src/dsh-adapter/version.ts`).
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_NAME = '@local/dsh-opencode-tui'
const FALLBACK_VERSION = '0.9.7'
const MAX_PARENT_LEVELS = 6

export function resolveDshTuiVersion(startUrl: string = import.meta.url): string {
  let cursor = path.dirname(fileURLToPath(startUrl))
  for (let depth = 0; depth <= MAX_PARENT_LEVELS; depth++) {
    const candidate = path.join(cursor, 'package.json')
    if (existsSync(candidate)) {
      try {
        const raw = readFileSync(candidate, 'utf8')
        const parsed = JSON.parse(raw) as { name?: unknown; version?: unknown }
        if (
          parsed.name === PACKAGE_NAME
          && typeof parsed.version === 'string'
          && parsed.version.trim().length > 0
        ) {
          return parsed.version.trim()
        }
      } catch {
        // Ignore malformed or unreadable ancestor package.json files.
      }
    }
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return FALLBACK_VERSION
}

export const DSH_TUI_VERSION: string = resolveDshTuiVersion()
