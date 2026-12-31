import type { ServiceFilters, ServiceListOptions } from './types.ts'

export const DEFAULT_FILTERS: ServiceFilters = {
  workspace: true,
  project: true,
  global: false,
}

/**
 * Map the TUI's filter toggles onto the SDK's service list options.
 */
export const toListOptions = (filters: ServiceFilters): ServiceListOptions => {
  if (filters.global) return { global: true }
  if (!filters.project) return { all: true, worktrees: !filters.workspace }
  return { worktrees: !filters.workspace }
}

/**
 * A short human description of what the filters show.
 */
export const describeFilters = (filters: ServiceFilters): string => {
  if (filters.global) return 'global services'
  if (!filters.project) {
    return filters.workspace
      ? 'all projects (primary checkouts)'
      : 'all projects and worktrees'
  }
  return filters.workspace ? 'current worktree' : 'all worktrees'
}
