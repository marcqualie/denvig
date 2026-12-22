import { deepStrictEqual, strictEqual } from 'node:assert'
import { describe, it } from 'node:test'

import { scrollToLine, serviceHost, sidebarLines } from './view.ts'

import type { ServiceRow } from '@denvig/sdk'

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
      project: { slug: 'owner/fallback' },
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
        { kind: 'row', card: 0, index: 0 },
        { kind: 'row', card: 0, index: 1 },
        { kind: 'bottom', card: 0 },
      ],
    )
  })

  it('gives each project a card and keeps worktree rows with it', () => {
    deepStrictEqual(
      sidebarLines([
        row('owner/a'),
        row('feature-x', 1),
        row('owner/a'),
        row('owner/b'),
      ]),
      [
        { kind: 'top', card: 0 },
        { kind: 'header', card: 0, text: 'owner/a' },
        { kind: 'row', card: 0, index: 0 },
        { kind: 'row', card: 0, index: 1 },
        { kind: 'row', card: 0, index: 2 },
        { kind: 'bottom', card: 0 },
        { kind: 'top', card: 1 },
        { kind: 'header', card: 1, text: 'owner/b' },
        { kind: 'row', card: 1, index: 3 },
        { kind: 'bottom', card: 1 },
      ],
    )
  })

  it("uses the service's project when a card starts with a worktree row", () => {
    deepStrictEqual(sidebarLines([row('feature-x', 1)])[1], {
      kind: 'header',
      card: 0,
      text: 'owner/fallback',
    })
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
