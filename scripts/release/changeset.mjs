import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseSemver } from './semver.mjs'

export { parseSemver }

export const VALID_TYPES = Object.freeze(['breaking', 'feat', 'fix', 'docs'])
export const VALID_BUMPS = Object.freeze(['major', 'minor', 'patch'])

const VALID_TYPE_SET = new Set(VALID_TYPES)
const VALID_BUMP_SET = new Set(VALID_BUMPS)
const BUMP_RANK = Object.freeze({ patch: 1, minor: 2, major: 3 })
const SENTENCE_SEGMENTER = new Intl.Segmenter('en', { granularity: 'sentence' })

/**
 * Counts English sentences in a single-line summary using Node's built-in Intl.Segmenter.
 */
export function countEnglishSentences(line) {
  let count = 0
  for (const { segment } of SENTENCE_SEGMENTER.segment(line)) {
    if (segment.trim().length > 0) count++
  }
  return count
}

function stripQuotes(raw) {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0]
    let escaped = false
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i]
      if (quote === '"' && ch === '\\' && !escaped) {
        escaped = true
        continue
      }
      if (ch === quote && !escaped) {
        const trailing = trimmed.slice(i + 1).trim()
        if (!trailing || trailing.startsWith('#')) {
          return trimmed.slice(1, i).trim()
        }
        break
      }
      escaped = false
    }
  }
  return trimmed.replace(/\s+#.*$/, '').trim()
}

function parseFrontmatter(block, id) {
  const fields = Object.create(null)
  let upgradeBlock = null
  let currentUpgradeListKey = null

  for (const rawLine of block.split('\n')) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const indent = rawLine.length - rawLine.trimStart().length

    // Support optional structured `upgrade:` YAML block in frontmatter
    if (indent > 0 && upgradeBlock !== null) {
      if (trimmed.startsWith('- ') && currentUpgradeListKey) {
        upgradeBlock[currentUpgradeListKey].push(stripQuotes(trimmed.slice(2).trim()))
        continue
      }
      const colonIndex = trimmed.indexOf(':')
      if (colonIndex === -1) {
        throw new Error(`Changeset "${id}" has malformed upgrade frontmatter line: "${rawLine}".`)
      }
      const subKey = trimmed.slice(0, colonIndex).trim()
      const subVal = trimmed.slice(colonIndex + 1).trim()
      if (!['action', 'files', 'handoff'].includes(subKey)) {
        throw new Error(`Changeset "${id}" has unsupported upgrade field "${subKey}". Expected action, files, or handoff.`)
      }
      if (subKey === 'action') {
        currentUpgradeListKey = null
        upgradeBlock.action = stripQuotes(subVal)
      } else {
        upgradeBlock[subKey] ??= []
        if (subVal) {
          currentUpgradeListKey = null
          upgradeBlock[subKey].push(stripQuotes(subVal))
        } else {
          currentUpgradeListKey = subKey
        }
      }
      continue
    }

    currentUpgradeListKey = null
    const colonIndex = trimmed.indexOf(':')
    if (colonIndex === -1) {
      throw new Error(`Changeset "${id}" has malformed frontmatter line: "${rawLine}".`)
    }
    const key = trimmed.slice(0, colonIndex).trim()
    const rawValue = trimmed.slice(colonIndex + 1).trim()
    const value = stripQuotes(rawValue)

    if (key === 'upgrade') {
      if (Object.hasOwn(fields, 'upgrade')) {
        throw new Error(`Changeset "${id}" declares duplicate frontmatter field "upgrade".`)
      }
      if (value) {
        upgradeBlock = { action: value, files: [], handoff: [] }
      } else {
        upgradeBlock = { action: '', files: [], handoff: [] }
      }
      fields.upgrade = upgradeBlock
      continue
    }

    upgradeBlock = null
    if (key !== 'type' && key !== 'bump') {
      throw new Error(`Changeset "${id}" has unsupported frontmatter field "${key}". Only "type", "bump", and optional "upgrade" are allowed.`)
    }
    if (Object.hasOwn(fields, key)) {
      throw new Error(`Changeset "${id}" declares duplicate frontmatter field "${key}".`)
    }
    fields[key] = value
  }
  return fields
}

/**
 * Pure parser and validator for a `.changesets/<slug>.md` card.
 */
export function parseChangeset(markdown, id = '<memory>') {
  if (typeof markdown !== 'string') {
    throw new Error(`Changeset "${id}" content must be a string.`)
  }
  const normalized = markdown.replace(/\r\n?/g, '\n')
  const frontmatterMatch = normalized.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/)
  if (!frontmatterMatch) {
    throw new Error(`Changeset "${id}" is missing YAML frontmatter delimited by "---".`)
  }

  const fields = parseFrontmatter(frontmatterMatch[1], id)
  const { type, bump } = fields

  if (!type || !VALID_TYPE_SET.has(type)) {
    throw new Error(
      `Changeset "${id}" has invalid type "${type ?? ''}". Expected one of: ${VALID_TYPES.join(', ')}.`,
    )
  }
  if (!bump || !VALID_BUMP_SET.has(bump)) {
    throw new Error(
      `Changeset "${id}" has invalid bump "${bump ?? ''}". Expected one of: ${VALID_BUMPS.join(', ')}.`,
    )
  }
  if (type === 'breaking' && bump !== 'major') {
    throw new Error(`Changeset "${id}" has type "breaking" and must use "bump: major".`)
  }

  const body = normalized.slice(frontmatterMatch[0].length).trim()
  if (!body) {
    throw new Error(`Changeset "${id}" has an empty body. Add one complete English summary sentence.`)
  }

  const lines = body.split('\n')
  const summary = lines[0].trim()
  if (!summary) {
    throw new Error(`Changeset "${id}" must start with a single-line English summary sentence.`)
  }
  if (/^(?:[-*+]\s|#{1,6}\s|>\s|```|~~~)/.test(summary)) {
    throw new Error(`Changeset "${id}" summary must be plain prose without Markdown list, heading, quote, or fence prefixes.`)
  }
  if (lines.length > 1 && lines[1].trim() !== '') {
    throw new Error(`Changeset "${id}" summary must occupy a single line followed by a blank line before optional details.`)
  }
  if (!/[.!?]$/.test(summary)) {
    throw new Error(`Changeset "${id}" summary must end with ".", "!", or "?": "${summary}"`)
  }
  const sentenceCount = countEnglishSentences(summary)
  if (sentenceCount !== 1) {
    throw new Error(
      `Changeset "${id}" summary must be exactly one English sentence (found ${sentenceCount}): "${summary}"`,
    )
  }

  const details = lines.slice(2).join('\n').trim()
  const category = bump === 'major' ? 'breaking' : type
  const upgrade = fields.upgrade
    ? Object.freeze({
        action: fields.upgrade.action || summary,
        files: Object.freeze([...(fields.upgrade.files ?? [])]),
        handoff: Object.freeze([...(fields.upgrade.handoff ?? [])]),
      })
    : null

  return Object.freeze({
    id,
    type,
    bump,
    category,
    summary,
    details,
    ...(upgrade ? { upgrade } : {}),
  })
}

/**
 * Computes the minimum required next stable semantic version from the current version
 * (stable or prerelease) and parsed changesets.
 */
export function computeNextVersion(currentVersion, changesets) {
  const current = parseSemver(currentVersion)
  if (!Array.isArray(changesets) || changesets.length === 0) {
    throw new Error('Cannot compute next version without at least one changeset.')
  }

  let highestBump = 'patch'
  for (const item of changesets) {
    const bump = item?.bump
    if (!VALID_BUMP_SET.has(bump)) {
      throw new Error(`Invalid changeset bump "${bump}". Expected one of: ${VALID_BUMPS.join(', ')}.`)
    }
    if (BUMP_RANK[bump] > BUMP_RANK[highestBump]) {
      highestBump = bump
    }
  }

  if (current.isPrerelease) {
    if (highestBump === 'major') {
      return current.minor === 0n && current.patch === 0n
        ? `${current.major}.0.0`
        : `${current.major + 1n}.0.0`
    }
    if (highestBump === 'minor') {
      return current.patch === 0n
        ? `${current.major}.${current.minor}.0`
        : `${current.major}.${current.minor + 1n}.0`
    }
    return current.core
  }

  if (highestBump === 'major') return `${current.major + 1n}.0.0`
  if (highestBump === 'minor') return `${current.major}.${current.minor + 1n}.0`
  return `${current.major}.${current.minor}.${current.patch + 1n}`
}

/**
 * Loads and validates all `.md` changeset cards in `dir` (excluding `README.md`),
 * sorted deterministically by filename.
 */
export async function loadChangesets(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }

  const fileNames = entries
    .filter(entry => entry.isFile() && entry.name.endsWith('.md') && entry.name.toLowerCase() !== 'readme.md')
    .map(entry => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

  const loaded = []
  for (const fileName of fileNames) {
    const filePath = join(dir, fileName)
    const content = await readFile(filePath, 'utf8')
    const parsed = parseChangeset(content, fileName)
    loaded.push(Object.freeze({ ...parsed, filePath }))
  }
  return loaded
}
