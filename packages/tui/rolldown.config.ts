import { defineConfig } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'

/**
 * `tui` and `@denvig/sdk` are runtime dependencies, so they resolve from the
 * consumer's `node_modules` rather than being bundled here.
 */
const isExternal = (id: string) =>
  ['tui', '@denvig/sdk'].some((dep) => id === dep || id.startsWith(`${dep}/`))

export default defineConfig([
  {
    input: 'src/index.ts',
    platform: 'node',
    external: isExternal,
    plugins: [dts()],
    output: {
      dir: 'dist',
      format: 'es',
      minify: true,
      sourcemap: false,
      codeSplitting: false,
      entryFileNames: '[name].js',
    },
  },
])
