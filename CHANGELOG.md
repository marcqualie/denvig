# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.10] - 2026-12-31

### Added

- `services tui` opens an experimental interactive view to browse services, follow their logs and start, stop, restart, activate or open them in the browser with single keys (requires Node.js 24+)
- `services tui` has a command palette (`.`) for service actions, assigning domains and copying paths
- `services tui` can filter the list by typing a search (`/`)

### Fixed

- A domain shared by several running services stays with the one it was last assigned to
- `deps outdated` no longer suggests deprecated npm versions
- `deps outdated` respects npm ranges with several conditions (eg. `>=1.2.0 <2.0.0`)

### Security

- Updated node-forge to 1.7.0, which fixes 38 security advisories

## [0.7.9] - 2026-11-30

### Added

- `.denvig.local.yml` overrides project config with uncommitted local settings, merged on top of `.denvig.yml`
- `config verify` also checks `.denvig.local.yml` when present
- `system ports` lists listening TCP ports with their interface scope (loopback, network or all), owning process and linked denvig service
- `system ports info <port>` shows who is listening on a port and flags denvig services configured for it
- `system ports` and `system ports info` show the gateway domains routed to each listening port
- `system ports kill <port>` frees a port by signalling its process, refusing denvig-managed services unless `--force` is passed
- SDK `ports.list()`, `ports.retrieve()` and `ports.kill()` expose the same port information to integrations

### Changed

- Updated node-forge to 1.4.4

## [0.7.8] - 2026-11-20

### Added

- `http.host` service option sets the address the gateway proxies to (eg. `::1` for Astro and Vite dev servers that only listen on IPv6)
- Services run on Linux using systemd user units, still driven by `~/.denvig/state.json`
- Gateway on Linux runs its own nginx under `~/.denvig/nginx` as a systemd user service, with setup hints when ports 80/443 aren't available
- `deps` commands support npm projects using `package-lock.json`
- `deps` commands find manifests in subdirectories, so projects without root manifests still report dependencies

### Changed

- Dependency sources show their path from the project root (eg. `app/uv.lock`)
- Dependabot snapshots report a separate manifest for each lockfile

### Fixed

- `services teardown` also removes stopped services that were left installed
- Gateway finds nginx in common install locations and on `PATH` instead of only Homebrew on Apple Silicon
- Random port allocation no longer picks ports already bound to localhost by other processes
- `deps outdated` respects pnpm `minimumReleaseAgeExclude` when `minimumReleaseAge` isn't set, including version-pinned and wildcard entries
- Dependency commands no longer hang for minutes when a registry request stalls
- Yarn dependency commands no longer slow down or report extra packages when the project contains nested git worktrees

## [0.7.7] - 2026-11-06

### Added

- `gitProviders` global config adds GitLab, Gitea and self-hosted git hosts as project slug prefixes (eg. `gitea-intranet:owner/repo`)
- Project info includes the detected git provider and repository URL

### Changed

- Updated node-forge to v1.4.3 for upstream security fixes
- Updated semver to v7.8.6

## [0.7.6] - 2026-10-29

### Added

- `denvig deps list --format dependabot` outputs a GitHub dependency snapshot so CI can submit resolved dependencies for Dependabot alerts

### Changed

- Updated node-forge to v1.4.2 for upstream security fixes
- Docker services with volumes shared across worktrees always run from the primary checkout, and worktree commands manage that instance

### Fixed

- pnpm optional dependencies (eg. platform-specific binaries) are now included in dependency listings

## [0.7.5] - 2026-10-24

### Added

- `DENVIG_DEBUG=deps` writes a trace of dependency checks, network requests and git commands that can be opened in https://ui.perfetto.dev

### Fixed

- `denvig outdated` no longer hangs for up to 30s per SHA-pinned GitHub Action when git rewrites GitHub URLs to SSH
- Service commands no longer stop unrelated launchd agents whose label merely contains `denvig.` (eg. Denvig Desktop)
- Gateway domains for stopped services now show the "Service Unavailable" page instead of a different app sharing the same port
- Gateway HTTPS requests for domains with no matching service or cert are rejected instead of being served by an unrelated app

## [0.7.4] - 2026-09-27

### Added

- `denvig services run <name>` runs a service in the foreground with live output until Ctrl+C
- GitHub Actions are now an `actions` ecosystem for `denvig deps list` and `denvig outdated`, using GitHub releases

### Changed

- `denvig services start/stop/restart` refuse to act on a service running in the foreground
- Faster CLI startup by bundling common libs

## [0.7.3] - 2026-09-18

### Added

- `projectPaths` entries can be prefixed with `!` to exclude projects (eg. `!~/src/example-project/*`)

### Changed

- `denvig system update` no longer double-prompts before upgrading Homebrew packages
- Upgraded zod to 4.6, and widened the supported range to 4.5–4.6 for SDK consumers
- Updated semver to v7.8.5 and yaml to v2.9.1
- The gateway now writes every service into a single `~/.denvig/nginx.conf` (sorted by domain, each block annotated with its service details and log location) instead of one hashed file per service, making the running config easier to inspect
- `denvig gateway` now lists every running service routed through the gateway across all projects, matching what `gateway configure` reports
- `gateway` and `gateway configure` now display each service in the same format

## [0.7.2] - 2026-06-23

### Added

- Services can now run in a docker container with `runtime: docker`, mounting the project at `/denvig/project` with the working directory set to the service's location within it

### Fixed

- `services logs` no longer shows an empty log after running an unrelated services command; a service's `latest.log` is now only rotated when the service is actually started or restarted, not on every reconcile
- Dependency commands no longer fail on projects using pnpm 12's multi-document `pnpm-lock.yaml`

## [0.7.1] - 2026-06-20

### Added

- `services start` accepts `--no-domains` to start a service on its port only, leaving any existing domain route owner in place
- SDK `service.start({ domains: [] })` starts a service without claiming any domain
- `services start` and `gateway configure` now print a diff of what config changed whenever they restart a service

### Changed

- `services` now nests each project's worktree services by default; pass `--no-worktrees` to list only the main project's services
- `services start` on a service that is already running with matching config now skips straight to its links/ports with an "is already running" message instead of waiting
- `services start` now uses the same "config changed since last bootstrap" wording (and shows the diff) as the reconciler when it restarts a running service to apply config changes

### Fixed

- Service and project status icons are now all the same width, so running and stopped rows line up in the list
- `services start` and `gateway configure` no longer report every running service as restarted on each run; running services are now only flagged when their config actually changed
- A running service whose config changed (e.g. a new port, command or env) is now actually restarted to apply the change, instead of reporting a restart that never happened

## [0.7.0] - 2026-06-17

Git worktree support is the headline of this release: run the same project's services side by side from separate worktrees, target a sibling worktree without changing directories, and have denvig resolve the right config wherever you run it.

### Added

- `--worktree <branch>` on every `services` subcommand targets a sibling git worktree without switching directories (use `--worktree main` for the primary checkout)
- Running denvig from inside a git worktree (including subdirectories and nested layouts) now resolves and defaults to that worktree's own config, dependencies, refs, and services
- `denvig info` now shows `Refs:` and `Worktrees:` blocks identifying the project and listing its detached git worktrees
- `denvig projects` groups each project's worktrees beneath it as a subtree, and `services list --worktrees` nests worktree services under each project (pair with `--all`)
- `services start`/`services restart` accept `--domains` to route any domains to a service at launch (e.g. `--domains hello2.denvig.me`), pairing with `--worktree` to give a worktree its own domain
- `services start`/`services restart` accept `--port` to pick a specific port (e.g. `--port 3000`) or `--port random` to allocate a free one; services without an `http.port` get a random `PORT` env var
- `services list` gains a `--status <running|stopped|error>` filter (accepts a comma-separated list) and shows `http://localhost:<port>` when the effective port differs from the configured one
- Runtime service state, gateway routes, and SSL certs are now persisted to `~/.denvig/state.json`, the source of truth for the gateway, certs, and `services list`

### Changed

- The gateway is now always enabled; the `experimental.gateway` config has been replaced by a top-level `gateway` config
- CLI now errors on unknown subcommands and unrecognised flags instead of silently falling back to the default subcommand
- `services list` now defaults to the current project; use `--all` for every project plus globals, or `--global` for globals only
- `services start` no longer restarts a service that is already running; it just refreshes the gateway so domain changes apply without interrupting the process
- Shell completions moved to `denvig shell completions zsh` (pass the shell as an argument); unsupported shells now show a helpful error
- CLI usage logging is now disabled by default (set `DENVIG_CLI_LOGS_ENABLED=true` to enable) and writes to a daily file (`~/.denvig/logs/cli/{YYYY-MM-DD}.jsonl`); starting a service keeps only the 10 most recent log files
- Prerelease tags now publish to npm under matching dist-tags (`@alpha`, `@beta`, `@rc`) instead of `@latest`, so `pnpm add denvig` keeps tracking stable releases
- The CLI is now published as `@denvig/cli` and the SDK standalone as `@denvig/sdk` (re-exported as `denvig/cli` and `denvig/sdk`); the SDK now runs in-process instead of shelling out to the CLI
- The SDK now exposes a resource-oriented API — resolve a project, then chain into its worktrees, actions, services, dependencies, certs, gateway and config (e.g. `(await denvig.projects.retrieve(id)).services.retrieve('api').start()`) — with helpers from `@denvig/sdk/utils` and `@denvig/sdk/fs`, error classes and types from the package root, and `denvig.version()`

### Fixed

- `denvig run` resolves actions whose names contain a colon (e.g. `compile:darwin-x64`) and no longer duplicates the command echo for pnpm `package.json` scripts
- Service commands accept `local:` and bare path identifiers again, inferring the service name from the final path segment
- Services without an `http` block no longer get a port allocated or show a `localhost` URL
- Services left behind by a deleted worktree are cleaned up automatically, and `services` commands no longer report spurious restarts of unrelated services
- `denvig deps outdated` no longer lists `link:` or `workspace:` dependencies, since they point at local code
- The `@denvig/sdk/testing` import now resolves when installed from npm

## [0.6.7] - 2026-05-08

### Changed

- pnpm dependency detection now adds a `pnpm-workspace.yaml$catalog` (or `pnpm-workspace.yaml$catalogs.<name>`) source entry for every dependency declared via a workspace catalog, alongside the existing importer source entries.
- `deps why <package>` output is now a single flat list (no project header, no `dependencies:`/`devDependencies:` grouping) sorted alphabetically at every depth. Direct dev dependencies are tagged with a `(dev)` suffix. The queried package is highlighted in white and other entries default to grey.
- `deps why <package>` now performs a single registry lookup for the queried package by default and annotates its tree entries with the latest available version in brackets (e.g. `express 4.21.2 (5.2.1)`), colored green (patch), yellow (minor), or red (major). The lookup covers npm, jsr, PyPI, and RubyGems ecosystems.
- `deps why <package> --check-all-versions` extends that annotation to every entry in the tree by walking the dependency tree deep enough to cover every occurrence of the queried package, so transitive dependencies report update info too. Off by default since it issues many registry calls.
- `outdatedDependencies` now accepts a `depth` option (default `0`, meaning direct dependencies only). When `depth > 0`, the check walks transitive dependencies up to that depth via the new `filterDependenciesByDepth` helper.
- `deps outdated --release-latency auto` (the default) now falls back to a 24h threshold when pnpm's `minimumReleaseAge` is not configured.
- CI now tests against Node 26 instead of Node 25.
- Upgraded `zod` from 4.4.2 to 4.4.3
- Replaced `minimist` with the built-in `node:util` `parseArgs` for argument parsing. Command flag definitions can now declare a `short` alias (e.g. `services logs -n` for `--lines`).

### Fixed

- `deps outdated` now resolves pnpm `catalog:` and `catalog:<name>` specifiers via `pnpm-workspace.yaml` so the `Wanted` column reflects the real version range (previously the literal `catalog:` string was passed to the semver matcher and yielded no wanted update).
- OSC 8 hyperlinks in `deps outdated` now use the ST (`ESC \`) terminator instead of BEL (`\x07`), so version links render as clickable in Ghostty (previously links only worked in VSCode/Zed integrated terminals). Hyperlinked text is also explicitly underlined via the extended SGR dotted underline (`\x1b[4:4m`/`\x1b[4:0m`) so the clickable indicator is visible in Ghostty (which does not auto-style OSC 8 links).

## [0.6.6] - 2026-05-02

### Added

- `system setup <url>` command to clone a dotfiles repository to `~/.dotfiles` and run its `setup` action
- `system update` command to pull dotfiles, run the `update` action, refresh Homebrew packages, and run `skills update -g` when available
- `system configure` command to interactively check and enable common macOS setup steps: sudo Touch ID, FileVault, Xcode Command Line Tools, Homebrew, dotfiles, and global git config
- `certs list` Expires column now shows relative time (e.g. `2026-08-15 (3mo)`) and is colored green when over a week from expiry, yellow when within a week, and red when within a day or already expired
- `deps outdated` now prints a yellow warning at the end when one or more managed certificates are due to expire within a week, prompting the user to run `denvig certs` for details

### Changed

- `certs list` now displays expiry dates in ISO 8601 (`YYYY-MM-DD`) format instead of locale-dependent format
- `relativeFormattedTime` now returns the magnitude of the difference for both past and future dates instead of `0s` for future dates
- Upgraded `zod` from 4.3.6 to 4.4.2
- Upgraded `yaml` from 2.8.3 to 2.8.4

## [0.6.5] - 2026-04-20

### Added

- `deps outdated` now shows how long ago the wanted, latest, and current versions were released (e.g. `1.2.3 (3d)`)
- `deps outdated --release-latency` flag to filter out recently-released versions (e.g. `--release-latency 7d`).
  - Defaults to `auto`, which reads pnpm's `minimumReleaseAge` from `pnpm-workspace.yaml` when available
  - respects pnpm's `minimumReleaseAgeExclude` list, allowing excluded packages to bypass the latency filter
- `deps outdated` wanted column now displays `-` when the wanted version matches the current version
- `deps outdated` version numbers are now clickable OSC 8 hyperlinks to the npm package page in supported terminals
- `DENVIG_OPEN_VIA` environment variable to control version link target: `npm` (default), `npmx`, or `none` to disable links

### Fixed

- GitHub slug detection now checks the `github` remote as a fallback when `origin` is not a GitHub URL

## [0.6.4] - 2026-04-12

### Fixed

- `deps outdated --semver patch` now detects patch updates even when a minor or major version is also available

## [0.6.3] - 2026-04-08

### Fixed

- `deps why` now correctly resolves dependency chains through scoped packages (e.g. `@serverless/dashboard-plugin`)
- `deps why` now shows transitive chains for packages that are also direct dependencies
- `deps why` now resolves pnpm aliased dependencies (e.g. `wrap-ansi-cjs: wrap-ansi@7.0.0`) to their real package name

## [0.6.2] - 2026-04-03

### Added

- `deps dedupe` command to deduplicate pnpm and yarn lockfile dependencies by combining compatible versions

### Changed

- Upgraded `node-forge` from 1.3.3 to 1.4.0 (security fixes for 4 CVEs)

## [0.6.1] - 2026-03-18

### Added

- Support `--semver major` filter on `deps outdated`

## [0.6.0] - 2026-02-27

### Added

- Global services support: define services in `~/.denvig/config.yml` under `services:` that work from any directory (#135)
- Experimental nginx gateway proxy support for local domains (#120)
- Certificate management for secure local development (#128)
- Deno dependency support for jsr and npm (#127)

### Changed

- Services now use a bash wrapper script (`~/.denvig/services/{serviceId}/denvig-{name}.sh`) instead of invoking `/bin/zsh` directly in the plist, so macOS Login Items shows the service script name instead of "zsh" (#141)
- Convert synchronous filesystem operations to async across the codebase for improved CLI responsiveness and prepare for SDK (#137)
- Service logs now use timestamp-based files per run instead of a single shared log file (#134)
- Refactor CLI to define subcommands on `Command` objects instead of hardcoding routing in `cli.ts` (#130)

## [0.5.1] - 2026-02-05

### Changed

- Removed `.strict()` from Zod config schemas for forward compatibility (#122)
  - Older Denvig versions now gracefully ignore unknown config properties added by newer versions
  - VSCode JSON Schema validation still warns about unknown properties via `additionalProperties: false`

### Fixed

- Tab completion for services now includes full slug paths for the current project (e.g., `marcqualie/denvig/hello`), allowing autocomplete without checking which directory you're in first
- ANSI color codes are now automatically stripped when output is piped (e.g., `denvig deps outdated | pbcopy`)
  - Also respects `NO_COLOR` environment variable to disable colors globally
  - Use `FORCE_COLOR=1` to enable colors even when piped

## [0.5.0] - 2026-01-25

### Added

- CLI usage logging: tracks command execution in JSONL format at `~/.denvig/logs/cli.jsonl` (#110)
  - Logs timestamp, command, path, duration (ms), and exit status
  - Disable with `DENVIG_CLI_LOGS_ENABLED=0` environment variable
- SDK `client` option (required) to identify the integration using the SDK (e.g., `client: 'raycast'` logs as `via: 'sdk:raycast'`) (#110)
- `--project` flag now supports all identifier formats: `id:[id]`, `github:[slug]`, `local:/path`, or unprefixed slugs (defaults to `github:`) (#109)
- Tab completion for `--project` flag: completes slugs by default, IDs when `id:` prefix is typed (#109)
- New slug format for projects: `github:owner/repo` for GitHub projects, `local:/path` for local-only projects (#102)
- Tab completion now includes services from all configured projects with their slug prefix (e.g., `marcqualie/denvig/hello`) (#102)
- Service commands now accept slugs without the `github:` prefix (e.g., `denvig services start marcqualie/denvig/hello`) (#102)
- Unique project ID based on full SHA1 hash of project path (#106)
  - Service commands support `id:[id]/[serviceName]` format for exact project matching (e.g., `denvig services start id:5444710a/hello`)
  - Enables git worktree support where the same slug may exist in multiple paths
- Environment variable configuration support: (#100)
  - `DENVIG_PROJECT_PATHS` - comma-separated list of project paths
  - `DENVIG_QUICK_ACTIONS` - comma-separated list of quick actions (empty string disables)
- `--help` and `-h` flags now work on all commands to show command-specific usage (e.g., `denvig services --help`) (#113)
- `-v` and `--version` flags at root level to show version number (#133)

### Changed

- **Breaking:** Removed `--format` global flag. Use `--json` instead for JSON output. (#101)
- **Breaking:** Replaced `codeRootDir` with `projectPaths` array supporting glob-like patterns where `*` matches a single directory level (#99)
- **Breaking:** Replaced `envFile` with `envFiles` in service configuration to support multiple env files (#98)
- **Breaking:** Plist and log file naming changed from slug-based to ID-based format (`denvig.[id].[service].plist`). Run `denvig services teardown --global` to clean up old plist files (#106)
- **Breaking:** Service names must start with a letter, contain only lowercase alphanumeric and hyphens, and not end with a hyphen (#108)
- **Breaking:** `ServiceResponse.project` changed from `string` (slug) to object `{ id, slug, name, path }` for richer SDK usage (#117)
- `envFiles` files are now resolved relative to the service's `cwd` (not project root) (#98)
- Default `envFiles` set to `.env.development,.env.local` instead of `.env` to better align with common practices (#98)
- Default `projectPaths` is `['~/src/*/*', '~/.dotfiles']` (#99)
- All project configuration fields are now optional (#111)
- `services teardown --global` now removes all `denvig.*.plist` files from LaunchAgents, not just stopped services (#103)
- Root help output now shows commands in `denvig <command>` format (similar to opencode) (#113)
- Removed quick actions and global flags sections from root help output (available via command-specific `--help`) (#113)

## [0.4.3] - 2026-01-22

### Added

- `zsh completions` command to output zsh completion script
- `zsh __complete__` command to handle runtime completion requests
- `startOnBoot` option for services to automatically start when system boots (macOS launchd `RunAtLoad`)

### Changed

- `--format` flag is now a global flag instead of being defined on each command

### Fixed

- Fixed services restarting after reboot by removing plist file when stopping a service
- Suppressed config validation warnings to prevent polluting JSON output when using `--format=json`
- Fixed `deps` subcommands displaying with colons instead of spaces in help output (e.g., `deps:list` → `deps list`)

## [0.4.2] - 2026-01-17

### Added

- `projects list` command to list all projects on the system with optional `--format json` and `--with-config` flags
- `services teardown` command to stop all services and remove them from launchctl (factory reset)
- `--global` flag for `services teardown` to teardown all denvig services across all projects

### Fixed

- Fixed env file parsing to strip inline comments (e.g., `KEY=VALUE # comment` now correctly parses as `VALUE`)

## [0.4.1] - 2026-01-15

### Added

- Programmatic SDK for TypeScript projects (`import { DenvigSDK } from 'denvig'`) (#79)
- Timestamps on every line of service log output for easier debugging (#70)

### Changed

- **Breaking:** `services start`, `services stop`, `services restart` now require a service name (removed bulk operations) (#80)
- Moved `logs` command to `services logs` for consistency with other services subcommands (#78)
- Optimized `services` command performance by batching launchctl calls (O(n) to O(1)) (#74)
- Replaced custom semver parsing with `semver` npm package for more robust version comparison (#77)

### Fixed

- Fixed `--semver` filter in `deps:outdated` comparing against `wanted` instead of `latest` version

## [0.4.0] - 2026-01-13

### Added

- `deps:list` command to list project dependencies (#45)
- `deps:outdated` command to show outdated dependencies (#47)
- `--semver` flag to filter `deps:outdated` results by semver level (major, minor, patch) (#53)
- `--format` flag for `deps:list` and `deps:outdated` commands to output JSON (#61)
- NPM registry caching for `deps:outdated` command (#48)
- RubyGems dependency support via Ruby plugin (#57)
- Python/uv dependency support via uv plugin (#58)
- Multi-ecosystem support for `deps:list` and `deps:outdated` commands (#59)
- JSON schema generation from zod schema for IDE validation and autocompletion (#34)
- Support for services in `.denvig.yml` to launch alongside projects (#37)
- Services commands: `services:start`, `services:stop`, `services:restart`, `services:status` (#64)
- `--global` flag for services command to show all denvig-managed services (#55)
- `--format` flag for services commands to output JSON (#62, #65)
- `http` config block in services schema (#63)
- Human-readable plist and log filenames instead of hashes (#56)
- CI testing against multiple Node.js versions (#50)

### Changed

- Improved services and logs output (#44)
- Refactored dependency outputs for consistency (#60)
- Split out npm outdated helpers for plugin reuse (#49)
- Cleaned up config schemas (#38)
- Upgraded dependencies (#33)

### Fixed

- Fixed number and boolean property generation in JSON schema (#36)

## [0.3.0] - 2025-09-24

### Added

- Added support for python via uv plugin
- Added support for ruby/rails via ruby plugin
- Added `info` command for project summary

### Changed

- Refactored codebase to use plugins for extensibility

## [0.2.0] - 2025-08-09

### Added

- Configurable quick actions globally and per project
- Quick actions are displayed in root help
- Custom per project actions in `.denvig.yml`
- Code root path can be configured via `ENV.DENVIG_CODE_ROOT_DIR`
- Support for running commands on linux and macOS

## [0.1.2] - 2025-08-06

### Fixed

- `denvig run` now correctly proxies args and flags to the underlying action

## [0.1.1] - 2025-08-02

### Added

- List available actions
- Load global and project config from `.denvig.yml`
- Add `denvig config` command
- Detect all tasks/scripts, not just the predefined list
- Add quick actions (.e.g `denvig lint`) to speed up typing
- Add `check-types` default action for deno projects

### Changed

- Proxy scripts via packageManager vs calling directly
- Use TTY to expose colors from sub commands

## [0.1.0] - 2025-08-01

### Added

- Initial `denvig run` command prototype to run tasks from within a project

[unreleased]: https://github.com/marcqualie/denvig/compare/v0.7.10...HEAD
[0.7.10]: https://github.com/marcqualie/denvig/compare/v0.7.9...v0.7.10
[0.7.9]: https://github.com/marcqualie/denvig/compare/v0.7.8...v0.7.9
[0.7.8]: https://github.com/marcqualie/denvig/compare/v0.7.7...v0.7.8
[0.7.7]: https://github.com/marcqualie/denvig/compare/v0.7.6...v0.7.7
[0.7.6]: https://github.com/marcqualie/denvig/compare/v0.7.5...v0.7.6
[0.7.5]: https://github.com/marcqualie/denvig/compare/v0.7.4...v0.7.5
[0.7.4]: https://github.com/marcqualie/denvig/compare/v0.7.3...v0.7.4
[0.7.3]: https://github.com/marcqualie/denvig/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/marcqualie/denvig/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/marcqualie/denvig/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/marcqualie/denvig/compare/v0.6.7...v0.7.0
[0.6.7]: https://github.com/marcqualie/denvig/compare/v0.6.6...v0.6.7
[0.6.6]: https://github.com/marcqualie/denvig/compare/v0.6.5...v0.6.6
[0.6.5]: https://github.com/marcqualie/denvig/compare/v0.6.4...v0.6.5
[0.6.4]: https://github.com/marcqualie/denvig/compare/v0.6.3...v0.6.4
[0.6.3]: https://github.com/marcqualie/denvig/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/marcqualie/denvig/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/marcqualie/denvig/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/marcqualie/denvig/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/marcqualie/denvig/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/marcqualie/denvig/compare/v0.4.3...v0.5.0
[0.4.3]: https://github.com/marcqualie/denvig/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/marcqualie/denvig/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/marcqualie/denvig/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/marcqualie/denvig/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/marcqualie/denvig/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/marcqualie/denvig/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/marcqualie/denvig/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/marcqualie/denvig/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/marcqualie/denvig/releases/tag/v0.1.0
