#!/usr/bin/env node
/**
 * Cross-locale i18n contract gate (zero external dependencies).
 *
 * Verifies exact key symmetry with `en`, non-empty strings, identical array
 * lengths, and identical `{placeholder}` token sets for:
 * - Studio 8 locales (template/src/i18n/*.ts)
 * - Marketing 8 locales (modules/marketing/src/marketing/locales/*.ts)
 * - Commerce 8 locales (modules/commerce/src/commerce/messages.ts)
 * - Admin 2 locales (template/src/admin/ui/i18n.ts) and settings-zh.ts maps
 */
import { readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const EIGHT_LOCALES = ['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt']
// Studio hero renders an optional accent phrase after the title; CJK titles are
// already complete sentences and intentionally omit the accent fragment.
const OPTIONAL_EMPTY_KEY_PATTERN = /(^|\.)accent$/

class LiteralParser {
  constructor(source) {
    this.src = source
    this.pos = 0
    this.constCache = new Map()
  }

  skipTrivia() {
    const s = this.src
    for (;;) {
      while (this.pos < s.length && /\s/.test(s[this.pos])) this.pos += 1
      if (s[this.pos] === '/' && s[this.pos + 1] === '/') {
        while (this.pos < s.length && s[this.pos] !== '\n') this.pos += 1
        continue
      }
      if (s[this.pos] === '/' && s[this.pos + 1] === '*') {
        const end = s.indexOf('*/', this.pos + 2)
        if (end === -1) throw new Error('Unterminated block comment in locale source')
        this.pos = end + 2
        continue
      }
      break
    }
  }

  readString() {
    const quote = this.src[this.pos]
    this.pos += 1
    let out = ''
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos++]
      if (ch === quote) return out
      if (ch === '\\') {
        const next = this.src[this.pos++]
        if (next === 'n') out += '\n'
        else if (next === 't') out += '\t'
        else if (next === 'r') out += '\r'
        else if (next === 'b') out += '\b'
        else if (next === 'u') {
          const hex = this.src.slice(this.pos, this.pos + 4)
          this.pos += 4
          out += String.fromCharCode(Number.parseInt(hex, 16))
        } else if (next !== undefined) out += next
        continue
      }
      out += ch
    }
    throw new Error('Unterminated string literal in locale source')
  }

  readTemplate() {
    this.pos += 1 // backtick
    let out = ''
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos++]
      if (ch === '`') return out
      if (ch === '\\') {
        const next = this.src[this.pos++]
        out += next === 'n' ? '\n' : next ?? ''
        continue
      }
      if (ch === '$' && this.src[this.pos] === '{') {
        this.pos += 1
        const start = this.pos
        let depth = 1
        while (this.pos < this.src.length && depth > 0) {
          const c = this.src[this.pos++]
          if (c === '{') depth += 1
          else if (c === '}') depth -= 1
        }
        const expr = this.src.slice(start, this.pos - 1).trim()
        const ident = expr.match(/^([A-Za-z_][A-Za-z0-9_]*)/)?.[1]
        if (ident) out += `{${ident}}`
        continue
      }
      out += ch
    }
    throw new Error('Unterminated template literal in locale source')
  }

  readIdent() {
    this.skipTrivia()
    const match = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(this.src.slice(this.pos))
    if (!match) throw new Error(`Expected identifier at offset ${this.pos} near ${JSON.stringify(this.src.slice(this.pos, this.pos + 30))}`)
    this.pos += match[0].length
    return match[0]
  }

  skipTypeSuffix() {
    // Skip `as const` or `satisfies Type<...>` modifiers after a value.
    for (;;) {
      this.skipTrivia()
      const rest = this.src.slice(this.pos)
      if (/^as\s+const\b/.test(rest)) {
        this.pos += rest.match(/^as\s+const\b/)[0].length
        continue
      }
      if (/^as\s+[A-Za-z_$]/.test(rest)) {
        const m = rest.match(/^as\s+[A-Za-z_$][A-Za-z0-9_$<>,\s[\].|]*/)
        this.pos += m[0].length
        continue
      }
      if (/^satisfies\b/.test(rest)) {
        this.pos += 'satisfies'.length
        let depth = 0
        while (this.pos < this.src.length) {
          const c = this.src[this.pos]
          if (c === '<') depth += 1
          else if (c === '>') depth -= 1
          else if (depth === 0 && (c === ',' || c === '}' || c === ']')) break
          this.pos += 1
        }
        continue
      }
      break
    }
  }

  parseValue() {
    this.skipTrivia()
    const ch = this.src[this.pos]
    if (ch === '{') return this.parseObject()
    if (ch === '[') return this.parseArray()
    if (ch === "'" || ch === '"') return this.readString()
    if (ch === '`') return this.readTemplate()
    if (/[-0-9]/.test(ch)) {
      const m = /^-?\d+(?:\.\d+)?/.exec(this.src.slice(this.pos))
      if (m) {
        this.pos += m[0].length
        return Number(m[0])
      }
    }
    const ident = this.readIdent()
    if (ident === 'true') return true
    if (ident === 'false') return false
    if (ident === 'null') return null
    if (ident === 'undefined') return undefined
    // Reference to another literal const in the same module.
    return this.parseConstObject(ident)
  }

  parseConstObject(name) {
    if (this.constCache.has(name)) return this.constCache.get(name)
    const pattern = new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/\$/g, '\\$')}\\b`)
    const match = pattern.exec(this.src)
    if (!match) throw new Error(`Constant ${name} not found for literal resolution`)
    let cursor = match.index + match[0].length
    // Skip TS type annotation `: Type` until `=` while ignoring comments, strings, and `=>`.
    let angleDepth = 0
    let parenDepth = 0
    let braceDepth = 0
    let bracketDepth = 0
    while (cursor < this.src.length) {
      const c = this.src[cursor]
      if (c === '/' && this.src[cursor + 1] === '/') {
        cursor += 2
        while (cursor < this.src.length && this.src[cursor] !== '\n') cursor += 1
        continue
      }
      if (c === '/' && this.src[cursor + 1] === '*') {
        cursor += 2
        while (cursor < this.src.length && !(this.src[cursor] === '*' && this.src[cursor + 1] === '/')) cursor += 1
        cursor += 2
        continue
      }
      if (c === "'" || c === '"' || c === '`') {
        const quote = c
        cursor += 1
        while (cursor < this.src.length && this.src[cursor] !== quote) {
          if (this.src[cursor] === '\\') cursor += 2
          else cursor += 1
        }
        cursor += 1
        continue
      }
      if (c === '=' && this.src[cursor + 1] === '>') {
        cursor += 2
        continue
      }
      if (c === '<') angleDepth += 1
      else if (c === '>') angleDepth = Math.max(0, angleDepth - 1)
      else if (c === '(') parenDepth += 1
      else if (c === ')') parenDepth = Math.max(0, parenDepth - 1)
      else if (c === '{') braceDepth += 1
      else if (c === '}') braceDepth = Math.max(0, braceDepth - 1)
      else if (c === '[') bracketDepth += 1
      else if (c === ']') bracketDepth = Math.max(0, bracketDepth - 1)
      else if (
        c === '=' &&
        this.src[cursor + 1] !== '=' &&
        angleDepth === 0 &&
        parenDepth === 0 &&
        braceDepth === 0 &&
        bracketDepth === 0
      ) {
        break
      }
      cursor += 1
    }
    const saved = this.pos
    this.pos = cursor + 1
    const value = this.parseValue()
    this.pos = saved
    this.constCache.set(name, value)
    return value
  }

  parseObject() {
    this.pos += 1 // {
    const obj = {}
    for (;;) {
      this.skipTrivia()
      if (this.src[this.pos] === '}') {
        this.pos += 1
        return obj
      }
      if (this.src.startsWith('...', this.pos)) {
        throw new Error(`Unsupported spread in locale literal at offset ${this.pos}: ${this.src.slice(this.pos, this.pos + 40)}`)
      }
      let key
      if (this.src[this.pos] === "'" || this.src[this.pos] === '"') key = this.readString()
      else if (this.src[this.pos] === '[') {
        // Computed keys unsupported; advance past brackets.
        throw new Error(`Computed object key unsupported at offset ${this.pos}`)
      } else key = this.readIdent()
      this.skipTrivia()
      if (this.src[this.pos] !== ':') throw new Error(`Expected ':' after key ${key} at offset ${this.pos}`)
      this.pos += 1
      obj[key] = this.parseValue()
      this.skipTrivia()
      // Allow per-value `as const` inside object literal.
      if (this.src.slice(this.pos, this.pos + 8) === 'as const') {
        this.pos += 8
        this.skipTrivia()
      }
      if (this.src[this.pos] === ',') {
        this.pos += 1
        continue
      }
      if (this.src[this.pos] === '}') {
        this.pos += 1
        return obj
      }
      throw new Error(`Expected ',' or '}' after property ${key} at offset ${this.pos} near ${JSON.stringify(this.src.slice(this.pos, this.pos + 40))}`)
    }
  }

  parseArray() {
    this.pos += 1 // [
    const arr = []
    for (;;) {
      this.skipTrivia()
      if (this.src[this.pos] === ']') {
        this.pos += 1
        return arr
      }
      arr.push(this.parseValue())
      this.skipTrivia()
      if (this.src.slice(this.pos, this.pos + 8) === 'as const') {
        this.pos += 8
        this.skipTrivia()
      }
      if (this.src[this.pos] === ',') {
        this.pos += 1
        continue
      }
      if (this.src[this.pos] === ']') {
        this.pos += 1
        return arr
      }
      throw new Error(`Expected ',' or ']' in array at offset ${this.pos}`)
    }
  }
}

export function extractExportedLiteral(filePath, varName) {
  const source = readFileSync(filePath, 'utf8')
  const parser = new LiteralParser(source)
  return parser.parseConstObject(varName)
}

function placeholdersOf(text) {
  const set = new Set()
  for (const match of text.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) set.add(match[1])
  return set
}

function sameSet(a, b) {
  if (a.size !== b.size) return false
  for (const item of a) if (!b.has(item)) return false
  return true
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function compareCatalogTrees(enValue, otherValue, path, localeCode, errors, allowEmpty = false) {
  compareTrees(enValue, otherValue, path, localeCode, errors, allowEmpty)
}

function compareTrees(enValue, otherValue, path, localeCode, errors, allowEmpty) {
  if (Array.isArray(enValue)) {
    if (!Array.isArray(otherValue)) {
      errors.push(`${localeCode} ${path}: expected array, got ${typeof otherValue}`)
      return
    }
    if (enValue.length !== otherValue.length) {
      errors.push(`${localeCode} ${path}: array length ${otherValue.length} !== en length ${enValue.length}`)
    }
    const limit = Math.min(enValue.length, otherValue.length)
    for (let i = 0; i < limit; i += 1) {
      compareTrees(enValue[i], otherValue[i], path ? `${path}[${i}]` : `[${i}]`, localeCode, errors, allowEmpty)
    }
    return
  }
  if (isPlainObject(enValue)) {
    if (!isPlainObject(otherValue)) {
      errors.push(`${localeCode} ${path}: expected object, got ${typeof otherValue}`)
      return
    }
    const enKeys = Object.keys(enValue).sort()
    const otherKeys = Object.keys(otherValue).sort()
    const missing = enKeys.filter(k => !Object.hasOwn(otherValue, k))
    const extra = otherKeys.filter(k => !Object.hasOwn(enValue, k))
    if (missing.length) errors.push(`${localeCode} ${path || '<root>'}: missing keys [${missing.join(', ')}]`)
    if (extra.length) errors.push(`${localeCode} ${path || '<root>'}: extra keys [${extra.join(', ')}]`)
    for (const k of enKeys) {
      if (Object.hasOwn(otherValue, k)) {
        compareTrees(enValue[k], otherValue[k], path ? `${path}.${k}` : k, localeCode, errors, allowEmpty)
      }
    }
    return
  }
  if (typeof enValue === 'string') {
    if (typeof otherValue !== 'string') {
      errors.push(`${localeCode} ${path}: expected string, got ${typeof otherValue}`)
      return
    }
    const optionalEmpty = allowEmpty && OPTIONAL_EMPTY_KEY_PATTERN.test(path)
    if (!optionalEmpty && otherValue.trim().length === 0) {
      errors.push(`${localeCode} ${path}: empty string`)
    }
    if (enValue.trim().length === 0 && !optionalEmpty) {
      errors.push(`en ${path}: reference string is empty`)
    }
    const expectedPh = placeholdersOf(enValue)
    const actualPh = placeholdersOf(otherValue)
    if (!sameSet(expectedPh, actualPh)) {
      errors.push(
        `${localeCode} ${path}: placeholder mismatch {${[...actualPh].sort().join(', ')}} !== en {${[...expectedPh].sort().join(', ')}}`,
      )
    }
    return
  }
  if (typeof otherValue !== typeof enValue) {
    errors.push(`${localeCode} ${path}: expected type ${typeof enValue}, got ${typeof otherValue}`)
  }
}

function assertNonEmptyMap(map, label, errors) {
  if (!isPlainObject(map)) {
    errors.push(`${label}: not an object`)
    return
  }
  for (const [key, value] of Object.entries(map)) {
    if (typeof value === 'string') {
      if (value.trim().length === 0) errors.push(`${label}.${key}: empty string`)
    } else if (Array.isArray(value)) {
      errors.push(`${label}.${key}: unexpected array`)
    } else if (isPlainObject(value)) {
      assertNonEmptyMap(value, `${label}.${key}`, errors)
    } else {
      errors.push(`${label}.${key}: non-string value (${typeof value})`)
    }
  }
}

export function checkI18nContracts(repoRoot = resolve(import.meta.dirname, '..')) {
  const errors = []
  const groups = []

  // 1. Studio 8 locales
  {
    const catalogs = {}
    for (const code of EIGHT_LOCALES) {
      catalogs[code] = extractExportedLiteral(join(repoRoot, 'template/src/i18n', `${code}.ts`), code)
    }
    for (const code of EIGHT_LOCALES) {
      if (code !== 'en') compareTrees(catalogs.en, catalogs[code], '', code, errors, true)
    }
    // Also verify reference `en` has no accidental blanks outside optional accent.
    assertNonEmptyExceptAccent(catalogs.en, 'en', errors)
    groups.push(`studio (${EIGHT_LOCALES.length} locales)`)
  }

  // 2. Marketing 8 locales
  {
    const catalogs = {}
    for (const code of EIGHT_LOCALES) {
      catalogs[code] = extractExportedLiteral(
        join(repoRoot, 'modules/marketing/src/marketing/locales', `${code}.ts`),
        code,
      )
    }
    assertNonEmptyExceptAccent(catalogs.en, 'en', errors, false)
    for (const code of EIGHT_LOCALES) {
      if (code !== 'en') compareTrees(catalogs.en, catalogs[code], '', code, errors, false)
    }
    groups.push(`marketing (${EIGHT_LOCALES.length} locales)`)
  }

  // 3. Commerce 8 locales (messages.ts)
  {
    const messages = extractExportedLiteral(join(repoRoot, 'modules/commerce/src/commerce/messages.ts'), 'messages')
    const present = Object.keys(messages).sort()
    if (present.join(',') !== [...EIGHT_LOCALES].sort().join(',')) {
      errors.push(`commerce messages locales mismatch: [${present.join(', ')}]`)
    }
    assertNonEmptyExceptAccent(messages.en, 'commerce.en', errors, false)
    for (const code of EIGHT_LOCALES) {
      if (messages[code] && code !== 'en') compareTrees(messages.en, messages[code], '', `commerce.${code}`, errors, false)
    }
    groups.push(`commerce (${EIGHT_LOCALES.length} locales)`)
  }

  // 4. Admin 2 locales (MESSAGES in ui/i18n.ts)
  {
    const adminMessages = extractExportedLiteral(join(repoRoot, 'template/src/admin/ui/i18n.ts'), 'MESSAGES')
    compareTrees(adminMessages.en, adminMessages.zh, '', 'admin.zh', errors, false)
    assertNonEmptyExceptAccent(adminMessages.en, 'admin.en', errors, false)
    groups.push('admin (en, zh)')
  }

  // 5. Admin settings-zh.ts label / option / group / test copy maps
  {
    const file = join(repoRoot, 'template/src/admin/ui/settings-zh.ts')
    for (const varName of [
      'SETTING_FIELD_LABEL_ZH',
      'SETTING_FIELD_DESC_ZH',
      'SETTING_GROUP_ZH',
      'GENERIC_OPTION_ZH',
      'TEST_SPEC_ZH',
      'TEST_OPTION_ZH',
    ]) {
      assertNonEmptyMap(extractExportedLiteral(file, varName), `settings-zh.${varName}`, errors)
    }
    groups.push('admin settings-zh')
  }

  return { ok: errors.length === 0, errors, groups }
}

function assertNonEmptyExceptAccent(value, label, errors, allowEmpty = true) {
  if (typeof value === 'string') {
    if (!allowEmpty || !OPTIONAL_EMPTY_KEY_PATTERN.test(label)) {
      if (value.trim().length === 0) errors.push(`${label}: empty string`)
    }
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNonEmptyExceptAccent(item, `${label}[${i}]`, errors, allowEmpty))
    return
  }
  if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      assertNonEmptyExceptAccent(item, label ? `${label}.${key}` : key, errors, allowEmpty)
    }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const result = checkI18nContracts(resolve(fileURLToPath(new URL('../', import.meta.url))))
  if (!result.ok) {
    console.error(`i18n contract check failed with ${result.errors.length} error(s):`)
    for (const line of result.errors.slice(0, 200)) console.error('  - ' + line)
    process.exitCode = 1
  } else {
    console.log(`i18n contract check passed (${result.groups.join(', ')}).`)
  }
}
