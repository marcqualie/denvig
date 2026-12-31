import { deepStrictEqual, strictEqual } from 'node:assert'
import { describe, it } from 'node:test'

import { filterCommands, parseDomain, serviceCommands } from './commands.ts'

import type { ServiceRow } from '@denvig/sdk'

const row = (status: ServiceRow['service']['status']): ServiceRow =>
  ({
    depth: 0,
    label: 'owner/repo',
    service: {
      name: 'api',
      project: { path: '/src/repo' },
      status,
      pid: status === 'running' ? 4321 : null,
      url: 'https://api.example.test',
      localUrl: 'http://localhost:3000',
      command: 'pnpm dev',
      cwd: '/src/repo',
      logPath: '/logs/api.log',
    },
  }) as ServiceRow

const ids = (commands: { id: string }[]) => commands.map(({ id }) => id)

/**
 * The commands that act on the service, leaving out the ones that copy.
 */
const actionIds = (...args: Parameters<typeof serviceCommands>) =>
  ids(serviceCommands(...args).filter(({ group }) => group !== 'Copy'))

const copied = (...args: Parameters<typeof serviceCommands>) =>
  serviceCommands(...args).flatMap(({ effect }) =>
    effect.type === 'copy' ? [[effect.what, effect.value]] : [],
  )

describe('serviceCommands', () => {
  it('offers only actions until domains have loaded or when there are none', () => {
    deepStrictEqual(actionIds(row('running'), null, null), [
      'stop',
      'restart',
      'open',
    ])
    deepStrictEqual(actionIds(row('stopped'), [], null), ['start'])
  })

  it('offers restart but not open for a failed service', () => {
    deepStrictEqual(actionIds(row('error'), null, null), ['stop', 'restart'])
  })
})

describe('copy commands', () => {
  it('offers the project path but no worktree path in the primary checkout', () => {
    const checkout = { projectPath: '/src/repo', worktree: null }
    deepStrictEqual(copied(row('running'), null, checkout), [
      ['URL', 'https://api.example.test'],
      ['local URL', 'http://localhost:3000'],
      ['project path', '/src/repo'],
      ['log path', '/logs/api.log'],
      ['command', 'pnpm dev'],
      ['process ID', '4321'],
    ])
  })

  it('adds the worktree path and branch in a worktree', () => {
    const base = row('stopped')
    const path = '/src/repo/.worktrees/x'
    const service = {
      ...base.service,
      project: { ...base.service.project, path },
      cwd: `${path}/apps/api`,
    }
    const checkout = {
      projectPath: '/src/repo',
      worktree: { path, branch: 'feature/x' },
    }
    deepStrictEqual(copied({ ...base, service }, null, checkout), [
      ['project path', '/src/repo'],
      ['worktree path', path],
      ['working directory', `${path}/apps/api`],
      ['log path', '/logs/api.log'],
      ['branch name', 'feature/x'],
      ['command', 'pnpm dev'],
    ])
  })

  it('offers no project path for a global service', () => {
    deepStrictEqual(copied(row('stopped'), [], null), [
      ['log path', '/logs/api.log'],
      ['command', 'pnpm dev'],
    ])
  })
})

describe('filterCommands', () => {
  it('matches every word in any order, ignoring case', () => {
    const commands = serviceCommands(
      row('running'),
      [{ domain: 'api.example.test', assigned: false, usedBy: 'api in main' }],
      null,
    )
    deepStrictEqual(ids(filterCommands(commands, 'EXAMPLE assign')), [
      'domain:api.example.test',
    ])
    deepStrictEqual(ids(filterCommands(commands, 'nothing')), [])
    strictEqual(filterCommands(commands, ' ').length, commands.length)
  })

  it('finds copy commands by name, not by what they copy', () => {
    const commands = serviceCommands(row('stopped'), [], null)
    deepStrictEqual(ids(filterCommands(commands, 'copy log')), [
      'copy:log path',
    ])
    deepStrictEqual(ids(filterCommands(commands, 'api.log')), [])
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
