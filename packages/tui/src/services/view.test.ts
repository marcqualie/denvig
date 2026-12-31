import { deepStrictEqual, strictEqual } from 'node:assert'
import { describe, it } from 'node:test'

import {
  projectNames,
  scrollToLine,
  serviceHost,
  sidebarLines,
} from './view.ts'

import type { ServiceRow } from '@denvig/sdk'

const project = (slug: string): ServiceRow['service']['project'] => ({
  id: slug,
  slug,
  name: slug,
  path: `/src/${slug}`,
})

const row = (
  label: string,
  depth: 0 | 1 = 0,
  service: Partial<ServiceRow['service']> = {},
): ServiceRow =>
  ({
    depth,
    label,
    service: {
      name: 'api',
      status: 'running',
      url: 'https://api.example.test',
      project: project(label),
      ...service,
    },
  }) as ServiceRow

describe('sidebarLines', () => {
  it('puts every row in one card when given a title', () => {
    deepStrictEqual(
      sidebarLines([row('owner/a'), row('feature-x', 1)], 'all worktrees'),
      [
        { kind: 'top', card: 0 },
        { kind: 'header', card: 0, text: 'all worktrees' },
        { kind: 'row', card: 0, index: 0, nested: false },
        { kind: 'row', card: 0, index: 1, nested: true },
        { kind: 'bottom', card: 0 },
      ],
    )
  })

  it('gives each project a card and nests worktree rows in it', () => {
    const worktree = row('feature-x', 1, { project: project('owner/a') })
    deepStrictEqual(
      sidebarLines([row('owner/a'), worktree, row('owner/a'), row('owner/b')]),
      [
        { kind: 'top', card: 0 },
        { kind: 'header', card: 0, text: 'owner/a' },
        { kind: 'row', card: 0, index: 0, nested: false },
        { kind: 'row', card: 0, index: 1, nested: true },
        { kind: 'row', card: 0, index: 2, nested: false },
        { kind: 'bottom', card: 0 },
        { kind: 'top', card: 1 },
        { kind: 'header', card: 1, text: 'owner/b' },
        { kind: 'row', card: 1, index: 3, nested: false },
        { kind: 'bottom', card: 1 },
      ],
    )
  })

  it('does not nest a service that only exists in a worktree', () => {
    const only = row('feature-x', 1, { name: 'admin' })
    deepStrictEqual(sidebarLines([row('owner/a'), only], 'all')[3], {
      kind: 'row',
      card: 0,
      index: 1,
      nested: false,
    })
  })

  it("starts a project's card with a worktree-only service", () => {
    const only = row('feature-x', 1, { project: project('owner/b') })
    deepStrictEqual(sidebarLines([row('owner/a'), only]).slice(4), [
      { kind: 'top', card: 1 },
      { kind: 'header', card: 1, text: 'owner/b' },
      { kind: 'row', card: 1, index: 1, nested: false },
      { kind: 'bottom', card: 1 },
    ])
  })

  it('keeps worktrees of a project without a remote in its card', () => {
    const local = row('feature-x', 1, { project: project('local:/b/feature') })
    deepStrictEqual(sidebarLines([row('local:/a'), local])[3], {
      kind: 'row',
      card: 0,
      index: 1,
      nested: true,
    })
  })

  it('keeps a row in its own card when a search hides the ones above', () => {
    const local = row('feature-x', 1, { project: project('local:/b/feature') })
    const other = row('owner/a')
    const names = projectNames([other, row('local:/b'), local])
    deepStrictEqual(sidebarLines([other, local], undefined, names).slice(4), [
      { kind: 'top', card: 1 },
      { kind: 'header', card: 1, text: 'local:/b' },
      { kind: 'row', card: 1, index: 1, nested: false },
      { kind: 'bottom', card: 1 },
    ])
  })

  it('has no lines without rows', () => {
    deepStrictEqual(sidebarLines([]), [])
  })
})

describe('scrollToLine', () => {
  // Lines 0-4 are owner/a's card (rows at 2 and 3), 5-8 owner/b's (row at 7).
  const lines = sidebarLines([row('owner/a'), row('owner/a'), row('owner/b')])

  it('stays put when the selection is in view', () => {
    strictEqual(scrollToLine(lines, 3, 1, 5), 1)
  })

  it("scrolls down to the bottom edge after a card's last row", () => {
    strictEqual(scrollToLine(lines, 7, 0, 5), 4)
  })

  it("scrolls up to the top edge and header above a card's first row", () => {
    strictEqual(scrollToLine(lines, 2, 4, 5), 0)
  })

  it('keeps the selected row in view when the card does not fit', () => {
    strictEqual(scrollToLine(lines, 7, 0, 1), 7)
  })

  it('does not scroll when every line fits', () => {
    strictEqual(scrollToLine(lines, 7, 3, 20), 0)
  })
})

describe('serviceHost', () => {
  it('strips the scheme from a running service URL', () => {
    strictEqual(serviceHost(row('owner/a')), 'api.example.test')
    strictEqual(
      serviceHost(row('owner/a', 0, { url: 'http://localhost:3000/' })),
      'localhost:3000',
    )
  })

  it('returns nothing for a stopped service', () => {
    strictEqual(serviceHost(row('owner/a', 0, { status: 'stopped' })), null)
  })
})
