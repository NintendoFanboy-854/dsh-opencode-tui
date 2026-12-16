/**
 * Layer 3 (`components`): Borderless terminal Markdown parser and renderer
 * with `bgPanel` surface code blocks, OpenCode `SplitBorder` characters,
 * accent-bar blockquotes, calm bold headings, lists, and clean inline links.
 */

import { TextAttributes, type BorderCharacters } from '@opentui/core'
import type { JSX } from '@opentui/solid'
import { For, Match, Show, Switch, createMemo } from 'solid-js'
import type { SemanticThemePalette, ThemeColor } from '../types.ts'

/** Shared single-side vertical accent border character map with empty corners. */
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

/** OpenCode `SplitBorder` character map (`vertical: '┃'`, `bottomLeft: '╹'`). */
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

interface InlineSpan {
  readonly kind: 'plain' | 'bold' | 'italic' | 'code' | 'link'
  readonly text: string
  readonly url?: string
  readonly targetHint?: string
}

/** Parsed block-level Markdown AST node rendered by `MarkdownContent`. */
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

const MAX_INLINE_URL_HINT_CHARS = 42
const FENCE_OPEN_PATTERN = /^\s*(`{3,}|~{3,})(.*)$/
const ACTION_CARD_FENCE_PATTERN = /^action-card(?:\s|$)/i
const HEADING_PATTERN = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/
const THEMATIC_BREAK_PATTERN = /^\s*(?:-\s*-\s*-[-\s]*|\*\s*\*\s*\*[\*\s]*|_\s*_\s*_[_\s]*)$/
const BLOCKQUOTE_PATTERN = /^\s*>\s?(.*)$/
const UNORDERED_ITEM_PATTERN = /^(\s*)[-*+]\s+(.+)$/
const ORDERED_ITEM_PATTERN = /^(\s*)(\d+)[.)]\s+(.+)$/

const INLINE_TOKEN_PATTERN =
  /(`+)([^`\n]+?)\1|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|(!?)\[([^\]\n]*)\]\((<[^>\r\n]+>|[^)\s]+)\)|\*([^*\n]+?)\*/g

function scrubDanglingTripleBackticks(value: string): string {
  return value.includes('```') ? value.replace(/`{3,}/g, '') : value
}

function stripAngleBrackets(rawTarget: string): string {
  const trimmed = rawTarget.trim()
  if (trimmed.startsWith('<') && trimmed.endsWith('>') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function extractTargetBasename(cleanTarget: string): string {
  const withoutQuery = (cleanTarget.split(/[?#]/)[0] ?? cleanTarget).replace(/\\/g, '/')
  const segments = withoutQuery.split('/').filter((seg) => seg.length > 0)
  return segments[segments.length - 1] ?? cleanTarget
}

function normalizeInlineHref(cleanTarget: string): string {
  if (cleanTarget.length === 0) return ''
  if (cleanTarget.startsWith('/')) {
    return encodeURI(`file://${cleanTarget}`)
  }
  if (/^[A-Za-z]:[\\/]/.test(cleanTarget)) {
    return encodeURI(`file:///${cleanTarget.replace(/\\/g, '/')}`)
  }
  if (/^file:\/\//i.test(cleanTarget) && /\s/.test(cleanTarget)) {
    return encodeURI(cleanTarget)
  }
  return cleanTarget
}

function formatCompactLinkTargetHint(label: string, rawUrl: string): string | undefined {
  const cleanLabel = label.trim()
  const cleanUrl = stripAngleBrackets(rawUrl)
  if (cleanUrl.length === 0) return undefined
  if (
    cleanLabel === cleanUrl ||
    /^(?:https?|file):\/\//i.test(cleanLabel) ||
    (cleanLabel.length >= 6 && cleanUrl.endsWith(cleanLabel) && cleanLabel.includes('/'))
  ) {
    return undefined
  }

  if (/^https?:\/\//i.test(cleanUrl)) {
    if (cleanUrl.length <= MAX_INLINE_URL_HINT_CHARS) return cleanUrl
    try {
      const parsed = new URL(cleanUrl)
      const origin = `${parsed.protocol}//${parsed.host}`
      const hasDetail =
        (parsed.pathname.length > 0 && parsed.pathname !== '/') ||
        parsed.search.length > 0 ||
        parsed.hash.length > 0
      return hasDetail ? `${origin}/…` : origin
    } catch {
      return `${cleanUrl.slice(0, MAX_INLINE_URL_HINT_CHARS - 1)}…`
    }
  }

  if (/^file:\/\//i.test(cleanUrl)) {
    if (cleanUrl.length <= MAX_INLINE_URL_HINT_CHARS) return cleanUrl
    const withoutScheme = cleanUrl.replace(/^file:\/\/+/i, '')
    const segments = withoutScheme.split('/').filter((seg) => seg.length > 0)
    const tail = segments[segments.length - 1] ?? ''
    if (tail.length > 0 && tail.length <= MAX_INLINE_URL_HINT_CHARS - 10) {
      return `file://…/${tail}`
    }
    return `${cleanUrl.slice(0, MAX_INLINE_URL_HINT_CHARS - 1)}…`
  }

  if (cleanUrl.length <= 32 && !cleanLabel.includes(cleanUrl)) {
    return cleanUrl
  }
  return undefined
}

function parseInlineSpans(raw: string): readonly InlineSpan[] {
  if (raw.length === 0) return []

  const spans: InlineSpan[] = []
  let cursor = 0
  INLINE_TOKEN_PATTERN.lastIndex = 0

  let match = INLINE_TOKEN_PATTERN.exec(raw)
  while (match !== null) {
    if (match.index > cursor) {
      const plain = scrubDanglingTripleBackticks(raw.slice(cursor, match.index))
      if (plain.length > 0) spans.push({ kind: 'plain', text: plain })
    }

    const codeBody = match[2]
    const boldAsterisk = match[3]
    const boldUnderscore = match[4]
    const bangPrefix = match[5]
    const linkLabel = match[6]
    const linkTarget = match[7]
    const italicAsterisk = match[8]

    if (codeBody !== undefined) {
      spans.push({ kind: 'code', text: codeBody })
    } else if (boldAsterisk !== undefined || boldUnderscore !== undefined) {
      spans.push({
        kind: 'bold',
        text: scrubDanglingTripleBackticks(boldAsterisk ?? boldUnderscore ?? ''),
      })
    } else if (linkLabel !== undefined && linkTarget !== undefined) {
      const isImage = bangPrefix === '!'
      const cleanedLabel = scrubDanglingTripleBackticks(linkLabel).trim()
      const strippedTarget = stripAngleBrackets(linkTarget)
      const normalizedUrl = normalizeInlineHref(strippedTarget)
      const basename = extractTargetBasename(strippedTarget)

      if (isImage) {
        const badgeBody =
          cleanedLabel.length > 0
            ? basename.length > 0 && basename !== cleanedLabel
              ? `${cleanedLabel} · ${basename}`
              : cleanedLabel
            : basename || strippedTarget
        spans.push({
          kind: 'link',
          text: `[Image: ${badgeBody}]`,
          ...(normalizedUrl.length > 0 ? { url: normalizedUrl } : {}),
        })
      } else {
        const displayLabel = cleanedLabel.length > 0 ? cleanedLabel : basename || strippedTarget
        const targetHint = formatCompactLinkTargetHint(displayLabel, strippedTarget)
        spans.push({
          kind: 'link',
          text: displayLabel,
          ...(normalizedUrl.length > 0 ? { url: normalizedUrl } : {}),
          ...(targetHint !== undefined ? { targetHint } : {}),
        })
      }
    } else if (italicAsterisk !== undefined) {
      spans.push({ kind: 'italic', text: scrubDanglingTripleBackticks(italicAsterisk) })
    }

    cursor = match.index + match[0].length
    match = INLINE_TOKEN_PATTERN.exec(raw)
  }

  if (cursor < raw.length) {
    const tail = scrubDanglingTripleBackticks(raw.slice(cursor))
    if (tail.length > 0) spans.push({ kind: 'plain', text: tail })
  }

  return spans
}

function isClosingFenceLine(line: string, fenceChar: string, minLength: number): boolean {
  const trimmed = line.trim()
  if (trimmed.length < minLength) return false
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fenceChar) return false
  }
  return true
}

/**
 * Parse raw Markdown text into structured blocks, completely stripping fenced code
 * delimiter lines (both closed and actively streaming) so triple-backticks never leak,
 * and stripping `action-card` fenced blocks so raw JSON payloads never leak.
 */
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

function InlineRichText(props: {
  readonly text: string
  readonly palette: SemanticThemePalette
  readonly fg: ThemeColor
  readonly bold?: boolean
}): JSX.Element {
  const spans = createMemo(() => parseInlineSpans(props.text))
  const baseAttr = () => (props.bold ? TextAttributes.BOLD : undefined)

  return (
    <Show
      when={!(spans().length === 1 && spans()[0]?.kind === 'plain')}
      fallback={
        <text fg={props.fg} attributes={baseAttr()} wrapMode="word" flexGrow={1}>
          {spans()[0]?.text ?? props.text}
        </text>
      }
    >
      <text fg={props.fg} attributes={baseAttr()} wrapMode="word" flexGrow={1}>
        <For each={spans()}>
          {(span) => (
            <Switch fallback={<span>{span.text}</span>}>
              <Match when={span.kind === 'bold'}>
                <span
                  style={{
                    fg: props.bold ? props.fg : props.palette.fgBase,
                    attributes: TextAttributes.BOLD,
                  }}
                >
                  {span.text}
                </span>
              </Match>
              <Match when={span.kind === 'italic'}>
                <span
                  style={{
                    fg: props.fg,
                    attributes: props.bold
                      ? TextAttributes.BOLD | TextAttributes.ITALIC
                      : TextAttributes.ITALIC,
                  }}
                >
                  {span.text}
                </span>
              </Match>
              <Match when={span.kind === 'code'}>
                <span
                  style={{
                    fg: props.palette.fgAccent,
                    bg: props.palette.bgPanel,
                    ...(props.bold ? { attributes: TextAttributes.BOLD } : {}),
                  }}
                >
                  {span.text}
                </span>
              </Match>
              <Match when={span.kind === 'link'}>
                <Show
                  when={span.url !== undefined && span.url.length > 0}
                  fallback={
                    <span
                      style={{
                        fg: props.palette.fgAccent,
                        attributes: props.bold
                          ? TextAttributes.BOLD | TextAttributes.UNDERLINE
                          : TextAttributes.UNDERLINE,
                      }}
                    >
                      {span.text}
                    </span>
                  }
                >
                  <a
                    href={span.url ?? ''}
                    style={{
                      fg: props.palette.fgAccent,
                      attributes: props.bold
                        ? TextAttributes.BOLD | TextAttributes.UNDERLINE
                        : TextAttributes.UNDERLINE,
                    }}
                  >
                    {span.text}
                  </a>
                </Show>
                <Show when={span.targetHint !== undefined}>
                  <span style={{ fg: props.palette.fgMuted }}>{` (${span.targetHint})`}</span>
                </Show>
              </Match>
            </Switch>
          )}
        </For>
      </text>
    </Show>
  )
}

function renderMarkdownBlock(block: MarkdownBlock, palette: SemanticThemePalette): JSX.Element {
  switch (block.kind) {
    case 'heading':
      return (
        <InlineRichText
          text={block.text}
          palette={palette}
          fg={palette.fgBase}
          bold={true}
        />
      )
    case 'paragraph':
      return (
        <box flexDirection="column">
          <For each={block.lines}>
            {(line) => <InlineRichText text={line} palette={palette} fg={palette.fgBase} />}
          </For>
        </box>
      )
    case 'unordered-list':
      return (
        <box flexDirection="column">
          <For each={block.items}>
            {(item) => (
              <box flexDirection="row" paddingLeft={item.indent}>
                <text fg={palette.fgMuted} flexShrink={0}>{'• '}</text>
                <InlineRichText text={item.text} palette={palette} fg={palette.fgBase} />
              </box>
            )}
          </For>
        </box>
      )
    case 'ordered-list':
      return (
        <box flexDirection="column">
          <For each={block.items}>
            {(item) => (
              <box flexDirection="row" paddingLeft={item.indent}>
                <text fg={palette.fgMuted} flexShrink={0}>{`${item.marker}. `}</text>
                <InlineRichText text={item.text} palette={palette} fg={palette.fgBase} />
              </box>
            )}
          </For>
        </box>
      )
    case 'blockquote':
      return (
        <box
          flexDirection="column"
          border={['left']}
          customBorderChars={LEFT_ACCENT_BORDER_CHARS}
          borderColor={palette.borderBase}
          paddingLeft={2}
        >
          <For each={block.lines}>
            {(line) => (
              <Show when={line.length > 0} fallback={<text fg={palette.fgMuted}>{' '}</text>}>
                <InlineRichText text={line} palette={palette} fg={palette.fgMuted} />
              </Show>
            )}
          </For>
        </box>
      )
    case 'code': {
      const langLabel = (block.lang || block.language).trim()
      return (
        <box
          flexDirection="column"
          backgroundColor={palette.bgPanel}
          paddingTop={1}
          paddingBottom={1}
          paddingLeft={2}
          paddingRight={2}
        >
          <Show when={langLabel.length > 0}>
            <text fg={palette.fgMuted} wrapMode="none" truncate={true}>
              {langLabel}
            </text>
          </Show>
          <Show
            when={block.lines.length > 0}
            fallback={<text fg={palette.fgSubtle}>{' '}</text>}
          >
            <For each={block.lines}>
              {(line) => (
                <text fg={palette.fgBase} wrapMode="word">
                  {line.length > 0 ? line : ' '}
                </text>
              )}
            </For>
          </Show>
        </box>
      )
    }
    default:
      return <box />
  }
}

/** Render terminal Markdown blocks with calm `bgPanel` code blocks and zero closed wireframes. */
export function MarkdownContent(props: {
  readonly content: string
  readonly palette: SemanticThemePalette
  readonly maxWidth?: number
}): JSX.Element {
  const blocks = createMemo(() => parseMarkdownBlocks(props.content))

  return (
    <box
      flexDirection="column"
      gap={1}
      {...(props.maxWidth !== undefined ? { maxWidth: props.maxWidth } : {})}
    >
      <For each={blocks()}>
        {(block) => renderMarkdownBlock(block, props.palette)}
      </For>
    </box>
  )
}
