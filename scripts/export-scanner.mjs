/**
 * Zero-dependency JS/TS lexical scanner and top-level ES module runtime export parser.
 * Uses Node's built-in SWC-backed `module.stripTypeScriptTypes` as the primary TypeScript
 * erasure pass so all type syntax (unions, intersections, nested generics, angle-bracket
 * assertions, optional call generics, generic arrows, type-only imports/exports) is stripped
 * by a real TypeScript parser before runtime export extraction, with a hardened recursive-descent
 * fallback for syntax that cannot be stripped (e.g. JSX/TSX).
 */

import { stripTypeScriptTypes } from 'node:module'

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'case', 'throw', 'in', 'instanceof', 'typeof', 'void', 'delete',
  'new', 'await', 'yield', 'of', 'else', 'do', 'export', 'default',
])

const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with'])

const REGEX_PRECEDING_PUNCT = new Set([
  '(', '[', '{', ',', ';', ':', '=', '?', '!', '&', '|', '^', '~',
  '+', '-', '*', '/', '%', '<', '>', '=>', '??', '&&', '||',
  '==', '!=', '===', '!==', '<=', '>=', '<<', '>>', '>>>',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '??=', '&&=', '||=',
  '**', '**=', '...',
])

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$'
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9')
}

function canStartRegex(prevToken) {
  if (!prevToken) return true
  if (prevToken.type === 'keyword') return REGEX_PRECEDING_KEYWORDS.has(prevToken.value)
  if (prevToken.type === 'punct') {
    if (prevToken.value === ')' && prevToken.isControlClose) return true
    if (prevToken.value === '}' && !prevToken.isExprClose) return true
    return REGEX_PRECEDING_PUNCT.has(prevToken.value)
  }
  return false
}

function scanRegexLiteral(source, start) {
  let i = start + 1
  const len = source.length
  let inCharClass = false
  while (i < len) {
    const ch = source[i]
    if (ch === '\n' || ch === '\r') return -1
    if (ch === '\\') {
      if (i + 1 >= len || source[i + 1] === '\n' || source[i + 1] === '\r') return -1
      i += 2
      continue
    }
    if (ch === '[') {
      inCharClass = true
      i++
      continue
    }
    if (ch === ']') {
      inCharClass = false
      i++
      continue
    }
    if (ch === '/' && !inCharClass) {
      i++
      while (i < len && /[a-zA-Z]/.test(source[i])) i++
      return i
    }
    i++
  }
  return -1
}

function scanTemplateChunk(source, start) {
  let i = start
  const len = source.length
  let newlines = ''
  while (i < len) {
    const ch = source[i]
    if (ch === '\\') {
      if (source[i + 1] === '\n') newlines += '\n'
      i += 2
      continue
    }
    if (ch === '$' && source[i + 1] === '{') {
      return { end: i + 2, openedExpr: true, newlines }
    }
    if (ch === '`') {
      return { end: i + 1, openedExpr: false, newlines }
    }
    if (ch === '\n') newlines += '\n'
    i++
  }
  return { end: len, openedExpr: false, newlines }
}

const KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally',
  'for', 'from', 'function', 'if', 'import', 'in', 'instanceof', 'interface', 'let',
  'new', 'null', 'of', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try',
  'type', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'as', 'declare',
])

const MULTI_CHAR_PUNCTS = [
  '>>>=', '===', '!==', '>>>', '...', '**=', '<<=', '>>=', '&&=', '||=', '??=',
  '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '++', '--', '**', '<<', '>>',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '?.',
]

/**
 * Lexes JS/TS source into tokens (excluding comments) and simultaneously produces
 * a stripped code string with comments, string literals, template chunks, and regex
 * literals safely blanked out.
 */
export function scanJsSource(source) {
  const tokens = []
  let stripped = ''
  let withoutComments = ''
  let i = 0
  const len = source.length
  let prevToken = null
  let sawNewline = false
  const templateBraceStack = []
  const parenStack = []
  const braceExprStack = []

  const pushToken = (token) => {
    token.afterNewline = sawNewline
    sawNewline = false
    tokens.push(token)
    prevToken = token
  }

  while (i < len) {
    const ch = source[i]
    const next = source[i + 1]

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
      if (ch === '\n') {
        sawNewline = true
        stripped += '\n'
      } else if (ch !== '\r') {
        stripped += ch
      }
      withoutComments += ch
      i++
      continue
    }

    // Line comment
    if (ch === '/' && next === '/') {
      stripped += ' '
      withoutComments += ' '
      i += 2
      while (i < len && source[i] !== '\n') i++
      continue
    }

    // Block comment
    if (ch === '/' && next === '*') {
      stripped += ' '
      withoutComments += ' '
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') {
          sawNewline = true
          stripped += '\n'
          withoutComments += '\n'
        }
        i++
      }
      i += 2
      continue
    }

    // String literal
    if (ch === '\'' || ch === '"') {
      const start = i
      const quote = ch
      stripped += quote + quote
      i++
      while (i < len) {
        if (source[i] === '\\') {
          if (source[i + 1] === '\n') stripped += '\n'
          i += 2
          continue
        }
        if (source[i] === quote) {
          i++
          break
        }
        if (source[i] === '\n') stripped += '\n'
        i++
      }
      withoutComments += source.slice(start, i)
      pushToken({ type: 'string', value: '' })
      continue
    }

    // Template literal
    if (ch === '`') {
      const start = i
      stripped += '``'
      const res = scanTemplateChunk(source, i + 1)
      stripped += res.newlines
      i = res.end
      withoutComments += source.slice(start, i)
      if (res.openedExpr) {
        templateBraceStack.push(0)
        stripped += ' '
        pushToken({ type: 'punct', value: '${' })
      } else {
        pushToken({ type: 'string', value: '' })
      }
      continue
    }

    // Closing brace of a template `${...}` expression
    if (ch === '}' && templateBraceStack.length > 0 && templateBraceStack[templateBraceStack.length - 1] === 0) {
      const start = i
      templateBraceStack.pop()
      stripped += ' '
      pushToken({ type: 'punct', value: '}', isExprClose: true })
      const res = scanTemplateChunk(source, i + 1)
      stripped += res.newlines
      i = res.end
      withoutComments += source.slice(start, i)
      if (res.openedExpr) {
        templateBraceStack.push(0)
        stripped += ' '
        pushToken({ type: 'punct', value: '${' })
      } else {
        pushToken({ type: 'string', value: '' })
      }
      continue
    }

    // RegExp literal vs division / divide-assign operator: strictly determined by expression context (`canStartRegex`)
    if (ch === '/' && next !== '/' && next !== '*' && canStartRegex(prevToken)) {
      const end = scanRegexLiteral(source, i)
      if (end > i) {
        stripped += '/(?:)/'
        withoutComments += source.slice(i, end)
        i = end
        pushToken({ type: 'regex', value: '/(?:)/' })
        continue
      }
    }

    // Numeric literal
    if ((ch >= '0' && ch <= '9') || (ch === '.' && next >= '0' && next <= '9')) {
      const start = i
      i++
      while (i < len && /[0-9a-zA-Z_.]/.test(source[i])) i++
      const value = source.slice(start, i)
      stripped += value
      withoutComments += value
      pushToken({ type: 'number', value })
      continue
    }

    // Identifier or keyword
    if (isIdentStart(ch)) {
      const start = i
      i++
      while (i < len && isIdentPart(source[i])) i++
      const value = source.slice(start, i)
      stripped += value
      withoutComments += value
      const type = KEYWORDS.has(value) ? 'keyword' : 'ident'
      pushToken({ type, value })
      continue
    }

    // Punctuation / operators
    let punct = ch
    for (const candidate of MULTI_CHAR_PUNCTS) {
      if (source.startsWith(candidate, i)) {
        punct = candidate
        break
      }
    }
    stripped += punct
    withoutComments += punct
    i += punct.length

    if (punct === '(') {
      parenStack.push(Boolean(prevToken && prevToken.type === 'keyword' && CONTROL_PAREN_KEYWORDS.has(prevToken.value)))
      pushToken({ type: 'punct', value: '(' })
    } else if (punct === ')') {
      const isControlClose = parenStack.pop() ?? false
      pushToken({ type: 'punct', value: ')', isControlClose })
    } else if (punct === '{') {
      if (templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1]++
      }
      const isExpr = Boolean(prevToken && (
        (prevToken.type === 'punct' && ['(', '[', ',', ':', '=', '?', '=>', 'return'].includes(prevToken.value)) ||
        (prevToken.type === 'keyword' && ['return', 'throw', 'case', 'default', 'yield', 'await'].includes(prevToken.value))
      ))
      braceExprStack.push(isExpr)
      pushToken({ type: 'punct', value: '{' })
    } else if (punct === '}') {
      if (templateBraceStack.length > 0 && templateBraceStack[templateBraceStack.length - 1] > 0) {
        templateBraceStack[templateBraceStack.length - 1]--
      }
      const isExprClose = braceExprStack.pop() ?? false
      pushToken({ type: 'punct', value: '}', isExprClose })
    } else {
      pushToken({ type: 'punct', value: punct })
    }
  }

  return { tokens, stripped, withoutComments }
}

/**
 * Strips JS/TS comments, string literals, template text chunks, and regex literals
 * so non-code text can never satisfy contract checks.
 */
export function stripJsCommentsAndStrings(source) {
  return scanJsSource(source).stripped
}

/**
 * Strips ONLY JS/TS line and block comments while preserving all code, string/template SQL
 * literals, and RegExp literals verbatim.
 */
export function stripJsCommentsOnly(source) {
  return scanJsSource(source).withoutComments
}

function isStatementBoundary(prev) {
  if (!prev) return true
  if (prev.type === 'punct' && (prev.value === ';' || prev.value === '}')) return true
  return false
}

function isMemberPropertyName(tokens, tokenIndex) {
  if (tokenIndex < 1) return false
  const before = tokens[tokenIndex - 1]
  return Boolean(before && before.type === 'punct' && (before.value === '.' || before.value === '?.'))
}

function canStartTopLevelExport(tokens, index) {
  if (index === 0) return true
  const prev = tokens[index - 1]
  if (isStatementBoundary(prev)) return true
  // ASI: newline after an expression/declaration token when not continuing an operator/delimiter.
  if (tokens[index].afterNewline) {
    if (prev.type === 'punct' && (REGEX_PRECEDING_PUNCT.has(prev.value) || prev.value === '.' || prev.value === '?.')) {
      return false
    }
    if (
      prev.type === 'keyword' &&
      !isMemberPropertyName(tokens, index - 1) &&
      ['return', 'throw', 'const', 'let', 'var', 'function', 'class', 'export', 'import', 'from', 'as', 'default', 'async'].includes(prev.value)
    ) {
      return false
    }
    return true
  }
  return false
}

const TOP_LEVEL_DECL_STOP_KEYWORDS = new Set([
  'export', 'import', 'function', 'class', 'const', 'let', 'var', 'interface', 'type', 'enum', 'declare', 'async',
])

const CONTEXTUAL_BINDING_KEYWORDS = new Set([
  'async', 'from', 'of', 'type', 'as', 'declare',
])

const NON_GENERIC_ARG_PUNCTS = new Set([
  ';', '=', '==', '===', '!=', '!==', '&&', '||', '??',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '&&=', '||=', '??=', '<<=', '>>=', '>>>=', '**=',
  '++', '--', '<=', '>=', '<<', '**',
])

const GENERIC_FOLLOW_PUNCTS = new Set([
  '(', '.', '?.', ',', ';', ')', ']', '}', '${',
  '==', '===', '!=', '!==', '&&', '||', '??', '?',
])

const EXPR_CONTINUATION_TRAILING_PUNCTS = new Set([
  '(', '[', '{', ',', ':', '=', '?', '=>', '&&', '||', '??',
  '+', '-', '*', '/', '%', '**', '&', '|', '^', '==', '!=', '===', '!==',
  '<', '>', '<=', '>=', '<<', '>>', '>>>', '.', '?.', '...', '!', '~',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '&&=', '||=', '??=', '<<=', '>>=', '>>>=', '**=',
])

const EXPR_CONTINUATION_TRAILING_KEYWORDS = new Set([
  'new', 'typeof', 'void', 'delete', 'await', 'yield', 'in', 'instanceof', 'as', 'return', 'throw',
])

const TYPE_CONTINUATION_TRAILING_PUNCTS = new Set([
  '|', '&', ':', '=>', '?', ',', '.', '?.', '<',
])

const EXPR_TYPE_ASSERTION_STOPS = new Set([
  ',', ';', ')', ']', '}', '=', '&&', '||', '??', '?', ':',
  '+', '-', '*', '/', '%', '**', '==', '!=', '===', '!==', '<=', '>=',
])

const PREFIX_ANGLE_PRECEDING_PUNCTS = new Set([
  '=', '(', '[', '{', ',', ';', ':', '?', '=>', '&&', '||', '??',
  '+', '-', '*', '/', '%', '**', '!', '~',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '&&=', '||=', '??=', '<<=', '>>=', '>>>=', '**=',
])

const PREFIX_ANGLE_PRECEDING_KEYWORDS = new Set([
  'return', 'throw', 'await', 'yield', 'async', 'case', 'default', 'export', 'typeof', 'void', 'delete',
])

const ANGLE_ASSERTION_FOLLOW_KEYWORDS = new Set([
  'new', 'await', 'yield', 'typeof', 'void', 'delete', 'this', 'super', 'true', 'false', 'null', 'async', 'function', 'class',
])

const ANGLE_ASSERTION_FOLLOW_PUNCTS = new Set([
  '(', '[', '{', '!', '~', '+', '-', '++', '--',
])

function isBindingIdentToken(token) {
  if (!token) return false
  return token.type === 'ident' || (token.type === 'keyword' && CONTEXTUAL_BINDING_KEYWORDS.has(token.value))
}

function canPrecedeGenericTypeArgs(prevToken) {
  if (!prevToken) return false
  if (prevToken.type === 'ident') return true
  if (prevToken.type === 'punct' && (prevToken.value === ')' || prevToken.value === ']' || prevToken.value === '?.')) {
    return true
  }
  if (prevToken.type === 'keyword' && (prevToken.value === 'super' || prevToken.value === 'this' || prevToken.value === 'import')) {
    return true
  }
  return false
}

function canPrecedePrefixAngle(prevToken) {
  if (!prevToken) return true
  if (prevToken.type === 'punct') return PREFIX_ANGLE_PRECEDING_PUNCTS.has(prevToken.value)
  if (prevToken.type === 'keyword') return PREFIX_ANGLE_PRECEDING_KEYWORDS.has(prevToken.value)
  return false
}

/**
 * Matches a prefix `<TypeParams>(...) => ...` generic arrow or `<Type>expr` angle-bracket
 * type assertion starting at an expression prefix position (e.g. immediately after `=`, `(`, `,`,
 * `async`, `return`), returning the index right after the closing `>`, or -1 if not matched.
 */
function tryMatchPrefixAngleType(tokens, startIndex) {
  if (tokens[startIndex]?.type !== 'punct' || tokens[startIndex].value !== '<') return -1
  if (!canPrecedePrefixAngle(tokens[startIndex - 1])) return -1

  let j = startIndex + 1
  let angleDepth = 1
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0

  while (j < tokens.length) {
    const cur = tokens[j]
    if (cur.type === 'punct') {
      if (cur.value === '(') {
        parenDepth++
        j++
        continue
      }
      if (cur.value === ')') {
        if (parenDepth === 0) return -1
        parenDepth--
        j++
        continue
      }
      if (cur.value === '[') {
        bracketDepth++
        j++
        continue
      }
      if (cur.value === ']') {
        if (bracketDepth === 0) return -1
        bracketDepth--
        j++
        continue
      }
      if (cur.value === '{' || cur.value === '${') {
        braceDepth++
        j++
        continue
      }
      if (cur.value === '}') {
        if (braceDepth === 0) return -1
        braceDepth--
        j++
        continue
      }

      if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
        if (cur.value === ';') return -1
        if (cur.value === '<') {
          angleDepth++
          j++
          continue
        }
        if (cur.value === '>' || cur.value === '>>' || cur.value === '>>>') {
          const closeCount = cur.value.length
          if (closeCount > angleDepth) return -1
          angleDepth -= closeCount
          if (angleDepth === 0) {
            const after = tokens[j + 1]
            if (!after) return -1
            // Generic arrow `<K, V>(...) => ...`
            if (after.type === 'punct' && after.value === '(') {
              let k = j + 2
              let pDepth = 1
              while (k < tokens.length && pDepth > 0) {
                if (tokens[k].type === 'punct') {
                  if (tokens[k].value === '(') pDepth++
                  else if (tokens[k].value === ')') pDepth--
                }
                k++
              }
              if (pDepth === 0) {
                if (tokens[k]?.type === 'punct' && tokens[k].value === ':') {
                  k = skipTypeAnnotation(tokens, k + 1, new Set(['=>', ';', ',']))
                }
                if (tokens[k]?.type === 'punct' && tokens[k].value === '=>') {
                  return j + 1
                }
              }
            }
            // Angle-bracket type assertion `<Type>expr` (only when followed by a valid expression start)
            if (
              !after.afterNewline &&
              (after.type === 'ident' ||
                after.type === 'number' ||
                after.type === 'string' ||
                after.type === 'regex' ||
                (after.type === 'keyword' && ANGLE_ASSERTION_FOLLOW_KEYWORDS.has(after.value)) ||
                (after.type === 'punct' && ANGLE_ASSERTION_FOLLOW_PUNCTS.has(after.value)))
            ) {
              return j + 1
            }
            return -1
          }
          j++
          continue
        }
      }
    }
    j++
  }
  return -1
}

/**
 * Speculatively matches a TypeScript generic type-argument list (`<T, U>`) inside an expression
 * (e.g. `new Map<string, initAnalytics>()` or `fn<A, Array<B>>(x)`), while refusing comparison
 * operators such as `a < b, c = 1` or `a < b && c > d`.
 * Returns the index immediately after the closing `>` token, or -1 if not generic type args.
 */
function tryMatchGenericTypeArgs(tokens, startIndex) {
  if (tokens[startIndex]?.type !== 'punct' || tokens[startIndex].value !== '<') return -1
  if (!canPrecedeGenericTypeArgs(tokens[startIndex - 1])) return -1

  let j = startIndex + 1
  let angleDepth = 1
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0

  while (j < tokens.length) {
    const cur = tokens[j]
    if (cur.type === 'punct') {
      if (cur.value === '(') {
        parenDepth++
        j++
        continue
      }
      if (cur.value === ')') {
        if (parenDepth === 0) return -1
        parenDepth--
        j++
        continue
      }
      if (cur.value === '[') {
        bracketDepth++
        j++
        continue
      }
      if (cur.value === ']') {
        if (bracketDepth === 0) return -1
        bracketDepth--
        j++
        continue
      }
      if (cur.value === '{' || cur.value === '${') {
        braceDepth++
        j++
        continue
      }
      if (cur.value === '}') {
        if (braceDepth === 0) return -1
        braceDepth--
        j++
        continue
      }

      if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
        if (cur.value === '<') {
          angleDepth++
          j++
          continue
        }
        if (cur.value === '>' || cur.value === '>>' || cur.value === '>>>') {
          const closeCount = cur.value.length
          if (closeCount > angleDepth) return -1
          angleDepth -= closeCount
          if (angleDepth === 0) {
            const after = tokens[j + 1]
            if (
              !after ||
              after.afterNewline ||
              after.type === 'string' ||
              (after.type === 'punct' && GENERIC_FOLLOW_PUNCTS.has(after.value)) ||
              (after.type === 'keyword' && after.value === 'as') ||
              (after.type === 'ident' && after.value === 'satisfies')
            ) {
              return j + 1
            }
            return -1
          }
          j++
          continue
        }
        if (NON_GENERIC_ARG_PUNCTS.has(cur.value)) return -1
      }
    }
    j++
  }
  return -1
}

/**
 * Skips a TypeScript type annotation or type expression (`: Type`, `as Type`, `satisfies Type`),
 * balancing `()`, `[]`, `{}`, and nested `<>` (including `>>` / `>>>` closing tokens), and stops
 * right before a top-level terminator in `stopPuncts` or a top-level statement boundary.
 */
function skipTypeAnnotation(tokens, startIndex, stopPuncts) {
  let i = startIndex
  let paren = 0
  let bracket = 0
  let brace = 0
  let angle = 0

  while (i < tokens.length) {
    const t = tokens[i]
    const prev = i > startIndex ? tokens[i - 1] : null
    const atTop = paren === 0 && bracket === 0 && brace === 0 && angle === 0

    if (atTop) {
      if (t.type === 'punct' && stopPuncts.has(t.value)) return i
      if (
        i > startIndex &&
        t.afterNewline &&
        t.type === 'keyword' &&
        TOP_LEVEL_DECL_STOP_KEYWORDS.has(t.value) &&
        !(prev && prev.type === 'punct' && TYPE_CONTINUATION_TRAILING_PUNCTS.has(prev.value)) &&
        !(prev && prev.type === 'keyword' && (prev.value === 'extends' || prev.value === 'keyof' || prev.value === 'typeof' || prev.value === 'readonly' || prev.value === 'infer'))
      ) {
        return i
      }
    }

    if (t.type === 'punct') {
      if (t.value === '(') paren++
      else if (t.value === ')') {
        if (paren === 0) return i
        paren--
      } else if (t.value === '[') bracket++
      else if (t.value === ']') {
        if (bracket === 0) return i
        bracket--
      } else if (t.value === '{' || t.value === '${') brace++
      else if (t.value === '}') {
        if (brace === 0) return i
        brace--
      } else if (t.value === '<') {
        angle++
      } else if (t.value === '>' || t.value === '>>' || t.value === '>>>') {
        angle = Math.max(0, angle - t.value.length)
      } else if (t.value === '>=' && angle === 1 && paren === 0 && bracket === 0 && brace === 0 && stopPuncts.has('=')) {
        // Handle tightly-spaced `const x: Foo<Bar>=1` where `>=` merges `>` and `=`.
        return i
      }
    }
    i++
  }
  return i
}

/**
 * Skips a JS/TS initializer or default-value expression without collecting any identifiers,
 * balancing `()`, `[]`, `{}`. When `pureJs` is false (fallback mode without TS stripping),
 * also skips generic type arguments `<...>`, prefix generic arrows / angle-bracket assertions,
 * and `as` / `satisfies` type assertions (including unions/intersections/nested generics).
 */
function skipExpression(tokens, startIndex, stopPuncts, pureJs = false) {
  let i = startIndex
  let paren = 0
  let bracket = 0
  let brace = 0
  const allowStatementAsi = stopPuncts.has(';')

  while (i < tokens.length) {
    const t = tokens[i]
    const prev = i > startIndex ? tokens[i - 1] : null
    const atTop = paren === 0 && bracket === 0 && brace === 0

    if (atTop) {
      if (t.type === 'punct' && stopPuncts.has(t.value)) return i
      if (
        allowStatementAsi &&
        i > startIndex &&
        t.afterNewline &&
        t.type === 'keyword' &&
        TOP_LEVEL_DECL_STOP_KEYWORDS.has(t.value) &&
        !(prev && prev.type === 'punct' && EXPR_CONTINUATION_TRAILING_PUNCTS.has(prev.value)) &&
        !(prev && prev.type === 'keyword' && !isMemberPropertyName(tokens, i - 1) && EXPR_CONTINUATION_TRAILING_KEYWORDS.has(prev.value))
      ) {
        return i
      }
    }

    if (!pureJs) {
      if (t.type === 'punct' && t.value === '<') {
        const afterGeneric = tryMatchGenericTypeArgs(tokens, i)
        if (afterGeneric > i) {
          i = afterGeneric
          continue
        }
        const afterPrefixAngle = tryMatchPrefixAngleType(tokens, i)
        if (afterPrefixAngle > i) {
          i = afterPrefixAngle
          continue
        }
      }

      if (
        ((t.type === 'keyword' && t.value === 'as') || (t.type === 'ident' && t.value === 'satisfies')) &&
        !(prev && prev.type === 'punct' && (prev.value === '.' || prev.value === '?.'))
      ) {
        i = skipTypeAnnotation(tokens, i + 1, EXPR_TYPE_ASSERTION_STOPS)
        continue
      }
    }

    if (t.type === 'punct') {
      if (t.value === '(') paren++
      else if (t.value === ')') {
        if (paren === 0 && stopPuncts.has(')')) return i
        paren = Math.max(0, paren - 1)
      } else if (t.value === '[') bracket++
      else if (t.value === ']') {
        if (bracket === 0 && stopPuncts.has(']')) return i
        bracket = Math.max(0, bracket - 1)
      } else if (t.value === '{' || t.value === '${') brace++
      else if (t.value === '}') {
        if (brace === 0 && stopPuncts.has('}')) return i
        brace = Math.max(0, brace - 1)
      }
    }
    i++
  }
  return i
}

function skipBalancedBrackets(tokens, startIndex) {
  if (tokens[startIndex]?.type !== 'punct' || tokens[startIndex].value !== '[') return startIndex
  let i = startIndex + 1
  let depth = 1
  while (i < tokens.length && depth > 0) {
    const t = tokens[i]
    if (t.type === 'punct') {
      if (t.value === '[') depth++
      else if (t.value === ']') depth--
    }
    i++
  }
  return i
}

/**
 * Recursive-descent binding-pattern parser (identifier, object destructuring, array destructuring).
 * Collects identifiers STRICTLY in binding positions and skips default-value initializers via
 * `skipExpression()` so generic type args or expressions inside defaults never pollute valueBindings.
 */
function parseBindingPattern(tokens, startIndex, record, pureJs = false) {
  let i = startIndex
  const t = tokens[i]
  if (!t) return i

  if (isBindingIdentToken(t)) {
    record(t.value)
    return i + 1
  }

  if (t.type === 'punct' && t.value === '{') {
    i++
    while (i < tokens.length && !(tokens[i].type === 'punct' && tokens[i].value === '}')) {
      if (tokens[i].type === 'punct' && tokens[i].value === ',') {
        i++
        continue
      }
      if (tokens[i].type === 'punct' && tokens[i].value === '...') {
        i++
        i = parseBindingPattern(tokens, i, record, pureJs)
      } else if (tokens[i].type === 'punct' && tokens[i].value === '[') {
        i = skipBalancedBrackets(tokens, i)
        if (tokens[i]?.type === 'punct' && tokens[i].value === ':') {
          i++
          i = parseBindingPattern(tokens, i, record, pureJs)
        }
      } else if (tokens[i].type === 'string' || tokens[i].type === 'number') {
        i++
        if (tokens[i]?.type === 'punct' && tokens[i].value === ':') {
          i++
          i = parseBindingPattern(tokens, i, record, pureJs)
        }
      } else if (tokens[i].type === 'ident' || tokens[i].type === 'keyword') {
        if (tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === ':') {
          i += 2
          i = parseBindingPattern(tokens, i, record, pureJs)
        } else {
          record(tokens[i].value)
          i++
        }
      } else {
        i++
        continue
      }

      if (tokens[i]?.type === 'punct' && tokens[i].value === '=') {
        i = skipExpression(tokens, i + 1, new Set([',', '}']), pureJs)
      }
      if (tokens[i]?.type === 'punct' && tokens[i].value === ',') {
        i++
      }
    }
    if (tokens[i]?.type === 'punct' && tokens[i].value === '}') i++
    return i
  }

  if (t.type === 'punct' && t.value === '[') {
    i++
    while (i < tokens.length && !(tokens[i].type === 'punct' && tokens[i].value === ']')) {
      if (tokens[i].type === 'punct' && tokens[i].value === ',') {
        i++
        continue
      }
      const before = i
      if (tokens[i].type === 'punct' && tokens[i].value === '...') {
        i++
        i = parseBindingPattern(tokens, i, record, pureJs)
      } else {
        i = parseBindingPattern(tokens, i, record, pureJs)
      }
      if (tokens[i]?.type === 'punct' && tokens[i].value === '=') {
        i = skipExpression(tokens, i + 1, new Set([',', ']']), pureJs)
      }
      if (tokens[i]?.type === 'punct' && tokens[i].value === ',') {
        i++
      } else if (i === before) {
        i++
      }
    }
    if (tokens[i]?.type === 'punct' && tokens[i].value === ']') i++
    return i
  }

  return i
}

function isValidDeclaratorEnd(tokens, index) {
  const tok = tokens[index]
  if (!tok) return true
  if (tok.type === 'punct' && (tok.value === ',' || tok.value === ';')) return true
  if (tok.afterNewline) return true
  return false
}

/**
 * Structured recursive-descent parser for `const|let|var` variable statements (R7-3 / R8-3 / R8-4).
 * Parses each declarator strictly as: `BindingPattern [!] [: TypeAnnotation] [= Initializer]`,
 * and commits bindings ONLY after the declarator reaches a valid terminator (`,`, `;`, EOF, or ASI
 * newline) so malformed or partial syntax can never leak type identifiers into valueBindings.
 * Returns the index of the last consumed token in the statement.
 */
function collectVariableStatementBindings(tokens, startIndex, targets, pureJs = false) {
  let i = startIndex
  const commit = names => {
    for (const name of names) {
      for (const set of targets) set.add(name)
    }
  }

  while (i < tokens.length) {
    const declaratorNames = []
    const afterPattern = parseBindingPattern(tokens, i, name => declaratorNames.push(name), pureJs)
    if (afterPattern === i) break
    i = afterPattern

    if (!pureJs) {
      // Optional TypeScript definite assignment assertion (`let x!: Foo`)
      if (tokens[i]?.type === 'punct' && tokens[i].value === '!') {
        i++
      }

      // Optional type annotation (`: Type`)
      if (tokens[i]?.type === 'punct' && tokens[i].value === ':') {
        i = skipTypeAnnotation(tokens, i + 1, new Set(['=', ',', ';']))
      }
    }

    // Optional initializer (`= Expr`, including tightly spaced `Foo<Bar>=1` in fallback mode)
    if (tokens[i]?.type === 'punct' && (tokens[i].value === '=' || (!pureJs && tokens[i].value === '>='))) {
      i = skipExpression(tokens, i + 1, new Set([',', ';']), pureJs)
    }

    if (!isValidDeclaratorEnd(tokens, i)) {
      break
    }

    commit(declaratorNames)

    if (tokens[i]?.type === 'punct' && tokens[i].value === ',') {
      i++
      continue
    }
    if (tokens[i]?.type === 'punct' && tokens[i].value === ';') {
      return i
    }
    return Math.max(startIndex - 1, i - 1)
  }

  return Math.max(startIndex - 1, i - 1)
}

function isTypeModifierToken(tokens, index) {
  const cur = tokens[index]
  const next = tokens[index + 1]
  if (!cur || cur.type !== 'keyword' || cur.value !== 'type') return false
  if (!next || (next.type !== 'ident' && next.type !== 'keyword')) return false
  return next.value !== 'as'
}

function scanImportBindings(tokens, importIndex, valueBindings, typeOnlyBindings) {
  let j = importIndex + 1
  if (!tokens[j]) return importIndex
  // Side-effect import: `import './poly'`
  if (tokens[j].type === 'string') return j

  const isTypeOnlyImport = isTypeModifierToken(tokens, j) ||
    (tokens[j].type === 'keyword' && tokens[j].value === 'type' && tokens[j + 1]?.type === 'punct' && (tokens[j + 1].value === '{' || tokens[j + 1].value === '*'))
  if (isTypeOnlyImport) j++

  const targetSet = isTypeOnlyImport ? typeOnlyBindings : valueBindings

  // Default binding: `import Foo from '...'` or `import Foo, { ... } from '...'`
  if (tokens[j]?.type === 'ident') {
    targetSet.add(tokens[j].value)
    j++
    if (tokens[j]?.type === 'punct' && tokens[j].value === ',') j++
  }

  // Namespace binding: `import * as ns from '...'`
  if (tokens[j]?.type === 'punct' && tokens[j].value === '*') {
    if (tokens[j + 1]?.type === 'keyword' && tokens[j + 1].value === 'as' && tokens[j + 2]?.type === 'ident') {
      targetSet.add(tokens[j + 2].value)
      j += 3
    }
  }

  // Named bindings: `import { a, b as c, type D, type E as F } from '...'`
  if (tokens[j]?.type === 'punct' && tokens[j].value === '{') {
    j++
    while (j < tokens.length && !(tokens[j].type === 'punct' && tokens[j].value === '}')) {
      const itemIsType = isTypeModifierToken(tokens, j)
      if (itemIsType) j++
      if (tokens[j]?.type === 'ident' || tokens[j]?.type === 'keyword') {
        let localName = tokens[j].value
        j++
        if (tokens[j]?.type === 'keyword' && tokens[j].value === 'as') {
          j++
          if (tokens[j]?.type === 'ident' || tokens[j]?.type === 'keyword') {
            localName = tokens[j].value
            j++
          }
        }
        if (isTypeOnlyImport || itemIsType) typeOnlyBindings.add(localName)
        else valueBindings.add(localName)
      }
      if (tokens[j]?.type === 'punct' && tokens[j].value === ',') j++
      else if (tokens[j] && !(tokens[j].type === 'punct' && tokens[j].value === '}')) j++
    }
    if (tokens[j]?.type === 'punct' && tokens[j].value === '}') j++
  }

  // Advance past `from '...'` if present, returning index of the last consumed token.
  if (tokens[j]?.type === 'keyword' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'string') {
    return j + 1
  }
  return Math.max(importIndex, j - 1)
}

function tryStripTypeScriptToJs(source) {
  if (typeof stripTypeScriptTypes !== 'function') return null
  try {
    return stripTypeScriptTypes(source, { mode: 'strip' })
  } catch {
    try {
      return stripTypeScriptTypes(source, { mode: 'transform' })
    } catch {
      return null
    }
  }
}

function extractTopLevelRuntimeExportsFromTokens(tokens, pureJs) {
  const exports = new Set()
  const valueBindings = new Set()
  const typeOnlyBindings = new Set()
  const localExportEntries = []
  let braceDepth = 0
  let parenDepth = 0
  let bracketDepth = 0

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.type === 'punct') {
      if (tok.value === '{' || tok.value === '${') braceDepth++
      else if (tok.value === '}') braceDepth = Math.max(0, braceDepth - 1)
      else if (tok.value === '(') parenDepth++
      else if (tok.value === ')') parenDepth = Math.max(0, parenDepth - 1)
      else if (tok.value === '[') bracketDepth++
      else if (tok.value === ']') bracketDepth = Math.max(0, bracketDepth - 1)
      continue
    }

    if (braceDepth !== 0 || parenDepth !== 0 || bracketDepth !== 0) continue
    if (!canStartTopLevelExport(tokens, i)) continue

    // Ambient `declare ...` statements never create runtime value bindings.
    if (tok.type === 'keyword' && tok.value === 'declare') {
      let skip = i + 1
      if (tokens[skip]?.type === 'keyword' && tokens[skip].value === 'async') skip++
      if (tokens[skip]?.type === 'keyword' && ['function', 'class', 'const', 'let', 'var', 'enum', 'type', 'interface'].includes(tokens[skip].value)) {
        if (tokens[skip + 1]?.type === 'ident') typeOnlyBindings.add(tokens[skip + 1].value)
        i = skip + 1
      }
      continue
    }

    // Pure type-space declarations
    if (tok.type === 'keyword' && (tok.value === 'type' || tok.value === 'interface')) {
      if (tokens[i + 1]?.type === 'ident') {
        typeOnlyBindings.add(tokens[i + 1].value)
      }
      continue
    }

    // Top-level imports (distinguishing value imports vs `import type` / inline `type` specifiers)
    if (tok.type === 'keyword' && tok.value === 'import') {
      i = scanImportBindings(tokens, i, valueBindings, typeOnlyBindings)
      continue
    }

    // Non-exported top-level runtime value declarations
    if (tok.type === 'keyword' && (tok.value === 'async' || tok.value === 'function' || tok.value === 'class' || tok.value === 'enum')) {
      let idx = i
      if (tokens[idx]?.type === 'keyword' && tokens[idx].value === 'async') idx++
      if (tokens[idx]?.type === 'keyword' && (tokens[idx].value === 'function' || tokens[idx].value === 'class' || tokens[idx].value === 'enum')) {
        idx++
        if (tokens[idx]?.type === 'punct' && tokens[idx].value === '*') idx++
        if (tokens[idx]?.type === 'ident') {
          valueBindings.add(tokens[idx].value)
        }
        i = idx
      }
      continue
    }

    if (tok.type === 'keyword' && (tok.value === 'const' || tok.value === 'let' || tok.value === 'var')) {
      if (tok.value === 'const' && tokens[i + 1]?.type === 'keyword' && tokens[i + 1].value === 'enum') {
        if (tokens[i + 2]?.type === 'ident') valueBindings.add(tokens[i + 2].value)
        i += 2
        continue
      }
      i = collectVariableStatementBindings(tokens, i + 1, [valueBindings], pureJs)
      continue
    }

    if (tok.type !== 'keyword' || tok.value !== 'export') continue

    const cur = tokens[i + 1]
    if (!cur) break

    // Skip TypeScript type-only or ambient exports (and advance past their declaration token so it is not misread as a value binding)
    if (cur.type === 'keyword' && (cur.value === 'type' || cur.value === 'interface' || cur.value === 'declare')) {
      let skip = i + 1
      if (cur.value === 'declare') {
        skip++
        if (tokens[skip]?.type === 'keyword' && tokens[skip].value === 'async') skip++
      }
      if (tokens[skip]?.type === 'keyword' && ['type', 'interface', 'function', 'class', 'const', 'let', 'var', 'enum'].includes(tokens[skip].value)) {
        if (tokens[skip + 1]?.type === 'ident') typeOnlyBindings.add(tokens[skip + 1].value)
        i = skip + 1
      } else {
        i = skip
      }
      continue
    }

    // `export default ...` only exports `default` (never pollutes the named export set)
    if (cur.type === 'keyword' && cur.value === 'default') {
      exports.add('default')
      let idx = i + 2
      if (tokens[idx]?.type === 'keyword' && tokens[idx].value === 'async') idx++
      if (tokens[idx]?.type === 'keyword' && (tokens[idx].value === 'function' || tokens[idx].value === 'class')) {
        idx++
        if (tokens[idx]?.type === 'punct' && tokens[idx].value === '*') idx++
        if (tokens[idx]?.type === 'ident') valueBindings.add(tokens[idx].value)
        i = idx
      }
      continue
    }

    // `export async function foo`, `export function[*] foo`, `export class Foo`, `export enum Foo`
    let idx = i + 1
    if (tokens[idx]?.type === 'keyword' && tokens[idx].value === 'async') idx++
    if (tokens[idx]?.type === 'keyword' && (tokens[idx].value === 'function' || tokens[idx].value === 'class' || tokens[idx].value === 'enum')) {
      idx++
      if (tokens[idx]?.type === 'punct' && tokens[idx].value === '*') idx++
      if (tokens[idx]?.type === 'ident') {
        exports.add(tokens[idx].value)
        valueBindings.add(tokens[idx].value)
      }
      i = idx
      continue
    }

    // `export const|let|var a = ..., b = ...`
    if (cur.type === 'keyword' && (cur.value === 'const' || cur.value === 'let' || cur.value === 'var')) {
      if (cur.value === 'const' && tokens[i + 2]?.type === 'keyword' && tokens[i + 2].value === 'enum') {
        if (tokens[i + 3]?.type === 'ident') {
          exports.add(tokens[i + 3].value)
          valueBindings.add(tokens[i + 3].value)
        }
        i += 3
        continue
      }
      i = collectVariableStatementBindings(tokens, i + 2, [exports, valueBindings], pureJs)
      continue
    }

    // `export { a, b as c, type D } [from '...']`
    if (cur.type === 'punct' && cur.value === '{') {
      let j = i + 2
      const clauseItems = []
      while (j < tokens.length && !(tokens[j].type === 'punct' && tokens[j].value === '}')) {
        if (isTypeModifierToken(tokens, j)) {
          // Skip `type X` or `type X as Y`
          j++
          if (tokens[j]?.type === 'ident' || tokens[j]?.type === 'keyword') j++
          if (tokens[j]?.type === 'keyword' && tokens[j].value === 'as') j += 2
          if (tokens[j]?.type === 'punct' && tokens[j].value === ',') j++
          continue
        }
        if (tokens[j].type === 'ident' || tokens[j].type === 'keyword') {
          const localName = tokens[j].value
          let exportedName = localName
          j++
          if (tokens[j]?.type === 'keyword' && tokens[j].value === 'as') {
            j++
            if (tokens[j]?.type === 'ident' || tokens[j]?.type === 'keyword') {
              exportedName = tokens[j].value
              j++
            }
          }
          clauseItems.push({ local: localName, exported: exportedName })
        }
        if (tokens[j]?.type === 'punct' && tokens[j].value === ',') j++
        else if (tokens[j] && !(tokens[j].type === 'punct' && tokens[j].value === '}')) j++
      }
      const closeIndex = j
      const isReExport = tokens[closeIndex + 1]?.type === 'keyword' && tokens[closeIndex + 1].value === 'from'
      if (isReExport) {
        for (const item of clauseItems) exports.add(item.exported)
        i = closeIndex + 1
      } else {
        for (const item of clauseItems) localExportEntries.push(item)
        i = closeIndex
      }
      continue
    }

    // `export * as ns from '...'`
    if (cur.type === 'punct' && cur.value === '*') {
      if (tokens[i + 2]?.type === 'keyword' && tokens[i + 2].value === 'as' && tokens[i + 3]?.type === 'ident') {
        exports.add(tokens[i + 3].value)
      }
    }
  }

  // Pass 2: Local `export { local [as exported] }` contributes to runtime exports ONLY if `local`
  // is backed by a proven top-level runtime value binding (never a pure type/interface/import type).
  for (const entry of localExportEntries) {
    if (valueBindings.has(entry.local)) {
      exports.add(entry.exported)
    }
  }

  return exports
}

/**
 * Fallback parser without TS type stripping (used automatically when `stripTypeScriptTypes`
 * cannot transform input, e.g. JSX/TSX, and exported for direct regression testing).
 */
export function extractTopLevelRuntimeExportsFallback(source) {
  return extractTopLevelRuntimeExportsFromTokens(scanJsSource(source).tokens, false)
}

/**
 * Extracts all top-level runtime ES module export names from JS/TS source.
 * Primary path strips TypeScript syntax via Node's SWC-backed `stripTypeScriptTypes`
 * (mode `'strip'`, falling back to `'transform'` for enums/namespaces/angle assertions),
 * then extracts runtime bindings and exports from pure JavaScript tokens.
 */
export function extractTopLevelRuntimeExports(source) {
  const strippedJs = tryStripTypeScriptToJs(source)
  if (strippedJs !== null) {
    return extractTopLevelRuntimeExportsFromTokens(scanJsSource(strippedJs).tokens, true)
  }
  return extractTopLevelRuntimeExportsFallback(source)
}

export function hasTopLevelRuntimeExport(source, exportName) {
  return extractTopLevelRuntimeExports(source).has(exportName)
}
