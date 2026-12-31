import { projectNames, serviceHost } from './view.ts'

import type { ServiceRow } from '@denvig/sdk'

/**
 * Whether text contains every word of the query, in any order and ignoring
 * case. An empty query matches everything.
 */
export const matchesQuery = (searched: string, query: string): boolean => {
  const text = searched.toLowerCase()
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return words.every((word) => text.includes(word))
}

/**
 * The rows matching a search by what the sidebar shows for them: name, branch
 * and address. The project only counts when several are listed, as otherwise
 * every row would match it.
 */
export const searchRows = (
  rows: readonly ServiceRow[],
  query: string,
  { byProject }: { byProject: boolean },
): ServiceRow[] => {
  const projects = projectNames(rows)
  return rows.filter((row) => {
    const searched = [
      row.service.name,
      row.depth === 1 ? row.label : row.sharedFrom,
      serviceHost(row),
      byProject && projects.get(row),
    ]
    return matchesQuery(searched.filter(Boolean).join(' '), query)
  })
}
