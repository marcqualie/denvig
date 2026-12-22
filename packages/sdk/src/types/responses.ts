/**
 * Shared response types for CLI JSON output and SDK.
 * This is the single source of truth for all JSON response shapes.
 * @module
 */

import type { ProjectInfo } from '../lib/projectInfo.ts'

/**
 * Service information for display.
 */
export type ServiceInfo = {
  name: string
  cwd: string
  command: string
  http?: {
    port?: number
    domain?: string
    secure?: boolean
  }
  startOnBoot?: boolean
}

/**
 * Result of a service operation.
 */
export type ServiceResult = {
  name: string
  success: boolean
  message: string
  /**
   * Unified-style diff of the launchd plist (the rendered service config) when
   * starting changed it, explaining why the service was — or needs to be —
   * restarted. Absent when the plist was unchanged or freshly created.
   */
  configDiff?: string[]
  /**
   * True when the service was already running with matching config and was
   * left untouched — nothing was (re)started. Callers can skip the wait for a
   * launch and report "already running" instead.
   */
  alreadyRunning?: boolean
}

/**
 * The running service a domain is routed to.
 */
export type DomainOwner = {
  service: string
  projectSlug?: string
  projectPath?: string
}

/**
 * A domain a service declares or has been assigned.
 */
export type ServiceDomain = {
  domain: string
  /**
   * Whether the domain is currently routed to the service.
   */
  assigned: boolean
  /**
   * The other running service the domain is routed to, if any.
   */
  usedBy: DomainOwner | null
}

/**
 * Status of a running service.
 */
export type ServiceStatus = {
  name: string
  running: boolean
  pid?: number
  uptime?: string
  command: string
  cwd: string
  logs?: string[]
  logPath: string
  lastExitCode?: number
}

/**
 * Project data included in service responses.
 */
export type ServiceProjectData = {
  id: string
  slug: string
  name: string
  path: string
}

/**
 * Unified service response for all service commands.
 * Used by list, status, start, stop, and restart commands.
 */
export type ServiceResponse = {
  name: string
  project: ServiceProjectData
  status: 'running' | 'error' | 'stopped'
  pid: number | null
  /**
   * Canonical URL for the service. The domain URL when this service owns
   * the gateway route, otherwise a direct `http://localhost:<port>` URL.
   */
  url: string | null
  /**
   * Direct `http://localhost:<port>` URL when an effective port is known.
   * Useful when the gateway route is held by another service (e.g. a
   * sibling worktree) and `url` falls back to the localhost form already.
   */
  localUrl: string | null
  /**
   * Effective port the service is configured to listen on.
   */
  port: number | null
  /**
   * Port declared in the service config, if any.
   */
  configPort: number | null
  command: string
  cwd: string
  logPath: string
  envFiles: string[]
  lastExitCode: number | null
  logs?: string[]
}

/**
 * Version information for a dependency.
 */
export type DependencyVersion = {
  resolved: string
  specifier: string
  source: string
  wanted?: string
  latest?: string
}

/**
 * A project dependency from deps:list command.
 */
export type Dependency = {
  id: string
  name: string
  versions: DependencyVersion[]
  ecosystem: string
}

/**
 * An outdated dependency from deps:outdated command.
 */
export type OutdatedDependency = Dependency & {
  wanted: string
  latest: string
  specifier: string
  isDevDependency: boolean
  currentDate?: string
  wantedDate?: string
  latestDate?: string
}

/**
 * A project from projects:list command.
 * Note: serviceStatus is not included in JSON output for performance.
 */
export type ProjectResponse = Omit<ProjectInfo, 'serviceStatus'>
