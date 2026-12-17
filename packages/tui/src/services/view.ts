import {
  drawBox,
  drawHelp,
  type Frame,
  type KeyHelpEntry,
  mergeStyles,
  paint,
  type Rect,
  type StyleInput,
  split,
  text,
  truncate,
  widthOf,
} from 'tui'

import { describeFilters } from './filters.ts'

import type { ServiceRow } from '@denvig/sdk'
import type { ServiceFilters } from './types.ts'

export type MessageTone = 'info' | 'success' | 'error'

/**
 * Everything the view draws from. The controller owns and mutates it.
 */
export type ViewState = {
  projectSlug: string
  branch?: string
  filters: ServiceFilters
  rows: ServiceRow[]
  loaded: boolean
  error: string | null
  selectedIndex: number
  offset: number
  logs: { key: string; lines: string[] } | null
  busy: Map<string, string>
  message: { text: string; tone: MessageTone } | null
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

const drawHeader = (frame: Frame, rect: Rect, state: ViewState) => {
  const { theme } = frame
  const chips: [string, string, boolean, boolean][] = [
    ['^W', 'workspace', state.filters.workspace, !state.filters.global],
    ['^P', 'project', state.filters.project, !state.filters.global],
    ['^G', 'global', state.filters.global, true],
  ]
  const chipText = ([key, label, on]: (typeof chips)[number]) =>
    `${key} ${on ? '◉' : '○'} ${label}`
  const chipsWidth = chips.reduce(
    (sum, chip) => sum + widthOf(chipText(chip)) + 2,
    0,
  )

  // The filter chips matter more than the title, so the title gives way.
  const titleRect = {
    ...rect,
    columns: Math.max(0, rect.columns - chipsWidth - 1),
  }
  const x = text(
    frame,
    rect.x + 1,
    rect.y,
    'denvig services',
    theme.primary,
    titleRect,
  )
  const where = state.branch
    ? `${state.projectSlug} (${state.branch})`
    : state.projectSlug
  const room = titleRect.x + titleRect.columns - x - 2
  if (room > 0) {
    text(frame, x + 2, rect.y, truncate(where, room), theme.muted, titleRect)
  }

  let cx = Math.max(rect.x, rect.x + rect.columns - chipsWidth)
  for (const chip of chips) {
    const [, , on, applies] = chip
    const style = !applies ? theme.disabled : on ? theme.active : theme.muted
    cx = text(frame, cx, rect.y, chipText(chip), style, rect) + 2
  }
}

const drawList = (frame: Frame, rect: Rect, state: ViewState) => {
  const { theme } = frame
  const title = ` ${describeFilters(state.filters)} (${state.rows.length}) `
  const inner = drawBox(frame.cells, rect, {
    border: 'rounded',
    style: frame.styles.style(theme.border),
    title,
    titleStyle: frame.styles.style(theme.heading),
  })
  if (inner.rows <= 0 || inner.columns <= 0) return

  if (state.rows.length === 0) {
    const empty = !state.loaded
      ? 'Loading services…'
      : state.error
        ? 'Failed to load services.'
        : state.filters.global
          ? 'No global services configured.'
          : 'No services configured.'
    text(frame, inner.x + 1, inner.y, empty, theme.muted, inner)
    return
  }

  // Keep the selection in view.
  if (state.selectedIndex < state.offset) state.offset = state.selectedIndex
  if (state.selectedIndex >= state.offset + inner.rows) {
    state.offset = state.selectedIndex - inner.rows + 1
  }
  state.offset = Math.max(
    0,
    Math.min(state.offset, state.rows.length - inner.rows),
  )

  const showProject = !state.filters.project && !state.filters.global
  for (let line = 0; line < inner.rows; line++) {
    const index = state.offset + line
    const row = state.rows[index]
    if (!row) break
    const y = inner.y + line
    const selected = index === state.selectedIndex
    const lineRect = { x: inner.x, y, columns: inner.columns, rows: 1 }
    const style = (role: StyleInput): StyleInput =>
      selected ? mergeStyles(theme.selection, role) : role
    if (selected) paint(frame, lineRect, theme.selection)

    const busy = state.busy.has(rowKey(row))
    const [icon, iconStyle] = statusIcon(frame, row, busy)
    const indent = row.depth === 1 ? '  ↳ ' : ' '
    let x = text(frame, inner.x, y, indent, style({}), lineRect)
    x = text(frame, x, y, `${icon} `, style(iconStyle), lineRect)

    const label = row.sharedFrom
      ? `shared · ${row.sharedFrom}`
      : row.depth === 1 || showProject
        ? row.label
        : ''
    const marker = ownsDomain(row) ? ' ◆' : ''
    const labelWidth = label
      ? Math.min(widthOf(label), Math.floor(inner.columns / 2))
      : 0
    const nameRoom = inner.x + inner.columns - x - labelWidth - 2
    const name = truncate(
      row.service.name,
      Math.max(0, nameRoom - widthOf(marker)),
    )
    x = text(frame, x, y, name, style(selected ? { bold: true } : {}), lineRect)
    if (marker) text(frame, x, y, marker, style(theme.primary), lineRect)
    if (label) {
      const shown = truncate(label, labelWidth)
      text(
        frame,
        inner.x + inner.columns - widthOf(shown) - 1,
        y,
        shown,
        style(theme.muted),
        lineRect,
      )
    }
  }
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

const drawDetail = (frame: Frame, rect: Rect, state: ViewState) => {
  const { theme } = frame
  const row = state.rows[state.selectedIndex]
  const inner = drawBox(frame.cells, rect, {
    border: 'rounded',
    style: frame.styles.style(theme.border),
    title: row ? ` ${row.service.name} ` : ' Service ',
    titleStyle: frame.styles.style(theme.heading),
  })
  if (inner.rows <= 0 || inner.columns <= 0) return
  if (!row) {
    text(
      frame,
      inner.x + 1,
      inner.y,
      'No service selected.',
      theme.muted,
      inner,
    )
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
      fields.push(['Domain', '◆ routed to this checkout', theme.primary])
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

  let y = drawFields(frame, inner, inner.y, fields)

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
  const rule = `── logs ${'─'.repeat(Math.max(0, inner.columns - 9))}`
  text(frame, inner.x, y, rule, theme.muted, inner)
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
    rect.x + 1,
    rect.y,
    truncate(message.text, rect.columns - 2),
    style,
    rect,
  )
}

/**
 * Draw the whole services screen: header, list, detail pane, message line and
 * key help.
 */
export const drawServices = (
  frame: Frame,
  state: ViewState,
  help: readonly KeyHelpEntry[],
) => {
  const [header, body, message, footer] = split(
    frame.rect,
    'rows',
    [1, -1, 1, 1],
  )
  drawHeader(frame, header, state)
  const [list, detail] = split(body, 'columns', [
    { percent: 38, min: 28, max: 56 },
    { grow: 1 },
  ])
  drawList(frame, list, state)
  drawDetail(frame, detail, state)
  drawMessage(frame, message, state)
  drawHelp(
    frame,
    { ...footer, x: footer.x + 1, columns: footer.columns - 1 },
    help,
  )
}
