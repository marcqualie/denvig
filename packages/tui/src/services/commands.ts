import type { ServiceRow } from '@denvig/sdk'
import type { ServiceDomain } from './types.ts'

/**
 * What picking a command does.
 */
export type CommandEffect =
  | { type: 'start'; domains?: string[] }
  | { type: 'stop' | 'restart' | 'activate' | 'open' }
  | { type: 'assign' | 'unassign'; domain: string }
  | { type: 'enterDomain' }

/**
 * One entry of the command palette.
 */
export type PaletteCommand = {
  id: string
  group: 'Actions' | 'Domains'
  label: string
  /**
   * Shown on the right: a shortcut, or who is using a domain.
   */
  hint: string
  effect: CommandEffect
}

/**
 * The commands available for a service right now. `domains` is null until
 * they have loaded, and empty for a service that doesn't serve HTTP.
 */
export const serviceCommands = (
  row: ServiceRow,
  domains: readonly ServiceDomain[] | null,
): PaletteCommand[] => {
  const { status, url } = row.service
  const running = status !== 'stopped'
  const command = (
    group: PaletteCommand['group'],
    id: string,
    label: string,
    hint: string,
    effect: CommandEffect,
  ): PaletteCommand => ({ group, id, label, hint, effect })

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
  if (!domains || domains.length === 0) return actions

  const usage = ({ assigned, usedBy }: ServiceDomain) =>
    assigned ? 'assigned' : usedBy ? `used by ${usedBy}` : 'not in use'
  if (!running) {
    return [
      ...actions,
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
    ...actions,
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

/**
 * The commands whose label, group or hint contains every word of the query.
 */
export const filterCommands = (
  commands: readonly PaletteCommand[],
  query: string,
): PaletteCommand[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return commands.filter(({ label, group, hint }) => {
    const searched = `${label} ${group} ${hint}`.toLowerCase()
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
