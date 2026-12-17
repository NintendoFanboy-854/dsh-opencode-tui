// Ambient types bridging SolidJS JSX (`Node` / `Element`) with OpenTUI Renderables in Node 26
// (without pulling in lib.dom.d.ts's browser-only DOM Node properties) and optional browser globals
// guarded behind `options.pageLifecycle` in `@opencode/client/solid/connection.ts`.

interface Node {}
interface Element extends Node {}

declare const document: {
  readonly visibilityState: "visible" | "hidden"
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

declare const window: {
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}
