# Denvig - Developer Environment Envigorator

[![npm version](https://img.shields.io/npm/v/denvig?color=yellow)](https://npmjs.com/package/denvig)

Denvig is a concept of simplifying development environments across multiple languages and frameworks by creating a small
set of consistent wrappers to avoid muscle memory and configuration headaches.



## Installation

### Homebrew

```shell
brew install denvig/tap/denvig
```

### NPM

You can install the CLI tool globally using npm:

```shell
npm install -g denvig
```

After installation, the `denvig` command will be available in your terminal.



## Commands


### Actions

Executes an action inside the project. Defaults are detected for common languages/frameworks, but you can also
specify your own actions in the `.denvig.yml` file.

```shell
denvig run build
denvig run install
denvig run test
denvig run dev
```

Some actions are common to many frameworks so they have quick access for convenience:

```shell
denvig build
denvig test
denvig install
denvig lint
```


### Dependencies

Inspect and manage project dependencies across multiple ecosystems (npm, pnpm, yarn, Ruby/Bundler, Python/uv):

```shell
denvig deps.                           # List all dependencies
denvig deps list --depth 1             # Include subdependencies
denvig deps list --ecosystem npm       # Filter to specific ecosystem
denvig deps outdated                   # Show outdated dependencies
denvig deps outdated --semver patch    # Filter by semver level (patch or minor)
denvig deps outdated --no-cache        # Force fresh data
denvig deps why <package>              # Show why a dependency is installed
denvig deps list --format dependabot   # Output a GitHub dependency snapshot
```

GitHub's dependency graph can't read pnpm 12 lockfiles, so Dependabot misses resolved versions. `--format dependabot`
outputs the resolved graph in the dependency submission API format, which CI can upload on pushes and pull requests.
The commit, ref and job are read from GitHub Actions or CircleCI environment variables, falling back to local git.

```yaml
# .github/workflows/dependencies.yml
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: write
jobs:
  submit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: npm install -g denvig
      - run: denvig deps list --format dependabot --ecosystem npm | gh api repos/${{ github.repository }}/dependency-graph/snapshots --input -
        env:
          GH_TOKEN: ${{ github.token }}
```


### Services

Manage background services defined in `.denvig.yml`. Services run via launchctl on macOS:

```shell
denvig services                 # List all services and their status
denvig services start api       # Start a service
denvig services stop api        # Stop a service
denvig services restart api     # Restart a service
denvig services run api         # Run a service in the foreground (Ctrl+C to stop)
denvig services status api      # Check status of a service
denvig services logs api        # View service logs
denvig services logs api -n 50  # View last 50 lines
denvig services logs api -f     # Follow logs in real-time
denvig services teardown        # Stop all services in current project
denvig services teardown --global --remove-logs  # Full cleanup
```

Prefer to navigate rather than type? `denvig services tui` (experimental, Node.js 24+) opens an interactive view: pick a
service with the arrow keys to see its status and live logs, then press `space` to start/stop, `r` to restart, `a` to
route its domain to this worktree or `o` to open it in the browser. Press `.` for every command, including assigning
individual domains. `ctrl+w`, `ctrl+p` and `ctrl+g` toggle the current worktree, current project and
global service filters.

Manage services from other projects using the full path:

```shell
denvig services start marcqualie/denvig/dev    # Start 'dev' service in marcqualie/denvig project
denvig services status marcqualie/denvig/hello # Check status of 'hello' in marcqualie/denvig project
```

See [docs/configuration.md](docs/configuration.md) for service configuration options.


### Projects

Discover and manage projects across your system:

```shell
denvig projects                  # List all projects
denvig projects --with-config    # Only show projects with .denvig.yml
```


### Configuration

View and validate configuration:

```shell
denvig config                    # Display current configuration
denvig config verify             # Verify .denvig.yml (and .denvig.local.yml) against schema
denvig config verify path/to/file.yml
```


### Utilities

```shell
denvig info                      # Show information about current project
denvig plugins                   # List available plugins and their actions
denvig version                   # Show version
denvig shell completions zsh --install # Install shell completions
```

Most commands accept `--json` for programmatic output and `--project` to target a different project.



## Languages / Frameworks

There is a set of core languages and frameworks that Denvig will support out of the box. Any language or framework
can be supported by using the per project configs.

- [x] Node.js (npm, pnpm, yarn)
- [ ] Bun
- [ ] Vite
- [ ] Deno
- [x] Ruby (rubygems)
- [x] Python (uv)



## Goals

- [x] CLI tool to simplify environment setup
- [x] YAML configuration at ~/.denvig.yml
- [x] Per project configuration via ./.denvig.yml
- [x] Uncommitted local overrides via ./.denvig.local.yml
- [x] Consistent API for all languages/frameworks
- [x] Dependency management across multiple ecosystems
- [x] Background service management



## Troubleshooting

For troubleshooting guides including service management, resource identification, and log browsing, see [docs/troubleshooting.md](docs/troubleshooting.md).



## SDK

Denvig can be used programmatically in TypeScript projects:

```ts
import { DenvigSDK } from 'denvig'

const denvig = new DenvigSDK()

// Services
const services = await denvig.services.list()
await denvig.services.start('api')
await denvig.services.stop('api')

// Dependencies
const deps = await denvig.deps.list()
const outdated = await denvig.deps.outdated({ semver: 'minor' })

// Execute in context of another project
await denvig.deps.outdated({ project: 'marcqualie/denvig' })
```

All response types are exported for TypeScript consumers:

```ts
import type { ServiceResponse, Dependency, OutdatedDependency } from 'denvig'
```



## Building from source

You can build from source instead of using the provided methods above:

```shell
pnpm install
pnpm build
```

After building, the CLI will be available at `packages/cli/dist/cli.cjs`. You can link it globally:

```shell
npm link
```
