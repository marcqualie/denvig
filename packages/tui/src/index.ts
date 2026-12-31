/**
 * `@denvig/tui` — interactive terminal UIs for denvig, built on `tui`.
 *
 * @module
 */

export { tailFile } from './lib/tail.ts'
export { createServicesApp, runServicesTui } from './services/app.ts'
export { DEFAULT_FILTERS, toListOptions } from './services/filters.ts'

export type {
  ServiceCheckout,
  ServiceDomain,
  ServiceFilters,
  ServiceListOptions,
  ServicesSource,
  ServicesTuiOptions,
} from './services/types.ts'
