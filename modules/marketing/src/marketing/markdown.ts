export interface MarkdownHeading {
  readonly id: string
  readonly level: 2 | 3
  readonly text: string
}

export interface MarkdownDocument {
  frontmatter: Record<string, string>
  body: string
  html: string
  toc: MarkdownHeading[]
  readingMinutes: number
}

export interface RenderMarkdownOptions {
  /** When true, emits `id="..."` attributes on h2/h3 headings for TOC anchor navigation. */
  headingIds?: boolean
}

function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function safeHref(raw: string): { href: string; external: boolean } {
  const trimmed = raw.trim()
  if (trimmed.includes('\\') || /[\x00-\x1f\x7f]/.test(trimmed)) return { href: '#', external: false }
  if (trimmed.startsWith('//')) {
    return { href: '#', external: false }
  }
  if (/^(https?:\/\/|\/|#|mailto:)/i.test(trimmed)) {
    return {
      href: escapeHtml(trimmed),
      external: /^https?:\/\//i.test(trimmed),
    }
  }
  return { href: '#', external: false }
}

function safeImageSrc(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || trimmed.includes('\\') || /[\x00-\x1f\x7f]/.test(trimmed)) return null
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return escapeHtml(trimmed)
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
    return escapeHtml(parsed.href)
  } catch {
    return null
  }
}

function stripInlineSyntax(text: string): string {
  return text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .trim()
}

export function slugifyHeading(rawText: string, seen: Map<string, number>): string {
  const plain = stripInlineSyntax(rawText)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 64)
  const base = plain || 'section'
  const count = seen.get(base) ?? 0
  seen.set(base, count + 1)
  return count === 0 ? base : `${base}-${count + 1}`
}

/**
 * Estimates reading time in minutes with balanced CJK character + Latin word cadence.
 */
export function estimateReadingMinutes(markdown: string): number {
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]+`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~|`-]/g, ' ')
  const cjkChars = (stripped.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) ?? []).length
  const nonCjkText = stripped.replace(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g, ' ')
  const latinWords = nonCjkText.split(/\s+/).filter(Boolean).length
  const minutes = cjkChars / 320 + latinWords / 200
  return Math.max(1, Math.round(minutes))
}

function findClosingDelimiter(input: string, delimiter: string, from: number): number {
  let cursor = from
  while (cursor < input.length) {
    if (input[cursor] === '`') {
      const endCode = input.indexOf('`', cursor + 1)
      if (endCode > cursor) {
        cursor = endCode + 1
        continue
      }
    }
    if (input.startsWith(delimiter, cursor)) {
      if (delimiter === '*' && input[cursor + 1] === '*') {
        cursor += 2
        continue
      }
      return cursor
    }
    cursor++
  }
  return -1
}

function parseLink(input: string, start: number): { label: string; href: string; end: number } | null {
  let depth = 0
  let closeBracket = -1
  for (let i = start; i < input.length; i++) {
    if (input[i] === '`') {
      const endCode = input.indexOf('`', i + 1)
      if (endCode > i) {
        i = endCode
        continue
      }
    }
    if (input[i] === '[') depth++
    else if (input[i] === ']') {
      depth--
      if (depth === 0) {
        closeBracket = i
        break
      }
    }
  }
  if (closeBracket < 0 || input[closeBracket + 1] !== '(') return null

  let parenDepth = 0
  let closeParen = -1
  for (let i = closeBracket + 1; i < input.length; i++) {
    const ch = input[i]
    if (ch === '(') parenDepth++
    else if (ch === ')') {
      parenDepth--
      if (parenDepth === 0) {
        closeParen = i
        break
      }
    }
  }
  if (closeParen < 0) return null

  const label = input.slice(start + 1, closeBracket)
  const href = input.slice(closeBracket + 2, closeParen)
  if (!href) return null
  return { label, href, end: closeParen + 1 }
}

function renderInline(line: string): string {
  const parts: string[] = []
  let plainStart = 0
  let cursor = 0

  const flushPlain = (end: number) => {
    if (end > plainStart) {
      parts.push(escapeHtml(line.slice(plainStart, end)))
    }
  }

  while (cursor < line.length) {
    const ch = line[cursor]

    if (ch === '`') {
      const close = line.indexOf('`', cursor + 1)
      if (close > cursor + 1) {
        flushPlain(cursor)
        parts.push(`<code>${escapeHtml(line.slice(cursor + 1, close))}</code>`)
        cursor = close + 1
        plainStart = cursor
        continue
      }
    }

    // Markdown image: ![alt](https://... or /...)
    if (ch === '!' && line[cursor + 1] === '[') {
      const img = parseLink(line, cursor + 1)
      if (img) {
        const safeSrc = safeImageSrc(img.href)
        flushPlain(cursor)
        if (safeSrc) {
          parts.push(
            `<img src="${safeSrc}" alt="${escapeHtml(img.label)}" loading="lazy" decoding="async" class="mkt-md-img" />`,
          )
        } else {
          parts.push(escapeHtml(img.label))
        }
        cursor = img.end
        plainStart = cursor
        continue
      }
    }

    if (ch === '[') {
      const link = parseLink(line, cursor)
      if (link?.label) {
        flushPlain(cursor)
        const { href, external } = safeHref(link.href)
        const target = external ? ' target="_blank" rel="noopener noreferrer"' : ''
        parts.push(`<a href="${href}"${target}>${renderInline(link.label)}</a>`)
        cursor = link.end
        plainStart = cursor
        continue
      }
    }

    if (ch === '~' && line[cursor + 1] === '~') {
      const close = findClosingDelimiter(line, '~~', cursor + 2)
      if (close > cursor + 2) {
        flushPlain(cursor)
        parts.push(`<del>${renderInline(line.slice(cursor + 2, close))}</del>`)
        cursor = close + 2
        plainStart = cursor
        continue
      }
    }

    if (ch === '*' && line[cursor + 1] === '*') {
      const close = findClosingDelimiter(line, '**', cursor + 2)
      if (close > cursor + 2) {
        flushPlain(cursor)
        parts.push(`<strong>${renderInline(line.slice(cursor + 2, close))}</strong>`)
        cursor = close + 2
        plainStart = cursor
        continue
      }
    }

    if (ch === '*' && line[cursor + 1] !== '*') {
      const close = findClosingDelimiter(line, '*', cursor + 1)
      if (close > cursor + 1) {
        flushPlain(cursor)
        parts.push(`<em>${renderInline(line.slice(cursor + 1, close))}</em>`)
        cursor = close + 1
        plainStart = cursor
        continue
      }
    }

    cursor++
  }

  flushPlain(line.length)
  return parts.join('')
}

function splitTableRow(line: string): string[] {
  const raw = line.trim()
  let body = raw.startsWith('|') ? raw.slice(1) : raw
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1)
  const cells: string[] = []
  let current = ''
  let inCode = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!
    if (ch === '\\' && body[i + 1] === '|') {
      current += '|'
      i++
      continue
    }
    if (ch === '`') inCode = !inCode
    if (ch === '|' && !inCode) {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  return cells
}

function joinParagraphLines(lines: readonly string[]): string {
  let out = ''
  for (const line of lines) {
    if (!out) {
      out = line
      continue
    }
    const prev = out.at(-1) ?? ''
    const next = line.at(0) ?? ''
    const cjkBoundary = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(prev) &&
      /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(next)
    out += (cjkBoundary ? '' : ' ') + line
  }
  return out
}

function parseTableAlignments(separatorLine: string, columnCount: number): Array<'left' | 'center' | 'right'> | null {
  const cells = splitTableRow(separatorLine)
  if (cells.length !== columnCount || cells.length === 0) return null
  const alignments: Array<'left' | 'center' | 'right'> = []
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null
    if (cell.startsWith(':') && cell.endsWith(':')) alignments.push('center')
    else if (cell.endsWith(':')) alignments.push('right')
    else alignments.push('left')
  }
  return alignments
}

export function parseFrontmatter(raw: string): { frontmatter: Record<string, string>; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) {
    return { frontmatter: {}, body: normalized.trim() }
  }
  const end = normalized.indexOf('\n---\n', 4)
  if (end < 0) {
    return { frontmatter: {}, body: normalized.trim() }
  }
  const header = normalized.slice(4, end)
  const body = normalized.slice(end + 5).trim()
  const frontmatter: Record<string, string> = {}
  for (const line of header.split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    const value = line.slice(colon + 1).trim().replace(/^['"]|['"]$/g, '')
    if (key) frontmatter[key] = value
  }
  return { frontmatter, body }
}

function renderMarkdownWithToc(
  markdown: string,
  options: RenderMarkdownOptions = {},
): { html: string; toc: MarkdownHeading[] } {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const blocks: string[] = []
  const toc: MarkdownHeading[] = []
  const seenSlugs = new Map<string, number>()

  let inCode = false
  let codeLang = ''
  let codeLines: string[] = []
  let listType: 'ul' | 'ol' | null = null
  let listItems: string[] = []
  let paragraph: string[] = []

  const flushParagraph = () => {
    if (!paragraph.length) return
    blocks.push(`<p>${renderInline(joinParagraphLines(paragraph))}</p>`)
    paragraph = []
  }

  const flushList = () => {
    if (!listItems.length || !listType) return
    blocks.push(`<${listType}>${listItems.map(item => `<li>${renderInline(item)}</li>`).join('')}</${listType}>`)
    listItems = []
    listType = null
  }

  const emitCodeBlock = () => {
    const safeLang = /^[a-z0-9_+-]{1,24}$/i.test(codeLang) ? codeLang.toLowerCase() : ''
    const classAttr = safeLang ? ` class="language-${escapeHtml(safeLang)}"` : ''
    const langAttr = safeLang ? ` data-lang="${escapeHtml(safeLang)}"` : ''
    blocks.push(`<pre${langAttr}><code${classAttr}>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
    codeLines = []
    codeLang = ''
    inCode = false
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const trimmed = line.trim()

    if (trimmed.startsWith('```')) {
      flushParagraph()
      flushList()
      if (inCode) {
        emitCodeBlock()
      } else {
        inCode = true
        codeLang = trimmed.slice(3).trim().split(/\s+/)[0] ?? ''
      }
      continue
    }

    if (inCode) {
      codeLines.push(line)
      continue
    }

    if (!trimmed) {
      flushParagraph()
      flushList()
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph()
      flushList()
      blocks.push('<hr />')
      continue
    }

    // Headings
    const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed)
    if (heading) {
      flushParagraph()
      flushList()
      const level = heading[1]!.length
      const rawText = heading[2]!
      if (level === 2 || level === 3) {
        const id = slugifyHeading(rawText, seenSlugs)
        toc.push({ id, level, text: stripInlineSyntax(rawText) })
        const idAttr = options.headingIds ? ` id="${escapeHtml(id)}"` : ''
        blocks.push(`<h${level}${idAttr}>${renderInline(rawText)}</h${level}>`)
      } else {
        blocks.push(`<h${level}>${renderInline(rawText)}</h${level}>`)
      }
      continue
    }

    // GFM Table: header row + alignment separator row
    if (trimmed.includes('|') && i + 1 < lines.length) {
      const headerCells = splitTableRow(trimmed)
      const alignments = parseTableAlignments(lines[i + 1]!, headerCells.length)
      if (alignments) {
        flushParagraph()
        flushList()
        const bodyRows: string[][] = []
        let rowIdx = i + 2
        while (rowIdx < lines.length) {
          const candidate = lines[rowIdx]!.trim()
          if (!candidate?.includes('|')) break
          const cells = splitTableRow(candidate)
          if (cells.length === 0) break
          bodyRows.push(cells)
          rowIdx++
        }
        const thead = `<thead><tr>${headerCells
          .map((cell, idx) => `<th style="text-align:${alignments[idx] ?? 'left'}">${renderInline(cell)}</th>`)
          .join('')}</tr></thead>`
        const tbody =
          bodyRows.length > 0
            ? `<tbody>${bodyRows
                .map(
                  row =>
                    `<tr>${headerCells
                      .map((_, idx) => `<td style="text-align:${alignments[idx] ?? 'left'}">${renderInline(row[idx] ?? '')}</td>`)
                      .join('')}</tr>`,
                )
                .join('')}</tbody>`
            : ''
        blocks.push(`<div class="mkt-table-wrap"><table>${thead}${tbody}</table></div>`)
        i = rowIdx - 1
        continue
      }
    }

    // Blockquote
    if (trimmed.startsWith('> ')) {
      flushParagraph()
      flushList()
      blocks.push(`<blockquote><p>${renderInline(trimmed.slice(2))}</p></blockquote>`)
      continue
    }

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      flushParagraph()
      if (listType && listType !== 'ul') flushList()
      listType = 'ul'
      listItems.push(trimmed.replace(/^[-*]\s+/, ''))
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      flushParagraph()
      if (listType && listType !== 'ol') flushList()
      listType = 'ol'
      listItems.push(trimmed.replace(/^\d+\.\s+/, ''))
      continue
    }

    flushList()
    paragraph.push(trimmed)
  }

  if (inCode && codeLines.length) {
    emitCodeBlock()
  }
  flushParagraph()
  flushList()
  return { html: blocks.join('\n'), toc }
}

export function renderMarkdown(markdown: string, options?: RenderMarkdownOptions): string {
  return renderMarkdownWithToc(markdown, options).html
}

export function parseMarkdownDocument(raw: string, options?: RenderMarkdownOptions): MarkdownDocument {
  const { frontmatter, body } = parseFrontmatter(raw)
  const { html, toc } = renderMarkdownWithToc(body, options)
  return {
    frontmatter,
    body,
    html,
    toc,
    readingMinutes: estimateReadingMinutes(body),
  }
}
