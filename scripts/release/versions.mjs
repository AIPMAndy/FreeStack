import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { parseSemver } from './semver.mjs'

export const VERSION_FILES = Object.freeze([
  'package.json',
  'template/package.json',
  'template/starter.json',
  'template/src/starter-meta.ts',
  'START.md',
  'template/AGENTS.md',
])

export const RELEASE_BACKUP_DIR = '.changesets/.release-backup'

const STARTER_META_VERSION_RE = /(version:\s*['"])([^'"]+)(['"])/
const CLEANUP_RETRIES = 2

const MARKDOWN_VERSION_RULES = Object.freeze({
  'START.md': Object.freeze([
    Object.freeze({
      label: 'START.md heading',
      pattern: /(# FreeStack · Self-Contained Encyclopedic Agent Build & Launch Guide \(`v)([^`]+)(`\))/g,
      expectedMatches: 1,
    }),
    Object.freeze({
      label: 'START.md attribution',
      pattern: /(- `FreeStack` \(`v)([^`]+)(`, MIT, `https:\/\/github\.com\/AIPMAndy\/FreeStack`\))/g,
      expectedMatches: 1,
    }),
  ]),
  'template/AGENTS.md': Object.freeze([
    Object.freeze({
      label: 'template/AGENTS.md generated-with header',
      pattern: /(This project was generated with \*\*FreeStack v)([^\s*]+)(\*\*)/g,
      expectedMatches: 1,
    }),
  ]),
})

function readMarkdownVersion(relativePath, content) {
  const rules = MARKDOWN_VERSION_RULES[relativePath]
  if (!rules) {
    throw new Error(`No Markdown version rules configured for ${relativePath}.`)
  }
  const found = []
  for (const rule of rules) {
    const matches = [...content.matchAll(rule.pattern)]
    if (matches.length !== rule.expectedMatches) {
      throw new Error(
        `Expected ${rule.expectedMatches} version match(es) for ${rule.label} in ${relativePath}, found ${matches.length}.`,
      )
    }
    for (const match of matches) {
      found.push({ label: rule.label, version: match[2] })
    }
  }
  const first = found[0].version
  const mismatch = found.find(item => item.version !== first)
  if (mismatch) {
    throw new Error(
      `Internal version mismatch in ${relativePath}: ${found.map(item => `${item.label}=${item.version}`).join(', ')}.`,
    )
  }
  return first
}

function replaceMarkdownVersion(relativePath, content, nextVersion) {
  readMarkdownVersion(relativePath, content)
  const rules = MARKDOWN_VERSION_RULES[relativePath]
  let updated = content
  for (const rule of rules) {
    let count = 0
    updated = updated.replace(rule.pattern, (_whole, prefix, _oldVer, suffix) => {
      count++
      return `${prefix}${nextVersion}${suffix}`
    })
    if (count !== rule.expectedMatches) {
      throw new Error(
        `Expected to replace ${rule.expectedMatches} occurrence(s) for ${rule.label} in ${relativePath}, replaced ${count}.`,
      )
    }
  }
  if (readMarkdownVersion(relativePath, updated) !== nextVersion) {
    throw new Error(`Post-replacement verification failed for ${relativePath}.`)
  }
  return updated
}

function insertVersionIntoPackageJson(pkg, nextVersion) {
  if (Object.hasOwn(pkg, 'version')) {
    return { ...pkg, version: nextVersion }
  }
  const updated = {}
  let inserted = false
  for (const [key, value] of Object.entries(pkg)) {
    updated[key] = value
    if (key === 'private' || (!inserted && key === 'name' && !Object.hasOwn(pkg, 'private'))) {
      updated.version = nextVersion
      inserted = true
    }
  }
  if (!inserted) updated.version = nextVersion
  return updated
}

async function unlinkIfExists(filePath, unlinkFn = unlink) {
  try {
    await unlinkFn(filePath)
  } catch (error) {
    if (error && error.code !== 'ENOENT') throw error
  }
}

async function unlinkWithRetries(filePath, unlinkFn = unlink, retries = CLEANUP_RETRIES) {
  let lastError
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      await unlinkIfExists(filePath, unlinkFn)
      return null
    } catch (error) {
      lastError = error
    }
  }
  return lastError
}

async function removeEmptyDirQuietly(dirPath) {
  try {
    await rmdir(dirPath)
  } catch {
    // Ignore non-empty or already-removed directories.
  }
}

function siblingTempPath(targetPath, kind, nonce) {
  return join(dirname(targetPath), `.${basename(targetPath)}.a7s-${kind}-${nonce}.tmp`)
}

function safeBackupFileName(index, relativePath) {
  const slug = relativePath.replace(/[^a-zA-Z0-9._-]+/g, '__')
  return `${String(index).padStart(2, '0')}-${slug}`
}

function toDisplayPath(repoRoot, absolutePath) {
  if (!repoRoot) return absolutePath
  const rel = relative(repoRoot, absolutePath)
  return rel && !rel.startsWith('..') ? rel.replaceAll('\\', '/') : absolutePath
}

/**
 * Reads all tracked repository version declarations.
 */
export async function readVersionTargets(repoRoot) {
  const results = []
  for (const relativePath of VERSION_FILES) {
    const absolutePath = join(repoRoot, relativePath)
    const content = await readFile(absolutePath, 'utf8')
    let version = null
    if (relativePath.endsWith('.json')) {
      const parsed = JSON.parse(content)
      version = typeof parsed.version === 'string' ? parsed.version : null
    } else if (relativePath.endsWith('.md')) {
      version = readMarkdownVersion(relativePath, content)
    } else {
      const match = content.match(STARTER_META_VERSION_RE)
      version = match ? match[2] : null
    }
    results.push(Object.freeze({ path: relativePath, version }))
  }
  return results
}

/**
 * Verifies every tracked version file declares the same valid SemVer 2.0.0 string.
 */
export async function verifyVersionTargets(repoRoot) {
  const targets = await readVersionTargets(repoRoot)
  const missing = targets.filter(item => !item.version)
  if (missing.length > 0) {
    throw new Error(
      `Missing "version" declaration in: ${missing.map(item => item.path).join(', ')}.`,
    )
  }

  for (const item of targets) {
    parseSemver(item.version, { allowPrerelease: true })
  }

  const expected = targets[0].version
  const mismatched = targets.filter(item => item.version !== expected)
  if (mismatched.length > 0) {
    const details = targets.map(item => `  - ${item.path}: ${item.version}`).join('\n')
    throw new Error(`Version mismatch across repository files (expected ${expected}):\n${details}`)
  }

  return Object.freeze({ version: expected, targets })
}

/**
 * Precomputes and validates all version file updates in memory before touching disk.
 */
export async function planVersionTargetWrites(repoRoot, nextVersion) {
  const cleanVersion = parseSemver(nextVersion, { allowPrerelease: true }).version
  const operations = []

  for (const relativePath of VERSION_FILES) {
    const absolutePath = join(repoRoot, relativePath)
    const original = await readFile(absolutePath, 'utf8')
    let nextContent
    if (relativePath.endsWith('.json')) {
      const parsed = JSON.parse(original)
      const updated = insertVersionIntoPackageJson(parsed, cleanVersion)
      nextContent = JSON.stringify(updated, null, 2) + '\n'
    } else if (relativePath.endsWith('.md')) {
      nextContent = replaceMarkdownVersion(relativePath, original, cleanVersion)
    } else {
      if (!STARTER_META_VERSION_RE.test(original)) {
        throw new Error(`Could not locate version property in ${relativePath}.`)
      }
      nextContent = original.replace(STARTER_META_VERSION_RE, `$1${cleanVersion}$3`)
    }
    operations.push(Object.freeze({
      relativePath,
      absolutePath,
      existed: true,
      original,
      nextContent,
    }))
  }

  return Object.freeze({ version: cleanVersion, operations })
}

/**
 * Atomically commits a batch of file updates and file removals (consumed changesets)
 * with explicit commit-point semantics:
 *
 * - Before commit point (Phases 1–3): stage new files in sibling temps, back up existing
 *   originals into `.changesets/.release-backup/<nonce>/files/`, atomically rename staged
 *   files into place, and move consumed cards into `.changesets/.release-backup/<nonce>/cards/`.
 *   Any error before Phase 3 completes triggers rollback: only backups for confirmed-restored
 *   files are removed; any file whose rollback fails keeps its original backup on disk and is
 *   reported with its backup path and `git checkout -- <path>` recovery guidance.
 * - After commit point (Phase 4): all target files are updated and all cards are moved out.
 *   Backup cleanup retries transient unlink failures twice; if any backups still cannot be
 *   deleted, the commit succeeds with exit 0 and returns leftover paths for a warning message.
 */
export async function applyAtomicFileWrites(
  planOrOperations,
  {
    repoRoot = null,
    writeFn = writeFile,
    renameFn = rename,
    unlinkFn = unlink,
    rollbackWriteFn = writeFile,
    rollbackRenameFn = rename,
  } = {},
) {
  const writes = Array.isArray(planOrOperations) ? planOrOperations : (planOrOperations?.writes ?? [])
  const deletes = Array.isArray(planOrOperations) ? [] : (planOrOperations?.deletes ?? [])

  const nonce = randomBytes(6).toString('hex')
  const backupRoot = repoRoot ? join(repoRoot, RELEASE_BACKUP_DIR) : null
  const runBackupDir = backupRoot ? join(backupRoot, nonce) : null
  const filesBackupDir = runBackupDir ? join(runBackupDir, 'files') : null
  const cardsBackupDir = runBackupDir ? join(runBackupDir, 'cards') : null

  const stagedEntries = []
  const backupEntries = []
  const replacedOps = []
  const movedDeletes = []

  try {
    if (filesBackupDir && writes.some(op => op.existed)) {
      await mkdir(filesBackupDir, { recursive: true })
    }
    if (cardsBackupDir && deletes.length > 0) {
      await mkdir(cardsBackupDir, { recursive: true })
    }

    // Phase 1a: Stage every new file into a sibling temp file (registered before writing
    // so even a partial-byte write failure cleans up its temp file without touching targets).
    for (const op of writes) {
      const stagePath = siblingTempPath(op.absolutePath, 'stage', nonce)
      const entry = { op, stagePath, backupPath: null, stagedActive: true }
      stagedEntries.push(entry)
      await writeFn(stagePath, op.nextContent, 'utf8')
    }

    // Phase 1b: Back up every existing original into the gitignored backup directory.
    let backupIndex = 0
    for (const entry of stagedEntries) {
      if (!entry.op.existed) continue
      backupIndex++
      const backupPath = filesBackupDir
        ? join(filesBackupDir, safeBackupFileName(backupIndex, entry.op.relativePath))
        : siblingTempPath(entry.op.absolutePath, 'backup', nonce)
      entry.backupPath = backupPath
      backupEntries.push(entry)
      await writeFile(backupPath, entry.op.original, 'utf8')
    }

    // Phase 2: Atomically swap staged files into place via same-directory rename.
    for (const entry of stagedEntries) {
      replacedOps.push(entry)
      await renameFn(entry.stagePath, entry.op.absolutePath)
      entry.stagedActive = false
    }

    // Phase 3: Move consumed changeset cards into the gitignored backup directory.
    let cardIndex = 0
    for (const del of deletes) {
      cardIndex++
      const backupPath = cardsBackupDir
        ? join(cardsBackupDir, safeBackupFileName(cardIndex, basename(del.absolutePath)))
        : siblingTempPath(del.absolutePath, 'card-backup', nonce)
      const moved = { del, backupPath, active: false }
      movedDeletes.push(moved)
      await renameFn(del.absolutePath, backupPath)
      moved.active = true
    }
  } catch (error) {
    const unrestored = []
    const cleanupErrors = []
    const retainedBackups = new Set()

    // 1. Restore moved cards back to their original paths.
    for (const moved of [...movedDeletes].reverse()) {
      if (!moved.active) continue
      try {
        await rollbackRenameFn(moved.backupPath, moved.del.absolutePath)
      } catch (rollbackError) {
        retainedBackups.add(moved.backupPath)
        unrestored.push({
          target: moved.del.relativePath,
          backupPath: toDisplayPath(repoRoot, moved.backupPath),
          reason: rollbackError.message,
        })
      }
    }

    // 2. Restore every target file that entered Phase 2; retain backups for any file
    //    whose restoration fails so originals are never lost.
    for (const entry of [...replacedOps].reverse()) {
      if (!entry.op.existed) {
        try {
          await unlinkIfExists(entry.op.absolutePath)
        } catch (rollbackError) {
          unrestored.push({
            target: entry.op.relativePath,
            backupPath: null,
            reason: rollbackError.message,
          })
        }
        continue
      }

      let restored = false
      let lastError = null

      if (entry.backupPath) {
        try {
          await rollbackRenameFn(entry.backupPath, entry.op.absolutePath)
          restored = true
        } catch (renameErr) {
          lastError = renameErr
        }
      }

      if (!restored) {
        const restorePath = siblingTempPath(entry.op.absolutePath, 'restore', nonce)
        try {
          await rollbackWriteFn(restorePath, entry.op.original, 'utf8')
          await rollbackRenameFn(restorePath, entry.op.absolutePath)
          restored = true
        } catch (snapshotErr) {
          lastError = snapshotErr
        } finally {
          await unlinkIfExists(restorePath).catch(() => {})
        }
      }

      if (!restored) {
        if (entry.backupPath) retainedBackups.add(entry.backupPath)
        unrestored.push({
          target: entry.op.relativePath,
          backupPath: entry.backupPath ? toDisplayPath(repoRoot, entry.backupPath) : null,
          reason: lastError?.message ?? 'unknown rollback error',
        })
      }
    }

    // 3. Remove remaining staging temps and ONLY backups whose targets are confirmed safe/restored.
    for (const entry of stagedEntries) {
      if (entry.stagedActive) {
        try {
          await unlinkIfExists(entry.stagePath)
        } catch (err) {
          cleanupErrors.push(`${toDisplayPath(repoRoot, entry.stagePath)}: ${err.message}`)
        }
      }
    }
    for (const entry of backupEntries) {
      if (retainedBackups.has(entry.backupPath)) continue
      try {
        await unlinkIfExists(entry.backupPath)
      } catch (err) {
        cleanupErrors.push(`${toDisplayPath(repoRoot, entry.backupPath)}: ${err.message}`)
      }
    }

    if (filesBackupDir) await removeEmptyDirQuietly(filesBackupDir)
    if (cardsBackupDir) await removeEmptyDirQuietly(cardsBackupDir)
    if (runBackupDir) await removeEmptyDirQuietly(runBackupDir)
    if (backupRoot) await removeEmptyDirQuietly(backupRoot)

    if (unrestored.length > 0 || cleanupErrors.length > 0) {
      const detailLines = [`Release transaction failed (${error.message}).`]
      if (unrestored.length > 0) {
        detailLines.push('Rollback could not restore the following target(s); original backups were preserved:')
        for (const item of unrestored) {
          const backupNote = item.backupPath ? `backup preserved at ${item.backupPath}` : 'no prior file existed'
          detailLines.push(
            `  - ${item.target} (${item.reason}; ${backupNote}; recover with: git checkout -- ${item.target})`,
          )
        }
      }
      if (cleanupErrors.length > 0) {
        detailLines.push(`Additional temp cleanup errors: ${cleanupErrors.join('; ')}`)
      }
      throw new Error(detailLines.join('\n'))
    }

    throw error
  }

  // === COMMIT POINT REACHED ===
  // All 6 targets are swapped and all changeset cards are moved out of `.changesets/`.
  // Phase 4 cleanup is best-effort with retries: never abort or fail the committed release.
  const leftoverPaths = []
  const cleanupTargets = [
    ...backupEntries.map(entry => entry.backupPath),
    ...movedDeletes.map(moved => moved.backupPath),
  ]

  for (const backupPath of cleanupTargets) {
    const err = await unlinkWithRetries(backupPath, unlinkFn, CLEANUP_RETRIES)
    if (err) {
      leftoverPaths.push(toDisplayPath(repoRoot, backupPath))
    }
  }

  if (filesBackupDir) await removeEmptyDirQuietly(filesBackupDir)
  if (cardsBackupDir) await removeEmptyDirQuietly(cardsBackupDir)
  if (runBackupDir) await removeEmptyDirQuietly(runBackupDir)
  if (backupRoot) await removeEmptyDirQuietly(backupRoot)

  const warnings = leftoverPaths.length > 0
    ? [
        `Release committed, but ${leftoverPaths.length} temporary backup file(s) could not be removed automatically. Delete them manually when convenient:`,
        ...leftoverPaths.map(item => `  - ${item}`),
      ]
    : []

  return Object.freeze({
    warnings: Object.freeze(warnings),
    leftoverPaths: Object.freeze(leftoverPaths),
  })
}

/**
 * Synchronizes all tracked version files atomically to `nextVersion`.
 */
export async function syncVersionTargets(repoRoot, nextVersion, ioOptions = {}) {
  const plan = await planVersionTargetWrites(repoRoot, nextVersion)
  await applyAtomicFileWrites(plan.operations, { repoRoot, ...ioOptions })
  return plan.version
}
