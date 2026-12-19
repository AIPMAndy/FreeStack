import {
  assignUserRole,
  createPermission,
  createRole,
  deactivateRole,
  deletePermission,
  listPermissions,
  listRoles,
  setRolePermissions,
  unassignUserRole,
  updatePermission,
  updateRole,
} from '../rbac.ts'
import { readReport } from '../report.ts'
import {
  createAdminRuntimeConfigStore,
  readAdminSettingsSnapshot,
  runAdminSettingTest,
  updateAdminSettings,
} from '../settings-test.ts'
import { buildMailPreviewHtml, type MailPreviewKind, type MailPreviewLocale } from '../ui/mail-preview.ts'
import { checkStarterUpdates } from '../updates.ts'
import {
  AdminOperationError,
  defineAdminOperation,
  type AdminDatabase,
  type ErasedAdminOperationSpec,
} from '../control-plane/contracts.ts'
import { listAdminExecutions } from '../control-plane/idempotency.ts'
import {
  arr,
  bool,
  enumOf,
  int,
  nullable,
  optional,
  recordOf,
  str,
  strictObject,
} from '../control-plane/schema.ts'


type RenderMailTemplateFn = (
  kind: MailPreviewKind,
  language: string,
  params: {
    actionUrl: string
    brandName?: string | null
    brandLogoUrl?: string | null
    supportEmail?: string | null
  },
) => { subject: string; text: string; html: string }

interface CommerceMailTemplatesModule {
  readonly renderMailTemplate?: RenderMailTemplateFn
}

let cachedCommerceMailRender: RenderMailTemplateFn | null | undefined

function loadCommerceMailRender(): RenderMailTemplateFn | null {
  if (cachedCommerceMailRender !== undefined) return cachedCommerceMailRender
  cachedCommerceMailRender = null
  try {
    const modules = import.meta.glob('../../commerce/mail/templates.ts', { eager: true }) as Record<
      string,
      CommerceMailTemplatesModule
    >
    for (const mod of Object.values(modules)) {
      if (mod && typeof mod.renderMailTemplate === 'function') {
        cachedCommerceMailRender = mod.renderMailTemplate
        break
      }
    }
  } catch {
    cachedCommerceMailRender = null
  }
  return cachedCommerceMailRender
}

function requireDb(db: AdminDatabase | null): AdminDatabase {
  if (!db) {
    throw new AdminOperationError('database_unavailable', 'D1 database is not bound in this environment', 503)
  }
  return db
}

const emptySchema = strictObject({})
const analyticsReportSchema = strictObject({ days: optional(int({ min: 7, max: 30 })) })
const createRoleSchema = strictObject({
  code: str({ min: 2, max: 64 }),
  name: str({ min: 1, max: 80 }),
  description: optional(str({ max: 240 })),
  permissions: optional(arr(str({ min: 1, max: 96 }), { max: 100 })),
})
const updateRoleSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  name: optional(str({ min: 1, max: 80 })),
  description: optional(str({ max: 240 })),
  status: optional(enumOf(['active', 'inactive'] as const)),
})
const idSchema = strictObject({ id: str({ min: 1, max: 128 }) })
const setRolePermsSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  permissions: arr(str({ min: 1, max: 96 }), { max: 120 }),
})
const createPermSchema = strictObject({
  code: str({ min: 3, max: 96 }),
  resource: str({ min: 1, max: 48 }),
  action: str({ min: 1, max: 48 }),
  title: str({ min: 1, max: 80 }),
  description: optional(str({ max: 240 })),
  isSensitive: optional(bool()),
})
const updatePermSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  title: optional(str({ min: 1, max: 80 })),
  description: optional(str({ max: 240 })),
  isSensitive: optional(bool()),
})
const assignRoleSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  roleId: str({ min: 1, max: 128 }),
})
const settingsUpdateSchema = strictObject({
  values: optional(recordOf(nullable(str({ max: 8192 })), { maxKeys: 64 })),
  customKv: optional(recordOf(nullable(str({ max: 4096 })), { maxKeys: 64 })),
})
const settingsTestSchema = strictObject({
  testId: enumOf([
    'test.a7s',
    'test.google_oidc',
    'test.payments',
    'test.mail',
    'test.storage_ai',
    'test.widget',
    'test.ops_notify',
  ] as const),
  params: optional(recordOf(str({ max: 512 }), { maxKeys: 16 })),
  configOverrides: optional(recordOf(nullable(str({ max: 8192 })), { maxKeys: 32 })),
})
const mailPreviewSchema = strictObject({
  kind: enumOf(['login', 'password_reset', 'email_verify', 'team_invite', 'ticket_reply'] as const),
  language: enumOf(['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt'] as const),
  brandName: optional(str({ max: 120 })),
  brandLogoUrl: optional(str({ max: 1024 })),
  supportEmail: optional(str({ max: 254 })),
})
const opsNotifyTestSchema = strictObject({
  channel: enumOf(['telegram', 'feishu', 'wecom', 'discord', 'webhook'] as const),
  message: optional(str({ max: 240 })),
  configOverrides: optional(recordOf(nullable(str({ max: 8192 })), { maxKeys: 16 })),
})
const updatesSchema = strictObject({ force: optional(bool()) })
const executionsListSchema = strictObject({
  requestId: optional(str({ max: 128 })),
  agentId: optional(str({ max: 128 })),
  operationId: optional(str({ max: 96 })),
  status: optional(enumOf(['pending', 'completed', 'failed', 'unknown', 'awaiting_approval'] as const)),
  channel: optional(enumOf(['web', 'rest', 'mcp', 'cli', 'approval'] as const)),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})

export const baseAdminOperations: readonly ErasedAdminOperationSpec[] = [
  // ── Analytics (Base / A7s) ──────────────────────────────────────────────
  defineAdminOperation({
    id: 'analytics.report.get',
    group: 'analytics',
    mode: 'read',
    risk: 'low',
    capability: 'admin.analytics.read',
    summary: 'Get A7s analytics report',
    description: 'Read verified human visitors, pageviews, AI crawler visits, AI referrals, and channel breakdowns.',
    http: { method: 'GET', path: '/api/admin/analytics/report' },
    inputSchema: analyticsReportSchema.jsonSchema,
    parseInput: analyticsReportSchema.parse,
    async execute(input, ctx) {
      const days = input.days ?? 7
      if (![7, 14, 30].includes(days)) {
        throw new AdminOperationError('invalid_days', 'days must be one of 7, 14, 30', 400)
      }
      return readReport(ctx.env, days, ctx.fetch ?? fetch, new Date(ctx.nowEpoch * 1000))
    },
  }),

  // ── RBAC Roles & Permissions (all writes strictly human_only) ───────────
  defineAdminOperation({
    id: 'rbac.roles.list',
    group: 'rbac',
    mode: 'read',
    risk: 'low',
    capability: 'admin.rbac.read',
    summary: 'List RBAC roles',
    description: 'List all admin roles with assigned permission codes and member counts.',
    http: { method: 'GET', path: '/api/admin/rbac/roles' },
    inputSchema: emptySchema.jsonSchema,
    parseInput: emptySchema.parse,
    async execute(_input, ctx) {
      return { roles: await listRoles(requireDb(ctx.db)) }
    },
  }),

  defineAdminOperation({
    id: 'rbac.roles.create',
    group: 'rbac',
    mode: 'write',
    risk: 'human_only',
    capability: 'admin.rbac.write',
    summary: 'Create RBAC role',
    description: 'Create a custom RBAC role (human administrators only).',
    http: { method: 'POST', path: '/api/admin/rbac/roles' },
    inputSchema: createRoleSchema.jsonSchema,
    parseInput: createRoleSchema.parse,
    async execute(input, ctx) {
      return createRole(requireDb(ctx.db), ctx.principal, input, ctx.nowEpoch)
    },
  }),

  defineAdminOperation({
    id: 'rbac.roles.update',
    group: 'rbac',
    mode: 'write',
    risk: 'human_only',
    capability: 'admin.rbac.write',
    summary: 'Update RBAC role',
    description: 'Update name, description, or status of an RBAC role (human administrators only).',
    http: { method: 'PATCH', path: '/api/admin/rbac/roles/:id' },
    inputSchema: updateRoleSchema.jsonSchema,
    parseInput: updateRoleSchema.parse,
    async execute(input, ctx) {
      return updateRole(requireDb(ctx.db), ctx.principal, input, ctx.nowEpoch)
    },
  }),

  defineAdminOperation({
    id: 'rbac.roles.delete',
    group: 'rbac',
    mode: 'write',
    risk: 'human_only',
    capability: 'admin.rbac.write',
    summary: 'Deactivate RBAC role',
    description: 'Deactivate an RBAC role while respecting Last-Owner protection (human administrators only).',
    http: { method: 'DELETE', path: '/api/admin/rbac/roles/:id' },
    inputSchema: idSchema.jsonSchema,
    parseInput: idSchema.parse,
    async execute(input, ctx) {
      return deactivateRole(requireDb(ctx.db), ctx.principal, input.id, ctx.nowEpoch)
    },
  }),

  defineAdminOperation({
    id: 'rbac.roles.permissions.set',
    group: 'rbac',
    mode: 'write',
    risk: 'human_only',
    capability: 'admin.rbac.write',
    summary: 'Set role permissions',
    description: 'Replace the complete permission code list bound to a role, respecting caller ceiling and last-owner guard.',
    http: { method: 'PUT', path: '/api/admin/rbac/roles/:id/permissions' },
    inputSchema: setRolePermsSchema.jsonSchema,
    parseInput: setRolePermsSchema.parse,
    async execute(input, ctx) {
      return setRolePermissions(
        requireDb(ctx.db),
        ctx.principal,
        { roleId: input.id, permissions: input.permissions },
        ctx.nowEpoch,
        ctx.env,
      )
    },
  }),

  defineAdminOperation({
    id: 'rbac.permissions.list',
    group: 'rbac',
    mode: 'read',
    risk: 'low',
    capability: 'admin.rbac.read',
    summary: 'List RBAC permissions',
    description: 'List all registered permission codes grouped by resource.',
    http: { method: 'GET', path: '/api/admin/rbac/permissions' },
    inputSchema: emptySchema.jsonSchema,
    parseInput: emptySchema.parse,
    async execute(_input, ctx) {
      return { permissions: await listPermissions(requireDb(ctx.db)) }
    },
  }),

  defineAdminOperation({
    id: 'rbac.permissions.create',
    group: 'rbac',
    mode: 'write',
    risk: 'human_only',
    capability: 'admin.rbac.write',
    summary: 'Create RBAC permission',
    description: 'Register a custom permission code (human administrators only).',
    http: { method: 'POST', path: '/api/admin/rbac/permissions' },
    inputSchema: createPermSchema.jsonSchema,
    parseInput: createPermSchema.parse,
    async execute(input, ctx) {
      return createPermission(requireDb(ctx.db), ctx.principal, input, ctx.nowEpoch)
    },
  }),

  defineAdminOperation({
    id: 'rbac.permissions.update',
    group: 'rbac',
    mode: 'write',
    risk: 'human_only',
    capability: 'admin.rbac.write',
    summary: 'Update RBAC permission',
    description: 'Update title, description, or sensitivity flag of a permission code (human administrators only).',
    http: { method: 'PATCH', path: '/api/admin/rbac/permissions/:id' },
    inputSchema: updatePermSchema.jsonSchema,
    parseInput: updatePermSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      return updatePermission(requireDb(ctx.db), ctx.principal, input, ctx.nowEpoch)
    },
  }),

  defineAdminOperation({
    id: 'rbac.permissions.delete',
    group: 'rbac',
    mode: 'write',
    risk: 'human_only',
    capability: 'admin.rbac.write',
    summary: 'Delete RBAC permission',
    description: 'Delete a non-builtin custom permission code (human administrators only).',
    http: { method: 'DELETE', path: '/api/admin/rbac/permissions/:id' },
    inputSchema: idSchema.jsonSchema,
    parseInput: idSchema.parse,
    async execute(input, ctx) {
      return deletePermission(requireDb(ctx.db), ctx.principal, input.id, ctx.nowEpoch)
    },
  }),

  defineAdminOperation({
    id: 'rbac.roles.assign',
    group: 'rbac',
    mode: 'write',
    risk: 'human_only',
    capability: 'admin.rbac.write',
    summary: 'Assign role to user',
    description: 'Assign an active RBAC role to a user, enforcing caller permission ceiling.',
    http: { method: 'POST', path: '/api/admin/users/:id/roles' },
    inputSchema: assignRoleSchema.jsonSchema,
    parseInput: assignRoleSchema.parse,
    async execute(input, ctx) {
      return assignUserRole(
        requireDb(ctx.db),
        ctx.principal,
        { userId: input.id, roleId: input.roleId },
        ctx.nowEpoch,
      )
    },
  }),

  defineAdminOperation({
    id: 'rbac.roles.unassign',
    group: 'rbac',
    mode: 'write',
    risk: 'human_only',
    capability: 'admin.rbac.write',
    summary: 'Revoke role from user',
    description: 'Revoke an RBAC role from a user, enforcing ceiling and Last-Owner invariant.',
    http: { method: 'DELETE', path: '/api/admin/users/:id/roles/:roleId' },
    inputSchema: assignRoleSchema.jsonSchema,
    parseInput: assignRoleSchema.parse,
    async execute(input, ctx) {
      return unassignUserRole(
        requireDb(ctx.db),
        ctx.principal,
        { userId: input.id, roleId: input.roleId },
        ctx.nowEpoch,
        ctx.env as Record<string, unknown>,
      )
    },
  }),

  // ── Dynamic Settings & Connectivity Tests ───────────────────────────────
  defineAdminOperation({
    id: 'settings.list',
    group: 'settings',
    mode: 'read',
    risk: 'low',
    capability: 'admin.settings.read',
    summary: 'Get runtime settings',
    description: 'Read all 10 runtime setting groups with masked secrets, source badges, and infrastructure status.',
    http: { method: 'GET', path: '/api/admin/settings' },
    inputSchema: emptySchema.jsonSchema,
    parseInput: emptySchema.parse,
    async execute(_input, ctx) {
      return readAdminSettingsSnapshot(ctx.env, ctx.db)
    },
  }),

  defineAdminOperation({
    id: 'settings.update',
    group: 'settings',
    mode: 'write',
    risk: 'high',
    capability: 'admin.settings.write',
    summary: 'Update runtime settings',
    description: 'Persist non-protected runtime configuration entries and optional custom.* key-value flags.',
    http: { method: 'PUT', path: '/api/admin/settings' },
    inputSchema: settingsUpdateSchema.jsonSchema,
    parseInput: settingsUpdateSchema.parse,
    async execute(input, ctx) {
      const patch: Record<string, string | null | undefined> = {
        ...(input.values ?? {}),
        ...(input.customKv ?? {}),
      }
      return updateAdminSettings(ctx.env, ctx.db, ctx.principal, patch, ctx.nowEpoch)
    },
  }),

  defineAdminOperation({
    id: 'settings.mail_preview',
    group: 'settings',
    mode: 'read',
    risk: 'low',
    capability: 'admin.settings.read',
    summary: 'Preview localized transactional email template',
    description: 'Render a brand-customized HTML preview using the live commerce template engine when installed, or the calibrated built-in preview fallback. The action URL is fixed server-side and never caller-controlled.',
    http: { method: 'POST', path: '/api/admin/settings/mail-preview' },
    inputSchema: mailPreviewSchema.jsonSchema,
    parseInput: mailPreviewSchema.parse,
    async execute(input, ctx) {
      const store = createAdminRuntimeConfigStore(ctx.env, ctx.db)
      const saved = await store.withOverrides({})
      const envStr = (key: string): string => (typeof ctx.env[key] === 'string' ? String(ctx.env[key]).trim() : '')
      const brandName =
        input.brandName?.trim() ||
        saved.BRAND_NAME?.trim() ||
        saved.SITE_TITLE?.trim() ||
        envStr('BRAND_NAME') ||
        envStr('SITE_TITLE') ||
        null
      const brandLogoUrl = input.brandLogoUrl !== undefined
        ? input.brandLogoUrl.trim() || null
        : (saved.BRAND_LOGO_URL?.trim() || envStr('BRAND_LOGO_URL') || null)
      const supportEmail = input.supportEmail !== undefined
        ? input.supportEmail.trim() || null
        : (saved.SUPPORT_EMAIL?.trim() || envStr('SUPPORT_EMAIL') || null)

      const rawOrigin = (typeof ctx.env.COMMERCE_ORIGIN === 'string' && ctx.env.COMMERCE_ORIGIN.trim()) || ctx.origin || 'https://localhost'
      let origin = 'https://localhost'
      try {
        const parsed = new URL(rawOrigin)
        if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
          origin = parsed.origin
        } else if (parsed.protocol === 'http:') {
          origin = `https://${parsed.host}`
        }
      } catch {
        origin = 'https://localhost'
      }
      const actionUrl = `${origin}/account`

      const commerceRender = loadCommerceMailRender()
      if (commerceRender) {
        try {
          const rendered = commerceRender(input.kind, input.language, {
            actionUrl,
            brandName,
            brandLogoUrl,
            supportEmail,
          })
          return {
            subject: rendered.subject,
            html: rendered.html,
            engine: 'commerce' as const,
          }
        } catch {
          // Fall back to calibrated preview if template params are rejected.
        }
      }

      const fallback = buildMailPreviewHtml({
        kind: input.kind,
        locale: input.language as MailPreviewLocale,
        brandName,
        brandLogoUrl,
        supportEmail,
        origin,
      })
      return {
        subject: fallback.subject,
        html: fallback.html,
        engine: 'fallback' as const,
      }
    },
  }),

  defineAdminOperation({
    id: 'settings.test',
    group: 'settings',
    mode: 'write',
    risk: 'medium',
    openWorld: true,
    capability: 'admin.settings.test',
    summary: 'Test integration connectivity',
    description: 'Run an online connectivity probe using saved settings and optional unsaved form overrides.',
    http: { method: 'POST', path: '/api/admin/settings/test' },
    inputSchema: settingsTestSchema.jsonSchema,
    parseInput: settingsTestSchema.parse,
    async execute(input, ctx) {
      return runAdminSettingTest(
        ctx.env,
        ctx.db,
        {
          testId: input.testId,
          params: input.params,
          configOverrides: input.configOverrides,
        },
        ctx.fetch ?? fetch,
      )
    },
  }),

  defineAdminOperation({
    id: 'notify.test',
    group: 'settings',
    mode: 'write',
    risk: 'medium',
    openWorld: true,
    capability: 'admin.notify.test',
    summary: 'Send test ops notification',
    description: 'Send a live test message to Telegram, Feishu, WeCom, or a custom JSON webhook.',
    http: { method: 'POST', path: '/api/admin/ops-notify/test' },
    inputSchema: opsNotifyTestSchema.jsonSchema,
    parseInput: opsNotifyTestSchema.parse,
    async execute(input, ctx) {
      return runAdminSettingTest(
        ctx.env,
        ctx.db,
        {
          testId: 'test.ops_notify',
          params: {
            channel: input.channel,
            ...(input.message ? { message: input.message } : {}),
          },
          configOverrides: input.configOverrides,
        },
        ctx.fetch ?? fetch,
      )
    },
  }),

  // ── System Updates (Privacy-preserving, zero site-domain telemetry) ─────
  defineAdminOperation({
    id: 'system.updates.check',
    group: 'system',
    mode: 'read',
    risk: 'low',
    openWorld: true,
    capability: 'admin.system.read',
    summary: 'Check upstream starter updates',
    description: 'Compare installed starter version against upstream releases without sending site domain or secrets.',
    http: { method: 'GET', path: '/api/admin/updates' },
    inputSchema: updatesSchema.jsonSchema,
    parseInput: updatesSchema.parse,
    async execute(input, ctx) {
      return checkStarterUpdates({
        forceRefresh: input.force === true,
        fetcher: ctx.fetch ?? fetch,
      })
    },
  }),

  // ── Control-Plane Execution Ledger ──────────────────────────────────────
  defineAdminOperation({
    id: 'audit.executions.list',
    group: 'audit',
    mode: 'read',
    risk: 'low',
    capability: 'admin.audit.read',
    summary: 'List control-plane write executions',
    description: 'Inspect idempotent admin write executions by Request-Id, agent, operation, channel, or status.',
    http: { method: 'GET', path: '/api/admin/audit/executions' },
    inputSchema: executionsListSchema.jsonSchema,
    parseInput: executionsListSchema.parse,
    async execute(input, ctx) {
      return listAdminExecutions(requireDb(ctx.db), ctx.principal, input)
    },
  }),
]
