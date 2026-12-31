import { deepStrictEqual, strictEqual } from 'node:assert'
import { describe, it } from 'node:test'

import { copyText, hasLocalPasteboard } from './clipboard.ts'

describe('hasLocalPasteboard', () => {
  it('is only true for a Mac that is not reached over SSH', () => {
    strictEqual(hasLocalPasteboard({ platform: 'darwin', env: {} }), true)
    strictEqual(hasLocalPasteboard({ platform: 'linux', env: {} }), false)
    for (const name of ['SSH_CONNECTION', 'SSH_TTY']) {
      const env = { [name]: 'set' }
      strictEqual(hasLocalPasteboard({ platform: 'darwin', env }), false)
    }
  })
})

describe('copyText', () => {
  it('copies through the terminal when there is no local clipboard', async () => {
    const copied: string[] = []
    await copyText('/src/app', (text) => copied.push(text), {
      platform: 'linux',
      env: {},
    })
    deepStrictEqual(copied, ['/src/app'])
  })
})
