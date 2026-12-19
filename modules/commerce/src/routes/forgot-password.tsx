import { createFileRoute } from '@tanstack/react-router'
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { getAuthCopy } from '../commerce/auth/auth-copy.ts'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import { AuthShell, persistAuthLocale, resolveInitialAuthLocale } from '../commerce/auth/AuthShell.tsx'
import { commerceApi, type CommerceStatusResponse } from '../commerce/auth/client.ts'
import { type locale, messages } from '../commerce/messages.ts'
import { destination } from '../commerce/return.ts'
import { TurnstileWidget } from '../components/TurnstileWidget.tsx'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { officialDemo } from '../studio/site'

export const Route = createFileRoute('/forgot-password')({ head: () => ({ meta: [{ name: 'robots', content: 'noindex, nofollow' }] }), component: ForgotPasswordPage })

type Language = ReturnType<typeof locale>

function ForgotPasswordPage() {
  const [language, setLanguage] = useState<Language>('en')
  const [service, setService] = useState<CommerceStatusResponse>()
  const [checking, setChecking] = useState(true)
  const [busy, setBusy] = useState(false)
  const [email, setEmail] = useState('')
  const [returnTo, setReturnTo] = useState('/account')
  const [sent, setSent] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [turnstileToken, setTurnstileToken] = useState('')
  const [turnstileReset, setTurnstileReset] = useState(0)

  const controllerRef = useRef<AbortController | null>(null)
  const copy = messages[language]
  const ui = getAuthCopy(language)

  function resetTurnstile() {
    if (!service?.turnstileSiteKey) return
    setTurnstileToken('')
    setTurnstileReset(n => n + 1)
  }

  function handleLanguageChange(next: Language) {
    setLanguage(next)
    persistAuthLocale(next)
  }

  useEffect(() => {
    const initialLang = resolveInitialAuthLocale()
    setLanguage(initialLang)
    setReturnTo(destination(new URL(window.location.href).searchParams.get('returnTo')))
    const controller = new AbortController()
    controllerRef.current = controller
    async function load() {
      setChecking(true)
      try {
        const status: CommerceStatusResponse = officialDemo
          ? { status: 'protected_demo' }
          : await commerceApi<CommerceStatusResponse>('status', { signal: controller.signal })
        if (!controller.signal.aborted) setService(status)
      } catch (err) {
        if (!controller.signal.aborted) setErrorMsg(resolveAuthErrorMessage(initialLang, err))
      } finally {
        if (!controller.signal.aborted) setChecking(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [])

  async function handleSubmit(event: FormEvent) {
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
      await commerceApi('auth/password/forgot', {
        form: {
          email: email.trim(),
          language,
          ...(turnstileToken ? { turnstileToken } : {}),
        },
        signal,
      })
      setSent(true)
    } catch (err) {
      if (!signal.aborted) {
        setErrorMsg(resolveAuthErrorMessage(language, err))
        resetTurnstile()
      }
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  const needsTurnstile = Boolean(service?.turnstileSiteKey && !turnstileToken)

  return (
    <AuthShell
      language={language}
      onLanguageChange={handleLanguageChange}
      title={sent ? ui.resetSentTitle : ui.forgotTitle}
      subtitle={sent ? undefined : ui.forgotSubtitle}
      footer={
        <a
          href={`/sign-in?lang=${language}${returnTo !== '/account' ? `&returnTo=${encodeURIComponent(returnTo)}` : ''}`}
          className="font-medium text-foreground underline-offset-4 hover:underline"
        >
          ← {ui.backToSignIn}
        </a>
      }
    >
      {checking ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          <span>{copy.checking}</span>
        </div>
      ) : !service || service.status === 'protected_demo' || service.status === 'setup' ? (
        <p className="py-4 text-center text-sm text-muted-foreground">{copy.unavailable}</p>
      ) : sent ? (
        <div className="space-y-4 text-center">
          <div className="mx-auto flex size-11 items-center justify-center rounded-full bg-success/12 text-success-ink">
            <CheckCircle2 className="size-5" aria-hidden="true" />
          </div>
          <p className="text-sm leading-relaxed text-muted-foreground" role="status">
            {ui.resetSentBody}
          </p>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => {
              setSent(false)
              setErrorMsg('')
              resetTurnstile()
            }}
          >
            {ui.tryAnotherEmail}
          </Button>
        </div>
      ) : (
        <form onSubmit={event => void handleSubmit(event)} className="space-y-4">
          {errorMsg && (
            <div role="alert" className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-destructive-ink">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}
          <div className="space-y-1.5">
            <label htmlFor="forgot-email" className="block text-xs font-medium text-foreground">
              {copy.email}
            </label>
            <Input
              id="forgot-email"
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
            action="forgot"
            resetKey={turnstileReset}
            onToken={setTurnstileToken}
          />
          <Button type="submit" size="lg" className="w-full" disabled={busy || needsTurnstile}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
            <span>{ui.sendResetLink}</span>
          </Button>
        </form>
      )}
    </AuthShell>
  )
}
