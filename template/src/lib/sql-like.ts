/**
 * Escapes SQL LIKE wildcards (`\`, `%`, `_`) so user search input is matched literally
 * when paired with `LIKE ? ESCAPE '\'`.
 */
export function escapeSqlLike(input: string, maxLen = 120): string {
  return input
    .trim()
    .slice(0, maxLen)
    .replace(/[\\%_]/g, ch => `\\${ch}`)
}

export function likeSearchPattern(input: string, maxLen = 120): string {
  return `%${escapeSqlLike(input, maxLen)}%`
}
