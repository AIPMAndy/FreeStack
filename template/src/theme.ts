export const CURATED_DESIGN_IDS = [
  'vercel',
  'apple',
  'claude',
  'airbnb',
  'supabase',
  'wise',
  'ibm',
  'clickhouse',
  'posthog',
  'resend',
] as const

export const THEME_PRESET_IDS = [
  ...CURATED_DESIGN_IDS,
  'design-md',
  'editorial-paper',
  'freestack',
] as const

export type CuratedDesignId = (typeof CURATED_DESIGN_IDS)[number]
export type ThemePresetId = (typeof THEME_PRESET_IDS)[number]
export type ThemeMode = 'system' | 'light' | 'dark'
export type ThemeArchetype =
  | 'swiss-grid'
  | 'spatial-bento'
  | 'editorial-folio'
  | 'terminal-console'
  | 'architectural-tile'

/**
 * Backward-compatible mapping for historical preset names so existing site.config.json files,
 * D1 records, and browser preferences upgrade cleanly into the zero-purple pure-MIT matrix.
 */
export const LEGACY_PRESET_ALIASES: Readonly<Record<string, ThemePresetId>> = {
  'neutral-craft': 'vercel',
  'cobalt-saas': 'apple',
  'midnight-studio': 'clickhouse',
  'mono-terminal': 'supabase',
  'forest-organic': 'wise',
  'linear.app': 'clickhouse',
  stripe: 'wise',
  notion: 'vercel',
}

export interface SiteThemeConfig {
  preset?: ThemePresetId | string
  designSlug?: string
  mode?: ThemeMode | string
  previewDock?: boolean
}

export interface RuntimeThemeOverrides {
  preset?: string | null
  mode?: string | null
}

export interface ThemeSwatchSet {
  bg: string
  surface: string
  primary: string
  fg: string
  onPrimary: string
}

export interface ThemePresetMeta {
  id: ThemePresetId
  label: string
  labelZh: string
  tagline: string
  taglineZh: string
  category: 'devtools' | 'consumer' | 'saas' | 'fintech' | 'ai' | 'editorial' | 'custom'
  archetype: ThemeArchetype
  signatureMode: 'light' | 'dark'
  defaultMode: ThemeMode
  radius: string
  cardRadius: string
  buttonRadius: string
  headingWeight: number
  signatureTraits: string
  signatureTraitsZh: string
  fontCharacter: 'sans' | 'serif-display' | 'mono-display'
  featured: boolean
  designSlug?: string
  swatches: {
    light: ThemeSwatchSet
    dark: ThemeSwatchSet
  }
}

export const THEME_PRESETS: readonly ThemePresetMeta[] = [
  {
    id: 'vercel',
    label: 'Vercel',
    labelZh: 'Vercel 瑞士网格',
    tagline: 'Swiss monochrome precision with stark ink contrast, 6px controls, and hairline grids',
    taglineZh: '极净瑞士黑白网格、紧致无衬线标题与 1px 精密发丝结构线',
    category: 'devtools',
    archetype: 'swiss-grid',
    signatureMode: 'light',
    defaultMode: 'system',
    radius: '8px',
    cardRadius: '8px',
    buttonRadius: '6px',
    headingWeight: 600,
    signatureTraits: '8px Card · 6px Key · Swiss Grid',
    signatureTraitsZh: '8px 卡片 · 6px 按键 · 瑞士网格',
    fontCharacter: 'sans',
    featured: true,
    designSlug: 'vercel',
    swatches: {
      light: { bg: '#ffffff', surface: '#fafafb', primary: '#171717', fg: '#171717', onPrimary: '#ffffff' },
      dark: { bg: '#0a0a0b', surface: '#141517', primary: '#f0f2f4', fg: '#eff2f6', onPrimary: '#0a0a0b' },
    },
  },
  {
    id: 'apple',
    label: 'Apple',
    labelZh: 'Apple 空间展厅',
    tagline: 'Spatial silver whitespace, 20px floating cards, SF Pro hierarchy, and optical action blue pills',
    taglineZh: '银白空间画布、20px 浮岛大圆角与光学蓝胶囊按钮',
    category: 'consumer',
    archetype: 'spatial-bento',
    signatureMode: 'light',
    defaultMode: 'system',
    radius: '12px',
    cardRadius: '20px',
    buttonRadius: '9999px',
    headingWeight: 600,
    signatureTraits: '20px · Pill CTA · Frosted',
    signatureTraitsZh: '20px 大卡 · 光学胶囊 · 柔影',
    fontCharacter: 'sans',
    featured: true,
    designSlug: 'apple',
    swatches: {
      light: { bg: '#f5f5f7', surface: '#ffffff', primary: '#0071e3', fg: '#1d1d1f', onPrimary: '#ffffff' },
      dark: { bg: '#000000', surface: '#1d1d1f', primary: '#2997ff', fg: '#ffffff', onPrimary: '#00152b' },
    },
  },
  {
    id: 'claude',
    label: 'Claude',
    labelZh: 'Claude 羊皮纸人文',
    tagline: 'Warm ivory parchment surfaces, terracotta primary CTA, and editorial serif display typography',
    taglineZh: '暖象牙羊皮纸三层阶梯、陶土暖红主按钮与书卷衬线标题',
    category: 'ai',
    archetype: 'editorial-folio',
    signatureMode: 'light',
    defaultMode: 'system',
    radius: '10px',
    cardRadius: '14px',
    buttonRadius: '10px',
    headingWeight: 500,
    signatureTraits: '14px · Serif · Warm Paper',
    signatureTraitsZh: '14px 卡片 · 衬线 · 暖羊皮纸',
    fontCharacter: 'serif-display',
    featured: true,
    designSlug: 'claude',
    swatches: {
      light: { bg: '#faf9f5', surface: '#ffffff', primary: '#b85635', fg: '#141413', onPrimary: '#ffffff' },
      dark: { bg: '#181715', surface: '#1f1d1a', primary: '#d97757', fg: '#faf9f5', onPrimary: '#141413' },
    },
  },
  {
    id: 'airbnb',
    label: 'Airbnb',
    labelZh: 'Airbnb 珊瑚亲和',
    tagline: 'Airy warm-white surfaces, coral crimson CTA, friendly 700 headings, and soft ambient elevation',
    taglineZh: '纯净暖白画布、珊瑚暖红主按钮与漫反射空气浮影卡片',
    category: 'consumer',
    archetype: 'spatial-bento',
    signatureMode: 'light',
    defaultMode: 'system',
    radius: '12px',
    cardRadius: '18px',
    buttonRadius: '10px',
    headingWeight: 700,
    signatureTraits: '18px · Coral · Soft Shadow',
    signatureTraitsZh: '18px 浮卡 · 珊瑚红 · 漫反射',
    fontCharacter: 'sans',
    featured: true,
    designSlug: 'airbnb',
    swatches: {
      light: { bg: '#fcfcfc', surface: '#ffffff', primary: '#e00b41', fg: '#222222', onPrimary: '#ffffff' },
      dark: { bg: '#0b0a0a', surface: '#171414', primary: '#e21448', fg: '#ffffff', onPrimary: '#ffffff' },
    },
  },
  {
    id: 'supabase',
    label: 'Supabase',
    labelZh: 'Supabase 翡翠终端',
    tagline: 'Graphite dark-first developer console anchored by high-clarity emerald signals and monospace metrics',
    taglineZh: '深邃石墨暗夜控制台、1px 顶边内高光与翡翠信号绿',
    category: 'devtools',
    archetype: 'terminal-console',
    signatureMode: 'dark',
    defaultMode: 'dark',
    radius: '8px',
    cardRadius: '8px',
    buttonRadius: '6px',
    headingWeight: 600,
    signatureTraits: '8px · Mono · Dark-First',
    signatureTraitsZh: '8px 面板 · 等宽 · 暗夜优先',
    fontCharacter: 'sans',
    featured: true,
    designSlug: 'supabase',
    swatches: {
      light: { bg: '#fcfcfc', surface: '#ffffff', primary: '#10b981', fg: '#171717', onPrimary: '#071510' },
      dark: { bg: '#121212', surface: '#1c1c1c', primary: '#3ecf8e', fg: '#f3f5f4', onPrimary: '#0a1712' },
    },
  },
  {
    id: 'wise',
    label: 'Wise',
    labelZh: 'Wise 北欧金融',
    tagline: 'Nordic sage canvas with crisp white island cards, lime pill CTAs, and heavy 800 display type',
    taglineZh: '淡鼠尾草绿画布托纯白浮岛、青柠胶囊与 800 重磅标题',
    category: 'fintech',
    archetype: 'spatial-bento',
    signatureMode: 'light',
    defaultMode: 'system',
    radius: '12px',
    cardRadius: '20px',
    buttonRadius: '9999px',
    headingWeight: 800,
    signatureTraits: '20px · Bold 800 · Sage Canvas',
    signatureTraitsZh: '20px 浮岛 · 800 粗体 · 鼠尾草底',
    fontCharacter: 'sans',
    featured: true,
    designSlug: 'wise',
    swatches: {
      light: { bg: '#f2f5f0', surface: '#ffffff', primary: '#9fe870', fg: '#0e0f0c', onPrimary: '#163300' },
      dark: { bg: '#0c1609', surface: '#142310', primary: '#9fe870', fg: '#f2f5f0', onPrimary: '#0e1a0a' },
    },
  },
  {
    id: 'ibm',
    label: 'IBM Carbon',
    labelZh: 'IBM 碳素建筑',
    tagline: 'Razor-sharp 0px architectural tiles, signature 300 Light IBM Plex display, and pure cobalt blue',
    taglineZh: '0px 刀锋直角瓷砖秩序、300 轻盈展示体与纯正群青蓝',
    category: 'saas',
    archetype: 'architectural-tile',
    signatureMode: 'light',
    defaultMode: 'system',
    radius: '0px',
    cardRadius: '0px',
    buttonRadius: '0px',
    headingWeight: 300,
    signatureTraits: '0px · Light 300 · Tile',
    signatureTraitsZh: '0px 直角 · 300 轻体 · 建筑瓷砖',
    fontCharacter: 'sans',
    featured: true,
    designSlug: 'ibm',
    swatches: {
      light: { bg: '#ffffff', surface: '#f4f4f4', primary: '#0f62fe', fg: '#161616', onPrimary: '#ffffff' },
      dark: { bg: '#161616', surface: '#262626', primary: '#4589ff', fg: '#f4f4f4', onPrimary: '#0a0f1a' },
    },
  },
  {
    id: 'clickhouse',
    label: 'ClickHouse',
    labelZh: 'ClickHouse 黑金极速',
    tagline: 'Obsidian dark-first performance telemetry with electric gold CTA and tight 700 display headlines',
    taglineZh: '曜石黑高电压工业控制台、电光柠檬黄与 700 紧致标题',
    category: 'devtools',
    archetype: 'terminal-console',
    signatureMode: 'dark',
    defaultMode: 'dark',
    radius: '8px',
    cardRadius: '10px',
    buttonRadius: '6px',
    headingWeight: 700,
    signatureTraits: '10px · Bold 700 · Dark-First',
    signatureTraitsZh: '10px 面板 · 700粗体 · 黑金暗夜',
    fontCharacter: 'sans',
    featured: true,
    designSlug: 'clickhouse',
    swatches: {
      light: { bg: '#fafafa', surface: '#ffffff', primary: '#141414', fg: '#111111', onPrimary: '#faff69' },
      dark: { bg: '#0a0a0a', surface: '#171717', primary: '#faff69', fg: '#f7f7f7', onPrimary: '#0a0a0a' },
    },
  },
  {
    id: 'posthog',
    label: 'PostHog',
    labelZh: 'PostHog 手账工坊',
    tagline: 'Olive-cream field-manual paper, tactile amber buttons with offset shadow, and crisp IBM Plex type',
    taglineZh: '橄榄奶油工程手账纸、工业琥珀实体按压键与清晰描边',
    category: 'saas',
    archetype: 'architectural-tile',
    signatureMode: 'light',
    defaultMode: 'system',
    radius: '6px',
    cardRadius: '6px',
    buttonRadius: '6px',
    headingWeight: 700,
    signatureTraits: '6px · Tactile Shadow · Paper',
    signatureTraitsZh: '6px 手账 · 实体投影 · 奶油纸',
    fontCharacter: 'sans',
    featured: true,
    designSlug: 'posthog',
    swatches: {
      light: { bg: '#eeefe9', surface: '#ffffff', primary: '#f7a501', fg: '#23251d', onPrimary: '#23251d' },
      dark: { bg: '#171912', surface: '#23261d', primary: '#f7a501', fg: '#eeefe9', onPrimary: '#1a1c15' },
    },
  },
  {
    id: 'resend',
    label: 'Resend',
    labelZh: 'Resend 暗黑影院',
    tagline: 'Pure OLED black developer stage pairing oversized editorial serif headlines with luminous white pills',
    taglineZh: 'OLED 纯黑影院舞台、超大时尚衬线标题与极光白胶囊',
    category: 'devtools',
    archetype: 'editorial-folio',
    signatureMode: 'dark',
    defaultMode: 'dark',
    radius: '8px',
    cardRadius: '12px',
    buttonRadius: '9999px',
    headingWeight: 400,
    signatureTraits: '12px · Serif 400 · Dark-First',
    signatureTraitsZh: '12px 舞台 · 衬线 400 · 纯黑优先',
    fontCharacter: 'serif-display',
    featured: true,
    designSlug: 'resend',
    swatches: {
      light: { bg: '#f4f7fb', surface: '#ffffff', primary: '#0e0f12', fg: '#000000', onPrimary: '#ffffff' },
      dark: { bg: '#000000', surface: '#0b0b0e', primary: '#fcfdff', fg: '#fcfdff', onPrimary: '#000000' },
    },
  },
  {
    id: 'design-md',
    label: 'Project DESIGN.md',
    labelZh: '项目根目录 DESIGN.md',
    tagline: 'Custom tokens compiled directly from your repository root DESIGN.md file',
    taglineZh: '直接由项目根目录 DESIGN.md 编译生成的专属设计语言',
    category: 'custom',
    archetype: 'swiss-grid',
    signatureMode: 'light',
    defaultMode: 'system',
    radius: '10px',
    cardRadius: '12px',
    buttonRadius: '8px',
    headingWeight: 600,
    signatureTraits: 'Root DESIGN.md · Compiled',
    signatureTraitsZh: '根目录编译 · 自定义',
    fontCharacter: 'sans',
    featured: false,
    swatches: {
      light: { bg: '#ffffff', surface: '#f7f7f8', primary: '#171717', fg: '#171717', onPrimary: '#ffffff' },
      dark: { bg: '#0c0c0e', surface: '#18181b', primary: '#f4f4f5', fg: '#f4f4f5', onPrimary: '#0c0c0e' },
    },
  },
  {
    id: 'editorial-paper',
    label: 'Editorial Paper',
    labelZh: '宣纸印泥（官方经典）',
    tagline: 'Warm rice-paper canvas with crimson seal accent and editorial serif typography',
    taglineZh: '暖白宣纸底色、印泥深绛点缀与人文衬线经典视觉',
    category: 'editorial',
    archetype: 'editorial-folio',
    signatureMode: 'light',
    defaultMode: 'system',
    radius: '12px',
    cardRadius: '16px',
    buttonRadius: '9999px',
    headingWeight: 500,
    signatureTraits: '16px · Serif · Rice Paper',
    signatureTraitsZh: '16px 宣纸 · 衬线 · 印泥经典',
    fontCharacter: 'serif-display',
    featured: false,
    swatches: {
      light: { bg: '#FAF8F3', surface: '#FFFDF9', primary: '#1D1C1A', fg: '#1D1C1A', onPrimary: '#FAF8F3' },
      dark: { bg: '#141311', surface: '#23211D', primary: '#F2EFE9', fg: '#F2EFE9', onPrimary: '#141311' },
    },
  },
  {
    id: 'freestack',
    label: 'FreeStack Jade',
    labelZh: 'FreeStack 墨青',
    tagline: 'Mist-white canvas, deep jade ink, warm amber seal, and crisp 8px controls — FreeStack’s own signature preset',
    taglineZh: '雾白底面、深墨青主色、暖琥珀印记与利落 8px 按键，FreeStack 自有的默认设计语言',
    category: 'devtools',
    archetype: 'swiss-grid',
    signatureMode: 'light',
    defaultMode: 'system',
    radius: '10px',
    cardRadius: '12px',
    buttonRadius: '8px',
    headingWeight: 600,
    signatureTraits: '10px · Jade Ink · Swiss Precision',
    signatureTraitsZh: '10px 墨青 · 瑞士精度 · 雾白',
    fontCharacter: 'sans',
    featured: true,
    swatches: {
      light: { bg: '#F5F7F4', surface: '#FFFFFF', primary: '#0E5A4A', fg: '#12201B', onPrimary: '#FFFFFF' },
      dark: { bg: '#0B1411', surface: '#121E19', primary: '#5ED3B3', fg: '#E8F1EC', onPrimary: '#07130F' },
    },
  },
] as const

export const FEATURED_THEME_PRESETS: readonly ThemePresetMeta[] = THEME_PRESETS.filter(
  preset => preset.featured,
)

const PRESET_SET = new Set<string>(THEME_PRESET_IDS)
const DARK_DEFAULT_PRESETS = new Set<string>(
  THEME_PRESETS.filter(preset => preset.defaultMode === 'dark').map(preset => preset.id),
)
const MODE_SET = new Set<string>(['system', 'light', 'dark'])

export const THEME_MODE_STORAGE_KEY = 'freestack.theme.mode'
export const THEME_PREVIEW_PRESET_KEY = 'freestack.theme.preview_preset'
export const THEME_PREVIEW_BASE_KEY = 'freestack.theme.preview_base'
export const THEME_PRESET_STORAGE_KEY = THEME_PREVIEW_PRESET_KEY
export const THEME_MODE_COOKIE = 'freestack_theme_mode'
export const THEME_PRESET_COOKIE = 'freestack_theme_preset'
export const THEME_BOOTSTRAP_MARKER = '/*a7s-theme*/'

export function normalizePreset(value: unknown, fallback: ThemePresetId = 'vercel'): ThemePresetId {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (PRESET_SET.has(trimmed)) return trimmed as ThemePresetId
  if (Object.hasOwn(LEGACY_PRESET_ALIASES, trimmed)) {
    return LEGACY_PRESET_ALIASES[trimmed]!
  }
  return fallback
}

export function normalizeMode(value: unknown, fallback: ThemeMode = 'system'): ThemeMode {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return MODE_SET.has(trimmed) ? (trimmed as ThemeMode) : fallback
}

export function isDarkDefaultPreset(preset: string | undefined): boolean {
  if (!preset) return false
  const resolved = normalizePreset(preset, 'vercel')
  return DARK_DEFAULT_PRESETS.has(resolved)
}

export function resolveInitialTheme(
  config: SiteThemeConfig | undefined,
  officialDemo: boolean,
  runtimeOverrides?: RuntimeThemeOverrides,
): {
  preset: ThemePresetId
  mode: ThemeMode
  htmlTheme: 'light' | 'dark' | undefined
  defaultPolarity: 'light' | 'dark'
} {
  if (officialDemo) {
    return { preset: 'editorial-paper', mode: 'system', htmlTheme: undefined, defaultPolarity: 'light' }
  }
  const basePreset = normalizePreset(config?.preset, 'vercel')
  const preset = runtimeOverrides?.preset ? normalizePreset(runtimeOverrides.preset, basePreset) : basePreset
  const presetMeta = THEME_PRESETS.find(item => item.id === preset)
  const baseMode = normalizeMode(config?.mode, presetMeta?.defaultMode ?? 'system')
  const mode = runtimeOverrides?.mode ? normalizeMode(runtimeOverrides.mode, baseMode) : baseMode
  const htmlTheme = mode === 'system' ? undefined : mode
  const defaultPolarity: 'light' | 'dark' =
    htmlTheme ?? (presetMeta?.defaultMode === 'dark' ? 'dark' : 'light')
  return { preset, mode, htmlTheme, defaultPolarity }
}

export function resolveModeForPresetSwitch(
  currentMode: ThemeMode,
  _targetPreset: ThemePresetId,
): ThemeMode {
  // Always preserve the user's explicit polarity choice ('light' | 'dark' | 'system') across preset switches.
  return normalizeMode(currentMode, 'system')
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  const prefix = `${name}=`
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length))
      } catch {
        return null
      }
    }
  }
  return null
}

function writeCookie(name: string, value: string | null) {
  if (typeof document === 'undefined') return
  const store = (
    globalThis as {
      cookieStore?: {
        set?: (options: {
          name: string
          value: string
          path?: string
          sameSite?: string
          expires?: number
        }) => Promise<void>
        delete?: (options: { name: string; path?: string }) => Promise<void>
      }
    }
  ).cookieStore
  if (value === null) {
    if (store?.delete) {
      void store.delete({ name, path: '/' }).catch(() => {})
      return
    }
  } else if (store?.set) {
    void store
      .set({
        name,
        value: encodeURIComponent(value),
        path: '/',
        sameSite: 'lax',
        expires: Date.now() + 31536000 * 1000,
      })
      .catch(() => {})
    return
  }
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : ''
  const payload =
    value === null
      ? `${name}=; Max-Age=0; Path=/; SameSite=Lax${secure}`
      : `${name}=${encodeURIComponent(value)}; Max-Age=31536000; Path=/; SameSite=Lax${secure}`
  // biome-ignore lint/suspicious/noDocumentCookie: Fallback persistence for browsers without Cookie Store API.
  document.cookie = payload
}

export function readStoredThemeMode(fallback: ThemeMode = 'system'): ThemeMode {
  if (typeof window === 'undefined') return fallback
  try {
    const stored = window.localStorage.getItem(THEME_MODE_STORAGE_KEY)
    if (stored) return normalizeMode(stored, fallback)
  } catch {
    // Storage may be blocked in strict privacy contexts.
  }
  const fromCookie = readCookie(THEME_MODE_COOKIE)
  return fromCookie ? normalizeMode(fromCookie, fallback) : fallback
}

export function readStoredThemePreset(fallback: ThemePresetId = 'vercel'): ThemePresetId {
  if (typeof document !== 'undefined' && document.documentElement.dataset.preset) {
    return normalizePreset(document.documentElement.dataset.preset, fallback)
  }
  if (typeof window === 'undefined') return fallback
  try {
    const stored = window.localStorage.getItem(THEME_PREVIEW_PRESET_KEY)
    if (stored) return normalizePreset(stored, fallback)
  } catch {
    // Storage may be blocked in strict privacy contexts.
  }
  return fallback
}

export function clearLocalThemePreview(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(THEME_PREVIEW_PRESET_KEY)
    window.localStorage.removeItem(THEME_PREVIEW_BASE_KEY)
    window.localStorage.removeItem('freestack.theme.preset')
  } catch {
    // Ignore storage failures.
  }
  writeCookie(THEME_PRESET_COOKIE, null)
}

function resolveModeToScheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark'
  return 'light'
}

export function ensureSystemThemeListener(): void {
  if (typeof window === 'undefined' || !window.matchMedia) return
  const w = window as unknown as { __a7sThemeSystemBound?: boolean }
  if (w.__a7sThemeSystemBound) return
  w.__a7sThemeSystemBound = true
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  mq.addEventListener('change', () => {
    const root = document.documentElement
    if (root.dataset.themeMode !== 'system') return
    const next = mq.matches ? 'dark' : 'light'
    if (root.dataset.theme !== next) {
      root.dataset.theme = next
      window.dispatchEvent(new CustomEvent('a7s:theme-changed', { detail: { mode: 'system', scheme: next } }))
    }
  })
}

export function applyThemeMode(mode: ThemeMode) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const normalized = normalizeMode(mode, 'system')
  root.dataset.themeMode = normalized
  root.dataset.theme = resolveModeToScheme(normalized)
  try {
    // Persist explicit 'system' as a real preference so SSR defaults never snap it back.
    window.localStorage.setItem(THEME_MODE_STORAGE_KEY, normalized)
  } catch {
    // Ignore storage failures.
  }
  writeCookie(THEME_MODE_COOKIE, normalized)
  ensureSystemThemeListener()
  window.dispatchEvent(new CustomEvent('a7s:theme-changed', { detail: { mode: normalized, scheme: root.dataset.theme } }))
}

export function applyThemePreset(
  preset: ThemePresetId | string,
  options: { persistPreview?: boolean } = {},
) {
  if (typeof document === 'undefined') return
  const safe = normalizePreset(preset)
  const root = document.documentElement
  const serverBase = root.dataset.serverPreset || root.dataset.preset || 'vercel'
  root.dataset.preset = safe

  if (options.persistPreview) {
    try {
      window.localStorage.setItem(THEME_PREVIEW_PRESET_KEY, safe)
      window.localStorage.setItem(THEME_PREVIEW_BASE_KEY, serverBase)
    } catch {
      // Ignore storage failures.
    }
  } else {
    // Authoritative server/admin update supersedes any stale local preview cache.
    root.dataset.serverPreset = safe
    clearLocalThemePreview()
  }
  window.dispatchEvent(new CustomEvent('a7s:theme-changed', { detail: { preset: safe } }))
}

export function resolveEffectiveColorScheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light'
  const explicit = document.documentElement.dataset.theme
  if (explicit === 'dark' || explicit === 'light') return explicit
  if (isDarkDefaultPreset(document.documentElement.dataset.preset)) return 'dark'
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

/**
 * Synchronous, zero-FOUC inline bootstrap script injected via TanStack Start `head().scripts`.
 *
 * Authority rule (prevents stale browser caches from overriding site-wide D1 theme updates):
 * - Site-wide `preset` is authoritative from SSR/D1 (`p`). A local preview override is honored
 *   ONLY when `preview_base === p` (meaning the server has not switched to a newer site theme).
 * - User color-mode preference (`light`/`dark`) may still override the site's default mode.
 */
export function buildThemeBootstrapScript(
  defaultPreset: ThemePresetId,
  defaultMode: ThemeMode,
  officialDemo: boolean,
): string {
  if (officialDemo) {
    return `${THEME_BOOTSTRAP_MARKER}document.documentElement.dataset.preset='editorial-paper';${THEME_BOOTSTRAP_MARKER}`
  }
  const allowedPresets = JSON.stringify(THEME_PRESET_IDS)
  const legacyAliases = JSON.stringify(LEGACY_PRESET_ALIASES)
  const safePreset = normalizePreset(defaultPreset, 'vercel')
  const safeMode = normalizeMode(defaultMode, 'system')
  return `${THEME_BOOTSTRAP_MARKER}(()=>{var d=document.documentElement,p=${JSON.stringify(safePreset)},m=${JSON.stringify(safeMode)},ok=${allowedPresets},al=${legacyAliases};var ls=function(k){try{return localStorage.getItem(k)}catch(_){return null}};var ck=function(n){try{var s=('; '+document.cookie).split('; '+n+'=');return s.length>1?decodeURIComponent(s.pop().split(';')[0]):''}catch(_){return ''}};d.dataset.serverPreset=p;d.dataset.serverMode=m;var pp=ls(${JSON.stringify(THEME_PREVIEW_PRESET_KEY)}),pb=ls(${JSON.stringify(THEME_PREVIEW_BASE_KEY)});if(pp&&pb===p){if(al[pp])pp=al[pp];if(ok.indexOf(pp)!==-1)p=pp}d.dataset.preset=p;var sm=ls(${JSON.stringify(THEME_MODE_STORAGE_KEY)})||ck(${JSON.stringify(THEME_MODE_COOKIE)})||m;if(sm!=='dark'&&sm!=='light'&&sm!=='system')sm='system';var w=typeof window!=='undefined'?window:null,mq=w&&w.matchMedia?w.matchMedia('(prefers-color-scheme: dark)'):null;var resolve=function(){return sm==='system'?(mq?(mq.matches?'dark':'light'):'light'):sm};d.dataset.themeMode=sm;d.dataset.theme=resolve();if(w&&mq&&!w.__a7sThemeSystemBound){w.__a7sThemeSystemBound=true;mq.addEventListener('change',function(){if(d.dataset.themeMode!=='system')return;var next=mq.matches?'dark':'light';if(d.dataset.theme!==next){d.dataset.theme=next;if(w.dispatchEvent&&typeof CustomEvent!=='undefined')w.dispatchEvent(new CustomEvent('a7s:theme-changed',{detail:{mode:'system',scheme:next}}))}})}})();${THEME_BOOTSTRAP_MARKER}`
}

