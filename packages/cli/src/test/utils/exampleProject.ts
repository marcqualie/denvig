import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const testDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Absolute path to the global config used by the example project tests.
 */
export const exampleGlobalConfigPath = resolve(
  testDir,
  '.denvig.global.test.yml',
)

type ExampleProject = {
  /**
   * Absolute path to the temporary copy of the example project.
   */
  path: string
  /**
   * Remove the temporary copy.
   */
  cleanup: () => void
}

/**
 * Copy an example project from `src/test/examples` into a fresh temp directory
 * so it is resolved as a standalone project. Running it in place would make
 * the result depend on where the repository is checked out, as a git worktree
 * resolves every subdirectory to the worktree root.
 */
export const copyExampleProject = (name: string): ExampleProject => {
  const path = realpathSync(
    mkdtempSync(join(tmpdir(), `denvig-example-${name}-`)),
  )
  cpSync(resolve(testDir, 'examples', name), path, {
    recursive: true,
    filter: (source) => !source.endsWith('.test.ts'),
  })
  return { path, cleanup: () => rmSync(path, { recursive: true, force: true }) }
}
