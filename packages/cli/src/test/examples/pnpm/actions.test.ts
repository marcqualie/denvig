import { doesNotMatch, match, strictEqual } from 'node:assert'
import { after, describe, it } from 'node:test'

import {
  copyExampleProject,
  exampleGlobalConfigPath,
} from '../../utils/exampleProject.ts'
import { runTestCommand } from '../../utils/runTestCommand.ts'

describe('examples / pnpm / actions', () => {
  const example = copyExampleProject('pnpm')
  after(() => example.cleanup())

  it('should run the package.json ls command', async () => {
    const result = await runTestCommand('denvig run ls', {
      cwd: example.path,
      env: {
        DENVIG_GLOBAL_CONFIG_PATH: exampleGlobalConfigPath,
      },
    })

    strictEqual(result.stderr, '')
    match(result.stdout, /package\.json/)
    match(result.stdout, /\.denvig\.yml/)
    strictEqual(result.code, 0)
  })

  it('should run the custom denvig hello command', async () => {
    const result = await runTestCommand('denvig run hello', {
      cwd: example.path,
      env: {
        DENVIG_GLOBAL_CONFIG_PATH: exampleGlobalConfigPath,
      },
    })

    match(result.stdout, /\$ pnpm --reporter=silent run hello/)
    doesNotMatch(result.stdout, /\$ npm run hello/)
    match(result.stdout, /Hello from pnpm example!/)
    strictEqual(result.stderr, '')
    strictEqual(result.code, 0)
  })
})
