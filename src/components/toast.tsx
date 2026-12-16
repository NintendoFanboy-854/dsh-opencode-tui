/**
 * Layer 3 (`components`): Pure-text OpenCode floating top-right toast overlay
 * on `bgPanel` with left accent bar and zero layout shift.
 */

import type { JSX } from '@opentui/solid'
import { Show, createMemo } from 'solid-js'
import type { SemanticThemePalette, TransientToastItem } from '../types.ts'
import { LEFT_ACCENT_BORDER_CHARS } from './markdown.tsx'

export const DEFAULT_TOAST_DURATION_MS = 3000

const LEADING_ICON_GLYPH_PATTERN = /^[\s✓✔✕✗✖⚠ℹ●•◆◇▶▸►★☆]+/u
const EXCLAMATION_MARK_PATTERN = /[！!]+/gu
const ANSI_SEQUENCE_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

function sanitizeToastMessage(raw: string): string {
  return raw
    .replace(ANSI_SEQUENCE_PATTERN, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(LEADING_ICON_GLYPH_PATTERN, '')
    .replace(EXCLAMATION_MARK_PATTERN, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function isToastSynchronouslyExpired(item: TransientToastItem): boolean {
  if (
    typeof item.expiresAt === 'number' &&
    Number.isFinite(item.expiresAt) &&
    typeof item.createdAt === 'number' &&
    Number.isFinite(item.createdAt) &&
    item.expiresAt > item.createdAt
  ) {
    const now = Date.now()
    if (Math.abs(now - item.createdAt) < 60_000 && now >= item.expiresAt) {
      return true
    }
  }
  return false
}

/** Render an icon-free, single-line OpenCode top-right transient receipt overlay. */
export function TransientToastOverlay(props: {
  readonly toast: TransientToastItem | null | undefined
  readonly palette: SemanticThemePalette
}): JSX.Element | null {
  const toastDescriptor = Object.getOwnPropertyDescriptor(props, 'toast')
  const isReactiveProp = typeof toastDescriptor?.get === 'function'

  if (!isReactiveProp) {
    if (!props.toast || isToastSynchronouslyExpired(props.toast)) return null
    const cleanStatic = sanitizeToastMessage(props.toast.message)
    if (cleanStatic.length === 0) return null
  }

  const activeMessage = createMemo<string | null>(() => {
    const item = props.toast
    if (!item || isToastSynchronouslyExpired(item)) return null
    const clean = sanitizeToastMessage(item.message)
    return clean.length > 0 ? clean : null
  })

  return (
    <Show when={activeMessage() !== null} fallback={null}>
      <box
        position="absolute"
        top={1}
        right={2}
        zIndex={2600}
        height={1}
        maxWidth={56}
        overflow="hidden"
        flexShrink={0}
        backgroundColor={props.palette.bgPanel}
        border={['left']}
        customBorderChars={LEFT_ACCENT_BORDER_CHARS}
        borderColor={props.palette.fgAccent}
        paddingLeft={2}
        paddingRight={2}
      >
        <text fg={props.palette.fgBase} wrapMode="none" truncate={true}>
          {activeMessage() ?? ''}
        </text>
      </box>
    </Show>
  )
}
