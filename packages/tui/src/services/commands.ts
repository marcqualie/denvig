import { homedir } from 'node:os'

import type { ServiceRow } from '@denvig/sdk'
import type { ServiceCheckout, ServiceDomain } from './types.ts'

/**
 * What picking a command does.
 */
export type CommandEffect =
  | { type: 'start'; domains?: string[] }
  | { type: 'stop' | 'restart' | 'activate' | 'open' }
  | { type: 'assign' | 'unassign'; domain: string }
  | { type: 'enterDomain' }
  | { type: 'copy'; what: string; value: string }

/**
 * One entry of the command palette.
 */
export type PaletteCommand = {
  id: string
  group: 'Actions' | 'Domains' | 'Copy'
  label: string
  /**
   * Shown on the right: a shortcut, who is using a domain, or what is copied.
   */
  hint: string
  /**
   * Cut a long hint at its start, as the end of a path says the most.
   */
  keepHintEnd?: boolean
  effect: CommandEffect
}

const command = (
  group: PaletteCommand['group'],
  id: string,
  label: string,
  hint: string,
  effect: CommandEffect,
): PaletteCommand => ({ group, id, label, hint, effect })

const actionCommands = (row: ServiceRow): PaletteCommand[] => {
  const { status, url } = row.service
  const running = status !== 'stopped'
  const actions = running
    ? [
        command('Actions', 'stop', 'Stop', 'space', { type: 'stop' }),
        command('Actions', 'restart', 'Restart', 'r', { type: 'restart' }),
      ]
    : [command('Actions', 'start', 'Start', 'space', { type: 'start' })]
  if (status === 'running' && url) {
    const open = { type: 'open' } as const
    actions.push(command('Actions', 'open', 'Open in browser', 'o', open))
  }
  return actions
}

const domainCommands = (
  row: ServiceRow,
  domains: readonly ServiceDomain[],
): PaletteCommand[] => {
  if (domains.length === 0) return []
  const usage = ({ assigned, usedBy }: ServiceDomain) =>
    assigned ? 'assigned' : usedBy ? `used by ${usedBy}` : 'not in use'
  if (row.service.status === 'stopped') {
    return [
      ...domains.map((entry) =>
        command(
          'Domains',
          `domain:${entry.domain}`,
          `Start on ${entry.domain}`,
          usage(entry),
          { type: 'start', domains: [entry.domain] },
        ),
      ),
      command('Domains', 'custom', 'Start on another domain…', '', {
        type: 'enterDomain',
      }),
      command('Domains', 'none', 'Start without a domain', '', {
        type: 'start',
        domains: [],
      }),
    ]
  }
  return [
    command('Domains', 'activate', 'Assign all configured domains', 'a', {
      type: 'activate',
    }),
    ...domains.map((entry) =>
      command(
        'Domains',
        `domain:${entry.domain}`,
        `${entry.assigned ? 'Unassign' : 'Assign'} ${entry.domain}`,
        usage(entry),
        {
          type: entry.assigned ? 'unassign' : 'assign',
          domain: entry.domain,
        },
      ),
    ),
    command('Domains', 'custom', 'Assign another domain…', '', {
      type: 'enterDomain',
    }),
  ]
}

const shortPath = (path: string): string => {
  const home = homedir()
  return path === home || path.startsWith(`${home}/`)
    ? `~${path.slice(home.length)}`
    : path
}

const copyCommands = (
  row: ServiceRow,
  checkout: ServiceCheckout | null,
): PaletteCommand[] => {
  const { service } = row
  const commands: PaletteCommand[] = []
  const copy = (what: string, value: string | null | undefined) => {
    if (!value) return
    const id = `copy:${what}`
    const hint = value.replace(/\s+/g, ' ')
    const effect = { type: 'copy', what, value } as const
    commands.push(command('Copy', id, `Copy ${what}`, hint, effect))
  }
  const copyPath = (what: string, path: string | undefined) => {
    if (!path) return
    const hint = shortPath(path)
    const effect = { type: 'copy', what, value: path } as const
    commands.push({
      ...command('Copy', `copy:${what}`, `Copy ${what}`, hint, effect),
      keepHintEnd: true,
    })
  }

  if (service.status === 'running') {
    copy('URL', service.url)
    if (service.localUrl !== service.url) copy('local URL', service.localUrl)
  }
  copyPath('project path', checkout?.projectPath)
  copyPath('worktree path', checkout?.worktree?.path)
  if (service.cwd !== service.project.path) {
    copyPath('working directory', service.cwd)
  }
  copyPath('log path', service.logPath)
  copy('branch name', checkout?.worktree?.branch)
  copy('command', service.command)
  if (service.pid !== null) copy('process ID', String(service.pid))
  return commands
}

/**
 * The commands available for a service right now. `domains` is null until
 * they have loaded, and empty for a service that doesn't serve HTTP.
 * `checkout` is null until it has loaded, and for global services.
 */
export const serviceCommands = (
  row: ServiceRow,
  domains: readonly ServiceDomain[] | null,
  checkout: ServiceCheckout | null,
): PaletteCommand[] => [
  ...actionCommands(row),
  ...domainCommands(row, domains ?? []),
  ...copyCommands(row, checkout),
]

/**
 * The commands whose label, group or hint contains every word of the query.
 * What would be copied isn't searched, since a project's name is in most of
 * its paths.
 */
export const filterCommands = (
  commands: readonly PaletteCommand[],
  query: string,
): PaletteCommand[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return commands.filter(({ label, group, hint }) => {
    const searched =
      `${label} ${group} ${group === 'Copy' ? '' : hint}`.toLowerCase()
    return words.every((word) => searched.includes(word))
  })
}

const DOMAIN_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * Normalise a typed domain, accepting a pasted URL. Returns null when it isn't
 * a valid host name, as it ends up in the gateway's config.
 */
export const parseDomain = (input: string): string | null => {
  const domain = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '')
  const labels = domain.split('.')
  const valid =
    domain.length <= 253 &&
    labels.length > 1 &&
    labels.every((label) => DOMAIN_LABEL.test(label))
  return valid ? domain : null
}
