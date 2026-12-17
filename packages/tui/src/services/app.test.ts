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

const setup = async (rows: ServiceRow[]) => {
  const fake = fakeSource(rows)
  const controller = createServicesApp({
    source: fake.source,
    projectSlug: 'owner/repo',
    branch: 'main',
    listInterval: 60_000,
    logInterval: 60_000,
  })
  const test = createTestApp({ ...controller.app, columns: 120, rows: 24 })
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

  it('quits with q', async () => {
    const { test, quitted, controller } = await setup([row('api', 'running')])
    test.press('q')
    strictEqual(quitted(), true)
    controller.dispose()
  })
})
