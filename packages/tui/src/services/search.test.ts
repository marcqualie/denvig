import { deepStrictEqual } from 'node:assert'
import { describe, it } from 'node:test'

import { searchRows } from './search.ts'

import type { ServiceRow } from '@denvig/sdk'

const row = (
  name: string,
  slug: string,
  { branch, url = null }: { branch?: string; url?: string | null } = {},
): ServiceRow =>
  ({
    depth: branch ? 1 : 0,
    label: branch ?? slug,
    service: {
      name,
      status: url ? 'running' : 'stopped',
      url,
      project: { slug },
    },
  }) as ServiceRow

const api = row('api', 'owner/shop', { url: 'https://shop.example.test' })
const apiCopy = row('api', 'owner/shop', { branch: 'feature/cart' })
const worker = row('worker', 'owner/shop')
const site = row('web', 'local:/src/site')
const siteCopy = row('web', 'local:/src/copy', { branch: 'redesign' })
const rows = [api, apiCopy, worker, site, siteCopy]

const search = (query: string, byProject = true) =>
  searchRows(rows, query, { byProject })

describe('searchRows', () => {
  it('matches names, branches and addresses, ignoring case', () => {
    deepStrictEqual(search('API'), [api, apiCopy])
    deepStrictEqual(search('cart'), [apiCopy])
    deepStrictEqual(search('shop.example'), [api])
  })

  it('needs every word to match', () => {
    deepStrictEqual(search('shop work'), [worker])
    deepStrictEqual(search('worker cart'), [])
  })

  it('only matches the project when several are listed', () => {
    deepStrictEqual(search('owner/shop'), [api, apiCopy, worker])
    deepStrictEqual(search('owner/shop', false), [])
  })

  it('finds a worktree by its project when there is no remote', () => {
    deepStrictEqual(search('src/site'), [site, siteCopy])
  })

  it('matches everything until something is typed', () => {
    deepStrictEqual(search(' '), rows)
  })
})
