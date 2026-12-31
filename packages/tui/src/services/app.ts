import { format } from 'node:util'
import { type AppOptions, createKeymap, type Frame, runApp } from 'tui'

import { copyText } from '../lib/clipboard.ts'
import { openUrl } from '../lib/open.ts'
import {
  type CommandEffect,
  filterCommands,
  type PaletteCommand,
  parseDomain,
  serviceCommands,
} from './commands.ts'
import { DEFAULT_FILTERS } from './filters.ts'
import {
  drawPalette,
  type PaletteHandlers,
  type PaletteState,
} from './palette.ts'
import {
  drawServices,
  type MessageTone,
  rowKey,
  type ViewState,
} from './view.ts'

import type { ServiceRow } from '@denvig/sdk'
import type { ServiceFilters, ServicesTuiOptions } from './types.ts'

const LOG_LINES = 500
const PAGE_SIZE = 10

const keymap = createKeymap([
  { keys: ['up', 'k'], action: 'up' },
  { keys: ['down', 'j'], action: 'down' },
  { keys: 'pageup', action: 'pageUp' },
  { keys: 'pagedown', action: 'pageDown' },
  { keys: 'home', action: 'first' },
  { keys: 'end', action: 'last' },
  { keys: 'space', action: 'toggle', description: 'start/stop' },
  { keys: 'r', action: 'restart', description: 'restart' },
  { keys: 'a', action: 'activate', description: 'activate' },
  { keys: 'o', action: 'open', description: 'open' },
  { keys: '.', action: 'palette', description: 'commands' },
  // The filters' keys are shown with their state in the header.
  { keys: 'ctrl+w', action: 'workspace' },
  { keys: 'ctrl+p', action: 'project' },
  { keys: 'ctrl+g', action: 'global' },
  { keys: 'q', action: 'quit', description: 'quit' },
  { keys: 'escape', action: 'quit' },
])

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

const displayName = (row: ServiceRow): string =>
  row.depth === 1 ? `${row.service.name} (${row.label})` : row.service.name

/**
 * Build the services TUI: the app options to run plus the controller that
 * loads data and runs actions. Split from {@link runServicesTui} so tests can
 * drive it with `createTestApp`.
 */
export const createServicesApp = (options: ServicesTuiOptions) => {
  const { source } = options
  const state: ViewState = {
    projectSlug: options.projectSlug,
    branch: options.branch,
    filters: { ...DEFAULT_FILTERS, ...options.filters },
    rows: [],
    loaded: false,
    error: null,
    selectedIndex: 0,
    offset: 0,
    logs: null,
    busy: new Map(),
    message: null,
    palette: null,
  }

  let redraw = () => {}
  let quit = () => {}
  let lastFrame: Frame | null = null
  let disposed = false
  const timers: ReturnType<typeof setInterval>[] = []

  const selectedRow = (): ServiceRow | undefined =>
    state.rows[state.selectedIndex]

  const paletteRow = (): ServiceRow | undefined =>
    state.rows.find((row) => rowKey(row) === state.palette?.key)

  const setMessage = (text: string, tone: MessageTone) => {
    state.message = { text, tone }
    redraw()
  }

  let listGeneration = 0
  let listInFlight = false

  /**
   * Reload the service list, keeping the selection on the same service when
   * it is still listed. A refresh started by a filter change supersedes any
   * in-flight one.
   */
  const refreshList = async (): Promise<void> => {
    const generation = ++listGeneration
    listInFlight = true
    const previous = selectedRow()
    try {
      const rows = await source.list(state.filters)
      if (disposed || generation !== listGeneration) return
      state.rows = rows
      state.error = null
      if (!paletteRow()) state.palette = null
      const previousKey = previous ? rowKey(previous) : null
      const kept = previousKey
        ? rows.findIndex((row) => rowKey(row) === previousKey)
        : -1
      state.selectedIndex =
        kept >= 0
          ? kept
          : Math.max(0, Math.min(state.selectedIndex, rows.length - 1))
    } catch (error) {
      if (disposed || generation !== listGeneration) return
      state.error = errorMessage(error)
    } finally {
      if (generation === listGeneration) {
        listInFlight = false
        state.loaded = true
      }
    }
    redraw()
    await refreshLogs()
  }

  let logsInFlight = false

  /**
   * Reload the selected service's log tail. Stopped services show their info
   * instead, so their logs aren't read.
   */
  const refreshLogs = async (): Promise<void> => {
    const row = selectedRow()
    if (!row || row.service.status === 'stopped') {
      if (state.logs) {
        state.logs = null
        redraw()
      }
      return
    }
    if (logsInFlight) return
    logsInFlight = true
    const key = rowKey(row)
    try {
      const lines = await source.logs(row, LOG_LINES)
      if (disposed) return
      const current = selectedRow()
      if (current && rowKey(current) === key) {
        const before = state.logs
        const changed =
          before?.key !== key ||
          before.lines.length !== lines.length ||
          before.lines.at(-1) !== lines.at(-1)
        state.logs = { key, lines }
        if (changed) redraw()
      }
    } catch {
      // A missing or unreadable log file shows as no output.
    } finally {
      logsInFlight = false
    }
    // The selection moved while reading: load the new service's logs.
    const current = selectedRow()
    if (!disposed && current && rowKey(current) !== key) {
      await refreshLogs()
    }
  }

  const select = (index: number) => {
    if (state.rows.length === 0) return
    const next = Math.max(0, Math.min(index, state.rows.length - 1))
    if (next === state.selectedIndex) return
    state.selectedIndex = next
    void refreshLogs()
  }

  const toggleFilter = (filter: keyof ServiceFilters) => {
    state.filters = { ...state.filters, [filter]: !state.filters[filter] }
    // Narrowing to workspace or project while global is on means the user
    // wants project services back.
    if (filter !== 'global' && state.filters.global) {
      state.filters.global = false
    }
    state.rows = []
    state.palette = null
    state.loaded = false
    state.error = null
    state.selectedIndex = 0
    state.offset = 0
    state.logs = null
    void refreshList()
  }

  const runTask = async (
    row: ServiceRow,
    verb: string,
    task: () => Promise<string>,
  ) => {
    const key = rowKey(row)
    const name = displayName(row)
    if (state.busy.has(key)) return
    state.busy.set(key, verb)
    setMessage(`${verb} ${name}…`, 'info')
    try {
      const result = await task()
      if (!disposed) setMessage(result, 'success')
    } catch (error) {
      if (!disposed) setMessage(`${name}: ${errorMessage(error)}`, 'error')
    } finally {
      state.busy.delete(key)
    }
    if (!disposed) await refreshList()
  }

  const openService = async (row: ServiceRow) => {
    const { name, status, url } = row.service
    if (status !== 'running') {
      setMessage(`${name} is not running. Press space to start it.`, 'info')
      return
    }
    if (!url) {
      setMessage(`${name} has no URL to open.`, 'info')
      return
    }
    try {
      await (options.openUrl ?? openUrl)(url)
      if (!disposed) setMessage(`Opened ${url}`, 'success')
    } catch (error) {
      if (!disposed) setMessage(errorMessage(error), 'error')
    }
  }

  const copyValue = async (what: string, value: string) => {
    try {
      const copy = options.copyText ?? copyText
      await copy(value, (text) => lastFrame?.copy(text))
      if (!disposed) setMessage(`Copied ${what}`, 'success')
    } catch (error) {
      if (!disposed) {
        setMessage(`Could not copy ${what}: ${errorMessage(error)}`, 'error')
      }
    }
  }

  const runEffect = (row: ServiceRow, effect: CommandEffect) => {
    switch (effect.type) {
      case 'start':
        return runTask(row, 'Starting', () =>
          source.start(row, { domains: effect.domains }),
        )
      case 'stop':
        return runTask(row, 'Stopping', () => source.stop(row))
      case 'restart':
        return runTask(row, 'Restarting', () => source.restart(row))
      case 'activate':
        return runTask(row, 'Activating', () => source.activate(row))
      case 'open':
        return openService(row)
      case 'assign':
        return runTask(row, 'Assigning', () =>
          source.assign(row, effect.domain),
        )
      case 'unassign':
        return runTask(row, 'Unassigning', () =>
          source.unassign(row, effect.domain),
        )
      case 'copy':
        return copyValue(effect.what, effect.value)
      case 'enterDomain':
        if (state.palette) {
          state.palette.mode = 'domain'
          state.palette.query = ''
        }
    }
  }

  const openPalette = async (row: ServiceRow) => {
    const palette: PaletteState = {
      key: rowKey(row),
      mode: 'commands',
      query: '',
      highlighted: null,
      domains: null,
      checkout: null,
      error: null,
    }
    state.palette = palette
    // The actions are usable straight away; the rest joins them once read.
    const load = async (what: string, read: () => Promise<void>) => {
      try {
        await read()
      } catch (error) {
        if (disposed || state.palette !== palette) return
        setMessage(`Could not load ${what}: ${errorMessage(error)}`, 'error')
      }
      if (!disposed && state.palette === palette) redraw()
    }
    await Promise.all([
      load('domains', async () => {
        palette.domains = await source.domains(row)
      }),
      load('project paths', async () => {
        palette.checkout = await source.checkout(row)
      }),
    ])
  }

  /**
   * The palette's matching commands, with the highlight moved to the first
   * one when what it was on is gone.
   */
  const paletteCommands = (): PaletteCommand[] => {
    const { palette } = state
    const row = paletteRow()
    if (!palette || !row) return []
    const commands = filterCommands(
      serviceCommands(row, palette.domains, palette.checkout),
      palette.query,
    )
    if (!commands.some(({ id }) => id === palette.highlighted)) {
      palette.highlighted = commands[0]?.id ?? null
    }
    return commands
  }

  const submitDomain = (row: ServiceRow, palette: PaletteState) => {
    const domain = parseDomain(palette.query)
    if (!domain) {
      palette.error = 'Enter a domain like app.localhost'
      return
    }
    state.palette = null
    void runEffect(
      row,
      row.service.status === 'stopped'
        ? { type: 'start', domains: [domain] }
        : { type: 'assign', domain },
    )
  }

  const paletteHandlers: PaletteHandlers = {
    onQuery: (query) => {
      if (!state.palette) return
      state.palette.query = query
      state.palette.error = null
      // Typing starts again from the best match.
      state.palette.highlighted = null
    },
    onMove: (step) => {
      const { palette } = state
      if (palette?.mode !== 'commands') return
      const commands = paletteCommands()
      if (commands.length === 0) return
      const at = commands.findIndex(({ id }) => id === palette.highlighted)
      const next = (at + step + commands.length) % commands.length
      palette.highlighted = commands[next].id
    },
    onSubmit: () => {
      const { palette } = state
      const row = paletteRow()
      if (!palette || !row) return
      if (palette.mode === 'domain') {
        submitDomain(row, palette)
        return
      }
      const command = paletteCommands().find(
        ({ id }) => id === palette.highlighted,
      )
      if (!command) return
      if (command.effect.type !== 'enterDomain') state.palette = null
      void runEffect(row, command.effect)
    },
    onBack: () => {
      if (state.palette?.mode === 'domain') {
        state.palette.mode = 'commands'
        state.palette.query = ''
        state.palette.error = null
      } else {
        state.palette = null
      }
    },
  }

  const handleAction = (action: string | null): boolean => {
    const row = selectedRow()
    switch (action) {
      case 'up':
        select(state.selectedIndex - 1)
        return true
      case 'down':
        select(state.selectedIndex + 1)
        return true
      case 'pageUp':
        select(state.selectedIndex - PAGE_SIZE)
        return true
      case 'pageDown':
        select(state.selectedIndex + PAGE_SIZE)
        return true
      case 'first':
        select(0)
        return true
      case 'last':
        select(state.rows.length - 1)
        return true
      case 'workspace':
        toggleFilter('workspace')
        return true
      case 'project':
        toggleFilter('project')
        return true
      case 'global':
        toggleFilter('global')
        return true
      case 'toggle':
        if (row) {
          const type = row.service.status === 'stopped' ? 'start' : 'stop'
          void runEffect(row, { type })
        }
        return true
      case 'restart':
        if (row?.service.status === 'stopped') {
          setMessage(
            `${row.service.name} is not running. Press space to start it.`,
            'info',
          )
        } else if (row) {
          void runEffect(row, { type: 'restart' })
        }
        return true
      case 'activate':
        if (row) void runEffect(row, { type: 'activate' })
        return true
      case 'open':
        if (row) void openService(row)
        return true
      case 'palette':
        if (row) void openPalette(row)
        return true
      case 'quit':
        quit()
        return true
      default:
        return false
    }
  }

  const app: AppOptions = {
    view: (frame) => {
      lastFrame = frame
      drawServices(frame, state, keymap.help())
      const row = paletteRow()
      if (state.palette && row) {
        const commands = paletteCommands()
        const title = displayName(row)
        drawPalette(frame, state.palette, title, commands, paletteHandlers)
      }
    },
    keys: (key) => !state.palette && handleAction(keymap.handle(key)),
  }

  return {
    app,
    state,
    refresh: refreshList,
    /**
     * Show a line of text in the message area, eg. output a library logged
     * while the TUI owned the terminal.
     */
    notify: (text: string, tone: MessageTone = 'info') =>
      setMessage(text, tone),
    /**
     * Load the first list and start polling for status and log changes.
     */
    start: (handle: { redraw: () => void; quit: () => void }) => {
      redraw = handle.redraw
      quit = handle.quit
      const listInterval = options.listInterval ?? 3000
      const logInterval = options.logInterval ?? 1000
      timers.push(
        setInterval(() => {
          if (!listInFlight) void refreshList()
        }, listInterval),
        setInterval(() => void refreshLogs(), logInterval),
      )
      // Polling alone shouldn't keep the process alive once the app stops.
      for (const timer of timers) timer.unref()
      return refreshList()
    },
    dispose: () => {
      disposed = true
      for (const timer of timers) clearInterval(timer)
    },
  }
}

type ConsoleMethod = 'log' | 'info' | 'warn' | 'error' | 'debug'

/**
 * Route console output into the TUI's message line while it owns the terminal,
 * so a stray log from a library doesn't corrupt the screen. Returns a function
 * that restores the original methods.
 */
const captureConsole = (
  notify: (text: string, tone: MessageTone) => void,
): (() => void) => {
  const methods: ConsoleMethod[] = ['log', 'info', 'warn', 'error', 'debug']
  const originals = methods.map((method) => [method, console[method]] as const)
  for (const method of methods) {
    console[method] = (...args: unknown[]) => {
      const text = format(...args)
        .split('\n')
        .find((line) => line.trim())
      if (text)
        notify(text, method === 'error' || method === 'warn' ? 'error' : 'info')
    }
  }
  return () => {
    for (const [method, original] of originals) console[method] = original
  }
}

/**
 * Run the interactive services TUI until the user quits. Resolves with the
 * exit code: 0 on quit, 130 on Ctrl+C.
 */
export const runServicesTui = async (
  options: ServicesTuiOptions,
): Promise<number> => {
  const controller = createServicesApp(options)
  const restoreConsole = captureConsole(controller.notify)
  try {
    const handle = runApp(controller.app)
    void controller.start({ redraw: handle.redraw, quit: handle.stop })
    return await handle.done()
  } finally {
    controller.dispose()
    restoreConsole()
  }
}
