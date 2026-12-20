import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  extractTopLevelRuntimeExports,
  hasTopLevelRuntimeExport,
  stripJsCommentsAndStrings,
  stripJsCommentsOnly,
} from './export-scanner.mjs'

export { extractTopLevelRuntimeExports, hasTopLevelRuntimeExport, stripJsCommentsAndStrings, stripJsCommentsOnly }

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function stripCommerceRootWrapper(text) {
  return text
    .replace(/^import \{ CommerceNavigation \} from '\.\.\/commerce\/navigation\.tsx'\r?\n/, '')
    .replace(/<body([^<>]*)><CommerceNavigation \/>/, '<body$1>')
}

/**
 * Known unmodified official template SHA-256 hashes from prior releases (including 748c0d2).
 * When an existing generated project still holds an unmodified prior base file, additive `--add`
 * can safely upgrade that shared base file while strictly preserving customized user files
 * (such as `src/routes/index.tsx`).
 */
export const KNOWN_LEGACY_HASHES = {
  'cloudflare.config.ts': new Set([
    '73c5993429d4f3c364daeac60b4d3ec1e72146fd9b37b406e0f5359e938e728d',
    '3b600b606f0b8bf0c923dc2ed0c209bba7e5d1a441f0766d7e5423218b66a3dc',
    '63fd3e301457588a5e3600724bd1b79201ce8118297199ff7897dcc1aa532eac',
    'f6ae03e8236a2f46c10267a520ce386fbd34c266264acadeca15841967c84b68',
  ]),
  'src/analytics.ts': new Set([
    'fb98f11c87f77fe431565e71048c65df918188680611dedd0cb4c0954ff2fa86',
    'f0fc594c37d4b331531f997d6de6ca72c3faa446e0112641ed558e25105b2e28',
    '602942eecc33d9707e4578f33d13568b48cc1800dce331fa961440ee5658a737',
    'b7536a35b79504af9f8309500f8635ef5d5fc4a6f8b7ded48bdde6454fa631d1',
    '9a434fc6675b92de80fb0a2d80a1f48f1c75838092941b4eec169ede6c343d11',
    '499bd0fb07ff94031e34c475200f37992bc22105dc0626bfa49517cfb9795e79',
  ]),
  'src/seo.ts': new Set([
    'f32c7be94481c8e15eb4a6244980fc389e5a01d6b2d66ef4a99a7c2df02403b0',
    '788d796c30b852daafde42b723e510775b2c8422544170f8f758b340a3e25e19',
    '8202de98f91fd466623696d02d5811402bb252de5aa6e9c4f9ebc36b0bc9758e',
    'a64a4ef55b9c4e9f4c282e4b39293a44da7fc89164c98924d33851a1b7bdcb58',
  ]),
  'src/rate-limit.ts': new Set([
    '4bc07970d5be0f82e12ab772268043f56b5814771fd0a278dd7aa92cc37068fd',
    '90df5884b97643e6f76c9720c7c02c6cdde63006bdab406716bf808f218d0e1f',
  ]),
  'src/admin/auth.ts': new Set([
    'cf21707973249c4b2859aa6058adb257972a385c4f37771cda8a1a4cb370b33e',
    '8d6122d8d558496e1be85f2a1aa8d488cb39635411652faed1166636ad141b5f',
    'ef823be0f8c4fa7023e2ba9eae477104140881cc23e670b8e28dc33f982c8154',
    '359eb0d7d9fed9492543d9d9fa3c181d8fa77fa380870bb956e5e4fe9b028e3c',
  ]),
  'src/routes/__root.tsx': new Set([
    '56d436bb2e320725a87c8a380f5efc6325c44d620d62b2013357e5d607f9c278',
    'ab891706582a12725941ad4b36ce5358beac52da7ba83334c19ad5c237ae8f78',
    '16e8ee8cefe628fc365aebef90fac473bdcaa7fc9eb71f3b93b1eb37da8c8f3b',
    '6f90c5d09c5a4046389b685e376cf56f5083c7aefaeee43a778cf9202ba305f',
    '3acf1a85be64988ca1e520af123967c09a8c3e8cfa73c586d8f8d8d16feebbff',
    'a9838804a8d04b1c29541714c8b8065fdfdd60709247a8105d73015e465fcb0a',
    '5d40293236867b9b462e53c3d65a1fc8be09a3d58d9ce8f09c9c6b26282460e2',
  ]),
  // v1.1.0–v1.2.0. Upgrade only the stock router and URL rewriting code.
  'src/router.tsx': new Set([
    'ed4112e3f539401d4983dabbc1bf82565020d478fedda20a2ae0effa672a8247',
    'f512ee81b60a5af24bdc7d5350216feb0d12133a808ab2e809dce1012e208425',
  ]),
  'src/locale-paths.ts': new Set([
    '579c7bb52e48e1f5ae25029eb1af00d16dfd7f56e08c0bfa74ddd0f748cd29ea',
    '777672d4de9aba9db4f6e03965bcee2ddb8c882508ba2047876948c6484e2e32',
  ]),
  'src/routeTree.gen.ts': new Set([
    '0614ca2c12cbdaee196fdc0f10944485a469647ec74ade78df03767adcc00c75',
    '7364fd923809f54ae61eda163249cc3d29630b2270f9ba8f5324b169770a8edf',
    'f4a843c61899ede2abbc4a7153e6a00557765f737b724b152463c533c4e0ddb0',
    'f37857401c69306f19b6d22c8fa63c2e860fc151c511b290fd24bdf04bbfff40',
  ]),
  'src/server.ts': new Set([
    '6f9c43bd73304ad79d47fe6d554762368b416145a648543463eade965da2d837',
    '4f06345ce880a7fd9acbf86a702b930ce083ab3f1ff8e3220a1c9ace8fb7709c',
    '58123dcc1ee8534b09d61d9a3b43abec57787bf0b1bd57fb6dba661230a83cf5',
    'a9e8e5f5ea1fafec264339b759bba460dcb8cd391e9bedd85f9f035a5810c8f0',
    '733091284e46fe613dc1c3928a3affee4ffddcda3c7fb8d6e4295c48a97dad19',
    'c4abfc9769b919aac80569c0ea00caaa6b1b06da619b8635ff10b707de22e095',
    '350b52b519c94d4d46d424f2ef0c2d9bbf3c0f3551baebfc14984b83068cc0c4',
    '450f5efaf3d33495394f2d2b35d7f1e9f2523554b1ab7240ef7d203f6d75e2df',
    'b3b48c7b63be3fcfb566c72e3566c927397c7ef258518348bbb01313942a8615',
    '127ba7ec97b08ed050a060942493750a83b7edb42bd7ec2818567d690da3f11f',
    'c3a040b49dc97acfa8663743123fe459fed9ae56d926cab3f2e0cbd296573422',
    'eab751ed596d220e3c8c3570a111b8bfa448c3efeb37c185fdf77b78055b0015',
    '1e020c1c4396e929cc0071394598f34a0fb3221d801ffd7b87410be389ec2597',
    'c06614ef1976eecb5bbebd22008c94deb79ae7470110316dddb63a7c44a7ee78',
    '06e6162e96df391d4813e147c10a43afbaa4c67af4058979be53ce54ab481e72',
    'bbcb4588f1738221ca060ea77c794a4228da54c0f6d1b5b218484a5aaf953077',
    'ca09756edc8d4589f1262d15294a00bccb3bb960c9fed057051f8c9fe21c4ab0',
  ]),
}

const TURNSTILE_CONFIG_BLOCK = [
  'const turnstileSiteKey = (site as { officialDemo?: boolean }).officialDemo === true',
  "  ? ''",
  "  : (process.env.STARTER_TURNSTILE_SITE_KEY?.trim() ?? '')",
  'const turnstileBindings = turnstileSiteKey',
  '  ? {',
  '      TURNSTILE_SITE_KEY: bindings.text(turnstileSiteKey),',
  "      TURNSTILE_HOSTNAMES: bindings.text(process.env.STARTER_TURNSTILE_HOSTNAMES?.trim() ?? ''),",
  '      TURNSTILE_SECRET_KEY: bindings.secret(),',
  '    }',
  '  : {}',
].join('\n')

function skipWhitespaceAndComments(src, pos) {
  let i = pos
  while (i < src.length) {
    const ch = src[i]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1
      continue
    }
    if (ch === '/' && src[i + 1] === '/') {
      i += 2
      while (i < src.length && src[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2
      while (i < src.length - 1 && !(src[i] === '*' && src[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    break
  }
  return i
}

function skipStringLiteral(src, pos) {
  const quote = src[pos]
  let i = pos + 1
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2
      continue
    }
    if (src[i] === quote) return i + 1
    i += 1
  }
  return src.length
}

function findMatchingBrace(src, openPos) {
  if (src[openPos] !== '{') return -1
  let depth = 0
  let i = openPos
  while (i < src.length) {
    const ch = src[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipStringLiteral(src, i)
      continue
    }
    if (ch === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) {
      i = skipWhitespaceAndComments(src, i)
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
    i += 1
  }
  return -1
}

function findTopLevelPropertyObject(src, objOpen, objClose, propName) {
  let depth = 0
  let i = objOpen + 1
  const hits = []
  while (i < objClose) {
    const ch = src[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipStringLiteral(src, i)
      continue
    }
    if (ch === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) {
      i = skipWhitespaceAndComments(src, i)
      continue
    }
    if (ch === '{' || ch === '[' || ch === '(') {
      depth += 1
      i += 1
      continue
    }
    if (ch === '}' || ch === ']' || ch === ')') {
      depth -= 1
      i += 1
      continue
    }
    if (depth === 0 && src.startsWith(propName, i)) {
      const prev = i > objOpen + 1 ? src[i - 1] : ' '
      const afterName = i + propName.length
      if (!/[A-Za-z0-9_$]/.test(prev) && !/[A-Za-z0-9_$]/.test(src[afterName] ?? '')) {
        const colonPos = skipWhitespaceAndComments(src, afterName)
        if (src[colonPos] === ':') {
          const valPos = skipWhitespaceAndComments(src, colonPos + 1)
          if (src[valPos] === '{') {
            const closePos = findMatchingBrace(src, valPos)
            if (closePos > valPos && closePos < objClose) {
              hits.push({ open: valPos, close: closePos })
              i = closePos + 1
              continue
            }
          }
        }
      }
    }
    i += 1
  }
  return hits.length === 1 ? hits[0] : null
}

function locateWorkerEnvObject(source) {
  const matches = [...source.matchAll(/export\s+default\s+defineConfig\s*\(/g)]
  if (matches.length !== 1) return null
  const defineIndex = matches[0].index
  const argStart = skipWhitespaceAndComments(source, defineIndex + matches[0][0].length)
  if (source[argStart] !== '{') return null
  const configClose = findMatchingBrace(source, argStart)
  if (configClose < 0) return null
  const workerObj = findTopLevelPropertyObject(source, argStart, configClose, 'worker')
  if (!workerObj) return null
  const envObj = findTopLevelPropertyObject(source, workerObj.open, workerObj.close, 'env')
  if (!envObj) return null
  return {
    defineIndex,
    envOpen: envObj.open,
    envClose: envObj.close,
    envInner: source.slice(envObj.open + 1, envObj.close),
  }
}

export function hasTurnstileInWorkerEnv(source) {
  const located = locateWorkerEnvObject(source)
  if (!located) return false
  const envCode = stripJsCommentsAndStrings(located.envInner)
  const fullCode = stripJsCommentsAndStrings(source)
  const directAll =
    /\bTURNSTILE_SITE_KEY\b/.test(envCode) &&
    /\bTURNSTILE_HOSTNAMES\b/.test(envCode) &&
    /\bTURNSTILE_SECRET_KEY\b/.test(envCode)
  if (directAll) return true
  const spreadInEnv = /\.\.\.\s*turnstileBindings\b/.test(envCode)
  const declAll =
    /\bconst\s+turnstileBindings\b/.test(fullCode) &&
    /\bTURNSTILE_SITE_KEY\b/.test(fullCode) &&
    /\bTURNSTILE_HOSTNAMES\b/.test(fullCode) &&
    /\bTURNSTILE_SECRET_KEY\b/.test(fullCode)
  return spreadInEnv && declAll
}

export function upgradeCloudflareTurnstileBindings(source) {
  if (hasTurnstileInWorkerEnv(source)) return { status: 'already_present', content: source }
  const code = stripJsCommentsAndStrings(source)
  const hasAny =
    /\b(?:TURNSTILE_SITE_KEY|TURNSTILE_HOSTNAMES|TURNSTILE_SECRET_KEY|turnstileSiteKey|turnstileBindings)\b/.test(
      code,
    )
  if (hasAny) return { status: 'conflict' }
  if (!/\bbindings\b/.test(code) || !/\bsite\b/.test(code)) return { status: 'conflict' }

  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const normalized = source.replace(/\r\n/g, '\n')
  const located = locateWorkerEnvObject(normalized)
  if (!located) return { status: 'conflict' }

  // Insert `...turnstileBindings,` inside worker.env first (higher offset), then top-level block before defineConfig.
  const afterOpen = normalized.slice(located.envOpen + 1, located.envClose)
  let envInsert
  if (afterOpen.includes('\n')) {
    const firstContentLine = afterOpen.split('\n').find(line => line.trim().length > 0)
    const indentMatch = firstContentLine?.match(/^([ \t]*)/)
    const indent = indentMatch ? indentMatch[1] : '      '
    envInsert = `\n${indent}...turnstileBindings,`
  } else {
    envInsert = ' ...turnstileBindings,'
  }

  const withEnvSpread =
    normalized.slice(0, located.envOpen + 1) + envInsert + normalized.slice(located.envOpen + 1)
  const nextNormalized =
    withEnvSpread.slice(0, located.defineIndex) +
    `${TURNSTILE_CONFIG_BLOCK}\n\n` +
    withEnvSpread.slice(located.defineIndex)

  const next = eol === '\r\n' ? nextNormalized.replace(/\n/g, '\r\n') : nextNormalized
  if (!hasTurnstileInWorkerEnv(next)) return { status: 'conflict' }
  return { status: 'upgraded', content: next }
}

// v1.0.0–v1.0.7, in order: base, Commerce, Media, both. Never replace these
// with the whole template, which would drop installed bindings and entrypoints.
const REDIRECT_CONFIG_HASHES = new Set([
  '0cc5d23892f88d9e6e7e5b148ef28e53b1e5847b4bfbb8e2726b91a5862dbb80',
  '9e5a1320b1c6db6742d28ed8c5ce4bb92114f7a58f2dbd2c6ab3ade7c55428bb',
  '8f039549d742ab6119b9065e15500e5b6e614fb85756a2c0e8769af92e925964',
  '7af1e33aa5cc7a5940dba379109b9f4f947fabc3b8281c09298d818a9e8c2e26',
])

const SHARED_BASE_CONTRACTS = [
  {
    path: 'cloudflare.config.ts',
    applies: ({ withMarketing, withCommerce }) => withMarketing || withCommerce,
    checks: [
      {
        label: 'worker.env Turnstile bindings (TURNSTILE_SITE_KEY, TURNSTILE_HOSTNAMES, TURNSTILE_SECRET_KEY)',
        test: rawText => hasTurnstileInWorkerEnv(rawText),
      },
    ],
    transform: upgradeCloudflareTurnstileBindings,
    guidance:
      'Add turnstileSiteKey / turnstileBindings (TURNSTILE_SITE_KEY, TURNSTILE_HOSTNAMES, TURNSTILE_SECRET_KEY with officialDemo guard) from template/cloudflare.config.ts and spread ...turnstileBindings inside worker.env in your customized cloudflare.config.ts.',
  },
  {
    path: 'src/analytics.ts',
    applies: ({ withMarketing }) => withMarketing,
    checks: [
      { label: 'export initAnalytics()', exportName: 'initAnalytics' },
      { label: 'export recordWaitlistSignup()', exportName: 'recordWaitlistSignup' },
    ],
    guidance: 'Merge initAnalytics() and recordWaitlistSignup() from template/src/analytics.ts into your customized src/analytics.ts before adding marketing.',
  },
  {
    path: 'src/seo.ts',
    applies: ({ withMarketing }) => withMarketing,
    checks: [
      { label: 'PageMetaInput.noindex', pattern: /\bnoindex\s*\?:\s*boolean\b/ },
    ],
    guidance: 'Add optional `noindex?: boolean` support in PageMetaInput and buildHeadMeta() from template/src/seo.ts before adding marketing.',
  },
  {
    path: 'src/rate-limit.ts',
    applies: ({ withMarketing, withMedia }) => withMarketing || withMedia,
    checks: [
      { label: 'export checkRateLimit()', exportName: 'checkRateLimit' },
      { label: 'export rateLimitResponse()', exportName: 'rateLimitResponse' },
    ],
    guidance: 'Ensure src/rate-limit.ts exports checkRateLimit() and rateLimitResponse() matching template/src/rate-limit.ts.',
  },
  {
    path: 'src/admin/auth.ts',
    applies: ({ withCommerce }) => withCommerce,
    checks: [
      { label: 'email_verified check in isOwner()', pattern: /\bemail_verified\b/ },
    ],
    guidance: 'Merge the email_verified ownership verification check from template/src/admin/auth.ts into your customized src/admin/auth.ts.',
  },
  {
    path: 'src/routes/__root.tsx',
    applies: ({ withMarketing, withCommerce }) => withMarketing || withCommerce,
    checks: [],
    guidance: 'Merge the updated root document head/SEO helpers from template/src/routes/__root.tsx.',
  },
  {
    path: 'src/router.tsx',
    applies: ({ addingMarketing }) => addingMarketing,
    checks: [],
    guidance: 'Keep repeated query keys intact when rewriting public URLs.',
  },
  {
    path: 'src/locale-paths.ts',
    applies: ({ addingMarketing }) => addingMarketing,
    checks: [],
    guidance: 'Preserve unrelated query fields when switching languages.',
  },
  {
    path: 'src/routeTree.gen.ts',
    applies: ({ withMarketing, withCommerce, withMedia }) => withMarketing || withCommerce || withMedia,
    checks: [],
    guidance: 'Regenerate src/routeTree.gen.ts (or run Vite build) to include newly added module routes.',
  },
  {
    path: 'src/server.ts',
    applies: ({ withMarketing }) => withMarketing,
    checks: [],
    guidance: 'Merge the 404 X-Robots-Tag handling from template/src/server.ts into your customized src/server.ts.',
  },
]

function isKnownLegacyBase(path, currentBuffer) {
  const hashes = KNOWN_LEGACY_HASHES[path]
  if (!hashes) return false
  if (hashes.has(sha256(currentBuffer))) return true
  if (path === 'src/routes/__root.tsx') {
    const stripped = stripCommerceRootWrapper(currentBuffer.toString('utf8'))
    if (hashes.has(sha256(Buffer.from(stripped, 'utf8')))) return true
  }
  return false
}

/**
 * Inspects shared base files in an existing generated starter project during additive `--add`.
 * - Unmodified legacy base files are scheduled for safe upgrade (preserving user homepage & custom files).
 * - Customized base files that lack required exports/types are surfaced as explicit conflicts so `--add`
 *   never silently leaves a broken build.
 */
export async function planSharedBaseUpgrades({
  target,
  outputs,
  replacements,
  features,
  checkPath,
}) {
  const upgrades = []
  const conflicts = []
  const notes = []

  for (const contract of SHARED_BASE_CONTRACTS) {
    const worker = contract.path === 'cloudflare.config.ts'
    const required = contract.applies(features)
    if (!worker && !required) continue
    const nextRaw = outputs.get(contract.path)
    if (!nextRaw) continue
    const nextBytes = Buffer.isBuffer(nextRaw) ? nextRaw : Buffer.from(nextRaw)
    await checkPath(target, contract.path)
    let stat
    try {
      stat = await lstat(join(target, contract.path))
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    if (!stat.isFile()) continue
    const currentBytes = await readFile(join(target, contract.path))
    if (currentBytes.equals(nextBytes)) continue

    const currentText = currentBytes.toString('utf8')
    let inspectedText = currentText
    let spanUpgraded = false
    if (worker) {
      const before = "compatibilityFlags: ['nodejs_compat']"
      const after = "compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error']"
      const nextFlagLine = "compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error', 'global_fetch_strictly_public']"
      if (REDIRECT_CONFIG_HASHES.has(sha256(currentBytes))) {
        outputs.set(contract.path, Buffer.from(currentText.replace(before, nextFlagLine)))
        replacements.set(contract.path, currentBytes)
        upgrades.push(contract.path)
        continue
      }
      const flagListPattern = /compatibilityFlags:\s*\[\s*(?:'[^']*'|"[^"]*")(?:\s*,\s*(?:'[^']*'|"[^"]*"))*\s*\]/g
      const matches = [...currentText.matchAll(flagListPattern)]
      const nextTextForSpan = nextBytes.toString('utf8')
      const allowedFlagTokens = new Set(['nodejs_compat', 'fetch_redirect_error', 'global_fetch_strictly_public'])
      const flagTokens = matches.length === 1
        ? [...matches[0][0].matchAll(/'([^']*)'|"([^"]*)"/g)].map(token => token[1] ?? token[2])
        : []
      const stockSpanUpgrade =
        !currentText.includes('\r') &&
        !/\/\/|\/\*/.test(currentText) &&
        (currentText.match(/compatibilityFlags\s*:/g) ?? []).length === 1 &&
        matches.length === 1 &&
        matches[0][0] !== nextFlagLine &&
        flagTokens[0] === 'nodejs_compat' &&
        flagTokens.every(flag => allowedFlagTokens.has(flag)) &&
        nextTextForSpan.includes(nextFlagLine)
      if (stockSpanUpgrade) {
        inspectedText = currentText.replace(flagListPattern, nextFlagLine)
        outputs.set(contract.path, Buffer.from(inspectedText, 'utf8'))
        replacements.set(contract.path, currentBytes)
        upgrades.push(contract.path)
        spanUpgraded = true
      }
      const upgradedCurrent =
        spanUpgraded ||
        currentText.includes(nextFlagLine) ||
        REDIRECT_CONFIG_HASHES.has(sha256(currentText.replace(after, before)))
      if (!upgradedCurrent && !(required && isKnownLegacyBase(contract.path, currentBytes))) {
        notes.push('Check cloudflare.config.ts manually. Review no_fetch_redirect_error and add fetch_redirect_error ' +
          'to worker.compatibilityFlags if needed, preserving other flags. See guides/worker-redirect.md.')
      }
      if (!required) continue
    }
    const codeText = stripJsCommentsAndStrings(inspectedText)
    const runtimeExports = extractTopLevelRuntimeExports(inspectedText)
    const missing = contract.checks
      .filter(check => {
        if (typeof check.test === 'function') return !check.test(inspectedText, codeText)
        if (check.exportName) return !runtimeExports.has(check.exportName)
        return !check.pattern.test(codeText)
      })
      .map(check => check.label)

    if (!spanUpgraded && isKnownLegacyBase(contract.path, currentBytes)) {
      replacements.set(contract.path, currentBytes)
      upgrades.push(contract.path)
      continue
    }

    if (missing.length > 0 && typeof contract.transform === 'function') {
      const transformed = contract.transform(inspectedText)
      if (transformed.status === 'upgraded') {
        outputs.set(contract.path, Buffer.from(transformed.content, 'utf8'))
        replacements.set(contract.path, currentBytes)
        upgrades.push(contract.path)
        continue
      }
    }

    if (missing.length > 0) {
      conflicts.push({
        path: contract.path,
        missing,
        guidance: contract.guidance,
      })
    }
  }

  return { upgrades: [...new Set(upgrades)], conflicts, notes }
}

function normalizeLineEndings(source) {
  return source.replace(/\r\n/g, '\n')
}

function sha256Normalized(source) {
  return createHash('sha256').update(normalizeLineEndings(source), 'utf8').digest('hex')
}

const COMMERCE_PAIRING_TRIAD = [
  'src/commerce/billing.ts',
  'commerce/migrations/0007_integrity_and_verification.sql',
  'commerce/migrations/0008_consistency_and_hardening.sql',
]

/**
 * Complete official historical Commerce triad sets from prior releases.
 * Used ONLY by read-only `upgrade:starter --plan` (`allowHistoricalReleaseSet: true`) so an
 * unmodified prior release (e.g. v1.0.8–v1.1.3) is classified for atomic joint upgrade instead
 * of failing with a false-positive SHA-256 conflict, while customized or partial/mixed triads
 * still fail closed.
 */
const HISTORICAL_COMMERCE_TRIAD_RELEASES = [
  {
    label: 'v1.0.3–v1.0.5',
    digests: {
      'src/commerce/billing.ts': '0fe360c7f696a5208975bc776166eb796d6f6aebce5bc83d54a0b6a558b40d2b',
      'commerce/migrations/0007_integrity_and_verification.sql': '9e578b07d4072b31772ace181ba9259e10f541a9d51e1ca82f178a7f1e502e61',
      'commerce/migrations/0008_consistency_and_hardening.sql': 'bf8753f44d188daa1aeb4af6184ea933f2203ff67b45ac9fb04e30c1cc742c31',
    },
  },
  {
    label: 'v1.0.6–v1.0.7',
    digests: {
      'src/commerce/billing.ts': '6e22e02eb9cff4997e37df6a4a732e1e5813c4f656c2ddf2eb2cf351799ba907',
      'commerce/migrations/0007_integrity_and_verification.sql': '9e578b07d4072b31772ace181ba9259e10f541a9d51e1ca82f178a7f1e502e61',
      'commerce/migrations/0008_consistency_and_hardening.sql': 'bf8753f44d188daa1aeb4af6184ea933f2203ff67b45ac9fb04e30c1cc742c31',
    },
  },
  {
    label: 'v1.0.8–v1.1.3',
    digests: {
      'src/commerce/billing.ts': '104e5ea9e5c3ad45ffa7b007178bc4b3e6fa0e869b0f6afed8643ccf528d3ddc',
      'commerce/migrations/0007_integrity_and_verification.sql': '9e578b07d4072b31772ace181ba9259e10f541a9d51e1ca82f178a7f1e502e61',
      'commerce/migrations/0008_consistency_and_hardening.sql': 'bf8753f44d188daa1aeb4af6184ea933f2203ff67b45ac9fb04e30c1cc742c31',
    },
  },
  {
    label: 'v1.1.3-hardened',
    digests: {
      'src/commerce/billing.ts': 'e1a1a52e158b90a300ac95088284f2ff1900db1dcdb3fcb1a08d615460892c83',
      'commerce/migrations/0007_integrity_and_verification.sql': '9e578b07d4072b31772ace181ba9259e10f541a9d51e1ca82f178a7f1e502e61',
      'commerce/migrations/0008_consistency_and_hardening.sql': 'bf8753f44d188daa1aeb4af6184ea933f2203ff67b45ac9fb04e30c1cc742c31',
    },
  },
  {
    label: 'v1.2.0–v1.2.1',
    digests: {
      'src/commerce/billing.ts': '257c8bf58b1c2d497d8e9bd92c87f247f9f59aaef5bc5ab2b41e353854393257',
      'commerce/migrations/0007_integrity_and_verification.sql': '9e578b07d4072b31772ace181ba9259e10f541a9d51e1ca82f178a7f1e502e61',
      'commerce/migrations/0008_consistency_and_hardening.sql': 'bf8753f44d188daa1aeb4af6184ea933f2203ff67b45ac9fb04e30c1cc742c31',
    },
  },
]

const REQUIRED_RUNTIME_DEPENDENCIES = [
  '@base-ui/react',
  '@tanstack/react-query',
  '@tanstack/react-table',
  'class-variance-authority',
  'clsx',
  'lucide-react',
  'sonner',
  'tailwind-merge',
]

const REQUIRED_RUNTIME_DEV_DEPENDENCIES = [
  '@tailwindcss/vite',
  'tailwindcss',
]

const COMMERCE_TRACE_PATHS = [
  'src/commerce/billing.ts',
  'src/commerce/entry.ts',
  'commerce/migrations',
  'commerce/migrations/0007_integrity_and_verification.sql',
  'commerce/migrations/0008_consistency_and_hardening.sql',
]

function bufferToUtf8(raw) {
  return Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)
}

async function safeLstat(fullPath) {
  try {
    return await lstat(fullPath)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

/**
 * Verifies that an existing generated project has already upgraded its base runtime dependencies
 * (`package.json`) and Vite Tailwind v4 plugin contract (`vite.config.ts`) before `create.mjs --add`
 * injects current-release template and module files.
 * Fails closed on cross-minor/major projects (e.g. v1.1.3) so `--add` never writes unbuildable files.
 */
export async function checkBaseRuntimeCompatibility({ target, checkPath }) {
  const conflicts = []

  await checkPath(target, 'package.json')
  const pkgStat = await safeLstat(join(target, 'package.json'))
  if (pkgStat?.isFile()) {
    try {
      const pkg = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
      const deps = {
        ...(pkg?.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}),
        ...(pkg?.devDependencies && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {}),
      }
      const missingDeps = [
        ...REQUIRED_RUNTIME_DEPENDENCIES.filter(name => !Object.hasOwn(deps, name)),
        ...REQUIRED_RUNTIME_DEV_DEPENDENCIES.filter(name => !Object.hasOwn(deps, name)),
      ]
      if (missingDeps.length > 0) {
        conflicts.push({
          path: 'package.json',
          missing: missingDeps.map(dep => `dependency "${dep}"`),
          guidance:
            'Target project uses an older starter base missing current UI/runtime dependencies. ' +
            'Run `upgrade:starter --target <dir> --plan` (or invoke the `upgrade-freestack` skill) to upgrade the base starter before running `--add`.',
        })
      }
    } catch {
      conflicts.push({
        path: 'package.json',
        missing: ['valid JSON manifest'],
        guidance: 'Fix invalid JSON in package.json and run `upgrade:starter` before running `--add`.',
      })
    }
  }

  await checkPath(target, 'vite.config.ts')
  const viteStat = await safeLstat(join(target, 'vite.config.ts'))
  if (viteStat?.isFile()) {
    const viteSrc = await readFile(join(target, 'vite.config.ts'), 'utf8')
    const missingVite = []
    if (!/@tailwindcss\/vite/.test(viteSrc)) {
      missingVite.push('@tailwindcss/vite plugin')
    }
    if (!/\b__SITE_THEME__\b/.test(viteSrc)) {
      missingVite.push('__SITE_THEME__ Vite define')
    }
    if (missingVite.length > 0) {
      conflicts.push({
        path: 'vite.config.ts',
        missing: missingVite,
        guidance:
          'Target project vite.config.ts is missing the Tailwind v4 plugin or __SITE_THEME__ contract. ' +
          'Upgrade the starter base first via `upgrade:starter --target <dir> --plan` (or `upgrade-freestack` skill) before running `--add`.',
      })
    }
  }

  return conflicts
}

/**
 * Ensures the final effective Commerce triad (billing.ts + 0007 + 0008) after additive install
 * matches the exact current official release SHA-256 digests as a complete set (R7-2).
 * Rejects BOTH forward and reverse partial upgrades (e.g. old billing + new 0008, missing billing + old 0008,
 * or manually replaced new billing + old 0008) before writing any files, while allowing fresh Commerce
 * installs on non-Commerce legacy projects and same-version additive re-runs.
 *
 * When `allowHistoricalReleaseSet` is true (read-only `upgrade:starter --plan`), an intact unmodified
 * official historical triad (e.g. v1.0.8–v1.1.3) is also accepted so cross-version upgrade planning
 * succeeds and groups migrations with `src/commerce/billing.ts`.
 */
export async function checkCommerceMigrationPairing({
  target,
  outputs,
  replacements = new Map(),
  checkPath,
  allowHistoricalReleaseSet = false,
}) {
  const conflicts = []
  const tracksCommerceTriad = COMMERCE_PAIRING_TRIAD.some(path => outputs.has(path))
  if (!tracksCommerceTriad) return conflicts

  let hasCommerceTrace = false
  for (const tracePath of COMMERCE_TRACE_PATHS) {
    await checkPath(target, tracePath)
    if (await safeLstat(join(target, tracePath))) {
      hasCommerceTrace = true
      break
    }
  }
  if (!hasCommerceTrace) return conflicts

  let anyExistingTriadFile = false
  let allExistingTriadFilesRegular = true
  const onDiskPaths = new Set()
  const effectiveDigests = {}
  const pendingConflicts = []

  for (const filePath of COMMERCE_PAIRING_TRIAD) {
    await checkPath(target, filePath)
    const stat = await safeLstat(join(target, filePath))
    const expectedRaw = outputs.get(filePath)
    const expectedText = expectedRaw !== undefined ? bufferToUtf8(expectedRaw) : null
    const expectedDigest = expectedText !== null ? sha256Normalized(expectedText) : 'unavailable'

    let effectiveText = null
    if (stat) {
      anyExistingTriadFile = true
      if (!stat.isFile()) {
        allExistingTriadFilesRegular = false
        pendingConflicts.push({
          path: filePath,
          missing: [
            `regular file matching current official ${filePath} SHA-256 (expected ${expectedDigest})`,
          ],
          guidance:
            'Existing Commerce path is not a regular file. Upgrade src/commerce/* runtime files and commerce/migrations/* together as a matched release set before adding Commerce modules.',
        })
        continue
      }
      onDiskPaths.add(filePath)
      if (replacements.has(filePath) && expectedText !== null) {
        effectiveText = expectedText
      } else {
        effectiveText = (await readFile(join(target, filePath))).toString('utf8')
      }
    } else {
      if (expectedText !== null) {
        effectiveText = expectedText
      }
    }

    const actualDigest = effectiveText !== null ? sha256Normalized(effectiveText) : 'missing'
    effectiveDigests[filePath] = actualDigest
    if (expectedText !== null && actualDigest === expectedDigest) {
      continue
    }

    pendingConflicts.push({
      path: filePath,
      missing: [
        `exact SHA-256 match for current official ${filePath} (actual ${actualDigest}, expected ${expectedDigest})`,
      ],
      guidance:
        `Final effective Commerce triad (${COMMERCE_PAIRING_TRIAD.join(', ')}) would be mismatched after install. ` +
        'Upgrade src/commerce/* runtime files and commerce/migrations/* together as a matched release set (or merge manually) before adding Commerce modules.',
    })
  }

  if (allowHistoricalReleaseSet && allExistingTriadFilesRegular && onDiskPaths.has('src/commerce/billing.ts') && pendingConflicts.length > 0) {
    const matchedHistorical = HISTORICAL_COMMERCE_TRIAD_RELEASES.find(release =>
      COMMERCE_PAIRING_TRIAD.every(filePath => effectiveDigests[filePath] === release.digests[filePath]),
    )
    if (matchedHistorical) {
      return []
    }
  }

  conflicts.push(...pendingConflicts)

  // Catch degenerate partial legacy projects where Commerce traces (e.g. entry.ts or 0001..0006)
  // exist on disk while ALL three triad files were removed/absent.
  if (!anyExistingTriadFile && conflicts.length === 0) {
    conflicts.push({
      path: 'src/commerce/billing.ts',
      missing: [
        'complete matched Commerce release set (existing Commerce directory/files found without current official billing.ts, 0007, or 0008)',
      ],
      guidance:
        'Existing Commerce traces were detected without a matched runtime/migration triad. ' +
        'Upgrade src/commerce/* runtime files and commerce/migrations/* together as a matched release set before adding Commerce modules.',
    })
  }

  return conflicts
}
