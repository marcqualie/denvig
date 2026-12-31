import {
  Dialog,
  type Frame,
  Input,
  type Key,
  matchesShortcut,
  mergeStyles,
  paint,
  type Rect,
  type StyleInput,
  surfaceOf,
  text,
  truncate,
  widthOf,
} from 'tui'

import type { PaletteCommand } from './commands.ts'
import type { ServiceCheckout, ServiceDomain } from './types.ts'

const MAX_WIDTH = 68

/**
 * The open command palette. It belongs to one service, whichever row the list
 * has selected after a refresh.
 */
export type PaletteState = {
  key: string
  /**
   * `commands` lists what can be done; `domain` asks for a domain to assign.
   */
  mode: 'commands' | 'domain'
  query: string
  highlighted: string | null
  domains: ServiceDomain[] | null
  checkout: ServiceCheckout | null
  error: string | null
}

export type PaletteHandlers = {
  onQuery: (query: string) => void
  onMove: (step: number) => void
  onSubmit: () => void
  onBack: () => void
}

type PaletteLine =
  | { kind: 'group'; label: string }
  | { kind: 'command'; command: PaletteCommand }
  | { kind: 'gap' }

const paletteLines = (commands: readonly PaletteCommand[]): PaletteLine[] => {
  const lines: PaletteLine[] = []
  let group: string | null = null
  for (const command of commands) {
    if (command.group !== group) {
      if (group !== null) lines.push({ kind: 'gap' })
      lines.push({ kind: 'group', label: command.group })
      group = command.group
    }
    lines.push({ kind: 'command', command })
  }
  return lines
}

const handleKey = (key: Key, handlers: PaletteHandlers): boolean => {
  if (key.name === 'escape') handlers.onBack()
  else if (key.name === 'enter') handlers.onSubmit()
  else if (key.name === 'up' || matchesShortcut(key, 'shift+tab')) {
    handlers.onMove(-1)
  } else if (key.name === 'down' || key.name === 'tab') handlers.onMove(1)
  else return false
  return true
}

/**
 * Cut text at its start to fit, keeping the end.
 */
const truncateStart = (value: string, columns: number): string => {
  if (widthOf(value) <= columns) return value
  const kept = [...value]
  while (kept.length > 0 && widthOf(kept.join('')) >= columns) kept.shift()
  return `…${kept.join('')}`
}

const drawCommand = (
  frame: Frame,
  rect: Rect,
  command: PaletteCommand,
  highlighted: boolean,
  under: StyleInput,
) => {
  const { theme } = frame
  const style = (role: StyleInput): StyleInput =>
    highlighted
      ? mergeStyles(under, { ...theme.highlight, dim: false })
      : mergeStyles(under, role)
  if (highlighted) paint(frame, rect, style({}))
  const hintRoom = Math.floor(rect.columns / 2)
  const fit = command.keepHintEnd ? truncateStart : truncate
  const hint = fit(command.hint, hintRoom)
  const hintX = rect.x + rect.columns - widthOf(hint) - 1
  const label = truncate(command.label, Math.max(0, hintX - rect.x - 2))
  text(frame, rect.x + 1, rect.y, label, style({}), rect)
  text(frame, hintX, rect.y, hint, style(theme.muted), rect)
}

/**
 * Draw the command palette over the screen: a search field above the matching
 * commands, or a field for the domain to assign.
 */
export const drawPalette = (
  frame: Frame,
  palette: PaletteState,
  title: string,
  commands: readonly PaletteCommand[],
  handlers: PaletteHandlers,
) => {
  const { theme } = frame
  const under = surfaceOf(theme, frame.tint) ?? {}
  const entering = palette.mode === 'domain'
  const lines = entering ? [] : paletteLines(commands)

  const columns = Math.min(MAX_WIDTH, frame.rect.columns - 4)
  // Two borders, the field and the rule below it.
  const rows = Math.min(4 + Math.max(1, lines.length), frame.rect.rows - 2)
  if (columns < 10 || rows < 5) return
  const rect = {
    x: frame.rect.x + Math.floor((frame.rect.columns - columns) / 2),
    // Fixed, so the field stays put as the list below it shrinks.
    y:
      frame.rect.y +
      Math.min(Math.floor(frame.rect.rows / 6), frame.rect.rows - rows - 1),
    columns,
    rows,
  }

  Dialog.Root(
    frame,
    {
      id: 'palette',
      label: 'Commands',
      title: ` ${truncate(title, columns - 6)} `,
      open: true,
      style: under,
      keys: (key) => handleKey(key, handlers),
    },
    (root) =>
      Dialog.Content(root, rect, (content) => {
        const inner = content.rect
        const line = (y: number): Rect => ({
          x: inner.x + 1,
          y: inner.y + y,
          columns: inner.columns - 2,
          rows: 1,
        })
        const field = line(0)
        const prompt = mergeStyles(under, theme.primary)
        text(frame, field.x + 1, field.y, '› ', prompt, field)
        Input.Root(
          frame,
          {
            id: 'palette-query',
            label: entering ? 'Domain' : 'Search commands',
            value: palette.query,
            placeholder: entering ? 'app.localhost' : 'Search commands…',
            style: under,
            onValueChange: handlers.onQuery,
          },
          (input) =>
            Input.Field(input, {
              ...field,
              x: field.x + 3,
              columns: field.columns - 4,
            }),
        )
        const muted = mergeStyles(under, theme.muted)
        const rule = line(1)
        text(frame, rule.x, rule.y, '─'.repeat(rule.columns), muted, rule)

        const height = inner.rows - 2
        const note = palette.error
          ? palette.error
          : entering
            ? 'Enter to assign · Esc to go back'
            : lines.length === 0
              ? 'No matching commands.'
              : null
        if (note) {
          const role = palette.error ? theme.destructive : theme.muted
          const noteRect = line(2)
          const shown = truncate(note, noteRect.columns - 2)
          const style = mergeStyles(under, role)
          text(frame, noteRect.x + 1, noteRect.y, shown, style, noteRect)
          return
        }

        const at = lines.findIndex(
          (entry) =>
            entry.kind === 'command' &&
            entry.command.id === palette.highlighted,
        )
        const offset = Math.max(0, at - height + 1)
        const visible = lines.slice(offset, offset + height)
        const below = lines
          .slice(offset + height)
          .filter(({ kind }) => kind === 'command').length
        if (below > 0) {
          const more = ` ↓ ${below} more `
          const moreX = rule.x + rule.columns - widthOf(more) - 1
          text(frame, moreX, rule.y, more, muted, rule)
        }
        for (const [index, entry] of visible.entries()) {
          const lineRect = line(index + 2)
          if (entry.kind === 'group') {
            text(
              frame,
              lineRect.x + 1,
              lineRect.y,
              entry.label,
              muted,
              lineRect,
            )
          } else if (entry.kind === 'command') {
            const highlighted = entry.command.id === palette.highlighted
            drawCommand(frame, lineRect, entry.command, highlighted, under)
          }
        }
      }),
  )
}
