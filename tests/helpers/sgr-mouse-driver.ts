import type { Renderable } from '@opentui/core'
import { MouseButtons, type MouseEventOptions, type TestRendererSetup } from '@opentui/core/testing'

export interface ScreenPoint {
  readonly x: number
  readonly y: number
}

function isRenderableVisible(node: Renderable): boolean {
  let cur: Renderable | null = node
  while (cur) {
    if (cur.visible === false) return false
    cur = cur.parent
  }
  return true
}

export function getRenderableScreenCenter(node: Renderable): ScreenPoint {
  const w = Math.max(1, node.width)
  const h = Math.max(1, node.height)
  return {
    x: Math.floor(node.screenX + w / 2),
    y: Math.floor(node.screenY + h / 2),
  }
}

export interface FindVisibleOptions {
  /** Return the last (topmost painted) matching node instead of the first. */
  readonly preferTopmost?: boolean
  /** Require node bounds to be strictly within renderer dimensions. */
  readonly bounds?: { readonly width: number; readonly height: number }
}

export function findAllVisibleRenderablesByText(
  root: Renderable,
  needle: string,
  options?: FindVisibleOptions,
): Renderable[] {
  const matches: Renderable[] = []
  const visit = (node: Renderable) => {
    if (!isRenderableVisible(node)) return
    const raw = (node as unknown as { plainText?: unknown }).plainText
    if (typeof raw === 'string' && raw.includes(needle)) {
      const target = node
      if (target.width > 0 && target.height > 0) {
        if (options?.bounds) {
          const inX = target.screenX >= 0 && target.screenX < options.bounds.width
          const inY = target.screenY >= 0 && target.screenY < options.bounds.height
          if (!inX || !inY) {
            return
          }
        }
        matches.push(target)
      }
    }
    for (const child of node.getChildren()) {
      visit(child)
    }
  }
  visit(root)
  return matches
}

export function findVisibleRenderableByText(
  root: Renderable,
  needle: string,
  options?: FindVisibleOptions,
): Renderable | undefined {
  const matches = findAllVisibleRenderablesByText(root, needle, options)
  if (matches.length === 0) return undefined
  return options?.preferTopmost ? matches[matches.length - 1] : matches[0]
}

export async function clickRenderableViaSgr(
  setup: Pick<TestRendererSetup, 'mockMouse' | 'renderOnce'>,
  node: Renderable | undefined,
  options?: MouseEventOptions,
): Promise<ScreenPoint> {
  if (!node) {
    throw new Error('clickRenderableViaSgr received undefined Renderable')
  }
  await setup.renderOnce()
  const pt = getRenderableScreenCenter(node)
  await setup.mockMouse.click(pt.x, pt.y, options?.button ?? MouseButtons.LEFT, {
    delayMs: options?.delayMs ?? 0,
    modifiers: options?.modifiers,
  })
  await setup.renderOnce()
  return pt
}

export async function clickCoordsViaSgr(
  setup: Pick<TestRendererSetup, 'mockMouse' | 'renderOnce'>,
  x: number,
  y: number,
  options?: MouseEventOptions,
): Promise<void> {
  await setup.renderOnce()
  await setup.mockMouse.click(x, y, options?.button ?? MouseButtons.LEFT, {
    delayMs: options?.delayMs ?? 0,
    modifiers: options?.modifiers,
  })
  await setup.renderOnce()
}

export async function clickTextViaSgr(
  setup: Pick<TestRendererSetup, 'mockMouse' | 'renderOnce' | 'renderer'>,
  needle: string,
  options?: FindVisibleOptions & MouseEventOptions,
): Promise<ScreenPoint> {
  await setup.renderOnce()
  const node = findVisibleRenderableByText(setup.renderer.root, needle, {
    preferTopmost: options?.preferTopmost ?? true,
    bounds: options?.bounds ?? {
      width: setup.renderer.width,
      height: setup.renderer.height,
    },
  })
  if (!node) {
    throw new Error(`clickTextViaSgr could not find visible Renderable containing ${JSON.stringify(needle)}`)
  }
  return clickRenderableViaSgr(setup, node, options)
}

export async function scrollAtRenderableViaSgr(
  setup: Pick<TestRendererSetup, 'mockMouse' | 'renderOnce'>,
  node: Renderable,
  direction: 'up' | 'down' | 'left' | 'right',
  count = 1,
): Promise<ScreenPoint> {
  await setup.renderOnce()
  const pt = getRenderableScreenCenter(node)
  for (let i = 0; i < count; i++) {
    await setup.mockMouse.scroll(pt.x, pt.y, direction, { delayMs: 0 })
  }
  await setup.renderOnce()
  return pt
}

export interface OcclusionCheckOptions {
  readonly underlyingPoint: ScreenPoint
  readonly getUnderlyingClickCount: () => number
  readonly flush?: () => Promise<void>
}

export async function assertModalOccludesUnderlyingClick(
  setup: Pick<TestRendererSetup, 'mockMouse' | 'renderOnce'>,
  options: OcclusionCheckOptions,
): Promise<void> {
  const before = options.getUnderlyingClickCount()
  await clickCoordsViaSgr(setup, options.underlyingPoint.x, options.underlyingPoint.y)
  if (options.flush) await options.flush()
  const after = options.getUnderlyingClickCount()
  if (after !== before) {
    throw new Error(
      `Modal click-through detected at (${options.underlyingPoint.x},${options.underlyingPoint.y}): underlying click count changed from ${before} to ${after}`,
    )
  }
}
