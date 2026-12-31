# @denvig/tui

Interactive terminal UIs for the [denvig](https://github.com/marcqualie/denvig) CLI, built on
[tui](https://tui-sdk.dev). Requires Node.js 24 or later.

This package is experimental. Use it through the CLI:

```shell
denvig services tui
```

## Services

The sidebar lists services and the right pane shows the selected service's status and live log tail, or its
configuration when it isn't running.

| Key        | Action                                                            |
| ---------- | ----------------------------------------------------------------- |
| `↑` / `↓`  | Move the selection (`k` / `j`, `pageup` / `pagedown`, `home` / `end` also work) |
| `space`    | Start or stop the service                                         |
| `r`        | Restart the service when it's running                             |
| `a`        | Activate: route the service's domain to this checkout             |
| `o`        | Open the running service's URL in the system browser             |
| `.`        | Open the command palette for the service                          |
| `/`        | Search the listed services                                       |
| `ctrl+w`   | Toggle showing only the current worktree (on by default)          |
| `ctrl+p`   | Toggle showing only the current project (on by default)           |
| `ctrl+g`   | Toggle between project services and global services               |
| `q` / `esc`| Quit                                                              |

Running services show the domain they're reached at; one that doesn't own its domain route falls back to
`localhost:<port>`. Worktree copies of a service are listed below it by branch (`⎇`). When the project filter is
off, each project gets its own card in the sidebar. Cards are filled with a tint of the terminal's background, or
outlined when the terminal doesn't report it.

## Search

Press `/` and type to narrow the list to services whose name, branch or address matches every word. Project names match
too when the project filter is off. `enter` keeps the filter and goes back to the list, where `/` edits it and `esc`
clears it.

## Command palette

Press `.` to list everything that can be done with the selected service. Type to filter, move with the arrow keys, press
`enter` to run a command and `esc` to close.

- **Actions:** start, stop, restart and open in the browser.
- **Domains:** assign or unassign each of the service's domains, or type another one to assign. Domains used by another
  running service say so, and are taken over from it. The service isn't restarted.
- **Stopped services** can be started on one specific domain, or without any.
- **Copy:** the service's URL, project path, log path, command, process ID and working directory (when it isn't the
  checkout's root). In a worktree, its path and branch name too.

Copying uses `pbcopy` on a local Mac. Anywhere else, including over SSH, the terminal is asked to do it, which some
terminals need turned on. In tmux, that takes `set -g set-clipboard on`.

## Programmatic use

`runServicesTui` takes a `ServicesSource`, so the UI can be driven by anything that can list services and act on them:

```ts
import { runServicesTui } from '@denvig/tui'

await runServicesTui({
  projectSlug: 'owner/repo',
  source: {
    list: async (filters) => [],
    start: async (row) => `Started ${row.service.name}`,
    stop: async (row) => `Stopped ${row.service.name}`,
    restart: async (row) => `Restarted ${row.service.name}`,
    activate: async (row) => `Activated ${row.service.name}`,
    domains: async (row) => [],
    assign: async (row, domain) => `Assigned ${domain}`,
    unassign: async (row, domain) => `Unassigned ${domain}`,
    logs: async (row, lines) => [],
    checkout: async (row) => ({ projectPath: row.service.project.path, worktree: null }),
  },
  // Optional: defaults to the system browser.
  openUrl: async (url) => {},
  // Optional: defaults to `pbcopy` on a local Mac, otherwise the terminal.
  copyText: async (text, toTerminal) => toTerminal(text),
})
```
