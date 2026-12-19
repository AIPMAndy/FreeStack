import { parseSemver } from './semver.mjs'

export const DEFAULT_REPO_URL = 'https://github.com/AIPMAndy/FreeStack'

export const SECTION_ORDER = Object.freeze(['breaking', 'feat', 'fix', 'docs'])

export const SECTION_TITLES = Object.freeze({
  breaking: 'Breaking Changes',
  feat: 'Features',
  fix: 'Bug Fixes',
  docs: 'Documentation',
})

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const CHANGELOG_HEADER = [
  '# Changelog',
  '',
  'All notable user-visible changes to **FreeStack** are documented in this file.',
  '',
  'Format: [Semantic Versioning](https://semver.org/) · Release notes are generated from `.changesets/` cards via `pnpm release:prepare`.',
  '',
].join('\n')

/**
 * Normalizes a release tag or version string (`v1.0.2`, `1.0.2`, `v1.1.0-rc.1`)
 * using strict SemVer 2.0.0 §9 validation.
 */
export function normalizeTag(tagOrVersion) {
  const parsed = parseSemver(tagOrVersion, { allowPrerelease: true, requireVPrefix: false })
  return Object.freeze({ version: parsed.version, tag: parsed.tag })
}

function validateIsoDate(date) {
  if (typeof date !== 'string') {
    throw new Error(`Invalid release date "${date}". Expected YYYY-MM-DD.`)
  }
  const match = date.match(ISO_DATE_RE)
  if (!match) {
    throw new Error(`Invalid release date "${date}". Expected YYYY-MM-DD.`)
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() + 1 !== month ||
    parsed.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date "${date}".`)
  }
  return date
}

function updateFenceState(line, activeFence) {
  const trimmed = line.trimStart()
  if (!activeFence) {
    const open = trimmed.match(/^(`{3,}|~{3,})/)
    if (!open) return null
    const char = open[1][0]
    const len = open[1].length
    if (char === '`' && trimmed.slice(len).includes('`')) return null
    return { char, len }
  }
  const closeRe = activeFence.char === '`'
    ? new RegExp(`^\`{${activeFence.len},}[ \\t]*$`)
    : new RegExp(`^~{${activeFence.len},}[ \\t]*$`)
  return closeRe.test(trimmed) ? null : activeFence
}

/**
 * Fails closed if any fenced code block (` ``` ` or `~~~`) is left unclosed.
 */
export function assertBalancedFences(markdown, context = 'markdown content') {
  const normalized = (markdown ?? '').replace(/\r\n?/g, '\n')
  let activeFence = null
  for (const line of normalized.split('\n')) {
    activeFence = updateFenceState(line, activeFence)
  }
  if (activeFence !== null) {
    throw new Error(
      `Unclosed fenced code block (${activeFence.char.repeat(activeFence.len)}) in ${context}.`,
    )
  }
}

function splitMarkdownBlocks(details, context = 'changeset details') {
  const normalized = details.replace(/\r\n?/g, '\n').trim()
  if (!normalized) return []
  assertBalancedFences(normalized, context)

  const blocks = []
  let current = []
  let activeFence = null

  for (const line of normalized.split('\n')) {
    const nextFence = updateFenceState(line, activeFence)
    if (activeFence !== null || nextFence !== null) {
      activeFence = nextFence
      current.push(line)
      continue
    }
    if (line.trim() === '') {
      if (current.length > 0) {
        blocks.push(current.join('\n'))
        current = []
      }
      continue
    }
    current.push(line)
  }

  if (current.length > 0) {
    blocks.push(current.join('\n'))
  }
  return blocks
}

function isPlainProseBlock(block) {
  const lines = block.split('\n')
  return lines.every(line => {
    const trimmed = line.trimStart()
    if (!trimmed) return false
    if (/^(?:```|~~~|#{1,6}\s|>\s?|[-*+]\s|\d+[.)]\s|\|)/.test(trimmed)) return false
    if (/^(?: {4}|\t)/.test(line)) return false
    return true
  })
}

function indentBlock(block, prefix = '  ') {
  return block
    .split('\n')
    .map(line => (line.length > 0 ? `${prefix}${line}` : ''))
    .join('\n')
}

/**
 * Formats a single changelog bullet item.
 * Rejects unclosed fenced code blocks; folds leading prose inline to avoid loose
 * CommonMark list spacing while preserving structured blocks indented.
 */
export function formatEntry(summary, details = '', context = 'changeset details') {
  const cleanSummary = summary.trim()
  const blocks = splitMarkdownBlocks(details, context)
  if (blocks.length === 0) return `- ${cleanSummary}`

  const inlineParts = [cleanSummary]
  let index = 0
  while (index < blocks.length && isPlainProseBlock(blocks[index])) {
    const folded = blocks[index]
      .split('\n')
      .map(line => line.trim())
      .join(' ')
    inlineParts.push(folded)
    index++
  }

  const head = `- ${inlineParts.join(' ')}`
  if (index >= blocks.length) return head

  const remaining = blocks.slice(index).map(block => indentBlock(block, '  '))
  return `${head}\n\n${remaining.join('\n\n')}`
}

/**
 * Renders a complete `## vX.Y.Z` (or `## vX.Y.Z-prerelease`) release section in Markdown.
 */
export function renderVersionSection({
  version,
  previousVersion = null,
  date,
  changesets,
  repoUrl = DEFAULT_REPO_URL,
}) {
  const cleanVersion = parseSemver(version, { allowPrerelease: true }).version
  const cleanDate = validateIsoDate(date)
  if (!Array.isArray(changesets) || changesets.length === 0) {
    throw new Error('Cannot render a changelog section without at least one changeset.')
  }

  const cleanRepo = repoUrl.replace(/\/+$/, '')
  const prev = previousVersion ? normalizeTag(previousVersion).version : null
  const compareLink = prev
    ? `[Compare with v${prev}](${cleanRepo}/compare/v${prev}...v${cleanVersion})`
    : `[View commits](${cleanRepo}/commits/v${cleanVersion})`

  const groups = new Map(SECTION_ORDER.map(category => [category, []]))
  for (const item of changesets) {
    const category = item.category ?? (item.bump === 'major' ? 'breaking' : item.type)
    if (!groups.has(category)) {
      throw new Error(`Unsupported changelog category "${category}" for changeset "${item.id ?? '<unknown>'}".`)
    }
    groups.get(category).push(item)
  }

  const lines = [
    `## v${cleanVersion}`,
    '',
    `Released ${cleanDate} · ${compareLink}`,
  ]

  for (const category of SECTION_ORDER) {
    const entries = groups.get(category)
    if (entries.length === 0) continue
    lines.push('', `### ${SECTION_TITLES[category]}`, '')
    for (const entry of entries) {
      const label = entry.id ? `changeset "${entry.id}"` : 'changeset details'
      lines.push(formatEntry(entry.summary, entry.details, label))
    }
  }

  const rendered = lines.join('\n')
  assertBalancedFences(rendered, `rendered changelog section v${cleanVersion}`)
  return rendered
}

function findHeadingOffsets(markdown, context = 'CHANGELOG.md') {
  const normalized = markdown.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const headings = []
  let activeFence = null
  let offset = 0

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const nextFence = updateFenceState(line, activeFence)
    if (activeFence !== null || nextFence !== null) {
      activeFence = nextFence
    } else {
      const match = line.match(/^##[ \t]+(.+?)[ \t]*$/)
      if (match) {
        headings.push({ lineIndex: i, offset, title: match[1] })
      }
    }
    offset += line.length + 1
  }

  if (activeFence !== null) {
    throw new Error(
      `Unclosed fenced code block (${activeFence.char.repeat(activeFence.len)}) in ${context}.`,
    )
  }

  return { normalized, lines, headings }
}

/**
 * Returns the latest `## vX.Y.Z[-prerelease]` heading in `CHANGELOG.md`, or `null` if none exists.
 */
export function getLatestChangelogVersion(changelogMarkdown) {
  const { headings } = findHeadingOffsets(changelogMarkdown, 'CHANGELOG.md')
  for (const heading of headings) {
    try {
      const parsed = parseSemver(heading.title, { allowPrerelease: true, requireVPrefix: false })
      return Object.freeze({ version: parsed.version, tag: parsed.tag })
    } catch {
      continue
    }
  }
  return null
}

/**
 * Prepends a rendered release section to `CHANGELOG.md`, rejecting duplicate versions
 * and unclosed code fences.
 */
export function prependReleaseToChangelog(existingChangelog, sectionMarkdown, version) {
  const { tag } = normalizeTag(version)
  const trimmedSection = sectionMarkdown.replace(/\r\n?/g, '\n').trim()
  if (!trimmedSection) {
    throw new Error('Cannot prepend an empty release section to CHANGELOG.md.')
  }
  assertBalancedFences(trimmedSection, `release section ${tag}`)

  const raw = (existingChangelog ?? '').replace(/\r\n?/g, '\n')
  if (!raw.trim()) {
    return `${CHANGELOG_HEADER}\n${trimmedSection}\n`
  }

  const { normalized, headings } = findHeadingOffsets(raw, 'CHANGELOG.md')
  const duplicate = headings.find(heading => heading.title === tag || heading.title === tag.slice(1))
  if (duplicate) {
    throw new Error(`CHANGELOG.md already contains an entry for ${tag}.`)
  }

  if (headings.length === 0) {
    return `${normalized.trimEnd()}\n\n${trimmedSection}\n`
  }

  const firstOffset = headings[0].offset
  const header = normalized.slice(0, firstOffset).trimEnd()
  const rest = normalized.slice(firstOffset).trimStart()
  return `${header}\n\n${trimmedSection}\n\n${rest.trimEnd()}\n`
}

/**
 * Extracts the authoritative English release notes body for a given tag/version
 * from `CHANGELOG.md`, safely ignoring `## ` headings inside fenced code blocks
 * and failing closed on unclosed fences.
 */
export function extractReleaseNotes(changelogMarkdown, tagOrVersion) {
  if (typeof changelogMarkdown !== 'string' || !changelogMarkdown.trim()) {
    throw new Error('CHANGELOG.md is empty or unreadable.')
  }
  const { tag, version } = normalizeTag(tagOrVersion)
  const { lines, headings } = findHeadingOffsets(changelogMarkdown, 'CHANGELOG.md')

  const targetIndex = headings.findIndex(heading => heading.title === tag || heading.title === version)
  if (targetIndex === -1) {
    throw new Error(`Release ${tag} was not found in CHANGELOG.md.`)
  }

  const startLine = headings[targetIndex].lineIndex + 1
  const endLine = targetIndex + 1 < headings.length
    ? headings[targetIndex + 1].lineIndex
    : lines.length

  const body = lines.slice(startLine, endLine).join('\n').trim()
  if (!body) {
    throw new Error(`Release ${tag} in CHANGELOG.md has empty release notes.`)
  }
  return body
}

const UPGRADING_HEADER = [
  '# Upgrading an FreeStack Project',
  '',
  'This guide is the authoritative, reverse-chronological upgrade ledger for projects generated by **FreeStack**.',
  '',
  '---',
  '',
].join('\n')

/**
 * Renders a structured `## vX.Y.Z` entry for `UPGRADING.md` from changesets that declare
 * an optional `upgrade:` frontmatter block. Returns `null` when no changeset specifies upgrade notes.
 */
export function renderUpgradingSection({ version, date, changesets }) {
  const cleanVersion = parseSemver(version, { allowPrerelease: true }).version
  const cleanDate = validateIsoDate(date)
  const items = (changesets ?? []).filter(card => card?.upgrade)
  if (items.length === 0) return null

  const actions = items.map(card => card.upgrade.action || card.summary)
  const files = [...new Set(items.flatMap(card => card.upgrade.files ?? []).filter(Boolean))]
  const handoff = [...new Set(items.flatMap(card => card.upgrade.handoff ?? []).filter(Boolean))]

  const lines = [
    `## v${cleanVersion}`,
    '',
    `Released ${cleanDate}`,
    '',
    `- **Action required**: ${actions.length === 1 ? actions[0] : ''}`.trimEnd(),
  ]
  if (actions.length > 1) {
    for (const action of actions) lines.push(`  - ${action}`)
  }
  lines.push(
    files.length > 0
      ? `- **Files that move together**:\n${files.map(file => `  - \`${file}\``).join('\n')}`
      : '- **Files that move together**: None.',
  )
  lines.push(
    handoff.length > 0
      ? `- **Manual handoff**:\n${handoff.map(step => `  - ${step}`).join('\n')}`
      : '- **Manual handoff**: No manual D1 migrations or new secrets required.',
  )

  const rendered = lines.join('\n')
  assertBalancedFences(rendered, `rendered upgrading section v${cleanVersion}`)
  return rendered
}

/**
 * Prepends a rendered `## vX.Y.Z` section into `UPGRADING.md` right before the first
 * version heading (`## v...`), preserving the top agent upgrade protocol verbatim.
 */
export function prependReleaseToUpgrading(existingUpgrading, sectionMarkdown, version) {
  const { tag } = normalizeTag(version)
  const trimmedSection = sectionMarkdown.replace(/\r\n?/g, '\n').trim()
  if (!trimmedSection) {
    throw new Error('Cannot prepend an empty release section to UPGRADING.md.')
  }
  assertBalancedFences(trimmedSection, `upgrading section ${tag}`)

  const raw = (existingUpgrading ?? '').replace(/\r\n?/g, '\n')
  if (!raw.trim()) {
    return `${UPGRADING_HEADER}\n${trimmedSection}\n`
  }

  const { normalized, headings } = findHeadingOffsets(raw, 'UPGRADING.md')
  const versionHeadings = headings.filter(h => /^v\d+\.\d+\.\d+/.test(h.title))
  const duplicate = versionHeadings.find(h => h.title === tag || h.title === tag.slice(1))
  if (duplicate) {
    throw new Error(`UPGRADING.md already contains an entry for ${tag}.`)
  }

  if (versionHeadings.length === 0) {
    return `${normalized.trimEnd()}\n\n${trimmedSection}\n`
  }

  const firstOffset = versionHeadings[0].offset
  const header = normalized.slice(0, firstOffset).trimEnd()
  const rest = normalized.slice(firstOffset).trimStart()
  return `${header}\n\n${trimmedSection}\n\n${rest.trimEnd()}\n`
}
