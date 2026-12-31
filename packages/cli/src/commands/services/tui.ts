import { basename } from 'node:path'
import { findCertForDomain, reconcileServices } from '@denvig/sdk/internal'

import { Command } from '../../lib/command.ts'
import { describeCheckout } from '../../lib/services/checkout.ts'

import type { DenvigProject, ServiceRow } from '@denvig/sdk'
import type { DomainOwner, ServiceManager } from '@denvig/sdk/internal'
import type { ServicesSource } from '@denvig/tui'

const MIN_NODE_MAJOR = 24
const WAIT_FOR_START_MS = 2000

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Build an identifier that resolves to exactly the checkout a row belongs to,
 * whichever project or worktree it came from.
 */
const serviceIdentifier = (row: ServiceRow): string =>
  row.service.project.slug === 'global'
    ? `global:${row.service.name}`
    : `local:${row.service.project.path}/${row.service.name}`

const displayName = (row: ServiceRow): string =>
  row.depth === 1 ? `${row.service.name} (${row.label})` : row.service.name

/**
 * Name the service using a domain: by its checkout when it's from the same
 * project, otherwise by its project.
 */
const describeOwner = (owner: DomainOwner, projectSlug: string): string =>
  owner.projectSlug === projectSlug && owner.projectPath
    ? `${owner.service} in ${basename(owner.projectPath)}`
    : `${owner.projectSlug ?? 'another project'}/${owner.service}`

/**
 * Run the reconciler without printing, since the TUI owns the terminal.
 */
const reconcileQuietly = async () => {
  try {
    await reconcileServices()
  } catch {
    // A failed reconcile is retried by the next command or `gateway configure`.
  }
}

/**
 * Wait for a launched service to come up, then route the gateway to it.
 */
const confirmRunning = async (
  manager: ServiceManager,
  serviceName: string,
  verb: string,
  row: ServiceRow,
): Promise<string> => {
  await wait(WAIT_FOR_START_MS)
  const response = await manager.getServiceResponse(serviceName)
  if (response?.status !== 'running') {
    throw new Error('is not running, check its logs.')
  }
  await manager.reconfigureGateway()
  await reconcileQuietly()
  const url = response.url ? ` → ${response.url}` : ''
  return `✓ ${verb} ${displayName(row)}${url}`
}

/**
 * Back the TUI with the SDK, mirroring what the `services` commands do.
 */
const createSdkSource = (
  project: DenvigProject,
  toListOptions: typeof import('@denvig/tui').toListOptions,
  tailFile: typeof import('@denvig/tui').tailFile,
): ServicesSource => {
  const resolve = (row: ServiceRow) =>
    project.services.context(serviceIdentifier(row))

  const launch = async (
    row: ServiceRow,
    mode: 'start' | 'restart',
    domains?: string[],
  ) => {
    const { manager, serviceName } = await resolve(row)
    let resolution = await manager.resolveServicePort(serviceName)
    // A stopped service remembers its last port, which another checkout may
    // have taken since. Keep it when it's free, otherwise allocate another.
    if (
      row.service.status === 'stopped' &&
      resolution.success &&
      resolution.source === 'state'
    ) {
      resolution = await manager.resolveServicePort(serviceName, {
        port: 'random',
      })
    }
    const options = {
      port: resolution.success ? resolution.port : undefined,
      portResolved: true,
      domains,
    }
    const result =
      mode === 'start'
        ? await manager.startService(serviceName, options)
        : await manager.restartService(serviceName, {
            ...options,
            // A restart keeps domains where they were assigned.
            domains: await manager.domainOverride(serviceName),
            takeOver: [],
          })
    if (!result.success) throw new Error(result.message)
    return { manager, serviceName, alreadyRunning: !!result.alreadyRunning }
  }

  return {
    list: (filters) => project.services.list(toListOptions(filters)),

    start: async (row, options) => {
      const { manager, serviceName } = await launch(
        row,
        'start',
        options?.domains,
      )
      return confirmRunning(manager, serviceName, 'Started', row)
    },

    restart: async (row) => {
      const { manager, serviceName } = await launch(row, 'restart')
      return confirmRunning(manager, serviceName, 'Restarted', row)
    },

    stop: async (row) => {
      const { manager, serviceName } = await resolve(row)
      const result = await manager.stopService(serviceName)
      if (!result.success) throw new Error(result.message)
      await reconcileQuietly()
      return `✓ Stopped ${displayName(row)}`
    },

    activate: async (row) => {
      const { manager, serviceName, target } = await resolve(row)
      const domain = target.config.services?.[serviceName]?.http?.domain
      if (!domain) {
        throw new Error('no domain is configured for this service.')
      }
      // Starting records the configured domains as this checkout's routes,
      // taking them over from any other worktree. A service that is already
      // running is left running.
      const { alreadyRunning } = await launch(row, 'start')
      if (!alreadyRunning) {
        return confirmRunning(manager, serviceName, 'Activated', row)
      }
      await manager.reconfigureGateway()
      await reconcileQuietly()
      return `✓ ${domain} now routes to ${displayName(row)}`
    },

    domains: async (row) => {
      const { manager, serviceName, target } = await resolve(row)
      if (!target.config.services?.[serviceName]?.http) return []
      const domains = await manager.listDomains(serviceName)
      return domains.map(({ domain, assigned, usedBy }) => ({
        domain,
        assigned,
        usedBy: usedBy && describeOwner(usedBy, target.slug),
      }))
    },

    assign: async (row, domain) => {
      const { manager, serviceName, target } = await resolve(row)
      const result = await manager.assignDomain(serviceName, domain)
      if (!result.success) throw new Error(result.message)
      await manager.reconfigureGateway()
      await reconcileQuietly()
      const secure = target.config.services?.[serviceName]?.http?.secure
      const uncovered = secure && !(await findCertForDomain(domain))
      const warning = uncovered ? ' (no TLS certificate covers it)' : ''
      return `✓ ${domain} now routes to ${displayName(row)}${warning}`
    },

    unassign: async (row, domain) => {
      const { manager, serviceName } = await resolve(row)
      const result = await manager.unassignDomain(serviceName, domain)
      if (!result.success) throw new Error(result.message)
      await manager.reconfigureGateway()
      await reconcileQuietly()
      return `✓ ${domain} no longer routes to ${displayName(row)}`
    },

    logs: (row, lines) => tailFile(row.service.logPath, lines),

    checkout: async (row) =>
      row.service.project.slug === 'global'
        ? null
        : describeCheckout(row.service.project.path),
  }
}

export const servicesTuiCommand = new Command({
  name: 'services:tui',
  description:
    'Browse and control services interactively (experimental, requires Node.js 24+)',
  usage: 'services tui',
  example: 'services tui',
  args: [],
  flags: [],
  handler: async ({ project, worktree }) => {
    const nodeMajor = Number(process.versions.node.split('.')[0])
    if (nodeMajor < MIN_NODE_MAJOR) {
      const message = `services tui requires Node.js ${MIN_NODE_MAJOR} or later (running ${process.versions.node}).`
      console.error(message)
      return { success: false, message }
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      const message = 'services tui needs an interactive terminal.'
      console.error(message)
      return { success: false, message }
    }

    // Loaded on demand so the rest of the CLI doesn't pay for the TUI.
    const { runServicesTui, tailFile, toListOptions } = await import(
      '@denvig/tui'
    )
    const code = await runServicesTui({
      source: createSdkSource(project, toListOptions, tailFile),
      projectSlug: project.slug,
      branch: worktree.branch,
    })
    return code === 0 || code === 130
      ? { success: true }
      : { success: false, message: `TUI exited with code ${code}` }
  },
})
