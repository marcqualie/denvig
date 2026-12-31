import { deepStrictEqual, strictEqual } from 'node:assert'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { sanitizeLogLine, tailFile } from './tail.ts'

describe('tailFile', () => {
  let dir: string

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'denvig-tui-tail-'))
  })

  after(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('returns the last lines of a file', async () => {
    const path = join(dir, 'short.log')
    await writeFile(path, 'one\ntwo\nthree\nfour\n')
    deepStrictEqual(await tailFile(path, 2), ['three', 'four'])
  })

  it('returns every line when the file is shorter than requested', async () => {
    const path = join(dir, 'tiny.log')
    await writeFile(path, 'only\n')
    deepStrictEqual(await tailFile(path, 10), ['only'])
  })

  it('reads the tail of a file larger than one chunk', async () => {
    const path = join(dir, 'large.log')
    const lines = Array.from({ length: 20000 }, (_, i) => `line ${i} ✓`)
    await writeFile(path, `${lines.join('\n')}\n`)
    deepStrictEqual(await tailFile(path, 3), [
      'line 19997 ✓',
      'line 19998 ✓',
      'line 19999 ✓',
    ])
    const many = await tailFile(path, 9000)
    strictEqual(many.length, 9000)
    strictEqual(many[0], 'line 11000 ✓')
  })

  it('returns an empty list for a missing file', async () => {
    deepStrictEqual(await tailFile(join(dir, 'missing.log'), 5), [])
  })
})

describe('sanitizeLogLine', () => {
  it('strips colour escapes', () => {
    strictEqual(
      sanitizeLogLine('\u001b[32mready\u001b[0m in 10ms'),
      'ready in 10ms',
    )
  })

  it('keeps the last redraw of a carriage-return progress line', () => {
    strictEqual(sanitizeLogLine('10%\r50%\r100%'), '100%')
  })

  it('drops a trailing carriage return and expands tabs', () => {
    strictEqual(sanitizeLogLine('a\tb\r'), 'a  b')
  })
})
