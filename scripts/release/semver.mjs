/**
 * Canonical SemVer 2.0.0 (§9 prerelease + §11 precedence) parser and comparator.
 * Uses BigInt for major/minor/patch and numeric prerelease identifiers so arbitrarily
 * large integer versions never lose precision or collide.
 */

const NUMERIC_IDENT_RE = /^(?:0|[1-9]\d*)$/
const PRERELEASE_IDENT_RE = /^(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)$/
const SEMVER_RE = /^(v?)(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/

/**
 * Parses and validates a SemVer 2.0.0 version or `v`-prefixed tag (without build metadata).
 */
export function parseSemver(input, { allowPrerelease = true, requireVPrefix = false } = {}) {
  if (typeof input !== 'string') {
    throw new Error(`Invalid SemVer value: expected a string, received ${typeof input}.`)
  }
  const trimmed = input.trim()
  const match = trimmed.match(SEMVER_RE)
  if (!match) {
    const formatHint = requireVPrefix ? 'vX.Y.Z or vX.Y.Z-prerelease' : 'X.Y.Z or X.Y.Z-prerelease'
    throw new Error(`Invalid SemVer value "${input}". Expected ${formatHint}.`)
  }

  const [, vPrefix, majorStr, minorStr, patchStr, prereleaseStr] = match
  if (requireVPrefix && vPrefix !== 'v') {
    throw new Error(`Invalid release tag "${input}". Expected a leading "v" prefix (for example, v1.0.2).`)
  }

  let prerelease = []
  if (prereleaseStr !== undefined) {
    if (!allowPrerelease) {
      throw new Error(`Prerelease version "${input}" is not allowed here. Expected core X.Y.Z.`)
    }
    const segments = prereleaseStr.split('.')
    for (const seg of segments) {
      if (!seg || !PRERELEASE_IDENT_RE.test(seg)) {
        throw new Error(
          `Invalid SemVer §9 prerelease identifier "${seg}" in "${input}". Empty segments and numeric identifiers with leading zeros are disallowed.`,
        )
      }
    }
    prerelease = segments
  }

  const major = BigInt(majorStr)
  const minor = BigInt(minorStr)
  const patch = BigInt(patchStr)
  const core = `${majorStr}.${minorStr}.${patchStr}`
  const version = prerelease.length > 0 ? `${core}-${prerelease.join('.')}` : core

  return Object.freeze({
    major,
    minor,
    patch,
    core,
    prerelease: Object.freeze(prerelease),
    isPrerelease: prerelease.length > 0,
    version,
    tag: `v${version}`,
  })
}

/**
 * Returns true if the valid SemVer string includes a prerelease suffix.
 */
export function isPrerelease(input) {
  return parseSemver(input).isPrerelease
}

/**
 * Compares only the core `major.minor.patch` tuple of two SemVer values using exact BigInt comparison.
 * Returns -1, 0, or 1.
 */
export function compareCoreSemver(a, b) {
  const pa = typeof a === 'object' && a !== null && 'major' in a ? a : parseSemver(a)
  const pb = typeof b === 'object' && b !== null && 'major' in b ? b : parseSemver(b)
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1
  return 0
}

/**
 * Compares two SemVer 2.0.0 values according to §11 precedence rules.
 * Returns -1, 0, or 1.
 */
export function compareSemver(a, b) {
  const pa = typeof a === 'object' && a !== null && 'major' in a ? a : parseSemver(a)
  const pb = typeof b === 'object' && b !== null && 'major' in b ? b : parseSemver(b)

  const coreDiff = compareCoreSemver(pa, pb)
  if (coreDiff !== 0) return coreDiff

  const aPre = pa.prerelease
  const bPre = pb.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1

  const len = Math.min(aPre.length, bPre.length)
  for (let i = 0; i < len; i++) {
    const segA = aPre[i]
    const segB = bPre[i]
    if (segA === segB) continue
    const numA = NUMERIC_IDENT_RE.test(segA)
    const numB = NUMERIC_IDENT_RE.test(segB)
    if (numA && numB) {
      const diff = BigInt(segA) - BigInt(segB)
      return diff < 0n ? -1 : 1
    }
    if (numA) return -1
    if (numB) return 1
    return segA < segB ? -1 : 1
  }

  if (aPre.length === bPre.length) return 0
  return aPre.length < bPre.length ? -1 : 1
}
