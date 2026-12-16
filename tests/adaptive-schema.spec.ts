import { Context } from '@deepseek-ai/cordis'
import type { Entry } from '@deepseek-ai/cordis-plugin-loader'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createConfigProjector, LOADER_EXPRESSION_SCHEMA } from '@deepseek-ai/dsh-app-boot'
import {
  createLaunchEnvironmentSnapshot,
  DSH_LAUNCH_ENVIRONMENT_KEY,
} from '@deepseek-ai/dsh-launch-environment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {
  ToolCallView,
  ToolDefinition,
  ToolResult,
  ToolResultView,
} from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  coerceFieldInputValue,
  DEFAULT_SIDEBAR_MIN_COLUMNS,
  detectLspAvailability,
  detectTerminalAdaptation,
  extractContentBlocksText,
  extractFileBlocks,
  extractImageBlocks,
  inspectLivePluginConfigs,
  normalizeToolCallView,
  normalizeToolResultView,
  projectJsonSchemaToFields,
  setNestedConfigValue,
} from '../src/bridge/adaptive-schema.ts'
import type { AdaptiveFormField } from '../src/types.ts'

function createMockToolDefinition(options: {
  name: string
  presentCall?: (args: unknown) => ToolCallView | undefined
  presentResult?: (args: unknown, result: ToolResult) => ToolResultView | undefined
}): ToolDefinition {
  const base: ToolDefinition = {
    name: options.name,
    description: `Mock tool ${options.name}`,
    parameters: { type: 'object', properties: {} },
    output: {
      schema: { type: 'object', properties: {} },
      render: () => [],
    },
    execute: async () => ({}),
  }
  if (options.presentCall) {
    base.presentCall = options.presentCall
  }
  if (options.presentResult) {
    base.presentResult = options.presentResult
  }
  return base
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('adaptive Schemastery JSON Schema projection', () => {
  it('unwraps real createConfigProjector loaderExpression and nullable branches into typed fields', async () => {
    const nativeSchema = z.object({
      themeName: z.union(['opencode', 'tokyonight']).default('opencode'),
      sidebarMinColumns: z.natural().min(60).default(DEFAULT_SIDEBAR_MIN_COLUMNS),
      callbackPort: z.natural().max(65535).default(0),
      debug: z.boolean().default(false),
      tags: z.array(z.string()).default([]),
    })

    const project = await createConfigProjector()
    const projected = project(nativeSchema, 'config')
    const schemaDoc: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $defs: {
        ...projected.definitions,
        loaderExpression: LOADER_EXPRESSION_SCHEMA,
      },
      ...projected.schema,
    }

    const fields = projectJsonSchemaToFields(schemaDoc)
    expect(fields.length).toBe(5)
    expect(fields.every((field) => field.kind !== 'json-fallback')).toBe(true)

    const byKey = new Map<string, AdaptiveFormField>(fields.map((field) => [field.key, field]))

    const themeField = byKey.get('themeName')
    expect(themeField).toBeDefined()
    expect(themeField?.kind).toBe('enum')
    expect(themeField?.path).toEqual(['themeName'])
    expect(themeField?.defaultValue).toBe('opencode')
    expect(themeField?.enumValues).toEqual(['opencode', 'tokyonight'])

    const sidebarField = byKey.get('sidebarMinColumns')
    expect(sidebarField).toBeDefined()
    expect(['integer', 'number']).toContain(sidebarField?.kind)
    expect(sidebarField?.path).toEqual(['sidebarMinColumns'])
    expect(sidebarField?.defaultValue).toBe(120)

    const portField = byKey.get('callbackPort')
    expect(portField).toBeDefined()
    expect(['integer', 'number']).toContain(portField?.kind)
    expect(portField?.path).toEqual(['callbackPort'])
    expect(portField?.defaultValue).toBe(0)

    const debugField = byKey.get('debug')
    expect(debugField).toBeDefined()
    expect(debugField?.kind).toBe('boolean')
    expect(debugField?.path).toEqual(['debug'])
    expect(debugField?.defaultValue).toBe(false)

    const tagsField = byKey.get('tags')
    expect(tagsField).toBeDefined()
    expect(tagsField?.kind).toBe('string-array')
    expect(tagsField?.path).toEqual(['tags'])
    expect(tagsField?.defaultValue).toEqual([])
  })

  it('projects nested object groups and falls back cleanly on heterogeneous schemas', async () => {
    const nestedNative = z.object({
      layout: z.object({
        headerLabel: z.string().default('workspace'),
        scaleRatio: z.number().default(1.25),
      }),
    })
    const project = await createConfigProjector()
    const projected = project(nestedNative, 'config')
    const schemaDoc: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $defs: {
        ...projected.definitions,
        loaderExpression: LOADER_EXPRESSION_SCHEMA,
      },
      ...projected.schema,
    }

    const fields = projectJsonSchemaToFields(schemaDoc)
    expect(fields.length).toBe(1)
    const group = fields[0]
    expect(group?.kind).toBe('object-group')
    expect(group?.path).toEqual(['layout'])
    expect(group?.children?.length).toBe(2)

    const headerChild = group?.children?.find((child) => child.key === 'headerLabel')
    const ratioChild = group?.children?.find((child) => child.key === 'scaleRatio')
    expect(headerChild?.kind).toBe('string')
    expect(headerChild?.path).toEqual(['layout', 'headerLabel'])
    expect(ratioChild?.kind).toBe('number')
    expect(ratioChild?.path).toEqual(['layout', 'scaleRatio'])

    const fallbackFields = projectJsonSchemaToFields({
      type: 'object',
      properties: {
        matrix: {
          type: 'array',
          items: {
            type: 'object',
            properties: { weight: { type: 'number' } },
          },
        },
      },
    })
    expect(fallbackFields.length).toBe(1)
    expect(fallbackFields[0]?.kind).toBe('json-fallback')
  })
})

describe('inspectLivePluginConfigs discovery paths', () => {
  it('delegates to cordisInspect when mounted and merges configEditor layer values', async () => {
    const nativeSchema = z.object({
      themeName: z.union(['opencode', 'tokyonight']).default('opencode'),
      sidebarMinColumns: z.number().step(1).default(120),
    })
    const project = await createConfigProjector()
    const projected = project(nativeSchema, 'config')
    const projectedDoc = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $defs: {
        ...projected.definitions,
        loaderExpression: LOADER_EXPRESSION_SCHEMA,
      },
      ...projected.schema,
    }

    const ctx = new Context()
    const tuiEntry = {
      id: 'dsh-opencode-tui',
      disabled: false,
      options: {
        id: 'dsh-opencode-tui',
        name: '@local/dsh-opencode-tui',
        config: { themeName: 'tokyonight' },
      },
      fiber: {
        uid: 1,
        runtime: { Config: nativeSchema },
      },
    } as unknown as Entry

    const querySpy = vi.fn(
      async (
        platform: string,
        providerId: string,
        methodName: string,
        input: Record<string, unknown> | undefined,
        _agent: Agent,
        signal: AbortSignal,
      ) => {
        expect(platform).toBe('host')
        expect(providerId).toBe('Config')
        expect(methodName).toBe('listConfigs')
        expect(signal).toBeInstanceOf(AbortSignal)

        if (input && typeof input.entry === 'string') {
          return {
            id: 'dsh-opencode-tui',
            patchId: 'dsh-opencode-tui',
            name: '@local/dsh-opencode-tui',
            status: 'schema',
            acceptsMissing: true,
            limitations: ['custom validator skipped'],
            schema: projectedDoc,
          }
        }
        return {
          entries: [
            {
              id: 'dsh-opencode-tui',
              patchId: 'dsh-opencode-tui',
              name: '@local/dsh-opencode-tui',
              status: 'schema',
            },
            {
              id: 'file-reference-local',
              patchId: 'file-reference-local',
              name: '@deepseek-ai/dsh-file-reference-local',
              status: 'absent',
            },
          ],
          total: 2,
          nextOffset: null,
        }
      },
    )

    ctx.provide('cordisInspect', { query: querySpy })
    ctx.provide('configEditor', {
      entries: () => [tuiEntry],
      configuration: () => [
        {
          entry: tuiEntry,
          inherited: { sidebarMinColumns: 120 },
          override: { themeName: 'tokyonight' },
          inserted: true,
        },
      ],
    })

    const mockAgent = { id: SessionId('sess-inspect-1'), ctx } as unknown as Agent
    const controller = new AbortController()
    const entries = await inspectLivePluginConfigs(ctx, mockAgent, controller.signal)

    expect(querySpy).toHaveBeenCalled()
    const tuiRow = entries.find((row) => row.id === 'dsh-opencode-tui')
    expect(tuiRow).toBeDefined()
    expect(tuiRow?.status).toBe('schema')
    expect(tuiRow?.pluginName).toBe('@local/dsh-opencode-tui')
    expect(tuiRow?.entryRef).toBe(tuiEntry)
    expect(tuiRow?.currentValues).toMatchObject({ themeName: 'tokyonight' })
    expect(tuiRow?.inheritedValues).toMatchObject({ sidebarMinColumns: 120 })
    expect(tuiRow?.limitations).toContain('custom validator skipped')
    expect(tuiRow?.fields.map((field) => field.key)).toEqual(['themeName', 'sidebarMinColumns'])
  })

  it('falls back to direct Loader and configEditor inspection when cordisInspect is absent', async () => {
    const nativeSchema = z.object({
      defaultSubmitMode: z.union(['followup', 'steer']).default('followup'),
      maxTranscriptItems: z.number().step(1).default(500),
    })

    const schemaEntry = {
      id: 'dsh-opencode-tui',
      disabled: false,
      options: {
        id: 'dsh-opencode-tui',
        name: '@local/dsh-opencode-tui',
        config: { maxTranscriptItems: 300 },
      },
      fiber: {
        uid: 2,
        config: { maxTranscriptItems: 300 },
        rawConfig: { maxTranscriptItems: 300 },
        effectiveConfig: { defaultSubmitMode: 'followup', maxTranscriptItems: 300 },
        runtime: { Config: nativeSchema },
      },
    } as unknown as Entry

    const inactiveEntry = {
      id: 'disabled-row',
      disabled: true,
      options: {
        id: 'disabled-row',
        name: '@deepseek-ai/dsh-disabled-demo',
      },
      fiber: undefined,
    } as unknown as Entry

    const ctx = new Context()
    ctx.provide('loader', {
      *entries() {
        yield schemaEntry
        yield inactiveEntry
      },
      resolve: (id: string) => (id === 'dsh-opencode-tui' ? schemaEntry : inactiveEntry),
    })
    ctx.provide('configEditor', {
      entries: () => [schemaEntry],
      configuration: () => [
        {
          entry: schemaEntry,
          inherited: { defaultSubmitMode: 'followup' },
          override: { maxTranscriptItems: 300 },
          inserted: true,
        },
      ],
    })

    const rows = await inspectLivePluginConfigs(ctx)
    const activeRow = rows.find((row) => row.id === 'dsh-opencode-tui')
    const disabledRow = rows.find((row) => row.id === 'disabled-row')

    expect(activeRow).toBeDefined()
    expect(activeRow?.status).toBe('schema')
    expect(activeRow?.entryRef).toBe(schemaEntry)
    expect(activeRow?.fields.length).toBe(2)
    expect(activeRow?.currentValues).toMatchObject({ maxTranscriptItems: 300 })
    expect(disabledRow?.status).toBe('inactive')
  })
})

describe('LSP availability and terminal adaptation detectors', () => {
  it('reports optional ctx.get(lsp) presence without throwing when unmounted', () => {
    const emptyCtx = new Context()
    const absent = detectLspAvailability(emptyCtx)
    expect(absent.available).toBe(false)
    expect(absent.label.length).toBeGreaterThan(0)

    const activeCtx = new Context()
    activeCtx.provide('lsp', {
      registerProvider: () => () => {},
      query: async () => ({ locations: [] }),
    })
    const present = detectLspAvailability(activeCtx)
    expect(present.available).toBe(true)
    expect(present.label.length).toBeGreaterThan(0)
  })

  it('switches layout at the 120-column default threshold, honors explicit 100-column override, and handles non-TTY and SSH sessions', () => {
    expect(DEFAULT_SIDEBAR_MIN_COLUMNS).toBe(120)
    vi.stubEnv('SSH_CONNECTION', '')
    vi.stubEnv('SSH_TTY', '')
    vi.stubEnv('SSH_CLIENT', '')

    const localCtx = new Context()
    localCtx.provide(
      DSH_LAUNCH_ENVIRONMENT_KEY,
      createLaunchEnvironmentSnapshot([{ source: 'process', values: {} }]),
    )

    for (const [cols, rows] of [[68, 20], [80, 24], [96, 28], [100, 30], [119, 32]] as const) {
      const single = detectTerminalAdaptation(localCtx, { columns: cols, rows, isTTY: true })
      expect(single.isInteractiveTty).toBe(true)
      expect(single.isSshSession).toBe(false)
      expect(single.layoutMode).toBe('single-column')
      expect(single.sidebarMinColumns).toBe(120)
    }

    for (const [cols, rows] of [[120, 36], [160, 44]] as const) {
      const wide = detectTerminalAdaptation(localCtx, { columns: cols, rows, isTTY: true })
      expect(wide.isInteractiveTty).toBe(true)
      expect(wide.isSshSession).toBe(false)
      expect(wide.layoutMode).toBe('two-column')
      expect(wide.sidebarMinColumns).toBe(120)
    }

    const customOverrideWide = detectTerminalAdaptation(localCtx, { columns: 100, rows: 30, isTTY: true }, 100)
    expect(customOverrideWide.layoutMode).toBe('two-column')
    expect(customOverrideWide.sidebarMinColumns).toBe(100)

    const customOverrideNarrow = detectTerminalAdaptation(localCtx, { columns: 99, rows: 30, isTTY: true }, 100)
    expect(customOverrideNarrow.layoutMode).toBe('single-column')
    expect(customOverrideNarrow.sidebarMinColumns).toBe(100)

    const nonTty = detectTerminalAdaptation(localCtx, { columns: 80, rows: 24, isTTY: false })
    expect(nonTty.isInteractiveTty).toBe(false)
    expect(nonTty.layoutMode).toBe('single-column')

    vi.stubEnv('SSH_CONNECTION', '10.0.0.1 51000 10.0.0.2 22')
    const sshCtx = new Context()
    sshCtx.provide(
      DSH_LAUNCH_ENVIRONMENT_KEY,
      createLaunchEnvironmentSnapshot([
        { source: 'process', values: { SSH_CONNECTION: '10.0.0.1 51000 10.0.0.2 22' } },
      ]),
    )
    const sshAdaptation = detectTerminalAdaptation(sshCtx, { columns: 120, rows: 40, isTTY: true })
    expect(sshAdaptation.isSshSession).toBe(true)
    expect(sshAdaptation.layoutMode).toBe('two-column')
  })

  it('detects terminal graphics protocols (kitty, sixel, blocks), multiplexers (tmux, zellij), truecolor, OSC-8, and OSC-52', () => {
    const ctx = new Context()

    const kittyState = detectTerminalAdaptation(
      ctx,
      { columns: 120, rows: 36, isTTY: true },
      120,
      { TERM: 'xterm-kitty', KITTY_WINDOW_ID: '1', COLORTERM: 'truecolor' },
    )
    expect(kittyState.graphicsProtocol).toBe('kitty')
    expect(kittyState.kittyGraphics).toBe(true)
    expect(kittyState.truecolor).toBe(true)
    expect(kittyState.osc8Hyperlinks).toBe(true)
    expect(kittyState.osc52Clipboard).toBe(true)
    expect(kittyState.multiplexer).toBeUndefined()

    const ghosttyState = detectTerminalAdaptation(
      ctx,
      { columns: 120, rows: 36, isTTY: true },
      120,
      { TERM_PROGRAM: 'ghostty' },
    )
    expect(ghosttyState.graphicsProtocol).toBe('kitty')
    expect(ghosttyState.kittyGraphics).toBe(true)

    const sixelFoot = detectTerminalAdaptation(
      ctx,
      { columns: 100, rows: 30, isTTY: true },
      120,
      { TERM: 'foot', TERM_PROGRAM: 'foot' },
    )
    expect(sixelFoot.graphicsProtocol).toBe('sixel')
    expect(sixelFoot.kittyGraphics).toBe(false)
    expect(sixelFoot.sixelGraphics).toBe(true)
    expect(sixelFoot.truecolor).toBe(true)

    const blocksFallback = detectTerminalAdaptation(
      ctx,
      { columns: 80, rows: 24, isTTY: true },
      120,
      { TERM: 'xterm-256color', COLORTERM: '24bit', TMUX: '/tmp/tmux-1000/default,42,0' },
    )
    expect(blocksFallback.graphicsProtocol).toBe('blocks')
    expect(blocksFallback.kittyGraphics).toBe(false)
    expect(blocksFallback.sixelGraphics).toBe(false)
    expect(blocksFallback.truecolor).toBe(true)
    expect(blocksFallback.multiplexer).toBe('tmux')

    const zellijState = detectTerminalAdaptation(
      ctx,
      { columns: 80, rows: 24, isTTY: true },
      120,
      { TERM: 'xterm-256color', ZELLIJ_SESSION_NAME: 'dev-session' },
    )
    expect(zellijState.multiplexer).toBe('zellij')
  })
})

describe('form value coercion and immutable nested config updates', () => {
  it('coerces each SchemaFieldKind and rejects malformed inputs', () => {
    const intField: AdaptiveFormField = {
      path: ['sidebarMinColumns'],
      key: 'sidebarMinColumns',
      label: 'sidebarMinColumns',
      kind: 'integer',
      required: false,
    }
    expect(coerceFieldInputValue(intField, '120')).toEqual({ ok: true, value: 120 })
    expect(coerceFieldInputValue(intField, '12.5').ok).toBe(false)
    expect(coerceFieldInputValue(intField, 'abc').ok).toBe(false)

    const boolField: AdaptiveFormField = {
      path: ['debug'],
      key: 'debug',
      label: 'debug',
      kind: 'boolean',
      required: false,
    }
    expect(coerceFieldInputValue(boolField, 'true')).toEqual({ ok: true, value: true })
    expect(coerceFieldInputValue(boolField, 'false')).toEqual({ ok: true, value: false })
    expect(coerceFieldInputValue(boolField, 'invalid').ok).toBe(false)

    const enumField: AdaptiveFormField = {
      path: ['themeName'],
      key: 'themeName',
      label: 'themeName',
      kind: 'enum',
      required: false,
      enumValues: ['opencode', 'nord'],
    }
    expect(coerceFieldInputValue(enumField, 'nord')).toEqual({ ok: true, value: 'nord' })
    expect(coerceFieldInputValue(enumField, 'unknown').ok).toBe(false)

    const arrayField: AdaptiveFormField = {
      path: ['tags'],
      key: 'tags',
      label: 'tags',
      kind: 'string-array',
      required: false,
    }
    expect(coerceFieldInputValue(arrayField, 'tui, solid')).toEqual({
      ok: true,
      value: ['tui', 'solid'],
    })

    const jsonField: AdaptiveFormField = {
      path: ['extra'],
      key: 'extra',
      label: 'extra',
      kind: 'json-fallback',
      required: false,
    }
    expect(coerceFieldInputValue(jsonField, '{"limit":5}')).toEqual({
      ok: true,
      value: { limit: 5 },
    })
    expect(coerceFieldInputValue(jsonField, '{bad-json').ok).toBe(false)
  })

  it('returns a new nested configuration object without mutating the base object', () => {
    const base = {
      ui: { themeName: 'opencode', sidebarMinColumns: 120 },
      maxTranscriptItems: 500,
    }
    const updated = setNestedConfigValue(base, ['ui', 'themeName'], 'catppuccin')
    expect(updated).toEqual({
      ui: { themeName: 'catppuccin', sidebarMinColumns: 120 },
      maxTranscriptItems: 500,
    })
    expect(base.ui.themeName).toBe('opencode')
    expect(setNestedConfigValue({}, ['nested', 'flag'], true)).toEqual({
      nested: { flag: true },
    })
  })
})

describe('tool call, tool result, and multimodal attachment block normalization', () => {
  it('extracts image blocks (including offloaded state) and file blocks from ContentBlock arrays', () => {
    const multimodalBlocks = [
      { type: 'text', text: 'Analyze chart and spec' },
      {
        type: 'image',
        attachment: {
          attachmentId: 'att-img-1',
          name: 'chart.png',
          mediaType: 'image/png',
          bytes: 2048,
          width: 48,
          height: 24,
        },
      },
      {
        type: 'image',
        offloaded: true,
        attachment: {
          attachmentId: 'att-img-2',
          name: 'old-shot.png',
          mediaType: 'image/png',
          bytes: 8192,
        },
      },
      {
        type: 'file',
        attachment: {
          attachmentId: 'att-file-1',
          name: 'report.pdf',
          mediaType: 'application/pdf',
          bytes: 16384,
        },
      },
    ] as unknown as ContentBlock[]

    const images = extractImageBlocks(multimodalBlocks)
    expect(images).toEqual([
      {
        id: 'att-img-1',
        name: 'chart.png',
        mediaType: 'image/png',
        bytes: 2048,
        width: 48,
        height: 24,
      },
      {
        id: 'att-img-2',
        name: 'old-shot.png',
        mediaType: 'image/png',
        bytes: 8192,
        offloaded: true,
      },
    ])

    const files = extractFileBlocks(multimodalBlocks)
    expect(files).toEqual([
      {
        id: 'att-file-1',
        name: 'report.pdf',
        mediaType: 'application/pdf',
        bytes: 16384,
      },
    ])
  })

  it('normalizes all 3 pending ToolCallView variants and handles missing definitions', () => {
    const fallbackCall = normalizeToolCallView(undefined, 'custom_tool', { a: 1 }, '{"a":1}')
    expect(fallbackCall.card).toBe('generic')
    expect(fallbackCall.title).toContain('custom_tool')

    const terminalDef = createMockToolDefinition({
      name: 'bash',
      presentCall: () => ({
        card: 'terminal',
        title: 'pnpm test',
        description: 'Run Vitest suite',
        cwd: 'packages/tui',
      }),
    })
    expect(normalizeToolCallView(terminalDef, 'bash', { command: 'pnpm test' }, '{}')).toEqual({
      card: 'terminal',
      title: 'pnpm test',
      description: 'Run Vitest suite',
      cwd: 'packages/tui',
    })

    const diffDef = createMockToolDefinition({
      name: 'edit',
      presentCall: () => ({
        card: 'diff',
        title: 'Edit src/app.tsx',
        diffs: [
          {
            path: 'src/app.tsx',
            oldText: 'const cols = 80',
            newText: 'const cols = 120',
          },
        ],
        locations: [{ path: 'src/app.tsx', line: 12 }],
      }),
    })
    expect(normalizeToolCallView(diffDef, 'edit', {}, '{}')).toEqual({
      card: 'diff',
      title: 'Edit src/app.tsx',
      diffs: [
        {
          path: 'src/app.tsx',
          oldText: 'const cols = 80',
          newText: 'const cols = 120',
        },
      ],
      locations: [{ path: 'src/app.tsx', line: 12 }],
    })
  })

  it('normalizes all 6 completed ToolResultView variants using exact upstream shapes', () => {
    const blocks: ContentBlock[] = [
      { type: 'text', text: 'First line' },
      { type: 'reasoning', text: 'Hidden reasoning' },
      { type: 'text', text: 'Second line' },
    ]
    const extracted = extractContentBlocksText(blocks)
    expect(extracted).toContain('First line')
    expect(extracted).toContain('Second line')

    const rawResult: ToolResult = {
      content: [{ type: 'text', text: 'Raw tool output' }],
      isError: false,
    }

    const genericNormalized = normalizeToolResultView(undefined, {}, rawResult)
    expect(genericNormalized.view.card).toBe('generic')
    expect(genericNormalized.fallbackText).toContain('Raw tool output')

    const terminalDef = createMockToolDefinition({
      name: 'bash',
      presentResult: () => ({
        card: 'terminal',
        title: 'pnpm test',
        output: '3 passed',
        exitCode: 0,
      }),
    })
    expect(normalizeToolResultView(terminalDef, {}, rawResult).view).toEqual({
      card: 'terminal',
      title: 'pnpm test',
      output: '3 passed',
      exitCode: 0,
    })

    const diffDef = createMockToolDefinition({
      name: 'write',
      presentResult: () => ({
        card: 'diff',
        title: 'Write src/new.ts',
        diffs: [{ path: 'src/new.ts', oldText: null, newText: 'export const x = 1\n' }],
      }),
    })
    expect(normalizeToolResultView(diffDef, {}, rawResult).view).toEqual({
      card: 'diff',
      title: 'Write src/new.ts',
      diffs: [{ path: 'src/new.ts', oldText: null, newText: 'export const x = 1\n' }],
    })

    const grepDef = createMockToolDefinition({
      name: 'grep',
      presentResult: () => ({
        card: 'search',
        shape: 'matches',
        files: [
          {
            path: 'src/index.tsx',
            matches: [{ lineNumber: 14, line: 'export function apply' }],
          },
        ],
        truncated: false,
        total: 1,
      }),
    })
    expect(normalizeToolResultView(grepDef, {}, rawResult).view).toEqual({
      card: 'search',
      shape: 'matches',
      files: [
        {
          path: 'src/index.tsx',
          matches: [{ lineNumber: 14, line: 'export function apply' }],
        },
      ],
      truncated: false,
      total: 1,
    })

    const globDef = createMockToolDefinition({
      name: 'glob',
      presentResult: () => ({
        card: 'search',
        shape: 'paths',
        paths: ['src/index.tsx', 'src/app.tsx'],
        truncated: false,
        total: 2,
      }),
    })
    expect(normalizeToolResultView(globDef, {}, rawResult).view).toEqual({
      card: 'search',
      shape: 'paths',
      paths: ['src/index.tsx', 'src/app.tsx'],
      truncated: false,
      total: 2,
    })

    const readDef = createMockToolDefinition({
      name: 'read',
      presentResult: () => ({
        card: 'read',
        path: 'src/types.ts',
        offset: 1,
        lines: [{ number: 1, text: 'export type ThemeColor = string' }],
        totalLines: 308,
        lang: 'ts',
      }),
    })
    expect(normalizeToolResultView(readDef, {}, rawResult).view).toEqual({
      card: 'read',
      path: 'src/types.ts',
      offset: 1,
      lines: [{ number: 1, text: 'export type ThemeColor = string' }],
      totalLines: 308,
      lang: 'ts',
    })

    const webSearchDef = createMockToolDefinition({
      name: 'web_search',
      presentResult: () => ({
        card: 'web',
        kind: 'search',
        sources: [{ url: 'https://example.com/guide', title: 'Guide', snippet: 'Reference' }],
        answer: 'Found guide',
        truncated: false,
      }),
    })
    expect(normalizeToolResultView(webSearchDef, {}, rawResult).view).toEqual({
      card: 'web',
      kind: 'search',
      sources: [{ url: 'https://example.com/guide', title: 'Guide', snippet: 'Reference' }],
      answer: 'Found guide',
      truncated: false,
    })

    const webFetchDef = createMockToolDefinition({
      name: 'web_fetch',
      presentResult: () => ({
        card: 'web',
        kind: 'fetch',
        url: 'https://example.com/guide',
        statusCode: 200,
        truncated: false,
      }),
    })
    expect(normalizeToolResultView(webFetchDef, {}, rawResult).view).toEqual({
      card: 'web',
      kind: 'fetch',
      url: 'https://example.com/guide',
      statusCode: 200,
      truncated: false,
    })
  })
})

describe('detectTerminalAdaptation sidebar threshold and SSH/TTY detection', () => {
  it('switches between single-column (< 120) and two-column (>= 120) with default sidebarMinColumns and supports custom 100 override', () => {
    expect(DEFAULT_SIDEBAR_MIN_COLUMNS).toBe(120)
    const ctx = new Context()
    const prevSshConn = process.env.SSH_CONNECTION
    const prevSshClient = process.env.SSH_CLIENT
    const prevSshTty = process.env.SSH_TTY
    try {
      delete process.env.SSH_CONNECTION
      delete process.env.SSH_CLIENT
      delete process.env.SSH_TTY

      const narrow = detectTerminalAdaptation(ctx, {
        isTTY: true,
        columns: 119,
        rows: 30,
      })
      expect(narrow.isInteractiveTty).toBe(true)
      expect(narrow.isSshSession).toBe(false)
      expect(narrow.columns).toBe(119)
      expect(narrow.rows).toBe(30)
      expect(narrow.sidebarMinColumns).toBe(120)
      expect(narrow.layoutMode).toBe('single-column')

      const boundaryWide = detectTerminalAdaptation(ctx, {
        isTTY: true,
        columns: 120,
        rows: 36,
      })
      expect(boundaryWide.layoutMode).toBe('two-column')
      expect(boundaryWide.sidebarMinColumns).toBe(120)

      const override100 = detectTerminalAdaptation(
        ctx,
        {
          isTTY: true,
          columns: 100,
          rows: 30,
        },
        100,
      )
      expect(override100.layoutMode).toBe('two-column')
      expect(override100.sidebarMinColumns).toBe(100)

      process.env.SSH_CONNECTION = '10.0.0.1 55555 10.0.0.2 22'
      const sshState = detectTerminalAdaptation(ctx, {
        isTTY: true,
        columns: 120,
        rows: 36,
      })
      expect(sshState.isSshSession).toBe(true)
      expect(sshState.layoutMode).toBe('two-column')

      delete process.env.SSH_CONNECTION
      const nonTty = detectTerminalAdaptation(ctx, {
        isTTY: false,
        columns: 120,
        rows: 36,
      })
      expect(nonTty.isInteractiveTty).toBe(false)
    } finally {
      if (prevSshConn === undefined) delete process.env.SSH_CONNECTION
      else process.env.SSH_CONNECTION = prevSshConn
      if (prevSshClient === undefined) delete process.env.SSH_CLIENT
      else process.env.SSH_CLIENT = prevSshClient
      if (prevSshTty === undefined) delete process.env.SSH_TTY
      else process.env.SSH_TTY = prevSshTty
    }
  })
})
