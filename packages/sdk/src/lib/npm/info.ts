import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'

import { fetchRegistryJson, logCachedLookup } from '../deps/lookup.ts'

/**
 * Cache duration in milliseconds
 */
const CACHE_DURATION_MS = 60 * 60 * 1000

/**
 * Cache directory for npm package info
 */
const getCacheDir = async (): Promise<string> => {
  const cacheDir = `${homedir()}/.cache/denvig/dependencies/npm`
  await mkdir(cacheDir, { recursive: true })
  return cacheDir
}

/**
 * Sanitize a package name into a safe filename.
 * Only allows ASCII alphanumeric, hyphen, underscore, and dot.
 * All other characters are replaced with safe equivalents.
 */
export const sanitizePackageName = (packageName: string): string => {
  // Replace common npm package patterns first
  let safe = packageName.replace(/@/g, '_at_').replace(/\//g, '__')

  // Replace any remaining unsafe characters with underscore
  // Only allow: a-z, A-Z, 0-9, hyphen, underscore, dot
  safe = safe.replace(/[^a-zA-Z0-9\-_.]/g, '_')

  // Prevent path traversal and hidden files
  safe = safe.replace(/\.{2,}/g, '_') // Replace consecutive dots
  safe = safe.replace(/^\.+/, '_') // Replace leading dots

  // Ensure non-empty
  if (safe.length === 0) {
    safe = '_empty_'
  }

  // Truncate to reasonable length (255 is common filesystem limit, leave room for .json)
  if (safe.length > 200) {
    safe = safe.slice(0, 200)
  }

  return safe
}

/**
 * Get cache file path for a package
 */
export const getCacheFilePath = async (
  packageName: string,
): Promise<string> => {
  const safeFileName = sanitizePackageName(packageName)
  return `${await getCacheDir()}/${safeFileName}.json`
}

/**
 * Check if cache file is still valid (less than 30 minutes old)
 */
const isCacheValid = async (filePath: string): Promise<boolean> => {
  try {
    const stats = await stat(filePath)
    const age = Date.now() - stats.mtimeMs
    return age < CACHE_DURATION_MS
  } catch {
    return false
  }
}

export type NpmPackageInfo = {
  versions: string[]
  latest: string
  versionDates?: Record<string, string>
  deprecatedVersions?: string[]
}

/**
 * Read cached package info
 */
const readCache = async (
  packageName: string,
): Promise<NpmPackageInfo | null> => {
  const filePath = await getCacheFilePath(packageName)
  if (!(await isCacheValid(filePath))) {
    return null
  }
  try {
    const content = await readFile(filePath, 'utf-8')
    const data = JSON.parse(content) as NpmPackageInfo
    // Invalidate cache entries written before these fields existed
    if (!data.versionDates || !data.deprecatedVersions) return null
    return data
  } catch {
    return null
  }
}

/**
 * Write package info to cache
 */
const writeCache = async (
  packageName: string,
  data: NpmPackageInfo,
): Promise<void> => {
  try {
    const filePath = await getCacheFilePath(packageName)
    await writeFile(filePath, JSON.stringify(data), 'utf-8')
  } catch {
    // Ignore cache write errors
  }
}

/**
 * Fetch package info from npm registry with caching.
 */
export const fetchNpmPackageInfo = async (
  packageName: string,
  noCache = false,
): Promise<NpmPackageInfo | null> => {
  // Try to read from cache first (unless noCache is set)
  if (!noCache) {
    const cached = await readCache(packageName)
    if (cached) {
      logCachedLookup({ ecosystem: 'npm', name: packageName })
      return cached
    }
  }

  try {
    const data = await fetchRegistryJson<{
      versions: Record<string, { deprecated?: string | boolean }>
      'dist-tags': { latest: string }
      time?: Record<string, string>
    }>(`https://registry.npmjs.com/${encodeURIComponent(packageName)}`, {
      headers: { Accept: 'application/json' },
    })
    if (!data) return null

    const versions = Object.keys(data.versions)
    const latest = data['dist-tags']?.latest || versions[versions.length - 1]

    // Un-deprecating a version leaves an empty message behind
    const deprecatedVersions = versions.filter(
      (version) => data.versions[version].deprecated,
    )

    // Extract publish dates for each version
    const versionDates: Record<string, string> = {}
    if (data.time) {
      for (const [version, date] of Object.entries(data.time)) {
        if (version !== 'created' && version !== 'modified') {
          versionDates[version] = date
        }
      }
    }

    const result: NpmPackageInfo = {
      versions,
      latest,
      versionDates,
      deprecatedVersions,
    }

    // Write to cache
    await writeCache(packageName, result)

    return result
  } catch {
    return null
  }
}
