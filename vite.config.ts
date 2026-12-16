import { defineConfig } from 'vite'
import solid from 'vite-plugin-solid'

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
    alias: [
      { find: /^solid-js\/store$/, replacement: 'solid-js/store/dist/store.js' },
      { find: /^solid-js$/, replacement: 'solid-js/dist/solid.js' },
    ],
    conditions: ['node'],
  },
  esbuild: {
    jsx: 'automatic',
  },
  ssr: {
    noExternal: ['@opentui/solid', 'solid-js', 'commander'],
  },
  build: {
    ssr: 'src/index.tsx',
    target: 'node26',
    outDir: 'dist',
    emptyOutDir: true,
    minify: false,
    sourcemap: true,
    rollupOptions: {
      external: [/^@deepseek-ai\//, /^@opentui\/core(\/|$)/, /^node:/],
      output: {
        format: 'esm',
        entryFileNames: 'index.js',
        inlineDynamicImports: true,
      },
    },
  },
})
