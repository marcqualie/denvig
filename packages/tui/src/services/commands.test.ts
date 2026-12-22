import { deepStrictEqual, strictEqual } from 'node:assert'
import { describe, it } from 'node:test'

import { filterCommands, parseDomain, serviceCommands } from './commands.ts'

import type { ServiceRow } from '@denvig/sdk'

const row = (status: ServiceRow['service']['status']): ServiceRow =>
  ({
    depth: 0,
    label: 'owner/repo',
    service: { name: 'api', status, url: 'http://localhost:3000' },
  }) as ServiceRow

const ids = (commands: { id: string }[]) => commands.map(({ id }) => id)

describe('serviceCommands', () => {
  it('offers only actions until domains have loaded or when there are none', () => {
    deepStrictEqual(ids(serviceCommands(row('running'), null)), [
      'stop',
      'restart',
      'open',
    ])
    deepStrictEqual(ids(serviceCommands(row('stopped'), [])), ['start'])
  })

  it('offers restart but not open for a failed service', () => {
    deepStrictEqual(ids(serviceCommands(row('error'), null)), [
      'stop',
      'restart',
    ])
  })
})

describe('filterCommands', () => {
  it('matches every word in any order, ignoring case', () => {
    const commands = serviceCommands(row('running'), [
      { domain: 'api.example.test', assigned: false, usedBy: 'api in main' },
    ])
    deepStrictEqual(ids(filterCommands(commands, 'EXAMPLE assign')), [
      'domain:api.example.test',
    ])
    deepStrictEqual(ids(filterCommands(commands, 'nothing')), [])
    strictEqual(filterCommands(commands, ' ').length, commands.length)
  })
})

describe('parseDomain', () => {
  it('normalises case, whitespace and a pasted URL', () => {
    strictEqual(parseDomain(' API.Example.test '), 'api.example.test')
    strictEqual(parseDomain('https://api.example.test/'), 'api.example.test')
  })

  it('rejects anything that is not a host name', () => {
    for (const input of [
      '',
      'localhost',
      'a b.test',
      'api.test;',
      'api..test',
      '-api.test',
      'api.test/path',
      'api.test:80',
      '*.test',
    ]) {
      strictEqual(parseDomain(input), null, input)
    }
  })
})
