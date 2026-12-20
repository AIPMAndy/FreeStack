import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { inside } from '../scripts/secret-paths.mjs'
import { windowsPrivate } from './windows-private.mjs'

const windows = process.platform === 'win32'
const limit = 16_384

function checkMode(info, mode) {
  if (info.uid !== process.getuid() || (info.mode & 0o777) !== mode) {
    throw new Error('Use private files (0600) and directories (0700) owned by your user.')
  }
}

async function checkLocation(root, path) {
  const actual = await realpath(path)
  if (inside(root, actual) || relative(actual, path) !== '') {
    throw new Error('Keep owner files outside the repository and avoid links or junctions.')
  }
}

async function existing(path) {
  try { return await lstat(path) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

// Check each component independently, before descending or creating children.
// New installs use `.freestack-owner`; existing upstream `.a7s-builder-owner` and
// `.a7s-starter-owner` directories remain readable so upgrades keep their credentials.
const OWNER_DIR = '.freestack-owner'
const LEGACY_OWNER_DIRS = ['.a7s-builder-owner', '.a7s-starter-owner']

async function ensurePrivateDirectory(root, path, create) {
  let info = await existing(path)
  if (!info && !create) return false
  if (info && !info.isDirectory()) throw new Error('Use an ordinary owner directory without links or junctions.')
  if (windows) windowsPrivate('directory', path, { create })
  else {
    if (!info) {
      await mkdir(path, { mode: 0o700 })
      info = await lstat(path)
    }
    checkMode(info, 0o700)
  }
  await checkLocation(root, path)
  return true
}

export async function privateDirectory(root, parent, host, create) {
  if (create) {
    const base = join(parent, OWNER_DIR)
    await ensurePrivateDirectory(root, base, true)
    const hostPath = join(base, host)
    await ensurePrivateDirectory(root, hostPath, true)
    return hostPath
  }
  for (const name of [OWNER_DIR, ...LEGACY_OWNER_DIRS]) {
    const base = join(parent, name)
    const baseInfo = await existing(base)
    if (!baseInfo) continue
    if (!baseInfo.isDirectory()) throw new Error('Use an ordinary owner directory without links or junctions.')
    const hostPath = join(base, host)
    const hostInfo = await existing(hostPath)
    if (!hostInfo) continue
    if (!hostInfo.isDirectory()) throw new Error('Use an ordinary owner directory without links or junctions.')
    await ensurePrivateDirectory(root, base, false)
    await ensurePrivateDirectory(root, hostPath, false)
    return hostPath
  }
  return undefined
}

function checkFile(info) {
  if (!info.isFile() || info.nlink !== 1 || info.size > limit) {
    throw new Error('Use an ordinary, unlinked credential file no larger than 16 KiB.')
  }
}

export async function privateJson(root, path, optional = false) {
  const info = await existing(path)
  if (!info && optional) return undefined
  if (!info) throw new Error('Credential file is missing.')
  checkFile(info)
  await checkLocation(root, path)
  let bytes
  if (windows) {
    bytes = windowsPrivate('read', path)
  } else {
    const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const opened = await fd.stat()
      checkFile(opened)
      if (info.dev !== opened.dev || info.ino !== opened.ino) throw new Error('Credential file changed.')
      checkMode(opened, 0o600)
      bytes = await fd.readFile()
    } finally { await fd.close() }
  }
  if (bytes.length > limit) throw new Error('Credential file exceeds 16 KiB.')
  try { return JSON.parse(bytes.toString('utf8')) }
  catch { throw new Error('Invalid private JSON. Save a UTF-8 JSON object.') }
}

export async function writePrivate(path, value) {
  const bytes = Buffer.from(JSON.stringify(value) + '\n')
  if (bytes.length > limit) throw new Error('Credential file exceeds 16 KiB.')
  if (windows) {
    windowsPrivate('write', path, { data: bytes.toString('base64') })
    return
  }
  const fd = await open(path, 'wx', 0o600)
  try {
    const info = await fd.stat()
    checkFile(info)
    checkMode(info, 0o600)
    await fd.writeFile(bytes)
  } catch (error) {
    await unlink(path)
    throw error
  } finally { await fd.close() }
}
