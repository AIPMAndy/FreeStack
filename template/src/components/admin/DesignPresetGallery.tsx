import {
  Check,
  Copy,
  Grid2x2,
  Monitor,
  Moon,
  Search,
  Sparkles,
  Sun,
  Terminal,
} from 'lucide-react'
import { Fragment, useEffect, useMemo, useState } from 'react'
import designCatalog from '../../../scripts/design-catalog.json'
import { cn } from '../../lib/cn'
import {
  applyThemeMode,
  applyThemePreset,
  FEATURED_THEME_PRESETS,
  normalizeMode,
  normalizePreset,
  readStoredThemeMode,
  readStoredThemePreset,
  resolveModeForPresetSwitch,
  THEME_PRESETS,
  type ThemeMode,
  type ThemePresetId,
  type ThemePresetMeta,
  type ThemeSwatchSet,
} from '../../theme'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog'
import { Input } from '../ui/input'

export interface DesignPresetGalleryProps {
  /** Current active preset (controlled by /admin/settings or uncontrolled local preview). */
  value?: ThemePresetId | string
  /** Current color-scheme mode (`system` | `light` | `dark`). */
  mode?: ThemeMode | string
  /** Optional active root DESIGN.md slug from site.config.json (shows a dedicated Project DESIGN.md card). */
  compiledDesignSlug?: string
  /** Whether the runtime config store can persist changes (false shows static/local preview hint). */
  canPersist?: boolean
  /** Saving indicator from parent settings form. */
  saving?: boolean
  /** Optional UI locale (`en` | `zh`); defaults to document language when omitted. */
  locale?: 'en' | 'zh'
  /** Callback fired immediately when the owner picks a preset or mode (for instantSave persistence). */
  onChange?: (next: { preset: ThemePresetId; mode: ThemeMode }) => void | Promise<void>
  className?: string
}

interface CatalogEntry {
  slug: string
  name: string
  category: string
  mode: string
  license: string
  curated: boolean
  purple?: boolean
  summary: string
  swatches: {
    background: string
    surface: string
    primary: string
    foreground: string
  }
}

const CATALOG_ITEMS = designCatalog.items as readonly CatalogEntry[]
const CATALOG_CATEGORY_ZH: Readonly<Record<string, string>> = {"devtools": "开发工具", "consumer": "消费产品", "saas": "SaaS", "ai": "AI 产品", "fintech": "金融科技", "editorial": "编辑出版", "automotive": "汽车出行", "retro": "复古经典", "creative": "创意工具"}

const CATALOG_TOTAL = designCatalog.total

const CATEGORY_LABELS: Readonly<Record<ThemePresetMeta['category'], { en: string; zh: string }>> = {
  devtools: { en: 'DevTools', zh: '开发工具' },
  consumer: { en: 'Consumer', zh: '消费产品' },
  saas: { en: 'SaaS', zh: 'SaaS' },
  fintech: { en: 'Fintech', zh: '金融科技' },
  ai: { en: 'AI', zh: 'AI 产品' },
  editorial: { en: 'Editorial', zh: '编辑出版' },
  custom: { en: 'Custom', zh: '自定义' },
}

const MODE_OPTIONS: readonly { value: ThemeMode; en: string; zh: string; Icon: typeof Monitor }[] = [
  { value: 'system', en: 'System', zh: '跟随系统', Icon: Monitor },
  { value: 'light', en: 'Light', zh: '浅色', Icon: Sun },
  { value: 'dark', en: 'Dark', zh: '深色', Icon: Moon },
]

function cardRadiusValue(preset: ThemePresetMeta): number {
  return Number.parseFloat(preset.cardRadius) || 0
}

const PREVIEW_FONT_FAMILY: Readonly<Record<string, string>> = {
  vercel: 'Geist, Inter, "SF Pro Text", sans-serif',
  apple: '"SF Pro Display", "SF Pro Text", Inter, sans-serif',
  claude: 'Newsreader, Georgia, "Songti SC", serif',
  airbnb: '"Plus Jakarta Sans", Inter, sans-serif',
  supabase: 'Inter, "Helvetica Neue", sans-serif',
  wise: '"Plus Jakarta Sans", Inter, sans-serif',
  ibm: '"IBM Plex Sans", "SF Pro Display", sans-serif',
  clickhouse: 'Inter, "SF Pro Display", sans-serif',
  posthog: '"IBM Plex Sans", "SF Pro Display", sans-serif',
  resend: 'Newsreader, Georgia, "Songti SC", serif',
}

/**
 * Bespoke 136px (16:10) mini-stage renderer with 5 distinct architectural archetypes:
 * 1. swiss-grid (Vercel)
 * 2. spatial-bento (Apple, Airbnb, Wise)
 * 3. editorial-folio (Claude, Resend, Editorial Paper)
 * 4. terminal-console (Supabase, ClickHouse)
 * 5. architectural-tile (IBM Carbon 0px, PostHog Tactile Paper)
 */
function BespokeMiniStageArt({
  preset,
  swatch,
  previewScheme,
}: {
  preset: ThemePresetMeta
  swatch: ThemeSwatchSet
  previewScheme: 'light' | 'dark'
}) {
  const isDark = previewScheme === 'dark'
  const subtleBorder = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.09)'
  const strongBorder = isDark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.18)'
  const mutedFg = isDark ? 'rgba(255,255,255,0.56)' : 'rgba(0,0,0,0.5)'

  const frameClass =
    'relative h-[136px] w-full overflow-hidden transition-transform duration-200 group-hover:scale-[1.01]'

  if (preset.archetype === 'swiss-grid') {
    const gridLine = isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)'
    return (
      <div
        aria-hidden="true"
        className={frameClass}
        style={{
          backgroundColor: swatch.bg,
          backgroundImage: `linear-gradient(to right, ${gridLine} 1px, transparent 1px), linear-gradient(to bottom, ${gridLine} 1px, transparent 1px)`,
          backgroundSize: '18px 18px',
          boxShadow: `inset 0 0 0 1px ${subtleBorder}`,
        }}
      >
        <span
          className="absolute top-1.5 left-2 font-mono text-[9px] leading-none"
          style={{ color: mutedFg }}
        >
          +
        </span>
        <span
          className="absolute right-2 top-1.5 font-mono text-[9px] leading-none"
          style={{ color: mutedFg }}
        >
          +
        </span>
        <div className="flex h-full flex-col items-center justify-center gap-2 px-3 text-center">
          <span
            className="font-mono text-[8px] font-medium tracking-[0.14em] uppercase"
            style={{ color: mutedFg }}
          >
            ▲ PRODUCTION
          </span>
          <div
            className="text-[16px] leading-none font-semibold tracking-[-0.045em]"
            style={{ color: swatch.fg }}
          >
            Ship Fast.
          </div>
          <div className="mt-0.5 flex items-center gap-1.5">
            <span
              className="px-2.5 py-1 text-[9px] font-medium leading-none"
              style={{
                backgroundColor: swatch.primary,
                color: swatch.onPrimary,
                borderRadius: preset.buttonRadius,
              }}
            >
              Deploy
            </span>
            <span
              className="px-2 py-1 text-[9px] font-medium leading-none"
              style={{
                backgroundColor: swatch.surface,
                color: swatch.fg,
                borderRadius: preset.buttonRadius,
                boxShadow: `inset 0 0 0 1px ${strongBorder}`,
              }}
            >
              Docs
            </span>
          </div>
        </div>
      </div>
    )
  }

  if (preset.archetype === 'spatial-bento') {
    const isWise = preset.id === 'wise'
    const isAirbnb = preset.id === 'airbnb'
    const miniCardR = `${Math.min(12, Math.max(3, Math.round(cardRadiusValue(preset) * 0.6)))}px`
    return (
      <div
        aria-hidden="true"
        className={cn(frameClass, 'flex flex-col justify-between p-2.5')}
        style={{
          backgroundColor: swatch.bg,
          boxShadow: `inset 0 0 0 1px ${subtleBorder}`,
        }}
      >
        <div className="grid flex-1 grid-cols-2 gap-2">
          <div
            className="flex flex-col justify-between p-2"
            style={{
              backgroundColor: swatch.surface,
              borderRadius: miniCardR,
              boxShadow: isDark
                ? `inset 0 0 0 1px ${subtleBorder}`
                : isAirbnb
                  ? '0 4px 12px rgba(0,0,0,0.07), inset 0 0 0 1px rgba(0,0,0,0.04)'
                  : '0 2px 8px rgba(0,0,0,0.04), inset 0 0 0 1px rgba(0,0,0,0.04)',
            }}
          >
            <span className="text-[8px] font-medium" style={{ color: mutedFg }}>
              {isWise ? 'GLOBAL' : isAirbnb ? 'STAYS' : 'UPTIME'}
            </span>
            <div
              className="text-[15px] leading-none tabular-nums"
              style={{
                color: swatch.fg,
                fontWeight: preset.headingWeight,
                letterSpacing: isWise ? '-0.04em' : '-0.025em',
              }}
            >
              {isWise ? '€42.8k' : isAirbnb ? '4.96★' : '99.9%'}
            </div>
            <div className="flex items-end gap-0.5 pt-1">
              {[42, 68, 54, 88, 76].map(h => (
                <span
                  key={h}
                  className="w-1.5 rounded-xs"
                  style={{
                    height: `${Math.round(h / 7)}px`,
                    backgroundColor: h > 70 ? swatch.primary : subtleBorder,
                  }}
                />
              ))}
            </div>
          </div>

          <div
            className="flex flex-col justify-between overflow-hidden p-2"
            style={{
              backgroundColor: swatch.surface,
              borderRadius: miniCardR,
              boxShadow: isDark
                ? `inset 0 0 0 1px ${subtleBorder}`
                : isAirbnb
                  ? '0 4px 12px rgba(0,0,0,0.07), inset 0 0 0 1px rgba(0,0,0,0.04)'
                  : '0 2px 8px rgba(0,0,0,0.04), inset 0 0 0 1px rgba(0,0,0,0.04)',
            }}
          >
            <div
              className="h-7 w-full"
              style={{
                borderRadius: `${Math.min(10, Math.max(3, Math.round(cardRadiusValue(preset) * 0.6)))}px`,
                background: `linear-gradient(135deg, ${swatch.primary}, ${swatch.primary}55)`,
              }}
            />
            <div className="space-y-1">
              <div className="h-1.5 w-4/5 rounded-full" style={{ backgroundColor: swatch.fg, opacity: 0.72 }} />
              <div className="h-1.5 w-3/5 rounded-full" style={{ backgroundColor: swatch.fg, opacity: 0.25 }} />
            </div>
          </div>
        </div>

        <div className="mt-2 flex items-center justify-between">
          <span
            className="inline-flex items-center px-2.5 py-1 text-[9px] font-semibold leading-none"
            style={{
              backgroundColor: swatch.primary,
              color: swatch.onPrimary,
              borderRadius: preset.buttonRadius,
            }}
          >
            {isWise ? 'Send now' : isAirbnb ? 'Reserve' : 'Get Started'}
          </span>
          <span className="h-1.5 w-8 rounded-full" style={{ backgroundColor: swatch.fg, opacity: 0.2 }} />
        </div>
      </div>
    )
  }

  if (preset.archetype === 'editorial-folio') {
    const isResend = preset.id === 'resend'
    return (
      <div
        aria-hidden="true"
        className={cn(frameClass, 'flex flex-col justify-between p-3')}
        style={{
          backgroundColor: swatch.bg,
          backgroundImage:
            isResend && isDark
              ? 'radial-gradient(80% 70% at 50% -10%, rgba(255,255,255,0.16), transparent 72%)'
              : undefined,
          boxShadow: `inset 0 0 0 1px ${subtleBorder}`,
        }}
      >
        <div className="flex items-center justify-between">
          <span className="font-mono text-[8px] tracking-widest uppercase" style={{ color: mutedFg }}>
            01 — ESSAY
          </span>
          <span className="h-px flex-1 mx-2" style={{ backgroundColor: subtleBorder }} />
        </div>

        <div className="my-auto py-1">
          <div
            className="text-[17px] leading-[1.08]"
            style={{
              color: swatch.fg,
              fontFamily: 'Newsreader, Georgia, "Songti SC", serif',
              fontWeight: preset.headingWeight,
              letterSpacing: '-0.02em',
            }}
          >
            Craft &amp; <em className="italic">Clarity</em>
          </div>
          <div className="mt-1.5 h-1.5 w-3/4 rounded-full" style={{ backgroundColor: swatch.fg, opacity: 0.22 }} />
        </div>

        <div className="flex items-center gap-2">
          <span
            className="px-2.5 py-1 text-[9px] font-medium leading-none"
            style={{
              backgroundColor: swatch.primary,
              color: swatch.onPrimary,
              borderRadius: preset.buttonRadius,
            }}
          >
            {isResend ? 'Start Building' : 'Read Brief'}
          </span>
          <span className="h-1.5 w-7 rounded-full" style={{ backgroundColor: swatch.fg, opacity: 0.18 }} />
        </div>
      </div>
    )
  }

  if (preset.archetype === 'terminal-console') {
    const isClickHouse = preset.id === 'clickhouse'
    return (
      <div
        aria-hidden="true"
        className={cn(frameClass, 'flex flex-col justify-between p-2.5')}
        style={{
          backgroundColor: swatch.bg,
          boxShadow: `inset 0 0 0 1px ${subtleBorder}`,
        }}
      >
        <div
          className="flex flex-1 flex-col justify-between p-2.5"
          style={{
            backgroundColor: swatch.surface,
            borderRadius: `${Math.min(10, Math.max(3, Math.round(cardRadiusValue(preset) * 0.6)))}px`,
            boxShadow: isDark
              ? `inset 0 1px 0 rgba(255,255,255,0.09), inset 0 0 0 1px ${subtleBorder}`
              : `inset 0 0 0 1px ${subtleBorder}`,
          }}
        >
          <div className="flex items-center justify-between font-mono text-[8px]">
            <span className="inline-flex items-center gap-1" style={{ color: swatch.primary }}>
              <span
                className="inline-block size-1.5 rounded-full"
                style={{ backgroundColor: swatch.primary }}
              />
              READY
            </span>
            <span style={{ color: mutedFg }}>{isClickHouse ? '0.8ms' : '1.4ms'}</span>
          </div>

          <div className="space-y-1 font-mono text-[9px] leading-tight">
            <div style={{ color: swatch.fg }}>
              <span style={{ color: swatch.primary }}>$</span>{' '}
              {isClickHouse ? 'SELECT count() FROM' : 'sql.query("events")'}
            </div>
            <div style={{ color: mutedFg }}>
              {isClickHouse ? '  events GROUP BY 1' : '  -> 200 OK · 12 rows'}
            </div>
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="font-mono text-[8px]" style={{ color: mutedFg }}>
              {isClickHouse ? '4.2M rows/s' : 'edge-db'}
            </span>
            <span
              className="px-2 py-0.5 font-mono text-[8px] font-semibold leading-none"
              style={{
                backgroundColor: swatch.primary,
                color: swatch.onPrimary,
                borderRadius: preset.buttonRadius,
              }}
            >
              RUN
            </span>
          </div>
        </div>
      </div>
    )
  }

  // archetype === 'architectural-tile' (IBM 0px Carbon vs PostHog Tactile Field-Manual)
  const isPosthog = preset.id === 'posthog'
  if (isPosthog) {
    return (
      <div
        aria-hidden="true"
        className={cn(frameClass, 'flex flex-col justify-between p-2.5')}
        style={{
          backgroundColor: swatch.bg,
          boxShadow: `inset 0 0 0 1px ${strongBorder}`,
        }}
      >
        <div
          className="flex flex-1 flex-col justify-between p-2"
          style={{
            backgroundColor: swatch.surface,
            borderRadius: '5px',
            border: `1.5px solid ${strongBorder}`,
            boxShadow: isDark ? '0 2px 0 rgba(0,0,0,0.65)' : '0 2px 0 rgba(35,37,29,0.16)',
          }}
        >
          <div className="flex items-center justify-between">
            <span className="font-mono text-[8px] font-bold uppercase" style={{ color: swatch.fg }}>
              FIELD LOG #09
            </span>
            <span className="size-2 rounded-xs" style={{ backgroundColor: swatch.primary }} />
          </div>
          <div className="text-[13px] font-bold leading-tight tracking-tight" style={{ color: swatch.fg }}>
            Ship &amp; Measure
          </div>
          <div className="flex items-center gap-1.5">
            <span
              className="px-2.5 py-1 text-[9px] font-bold leading-none"
              style={{
                backgroundColor: swatch.primary,
                color: swatch.onPrimary,
                borderRadius: '4px',
                border: `1px solid ${swatch.fg}`,
                boxShadow: `0 2px 0 ${swatch.fg}`,
              }}
            >
              Inspect
            </span>
          </div>
        </div>
      </div>
    )
  }

  // IBM Carbon 0px Bauhaus Architectural Tiles
  return (
    <div
      aria-hidden="true"
      className={cn(frameClass, 'grid grid-cols-2 grid-rows-2 rounded-none')}
      style={{
        backgroundColor: swatch.bg,
        borderRadius: '0px',
        boxShadow: `inset 0 0 0 1px ${strongBorder}`,
      }}
    >
      <div
        className="flex flex-col justify-between p-2"
        style={{ backgroundColor: swatch.surface, borderRight: `1px solid ${subtleBorder}`, borderBottom: `1px solid ${subtleBorder}` }}
      >
        <span className="font-mono text-[8px]" style={{ color: mutedFg }}>
          GRID 01
        </span>
        <span className="text-[18px] leading-none font-light tracking-tight" style={{ color: swatch.fg }}>
          01
        </span>
      </div>
      <div
        className="flex flex-col justify-end p-2"
        style={{ backgroundColor: swatch.bg, borderBottom: `1px solid ${subtleBorder}` }}
      >
        <div className="h-1 w-4/5" style={{ backgroundColor: swatch.fg, opacity: 0.75 }} />
        <div className="mt-1 h-1 w-3/5" style={{ backgroundColor: swatch.fg, opacity: 0.25 }} />
      </div>
      <div
        className="flex items-end p-2"
        style={{ backgroundColor: swatch.bg, borderRight: `1px solid ${subtleBorder}` }}
      >
        <span className="font-mono text-[8px] tracking-wider uppercase" style={{ color: mutedFg }}>
          0PX · LIGHT
        </span>
      </div>
      <div
        className="flex items-end justify-between p-2"
        style={{ backgroundColor: swatch.primary, color: swatch.onPrimary }}
      >
        <span className="text-[9px] font-medium leading-none">Action</span>
        <span className="text-[11px] leading-none">→</span>
      </div>
    </div>
  )
}

function BespokeMiniStage({
  preset,
  swatch,
  previewScheme,
}: {
  preset: ThemePresetMeta
  swatch: ThemeSwatchSet
  previewScheme: 'light' | 'dark'
}) {
  const frameRadius = `${preset.id === 'ibm' ? 0 : Math.max(2, Math.round(cardRadiusValue(preset) * 0.45))}px`
  const previewFontFamily = PREVIEW_FONT_FAMILY[preset.id] ?? 'Inter, sans-serif'
  return (
    <div
      className="overflow-hidden rounded-none transition-transform duration-200 group-hover:scale-[1.01]"
      style={{ borderRadius: frameRadius, fontFamily: previewFontFamily }}
    >
      <BespokeMiniStageArt preset={preset} swatch={swatch} previewScheme={previewScheme} />
    </div>
  )
}

export function DesignPresetGallery({
  value,
  mode,
  compiledDesignSlug,
  canPersist = true,
  saving = false,
  locale,
  onChange,
  className,
}: DesignPresetGalleryProps) {
  const [internalPreset, setInternalPreset] = useState<ThemePresetId>(() =>
    value ? normalizePreset(value) : 'vercel',
  )
  const [internalMode, setInternalMode] = useState<ThemeMode>(() =>
    mode ? normalizeMode(mode) : 'system',
  )
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null)
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [catalogSearch, setCatalogSearch] = useState('')
  const [catalogCategory, setCatalogCategory] = useState('all')
  const [hidePurpleCatalog, setHidePurpleCatalog] = useState(true)
  const [detectedZh, setDetectedZh] = useState(false)
  const [liveMode, setLiveMode] = useState<ThemeMode | null>(null)

  const activePreset = value ? normalizePreset(value) : internalPreset
  const activeMode = liveMode ?? (mode ? normalizeMode(mode) : internalMode)
  useEffect(() => {
    if (mode) setLiveMode(normalizeMode(mode))
  }, [mode])
  const isZh = locale ? locale === 'zh' : detectedZh

  useEffect(() => {
    if (typeof document !== 'undefined') {
      setDetectedZh(document.documentElement.lang.toLowerCase().startsWith('zh'))
    }
  }, [])

  useEffect(() => {
    if (!value) setInternalPreset(readStoredThemePreset('vercel'))
    if (!mode) setInternalMode(readStoredThemeMode('system'))
    const sync = () => {
      if (typeof document !== 'undefined' && document.documentElement.dataset.themeMode) {
        setLiveMode(normalizeMode(document.documentElement.dataset.themeMode))
      }
    }
    sync()
    window.addEventListener('a7s:theme-changed', sync)
    return () => {
      window.removeEventListener('a7s:theme-changed', sync)
    }
  }, [value, mode])

  const activeMeta = useMemo(
    () => THEME_PRESETS.find(item => item.id === activePreset) ?? null,
    [activePreset],
  )
  const editorialMeta = useMemo(
    () => THEME_PRESETS.find(item => item.id === 'editorial-paper') ?? null,
    [],
  )

  const cliCommand = useMemo(() => {
    if (activePreset === 'design-md') {
      return compiledDesignSlug ? `pnpm design:use ${compiledDesignSlug}` : 'pnpm design:compile'
    }
    if (activePreset === 'editorial-paper') {
      return 'pnpm design:use -- --list'
    }
    return `pnpm design:use ${activeMeta?.designSlug ?? activePreset}`
  }, [activeMeta, activePreset, compiledDesignSlug])

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase()
    return CATALOG_ITEMS.filter(item => {
      if (catalogCategory !== 'all' && item.category !== catalogCategory) return false
      if (hidePurpleCatalog && item.purple) return false
      if (!q) return true
      return (
        item.slug.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      )
    })
  }, [catalogCategory, catalogSearch, hidePurpleCatalog])

  function handlePresetSelect(nextPreset: ThemePresetId) {
    if (saving) return
    const previousPreset = activePreset
    const previousMode = activeMode
    const nextMode = resolveModeForPresetSwitch(activeMode, nextPreset)
    setInternalPreset(nextPreset)
    setLiveMode(nextMode)
    applyThemePreset(nextPreset, { persistPreview: !canPersist })
    applyThemeMode(nextMode)
    void Promise.resolve(onChange?.({ preset: nextPreset, mode: nextMode })).catch(() => {
      // Persist rejected: roll back both DOM theme attributes and local preview selection.
      setInternalPreset(previousPreset)
      setLiveMode(previousMode)
      applyThemePreset(previousPreset, { persistPreview: !canPersist })
      applyThemeMode(previousMode)
    })
  }

  function handleModeSelect(nextMode: ThemeMode) {
    if (saving) return
    const previousMode = activeMode
    setInternalMode(nextMode)
    setLiveMode(nextMode)
    applyThemeMode(nextMode)
    void Promise.resolve(onChange?.({ preset: activePreset, mode: nextMode })).catch(() => {
      setLiveMode(previousMode)
      applyThemeMode(previousMode)
    })
  }

  async function handleCopyCommand(cmd: string) {
    try {
      await navigator.clipboard?.writeText(cmd)
      setCopiedCmd(cmd)
      window.setTimeout(() => setCopiedCmd(prev => (prev === cmd ? null : prev)), 2000)
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  }

  const activeTitle =
    activePreset === 'design-md'
      ? isZh
        ? `项目根目录 DESIGN.md${compiledDesignSlug ? `（${compiledDesignSlug}）` : ''}`
        : `Project DESIGN.md${compiledDesignSlug ? ` (${compiledDesignSlug})` : ''}`
      : isZh
        ? (activeMeta?.labelZh ?? activePreset)
        : (activeMeta?.label ?? activePreset)

  return (
    <section
      aria-label={isZh ? '设计语言画廊' : 'Design system appearance gallery'}
      className={cn('space-y-5', className)}
    >
      {/* Top Toolbar: Active Design Summary + Segmented System/Light/Dark Switch */}
      <div className="flex flex-col gap-4 rounded-[var(--radius-card)] bg-card p-4 border-[length:var(--card-border-width)] border-[var(--card-border-color)] [box-shadow:var(--card-shadow)] sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-sm font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground">
              {activeTitle}
            </h3>
            <Badge variant={saving ? 'warning' : canPersist ? 'success' : 'secondary'}>
              {saving
                ? isZh
                  ? '保存中…'
                  : 'Saving…'
                : canPersist
                  ? isZh
                    ? '实时生效并持久化'
                    : 'Live Instant Save'
                  : isZh
                    ? '本地即时预览'
                    : 'Local Preview'}
            </Badge>
            <Badge variant="outline" className="font-mono text-[11px]">
              {isZh ? '10 套纯 MIT · 零紫色' : '10 Pure MIT · Zero Purple'}
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {canPersist
              ? isZh
                ? '点击任意设计语言即可同步切换全站配色、圆角几何、字体字重与表面材质，并即时持久化到服务端。'
                : 'Click any curated DESIGN.md language to switch palette, geometry, typography weight, and surface elevation site-wide.'
              : isZh
                ? '点击任意设计语言立即本地预览；绑定 D1 或运行下方 CLI 命令即可全站锁定。'
                : 'Click any curated DESIGN.md language to preview locally. Connect D1 or run the CLI command below to lock site-wide.'}
          </p>
        </div>

        <fieldset
          aria-label={isZh ? '色彩模式' : 'Color mode'}
          className="m-0 inline-flex shrink-0 items-center gap-1 self-start rounded-[var(--radius-input)] border-0 bg-muted p-1 ring-1 ring-foreground/8 sm:self-auto"
        >
          {MODE_OPTIONS.map(({ value: optValue, en, zh, Icon }) => {
            const selected = activeMode === optValue
            return (
              <button
                key={optValue}
                type="button"
                aria-pressed={selected}
                disabled={saving}
                onClick={() => handleModeSelect(optValue)}
                className={cn(
                  'inline-flex min-h-8 items-center gap-1.5 rounded-[max(0px,calc(var(--radius-input)-2px))] px-2.5 text-xs font-medium transition-colors max-sm:min-h-11',
                  selected
                    ? 'bg-card text-foreground shadow-2xs ring-1 ring-foreground/10'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Icon aria-hidden="true" className="size-3.5" />
                <span>{isZh ? zh : en}</span>
              </button>
            )
          })}
        </fieldset>
      </div>

      {/* Optional Project Root DESIGN.md Banner Card */}
      {(compiledDesignSlug || activePreset === 'design-md') && (
        <button
          type="button"
          aria-pressed={activePreset === 'design-md'}
          disabled={saving}
          onClick={() => handlePresetSelect('design-md')}
          className={cn(
            'flex w-full items-center justify-between gap-4 rounded-[var(--radius-card)] bg-card px-4 py-3.5 text-left transition-all max-sm:min-h-11',
            activePreset === 'design-md'
              ? 'ring-2 ring-ring shadow-xs'
              : 'ring-1 ring-foreground/10 hover:ring-foreground/25',
          )}
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-button)] bg-primary text-primary-foreground">
              <Sparkles aria-hidden="true" className="size-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-foreground">
                  {isZh ? '项目根目录 DESIGN.md' : 'Repository DESIGN.md'}
                </span>
                {compiledDesignSlug && (
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {compiledDesignSlug}
                  </Badge>
                )}
              </div>
              <p className="truncate text-xs text-muted-foreground">
                {isZh
                  ? '直接由根目录 DESIGN.md 编译至 src/styles/design-tokens.css'
                  : 'Compiled directly from root DESIGN.md into src/styles/design-tokens.css'}
              </p>
            </div>
          </div>
          {activePreset === 'design-md' && (
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Check aria-hidden="true" className="size-3.5" />
            </span>
          )}
        </button>
      )}

      {/* 10 Curated Zero-Purple Pure-MIT DESIGN.md Gallery (5x2 Desktop · 2x5 Tablet · 1x10 Mobile) */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {FEATURED_THEME_PRESETS.map(preset => {
          const isSelected = activePreset === preset.id
          const previewScheme: 'light' | 'dark' =
            activeMode === 'light' || activeMode === 'dark'
              ? activeMode
              : preset.signatureMode
          const swatch = preset.swatches[previewScheme]
          const categoryLabel = isZh
            ? CATEGORY_LABELS[preset.category].zh
            : CATEGORY_LABELS[preset.category].en
          const nicknameZh = preset.labelZh.split(' ').slice(1).join(' ')
          const traits = (isZh ? preset.signatureTraitsZh : preset.signatureTraits).split(' · ')

          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={isSelected}
              disabled={saving}
              onClick={() => handlePresetSelect(preset.id)}
              className={cn(
                'group relative flex flex-col gap-2.5 rounded-[var(--radius-card)] bg-card p-2.5 text-left transition-all duration-150 disabled:opacity-65',
                'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                isSelected
                  ? 'ring-2 ring-ring shadow-sm'
                  : 'ring-1 ring-foreground/10 hover:ring-foreground/25 hover:shadow-xs',
              )}
            >
              <BespokeMiniStage preset={preset} swatch={swatch} previewScheme={previewScheme} />

              <div className="flex min-w-0 flex-1 flex-col gap-1.5 px-0.5 pb-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-sm font-semibold leading-snug tracking-tight text-foreground">
                    {preset.label}
                  </span>
                  {isSelected ? (
                    <span
                      aria-hidden="true"
                      className="inline-flex size-4.5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
                    >
                      <Check className="size-3" />
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 rounded-[var(--radius-badge)] bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {categoryLabel}
                    </span>
                    {isZh && nicknameZh ? (
                      <span className="truncate text-[11px] text-muted-foreground">{nicknameZh}</span>
                    ) : null}
                  </div>
                  <span
                    className="flex shrink-0 items-center gap-1"
                    title={isZh ? '同时支持浅色与深色' : 'Light and dark modes included'}
                  >
                    <span
                      aria-hidden="true"
                      className="size-2.5 rounded-full ring-1 ring-foreground/20"
                      style={{ backgroundColor: preset.swatches.light.bg }}
                    />
                    <span
                      aria-hidden="true"
                      className="size-2.5 rounded-full ring-1 ring-foreground/20"
                      style={{ backgroundColor: preset.swatches.dark.bg }}
                    />
                  </span>
                </div>

                <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                  {isZh ? preset.taglineZh : preset.tagline}
                </p>

                <div className="mt-auto flex flex-wrap items-center gap-x-1.5 gap-y-0.5 pt-1 font-mono text-[10px] leading-snug text-muted-foreground">
                  {traits.map((seg, i) => (
                    <Fragment key={seg}>
                      <span className="whitespace-nowrap">{seg}</span>
                      {i < traits.length - 1 ? (
                        <span aria-hidden="true" className="text-muted-foreground/45">·</span>
                      ) : null}
                    </Fragment>
                  ))}
                </div>
              </div>
            </button>
          )
        })}
      </div>

      {/* Optional Classic Editorial Paper Preset Strip + 82 Pure-MIT Catalog Drawer + CLI Sync Bar */}
      <div className="flex flex-col gap-3 rounded-[var(--radius-card)] bg-muted/55 px-4 py-3 ring-1 ring-foreground/8">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-2.5 text-xs text-muted-foreground">
            <Terminal aria-hidden="true" className="size-4 shrink-0 text-foreground" />
            <span className="leading-relaxed">
              {isZh
                ? `同步完整 9 章 DESIGN.md 给 Coding Agent，或浏览全部 ${CATALOG_TOTAL} 套纯 MIT 系统：`
                : `Sync full DESIGN.md for coding agents, or browse all ${CATALOG_TOTAL} pure-MIT systems:`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs"
              onClick={() => setCatalogOpen(true)}
            >
              <Grid2x2 className="size-3.5" aria-hidden="true" />
              {isZh ? `浏览全部 ${CATALOG_TOTAL} 套纯 MIT` : `Browse All ${CATALOG_TOTAL} MIT`}
            </Button>

            <button
              type="button"
              aria-label={copiedCmd === cliCommand ? `Copied ${cliCommand}` : `Copy command ${cliCommand}`}
              onClick={() => void handleCopyCommand(cliCommand)}
              className="inline-flex min-h-8 shrink-0 items-center justify-between gap-2 rounded-[var(--radius-button)] bg-card px-3 py-1 font-mono text-xs text-foreground ring-1 ring-foreground/12 transition-colors hover:bg-accent max-sm:min-h-11"
            >
              <span className="truncate">{cliCommand}</span>
              {copiedCmd === cliCommand ? (
                <Check aria-hidden="true" className="size-3.5 shrink-0 text-success-ink" />
              ) : (
                <Copy aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              )}
            </button>
          </div>
        </div>

        {editorialMeta ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block size-3.5 rounded-full ring-1 ring-black/15"
                style={{ background: 'linear-gradient(135deg, #FAF8F3 50%, #8F2429 50%)' }}
              />
              <span>
                {isZh
                  ? '偏好东方暖白宣纸与印泥红书卷风？可按需切换官方经典预设。'
                  : 'Prefer warm rice paper with crimson seal serif styling?'}
              </span>
            </div>
            <button
              type="button"
              aria-pressed={activePreset === 'editorial-paper'}
              disabled={saving}
              onClick={() => handlePresetSelect('editorial-paper')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-[var(--radius-button)] px-2.5 py-1 text-xs font-medium transition-colors',
                activePreset === 'editorial-paper'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-card text-foreground ring-1 ring-foreground/12 hover:bg-accent',
              )}
            >
              {activePreset === 'editorial-paper' ? <Check className="size-3" aria-hidden="true" /> : null}
              {isZh ? '宣纸印泥经典' : 'Editorial Paper'}
            </button>
          </div>
        ) : null}

        <span className="sr-only" aria-live="polite">
          {copiedCmd ? `Copied ${copiedCmd} to clipboard` : ''}
        </span>
      </div>

      {/* 82 Pure-MIT Design System Quick-Lookup Drawer */}
      <Dialog open={catalogOpen} onOpenChange={setCatalogOpen}>
        <DialogContent className="flex max-h-[88dvh] w-[min(54rem,calc(100%-2rem))] flex-col overflow-hidden p-0">
          <div className="shrink-0 border-b border-border/80 px-6 py-4">
            <DialogHeader>
              <DialogTitle>
                {isZh
                  ? `纯 MIT DESIGN.md 目录（显示 ${filteredCatalog.length} / ${CATALOG_TOTAL} 套）`
                  : `Pure-MIT DESIGN.md Catalog (${filteredCatalog.length} / ${CATALOG_TOTAL} Shown)`}
              </DialogTitle>
              <DialogDescription>
                {isZh
                  ? '100% 纯 MIT 零再分发风险目录。点击任意系统一键复制 CLI 命令交给 Coding Agent 应用。'
                  : '100% pure-MIT catalog. Click any system to copy its CLI install command for your project.'}
              </DialogDescription>
            </DialogHeader>

            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  value={catalogSearch}
                  onChange={e => setCatalogSearch(e.target.value)}
                  placeholder={isZh ? '搜索品牌风格、赛道或关键词…' : 'Search slug, category, or mood…'}
                  className="pl-8"
                />
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 rounded-[var(--radius-input)] bg-muted/70 px-3 py-2 text-xs font-medium text-foreground ring-1 ring-foreground/8">
                <input
                  type="checkbox"
                  checked={hidePurpleCatalog}
                  onChange={e => setHidePurpleCatalog(e.target.checked)}
                  className="size-3.5 accent-primary"
                />
                <span>{isZh ? '仅显示零紫色' : 'Zero-purple only'}</span>
              </label>
            </div>

            <div className="mt-2.5 flex flex-nowrap gap-1.5 overflow-x-auto pb-1 sm:flex-wrap">
              {['all', ...designCatalog.categories].map(cat => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCatalogCategory(cat)}
                  className={cn(
                    'shrink-0 rounded-[var(--radius-badge)] px-2.5 py-1 text-[11px] font-medium transition-colors',
                    catalogCategory === cat
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted/70 text-muted-foreground hover:text-foreground',
                  )}
                >
                  {cat === 'all' ? (isZh ? '全部' : 'All') : isZh ? (CATALOG_CATEGORY_ZH[cat] ?? cat) : cat}
                </button>
              ))}
            </div>
          </div>

          <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-2.5 overflow-y-auto p-5 sm:grid-cols-2 lg:grid-cols-3">
            {filteredCatalog.map(item => {
              const cmd = `pnpm design:use ${item.slug}`
              const copied = copiedCmd === cmd
              return (
                <button
                  key={item.slug}
                  type="button"
                  onClick={() => void handleCopyCommand(cmd)}
                  className="flex flex-col gap-2 rounded-[var(--radius-card)] bg-card p-3 text-left ring-1 ring-foreground/10 transition-all hover:ring-foreground/25"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full ring-1 ring-black/15"
                        style={{ backgroundColor: item.swatches.background }}
                      >
                        <span
                          className="size-2.5 rounded-full"
                          style={{ backgroundColor: item.swatches.primary }}
                        />
                      </span>
                      <span className="truncate text-xs font-semibold text-foreground">{item.name}</span>
                    </div>
                    <Badge variant={item.curated ? 'success' : 'secondary'} className="text-[10px]">
                      {item.curated ? (isZh ? '内置' : 'Built-in') : item.mode}
                    </Badge>
                  </div>
                  <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                    {item.summary}
                  </p>
                  <div className="mt-auto flex items-center justify-between gap-2 pt-1 font-mono text-[10px] text-muted-foreground">
                    <span className="truncate">{cmd}</span>
                    {copied ? (
                      <Check className="size-3 shrink-0 text-success-ink" aria-hidden="true" />
                    ) : (
                      <Copy className="size-3 shrink-0" aria-hidden="true" />
                    )}
                  </div>
                </button>
              )
            })}
            {filteredCatalog.length === 0 ? (
              <p className="col-span-full py-8 text-center text-xs text-muted-foreground">
                {isZh ? '没有匹配的纯 MIT 设计系统。' : 'No matching pure-MIT systems found.'}
              </p>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  )
}
