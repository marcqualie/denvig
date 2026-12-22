import { format } from 'node:util'
import { type AppOptions, createKeymap, runApp } from 'tui'

import { openUrl } from '../lib/open.ts'
import { DEFAULT_FILTERS } from './filters.ts'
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

type Action = 'start' | 'stop' | 'restart' | 'activate'

const VERBS: Record<Action, string> = {
  start: 'Starting',
  stop: 'Stopping',
  restart: 'Restarting',
  activate: 'Activating',
}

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
  { keys: 'ctrl+w', action: 'workspace', description: 'workspace' },
  { keys: 'ctrl+p', action: 'project', description: 'project' },
  { keys: 'ctrl+g', action: 'global', description: 'global' },
  { keys: 'q', action: 'quit', description: 'quit' },
  { keys: 'escape', action: 'quit' },
])

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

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
  }

  let redraw = () => {}
  let quit = () => {}
  let disposed = false
  const timers: ReturnType<typeof setInterval>[] = []

  const selectedRow = (): ServiceRow | undefined =>
    state.rows[state.selectedIndex]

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
    state.loaded = false
    state.error = null
    state.selectedIndex = 0
    state.offset = 0
    state.logs = null
    void refreshList()
  }

  const runAction = async (action: Action, row: ServiceRow) => {
    const key = rowKey(row)
    const name =
      row.depth === 1 ? `${row.service.name} (${row.label})` : row.service.name
    if (state.busy.has(key)) return
    state.busy.set(key, VERBS[action])
    setMessage(`${VERBS[action]} ${name}…`, 'info')
    try {
      const result = await source[action](row)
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
          void runAction(
            row.service.status === 'stopped' ? 'start' : 'stop',
            row,
          )
        }
        return true
      case 'restart':
        if (row?.service.status === 'stopped') {
          setMessage(
            `${row.service.name} is not running. Press space to start it.`,
            'info',
          )
        } else if (row) {
          void runAction('restart', row)
        }
        return true
      case 'activate':
        if (row) void runAction('activate', row)
        return true
      case 'open':
        if (row) void openService(row)
        return true
      case 'quit':
        quit()
        return true
      default:
        return false
    }
  }

  const app: AppOptions = {
    view: (frame) => drawServices(frame, state, keymap.help()),
    keys: (key) => handleAction(keymap.handle(key)),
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
