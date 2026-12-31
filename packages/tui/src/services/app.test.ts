import { deepStrictEqual, ok, strictEqual } from 'node:assert'
import { describe, it } from 'node:test'
import { createTestApp } from 'tui'

import { createServicesApp } from './app.ts'

import type { ServiceRow } from '@denvig/sdk'
import type { ServiceFilters, ServicesSource } from './types.ts'

const NODE_MAJOR = Number(process.versions.node.split('.')[0])

const row = (
  name: string,
  status: ServiceRow['service']['status'],
  overrides: Partial<ServiceRow> = {},
): ServiceRow => ({
  depth: 0,
  label: 'owner/repo',
  ...overrides,
  service: {
    name,
    project: {
      id: 'abc123',
      slug: 'owner/repo',
      name: 'repo',
      path: '/src/owner/repo',
    },
    status,
    pid: status === 'running' ? 4321 : null,
    url: status === 'running' ? `https://${name}.example.test` : null,
    localUrl: status === 'running' ? 'http://localhost:3000' : null,
    port: 3000,
    configPort: 3000,
    command: `pnpm ${name}`,
    cwd: '/src/owner/repo',
    logPath: `/logs/${name}.log`,
    envFiles: [],
    lastExitCode: status === 'stopped' ? null : 0,
  },
})

const fakeSource = (rows: ServiceRow[]) => {
  const calls: string[] = []
  const filters: ServiceFilters[] = []
  const source: ServicesSource = {
    list: async (f) => {
      filters.push(f)
      return f.global ? [row('redis', 'stopped', { label: 'global' })] : rows
    },
    start: async (r, options) => {
      const domains = options?.domains ? `:[${options.domains}]` : ''
      calls.push(`start:${r.service.name}${domains}`)
      return `Started ${r.service.name}`
    },
    stop: async (r) => {
      calls.push(`stop:${r.service.name}`)
      return `Stopped ${r.service.name}`
    },
    restart: async (r) => {
      calls.push(`restart:${r.service.name}`)
      return `Restarted ${r.service.name}`
    },
    activate: async (r) => {
      calls.push(`activate:${r.service.name}`)
      return `Activated ${r.service.name}`
    },
    domains: async (r) => [
      {
        domain: `${r.service.name}.example.test`,
        assigned: r.service.status === 'running',
        usedBy: null,
      },
      { domain: 'shared.example.test', assigned: false, usedBy: 'web in main' },
    ],
    assign: async (r, domain) => {
      calls.push(`assign:${r.service.name}:${domain}`)
      return `Assigned ${domain}`
    },
    unassign: async (r, domain) => {
      calls.push(`unassign:${r.service.name}:${domain}`)
      return `Unassigned ${domain}`
    },
    logs: async (r) => [
      `${r.service.name} log line 1`,
      `${r.service.name} ready`,
    ],
    checkout: async (r) => ({
      projectPath: '/src/owner/repo',
      worktree:
        r.depth === 1
          ? { path: r.service.project.path, branch: r.label }
          : null,
    }),
  }
  return { source, calls, filters }
}

/**
 * Let pending promises from the controller settle, then draw.
 */
const flush = async (test: ReturnType<typeof createTestApp>) => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
  test.settle()
}

/**
 * A row for a service in another project, as the all-projects list has them.
 */
const projectRow = (
  slug: string,
  name: string,
  status: ServiceRow['service']['status'],
  overrides: Partial<ServiceRow> = {},
): ServiceRow => {
  const base = row(name, status, { label: slug, ...overrides })
  const path = `/src/${slug}`
  return {
    ...base,
    service: {
      ...base.service,
      project: { ...base.service.project, slug, path },
    },
  }
}

const setup = async (
  rows: ServiceRow[],
  screenOptions: { background?: string; colors?: 'truecolor' } = {},
) => {
  const fake = fakeSource(rows)
  const opened: string[] = []
  const controller = createServicesApp({
    openUrl: async (url) => {
      opened.push(url)
    },
    copyText: async (text, toTerminal) => toTerminal(text),
    source: fake.source,
    projectSlug: 'owner/repo',
    branch: 'main',
    listInterval: 60_000,
    logInterval: 60_000,
  })
  const test = createTestApp({
    ...controller.app,
    ...screenOptions,
    columns: 120,
    rows: 24,
  })
  let quit = false
  await controller.start({
    redraw: () => test.frame.redraw(),
    quit: () => {
      quit = true
    },
  })
  await flush(test)
  return {
    ...fake,
    controller,
    test,
    screen: () => test.screen().join('\n'),
    quitted: () => quit,
    opened,
  }
}

describe('createServicesApp', {
  skip: NODE_MAJOR < 24 && 'tui requires Node 24+',
}, () => {
  it('lists services and shows the selected one with its logs', async () => {
    const { screen, controller } = await setup([
      row('api', 'running'),
      row('worker', 'stopped'),
    ])
    const text = screen()
    ok(text.includes('api'), text)
    ok(text.includes('worker'), text)
    ok(text.includes('running (pid 4321)'), text)
    ok(text.includes('https://api.example.test'), text)
    ok(text.includes('api ready'), text)
    controller.dispose()
  })

  it('shows basic info without logs for a stopped service', async () => {
    const { screen, test, controller } = await setup([
      row('api', 'running'),
      row('worker', 'stopped'),
    ])
    test.press('down')
    await flush(test)
    const text = screen()
    ok(text.includes('stopped'), text)
    ok(text.includes('pnpm worker'), text)
    ok(text.includes('/logs/worker.log'), text)
    ok(text.includes('Press space to start'), text)
    ok(!text.includes('worker ready'), text)
    controller.dispose()
  })

  it('stops a running service and starts a stopped one with space', async () => {
    const { test, calls, screen, controller } = await setup([
      row('api', 'running'),
      row('worker', 'stopped'),
    ])
    test.press('space')
    await flush(test)
    test.press('down')
    test.press('space')
    await flush(test)
    deepStrictEqual(calls, ['stop:api', 'start:worker'])
    ok(screen().includes('Started worker'), screen())
    controller.dispose()
  })

  it('restarts only running services', async () => {
    const { test, calls, screen, controller } = await setup([
      row('api', 'running'),
      row('worker', 'stopped'),
    ])
    test.press('r')
    await flush(test)
    test.press('down')
    test.press('r')
    await flush(test)
    deepStrictEqual(calls, ['restart:api'])
    ok(screen().includes('worker is not running'), screen())
    controller.dispose()
  })

  it('activates the selected service', async () => {
    const { test, calls, controller } = await setup([row('api', 'running')])
    test.press('a')
    await flush(test)
    deepStrictEqual(calls, ['activate:api'])
    controller.dispose()
  })

  it('toggles filters with ctrl shortcuts', async () => {
    const { test, filters, screen, controller } = await setup([
      row('api', 'running'),
    ])
    deepStrictEqual(filters.at(-1), {
      workspace: true,
      project: true,
      global: false,
    })

    test.press('ctrl+w')
    await flush(test)
    deepStrictEqual(filters.at(-1), {
      workspace: false,
      project: true,
      global: false,
    })

    test.press('ctrl+p')
    await flush(test)
    deepStrictEqual(filters.at(-1), {
      workspace: false,
      project: false,
      global: false,
    })

    test.press('ctrl+g')
    await flush(test)
    deepStrictEqual(filters.at(-1), {
      workspace: false,
      project: false,
      global: true,
    })
    ok(screen().includes('redis'), screen())
    ok(screen().includes('global services'), screen())

    // Narrowing to the project again leaves global mode.
    test.press('ctrl+p')
    await flush(test)
    deepStrictEqual(filters.at(-1), {
      workspace: false,
      project: true,
      global: false,
    })
    controller.dispose()
  })

  it('opens a running service in the browser with o', async () => {
    const { test, opened, screen, controller } = await setup([
      row('api', 'running'),
      row('worker', 'stopped'),
    ])
    test.press('o')
    await flush(test)
    deepStrictEqual(opened, ['https://api.example.test'])
    ok(screen().includes('Opened https://api.example.test'), screen())

    test.press('down')
    test.press('o')
    await flush(test)
    deepStrictEqual(opened, ['https://api.example.test'])
    ok(screen().includes('worker is not running'), screen())
    controller.dispose()
  })

  it('shows the domain of running services on each line', async () => {
    const { screen, controller } = await setup([
      row('api', 'running'),
      row('worker', 'stopped'),
    ])
    const lines = screen().split('\n')
    const apiLine = lines.find((line) => line.includes('● api')) ?? ''
    ok(apiLine.includes('api.example.test'), apiLine)
    const workerLine = lines.find((line) => line.includes('○ worker')) ?? ''
    ok(!workerLine.includes('example.test'), workerLine)
    controller.dispose()
  })

  const twoProjects = () => [
    projectRow('owner/alpha', 'api', 'running'),
    projectRow('owner/alpha', 'api', 'stopped', {
      depth: 1,
      label: 'feature-x',
    }),
    projectRow('owner/alpha', 'web', 'stopped'),
    projectRow('owner/beta', 'worker', 'stopped'),
  ]

  it('outlines a card per project when the background is unknown', async () => {
    const { test, screen, controller } = await setup(twoProjects())
    test.press('ctrl+p')
    await flush(test)
    const sidebar = test
      .screen()
      .slice(1, 11)
      .map((line) => line.slice(2, 45))
    const edge = '─'.repeat(41)
    const line = (content: string) => `│${content.padEnd(41)}│`
    deepStrictEqual(
      sidebar,
      [
        `╭${edge}╮`,
        line(' owner/alpha'),
        line('▌● api                  api.example.test '),
        line('   ○ ⎇ feature-x'),
        line(' ○ web'),
        `╰${edge}╯`,
        `╭${edge}╮`,
        line(' owner/beta'),
        line(' ○ worker'),
        `╰${edge}╯`,
      ],
      screen(),
    )
    controller.dispose()
  })

  it('fills the cards when the background is known', async () => {
    const { test, controller } = await setup(twoProjects(), {
      background: '#1c1c1c',
      colors: 'truecolor',
    })
    test.press('ctrl+p')
    await flush(test)
    const header = test.find('owner/beta')
    ok(header)
    const card = test.cell(header.x, header.y).bg
    ok(card !== 'default')
    strictEqual(test.cell(header.x, header.y - 1).text, '▄')
    strictEqual(test.cell(header.x, header.y - 1).fg, card)
    const selected = test.find('● api')
    ok(selected)
    const { bg } = test.cell(selected.x, selected.y)
    ok(bg !== 'default' && bg !== card)
    controller.dispose()
  })

  describe('command palette', () => {
    const openPalette = async (rows: ServiceRow[]) => {
      const context = await setup(rows)
      context.test.press('.')
      await flush(context.test)
      return context
    }

    it('lists the actions and domains for the selected service', async () => {
      const { screen, controller } = await openPalette([row('api', 'running')])
      for (const expected of [
        'Stop ',
        'Restart ',
        'Open in browser',
        'Unassign api.example.test',
        'Assign shared.example.test',
        'used by web in main',
        'Assign another domain…',
      ]) {
        ok(screen().includes(expected), `${expected}\n${screen()}`)
      }
      controller.dispose()
    })

    it('runs the highlighted command and closes', async () => {
      const { test, calls, screen, controller } = await openPalette([
        row('api', 'running'),
      ])
      test.press('down')
      test.press('enter')
      await flush(test)
      deepStrictEqual(calls, ['restart:api'])
      ok(!screen().includes('Open in browser'), screen())
      controller.dispose()
    })

    it('filters by typing, without triggering the single-key shortcuts', async () => {
      const { test, calls, quitted, screen, controller } = await openPalette([
        row('api', 'running'),
      ])
      test.type('q r a')
      await flush(test)
      ok(screen().includes('No matching commands.'), screen())
      deepStrictEqual(calls, [])
      strictEqual(quitted(), false)

      for (let i = 0; i < 5; i++) test.press('backspace')
      test.type('assign shared')
      test.press('enter')
      await flush(test)
      deepStrictEqual(calls, ['assign:api:shared.example.test'])
      controller.dispose()
    })

    it('unassigns a domain the service has', async () => {
      const { test, calls, controller } = await openPalette([
        row('api', 'running'),
      ])
      test.type('unassign')
      test.press('enter')
      await flush(test)
      deepStrictEqual(calls, ['unassign:api:api.example.test'])
      controller.dispose()
    })

    it('assigns a typed domain, rejecting an invalid one', async () => {
      const { test, calls, screen, controller } = await openPalette([
        row('api', 'running'),
      ])
      test.type('another')
      test.press('enter')
      test.type('not a domain;')
      test.press('enter')
      await flush(test)
      ok(screen().includes('Enter a domain like'), screen())
      deepStrictEqual(calls, [])

      for (let i = 0; i < 13; i++) test.press('backspace')
      test.type('new.example.test')
      test.press('enter')
      await flush(test)
      deepStrictEqual(calls, ['assign:api:new.example.test'])
      controller.dispose()
    })

    it('starts a stopped service on a chosen domain or none', async () => {
      const { test, calls, controller } = await openPalette([
        row('worker', 'stopped'),
      ])
      test.type('start on shared')
      test.press('enter')
      await flush(test)
      test.press('.')
      await flush(test)
      test.type('without')
      test.press('enter')
      await flush(test)
      deepStrictEqual(calls, [
        'start:worker:[shared.example.test]',
        'start:worker:[]',
      ])
      controller.dispose()
    })

    it('says how many commands are below the visible ones', async () => {
      const { test, screen, controller } = await openPalette([
        row('api', 'running'),
      ])
      test.resize(120, 16)
      ok(!screen().includes('Copy process ID'), screen())
      ok(/↓ \d+ more/.test(screen()), screen())
      test.press('up')
      await flush(test)
      ok(screen().includes('Copy process ID'), screen())
      ok(!/↓ \d+ more/.test(screen()), screen())
      controller.dispose()
    })

    it('copies the chosen path through the terminal', async () => {
      const { test, screen, calls, controller } = await openPalette([
        row('api', 'running'),
      ])
      ok(!screen().includes('Copy worktree path'), screen())
      test.type('copy log')
      test.press('enter')
      await flush(test)
      deepStrictEqual(test.copied(), ['/logs/api.log'])
      ok(screen().includes('Copied log path'), screen())
      deepStrictEqual(calls, [])
      controller.dispose()
    })

    it('copies the path of a worktree, showing its end when it is long', async () => {
      const path = `/src/owner/repo/.worktrees/${'long-'.repeat(8)}name`
      const base = row('api', 'stopped', { depth: 1, label: 'feature-x' })
      const project = { ...base.service.project, path }
      const { test, screen, controller } = await openPalette([
        { ...base, service: { ...base.service, project } },
      ])
      test.type('copy worktree')
      await flush(test)
      const line = test.screen().find((l) => l.includes('Copy worktree path'))
      ok(line?.includes('…') && line.includes('long-name'), screen())
      test.press('enter')
      await flush(test)
      deepStrictEqual(test.copied(), [path])
      controller.dispose()
    })

    it('goes back and closes with escape instead of quitting', async () => {
      const { test, quitted, screen, controller } = await openPalette([
        row('api', 'running'),
      ])
      test.type('another')
      test.press('enter')
      test.press('escape')
      await flush(test)
      ok(screen().includes('Open in browser'), screen())
      test.press('escape')
      await flush(test)
      ok(!screen().includes('Open in browser'), screen())
      strictEqual(quitted(), false)
      controller.dispose()
    })
  })

  describe('search', () => {
    const listed = (test: ReturnType<typeof createTestApp>) =>
      test
        .screen()
        .map((line) => line.slice(2, 45))
        .filter((line) => /[●○]/.test(line))
        .map(
          (line) =>
            line
              .replace(/[│▌]/g, '')
              .trim()
              .split(/\s{2,}/)[0],
        )

    const services = () => [
      row('api', 'running'),
      row('queue', 'stopped'),
      row('worker', 'stopped'),
    ]

    it('narrows the list while typing, without triggering shortcuts', async () => {
      const { test, calls, screen, quitted, controller } = await setup(
        services(),
      )
      test.press('/')
      ok(screen().includes('Search services…'), screen())
      test.type('q')
      await flush(test)
      deepStrictEqual(listed(test), ['○ queue'])
      ok(screen().includes('1/3'), screen())
      ok(screen().includes('pnpm queue'), screen())
      strictEqual(quitted(), false)
      deepStrictEqual(calls, [])

      test.press('backspace')
      await flush(test)
      strictEqual(listed(test).length, 3)
      // The selection stays on the service that was found.
      ok(screen().includes('pnpm queue'), screen())
      controller.dispose()
    })

    it('keeps the filter with enter, so the keys act on the match', async () => {
      const { test, calls, screen, quitted, controller } = await setup(
        services(),
      )
      test.press('/')
      test.type('work')
      test.press('enter')
      test.press('space')
      await flush(test)
      deepStrictEqual(calls, ['start:worker'])
      deepStrictEqual(listed(test), ['○ worker'])
      ok(screen().includes('/ work'), screen())

      // Pressing / again carries on from what was typed.
      test.press('/')
      test.type('x')
      await flush(test)
      ok(screen().includes('No services match.'), screen())
      ok(screen().includes('0/3'), screen())
      test.press('backspace')
      test.press('enter')

      test.press('escape')
      await flush(test)
      strictEqual(listed(test).length, 3)
      strictEqual(quitted(), false)
      test.press('escape')
      strictEqual(quitted(), true)
      controller.dispose()
    })

    it('moves through the matches while typing', async () => {
      const { test, screen, controller } = await setup(services())
      test.press('/')
      test.type('e')
      test.press('down')
      await flush(test)
      deepStrictEqual(listed(test), ['● api', '○ queue', '○ worker'])
      ok(screen().includes('pnpm queue'), screen())
      test.press('escape')
      await flush(test)
      ok(!screen().includes('3/3'), screen())
      ok(screen().includes('pnpm queue'), screen())
      controller.dispose()
    })

    it('stays on while the filters change and the list refreshes', async () => {
      const { test, screen, controller } = await setup(twoProjects())
      test.press('/')
      test.type('beta')
      test.press('enter')
      await flush(test)
      ok(screen().includes('No services match.'), screen())
      test.press('ctrl+p')
      await flush(test)
      deepStrictEqual(listed(test), ['○ worker'])
      ok(screen().includes('owner/beta'), screen())
      ok(!screen().includes('owner/alpha'), screen())
      await controller.refresh()
      await flush(test)
      deepStrictEqual(listed(test), ['○ worker'])
      controller.dispose()
    })
  })

  it('quits with q', async () => {
    const { test, quitted, controller } = await setup([row('api', 'running')])
    test.press('q')
    strictEqual(quitted(), true)
    controller.dispose()
  })
})
