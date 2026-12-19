/**
 * Cloudflare D1 imposes a hard 100-bound-parameter limit per SQL statement.
 * Chunk multi-row INSERTs and IN (...) queries conservatively at <= 80 bound parameters
 * so batch writes and lookups never approach the SQLite/D1 ceiling.
 */
export const D1_SAFE_PARAM_BUDGET = 80

export function chunkByD1Params<T>(
  items: readonly T[],
  paramsPerItem: number,
  reservedParams = 0,
  maxParams = D1_SAFE_PARAM_BUDGET,
): T[][] {
  if (!Number.isSafeInteger(paramsPerItem) || paramsPerItem < 1) {
    throw new RangeError('paramsPerItem must be a positive safe integer')
  }
  if (!Number.isSafeInteger(reservedParams) || reservedParams < 0) {
    throw new RangeError('reservedParams must be a non-negative safe integer')
  }
  const budget = Math.max(1, maxParams - reservedParams)
  const batchSize = Math.max(1, Math.floor(budget / paramsPerItem))
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += batchSize) {
    chunks.push(items.slice(i, i + batchSize))
  }
  return chunks
}
