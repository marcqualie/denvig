import semver from 'semver'

import { filterDependenciesByDepth } from '../deps/tree.ts'
import { fetchNpmPackageInfo } from './info.ts'

import type {
  OutdatedDependencySchema,
  ProjectDependencySchema,
} from '../dependencies.ts'
import type { OutdatedDependenciesOptions } from '../plugin.ts'

/**
 * Find the highest version that satisfies a specifier. Returns `null` when
 * nothing matches or the specifier is not a semver range.
 */
export const findWantedVersion = (
  versions: string[],
  specifier: string,
): string | null => semver.maxSatisfying(versions, specifier)

/**
 * Find the version to report as latest. This is the registry's `latest` tag
 * unless that version is unavailable (e.g. deprecated), in which case it is the
 * highest available version below it, never going lower than `current`.
 */
export const findLatestVersion = (
  versions: string[],
  latest: string,
  current: string,
): string => {
  if (versions.includes(latest)) return latest

  const fallback = findWantedVersion(versions, `<=${latest}`)
  if (!fallback) return current
  return semver.valid(current) && semver.lt(fallback, current)
    ? current
    : fallback
}

/**
 * Extract dependency info from ProjectDependencySchema versions.
 * Returns the current version, specifier, and whether it's a dev dependency.
 *
 * The first entry establishes the current version and dev flag (matching the
 * declaration order in the lockfile). The specifier may need to come from a
 * different entry — when the first importer references a pnpm catalog, its
 * literal specifier is `catalog:` and the real semver range lives on the
 * `pnpm-workspace.yaml$catalog` source entry added by the pnpm plugin.
 */
export const extractDepInfo = (
  dep: Pick<ProjectDependencySchema, 'versions'>,
): { current: string; specifier: string; isDevDependency: boolean } | null => {
  if (dep.versions.length === 0) return null

  const firstVersion = dep.versions[0]
  const isDevDependency = firstVersion.source.includes('#devDependencies')

  const usableSpecifier =
    dep.versions.find((v) => !v.specifier.startsWith('catalog:'))?.specifier ??
    firstVersion.specifier

  return {
    current: firstVersion.resolved,
    specifier: usableSpecifier,
    isDevDependency,
  }
}

/**
 * Check whether a dependency points at local code rather than the registry.
 * `link:` and `workspace:` dependencies live on disk, so the registry can
 * never have a newer version of them.
 */
export const isLocalDependency = (info: {
  current: string
  specifier: string
}): boolean => {
  const isLocalSpec = (value: string) =>
    value.startsWith('link:') || value.startsWith('workspace:')
  return isLocalSpec(info.specifier) || isLocalSpec(info.current)
}

/**
 * Check npm packages for outdated versions.
 * Takes a list of dependencies and returns info about which are outdated.
 */
export const npmOutdated = async (
  dependencies: ProjectDependencySchema[],
  options: OutdatedDependenciesOptions = {},
): Promise<OutdatedDependencySchema[]> => {
  const useCache = options.cache ?? true
  const depth = options.depth ?? 0
  const result: OutdatedDependencySchema[] = []

  const toCheck = filterDependenciesByDepth(dependencies, depth)

  const fetchPromises = toCheck.map(async (dep) => {
    const info = extractDepInfo(dep)
    if (!info) return
    if (isLocalDependency(info)) return

    const npmInfo = await fetchNpmPackageInfo(dep.name, !useCache)
    if (!npmInfo) return

    // Never suggest moving to a deprecated version. The installed version stays
    // a candidate so a deprecated install isn't reported as a downgrade.
    const deprecated = new Set(npmInfo.deprecatedVersions)
    const candidates = npmInfo.versions.filter(
      (version) => version === info.current || !deprecated.has(version),
    )

    const wanted = findWantedVersion(candidates, info.specifier)
    const latest = findLatestVersion(candidates, npmInfo.latest, info.current)

    // Only include if there's an update available
    const hasWantedUpdate = wanted && wanted !== info.current
    const hasLatestUpdate = latest && latest !== info.current

    if (hasWantedUpdate || hasLatestUpdate) {
      const wantedVersion = wanted || info.current
      result.push({
        ...dep,
        wanted: wantedVersion,
        latest: latest,
        specifier: info.specifier,
        isDevDependency: info.isDevDependency,
        currentDate: npmInfo.versionDates?.[info.current],
        wantedDate: npmInfo.versionDates?.[wantedVersion],
        latestDate: npmInfo.versionDates?.[latest],
      })
    }
  })

  await Promise.all(fetchPromises)

  return result
}
