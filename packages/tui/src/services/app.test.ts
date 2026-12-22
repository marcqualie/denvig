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
    start: async (r) => {
      calls.push(`start:${r.service.name}`)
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
    logs: async (r) => [
      `${r.service.name} log line 1`,
      `${r.service.name} ready`,
    ],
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
        line('  ↳ ○ api feature-x'),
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

  it('quits with q', async () => {
    const { test, quitted, controller } = await setup([row('api', 'running')])
    test.press('q')
    strictEqual(quitted(), true)
    controller.dispose()
  })
})
