import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { extractReleaseNotes } from './changelog.mjs'

const DEFAULT_ROOT = fileURLToPath(new URL('../../', import.meta.url))

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      changelog: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  })

  if (values.help) {
    process.stdout.write(
      'Usage: node scripts/release/extract-notes.mjs [--out <file>] [--changelog <path>] -- <tag-or-version>\n',
    )
    return
  }

  const tagOrVersion = positionals[0]
  if (!tagOrVersion) {
    throw new Error('Missing required <tag-or-version> argument (for example: -- v1.0.2).')
  }

  const changelogPath = values.changelog
    ? resolve(values.changelog)
    : join(DEFAULT_ROOT, 'CHANGELOG.md')
  const markdown = await readFile(changelogPath, 'utf8')
  const notes = extractReleaseNotes(markdown, tagOrVersion)

  if (values.out) {
    const outPath = resolve(values.out)
    await mkdir(dirname(outPath), { recursive: true })
    await writeFile(outPath, `${notes}\n`, 'utf8')
  } else {
    process.stdout.write(`${notes}\n`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  }
}
