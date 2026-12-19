import type { ComponentType, ReactNode } from 'react'
import type { ErasedAdminOperationSpec } from '../admin/control-plane/contracts.ts'
import type { AuthLifecycleHooks } from './auth-hooks.ts'

export type LegacyAdminNavGroup = 'operations' | 'extensions'
export type CanonicalAdminNavGroup = 'insights' | 'users' | 'billing' | 'content' | 'system'
export type AdminNavGroup = CanonicalAdminNavGroup | LegacyAdminNavGroup

export type AdminNavBadgeKey =
  | 'pendingReviews'
  | 'openTickets'
  | 'failedMediaJobs'
  | 'pendingApprovals'
  | 'updatesBehind'

export interface AdminNavItem {
  id: string
  group: AdminNavGroup
  label: string
  labelKey?: string
  to: string
  icon?: string
  permission?: string
  badgeKey?: AdminNavBadgeKey
  order?: number
}

export interface TimelineEvent {
  id: string
  kind: string
  timestampMs: number
  kindRank?: number
  title: string
  summary?: string
  href?: string
  meta?: Record<string, string | number | boolean | null>
}

export interface TimelineQuery {
  userId: string
  accountId?: string
  accountIds?: readonly string[]
  cursor?: string | null
  direction?: 'asc' | 'desc'
  boundaryMs?: number | null
  kinds?: readonly string[]
  limit: number
}

export interface AdminTimelineProvider {
  id: string
  /** Lower rank breaks ties earlier within the same millisecond (causality order). */
  kindRank?: number
  supportedKinds?: readonly string[]
  fetchEvents: (query: TimelineQuery, env: Record<string, unknown>) => Promise<TimelineEvent[]>
}

export type SettingFieldType =
  | 'string'
  | 'boolean'
  | 'number'
  | 'secret'
  | 'url'
  | 'select'
  | 'textarea'
  | 'json'

export interface SettingFieldCondition {
  readonly key: string
  readonly equals?: string | boolean | number
  readonly in?: readonly (string | boolean | number)[]
}

export interface SettingFieldSchema {
  key: string
  label: string
  description?: string
  type: SettingFieldType
  /** When true, value is encrypted at rest (`enc:v1:`) and masked in admin responses. */
  secret?: boolean
  /** When true, value is safe to expose to unauthenticated browser clients. */
  publicVisible?: boolean
  /** Secret keys that MUST be resupplied in plaintext whenever this URL/endpoint key changes. */
  endpointSecretKeys?: readonly string[]
  /** Conditional visibility driven by another field in the same settings store. */
  showWhen?: SettingFieldCondition
  /** When true, UI persists immediately on change without wiping unsaved edits in other fields. */
  instantSave?: boolean
  /** Read-only informational status field (never written to DB). */
  readOnly?: boolean
  placeholder?: string
  defaultValue?: string | number | boolean
  options?: readonly { label: string; value: string }[]
}

export interface SettingTestFieldSpec {
  readonly name: string
  readonly label: string
  readonly type: 'string' | 'email' | 'select' | 'textarea'
  readonly required?: boolean
  readonly placeholder?: string
  readonly defaultValue?: string
  readonly options?: readonly { label: string; value: string }[]
}

export interface SettingTestSpec {
  readonly id: string
  readonly groupId: string
  readonly title: string
  readonly description: string
  readonly fields: readonly SettingTestFieldSpec[]
}

/** Alias exported for Admin Settings UI components and downstream plugin test specs. */
export type AdminTestSpec = SettingTestSpec

export interface SettingGroupSchema {
  id: string
  label: string
  description?: string
  order?: number
  testAction?: string
  /** Optional custom React panel identifier rendered inside the Settings group (e.g. 'appearance-gallery'). */
  customRenderer?: 'appearance-gallery' | 'custom-kv'
  fields: readonly SettingFieldSchema[]
}

export interface AdminUserDetailSection {
  readonly id: string
  readonly label: string
  readonly order?: number
  readonly permission?: string
  readonly Component: ComponentType<{ userId: string; accountId?: string }>
}

export interface AdminPluginManifest {
  navItems?: readonly AdminNavItem[]
  timelineProviders?: readonly AdminTimelineProvider[]
  overviewCards?: readonly ComponentType[]
  userDetailSections?: readonly AdminUserDetailSection[]
  settingsGroups?: readonly SettingGroupSchema[]
  testSpecs?: readonly SettingTestSpec[]
  operations?: readonly ErasedAdminOperationSpec[]
}

export interface AccountNavItem {
  id: string
  label: string
  to: string
  order?: number
}

export interface AccountPluginManifest {
  navItems?: readonly AccountNavItem[]
}

export interface WorkerModuleHandlers {
  fetch?: (
    request: Request,
    env: Record<string, unknown>,
    ctx: unknown,
    next: () => Promise<Response>,
  ) => Promise<Response>
  queue?: (batch: unknown, env: Record<string, unknown>, ctx: unknown) => Promise<void>
  scheduled?: (controller: unknown, env: Record<string, unknown>, ctx: unknown) => Promise<void>
}

export interface RootSlotsManifest {
  nav?: readonly ComponentType[]
  footer?: readonly ComponentType[]
  providers?: readonly ComponentType<{ children: ReactNode }>[]
}

export interface ModuleMigrationSpec {
  dir: string
  table: string
}

/**
 * Declarative StarterModule plugin contract (SOLID OCP/DIP extension center).
 * Feature modules declare their Worker middlewares, UI root slots, Admin/Account manifests,
 * auth lifecycle hooks, dynamic runtime settings schemas, and D1 migration descriptors without
 * regex-patching base files.
 */
export interface StarterModule {
  id: string
  order: number
  worker?: WorkerModuleHandlers
  rootSlots?: RootSlotsManifest
  admin?: AdminPluginManifest
  account?: AccountPluginManifest
  authHooks?: AuthLifecycleHooks
  settings?: readonly SettingGroupSchema[]
  migrations?: readonly ModuleMigrationSpec[]
}

export function normalizeAdminNavGroup(group: AdminNavGroup): CanonicalAdminNavGroup {
  if (group === 'operations') return 'billing'
  if (group === 'extensions') return 'content'
  return group
}
