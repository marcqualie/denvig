import { deepStrictEqual, strictEqual } from 'node:assert'
import { describe, it } from 'node:test'

import { DEFAULT_FILTERS, describeFilters, toListOptions } from './filters.ts'

describe('toListOptions', () => {
  it('lists only the current worktree by default', () => {
    deepStrictEqual(toListOptions(DEFAULT_FILTERS), { worktrees: false })
  })

  it('nests every worktree of the project when workspace is off', () => {
    deepStrictEqual(
      toListOptions({ workspace: false, project: true, global: false }),
      { worktrees: true },
    )
  })

  it('lists every project when project is off', () => {
    deepStrictEqual(
      toListOptions({ workspace: true, project: false, global: false }),
      { all: true, worktrees: false },
    )
    deepStrictEqual(
      toListOptions({ workspace: false, project: false, global: false }),
      { all: true, worktrees: true },
    )
  })

  it('lists only global services when global is on', () => {
    deepStrictEqual(
      toListOptions({ workspace: false, project: false, global: true }),
      { global: true },
    )
  })
})

describe('describeFilters', () => {
  it('describes the default scope', () => {
    strictEqual(describeFilters(DEFAULT_FILTERS), 'current worktree')
  })

  it('describes the global scope regardless of the other filters', () => {
    strictEqual(
      describeFilters({ workspace: true, project: true, global: true }),
      'global services',
    )
  })
})
