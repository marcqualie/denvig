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
| `ctrl+w`   | Toggle showing only the current worktree (on by default)          |
| `ctrl+p`   | Toggle showing only the current project (on by default)           |
| `ctrl+g`   | Toggle between project services and global services               |
| `q` / `esc`| Quit                                                              |

Running services show the domain they're reached at; one that doesn't own its domain route falls back to
`localhost:<port>`. When the project filter is off, each project gets its own card in the
sidebar. Cards are filled with a tint of the terminal's background, or outlined when the terminal doesn't report it.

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
    logs: async (row, lines) => [],
  },
  // Optional: defaults to the system browser.
  openUrl: async (url) => {},
})
```
