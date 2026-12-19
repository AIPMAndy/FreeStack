import { ArrowRight, Check, Film, Image as ImageIcon, Package } from 'lucide-react'
import { useState } from 'react'
import type { Locale } from '../i18n'
import { cn } from '../lib/cn'
import { Link, marketingLinkProps } from '../marketing/links'
import type { MarketingCopy } from '../marketing/types'

const STAGE_LABELS: Record<Locale, { poster: string; film: string; kit: string; kitTitle: string; kitItems: readonly string[] }> = {
  en: {
    poster: 'Poster',
    film: '15s Film',
    kit: 'Launch Kit',
    kitTitle: 'Ready-to-publish launch bundle',
    kitItems: ['4K Launch Poster (PNG)', 'Narrated 15s Product Film (MP4)', 'Studio Voiceover & SRT Captions', 'Localized Announcement Copy'],
  },
  zh: {
    poster: '海报预览',
    film: '15 秒短片',
    kit: '发布素材包',
    kitTitle: '一键导出的完整发布资产包',
    kitItems: ['4K 高清产品主视觉海报 (PNG)', '15 秒配音宣传短片 (MP4)', '播音级人声配音与多语字幕 (SRT)', '多渠道首发宣发文案'],
  },
  ja: {
    poster: 'ポスター',
    film: '15秒動画',
    kit: '素材キット',
    kitTitle: 'すぐに公開できるローンチ素材一式',
    kitItems: ['4K プロダクトポスター (PNG)', '15秒ナレーション付き動画 (MP4)', '音声トラック・SRT 字幕', '多言語ローンチ紹介文'],
  },
  ko: {
    poster: '포스터',
    film: '15초 영상',
    kit: '출시 키트',
    kitTitle: '바로 게시할 수 있는 출시 에셋 패키지',
    kitItems: ['4K 런치 포스터 (PNG)', '15초 내레이션 제품 영상 (MP4)', '보이스오버 및 SRT 자막 파일', '다국어 출시 안내 문구'],
  },
  de: {
    poster: 'Poster',
    film: '15s-Film',
    kit: 'Launch-Paket',
    kitTitle: 'Veröffentlichungsbereites Launch-Paket',
    kitItems: ['4K-Produktposter (PNG)', 'Vertonter 15-Sekunden-Film (MP4)', 'Sprecherstimme & SRT-Untertitel', 'Lokalisierte Ankündigungstexte'],
  },
  fr: {
    poster: 'Affiche',
    film: 'Film 15 s',
    kit: 'Kit de lancement',
    kitTitle: 'Pack de lancement prêt à publier',
    kitItems: ['Affiche produit 4K (PNG)', 'Film narré de 15 secondes (MP4)', 'Voix off et sous-titres SRT', 'Textes d’annonce multilingues'],
  },
  es: {
    poster: 'Cartel',
    film: 'Vídeo 15 s',
    kit: 'Kit de lanzamiento',
    kitTitle: 'Paquete listo para publicar',
    kitItems: ['Cartel de lanzamiento 4K (PNG)', 'Vídeo narrado de 15 segundos (MP4)', 'Locución y subtítulos SRT', 'Textos de anuncio localizados'],
  },
  pt: {
    poster: 'Cartaz',
    film: 'Vídeo 15 s',
    kit: 'Kit de lançamento',
    kitTitle: 'Pacote de lançamento pronto para publicar',
    kitItems: ['Cartaz de produto 4K (PNG)', 'Vídeo narrado de 15 segundos (MP4)', 'Narração e legendas SRT', 'Textos de anúncio em vários idiomas'],
  },
}

function nonBreakingHyphens(text: string): string {
  // Keep compound adjectives (e.g. production-ready) intact across line wraps with U+2011.
  return text.replace(/(?<=[A-Za-z0-9])-(?=[A-Za-z0-9])/g, '\u2011')
}

export function HeroBlock({
  copy,
  locale,
  studioHref,
}: {
  readonly copy: MarketingCopy['hero']
  readonly locale: Locale
  readonly studioHref: string
}) {
  const [stageTab, setStageTab] = useState<'poster' | 'film' | 'kit'>('poster')
  const stage = STAGE_LABELS[locale] ?? STAGE_LABELS.en

  return (
    <section
      className="relative overflow-hidden border-b border-border/60 py-16 sm:py-24"
      style={{
        backgroundImage: 'var(--hero-accent-bg)',
        backgroundSize: 'var(--hero-accent-size)',
      }}
    >
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-3xl text-center">
          <div className="mb-5 inline-flex items-center gap-2 rounded-[var(--radius-pill)] border border-border bg-card/80 px-3.5 py-1 text-xs font-medium tracking-wide text-muted-foreground shadow-xs backdrop-blur-xs">
            <span>{copy.eyebrow}</span>
          </div>

          <h1 className="hyphens-none font-display text-4xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] leading-[var(--heading-line-height)] text-foreground sm:text-5xl lg:text-6xl">
            {nonBreakingHyphens(copy.title)}
          </h1>

          <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg">
            {nonBreakingHyphens(copy.subtitle)}
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <a
              href={studioHref}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-[var(--radius-button)] bg-primary px-6 text-sm font-medium text-primary-foreground shadow-[var(--button-primary-shadow)] transition-opacity hover:opacity-90"
            >
              <span>{copy.primaryCta}</span>
              <ArrowRight className="size-4" aria-hidden="true" />
            </a>
            <Link
              to="/pricing"
              {...marketingLinkProps(locale)}
              className="inline-flex h-11 items-center justify-center rounded-[var(--radius-button)] border border-border bg-card px-6 text-sm font-medium text-foreground transition-colors hover:bg-accent"
            >
              {copy.secondaryCta}
            </Link>
          </div>
        </div>

        {/* Hero Product Stage: interactive 16:9 showcase reusing bundled /sample/* media */}
        <div className="mx-auto mt-12 max-w-4xl sm:mt-16">
          <div
            className="overflow-hidden bg-card text-card-foreground"
            style={{
              borderRadius: 'var(--radius-lg-surface)',
              borderWidth: 'var(--card-border-width)',
              borderStyle: 'solid',
              borderColor: 'var(--card-border-color)',
              boxShadow: 'var(--card-shadow)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-muted/40 px-4 py-2.5">
              <div className="hidden items-center gap-1.5 sm:flex" aria-hidden="true">
                <span className="size-2.5 rounded-full bg-border-strong/70" />
                <span className="size-2.5 rounded-full bg-border-strong/50" />
                <span className="size-2.5 rounded-full bg-border-strong/35" />
              </div>

              <div
                role="tablist"
                aria-label={locale === 'zh' ? '产品展示模式' : 'Product showcase modes'}
                className="inline-flex items-center rounded-[var(--radius-button)] border border-border/80 bg-background/80 p-0.5"
              >
                {(
                  [
                    { id: 'poster', label: stage.poster, icon: ImageIcon },
                    { id: 'film', label: stage.film, icon: Film },
                    { id: 'kit', label: stage.kit, icon: Package },
                  ] as const
                ).map((item, idx, list) => {
                  const Icon = item.icon
                  const active = stageTab === item.id
                  return (
                    <button
                      key={item.id}
                      id={`hero-stage-tab-${item.id}`}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      aria-controls={`hero-stage-panel-${item.id}`}
                      tabIndex={active ? 0 : -1}
                      onClick={() => setStageTab(item.id)}
                      onKeyDown={event => {
                        let nextIdx: number | null = null
                        if (event.key === 'ArrowRight') nextIdx = (idx + 1) % list.length
                        else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + list.length) % list.length
                        else if (event.key === 'Home') nextIdx = 0
                        else if (event.key === 'End') nextIdx = list.length - 1
                        if (nextIdx === null) return
                        event.preventDefault()
                        const nextTab = list[nextIdx]!
                        setStageTab(nextTab.id)
                        document.getElementById(`hero-stage-tab-${nextTab.id}`)?.focus()
                      }}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-[max(0px,calc(var(--radius-button)-2px))] px-3 py-1 text-xs font-medium transition-colors',
                        active
                          ? 'bg-primary text-primary-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <Icon className="size-3.5" aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  )
                })}
              </div>

              <span className="hidden font-mono text-[11px] text-muted-foreground sm:inline">16:9 · HD</span>
            </div>

            <div
              role="tabpanel"
              id={`hero-stage-panel-${stageTab}`}
              aria-labelledby={`hero-stage-tab-${stageTab}`}
              className="relative aspect-video w-full overflow-hidden bg-muted/20"
            >
              {stageTab === 'poster' && (
                <img
                  src="/sample/poster.jpg"
                  alt={stage.poster}
                  loading="eager"
                  decoding="async"
                  className="size-full object-cover"
                />
              )}

              {stageTab === 'film' && (
                <video
                  src="/sample/launch-film.mp4"
                  poster="/sample/poster.jpg"
                  controls
                  playsInline
                  preload="none"
                  className="size-full bg-black object-contain"
                >
                  <track kind="captions" src="/sample/captions.vtt" srcLang="en" label={locale === 'zh' ? '字幕' : 'Captions'} />
                </video>
              )}

              {stageTab === 'kit' && (
                <div className="flex size-full flex-col justify-center bg-gradient-to-br from-card via-background to-muted/40 p-6 sm:p-10">
                  <div className="mx-auto w-full max-w-xl space-y-5">
                    <div className="space-y-1.5">
                      <span className="inline-flex items-center rounded-[var(--radius-badge)] bg-accent px-2.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
                        launch-kit.zip
                      </span>
                      <h2 className="font-display text-xl font-[var(--heading-weight)] tracking-tight text-foreground sm:text-2xl">
                        {stage.kitTitle}
                      </h2>
                    </div>
                    <ul className="grid gap-2.5 sm:grid-cols-2">
                      {stage.kitItems.map(line => (
                        <li
                          key={line}
                          className="flex items-center gap-2.5 rounded-[var(--radius-card)] border border-border/80 bg-card/90 px-3.5 py-3 text-xs font-medium text-foreground shadow-xs sm:text-sm"
                        >
                          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary-ink">
                            <Check className="size-3" aria-hidden="true" />
                          </span>
                          <span>{line}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
