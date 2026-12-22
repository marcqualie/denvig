import { deepStrictEqual, strictEqual } from 'node:assert'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, it } from 'node:test'

import serviceBackend from './backend.ts'
import { createGlobalServiceManager } from './global.ts'
import { ServiceManager, type ServiceManagerProject } from './manager.ts'
import { reconcileServices } from './reconcile.ts'
import { getGatewayRoute, getServiceState } from './state.ts'

describe('reconcileServices()', () => {
  const originalEnv = {
    HOME: process.env.HOME,
    DENVIG_CODE_ROOT_DIR: process.env.DENVIG_CODE_ROOT_DIR,
  }
  let tmpHome = ''

  beforeEach(() => {
    tmpHome = mkdtempSync(`${tmpdir()}/denvig-reconcile-`)
    process.env.HOME = tmpHome
    process.env.DENVIG_CODE_ROOT_DIR = `${tmpHome}/src`
    mkdirSync(`${tmpHome}/src`, { recursive: true })
  })
  afterEach(() => {
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    rmSync(tmpHome, { recursive: true, force: true })
  })

  it('leaves a shared domain with the running service it was last assigned to', async (t) => {
    const domain = 'hello.example.test'
    const succeed = async () => ({ success: true, output: '' })
    t.mock.method(serviceBackend, 'enable', succeed)
    t.mock.method(serviceBackend, 'bootstrap', succeed)
    t.mock.method(serviceBackend, 'bootout', succeed)
    t.mock.method(serviceBackend, 'list', async () => [])
    const print = t.mock.method(serviceBackend, 'print', async () => null)

    // The global project always resolves, so reconcile won't prune these.
    const { project: globalProject } =
      (await createGlobalServiceManager()) as unknown as {
        project: ServiceManagerProject
      }
    const service = { command: 'node server.js', http: { domain } }
    const manager = new ServiceManager({
      ...globalProject,
      config: { services: { first: service, second: service } },
    })
    const start = (name: string, port: number) =>
      manager.startService(name, { port, portResolved: true })
    await start('first', 9001)
    await start('second', 9002)

    // Both are up. Assigning the domain back to the first one has to stick.
    print.mock.mockImplementation((async () => ({
      label: 'test',
      pid: 123,
      state: 'running',
    })) as never)
    await start('first', 9001)
    strictEqual((await getGatewayRoute(domain))?.service, 'first')

    await reconcileServices()

    strictEqual((await getGatewayRoute(domain))?.service, 'first')
    // The second still lists it, so it gets the domain if the first stops.
    const second = await getServiceState(globalProject.id, 'second')
    deepStrictEqual(second?.domains, [domain])
  })
})
