import {
  drawBox,
  drawHelp,
  type Frame,
  Input,
  type Key,
  type KeyHelpEntry,
  mergeStyles,
  paint,
  type Rect,
  type StyleInput,
  split,
  surfaceFor,
  surfaceOf,
  text,
  truncate,
  widthOf,
} from 'tui'

import { describeFilters } from './filters.ts'

import type { ServiceRow } from '@denvig/sdk'
import type { PaletteState } from './palette.ts'
import type { ServiceFilters } from './types.ts'

export type MessageTone = 'info' | 'success' | 'error'

/**
 * Everything the view draws from. The controller owns and mutates it.
 */
export type ViewState = {
  projectSlug: string
  branch?: string
  filters: ServiceFilters
  /**
   * Every service the filters list, and the ones of those the search matches.
   */
  allRows: ServiceRow[]
  rows: ServiceRow[]
  /**
   * What the list is narrowed to. `typing` while its field takes the keys.
   */
  search: { query: string; typing: boolean } | null
  loaded: boolean
  error: string | null
  selectedIndex: number
  offset: number
  logs: { key: string; lines: string[] } | null
  busy: Map<string, string>
  message: { text: string; tone: MessageTone } | null
  palette: PaletteState | null
}

export type SearchHandlers = {
  onQuery: (query: string) => void
  onKey: (key: Key) => boolean
}

/**
 * Identify a row across refreshes: a checkout's path plus the service name.
 */
export const rowKey = (row: ServiceRow): string =>
  `${row.service.project.path}#${row.service.name}`

/**
 * Whether the service currently owns its domain route, rather than only being
 * reachable on localhost.
 */
export const ownsDomain = (row: ServiceRow): boolean =>
  row.service.status === 'running' &&
  !!row.service.url &&
  row.service.url !== row.service.localUrl

/**
 * Marks a worktree's branch. Plain Unicode, since the usual git branch glyph
 * needs a patched font.
 */
const BRANCH_ICON = '⎇'

const SPINNER = ['◐', '◓', '◑', '◒']

const statusIcon = (
  frame: Frame,
  row: ServiceRow,
  busy: boolean,
): [string, StyleInput] => {
  const { theme } = frame
  if (busy) {
    frame.animate()
    return [
      SPINNER[Math.floor(frame.time / 120) % SPINNER.length],
      theme.warning,
    ]
  }
  switch (row.service.status) {
    case 'running':
      return ['●', theme.success]
    case 'error':
      return ['✖', theme.destructive]
    default:
      return ['○', theme.muted]
  }
}

/**
 * Draw the title and filter chips over the frame's top edge.
 */
const drawHeader = (frame: Frame, rect: Rect, state: ViewState) => {
  const { theme } = frame
  const chips: [string, string, boolean, boolean][] = [
    ['^W', 'workspace', state.filters.workspace, !state.filters.global],
    ['^P', 'project', state.filters.project, !state.filters.global],
    ['^G', 'global', state.filters.global, true],
  ]
  const chipText = ([key, label, on]: (typeof chips)[number]) =>
    ` ${key} ${on ? '◉' : '○'} ${label} `
  const chipsWidth = chips.reduce(
    (sum, chip) => sum + widthOf(chipText(chip)),
    0,
  )

  // The filter chips matter more than the title, so the title gives way.
  const chipsX = Math.max(rect.x + 1, rect.x + rect.columns - chipsWidth - 2)
  const titleRect = {
    x: rect.x + 2,
    y: rect.y,
    columns: Math.max(0, chipsX - rect.x - 3),
    rows: 1,
  }
  const x = text(
    frame,
    titleRect.x,
    rect.y,
    ' denvig services ',
    theme.primary,
    titleRect,
  )
  const where = state.branch
    ? `${state.projectSlug} (${state.branch})`
    : state.projectSlug
  const room = titleRect.x + titleRect.columns - x - 1
  if (room > 1) {
    const shown = `${truncate(where, room)} `
    text(frame, x, rect.y, shown, theme.muted, titleRect)
  }

  const chipsRect = { ...rect, columns: Math.max(0, rect.columns - 1) }
  let cx = chipsX
  for (const chip of chips) {
    const [, , on, applies] = chip
    const style = !applies ? theme.disabled : on ? theme.primary : theme.muted
    cx = text(frame, cx, rect.y, chipText(chip), style, chipsRect)
  }
}

/**
 * One line of the sidebar. Each project is a card: a top edge, a header
 * naming it, its rows and a bottom edge.
 */
export type SidebarLine =
  | { kind: 'top' | 'bottom'; card: number }
  | { kind: 'header'; card: number; text: string }
  | {
      kind: 'row'
      card: number
      index: number
      /**
       * Whether this is a worktree's copy of the service named by a row above
       * it, so only its branch needs showing.
       */
      nested: boolean
    }

/**
 * The project each row belongs to. Worktrees share their project's slug,
 * except in projects without a git remote, where slugs come from paths and the
 * row belongs with the project above. That takes the whole list, before a
 * search leaves rows out.
 */
export const projectNames = (
  rows: readonly ServiceRow[],
): Map<ServiceRow, string> => {
  const names = new Map<ServiceRow, string>()
  let previous: string | null = null
  for (const row of rows) {
    const { slug } = row.service.project
    const own: string = row.depth === 0 ? row.label : slug
    const inherits = row.depth === 1 && slug.startsWith('local:')
    previous = inherits ? (previous ?? own) : own
    names.set(row, previous)
  }
  return names
}

/**
 * Lay the rows out as sidebar cards. With a `title` every row goes in a single
 * card under it; without one each project gets its own card, and worktree rows
 * stay with their project. `projects` names the project of each row.
 */
export const sidebarLines = (
  rows: readonly ServiceRow[],
  title?: string,
  projects = projectNames(rows),
): SidebarLine[] => {
  const lines: SidebarLine[] = []
  let card = -1
  let group: string | null = null
  let parent: string | null = null
  for (const [index, row] of rows.entries()) {
    const next: string = title ?? projects.get(row) ?? row.label
    if (next !== group) {
      parent = null
      if (group !== null) lines.push({ kind: 'bottom', card })
      card++
      lines.push({ kind: 'top', card }, { kind: 'header', card, text: next })
      group = next
    }
    const { name } = row.service
    if (row.depth === 0) parent = name
    const nested = row.depth === 1 && name === parent
    lines.push({ kind: 'row', card, index, nested })
  }
  if (group !== null) lines.push({ kind: 'bottom', card })
  return lines
}

/**
 * Scroll just enough to keep the selected line in view, along with the edge
 * and header of its card when it's the first or last row there.
 */
export const scrollToLine = (
  lines: readonly SidebarLine[],
  selected: number,
  offset: number,
  height: number,
): number => {
  const first = lines[selected - 1]?.kind === 'header' ? selected - 2 : selected
  const last = lines[selected + 1]?.kind === 'bottom' ? selected + 1 : selected
  const shown = Math.min(Math.max(offset, last - height + 1), first)
  // In a very short terminal the selected row wins over its card's edges.
  const next = Math.max(shown, selected - height + 1)
  return Math.max(0, Math.min(next, lines.length - height))
}

/**
 * The host (and port) a running service is reached at, without the scheme.
 */
export const serviceHost = (row: ServiceRow): string | null => {
  if (row.service.status !== 'running' || !row.service.url) return null
  return row.service.url.replace(/^[a-z]+:\/\//, '').replace(/\/$/, '')
}

/**
 * The fills behind cards and behind the selected row. Until the terminal says
 * what its background is, or when it shows too few colours to tint it, `card`
 * is null and cards are outlined instead.
 */
const cardFills = (
  frame: Frame,
): { card: StyleInput | null; selected: StyleInput } => {
  const card = surfaceOf(frame.theme, frame.tint)
  if (typeof card?.bg !== 'string' || !card.bg.startsWith('#')) {
    return { card, selected: frame.theme.selection }
  }
  const raised = surfaceFor(card.bg)
  return {
    card,
    selected: typeof raised.bg === 'string' ? surfaceFor(raised.bg) : raised,
  }
}

const drawRow = (
  frame: Frame,
  rect: Rect,
  row: ServiceRow,
  { nested, selected, busy }: Record<'nested' | 'selected' | 'busy', boolean>,
) => {
  const { theme } = frame
  const fills = cardFills(frame)
  const under = selected ? fills.selected : (fills.card ?? {})
  const style = (role: StyleInput): StyleInput => mergeStyles(under, role)
  paint(frame, rect, under)

  const [icon, iconStyle] = statusIcon(frame, row, busy)
  const marker = selected ? '▌' : ' '
  let x = text(frame, rect.x, rect.y, marker, style(theme.primary), rect)
  if (nested) x = text(frame, x, rect.y, '  ', style({}), rect)
  x = text(frame, x, rect.y, `${icon} `, style(iconStyle), rect)

  const host = serviceHost(row)
  const hostWidth = host
    ? Math.min(widthOf(host), Math.floor(rect.columns / 2))
    : 0
  const right = rect.x + rect.columns - (host ? hostWidth + 1 : 0)
  const nameRect = { ...rect, columns: Math.max(0, right - 1 - rect.x) }

  const draw = (value: string, role: StyleInput) => {
    const room = nameRect.x + nameRect.columns - x
    if (room <= 0) return
    x = text(frame, x, rect.y, truncate(value, room), style(role), nameRect)
  }
  const strong = selected ? { bold: true } : {}
  if (!nested) draw(row.service.name, strong)
  if (row.depth === 1) {
    const branch = `${BRANCH_ICON} ${row.label}`
    draw(nested ? branch : ` ${branch}`, selected ? strong : theme.muted)
  } else if (row.sharedFrom) {
    draw(` shared · ${row.sharedFrom}`, theme.muted)
  }

  if (host) {
    const owned = ownsDomain(row)
    text(
      frame,
      right,
      rect.y,
      truncate(host, hostWidth),
      style(owned ? theme.info : theme.muted),
      rect,
    )
  }
}

/**
 * Draw one line of a card. Filled cards use half blocks for their edges, which
 * softens the corners and leaves a gap between one card and the next.
 */
const drawCardLine = (
  frame: Frame,
  rect: Rect,
  kind: SidebarLine['kind'],
  fill: StyleInput | null,
) => {
  if (fill && kind !== 'top' && kind !== 'bottom') {
    paint(frame, rect, fill)
    return
  }
  const middle = Math.max(0, rect.columns - 2)
  const line = (left: string, between: string, right: string) =>
    `${left}${between.repeat(middle)}${right}`
  const glyphs = fill
    ? { top: line('▗', '▄', '▖'), bottom: line('▝', '▀', '▘') }
    : { top: line('╭', '─', '╮'), bottom: line('╰', '─', '╯') }
  const drawn =
    kind === 'top' || kind === 'bottom' ? glyphs[kind] : line('│', ' ', '│')
  const style = fill ? { fg: fill.bg } : frame.theme.muted
  text(frame, rect.x, rect.y, drawn, style, rect)
}

const drawScrollbar = (
  frame: Frame,
  rect: Rect,
  offset: number,
  total: number,
) => {
  if (total <= rect.rows) return
  const { theme, glyphs } = frame
  const size = Math.max(1, Math.round((rect.rows * rect.rows) / total))
  const start = Math.round((offset / (total - rect.rows)) * (rect.rows - size))
  for (let line = 0; line < rect.rows; line++) {
    const inView = line >= start && line < start + size
    const glyph = inView ? glyphs.scrollThumb : glyphs.scrollTrack
    text(frame, rect.x, rect.y + line, glyph, theme.muted, rect)
  }
}

const emptyText = (state: ViewState): string => {
  if (!state.loaded) return 'Loading services…'
  if (state.error) return 'Failed to load services.'
  if (state.allRows.length > 0) return 'No services match.'
  return state.filters.global
    ? 'No global services configured.'
    : 'No services configured.'
}

/**
 * Draw the services as cards: one per project when several projects are
 * shown, otherwise a single one titled with what the filters show.
 */
const drawSidebar = (frame: Frame, rect: Rect, state: ViewState) => {
  if (rect.rows <= 0 || rect.columns <= 2) return
  const { theme } = frame
  const { card: fill } = cardFills(frame)
  const title = describeFilters(state.filters)
  const drawLabel = (lineRect: Rect, value: string, role: StyleInput) =>
    text(
      frame,
      lineRect.x + 2,
      lineRect.y,
      truncate(value, Math.max(0, lineRect.columns - 4)),
      mergeStyles(fill ?? {}, role),
      lineRect,
    )

  if (state.rows.length === 0) {
    const kinds = ['top', 'header', 'row', 'bottom'] as const
    for (const [index, kind] of kinds.slice(0, rect.rows).entries()) {
      const lineRect = { ...rect, y: rect.y + index, rows: 1 }
      drawCardLine(frame, lineRect, kind, fill)
      if (kind === 'header') drawLabel(lineRect, title, theme.heading)
      if (kind === 'row') drawLabel(lineRect, emptyText(state), theme.muted)
    }
    return
  }

  const multiple = !state.filters.project && !state.filters.global
  const lines = sidebarLines(
    state.rows,
    multiple ? undefined : title,
    projectNames(state.allRows),
  )
  const selectedLine = lines.findIndex(
    (line) => line.kind === 'row' && line.index === state.selectedIndex,
  )
  const selectedCard = lines[selectedLine]?.card
  state.offset = scrollToLine(lines, selectedLine, state.offset, rect.rows)

  const visible = lines.slice(state.offset, state.offset + rect.rows)
  for (const [index, line] of visible.entries()) {
    const lineRect = { ...rect, y: rect.y + index, rows: 1 }
    drawCardLine(frame, lineRect, line.kind, fill)
    if (line.kind === 'header') {
      const current = line.card === selectedCard
      drawLabel(lineRect, line.text, current ? theme.primary : theme.heading)
    }
    if (line.kind === 'row') {
      const row = state.rows[line.index]
      drawRow(
        frame,
        { ...lineRect, x: rect.x + 1, columns: rect.columns - 2 },
        row,
        {
          nested: line.nested,
          selected: line.index === state.selectedIndex,
          busy: state.busy.has(rowKey(row)),
        },
      )
    }
  }
  const scrollRect = { ...rect, x: rect.x + rect.columns, columns: 1 }
  drawScrollbar(frame, scrollRect, state.offset, lines.length)
}

/**
 * Draw the search above the cards: a field while typing, otherwise what the
 * list is narrowed to, so it's clear why services are missing.
 */
const drawSearch = (
  frame: Frame,
  rect: Rect,
  state: ViewState,
  handlers: SearchHandlers,
) => {
  const { search } = state
  if (!search) return
  const { theme } = frame
  const count = `${state.rows.length}/${state.allRows.length}`
  const countX = rect.x + rect.columns - widthOf(count) - 1
  text(frame, countX, rect.y, count, theme.muted, rect)
  const x = text(frame, rect.x + 1, rect.y, '/ ', theme.primary, rect)
  const field = { ...rect, x, columns: Math.max(0, countX - x - 1), rows: 1 }
  if (!search.typing) {
    text(frame, x, rect.y, truncate(search.query, field.columns), {}, field)
    return
  }
  Input.Root(
    frame,
    {
      id: 'services-search',
      label: 'Search services',
      value: search.query,
      placeholder: 'Search services…',
      autoFocus: true,
      onValueChange: handlers.onQuery,
      onKey: handlers.onKey,
    },
    (input) => Input.Field(input, field),
  )
}

type Field = [label: string, value: string, style?: StyleInput]

const drawFields = (
  frame: Frame,
  rect: Rect,
  y: number,
  fields: Field[],
): number => {
  const labelWidth = Math.max(...fields.map(([label]) => widthOf(label))) + 2
  for (const [label, value, style] of fields) {
    if (y >= rect.y + rect.rows) break
    text(frame, rect.x + 1, y, label, frame.theme.muted, rect)
    text(
      frame,
      rect.x + 1 + labelWidth,
      y,
      truncate(value, Math.max(0, rect.columns - labelWidth - 2)),
      style ?? {},
      rect,
    )
    y++
  }
  return y
}

const statusText = (row: ServiceRow, busyVerb: string | undefined) => {
  if (busyVerb) return `${busyVerb}…`
  const { status, pid, lastExitCode } = row.service
  if (status === 'running') return pid ? `running (pid ${pid})` : 'running'
  if (status === 'error') {
    return lastExitCode !== null ? `error (exit ${lastExitCode})` : 'error'
  }
  return 'stopped'
}

const drawDetail = (frame: Frame, inner: Rect, state: ViewState) => {
  const { theme } = frame
  const row = state.rows[state.selectedIndex]
  if (inner.rows <= 0 || inner.columns <= 0) return
  // The first line lines up with the first card's header.
  const titleY = inner.y + 1
  if (!row) {
    if (state.loaded) {
      const none = 'No service selected.'
      text(frame, inner.x + 1, titleY, none, theme.muted, inner)
    }
    return
  }

  const { service } = row
  const key = rowKey(row)
  const busyVerb = state.busy.get(key)
  const running = service.status !== 'stopped'
  const [icon, iconStyle] = statusIcon(frame, row, !!busyVerb)
  const statusStyle =
    service.status === 'running'
      ? theme.success
      : service.status === 'error'
        ? theme.destructive
        : theme.muted

  const fields: Field[] = [
    [
      'Status',
      `${icon} ${statusText(row, busyVerb)}`,
      busyVerb ? iconStyle : statusStyle,
    ],
    [
      'Project',
      row.depth === 1
        ? `${service.project.slug} (${row.label})`
        : service.project.slug,
    ],
  ]
  if (row.sharedFrom) {
    fields.push([
      'Shared',
      `runs from the ${row.sharedFrom} checkout`,
      theme.muted,
    ])
  }
  if (running) {
    if (service.url) {
      fields.push(['URL', service.url, { ...theme.link, link: service.url }])
    }
    if (service.localUrl && service.localUrl !== service.url) {
      fields.push(['Local', service.localUrl])
    }
    if (ownsDomain(row)) {
      fields.push(['Domain', 'routed to this checkout', theme.primary])
    }
  } else {
    if (service.port !== null) fields.push(['Port', String(service.port)])
    if (service.configPort !== null && service.configPort !== service.port) {
      fields.push(['Config port', String(service.configPort)])
    }
  }
  fields.push(['Command', service.command])
  if (!running) {
    fields.push(['Cwd', service.cwd])
    if (service.envFiles.length > 0) {
      fields.push(['Env files', service.envFiles.join(', ')])
    }
    if (service.lastExitCode !== null && service.lastExitCode !== 0) {
      fields.push([
        'Last exit',
        String(service.lastExitCode),
        theme.destructive,
      ])
    }
    fields.push(['Logs', service.logPath])
  }

  const name = truncate(service.name, Math.max(0, inner.columns - 2))
  text(frame, inner.x + 1, titleY, name, theme.heading, inner)
  let y = drawFields(frame, inner, titleY + 2, fields)

  if (!running) {
    if (y + 1 < inner.y + inner.rows) {
      text(
        frame,
        inner.x + 1,
        y + 1,
        'Press space to start this service.',
        theme.muted,
        inner,
      )
    }
    return
  }

  // Log stream below the fields.
  y++
  if (y >= inner.y + inner.rows) return
  const rule = `logs ${'─'.repeat(Math.max(0, inner.columns - 7))}`
  text(frame, inner.x + 1, y, rule, theme.muted, inner)
  y++
  const logRect = {
    x: inner.x,
    y,
    columns: inner.columns,
    rows: inner.y + inner.rows - y,
  }
  if (logRect.rows <= 0) return
  const logs = state.logs?.key === key ? state.logs.lines : null
  if (!logs) {
    text(frame, logRect.x + 1, logRect.y, 'Loading logs…', theme.muted, logRect)
    return
  }
  if (logs.length === 0) {
    text(
      frame,
      logRect.x + 1,
      logRect.y,
      'No log output yet.',
      theme.muted,
      logRect,
    )
    return
  }
  const visible = logs.slice(-logRect.rows)
  for (const [index, line] of visible.entries()) {
    text(
      frame,
      logRect.x + 1,
      logRect.y + index,
      truncate(line, Math.max(0, logRect.columns - 2)),
      {},
      logRect,
    )
  }
}

/**
 * Draw the last message over the frame's bottom edge.
 */
const drawMessage = (frame: Frame, rect: Rect, state: ViewState) => {
  const { theme } = frame
  const message = state.error
    ? { text: state.error, tone: 'error' as const }
    : state.message
  if (!message) return
  const style =
    message.tone === 'error'
      ? theme.destructive
      : message.tone === 'success'
        ? theme.success
        : theme.info
  text(
    frame,
    rect.x + 2,
    rect.y,
    ` ${truncate(message.text, Math.max(0, rect.columns - 6))} `,
    style,
    rect,
  )
}

/**
 * Draw the whole services screen: a frame holding the sidebar of service cards
 * and the selected service's detail, with the key help below it.
 */
export const drawServices = (
  frame: Frame,
  state: ViewState,
  help: readonly KeyHelpEntry[],
  searchHandlers: SearchHandlers,
) => {
  const [outer, footer] = split(frame.rect, 'rows', [-1, 1])
  const inner = drawBox(frame.cells, outer, {
    border: 'rounded',
    style: frame.styles.style(frame.theme.muted),
  })
  drawHeader(frame, outer, state)
  const [sidebar, detail] = split(
    { ...inner, x: inner.x + 1, columns: Math.max(0, inner.columns - 2) },
    'columns',
    [{ percent: 38, min: 28, max: 56 }, { grow: 1 }],
    2,
  )
  drawSearch(frame, { ...sidebar, rows: 1 }, state, searchHandlers)
  const searchRows = state.search ? 1 : 0
  drawSidebar(
    frame,
    {
      ...sidebar,
      y: sidebar.y + searchRows,
      rows: sidebar.rows - searchRows,
    },
    state,
  )
  drawDetail(frame, detail, state)
  drawMessage(frame, { ...outer, y: outer.y + outer.rows - 1, rows: 1 }, state)
  const helpRect = { ...footer, x: footer.x + 1, columns: footer.columns - 1 }
  drawHelp(frame, helpRect, help)
}
