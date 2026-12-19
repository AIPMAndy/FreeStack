import { createFileRoute } from '@tanstack/react-router'
import { AlertCircle, Check, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { announceChange } from '../commerce/account-events.ts'
import { getAuthCopy, isStrongPassword, passwordRuleState } from '../commerce/auth/auth-copy.ts'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import { AuthShell, persistAuthLocale, resolveInitialAuthLocale } from '../commerce/auth/AuthShell.tsx'
import { commerceApi, type CommerceStatusResponse } from '../commerce/auth/client.ts'
import { type locale, messages } from '../commerce/messages.ts'
import { destination, destinationWithLocale } from '../commerce/return.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { TurnstileWidget } from '../components/TurnstileWidget.tsx'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { officialDemo } from '../studio/site'

export const Route = createFileRoute('/sign-up')({ head: () => ({ meta: [{ name: 'robots', content: 'noindex, nofollow' }] }), component: SignUpPage })

type Language = ReturnType<typeof locale>

const VERIFY_COOLDOWN_KEY = 'a7s.verify.cooldownUntil'
const VERIFY_PENDING_EMAIL_KEY = 'a7s.verify.pendingEmail'

function SignUpPage() {
  const [language, setLanguage] = useState<Language>('en')
  const [service, setService] = useState<CommerceStatusResponse>()
  const [checking, setChecking] = useState(true)
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [returnTo, setReturnTo] = useState('/account')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [turnstileToken, setTurnstileToken] = useState('')
  const [turnstileReset, setTurnstileReset] = useState(0)

  const controllerRef = useRef<AbortController | null>(null)
  const copy = messages[language]
  const words = settingsCopy[language]
  const ui = getAuthCopy(language)

  function handleLanguageChange(next: Language) {
    setLanguage(next)
    persistAuthLocale(next)
  }

  useEffect(() => {
    const initialLang = resolveInitialAuthLocale()
    setLanguage(initialLang)
    const url = new URL(window.location.href)
    const target = destination(url.searchParams.get('returnTo'))
    setReturnTo(target)
    const authResult = url.searchParams.get('auth')
    if (authResult) {
      url.searchParams.delete('auth')
      setErrorMsg(resolveAuthErrorMessage(initialLang, authResult === 'failed' ? 'invalid_link' : authResult))
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
    }

    const controller = new AbortController()
    controllerRef.current = controller

    async function load() {
      setChecking(true)
      try {
        const status: CommerceStatusResponse = officialDemo
          ? { status: 'protected_demo' }
          : await commerceApi<CommerceStatusResponse>('status?session=1', { signal: controller.signal })
        if (controller.signal.aborted) return
        if (status.status === 'ready' && status.signedIn === true) {
          window.location.replace(destinationWithLocale(target, initialLang))
          return
        }
        setService(status)
      } catch (err) {
        if (!controller.signal.aborted) setErrorMsg(resolveAuthErrorMessage(initialLang, err))
      } finally {
        if (!controller.signal.aborted) setChecking(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [])

  const rules = passwordRuleState(password)
  const strong = isStrongPassword(password)
  const matches = confirm.length > 0 && password === confirm
  const needsTurnstile = Boolean(service?.turnstileSiteKey && !turnstileToken)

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

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const signal = controllerRef.current?.signal
    if (busy || !signal) return
    if (!strong) {
      setErrorMsg(resolveAuthErrorMessage(language, 'weak_password'))
      return
    }
    if (password !== confirm) {
      setErrorMsg(ui.passwordsMismatch)
      return
    }
    if (service?.turnstileSiteKey && !turnstileToken) {
      setErrorMsg(resolveAuthErrorMessage(language, 'turnstile_required'))
      return
    }

    setBusy(true)
    setErrorMsg('')
    try {
      const result = await commerceApi<{
        signedIn: boolean
        emailVerified: boolean
        verificationEmailSent: boolean
        mailConfigured: boolean
      }>('auth/password/register', {
        form: {
          email: email.trim(),
          password,
          language,
          ...(turnstileToken ? { turnstileToken } : {}),
        },
        signal,
      })

      announceChange()
      try {
        window.localStorage.setItem('starter.language', language)
      } catch {
        // Optional storage.
      }

      if (!result.emailVerified && result.mailConfigured) {
        try {
          if (result.verificationEmailSent) {
            window.localStorage.setItem(VERIFY_COOLDOWN_KEY, String(Date.now() + 60_000))
          }
          window.sessionStorage.setItem(VERIFY_PENDING_EMAIL_KEY, email.trim())
        } catch {
          // Optional storage.
        }
        const suffix = returnTo !== '/account' ? `&returnTo=${encodeURIComponent(returnTo)}` : ''
        window.location.replace(`/verify-email?lang=${language}${suffix}`)
        return
      }

      window.location.replace(destinationWithLocale(returnTo, language))
    } catch (err) {
      if (!signal.aborted) {
        setErrorMsg(resolveAuthErrorMessage(language, err))
        if (service?.turnstileSiteKey) {
          setTurnstileToken('')
          setTurnstileReset(n => n + 1)
        }
      }
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  const returnQuery = returnTo !== '/account' ? `&returnTo=${encodeURIComponent(returnTo)}` : ''

  return (
    <AuthShell
      language={language}
      onLanguageChange={handleLanguageChange}
      title={ui.signUpTitle}
      subtitle={ui.signUpSubtitle}
      footer={
        <span>
          {ui.alreadyHaveAccount}{' '}
          <a
            href={`/sign-in?lang=${language}${returnQuery}`}
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            {ui.signInLink}
          </a>
        </span>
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
          <a href={`/account/setup?lang=${language}`} className="font-medium text-primary-ink hover:underline">
            {copy.setup} →
          </a>
        </div>
      ) : !service.canPassword && !service.canGoogle ? (
        <div className="space-y-4 text-center text-sm">
          <p className="text-muted-foreground">{ui.passwordDisabledNotice}</p>
          <Button
            type="button"
            className="w-full"
            onClick={() => window.location.assign(`/sign-in?lang=${language}${returnQuery}`)}
          >
            {ui.goToSignIn}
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

          {service.canGoogle && (
            <>
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="w-full"
                disabled={busy}
                onClick={() => void handleGoogleOAuth()}
              >
                <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
                  <path fill="currentColor" d="M21.35 11.1h-9.18v2.92h5.27c-.23 1.38-1.46 4.05-5.27 4.05-3.17 0-5.76-2.63-5.76-5.87s2.59-5.87 5.76-5.87c1.81 0 3.02.77 3.71 1.43l2.53-2.44C16.79 3.79 14.69 2.9 12.17 2.9 7.15 2.9 3.08 6.97 3.08 12s4.07 9.1 9.09 9.1c5.25 0 8.73-3.69 8.73-8.88 0-.6-.06-1.05-.15-1.12Z" />
                </svg>
                <span>{words.google}</span>
              </Button>
              {service.canPassword && (
                <div className="relative flex items-center py-0.5">
                  <div className="flex-1 border-t border-border" />
                  <span className="px-3 text-xs text-muted-foreground">{ui.orContinueWith}</span>
                  <div className="flex-1 border-t border-border" />
                </div>
              )}
            </>
          )}

          {service.canPassword && <form onSubmit={event => void handleSubmit(event)} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="signup-email" className="block text-xs font-medium text-foreground">
                {copy.email}
              </label>
              <Input
                id="signup-email"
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
              <label htmlFor="signup-password" className="block text-xs font-medium text-foreground">
                {words.password}
              </label>
              <Input
                id="signup-password"
                type="password"
                required
                minLength={10}
                maxLength={128}
                autoComplete="new-password"
                value={password}
                onChange={event => setPassword(event.target.value)}
              />
              <div className="flex flex-wrap gap-1.5 pt-1">
                {[
                  { ok: rules.length, label: ui.ruleLength },
                  { ok: rules.letter, label: ui.ruleLetter },
                  { ok: rules.number, label: ui.ruleNumber },
                ].map(item => (
                  <span
                    key={item.label}
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      item.ok ? 'bg-success/12 text-success-ink' : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    <Check className={`size-3 ${item.ok ? 'opacity-100' : 'opacity-35'}`} aria-hidden="true" />
                    <span>{item.label}</span>
                  </span>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="signup-confirm" className="block text-xs font-medium text-foreground">
                {ui.confirmPassword}
              </label>
              <Input
                id="signup-confirm"
                type="password"
                required
                minLength={10}
                maxLength={128}
                autoComplete="new-password"
                value={confirm}
                aria-invalid={confirm.length > 0 && !matches}
                onChange={event => setConfirm(event.target.value)}
              />
              {confirm.length > 0 && !matches && (
                <p className="text-xs text-destructive-ink">{ui.passwordsMismatch}</p>
              )}
            </div>

            <TurnstileWidget
              siteKey={service.turnstileSiteKey}
              action="signup"
              resetKey={turnstileReset}
              onToken={setTurnstileToken}
            />

            <Button
              type="submit"
              size="lg"
              className="w-full"
              disabled={busy || !strong || !matches || needsTurnstile}
            >
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              <span>{words.passwordSignUp}</span>
            </Button>
          </form>}
        </div>
      )}
    </AuthShell>
  )
}
