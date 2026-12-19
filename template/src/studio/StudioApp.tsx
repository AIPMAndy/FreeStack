import { useEffect, useRef, useState, type FormEvent } from 'react'
import { recordDownload, recordSample, startAnalytics } from '../analytics'
import { assets, modes, type Asset, type StudioConfig, type StudioMode, type StudioResult } from '../catalog'
import { installed } from '../features'
import { translations, type Locale, type Messages } from '../i18n'
import { MediaStudio } from '../media/MediaStudio'
import { ownerCopy } from '../media/owner-copy'
import { labels as liveCopy } from './liveWords'
import { publicLocale, switchPublicLocale } from '../locale-paths'
import { initialLocale, supportedLanguage } from './locale'
import { Preview } from './Preview'
import { officialDemo, officialLaunchLink } from './site'
import { Brand, Dialog, Icon, ImportBrief, Language } from './ui'
import { StartLinks, Wish } from './Wish'
import { growth, ownerLogin, words } from './words'

const available = modes.filter(installed)
const tabKey = { 'launch-assistant': 'workspace', image: 'image', video: 'video', tts: 'voice', 'agent-api': 'agent' } as const
const assetKeys = { bundle: 'bundle', copy: 'copy', image: 'image', voice: 'voice', captions: 'captions', film: 'film', clean: 'clean' } as const

const STUDIO_NAV_LABELS: Record<Locale, { landing: string; pricing: string }> = {
  en: { landing: 'Overview', pricing: 'Pricing' },
  zh: { landing: '产品概览', pricing: '定价方案' },
  ja: { landing: '概要', pricing: '料金' },
  ko: { landing: '개요', pricing: '가격' },
  de: { landing: 'Übersicht', pricing: 'Preise' },
  fr: { landing: 'Présentation', pricing: 'Tarifs' },
  es: { landing: 'Resumen', pricing: 'Precios' },
  pt: { landing: 'Visão geral', pricing: 'Preços' },
}

const IDEA_FIRST: Record<Locale, { tag: string; title: string }> = {
  en: { tag: 'Focus App', title: 'Focal Arc Timer' },
  zh: { tag: '效率应用', title: 'Focal Arc 专注计时器' },
  ja: { tag: '集中アプリ', title: 'Focal Arc タイマー' },
  ko: { tag: '집중 앱', title: 'Focal Arc 타이머' },
  de: { tag: 'Fokus-App', title: 'Focal Arc Timer' },
  fr: { tag: 'App de focus', title: 'Minuteur Focal Arc' },
  es: { tag: 'App de enfoque', title: 'Temporizador Focal Arc' },
  pt: { tag: 'App de foco', title: 'Temporizador Focal Arc' },
}

const IDEA_EXTRAS: Record<Locale, { tag: string; title: string; prompt: string }[]> = {
  en: [
    { tag: 'Hardware', title: 'Luma Desk Lamp', prompt: 'Luma is a minimal desk lamp that gently mirrors natural daylight throughout your workday.' },
    { tag: 'SaaS Tool', title: 'Pulse Weekly Digest', prompt: 'Pulse turns scattered commits and meeting notes into a crisp two-minute weekly team brief.' },
  ],
  zh: [
    { tag: '硬件新品', title: 'Luma 智能台灯', prompt: 'Luma 是一盏能随自然日光自动调节色温与亮度的极简桌面台灯，守护全天候阅读舒适感。' },
    { tag: 'SaaS 工具', title: 'Pulse 团队周报助手', prompt: 'Pulse 将分散的提交记录与会议纪要自动浓缩为 2 分钟团队周报，让异步协作清晰有序。' },
  ],
  ja: [
    { tag: 'ハードウェア', title: 'Luma デスクライト', prompt: 'Luma は自然光の変化に合わせて色温度と明るさを調整する、ミニマルな卓上ライトです。' },
    { tag: 'SaaS ツール', title: 'Pulse 週次レポート', prompt: 'Pulse は散らばったコミット記録と議事録を、2 分で読める週次レポートにまとめます。' },
  ],
  ko: [
    { tag: '하드웨어', title: 'Luma 데스크 램프', prompt: 'Luma는 하루 종일 자연광의 색온도와 밝기를 따라가는 미니멀한 탁상 조명입니다.' },
    { tag: 'SaaS 도구', title: 'Pulse 주간 보고서', prompt: 'Pulse는 흩어진 커밋과 회의록을 2분 분량의 팀 주간 보고서로 정리해 줍니다.' },
  ],
  de: [
    { tag: 'Hardware', title: 'Luma Schreibtischlampe', prompt: 'Luma ist eine minimalistische Tischlampe, die Tageslichtfarbe und Helligkeit sanft im Tagesverlauf anpasst.' },
    { tag: 'SaaS-Tool', title: 'Pulse Wochenbericht', prompt: 'Pulse fasst verstreute Commits und Meetingnotizen zu einem klaren, zweiminütigen Team-Wochenbericht zusammen.' },
  ],
  fr: [
    { tag: 'Matériel', title: 'Lampe de bureau Luma', prompt: 'Luma est une lampe minimaliste qui ajuste doucement la couleur et l’intensité de la lumière au rythme du jour.' },
    { tag: 'Outil SaaS', title: 'Synthèse Pulse', prompt: 'Pulse transforme les commits et notes de réunion dispersés en un rapport hebdomadaire clair de deux minutes.' },
  ],
  es: [
    { tag: 'Hardware', title: 'Lámpara de escritorio Luma', prompt: 'Luma es una lámpara minimalista que adapta suavemente la temperatura y el brillo de la luz a la luz natural del día.' },
    { tag: 'Herramienta SaaS', title: 'Resumen Pulse', prompt: 'Pulse convierte commits dispersos y notas de reunión en un resumen semanal claro de dos minutos.' },
  ],
  pt: [
    { tag: 'Hardware', title: 'Candeeiro de secretária Luma', prompt: 'Luma é um candeeiro minimalista que acompanha suavemente a cor e o brilho da luz natural ao longo do dia.' },
    { tag: 'Ferramenta SaaS', title: 'Resumo semanal Pulse', prompt: 'O Pulse transforma commits dispersos e notas de reunião num resumo semanal claro de dois minutos.' },
  ],
}

async function readConfig() {
  const response = await fetch('/api/config')
  if (!response.ok) throw new Error('Config unavailable')
  return response.json() as Promise<StudioConfig>
}

export function StudioApp() {
  const [interactive, setInteractive] = useState(false)
  const [growthRequested, setGrowthRequested] = useState(false)
  const [studio, setStudio] = useState(!officialDemo)
  const [collapsed, setCollapsed] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [recent, setRecent] = useState<{ result: StudioResult; kind: StudioMode; intro: string }[]>([])
  const [showSample, setShowSample] = useState(false)
  const [locale, setLocale] = useState<Locale>(initialLocale)
  const [kind, setKind] = useState<StudioMode>(available[0] ?? 'launch-assistant')
  const [intro, setIntro] = useState('')
  const [code, setCode] = useState('')
  const [config, setConfig] = useState<StudioConfig | null>(null)
  const [current, setCurrent] = useState<StudioResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState<Asset | null>(null)
  const [error, setError] = useState<keyof Messages | null>(null)
  const [status, setStatus] = useState<keyof Messages | null>(null)
  const [exportStatus, setExportStatus] = useState<'downloaded' | 'downloadError' | 'downloadCanceled' | null>(null)
  const [skipAnalytics, setSkipAnalytics] = useState(false)
  const reported = useRef(new Set<string>())
  const reportedSamples = useRef(new Set<string>())
  const generating = useRef(false)
  const downloadInFlight = useRef<AbortController | null>(null)
  const text = translations[locale]
  const introInput = useRef<HTMLTextAreaElement>(null)
  const ui = words[locale]
  const hasLive = Boolean(!officialDemo && config?.media?.requested)
  const ownerMedia = config?.media?.ownerFirstRun === true
  const live = hasLive && !showSample && (!ownerMedia || kind === 'launch-assistant')
  const locked = Boolean(busy || exporting)
  // Demo sample preview is open on non-protected sites; the access code only gates TEST_PROTECTION sites.
  const allowTools = Boolean(config && (
    (!config.protected && !officialDemo) ||
    (config.signedIn && (!officialDemo ||
      (config.protected && config.access === 'code' && config.mode === 'demo' && !config.media?.requested)))
  ))
  const growthAvailable = officialLaunchLink && installed('a7s')
  const home = officialDemo && !(studio && allowTools)
  const resultArea = useRef<HTMLElement>(null)
  const configRequest = useRef(0)
  const sessionEpoch = useRef(0)

  function discard() {
    sessionEpoch.current++
    downloadInFlight.current?.abort()
    setRecent([])
    setCurrent(null)
    setIntro('')
    setCode('')
    setStatus(null)
    setExportStatus(null)
    setDrawer(false)
    reported.current.clear()
    reportedSamples.current.clear()
  }

  async function refresh() {
    const id = ++configRequest.current
    try {
      const settings = await readConfig()
      if (id !== configRequest.current) return
      if (!settings.signedIn) discard()
      setConfig(settings)
    } catch {
      if (id !== configRequest.current) return
      setConfig(null)
      discard()
      setError('error')
    }
  }

  function enter() {
    if (!config && error) void refresh()
    location.hash = 'studio'
    setStudio(true)
  }

  function leave() {
    setGrowthRequested(false)
    setStudio(false)
    setCode('')
    setError(null)
    history.replaceState(null, '', location.pathname + location.search)
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-only browser initialization
  useEffect(() => {
    try {
      const requested = publicLocale(new URL(location.href)) ?? supportedLanguage(new URLSearchParams(location.search).get('lang'))
      const preferred = requested ?? supportedLanguage(window.localStorage.getItem('starter.language'))
      if (preferred) setLocale(preferred)
      setSkipAnalytics(window.sessionStorage.getItem('starter.analyticsSkipped') === 'true')
    } catch { /* Optional preference. */ }
    setShowSample(new URLSearchParams(location.search).get('sample') === '1')
    setInteractive(true)
    void refresh()
    const navigate = () => {
      if (officialDemo) setStudio(location.hash === '#studio')
      setCode('')
      if (location.hash !== '#studio') setError(null)
      setDrawer(false)
    }
    const resume = () => { if (document.visibilityState === 'visible') void refresh() }
    const wide = matchMedia('(min-width: 861px)')
    const resize = () => { if (wide.matches) setDrawer(false) }
    navigate()
    window.addEventListener('hashchange', navigate)
    document.addEventListener('visibilitychange', resume)
    wide.addEventListener('change', resize)
    return () => {
      configRequest.current++
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('hashchange', navigate)
      wide.removeEventListener('change', resize)
    }
  }, [])

  useEffect(() => {
    if (current) resultArea.current?.focus()
  }, [current])

  useEffect(() => { document.documentElement.lang = locale }, [locale])

  useEffect(() => {
    if (growthAvailable && growthRequested && allowTools) {
      window.location.assign(`/analytics-preview?lang=${locale}`)
    }
  }, [growthAvailable, growthRequested, allowTools, locale])
  useEffect(() => () => downloadInFlight.current?.abort(), [])

  useEffect(() => {
    if (config?.analytics && !skipAnalytics) startAnalytics(config.analytics)
  }, [config?.analytics, skipAnalytics])

  function changeKind(next: StudioMode) {
    setCurrent(null)
    setKind(next)
    setError(null)
    setStatus(null)
    setExportStatus(null)
  }

  async function login(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const response = await fetch('/api/session', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      })
      if (response.status === 401) setError('badCode')
      else if (!response.ok) setError('unavailable')
      else {
        setCode('')
        await refresh()
      }
    } catch { setError('error') }
    finally { setBusy(false) }
  }

  async function logout() {
    try {
      const response = await fetch('/api/session', { method: 'DELETE' })
      if (!response.ok) throw new Error('Logout failed')
      discard()
      if (officialDemo) leave()
      await refresh()
      setIntro('')
      changeKind(kind)
    } catch { setError('error') }
  }

  async function generate(event: FormEvent) {
    event.preventDefault()
    if (!allowTools || !intro.trim() || generating.current || exporting) return
    const epoch = sessionEpoch.current
    generating.current = true
    setBusy(true)
    setError(null)
    setStatus(null)
    setExportStatus(null)
    try {
      const response = await fetch('/api/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, intro }),
      })
      if (response.status === 401) await refresh()
      if (!response.ok) throw new Error('Generation failed')
      const result: StudioResult = await response.json()
      if (epoch !== sessionEpoch.current) return
      if (result.mode !== 'demo' || !result.id || !Array.isArray(result.assets)) throw new Error()
      setRecent(items => [{ result, intro, kind }, ...items].slice(0, 12))
      setCurrent(result)
      setStatus('ready')
      if (config?.analytics && !skipAnalytics && result.mode === 'demo' && result.id && !reportedSamples.current.has(result.id)) {
        reportedSamples.current.add(result.id)
        recordSample(kind)
      }
    } catch { setError('error') }
    finally { generating.current = false; setBusy(false) }
  }

  async function save(asset: Asset) {
    if (!current?.assets.includes(asset) || downloadInFlight.current) return
    const controller = new AbortController()
    downloadInFlight.current = controller
    setExporting(asset)
    setError(null)
    setExportStatus(null)
    try {
      const response = await fetch(`/api/assets/${asset}`, { signal: controller.signal })
      if (response.status === 401) await refresh()
      if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== assets[asset].type.split(';')[0]) {
        throw new Error('Invalid download response')
      }
      const file = await response.blob()
      controller.signal.throwIfAborted()
      const length = response.headers.get('Content-Length')
      const encoding = response.headers.get('Content-Encoding')
      if (!file.size || (length && (!encoding || encoding === 'identity') && file.size !== Number(length))) throw new Error('Incomplete response')
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = assets[asset].file
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
      if (config?.analytics && !skipAnalytics && !reported.current.has(`${current.id}/${asset}`)) {
        reported.current.add(`${current.id}/${asset}`)
        recordDownload(asset)
      }
      setExportStatus('downloaded')
    } catch { setExportStatus(controller.signal.aborted ? 'downloadCanceled' : 'downloadError') }
    finally {
      setExporting(null)
      downloadInFlight.current = null
    }
  }

  function chooseLocale(next: Locale) {
    if (switchPublicLocale(next)) return
    setLocale(next)
    const url = new URL(location.href)
    url.searchParams.set('lang', next)
    history.replaceState(history.state, '', url)
    try { window.localStorage.setItem('starter.language', next) } catch { /* Optional preference. */ }
  }

  const language = <Language locale={locale} change={chooseLocale} />
  const ownerEntry = !officialDemo && installed('a7s') && (config?.canAdmin === true || config?.adminSignIn === true)
    ? <a className="side-link" href={`/admin?lang=${locale}`}><Icon name="admin" />
        {config.canAdmin === true ? ui.admin : ownerLogin[locale]}
      </a> : null
  const signOut = config?.signedIn && config.access === 'code' &&
    <button type="button" className="text-button" disabled={locked} onClick={logout}>{text.signOut}</button>
  const needsLogin = config?.access === 'code' && !config.signedIn &&
    (!officialDemo || config.protected && !config.media?.requested)
  const entryLabel = needsLogin ? text.login : text.workspace
  const loginPanel = <div className="login-panel">
    {needsLogin && <h2>{text.login}</h2>}
    {!config ? error ? <button type="button" className="chip" onClick={() => { setError(null); void refresh() }}>{ui.retry}</button>
      : <p role="status">{ui.loading}</p>
      : needsLogin ?
        <form onSubmit={login}>
          <p>{officialDemo ? ui.loginHint : text.unlock}</p>
          <label htmlFor="access-code">{text.code}</label>
          <input id="access-code" type="password" value={code} autoComplete="current-password"
            onChange={event => setCode(event.target.value)} maxLength={256} required />
          <button type="submit" className="primary" disabled={busy || !code.trim()}>{text.login}<Icon name="open" /></button>
        </form> : <p role="status">{text.unavailable}</p>}
    {error && <p role="alert" className="error">{text[error]}</p>}
  </div>

  if (home) return <>
    <header className="homebar">
      <Brand locale={locale} official />
      <StartLinks locale={locale} />
      {language}
      <button type="button" className="primary" disabled={!interactive} onClick={enter}>{entryLabel}</button>
    </header>
    <Wish locale={locale} enter={enter} interactive={interactive}
      openGrowth={growthAvailable ? () => setGrowthRequested(true) : undefined} />
    {(studio || growthRequested && !allowTools) && <Dialog locale={locale} title={entryLabel} close={leave}>{loginPanel}</Dialog>}
  </>

  function reset() {
    changeKind(kind)
    setIntro('')
    setDrawer(false)
    requestAnimationFrame(() => introInput.current?.focus())
  }
  const sidebar = <>
    <Brand locale={locale} official={officialDemo} />
    {officialDemo && <button type="button" className="side-link" onClick={leave} disabled={locked}><Icon name="open" />{ui.return}</button>}
    {live && <button type="button" className="side-link" onClick={() => { setDrawer(false); location.hash = 'tasks' }}>
      <Icon name="history" />{liveCopy[locale].current}
    </button>}
    {allowTools && !live && <button type="button" className="side-link new-task" onClick={reset} disabled={locked}>
      <Icon name="edit" />{ui.newTask}
    </button>}
    {installed('a7s') && config?.signedIn && <a className="side-link" href={`/analytics-preview?lang=${locale}`}>
      <Icon name="chart" />{growth[locale]}
    </a>}
    {ownerEntry}
    {ownerMedia && <a className="side-link" href={`/media?lang=${locale}`}><Icon name="edit" />{ownerCopy(locale).title}</a>}
    {allowTools && !live && <>
      <h2><Icon name="history" />{ui.recent}</h2>
      {recent.length === 0 && <p>{ui.empty}</p>}
      {recent.map(item => <button type="button" key={item.result.id} disabled={locked} className="side-link"
        aria-current={current?.id === item.result.id ? 'true' : undefined} onClick={() => {
          changeKind(item.kind)
          setIntro(item.intro)
          setCurrent(item.result)
          setStatus('ready')
          setDrawer(false)
        }}><Icon name={item.kind} /><span>{item.intro}</span></button>)}
    </>}
  </>
  return <div className={`studio${collapsed || !allowTools && !live ? ' compact' : ''}`}>
    {(allowTools || live) && !collapsed && !drawer && <aside className="sidebar">{sidebar}</aside>}
    {drawer && <Dialog drawer close={() => setDrawer(false)} locale={locale} title={ui.menu}>{sidebar}</Dialog>}
    <div className="desk">
      <header className="topbar">
        {allowTools || live ? <>
          <button type="button" className="icon-btn desktop-menu" onClick={() => setCollapsed(!collapsed)}
            aria-label={ui.menu} aria-expanded={!collapsed}><Icon name="panel" /></button>
          <button type="button" className="icon-btn mobile-menu" onClick={() => setDrawer(true)}
            aria-label={ui.menu} aria-expanded={drawer}><Icon name="menu" /></button>
          <span className="mode-label">{live ? ui.live : text.tag}</span>
        </> : <Brand locale={locale} official={officialDemo} />}
        <div id="account-tools" />
        {installed('marketing') && !officialDemo && (
          <nav aria-label={text.workspace} className="flex items-center gap-3 text-xs text-muted-foreground">
            <a className="hover:text-foreground" href={`/landing?lang=${locale}`}>{STUDIO_NAV_LABELS[locale].landing}</a>
            <a className="hover:text-foreground" href={`/pricing?lang=${locale}`}>{STUDIO_NAV_LABELS[locale].pricing}</a>
          </nav>
        )}
        {language}{signOut}
      </header>
      <main className={`main-content${current && !live ? ' has-result' : ''}`}>
        {!available.length ? <section className="hero"><h1>{text.blankTitle}</h1><p>{text.blankHint}</p></section>
          : !allowTools && !live ? <>
            <section className="hero"><h1>{text[tabKey[kind]]}</h1></section>
            {hasLive && <button type="button" className="text-button media-toggle" onClick={() => setShowSample(false)}>{ui.backToLive}</button>}
            {loginPanel}
            {ownerEntry && <div className="owner-login">{ownerEntry}</div>}
          </> : <>
            <section className="hero">
              <h1>{kind === 'launch-assistant' ? <>{text.title}{text.accent && ` ${text.accent}`}</> : text[tabKey[kind]]}</h1>
              {kind === 'launch-assistant' && <p>{text.subtitle}</p>}
            </section>
            <nav className="mode-nav" aria-label={text.examples}>
              {available.map(mode => <button type="button" key={mode} onClick={() => changeKind(mode)}
                disabled={locked} aria-pressed={kind === mode}><Icon name={mode} />{text[tabKey[mode]]}</button>)}
            </nav>
            {hasLive && <button type="button" className="text-button media-toggle" disabled={locked}
              onClick={() => { if (ownerMedia && !live) setKind('launch-assistant'); setShowSample(live) }}>{live ? ui.tryDemo : ui.backToLive}</button>}
            {hasLive && config?.media && <div hidden={!live}>
              <MediaStudio config={config.media} kind={kind} locale={locale} analytics={skipAnalytics ? undefined : config.analytics?.siteKey} />
            </div>}
            {!live && <>
              <form className="composer" onSubmit={generate}>
                <label htmlFor="brief">{text.brief}</label>
                <textarea ref={introInput} id="brief" value={intro} onChange={event => setIntro(event.target.value)}
                  onKeyDown={event => {
                    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing)
                      event.currentTarget.form?.requestSubmit()
                  }} maxLength={500} required placeholder={text.placeholder} disabled={busy} rows={3} />
                <div className="tools">
                  <div className="flex items-center gap-2">
                    <ImportBrief locale={locale} limit={500} disabled={busy}
                      change={value => { setIntro(value); introInput.current?.focus() }} />
                    <span className="h-4 w-px bg-border" aria-hidden="true" />
                    <button type="button" className="text-button" disabled={busy}
                      onClick={() => { setIntro(text.samplePrompt); introInput.current?.focus() }}>{text.useExample}</button>
                  </div>
                  <span className="count">{intro.length} / 500</span>
                  <button type="submit" className="primary" disabled={locked || !intro.trim()} aria-busy={busy}>
                    {busy ? text.generating : text.generate}<Icon name="send" />
                  </button>
                </div>
              </form>
              <p className="sample-notice">{text.sampleNotice} {ui.noCost}</p>
              {!current && (
                <section aria-label={text.examples} className="mt-5 grid gap-3 sm:grid-cols-3">
                  {[
                    { ...IDEA_FIRST[locale], prompt: text.samplePrompt },
                    ...IDEA_EXTRAS[locale],
                  ].map(card => (
                    <button
                      key={card.title}
                      type="button"
                      disabled={busy}
                      onClick={() => { setIntro(card.prompt); introInput.current?.focus() }}
                      className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-border/80 bg-card/70 p-4 text-left transition-colors hover:border-border-strong hover:bg-card"
                    >
                      <span className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">{card.tag}</span>
                      <span className="text-sm font-medium text-foreground">{card.title}</span>
                      <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">{card.prompt}</span>
                    </button>
                  ))}
                </section>
              )}
              {error && <p role="alert" className="error">{text[error]}</p>}
              {current && <section className="result" aria-label={text.preview} ref={resultArea} tabIndex={-1}>
                <div className="result-top">
                  <span role="status"><Icon name="tick" />{status && text[status]}</span>
                  <button type="button" className="text-button" disabled={locked} onClick={() => changeKind(kind)}>{text.clear}</button>
                </div>
                <div className="media"><Preview key={current.id} kind={kind} text={text}
                  guidePublic={Boolean(config?.agentGuidePublic && !hasLive)} /></div>
                <div className="result-top">
                  <h2>{text.sampleTitle} <small>{text.sample}</small></h2>
                  {current.assets.includes('bundle') && <button type="button" className="primary" disabled={locked}
                    aria-busy={exporting === 'bundle'} onClick={() => save('bundle')}>{text.bundle} <Icon name="download" /></button>}
                </div>
                <div className="asset-grid">
                  {current.assets.filter(asset => asset !== 'bundle').map(asset => <button type="button" key={asset}
                    aria-label={`${text.download} ${text[assetKeys[asset]]}`} disabled={locked} aria-busy={exporting === asset}
                    onClick={() => save(asset)}>{text[assetKeys[asset]]} <Icon name="download" /></button>)}
                </div>
                <div className="download-feedback">
                  <p role="status">{exporting ? text.downloading : exportStatus && exportStatus !== 'downloadError' ? text[exportStatus] : null}</p>
                  {exporting && <button type="button" className="text-button" onClick={() => downloadInFlight.current?.abort()}>
                    {text.cancelDownload}
                  </button>}
                  {exportStatus === 'downloadError' && <p className="error" role="alert">{text.downloadError}</p>}
                </div>
              </section>}
            </>}
          </>}
      </main>
    </div>
  </div>
}
