import fs from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Alias } from 'vite'
import solid from 'vite-plugin-solid'

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url))
const UPSTREAM_DIR = path.resolve(ROOT_DIR, 'src/upstream')

const resolveUpstream = (relPath: string): string => path.join(UPSTREAM_DIR, relPath)

const pickExistingUpstream = (candidates: readonly string[]): string => {
  for (const rel of candidates) {
    const abs = resolveUpstream(rel)
    if (fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) return abs
  }
  return resolveUpstream(candidates[0]!)
}

const resolveUpstreamSubpath = (pkg: string, subpath: string): string =>
  pickExistingUpstream([
    `${pkg}/${subpath}`,
    `${pkg}/${subpath}.ts`,
    `${pkg}/${subpath}.tsx`,
    `${pkg}/${subpath}/index.ts`,
    `${pkg}/${subpath}/index.tsx`,
    `${pkg}/src/${subpath}`,
    `${pkg}/src/${subpath}.ts`,
    `${pkg}/src/${subpath}.tsx`,
    `${pkg}/src/${subpath}/index.ts`,
    `${pkg}/src/${subpath}/index.tsx`,
  ])

const upstreamAliases: Alias[] = [
  { find: /^solid-js\/store$/, replacement: 'solid-js/store/dist/store.js' },
  { find: /^solid-js\/web$/, replacement: 'solid-js/web/dist/web.js' },
  { find: /^solid-js$/, replacement: 'solid-js/dist/solid.js' },

  // Upstream Node-conditional `#*` subpath imports (canonical `src/upstream/<pkg>/...` primary)
  {
    find: /^#attention-sounds$/,
    replacement: resolveUpstream('tui/attention-sounds.node.ts'),
    customResolver: () =>
      pickExistingUpstream(['tui/attention-sounds.node.ts', 'tui/src/attention-sounds.node.ts']),
  },
  {
    find: /^#string-width$/,
    replacement: resolveUpstream('tui/util/string-width.node.ts'),
    customResolver: () =>
      pickExistingUpstream([
        'tui/util/string-width.node.ts',
        'tui/src/util/string-width.node.ts',
      ]),
  },
  {
    find: /^#zed-sqlite$/,
    replacement: resolveUpstream('tui/editor-zed-sqlite.node.ts'),
    customResolver: () =>
      pickExistingUpstream([
        'tui/editor-zed-sqlite.node.ts',
        'tui/src/editor-zed-sqlite.node.ts',
      ]),
  },
  {
    find: /^#runtime-plugin-support$/,
    replacement: resolveUpstream('tui/plugin/runtime-plugin-support.node.ts'),
    customResolver: () =>
      pickExistingUpstream([
        'tui/plugin/runtime-plugin-support.node.ts',
        'tui/src/plugin/runtime-plugin-support.node.ts',
      ]),
  },
  {
    find: /^#plugin-source$/,
    replacement: resolveUpstream('plugin/source.node.ts'),
    customResolver: () =>
      pickExistingUpstream(['plugin/source.node.ts', 'plugin/src/source.node.ts']),
  },
  {
    find: /^#global-roots$/,
    replacement: resolveUpstream('util/global-roots.ts'),
    customResolver: () => pickExistingUpstream(['util/global-roots.ts', 'util/src/global-roots.ts']),
  },
  {
    find: /^#runtime-import$/,
    replacement: resolveUpstream('util/runtime/import.node.ts'),
    customResolver: () =>
      pickExistingUpstream(['util/runtime/import.node.ts', 'util/src/runtime/import.node.ts']),
  },

  // Upstream `@opencode/*` workspace packages mapped under canonical `src/upstream/<pkg>/...`
  {
    find: /^@opencode\/client$/,
    replacement: resolveUpstream('client/promise/index.ts'),
    customResolver: () =>
      pickExistingUpstream([
        'client/promise/index.ts',
        'client/index.ts',
        'client/src/promise/index.ts',
      ]),
  },
  {
    find: /^@opencode\/client\/service$/,
    replacement: resolveUpstream('client/promise/service.ts'),
    customResolver: () =>
      pickExistingUpstream([
        'client/promise/service.ts',
        'client/service.ts',
        'client/src/promise/service.ts',
      ]),
  },
  {
    find: /^@opencode\/client\/(.+)$/,
    replacement: '$1',
    customResolver: (sub) => resolveUpstreamSubpath('client', sub),
  },
  {
    find: /^@opencode\/theme\/(.+)$/,
    replacement: '$1',
    customResolver: (sub) => resolveUpstreamSubpath('theme', sub),
  },
  {
    find: /^@opencode\/schema$/,
    replacement: resolveUpstream('schema/index.ts'),
    customResolver: () => pickExistingUpstream(['schema/index.ts', 'schema/src/index.ts']),
  },
  {
    find: /^@opencode\/schema\/(.+)$/,
    replacement: '$1',
    customResolver: (sub) => resolveUpstreamSubpath('schema', sub),
  },
  {
    find: /^@opencode\/protocol$/,
    replacement: resolveUpstream('protocol/index.ts'),
    customResolver: () => pickExistingUpstream(['protocol/index.ts', 'protocol/src/index.ts']),
  },
  {
    find: /^@opencode\/protocol\/(.+)$/,
    replacement: '$1',
    customResolver: (sub) => resolveUpstreamSubpath('protocol', sub),
  },
  {
    find: /^@opencode\/plugin$/,
    replacement: resolveUpstream('plugin/promise/index.ts'),
    customResolver: () =>
      pickExistingUpstream([
        'plugin/promise/index.ts',
        'plugin/index.ts',
        'plugin/src/promise/index.ts',
      ]),
  },
  {
    find: /^@opencode\/plugin\/(.+)$/,
    replacement: '$1',
    customResolver: (sub) => resolveUpstreamSubpath('plugin', sub),
  },
  {
    find: /^@opencode\/util\/(.+)$/,
    replacement: '$1',
    customResolver: (sub) => resolveUpstreamSubpath('util', sub),
  },
  {
    find: /^@opencode\/core\/(.+)$/,
    replacement: '$1',
    customResolver: (sub) => resolveUpstreamSubpath('core', sub),
  },
  {
    find: /^@opencode\/merman\/(.+)$/,
    replacement: '$1',
    customResolver: (sub) => resolveUpstreamSubpath('merman', sub),
  },
  {
    find: /^@opencode\/latex\/(.+)$/,
    replacement: '$1',
    customResolver: (sub) => resolveUpstreamSubpath('latex', sub),
  },
  {
    find: /^@opencode\/simulation\/frontend$/,
    replacement: resolveUpstream('simulation/frontend/simulation.ts'),
    customResolver: () =>
      pickExistingUpstream([
        'simulation/frontend/simulation.ts',
        'simulation/frontend/index.ts',
        'simulation/src/frontend/simulation.ts',
      ]),
  },
  {
    find: /^@opencode\/simulation\/(.+)$/,
    replacement: '$1',
    customResolver: (sub) => resolveUpstreamSubpath('simulation', sub),
  },
  {
    find: /^@opencode\/ui\/audio\/(.+)$/,
    replacement: '$1',
    customResolver: (assetSubpath) =>
      pickExistingUpstream([
        `ui/audio/${assetSubpath}`,
        `ui/assets/audio/${assetSubpath}`,
        `audio/${assetSubpath}`,
      ]),
  },
  {
    find: /^@opencode\/tui$/,
    replacement: resolveUpstream('tui/index.tsx'),
    customResolver: () => pickExistingUpstream(['tui/index.tsx', 'tui/src/index.tsx']),
  },
  {
    find: /^@opencode\/tui\/(.+)$/,
    replacement: '$1',
    customResolver: (sub) => resolveUpstreamSubpath('tui', sub),
  },
]

export default defineConfig({
  plugins: [
    solid({
      solid: {
        generate: 'universal',
        moduleName: '@opentui/solid',
      },
    }),
  ],
  resolve: {
    alias: upstreamAliases,
    conditions: ['node'],
  },
  esbuild: {
    jsx: 'automatic',
  },
  ssr: {
    noExternal: [
      '@opentui/solid',
      '@opentui/keymap',
      /^@opentui\/keymap\//,
      '@solid-primitives/event-bus',
      '@solid-primitives/utils',
      /^@solid-primitives\//,
      'solid-js',
      'commander',
      'effect',
      /^effect\//,
      'remeda',
      'fuzzysort',
      'strip-ansi',
      'ansi-regex',
      'string-width',
      'emoji-regex',
      'get-east-asian-width',
      'entities',
      '@standard-schema/spec',
      'mime-types',
      'mime-db',
      'open',
      'default-browser',
      'default-browser-id',
      'bundle-name',
      'run-applescript',
      'define-lazy-prop',
      'is-in-ssh',
      'is-inside-container',
      'is-docker',
      'is-wsl',
      'powershell-utils',
      'wsl-utils',
    ],
  },
  build: {
    ssr: 'src/index.tsx',
    target: 'node26',
    outDir: 'dist',
    emptyOutDir: true,
    minify: false,
    sourcemap: true,
    rollupOptions: {
      external: [/^@deepseek-ai\//, /^@opentui\/core(\/|$)/, /^node:/, ...builtinModules],
      output: {
        format: 'esm',
        entryFileNames: 'index.js',
        inlineDynamicImports: true,
      },
    },
  },
})
