/**
 * Retired custom imitation Markdown JSX renderer (replaced 1:1 by OpenTUI native `<markdown>`
 * and upstream OpenCode TUI plugin markdown renderers).
 * Retains pure non-JSX `parseMarkdownBlocks` helper referenced by legacy unit specs prior to M4 migration.
 */
import type { BorderCharacters } from '@opentui/core'

export const LEFT_ACCENT_BORDER_CHARS: BorderCharacters = {
  topLeft: '',
  topRight: '',
  bottomLeft: '',
  bottomRight: '',
  horizontal: ' ',
  vertical: '┃',
  topT: '',
  bottomT: '',
  leftT: '',
  rightT: '',
  cross: '',
}

export const SPLIT_BORDER_CHARS: BorderCharacters = {
  topLeft: '',
  topRight: '',
  bottomLeft: '╹',
  bottomRight: '',
  horizontal: '',
  vertical: '┃',
  topT: '',
  bottomT: '',
  leftT: '',
  rightT: '',
  cross: '',
}

export type MarkdownBlock =
  | {
    readonly kind: 'heading'
    readonly level: 1 | 2 | 3 | 4 | 5 | 6
    readonly text: string
  }
  | {
    readonly kind: 'paragraph'
    readonly lines: readonly string[]
  }
  | {
    readonly kind: 'unordered-list'
    readonly items: ReadonlyArray<{
      readonly indent: number
      readonly text: string
    }>
  }
  | {
    readonly kind: 'ordered-list'
    readonly items: ReadonlyArray<{
      readonly indent: number
      readonly marker: string
      readonly text: string
    }>
  }
  | {
    readonly kind: 'blockquote'
    readonly lines: readonly string[]
  }
  | {
    readonly kind: 'code'
    readonly language: string
    readonly lang: string
    readonly lines: readonly string[]
  }

const FENCE_OPEN_PATTERN = /^\s*(`{3,}|~{3,})(.*)$/
const ACTION_CARD_FENCE_PATTERN = /^action-card(?:\s|$)/i
const HEADING_PATTERN = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/
const THEMATIC_BREAK_PATTERN = /^\s*(?:-\s*-\s*-[-\s]*|\*\s*\*\s*\*[\*\s]*|_\s*_\s*_[_\s]*)$/
const BLOCKQUOTE_PATTERN = /^\s*>\s?(.*)$/
const UNORDERED_ITEM_PATTERN = /^(\s*)[-*+]\s+(.+)$/
const ORDERED_ITEM_PATTERN = /^(\s*)(\d+)[.)]\s+(.+)$/

function scrubDanglingTripleBackticks(value: string): string {
  return value.includes('```') ? value.replace(/`{3,}/g, '') : value
}

function isClosingFenceLine(line: string, fenceChar: string, minLength: number): boolean {
  const trimmed = line.trim()
  if (trimmed.length < minLength) return false
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fenceChar) return false
  }
  return true
}

export function parseMarkdownBlocks(content: string): readonly MarkdownBlock[] {
  if (content.trim().length === 0) return []

  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const blocks: MarkdownBlock[] = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.trim().length === 0) {
      index += 1
      continue
    }

    const fenceMatch = FENCE_OPEN_PATTERN.exec(line)
    if (fenceMatch !== null) {
      const marker = fenceMatch[1] ?? '```'
      const fenceChar = marker[0] ?? '`'
      const fenceLen = marker.length
      const remainder = (fenceMatch[2] ?? '').trim()

      const trailingFenceRe = fenceChar === '`' ? /^(.*?)`{3,}\s*$/ : /^(.*?)~{3,}\s*$/
      const inlineClosed = remainder.length > 0 ? trailingFenceRe.exec(remainder) : null
      if (inlineClosed !== null && inlineClosed[1] !== undefined) {
        const rawInner = inlineClosed[1].trim()
        if (ACTION_CARD_FENCE_PATTERN.test(rawInner)) {
          index += 1
          continue
        }
        const inner = scrubDanglingTripleBackticks(rawInner)
        blocks.push({ kind: 'code', language: '', lang: '', lines: inner.length > 0 ? [inner] : [] })
        index += 1
        continue
      }

      const isActionCardFence = ACTION_CARD_FENCE_PATTERN.test(remainder)
      const rawLang = remainder.split(/\s+/)[0] ?? ''
      const language = rawLang.replace(/[`~]+/g, '').trim()
      const codeLines: string[] = []
      index += 1

      while (index < lines.length) {
        const candidate = lines[index] ?? ''
        if (isClosingFenceLine(candidate, fenceChar, fenceLen)) {
          index += 1
          break
        }
        if (!isActionCardFence) {
          codeLines.push(scrubDanglingTripleBackticks(candidate))
        }
        index += 1
      }

      if (!isActionCardFence && !/^action-card$/i.test(language)) {
        blocks.push({ kind: 'code', language, lang: language, lines: codeLines })
      }
      continue
    }

    if (THEMATIC_BREAK_PATTERN.test(line)) {
      index += 1
      continue
    }

    const headingMatch = HEADING_PATTERN.exec(line)
    if (headingMatch !== null) {
      const hashes = headingMatch[1] ?? '#'
      const rawText = headingMatch[2] ?? ''
      const clampedLevel = Math.min(6, Math.max(1, hashes.length)) as 1 | 2 | 3 | 4 | 5 | 6
      blocks.push({
        kind: 'heading',
        level: clampedLevel,
        text: scrubDanglingTripleBackticks(rawText.trim()),
      })
      index += 1
      continue
    }

    if (BLOCKQUOTE_PATTERN.test(line)) {
      const quoteLines: string[] = []
      while (index < lines.length) {
        const qMatch = BLOCKQUOTE_PATTERN.exec(lines[index] ?? '')
        if (qMatch === null) break
        quoteLines.push(scrubDanglingTripleBackticks(qMatch[1] ?? ''))
        index += 1
      }
      blocks.push({ kind: 'blockquote', lines: quoteLines })
      continue
    }

    if (UNORDERED_ITEM_PATTERN.test(line)) {
      const items: Array<{ readonly indent: number; readonly text: string }> = []
      while (index < lines.length) {
        const candidate = lines[index] ?? ''
        if (THEMATIC_BREAK_PATTERN.test(candidate)) break
        const uMatch = UNORDERED_ITEM_PATTERN.exec(candidate)
        if (uMatch === null) break
        const leadingSpaces = (uMatch[1] ?? '').replace(/\t/g, '  ').length
        items.push({
          indent: Math.min(6, Math.floor(leadingSpaces / 2) * 2),
          text: scrubDanglingTripleBackticks((uMatch[2] ?? '').trim()),
        })
        index += 1
      }
      blocks.push({ kind: 'unordered-list', items })
      continue
    }

    if (ORDERED_ITEM_PATTERN.test(line)) {
      const items: Array<{ readonly indent: number; readonly marker: string; readonly text: string }> = []
      while (index < lines.length) {
        const oMatch = ORDERED_ITEM_PATTERN.exec(lines[index] ?? '')
        if (oMatch === null) break
        const leadingSpaces = (oMatch[1] ?? '').replace(/\t/g, '  ').length
        items.push({
          indent: Math.min(6, Math.floor(leadingSpaces / 2) * 2),
          marker: oMatch[2] ?? '1',
          text: scrubDanglingTripleBackticks((oMatch[3] ?? '').trim()),
        })
        index += 1
      }
      blocks.push({ kind: 'ordered-list', items })
      continue
    }

    const paragraphLines: string[] = []
    while (index < lines.length) {
      const candidate = lines[index] ?? ''
      if (
        candidate.trim().length === 0 ||
        FENCE_OPEN_PATTERN.test(candidate) ||
        THEMATIC_BREAK_PATTERN.test(candidate) ||
        HEADING_PATTERN.test(candidate) ||
        BLOCKQUOTE_PATTERN.test(candidate) ||
        UNORDERED_ITEM_PATTERN.test(candidate) ||
        ORDERED_ITEM_PATTERN.test(candidate)
      ) {
        break
      }
      paragraphLines.push(scrubDanglingTripleBackticks(candidate))
      index += 1
    }

    if (paragraphLines.length > 0) {
      blocks.push({ kind: 'paragraph', lines: paragraphLines })
    } else {
      index += 1
    }
  }

  return blocks
}
