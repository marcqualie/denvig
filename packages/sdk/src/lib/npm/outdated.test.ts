import { deepStrictEqual, strictEqual } from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'

import {
  extractDepInfo,
  findLatestVersion,
  findWantedVersion,
  isLocalDependency,
  npmOutdated,
} from './outdated.ts'

describe('findWantedVersion()', () => {
  const versions = ['0.5.2', '0.5.3', '0.6.0', '1.0.0', '1.2.0', '2.0.0-beta.1']

  const cases: [specifier: string, expected: string | null][] = [
    ['0.5.2', '0.5.2'],
    ['^0.5.2', '0.5.3'],
    ['~0.5.2', '0.5.3'],
    ['^1.0.0', '1.2.0'],
    ['>=0.5.2', '1.2.0'],
    ['>=0.5.2 <0.6.0', '0.5.3'],
    ['>0.5.2 <=0.6.0', '0.6.0'],
    ['^0.5.0 || ^1.0.0', '1.2.0'],
    ['0.5.x', '0.5.3'],
    ['^2.0.0-beta.0', '2.0.0-beta.1'],
    ['^3.0.0', null],
    ['catalog:', null],
  ]

  for (const [specifier, expected] of cases) {
    it(`resolves "${specifier}" to ${expected}`, () => {
      strictEqual(findWantedVersion(versions, specifier), expected)
    })
  }
})

describe('findLatestVersion()', () => {
  it('uses the latest tag when it is available', () => {
    strictEqual(
      findLatestVersion(['1.0.0', '1.1.0', '2.0.0'], '1.1.0', '1.0.0'),
      '1.1.0',
    )
  })

  it('falls back to the highest version below an unavailable latest tag', () => {
    strictEqual(
      findLatestVersion(['1.0.0', '1.1.0', '3.0.0'], '2.0.0', '1.0.0'),
      '1.1.0',
    )
  })

  it('never falls back below the current version', () => {
    strictEqual(
      findLatestVersion(['1.0.0', '3.0.0'], '2.0.0', '3.0.0'),
      '3.0.0',
    )
  })

  it('keeps the current version when nothing else is available', () => {
    strictEqual(findLatestVersion([], '2.0.0', '1.0.0'), '1.0.0')
  })
})

describe('extractDepInfo()', () => {
  it('returns the first version entry for plain importer specifiers', () => {
    const info = extractDepInfo({
      versions: [
        { resolved: '1.2.3', specifier: '^1.2.0', source: '.#dependencies' },
      ],
    })
    strictEqual(info?.current, '1.2.3')
    strictEqual(info?.specifier, '^1.2.0')
    strictEqual(info?.isDevDependency, false)
  })

  it('skips literal `catalog:` specifiers in favour of a real range', () => {
    const info = extractDepInfo({
      versions: [
        {
          resolved: '14.0.14',
          specifier: 'catalog:',
          source: 'apps/api#devDependencies',
        },
        {
          resolved: '14.0.14',
          specifier: '^14.0.14',
          source: 'pnpm-workspace.yaml$catalog',
        },
      ],
    })
    strictEqual(info?.current, '14.0.14')
    strictEqual(info?.specifier, '^14.0.14')
    strictEqual(info?.isDevDependency, true)
  })

  it('skips named-catalog specifiers (`catalog:<name>`)', () => {
    const info = extractDepInfo({
      versions: [
        {
          resolved: '18.3.1',
          specifier: 'catalog:legacy',
          source: 'apps/web#dependencies',
        },
        {
          resolved: '18.3.1',
          specifier: '^18.3.1',
          source: 'pnpm-workspace.yaml$catalogs.legacy',
        },
      ],
    })
    strictEqual(info?.specifier, '^18.3.1')
  })

  it('falls back to the first specifier when only catalog entries exist', () => {
    const info = extractDepInfo({
      versions: [
        {
          resolved: '14.0.14',
          specifier: 'catalog:',
          source: 'apps/api#devDependencies',
        },
      ],
    })
    strictEqual(info?.specifier, 'catalog:')
  })
})

describe('isLocalDependency()', () => {
  it('returns true for workspace: specifiers', () => {
    strictEqual(
      isLocalDependency({ current: 'link:../cli', specifier: 'workspace:*' }),
      true,
    )
  })

  it('returns true for link: specifiers', () => {
    strictEqual(
      isLocalDependency({
        current: 'link:../local-pkg',
        specifier: 'link:../local-pkg',
      }),
      true,
    )
  })

  it('returns true when only the resolved version is a link:', () => {
    strictEqual(
      isLocalDependency({ current: 'link:../cli', specifier: '*' }),
      true,
    )
  })

  it('returns false for regular semver dependencies', () => {
    strictEqual(
      isLocalDependency({ current: '1.2.3', specifier: '^1.2.0' }),
      false,
    )
  })
})

describe('npmOutdated()', () => {
  it('excludes link: and workspace: dependencies without querying the registry', async () => {
    const fetchMock = mock.method(globalThis, 'fetch', async () => {
      throw new Error('unexpected registry fetch for a local dependency')
    })

    try {
      const result = await npmOutdated([
        {
          id: 'npm:@denvig-test/workspace-pkg',
          name: '@denvig-test/workspace-pkg',
          ecosystem: 'npm',
          versions: [
            {
              resolved: 'link:../workspace-pkg',
              specifier: 'workspace:*',
              source: 'packages/app#dependencies',
            },
          ],
        },
        {
          id: 'npm:@denvig-test/linked-pkg',
          name: '@denvig-test/linked-pkg',
          ecosystem: 'npm',
          versions: [
            {
              resolved: 'link:../linked-pkg',
              specifier: 'link:../linked-pkg',
              source: '.#dependencies',
            },
          ],
        },
      ])

      deepStrictEqual(result, [])
      strictEqual(fetchMock.mock.callCount(), 0)
    } finally {
      fetchMock.mock.restore()
    }
  })
})

describe('npmOutdated() with deprecated versions', () => {
  let originalHome: string | undefined
  let home: string

  beforeEach(() => {
    originalHome = process.env.HOME
    home = mkdtempSync(`${tmpdir()}/denvig-npm-outdated-`)
    process.env.HOME = home
  })

  afterEach(() => {
    mock.restoreAll()
    if (originalHome !== undefined) process.env.HOME = originalHome
    else delete process.env.HOME
    rmSync(home, { recursive: true, force: true })
  })

  const mockRegistry = (
    latest: string,
    versions: Record<string, { deprecated?: string }>,
  ) =>
    mock.method(globalThis, 'fetch', async () =>
      Response.json({ versions, 'dist-tags': { latest }, time: {} }),
    )

  const check = async (current: string, specifier: string, cache = false) => {
    const [result] = await npmOutdated(
      [
        {
          id: 'npm:example-pkg',
          name: 'example-pkg',
          ecosystem: 'npm',
          versions: [
            { resolved: current, specifier, source: '.#dependencies' },
          ],
        },
      ],
      { cache },
    )
    return result && { wanted: result.wanted, latest: result.latest }
  }

  it('skips a deprecated version that is higher than latest', async () => {
    mockRegistry('0.5.3', {
      '0.5.2': {},
      '0.5.3': {},
      '1.0.0': { deprecated: 'No longer maintained' },
    })

    for (const specifier of ['>=0.5.2', '>=0.5.2 <0.6.0']) {
      deepStrictEqual(await check('0.5.2', specifier), {
        wanted: '0.5.3',
        latest: '0.5.3',
      })
    }
  })

  it('does not report an update when every newer version is deprecated', async () => {
    mockRegistry('1.1.0', {
      '1.0.0': {},
      '1.1.0': { deprecated: 'Broken release' },
    })
    strictEqual(await check('1.0.0', '^1.0.0'), undefined)
  })

  it('suggests the highest usable version when latest is deprecated', async () => {
    mockRegistry('1.2.0', {
      '1.0.0': {},
      '1.1.0': {},
      '1.2.0': { deprecated: 'Broken release' },
    })
    deepStrictEqual(await check('1.0.0', '^1.0.0'), {
      wanted: '1.1.0',
      latest: '1.1.0',
    })
  })

  it('does not suggest a downgrade when the installed version is deprecated', async () => {
    mockRegistry('1.1.0', {
      '1.0.0': {},
      '1.1.0': { deprecated: 'Broken release' },
    })
    strictEqual(await check('1.1.0', '^1.0.0'), undefined)
  })

  it('treats an empty deprecation message as not deprecated', async () => {
    mockRegistry('1.1.0', { '1.0.0': {}, '1.1.0': { deprecated: '' } })
    deepStrictEqual(await check('1.0.0', '^1.0.0'), {
      wanted: '1.1.0',
      latest: '1.1.0',
    })
  })

  it('remembers deprecated versions in the cache', async () => {
    const fetchMock = mockRegistry('1.1.0', {
      '1.0.0': {},
      '1.1.0': { deprecated: 'Broken release' },
    })
    strictEqual(await check('1.0.0', '^1.0.0', true), undefined)
    strictEqual(await check('1.0.0', '^1.0.0', true), undefined)
    strictEqual(fetchMock.mock.callCount(), 1)
  })
})
