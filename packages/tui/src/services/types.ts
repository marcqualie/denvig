import type { ServiceRow } from '@denvig/sdk'

/**
 * Which services the list shows. `global` takes precedence over the others,
 * switching the list to global services only.
 */
export type ServiceFilters = {
  /**
   * Only show services for the worktree the TUI was opened in. Off shows every
   * worktree of the project (or of every project) nested beneath its primary.
   */
  workspace: boolean
  /**
   * Only show services for the current project. Off shows every project.
   */
  project: boolean
  /**
   * Only show global services.
   */
  global: boolean
}

/**
 * The `project.services.list()` options a set of filters maps to.
 */
export type ServiceListOptions = {
  all?: boolean
  global?: boolean
  worktrees?: boolean
}

/**
 * A domain that can be routed to a service.
 */
export type ServiceDomain = {
  domain: string
  /**
   * Whether the domain is currently routed to the service.
   */
  assigned: boolean
  /**
   * Describes the other running service using the domain, if any.
   */
  usedBy: string | null
}

/**
 * Where the TUI gets its services from and how it acts on them. The CLI backs
 * this with the denvig SDK; tests back it with fixtures.
 */
export type ServicesSource = {
  /**
   * List the services matching the filters.
   */
  list: (filters: ServiceFilters) => Promise<ServiceRow[]>
  /**
   * Start a stopped service. `domains` replaces the domains declared in its
   * config; an empty list starts it without any.
   */
  start: (row: ServiceRow, options?: { domains?: string[] }) => Promise<string>
  /**
   * Stop a running service.
   */
  stop: (row: ServiceRow) => Promise<string>
  /**
   * Restart a running service.
   */
  restart: (row: ServiceRow) => Promise<string>
  /**
   * Route the service's configured domains to this checkout, starting it when
   * it isn't running.
   */
  activate: (row: ServiceRow) => Promise<string>
  /**
   * The domains a service declares or has been assigned. Empty when it doesn't
   * serve HTTP.
   */
  domains: (row: ServiceRow) => Promise<ServiceDomain[]>
  /**
   * Route a domain to a running service, taking it over from any other.
   */
  assign: (row: ServiceRow, domain: string) => Promise<string>
  /**
   * Stop routing a domain to a running service.
   */
  unassign: (row: ServiceRow, domain: string) => Promise<string>
  /**
   * The most recent log lines for a service, oldest first.
   */
  logs: (row: ServiceRow, lines: number) => Promise<string[]>
}

export type ServicesTuiOptions = {
  source: ServicesSource
  /**
   * The current project's slug, shown in the header.
   */
  projectSlug: string
  /**
   * The current worktree's branch, shown in the header.
   */
  branch?: string
  /**
   * Initial filters. Defaults to the current workspace and project.
   */
  filters?: Partial<ServiceFilters>
  /**
   * Open a URL in the browser. Defaults to the system browser.
   */
  openUrl?: (url: string) => Promise<void>
  /**
   * How often the service list is refreshed, in milliseconds.
   */
  listInterval?: number
  /**
   * How often the selected service's logs are refreshed, in milliseconds.
   */
  logInterval?: number
}
