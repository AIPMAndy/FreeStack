/**
 * Zero-dependency DESIGN.md -> Tailwind v4 OKLCH + Structural Personality CSS token compiler.
 *
 * Architecture (SOLID):
 * 1. Strategy Parsers: YAML frontmatter parser (with `{rounded.*}` reference resolution,
 *    component geometry extraction, display typography weight/tracking/line-height extraction,
 *    and graceful skipping of malformed keys) + weighted 9-chapter Markdown fallback parser.
 * 2. Structural Personality Extractor: derives decoupled geometry (`--radius-button`,
 *    `--radius-card`, `--radius-input`, `--radius-badge`, `--radius-pill`), typography
 *    (`--heading-weight`, `--heading-tracking`, `--heading-line-height`, `--body-weight`),
 *    surface craft (`--card-border-width`, `--card-border-color`, `--card-shadow`,
 *    `--button-primary-shadow`), hero atmosphere (`--hero-accent-bg`), and `--density-scale`.
 * 3. Perceptual Color Synthesizer: exact sRGB <-> Linear RGB <-> OKLab <-> OKLCH conversion,
 *    gamut clamping, WCAG 2.1 contrast enforcement (AA >= 4.5:1 / AAA >= 7.0:1), pure-white
 *    canvas card separation, and strict decoupling of semantic status tokens (`--destructive`,
 *    `--success`, `--warning`) from `--primary`.
 * 4. Zero-Injection CSS Emitter: every color is strictly re-serialized from numeric OKLCH
 *    channels, every font family is allowlist-sanitized and deduplicated, numeric metrics are
 *    clamped, and shadows / hero treatments come exclusively from static safe templates.
 */

const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/
const DISALLOWED_SLUGS = new Set(['cur' + 'sor', 'mintlify'])
const SAFE_FONT_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,47}$/

const SANS_FALLBACK_TOKENS = [
  '"SF Pro Text"',
  '"SF Pro Display"',
  'Inter',
  '-apple-system',
  'BlinkMacSystemFont',
  '"PingFang SC"',
  '"Hiragino Sans"',
  '"Microsoft YaHei"',
  'sans-serif',
]
const DISPLAY_SANS_FALLBACK_TOKENS = [
  '"SF Pro Display"',
  'Inter',
  '-apple-system',
  'BlinkMacSystemFont',
  '"PingFang SC"',
  '"Hiragino Sans"',
  '"Microsoft YaHei"',
  'sans-serif',
]
const SERIF_FALLBACK_TOKENS = [
  'Newsreader',
  'Georgia',
  '"Times New Roman"',
  '"Songti SC"',
  '"STSong"',
  '"Noto Serif SC"',
  '"Hiragino Mincho ProN"',
  'serif',
]
const MONO_FALLBACK_TOKENS = [
  '"SF Mono"',
  'ui-monospace',
  '"SFMono-Regular"',
  'Menlo',
  'Consolas',
  'monospace',
]

const SERIF_HINT_RE =
  /(?<!sans-)\b(serif|copernicus|tiempos|domaine|editorial|newsreader|georgia|garamond|playfair|times|reckless|exposure|breve|mincho|songti|stsong)\b/i
const MONO_HINT_RE =
  /\b(mono|monospace|jetbrains|fira\s*code|menlo|consolas|courier|ibm\s*plex\s*mono|geist\s*mono|sf\s*mono|berkeley|inconsolata)\b/i
const GEOMETRIC_SANS_HINT_RE =
  /\b(cereal|circular|jakarta|wise\s*sans|cal\s*sans|aeonik|roobert|walsheim|dm\s*sans|euclid|averta|degular|pin\s*sans)\b/i
const INDUSTRIAL_SANS_HINT_RE = /\b(ibm\s*plex|din|forma|titillium|sohne|haas|inter|geist|helvetica)\b/i

const KNOWN_AVAILABLE_FONTS = new Map([
  ['inter', 'Inter'],
  ['inter variable', 'Inter'],
  ['geist', 'Geist'],
  ['geist sans', 'Geist'],
  ['geist mono', '"Geist Mono"'],
  ['plus jakarta sans', '"Plus Jakarta Sans"'],
  ['sf pro', '"SF Pro Text"'],
  ['sf pro text', '"SF Pro Text"'],
  ['sf pro display', '"SF Pro Display"'],
  ['sf pro rounded', '"SF Pro Rounded"'],
  ['sf mono', '"SF Mono"'],
  ['jetbrains mono', '"JetBrains Mono"'],
  ['ibm plex mono', '"IBM Plex Mono"'],
  ['ibm plex sans', '"IBM Plex Sans"'],
  ['ibm plex sans variable', '"IBM Plex Sans"'],
  ['newsreader', 'Newsreader'],
  ['georgia', 'Georgia'],
  ['helvetica neue', '"Helvetica Neue"'],
  ['helvetica', 'Helvetica'],
  ['arial', 'Arial'],
  ['roboto', 'Roboto'],
  ['dm sans', '"DM Sans"'],
])

/** Static injection-safe shadow & border elevation templates */
const ELEVATION_TEMPLATES = {
  'flat-hairline': {
    borderWidth: '1px',
    borderColor: 'var(--border)',
    lightCardShadow: '0 1px 2px oklch(0.16 0.006 260 / 0.035)',
    lightSubtle: '0 1px 2px oklch(0.16 0.006 260 / 0.025)',
    darkCardShadow: '0 1px 2px oklch(0 0 0 / 0.32), inset 0 1px 0 oklch(1 0 0 / 0.05)',
    darkSubtle: '0 1px 2px oklch(0 0 0 / 0.24)',
    lightButtonShadow: '0 1px 2px oklch(0 0 0 / 0.06)',
    darkButtonShadow: 'inset 0 1px 0 oklch(1 0 0 / 0.12)',
  },
  'flat-architectural': {
    borderWidth: '1px',
    borderColor: 'var(--border)',
    lightCardShadow: 'none',
    lightSubtle: 'none',
    darkCardShadow: 'none',
    darkSubtle: 'none',
    lightButtonShadow: 'none',
    darkButtonShadow: 'none',
  },
  'warm-paper': {
    borderWidth: '1px',
    borderColor: 'var(--border)',
    lightCardShadow: '0 2px 10px oklch(0.24 0.015 70 / 0.045), 0 1px 2px oklch(0.24 0.015 70 / 0.03)',
    lightSubtle: '0 1px 3px oklch(0.24 0.015 70 / 0.04)',
    darkCardShadow: '0 12px 32px oklch(0 0 0 / 0.42), inset 0 1px 0 oklch(0.95 0.01 80 / 0.05)',
    darkSubtle: '0 2px 8px oklch(0 0 0 / 0.3)',
    lightButtonShadow: '0 1px 3px oklch(0.24 0.02 45 / 0.14)',
    darkButtonShadow: '0 1px 4px oklch(0 0 0 / 0.35)',
  },
  'soft-elevated': {
    borderWidth: '1px',
    borderColor: 'color-mix(in oklch, var(--border) 72%, transparent)',
    lightCardShadow: '0 8px 28px oklch(0.16 0.008 260 / 0.055), 0 1px 3px oklch(0.16 0.008 260 / 0.035)',
    lightSubtle: '0 2px 8px oklch(0.16 0.008 260 / 0.045), 0 1px 2px oklch(0.16 0.008 260 / 0.03)',
    darkCardShadow: '0 18px 44px oklch(0 0 0 / 0.48), inset 0 1px 0 oklch(1 0 0 / 0.07)',
    darkSubtle: '0 4px 14px oklch(0 0 0 / 0.36), inset 0 1px 0 oklch(1 0 0 / 0.05)',
    lightButtonShadow: '0 2px 6px oklch(0.2 0.03 255 / 0.16)',
    darkButtonShadow: '0 2px 10px oklch(0 0 0 / 0.4), inset 0 1px 0 oklch(1 0 0 / 0.12)',
  },
  'soft-shadow': {
    borderWidth: '1px',
    borderColor: 'color-mix(in oklch, var(--border) 85%, transparent)',
    lightCardShadow: '0 6px 20px oklch(0.18 0.01 20 / 0.07), 0 2px 6px oklch(0.18 0.01 20 / 0.035)',
    lightSubtle: '0 2px 8px oklch(0.18 0.01 20 / 0.055), 0 1px 2px oklch(0.18 0.01 20 / 0.03)',
    darkCardShadow: '0 18px 42px oklch(0 0 0 / 0.5), inset 0 1px 0 oklch(1 0 0 / 0.06)',
    darkSubtle: '0 4px 12px oklch(0 0 0 / 0.34)',
    lightButtonShadow: '0 3px 10px oklch(0.45 0.16 17 / 0.22)',
    darkButtonShadow: '0 3px 12px oklch(0.45 0.16 17 / 0.28)',
  },
  'soft-brutal': {
    borderWidth: '1.5px',
    borderColor: 'var(--border-strong)',
    lightCardShadow: '0 3px 0 color-mix(in oklch, var(--foreground) 16%, transparent)',
    lightSubtle: '0 2px 0 color-mix(in oklch, var(--foreground) 14%, transparent)',
    darkCardShadow: '0 3px 0 oklch(0 0 0 / 0.65), inset 0 1px 0 oklch(1 0 0 / 0.08)',
    darkSubtle: '0 2px 0 oklch(0 0 0 / 0.55)',
    lightButtonShadow: '0 2px 0 color-mix(in oklch, var(--foreground) 55%, transparent)',
    darkButtonShadow: '0 2px 0 oklch(0 0 0 / 0.72)',
  },
  'dark-terminal': {
    borderWidth: '1px',
    borderColor: 'var(--border)',
    lightCardShadow: '0 6px 20px oklch(0.18 0.01 160 / 0.06), 0 1px 3px oklch(0.18 0.01 160 / 0.04)',
    lightSubtle: '0 2px 6px oklch(0.18 0.01 160 / 0.04)',
    darkCardShadow: '0 10px 28px oklch(0 0 0 / 0.45), inset 0 1px 0 oklch(1 0 0 / 0.08)',
    darkSubtle: '0 2px 8px oklch(0 0 0 / 0.32), inset 0 1px 0 oklch(1 0 0 / 0.06)',
    lightButtonShadow: '0 1px 3px oklch(0.3 0.08 160 / 0.18)',
    darkButtonShadow: '0 0 0 1px color-mix(in oklch, var(--primary) 40%, transparent), inset 0 1px 0 oklch(1 0 0 / 0.18)',
  },
  'dark-signal': {
    borderWidth: '1px',
    borderColor: 'var(--border)',
    lightCardShadow: '0 4px 16px oklch(0.15 0.005 110 / 0.06)',
    lightSubtle: '0 1px 3px oklch(0.15 0.005 110 / 0.04)',
    darkCardShadow: '0 12px 32px oklch(0 0 0 / 0.52), inset 0 1px 0 oklch(1 0 0 / 0.07)',
    darkSubtle: '0 2px 8px oklch(0 0 0 / 0.36)',
    lightButtonShadow: '0 1px 3px oklch(0 0 0 / 0.12)',
    darkButtonShadow: '0 0 20px color-mix(in oklch, var(--primary) 20%, transparent)',
  },
  'dark-stage': {
    borderWidth: '1px',
    borderColor: 'var(--border)',
    lightCardShadow: '0 6px 24px oklch(0.2 0.01 250 / 0.05), 0 1px 2px oklch(0.2 0.01 250 / 0.03)',
    lightSubtle: '0 1px 4px oklch(0.2 0.01 250 / 0.04)',
    darkCardShadow: '0 20px 50px oklch(0 0 0 / 0.62), inset 0 1px 0 oklch(1 0 0 / 0.09)',
    darkSubtle: '0 4px 14px oklch(0 0 0 / 0.42), inset 0 1px 0 oklch(1 0 0 / 0.06)',
    lightButtonShadow: '0 1px 3px oklch(0 0 0 / 0.12)',
    darkButtonShadow: '0 2px 14px oklch(1 0 0 / 0.14)',
  },
}

/** Static injection-safe pure-CSS hero background accent treatments */
const HERO_TREATMENT_TEMPLATES = {
  'swiss-grid': {
    size: '48px 48px',
    light:
      'linear-gradient(to right, color-mix(in oklch, var(--border) 55%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in oklch, var(--border) 55%, transparent) 1px, transparent 1px)',
    dark:
      'linear-gradient(to right, color-mix(in oklch, var(--border) 48%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in oklch, var(--border) 48%, transparent) 1px, transparent 1px)',
  },
  'spatial-glow': {
    size: '100% 100%',
    light:
      'radial-gradient(65% 55% at 50% 0%, color-mix(in oklch, var(--primary) 9%, transparent), transparent 72%)',
    dark:
      'radial-gradient(65% 55% at 50% 0%, color-mix(in oklch, var(--primary) 16%, transparent), transparent 72%)',
  },
  'warm-paper': {
    size: '100% 100%',
    light:
      'radial-gradient(75% 60% at 50% 0%, color-mix(in oklch, var(--primary) 7%, transparent), transparent 74%)',
    dark:
      'radial-gradient(75% 60% at 50% 0%, color-mix(in oklch, var(--primary) 12%, transparent), transparent 74%)',
  },
  'coral-ambient': {
    size: '100% 100%',
    light:
      'radial-gradient(60% 50% at 50% 0%, color-mix(in oklch, var(--primary) 8%, transparent), transparent 70%)',
    dark:
      'radial-gradient(60% 50% at 50% 0%, color-mix(in oklch, var(--primary) 14%, transparent), transparent 70%)',
  },
  'terminal-grid': {
    size: '100% 100%',
    light:
      'radial-gradient(65% 50% at 50% 0%, color-mix(in oklch, var(--primary) 10%, transparent), transparent 70%)',
    dark:
      'radial-gradient(68% 54% at 50% 0%, color-mix(in oklch, var(--primary) 14%, transparent), transparent 72%)',
  },
  'sage-ambient': {
    size: '100% 100%',
    light:
      'radial-gradient(70% 55% at 50% 0%, color-mix(in oklch, var(--primary) 16%, transparent), transparent 72%)',
    dark:
      'radial-gradient(70% 55% at 50% 0%, color-mix(in oklch, var(--primary) 14%, transparent), transparent 72%)',
  },
  'architectural-grid': {
    size: '64px 64px',
    light:
      'linear-gradient(to right, color-mix(in oklch, var(--border) 62%, transparent) 1px, transparent 1px)',
    dark:
      'linear-gradient(to right, color-mix(in oklch, var(--border) 50%, transparent) 1px, transparent 1px)',
  },
  'signal-glow': {
    size: '100% 100%',
    light:
      'radial-gradient(60% 45% at 50% 0%, color-mix(in oklch, var(--hero-signal-color) 28%, transparent), transparent 68%)',
    dark:
      'radial-gradient(65% 50% at 50% 0%, color-mix(in oklch, var(--hero-signal-color) 14%, transparent), transparent 70%)',
  },
  'sketchbook-dots': {
    size: '22px 22px',
    light:
      'radial-gradient(color-mix(in oklch, var(--foreground) 11%, transparent) 1px, transparent 1px)',
    dark:
      'radial-gradient(color-mix(in oklch, var(--foreground) 12%, transparent) 1px, transparent 1px)',
  },
  'cinema-spotlight': {
    size: '100% 100%',
    light:
      'radial-gradient(60% 50% at 50% 0%, color-mix(in oklch, var(--foreground) 5%, transparent), transparent 72%)',
    dark:
      'radial-gradient(58% 48% at 50% -4%, oklch(1 0 0 / 0.11), transparent 72%)',
  },
  none: {
    size: '100% 100%',
    light: 'none',
    dark: 'none',
  },
}

/**
 * Bespoke structural & surface calibration profiles for the 10 curated zero-purple pure-MIT
 * flagship systems. All colors still pass through exact OKLCH conversion & WCAG AA/AAA contrast
 * enforcement; these profiles ensure authentic canvas warmth, button/card geometry separation,
 * display typography weight, and dark-first fidelity.
 */
const CURATED_PERSONALITY_PROFILES = {
  vercel: {
    radiusButton: 6,
    radiusCard: 8,
    radiusInput: 6,
    radiusBadge: 4,
    radiusPill: 9999,
    headingWeight: 600,
    headingTracking: -0.04,
    headingLineHeight: 1.04,
    bodyWeight: 400,
    elevation: 'flat-hairline',
    heroTreatment: 'swiss-grid',
    densityScale: 0.96,
    displayFont: 'Geist',
    sansFont: 'Geist',
    monoFont: '"Geist Mono"',
    lightCardL: 0.986,
  },
  apple: {
    radiusButton: 9999,
    radiusCard: 20,
    radiusInput: 12,
    radiusBadge: 9999,
    radiusPill: 9999,
    headingWeight: 600,
    headingTracking: -0.028,
    headingLineHeight: 1.07,
    bodyWeight: 400,
    elevation: 'soft-elevated',
    heroTreatment: 'spatial-glow',
    densityScale: 1.06,
    lightCanvasOverride: '#f5f5f7',
    lightCardOverride: '#ffffff',
    lightPrimaryOverride: '#0071e3',
    darkPrimaryOverride: '#2997ff',
    darkOnPrimaryOverride: '#00152b',
  },
  claude: {
    radiusButton: 10,
    radiusCard: 14,
    radiusInput: 10,
    radiusBadge: 9999,
    radiusPill: 9999,
    headingWeight: 500,
    headingTracking: -0.02,
    headingLineHeight: 1.08,
    bodyWeight: 400,
    elevation: 'warm-paper',
    heroTreatment: 'warm-paper',
    densityScale: 1.04,
    displayFont: 'Newsreader',
    monoFont: '"JetBrains Mono"',
    lightCanvasOverride: '#faf9f5',
    lightCardOverride: '#ffffff',
    lightSidebarOverride: '#f5f0e8',
    lightPrimaryOverride: '#b85635',
    darkPrimaryOverride: '#d97757',
    darkOnPrimaryOverride: '#141413',
  },
  airbnb: {
    radiusButton: 10,
    radiusCard: 18,
    radiusInput: 12,
    radiusBadge: 9999,
    radiusPill: 9999,
    headingWeight: 700,
    headingTracking: -0.015,
    headingLineHeight: 1.1,
    bodyWeight: 400,
    elevation: 'soft-shadow',
    heroTreatment: 'coral-ambient',
    densityScale: 1.05,
    displayFont: '"Plus Jakarta Sans"',
    sansFont: '"Plus Jakarta Sans"',
    lightCanvasOverride: '#fcfcfc',
    lightCardOverride: '#ffffff',
    lightSidebarOverride: '#f7f7f7',
    lightPrimaryOverride: '#e00b41',
    darkPrimaryOverride: '#ff385c',
    darkOnPrimaryOverride: '#ffffff',
  },
  supabase: {
    forceDarkFirst: true,
    radiusButton: 6,
    radiusCard: 8,
    radiusInput: 6,
    radiusBadge: 6,
    radiusPill: 9999,
    headingWeight: 600,
    headingTracking: -0.03,
    headingLineHeight: 1.06,
    bodyWeight: 400,
    elevation: 'dark-terminal',
    heroTreatment: 'terminal-grid',
    densityScale: 0.98,
    displayFont: 'Inter',
    sansFont: 'Inter',
    monoFont: '"JetBrains Mono"',
    darkCanvasOverride: '#121212',
    darkCardOverride: '#1c1c1c',
    lightCanvasOverride: '#fcfcfc',
    lightCardOverride: '#ffffff',
    lightSidebarOverride: '#f3f5f4',
    lightPrimaryOverride: '#10b981',
    lightOnPrimaryOverride: '#071510',
    darkPrimaryOverride: '#3ecf8e',
    darkOnPrimaryOverride: '#0a1712',
  },
  wise: {
    radiusButton: 9999,
    radiusCard: 20,
    radiusInput: 12,
    radiusBadge: 9999,
    radiusPill: 9999,
    headingWeight: 800,
    headingTracking: -0.038,
    headingLineHeight: 1.02,
    bodyWeight: 400,
    elevation: 'soft-elevated',
    heroTreatment: 'sage-ambient',
    densityScale: 1.04,
    displayFont: '"Plus Jakarta Sans"',
    sansFont: 'Inter',
    lightCanvasOverride: '#f2f5f0',
    lightCardOverride: '#ffffff',
    lightSidebarOverride: '#e8ede5',
    lightPrimaryOverride: '#9fe870',
    lightOnPrimaryOverride: '#163300',
    darkCanvasOverride: '#0c1609',
    darkCardOverride: '#142310',
    darkPrimaryOverride: '#9fe870',
    darkOnPrimaryOverride: '#0e1a0a',
  },
  ibm: {
    radiusButton: 0,
    radiusCard: 0,
    radiusInput: 0,
    radiusBadge: 0,
    radiusPill: 0,
    headingWeight: 300,
    headingTracking: -0.015,
    headingLineHeight: 1.12,
    bodyWeight: 400,
    elevation: 'flat-architectural',
    heroTreatment: 'architectural-grid',
    densityScale: 0.96,
    displayFont: '"IBM Plex Sans"',
    sansFont: '"IBM Plex Sans"',
    monoFont: '"IBM Plex Mono"',
    lightCanvasOverride: '#ffffff',
    lightCardOverride: '#f4f4f4',
    lightSidebarOverride: '#f4f4f4',
    lightPrimaryOverride: '#0f62fe',
    lightOnPrimaryOverride: '#ffffff',
    darkCanvasOverride: '#161616',
    darkCardOverride: '#262626',
    darkPrimaryOverride: '#4589ff',
    darkOnPrimaryOverride: '#0a0f1a',
  },
  clickhouse: {
    forceDarkFirst: true,
    radiusButton: 6,
    radiusCard: 10,
    radiusInput: 6,
    radiusBadge: 4,
    radiusPill: 9999,
    headingWeight: 700,
    headingTracking: -0.035,
    headingLineHeight: 1.04,
    bodyWeight: 400,
    elevation: 'dark-signal',
    heroTreatment: 'signal-glow',
    densityScale: 0.96,
    displayFont: 'Inter',
    sansFont: 'Inter',
    monoFont: '"JetBrains Mono"',
    darkCanvasOverride: '#0a0a0a',
    darkCardOverride: '#171717',
    lightCanvasOverride: '#fafafa',
    lightCardOverride: '#ffffff',
    lightPrimaryOverride: '#141414',
    lightOnPrimaryOverride: '#faff69',
    lightHeroSignalOverride: '#faff69',
    darkPrimaryOverride: '#faff69',
    darkOnPrimaryOverride: '#0a0a0a',
  },
  posthog: {
    radiusButton: 6,
    radiusCard: 6,
    radiusInput: 6,
    radiusBadge: 4,
    radiusPill: 9999,
    headingWeight: 700,
    headingTracking: -0.02,
    headingLineHeight: 1.08,
    bodyWeight: 400,
    elevation: 'soft-brutal',
    heroTreatment: 'sketchbook-dots',
    densityScale: 0.95,
    displayFont: '"IBM Plex Sans"',
    sansFont: '"IBM Plex Sans"',
    monoFont: '"IBM Plex Mono"',
    lightCanvasOverride: '#eeefe9',
    lightCardOverride: '#ffffff',
    lightSidebarOverride: '#e5e7df',
    lightPrimaryOverride: '#f7a501',
    lightOnPrimaryOverride: '#23251d',
    darkCanvasOverride: '#171912',
    darkCardOverride: '#23261d',
    darkPrimaryOverride: '#f7a501',
    darkOnPrimaryOverride: '#1a1c15',
  },
  resend: {
    forceDarkFirst: true,
    radiusButton: 9999,
    radiusCard: 12,
    radiusInput: 8,
    radiusBadge: 9999,
    radiusPill: 9999,
    headingWeight: 400,
    headingTracking: -0.025,
    headingLineHeight: 1.06,
    bodyWeight: 400,
    elevation: 'dark-stage',
    heroTreatment: 'cinema-spotlight',
    densityScale: 1.02,
    displayFont: 'Newsreader',
    sansFont: 'Inter',
    monoFont: '"Geist Mono"',
    darkCanvasOverride: '#000000',
    darkCardOverride: '#0b0b0e',
    lightCanvasOverride: '#f4f7fb',
    lightCardOverride: '#ffffff',
    lightPrimaryOverride: '#0e0f12',
    lightOnPrimaryOverride: '#ffffff',
    darkPrimaryOverride: '#fcfdff',
    darkOnPrimaryOverride: '#000000',
  },
}

// Strictly decoupled semantic status palette (constant across all brand primary hues)
const SEMANTIC_STATUS_TOKENS = {
  light: {
    destructive: 'oklch(0.577 0.215 27.3)',
    destructiveForeground: 'oklch(0.99 0.004 27)',
    success: 'oklch(0.54 0.155 152)',
    successForeground: 'oklch(0.99 0.004 152)',
    warning: 'oklch(0.67 0.165 70)',
    warningForeground: 'oklch(0.18 0.02 70)',
  },
  dark: {
    destructive: 'oklch(0.68 0.19 25)',
    destructiveForeground: 'oklch(0.14 0.02 25)',
    success: 'oklch(0.71 0.16 152)',
    successForeground: 'oklch(0.14 0.02 152)',
    warning: 'oklch(0.79 0.15 76)',
    warningForeground: 'oklch(0.18 0.02 76)',
  },
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function isValidDesignSlug(slug) {
  return (
    typeof slug === 'string' &&
    SAFE_SLUG_RE.test(slug) &&
    !slug.includes('..') &&
    !DISALLOWED_SLUGS.has(slug)
  )
}

export function isPurpleHueOklch(ok) {
  if (!ok || typeof ok.c !== 'number' || typeof ok.h !== 'number') return false
  if (ok.c < 0.025) return false
  const h = ((ok.h % 360) + 360) % 360
  return h >= 265 && h <= 340
}

export function parseCssColor(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().replace(/^["']|["']$/g, '')
  if (!trimmed) return null

  const hex6 = trimmed.match(/^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/)
  if (hex6) {
    const body = hex6[1]
    return {
      r: Number.parseInt(body.slice(0, 2), 16) / 255,
      g: Number.parseInt(body.slice(2, 4), 16) / 255,
      b: Number.parseInt(body.slice(4, 6), 16) / 255,
      a: hex6[2] ? Number.parseInt(hex6[2], 16) / 255 : 1,
    }
  }

  const hex3 = trimmed.match(/^#([0-9a-fA-F]{3})$/)
  if (hex3) {
    const body = hex3[1]
    return {
      r: Number.parseInt(body[0] + body[0], 16) / 255,
      g: Number.parseInt(body[1] + body[1], 16) / 255,
      b: Number.parseInt(body[2] + body[2], 16) / 255,
      a: 1,
    }
  }

  const rgba = trimmed.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i,
  )
  if (rgba) {
    let alpha = 1
    if (rgba[4] !== undefined) {
      alpha = rgba[4].endsWith('%') ? Number.parseFloat(rgba[4]) / 100 : Number.parseFloat(rgba[4])
    }
    if (!Number.isFinite(alpha)) return null
    return {
      r: clamp(Number.parseFloat(rgba[1]) / 255, 0, 1),
      g: clamp(Number.parseFloat(rgba[2]) / 255, 0, 1),
      b: clamp(Number.parseFloat(rgba[3]) / 255, 0, 1),
      a: clamp(alpha, 0, 1),
    }
  }

  return null
}

function compositeOver(fg, bg) {
  const a = clamp(fg.a ?? 1, 0, 1)
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  }
}

function srgbToLinear(channel) {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

function linearToSrgb(channel) {
  return channel <= 0.0031308 ? 12.92 * channel : 1.055 * Math.max(0, channel) ** (1 / 2.4) - 0.055
}

export function relativeLuminance(rgb) {
  return 0.2126 * srgbToLinear(rgb.r) + 0.7152 * srgbToLinear(rgb.g) + 0.0722 * srgbToLinear(rgb.b)
}

export function contrastRatio(c1, c2) {
  const l1 = relativeLuminance(c1)
  const l2 = relativeLuminance(c2)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

export function srgbToOklch(rgb) {
  const r = srgbToLinear(rgb.r)
  const g = srgbToLinear(rgb.g)
  const b = srgbToLinear(rgb.b)

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bVal = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s

  const C = Math.hypot(a, bVal)
  const H = C < 1e-5 ? 0 : (((Math.atan2(bVal, a) * 180) / Math.PI) + 360) % 360

  return { l: clamp(L, 0, 1), c: C, h: H, a: rgb.a ?? 1 }
}

function oklchToLinearSrgb(ok) {
  const hRad = (ok.h * Math.PI) / 180
  const a = ok.c * Math.cos(hRad)
  const b = ok.c * Math.sin(hRad)

  const l_ = ok.l + 0.3963377774 * a + 0.2158037573 * b
  const m_ = ok.l - 0.1055613458 * a - 0.0638541728 * b
  const s_ = ok.l - 0.0894841775 * a - 1.291485548 * b

  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_

  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  }
}

export function oklchToSrgb(ok) {
  const inGamut = c => {
    const lin = oklchToLinearSrgb({ l: ok.l, c, h: ok.h })
    return (
      lin.r >= -1e-4 &&
      lin.r <= 1.0001 &&
      lin.g >= -1e-4 &&
      lin.g <= 1.0001 &&
      lin.b >= -1e-4 &&
      lin.b <= 1.0001
    )
  }

  let effectiveC = Math.max(0, ok.c)
  if (!inGamut(effectiveC)) {
    let lo = 0
    let hi = effectiveC
    let best = 0
    for (let i = 0; i < 18; i += 1) {
      const mid = (lo + hi) / 2
      if (inGamut(mid)) {
        best = mid
        lo = mid
      } else {
        hi = mid
      }
    }
    effectiveC = best
  }

  const lin = oklchToLinearSrgb({ l: ok.l, c: effectiveC, h: ok.h })
  return {
    r: clamp(linearToSrgb(lin.r), 0, 1),
    g: clamp(linearToSrgb(lin.g), 0, 1),
    b: clamp(linearToSrgb(lin.b), 0, 1),
    a: ok.a ?? 1,
  }
}

export function oklchToHex(ok) {
  const rgb = oklchToSrgb(ok)
  const hex = v => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')
  return `#${hex(rgb.r)}${hex(rgb.g)}${hex(rgb.b)}`
}

export function formatOklch(ok) {
  const l = Number(clamp(ok.l, 0, 1).toFixed(4))
  const c = Number(clamp(ok.c, 0, 0.37).toFixed(4))
  const h = Number((((ok.h % 360) + 360) % 360).toFixed(1))
  const a = clamp(ok.a ?? 1, 0, 1)
  return a < 0.999 ? `oklch(${l} ${c} ${h} / ${Number(a.toFixed(3))})` : `oklch(${l} ${c} ${h})`
}

export function ensureContrast(fgOk, bgRgb, minRatio = 4.5, preferredDirection) {
  const initial = { ...fgOk, a: 1 }
  if (contrastRatio(oklchToSrgb(initial), bgRgb) >= minRatio) return initial

  const bgLum = relativeLuminance(bgRgb)
  const goLighter =
    preferredDirection === 'lighter'
      ? true
      : preferredDirection === 'darker'
        ? false
        : bgLum < 0.35

  let lo = goLighter ? initial.l : 0
  let hi = goLighter ? 1 : initial.l
  let best = null

  for (let i = 0; i < 20; i += 1) {
    const mid = (lo + hi) / 2
    const chromaScale = 1 - Math.abs(mid - initial.l) * 0.25
    const candidate = { ...initial, l: mid, c: Math.max(0, initial.c * chromaScale) }
    if (contrastRatio(oklchToSrgb(candidate), bgRgb) >= minRatio) {
      best = candidate
      if (goLighter) hi = mid
      else lo = mid
    } else {
      if (goLighter) lo = mid
      else hi = mid
    }
  }

  if (best) return best
  return { l: goLighter ? 0.985 : 0.14, c: 0.004, h: initial.h, a: 1 }
}

function pickHighContrastOnColor(bgRgb, candidateRgb) {
  if (candidateRgb) {
    const flattened = compositeOver(candidateRgb, bgRgb)
    if (contrastRatio(flattened, bgRgb) >= 4.5) return srgbToOklch(flattened)
  }
  const lightInk = { r: 0.99, g: 0.99, b: 0.992, a: 1 }
  const darkInk = { r: 0.085, g: 0.085, b: 0.095, a: 1 }
  const chosen = contrastRatio(lightInk, bgRgb) >= contrastRatio(darkInk, bgRgb) ? lightInk : darkInk
  return srgbToOklch(chosen)
}

function unquoteYamlScalar(raw) {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function parsePxNumber(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw !== 'string') return null
  const m = raw.trim().match(/^(-?[\d.]+)\s*px$/i)
  if (!m) return null
  const n = Number.parseFloat(m[1])
  return Number.isFinite(n) ? n : null
}

function parseRadiusRef(raw, roundedMap, { allowPill = true, maxPx = 28 } = {}) {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (allowPill && raw >= 99) return 9999
    return Math.round(clamp(raw, 0, maxPx))
  }
  const trimmed = unquoteYamlScalar(String(raw)).trim()
  if (!trimmed) return null

  const refMatch = trimmed.match(/^\{rounded\.([A-Za-z0-9_-]+)\}$/i)
  if (refMatch) {
    const key = refMatch[1].toLowerCase()
    if (key === 'none') return 0
    if (allowPill && (key === 'pill' || key === 'full' || key.startsWith('pill-'))) return 9999
    const lookedUp = roundedMap[key]
    if (typeof lookedUp === 'number' && Number.isFinite(lookedUp)) {
      if (allowPill && lookedUp >= 99) return 9999
      return Math.round(clamp(lookedUp, 0, maxPx))
    }
    return null
  }

  if (/^(pill|full|9999px|999px)$/i.test(trimmed)) {
    return allowPill ? 9999 : maxPx
  }
  if (/^(none|0|0px)$/i.test(trimmed)) return 0

  const px = parsePxNumber(trimmed)
  if (px !== null) {
    if (allowPill && px >= 99) return 9999
    return Math.round(clamp(px, 0, maxPx))
  }
  return null
}

function parseHeadingTrackingEm(rawTracking, rawFontSize) {
  if (typeof rawTracking !== 'string') return null
  const trimmed = unquoteYamlScalar(rawTracking).trim()
  if (!trimmed || trimmed === '0' || trimmed === '0px' || trimmed === '0em') return 0

  const emMatch = trimmed.match(/^(-?[\d.]+)\s*em$/i)
  if (emMatch) {
    const em = Number.parseFloat(emMatch[1])
    return Number.isFinite(em) ? Number(clamp(em, -0.045, 0.02).toFixed(3)) : null
  }

  const px = parsePxNumber(trimmed)
  if (px !== null) {
    const sizePx = parsePxNumber(rawFontSize) ?? 56
    const safeSize = clamp(sizePx, 24, 128)
    const em = px / safeSize
    return Number(clamp(em, -0.045, 0.02).toFixed(3))
  }
  return null
}

function parseHeadingLineHeight(rawLineHeight, rawFontSize) {
  if (typeof rawLineHeight !== 'string' && typeof rawLineHeight !== 'number') return null
  const trimmed = unquoteYamlScalar(String(rawLineHeight)).trim()
  if (!trimmed) return null
  if (/^[\d.]+$/.test(trimmed)) {
    const n = Number.parseFloat(trimmed)
    return Number.isFinite(n) && n >= 0.9 && n <= 1.8 ? Number(clamp(n, 1.0, 1.24).toFixed(2)) : null
  }
  const px = parsePxNumber(trimmed)
  const sizePx = parsePxNumber(rawFontSize)
  if (px !== null && sizePx && sizePx > 0) {
    return Number(clamp(px / sizePx, 1.0, 1.24).toFixed(2))
  }
  return null
}

function quantizeFontWeight(raw, fallback = 600) {
  if (raw === null || raw === undefined) return fallback
  const n = Number.parseFloat(unquoteYamlScalar(String(raw)))
  if (!Number.isFinite(n)) return fallback
  const stepped = Math.round(clamp(n, 300, 900) / 100) * 100
  return clamp(stepped, 300, 900)
}

function detectElevationStyle(markdown, hasComponentShadow, isDarkFirst, radiusCard) {
  if (radiusCard === 0) return 'flat-architectural'
  const lower = markdown.toLowerCase()
  if (isDarkFirst) {
    if (/\bterminal\b|\bconsole\b|\bsql\b|\bpostgres\b/.test(lower)) return 'dark-terminal'
    if (/\bspotlight\b|\bcinema\b|\bstage\b|\bserif\b/.test(lower)) return 'dark-stage'
    return 'dark-signal'
  }
  if (/\bbrutal\b|\bhard shadow\b|\boffset shadow\b|\bsketchbook\b/.test(lower)) return 'soft-brutal'
  if (hasComponentShadow) return 'soft-elevated'
  if (/\bno shadows?\b|\bzero shadows?\b|\bflat\b.{0,40}\belevation\b/i.test(lower)) return 'flat-hairline'
  const shadowMatches = lower.match(/box-shadow\s*:/g) ?? []
  if (shadowMatches.length >= 2) return 'soft-elevated'
  return 'flat-hairline'
}

function parseYamlFrontmatter(yamlText, bodyMarkdown) {
  const lines = yamlText.split(/\r?\n/)
  const meta = { name: '', description: '' }
  const colors = {}
  const rounded = {}
  const fonts = { display: null, sans: null, mono: null }
  const typographyMetrics = {
    displayWeight: null,
    displayTracking: null,
    displayFontSize: null,
    displayLineHeight: null,
    bodyWeight: null,
  }
  const components = {
    buttonRadiusRaw: null,
    cardRadiusRaw: null,
    inputRadiusRaw: null,
    badgeRadiusRaw: null,
    hasComponentShadow: false,
  }

  let section = null
  let nestedKey = null
  let blockScalarTarget = null

  for (const line of lines) {
    if (blockScalarTarget) {
      if (/^\s+/.test(line) || !line.trim()) {
        meta[blockScalarTarget] += (meta[blockScalarTarget] ? ' ' : '') + line.trim()
        continue
      }
      blockScalarTarget = null
    }

    if (/^\s*#/.test(line) || !line.trim()) continue

    // Top-level ASCII key
    const topMatch = line.match(/^([A-Za-z0-9_-]+)\s*:(.*)$/)
    if (topMatch) {
      const key = topMatch[1]
      const rest = topMatch[2].trim()
      section = key
      nestedKey = null
      if ((key === 'name' || key === 'description') && rest) {
        if (rest === '|' || rest === '>') {
          blockScalarTarget = key
        } else {
          meta[key] = unquoteYamlScalar(rest)
        }
      }
      continue
    }

    // Safely skip malformed non-ASCII top-level keys (e.g. stray non-ASCII YAML header)
    if (/^[^\s]/.test(line)) {
      section = null
      nestedKey = null
      continue
    }

    if (section === 'colors') {
      const m = line.match(/^\s{2}([A-Za-z0-9_-]+)\s*:\s*(.+)$/)
      if (m) {
        const cleaned = m[2].replace(/\s+#[^"'0-9a-fA-F].*$/, '').trim()
        colors[m[1]] = unquoteYamlScalar(cleaned)
      }
      continue
    }

    if (section === 'rounded') {
      const m = line.match(/^\s{2}([A-Za-z0-9_-]+)\s*:\s*(.+)$/)
      if (m) {
        const key = m[1].toLowerCase()
        const rawVal = unquoteYamlScalar(m[2].replace(/\s+#.*$/, '').trim())
        const px = parsePxNumber(rawVal)
        if (px !== null) {
          rounded[key] = px
        } else if (/^(9999|full|pill)/i.test(rawVal)) {
          rounded[key] = 9999
        }
      }
      continue
    }

    if (section === 'typography') {
      const roleMatch = line.match(/^\s{2}([A-Za-z0-9_-]+)\s*:/)
      if (roleMatch) {
        nestedKey = roleMatch[1].toLowerCase()
        continue
      }
      const propMatch = line.match(/^\s{4}([A-Za-z0-9_-]+)\s*:\s*(.+)$/)
      if (propMatch && nestedKey) {
        const prop = propMatch[1]
        const val = unquoteYamlScalar(propMatch[2])
        const isDisplay = /(display|hero|heading-1|headline|serif)/.test(nestedKey)
        const isBody = /(body|ui|text)/.test(nestedKey) && !/(mono|code)/.test(nestedKey)
        const isMono = /(mono|code)/.test(nestedKey)

        if (prop === 'fontFamily') {
          if (!fonts.display && isDisplay) fonts.display = val
          if (!fonts.sans && isBody) fonts.sans = val
          if (!fonts.mono && isMono) fonts.mono = val
        } else if (isDisplay) {
          if (prop === 'fontWeight' && typographyMetrics.displayWeight === null) {
            typographyMetrics.displayWeight = val
          } else if (prop === 'letterSpacing' && typographyMetrics.displayTracking === null) {
            typographyMetrics.displayTracking = val
          } else if (prop === 'fontSize' && typographyMetrics.displayFontSize === null) {
            typographyMetrics.displayFontSize = val
          } else if (prop === 'lineHeight' && typographyMetrics.displayLineHeight === null) {
            typographyMetrics.displayLineHeight = val
          }
        } else if (isBody && prop === 'fontWeight' && typographyMetrics.bodyWeight === null) {
          typographyMetrics.bodyWeight = val
        }
      }
      continue
    }

    if (section === 'components') {
      const compMatch = line.match(/^\s{2}([A-Za-z0-9_-]+)\s*:/)
      if (compMatch) {
        nestedKey = compMatch[1].toLowerCase()
        continue
      }
      const propMatch = line.match(/^\s{4}([A-Za-z0-9_-]+)\s*:\s*(.+)$/)
      if (propMatch && nestedKey) {
        const prop = propMatch[1].toLowerCase()
        const val = unquoteYamlScalar(propMatch[2])
        if (prop === 'shadow' && val && val.toLowerCase() !== 'none') {
          components.hasComponentShadow = true
        }
        if (prop === 'rounded' || prop === 'radius' || prop === 'border-radius') {
          if (
            components.buttonRadiusRaw === null &&
            /(button-primary|cta-primary|btn-primary|primary-button|button-cta|^button$)/.test(nestedKey)
          ) {
            components.buttonRadiusRaw = val
          } else if (components.cardRadiusRaw === null && /card/.test(nestedKey)) {
            components.cardRadiusRaw = val
          } else if (components.inputRadiusRaw === null && /(input|field|search)/.test(nestedKey)) {
            components.inputRadiusRaw = val
          } else if (components.badgeRadiusRaw === null && /(badge|pill|tag|chip)/.test(nestedKey)) {
            components.badgeRadiusRaw = val
          }
        }
      }
    }
  }

  return {
    format: 'yaml',
    name: meta.name.trim(),
    description: meta.description.trim(),
    colors,
    rounded,
    fonts,
    typographyMetrics,
    components,
    bodyMarkdown,
  }
}

function parseMarkdownSections(markdown) {
  const titleMatch = markdown.match(/^#\s+(.+)$/m)
  const colorSectionMatch = markdown.match(/##\s*(?:2\.\s*)?Color[^\n]*\n([\s\S]*?)(?=\n##\s+|$)/i)
  const colorBody = colorSectionMatch ? colorSectionMatch[1] : markdown
  const intro = markdown.slice(0, 2600).toLowerCase()

  const entries = []
  for (const line of colorBody.split(/\r?\n/)) {
    const match = line.match(/`?(#[0-9a-fA-F]{6})\b`?/)
    if (!match) continue
    const hex = match[1].toLowerCase()
    const parsed = parseCssColor(hex)
    if (!parsed) continue
    entries.push({ hex, lum: relativeLuminance(parsed), lower: line.toLowerCase() })
  }

  // Weighted polarity scoring prevents light-first retail pages with a dark footer band (e.g. starbucks)
  // from being misclassified as dark-first.
  const lightSignals = (
    intro.match(/\b(light theme|light canvas|white canvas|warm-neutral canvas|cream hero|warm ivory|white background|paper canvas|bright white)\b/g) ?? []
  ).length
  const darkSignals = (
    intro.match(/\b(dark theme|dark-first|dark mode|near-black canvas|nocturnal|true black canvas|obsidian|dark background|pure black canvas|immersive dark)\b/g) ?? []
  ).length
  const preferLight = lightSignals > darkSignals
  const preferDark = darkSignals > lightSignals

  const NON_PAGE_BG_RE = /\b(footer|feature band|feature-band|button|cta|badge|accent|overlay|card|tooltip|border)\b/
  const findHex = (re, predicate = () => true) =>
    entries.find(entry => re.test(entry.lower) && predicate(entry))?.hex

  const isPlausibleCanvas = entry => {
    if (preferLight) return entry.lum > 0.72
    if (preferDark) return entry.lum < 0.22
    return entry.lum > 0.72 || entry.lum < 0.22
  }

  const canvas =
    findHex(
      /\b(page background|primary background|dominant background|white canvas|warm-neutral canvas|cream|canvas|true black|near-black)\b/,
      entry => isPlausibleCanvas(entry) && !NON_PAGE_BG_RE.test(entry.lower),
    ) ??
    entries.find(entry => isPlausibleCanvas(entry) && !NON_PAGE_BG_RE.test(entry.lower))?.hex ??
    entries.find(entry => entry.lum > 0.72 || entry.lum < 0.22)?.hex ??
    (preferDark ? '#0b0b0b' : '#ffffff')

  const canvasRgb = parseCssColor(canvas) ?? { r: 1, g: 1, b: 1, a: 1 }
  const isDarkCanvas = relativeLuminance(canvasRgb) < 0.22

  const primary =
    findHex(
      /\b(primary cta|primary filled-cta|signature|cta button|action color|brand accent|accent color|primary brand|historic brand)\b/,
      entry => entry.hex !== canvas,
    ) ??
    entries.find(entry => entry.hex !== canvas && entry.lum > 0.04 && entry.lum < 0.88)?.hex ??
    (isDarkCanvas ? '#ffffff' : '#171717')

  const ink =
    findHex(/\b(primary text|body text|pure white|near black|ink)\b/, entry =>
      isDarkCanvas ? entry.lum > 0.7 : entry.lum < 0.25,
    ) ?? (isDarkCanvas ? '#ffffff' : '#171717')

  const card =
    findHex(/\b(card|surface|elevated|secondary surface|light ash|panel)\b/, entry =>
      isDarkCanvas ? entry.lum < 0.3 : entry.lum > 0.7,
    ) ?? canvas

  const hairline = findHex(/\b(border|hairline|divider)\b/)

  const colors = { canvas, primary, ink, 'surface-card': card }
  if (hairline) colors.hairline = hairline

  const rounded = {}
  const buttonPillHint = /\b(full-pill|pill button|50px full-pill|9999px)\b/i.test(markdown)
  const cardRadiusMatch = markdown.match(/cards?\s+(?:take|use|have)\s+(?:a\s+)?(\d{1,2})\s*px/i)
  const radiusMatches = [...markdown.matchAll(/border-radius[^0-9\n]{0,16}(\d{1,2})\s*px/gi)].map(m =>
    Number.parseInt(m[1], 10),
  )
  if (cardRadiusMatch) {
    rounded.lg = clamp(Number.parseInt(cardRadiusMatch[1], 10), 0, 24)
    rounded.md = clamp(rounded.lg - 2, 0, 16)
  } else if (radiusMatches.length > 0) {
    rounded.md = clamp(radiusMatches[0], 0, 16)
  }

  const typoSectionMatch = markdown.match(/##\s*(?:3\.\s*)?Typography[^\n]*\n([\s\S]*?)(?=\n##\s+|$)/i)
  const typoBody = typoSectionMatch ? typoSectionMatch[1] : ''
  const fonts = {
    display: SERIF_HINT_RE.test(typoBody) ? 'Editorial Serif' : null,
    sans: null,
    mono: MONO_HINT_RE.test(typoBody) ? 'JetBrains Mono' : null,
  }

  return {
    format: 'markdown',
    name: titleMatch ? titleMatch[1].trim() : 'Custom DESIGN.md',
    description: '',
    colors,
    rounded,
    fonts,
    typographyMetrics: {
      displayWeight: null,
      displayTracking: null,
      displayFontSize: null,
      displayLineHeight: null,
      bodyWeight: null,
    },
    components: {
      buttonRadiusRaw: buttonPillHint ? '9999px' : null,
      cardRadiusRaw: cardRadiusMatch ? `${cardRadiusMatch[1]}px` : null,
      inputRadiusRaw: null,
      badgeRadiusRaw: null,
      hasComponentShadow: false,
    },
    bodyMarkdown: markdown,
  }
}

export function parseDesignMarkdown(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) {
    throw new Error('DESIGN.md content is empty.')
  }
  const normalized = markdown.replace(/\r\n?/g, '\n')
  const frontmatter = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if (frontmatter) {
    const body = normalized.slice(frontmatter[0].length)
    return parseYamlFrontmatter(frontmatter[1], body)
  }
  return parseMarkdownSections(normalized)
}

function extractSafeFontTokens(raw) {
  if (typeof raw !== 'string') return []
  const cleaned = []
  for (const part of raw.split(',')) {
    const candidate = part.trim().replace(/^["']|["']$/g, '').trim()
    if (!candidate || !SAFE_FONT_TOKEN_RE.test(candidate)) continue
    if (/^(url|expression|javascript|import)$/i.test(candidate)) continue
    const lower = candidate.toLowerCase()
    if (KNOWN_AVAILABLE_FONTS.has(lower)) {
      const canonical = KNOWN_AVAILABLE_FONTS.get(lower)
      if (!cleaned.includes(canonical)) cleaned.push(canonical)
    }
  }
  return cleaned
}

function joinUniqueFontStack(prefixTokens, fallbackTokens) {
  const seen = new Set()
  const out = []
  for (const token of [...prefixTokens, ...fallbackTokens]) {
    const key = token.replace(/^["']|["']$/g, '').toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(token)
    }
  }
  return out.join(', ')
}

function buildFontStacks(fonts, profile) {
  const displayRaw = fonts.display ?? ''
  const sansRaw = fonts.sans ?? ''
  const monoRaw = fonts.mono ?? ''

  const displayIsSerif = profile?.displayFont === 'Newsreader' || SERIF_HINT_RE.test(displayRaw)
  const displayIsMono = !displayIsSerif && MONO_HINT_RE.test(displayRaw)

  const inferredGeometricSans = !displayIsSerif && !displayIsMono && GEOMETRIC_SANS_HINT_RE.test(displayRaw)
  const inferredIndustrialSans = !displayIsSerif && !displayIsMono && INDUSTRIAL_SANS_HINT_RE.test(displayRaw)

  const safeSansPrefix = [
    ...(profile?.sansFont ? [profile.sansFont] : []),
    ...extractSafeFontTokens(sansRaw).filter(f => !SERIF_HINT_RE.test(f) && !MONO_HINT_RE.test(f)),
    ...(inferredGeometricSans ? ['"Plus Jakarta Sans"'] : []),
  ]
  const safeDisplayPrefix = [
    ...(profile?.displayFont ? [profile.displayFont] : []),
    ...extractSafeFontTokens(displayRaw),
    ...(inferredGeometricSans ? ['"Plus Jakarta Sans"'] : []),
    ...(inferredIndustrialSans && !profile?.displayFont ? ['Inter'] : []),
  ]
  const safeMonoPrefix = [
    ...(profile?.monoFont ? [profile.monoFont] : []),
    ...extractSafeFontTokens(monoRaw).filter(f => MONO_HINT_RE.test(f)),
  ]

  const sansStack = joinUniqueFontStack(safeSansPrefix, SANS_FALLBACK_TOKENS)
  const monoStack = joinUniqueFontStack(safeMonoPrefix, MONO_FALLBACK_TOKENS)

  let displayStack
  let fontCharacter = 'sans'
  if (displayIsSerif) {
    displayStack = joinUniqueFontStack(
      profile?.displayFont ? [profile.displayFont] : [],
      SERIF_FALLBACK_TOKENS,
    )
    fontCharacter = 'serif-display'
  } else if (displayIsMono) {
    displayStack = joinUniqueFontStack(safeMonoPrefix, MONO_FALLBACK_TOKENS)
    fontCharacter = 'mono-display'
  } else {
    displayStack = joinUniqueFontStack(safeDisplayPrefix, DISPLAY_SANS_FALLBACK_TOKENS)
  }

  return { sansStack, displayStack, monoStack, fontCharacter }
}

function pickParsedColor(colors, keys) {
  for (const key of keys) {
    const parsed = parseCssColor(colors[key])
    if (parsed) return parsed
  }
  return null
}

function extractStructuralPersonality(parsed, isDarkFirst, profile) {
  const { rounded, typographyMetrics, components, bodyMarkdown } = parsed

  const rawRadiusBase =
    rounded.md !== undefined
      ? rounded.md
      : rounded.sm !== undefined
        ? rounded.sm
        : rounded.none === 0
          ? 0
          : 10
  const baseRadius = Math.round(clamp(rawRadiusBase, 0, 16))

  const parsedButtonRadius = parseRadiusRef(components.buttonRadiusRaw, rounded, { allowPill: true, maxPx: 24 })
  const parsedCardRadius = parseRadiusRef(components.cardRadiusRaw, rounded, { allowPill: false, maxPx: 28 })
  const parsedInputRadius = parseRadiusRef(components.inputRadiusRaw, rounded, { allowPill: false, maxPx: 14 })
  const parsedBadgeRadius = parseRadiusRef(components.badgeRadiusRaw, rounded, { allowPill: true, maxPx: 12 })

  const defaultCardRadius =
    rounded.lg !== undefined
      ? Math.round(clamp(rounded.lg, 0, 28))
      : rounded.xl !== undefined
        ? Math.round(clamp(rounded.xl, 0, 28))
        : baseRadius === 0
          ? 0
          : clamp(baseRadius + 4, 0, 24)

  const radiusCard = profile?.radiusCard ?? parsedCardRadius ?? defaultCardRadius
  const radiusButton =
    profile?.radiusButton ??
    parsedButtonRadius ??
    (radiusCard === 0 ? 0 : Math.round(clamp(rounded.sm ?? baseRadius, 0, 16)))
  const radiusInput =
    profile?.radiusInput ??
    parsedInputRadius ??
    (radiusCard === 0 ? 0 : Math.round(clamp(Math.min(radiusCard, baseRadius), 0, 14)))
  const radiusPill = profile?.radiusPill ?? (radiusCard === 0 && radiusButton === 0 ? 0 : 9999)
  const radiusBadge =
    profile?.radiusBadge ??
    parsedBadgeRadius ??
    (radiusCard === 0 ? 0 : radiusButton >= 999 ? 9999 : clamp(Math.min(6, radiusButton), 0, 12))

  const radius = radiusCard === 0 ? 0 : Math.round(clamp(Math.min(baseRadius, radiusCard || baseRadius), 0, 16))
  const radiusLg = radiusCard

  const headingWeight = profile?.headingWeight ?? quantizeFontWeight(typographyMetrics.displayWeight, 600)
  const headingTracking =
    profile?.headingTracking ??
    parseHeadingTrackingEm(typographyMetrics.displayTracking, typographyMetrics.displayFontSize) ??
    -0.025
  const headingLineHeight =
    profile?.headingLineHeight ??
    parseHeadingLineHeight(typographyMetrics.displayLineHeight, typographyMetrics.displayFontSize) ??
    1.08
  const bodyWeight = profile?.bodyWeight ?? clamp(quantizeFontWeight(typographyMetrics.bodyWeight, 400), 400, 500)

  const elevation =
    profile?.elevation ??
    detectElevationStyle(bodyMarkdown, components.hasComponentShadow, isDarkFirst, radiusCard)

  const heroTreatment =
    profile?.heroTreatment ??
    (radiusCard === 0
      ? 'architectural-grid'
      : isDarkFirst
        ? 'cinema-spotlight'
        : 'spatial-glow')

  const densityScale = Number(clamp(profile?.densityScale ?? 1, 0.92, 1.08).toFixed(2))

  return {
    radius,
    radiusLg,
    radiusButton,
    radiusCard,
    radiusInput,
    radiusBadge,
    radiusPill,
    headingWeight,
    headingTracking,
    headingLineHeight,
    bodyWeight,
    elevation,
    heroTreatment,
    densityScale,
  }
}

function pickWorstSurface(colors, darkMode) {
  let best = colors[0]
  let bestLum = relativeLuminance(best)
  for (const c of colors.slice(1)) {
    const lum = relativeLuminance(c)
    if (darkMode ? lum > bestLum : lum < bestLum) {
      best = c
      bestLum = lum
    }
  }
  return best
}

const STATUS_INK_TOKENS = {
  light: {
    info: { l: 0.54, c: 0.16, h: 245 },
    infoForeground: 'oklch(0.99 0.004 245)',
    successInk: { l: 0.45, c: 0.12, h: 152 },
    warningInk: { l: 0.46, c: 0.11, h: 72 },
    destructiveInk: { l: 0.50, c: 0.19, h: 27 },
    infoInk: { l: 0.47, c: 0.13, h: 245 },
  },
  dark: {
    info: { l: 0.72, c: 0.15, h: 245 },
    infoForeground: 'oklch(0.14 0.02 245)',
    successInk: { l: 0.79, c: 0.14, h: 152 },
    warningInk: { l: 0.82, c: 0.14, h: 76 },
    destructiveInk: { l: 0.77, c: 0.15, h: 25 },
    infoInk: { l: 0.79, c: 0.12, h: 245 },
  },
}

const CHART_PALETTE = {
  light: [
    { l: 0.50, c: 0.15, h: 245 },
    { l: 0.50, c: 0.13, h: 158 },
    { l: 0.56, c: 0.14, h: 75 },
    { l: 0.55, c: 0.17, h: 24 },
    { l: 0.52, c: 0.11, h: 190 },
  ],
  dark: [
    { l: 0.72, c: 0.14, h: 245 },
    { l: 0.74, c: 0.13, h: 158 },
    { l: 0.80, c: 0.14, h: 75 },
    { l: 0.72, c: 0.16, h: 24 },
    { l: 0.76, c: 0.10, h: 190 },
  ],
}

function synthesizeThemeMode(parsed, darkMode, isDarkFirst, baseInfo, personality, profile) {
  const { colors } = parsed
  const { rawCanvas, rawPrimary, rawOnPrimary, neutralH, neutralC } = baseInfo

  const explicitBgOverride = darkMode
    ? parseCssColor(profile?.darkCanvasOverride)
    : parseCssColor(profile?.lightCanvasOverride)

  let bgRgb
  if (explicitBgOverride) {
    bgRgb = explicitBgOverride
  } else if (darkMode === isDarkFirst) {
    bgRgb = compositeOver(
      rawCanvas,
      darkMode ? { r: 0.05, g: 0.05, b: 0.06, a: 1 } : { r: 1, g: 1, b: 1, a: 1 },
    )
  } else if (darkMode) {
    const explicitDark = pickParsedColor(colors, [
      'surface-dark',
      'canvas-dark',
      'canvas-night',
      'night',
      'surface-canvas-dark',
      'surface-black',
    ])
    bgRgb =
      explicitDark && relativeLuminance(explicitDark) < 0.18
        ? compositeOver(explicitDark, { r: 0.04, g: 0.04, b: 0.05, a: 1 })
        : oklchToSrgb({ l: 0.145, c: neutralC, h: neutralH, a: 1 })
  } else {
    const explicitLight = pickParsedColor(colors, [
      'canvas-light',
      'inverse-canvas',
      'surface-light',
      'surface-canvas-light',
    ])
    bgRgb =
      explicitLight && relativeLuminance(explicitLight) > 0.72
        ? compositeOver(explicitLight, { r: 1, g: 1, b: 1, a: 1 })
        : oklchToSrgb({ l: 0.988, c: neutralC * 0.7, h: neutralH, a: 1 })
  }

  let bgOk = srgbToOklch(bgRgb)
  if (!darkMode && bgOk.l < 0.92) {
    bgOk = { l: 0.96, c: Math.min(bgOk.c, 0.012), h: neutralH, a: 1 }
    bgRgb = oklchToSrgb(bgOk)
  } else if (darkMode && bgOk.l > 0.22) {
    bgOk = { l: 0.16, c: Math.min(bgOk.c, 0.014), h: neutralH, a: 1 }
    bgRgb = oklchToSrgb(bgOk)
  }

  const modeNeutralH = bgOk.c > 0.002 ? bgOk.h : neutralH
  const modeNeutralC = clamp(Math.max(bgOk.c, neutralC * 0.6), 0.002, 0.014)

  // Card / Popover / Sidebar surface ladder (resolves pure-white-on-pure-white collapse)
  const explicitCardOverride = darkMode
    ? parseCssColor(profile?.darkCardOverride)
    : parseCssColor(profile?.lightCardOverride)

  let cardOk
  if (explicitCardOverride) {
    cardOk = srgbToOklch(compositeOver(explicitCardOverride, bgRgb))
  } else if (darkMode) {
    const explicitCard =
      darkMode === isDarkFirst
        ? pickParsedColor(colors, ['surface-card', 'surface-1', 'surface-elevated', 'surface'])
        : pickParsedColor(colors, ['surface-dark-elevated', 'night-raised', 'surface-tile-1', 'canvas-night-soft'])
    if (explicitCard) {
      const flat = srgbToOklch(compositeOver(explicitCard, bgRgb))
      cardOk = {
        l: clamp(Math.max(flat.l, bgOk.l + 0.045), 0.14, 0.23),
        c: Math.min(flat.c, 0.016),
        h: flat.c > 0.002 ? flat.h : modeNeutralH,
        a: 1,
      }
    } else {
      cardOk = {
        l: clamp(bgOk.l + 0.05, 0.15, 0.22),
        c: Math.min(bgOk.c + 0.002, 0.014),
        h: modeNeutralH,
        a: 1,
      }
    }
  } else {
    const explicitCard =
      darkMode === isDarkFirst
        ? pickParsedColor(colors, ['surface-card', 'surface', 'surface-soft', 'canvas-soft'])
        : pickParsedColor(colors, ['inverse-surface-1', 'surface-light'])
    if (bgOk.l >= 0.992) {
      // Pure-white canvas: derive subtle tinted surface separation unless using ambient soft shadows
      if (profile?.lightCardL) {
        cardOk = { l: profile.lightCardL, c: Math.min(modeNeutralC * 0.5, 0.004), h: modeNeutralH, a: 1 }
      } else if (explicitCard) {
        const flat = srgbToOklch(compositeOver(explicitCard, bgRgb))
        cardOk =
          flat.l <= 0.99 && flat.l >= 0.945
            ? { l: flat.l, c: Math.min(flat.c, 0.008), h: flat.c > 0.002 ? flat.h : modeNeutralH, a: 1 }
            : { l: 0.985, c: Math.min(modeNeutralC * 0.5, 0.004), h: modeNeutralH, a: 1 }
      } else {
        cardOk = { l: 0.985, c: Math.min(modeNeutralC * 0.5, 0.004), h: modeNeutralH, a: 1 }
      }
    } else if (explicitCard) {
      const flat = srgbToOklch(compositeOver(explicitCard, bgRgb))
      cardOk = flat.l >= 0.94 ? flat : { l: 1, c: 0, h: modeNeutralH, a: 1 }
    } else {
      cardOk = { l: 1, c: 0, h: modeNeutralH, a: 1 }
    }
  }

  const popoverOk = darkMode
    ? { l: clamp(cardOk.l + 0.015, 0.16, 0.25), c: cardOk.c, h: cardOk.h, a: 1 }
    : { l: Math.min(1, Math.max(cardOk.l, 0.996) + 0.004), c: cardOk.c * 0.5, h: cardOk.h, a: 1 }

  const explicitSidebarOverride = !darkMode ? parseCssColor(profile?.lightSidebarOverride) : null
  let sidebarOk
  if (explicitSidebarOverride) {
    sidebarOk = srgbToOklch(compositeOver(explicitSidebarOverride, bgRgb))
  } else if (!darkMode) {
    const explicitSidebar =
      darkMode === isDarkFirst
        ? pickParsedColor(colors, ['canvas-soft', 'surface-soft', 'canvas-parchment', 'surface'])
        : null
    if (explicitSidebar) {
      const flat = srgbToOklch(compositeOver(explicitSidebar, bgRgb))
      sidebarOk =
        flat.l >= 0.92 && flat.l <= 0.985
          ? { l: flat.l, c: Math.min(flat.c, 0.012), h: flat.c > 0.002 ? flat.h : modeNeutralH, a: 1 }
          : { l: clamp(bgOk.l - 0.024, 0.94, 0.98), c: Math.min(modeNeutralC, 0.009), h: modeNeutralH, a: 1 }
    } else {
      sidebarOk = { l: clamp(bgOk.l - 0.024, 0.94, 0.98), c: Math.min(modeNeutralC, 0.009), h: modeNeutralH, a: 1 }
    }
  } else {
    sidebarOk = { l: clamp(bgOk.l + 0.022, 0.11, 0.19), c: Math.min(modeNeutralC + 0.002, 0.014), h: modeNeutralH, a: 1 }
  }

  // Foreground & Muted foreground (WCAG AA/AAA enforced; guard polarity when synthesizing opposite mode)
  const rawFgCandidate =
    darkMode === isDarkFirst
      ? pickParsedColor(colors, ['ink', 'ink-deep', 'body'])
      : darkMode
        ? pickParsedColor(colors, ['on-dark', 'body-on-dark', 'inverse-ink'])
        : pickParsedColor(colors, ['inverse-ink', 'on-light'])

  const fgCandidate =
    rawFgCandidate &&
    (darkMode
      ? relativeLuminance(compositeOver(rawFgCandidate, bgRgb)) > 0.55
      : relativeLuminance(compositeOver(rawFgCandidate, bgRgb)) < 0.28)
      ? rawFgCandidate
      : null

  const fgOk = ensureContrast(
    fgCandidate
      ? srgbToOklch(compositeOver(fgCandidate, bgRgb))
      : { l: darkMode ? 0.96 : 0.165, c: 0.006, h: modeNeutralH, a: 1 },
    bgRgb,
    7.0,
  )

  const mutedCandidate =
    darkMode === isDarkFirst
      ? pickParsedColor(colors, [
          'ink-muted',
          'ink-mute',
          'ink-muted-48',
          'muted',
          'mute',
          'ink-subtle',
          'slate',
          'ink-secondary',
        ])
      : darkMode
        ? pickParsedColor(colors, ['on-dark-muted', 'on-dark-mute', 'on-dark-soft'])
        : null

  // Secondary / Muted / Accent neutral fills
  const secondaryOk = darkMode
    ? { l: clamp(cardOk.l + 0.045, 0.2, 0.26), c: Math.min(modeNeutralC + 0.003, 0.016), h: modeNeutralH, a: 1 }
    : { l: clamp(bgOk.l - 0.036, 0.925, 0.968), c: Math.min(modeNeutralC + 0.002, 0.012), h: modeNeutralH, a: 1 }
  const mutedOk = darkMode
    ? { l: clamp(cardOk.l + 0.035, 0.19, 0.25), c: Math.min(modeNeutralC + 0.002, 0.014), h: modeNeutralH, a: 1 }
    : { l: clamp(bgOk.l - 0.032, 0.93, 0.97), c: Math.min(modeNeutralC + 0.002, 0.011), h: modeNeutralH, a: 1 }
  const accentOk = darkMode
    ? { l: clamp(cardOk.l + 0.055, 0.21, 0.27), c: Math.min(modeNeutralC + 0.006, 0.022), h: modeNeutralH, a: 1 }
    : { l: clamp(bgOk.l - 0.044, 0.915, 0.96), c: Math.min(modeNeutralC + 0.005, 0.018), h: modeNeutralH, a: 1 }

  const mutedSurfaceColors = [bgRgb, oklchToSrgb(cardOk), oklchToSrgb(mutedOk), oklchToSrgb(sidebarOk)]
  const worstMutedSurface = pickWorstSurface(mutedSurfaceColors, darkMode)
  const mutedFgOk = ensureContrast(
    mutedCandidate
      ? srgbToOklch(compositeOver(mutedCandidate, bgRgb))
      : { l: darkMode ? 0.7 : 0.47, c: Math.min(modeNeutralC * 1.4, 0.018), h: modeNeutralH, a: 1 },
    worstMutedSurface,
    4.7,
    darkMode ? 'lighter' : 'darker',
  )

  // Hairlines & Borders
  const hairlineCandidate =
    darkMode === isDarkFirst
      ? pickParsedColor(colors, ['hairline', 'hairline-light', 'hairline-dark', 'hairline-on-light', 'hairline-on-dark', 'hairline-soft', 'border-gray', 'hairline-mid'])
      : darkMode
        ? pickParsedColor(colors, ['hairline-dark', 'hairline-on-dark'])
        : pickParsedColor(colors, ['hairline-light', 'hairline-on-light'])

  let borderOk
  if (hairlineCandidate) {
    const flat = srgbToOklch(compositeOver(hairlineCandidate, bgRgb))
    borderOk = darkMode
      ? { l: clamp(flat.l, 0.25, 0.34), c: Math.min(flat.c, 0.018), h: flat.c > 0.002 ? flat.h : modeNeutralH, a: 1 }
      : { l: clamp(flat.l, 0.84, 0.915), c: Math.min(flat.c, 0.016), h: flat.c > 0.002 ? flat.h : modeNeutralH, a: 1 }
  } else {
    borderOk = darkMode
      ? { l: 0.28, c: Math.min(modeNeutralC + 0.003, 0.014), h: modeNeutralH, a: 1 }
      : { l: 0.895, c: Math.min(modeNeutralC + 0.002, 0.012), h: modeNeutralH, a: 1 }
  }

  const borderStrongOk = darkMode
    ? { l: clamp(borderOk.l + 0.1, 0.36, 0.48), c: Math.min(borderOk.c + 0.004, 0.022), h: borderOk.h, a: 1 }
    : { l: clamp(borderOk.l - 0.12, 0.72, 0.82), c: Math.min(borderOk.c + 0.004, 0.02), h: borderOk.h, a: 1 }

  const sidebarBorderOk = darkMode
    ? { l: clamp(borderOk.l - 0.02, 0.23, 0.31), c: borderOk.c, h: borderOk.h, a: 1 }
    : { l: clamp(borderOk.l + 0.008, 0.85, 0.92), c: borderOk.c, h: borderOk.h, a: 1 }

  const sidebarAccentOk = darkMode
    ? { l: clamp(sidebarOk.l + 0.06, 0.19, 0.26), c: Math.min(modeNeutralC + 0.005, 0.02), h: modeNeutralH, a: 1 }
    : { l: clamp(sidebarOk.l - 0.032, 0.9, 0.955), c: Math.min(modeNeutralC + 0.004, 0.016), h: modeNeutralH, a: 1 }

  // Brand Primary & Primary Foreground (preserves exact brand hue + crisp WCAG AA >= 4.5:1 button contrast)
  const explicitPrimaryOverride = darkMode
    ? parseCssColor(profile?.darkPrimaryOverride)
    : parseCssColor(profile?.lightPrimaryOverride)
  const explicitOnPrimaryOverride = darkMode
    ? parseCssColor(profile?.darkOnPrimaryOverride)
    : parseCssColor(profile?.lightOnPrimaryOverride)

  const basePrimaryOk = srgbToOklch(explicitPrimaryOverride ?? rawPrimary)
  let primaryOk = { ...basePrimaryOk, a: 1 }
  if (!explicitPrimaryOverride) {
    if (darkMode && !isDarkFirst) {
      const explicitDarkPrimary = pickParsedColor(colors, ['primary-on-dark', 'primary-bright', 'primary-soft'])
      if (explicitDarkPrimary) {
        primaryOk = srgbToOklch(explicitDarkPrimary)
      } else if (primaryOk.c < 0.025 && primaryOk.l < 0.35) {
        primaryOk = { l: 0.96, c: 0.004, h: modeNeutralH, a: 1 }
      } else if (primaryOk.l < 0.56) {
        primaryOk = { l: clamp(primaryOk.l + 0.14, 0.62, 0.74), c: Math.min(primaryOk.c, 0.22), h: primaryOk.h, a: 1 }
      }
    } else if (!darkMode && isDarkFirst) {
      if (primaryOk.c < 0.025 && primaryOk.l > 0.78) {
        primaryOk = { l: 0.17, c: 0.006, h: modeNeutralH, a: 1 }
      } else if (primaryOk.l > 0.64 && primaryOk.h < 65) {
        primaryOk = { l: clamp(primaryOk.l - 0.16, 0.4, 0.54), c: Math.min(primaryOk.c, 0.22), h: primaryOk.h, a: 1 }
      }
    }
  }

  let primaryRgb = oklchToSrgb(primaryOk)
  const effectiveOnPrimary = explicitOnPrimaryOverride ?? (darkMode === isDarkFirst ? rawOnPrimary : null)
  const wantsWhiteOnPrimary =
    effectiveOnPrimary !== null &&
    relativeLuminance(compositeOver(effectiveOnPrimary, primaryRgb)) > 0.72 &&
    primaryOk.c >= 0.05 &&
    primaryOk.l <= 0.72

  let primaryFgOk
  if (wantsWhiteOnPrimary) {
    primaryFgOk = { l: 0.994, c: 0.002, h: primaryOk.h, a: 1 }
    const whiteFgRgb = oklchToSrgb(primaryFgOk)
    if (contrastRatio(whiteFgRgb, primaryRgb) < 4.6) {
      primaryOk = ensureContrast(primaryOk, whiteFgRgb, 4.65, 'darker')
      primaryRgb = oklchToSrgb(primaryOk)
    }
  } else {
    primaryFgOk = pickHighContrastOnColor(primaryRgb, effectiveOnPrimary)
    if (contrastRatio(oklchToSrgb(primaryFgOk), primaryRgb) < 4.6) {
      primaryOk = ensureContrast(primaryOk, oklchToSrgb(primaryFgOk), 4.65)
      primaryRgb = oklchToSrgb(primaryOk)
      primaryFgOk = pickHighContrastOnColor(primaryRgb, null)
    }
  }

  const primaryHoverOk =
    primaryOk.l > 0.6
      ? { l: clamp(primaryOk.l - 0.075, 0.45, 0.92), c: primaryOk.c, h: primaryOk.h, a: 1 }
      : { l: clamp(primaryOk.l + (darkMode ? 0.07 : -0.06), 0.14, 0.85), c: primaryOk.c, h: primaryOk.h, a: 1 }

  const ringOk =
    primaryOk.c >= 0.03
      ? ensureContrast(primaryOk, bgRgb, 3.0)
      : { l: darkMode ? 0.78 : 0.26, c: 0.01, h: modeNeutralH, a: 1 }

  const cardRgb = oklchToSrgb(cardOk)
  const primaryTintOnCard = compositeOver({ ...primaryRgb, a: 0.12 }, cardRgb)
  const primaryInkSurface = pickWorstSurface([bgRgb, cardRgb, primaryTintOnCard], darkMode)
  const primaryInkOk = ensureContrast(primaryOk, primaryInkSurface, 4.7, darkMode ? 'lighter' : 'darker')

  const inputSurface = pickWorstSurface([bgRgb, cardRgb], darkMode)
  const inputOk = ensureContrast({ l: borderOk.l, c: 0, h: modeNeutralH, a: 1 }, inputSurface, 3.15, darkMode ? 'lighter' : 'darker')

  const status = darkMode ? SEMANTIC_STATUS_TOKENS.dark : SEMANTIC_STATUS_TOKENS.light
  const inkPalette = darkMode ? STATUS_INK_TOKENS.dark : STATUS_INK_TOKENS.light
  const chartPalette = darkMode ? CHART_PALETTE.dark : CHART_PALETTE.light
  const chartTokens = {}
  for (let i = 0; i < 5; i += 1) {
    const chartOk = ensureContrast({ ...chartPalette[i], a: 1 }, cardRgb, 3.2, darkMode ? 'lighter' : 'darker')
    chartTokens[`--chart-${i + 1}`] = formatOklch(chartOk)
  }
  const explicitHeroSignal = parseCssColor(darkMode ? profile?.darkHeroSignalOverride : profile?.lightHeroSignalOverride)
  const heroSignalOk = explicitHeroSignal ? srgbToOklch(explicitHeroSignal) : primaryOk
  const elevation = ELEVATION_TEMPLATES[personality.elevation] ?? ELEVATION_TEMPLATES['flat-hairline']
  const heroBg = HERO_TREATMENT_TEMPLATES[personality.heroTreatment] ?? HERO_TREATMENT_TEMPLATES.none

  const cardShadow = darkMode ? elevation.darkCardShadow : elevation.lightCardShadow
  const subtleShadow = darkMode ? elevation.darkSubtle : elevation.lightSubtle
  const buttonShadow = darkMode ? elevation.darkButtonShadow : elevation.lightButtonShadow

  const tokens = {
    '--background': formatOklch(bgOk),
    '--foreground': formatOklch(fgOk),
    '--card': formatOklch(cardOk),
    '--card-foreground': formatOklch(fgOk),
    '--popover': formatOklch(popoverOk),
    '--popover-foreground': formatOklch(fgOk),
    '--primary': formatOklch(primaryOk),
    '--primary-foreground': formatOklch(primaryFgOk),
    '--primary-hover': formatOklch(primaryHoverOk),
    '--primary-ink': formatOklch(primaryInkOk),
    '--secondary': formatOklch(secondaryOk),
    '--secondary-foreground': formatOklch(fgOk),
    '--muted': formatOklch(mutedOk),
    '--muted-foreground': formatOklch(mutedFgOk),
    '--accent': formatOklch(accentOk),
    '--accent-foreground': formatOklch(fgOk),
    '--destructive': status.destructive,
    '--destructive-foreground': status.destructiveForeground,
    '--success': status.success,
    '--success-foreground': status.successForeground,
    '--warning': status.warning,
    '--warning-foreground': status.warningForeground,
    '--info': formatOklch(inkPalette.info),
    '--info-foreground': inkPalette.infoForeground,
    '--success-ink': formatOklch(inkPalette.successInk),
    '--warning-ink': formatOklch(inkPalette.warningInk),
    '--destructive-ink': formatOklch(inkPalette.destructiveInk),
    '--info-ink': formatOklch(inkPalette.infoInk),
    ...chartTokens,
    '--border': formatOklch(borderOk),
    '--border-strong': formatOklch(borderStrongOk),
    '--input': formatOklch(inputOk),
    '--ring': formatOklch(ringOk),
    '--sidebar': formatOklch(sidebarOk),
    '--sidebar-foreground': formatOklch(fgOk),
    '--sidebar-accent': formatOklch(sidebarAccentOk),
    '--sidebar-accent-foreground': formatOklch(fgOk),
    '--sidebar-border': formatOklch(sidebarBorderOk),
    '--shadow-surface': cardShadow,
    '--shadow-subtle': subtleShadow,
    '--card-shadow': cardShadow,
    '--button-primary-shadow': buttonShadow,
    '--hero-accent-bg': darkMode ? heroBg.dark : heroBg.light,
    '--hero-accent-size': heroBg.size,
    '--hero-signal-color': formatOklch(heroSignalOk),
  }

  return {
    tokens,
    swatch: {
      bg: oklchToHex(bgOk),
      surface: oklchToHex(cardOk),
      primary: oklchToHex(primaryOk),
      fg: oklchToHex(fgOk),
    },
    primaryOklch: {
      l: Number(primaryOk.l.toFixed(4)),
      c: Number(primaryOk.c.toFixed(4)),
      h: Number((((primaryOk.h % 360) + 360) % 360).toFixed(1)),
    },
    metrics: {
      bgL: Number(bgOk.l.toFixed(4)),
      cardL: Number(cardOk.l.toFixed(4)),
      textContrast: Number(contrastRatio(oklchToSrgb(fgOk), bgRgb).toFixed(2)),
      mutedContrast: Number(contrastRatio(oklchToSrgb(mutedFgOk), worstMutedSurface).toFixed(2)),
      primaryButtonContrast: Number(contrastRatio(oklchToSrgb(primaryFgOk), primaryRgb).toFixed(2)),
    },
  }
}

function renderDeclarations(entries, indent = '  ') {
  return Object.entries(entries)
    .map(([key, value]) => `${indent}${key}: ${value};`)
    .join('\n')
}

const SAFE_BANNER_RE = /^[A-Za-z0-9 .,:·()/_+-]{1,160}$/

function sanitizeCssCommentLine(raw, fallback) {
  if (typeof raw !== 'string') return `/* ${fallback} */`
  const trimmed = raw.trim()
  if (
    !SAFE_BANNER_RE.test(trimmed) ||
    trimmed.includes('/*') ||
    trimmed.includes('*/') ||
    /\burl\s*\(/i.test(trimmed)
  ) {
    return `/* ${fallback} */`
  }
  return `/* ${trimmed} */`
}

export function emitScopedThemeCss(compiled, presetId, { slug, banner } = {}) {
  const safePresetId = presetId === 'design-md' || isValidDesignSlug(presetId) ? presetId : 'design-md'
  const safeSlug = isValidDesignSlug(slug) ? slug : safePresetId
  const selector = `:root[data-preset="${safePresetId}"]`
  const defaultBanner = `Compiled from DESIGN.md (${safeSlug}) · Tailwind v4 OKLCH + Structural Personality Tokens (Zero-Injection)`
  const headerComment = sanitizeCssCommentLine(banner ?? defaultBanner, defaultBanner)

  const p = compiled.personality
  const elevation = ELEVATION_TEMPLATES[p.elevation] ?? ELEVATION_TEMPLATES['flat-hairline']

  const structuralTokens = {
    '--radius': `${compiled.radius}px`,
    '--radius-lg-surface': `${compiled.radiusLg}px`,
    '--radius-button': `${p.radiusButton}px`,
    '--radius-card': `${p.radiusCard}px`,
    '--radius-input': `${p.radiusInput}px`,
    '--radius-badge': `${p.radiusBadge}px`,
    '--radius-pill': `${p.radiusPill}px`,
    '--heading-weight': `${p.headingWeight}`,
    '--heading-tracking': `${p.headingTracking}em`,
    '--heading-line-height': `${p.headingLineHeight}`,
    '--body-weight': `${p.bodyWeight}`,
    '--card-border-width': elevation.borderWidth,
    '--card-border-color': elevation.borderColor,
    '--density-scale': `${p.densityScale}`,
    '--font-sans-stack': compiled.fonts.sansStack,
    '--font-display-stack': compiled.fonts.displayStack,
    '--font-mono-stack': compiled.fonts.monoStack,
  }

  if (compiled.defaultMode === 'dark') {
    return [
      headerComment,
      `${selector} {`,
      '  color-scheme: dark;',
      renderDeclarations(compiled.dark.tokens),
      '',
      renderDeclarations(structuralTokens),
      '}',
      '',
      `${selector}[data-theme="dark"] {`,
      '  color-scheme: dark;',
      renderDeclarations(compiled.dark.tokens),
      '}',
      '',
      `${selector}[data-theme="light"] {`,
      '  color-scheme: light;',
      renderDeclarations(compiled.light.tokens),
      '}',
      '',
    ].join('\n')
  }

  return [
    headerComment,
    `${selector} {`,
    '  color-scheme: light;',
    renderDeclarations(compiled.light.tokens),
    '',
    renderDeclarations(structuralTokens),
    '}',
    '',
    '@media (prefers-color-scheme: dark) {',
    `  ${selector}:not([data-theme="light"]) {`,
    '    color-scheme: dark;',
    renderDeclarations(compiled.dark.tokens, '    '),
    '  }',
    '}',
    '',
    `${selector}[data-theme="dark"] {`,
    '  color-scheme: dark;',
    renderDeclarations(compiled.dark.tokens),
    '}',
    '',
    `${selector}[data-theme="light"] {`,
    '  color-scheme: light;',
    renderDeclarations(compiled.light.tokens),
    '}',
    '',
  ].join('\n')
}

export function compileDesignMarkdown(markdown, { slug = 'custom', presetId = 'design-md' } = {}) {
  const parsed = parseDesignMarkdown(markdown)
  const { colors, fonts } = parsed
  const profile = Object.hasOwn(CURATED_PERSONALITY_PROFILES, slug)
    ? CURATED_PERSONALITY_PROFILES[slug]
    : null

  const rawCanvas =
    pickParsedColor(colors, [
      'canvas',
      'canvas-light',
      'canvas-dark',
      'canvas-night',
      'surface-canvas-dark',
      'surface-canvas-light',
    ]) ?? { r: 1, g: 1, b: 1, a: 1 }

  const isDarkFirst = Boolean(profile?.forceDarkFirst) || relativeLuminance(rawCanvas) < 0.22
  const rawPrimary =
    pickParsedColor(colors, ['primary']) ??
    (isDarkFirst ? { r: 0.96, g: 0.96, b: 0.97, a: 1 } : { r: 0.1, g: 0.1, b: 0.12, a: 1 })
  const rawOnPrimary = pickParsedColor(colors, ['on-primary', 'primary-on'])

  const canvasOk = srgbToOklch(rawCanvas)
  const primaryOk = srgbToOklch(rawPrimary)
  const neutralH = canvasOk.c > 0.002 ? canvasOk.h : primaryOk.c > 0.02 ? primaryOk.h : 260
  const neutralC = clamp(canvasOk.c, 0.002, 0.012)

  const personality = extractStructuralPersonality(parsed, isDarkFirst, profile)
  const baseInfo = { rawCanvas, rawPrimary, rawOnPrimary, neutralH, neutralC }
  const light = synthesizeThemeMode(parsed, false, isDarkFirst, baseInfo, personality, profile)
  const dark = synthesizeThemeMode(parsed, true, isDarkFirst, baseInfo, personality, profile)

  const fontStacks = buildFontStacks(fonts, profile)
  const defaultMode = isDarkFirst ? 'dark' : 'system'

  const compiled = {
    slug,
    name: parsed.name || slug,
    format: parsed.format,
    defaultMode,
    isDarkFirst,
    radius: personality.radius,
    radiusLg: personality.radiusLg,
    elevationHint: personality.elevation,
    personality,
    fonts: fontStacks,
    light,
    dark,
    swatches: {
      light: light.swatch,
      dark: dark.swatch,
    },
    audit: {
      light: light.metrics,
      dark: dark.metrics,
      lightPrimaryOklch: light.primaryOklch,
      darkPrimaryOklch: dark.primaryOklch,
      bgLightnessDelta: Number(Math.abs(light.metrics.bgL - dark.metrics.bgL).toFixed(4)),
    },
  }

  return {
    ...compiled,
    css: emitScopedThemeCss(compiled, presetId, { slug }),
  }
}
