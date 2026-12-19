import { isRequestBodyLimitError, withRequestBodyLimit } from '../request.ts'
import type { AccountContext } from './accounts.ts'
import { CommerceError, hex, now, sql, token, type Database } from './db.ts'
import type { ResourcesEnv } from './resources.ts'

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024 // 2 MiB

export type AvatarMimeType = 'image/png' | 'image/jpeg' | 'image/webp'

const EXT_BY_MIME: Record<AvatarMimeType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
}

/**
 * Inspects leading magic bytes strictly (ignoring untrusted Content-Type headers)
 * to permit only PNG, JPEG, and WebP raster images. Rejects SVG, HTML, scripts, etc.
 */
export function detectAvatarMime(bytes: Uint8Array): AvatarMimeType | null {
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_AVATAR_BYTES) return null
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

function isMissingAvatarTable(error: unknown): boolean {
  return error instanceof Error && /no such table: (main\.)?starter_user_avatars\b/.test(error.message)
}

async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? ''
  const isMultipart = contentType.startsWith('multipart/form-data')
  // Allow bounded multipart framing overhead while still streaming-counting the whole body.
  const envelopeLimit = maxBytes + (isMultipart ? 64 * 1024 : 0)
  const result = await withRequestBodyLimit(request, envelopeLimit, async boundedRequest => {
    if (isMultipart) {
      let form: FormData
      try {
        form = await boundedRequest.formData()
      } catch (error) {
        if (isRequestBodyLimitError(error)) throw error
        throw new CommerceError('invalid_avatar', 400)
      }
      const file = form.get('file') ?? form.get('avatar')
      if (!file || typeof file === 'string') throw new CommerceError('invalid_avatar', 400)
      if (file.size <= 0 || file.size > maxBytes) throw new CommerceError('avatar_too_large', 413)
      return new Uint8Array(await file.arrayBuffer())
    }
    if (!boundedRequest.body) throw new CommerceError('invalid_avatar', 400)
    const reader = boundedRequest.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        total += value.byteLength
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    if (total === 0) throw new CommerceError('invalid_avatar', 400)
    const combined = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      combined.set(chunk, offset)
      offset += chunk.byteLength
    }
    return combined
  })
  if (result instanceof Response) throw new CommerceError('avatar_too_large', 413)
  return result
}

export async function getUserAvatarMeta(
  db: Database,
  userId: string,
): Promise<{ hasAvatar: boolean; updatedAt: number | null }> {
  try {
    const row = await sql(db, 'SELECT updated_at AS updatedAt FROM starter_user_avatars WHERE user_id = ?', userId).first<{
      updatedAt: number
    }>()
    return row ? { hasAvatar: true, updatedAt: Number(row.updatedAt) } : { hasAvatar: false, updatedAt: null }
  } catch (error) {
    if (isMissingAvatarTable(error)) return { hasAvatar: false, updatedAt: null }
    throw error
  }
}

export async function uploadUserAvatar(
  db: Database,
  env: ResourcesEnv,
  context: AccountContext,
  request: Request,
): Promise<{ ok: true; avatarUrl: string; updatedAt: number; contentType: AvatarMimeType; sizeBytes: number }> {
  const bucket = env.MEDIA_BUCKET
  if (!bucket || typeof bucket.put !== 'function') throw new CommerceError('avatar_storage_unavailable', 503)

  const raw = await readBoundedBytes(request, MAX_AVATAR_BYTES)
  const mime = detectAvatarMime(raw)
  if (!mime) throw new CommerceError('invalid_avatar_format', 400)

  const hashBuf = await crypto.subtle.digest('SHA-256', new Uint8Array(raw))
  const sha256 = hex(hashBuf)
  const objectKey = `avatars/${context.userId}/${token()}.${EXT_BY_MIME[mime]}`
  const ts = now()

  let previousKey: string | null = null
  try {
    const existing = await sql(db, 'SELECT object_key AS objectKey FROM starter_user_avatars WHERE user_id = ?', context.userId).first<{
      objectKey: string
    }>()
    previousKey = existing?.objectKey ?? null
  } catch (error) {
    if (isMissingAvatarTable(error)) throw new CommerceError('avatar_storage_unavailable', 503)
    throw error
  }

  await bucket.put(objectKey, raw, {
    httpMetadata: { contentType: mime },
  })

  try {
    const stmts = [
      sql(
        db,
        `INSERT INTO starter_user_avatars(user_id, object_key, content_type, size_bytes, sha256, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           object_key = excluded.object_key,
           content_type = excluded.content_type,
           size_bytes = excluded.size_bytes,
           sha256 = excluded.sha256,
           updated_at = excluded.updated_at`,
        context.userId,
        objectKey,
        mime,
        raw.byteLength,
        sha256,
        ts,
      ),
    ]
    if (previousKey && previousKey !== objectKey) {
      stmts.push(
        sql(
          db,
          `INSERT OR IGNORE INTO starter_file_purges(account_id, task_id, asset, object_key) VALUES (?, ?, ?, ?)`,
          context.accountId,
          `avatar:${context.userId}`,
          token(),
          previousKey,
        ),
      )
    }
    await db.batch(stmts)
  } catch (error) {
    // Clean up orphaned object if D1 write failed.
    await bucket.delete([objectKey]).catch(() => {})
    throw error
  }

  if (previousKey && previousKey !== objectKey) {
    await bucket
      .delete([previousKey])
      .then(() => sql(db, 'DELETE FROM starter_file_purges WHERE object_key = ?', previousKey).run())
      .catch(() => {})
  }

  return {
    ok: true,
    avatarUrl: `/api/commerce/profile/avatar?v=${ts}`,
    updatedAt: ts,
    contentType: mime,
    sizeBytes: raw.byteLength,
  }
}

export async function readUserAvatar(
  db: Database,
  env: ResourcesEnv,
  context: AccountContext,
  request?: Request,
): Promise<Response> {
  const bucket = env.MEDIA_BUCKET
  if (!bucket) throw new CommerceError('not_found', 404)
  let row: { objectKey: string; contentType: string; sha256: string } | null = null
  try {
    row = await sql(
      db,
      'SELECT object_key AS objectKey, content_type AS contentType, sha256 FROM starter_user_avatars WHERE user_id = ?',
      context.userId,
    ).first<{ objectKey: string; contentType: string; sha256: string }>()
  } catch (error) {
    if (isMissingAvatarTable(error)) throw new CommerceError('not_found', 404)
    throw error
  }
  if (!row) throw new CommerceError('not_found', 404)

  const object = await bucket.get(row.objectKey)
  if (!object?.body) throw new CommerceError('not_found', 404)

  const etag = `"${row.sha256}"`
  const responseHeaders: Record<string, string> = {
    'Content-Type': row.contentType,
    'Content-Disposition': `inline; filename="avatar.${EXT_BY_MIME[row.contentType as AvatarMimeType] ?? 'bin'}"`,
    'Cache-Control': 'private, no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    ETag: etag,
  }
  if (request?.headers.get('If-None-Match') === etag) {
    return new Response(null, { status: 304, headers: responseHeaders })
  }
  return new Response(object.body, { status: 200, headers: responseHeaders })
}

export async function deleteUserAvatar(
  db: Database,
  env: ResourcesEnv,
  context: AccountContext,
): Promise<{ ok: true; deleted: boolean }> {
  let row: { objectKey: string } | null = null
  try {
    row = await sql(db, 'SELECT object_key AS objectKey FROM starter_user_avatars WHERE user_id = ?', context.userId).first<{
      objectKey: string
    }>()
  } catch (error) {
    if (isMissingAvatarTable(error)) return { ok: true, deleted: false }
    throw error
  }
  if (!row) return { ok: true, deleted: false }

  await db.batch([
    sql(db, 'DELETE FROM starter_user_avatars WHERE user_id = ?', context.userId),
    sql(
      db,
      'INSERT OR IGNORE INTO starter_file_purges(account_id, task_id, asset, object_key) VALUES (?, ?, ?, ?)',
      context.accountId,
      `avatar:${context.userId}`,
      token(),
      row.objectKey,
    ),
  ])

  if (env.MEDIA_BUCKET) {
    await env.MEDIA_BUCKET
      .delete([row.objectKey])
      .then(() => sql(db, 'DELETE FROM starter_file_purges WHERE object_key = ?', row.objectKey).run())
      .catch(() => {})
  }

  return { ok: true, deleted: true }
}
