import { AdminOperationError, type AdminDatabase, type AdminPrincipal } from './contracts.ts'

/**
 * Capabilities strictly restricted to authenticated human browser sessions.
 * Never exposed to or executable by Admin Agent API keys.
 */
export const HUMAN_ONLY_CAPABILITIES: ReadonlySet<string> = new Set([
  '*',
  'admin.passwords.reset',
  'admin.rbac.write',
  'admin.agents.manage',
  'admin.approvals.decide',
  'admin.users.view_as',
])

/**
 * High-risk financial, security, privilege, and PII-export capabilities.
 * Excluded from wildcard expansion (e.g. `admin.*` or `admin.orders.*`):
 * only exact explicit grants or root `*` (human super_admin/owner) satisfy these codes.
 */
export const SENSITIVE_PERMISSIONS: ReadonlySet<string> = new Set([
  ...HUMAN_ONLY_CAPABILITIES,
  'admin.orders.refund',
  'admin.credits.adjust',
  'admin.plans.grant',
  'admin.users.ban',
  'admin.reviews.resolve',
  'admin.redeem.write',
  'admin.redeem.revoke',
  'admin.redeem.export',
  'admin.users.view_as',
  'admin.waitlist.export',
  'admin.settings.write',
  'admin.settings.test',
])

const RESERVED_WILDCARD_CAPS = new Set(['*', '*.*', 'admin.*', 'owner.*'])

function wildcardSegmentMatch(required: string, pattern: string): boolean {
  if (!pattern.endsWith('.*')) return false
  const prefix = pattern.slice(0, -1) // keeps trailing '.'
  return required.startsWith(prefix) && required.length > prefix.length
}

/**
 * Evaluates whether `granted` satisfies `required`.
 * - Root `'*'` matches everything (reserved strictly for human super_admin / env owner).
 * - Sensitive capabilities NEVER match via wildcard expansion (`admin.*`, `admin.orders.*`).
 * - Non-sensitive capabilities support dot-prefix wildcard matching (`admin.blog.*`).
 */
export function matchPermission(required: string, granted: ReadonlySet<string>): boolean {
  const clean = required.trim()
  if (!clean) return false
  if (granted.has('*')) return true
  if (granted.has(clean)) return true
  if (SENSITIVE_PERMISSIONS.has(clean)) return false
  for (const cap of granted) {
    if (wildcardSegmentMatch(clean, cap)) return true
  }
  return false
}

/**
 * Returns every capability in `requiredCapabilities` NOT covered by `actorCapabilities`.
 */
export function beyondCeiling(
  actorCapabilities: ReadonlySet<string>,
  requiredCapabilities: Iterable<string>,
): string[] {
  const exceeded: string[] = []
  const seen = new Set<string>()
  for (const raw of requiredCapabilities) {
    const code = raw.trim()
    if (!code || seen.has(code)) continue
    seen.add(code)
    if (!matchPermission(code, actorCapabilities)) {
      exceeded.push(code)
    }
  }
  return exceeded
}

export function assertWithinCeiling(
  actor: Pick<AdminPrincipal, 'capabilities' | 'kind'>,
  targetCapabilities: Iterable<string>,
  context = 'Target permissions exceed caller ceiling.',
): void {
  const exceeded = beyondCeiling(actor.capabilities, targetCapabilities)
  if (exceeded.length > 0) {
    throw new AdminOperationError('permission_ceiling_exceeded', context, 403, { exceeded })
  }
}

export function isPrivilegedPermissionCode(code: string): boolean {
  const clean = code.trim()
  const lower = clean.toLowerCase()
  return (
    lower === '*' ||
    lower === 'admin' ||
    lower.startsWith('admin.') ||
    lower.startsWith('owner.') ||
    SENSITIVE_PERMISSIONS.has(clean)
  )
}

/**
 * Validates capability sets assigned to Admin Agents:
 * forbids bare `*`, wildcard super-scopes, and all `HUMAN_ONLY_CAPABILITIES`.
 */
export function validateAgentCapabilities(
  capabilities: Iterable<string>,
  knownWhitelist?: ReadonlySet<string>,
): string[] {
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const raw of capabilities) {
    const code = typeof raw === 'string' ? raw.trim() : ''
    if (!code) continue
    if (RESERVED_WILDCARD_CAPS.has(code) || code.includes('*')) {
      throw new AdminOperationError(
        'wildcard_capability_forbidden',
        `Wildcard capability "${code}" cannot be assigned to an Agent.`,
        400,
      )
    }
    if (HUMAN_ONLY_CAPABILITIES.has(code)) {
      throw new AdminOperationError(
        'human_only_capability_forbidden',
        `Human-only capability "${code}" cannot be assigned to an Agent.`,
        403,
      )
    }
    if (knownWhitelist && !knownWhitelist.has(code)) {
      throw new AdminOperationError(
        'unknown_capability',
        `Unknown capability "${code}".`,
        400,
      )
    }
    if (!seen.has(code)) {
      seen.add(code)
      normalized.push(code)
    }
  }
  return normalized
}

export async function getUserEffectivePermissionCodes(
  db: AdminDatabase,
  userId: string,
): Promise<string[]> {
  try {
    const { results } = await db
      .prepare(
        `SELECT DISTINCT rp.permission_code AS code
           FROM starter_admin_user_roles ur
           JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
           JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
          WHERE ur.user_id = ?`,
      )
      .bind(userId)
      .all<{ code: string }>()
    return results.map(row => row.code)
  } catch (error) {
    if (error instanceof Error && /no such table:\s*(?:main\.)?starter_admin_/i.test(error.message)) {
      return []
    }
    throw error
  }
}

export async function getRolePermissionCodes(db: AdminDatabase, roleId: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT permission_code AS code FROM starter_admin_role_permissions WHERE role_id = ?')
    .bind(roleId)
    .all<{ code: string }>()
  return results.map(row => row.code)
}

export interface LastOwnerCheckOptions {
  readonly excludeUserId?: string
  readonly excludeRoleId?: string
  readonly envOwnerLoginHash?: string | null
  readonly targetUserLoginHash?: string | null
}

/**
 * Enforces the Last-Owner hard invariant:
 * - Protects the environment root owner (`A7S_OWNER_EMAIL`) from suspension, password takeover, or RBAC demotion.
 * - Forbids disabling `super_admin` or removing `*` from `super_admin`.
 * - Ensures at least one active, verified, non-banned, non-deleted `super_admin` remains in D1 whenever
 *   a `super_admin` assignment is being revoked or a `super_admin` user is being suspended.
 */
export async function assertLastOwnerInvariant(
  db: AdminDatabase,
  options: LastOwnerCheckOptions,
): Promise<void> {
  if (
    options.envOwnerLoginHash &&
    options.targetUserLoginHash &&
    options.envOwnerLoginHash === options.targetUserLoginHash
  ) {
    throw new AdminOperationError(
      'root_owner_protected',
      'The configured environment root owner account cannot be modified or suspended via RBAC.',
      409,
    )
  }

  if (options.excludeRoleId) {
    const role = await db
      .prepare('SELECT id, code FROM starter_admin_roles WHERE id = ?')
      .bind(options.excludeRoleId)
      .first<{ id: string; code: string }>()
    if (role?.code === 'super_admin') {
      throw new AdminOperationError(
        'last_owner_protected',
        'The built-in super_admin role cannot be deactivated or stripped of root privileges.',
        409,
      )
    }
    if (role) {
      const hasRootPerm = await db
        .prepare("SELECT 1 AS found FROM starter_admin_role_permissions WHERE role_id = ? AND permission_code = '*' LIMIT 1")
        .bind(role.id)
        .first<{ found: number }>()
      if (hasRootPerm) {
        const affectedHolders = await db
          .prepare(
            `SELECT COUNT(DISTINCT ur.user_id) AS cnt
               FROM starter_admin_user_roles ur
               JOIN starter_users u ON u.id = ur.user_id
               LEFT JOIN starter_user_status st ON st.user_id = u.id
              WHERE ur.role_id = ?
                AND u.email_verified = 1
                AND u.login_hash NOT LIKE 'deleted:%'
                AND st.deleted_at IS NULL
                AND (st.banned_at IS NULL OR (st.banned_until IS NOT NULL AND st.banned_until <= unixepoch()))`,
          )
          .bind(role.id)
          .first<{ cnt: number }>()
        if (Number(affectedHolders?.cnt ?? 0) > 0) {
          const remaining = await db
            .prepare(
              `SELECT COUNT(DISTINCT ur.user_id) AS cnt
                 FROM starter_admin_user_roles ur
                 JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
                 JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
                 JOIN starter_users u ON u.id = ur.user_id
                 LEFT JOIN starter_user_status st ON st.user_id = u.id
                WHERE r.id <> ?
                  AND (r.code = 'super_admin' OR rp.permission_code = '*')
                  AND u.email_verified = 1
                  AND u.login_hash NOT LIKE 'deleted:%'
                  AND st.deleted_at IS NULL
                  AND (st.banned_at IS NULL OR (st.banned_until IS NOT NULL AND st.banned_until <= unixepoch()))`,
            )
            .bind(role.id)
            .first<{ cnt: number }>()
          if (Number(remaining?.cnt ?? 0) < 1) {
            throw new AdminOperationError(
              'last_owner_protected',
              'Cannot deactivate or strip root privileges from the last active role granting super_admin access.',
              409,
            )
          }
        }
      }
    }
  }

  if (options.excludeUserId) {
    const targetIsSuperAdmin = await db
      .prepare(
        `SELECT 1 AS found
           FROM starter_admin_user_roles ur
           JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
           JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
          WHERE ur.user_id = ? AND (r.code = 'super_admin' OR rp.permission_code = '*')
          LIMIT 1`,
      )
      .bind(options.excludeUserId)
      .first<{ found: number }>()
    if (!targetIsSuperAdmin) return

    const remaining = await db
      .prepare(
        `SELECT COUNT(DISTINCT ur.user_id) AS cnt
           FROM starter_admin_user_roles ur
           JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
           JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
           JOIN starter_users u ON u.id = ur.user_id
           LEFT JOIN starter_user_status st ON st.user_id = u.id
          WHERE ur.user_id <> ?
            AND (r.code = 'super_admin' OR rp.permission_code = '*')
            AND u.email_verified = 1
            AND u.login_hash NOT LIKE 'deleted:%'
            AND st.deleted_at IS NULL
            AND (st.banned_at IS NULL OR (st.banned_until IS NOT NULL AND st.banned_until <= unixepoch()))`,
      )
      .bind(options.excludeUserId)
      .first<{ cnt: number }>()

    if (Number(remaining?.cnt ?? 0) < 1) {
      throw new AdminOperationError(
        'last_owner_protected',
        'Cannot remove or suspend the last active super_admin user.',
        409,
      )
    }
  }
}

/**
 * Dual-layer privilege escalation guard for `INITIAL_USER_ROLE`:
 * rejects any role that contains `*`, `admin`, `admin.*`, or `owner.*`.
 * Enforced both when saving runtime settings AND when assigning an initial role on registration.
 */
export async function assertSafeInitialRole(db: AdminDatabase | null, roleCode: string): Promise<void> {
  const clean = roleCode.trim()
  if (!clean) return
  if (isPrivilegedPermissionCode(clean) || ['super_admin', 'admin', 'owner'].includes(clean.toLowerCase())) {
    throw new AdminOperationError(
      'unsafe_initial_role',
      `Role "${clean}" cannot be used as INITIAL_USER_ROLE because it is a privileged admin role.`,
      400,
    )
  }
  if (!db) return

  const role = await db
    .prepare('SELECT id, code, status FROM starter_admin_roles WHERE code = ?')
    .bind(clean)
    .first<{ id: string; code: string; status: string }>()
  if (role?.status !== 'active') {
    throw new AdminOperationError(
      'invalid_initial_role',
      `Role "${clean}" does not exist or is inactive.`,
      400,
    )
  }

  const perms = await getRolePermissionCodes(db, role.id)
  const dangerous = perms.filter(isPrivilegedPermissionCode)
  if (dangerous.length > 0) {
    throw new AdminOperationError(
      'unsafe_initial_role',
      `Role "${clean}" contains administrative permissions and cannot be granted automatically to new sign-ups.`,
      400,
      { forbiddenPermissions: dangerous },
    )
  }
}
