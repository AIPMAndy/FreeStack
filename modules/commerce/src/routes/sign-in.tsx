import { createFileRoute } from '@tanstack/react-router'
import { AlertCircle, CheckCircle2, KeyRound, Loader2, Mail, ShieldCheck, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { announceChange, onOtherTabChange } from '../commerce/account-events.ts'
import { getAuthCopy } from '../commerce/auth/auth-copy.ts'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import { AuthShell, persistAuthLocale, resolveInitialAuthLocale } from '../commerce/auth/AuthShell.tsx'
import { commerceApi, type CommerceStatusResponse } from '../commerce/auth/client.ts'
import { GoogleOneTap } from '../commerce/google-one-tap.tsx'
import { type locale, messages } from '../commerce/messages.ts'
import { destination, destinationWithLocale } from '../commerce/return.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { TurnstileWidget } from '../components/TurnstileWidget.tsx'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs'
import { officialDemo } from '../studio/site'

export const Route = createFileRoute('/sign-in')({ head: () => ({ meta: [{ name: 'robots', content: 'noindex, nofollow' }] }), component: SignInPage })

type Language = ReturnType<typeof locale>

function mapLegacyReturnPath(rawTarget: string, lang: Language): string {
  return destinationWithLocale(rawTarget, lang)
}

function readReturnToParam(): string {
  if (typeof window === 'undefined') return '/account'
  const url = new URL(window.location.href)
  return destination(url.searchParams.get('returnTo'))
}

function SignInPage() {
  const [language, setLanguage] = useState<Language>('en')
  const [service, setService] = useState<CommerceStatusResponse>()
  const [checking, setChecking] = useState(true)
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [infoMsg, setInfoMsg] = useState('')
  const [loginToken, setLoginToken] = useState('')
  const [returnTo, setReturnTo] = useState('/account')
  const [tab, setTab] = useState<'password' | 'magic'>('password')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [magicSentEmail, setMagicSentEmail] = useState('')
  const [turnstileToken, setTurnstileToken] = useState('')
  const [turnstileReset, setTurnstileReset] = useState(0)

  const controllerRef = useRef<AbortController | null>(null)
  const googlePrompted = useRef(false)
  const copy = messages[language]
  const words = settingsCopy[language]
  const ui = getAuthCopy(language)

  function handleLanguageChange(next: Language) {
    setLanguage(next)
    persistAuthLocale(next)
  }

  function finishAndRedirect(targetPath: string) {
    announceChange()
    try {
      window.localStorage.setItem('starter.language', language)
    } catch {
      // Optional storage.
    }
    window.location.replace(mapLegacyReturnPath(targetPath, language))
  }

  useEffect(() => {
    const initialLang = resolveInitialAuthLocale()
    setLanguage(initialLang)
    const target = readReturnToParam()
    setReturnTo(target)

    const currentUrl = new URL(window.location.href)
    const hashParams = new URLSearchParams(currentUrl.hash.slice(1))
    const secret = hashParams.get('login')
    const authResult = currentUrl.searchParams.get('auth')
    if (secret) {
      setLoginToken(secret)
      currentUrl.hash = ''
    }
    if (authResult) {
      currentUrl.searchParams.delete('auth')
      setErrorMsg(resolveAuthErrorMessage(initialLang, authResult === 'failed' ? 'invalid_link' : authResult))
    }
    if (secret || authResult) {
      window.history.replaceState(window.history.state, '', currentUrl.pathname + currentUrl.search)
    }

    const controller = new AbortController()
    controllerRef.current = controller

    async function checkAlreadySignedIn(signal: AbortSignal, dest: string, lang: Language) {
      try {
        const nextStatus = await commerceApi<CommerceStatusResponse>('status?session=1', { signal })
        if (signal.aborted) return
        if (nextStatus.signedIn === true) {
          window.location.replace(mapLegacyReturnPath(dest, lang))
          return
        }
        if (nextStatus.signedIn === false) return
        // Compatibility fallback only when an external mock omits `signedIn`.
        await commerceApi('account', { signal })
        if (!signal.aborted) {
          window.location.replace(mapLegacyReturnPath(dest, lang))
        }
      } catch {
        // Signed-out users stay on /sign-in.
      }
    }

    let redirecting = false
    async function bootstrap() {
      setChecking(true)
      try {
        const status: CommerceStatusResponse = officialDemo
          ? { status: 'protected_demo', signedIn: false }
          : await commerceApi<CommerceStatusResponse>('status?session=1', { signal: controller.signal })
        if (controller.signal.aborted) return
        setService(status)
        if (status.canPassword) setTab('password')
        else if (status.canEmail) setTab('magic')
        if (status.status === 'setup' || status.status === 'protected_demo' || secret) return

        // If already authenticated in this browser, jump straight to destination without causing guest 401 noise.
        if (status.signedIn === true) {
          redirecting = true
          window.location.replace(mapLegacyReturnPath(target, initialLang))
          return
        }
        if (status.signedIn === false) return
        try {
          await commerceApi('account', { signal: controller.signal })
          if (!controller.signal.aborted) {
            redirecting = true
            window.location.replace(mapLegacyReturnPath(target, initialLang))
          }
        } catch {
          // Signed-out users stay on /sign-in.
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setErrorMsg(resolveAuthErrorMessage(initialLang, err))
        }
      } finally {
        if (!redirecting && !controller.signal.aborted) setChecking(false)
      }
    }

    void bootstrap()

    const onHash = () => {
      const nextUrl = new URL(window.location.href)
      const code = new URLSearchParams(nextUrl.hash.slice(1)).get('login')
      if (!code || officialDemo) return
      setLoginToken(code)
      setMagicSentEmail('')
      setErrorMsg('')
      window.history.replaceState(window.history.state, '', nextUrl.pathname + nextUrl.search)
    }
    window.addEventListener('hashchange', onHash)

    const unsubTabs = onOtherTabChange(() => {
      if (controller.signal.aborted || officialDemo) return
      void checkAlreadySignedIn(controller.signal, target, initialLang)
    })

    return () => {
      window.removeEventListener('hashchange', onHash)
      unsubTabs()
      controller.abort()
    }
  }, [])

  const oneTapActive = Boolean(
    service?.googleOneTapClientId &&
    !checking &&
    !loginToken &&
    !magicSentEmail &&
    (service.status === 'ready' || service.status === 'local'),
  )

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || busy || officialDemo) return
      const signal = controllerRef.current?.signal
      if (!signal || signal.aborted) return
      void commerceApi<CommerceStatusResponse>('status?session=1', { signal })
        .then(nextStatus => {
          if (signal.aborted) return
          if (nextStatus.signedIn === true) {
            window.location.replace(mapLegacyReturnPath(returnTo, language))
            return
          }
          if (nextStatus.signedIn === false) return
          return commerceApi('account', { signal }).then(() => {
            if (!signal.aborted) {
              window.location.replace(mapLegacyReturnPath(returnTo, language))
            }
          })
        })
        .catch(() => {})
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [busy, returnTo, language])

  function resetTurnstile() {
    if (!service?.turnstileSiteKey) return
    setTurnstileToken('')
    setTurnstileReset(n => n + 1)
  }

  function switchTab(next: string) {
    if (next !== 'password' && next !== 'magic') return
    setTab(next)
    setErrorMsg('')
    setInfoMsg('')
    resetTurnstile()
  }

  async function handleGoogleOAuth() {
    const signal = controllerRef.current?.signal
    if (busy || !signal) return
    setBusy(true)
    setErrorMsg('')
    try {
      const res = await commerceApi<{ url?: string }>('google', {
        form: { language, returnTo },
        signal,
      })
      if (res.url) window.location.assign(res.url)
    } catch (err) {
      if (!signal.aborted) setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  async function handleGoogleOneTap(payload: { credential: string; nonce: string }): Promise<boolean> {
    const signal = controllerRef.current?.signal
    if (busy || !signal) return false
    setBusy(true)
    setErrorMsg('')
    try {
      await commerceApi('google/one-tap', { form: payload, signal })
      finishAndRedirect(returnTo)
      return true
    } catch (err) {
      if (!signal.aborted) setErrorMsg(resolveAuthErrorMessage(language, err))
      return false
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  async function handleRedeemMagicLink() {
    const signal = controllerRef.current?.signal
    if (busy || !signal || !loginToken) return
    setBusy(true)
    setErrorMsg('')
    try {
      await commerceApi('redeem', { form: { token: loginToken }, signal })
      setLoginToken('')
      finishAndRedirect(returnTo)
    } catch (err) {
      if (!signal.aborted) {
        setLoginToken('')
        setErrorMsg(resolveAuthErrorMessage(language, err))
      }
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  async function handleLocalSignIn() {
    const signal = controllerRef.current?.signal
    if (busy || !signal) return
    setBusy(true)
    setErrorMsg('')
    try {
      await commerceApi('local-sign-in', { form: {}, signal })
      finishAndRedirect(returnTo)
    } catch (err) {
      if (!signal.aborted) setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  async function handlePasswordSubmit(event: FormEvent) {
    event.preventDefault()
    const signal = controllerRef.current?.signal
    if (busy || !signal) return
    if (service?.turnstileSiteKey && !turnstileToken) {
      setErrorMsg(resolveAuthErrorMessage(language, 'turnstile_required'))
      return
    }
    setBusy(true)
    setErrorMsg('')
    try {
      await commerceApi('auth/password/login', {
        form: {
          email: email.trim(),
          password,
          language,
          ...(turnstileToken ? { turnstileToken } : {}),
        },
        signal,
      })
      finishAndRedirect(returnTo)
    } catch (err) {
      if (!signal.aborted) {
        setErrorMsg(resolveAuthErrorMessage(language, err))
        resetTurnstile()
      }
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  async function handleMagicLinkSubmit(event: FormEvent) {
    event.preventDefault()
    const signal = controllerRef.current?.signal
    if (busy || !signal) return
    if (service?.turnstileSiteKey && !turnstileToken) {
      setErrorMsg(resolveAuthErrorMessage(language, 'turnstile_required'))
      return
    }
    setBusy(true)
    setErrorMsg('')
    setInfoMsg('')
    try {
      await commerceApi('login', {
        form: {
          email: email.trim(),
          language,
          returnTo,
          ...(turnstileToken ? { turnstileToken } : {}),
        },
        signal,
      })
      setMagicSentEmail(email.trim())
      setInfoMsg(copy.sent)
    } catch (err) {
      if (!signal.aborted) {
        setErrorMsg(resolveAuthErrorMessage(language, err))
        resetTurnstile()
      }
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  const returnQuery = returnTo !== '/account' ? `&returnTo=${encodeURIComponent(returnTo)}` : ''
  const googleLogin = Boolean(service?.canGoogle || service?.googleOneTapClientId)
  const needsTurnstile = Boolean(service?.turnstileSiteKey && !turnstileToken)
  const showTabs = Boolean(service?.canPassword && service?.canEmail)

  return (
    <AuthShell
      language={language}
      onLanguageChange={handleLanguageChange}
      title={loginToken ? ui.confirmMagicTitle : ui.signInTitle}
      subtitle={loginToken ? ui.confirmMagicHint : ui.signInSubtitle}
      footer={
        service && (service.status === 'ready' || service.status === 'local') && service.canPassword ? (
          <span>
            {ui.noAccountYet}{' '}
            <a
              href={`/sign-up?lang=${language}${returnQuery}`}
              className="font-medium text-foreground underline-offset-4 hover:underline"
            >
              {ui.createOne}
            </a>
          </span>
        ) : undefined
      }
    >
      {checking ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          <span>{copy.checking}</span>
        </div>
      ) : !service || service.status === 'protected_demo' ? (
        <p className="py-4 text-center text-sm text-muted-foreground">{copy.unavailable}</p>
      ) : service.status === 'setup' ? (
        <div className="space-y-3 text-center text-sm">
          <p className="text-muted-foreground">{copy.setupLocal}</p>
          <a
            href={`/account/setup?lang=${language}`}
            className="inline-flex font-medium text-primary-ink underline-offset-4 hover:underline"
          >
            {copy.setup} →
          </a>
        </div>
      ) : loginToken ? (
        <div className="space-y-4">
          {errorMsg && (
            <div role="alert" className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-destructive-ink">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}
          <div className="flex justify-center py-2">
            <span className="inline-flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary-ink">
              <ShieldCheck className="size-6" aria-hidden="true" />
            </span>
          </div>
          <Button
            type="button"
            className="w-full"
            size="lg"
            disabled={busy}
            onClick={() => void handleRedeemMagicLink()}
          >
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
            <span>{copy.open}</span>
          </Button>
        </div>
      ) : magicSentEmail ? (
        <div className="space-y-4 text-center">
          <div className="mx-auto flex size-11 items-center justify-center rounded-full bg-success/12 text-success-ink">
            <CheckCircle2 className="size-5" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-foreground" role="status">
              {infoMsg || copy.sent}
            </p>
            <p className="text-xs text-muted-foreground">{magicSentEmail}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => {
              setMagicSentEmail('')
              setInfoMsg('')
              resetTurnstile()
            }}
          >
            {copy.editEmail}
          </Button>
        </div>
      ) : (
        <div className="space-y-5">
          {errorMsg && (
            <div role="alert" className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-destructive-ink">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          {googleLogin && (
            <div className="space-y-2.5">
              {service.canGoogle && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  size="lg"
                  disabled={busy}
                  onClick={() => void handleGoogleOAuth()}
                >
                  <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
                    <path fill="currentColor" d="M21.35 11.1h-9.18v2.92h5.27c-.23 1.38-1.46 4.05-5.27 4.05-3.17 0-5.76-2.63-5.76-5.87s2.59-5.87 5.76-5.87c1.81 0 3.02.77 3.71 1.43l2.53-2.44C16.79 3.79 14.69 2.9 12.17 2.9 7.15 2.9 3.08 6.97 3.08 12s4.07 9.1 9.09 9.1c5.25 0 8.73-3.69 8.73-8.88 0-.6-.06-1.05-.15-1.12Z" />
                  </svg>
                  <span>{words.google}</span>
                </Button>
              )}
              {oneTapActive && service.googleOneTapClientId && (
                <div className="flex justify-center">
                  <GoogleOneTap
                    clientId={service.googleOneTapClientId}
                    prompted={googlePrompted}
                    showButton={!service.canGoogle}
                    busy={busy}
                    retry={`${words.google} · ${words.again}`}
                    start={signal => commerceApi('google/one-tap/start', { form: {}, signal })}
                    signIn={handleGoogleOneTap}
                  />
                </div>
              )}
            </div>
          )}

          {googleLogin && (service.canPassword || service.canEmail) && (
            <div className="relative flex items-center py-0.5">
              <div className="flex-1 border-t border-border" />
              <span className="px-3 text-xs text-muted-foreground">{ui.orContinueWith}</span>
              <div className="flex-1 border-t border-border" />
            </div>
          )}

          {showTabs ? (
            <Tabs value={tab} onValueChange={switchTab} className="w-full">
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="password">
                  <KeyRound className="size-3.5" aria-hidden="true" />
                  <span>{ui.tabPassword}</span>
                </TabsTrigger>
                <TabsTrigger value="magic">
                  <Mail className="size-3.5" aria-hidden="true" />
                  <span>{ui.tabMagicLink}</span>
                </TabsTrigger>
              </TabsList>

              <TabsContent value="password" className="pt-2">
                <form onSubmit={event => void handlePasswordSubmit(event)} className="space-y-4">
                  <div className="space-y-1.5">
                    <label htmlFor="signin-email-pwd" className="block text-xs font-medium text-foreground">
                      {copy.email}
                    </label>
                    <Input
                      id="signin-email-pwd"
                      type="email"
                      required
                      maxLength={254}
                      autoComplete="email"
                      value={email}
                      onChange={event => setEmail(event.target.value)}
                      placeholder="you@example.com"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="signin-password" className="block text-xs font-medium text-foreground">
                        {words.password}
                      </label>
                      {service.canEmail && (
                        <a
                          href={`/forgot-password?lang=${language}${returnQuery}`}
                          className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                        >
                          {words.forgotPassword}
                        </a>
                      )}
                    </div>
                    <Input
                      id="signin-password"
                      type="password"
                      required
                      minLength={1}
                      maxLength={128}
                      autoComplete="current-password"
                      value={password}
                      onChange={event => setPassword(event.target.value)}
                    />
                  </div>
                  <TurnstileWidget
                    siteKey={service.turnstileSiteKey}
                    action="login"
                    resetKey={turnstileReset}
                    onToken={setTurnstileToken}
                  />
                  <Button type="submit" size="lg" className="w-full" disabled={busy || needsTurnstile}>
                    {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                    <span>{words.passwordSignIn}</span>
                  </Button>
                </form>
              </TabsContent>

              <TabsContent value="magic" className="pt-2">
                <form onSubmit={event => void handleMagicLinkSubmit(event)} className="space-y-4">
                  <div className="space-y-1.5">
                    <label htmlFor="signin-email-magic" className="block text-xs font-medium text-foreground">
                      {copy.email}
                    </label>
                    <Input
                      id="signin-email-magic"
                      type="email"
                      required
                      maxLength={254}
                      autoComplete="email"
                      value={email}
                      onChange={event => setEmail(event.target.value)}
                      placeholder="you@example.com"
                    />
                  </div>
                  <TurnstileWidget
                    siteKey={service.turnstileSiteKey}
                    action="login"
                    resetKey={turnstileReset}
                    onToken={setTurnstileToken}
                  />
                  <Button type="submit" size="lg" className="w-full" disabled={busy || needsTurnstile}>
                    {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                    <span>{copy.send}</span>
                  </Button>
                </form>
              </TabsContent>
            </Tabs>
          ) : service.canPassword ? (
            <form onSubmit={event => void handlePasswordSubmit(event)} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="signin-email-only-pwd" className="block text-xs font-medium text-foreground">
                  {copy.email}
                </label>
                <Input
                  id="signin-email-only-pwd"
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="email"
                  value={email}
                  onChange={event => setEmail(event.target.value)}
                  placeholder="you@example.com"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="signin-only-password" className="block text-xs font-medium text-foreground">
                    {words.password}
                  </label>
                  <a
                    href={`/forgot-password?lang=${language}${returnQuery}`}
                    className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {words.forgotPassword}
                  </a>
                </div>
                <Input
                  id="signin-only-password"
                  type="password"
                  required
                  minLength={1}
                  maxLength={128}
                  autoComplete="current-password"
                  value={password}
                  onChange={event => setPassword(event.target.value)}
                />
              </div>
              <TurnstileWidget
                siteKey={service.turnstileSiteKey}
                action="login"
                resetKey={turnstileReset}
                onToken={setTurnstileToken}
              />
              <Button type="submit" size="lg" className="w-full" disabled={busy || needsTurnstile}>
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                <span>{words.passwordSignIn}</span>
              </Button>
            </form>
          ) : service.canEmail ? (
            <form onSubmit={event => void handleMagicLinkSubmit(event)} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="signin-email-only-magic" className="block text-xs font-medium text-foreground">
                  {copy.email}
                </label>
                <Input
                  id="signin-email-only-magic"
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="email"
                  value={email}
                  onChange={event => setEmail(event.target.value)}
                  placeholder="you@example.com"
                />
              </div>
              <TurnstileWidget
                siteKey={service.turnstileSiteKey}
                action="login"
                resetKey={turnstileReset}
                onToken={setTurnstileToken}
              />
              <Button type="submit" size="lg" className="w-full" disabled={busy || needsTurnstile}>
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                <span>{copy.send}</span>
              </Button>
            </form>
          ) : null}

          {googleLogin && service.canEmail && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {words.separate}
              {service.canGoogle ? ` ${words.linkHint}` : ''}
            </p>
          )}

          {service.status === 'local' && (
            <div className="space-y-2.5 rounded-[var(--radius-sm)] border border-border/80 bg-muted/40 p-3.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Sparkles className="size-3.5 text-primary-ink" aria-hidden="true" />
                <span>{copy.local}</span>
              </div>
              <p className="text-xs text-muted-foreground">{copy.localPayments}</p>
              <Button
                type="button"
                variant="secondary"
                className="w-full"
                disabled={busy}
                onClick={() => void handleLocalSignIn()}
              >
                {copy.localSignIn}
              </Button>
            </div>
          )}

          {!googleLogin && !service.canEmail && !service.canPassword && service.status !== 'local' && (
            <div className="space-y-2 text-center text-sm text-muted-foreground">
              <p>{copy.setupMail}</p>
              <a
                href={`/account/setup?lang=${language}`}
                className="inline-flex font-medium text-primary-ink underline-offset-4 hover:underline"
              >
                {copy.setup} →
              </a>
            </div>
          )}
        </div>
      )}
    </AuthShell>
  )
}
