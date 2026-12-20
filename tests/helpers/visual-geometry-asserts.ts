import type { CapturedFrame, CliRenderer, RGBA, Renderable } from '@opentui/core'
import stringWidth from 'string-width'

export const CANONICAL_MODE_HEX = {
  'workspace-write': '#5b9bd5',
  plan: '#f5a742',
  'danger-full-access': '#ef5350',
  'read-only': '#38bdf8',
  auto: '#a78bfa',
  custom: '#c084fc',
} as const

export type CanonicalModeId = keyof typeof CANONICAL_MODE_HEX

const VERTICAL_BORDER_GLYPHS = new Set(['│', '┃', '▏', '▎', '▍', '▌', '▋', '▊', '▉', '█', '║'])

export function rgbaToHex(color: RGBA): string {
  const toByte = (v: number) => {
    const n = v <= 1 && v >= 0 && !Number.isInteger(v) ? Math.round(v * 255) : Math.round(v)
    return Math.max(0, Math.min(255, n))
  }
  const r = toByte(color.r).toString(16).padStart(2, '0')
  const g = toByte(color.g).toString(16).padStart(2, '0')
  const b = toByte(color.b).toString(16).padStart(2, '0')
  return `#${r}${g}${b}`
}

function getRootNode(rootOrRenderer: Renderable | CliRenderer): Renderable {
  return 'root' in rootOrRenderer ? rootOrRenderer.root : rootOrRenderer
}

function readNodePlainText(node: Renderable): string | undefined {
  const raw = (node as unknown as { plainText?: unknown }).plainText
  if (typeof raw === 'string') return raw
  return undefined
}

function isNodeVisible(node: Renderable): boolean {
  let cur: Renderable | null = node
  while (cur) {
    if (cur.visible === false) return false
    cur = cur.parent
  }
  return true
}

function isInteractiveCandidate(node: Renderable): boolean {
  const anyNode = node as unknown as {
    id?: string
    _mouseListeners?: Record<string, unknown>
  }
  if (anyNode._mouseListeners && typeof anyNode._mouseListeners.up === 'function') return true
  if (typeof anyNode.id === 'string' && /(btn|button|tab|step|submit|action|pill)/i.test(anyNode.id)) {
    return true
  }
  return false
}

export interface VerticalSquishViolation {
  readonly label: string
  readonly expectedWidth: number
  readonly actualWidth: number
  readonly actualHeight: number
  readonly x: number
  readonly y: number
  readonly nodeId: string
}

export interface VerticalSquishOptions {
  /** Extra label substrings that must never be squished even without mouse listener. */
  readonly criticalLabels?: readonly string[]
  /** Also check rendered text lines inside `captureSpans()` for 1-char stacked button text like "提\n交". */
  readonly spans?: CapturedFrame
}

export function findVerticalSquishViolations(
  rootOrRenderer: Renderable | CliRenderer,
  options?: VerticalSquishOptions,
): VerticalSquishViolation[] {
  const root = getRootNode(rootOrRenderer)
  const critical = options?.criticalLabels ?? ['提交', '取消', '编辑', '撤回', '立即插话', '上一题', '下一题']
  const violations: VerticalSquishViolation[] = []

  const checkLabelBox = (node: Renderable, label: string) => {
    const trimmed = label.trim()
    if (!trimmed) return
    const isMultiLine = trimmed.includes('\n')
    const singleLine = trimmed.replace(/\s+/g, '')
    const expectedWidth = stringWidth(trimmed.replace(/\n/g, ''))
    if (expectedWidth < 2) return
    const w = node.width
    const h = node.height
    const isCritical = critical.some((c) => singleLine === c || singleLine.includes(c))
    const squishedByBox = h > 1 && w > 0 && w < expectedWidth && (isCritical || isInteractiveCandidate(node))
    const squishedByNewline =
      isMultiLine &&
      critical.some((c) => {
        if (c.length < 2) return false
        const pattern = c.split('').join('\\s*\\n\\s*')
        return new RegExp(pattern).test(trimmed)
      })
    if (squishedByBox || squishedByNewline) {
      violations.push({
        label: trimmed,
        expectedWidth,
        actualWidth: w,
        actualHeight: h,
        x: node.screenX,
        y: node.screenY,
        nodeId: node.id,
      })
    }
  }

  const visit = (node: Renderable) => {
    if (!isNodeVisible(node)) return
    const text = readNodePlainText(node)
    if (text && node.width > 0 && node.height > 0) {
      const parent = node.parent
      if (isInteractiveCandidate(node) || (parent && isInteractiveCandidate(parent))) {
        checkLabelBox(node, text)
      } else if (critical.some((c) => text.replace(/\s+/g, '') === c)) {
        checkLabelBox(node, text)
      }
    }
    for (const child of node.getChildren()) {
      visit(child)
    }
  }
  visit(root)

  // Also scan rendered frame lines for vertically stacked critical labels (e.g. "提" on row y, "交" on row y+1 at same col)
  if (options?.spans) {
    const rowStrings = options.spans.lines.map((line) => line.spans.map((s) => s.text).join(''))
    for (const word of ['提交', '取消', '编辑', '撤回']) {
      if (word.length !== 2) continue
      const [c1, c2] = [word[0]!, word[1]!]
      for (let r = 0; r < rowStrings.length - 1; r++) {
        const line1 = rowStrings[r]!
        const line2 = rowStrings[r + 1]!
        let idx = line1.indexOf(c1)
        while (idx !== -1) {
          const col1 = stringWidth(line1.slice(0, idx))
          const idx2 = line2.indexOf(c2)
          if (idx2 !== -1) {
            const col2 = stringWidth(line2.slice(0, idx2))
            if (col1 === col2) {
              // Confirm the cell next to c1 is whitespace/end and not the full word on same line
              const nextChar = line1[idx + 1] ?? ' '
              if (nextChar.trim() === '' || VERTICAL_BORDER_GLYPHS.has(nextChar)) {
                violations.push({
                  label: `${c1}\n${c2}`,
                  expectedWidth: stringWidth(word),
                  actualWidth: stringWidth(c1),
                  actualHeight: 2,
                  x: col1,
                  y: r,
                  nodeId: `frame-cell:${col1},${r}`,
                })
              }
            }
          }
          idx = line1.indexOf(c1, idx + 1)
        }
      }
    }
  }

  return violations
}

export function assertNoVerticalSquish(
  rootOrRenderer: Renderable | CliRenderer,
  options?: VerticalSquishOptions,
): void {
  const violations = findVerticalSquishViolations(rootOrRenderer, options)
  if (violations.length > 0) {
    const summary = violations
      .map(
        (v) =>
          `[${v.nodeId}] label=${JSON.stringify(v.label)} expectedW=${v.expectedWidth} actual=${v.actualWidth}x${v.actualHeight} at (${v.x},${v.y})`,
      )
      .join('\n  ')
    throw new Error(`Vertical squish detected (${violations.length} violation(s)):\n  ${summary}`)
  }
}

export function assertNoUnexpectedEllipsis(
  frame: string,
  mustContainFullStrings: readonly string[],
): void {
  const normalizedFrame = frame.replace(/\r\n/g, '\n')
  const compactFrame = normalizedFrame.replace(/\s+/g, '')
  const failures: string[] = []

  for (const full of mustContainFullStrings) {
    const trimmed = full.trim()
    if (!trimmed) continue
    const compactTarget = trimmed.replace(/\s+/g, '')
    if (!compactFrame.includes(compactTarget)) {
      failures.push(`Missing full text: ${JSON.stringify(trimmed)}`)
      continue
    }
    const prefix = compactTarget.slice(0, Math.min(8, compactTarget.length))
    if (
      compactTarget.length >= 6 &&
      (compactFrame.includes(`${prefix}...`) || compactFrame.includes(`${prefix}…`))
    ) {
      failures.push(`Truncated ellipsis detected near prefix ${JSON.stringify(prefix)} for ${JSON.stringify(trimmed)}`)
    }
  }

  if (failures.length > 0) {
    throw new Error(`Unexpected ellipsis/truncation detected:\n  ${failures.join('\n  ')}`)
  }
}

export function extractSpanFgHexForSubstring(spans: CapturedFrame, needle: string): string[] {
  const results: string[] = []
  for (const line of spans.lines) {
    const fullLine = line.spans.map((s) => s.text).join('')
    if (!fullLine.includes(needle)) continue
    let offset = 0
    for (const span of line.spans) {
      const start = offset
      const end = offset + span.text.length
      offset = end
      const matchIdx = fullLine.indexOf(needle)
      if (matchIdx === -1) continue
      const matchEnd = matchIdx + needle.length
      if (end > matchIdx && start < matchEnd) {
        results.push(rgbaToHex(span.fg))
      }
    }
  }
  return results
}

export function findLineIndicesContaining(spans: CapturedFrame, needle: string): number[] {
  const indices: number[] = []
  for (let i = 0; i < spans.lines.length; i++) {
    const text = spans.lines[i]!.spans.map((s) => s.text).join('')
    if (text.includes(needle)) indices.push(i)
  }
  return indices
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

export function isWarmAmberHex(hex: string): boolean {
  const [r, g, b] = hexToRgb(hex)
  return r > g && g > b && r - b >= 60
}

export function isCoolBlueCyanHex(hex: string): boolean {
  const [r, g, b] = hexToRgb(hex)
  return b > r && b - r >= 40
}

export function hexDistance(a: string, b: string): number {
  const [r1, g1, b1] = hexToRgb(a)
  const [r2, g2, b2] = hexToRgb(b)
  return Math.max(Math.abs(r1 - r2), Math.abs(g1 - g2), Math.abs(b1 - b2))
}

export interface LeftBorderHexOptions {
  /** Number of rows above/below the matched text line to also check for the border glyph. */
  readonly rowPadding?: number
  /** Optional max per-channel RGB delta (0 = exact match) to tolerate compositor alpha blending. */
  readonly tolerance?: number
}

export function extractLeftBorderHexNearText(
  spans: CapturedFrame,
  needle: string,
  options?: LeftBorderHexOptions,
): string[] {
  const padding = options?.rowPadding ?? 1
  const matchedRows = findLineIndicesContaining(spans, needle)
  const hexes: string[] = []

  for (const row of matchedRows) {
    const minR = Math.max(0, row - padding)
    const maxR = Math.min(spans.lines.length - 1, row + padding)
    for (let r = minR; r <= maxR; r++) {
      const line = spans.lines[r]!
      const fullLine = line.spans.map((s) => s.text).join('')
      const needleIdx = fullLine.indexOf(needle)
      let offset = 0
      for (const span of line.spans) {
        const start = offset
        offset += span.text.length
        if (needleIdx !== -1 && start >= needleIdx) break
        for (const ch of span.text) {
          if (VERTICAL_BORDER_GLYPHS.has(ch)) {
            hexes.push(rgbaToHex(span.fg))
          }
        }
      }
    }
  }
  return hexes
}

export function assertLeftBorderHexNearText(
  spans: CapturedFrame,
  needle: string,
  expectedHex: string,
  options?: LeftBorderHexOptions,
): void {
  const target = expectedHex.toLowerCase()
  const tolerance = options?.tolerance ?? 0
  const hexes = extractLeftBorderHexNearText(spans, needle, options).map((h) => h.toLowerCase())
  if (hexes.length === 0) {
    throw new Error(`No vertical border glyph found to the left of ${JSON.stringify(needle)}`)
  }
  const matched = hexes.some((h) => h === target || (tolerance > 0 && hexDistance(h, target) <= tolerance))
  if (!matched) {
    throw new Error(
      `Left border color mismatch near ${JSON.stringify(needle)}: expected ${target} (tol=${tolerance}), observed [${[...new Set(hexes)].join(', ')}]`,
    )
  }
}

export function assertCanonicalVocabularyClean(frame: string): void {
  const violations: string[] = []
  if (frame.includes('完全模式')) {
    violations.push('Forbidden term "完全模式" found (expected "完全访问")')
  }
  if (frame.includes('只读规划')) {
    violations.push('Forbidden term "只读规划" found')
  }
  if (/模式\s+模式/.test(frame)) {
    violations.push('Duplicated suffix "模式 模式" found')
  }
  // Reject standalone "构建" as a mode badge / switch notice (e.g. "构建 · DeepSeek", "切换至 构建", "已从 构建")
  if (/(?:^|\s|·|\||\[|\()构建(?=\s|·|\||\]|\)|$)/m.test(frame)) {
    violations.push('Forbidden non-dsh mode badge "构建" found (expected "工作区写入")')
  }
  if (violations.length > 0) {
    throw new Error(`Canonical dsh vocabulary violation(s):\n  ${violations.join('\n  ')}`)
  }
}
