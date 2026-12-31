import { realpathSync } from 'node:fs'
import {
  access,
  appendFile,
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'

import { findCertForDomain, resolveSslPaths } from '../gateway/certs.ts'
import { configureGateway } from '../gateway/configure.ts'
import { detectGitWorktree } from '../project/git.ts'
import serviceBackend, { type ServiceListItem } from './backend.ts'
import { diffLines } from './diff.ts'
import {
  buildDockerRunCommand,
  CONTAINER_PROJECT_DIR,
  DEFAULT_DOCKER_IMAGE,
} from './docker.ts'
import { DEFAULT_ENV_FILES, loadEnvFiles } from './env.ts'
import { activeForegroundRun } from './foreground.ts'
import { isGlobalSlug } from './global.ts'
import { normalizeServiceLabel } from './paths.ts'
import { generateServiceScript } from './plist.ts'
import { allocateRandomPort, isPortInUse } from './ports.ts'
import {
  type ForegroundRun,
  getGatewayRoute,
  getServiceState,
  markServiceStopped,
  releaseGatewayRoutesForService,
  removeGatewayRoutesForService,
  removeServiceState,
  setCert,
  setGatewayRoute,
  updateServiceState,
} from './state.ts'

import type { ProjectConfigSchema } from '../../schemas/config.ts'

// Re-export service types from shared types file
export type {
  DomainOwner,
  ServiceDomain,
  ServiceInfo,
  ServiceResponse,
  ServiceResult,
  ServiceStatus,
} from '../../types/responses.ts'

import type {
  DomainOwner,
  ServiceDomain,
  ServiceInfo,
  ServiceResponse,
  ServiceResult,
  ServiceStatus,
} from '../../types/responses.ts'

type ServiceConfig = NonNullable<ProjectConfigSchema['services']>[string]

/**
 * Minimal project shape required by ServiceManager.
 * DenvigProject structurally satisfies this type.
 */
export type ServiceManagerProject = {
  id: string
  slug: string
  name: string
  path: string
  config: { services?: ProjectConfigSchema['services'] }
}

/**
 * Manager for project services.
 */
export class ServiceManager {
  private project: ServiceManagerProject

  constructor(project: ServiceManagerProject) {
    this.project = project
  }

  /**
   * List all services defined in the project configuration.
   */
  async listServices(): Promise<ServiceInfo[]> {
    return this.launchableServices().map(([name, config]) => ({
      name,
      cwd: config.cwd || '.',
      command: this.getDisplayCommand(config),
      http: config.http,
      startOnBoot: config.startOnBoot,
    }))
  }

  /**
   * Services from the project configuration that can run from this checkout,
   * omitting those restricted to the primary checkout by shared volumes.
   */
  private launchableServices(): [string, ServiceConfig][] {
    return Object.entries(this.project.config.services || {}).filter(
      ([, config]) => !this.findWorktreeSharedVolumes(config),
    )
  }

  /**
   * Names of services this checkout defines that can only run from the
   * primary checkout because their volumes are shared across worktrees.
   */
  primaryOnlyServices(): string[] {
    return Object.keys(this.project.config.services || {}).filter((name) =>
      this.isPrimaryOnly(name),
    )
  }

  /**
   * Whether a service can only run from the primary checkout because its
   * volumes are shared across worktrees. Always false in the primary checkout.
   */
  isPrimaryOnly(name: string): boolean {
    const config = this.getServiceConfig(name)
    return !!config && !!this.findWorktreeSharedVolumes(config)
  }

  /**
   * Whether a service runs in a docker container.
   */
  private isDockerService(config: ServiceConfig): boolean {
    return (config.runtime ?? 'host') === 'docker'
  }

  /**
   * Human-readable command shown in list/status output. For docker services
   * this summarises the image (and any command override) rather than the full
   * generated `docker run` invocation.
   */
  private getDisplayCommand(config: ServiceConfig): string {
    if (this.isDockerService(config)) {
      const image = config.image ?? DEFAULT_DOCKER_IMAGE
      return config.command?.trim()
        ? `docker run ${image} ${config.command.trim()}`
        : `docker run ${image}`
    }
    return config.command ?? ''
  }

  /**
   * Build the actual command launchd executes for a service. Host services
   * run their command verbatim; docker services run a generated `docker run`
   * invocation that mounts the project at /denvig/project and forwards the
   * resolved environment into the container.
   *
   * @param options.hostPort - The resolved host port (the one launchd/gateway
   *   sees). Mapped to the container port for docker services.
   * @param options.containerPort - The port the container listens on.
   * @param options.envKeys - Environment variable names to forward into the
   *   container (their values come from the plist environment).
   */
  private buildRunCommand(
    name: string,
    config: ServiceConfig,
    options: {
      hostPort?: number
      containerPort?: number
      envKeys: string[]
    },
  ): { ok: true; command: string } | { ok: false; message: string } {
    if (!this.isDockerService(config)) {
      return { ok: true, command: config.command ?? '' }
    }
    const resolved = this.resolveDockerMounts(config)
    if (!resolved.ok) {
      return resolved
    }
    return {
      ok: true,
      command: buildDockerRunCommand({
        containerName: this.getServiceLabel(name),
        image: config.image ?? DEFAULT_DOCKER_IMAGE,
        volumes: resolved.volumes,
        workdir: resolved.workdir,
        ports: config.container?.ports,
        hostPort: options.hostPort,
        containerPort: options.containerPort,
        envKeys: options.envKeys,
        command: config.command,
      }),
    }
  }

  /**
   * Resolve the bind-mount specs and working directory for a docker service.
   *
   * Unless `container.mountProject` is `false`, the whole project (the primary
   * checkout) is mounted at `/denvig/project`, with the working directory set
   * to the service's location within it (the project root for the primary
   * checkout, or the worktree's path within the project for a detached
   * worktree). Any `container.volumes` are appended, with relative host paths
   * resolved against the service directory.
   *
   * Returns an error when the project mount is requested but the service
   * directory lives outside the project root (the code wouldn't be part of the
   * mount).
   */
  private resolveDockerMounts(
    config: ServiceConfig,
  ):
    | { ok: true; volumes: string[]; workdir?: string }
    | { ok: false; message: string } {
    const volumes: string[] = []
    let workdir: string | undefined

    const mountProject = config.container?.mountProject ?? true
    if (mountProject) {
      const serviceCwd = this.resolveServiceCwd(config)
      // Global services have no surrounding project; treat their isolated
      // working directory as the project root.
      const projectRoot = isGlobalSlug(this.project.slug)
        ? serviceCwd
        : (detectGitWorktree(this.project.path)?.primaryPath ??
          this.project.path)

      const rel = relative(projectRoot, serviceCwd)
      if (rel.startsWith('..') || isAbsolute(rel)) {
        return {
          ok: false,
          message: `Service directory "${serviceCwd}" is not inside the project root "${projectRoot}"; a docker service can only mount code within the project`,
        }
      }

      volumes.push(`${projectRoot}:${CONTAINER_PROJECT_DIR}`)
      workdir = rel ? `${CONTAINER_PROJECT_DIR}/${rel}` : CONTAINER_PROJECT_DIR
    }

    // User-defined volumes: resolve relative host paths against the service
    // directory (matching docker-compose semantics), leaving absolute paths
    // and named volumes untouched.
    const baseDir = this.resolveServiceCwd(config)
    for (const spec of config.container?.volumes ?? []) {
      volumes.push(this.resolveVolumeSpec(spec, baseDir))
    }

    return { ok: true, volumes, workdir }
  }

  /**
   * Resolve a docker volume spec (`host:container[:options]`), turning a
   * filesystem-style host path into an absolute path relative to `baseDir`.
   * Named volumes (a host that isn't a path) are returned unchanged.
   */
  private resolveVolumeSpec(spec: string, baseDir: string): string {
    const colon = spec.indexOf(':')
    if (colon <= 0) return spec
    const host = spec.slice(0, colon)
    const rest = spec.slice(colon + 1)
    const looksLikePath =
      host.startsWith('.') || host.startsWith('/') || host.startsWith('~')
    if (!looksLikePath) return spec
    const expanded = host.startsWith('~/')
      ? resolve(homedir(), host.slice(2))
      : host
    return `${resolve(baseDir, expanded)}:${rest}`
  }

  /**
   * The `container.volumes` of a docker service whose host source is the same
   * no matter which checkout of the project resolves it (named volumes,
   * absolute and home-relative paths). Running the service from more than one
   * checkout would share that data between containers, so such services may
   * only run from the primary checkout.
   *
   * Returns null when nothing is shared: host services, the primary checkout,
   * projects that aren't detached git worktrees, or no shared volumes.
   */
  private findWorktreeSharedVolumes(config: ServiceConfig): {
    primaryPath: string
    volumes: string[]
  } | null {
    if (!this.isDockerService(config)) return null
    const git = detectGitWorktree(this.project.path)
    if (!git) return null
    let worktreePath: string
    try {
      worktreePath = realpathSync(this.project.path)
    } catch {
      worktreePath = this.project.path
    }
    if (worktreePath === git.primaryPath) return null

    // Resolve each volume from both this worktree and the equivalent service
    // directory in the primary checkout; a matching host source is shared.
    const baseDir = this.resolveServiceCwd(config)
    const primaryBaseDir = resolve(
      git.primaryPath,
      relative(this.project.path, baseDir),
    )
    const volumes = (config.container?.volumes ?? []).filter(
      (spec) =>
        // Anonymous volumes (no host source) are private to each container.
        spec.indexOf(':') > 0 &&
        this.resolveVolumeSpec(spec, baseDir) ===
          this.resolveVolumeSpec(spec, primaryBaseDir),
    )
    return volumes.length ? { primaryPath: git.primaryPath, volumes } : null
  }

  /**
   * Build environment variables for a service.
   * This loads env files and merges with explicit env config.
   * All env files are optional - missing files are silently skipped.
   *
   * @param options.port - Effective port for the service. When provided,
   *   overrides any port defined in config and is exported as `PORT` in
   *   the service environment.
   */
  async buildServiceEnvironment(
    name: string,
    options?: { port?: number },
  ): Promise<
    | { success: true; env: Record<string, string> }
    | { success: false; message: string }
  > {
    const config = this.getServiceConfig(name)
    if (!config) {
      return {
        success: false,
        message: `Service "${name}" not found in configuration`,
      }
    }

    const workingDirectory = this.resolveServiceCwd(config)

    // Build environment variables
    const environmentVariables: Record<string, string> = {
      DENVIG_PROJECT: this.project.slug,
      DENVIG_SERVICE: name,
    }

    // Load environment variables from files (later files override earlier)
    // Files are resolved relative to the service's working directory
    // All env files are optional - missing files are silently skipped
    // - undefined: use defaults (.env.development, .env.local)
    // - []: use no env files (explicit override)
    // - [...]: use specified files
    const envFilesToLoad = config.envFiles ?? DEFAULT_ENV_FILES

    if (envFilesToLoad.length > 0) {
      try {
        const envFilePaths = envFilesToLoad.map((f) =>
          resolve(workingDirectory, f),
        )
        const envFromFiles = await loadEnvFiles(envFilePaths, {
          skipMissing: true,
        })
        Object.assign(environmentVariables, envFromFiles)
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Unknown error'
        return {
          success: false,
          message: `Failed to load environment file: ${errorMessage}`,
        }
      }
    }

    // Merge with explicit env variables (these take precedence)
    if (config.env) {
      Object.assign(environmentVariables, config.env)
    }

    // Add PORT environment variable. Prefer the explicit override (used
    // when a port has been dynamically allocated), then fall back to the
    // port declared in the service config.
    const effectivePort = options?.port ?? config.http?.port
    if (effectivePort !== undefined) {
      environmentVariables.PORT = effectivePort.toString()
    }

    return { success: true, env: environmentVariables }
  }

  /**
   * Decide which port to run a service on.
   *
   * Resolution order:
   * 1. If the service has no `http` block it never needs a port — return
   *    no port, ignoring any state entry and the requested port.
   * 2. If `port` is `'random'`, always allocate a fresh random port
   *    (preferring the previously-allocated one when free).
   * 3. If `port` is a specific number, use it — unless it's already in use
   *    by something other than this service, in which case fall back to a
   *    random port and flag `conflict: true`.
   * 4. If state already records a port for this service, reuse it. State is
   *    authoritative once allocated so restarts stay on the same port and
   *    don't re-prompt about the config port being busy. Run
   *    `services teardown` to reset.
   * 5. Otherwise try the config port — falling back to a random port and
   *    flagging `conflict: true` when it's already in use.
   * 6. Otherwise (no config port, no state) allocate a random port.
   *
   * @param options.port - The requested port: a specific number, the
   *   string `'random'` to always allocate a free port, or `undefined` to
   *   fall back to the state/config port.
   */
  async resolveServicePort(
    name: string,
    options?: { port?: number | 'random' },
  ): Promise<
    | {
        success: true
        port: number | undefined
        source: 'config' | 'allocated' | 'requested' | 'state' | 'none'
        conflict: boolean
        configPort?: number
      }
    | { success: false; message: string }
  > {
    const config = this.getServiceConfig(name)
    if (!config) {
      return {
        success: false,
        message: `Service "${name}" not found in configuration`,
      }
    }

    // Services without an `http` block don't serve HTTP traffic, so they
    // never need a port — even when an older version recorded one in state
    // or the caller asked for a random port.
    if (!config.http) {
      return {
        success: true,
        port: undefined,
        source: 'none',
        conflict: false,
      }
    }

    const configPort = config.http.port
    const previous = await getServiceState(this.project.id, name)

    if (options?.port === 'random') {
      const allocated = await allocateRandomPort({
        preferredPort: previous?.port,
      })
      return {
        success: true,
        port: allocated ?? undefined,
        source: allocated === null ? 'none' : 'allocated',
        conflict: false,
        configPort,
      }
    }

    // A specific port was requested. Use it directly when free — or when
    // this service already holds it (e.g. mid-restart the old process is
    // still bound). Otherwise fall back to a random port and flag the
    // conflict so the caller can surface it.
    if (typeof options?.port === 'number') {
      const requested = options.port
      if (previous?.port === requested || !(await isPortInUse(requested))) {
        return {
          success: true,
          port: requested,
          source: 'requested',
          conflict: false,
          configPort: requested,
        }
      }
      const fallback = await allocateRandomPort()
      return {
        success: true,
        port: fallback ?? undefined,
        source: fallback === null ? 'none' : 'allocated',
        conflict: true,
        configPort: requested,
      }
    }

    // Reuse the previously-allocated port from state. On restart the same
    // port is still bound by our service mid-bootout; on a fresh start
    // after a stop, this keeps the port sticky.
    if (previous?.port !== undefined) {
      return {
        success: true,
        port: previous.port,
        source: 'state',
        conflict: false,
        configPort,
      }
    }

    if (configPort !== undefined) {
      const inUse = await isPortInUse(configPort)
      if (!inUse) {
        return {
          success: true,
          port: configPort,
          source: 'config',
          conflict: false,
          configPort,
        }
      }
      // Allocated fallback path used when the caller resolves the conflict.
      const fallback = await allocateRandomPort()
      return {
        success: true,
        port: fallback ?? undefined,
        source: fallback === null ? 'none' : 'allocated',
        conflict: true,
        configPort,
      }
    }

    // No config port and no state entry: pick any free port.
    const allocated = await allocateRandomPort()
    return {
      success: true,
      port: allocated ?? undefined,
      source: allocated === null ? 'none' : 'allocated',
      conflict: false,
      configPort,
    }
  }

  /**
   * Resolve the environment and command needed to launch a service on the
   * given host port.
   */
  private async buildLaunchSpec(
    name: string,
    config: ServiceConfig,
    effectivePort: number | undefined,
  ): Promise<
    | { ok: true; env: Record<string, string>; command: string }
    | { ok: false; message: string }
  > {
    // Docker services bind to the container port inside the container, while
    // the host port is published to the host via `-p hostPort:containerPort`.
    // Host services bind directly to the resolved port.
    const shared = this.findWorktreeSharedVolumes(config)
    if (shared) {
      return {
        ok: false,
        message: `Service "${name}" uses volumes shared across worktrees (${shared.volumes.join(', ')}) and can only run from the primary checkout at ${shared.primaryPath}`,
      }
    }

    const isDocker = this.isDockerService(config)
    const containerPort = isDocker
      ? (config.http?.containerPort ?? effectivePort)
      : undefined
    const boundPort = isDocker ? containerPort : effectivePort

    const envResult = await this.buildServiceEnvironment(name, {
      port: boundPort,
    })
    if (!envResult.success) {
      return { ok: false, message: envResult.message }
    }

    // Resolve the actual command to run. For docker services this is a
    // generated `docker run` invocation; the state snapshot keeps the original
    // command plus runtime/image so the reconciler can rebuild it identically.
    const runResult = this.buildRunCommand(name, config, {
      hostPort: effectivePort,
      containerPort,
      envKeys: Object.keys(envResult.env),
    })
    if (!runResult.ok) {
      return runResult
    }
    return { ok: true, env: envResult.env, command: runResult.command }
  }

  /**
   * Record the desired state and a snapshot of the config before launching
   * so the gateway, list output and the reconciler all see a single source
   * of truth instead of re-deriving it from .denvig.yml each time.
   *
   * @param options.foreground - Marks the start as a foreground run owned by
   *   the given process rather than a launchd-managed one.
   */
  private async recordServiceStart(
    name: string,
    config: ServiceConfig,
    options: {
      port: number | undefined
      domains?: string[]
      takeOver?: string[]
      foreground?: ForegroundRun
    },
  ): Promise<void> {
    const effectivePort = options.port
    // The domain set is either the caller-provided override (the CLI's
    // `--domains` flag / SDK `domains` option) or, when omitted, the domains
    // declared in the service config.
    const configuredDomains = this.configuredDomains(name)
    // A provided array is honoured verbatim, including an empty one: `[]`
    // means "claim nothing" (run on the port only, don't take over a route).
    // Only an omitted `domains` falls back to the configured domains.
    const domains = options.domains ?? configuredDomains
    await updateServiceState(this.project.id, name, {
      cwd: this.resolveServiceCwd(config),
      port: effectivePort,
      foreground: options.foreground,
      domains,
      desiredStatus: 'running',
      project: {
        id: this.project.id,
        slug: this.project.slug,
        name: this.project.name,
        path: this.project.path,
      },
      serviceName: name,
      config: {
        runtime: config.runtime,
        image: config.image,
        container: config.container,
        command: config.command,
        env: config.env,
        envFiles: config.envFiles,
        http: config.http,
        keepAlive: config.keepAlive,
        startOnBoot: config.startOnBoot,
      },
    })

    // Register gateway routes when the service has both a port and
    // domain(s). Any existing route is taken over and handed back to a
    // running owner when this service stops, unless `takeOver` leaves that
    // domain with the running service currently using it.
    if (effectivePort !== undefined && domains.length > 0) {
      const secure = config.http?.secure ?? false
      // Resolve the cert once per start so all routes for this service
      // share the same cert entry (typical for cnames sitting under a
      // single wildcard). Persisted into state.certs and referenced by
      // each route via the `cert` field.
      let certKey: string | undefined
      if (secure) {
        const certDir = await findCertForDomain(domains[0])
        if (certDir) {
          const sslPaths = await resolveSslPaths(certDir)
          if (sslPaths) {
            certKey = basename(certDir)
            await setCert(certKey, {
              dir: certDir,
              certPath: sslPaths.sslCertPath,
              keyPath: sslPaths.sslKeyPath,
              domains: domains,
            })
          }
        }
      }
      for (const domain of domains) {
        const mayTakeOver = options.takeOver?.includes(domain) ?? true
        if (!mayTakeOver && (await this.otherDomainOwner(name, domain))) {
          continue
        }
        await setGatewayRoute(domain, {
          project: this.project.id,
          service: name,
          port: effectivePort,
          host: config.http?.host,
          secure,
          defaultService: true,
          desiredStatus: 'running',
          cert: certKey,
        })
      }
    }
  }

  /**
   * The other running service a domain is currently routed to, or null when
   * it's free or already routed to this one.
   */
  private async otherDomainOwner(
    name: string,
    domain: string,
  ): Promise<DomainOwner | null> {
    const route = await getGatewayRoute(domain)
    if (route?.desiredStatus !== 'running') return null
    if (route.project === this.project.id && route.service === name) return null
    const owner = await getServiceState(route.project, route.service)
    if (owner?.desiredStatus !== 'running') return null
    if (!owner.domains.includes(domain)) return null
    return {
      service: route.service,
      projectSlug: owner.project?.slug,
      projectPath: owner.project?.path,
    }
  }

  /**
   * Domains declared for a service in its config.
   */
  private configuredDomains(name: string): string[] {
    const http = this.getServiceConfig(name)?.http
    return http?.domain ? [http.domain, ...(http.cnames ?? [])] : []
  }

  /**
   * Every domain a service declares or has been assigned, with who each one
   * is currently routed to.
   */
  async listDomains(name: string): Promise<ServiceDomain[]> {
    const state = await getServiceState(this.project.id, name)
    const recorded = state?.desiredStatus === 'running' ? state.domains : []
    const domains = new Set([...this.configuredDomains(name), ...recorded])
    return await Promise.all(
      [...domains].map(async (domain) => {
        const route = await getGatewayRoute(domain)
        return {
          domain,
          assigned:
            route?.desiredStatus === 'running' &&
            route.project === this.project.id &&
            route.service === name,
          usedBy: await this.otherDomainOwner(name, domain),
        }
      }),
    )
  }

  /**
   * Route a domain to a service on top of the ones it already has, taking it
   * over from any other service. A running service isn't restarted; a stopped
   * one is started.
   */
  async assignDomain(name: string, domain: string): Promise<ServiceResult> {
    // Keep the order: the first domain is the service's main address, and the
    // one its certificate is chosen for.
    return await this.updateDomains(name, domain, (domains) =>
      domains.includes(domain) ? domains : [...domains, domain],
    )
  }

  /**
   * Stop routing a domain to a service, handing it back to another running
   * service that declares it.
   */
  async unassignDomain(name: string, domain: string): Promise<ServiceResult> {
    const result = await this.updateDomains(name, null, (domains) =>
      domains.filter((existing) => existing !== domain),
    )
    if (result.success) {
      await releaseGatewayRoutesForService(this.project.id, name, [domain])
    }
    return result
  }

  private async updateDomains(
    name: string,
    takeOver: string | null,
    update: (domains: string[]) => string[],
  ): Promise<ServiceResult> {
    const resolution = await this.resolveServicePort(name)
    if (!resolution.success) {
      return { name, success: false, message: resolution.message }
    }
    const state = await getServiceState(this.project.id, name)
    const current =
      state?.desiredStatus === 'running'
        ? state.domains
        : this.configuredDomains(name)
    return await this.startService(name, {
      port: resolution.port,
      portResolved: true,
      domains: update(current),
      takeOver: takeOver ? [takeOver] : [],
    })
  }

  /**
   * The domains a running service was explicitly given when they differ from
   * the ones its config declared at the time, or undefined when it simply
   * follows its config. Pass it to `restartService` to keep an assignment.
   */
  async domainOverride(name: string): Promise<string[] | undefined> {
    const state = await getServiceState(this.project.id, name)
    if (state?.desiredStatus !== 'running') return undefined
    const http = state.config?.http
    const declared = http?.domain ? [http.domain, ...(http.cnames ?? [])] : []
    const followsConfig =
      declared.length === state.domains.length &&
      declared.every((domain) => state.domains.includes(domain))
    return followsConfig ? undefined : state.domains
  }

  /**
   * Start a specific service.
   *
   * @param options.port - Pre-resolved port to use for this service. When
   *   omitted, the manager resolves the port itself, auto-allocating a
   *   random port if the config port is busy.
   * @param options.domains - Explicit domains to route to this start,
   *   replacing the domains declared in the service config. Each domain is
   *   claimed unconditionally — any existing route is taken over and handed
   *   back to a running owner when this service stops. When omitted, the
   *   configured domains are used. Pass an empty array to start the service
   *   without claiming any domain (it runs on its port only and does not take
   *   over an existing route).
   * @param options.takeOver - The only domains that may be taken from another
   *   running service; others in use are left with their owner but still
   *   recorded, so they come back when it stops. When omitted, every domain
   *   is taken over.
   * @param options.reviveIfNotRunning - When the service is already
   *   bootstrapped with an unchanged plist but isn't currently running,
   *   bootout and bootstrap again to kick it (`true`, the default — what an
   *   explicit `start` wants). The reconciler passes `false`: a bootstrapped
   *   service's liveness is launchd's job (`KeepAlive` respawns it, one-shot
   *   services are meant to stay exited), so re-bootstrapping an unchanged
   *   plist is needless churn that fights launchd.
   */
  async startService(
    name: string,
    options?: {
      port?: number
      portResolved?: boolean
      domains?: string[]
      takeOver?: string[]
      reviveIfNotRunning?: boolean
    },
  ): Promise<ServiceResult> {
    const config = this.getServiceConfig(name)
    if (!config) {
      return {
        name,
        success: false,
        message: `Service "${name}" not found in configuration`,
      }
    }

    const foregroundBlock = await this.foregroundConflict(name)
    if (foregroundBlock) return foregroundBlock

    // Resolve effective port unless the caller has already done so. The
    // default behaviour silently falls back to a random port on conflict,
    // matching the user-chosen non-interactive default.
    let effectivePort = options?.port
    if (!options?.portResolved) {
      const resolved = await this.resolveServicePort(name)
      if (!resolved.success) {
        return { name, success: false, message: resolved.message }
      }
      if (resolved.conflict && resolved.source === 'none') {
        return {
          name,
          success: false,
          message: `Port ${resolved.configPort} is in use and no free port could be allocated`,
        }
      }
      effectivePort = resolved.port
    }

    const spec = await this.buildLaunchSpec(name, config, effectivePort)
    if (!spec.ok) {
      return { name, success: false, message: spec.message }
    }
    const { env, command: runCommand } = spec
    const label = this.getServiceLabel(name)

    const printInfo = await serviceBackend.print(label)
    const isBootstrapped = printInfo !== null
    // "Live" means the service has an active PID. A bootstrapped service
    // can still be dead (crashed and not yet restarted, exited cleanly,
    // etc.) — in which case we want to bootout and bootstrap again rather
    // than declaring it "already running".
    const isLive =
      printInfo !== null &&
      printInfo.pid !== undefined &&
      printInfo.state === 'running'

    await this.recordServiceStart(name, config, {
      port: effectivePort,
      domains: options?.domains,
      takeOver: options?.takeOver,
    })

    // Ensure denvig directories exist
    await this.ensureDenvigDirectories()

    // A fresh timestamped log file (and the `latest.log` / `latest.<host>.log`
    // symlinks pointing at it) is created only when launchd actually (re)opens
    // it below — on a genuine bootstrap or restart. A no-op start (an
    // already-running service whose plist is unchanged, which the reconciler
    // performs after every command for every running service) must leave the
    // existing symlinks pointing at the file the live process is still writing
    // to, rather than swapping them for a fresh empty file it will never touch.
    let logFilePath: string | undefined

    // Ensure the service config file (plist or systemd unit) exists
    const plistPath = this.getServiceConfigPath(name)
    const workingDirectory = this.resolveServiceCwd(config)

    // Ensure working directory exists (e.g. global services use auto-generated paths)
    await mkdir(workingDirectory, { recursive: true })

    // The service directory holds the wrapper script (written below) and the
    // log files. It must exist on every start, including no-op reconciles that
    // skip creating a fresh log, so create it explicitly rather than relying on
    // `createLogFile()` to make it as a side effect.
    await mkdir(this.getServiceDir(name), { recursive: true })

    // Create wrapper script so Login Items shows the script name instead of "zsh"
    const scriptPath = this.getServiceScriptPath(name)
    const scriptContent = generateServiceScript({
      command: runCommand,
      serviceName: name,
      projectPath: this.project.path,
      projectSlug: this.project.slug,
      workingDirectory,
      shell: serviceBackend.loginShell(),
    })
    let existingScriptContent: string | null = null
    try {
      existingScriptContent = await readFile(scriptPath, 'utf-8')
    } catch {
      // File doesn't exist yet
    }
    if (existingScriptContent !== scriptContent) {
      await writeFile(scriptPath, scriptContent, 'utf-8')
      await chmod(scriptPath, 0o755)
    }

    const plistContent = serviceBackend.renderConfig({
      label,
      programPath: scriptPath,
      workingDirectory,
      environmentVariables: env,
      standardOutPath: this.getStableLogPath(name),
      keepAlive: config.keepAlive ?? true,
      runAtLoad: config.startOnBoot ?? false,
    })

    // Only write plist if content changed to avoid macOS "new login item" popups
    let existingPlistContent: string | null = null
    try {
      existingPlistContent = await readFile(plistPath, 'utf-8')
    } catch {
      // File doesn't exist yet
    }
    const plistChanged = existingPlistContent !== plistContent
    // Diff the rendered config so callers can show *what* changed (and hence
    // why a running service needs restarting). Only when an earlier plist
    // existed — a freshly created one has nothing to compare against.
    const configDiff =
      plistChanged && existingPlistContent !== null
        ? diffLines(existingPlistContent, plistContent)
        : undefined

    // The plist is written only as part of an actual (re)bootstrap below, never
    // eagerly. Writing it without relaunching would let the on-disk plist run
    // ahead of the live process: a later reconcile would then see plist ==
    // desired and skip, leaving the process stuck on its old config forever.
    // Keeping the write paired with the bootstrap means an unchanged plist is a
    // reliable signal that the running process is already up to date.
    const writePlist = async () => {
      if (!plistChanged) return
      await mkdir(dirname(plistPath), { recursive: true })
      await writeFile(plistPath, plistContent, 'utf-8')
    }

    // Enable service so launchd will start it (reverses disable from stop)
    await serviceBackend.enable(label)

    // Bootstrap or reload using the config file from the service manager's
    // directory (~/Library/LaunchAgents or ~/.config/systemd/user).
    // The reconciler relies on this being idempotent: if the plist is
    // unchanged and the service is already bootstrapped, do nothing.
    if (!isBootstrapped) {
      logFilePath = await this.createLogFile(name)
      await writePlist()
      const bootstrapResult = await serviceBackend.bootstrap(plistPath)
      if (!bootstrapResult.success) {
        return {
          name,
          success: false,
          message: `Failed to bootstrap service: ${bootstrapResult.output}`,
        }
      }
    } else if (isLive && !plistChanged) {
      // The service is already running with an up-to-date plist. Domains live
      // in the gateway routes, not the plist, so a domain-only change leaves
      // the plist untouched: the routes were written to state above and the
      // caller refreshes the gateway, applying the change without interrupting
      // the process. Nothing to restart.
      return {
        name,
        success: true,
        message: 'Service already running; refreshed gateway',
        alreadyRunning: true,
      }
    } else if (plistChanged || options?.reviveIfNotRunning !== false) {
      // Restart by booting out and bootstrapping again. This covers a running
      // service whose plist actually changed (a new port, command or env can
      // only take effect by relaunching the process), a bootstrapped-but-dead
      // service being revived on an explicit start, or a dead service whose
      // plist changed. The reconciler opts out of revival
      // (`reviveIfNotRunning: false`): a bootstrapped service's liveness is
      // launchd's to manage, so it leaves an unchanged plist alone — but a
      // genuine config change is still applied here.
      const bootoutResult = await serviceBackend.bootout(label)
      if (!bootoutResult.success) {
        return {
          name,
          success: false,
          message: `Failed to bootout service: ${bootoutResult.output}`,
        }
      }

      // sleep for 1 second to allow bootout to complete
      await new Promise((resolve) => setTimeout(resolve, 1000))
      logFilePath = await this.createLogFile(name)
      await writePlist()
      const bootstrapResult = await serviceBackend.bootstrap(plistPath)
      if (!bootstrapResult.success) {
        return {
          name,
          success: false,
          message: `Failed to bootstrap service: ${bootstrapResult.output}`,
        }
      }
    } else {
      // Bootstrapped, idle, unchanged plist and the reconciler opted out of
      // revival — nothing to do.
      return {
        name,
        success: true,
        message: 'Service already running with current config',
        alreadyRunning: true,
      }
    }

    // Append Service Started entry to the new log file
    if (logFilePath) {
      try {
        const timestamp = new Date().toISOString()
        await appendFile(
          logFilePath,
          `[${timestamp}] Service Started\n`,
          'utf-8',
        )
      } catch {
        // ignore logging errors
      }
    }

    return {
      name,
      success: true,
      message: 'Service started successfully',
      configDiff,
    }
  }

  /**
   * Stop a specific service.
   *
   * @param options.keepRoutes - Keep the service's gateway routes registered
   *   instead of releasing them. Used by restart, where the service comes
   *   straight back up and should retain its domains (including claims taken
   *   from other services).
   */
  async stopService(
    name: string,
    options?: { keepRoutes?: boolean },
  ): Promise<ServiceResult> {
    const config = this.getServiceConfig(name)
    if (!config) {
      return {
        name,
        success: false,
        message: `Service "${name}" not found in configuration`,
      }
    }

    const foregroundBlock = await this.foregroundConflict(name)
    if (foregroundBlock) return foregroundBlock

    const label = this.getServiceLabel(name)
    const isBootstrapped = await this.isServiceBootstrapped(name)

    if (!isBootstrapped) {
      return {
        name,
        success: false,
        message: `Service "${name}" is not running`,
      }
    }

    // For startOnBoot services, use stop() to keep them registered for next boot
    // For regular services, use bootout() to fully unload them
    let shouldReconfigureGateway = false
    if (config.startOnBoot) {
      const result = await serviceBackend.stop(label)
      if (!result.success) {
        return {
          name,
          success: false,
          message: `Failed to stop service: ${result.output}`,
        }
      }
      // Keep plist file so service starts on next boot
    } else {
      const result = await serviceBackend.bootout(label)
      if (!result.success) {
        return {
          name,
          success: false,
          message: `Failed to stop service: ${result.output}`,
        }
      }
      // Disable so launchd won't auto-start on login (plist stays for next manual start)
      await serviceBackend.disable(label)
      shouldReconfigureGateway = true
    }

    // Append Service Stopped entry to current log (via latest symlink)
    try {
      const timestamp = new Date().toISOString()
      await appendFile(
        this.getLogPath(name),
        `[${timestamp}] Service Stopped\n`,
        'utf-8',
      )
    } catch {
      // ignore logging errors
    }

    // Mark the service stopped in state so its port becomes available to
    // other services, while keeping the allocation around so a restart can
    // reclaim the same port if it's still free. Gateway routes are then
    // released: claimed domains are handed back to the running service that
    // originally declared them; everything else is marked stopped so nginx
    // stops proxying it.
    await markServiceStopped(this.project.id, name)
    if (options?.keepRoutes !== true) {
      await releaseGatewayRoutesForService(this.project.id, name)
    }

    // Reconfigure the gateway after the routes are marked stopped so the
    // regenerated nginx configs no longer include this service.
    if (shouldReconfigureGateway) {
      await this.reconfigureGateway()
    }

    return {
      name,
      success: true,
      message: 'Service stopped successfully',
    }
  }

  /**
   * Restart a specific service.
   */
  async restartService(
    name: string,
    options?: {
      port?: number
      portResolved?: boolean
      domains?: string[]
      takeOver?: string[]
    },
  ): Promise<ServiceResult> {
    const config = this.getServiceConfig(name)
    if (!config) {
      return {
        name,
        success: false,
        message: `Service "${name}" not found in configuration`,
      }
    }

    const foregroundBlock = await this.foregroundConflict(name)
    if (foregroundBlock) return foregroundBlock

    const isBootstrapped = await this.isServiceBootstrapped(name)

    // Stop the service if bootstrapped. Routes are kept registered so the
    // restarted service retains its domains — including a dynamically
    // assigned domain or a claim taken from another service.
    if (isBootstrapped) {
      const stopResult = await this.stopService(name, { keepRoutes: true })
      if (!stopResult.success) {
        return stopResult
      }
    }

    // Start the service
    return await this.startService(name, options)
  }

  /**
   * The live foreground run for a service (see `services run`), or null when
   * the service isn't attached to a terminal.
   */
  async getForegroundRun(name: string): Promise<ForegroundRun | null> {
    return activeForegroundRun(await getServiceState(this.project.id, name))
  }

  /**
   * A failed result when the service is running in the foreground. A
   * foreground run is owned by its terminal, so launchd lifecycle commands
   * must not start a second copy or tear it down underneath it.
   */
  private async foregroundConflict(
    name: string,
  ): Promise<ServiceResult | null> {
    const foreground = await this.getForegroundRun(name)
    if (!foreground) return null
    return {
      name,
      success: false,
      message: `Service "${name}" is running in the foreground (pid ${foreground.pid}); press Ctrl+C in that terminal to stop it first`,
    }
  }

  /**
   * Prepare a service to run in the foreground of the current process
   * instead of under launchd. Records the run in state (so the gateway routes
   * its domains and the reconciler leaves it alone) and returns what the
   * caller should spawn. The caller must call `finishForegroundRun` once the
   * process exits.
   *
   * Fails when the service is already running, either under launchd or in
   * another foreground session.
   *
   * @param options.port - Pre-resolved port to run the service on.
   * @param options.domains - Domains to route to this run; see `startService`.
   */
  async prepareForegroundRun(
    name: string,
    options: { port: number | undefined; domains?: string[] },
  ): Promise<
    | {
        success: true
        command: string
        cwd: string
        env: Record<string, string>
      }
    | { success: false; message: string }
  > {
    const config = this.getServiceConfig(name)
    if (!config) {
      return {
        success: false,
        message: `Service "${name}" not found in configuration`,
      }
    }

    const foregroundBlock = await this.foregroundConflict(name)
    if (foregroundBlock) {
      return { success: false, message: foregroundBlock.message }
    }

    const label = this.getServiceLabel(name)
    const printInfo = await serviceBackend.print(label)
    if (printInfo?.pid !== undefined && printInfo.state === 'running') {
      return {
        success: false,
        message: `Service "${name}" is already running in the background (pid ${printInfo.pid})`,
      }
    }
    // A bootstrapped-but-idle agent could be respawned by launchd
    // (`KeepAlive`) mid-run and fight over the port, so unload it first.
    if (printInfo) {
      await serviceBackend.bootout(label)
    }

    const spec = await this.buildLaunchSpec(name, config, options.port)
    if (!spec.ok) {
      return { success: false, message: spec.message }
    }

    const cwd = this.resolveServiceCwd(config)
    await mkdir(cwd, { recursive: true })

    await this.recordServiceStart(name, config, {
      port: options.port,
      domains: options.domains,
      foreground: { pid: process.pid, startedAt: new Date().toISOString() },
    })

    return { success: true, command: spec.command, cwd, env: spec.env }
  }

  /**
   * Clean up after a foreground run exits: mark the service stopped, release
   * its gateway routes and regenerate the gateway config.
   */
  async finishForegroundRun(name: string): Promise<void> {
    await markServiceStopped(this.project.id, name)
    await releaseGatewayRoutesForService(this.project.id, name)
    await this.reconfigureGateway()
  }

  /**
   * Get the status of a specific service.
   */
  async getServiceStatus(name: string): Promise<ServiceStatus | null> {
    const config = this.getServiceConfig(name)
    if (!config) {
      return null
    }

    const label = this.getServiceLabel(name)
    const info = await serviceBackend.print(label)

    if (!info) {
      return {
        name,
        running: false,
        command: this.getDisplayCommand(config),
        cwd: this.resolveServiceCwd(config),
        logPath: this.getLogPath(name),
      }
    }

    // Read recent logs
    const logs = await this.getRecentLogs(name, 20)

    return {
      name,
      running: info.state === 'running',
      pid: info.pid,
      command: this.getDisplayCommand(config),
      cwd: this.resolveServiceCwd(config),
      logs,
      logPath: this.getLogPath(name),
      lastExitCode: info.lastExitCode,
    }
  }

  /**
   * Start all services.
   */
  async startAll(): Promise<ServiceResult[]> {
    const serviceNames = this.launchableServices().map(([name]) => name)

    return await Promise.all(
      serviceNames.map((name) => this.startService(name)),
    )
  }

  /**
   * Stop all running services.
   */
  async stopAll(): Promise<ServiceResult[]> {
    const services = this.project.config.services || {}
    const serviceNames = Object.keys(services)

    // First, check which services are bootstrapped (in parallel)
    const bootstrapChecks = await Promise.all(
      serviceNames.map(async (name) => ({
        name,
        isBootstrapped: await this.isServiceBootstrapped(name),
      })),
    )

    // Filter to only bootstrapped services
    const bootstrappedServices = bootstrapChecks
      .filter((check) => check.isBootstrapped)
      .map((check) => check.name)

    // Stop all bootstrapped services in parallel
    return await Promise.all(
      bootstrappedServices.map((name) => this.stopService(name)),
    )
  }

  /**
   * Restart all services (only those currently bootstrapped).
   */
  async restartAll(): Promise<ServiceResult[]> {
    const services = this.project.config.services || {}
    const serviceNames = Object.keys(services)

    // First, check which services are bootstrapped (in parallel)
    const bootstrapChecks = await Promise.all(
      serviceNames.map(async (name) => ({
        name,
        isBootstrapped: await this.isServiceBootstrapped(name),
      })),
    )

    // Filter to only bootstrapped services
    const bootstrappedServices = bootstrapChecks
      .filter((check) => check.isBootstrapped)
      .map((check) => check.name)

    // Restart all bootstrapped services in parallel
    return await Promise.all(
      bootstrappedServices.map((name) => this.restartService(name)),
    )
  }

  /**
   * Teardown all services for this project.
   * Stops all services, removes them from the service manager, and deletes
   * their config files.
   * @param options.removeLogs - Also remove log files (default: false)
   */
  async teardownAll(options?: {
    removeLogs?: boolean
  }): Promise<ServiceResult[]> {
    const results: ServiceResult[] = []
    const labelPrefix = `denvig.${this.project.id}.`
    const successfullyRemovedLabels: string[] = []

    // Get all denvig services for this project from the service manager
    const allServices = await serviceBackend.list(labelPrefix)

    // Bootout all services from the service manager
    for (const service of allServices) {
      const bootoutResult = await serviceBackend.bootout(service.label)
      const serviceName = service.label.replace(labelPrefix, '')

      if (!bootoutResult.success) {
        results.push({
          name: serviceName,
          success: false,
          message: `Failed to bootout: ${bootoutResult.output}`,
        })
      } else {
        successfullyRemovedLabels.push(service.label)
        results.push({
          name: serviceName,
          success: true,
          message: `Service removed from ${serviceBackend.kind()}`,
        })
      }
    }

    // Stopped services aren't loaded but can still have an installed config
    // file (eg. a stopped start-on-boot unit stays enabled), so remove those
    // too. Nothing is running for them, so there's nothing to bootout.
    const loadedLabels = new Set(allServices.map((service) => service.label))
    for (const label of await serviceBackend.installedLabels(labelPrefix)) {
      if (loadedLabels.has(label)) continue
      successfullyRemovedLabels.push(label)
      results.push({
        name: label.replace(labelPrefix, ''),
        success: true,
        message: 'Removed stopped service config',
      })
    }

    // Only remove config files for services that were successfully booted out
    await serviceBackend.uninstall(successfullyRemovedLabels)

    // Optionally remove log files for successfully removed services
    if (options?.removeLogs && successfullyRemovedLabels.length > 0) {
      const denvigDir = this.getDenvigHomeDir()
      const logsDir = resolve(denvigDir, 'logs')

      // Extract service IDs from labels (format: denvig.{projectId}.{serviceName})
      const serviceIds = successfullyRemovedLabels.map((label) =>
        label.replace('denvig.', ''),
      )

      await Promise.all(
        serviceIds.flatMap((serviceId) => [
          // Remove new-format service log directory
          rm(resolve(denvigDir, 'services', serviceId), {
            recursive: true,
            force: true,
          }).catch(() => {}),
          // Remove old-format log files for backward compatibility
          unlink(resolve(logsDir, `${serviceId}.log`)).catch(() => {}),
          unlink(resolve(logsDir, `${serviceId}.error.log`)).catch(() => {}),
        ]),
      )
    }

    // Remove state and gateway-route entries for services that were
    // successfully torn down. Routes are released first so domains claimed
    // from another running service are handed back to it; whatever this
    // service still owns afterwards is removed outright.
    for (const label of successfullyRemovedLabels) {
      const serviceName = label.replace(labelPrefix, '')
      await releaseGatewayRoutesForService(this.project.id, serviceName)
      await removeGatewayRoutesForService(this.project.id, serviceName)
      await removeServiceState(this.project.id, serviceName)
    }

    // Reconfigure gateway to remove this project's nginx configs
    await this.reconfigureGateway()

    return results
  }

  /**
   * Check if a service is bootstrapped (loaded in the service manager).
   */
  async isServiceBootstrapped(name: string): Promise<boolean> {
    const label = this.getServiceLabel(name)
    const info = await serviceBackend.print(label)
    return info !== null
  }

  /**
   * Normalize a string for use in service labels and filenames.
   * Replaces special characters with safe alternatives.
   */
  private normalizeForLabel(str: string): string {
    return normalizeServiceLabel(str)
  }

  /**
   * Get the service label for serviceBackend.
   * Format: denvig.[projectId].[serviceName]
   */
  getServiceLabel(name: string): string {
    const normalizedName = this.normalizeForLabel(name)
    return `denvig.${this.project.id}.${normalizedName}`
  }

  /**
   * Get the denvig directory path.
   */
  getDenvigHomeDir(): string {
    return resolve(homedir(), '.denvig')
  }

  /**
   * Get the service config file path: a launchd plist on macOS or a systemd
   * user unit on Linux.
   */
  getServiceConfigPath(name: string): string {
    return serviceBackend.configPath(this.getServiceLabel(name))
  }

  /**
   * Get the service config file path.
   *
   * @deprecated Use `getServiceConfigPath`, which also covers systemd units.
   */
  getPlistPath(name: string): string {
    return this.getServiceConfigPath(name)
  }

  /**
   * Get the service-specific directory.
   * Format: ~/.denvig/services/[projectId].[serviceName]/
   */
  getServiceDir(name: string): string {
    const normalizedName = this.normalizeForLabel(name)
    const serviceId = `${this.project.id}.${normalizedName}`
    return resolve(this.getDenvigHomeDir(), 'services', serviceId)
  }

  /**
   * Get the service-specific log directory.
   * Format: ~/.denvig/services/[projectId].[serviceName]/logs/
   */
  getServiceLogDir(name: string): string {
    return resolve(this.getServiceDir(name), 'logs')
  }

  /**
   * Get the path to the service wrapper script.
   * Includes the project slug in the filename for git provider projects so
   * Login Items shows a meaningful name (e.g. "denvig-marcqualie-myapp-api").
   */
  getServiceScriptPath(name: string): string {
    const normalizedName = this.normalizeForLabel(name)
    const slug = this.project.slug
    const providerSlug = slug.startsWith('local:')
      ? null
      : slug.match(/^[a-z][a-z0-9-]*:(.+)$/)?.[1]
    const slugPrefix = providerSlug ? `${providerSlug.replace('/', '-')}-` : ''
    return resolve(
      this.getServiceDir(name),
      `denvig-${slugPrefix}${normalizedName}`,
    )
  }

  /**
   * Get the stable log path used by the plist StandardOutPath.
   * This is a symlink that always points to the current timestamped log file.
   * Format: ~/.denvig/services/[serviceId]/logs/latest.log
   */
  getStableLogPath(name: string): string {
    return resolve(this.getServiceLogDir(name), 'latest.log')
  }

  /**
   * Get the log file path (symlink to latest log for this host).
   * Format: ~/.denvig/services/[serviceId]/logs/latest.[hostname].log
   */
  getLogPath(name: string, _type?: 'stdout' | 'stderr'): string {
    const host = hostname()
    return resolve(this.getServiceLogDir(name), `latest.${host}.log`)
  }

  /**
   * Create a new timestamped log file and update the latest symlink.
   * Returns the absolute path to the new log file.
   */
  async createLogFile(name: string): Promise<string> {
    const logDir = this.getServiceLogDir(name)
    await mkdir(logDir, { recursive: true })

    const timestamp = Math.floor(Date.now() / 1000)
    const logFilename = `${timestamp}.log`
    const logPath = resolve(logDir, logFilename)

    // Create empty log file
    await writeFile(logPath, '', 'utf-8')

    // Update symlinks (relative so they work if home dir moves)
    const stableSymlinkPath = this.getStableLogPath(name)
    const hostSymlinkPath = this.getLogPath(name)
    await Promise.all(
      [stableSymlinkPath, hostSymlinkPath].map(async (link) => {
        try {
          await unlink(link)
        } catch {
          // Symlink may not exist yet
        }
        await symlink(logFilename, link)
      }),
    )

    await this.pruneOldLogFiles(logDir)

    return logPath
  }

  /**
   * Remove old timestamped log files, keeping only the most recent ones.
   * Symlinks (latest.log, latest.[hostname].log) are always preserved.
   */
  private async pruneOldLogFiles(logDir: string, keep = 10): Promise<void> {
    try {
      const entries = await readdir(logDir)
      const timestamped = entries
        .filter((name) => /^\d+\.log$/.test(name))
        .sort()
        .reverse()

      await Promise.all(
        timestamped
          .slice(keep)
          .map((name) => unlink(resolve(logDir, name)).catch(() => {})),
      )
    } catch {
      // Ignore pruning errors - they should never block service startup
    }
  }

  /**
   * Ensure denvig directories exist.
   */
  async ensureDenvigDirectories(): Promise<void> {
    const denvigDir = this.getDenvigHomeDir()
    await mkdir(resolve(denvigDir, 'logs'), { recursive: true })
  }

  /**
   * Get recent log lines from a service.
   */
  async getRecentLogs(name: string, lines: number): Promise<string[]> {
    try {
      const logPath = this.getLogPath(name)
      const content = await readFile(logPath, 'utf-8')
      const allLines = content.trim().split('\n')
      return allLines.slice(-lines)
    } catch {
      return []
    }
  }

  /**
   * Resolve the absolute working directory for a service.
   */
  private resolveServiceCwd(config: ServiceConfig): string {
    return resolve(this.project.path, config.cwd || '.')
  }

  /**
   * Get the configuration for a specific service.
   */
  getServiceConfig(name: string): ServiceConfig | undefined {
    return this.project.config.services?.[name]
  }

  /**
   * Rebuild all gateway nginx configs across all projects.
   * Removes stale configs and regenerates from current service definitions.
   */
  async reconfigureGateway(): Promise<void> {
    const result = await configureGateway()
    if (!result.success) {
      console.warn(`[gateway] ${result.message}`)
    }
  }

  /**
   * Get the canonical URL where a service can be accessed. Returns the
   * domain URL for the first routed domain this service currently owns —
   * preferring the domains recorded in state for this start (which may be
   * an explicit `--domains` override) and falling back to the configured
   * domains; otherwise (or when no domain is routed) falls back to a direct
   * `http://localhost:<port>` URL.
   */
  async getServiceUrl(name: string): Promise<string | null> {
    const config = this.getServiceConfig(name)
    if (!config) return null

    if (config.http) {
      const protocol = config.http.secure ? 'https' : 'http'
      const ownsRunningRoute = async (domain: string): Promise<boolean> => {
        const route = await getGatewayRoute(domain)
        return (
          route?.project === this.project.id &&
          route?.service === name &&
          route?.desiredStatus === 'running'
        )
      }

      const state = await getServiceState(this.project.id, name)
      const configuredDomains = config.http.domain
        ? [config.http.domain, ...(config.http.cnames ?? [])]
        : []
      // An explicit empty array in state means "claim nothing" — honour it
      // verbatim so the canonical URL falls back to the localhost form. Only
      // an absent `domains` (state never recorded) uses the configured set.
      const candidates = state?.domains ?? configuredDomains
      for (const domain of candidates) {
        if (await ownsRunningRoute(domain)) {
          return `${protocol}://${domain}`
        }
      }
    }

    return await this.getServiceLocalUrl(name)
  }

  /**
   * Get the direct localhost URL for a service (`http://localhost:<port>`),
   * or null if there's no effective port yet.
   */
  async getServiceLocalUrl(name: string): Promise<string | null> {
    const port = await this.getEffectivePort(name)
    return port !== undefined ? `http://localhost:${port}` : null
  }

  /**
   * Get the effective runtime port for a service, considering state-tracked
   * allocations first and falling back to the config port. Services without
   * an `http` block never have a port, even when an older version recorded
   * one in state.
   */
  async getEffectivePort(name: string): Promise<number | undefined> {
    const config = this.getServiceConfig(name)
    if (!config?.http) return undefined
    const state = await getServiceState(this.project.id, name)
    if (state?.port !== undefined) return state.port
    return config.http.port
  }

  /**
   * Check if a service config file (plist or systemd unit) exists.
   */
  async serviceConfigExists(name: string): Promise<boolean> {
    try {
      await access(this.getServiceConfigPath(name))
      return true
    } catch {
      return false
    }
  }

  /**
   * Get a unified service response for a service.
   * Returns null if the service is not found in configuration.
   * @param name - Service name
   * @param options.includeLogs - Whether to include recent logs (default: false)
   * @param options.logLines - Number of log lines to include (default: 20)
   * @param options.serviceList - Pre-fetched service manager list for batch operations (avoids N shell calls)
   */
  async getServiceResponse(
    name: string,
    options?: {
      includeLogs?: boolean
      logLines?: number
      serviceList?: ServiceListItem[]
    },
  ): Promise<ServiceResponse | null> {
    const config = this.getServiceConfig(name)
    if (!config) {
      return null
    }

    const label = this.getServiceLabel(name)

    let status: 'running' | 'error' | 'stopped' = 'stopped'
    let pid: number | null = null
    let lastExitCode: number | null = null

    // If serviceList is provided, use it for fast batch lookup
    if (options?.serviceList) {
      const listItem = options.serviceList.find((item) => item.label === label)
      if (listItem) {
        pid = listItem.pid === '-' ? null : listItem.pid
        lastExitCode = listItem.status

        if (pid !== null) {
          // Has a PID, so it's running
          status = lastExitCode !== 0 ? 'error' : 'running'
        } else {
          // No PID but in list - check exit code
          status = lastExitCode !== 0 ? 'error' : 'stopped'
        }
      }
      // If not in list, status remains 'stopped'
    } else {
      // Fallback to an individual print call (slower)
      // First check if plist exists to avoid unnecessary shell calls
      const hasPlist = await this.serviceConfigExists(name)
      if (hasPlist) {
        const info = await serviceBackend.print(label)
        if (info) {
          pid = info.pid ?? null
          lastExitCode = info.lastExitCode ?? null

          if (info.state === 'running') {
            // Check for error state (running but with non-zero exit code)
            if (lastExitCode !== null && lastExitCode !== 0) {
              status = 'error'
            } else {
              status = 'running'
            }
          }
        }
      }
    }

    // A foreground run isn't known to the service manager, so fall back to state.
    if (status !== 'running') {
      const foreground = await this.getForegroundRun(name)
      if (foreground) {
        status = 'running'
        pid = foreground.pid
      }
    }

    const effectivePort = await this.getEffectivePort(name)
    const response: ServiceResponse = {
      name,
      project: {
        id: this.project.id,
        slug: this.project.slug,
        name: this.project.name,
        path: this.project.path,
      },
      status,
      pid,
      url: await this.getServiceUrl(name),
      localUrl: await this.getServiceLocalUrl(name),
      port: effectivePort ?? null,
      configPort: config.http?.port ?? null,
      command: this.getDisplayCommand(config),
      cwd: this.resolveServiceCwd(config),
      logPath: this.getLogPath(name),
      envFiles: (config.envFiles ?? DEFAULT_ENV_FILES).map((f) =>
        resolve(this.resolveServiceCwd(config), f),
      ),
      lastExitCode,
    }

    if (options?.includeLogs) {
      response.logs = await this.getRecentLogs(name, options.logLines ?? 20)
    }

    return response
  }
}
