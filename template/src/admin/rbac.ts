import {
  assertLastOwnerInvariant,
  assertWithinCeiling,
  getRolePermissionCodes,
  getUserEffectivePermissionCodes,
  isPrivilegedPermissionCode,
  SENSITIVE_PERMISSIONS,
} from './control-plane/ceiling.ts'
import { AdminOperationError, type AdminDatabase, type AdminPrincipal } from './control-plane/contracts.ts'

export interface AdminRoleView {
  id: string
  code: string
  name: string
  description: string
  isSystem: boolean
  status: 'active' | 'inactive'
  memberCount: number
  permissions: string[]
  createdAt: number
  updatedAt: number
}

export interface AdminPermissionView {
  id: string
  code: string
  resource: string
  action: string
  title: string
  description: string
  isSensitive: boolean
  isBuiltin: boolean
  createdAt: number
}

const ROLE_CODE_RE = /^[a-z][a-z0-9_-]{1,47}$/
const PERM_CODE_RE = /^[a-z][a-z0-9_.-]{1,63}$/

function assertHumanActor(principal: AdminPrincipal): void {
  if (principal.kind === 'admin_agent') {
    throw new AdminOperationError('human_only_operation', 'RBAC mutations require a human administrator session.', 403)
  }
}

export async function listRoles(db: AdminDatabase): Promise<AdminRoleView[]> {
  const [rolesRes, bindingsRes] = await Promise.all([
    db
      .prepare(
        `SELECT r.id, r.code, r.name, r.description, r.is_system AS isSystem, r.status,
                r.created_at AS createdAt, r.updated_at AS updatedAt,
                (SELECT COUNT(*) FROM starter_admin_user_roles ur WHERE ur.role_id = r.id) AS memberCount
           FROM starter_admin_roles r
          ORDER BY r.is_system DESC, r.code ASC`,
      )
      .bind()
      .all<{
        id: string
        code: string
        name: string
        description: string
        isSystem: number
        status: 'active' | 'inactive'
        createdAt: number
        updatedAt: number
        memberCount: number
      }>(),
    db
      .prepare('SELECT role_id AS roleId, permission_code AS code FROM starter_admin_role_permissions ORDER BY permission_code ASC')
      .bind()
      .all<{ roleId: string; code: string }>(),
  ])

  const permsByRole = new Map<string, string[]>()
  for (const row of bindingsRes.results) {
    const list = permsByRole.get(row.roleId) ?? []
    list.push(row.code)
    permsByRole.set(row.roleId, list)
  }

  return rolesRes.results.map(row => ({
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    isSystem: row.isSystem === 1,
    status: row.status,
    memberCount: Number(row.memberCount ?? 0),
    permissions: permsByRole.get(row.id) ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }))
}

export async function createRole(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: { code: string; name: string; description?: string; permissions?: string[] },
  nowSec = Math.floor(Date.now() / 1000),
): Promise<AdminRoleView> {
  assertHumanActor(principal)
  const code = input.code.trim().toLowerCase()
  if (!ROLE_CODE_RE.test(code)) {
    throw new AdminOperationError('invalid_role_code', 'Role code must be lowercase letters, numbers, underscores or hyphens.', 400)
  }
  const perms = [...new Set((input.permissions ?? []).map(p => p.trim()).filter(Boolean))]
  assertWithinCeiling(principal, perms, 'Cannot create a role granting permissions above your own ceiling.')

  const existing = await db.prepare('SELECT id FROM starter_admin_roles WHERE code = ?').bind(code).first()
  if (existing) throw new AdminOperationError('role_exists', `Role "${code}" already exists.`, 409)

  if (perms.length > 0) {
    await verifyPermissionsExist(db, perms)
  }

  const roleId = `role_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
  const auditId = crypto.randomUUID()
  const statements = [
    db
      .prepare(
        `INSERT INTO starter_admin_roles(id, code, name, description, is_system, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, 'active', ?, ?)`,
      )
      .bind(roleId, code, input.name.trim(), (input.description ?? '').trim(), nowSec, nowSec),
    ...perms.map(perm =>
      db
        .prepare('INSERT OR IGNORE INTO starter_admin_role_permissions(role_id, permission_code) VALUES (?, ?)')
        .bind(roleId, perm),
    ),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'rbac_role_create', 'role', ?, ?, ?)`,
      )
      .bind(auditId, principal.actorId, roleId, JSON.stringify({ code, name: input.name.trim(), permissions: perms }), nowSec),
  ]

  await db.batch(statements)
  return {
    id: roleId,
    code,
    name: input.name.trim(),
    description: (input.description ?? '').trim(),
    isSystem: false,
    status: 'active',
    memberCount: 0,
    permissions: perms,
    createdAt: nowSec,
    updatedAt: nowSec,
  }
}

export async function updateRole(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: { id: string; name?: string; description?: string; status?: 'active' | 'inactive' },
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ ok: true; id: string; auditId: string }> {
  assertHumanActor(principal)
  const role = await db
    .prepare('SELECT id, code, name, description, is_system AS isSystem, status FROM starter_admin_roles WHERE id = ?')
    .bind(input.id)
    .first<{ id: string; code: string; name: string; description: string; isSystem: number; status: 'active' | 'inactive' }>()
  if (!role) throw new AdminOperationError('not_found', 'Role not found.', 404)

  const currentPerms = await getRolePermissionCodes(db, role.id)
  assertWithinCeiling(principal, currentPerms, 'Cannot modify a role holding permissions above your ceiling.')

  if (input.status === 'inactive') {
    await assertLastOwnerInvariant(db, { excludeRoleId: role.id })
  }

  const nextName = input.name !== undefined ? input.name.trim() : role.name
  const nextDesc = input.description !== undefined ? input.description.trim() : role.description
  const nextStatus = input.status ?? role.status
  const auditId = crypto.randomUUID()

  try {
    await db.batch([
      db
        .prepare('UPDATE starter_admin_roles SET name = ?, description = ?, status = ?, updated_at = ? WHERE id = ?')
        .bind(nextName, nextDesc, nextStatus, nowSec, role.id),
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'rbac_role_update', 'role', ?, ?, ?)`,
        )
        .bind(
          auditId,
          principal.actorId,
          role.id,
          JSON.stringify({ code: role.code, name: nextName, status: nextStatus }),
          nowSec,
        ),
    ])
  } catch (error) {
    if (error instanceof Error && error.message.includes('last_owner_protected')) {
      throw new AdminOperationError(
        'last_owner_protected',
        'Cannot deactivate the last active super_admin or wildcard owner role.',
        409,
      )
    }
    throw error
  }
  return { ok: true, id: role.id, auditId }
}

export async function deactivateRole(
  db: AdminDatabase,
  principal: AdminPrincipal,
  roleId: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ ok: true; id: string; auditId: string }> {
  return updateRole(db, principal, { id: roleId, status: 'inactive' }, nowSec)
}

export async function setRolePermissions(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: { roleId: string; permissions: string[] },
  nowSec = Math.floor(Date.now() / 1000),
  env?: Record<string, unknown>,
): Promise<{ ok: true; roleId: string; permissions: string[]; auditId: string }> {
  assertHumanActor(principal)
  const role = await db
    .prepare('SELECT id, code FROM starter_admin_roles WHERE id = ?')
    .bind(input.roleId)
    .first<{ id: string; code: string }>()
  if (!role) throw new AdminOperationError('not_found', 'Role not found.', 404)

  const currentPerms = await getRolePermissionCodes(db, role.id)
  const nextPerms = [...new Set(input.permissions.map(code => code.trim()).filter(Boolean))]

  if ((role.code === 'super_admin' || currentPerms.includes('*')) && !nextPerms.includes('*')) {
    await assertLastOwnerInvariant(db, { excludeRoleId: role.id })
  }

  // Prevent post-hoc privilege escalation via INITIAL_USER_ROLE:
  // if this role is currently configured as INITIAL_USER_ROLE, block adding *, admin.*, owner.*, or sensitive codes.
  let configuredInitialRole = typeof env?.INITIAL_USER_ROLE === 'string' ? env.INITIAL_USER_ROLE.trim() : ''
  try {
    const cfgRow = await db
      .prepare("SELECT value FROM starter_runtime_config WHERE key = 'INITIAL_USER_ROLE' AND encrypted = 0")
      .bind()
      .first<{ value: string }>()
    if (cfgRow && typeof cfgRow.value === 'string' && cfgRow.value.trim()) {
      configuredInitialRole = cfgRow.value.trim()
    }
  } catch {
    // Table may not exist in isolated RBAC-only schemas.
  }
  if (configuredInitialRole && configuredInitialRole.toLowerCase() === role.code.toLowerCase() && nextPerms.length > 0) {
    const privilegedByCode = nextPerms.filter(isPrivilegedPermissionCode)
    const sensitiveByCatalog: string[] = []
    try {
      // Chunk IN (...) queries to <= 80 parameters so D1's 100-parameter SQLite cap is never exceeded.
      const chunkSize = 80
      for (let i = 0; i < nextPerms.length; i += chunkSize) {
        const chunk = nextPerms.slice(i, i + chunkSize)
        const placeholders = chunk.map(() => '?').join(', ')
        const sensRes = await db
          .prepare(`SELECT code FROM starter_admin_permissions WHERE is_sensitive = 1 AND code IN (${placeholders})`)
          .bind(...chunk)
          .all<{ code: string }>()
        for (const row of sensRes.results) {
          sensitiveByCatalog.push(row.code)
        }
      }
    } catch {
      // Ignore catalog query failure if table unavailable; code-level check still runs.
    }
    const forbidden = [...new Set([...privilegedByCode, ...sensitiveByCatalog])]
    if (forbidden.length > 0) {
      throw new AdminOperationError(
        'unsafe_initial_role',
        `Role "${role.code}" is currently configured as INITIAL_USER_ROLE and cannot be granted administrative or sensitive permissions.`,
        400,
        { forbiddenPermissions: forbidden },
      )
    }
  }

  // Enforce ceiling over BOTH existing and requested permissions (old ∪ new).
  assertWithinCeiling(
    principal,
    [...currentPerms, ...nextPerms],
    'Role permission update touches capabilities above caller ceiling.',
  )

  if (nextPerms.length > 0) {
    await verifyPermissionsExist(db, nextPerms)
  }

  const auditId = crypto.randomUUID()
  const nextPermSet = new Set(nextPerms)
  const removedPerms = currentPerms.filter(perm => !nextPermSet.has(perm))
  try {
    await db.batch([
      ...removedPerms.map(perm =>
        db
          .prepare('DELETE FROM starter_admin_role_permissions WHERE role_id = ? AND permission_code = ?')
          .bind(role.id, perm),
      ),
      ...nextPerms.map(perm =>
        db
          .prepare('INSERT INTO starter_admin_role_permissions(role_id, permission_code) VALUES (?, ?)')
          .bind(role.id, perm),
      ),
      db.prepare('UPDATE starter_admin_roles SET updated_at = ? WHERE id = ?').bind(nowSec, role.id),
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'rbac_role_permissions_set', 'role', ?, ?, ?)`,
        )
        .bind(
          auditId,
          principal.actorId,
          role.id,
          JSON.stringify({ code: role.code, before: currentPerms, after: nextPerms }),
          nowSec,
        ),
    ])
  } catch (error) {
    if (error instanceof Error && error.message.includes('last_owner_protected')) {
      throw new AdminOperationError(
        'last_owner_protected',
        'Cannot strip root privileges from the last active super_admin role.',
        409,
      )
    }
    throw error
  }

  return { ok: true, roleId: role.id, permissions: nextPerms, auditId }
}

export async function assignUserRole(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: { userId: string; roleId: string; envOwnerLoginHash?: string | null },
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ ok: true; userId: string; roleId: string; auditId: string }> {
  assertHumanActor(principal)
  const [user, role] = await Promise.all([
    db.prepare('SELECT id, login_hash AS loginHash FROM starter_users WHERE id = ?').bind(input.userId).first<{ id: string; loginHash: string }>(),
    db.prepare('SELECT id, code, status FROM starter_admin_roles WHERE id = ?').bind(input.roleId).first<{ id: string; code: string; status: string }>(),
  ])
  if (!user) throw new AdminOperationError('not_found', 'User not found.', 404)
  if (user.loginHash.startsWith('deleted:')) {
    throw new AdminOperationError('user_deleted', 'Cannot assign roles to a deleted user.', 409)
  }
  try {
    const statusRow = await db
      .prepare('SELECT deleted_at AS deletedAt FROM starter_user_status WHERE user_id = ? LIMIT 1')
      .bind(user.id)
      .first<{ deletedAt: number | null }>()
    if (statusRow && statusRow.deletedAt !== null) {
      throw new AdminOperationError('user_deleted', 'Cannot assign roles to a deleted user.', 409)
    }
  } catch (error) {
    if (error instanceof AdminOperationError) throw error
    if (!(error instanceof Error && /no such table/i.test(error.message))) throw error
  }
  if (role?.status !== 'active') throw new AdminOperationError('not_found', 'Active role not found.', 404)

  const rolePerms = await getRolePermissionCodes(db, role.id)
  const targetUserPerms = await getUserEffectivePermissionCodes(db, user.id)
  assertWithinCeiling(
    principal,
    [...rolePerms, ...targetUserPerms],
    'Cannot assign a role whose permissions exceed your ceiling.',
  )

  const auditId = crypto.randomUUID()
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO starter_admin_user_roles(user_id, role_id, granted_by, granted_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(user.id, role.id, principal.actorId, nowSec),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'rbac_role_assign', 'user', ?, ?, ?)`,
      )
      .bind(auditId, principal.actorId, user.id, JSON.stringify({ roleId: role.id, roleCode: role.code }), nowSec),
  ])
  return { ok: true, userId: user.id, roleId: role.id, auditId }
}

async function resolveEnvOwnerLoginHash(env?: Record<string, unknown>): Promise<string | null> {
  const secret = typeof env?.COMMERCE_AUTH_SECRET === 'string' ? env.COMMERCE_AUTH_SECRET : ''
  const email = typeof env?.A7S_OWNER_EMAIL === 'string' ? env.A7S_OWNER_EMAIL.trim().toLowerCase() : ''
  if (secret.length < 32 || !email || !/^[^@\s]+@[^@\s]+$/.test(email)) return null
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`email:${email}`)))
  return Array.from(signature, b => b.toString(16).padStart(2, '0')).join('')
}

export async function unassignUserRole(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: { userId: string; roleId: string; envOwnerLoginHash?: string | null },
  nowSec = Math.floor(Date.now() / 1000),
  env?: Record<string, unknown>,
): Promise<{ ok: true; userId: string; roleId: string; auditId: string }> {
  assertHumanActor(principal)
  const [user, role] = await Promise.all([
    db.prepare('SELECT id, login_hash AS loginHash FROM starter_users WHERE id = ?').bind(input.userId).first<{ id: string; loginHash: string }>(),
    db.prepare('SELECT id, code FROM starter_admin_roles WHERE id = ?').bind(input.roleId).first<{ id: string; code: string }>(),
  ])
  if (!user) throw new AdminOperationError('not_found', 'User not found.', 404)
  if (!role) throw new AdminOperationError('not_found', 'Role not found.', 404)

  const [rolePerms, targetUserPerms] = await Promise.all([
    getRolePermissionCodes(db, role.id),
    getUserEffectivePermissionCodes(db, user.id),
  ])
  assertWithinCeiling(
    principal,
    [...rolePerms, ...targetUserPerms],
    'Cannot revoke roles from a user with permissions above your ceiling.',
  )

  const envOwnerLoginHash = input.envOwnerLoginHash ?? (await resolveEnvOwnerLoginHash(env))
  if (role.code === 'super_admin' || rolePerms.includes('*')) {
    await assertLastOwnerInvariant(db, {
      excludeUserId: user.id,
      envOwnerLoginHash,
      targetUserLoginHash: user.loginHash,
    })
  } else if (envOwnerLoginHash && user.loginHash === envOwnerLoginHash) {
    throw new AdminOperationError('root_owner_protected', 'Cannot alter roles of the root environment owner.', 409)
  }

  const auditId = crypto.randomUUID()
  try {
    await db.batch([
      db.prepare('DELETE FROM starter_admin_user_roles WHERE user_id = ? AND role_id = ?').bind(user.id, role.id),
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'rbac_role_unassign', 'user', ?, ?, ?)`,
        )
        .bind(auditId, principal.actorId, user.id, JSON.stringify({ roleId: role.id, roleCode: role.code }), nowSec),
    ])
  } catch (error) {
    if (error instanceof Error && error.message.includes('last_owner_protected')) {
      throw new AdminOperationError(
        'last_owner_protected',
        'Cannot remove or suspend the last active super_admin user.',
        409,
      )
    }
    throw error
  }
  return { ok: true, userId: user.id, roleId: role.id, auditId }
}

export async function listPermissions(db: AdminDatabase): Promise<AdminPermissionView[]> {
  const { results } = await db
    .prepare(
      `SELECT id, code, resource, action, title, description, is_sensitive AS isSensitive, created_at AS createdAt
         FROM starter_admin_permissions
        ORDER BY resource ASC, code ASC`,
    )
    .bind()
    .all<{
      id: string
      code: string
      resource: string
      action: string
      title: string
      description: string
      isSensitive: number
      createdAt: number
    }>()

  return results.map(row => ({
    id: row.id,
    code: row.code,
    resource: row.resource,
    action: row.action,
    title: row.title,
    description: row.description,
    isSensitive: row.isSensitive === 1 || SENSITIVE_PERMISSIONS.has(row.code),
    isBuiltin: row.id.startsWith('perm_'),
    createdAt: row.createdAt,
  }))
}

export async function createPermission(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: { code: string; resource: string; action: string; title: string; description?: string; isSensitive?: boolean },
  nowSec = Math.floor(Date.now() / 1000),
): Promise<AdminPermissionView> {
  assertHumanActor(principal)
  const code = input.code.trim().toLowerCase()
  if (!PERM_CODE_RE.test(code) || code.includes('*')) {
    throw new AdminOperationError('invalid_permission_code', 'Invalid permission code format.', 400)
  }
  assertWithinCeiling(principal, [code], 'Cannot create a permission code outside your own ceiling.')

  const exists = await db.prepare('SELECT id FROM starter_admin_permissions WHERE code = ?').bind(code).first()
  if (exists) throw new AdminOperationError('permission_exists', `Permission "${code}" already exists.`, 409)

  const id = `cperm_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
  const sensitive = input.isSensitive || SENSITIVE_PERMISSIONS.has(code) ? 1 : 0
  const auditId = crypto.randomUUID()

  await db.batch([
    db
      .prepare(
        `INSERT INTO starter_admin_permissions(id, code, resource, action, title, description, is_sensitive, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, code, input.resource.trim().toLowerCase(), input.action.trim().toLowerCase(), input.title.trim(), (input.description ?? '').trim(), sensitive, nowSec),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'rbac_permission_create', 'permission', ?, ?, ?)`,
      )
      .bind(auditId, principal.actorId, id, JSON.stringify({ code, title: input.title.trim() }), nowSec),
  ])

  return {
    id,
    code,
    resource: input.resource.trim().toLowerCase(),
    action: input.action.trim().toLowerCase(),
    title: input.title.trim(),
    description: (input.description ?? '').trim(),
    isSensitive: sensitive === 1,
    isBuiltin: false,
    createdAt: nowSec,
  }
}

export async function updatePermission(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: { id: string; title?: string; description?: string; isSensitive?: boolean },
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ ok: true; id: string; auditId: string }> {
  assertHumanActor(principal)
  const existing = await db
    .prepare('SELECT id, code, title, description, is_sensitive AS isSensitive FROM starter_admin_permissions WHERE id = ?')
    .bind(input.id)
    .first<{ id: string; code: string; title: string; description: string; isSensitive: number }>()
  if (!existing) throw new AdminOperationError('not_found', 'Permission not found.', 404)

  assertWithinCeiling(principal, [existing.code], 'Cannot edit a permission outside your own ceiling.')

  // Built-in sensitive permissions can never be downgraded to non-sensitive.
  const nextSensitive =
    SENSITIVE_PERMISSIONS.has(existing.code)
      ? 1
      : input.isSensitive !== undefined
        ? (input.isSensitive ? 1 : 0)
        : existing.isSensitive
  const nextTitle = input.title !== undefined ? input.title.trim() : existing.title
  const nextDesc = input.description !== undefined ? input.description.trim() : existing.description
  const auditId = crypto.randomUUID()

  await db.batch([
    db
      .prepare('UPDATE starter_admin_permissions SET title = ?, description = ?, is_sensitive = ? WHERE id = ?')
      .bind(nextTitle, nextDesc, nextSensitive, existing.id),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'rbac_permission_update', 'permission', ?, ?, ?)`,
      )
      .bind(auditId, principal.actorId, existing.id, JSON.stringify({ code: existing.code, title: nextTitle }), nowSec),
  ])
  return { ok: true, id: existing.id, auditId }
}

export async function deletePermission(
  db: AdminDatabase,
  principal: AdminPrincipal,
  permissionId: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ ok: true; id: string; auditId: string }> {
  assertHumanActor(principal)
  const existing = await db
    .prepare('SELECT id, code FROM starter_admin_permissions WHERE id = ?')
    .bind(permissionId)
    .first<{ id: string; code: string }>()
  if (!existing) throw new AdminOperationError('not_found', 'Permission not found.', 404)
  if (existing.id.startsWith('perm_') || isPrivilegedPermissionCode(existing.code) && SENSITIVE_PERMISSIONS.has(existing.code)) {
    throw new AdminOperationError('builtin_permission_protected', 'Built-in system permissions cannot be deleted.', 409)
  }
  assertWithinCeiling(principal, [existing.code], 'Cannot delete a permission outside your own ceiling.')

  const auditId = crypto.randomUUID()
  await db.batch([
    db.prepare('DELETE FROM starter_admin_permissions WHERE id = ?').bind(existing.id),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'rbac_permission_delete', 'permission', ?, ?, ?)`,
      )
      .bind(auditId, principal.actorId, existing.id, JSON.stringify({ code: existing.code }), nowSec),
  ])
  return { ok: true, id: existing.id, auditId }
}

async function verifyPermissionsExist(db: AdminDatabase, codes: readonly string[]): Promise<void> {
  // Chunk at <= 90 parameters for Cloudflare D1 100-param safety.
  const found = new Set<string>()
  const chunkSize = 80
  for (let i = 0; i < codes.length; i += chunkSize) {
    const chunk = codes.slice(i, i + chunkSize)
    const placeholders = chunk.map(() => '?').join(', ')
    const { results } = await db
      .prepare(`SELECT code FROM starter_admin_permissions WHERE code IN (${placeholders})`)
      .bind(...chunk)
      .all<{ code: string }>()
    for (const row of results) found.add(row.code)
  }
  const missing = codes.filter(code => !found.has(code))
  if (missing.length > 0) {
    throw new AdminOperationError('unknown_permission', `Unknown permission codes: ${missing.join(', ')}`, 400, { missing })
  }
}
